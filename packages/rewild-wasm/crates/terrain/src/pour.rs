//! Where a water pin's water stands. A priority flood over LOD-0 samples: the
//! water rises from the pin, always over the lowest ground along its edge,
//! until that ground lies below it (the outlet), the lake grows as large as its
//! flow allows, or the pour reaches its sample cap.
//!
//! Positions are samples on the world grid: sample (i, j) sits at world
//! (i, −j) × metres per sample, lake space (i − 0.5, j − 0.5). Chunk (cx, cy)
//! sits at chunk offset (cx, cy) × (chunk size − 1), so its sample (x, y) is
//! (cx·span − span/2 + x, −cy·span − span/2 + y).

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};

use crate::water::water_map_size;
use crate::HeightGenerator;

/// Samples a pour adds before it stops, whatever its flow.
pub const POUR_CAP: usize = 1 << 20;

const SECONDS_PER_YEAR: f64 = 365.25 * 24.0 * 3600.0;

/// A point where water starts.
#[derive(Clone, Copy, Debug)]
pub struct WaterPin {
    /// World position, in metres.
    pub x: f64,
    pub z: f64,
    /// Cubic metres per second.
    pub flow: f64,
}

/// The largest area in square metres a lake fed `flow` cubic metres a second
/// holds, where its surface loses `evaporation` metres a year.
pub fn largest_area(flow: f64, evaporation: f64) -> f64 {
    flow * SECONDS_PER_YEAR / evaporation
}

/// The heights a pour reads. A source never fails: a chunk that is not loaded
/// is read from its saved snapshot or the generator.
pub trait PourSource {
    /// Fills chunk (cx, cy)'s LOD-0 `heights` and, in `water`, the level of
    /// other water at each sample, NaN where there is none. Both are
    /// chunk size² row-major.
    fn read(&mut self, cx: i32, cy: i32, heights: &mut [f32], water: &mut [f32]);
}

pub struct PourSettings {
    /// LOD-0 samples per chunk side. Its span must be a multiple of twice
    /// `step`, so every chunk's texels lie on one world grid.
    pub chunk_size: usize,
    /// Samples between water map texels.
    pub step: usize,
    pub meters_per_sample: f64,
    /// Metres a lake's surface loses a year.
    pub evaporation: f64,
    pub cap: usize,
}

impl PourSettings {
    pub fn of(ground: &HeightGenerator, chunk_size: usize, step: usize) -> Self {
        Self {
            chunk_size,
            step,
            meters_per_sample: ground.meters_per_sample(),
            evaporation: ground.climate().evaporation,
            cap: POUR_CAP,
        }
    }
}

/// What stopped the water rising.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Limit {
    /// It found a way out.
    Outlet,
    /// The lake grew as large as its flow allows.
    Flow,
    /// The pour added `cap` samples.
    Cap,
}

/// Where the water runs out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Outlet {
    pub i: i32,
    pub j: i32,
    /// The ground there, or the other water's level.
    pub height: f64,
    /// It runs into other water: the sea or another lake.
    pub water: bool,
}

/// Inclusive sample bounds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SampleBox {
    pub i0: i32,
    pub j0: i32,
    pub i1: i32,
    pub j1: i32,
}

/// The lake's coverage of one chunk's water map: 255 at a texel with lake in
/// one of its four cells, so the filtered coverage is full at every lake
/// sample and the ground decides the shore.
pub struct ChunkCoverage {
    pub cx: i32,
    pub cy: i32,
    pub coverage: Vec<u8>,
}

/// Where a pin's water stands. A cache: it can always be poured again.
pub struct Footprint {
    /// World height of the surface.
    pub level: f64,
    pub limit: Limit,
    pub outlet: Option<Outlet>,
    /// Samples under water: ground below the level.
    pub samples: usize,
    /// Bounds of the samples under water. None with no lake.
    pub bounds: Option<SampleBox>,
    pub chunks: Vec<ChunkCoverage>,
}

impl Footprint {
    /// Square metres under water.
    pub fn area(&self, meters_per_sample: f64) -> f64 {
        self.samples as f64 * meters_per_sample * meters_per_sample
    }
}

const QUEUED: u8 = 1;
const ADDED: u8 = 2;
/// Other water stands here; its ground is the water's level.
const WATER: u8 = 4;

/// One chunk's samples, less its last row and column, which belong to the
/// next chunk: each world sample has one tile.
struct Tile {
    ground: Vec<f32>,
    state: Vec<u8>,
}

/// The tiles a pour has read, keyed by (tx, ty) = (cx, −cy).
struct Tiles<'a, S: PourSource> {
    source: &'a mut S,
    chunk_size: usize,
    span: i32,
    half: i32,
    index: HashMap<(i32, i32), usize>,
    tiles: Vec<Tile>,
    heights: Vec<f32>,
    water: Vec<f32>,
    last: (i32, i32, usize),
}

impl<'a, S: PourSource> Tiles<'a, S> {
    fn new(source: &'a mut S, chunk_size: usize) -> Self {
        let span = chunk_size as i32 - 1;
        Self {
            source,
            chunk_size,
            span,
            half: span / 2,
            index: HashMap::new(),
            tiles: Vec::new(),
            heights: vec![0.0; chunk_size * chunk_size],
            water: vec![0.0; chunk_size * chunk_size],
            last: (i32::MIN, i32::MIN, 0),
        }
    }

    /// The tile holding sample (i, j), read on first use, and the sample's
    /// index in it.
    fn locate(&mut self, i: i32, j: i32) -> (usize, usize) {
        let (tx, ty) = ((i + self.half).div_euclid(self.span), (j + self.half).div_euclid(self.span));
        let x = (i + self.half - tx * self.span) as usize;
        let y = (j + self.half - ty * self.span) as usize;
        let local = x + y * self.span as usize;
        if (tx, ty) == (self.last.0, self.last.1) {
            return (self.last.2, local);
        }
        let tile = match self.index.get(&(tx, ty)) {
            Some(&t) => t,
            None => self.read(tx, ty),
        };
        self.last = (tx, ty, tile);
        (tile, local)
    }

    fn read(&mut self, tx: i32, ty: i32) -> usize {
        self.source.read(tx, -ty, &mut self.heights, &mut self.water);
        let span = self.span as usize;
        let mut tile = Tile { ground: vec![0.0; span * span], state: vec![0; span * span] };
        for y in 0..span {
            for x in 0..span {
                let (s, t) = (x + y * self.chunk_size, x + y * span);
                let (height, water) = (self.heights[s], self.water[s]);
                if water > height {
                    tile.ground[t] = water;
                    tile.state[t] = WATER;
                } else {
                    tile.ground[t] = height;
                }
            }
        }
        self.tiles.push(tile);
        self.index.insert((tx, ty), self.tiles.len() - 1);
        self.tiles.len() - 1
    }
}

/// A sample waiting at the water's edge. The heap pops the lowest ground
/// first, and of equal ground the first queued, so water spreads evenly over
/// a flat.
struct Edge {
    ground: f32,
    order: u32,
    i: i32,
    j: i32,
}

impl Ord for Edge {
    fn cmp(&self, other: &Self) -> Ordering {
        other.ground.total_cmp(&self.ground).then(other.order.cmp(&self.order))
    }
}

impl PartialOrd for Edge {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Edge {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

impl Eq for Edge {}

const NEIGHBOURS: [(i32, i32); 8] = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, 1), (1, -1), (-1, -1)];

/// Pours `pin` over the heights `source` gives.
pub fn pour<S: PourSource>(source: &mut S, settings: &PourSettings, pin: &WaterPin) -> Footprint {
    let span = settings.chunk_size - 1;
    assert!(
        settings.step > 0 && span.is_multiple_of(2 * settings.step),
        "A chunk's span must be a multiple of twice the texel step."
    );
    let sample_area = settings.meters_per_sample * settings.meters_per_sample;
    let max_samples = largest_area(pin.flow, settings.evaporation) / sample_area;
    let start = (
        (pin.x / settings.meters_per_sample).round() as i32,
        (-pin.z / settings.meters_per_sample).round() as i32,
    );

    let mut tiles = Tiles::new(source, settings.chunk_size);
    let mut heap = BinaryHeap::new();
    let mut added: Vec<(i32, i32)> = Vec::new();
    let mut order = 0u32;

    let (tile, s) = tiles.locate(start.0, start.1);
    tiles.tiles[tile].state[s] |= QUEUED;
    let mut level = tiles.tiles[tile].ground[s];
    heap.push(Edge { ground: level, order, i: start.0, j: start.1 });

    let mut outlet = None;
    let limit = loop {
        let edge = heap.pop().expect("the sample grid has no edge");
        let (tile, s) = tiles.locate(edge.i, edge.j);
        let water = tiles.tiles[tile].state[s] & WATER != 0;
        if edge.ground < level || water {
            level = level.max(edge.ground);
            outlet = Some(Outlet { i: edge.i, j: edge.j, height: edge.ground as f64, water });
            break Limit::Outlet;
        }
        level = edge.ground;
        tiles.tiles[tile].state[s] |= ADDED;
        added.push((edge.i, edge.j));
        if added.len() as f64 >= max_samples {
            break Limit::Flow;
        }
        if added.len() >= settings.cap {
            break Limit::Cap;
        }
        for (di, dj) in NEIGHBOURS {
            let (i, j) = (edge.i + di, edge.j + dj);
            let (tile, s) = tiles.locate(i, j);
            let t = &mut tiles.tiles[tile];
            if t.state[s] & QUEUED != 0 {
                continue;
            }
            t.state[s] |= QUEUED;
            order += 1;
            heap.push(Edge { ground: t.ground[s], order, i, j });
        }
    };

    let mut samples = 0;
    let mut bounds: Option<SampleBox> = None;
    let mut coverage = Coverage::new(settings.chunk_size, settings.step);
    for &(i, j) in &added {
        let (tile, s) = tiles.locate(i, j);
        if tiles.tiles[tile].ground[s] >= level {
            continue;
        }
        samples += 1;
        let b = bounds.get_or_insert(SampleBox { i0: i, j0: j, i1: i, j1: j });
        b.i0 = b.i0.min(i);
        b.j0 = b.j0.min(j);
        b.i1 = b.i1.max(i);
        b.j1 = b.j1.max(j);
        coverage.cover(i, j);
    }

    Footprint { level: level as f64, limit, outlet, samples, bounds, chunks: coverage.chunks }
}

/// Per-chunk coverage planes, written texel by texel on the world texel grid.
struct Coverage {
    span: i32,
    half: i32,
    step: i32,
    size: usize,
    index: HashMap<(i32, i32), usize>,
    chunks: Vec<ChunkCoverage>,
}

impl Coverage {
    fn new(chunk_size: usize, step: usize) -> Self {
        let span = chunk_size as i32 - 1;
        Self {
            span,
            half: span / 2,
            step: step as i32,
            size: water_map_size(chunk_size, step),
            index: HashMap::new(),
            chunks: Vec::new(),
        }
    }

    /// Covers the texels at the corners of the cell holding lake sample
    /// (i, j), in every chunk that shares them.
    fn cover(&mut self, i: i32, j: i32) {
        let step = self.step;
        let (ti, tj) = (i.div_euclid(step), j.div_euclid(step));
        let (ti1, tj1) = (if i % step == 0 { ti } else { ti + 1 }, if j % step == 0 { tj } else { tj + 1 });
        for tj in tj..=tj1 {
            for ti in ti..=ti1 {
                self.texel(ti * step, tj * step);
            }
        }
    }

    // A texel on a chunk edge belongs to the chunks either side.
    fn texel(&mut self, i: i32, j: i32) {
        let (a, b) = (i + self.half, j + self.half);
        let span = self.span;
        let first = |n: i32| -(span - n).div_euclid(span);
        let (tx0, tx1) = (first(a), a.div_euclid(span));
        let (ty0, ty1) = (first(b), b.div_euclid(span));
        for ty in ty0..=ty1 {
            for tx in tx0..=tx1 {
                let x = ((a - tx * self.span) / self.step) as usize;
                let y = ((b - ty * self.span) / self.step) as usize;
                let size = self.size;
                let chunk = *self.index.entry((tx, ty)).or_insert_with(|| {
                    self.chunks.push(ChunkCoverage { cx: tx, cy: -ty, coverage: vec![0; size * size] });
                    self.chunks.len() - 1
                });
                self.chunks[chunk].coverage[x + y * size] = 255;
            }
        }
    }
}
