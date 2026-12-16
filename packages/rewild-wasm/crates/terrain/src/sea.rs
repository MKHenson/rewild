//! Sea biomes: what the bed under the water is made of, what grows on it and
//! what lives there. Picked by the land's temperature bands and by zone, which
//! takes the place of moisture. Land biomes still shape the ground.

use crate::climate::{resolve_axis, resolve_biomes, AxisBands, ClimateSample};
use crate::config::{Band, ClimateAxis, ClimateConfig, SeaConfig, WaterCoverRule};
use crate::splat::{band_coverage, selector_coverage};
use math::{fast_min, smoothstep01, ParkMiller, Simplex};

/// Tints a water map blends: one RGBA8 texel.
pub const MAX_WATER_TINTS: usize = 4;

/// Covers a water map holds: one RGBA8 texel.
pub const MAX_WATER_COVERS: usize = 4;

/// The water at one point, as the sea biomes read it.
#[derive(Clone, Copy)]
pub struct SeaWater<'a> {
    /// Metres from the bed to the surface.
    pub depth: f64,
    /// 0..1.
    pub coverage: f64,
    /// Metres to dry ground, up to `SHORE_CAP`.
    pub shore: f64,
    /// Weights over the climate's water palette.
    pub types: &'a [f64],
}

/// Resolves sea biome weights at one point after another. Scratch for one pass.
pub struct SeaResolver {
    /// Per zone, the water palette index it is weighted by. `usize::MAX` for a
    /// type the palette lacks, which weighs nothing.
    zone_types: Vec<Option<usize>>,
    /// Per zone, the continent's shallows kind it is weighted by.
    zone_kinds: Vec<Option<usize>>,
    zones: Vec<f64>,
    /// Per sea biome, its weight at the last point resolved.
    pub weights: Vec<f64>,
}

impl SeaResolver {
    /// None for a climate with no sea biomes.
    pub fn new(climate: &ClimateConfig) -> Option<Self> {
        let sea = climate.sea.as_ref()?;
        let zone_types = sea
            .zones
            .iter()
            .map(|z| {
                z.water_type
                    .as_ref()
                    .map(|name| climate.water.iter().position(|w| &w.name == name).unwrap_or(usize::MAX))
            })
            .collect();
        let kinds = climate.continent.as_ref().map_or(&[][..], |c| &c.shallows[..]);
        let zone_kinds = sea
            .zones
            .iter()
            .map(|z| z.shallows_kind.as_ref().map(|name| kinds.iter().position(|s| &s.name == name).unwrap_or(usize::MAX)))
            .collect();
        Some(Self { zone_types, zone_kinds, zones: vec![0.0; sea.zones.len()], weights: vec![0.0; sea.biomes.len()] })
    }

    /// The sea biome weights at a point into `weights`, and their sum: the
    /// sea's share of the bed there. `values` are the climate there.
    pub fn resolve(&mut self, sea: &SeaConfig, axis: &ClimateAxis, values: &ClimateSample, water: &SeaWater) -> f64 {
        self.resolve_with(sea, axis, values, water, true)
    }

    /// The sea biome weights over the water at a point into `weights`, and
    /// their sum. They skip the bed's handover and coverage, so they sum to 1
    /// wherever a zone holds, up to the waterline.
    pub fn resolve_water(&mut self, sea: &SeaConfig, axis: &ClimateAxis, values: &ClimateSample, water: &SeaWater) -> f64 {
        self.resolve_with(sea, axis, values, water, false)
    }

    fn resolve_with(&mut self, sea: &SeaConfig, axis: &ClimateAxis, values: &ClimateSample, water: &SeaWater, bed: bool) -> f64 {
        self.weights.fill(0.0);
        if water.depth <= 0.0 || water.coverage <= 0.0 {
            return 0.0;
        }
        let mut total = 0.0;
        for (z, zone) in sea.zones.iter().enumerate() {
            let typed = self.zone_types[z].map_or(1.0, |t| water.types.get(t).copied().unwrap_or(0.0));
            let weight = typed
                * selector_coverage(zone.depth.as_ref(), water.depth)
                * selector_coverage(zone.shore.as_ref(), water.shore)
                * self.zone_kinds[z].map_or(1.0, |k| values.shallows.get(k).copied().unwrap_or(0.0))
                * selector_coverage(zone.shallows.as_ref(), fast_min(values.shallows.iter().sum(), 1.0));
            self.zones[z] = weight;
            total += weight;
        }
        if total <= 0.0 {
            return 0.0;
        }

        let t = if axis.cuts.is_empty() { AxisBands::default() } else { resolve_axis(values.temperature, axis) };
        let scale = if bed { water.coverage / total } else { 1.0 / total };
        let mut share = 0.0;
        for (z, zone) in sea.zones.iter().enumerate() {
            let handover = zone.handover.as_ref().unwrap_or(&sea.handover);
            let taken = if bed { band_coverage(handover, water.depth) } else { 1.0 };
            let weight = self.zones[z] * scale * taken;
            if weight <= 0.0 {
                continue;
            }
            share += weight;
            self.weights[sea.cells[t.a][z] as usize] += weight * (1.0 - t.weight);
            if t.b != t.a {
                self.weights[sea.cells[t.b][z] as usize] += weight * t.weight;
            }
        }
        share
    }
}

/// What the biomes do to the water: the tints and surf of the sea biomes
/// under it, and the films land and sea biomes lay on it.
#[derive(Clone, Copy)]
pub struct BiomeWaterSample {
    /// Weights over `SeaConfig::tints`, summing to at most 1.
    pub tints: [f64; MAX_WATER_TINTS],
    /// 0..1 per `ClimateConfig::water_covers` entry: how much of the surface
    /// it covers. They sum to at most 1.
    pub covers: [f64; MAX_WATER_COVERS],
    /// Scale on the surf's strength.
    pub surf: f64,
}

impl Default for BiomeWaterSample {
    fn default() -> Self {
        Self { tints: [0.0; MAX_WATER_TINTS], covers: [0.0; MAX_WATER_COVERS], surf: 1.0 }
    }
}

/// A cover rule, its names resolved.
struct CoverRule {
    /// Index in `ClimateConfig::water_covers`.
    cover: usize,
    /// Index in the water palette; `usize::MAX` for a type it lacks, which
    /// weighs nothing.
    water_type: Option<usize>,
    /// Its noise field's offset, where it has a selector.
    offset: Option<(f64, f64)>,
}

/// What the biomes do to the water, one point after another. Scratch for one
/// pass.
pub struct BiomeWater {
    /// None for a climate with no sea biomes.
    resolver: Option<SeaResolver>,
    /// Per sea biome, the index of the tint over its water.
    biome_tints: Vec<Option<usize>>,
    /// Per sea biome, the scale on the surf over it.
    biome_surf: Vec<f64>,
    /// Per tint, its noise field's offset, where it has a selector.
    offsets: Vec<Option<(f64, f64)>>,
    /// Per tint, its edge field's offset, where it has one.
    edge_offsets: Vec<Option<(f64, f64)>>,
    /// Per land biome, its cover rules.
    land_covers: Vec<Vec<CoverRule>>,
    /// Per sea biome, its cover rules.
    sea_covers: Vec<Vec<CoverRule>>,
}

/// A noise field's offset for `seed_salt`.
fn field_offset(seed: f64, seed_salt: f64) -> (f64, f64) {
    let mut rng = ParkMiller::new(seed + seed_salt);
    let x = rng.offset();
    (x, rng.offset())
}

/// A simplex field at (`wx`, `wy`) with `offset` and `scale`, 0..1.
fn field(simplex: &Simplex, offset: (f64, f64), scale: f64, wx: f64, wy: f64) -> f64 {
    (simplex.noise((wx + offset.0) / scale, (wy - offset.1) / scale) + 1.0) * 0.5
}

fn cover_rules(climate: &ClimateConfig, seed: f64, rules: &[WaterCoverRule]) -> Vec<CoverRule> {
    rules
        .iter()
        .filter_map(|r| {
            let cover = climate.water_covers.iter().position(|c| c.name == r.cover)?;
            let water_type = r
                .water_type
                .as_ref()
                .map(|name| climate.water.iter().position(|w| &w.name == name).unwrap_or(usize::MAX));
            let offset = r.noise.as_ref().map(|n| field_offset(seed, n.seed_salt));
            Some(CoverRule { cover, water_type, offset })
        })
        .collect()
}

/// How much of the surface `rule` covers over `water` at (`wx`, `wy`).
fn cover_amount(rule: &WaterCoverRule, prepared: &CoverRule, simplex: &Simplex, water: &SeaWater, wx: f64, wy: f64) -> f64 {
    let typed = prepared.water_type.map_or(1.0, |t| water.types.get(t).copied().unwrap_or(0.0));
    let mut amount = rule.amount
        * typed
        * selector_coverage(rule.depth.as_ref(), water.depth)
        * selector_coverage(rule.shore.as_ref(), water.shore);
    if let (Some(noise), Some(offset)) = (&rule.noise, prepared.offset) {
        if amount > 0.0 {
            amount *= band_coverage(&noise.band, field(simplex, offset, noise.scale, wx, wy));
        }
    }
    amount
}

impl BiomeWater {
    /// None for a climate whose biomes neither tint the water, change its
    /// surf nor lay covers on it.
    pub fn new(climate: &ClimateConfig, seed: f64) -> Option<Self> {
        let sea_biomes = climate.sea.as_ref().map_or(&[][..], |s| &s.biomes[..]);
        let tints = climate.sea.as_ref().map_or(&[][..], |s| &s.tints[..]);
        let biome_tints: Vec<Option<usize>> = sea_biomes
            .iter()
            .map(|b| b.tint.as_ref().and_then(|name| tints.iter().position(|t| &t.name == name)))
            .collect();
        let biome_surf: Vec<f64> = sea_biomes.iter().map(|b| b.surf.unwrap_or(1.0)).collect();
        let land_covers: Vec<Vec<CoverRule>> =
            climate.biomes.iter().map(|b| cover_rules(climate, seed, &b.water_covers)).collect();
        let sea_covers: Vec<Vec<CoverRule>> =
            sea_biomes.iter().map(|b| cover_rules(climate, seed, &b.water_covers)).collect();
        let changes_sea = biome_tints.iter().any(Option::is_some)
            || biome_surf.iter().any(|&s| s != 1.0)
            || sea_covers.iter().any(|r| !r.is_empty());
        if !changes_sea && land_covers.iter().all(Vec::is_empty) {
            return None;
        }
        let offsets = tints.iter().map(|t| t.noise.as_ref().map(|n| field_offset(seed, n.seed_salt))).collect();
        let edge_offsets = tints.iter().map(|t| t.edge.as_ref().map(|e| field_offset(seed, e.seed_salt))).collect();
        Some(Self {
            resolver: SeaResolver::new(climate),
            biome_tints,
            biome_surf,
            offsets,
            edge_offsets,
            land_covers,
            sea_covers,
        })
    }

    /// What the biomes do to `water` at world sample (`wx`, `wy`), into
    /// `out`. Water no sea biome holds keeps no tint and full surf. `values`
    /// are the climate there.
    #[allow(clippy::too_many_arguments)]
    pub fn sample(
        &mut self,
        climate: &ClimateConfig,
        simplex: &Simplex,
        values: &ClimateSample,
        water: &SeaWater,
        wx: f64,
        wy: f64,
        out: &mut BiomeWaterSample,
    ) {
        *out = BiomeWaterSample::default();
        if let (Some(resolver), Some(sea)) = (self.resolver.as_mut(), &climate.sea) {
            let held = resolver.resolve_water(sea, &climate.temperature, values, water);
            if held > 0.0 {
                out.surf = 1.0 - held;
                for (b, &weight) in resolver.weights.iter().enumerate() {
                    if weight <= 0.0 {
                        continue;
                    }
                    out.surf += weight * self.biome_surf[b];
                    if let Some(t) = self.biome_tints[b] {
                        out.tints[t] += weight;
                    }
                    for (r, rule) in self.sea_covers[b].iter().enumerate() {
                        let config = &sea.biomes[b].water_covers[r];
                        out.covers[rule.cover] += weight * cover_amount(config, rule, simplex, water, wx, wy);
                    }
                }
                for (t, tint) in sea.tints.iter().enumerate() {
                    if out.tints[t] <= 0.0 {
                        continue;
                    }
                    out.tints[t] *= selector_coverage(tint.depth.as_ref(), water.depth);
                    if let (Some(edge), Some(offset)) = (&tint.edge, self.edge_offsets[t]) {
                        let threshold = field(simplex, offset, edge.scale, wx, wy) * (1.0 - edge.width);
                        out.tints[t] = smoothstep01((out.tints[t] - threshold) / edge.width);
                    }
                    if let (Some(noise), Some(offset)) = (&tint.noise, self.offsets[t]) {
                        out.tints[t] *= band_coverage(&noise.band, field(simplex, offset, noise.scale, wx, wy));
                    }
                }
            }
        }

        if self.land_covers.iter().any(|r| !r.is_empty()) {
            let blend = resolve_biomes(climate, values);
            for i in 0..blend.count {
                let (b, weight) = (blend.biomes[i], blend.weights[i]);
                for (r, rule) in self.land_covers[b].iter().enumerate() {
                    let config = &climate.biomes[b].water_covers[r];
                    out.covers[rule.cover] += weight * cover_amount(config, rule, simplex, water, wx, wy);
                }
            }
        }

        let mut total = 0.0;
        for c in out.covers.iter_mut() {
            *c = c.clamp(0.0, 1.0);
            total += *c;
        }
        if total > 1.0 {
            for c in out.covers.iter_mut() {
                *c /= total;
            }
        }
    }
}

/// The climate's covers and the rules that lay them.
fn validate_covers(climate: &ClimateConfig) -> Result<(), String> {
    let covers = &climate.water_covers;
    if covers.len() > MAX_WATER_COVERS {
        return Err(format!("The climate has {} water covers but a water map holds {MAX_WATER_COVERS}.", covers.len()));
    }
    for (i, cover) in covers.iter().enumerate() {
        if covers[..i].iter().any(|c| c.name == cover.name) {
            return Err(format!("The climate names water cover '{}' twice.", cover.name));
        }
    }
    let land = climate.biomes.iter().map(|b| (&b.name, &b.water_covers));
    let sea = climate.sea.iter().flat_map(|s| s.biomes.iter().map(|b| (&b.name, &b.water_covers)));
    for (biome, rules) in land.chain(sea) {
        for rule in rules {
            if !covers.iter().any(|c| c.name == rule.cover) {
                return Err(format!("Biome '{biome}' lays water cover '{}', which the climate lacks.", rule.cover));
            }
            if !(0.0..=1.0).contains(&rule.amount) {
                return Err(format!("Biome '{biome}' needs its '{}' cover amount within 0..1.", rule.cover));
            }
            if rule.noise.as_ref().is_some_and(|n| !(n.scale > 0.0)) {
                return Err(format!("Biome '{biome}' needs a noise scale above 0 on its '{}' cover.", rule.cover));
            }
        }
    }
    Ok(())
}

pub(crate) fn validate(climate: &ClimateConfig) -> Result<(), String> {
    validate_covers(climate)?;
    let Some(sea) = &climate.sea else {
        return Ok(());
    };
    let valid = |h: &Band| h.from >= 0.0 && h.to > h.from;
    if !valid(&sea.handover) || sea.zones.iter().any(|z| z.handover.as_ref().is_some_and(|h| !valid(h))) {
        return Err("Sea handover must run from a depth of at least 0 to a deeper one.".into());
    }
    if sea.zones.is_empty() || sea.biomes.is_empty() {
        return Err("A sea needs at least one zone and one biome.".into());
    }
    // Without a continent there is no coast, and a shallows zone weighs nothing.
    let kinds = climate.continent.as_ref().map(|c| &c.shallows[..]);
    for zone in &sea.zones {
        if let (Some(kind), Some(kinds)) = (&zone.shallows_kind, kinds) {
            if !kinds.iter().any(|s| &s.name == kind) {
                return Err(format!("Sea zone '{}' needs shallows '{kind}', which the continent lacks.", zone.name));
            }
        }
    }
    if sea.tints.len() > MAX_WATER_TINTS {
        return Err(format!("The sea has {} tints but a water map holds {MAX_WATER_TINTS}.", sea.tints.len()));
    }
    for (i, tint) in sea.tints.iter().enumerate() {
        if sea.tints[..i].iter().any(|t| t.name == tint.name) {
            return Err(format!("The sea names tint '{}' twice.", tint.name));
        }
        if tint.noise.as_ref().is_some_and(|n| !(n.scale > 0.0)) || tint.edge.as_ref().is_some_and(|e| !(e.scale > 0.0)) {
            return Err(format!("Sea tint '{}' needs a noise scale above 0.", tint.name));
        }
        if tint.edge.as_ref().is_some_and(|e| !(e.width > 0.0 && e.width <= 1.0)) {
            return Err(format!("Sea tint '{}' needs an edge width within (0, 1].", tint.name));
        }
    }
    for biome in &sea.biomes {
        if biome.surf.is_some_and(|s| !(0.0..=1.0).contains(&s)) {
            return Err(format!("Sea biome '{}' needs its surf within 0..1.", biome.name));
        }
        if let Some(name) = &biome.tint {
            if !sea.tints.iter().any(|t| &t.name == name) {
                return Err(format!("Sea biome '{}' names tint '{name}', which the sea lacks.", biome.name));
            }
        }
    }
    let t_bands = climate.temperature.cuts.len() + 1;
    if sea.cells.len() != t_bands {
        return Err(format!("Sea cells must have {t_bands} temperature rows."));
    }
    for row in &sea.cells {
        if row.len() != sea.zones.len() {
            return Err(format!("Sea cell rows must have {} zone entries.", sea.zones.len()));
        }
        for &biome in row {
            if biome < 0 || biome as usize >= sea.biomes.len() {
                return Err(format!("Sea cell biome index {biome} is out of range."));
            }
        }
    }
    Ok(())
}
