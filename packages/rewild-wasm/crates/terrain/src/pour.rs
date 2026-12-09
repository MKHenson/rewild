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

use crate::climate::ocean_coverage;
use crate::lakes::{field_origin, Lake, Lakes};
use crate::stream::{run, Stream};
use crate::water::{water_map_size, PouredWater, OCEAN_WATER};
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

    /// The sea's level, where other water at that level is the sea. None
    /// without a sea.
    fn sea_level(&self) -> Option<f32>;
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
    /// The other water is the sea.
    pub sea: bool,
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
#[derive(Clone)]
pub struct ChunkCoverage {
    pub cx: i32,
    pub cy: i32,
    pub coverage: Vec<u8>,
}

/// Where a pin's water stands. A cache: it can always be poured again.
pub struct Footprint {
    /// The sample the water started from.
    pub start: (i32, i32),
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

    /// The footprint as the water of the chunks it covers reads it, owned by
    /// `body_id`. A lake that runs into the sea is a lagoon.
    pub fn water(&self, body_id: u32, settings: &PourSettings) -> PouredWater {
        let sea = self.outlet.filter(|o| o.water && o.sea).map(|o| (o.i, o.j));
        PouredWater::new(body_id, self.level, sea, self.start, settings.chunk_size, settings.step, &self.chunks)
    }
}

const QUEUED: u8 = 1;
pub(crate) const ADDED: u8 = 2;
/// Other water stands here; its ground is the water's level.
pub(crate) const WATER: u8 = 4;
/// The other water is the sea.
pub(crate) const SEA: u8 = 8;
/// Under a lake or pond this pour made, which later floods treat as water.
pub(crate) const LAKE: u8 = 16;

/// One chunk's samples, less its last row and column, which belong to the
/// next chunk: each world sample has one tile.
pub(crate) struct Tile {
    pub(crate) ground: Vec<f32>,
    pub(crate) state: Vec<u8>,
}

/// The tiles a pour has read, keyed by (tx, ty) = (cx, −cy).
pub(crate) struct Tiles<'a, S: PourSource> {
    source: &'a mut S,
    chunk_size: usize,
    span: i32,
    half: i32,
    index: HashMap<(i32, i32), usize>,
    pub(crate) tiles: Vec<Tile>,
    heights: Vec<f32>,
    water: Vec<f32>,
    last: (i32, i32, usize),
}

impl<'a, S: PourSource> Tiles<'a, S> {
    pub(crate) fn new(source: &'a mut S, chunk_size: usize) -> Self {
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
    pub(crate) fn locate(&mut self, i: i32, j: i32) -> (usize, usize) {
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

    /// Forgets what a flood queued and added, for another from scratch.
    pub(crate) fn clear_flood(&mut self) {
        for tile in &mut self.tiles {
            for state in &mut tile.state {
                *state &= !(QUEUED | ADDED);
            }
        }
    }

    /// The ground at sample (i, j), or the other water's level.
    pub(crate) fn ground(&mut self, i: i32, j: i32) -> f32 {
        let (tile, s) = self.locate(i, j);
        self.tiles[tile].ground[s]
    }

    pub(crate) fn state(&mut self, i: i32, j: i32) -> u8 {
        let (tile, s) = self.locate(i, j);
        self.tiles[tile].state[s]
    }

    /// Marks `samples` as under a lake or pond.
    pub(crate) fn mark_lake(&mut self, samples: &[(i32, i32)]) {
        for &(i, j) in samples {
            let (tile, s) = self.locate(i, j);
            self.tiles[tile].state[s] |= LAKE;
        }
    }

    /// Clears `mark_lake` from `samples`.
    pub(crate) fn unmark_lake(&mut self, samples: &[(i32, i32)]) {
        for &(i, j) in samples {
            let (tile, s) = self.locate(i, j);
            self.tiles[tile].state[s] &= !LAKE;
        }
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
                    tile.state[t] = if self.source.sea_level() == Some(water) { WATER | SEA } else { WATER };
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

pub(crate) const NEIGHBOURS: [(i32, i32); 8] = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, 1), (1, -1), (-1, -1)];

// Samples searched for the sea from an outlet below sea level.
const SEA_SEARCH: usize = 1 << 16;

/// Whether ground below `sea_level` joins sample (i, j) to the sea.
fn reaches_sea<S: PourSource>(tiles: &mut Tiles<S>, i: i32, j: i32, sea_level: f32) -> bool {
    let mut seen = std::collections::HashSet::from([(i, j)]);
    let mut stack = vec![(i, j)];
    while let Some((i, j)) = stack.pop() {
        for (di, dj) in NEIGHBOURS {
            let n = (i + di, j + dj);
            if seen.len() >= SEA_SEARCH || !seen.insert(n) {
                continue;
            }
            let (tile, s) = tiles.locate(n.0, n.1);
            let t = &tiles.tiles[tile];
            if t.state[s] & SEA != 0 {
                return true;
            }
            if t.ground[s] < sea_level {
                stack.push(n);
            }
        }
    }
    false
}

/// Samples a pin's water may run downhill before it settles and fills.
pub const PIN_SETTLE_LIMIT: usize = 256;

/// Dips a pin's water may spill on into before it stops at an outlet.
pub const PIN_CASCADES: usize = 16;

/// Pours `pin` over the heights `source` gives. The water first runs downhill
/// from the pin, at most `PIN_SETTLE_LIMIT` samples, and fills from the dip it
/// settles in. Where it spills into ground that runs down to another dip that
/// holds water, it carries on and fills that too, one lake with the water already poured, up
/// to `PIN_CASCADES` dips. Water that finds no dip pours where the pin stands.
pub fn pour<S: PourSource>(source: &mut S, settings: &PourSettings, pin: &WaterPin) -> Footprint {
    let mut tiles = Tiles::new(source, settings.chunk_size);
    pin_flood(&mut tiles, settings, pin).0
}

/// `pour`, and the stream that runs from the pin down into the lake and
/// from its outlet. Where the outlet only leads into a dip that fills back
/// into the lake, the lake takes it in and rises on.
pub fn pour_running<S: PourSource>(source: &mut S, settings: &PourSettings, pin: &WaterPin) -> (Footprint, Option<Stream>) {
    let mut tiles = Tiles::new(source, settings.chunk_size);
    let (print, under, dips) = pin_flood(&mut tiles, settings, pin);
    run(&mut tiles, settings, (print, under, dips), pin.flow, Some(pin_sample(settings, pin)), true)
}

fn pin_sample(settings: &PourSettings, pin: &WaterPin) -> (i32, i32) {
    (
        (pin.x / settings.meters_per_sample).round() as i32,
        (-pin.z / settings.meters_per_sample).round() as i32,
    )
}

/// A lake as poured: its footprint, its samples under water and the dips it
/// filled.
pub(crate) type Poured = (Footprint, Vec<(i32, i32)>, Vec<(i32, i32)>);

// The pin's lake.
fn pin_flood<S: PourSource>(tiles: &mut Tiles<S>, settings: &PourSettings, pin: &WaterPin) -> Poured {
    let start = pin_sample(settings, pin);
    let Some(first) = settle(tiles, start, PIN_SETTLE_LIMIT) else {
        let (print, under) = flood(tiles, settings, start, pin.flow, &[]);
        return (print, under, vec![start]);
    };
    let mut dips = vec![first];
    loop {
        let lowest = lowest_dip(tiles, &dips);
        let (print, under) = flood(tiles, settings, lowest, pin.flow, &dips);
        let next = match print.outlet {
            Some(o) if !o.water && print.limit == Limit::Outlet && dips.len() < PIN_CASCADES => {
                settle(tiles, (o.i, o.j), PIN_SETTLE_LIMIT).filter(|&d| !dips.contains(&d) && holds_water(tiles, d))
            }
            _ => None,
        };
        let Some(next) = next else {
            return (print, under, dips);
        };
        dips.push(next);
        tiles.clear_flood();
    }
}

// Whether every neighbour of sample (i, j) stands above it, so water poured
// there pools rather than running out across a flat.
fn holds_water<S: PourSource>(tiles: &mut Tiles<S>, (i, j): (i32, i32)) -> bool {
    let (tile, s) = tiles.locate(i, j);
    let here = tiles.tiles[tile].ground[s];
    NEIGHBOURS.iter().all(|&(di, dj)| {
        let (tile, s) = tiles.locate(i + di, j + dj);
        tiles.tiles[tile].ground[s] > here
    })
}

pub(crate) fn lowest_dip<S: PourSource>(tiles: &mut Tiles<S>, dips: &[(i32, i32)]) -> (i32, i32) {
    let mut lowest = dips[0];
    let mut low = f32::INFINITY;
    for &(i, j) in dips {
        let (tile, s) = tiles.locate(i, j);
        let ground = tiles.tiles[tile].ground[s];
        if ground < low {
            low = ground;
            lowest = (i, j);
        }
    }
    lowest
}

/// The dip reached by stepping to the lowest lower neighbour from `start`,
/// or None when there is still lower ground after `limit` steps.
fn settle<S: PourSource>(tiles: &mut Tiles<S>, start: (i32, i32), limit: usize) -> Option<(i32, i32)> {
    match descend(tiles, start, limit) {
        Descent::Dip(dip) => Some(dip),
        _ => None,
    }
}

enum Descent {
    Dip((i32, i32)),
    /// It reached a sample the flood has added.
    Added,
    /// There is still lower ground after the limit.
    Open,
}

// Steps from `start` to the lowest lower neighbour until a dip, a sample the
// flood has added, or `limit` steps.
fn descend<S: PourSource>(tiles: &mut Tiles<S>, start: (i32, i32), limit: usize) -> Descent {
    let ground = |tiles: &mut Tiles<S>, i: i32, j: i32| {
        let (tile, s) = tiles.locate(i, j);
        tiles.tiles[tile].ground[s]
    };
    let (mut i, mut j) = start;
    let mut here = ground(tiles, i, j);
    for _ in 0..limit {
        let mut next = None;
        for (di, dj) in NEIGHBOURS {
            let h = ground(tiles, i + di, j + dj);
            if h < here {
                here = h;
                next = Some((i + di, j + dj));
            }
        }
        let Some((ni, nj)) = next else {
            return Descent::Dip((i, j));
        };
        (i, j) = (ni, nj);
        let (tile, s) = tiles.locate(i, j);
        if tiles.tiles[tile].state[s] & ADDED != 0 {
            return Descent::Added;
        }
    }
    Descent::Open
}

/// Pours `flow` from sample `start`.
pub fn pour_at<S: PourSource>(source: &mut S, settings: &PourSettings, start: (i32, i32), flow: f64) -> Footprint {
    let mut tiles = Tiles::new(source, settings.chunk_size);
    flood(&mut tiles, settings, start, flow, &[]).0
}

/// `pour_at`, and the stream that runs from its outlet.
pub fn pour_at_running<S: PourSource>(
    source: &mut S,
    settings: &PourSettings,
    start: (i32, i32),
    flow: f64,
) -> (Footprint, Option<Stream>) {
    let mut tiles = Tiles::new(source, settings.chunk_size);
    let (print, under) = flood(&mut tiles, settings, start, flow, &[]);
    run(&mut tiles, settings, (print, under, vec![start]), flow, None, false)
}

// The priority flood from `start`, and the samples under water. Lower ground
// that runs down into the water or one of `dips` is no outlet: it is water
// already poured, and joins the lake. A lake or pond marked earlier is other
// water.
pub(crate) fn flood<S: PourSource>(
    tiles: &mut Tiles<S>,
    settings: &PourSettings,
    start: (i32, i32),
    flow: f64,
    dips: &[(i32, i32)],
) -> (Footprint, Vec<(i32, i32)>) {
    let span = settings.chunk_size - 1;
    assert!(
        settings.step > 0 && span.is_multiple_of(2 * settings.step),
        "A chunk's span must be a multiple of twice the texel step."
    );
    let sample_area = settings.meters_per_sample * settings.meters_per_sample;
    let max_samples = largest_area(flow, settings.evaporation) / sample_area;

    let mut heap = BinaryHeap::new();
    let mut added: Vec<(i32, i32)> = Vec::new();
    let mut order = 0u32;

    let (tile, s) = tiles.locate(start.0, start.1);
    tiles.tiles[tile].state[s] |= QUEUED;
    let mut level = tiles.tiles[tile].ground[s];
    heap.push(Edge { ground: level, order, i: start.0, j: start.1 });

    // Once an outlet below sea level is found to lead to the sea, the sea
    // backs up through it: ground below sea level is no outlet, and the lake
    // fills until it meets the sea.
    let sea_level = tiles.source.sea_level();
    let mut sea_backed = false;
    let mut outlet = None;
    let limit = loop {
        let edge = heap.pop().expect("the sample grid has no edge");
        let (tile, s) = tiles.locate(edge.i, edge.j);
        let state = tiles.tiles[tile].state[s];
        let water = state & (WATER | LAKE) != 0;
        let below_sea = sea_level.is_some_and(|sea| edge.ground < sea);
        if edge.ground < level && below_sea && !water && !sea_backed {
            sea_backed = reaches_sea(tiles, edge.i, edge.j, sea_level.unwrap());
        }
        let lower = !water && edge.ground < level && !(sea_backed && below_sea);
        let joins = lower
            && !dips.is_empty()
            && match descend(tiles, (edge.i, edge.j), PIN_SETTLE_LIMIT) {
                Descent::Added => true,
                Descent::Dip(dip) => dips.contains(&dip),
                Descent::Open => false,
            };
        if water || (lower && !joins) {
            level = level.max(edge.ground);
            let sea = state & SEA != 0;
            outlet = Some(Outlet { i: edge.i, j: edge.j, height: edge.ground as f64, water, sea });
            break Limit::Outlet;
        }
        level = level.max(edge.ground);
        let (tile, s) = tiles.locate(edge.i, edge.j);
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

    let mut under = Vec::new();
    let mut bounds: Option<SampleBox> = None;
    let mut coverage = Coverage::new(settings.chunk_size, settings.step);
    for &(i, j) in &added {
        let (tile, s) = tiles.locate(i, j);
        if tiles.tiles[tile].ground[s] >= level {
            continue;
        }
        under.push((i, j));
        let b = bounds.get_or_insert(SampleBox { i0: i, j0: j, i1: i, j1: j });
        b.i0 = b.i0.min(i);
        b.j0 = b.j0.min(j);
        b.i1 = b.i1.max(i);
        b.j1 = b.j1.max(j);
        // A corner the flood never reached, below the level, is past the
        // outlet: water covering it would stand over the ground falling away.
        coverage.cover(i, j, |a, b| {
            let (tile, s) = tiles.locate(a, b);
            let t = &tiles.tiles[tile];
            t.state[s] & ADDED != 0 || t.ground[s] >= level
        });
    }

    let print = Footprint { start, level: level as f64, limit, outlet, samples: under.len(), bounds, chunks: coverage.chunks };
    (print, under)
}

/// Heights as the generator builds a chunk, lakes carved, except where
/// `known` holds a chunk's own: a sculpted one. The sea stands where the ocean
/// covers ground below sea level, judged before lakes are carved, so a
/// lagoon's bowl is not sea.
pub struct GeneratedSource<'a> {
    ground: &'a HeightGenerator,
    lakes: Option<Lakes<'a>>,
    chunk_size: usize,
    ocean: bool,
    known: HashMap<(i32, i32), Vec<f32>>,
    /// Per generated chunk, its carved heights and the ground before carving.
    generated: HashMap<(i32, i32), (Vec<f32>, Vec<f32>)>,
    /// Every chunk read, in the order first read.
    pub read: Vec<(i32, i32)>,
}

impl<'a> GeneratedSource<'a> {
    pub fn new(ground: &'a HeightGenerator, chunk_size: usize, known: HashMap<(i32, i32), Vec<f32>>) -> Self {
        let climate = ground.climate();
        Self {
            ground,
            lakes: Lakes::of(ground),
            chunk_size,
            ocean: climate.continent.is_some() && climate.water.iter().any(|w| w.name == OCEAN_WATER),
            known,
            generated: HashMap::new(),
            read: Vec::new(),
        }
    }

    fn offset(&self, c: i32) -> f64 {
        (c * (self.chunk_size as i32 - 1)) as f64
    }

    /// Chunk (cx, cy)'s heights, and the ground the sea is judged on.
    fn chunk(&mut self, cx: i32, cy: i32) -> (&[f32], &[f32]) {
        if !self.read.contains(&(cx, cy)) {
            self.read.push((cx, cy));
        }
        if let Some(known) = self.known.get(&(cx, cy)) {
            return (known, known);
        }
        let (size, ox, oy) = (self.chunk_size, self.offset(cx), self.offset(cy));
        let (ground, lakes) = (self.ground, &self.lakes);
        let (carved, uncarved) = self.generated.entry((cx, cy)).or_insert_with(|| {
            let uncarved = ground.generate(size, size, ox, oy);
            let mut carved = uncarved.clone();
            if let Some(lakes) = lakes {
                lakes.carve(&mut carved, size, size, ox, oy);
            }
            (carved, uncarved)
        });
        (carved, uncarved)
    }

    /// The ground at world sample (i, j).
    pub fn height(&mut self, i: i32, j: i32) -> f32 {
        let span = self.chunk_size as i32 - 1;
        let (a, b) = (i + span / 2, j + span / 2);
        let (tx, ty) = (a.div_euclid(span), b.div_euclid(span));
        let size = self.chunk_size;
        let (x, y) = ((a - tx * span) as usize, (b - ty * span) as usize);
        self.chunk(tx, -ty).0[x + y * size]
    }

    /// The lowest sample reached by stepping downhill from (i, j), at most
    /// `steps` samples.
    pub fn downhill(&mut self, mut i: i32, mut j: i32, steps: usize) -> (i32, i32) {
        let mut here = self.height(i, j);
        for _ in 0..steps {
            let mut next = None;
            for (di, dj) in NEIGHBOURS {
                let h = self.height(i + di, j + dj);
                if h < here {
                    here = h;
                    next = Some((i + di, j + dj));
                }
            }
            match next {
                Some(n) => (i, j) = n,
                None => break,
            }
        }
        (i, j)
    }
}

impl PourSource for GeneratedSource<'_> {
    fn read(&mut self, cx: i32, cy: i32, heights: &mut [f32], water: &mut [f32]) {
        water.fill(f32::NAN);
        let (size, ocean, ground) = (self.chunk_size, self.ocean, self.ground);
        let origin = field_origin(size, size, self.offset(cx), self.offset(cy));
        let (carved, uncarved) = self.chunk(cx, cy);
        heights.copy_from_slice(carved);
        let Some(continent) = ground.climate().continent.as_ref().filter(|_| ocean) else {
            return;
        };
        let sea_level = ground.sea_level() as f32;
        let grid = ground.climate_grid(origin.0, origin.1, size, size);
        for y in 0..size {
            for x in 0..size {
                let s = x + y * size;
                if uncarved[s] < sea_level && ocean_coverage(continent, grid.at(x as f64 + origin.0, y as f64 + origin.1).continent) > 0.0 {
                    water[s] = sea_level;
                }
            }
        }
    }

    fn sea_level(&self) -> Option<f32> {
        self.ocean.then_some(self.ground.sea_level() as f32)
    }
}

// Samples a generated lake's pin may step downhill to find its floor.
const PIN_SETTLE_STEPS: usize = 64;

/// A generated lake's pin: at its centre, settled onto the lowest ground
/// there, with the flow to fill everything it shapes.
pub fn lake_pin(source: &mut GeneratedSource, lake: &Lake) -> ((i32, i32), f64) {
    let mps = source.ground.meters_per_sample();
    let start = source.downhill((lake.u + 0.5).round() as i32, (lake.v + 0.5).round() as i32, PIN_SETTLE_STEPS);
    let reach = lake.reach * mps;
    let flow = std::f64::consts::PI * reach * reach * source.ground.climate().evaporation / largest_area(1.0, 1.0);
    (start, flow)
}

/// Pours generated `lake` over the generator's heights and `known` ones.
/// Returns the footprint, its stream and every chunk the pour read.
pub fn pour_lake(
    ground: &HeightGenerator,
    settings: &PourSettings,
    lake: &Lake,
    known: HashMap<(i32, i32), Vec<f32>>,
) -> (Footprint, Option<Stream>, Vec<(i32, i32)>) {
    let mut source = GeneratedSource::new(ground, settings.chunk_size, known);
    let (start, flow) = lake_pin(&mut source, lake);
    let (footprint, stream) = pour_at_running(&mut source, settings, start, flow);
    (footprint, stream, source.read)
}

/// The body ID of placed pin `id`. Never the ocean's or a generated lake's.
pub fn pin_body_id(id: u32) -> u32 {
    0x4000_0000 | (id & 0x3fff_ffff)
}

/// Pours placed `pin` over the generator's heights and `known` ones. Returns
/// the footprint, its stream and every chunk the pour read.
pub fn pour_pin(
    ground: &HeightGenerator,
    settings: &PourSettings,
    pin: &WaterPin,
    known: HashMap<(i32, i32), Vec<f32>>,
) -> (Footprint, Option<Stream>, Vec<(i32, i32)>) {
    let mut source = GeneratedSource::new(ground, settings.chunk_size, known);
    let (footprint, stream) = pour_running(&mut source, settings, pin);
    (footprint, stream, source.read)
}

/// The sea's pour into chunk (cx, cy): every stretch of dry ground below sea
/// level that reaches into the chunk and joins the sea, up to the sample cap.
/// A hollow below sea level that does not join it stays dry. None where the
/// climate has no sea or nothing joins it.
pub fn pour_sea<S: PourSource>(source: &mut S, settings: &PourSettings, cx: i32, cy: i32) -> Option<Footprint> {
    let sea_level = source.sea_level()?;
    let mut tiles = Tiles::new(source, settings.chunk_size);
    let (span, half) = (tiles.span, tiles.half);
    let (i0, j0) = (cx * span - half, -cy * span - half);

    let dry_below = |tiles: &mut Tiles<S>, i: i32, j: i32| {
        let (tile, s) = tiles.locate(i, j);
        let t = &tiles.tiles[tile];
        t.state[s] & (QUEUED | WATER) == 0 && t.ground[s] < sea_level
    };

    let mut added: Vec<(i32, i32)> = Vec::new();
    let mut outlet = None;
    let mut visited = 0usize;
    let mut component: Vec<(i32, i32)> = Vec::new();
    let mut capped = false;
    'seeds: for y in 0..=span {
        for x in 0..=span {
            let (i, j) = (i0 + x, j0 + y);
            if !dry_below(&mut tiles, i, j) {
                continue;
            }
            component.clear();
            let mut joined = None;
            let (tile, s) = tiles.locate(i, j);
            tiles.tiles[tile].state[s] |= QUEUED;
            let mut stack = vec![(i, j)];
            while let Some((i, j)) = stack.pop() {
                component.push((i, j));
                visited += 1;
                if visited >= settings.cap {
                    capped = true;
                    break;
                }
                for (di, dj) in NEIGHBOURS {
                    let n = (i + di, j + dj);
                    let (tile, s) = tiles.locate(n.0, n.1);
                    let state = tiles.tiles[tile].state[s];
                    if state & SEA != 0 {
                        joined.get_or_insert(n);
                        continue;
                    }
                    if dry_below(&mut tiles, n.0, n.1) {
                        tiles.tiles[tile].state[s] |= QUEUED;
                        stack.push(n);
                    }
                }
            }
            if let Some((si, sj)) = joined {
                outlet.get_or_insert(Outlet { i: si, j: sj, height: sea_level as f64, water: true, sea: true });
                added.extend_from_slice(&component);
            }
            if capped {
                break 'seeds;
            }
        }
    }

    let outlet = outlet?;
    let mut bounds: Option<SampleBox> = None;
    let mut coverage = Coverage::new(settings.chunk_size, settings.step);
    for &(i, j) in &added {
        let b = bounds.get_or_insert(SampleBox { i0: i, j0: j, i1: i, j1: j });
        b.i0 = b.i0.min(i);
        b.j0 = b.j0.min(j);
        b.i1 = b.i1.max(i);
        b.j1 = b.j1.max(j);
        coverage.cover(i, j, |_, _| true);
    }
    Some(Footprint {
        start: added[0],
        level: sea_level as f64,
        limit: if capped { Limit::Cap } else { Limit::Outlet },
        outlet: Some(outlet),
        samples: added.len(),
        bounds,
        chunks: coverage.chunks,
    })
}

/// The sea's pour into chunk (cx, cy) over the generator's heights and
/// `known` ones, owned by the ocean. Returns it and every chunk the pour read.
pub fn pour_sea_chunk(
    ground: &HeightGenerator,
    settings: &PourSettings,
    cx: i32,
    cy: i32,
    known: HashMap<(i32, i32), Vec<f32>>,
) -> (Option<Footprint>, Vec<(i32, i32)>) {
    let mut source = GeneratedSource::new(ground, settings.chunk_size, known);
    let footprint = pour_sea(&mut source, settings, cx, cy);
    (footprint, source.read)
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
    /// (i, j), in every chunk that shares them, those `holds` allows.
    fn cover(&mut self, i: i32, j: i32, mut holds: impl FnMut(i32, i32) -> bool) {
        let step = self.step;
        let (ti, tj) = (i.div_euclid(step), j.div_euclid(step));
        let (ti1, tj1) = (if i % step == 0 { ti } else { ti + 1 }, if j % step == 0 { tj } else { tj + 1 });
        for tj in tj..=tj1 {
            for ti in ti..=ti1 {
                if holds(ti * step, tj * step) {
                    self.texel(ti * step, tj * step);
                }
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
