//! Scatter placement: which instances of which layer stand where in a chunk. A
//! port of `scatterChunk` in `Scatter.ts`.
//!
//! Placement is a jittered grid in global sample space, so a cell belongs to
//! one world position whichever chunk resolves it, and neighbouring chunks
//! agree on their shared border. Each cell rolls one candidate, accepted
//! against the density the biome rules, the paint and the water resolve at its
//! position. A cell is twice the layer's footprint across, so density 1 packs
//! instances as tightly as the footprint allows.

use std::f64::consts::PI;

use serde::Deserialize;

use crate::climate::{ocean_coverage, reachable_biomes, resolve_biomes, ClimateField, ClimateGrid, ClimateSample};
use crate::config::{Band, ClimateConfig, CoastConfig, ScatterRule, Selector};
use crate::grid::{gradient_at, nearest_index, sample_bilinear, slope_at};
use crate::lakes::{field_origin, lake_to_world};
use crate::paint::{ActiveBiomes, PaintMask};
use crate::sea::{SeaResolver, SeaWater};
use crate::splat::{band_coverage, coast_weights, selector_coverage};
use crate::water::{ChunkWater, WaterPoint, WaterSampler};
use crate::HeightGenerator;
use math::{hash01, lerp, mix_hash, to_int32, ParkMiller, Simplex};

/// Floats per instance: position in chunk-local metres (3), rotation
/// quaternion xyzw (4), uniform scale, wind phase 0..1.
pub const INSTANCE_STRIDE: usize = 9;

/// Floats per far sprite: world x, world z, scale, and a roll from 0 to 1.
pub const FAR_SPRITE_STRIDE: usize = 4;

// Bits per cell axis in a kill key; the layer slot takes the top 8.
const KILL_CELL_BITS: u32 = 12;
/// Cells per chunk axis a kill key can address. See `ScatterKillSet.ts`.
pub const KILL_CELL_LIMIT: f64 = (1 << KILL_CELL_BITS) as f64;

/// One row of the scatter layer library, in slot order. Only what placement
/// reads.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScatterLayer {
    pub name: String,
    /// Metres kept clear around an instance.
    pub footprint: f64,
    pub jitter: Jitter,
    /// 0 keeps instances upright, 1 lays them onto the slope.
    pub align_to_normal: Option<f64>,
    /// Metres above the surface.
    pub y_offset: Option<f64>,
    /// Read for its radius alone, which stands in for the trunk's.
    pub collider: Option<Collider>,
    /// Drawn as sprites over the far ground, past the chunks.
    #[serde(default)]
    pub far_sprites: bool,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Collider {
    pub radius: Option<f64>,
}

/// How much wider than its collider a trunk's foot is taken to be.
const FOOT_FLARE: f64 = 1.5;
/// The share of the footprint taken as the base radius when there is no collider.
const FOOT_SHARE: f64 = 0.1;

#[derive(Deserialize, Clone, Debug)]
pub struct Jitter {
    pub scale: Band,
    /// Degrees about world up. A full turn without it.
    pub yaw: Option<Band>,
    /// Most degrees of lean from upright.
    pub tilt: Option<f64>,
    /// 0..1: the share of its cell, about the centre, an instance may stand
    /// in. Neighbours stay `(1 - position) × 2 × footprint` apart. The whole
    /// cell without it.
    pub position: Option<f64>,
}

impl Jitter {
    fn spread(&self) -> f64 {
        self.position.map_or(1.0, |p| p.clamp(0.0, 1.0))
    }
}

/// An inclusive box of chunk samples.
#[derive(Clone, Copy)]
pub struct SampleBox {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

/// What a chunk adds to placement.
#[derive(Default)]
pub struct ScatterRequest<'a> {
    /// Painted biomes, which grow their own scatter.
    pub biome_mask: Option<PaintMask<'a>>,
    /// Painted density: one channel per layer slot, then the exclusion
    /// channel. Ignored with any other channel count.
    pub density_mask: Option<PaintMask<'a>>,
    /// Kill keys of plucked instances, ascending.
    pub kills: &'a [u32],
    /// Places only the cells overlapping this box. The instances are the ones
    /// the whole chunk places there.
    pub region: Option<SampleBox>,
    /// Fill `LayerInstances::ids`.
    pub with_ids: bool,
    /// The chunk's poured lakes and edit.
    pub water: ChunkWater,
    /// The chunk's water map shore distance: one channel of metres, up to
    /// `SHORE_CAP`. Without it every point is 0 m from shore.
    pub shore: Option<PaintMask<'a>>,
    /// The chunk's ground as its mesh is drawn, sunk under streams, which
    /// instances stand on. Without it they stand on `heights`.
    pub ground: Option<&'a [f32]>,
}

/// One layer's instances in a chunk.
pub struct LayerInstances {
    pub slot: usize,
    pub count: usize,
    /// `count * INSTANCE_STRIDE` floats.
    pub data: Vec<f32>,
    /// Each instance's kill key, when asked for.
    pub ids: Vec<u32>,
}

/// The kill key of a chunk-relative cell: the layer slot, then the cell's y
/// and x. See `scatterKillKey`.
pub fn kill_key(slot: usize, rel_x: u32, rel_y: u32) -> u32 {
    ((slot as u32) << 24) | (rel_y << KILL_CELL_BITS) | rel_x
}

// A cell's hash, from its global cell coordinates.
fn cell_hash(cell_x: i64, cell_y: i64, slot: usize, seed: i32) -> u32 {
    let h = (cell_x as i32 as u32).wrapping_mul(0x9e37_79b1);
    let h = (h ^ cell_y as i32 as u32).wrapping_mul(0x85eb_ca6b);
    let h = (h ^ slot as u32).wrapping_mul(0xc2b2_ae35);
    mix_hash(h ^ seed as u32)
}

/// A rule's density at a sample, 0..1 of what the footprint allows: its
/// density scaled by each of its selectors. `noise` is its noise field there.
pub fn rule_density(rule: &ScatterRule, height: f64, slope: f64, noise: f64) -> f64 {
    rule.density
        * selector_coverage(rule.slope.as_ref(), slope)
        * selector_coverage(rule.height.as_ref(), height)
        * rule.noise.as_ref().map_or(1.0, |n| band_coverage(&n.band, noise))
}

/// Whether a rule grows by the water: depth, shore distance or water type.
pub fn has_water_condition(rule: &ScatterRule) -> bool {
    rule.water_depth.is_some() || rule.shore.is_some() || rule.water_type.is_some()
}

/// The share of a rule's density its water conditions allow. `depth` is
/// metres below the surface, `coverage` the water there, `type_weight` the
/// weight of the rule's water type (1 with none), `beach` the coast's share
/// and `shore` metres to dry ground.
pub fn rule_water(rule: &ScatterRule, depth: f64, coverage: f64, type_weight: f64, beach: f64, shore: f64) -> f64 {
    if depth > 0.0 && coverage > 0.0 && !rule.underwater {
        return 0.0;
    }
    if !has_water_condition(rule) {
        return if rule.underwater { 1.0 } else { 1.0 - beach };
    }
    coverage
        * type_weight
        * selector_coverage(rule.water_depth.as_ref(), depth)
        * selector_coverage(rule.shore.as_ref(), shore)
}

type Quaternion = [f64; 4];

fn multiply(a: Quaternion, b: Quaternion) -> Quaternion {
    let [ax, ay, az, aw] = a;
    let [bx, by, bz, bw] = b;
    [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]
}

/// The rotation taking world up onto `normal`, slerped out from identity by
/// `align`. Matches `quaternionFromUpToNormal` in ConformedPlacement, so a
/// scattered rock and a placed one lie on a slope the same way.
fn alignment(normal: [f64; 3], align: f64) -> Quaternion {
    let dot = normal[1];
    if dot > 0.9999 || align <= 0.0 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    // Any axis in the plane serves an antiparallel normal; a half turn about z
    // is the choice ConformedPlacement makes.
    let (axis_x, axis_z, angle) = if dot < -0.9999 {
        (0.0, 1.0, PI)
    } else {
        // up × normal.
        let length = normal[2].hypot(normal[0]);
        (normal[2] / length, -normal[0] / length, dot.acos())
    };
    let half = angle * align * 0.5;
    let s = half.sin();
    [axis_x * s, 0.0, axis_z * s, half.cos()]
}

/// A cell's one candidate: where it stands in the space the cells divide, its
/// hash, and the roll it must fall under the density to be placed.
struct Candidate {
    x: f64,
    y: f64,
    hash: u32,
    roll: f64,
}

impl Candidate {
    /// The candidate of cell (`cell_x`, `cell_y`), within `spread` of the
    /// cell about its centre (`Jitter::position`).
    fn of(cell_x: i64, cell_y: i64, cell_size: f64, spread: f64, slot: usize, seed: i32) -> Self {
        let hash = cell_hash(cell_x, cell_y, slot, seed);
        let at = |cell: i64, h: f64| {
            if spread >= 1.0 {
                (cell as f64 + h) * cell_size
            } else {
                (cell as f64 + 0.5 + (h - 0.5) * spread) * cell_size
            }
        };
        Self { x: at(cell_x, hash01(hash, 0)), y: at(cell_y, hash01(hash, 1)), hash, roll: hash01(hash, 2) }
    }
}

/// The beach's share of the ground, which no dry rule grows on. `nearness` is
/// how close the ocean is (`ocean_coverage`).
fn beach_share(coast: Option<&CoastConfig>, above_sea: f64, slope: f64, nearness: f64) -> f64 {
    match coast {
        Some(c) if nearness > 0.0 && above_sea < c.beach_height + c.blend => coast_weights(c, above_sea, slope, nearness).0,
        _ => 0.0,
    }
}

/// A half-open rectangle of lake space: [`u0`, `u1`) × [`v0`, `v1`).
#[derive(Clone, Copy, Debug)]
pub struct LakeRect {
    pub u0: f64,
    pub v0: f64,
    pub u1: f64,
    pub v1: f64,
}

impl LakeRect {
    fn contains(&self, u: f64, v: f64) -> bool {
        u >= self.u0 && u < self.u1 && v >= self.v0 && v < self.v1
    }
}

/// The ground at a point as the far map knows it.
#[derive(Clone, Copy, Default)]
pub struct FarSample {
    pub climate: ClimateSample,
    pub height: f64,
    /// Degrees from horizontal.
    pub slope: f64,
}

/// Which rule grows a layer in each biome.
struct LayerRules {
    /// Per biome, the index of its rule for the layer.
    rule: Vec<Option<usize>>,
    /// Per biome, the water type its rule asks for.
    water_type: Vec<Option<usize>>,
    /// The same two per sea biome.
    sea_rule: Vec<Option<usize>>,
    sea_water_type: Vec<Option<usize>>,
    any: bool,
    /// Any sea biome grows the layer.
    sea_any: bool,
    /// The densest of the rules.
    max_density: f64,
}

pub struct ScatterGenerator {
    climate: ClimateConfig,
    layers: Vec<ScatterLayer>,
    /// Per layer slot.
    rules: Vec<LayerRules>,
    /// Per biome, per rule, its noise field's offset.
    noise: Vec<Vec<Option<(f64, f64)>>>,
    /// The same per sea biome.
    sea_noise: Vec<Vec<Option<(f64, f64)>>>,
    simplex: Simplex,
    field: ClimateField,
    seed: i32,
    sea_level: f64,
    meters_per_sample: f64,
}

impl ScatterGenerator {
    /// `layers` is the whole library in slot order.
    pub fn new(
        climate: ClimateConfig,
        layers: Vec<ScatterLayer>,
        seed: f64,
        sea_level: f64,
        meters_per_sample: f64,
    ) -> Result<Self, String> {
        let biomes = climate.biomes.len();
        let sea_biomes = climate.sea.as_ref().map_or(&[][..], |s| &s.biomes[..]);
        let mut rules: Vec<LayerRules> = (0..layers.len())
            .map(|_| LayerRules {
                rule: vec![None; biomes],
                water_type: vec![None; biomes],
                sea_rule: vec![None; sea_biomes.len()],
                sea_water_type: vec![None; sea_biomes.len()],
                any: false,
                sea_any: false,
                max_density: 0.0,
            })
            .collect();
        let slot_of = |biome: &str, rule: &ScatterRule| {
            layers
                .iter()
                .position(|l| l.name == rule.layer)
                .ok_or_else(|| format!("Biome '{biome}' grows unknown scatter layer '{}'.", rule.layer))
        };
        let water_type_of = |rule: &ScatterRule| {
            rule.water_type.as_ref().and_then(|name| climate.water.iter().position(|w| &w.name == name))
        };
        let noise_of = |scatter: &[ScatterRule]| -> Vec<Option<(f64, f64)>> {
            scatter
                .iter()
                .map(|rule| {
                    rule.noise.as_ref().map(|n| {
                        let mut rng = ParkMiller::new(seed + n.seed_salt);
                        let x = rng.offset();
                        (x, rng.offset())
                    })
                })
                .collect()
        };

        for (b, biome) in climate.biomes.iter().enumerate() {
            for (r, rule) in biome.scatter.iter().enumerate() {
                let layer = &mut rules[slot_of(&biome.name, rule)?];
                layer.rule[b] = Some(r);
                layer.water_type[b] = water_type_of(rule);
                layer.any = true;
                layer.max_density = layer.max_density.max(rule.density);
            }
        }
        for (b, biome) in sea_biomes.iter().enumerate() {
            for (r, rule) in biome.scatter.iter().enumerate() {
                let layer = &mut rules[slot_of(&biome.name, rule)?];
                layer.sea_rule[b] = Some(r);
                layer.sea_water_type[b] = water_type_of(rule);
                layer.any = true;
                layer.sea_any = true;
                layer.max_density = layer.max_density.max(rule.density);
            }
        }
        let noise = climate.biomes.iter().map(|b| noise_of(&b.scatter)).collect();
        let sea_noise = sea_biomes.iter().map(|b| noise_of(&b.scatter)).collect();
        Ok(Self {
            field: ClimateField::new(seed, &climate),
            simplex: Simplex::new(seed),
            climate,
            layers,
            rules,
            noise,
            sea_noise,
            seed: to_int32(seed),
            sea_level,
            meters_per_sample,
        })
    }

    /// The slots of the layers drawn as far sprites, in slot order.
    pub fn far_sprite_slots(&self) -> Vec<usize> {
        (0..self.layers.len()).filter(|&s| self.layers[s].far_sprites && self.rules[s].any).collect()
    }

    /// A rule's noise field at lake space (`u`, `v`), 0 to 1; 0 for a rule
    /// without one. `offset` is its field's offset.
    fn noise_at(&self, offset: Option<(f64, f64)>, rule: &ScatterRule, u: f64, v: f64) -> f64 {
        match (offset, &rule.noise) {
            (Some((ox, oy)), Some(n)) => (self.simplex.noise((u + ox) / n.scale, (v - oy) / n.scale) + 1.0) * 0.5,
            _ => 0.0,
        }
    }

    fn rule_noise(&self, biome: usize, rule: usize, u: f64, v: f64) -> f64 {
        self.noise_at(self.noise[biome][rule], &self.climate.biomes[biome].scatter[rule], u, v)
    }

    /// Layer `slot`'s density at lake space (`u`, `v`) seen from past the
    /// chunks: the rules placement resolves, over the far map's `ground`.
    /// Rules that grow by water stay out, as lakes are finer than the far map.
    pub fn far_density(&self, slot: usize, u: f64, v: f64, ground: &FarSample) -> f64 {
        let climate = &self.climate;
        let rules = &self.rules[slot];
        let above_sea = ground.height - self.sea_level;
        let nearness = climate.continent.as_ref().map_or(0.0, |c| ocean_coverage(c, ground.climate.continent));
        if above_sea < 0.0 && nearness > 0.0 {
            return 0.0;
        }

        let blend = resolve_biomes(climate, &ground.climate);
        let mut density = 0.0;
        for b in 0..blend.count {
            let biome = blend.biomes[b];
            let Some(r) = rules.rule[biome] else {
                continue;
            };
            let rule = &climate.biomes[biome].scatter[r];
            if rule.underwater || has_water_condition(rule) {
                continue;
            }
            let noise = self.rule_noise(biome, r, u, v);
            density += blend.weights[b] * rule_density(rule, ground.height, ground.slope, noise);
        }
        density * (1.0 - beach_share(climate.coast.as_ref(), above_sea, ground.slope, nearness))
    }

    /// Places layer `slot`'s far sprites whose candidates land in `area`, on
    /// the same jittered cells chunk placement uses. `ground_at` gives the far
    /// map's ground at a lake-space point. Each sprite is pushed onto `out` as
    /// FAR_SPRITE_STRIDE floats.
    pub fn place_far_sprites(&self, slot: usize, area: LakeRect, ground_at: impl Fn(f64, f64) -> FarSample, out: &mut Vec<f32>) {
        let layer = &self.layers[slot];
        let rules = &self.rules[slot];
        if !rules.any {
            return;
        }
        let mps = self.meters_per_sample;
        let cell_size = 2.0 * layer.footprint / mps;
        let ceiling = rules.max_density * (1.0 + 1e-9);
        let cell = |v: f64| (v / cell_size).floor() as i64;

        for cell_y in cell(area.v0)..=cell(area.v1) {
            for cell_x in cell(area.u0)..=cell(area.u1) {
                let candidate = Candidate::of(cell_x, cell_y, cell_size, layer.jitter.spread(), slot, self.seed);
                if candidate.roll >= ceiling || !area.contains(candidate.x, candidate.y) {
                    continue;
                }
                let (u, v) = (candidate.x, candidate.y);
                if candidate.roll >= self.far_density(slot, u, v, &ground_at(u, v)) {
                    continue;
                }
                let (x, z) = lake_to_world(u, v, mps);
                let scale = lerp(layer.jitter.scale.from, layer.jitter.scale.to, hash01(candidate.hash, 3));
                out.extend_from_slice(&[x as f32, z as f32, scale as f32, hash01(candidate.hash, 4) as f32]);
            }
        }
    }

    /// Every instance a `size` × `size` chunk at chunk offset (`offset_x`,
    /// `offset_y`) carries, by layer in slot order. `heights` are its LOD-0
    /// heights; `ground` the world's height generator, for its water.
    pub fn generate(
        &self,
        ground: &HeightGenerator,
        heights: &[f32],
        size: usize,
        offset_x: f64,
        offset_y: f64,
        request: ScatterRequest,
    ) -> Result<Vec<LayerInstances>, String> {
        if heights.len() != size * size {
            return Err(format!("Scatter needs {} heights, got {}.", size * size, heights.len()));
        }
        let exclude = self.layers.len();
        let density_mask = request.density_mask.as_ref().filter(|m| m.channels == exclude + 1);
        let slots: Vec<usize> = (0..self.layers.len())
            .filter(|&slot| self.rules[slot].any || density_mask.is_some_and(|m| !m.is_channel_empty(slot)))
            .collect();
        if slots.is_empty() {
            return Ok(Vec::new());
        }

        let climate = &self.climate;
        let origin = field_origin(size, size, offset_x, offset_y);
        let mut chunk = Chunk {
            heights,
            size,
            origin,
            span_start: (offset_x, offset_y),
            grid: self.field.grid(climate, &self.simplex, origin.0, origin.1, size, size),
            water: WaterSampler::new(ground, size, offset_x, offset_y, request.water).on_ground(heights),
            coast: climate.continent.as_ref().and(climate.coast.as_ref()),
            biome_mask: request.biome_mask.as_ref(),
            density_mask,
            kills: request.kills,
            region: request.region,
            with_ids: request.with_ids,
            shore: request.shore.as_ref(),
            ground: request.ground.filter(|g| g.len() == heights.len()).unwrap_or(heights),
            reachable: Vec::new(),
            single_biome: None,
            wet: false,
            water_top: f64::INFINITY,
            water_floor: None,
        };
        chunk.wet = chunk.water.may_have_water();
        if chunk.wet {
            chunk.water_top = chunk.water.highest_level();
            chunk.water_floor = chunk.water.only_sea_level();
        }
        chunk.reachable = vec![chunk.biome_mask.is_some(); climate.biomes.len()];
        if chunk.biome_mask.is_none() {
            let (lo, hi) = chunk.grid.bounds();
            for b in reachable_biomes(climate, &lo, &hi) {
                chunk.reachable[b] = true;
            }
            let mut reached = chunk.reachable.iter().enumerate().filter(|(_, &r)| r).map(|(b, _)| b);
            if let (Some(b), None) = (reached.next(), reached.next()) {
                chunk.single_biome = Some(b);
            }
        }
        let mut active = ActiveBiomes::new(climate, chunk.biome_mask);
        let mut sea = SeaResolver::new(climate);
        let mut results = Vec::new();
        for slot in slots {
            let layer = self.place(&chunk, slot, &mut active, &mut sea)?;
            if layer.count > 0 {
                results.push(layer);
            }
        }
        Ok(results)
    }

    /// One layer's instances in `chunk`.
    fn place(
        &self,
        chunk: &Chunk,
        slot: usize,
        active: &mut ActiveBiomes,
        sea: &mut Option<SeaResolver>,
    ) -> Result<LayerInstances, String> {
        let climate = &self.climate;
        let layer = &self.layers[slot];
        let rules = &self.rules[slot];
        let size = chunk.size;
        let mps = self.meters_per_sample;
        let jitter = &layer.jitter;
        let (yaw_from, yaw_to) = jitter.yaw.map_or((0.0, 360.0), |b| (b.from, b.to));
        let tilt = jitter.tilt.unwrap_or(0.0);
        let align = layer.align_to_normal.unwrap_or(0.0).clamp(0.0, 1.0);
        let y_offset = layer.y_offset.unwrap_or(0.0);
        // An upright instance on a slope stands its downhill side clear of the
        // ground by about its base radius times the gradient, so it is sunk by that.
        let foot = layer.collider.as_ref().and_then(|c| c.radius).map_or(layer.footprint * FOOT_SHARE, |r| r * FOOT_FLARE);
        let slope_sink = foot * (1.0 - align);

        let cell_size = 2.0 * layer.footprint / mps;
        // A kill key addresses a cell within its chunk, so a footprint fine
        // enough to out-count that would leave instances no author could pluck.
        if (size - 1) as f64 / cell_size >= KILL_CELL_LIMIT {
            return Err(format!(
                "Scatter layer '{}' footprint {}m puts more than {} cells across a {size}-sample chunk.",
                layer.name, layer.footprint, KILL_CELL_LIMIT
            ));
        }

        // The chunk's half-open span in global sample space, so a candidate on
        // a shared edge belongs to one chunk only.
        let (start_x, start_y) = chunk.span_start;
        let (end_x, end_y) = (start_x + (size - 1) as f64, start_y + (size - 1) as f64);
        let half = (size - 1) as f64 / 2.0;
        let cell = |v: f64| (v / cell_size).floor() as i64;
        // Kill keys are relative to the chunk's own cell origin.
        let (cell_x0, cell_y0) = (cell(start_x), cell(start_y));
        let (mut from_x, mut to_x) = (cell_x0, cell(end_x));
        let (mut from_y, mut to_y) = (cell_y0, cell(end_y));
        if let Some(r) = chunk.region {
            from_x = from_x.max(cell(start_x + r.x0));
            to_x = to_x.min(cell(start_x + r.x1));
            from_y = from_y.max(cell(start_y + r.y0));
            to_y = to_y.min(cell(start_y + r.y1));
        }

        // A candidate is accepted when its roll falls below its density, and
        // unless paint raises it no density exceeds the layer's densest rule,
        // nor, within the chunk, the densest land rule of a biome its climate
        // reaches plus the densest sea rule where it can hold water: each set
        // of weights sums to at most 1. Rolls above that need nothing sampled,
        // and a layer with none below it is skipped. The slack covers rounding
        // in the biome weights' sum.
        let painted = chunk.density_mask.is_some_and(|m| !m.is_channel_empty(slot));
        let land_max = (0..climate.biomes.len())
            .filter(|&b| chunk.reachable[b])
            .filter_map(|b| rules.rule[b].map(|r| climate.biomes[b].scatter[r].density))
            .fold(0.0, f64::max);
        let sea_on = rules.sea_any && chunk.wet;
        let sea_max = match (&climate.sea, sea_on) {
            (Some(sea), true) => (0..sea.biomes.len())
                .filter_map(|b| rules.sea_rule[b].map(|r| sea.biomes[b].scatter[r].density))
                .fold(0.0, f64::max),
            _ => 0.0,
        };
        let ceiling = if painted { 1.0 } else { (rules.max_density.min(land_max + sea_max)) * (1.0 + 1e-9) };

        let mut out = LayerInstances { slot, count: 0, data: Vec::new(), ids: Vec::new() };
        if ceiling <= 0.0 {
            return Ok(out);
        }
        let land_on = land_max > 0.0;
        // The sea rules grow only where the water's depth falls inside one of
        // their windows, so a candidate whose ground stands too high for any
        // water to cover it that deep, or too low under a sea at one level,
        // samples no water for them.
        let (sea_lo, sea_hi) = match (&climate.sea, sea_on) {
            (Some(sea), true) => (0..sea.biomes.len())
                .filter_map(|b| rules.sea_rule[b].map(|r| depth_window(sea.biomes[b].scatter[r].water_depth.as_ref())))
                .fold((f64::INFINITY, 0.0), |(lo, hi), (l, h)| (lo.min(l), f64::max(hi, h))),
            _ => (0.0, 0.0),
        };
        let sea_top = chunk.water_top - sea_lo + WATER_SLACK;
        let sea_bottom = chunk.water_floor.map_or(f64::NEG_INFINITY, |floor| floor - sea_hi - WATER_SLACK);
        for cell_y in from_y..=to_y {
            for cell_x in from_x..=to_x {
                let candidate = Candidate::of(cell_x, cell_y, cell_size, jitter.spread(), slot, self.seed);
                let hash = candidate.hash;
                if candidate.roll >= ceiling {
                    continue;
                }
                let (global_x, global_y) = (candidate.x, candidate.y);
                if global_x < start_x || global_x >= end_x || global_y < start_y || global_y >= end_y {
                    continue;
                }
                let key = kill_key(slot, (cell_x - cell_x0) as u32, (cell_y - cell_y0) as u32);
                if chunk.kills.binary_search(&key).is_ok() {
                    continue;
                }
                let (sx, sy) = (global_x - start_x, global_y - start_y);
                let (nx, ny) = (nearest_index(sx, size), nearest_index(sy, size));
                let height = sample_bilinear(chunk.heights, size, sx, sy);
                let sea_here = sea_on && height < sea_top && height > sea_bottom;
                let mut slope = if land_on || sea_here { slope_at(chunk.heights, size, size, nx, ny, mps) } else { f64::NAN };

                // The biome-weighted sum of the rules that grow this layer, so
                // scatter fades in across a climate transition.
                let mut density = 0.0;
                if land_on || sea_here {
                    let (wx, wy) = (sx + chunk.origin.0, sy + chunk.origin.1);
                    let needs_values = sea_here || chunk.single_biome.is_none();
                    let values = if needs_values { chunk.grid.at(wx, wy) } else { ClimateSample::default() };
                    match (land_on, chunk.single_biome) {
                        (false, _) => active.count = 0,
                        (true, Some(b)) => {
                            active.biomes[0] = b;
                            active.weights[0] = 1.0;
                            active.count = 1;
                        }
                        (true, None) => active.resolve(climate, &values, chunk.biome_mask, sx, sy),
                    }
                    let mut water: Option<(WaterPoint, f64)> = None;
                    for b in 0..active.count {
                        let biome = active.biomes[b];
                        let Some(r) = rules.rule[biome] else {
                            continue;
                        };
                        let rule = &climate.biomes[biome].scatter[r];
                        let noise = self.rule_noise(biome, r, wx, wy);
                        let rule_density = rule_density(rule, height, slope, noise);
                        if rule_density <= 0.0 {
                            continue;
                        }
                        // Sampled once per candidate, and only once a rule
                        // wants to grow here.
                        let (point, beach) = *water.get_or_insert_with(|| {
                            let point = chunk.water.sample_with_streams(sx, sy);
                            let beach = beach_share(chunk.coast, height - self.sea_level, slope, point.ocean);
                            (point, beach)
                        });
                        let type_weight = rules.water_type[biome].map_or(1.0, |t| point.types.get(t).copied().unwrap_or(0.0));
                        let shore = match (&rule.shore, chunk.shore) {
                            (Some(_), Some(mask)) => mask.sample_channel(0, sx, sy) * 255.0,
                            _ => 0.0,
                        };
                        density += active.weights[b]
                            * rule_density
                            * rule_water(rule, point.level - height, point.coverage, type_weight, beach, shore);
                    }

                    if let (true, Some(resolver), Some(sea)) = (sea_here, sea.as_mut(), &climate.sea) {
                        let point = water.map_or_else(|| chunk.water.sample_with_streams(sx, sy), |(point, _)| point);
                        let depth = point.level - height;
                        let shore = chunk.shore.map_or(0.0, |mask| mask.sample_channel(0, sx, sy) * 255.0);
                        let at = SeaWater { depth, coverage: point.coverage, shore, types: &point.types };
                        if resolver.resolve(sea, &climate.temperature, &values, &at) > 0.0 {
                            for (b, biome) in sea.biomes.iter().enumerate() {
                                let weight = resolver.weights[b];
                                let Some(r) = rules.sea_rule[b].filter(|_| weight > 0.0) else {
                                    continue;
                                };
                                let rule = &biome.scatter[r];
                                let noise = self.noise_at(self.sea_noise[b][r], rule, wx, wy);
                                let type_weight =
                                    rules.sea_water_type[b].map_or(1.0, |t| point.types.get(t).copied().unwrap_or(0.0));
                                density += weight
                                    * rule_density(rule, height, slope, noise)
                                    * type_weight
                                    * selector_coverage(rule.water_depth.as_ref(), depth)
                                    * selector_coverage(rule.shore.as_ref(), shore);
                            }
                        }
                    }
                }

                if let Some(mask) = chunk.density_mask {
                    let painted = mask.sample_channel(slot, sx, sy);
                    let excluded = mask.sample_channel(self.layers.len(), sx, sy);
                    density = (density + painted * (1.0 - density)) * (1.0 - excluded);
                }
                if density <= 0.0 || candidate.roll >= density {
                    continue;
                }
                if slope.is_nan() {
                    slope = slope_at(chunk.heights, size, size, nx, ny, mps);
                }

                // Yaw about world up, leaned by the tilt jitter, then laid onto
                // the slope in world space so the yaw survives it.
                let scale = lerp(jitter.scale.from, jitter.scale.to, hash01(hash, 3));
                let half_yaw = lerp(yaw_from, yaw_to, hash01(hash, 4)).to_radians() * 0.5;
                let mut rotation = [0.0, half_yaw.sin(), 0.0, half_yaw.cos()];
                if tilt > 0.0 {
                    let lean = hash01(hash, 5) * tilt.to_radians();
                    let azimuth = hash01(hash, 6) * PI * 2.0;
                    let s = (lean * 0.5).sin();
                    rotation = multiply([azimuth.cos() * s, 0.0, azimuth.sin() * s, (lean * 0.5).cos()], rotation);
                }
                if align > 0.0 {
                    let (dx, dy) = gradient_at(chunk.heights, size, size, nx, ny, mps);
                    // The grid runs +y into -z, so dh/dy enters positively.
                    let (nx, nz) = (-dx, dy);
                    let length = (nx * nx + 1.0 + nz * nz).sqrt();
                    rotation = multiply(alignment([nx / length, 1.0 / length, nz / length], align), rotation);
                }

                out.data.extend_from_slice(&[
                    ((sx - half) * mps) as f32,
                    (sample_bilinear(chunk.ground, size, sx, sy) + y_offset - slope_sink * slope.to_radians().tan() * scale) as f32,
                    ((half - sy) * mps) as f32,
                    rotation[0] as f32,
                    rotation[1] as f32,
                    rotation[2] as f32,
                    rotation[3] as f32,
                    scale as f32,
                    hash01(hash, 7) as f32,
                ]);
                if chunk.with_ids {
                    out.ids.push(key);
                }
                out.count += 1;
            }
        }
        Ok(out)
    }
}

/// One chunk's placement inputs, shared by its layers.
struct Chunk<'c> {
    heights: &'c [f32],
    size: usize,
    /// Lake space of sample (0, 0).
    origin: (f64, f64),
    /// The chunk's first sample in global sample space.
    span_start: (f64, f64),
    grid: ClimateGrid,
    water: WaterSampler,
    coast: Option<&'c CoastConfig>,
    biome_mask: Option<&'c PaintMask<'c>>,
    density_mask: Option<&'c PaintMask<'c>>,
    kills: &'c [u32],
    region: Option<SampleBox>,
    with_ids: bool,
    shore: Option<&'c PaintMask<'c>>,
    ground: &'c [f32],
    /// Per biome, whether it can take weight anywhere in the chunk.
    reachable: Vec<bool>,
    /// The one biome the whole chunk lies in, where it lies in one.
    single_biome: Option<usize>,
    /// Whether any point of the chunk can hold water.
    wet: bool,
    /// No water surface in the chunk stands above this.
    water_top: f64,
    /// The level of every water surface in the chunk, where they share one.
    water_floor: Option<f64>,
}

/// Rounding slack on the water bounds.
const WATER_SLACK: f64 = 1e-6;

/// The depths a selector can cover, exclusive of both ends: below the `from`
/// of its falling bands and above the `from` of its rising ones.
fn depth_window(selector: Option<&Selector>) -> (f64, f64) {
    let bands: &[Band] = match selector {
        None => &[],
        Some(Selector::One(band)) => std::slice::from_ref(band),
        Some(Selector::All(bands)) => bands,
    };
    let (mut lo, mut hi) = (0.0, f64::INFINITY);
    for band in bands {
        if band.to < band.from {
            hi = hi.min(band.from);
        } else if band.to > band.from {
            lo = f64::max(lo, band.from);
        }
    }
    (lo, hi)
}
