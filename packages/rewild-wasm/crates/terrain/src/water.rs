//! Where a chunk's water is, how high, and what kind: the ocean from the
//! continent and the pours that reach the chunk.
//!
//! Texels sit on chunk samples every `step` samples, so neighbouring chunks
//! share their edge texels. The ocean reads the climate grid the heights read,
//! so it follows exactly the coast that shaped the ground.

use crate::climate::{ocean_coverage, ClimateGrid};
use crate::config::ContinentConfig;
use crate::lakes::{field_origin, OCEAN_BODY_ID};
use crate::pour::ChunkCoverage;
use crate::sea::{BiomeWater, BiomeWaterSample, SeaWater};
use crate::grid::sample_bilinear;
use crate::stream::{StreamLine, StreamMap};
use crate::HeightGenerator;
use std::cell::OnceCell;
use math::{fast_max, fast_min, smoothstep};

/// Water types a water map blends: one RGBA8 texel.
pub const MAX_WATER_TYPES: usize = 4;

/// Metres above a covered level the swash can run up: water shows over ground
/// below it.
pub const SWASH_REACH: f64 = 1.5;
/// Metres above a covered level within which a chunk keeps its water map for
/// the terrain's wet band, though no water shows.
pub const WET_BAND_REACH: f64 = 2.0;

/// Metres past which all water counts as open: shore distances stop here.
pub const SHORE_CAP: f64 = 255.0;

/// The wet texels of a chunk's neighbours, which the shore distance reads in
/// place of the generated water and ground. Slot `(dy + 1) * 3 + dx + 1` holds
/// the neighbour `dx` texel columns and `dy` texel rows over, as a `size` ×
/// `size` plane of `wet` with 1 where water stands; bit `slot` of `present`
/// says the plane is there.
#[derive(Clone, Copy, Default)]
pub struct NeighbourWet<'a> {
    pub wet: &'a [u8],
    pub present: u32,
}

impl NeighbourWet<'_> {
    /// Whether water stands at texel (`mx`, `my`) of the chunk's texel grid
    /// extended past its edges, or None where no neighbour plane covers it.
    fn at(&self, size: usize, mx: isize, my: isize) -> Option<bool> {
        let last = size as isize - 1;
        let side = |m: isize| if m < 0 { (-1, m + last) } else if m > last { (1, m - last) } else { (0, m) };
        let ((dx, nx), (dy, ny)) = (side(mx), side(my));
        let slot = ((dy + 1) * 3 + dx + 1) as usize;
        if slot == 4 || self.present & (1 << slot) == 0 || !(0..=last).contains(&nx) || !(0..=last).contains(&ny) {
            return None;
        }
        Some(self.wet[slot * size * size + nx as usize + ny as usize * size] != 0)
    }
}

// A lagoon's water is lake water out to this share of the way from its pin to
// the sea, then blends to sea water.
const LAGOON_BLEND_FROM: f64 = 0.2;

// A pour lies under a higher one that covers all but one in this many of its
// texels, past the first few.
const UNDER_SHARE_OUT: usize = 20;
const UNDER_SLACK: usize = 4;

pub(crate) const OCEAN_WATER: &str = "ocean";
const LAKE_WATER: &str = "lake";
const STREAM_WATER: &str = "stream";

/// A poured lake as a chunk's water reads it. Positions are samples on the
/// world grid (see `pour`).
#[derive(Clone)]
pub struct PouredWater {
    pub body_id: u32,
    /// World height of the surface.
    pub level: f64,
    /// Where the lake meets the sea, which makes it a lagoon: its water blends
    /// from lake water at `pin` to sea water there.
    pub sea: Option<(i32, i32)>,
    pub pin: (i32, i32),
    step: f64,
    /// World texel of the grid's first texel. The grid spans the covered
    /// texels and one more each side.
    origin: (i32, i32),
    width: i32,
    height: i32,
    /// 0..255 per texel.
    coverage: Vec<u8>,
    /// 1 where a covered texel lies within one texel.
    near: Vec<u8>,
}

impl PouredWater {
    /// Gathers the coverage planes of `chunks`, of `chunk_size` samples and a
    /// texel every `step`, into one grid over the lake.
    pub fn new(
        body_id: u32,
        level: f64,
        sea: Option<(i32, i32)>,
        pin: (i32, i32),
        chunk_size: usize,
        step: usize,
        chunks: &[ChunkCoverage],
    ) -> Self {
        let (span, step_i) = (chunk_size as i32 - 1, step as i32);
        let size = water_map_size(chunk_size, step);
        let texels = || {
            chunks.iter().flat_map(move |c| {
                let (i0, j0) = ((c.cx * span - span / 2) / step_i, (-c.cy * span - span / 2) / step_i);
                c.coverage.iter().enumerate().filter(|(_, &v)| v > 0).map(move |(t, &v)| {
                    let (mx, my) = ((t % size) as i32, (t / size) as i32);
                    ((i0 + mx, j0 + my), v)
                })
            })
        };
        let (mut lo, mut hi) = ((i32::MAX, i32::MAX), (i32::MIN, i32::MIN));
        for ((ti, tj), _) in texels() {
            lo = (lo.0.min(ti), lo.1.min(tj));
            hi = (hi.0.max(ti), hi.1.max(tj));
        }
        if lo.0 > hi.0 {
            lo = (0, 0);
            hi = (-1, -1);
        }
        let origin = (lo.0 - 1, lo.1 - 1);
        let (width, height) = (hi.0 - lo.0 + 3, hi.1 - lo.1 + 3);
        let mut coverage = vec![0u8; (width * height) as usize];
        let mut near = vec![0u8; (width * height) as usize];
        for ((ti, tj), v) in texels() {
            let (x, y) = (ti - origin.0, tj - origin.1);
            coverage[(x + y * width) as usize] = v;
            for ny in y - 1..=y + 1 {
                for nx in x - 1..=x + 1 {
                    near[(nx + ny * width) as usize] = 1;
                }
            }
        }
        Self { body_id, level, sea, pin, step: step as f64, origin, width, height, coverage, near }
    }

    /// Inclusive world texel bounds of the covered texels, as (i0, j0, i1,
    /// j1). None with none.
    pub fn covered_texels(&self) -> Option<(i32, i32, i32, i32)> {
        (self.width > 2).then(|| {
            let (i0, j0) = (self.origin.0 + 1, self.origin.1 + 1);
            (i0, j0, i0 + self.width - 3, j0 + self.height - 3)
        })
    }

    // Whether `other`, standing higher, covers nearly all of this pour: the
    // pour lies under it.
    fn under(&self, other: &PouredWater) -> bool {
        if other.level <= self.level || self.sea.is_some() || other.sea.is_some() {
            return false;
        }
        let (mut covered, mut outside) = (0usize, 0usize);
        for (t, &v) in self.coverage.iter().enumerate() {
            if v == 0 {
                continue;
            }
            let (ti, tj) = (self.origin.0 + t as i32 % self.width, self.origin.1 + t as i32 / self.width);
            if other.covers(ti, tj) {
                covered += 1;
            } else {
                outside += 1;
            }
            if outside * UNDER_SHARE_OUT > covered + outside && outside > UNDER_SLACK {
                return false;
            }
        }
        covered > 0 && outside * UNDER_SHARE_OUT <= covered + outside
    }

    // Whether the pour covers world texel (ti, tj).
    fn covers(&self, ti: i32, tj: i32) -> bool {
        self.index(ti, tj).is_some_and(|t| self.coverage[t] > 0)
    }

    // The grid index of world texel (ti, tj), or None outside the grid.
    fn index(&self, ti: i32, tj: i32) -> Option<usize> {
        let (x, y) = (ti - self.origin.0, tj - self.origin.1);
        (x >= 0 && y >= 0 && x < self.width && y < self.height).then(|| (x + y * self.width) as usize)
    }

    /// The coverage at world sample (i, j), bilinear between texels, and
    /// whether a covered texel lies within one texel of the point: the level
    /// reaches that far, so the filtered surface does not sag toward the next
    /// level at the shore.
    fn at(&self, i: f64, j: f64) -> (f64, bool) {
        let (fi, fj) = (i / self.step, j / self.step);
        let (ti, tj) = (fi.floor() as i32, fj.floor() as i32);
        let (x, y) = (ti - self.origin.0, tj - self.origin.1);
        if x < -1 || y < -1 || x >= self.width || y >= self.height {
            return (0.0, false);
        }
        let corners = [(ti, tj), (ti + 1, tj), (ti, tj + 1), (ti + 1, tj + 1)].map(|(a, b)| self.index(a, b));
        if !corners.iter().any(|c| c.is_some_and(|t| self.near[t] != 0)) {
            return (0.0, false);
        }
        let value = |c: Option<usize>| c.map_or(0.0, |t| self.coverage[t] as f64 / 255.0);
        let (tx, ty) = (fi - ti as f64, fj - tj as f64);
        let top = value(corners[0]) * (1.0 - tx) + value(corners[1]) * tx;
        let bottom = value(corners[2]) * (1.0 - tx) + value(corners[3]) * tx;
        (top * (1.0 - ty) + bottom * ty, true)
    }

    // Share of the way from the pin to the sea at world sample (i, j). The
    // sea's own pour is sea water throughout.
    fn toward_sea(&self, i: f64, j: f64) -> f64 {
        if self.body_id == OCEAN_BODY_ID {
            return 1.0;
        }
        let Some((si, sj)) = self.sea else {
            return 0.0;
        };
        let (pi, pj) = (self.pin.0 as f64, self.pin.1 as f64);
        let reach = (si as f64 - pi).hypot(sj as f64 - pj).max(1.0);
        (i - pi).hypot(j - pj) / reach
    }
}

/// The water a chunk is built from beside the ocean: the pours that reach it
/// or its neighbours, and the streams that run from them.
#[derive(Default)]
pub struct ChunkWater {
    pub pours: Vec<PouredWater>,
    pub streams: Vec<StreamLine>,
}

/// The water at one point.
#[derive(Clone, Copy, Debug, Default)]
pub struct WaterPoint {
    /// 0..1. Water shows where it is above zero and the ground is below the
    /// level.
    pub coverage: f64,
    /// World height of the surface.
    pub level: f64,
    /// The ocean's coverage.
    pub ocean: f64,
    /// The body that owns the point.
    pub body_id: u32,
    /// Weights over the climate's water palette.
    pub types: [f64; MAX_WATER_TYPES],
}

// `pours` less those lying under a higher one, which fills them.
fn unsubmerged(pours: Vec<PouredWater>) -> Vec<PouredWater> {
    let keep: Vec<bool> = pours.iter().map(|p| !pours.iter().any(|o| p.under(o))).collect();
    pours.into_iter().zip(keep).filter_map(|(p, k)| k.then_some(p)).collect()
}

fn water_type(names: &[String], name: &str) -> Option<usize> {
    names.iter().position(|n| n == name).filter(|&i| i < MAX_WATER_TYPES)
}

/// The water of one chunk: the ocean from the continent and the pours that
/// reach it.
pub struct WaterSampler {
    pours: Vec<PouredWater>,
    streams: Vec<StreamLine>,
    stream_map: OnceCell<StreamMap>,
    size: usize,
    meters_per_sample: f64,
    continent: Option<ContinentConfig>,
    grid: ClimateGrid,
    sea_level: f64,
    origin: (f64, f64),
    ocean_type: Option<usize>,
    lake_type: Option<usize>,
    stream_type: Option<usize>,
    /// The chunk's LOD-0 heights, where known.
    heights: Option<Vec<f32>>,
}

impl WaterSampler {
    /// The sampler for a `chunk_size` chunk at chunk offset (`offset_x`,
    /// `offset_y`).
    pub fn new(ground: &HeightGenerator, chunk_size: usize, offset_x: f64, offset_y: f64, water: ChunkWater) -> Self {
        let climate = ground.climate();
        let names: Vec<String> = climate.water.iter().map(|w| w.name.clone()).collect();
        let origin = field_origin(chunk_size, chunk_size, offset_x, offset_y);
        Self {
            pours: unsubmerged(water.pours),
            streams: water.streams,
            stream_map: OnceCell::new(),
            size: chunk_size,
            meters_per_sample: ground.meters_per_sample(),
            continent: climate.continent.clone(),
            grid: ground.climate_grid(origin.0, origin.1, chunk_size, chunk_size),
            sea_level: ground.sea_level(),
            origin,
            ocean_type: water_type(&names, OCEAN_WATER),
            lake_type: water_type(&names, LAKE_WATER),
            stream_type: water_type(&names, STREAM_WATER),
            heights: None,
        }
    }

    /// The sampler over the chunk's LOD-0 `heights`, which end a pour's water
    /// where the ground falls away past its outlet, and give a point shared
    /// by two pours to the one standing above it.
    pub fn on_ground(mut self, heights: &[f32]) -> Self {
        self.heights = Some(heights.to_vec());
        self
    }

    /// False when no point of the chunk can hold water: no pour or stream
    /// reaches it and the ocean stops short of it.
    pub fn may_have_water(&self) -> bool {
        if !self.pours.is_empty() || !self.streams.is_empty() {
            return true;
        }
        match (&self.continent, self.ocean_type) {
            (Some(c), Some(_)) => ocean_coverage(c, self.grid.bounds().0.continent) > 0.0,
            _ => false,
        }
    }

    /// No surface `sample_with_streams` gives stands above this.
    pub fn highest_level(&self) -> f64 {
        let mut level = self.pours.iter().map(|p| p.level).fold(self.sea_level, f64::max);
        if !self.streams.is_empty() {
            level = self.stream_map().surface.iter().map(|&s| s as f64).fold(level, f64::max);
        }
        level
    }

    /// The sea level where every surface `sample_with_streams` gives stands
    /// at it: no pour or stream reaches the chunk.
    pub fn only_sea_level(&self) -> Option<f64> {
        (self.pours.is_empty() && self.streams.is_empty()).then_some(self.sea_level)
    }

    fn stream_map(&self) -> &StreamMap {
        self.stream_map.get_or_init(|| {
            let start = (self.origin.0 + 0.5, self.origin.1 + 0.5);
            StreamMap::build(&self.streams, self.size, start, self.meters_per_sample, None)
        })
    }

    // The ground at chunk sample (x, y).
    fn ground(&self, heights: &[f32], x: f64, y: f64) -> f64 {
        sample_bilinear(heights, self.size, x, y)
    }

    // `pour`'s level at chunk sample (x, y), blended between its texels as the
    // water map is. A texel it does not cover over ground below its level lies
    // past the outlet, and takes a level as far under the ground as the ground
    // is under the pour's, so the blend meets the ground before the drop.
    fn level_of(&self, pour: &PouredWater, heights: &[f32], x: f64, y: f64) -> f64 {
        let (i, j) = (x + self.origin.0 + 0.5, y + self.origin.1 + 0.5);
        let (fi, fj) = (i / pour.step, j / pour.step);
        let (ti, tj) = (fi.floor() as i32, fj.floor() as i32);
        let (tx, ty) = (fi - ti as f64, fj - tj as f64);
        let corners = [(ti, tj, (1.0 - tx) * (1.0 - ty)), (ti + 1, tj, tx * (1.0 - ty)), (ti, tj + 1, (1.0 - tx) * ty), (ti + 1, tj + 1, tx * ty)];
        let mut level = 0.0;
        for (a, b, w) in corners {
            if w <= 0.0 {
                continue;
            }
            let ground = self.ground(heights, a as f64 * pour.step - self.origin.0 - 0.5, b as f64 * pour.step - self.origin.1 - 0.5);
            let corner = if pour.covers(a, b) || ground >= pour.level { pour.level } else { 2.0 * ground - pour.level };
            level += corner * w;
        }
        level
    }

    // The ocean's coverage at chunk sample (x, y), with an ocean type.
    fn ocean_at(&self, x: f64, y: f64) -> f64 {
        match (&self.continent, self.ocean_type) {
            (Some(c), Some(_)) => ocean_coverage(c, self.grid.at(x + self.origin.0, y + self.origin.1).continent),
            _ => 0.0,
        }
    }

    /// The water at chunk sample (x, y), in 0..chunk_size - 1.
    pub fn sample(&self, x: f64, y: f64) -> WaterPoint {
        let mut water = WaterPoint { level: self.sea_level, body_id: OCEAN_BODY_ID, ..Default::default() };
        let (i, j) = (x + self.origin.0 + 0.5, y + self.origin.1 + 0.5);
        // The pour covering the point most owns it; where none covers it, the
        // lowest near enough lends its level to the shore, so the blend toward
        // another body's texels never rises over the ground between them. Of
        // pours covering it alike, one standing above the ground beats one
        // that does not, then the lower.
        let ground = self.heights.as_deref().map(|h| self.ground(h, x, y));
        let stands = |pour: &PouredWater| ground.is_none_or(|g| pour.level > g);
        let mut owner: Option<(&PouredWater, f64)> = None;
        for pour in &self.pours {
            let (coverage, near) = pour.at(i, j);
            let wins = |(best, held): (&PouredWater, f64)| {
                coverage > held
                    || coverage == held
                        && if coverage > 0.0 {
                            (stands(pour), -pour.level) > (stands(best), -best.level)
                        } else {
                            pour.level < best.level
                        }
            };
            if near && owner.is_none_or(wins) {
                owner = Some((pour, coverage));
            }
        }
        if let Some((pour, coverage)) = owner {
            water.level = match (&self.heights, pour.sea) {
                (Some(h), None) => self.level_of(pour, h, x, y),
                _ => pour.level,
            };
            water.body_id = pour.body_id;
            if pour.sea.is_some() {
                self.lagoon(x, y, pour.toward_sea(i, j), coverage, &mut water);
            } else if coverage > 0.0 {
                water.coverage = coverage;
                if let Some(t) = self.lake_type {
                    water.types[t] = 1.0;
                }
            }
            return water;
        }

        if self.continent.is_none() || self.ocean_type.is_none() {
            return water;
        }
        let coverage = self.ocean_at(x, y);
        water.ocean = coverage;
        if coverage > 0.0 {
            water.coverage = coverage;
            water.types[self.ocean_type.unwrap()] = 1.0;
        }
        water
    }

    /// The water at chunk sample (x, y) with the streams over it: a stream
    /// owns the point where it covers it and stands above any other water.
    pub fn sample_with_streams(&self, x: f64, y: f64) -> WaterPoint {
        let mut water = self.sample(x, y);
        if self.streams.is_empty() {
            return water;
        }
        let (coverage, surface) = self.stream_map().at(x, y);
        if coverage <= 0.0 || (water.coverage > 0.0 && water.level >= surface) {
            return water;
        }
        water.coverage = coverage;
        water.level = surface;
        water.ocean = 0.0;
        water.types = [0.0; MAX_WATER_TYPES];
        if let Some(t) = self.stream_type {
            water.types[t] = 1.0;
        }
        water
    }

    // A lagoon shares the sea's level, so where the two overlap the water is
    // one surface: covered by either, owned by the lagoon while it covers the
    // point, and blending from lake water at the pin to sea water toward the
    // sea. `d` is the share of the way from the pin to the sea.
    fn lagoon(&self, x: f64, y: f64, d: f64, lake_coverage: f64, water: &mut WaterPoint) {
        let ocean = self.ocean_at(x, y);
        water.ocean = ocean;
        if lake_coverage <= 0.0 {
            water.body_id = OCEAN_BODY_ID;
        }
        let coverage = fast_max(lake_coverage, ocean);
        if coverage <= 0.0 {
            return;
        }
        water.coverage = coverage;
        let to_sea = if lake_coverage > 0.0 { smoothstep(d, LAGOON_BLEND_FROM, 1.0) } else { 1.0 };
        if let Some(t) = self.lake_type {
            water.types[t] = 1.0 - to_sea;
        }
        if let Some(t) = self.ocean_type {
            water.types[t] += to_sea;
        }
    }
}

/// A chunk's water per texel before the terrain is consulted.
pub struct ResolvedWater {
    pub size: usize,
    pub step: usize,
    /// 0..255.
    pub coverage: Vec<u8>,
    /// World height of the surface.
    pub levels: Vec<f64>,
    /// RGBA8 palette weights, written where coverage > 0.
    pub type_weights: Vec<u8>,
    pub body_ids: Vec<u32>,
    pub covered: bool,
}

/// The texels across a chunk of `chunk_size` samples, one every `step`.
pub fn water_map_size(chunk_size: usize, step: usize) -> usize {
    (chunk_size - 1) / step + 1
}

/// The water of a chunk at chunk offset (`offset_x`, `offset_y`). Needs no
/// heights of its own, so it resolves for chunks that are not loaded.
pub fn resolve(
    ground: &HeightGenerator,
    chunk_size: usize,
    step: usize,
    offset_x: f64,
    offset_y: f64,
    water: ChunkWater,
) -> ResolvedWater {
    resolve_sampled(WaterSampler::new(ground, chunk_size, offset_x, offset_y, water), step)
}

// The water of `sampler`'s chunk, one texel every `step` samples.
fn resolve_sampled(sampler: WaterSampler, step: usize) -> ResolvedWater {
    let size = water_map_size(sampler.size, step);
    let texels = size * size;
    let mut coverage = vec![0u8; texels];
    let mut levels = vec![0.0; texels];
    let mut type_weights = vec![0u8; texels * 4];
    let mut body_ids = vec![0u32; texels];
    let mut covered = false;
    for my in 0..size {
        for mx in 0..size {
            let t = mx + my * size;
            let water = sampler.sample((mx * step) as f64, (my * step) as f64);
            let value = (water.coverage * 255.0).round() as u8;
            coverage[t] = value;
            levels[t] = water.level;
            body_ids[t] = water.body_id;
            if value > 0 {
                covered = true;
                for (c, &w) in water.types.iter().enumerate() {
                    type_weights[t * 4 + c] = (w * 255.0).round() as u8;
                }
            }
        }
    }
    ResolvedWater { size, step, coverage, levels, type_weights, body_ids, covered }
}

/// A chunk's water map. Levels and heights are f16 bits relative to the
/// chunk's lowest level, which keeps them precise near the waterline at any
/// world height.
pub struct WaterMap {
    pub water: ResolvedWater,
    pub base_level: f64,
    pub max_level: f64,
    /// Whether water shows anywhere. False keeps the map for the terrain's
    /// wet band alone.
    pub shows: bool,
    /// Water surface height − base level.
    pub level: Vec<u16>,
    /// Terrain height − base level.
    pub heights: Vec<u16>,
    /// The first texel each covering body owns, in texel order.
    pub body_texels: Vec<u32>,
    /// Metres from each texel to the nearest dry texel, up to `SHORE_CAP`. 0
    /// where the texel is dry.
    pub shore: Vec<u8>,
    /// 1 where water stands at the texel: covered, over ground below the
    /// level. What a neighbour reads through `NeighbourWet`.
    pub wet: Vec<u8>,
    /// RGBA8 weights over the sea's tints. Clear water takes what they leave.
    pub tint_weights: Vec<u8>,
    /// 0..255: scale on the surf's strength, 255 for full surf.
    pub surf: Vec<u8>,
    /// RGBA8: how much of the surface each of the climate's water covers
    /// covers.
    pub cover_weights: Vec<u8>,
}

/// The water map of a chunk with LOD-0 `heights`, or None when the ground
/// everywhere stands `WET_BAND_REACH` or more above the covered levels.
/// `neighbours` are the wet texels of loaded neighbours, for the shore
/// distance.
#[allow(clippy::too_many_arguments)]
pub fn build_map(
    ground: &HeightGenerator,
    chunk_size: usize,
    step: usize,
    offset_x: f64,
    offset_y: f64,
    heights: &[f32],
    water: ChunkWater,
    neighbours: NeighbourWet,
) -> Option<WaterMap> {
    let climate = ground.climate();
    if climate.continent.is_none() && water.pours.is_empty() {
        return None;
    }
    let pours = water.pours.clone();
    let sampler = WaterSampler::new(ground, chunk_size, offset_x, offset_y, water).on_ground(heights);
    let water = resolve_sampled(sampler, step);
    if !water.covered {
        return None;
    }
    let size = water.size;
    let texels = size * size;

    // Water shows where a covered texel's footprint dips below its level, or
    // where the swash can run over it. The footprint reaches half a step
    // either side, so no full-resolution hollow is missed between texels.
    let reach = step / 2;
    let (mut shows, mut near) = (false, false);
    let (mut base_level, mut max_level) = (f64::INFINITY, f64::NEG_INFINITY);
    for my in 0..size {
        for mx in 0..size {
            let t = mx + my * size;
            if water.coverage[t] == 0 {
                continue;
            }
            let level = water.levels[t];
            base_level = base_level.min(level);
            max_level = max_level.max(level);
            if shows {
                continue;
            }
            let (x0, x1) = ((mx * step).saturating_sub(reach), (mx * step + reach).min(chunk_size - 1));
            let (y0, y1) = ((my * step).saturating_sub(reach), (my * step + reach).min(chunk_size - 1));
            'footprint: for y in y0..=y1 {
                for x in x0..=x1 {
                    let height = heights[x + y * chunk_size] as f64;
                    if height < level + WET_BAND_REACH {
                        near = true;
                    }
                    if height < level + SWASH_REACH {
                        shows = true;
                        break 'footprint;
                    }
                }
            }
        }
    }
    if !near {
        return None;
    }

    let mut body_texels = Vec::new();
    let mut seen: Vec<u32> = Vec::new();
    for t in 0..texels {
        let id = water.body_ids[t];
        if water.coverage[t] == 0 || seen.contains(&id) {
            continue;
        }
        seen.push(id);
        body_texels.push(t as u32);
    }

    let mut level = vec![0u16; texels];
    let mut relative = vec![0u16; texels];
    for my in 0..size {
        for mx in 0..size {
            let t = mx + my * size;
            level[t] = to_f16(water.levels[t] - base_level);
            relative[t] = to_f16(heights[mx * step + my * step * chunk_size] as f64 - base_level);
        }
    }

    let mut wet = vec![0u8; texels];
    for my in 0..size {
        for mx in 0..size {
            let t = mx + my * size;
            let height = heights[mx * step + my * step * chunk_size] as f64;
            wet[t] = (water.coverage[t] > 0 && height < water.levels[t]) as u8;
        }
    }
    let shore = shore_distance(ground, chunk_size, step, offset_x, offset_y, &wet, &water, pours, neighbours);
    let BiomeWaterMaps { tints: tint_weights, surf, covers: cover_weights } =
        biome_water(ground, chunk_size, step, offset_x, offset_y, heights, &water, &shore);
    Some(WaterMap {
        water,
        base_level,
        max_level,
        shows,
        level,
        heights: relative,
        body_texels,
        shore,
        wet,
        tint_weights,
        surf,
        cover_weights,
    })
}

/// Metres of water a covered texel counts at least: ground the swash runs
/// over takes the tint of the shallowest water, so a tint reaches the edge.
const TINT_MIN_DEPTH: f64 = 0.05;

/// What the biomes do to a chunk's water, per texel.
struct BiomeWaterMaps {
    /// RGBA8 weights over the sea's tints.
    tints: Vec<u8>,
    /// 0..255 scale on the surf.
    surf: Vec<u8>,
    /// RGBA8 weights over the climate's water covers.
    covers: Vec<u8>,
}

/// What the biomes do to a chunk's water, per texel: no tint, full surf and
/// no cover where no biome changes them. Texels are on world samples, as the
/// splat map's are, so neighbouring chunks agree on their shared edge.
#[allow(clippy::too_many_arguments)]
fn biome_water(
    ground: &HeightGenerator,
    chunk_size: usize,
    step: usize,
    offset_x: f64,
    offset_y: f64,
    heights: &[f32],
    water: &ResolvedWater,
    shore: &[u8],
) -> BiomeWaterMaps {
    let size = water.size;
    let mut maps =
        BiomeWaterMaps { tints: vec![0u8; size * size * 4], surf: vec![255u8; size * size], covers: vec![0u8; size * size * 4] };
    let climate = ground.climate();
    let Some(mut biome_water) = BiomeWater::new(climate, ground.seed()) else {
        return maps;
    };
    let x_start = offset_x - chunk_size as f64 / 2.0;
    let y_start = -offset_y - chunk_size as f64 / 2.0;
    let grid = ground.climate_grid(x_start, y_start, chunk_size, chunk_size);
    let mut types = [0.0; MAX_WATER_TYPES];
    let mut sample = BiomeWaterSample::default();
    for my in 0..size {
        for mx in 0..size {
            let t = mx + my * size;
            if water.coverage[t] == 0 {
                continue;
            }
            let (x, y) = (mx * step, my * step);
            let depth = water.levels[t] - heights[x + y * chunk_size] as f64;
            for (c, w) in types.iter_mut().enumerate() {
                *w = water.type_weights[t * 4 + c] as f64 / 255.0;
            }
            let at = SeaWater {
                depth: fast_max(depth, TINT_MIN_DEPTH),
                coverage: water.coverage[t] as f64 / 255.0,
                shore: shore[t] as f64,
                types: &types,
            };
            let (wx, wy) = (x_start + x as f64, y_start + y as f64);
            biome_water.sample(climate, ground.simplex(), &grid.at(wx, wy), &at, wx, wy, &mut sample);
            maps.surf[t] = (sample.surf * 255.0).round() as u8;
            for c in 0..4 {
                maps.tints[t * 4 + c] = (sample.tints[c] * 255.0).round() as u8;
                maps.covers[t * 4 + c] = (sample.covers[c] * 255.0).round() as u8;
            }
        }
    }
    maps
}

/// Metres from each texel of a chunk to the nearest dry texel, capped at
/// `SHORE_CAP`. Dry ground in neighbouring chunks counts: an apron a cap wide
/// is read around the chunk, only as far as a texel's distance could reach
/// past the chunk's edge. It reads a neighbour's own wet texels where
/// `neighbours` has them, else the ocean, `pours` and un-eroded ground.
#[allow(clippy::too_many_arguments)]
fn shore_distance(
    ground: &HeightGenerator,
    chunk_size: usize,
    step: usize,
    offset_x: f64,
    offset_y: f64,
    wet: &[u8],
    water: &ResolvedWater,
    pours: Vec<PouredWater>,
    neighbours: NeighbourWet,
) -> Vec<u8> {
    let size = water.size;
    let texel = step as f64 * ground.meters_per_sample();
    let dist_of = |w: u8| if w != 0 { SHORE_CAP } else { 0.0 };
    let mut dist: Vec<f64> = wet.iter().map(|&w| dist_of(w)).collect();
    if !wet.iter().any(|&w| w != 0) {
        return vec![0; size * size];
    }
    chamfer(&mut dist, size, texel);

    // Texels of apron each side must read: a texel's distance reaches past
    // an edge only as far as it exceeds its distance to that edge.
    let apron = (SHORE_CAP / texel).ceil() as usize;
    let mut reach = [0usize; 4];
    for my in 0..size {
        for mx in 0..size {
            let d = dist[mx + my * size];
            if d == 0.0 {
                continue;
            }
            let beyond = |edge: usize| {
                let k = (d / texel).ceil() as usize;
                k.saturating_sub(edge + 1).min(apron)
            };
            reach[0] = reach[0].max(beyond(mx));
            reach[1] = reach[1].max(beyond(size - 1 - mx));
            reach[2] = reach[2].max(beyond(my));
            reach[3] = reach[3].max(beyond(size - 1 - my));
        }
    }
    if reach.iter().any(|&r| r > 0) {
        let wide = size + 2 * apron;
        let field = chunk_size + 2 * apron * step;
        let mut wide_dist = vec![SHORE_CAP; wide * wide];
        let origin = field_origin(field, field, offset_x, offset_y);
        let mut sampler: Option<WaterSampler> = None;
        let mut pours = Some(pours);
        let (x0, x1) = (apron - reach[0], apron + size + reach[1]);
        let (y0, y1) = (apron - reach[2], apron + size + reach[3]);
        for wy in y0..y1 {
            for wx in x0..x1 {
                let w = wx + wy * wide;
                let inside = (apron..apron + size).contains(&wx) && (apron..apron + size).contains(&wy);
                if inside {
                    let t = (wx - apron) + (wy - apron) * size;
                    if dist[t] == 0.0 {
                        wide_dist[w] = 0.0;
                    }
                    continue;
                }
                let (mx, my) = (wx as isize - apron as isize, wy as isize - apron as isize);
                if let Some(neighbour_wet) = neighbours.at(size, mx, my) {
                    if !neighbour_wet {
                        wide_dist[w] = 0.0;
                    }
                    continue;
                }
                let (x, y) = ((wx * step) as f64, (wy * step) as f64);
                let sampler = sampler.get_or_insert_with(|| {
                    let water = ChunkWater { pours: pours.take().unwrap_or_default(), streams: Vec::new() };
                    WaterSampler::new(ground, field, offset_x, offset_y, water)
                });
                let point = sampler.sample(x, y);
                if point.coverage <= 0.0 {
                    wide_dist[w] = 0.0;
                    continue;
                }
                let (u, v) = (x + origin.0, y + origin.1);
                let height = ground.height_on(&sampler.grid, u, v);
                if height >= point.level {
                    wide_dist[w] = 0.0;
                }
            }
        }
        chamfer(&mut wide_dist, wide, texel);
        for my in 0..size {
            for mx in 0..size {
                dist[mx + my * size] = wide_dist[(mx + apron) + (my + apron) * wide];
            }
        }
    }

    dist.iter().map(|&d| fast_min(d, SHORE_CAP).round() as u8).collect()
}

/// Two-pass chamfer distance in place over a `size` × `size` grid of `texel`
/// metre texels: zero texels are the sources, the rest start at their cap.
fn chamfer(dist: &mut [f64], size: usize, texel: f64) {
    let diagonal = texel * std::f64::consts::SQRT_2;
    for y in 0..size {
        for x in 0..size {
            let t = x + y * size;
            let mut d = dist[t];
            if d == 0.0 {
                continue;
            }
            if x > 0 {
                d = fast_min(d, dist[t - 1] + texel);
            }
            if y > 0 {
                d = fast_min(d, dist[t - size] + texel);
                if x > 0 {
                    d = fast_min(d, dist[t - size - 1] + diagonal);
                }
                if x + 1 < size {
                    d = fast_min(d, dist[t - size + 1] + diagonal);
                }
            }
            dist[t] = d;
        }
    }
    for y in (0..size).rev() {
        for x in (0..size).rev() {
            let t = x + y * size;
            let mut d = dist[t];
            if d == 0.0 {
                continue;
            }
            if x + 1 < size {
                d = fast_min(d, dist[t + 1] + texel);
            }
            if y + 1 < size {
                d = fast_min(d, dist[t + size] + texel);
                if x + 1 < size {
                    d = fast_min(d, dist[t + size + 1] + diagonal);
                }
                if x > 0 {
                    d = fast_min(d, dist[t + size - 1] + diagonal);
                }
            }
            dist[t] = d;
        }
    }
}

/// IEEE half-precision bits for `value` rounded to f32, then to nearest even,
/// as `toFloat16` in `float16.ts`.
pub fn to_f16(value: f64) -> u16 {
    let bits = (value as f32).to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exponent = ((bits >> 23) & 0xff) as i32;
    let mut mantissa = bits & 0x7f_ffff;

    if exponent == 0xff {
        return sign | 0x7c00 | if mantissa != 0 { 0x200 } else { 0 };
    }
    let e = exponent - 127 + 15;
    if e >= 0x1f {
        return sign | 0x7c00;
    }
    if e <= 0 {
        if e < -10 {
            return sign;
        }
        mantissa |= 0x80_0000;
        let shift = (14 - e) as u32;
        let mut half = mantissa >> shift;
        let rest = mantissa & ((1 << shift) - 1);
        let midpoint = 1 << (shift - 1);
        if rest > midpoint || (rest == midpoint && half & 1 != 0) {
            half += 1;
        }
        return sign | half as u16;
    }
    // A carry out of the mantissa rolls into the exponent, which is the
    // correct rounding up to the next power of two.
    let mut half = sign as u32 | ((e as u32) << 10) | (mantissa >> 13);
    let rest = mantissa & 0x1fff;
    if rest > 0x1000 || (rest == 0x1000 && half & 1 != 0) {
        half += 1;
    }
    half as u16
}
