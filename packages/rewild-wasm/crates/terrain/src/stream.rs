//! Water that runs out of a lake. From the outlet it steps to the lowest
//! neighbouring sample until it reaches the sea, other water or a dip. A dip
//! fills as a pond with the stream's flow, and the stream carries on from the
//! pond's outlet. Water poured above its lake runs down to it the same way. The path is drawn into a per-chunk stream map at LOD-0
//! samples, which everything that reads the water map reads beside it.
//!
//! Positions are samples on the world grid, as in `pour`.

use crate::pour::{flood, lowest_dip, Footprint, Limit, Poured, PourSettings, PourSource, Tiles, ADDED, LAKE, NEIGHBOURS, SEA, WATER};
use math::smoothstep;

/// Samples a stream steps, across all its runs, before it stops.
pub const STREAM_STEPS: usize = 4096;
/// Dips a stream fills before it stops.
pub const STREAM_PONDS: usize = 32;

// Width and depth from flow, as rivers keep them: w = a·Q^0.5, d = c·Q^0.4.
const WIDTH_PER_ROOT_FLOW: f64 = 4.0;
const MIN_WIDTH: f64 = 0.05;
const MAX_WIDTH: f64 = 60.0;
const DEPTH_PER_FLOW: f64 = 0.3;
const DEPTH_EXPONENT: f64 = 0.4;
const MIN_DEPTH: f64 = 0.02;
const MAX_DEPTH: f64 = 3.0;

/// Narrowest a stream is drawn, and its wet ground with it, however little
/// it carries. Its flow, depth and speed keep the width the flow gives.
pub const MIN_DRAWN_WIDTH: f64 = 2.0;

/// Samples either side a point of the path is averaged over.
const SMOOTHING: usize = 2;

/// Meanders: metres per bend per metre of width drawn, the least, and how far
/// a bend swings out per metre of its length.
const MEANDER_PER_WIDTH: f64 = 12.0;
const MIN_MEANDER: f64 = 20.0;
const MEANDER_SWING: f64 = 0.12;
/// Drop per metre over which the bends straighten out, and the share of
/// their swing they keep on the steepest ground.
const MEANDER_FLAT: f64 = 0.03;
const MEANDER_STEEP: f64 = 0.2;
const MEANDER_STEEP_SHARE: f64 = 0.35;
/// Metres the ground under a bend may rise above the path's level, or fall
/// below it, before the bend is pulled back toward the path. The channel is
/// carved into the ground it rises by; ground it falls by leaves the water
/// standing above its bank.
const MEANDER_RISE: f64 = 0.3;
const MEANDER_FALL: f64 = 0.15;
/// Points either side a bend's pull-back is spread over.
const MEANDER_EASE: usize = 2;

/// Most metres over which the stream's coverage fades out at its banks; a
/// stream narrower than twice this fades over its half-width.
pub const BANK_SOFTNESS: f64 = 1.0;
/// Metres past each bank the ground is wet per metre the stream is drawn
/// across: the wet ground is twice as wide as the stream.
const WET_PER_WIDTH: f64 = 0.5;
/// Metres past the wet ground over which it dries.
const WET_EDGE: f64 = 1.0;
/// Metres above the surface the banks are wet, fading out over `BANK_FADE`.
pub const BANK_RISE: f64 = 1.0;
pub const BANK_FADE: f64 = 1.0;

fn bank_softness(width: f64) -> f64 {
    BANK_SOFTNESS.min(width / 2.0)
}

fn bank_wet(width: f64) -> f64 {
    WET_PER_WIDTH * width
}

/// Metres across a stream with `flow` cubic metres a second.
pub fn stream_width(flow: f64) -> f64 {
    (WIDTH_PER_ROOT_FLOW * flow.max(0.0).sqrt()).clamp(MIN_WIDTH, MAX_WIDTH)
}

/// Metres from a stream's bed to its surface.
pub fn stream_depth(flow: f64) -> f64 {
    (DEPTH_PER_FLOW * flow.max(0.0).powf(DEPTH_EXPONENT)).clamp(MIN_DEPTH, MAX_DEPTH)
}

/// The body ID of pond `n` of the stream from the lake owning `parent`. Never
/// the ocean's, a generated lake's or a placed pin's.
pub fn pond_body_id(parent: u32, n: usize) -> u32 {
    let hash = parent.wrapping_mul(0x9e37_79b1) ^ (n as u32 + 1).wrapping_mul(0x85eb_ca6b);
    1 + hash % 0x3fff_fffe
}

/// A chunk's stream map, and the coverage and surface of a one-sample apron
/// around it, `(size + 2)`², so its edge samples are carved as its
/// neighbours carve them.
pub struct ChunkStreamMap {
    pub map: StreamMap,
    pub apron_coverage: Vec<u8>,
    pub apron_surface: Vec<f32>,
}

/// The streams over chunk `lines` reach, at chunk offset (`offset_x`,
/// `offset_y`), with its LOD-0 `heights`. None where no stream or wet bank
/// reaches it or its apron.
pub fn chunk_stream_map(
    meters_per_sample: f64,
    chunk_size: usize,
    offset_x: f64,
    offset_y: f64,
    heights: &[f32],
    lines: &[StreamLine],
) -> Option<ChunkStreamMap> {
    if lines.is_empty() {
        return None;
    }
    let side = chunk_size + 2;
    let origin = crate::lakes::field_origin(chunk_size, chunk_size, offset_x, offset_y);
    let start = (origin.0 - 0.5, origin.1 - 0.5);
    let last = chunk_size - 1;
    let mut padded = vec![0.0; side * side];
    for y in 0..side {
        let sy = y.saturating_sub(1).min(last);
        for x in 0..side {
            padded[x + y * side] = heights[x.saturating_sub(1).min(last) + sy * chunk_size];
        }
    }
    let apron = StreamMap::build(lines, side, start, meters_per_sample, Some(&padded));
    if !apron.any {
        return None;
    }
    let map = StreamMap {
        size: chunk_size,
        coverage: crop_apron(&apron.coverage, side, 1),
        surface: crop_apron(&apron.surface, side, 1),
        flow: crop_apron(&apron.flow, side, 2),
        wet: crop_apron(&apron.wet, side, 1),
        any: true,
    };
    Some(ChunkStreamMap { map, apron_coverage: apron.coverage, apron_surface: apron.surface })
}

/// The inner `(side - 2)`² texels of a `side`² field of `per` values a texel.
fn crop_apron<T: Copy>(field: &[T], side: usize, per: usize) -> Vec<T> {
    let size = side - 2;
    (1..=size).flat_map(|y| field[(1 + y * side) * per..(1 + size + y * side) * per].iter().copied()).collect()
}

/// What the stream ran into.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreamEnd {
    Sea,
    /// Other water, or a lake or pond it came from.
    Lake,
    /// A pond too big for its flow, which has no outlet.
    Pond,
    /// It stepped `STREAM_STEPS` samples.
    Steps,
    /// It filled `STREAM_PONDS` dips.
    Ponds,
    /// The lake has no outlet: only the water running into it.
    Held,
}

/// A point on a stream's path, in world metres.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StreamPoint {
    pub x: f32,
    pub z: f32,
    /// World height of the ground along the path, which the channel is
    /// carved under and the water drawn just below.
    pub surface: f32,
    /// Share of the stream's flow it carries here, 0..1.
    pub share: f32,
}

/// The water that runs out of a lake. A cache, as its footprint is.
pub struct Stream {
    pub flow: f64,
    /// Metres across.
    pub width: f64,
    /// Metres from bed to surface.
    pub depth: f64,
    /// Runs down the slope: first the water running from the source into the
    /// lake, if poured above it, then from the lake's and each pond's outlet.
    /// Surfaces never rise along a run.
    pub runs: Vec<Vec<StreamPoint>>,
    /// The dips it filled, in order. A pond over a flat holds no samples and
    /// is left out.
    pub ponds: Vec<Footprint>,
    pub end: StreamEnd,
}

impl Stream {
    /// The line chunks draw the stream from.
    pub fn line(&self) -> StreamLine {
        let mut points = Vec::new();
        let mut runs = vec![0];
        for run in &self.runs {
            points.extend_from_slice(run);
            runs.push(points.len());
        }
        StreamLine { width: self.width, points, runs }
    }
}

/// A stream as a chunk reads it: its runs end to end, `runs` holding the
/// start of each and the end of the last.
#[derive(Clone, Debug, Default)]
pub struct StreamLine {
    pub width: f64,
    pub points: Vec<StreamPoint>,
    pub runs: Vec<usize>,
}

impl StreamLine {
    /// Metres from the centre line the stream reaches, its wet banks included.
    pub fn reach(&self) -> f64 {
        self.drawn_width() / 2.0 + self.softness().max(self.wet() + WET_EDGE)
    }

    /// Metres over which the coverage fades out at the banks.
    pub fn softness(&self) -> f64 {
        bank_softness(self.drawn_width())
    }

    /// Metres past the banks the ground is wet.
    pub fn wet(&self) -> f64 {
        bank_wet(self.drawn_width())
    }

    /// Metres across the stream is drawn where it carries all its flow.
    pub fn drawn_width(&self) -> f64 {
        self.width.max(MIN_DRAWN_WIDTH)
    }

    /// Metres across the stream is drawn where it carries `share` of its
    /// flow: narrowing to nothing where it dies out.
    pub fn width_at(&self, share: f64) -> f64 {
        self.drawn_width() * share.clamp(0.0, 1.0).sqrt()
    }

    /// (cx, cy) of every chunk of `chunk_size` samples the stream or its wet
    /// banks reach, or reach within a sample of.
    pub fn chunks(&self, chunk_size: usize, meters_per_sample: f64) -> Vec<(i32, i32)> {
        let span = (chunk_size - 1) as f64 * meters_per_sample;
        let reach = self.reach() + meters_per_sample;
        let mut chunks = Vec::new();
        for (a, b) in self.segments() {
            let (x0, x1) = (a.x.min(b.x) as f64 - reach, a.x.max(b.x) as f64 + reach);
            let (z0, z1) = (a.z.min(b.z) as f64 - reach, a.z.max(b.z) as f64 + reach);
            for cy in (z0 / span).round() as i32..=(z1 / span).round() as i32 {
                for cx in (x0 / span).round() as i32..=(x1 / span).round() as i32 {
                    if !chunks.contains(&(cx, cy)) {
                        chunks.push((cx, cy));
                    }
                }
            }
        }
        chunks
    }

    fn segments(&self) -> impl Iterator<Item = (StreamPoint, StreamPoint)> + '_ {
        self.runs.windows(2).flat_map(move |r| {
            let run = &self.points[r[0]..r[1]];
            let single = (run.len() == 1).then(|| (run[0], run[0]));
            run.windows(2).map(|p| (p[0], p[1])).chain(single)
        })
    }
}

/// The stream that runs from a lake's outlet, over the tiles the lake was
/// poured on, and from `source` down into the lake where it was poured above
/// it. `lake` is its footprint, its samples under water and the dips it
/// filled. Dips on either way fill as ponds. A pond that fills back into the
/// water it came from joins it, and they rise on as one. The lake joins
/// only where it `grows`, so the lake returned can be larger than the one
/// given; a lake that does not grow has no way out there, and no outflow.
pub(crate) fn run<S: PourSource>(
    tiles: &mut Tiles<S>,
    settings: &PourSettings,
    (print, under, dips): Poured,
    flow: f64,
    source: Option<(i32, i32)>,
    grows: bool,
) -> (Footprint, Option<Stream>) {
    let (width, depth) = (stream_width(flow), stream_depth(flow) as f32);
    tiles.mark_lake(&under);
    let mut chain = vec![Body { dips, under, print, runs: 0, fixed: !grows }];
    let mut out = Way::default();
    let mut end = None;
    if let Some(path) = spill(tiles, &chain[0]) {
        end = Some(out.follow(tiles, settings, &mut chain, path, flow));
    }
    let lake = chain.remove(0).print;

    let mut into = Way::default();
    let mut inflow = Vec::new();
    if let Some((i, j)) = source.filter(|&(i, j)| tiles.state(i, j) & LAKE == 0) {
        let path = vec![(i, j, tiles.ground(i, j))];
        into.follow(tiles, settings, &mut inflow, path, flow);
    }

    let meters = settings.meters_per_sample;
    let smoothed = |way: &Way| -> Vec<Vec<StreamPoint>> { way.runs.iter().filter(|r| r.len() > 1).map(|r| smooth(r, meters)).collect() };
    let mut outflow = smoothed(&out);
    let mut intoflow = smoothed(&into);
    for run in outflow.iter_mut().chain(intoflow.iter_mut()) {
        meander(tiles, run, width.max(MIN_DRAWN_WIDTH), meters);
    }
    let end = match end {
        Some(end) if !out.runs.is_empty() => end,
        _ => StreamEnd::Held,
    };
    if matches!(end, StreamEnd::Steps | StreamEnd::Ponds) {
        taper(&mut outflow);
    }
    let runs: Vec<Vec<StreamPoint>> = intoflow.into_iter().chain(outflow).collect();
    if runs.is_empty() {
        return (lake, None);
    }
    let ponds = inflow.into_iter().chain(chain).map(|b| b.print).filter(|p| p.samples > 0).collect();
    (lake, Some(Stream { flow, width, depth: depth as f64, runs, ponds, end }))
}

// Water a stream fills: its footprint, samples under water, the dips it
// filled, how many of the stream's runs led into it, and whether it keeps
// its footprint when water fills back into it.
struct Body {
    dips: Vec<(i32, i32)>,
    under: Vec<(i32, i32)>,
    print: Footprint,
    runs: usize,
    fixed: bool,
}

// The head of the run out of `body`, where it spills onto dry ground.
fn spill<S: PourSource>(tiles: &mut Tiles<S>, body: &Body) -> Option<Vec<(i32, i32, f32)>> {
    let print = &body.print;
    let outlet = print.outlet.filter(|o| !o.water && print.limit == Limit::Outlet)?;
    Some(head(tiles, (outlet.i, outlet.j), print.level as f32))
}

// The runs of a stream as it is followed, and the steps and floods spent.
#[derive(Default)]
struct Way {
    runs: Vec<Vec<(i32, i32, f32)>>,
    steps: usize,
    floods: usize,
}

impl Way {
    // Follows the water from the end of `path` to the lowest neighbouring
    // sample until it meets other water or a limit. A dip fills as a pond
    // with `flow`, pushed onto `chain`, and the water carries on from its
    // outlet. A pond that fills back into a body of `chain` joins it and the
    // bodies after it, dropping the runs between them. Into a fixed body, the
    // water from it has no way out: its runs and the bodies after it go, and
    // it ends there.
    fn follow<S: PourSource>(
        &mut self,
        tiles: &mut Tiles<S>,
        settings: &PourSettings,
        chain: &mut Vec<Body>,
        mut path: Vec<(i32, i32, f32)>,
        flow: f64,
    ) -> StreamEnd {
        loop {
            let &(i, j, _) = path.last().expect("a run has a head");
            let here = tiles.ground(i, j);
            // Step to the neighbour down the steepest slope. Compare the drop
            // per unit of distance: a diagonal neighbour is √2 away.
            let mut next = None;
            let mut low = here;
            let mut steepest = 0.0f32;
            for (di, dj) in NEIGHBOURS {
                let g = tiles.ground(i + di, j + dj);
                let slope = if di != 0 && dj != 0 { (here - g) * std::f32::consts::FRAC_1_SQRT_2 } else { here - g };
                if slope > steepest {
                    steepest = slope;
                    low = g;
                    next = Some((i + di, j + dj));
                }
            }
            if let Some((ni, nj)) = next {
                let state = tiles.state(ni, nj);
                if state & WATER != 0 {
                    path.push((ni, nj, low));
                    self.runs.push(path);
                    return if state & SEA != 0 { StreamEnd::Sea } else { StreamEnd::Lake };
                }
                path.push((ni, nj, low));
                if state & LAKE != 0 {
                    self.runs.push(path);
                    return StreamEnd::Lake;
                }
                self.steps += 1;
                if self.steps >= STREAM_STEPS {
                    self.runs.push(path);
                    return StreamEnd::Steps;
                }
                continue;
            }

            self.runs.push(path);
            let mut dips = vec![(i, j)];
            let mut runs = self.runs.len();
            let (print, under) = loop {
                if self.floods >= STREAM_PONDS {
                    return StreamEnd::Ponds;
                }
                self.floods += 1;
                tiles.clear_flood();
                let start = lowest_dip(tiles, &dips);
                let (print, under) = flood(tiles, settings, start, flow, &dips);
                let back = print
                    .outlet
                    .filter(|o| print.limit == Limit::Outlet && o.water && !o.sea)
                    .and_then(|o| chain.iter().position(|b| b.under.contains(&(o.i, o.j))));
                let Some(k) = back else {
                    break (print, under);
                };
                runs = chain[k].runs;
                if chain[k].fixed {
                    for dropped in chain.drain(k + 1..) {
                        tiles.unmark_lake(&dropped.under);
                    }
                    self.runs.truncate(runs);
                    return StreamEnd::Lake;
                }
                for joined in chain.drain(k..) {
                    tiles.unmark_lake(&joined.under);
                    dips.extend(joined.dips);
                }
                self.runs.truncate(runs);
            };
            tiles.mark_lake(&under);
            let (limit, level, outlet) = (print.limit, print.level as f32, print.outlet);
            chain.push(Body { dips, under, print, runs, fixed: false });
            path = match outlet {
                Some(o) if limit == Limit::Outlet && !o.water => head(tiles, (o.i, o.j), level),
                Some(o) if limit == Limit::Outlet => return if o.sea { StreamEnd::Sea } else { StreamEnd::Lake },
                _ => return StreamEnd::Pond,
            };
        }
    }
}

// A run's first points: the sample the water spilled from, beside the outlet,
// at the lake's level, so the stream leaves the water's edge, then the outlet.
fn head<S: PourSource>(tiles: &mut Tiles<S>, (i, j): (i32, i32), level: f32) -> Vec<(i32, i32, f32)> {
    let ground = tiles.ground(i, j);
    let mut path = Vec::with_capacity(64);
    let lake = NEIGHBOURS.iter().map(|&(di, dj)| (i + di, j + dj)).find(|&(a, b)| tiles.state(a, b) & (ADDED | LAKE) != 0);
    if let Some((a, b)) = lake {
        path.push((a, b, level));
    }
    path.push((i, j, ground.min(level)));
    path
}

// Swings `run` side to side in bends, `width` across:
// wider on flatter ground, none at its ends, and pulled back toward the path
// where the ground beside it would bury or strand the water.
fn meander<S: PourSource>(tiles: &mut Tiles<S>, run: &mut [StreamPoint], width: f64, meters: f64) {
    let n = run.len();
    if n < 3 {
        return;
    }
    let mut along = vec![0.0; n];
    for k in 1..n {
        along[k] = along[k - 1] + ((run[k].x - run[k - 1].x) as f64).hypot((run[k].z - run[k - 1].z) as f64);
    }
    let length = along[n - 1];
    let bend = (MEANDER_PER_WIDTH * width).max(MIN_MEANDER).min(length);
    let ease = (bend / 4.0).min(length / 3.0);
    if ease <= 0.0 {
        return;
    }
    let seed = (run[0].x.to_bits() as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (run[0].z.to_bits() as u64).wrapping_mul(0xc2b2_ae3d_27d4_eb4f);
    let phase = |k: u32| ((seed >> (k * 16)) & 0xffff) as f64 / 65536.0 * std::f64::consts::TAU;
    let wave = std::f64::consts::TAU / bend;

    let mut swing = vec![0.0; n];
    let mut side = vec![(0.0, 0.0); n];
    for k in 0..n {
        let (prev, next) = (run[k.saturating_sub(1)], run[(k + 1).min(n - 1)]);
        let (tx, tz) = ((next.x - prev.x) as f64, (next.z - prev.z) as f64);
        let span = tx.hypot(tz);
        if span <= 0.0 {
            continue;
        }
        side[k] = (-tz / span, tx / span);
        let drop = (prev.surface - next.surface) as f64 / span;
        let s = along[k];
        let ends = smoothstep(s, 0.0, ease) * smoothstep(length - s, 0.0, ease);
        let flat = 1.0 - (1.0 - MEANDER_STEEP_SHARE) * smoothstep(drop, MEANDER_FLAT, MEANDER_STEEP);
        let shape = 0.75 * (wave * s + phase(0)).sin() + 0.25 * (wave * 2.3 * s + phase(1)).sin();
        let grow = 0.7 + 0.3 * (wave * 0.37 * s + phase(2)).sin();
        swing[k] = MEANDER_SWING * bend * shape * grow * ends * flat;
    }

    let mut kept = vec![1.0f64; n];
    for k in 0..n {
        let surface = run[k].surface as f64;
        let fits = |tiles: &mut Tiles<S>, t: f64| {
            let (x, z) = (run[k].x as f64 + side[k].0 * swing[k] * t, run[k].z as f64 + side[k].1 * swing[k] * t);
            let ground = ground_at(tiles, x / meters, -z / meters);
            ground <= surface + MEANDER_RISE && ground >= surface - MEANDER_FALL
        };
        kept[k] = [1.0, 0.75, 0.5, 0.25].into_iter().find(|&t| fits(tiles, t)).unwrap_or(0.0);
    }
    let window = |k: usize| k.saturating_sub(MEANDER_EASE)..(k + MEANDER_EASE + 1).min(n);
    let least: Vec<f64> = (0..n).map(|k| kept[window(k)].iter().copied().fold(1.0, f64::min)).collect();
    for k in 0..n {
        let range = window(k);
        let count = range.len() as f64;
        let t = least[range].iter().sum::<f64>() / count;
        run[k].x += (side[k].0 * swing[k] * t) as f32;
        run[k].z += (side[k].1 * swing[k] * t) as f32;
    }
}

// Ground at sample-space (fi, fj), bilinear.
fn ground_at<S: PourSource>(tiles: &mut Tiles<S>, fi: f64, fj: f64) -> f64 {
    let (i, j) = (fi.floor(), fj.floor());
    let (tx, ty) = (fi - i, fj - j);
    let (i, j) = (i as i32, j as i32);
    let g = |tiles: &mut Tiles<S>, a: i32, b: i32| tiles.ground(a, b) as f64;
    let top = g(tiles, i, j) * (1.0 - tx) + g(tiles, i + 1, j) * tx;
    let bottom = g(tiles, i, j + 1) * (1.0 - tx) + g(tiles, i + 1, j + 1) * tx;
    top * (1.0 - ty) + bottom * ty
}

// Shares of the flow falling from 1 at the first point to 0 at the last, by
// distance along the runs, for a stream cut short by a limit.
fn taper(runs: &mut [Vec<StreamPoint>]) {
    let length = |run: &[StreamPoint]| -> f64 { run.windows(2).map(|p| ((p[1].x - p[0].x) as f64).hypot((p[1].z - p[0].z) as f64)).sum() };
    let total: f64 = runs.iter().map(|r| length(r)).sum();
    if total <= 0.0 {
        return;
    }
    let mut along = 0.0;
    for run in runs.iter_mut() {
        for k in 0..run.len() {
            if k > 0 {
                along += ((run[k].x - run[k - 1].x) as f64).hypot((run[k].z - run[k - 1].z) as f64);
            }
            run[k].share = (1.0 - along / total).max(0.0) as f32;
        }
    }
}

// World points along a run of (i, j, surface) samples, each averaged over
// `SMOOTHING` samples either side, fewer toward the ends so the ends stay put.
// Surfaces never rise along the run.
fn smooth(run: &[(i32, i32, f32)], meters: f64) -> Vec<StreamPoint> {
    let n = run.len();
    let mut points = Vec::with_capacity(n);
    let mut lowest = f32::INFINITY;
    for k in 0..n {
        let r = SMOOTHING.min(k).min(n - 1 - k);
        let window = &run[k - r..=k + r];
        let count = window.len() as f64;
        let (mut i, mut j, mut surface) = (0.0, 0.0, 0.0);
        for &(a, b, s) in window {
            i += a as f64;
            j += b as f64;
            surface += s as f64;
        }
        lowest = lowest.min((surface / count) as f32);
        points.push(StreamPoint { x: (i / count * meters) as f32, z: (-j / count * meters) as f32, surface: lowest, share: 1.0 });
    }
    points
}

/// The streams across a square of samples: one texel per LOD-0 sample.
pub struct StreamMap {
    pub size: usize,
    /// 0..255: how much of the texel is stream, softened at the banks.
    pub coverage: Vec<u8>,
    /// World height of the nearest stream's surface; 0 where none reaches.
    pub surface: Vec<f32>,
    /// The nearest stream's direction downstream in world (x, z), snorm.
    pub flow: Vec<i8>,
    /// 0..255: how wet the ground is, within its line's `wet` of the water and
    /// `BANK_RISE` above it. 0 without heights.
    pub wet: Vec<u8>,
    /// Whether any texel holds stream or wet ground.
    pub any: bool,
}

impl StreamMap {
    /// The streams over a `size` square whose texel (x, y) is world sample
    /// (i0 + x, j0 + y). `heights`, `size`² row-major, give the wet banks.
    pub fn build(lines: &[StreamLine], size: usize, (i0, j0): (f64, f64), meters: f64, heights: Option<&[f32]>) -> Self {
        let texels = size * size;
        let mut map = StreamMap {
            size,
            coverage: vec![0; texels],
            surface: vec![0.0; texels],
            flow: vec![0; texels * 2],
            wet: vec![0; texels],
            any: false,
        };
        let mut nearest = vec![f64::INFINITY; texels];
        let last = size as i64 - 1;
        for line in lines {
            let reach = line.reach();
            for (a, b) in line.segments() {
                let (ax, az, bx, bz) = (a.x as f64, a.z as f64, b.x as f64, b.z as f64);
                let (dx, dz) = (bx - ax, bz - az);
                let length2 = dx * dx + dz * dz;
                let length = length2.sqrt();
                let (ux, uz) = if length > 0.0 { (dx / length, dz / length) } else { (0.0, 0.0) };
                // World x = (i0 + x)·m, world z = −(j0 + y)·m.
                let x_of = |wx: f64| wx / meters - i0;
                let y_of = |wz: f64| -wz / meters - j0;
                let x0 = (x_of(ax.min(bx) - reach).floor() as i64).max(0);
                let x1 = (x_of(ax.max(bx) + reach).ceil() as i64).min(last);
                let y0 = (y_of(az.max(bz) + reach).floor() as i64).max(0);
                let y1 = (y_of(az.min(bz) - reach).ceil() as i64).min(last);
                for y in y0..=y1 {
                    for x in x0..=x1 {
                        let (px, pz) = ((i0 + x as f64) * meters, -(j0 + y as f64) * meters);
                        let t = if length2 > 0.0 { (((px - ax) * dx + (pz - az) * dz) / length2).clamp(0.0, 1.0) } else { 0.0 };
                        let (cx, cz) = (ax + dx * t, az + dz * t);
                        let d = (px - cx).hypot(pz - cz);
                        if d > reach {
                            continue;
                        }
                        let width = line.width_at(a.share as f64 + (b.share as f64 - a.share as f64) * t);
                        let (half, soft, wet) = (width / 2.0, bank_softness(width), bank_wet(width));
                        let s = x as usize + y as usize * size;
                        let surface = a.surface as f64 + (b.surface as f64 - a.surface as f64) * t;
                        let coverage = 1.0 - smoothstep(d, half - soft, half + soft);
                        map.coverage[s] = map.coverage[s].max((coverage * 255.0).round() as u8);
                        if let Some(h) = heights {
                            let across = 1.0 - smoothstep(d, half + wet, half + wet + WET_EDGE);
                            let rise = h[s] as f64 - surface;
                            let up = 1.0 - smoothstep(rise, BANK_RISE, BANK_RISE + BANK_FADE);
                            map.wet[s] = map.wet[s].max((across * up * 255.0).round() as u8);
                        }
                        if d - half < nearest[s] {
                            nearest[s] = d - half;
                            map.surface[s] = surface as f32;
                            map.flow[s * 2] = (ux * 127.0).round() as i8;
                            map.flow[s * 2 + 1] = (uz * 127.0).round() as i8;
                        }
                    }
                }
            }
        }
        map.any = map.coverage.iter().zip(&map.wet).any(|(&c, &w)| c > 0 || w > 0);
        map
    }

    /// The stream at texel (x, y), bilinear: (coverage 0..1, surface).
    /// Coverage 0 where none reaches.
    pub fn at(&self, x: f64, y: f64) -> (f64, f64) {
        let last = self.size as f64 - 1.0;
        let (x, y) = (x.clamp(0.0, last), y.clamp(0.0, last));
        let (x0, y0) = (x.floor().min((last - 1.0).max(0.0)) as usize, y.floor().min((last - 1.0).max(0.0)) as usize);
        let (x1, y1) = ((x0 + 1).min(self.size - 1), (y0 + 1).min(self.size - 1));
        let (tx, ty) = (x - x0 as f64, y - y0 as f64);
        let mut coverage = 0.0;
        let mut surface = 0.0;
        let mut weight = 0.0;
        for (xi, yi, w) in [(x0, y0, (1.0 - tx) * (1.0 - ty)), (x1, y0, tx * (1.0 - ty)), (x0, y1, (1.0 - tx) * ty), (x1, y1, tx * ty)] {
            let s = xi + yi * self.size;
            let c = self.coverage[s] as f64 / 255.0;
            coverage += c * w;
            if self.coverage[s] > 0 {
                surface += self.surface[s] as f64 * w;
                weight += w;
            }
        }
        (coverage, if weight > 0.0 { surface / weight } else { 0.0 })
    }
}
