//! The parts of a climate preset that shape, surface and flood the ground.
//! Mirrors the TS types in `Biomes.ts`; fields no ported stage reads yet
//! (scatter) are skipped when a preset is deserialized.

use serde::{Deserialize, Deserializer};

/// A field that may be absent, null or undefined, any of which mean its
/// default.
fn or_default<'de, D: Deserializer<'de>, T: Default + Deserialize<'de>>(d: D) -> Result<T, D::Error> {
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ClimateConfig {
    pub temperature: ClimateAxis,
    pub moisture: ClimateAxis,
    pub continent: Option<ContinentConfig>,
    pub coast: Option<CoastConfig>,
    /// The water palette a water map's type weights index.
    #[serde(default, deserialize_with = "or_default")]
    pub water: Vec<WaterType>,
    pub lakes: Option<LakeConfig>,
    /// Metres of water a lake's surface loses a year. A pin's flow over this
    /// is the largest area its lake can grow to.
    pub evaporation: f64,
    pub biomes: Vec<Biome>,
    /// `cells[temperatureBand][moistureBand]` is an index into `biomes`.
    pub cells: Vec<Vec<i64>>,
    /// Biomes under the water. Without it the land biomes run to the bed.
    pub sea: Option<SeaConfig>,
    /// Films on the water's surface, such as scum or algae, at most
    /// `MAX_WATER_COVERS`. Land and sea biomes lay them with their
    /// `water_covers` rules.
    #[serde(default, deserialize_with = "or_default")]
    pub water_covers: Vec<WaterCover>,
}

/// A film on the water's surface. Its look is the renderer's concern; this
/// side places it.
#[derive(Deserialize, Clone, Debug)]
pub struct WaterCover {
    pub name: String,
}

/// How much of the water's surface a biome lays one cover over. Rules add up
/// over the biomes there, by their weights.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WaterCoverRule {
    /// The `ClimateConfig::water_covers` entry it lays.
    pub cover: String,
    /// 0..1: how much of the surface it covers where every selector holds.
    pub amount: f64,
    /// Only on water of this type. Without it, any water.
    pub water_type: Option<String>,
    /// Metres of water from the bed to the surface.
    pub depth: Option<Selector>,
    /// Metres to dry ground, up to `SHORE_CAP`.
    pub shore: Option<Selector>,
    pub noise: Option<NoiseSelector>,
}

/// Biomes under the water, picked by temperature and zone.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SeaConfig {
    /// Metres of water over which the sea biomes take the bed from the land's.
    pub handover: Band,
    pub zones: Vec<SeaZone>,
    pub biomes: Vec<SeaBiome>,
    /// `cells[temperatureBand][zone]` is an index into `biomes`.
    pub cells: Vec<Vec<i64>>,
    /// Tints the sea biomes give their water, at most `MAX_WATER_TINTS`.
    #[serde(default, deserialize_with = "or_default")]
    pub tints: Vec<WaterTint>,
}

/// A tint over the water of a sea biome. Its colours are the renderer's
/// concern; this side places it.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WaterTint {
    pub name: String,
    /// Metres of water from the bed to the surface.
    pub depth: Option<Selector>,
    /// Patches of tinted water, with clear water between them.
    pub noise: Option<NoiseSelector>,
    /// A ragged edge where the tint fades out.
    pub edge: Option<EdgeNoise>,
}

/// Moves an edge off a smooth ramp onto a noise field: a ramp's value `w`
/// covers fully where it passes the field's threshold there, and not at all
/// below it. The threshold runs over `0..1 - width`, so a full ramp still
/// covers everywhere and an empty one nowhere.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EdgeNoise {
    pub scale: f64,
    pub seed_salt: f64,
    /// 0..1: how much of the ramp each step of the edge blends over.
    pub width: f64,
}

/// One column of the sea's cells. Its weight is the product of its selectors,
/// shared out with the other zones there.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SeaZone {
    pub name: String,
    /// Weighted by this water type. Without it, any water.
    pub water_type: Option<String>,
    /// Metres of water from the bed to the surface.
    pub depth: Option<Selector>,
    /// Metres to dry ground, up to `SHORE_CAP`.
    pub shore: Option<Selector>,
    /// The continent's shallows weight over every kind, 0..1.
    pub shallows: Option<Selector>,
    /// Weighted by this kind of shallows. Without it, any water.
    pub shallows_kind: Option<String>,
    /// Replaces the sea's handover for this zone.
    pub handover: Option<Band>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SeaBiome {
    pub name: String,
    /// Surfaces the bed, base first.
    #[serde(default, deserialize_with = "or_default")]
    pub layers: Vec<Layer>,
    /// What grows on the bed. Every rule grows under water.
    #[serde(default, deserialize_with = "or_default")]
    pub scatter: Vec<ScatterRule>,
    /// The name of the `SeaConfig::tints` entry over this biome's water.
    /// Without it, the water stays clear.
    pub tint: Option<String>,
    /// 0..1: scale on the strength of the surf over this biome. Without it, 1.
    pub surf: Option<f64>,
    /// Films this biome lays on the water over it.
    #[serde(default, deserialize_with = "or_default")]
    pub water_covers: Vec<WaterCoverRule>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ClimateAxis {
    pub scale: f64,
    pub seed_salt: f64,
    pub cuts: Vec<f64>,
    pub blend_half_width: f64,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContinentConfig {
    pub scale: f64,
    pub seed_salt: f64,
    pub coast: f64,
    pub blend_half_width: f64,
    pub shelf_width: f64,
    pub shelf_depth: f64,
    pub slope_width: f64,
    pub ocean_depth: f64,
    pub coastal_moisture: Option<f64>,
    pub coastal_moisture_reach: Option<f64>,
    #[serde(default, deserialize_with = "or_default")]
    pub shallows: Vec<Shallows>,
}

/// One kind of stretch of coast where the sea bed stays shallow far out, over
/// gentle hills. Lengths in samples unless noted.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Shallows {
    pub name: String,
    pub scale: f64,
    pub seed_salt: f64,
    /// Over a 0..1 noise: where the coast is shallow.
    pub band: Band,
    /// Continent field units out from the coast the shallow bed runs before
    /// it falls away to the shelf.
    pub reach: f64,
    /// Continent field units over which it falls away. Without it, the
    /// continent's shelf width.
    pub falloff: Option<f64>,
    /// Metres below sea level of the shallow bed.
    pub depth: f64,
    /// Continent field units out from the coast over which the bed slopes
    /// down to `depth`.
    pub rise: f64,
    /// Continent field units inland over which the land rises from the sea.
    /// 0 leaves the land as its biomes shape it.
    #[serde(default)]
    pub inland: f64,
    /// Metres the hills rise and fall about that depth.
    pub hills: f64,
    pub hill_scale: f64,
}

/// Beaches where the ocean is close. Materials come in the splat palette.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CoastConfig {
    pub beach_height: f64,
    pub wet_height: f64,
    pub seabed_depth: f64,
    pub blend: f64,
    pub slope: Band,
}

/// One entry of the water palette. Only its name matters here.
#[derive(Deserialize, Clone, Debug)]
pub struct WaterType {
    pub name: String,
}

/// Seeded pins, at most one per cell. Lengths are in samples.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LakeConfig {
    pub cell_size: f64,
    pub seed_salt: f64,
    /// Share of cells that hold a pin.
    pub chance: f64,
    /// Least distance between two pins, in samples.
    pub spacing: f64,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Biome {
    pub name: String,
    pub deformations: Vec<Deformation>,
    pub erosion: Option<Erosion>,
    /// Surfaces the shape, base first.
    #[serde(default, deserialize_with = "or_default")]
    pub layers: Vec<Layer>,
    /// What grows here, one rule per scatter layer.
    #[serde(default, deserialize_with = "or_default")]
    pub scatter: Vec<ScatterRule>,
    /// Films this biome lays on the water within it: ponds, lakes, streams
    /// and the sea along its coast, unless a rule names a water type.
    #[serde(default, deserialize_with = "or_default")]
    pub water_covers: Vec<WaterCoverRule>,
}

/// How densely a biome grows one scatter layer. Rules do not composite: each
/// is its own density field.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScatterRule {
    /// The scatter layer's name.
    pub layer: String,
    /// Share of what the layer's footprint allows.
    pub density: f64,
    /// Degrees from horizontal.
    pub slope: Option<Selector>,
    /// Absolute world metres.
    pub height: Option<Selector>,
    pub noise: Option<NoiseSelector>,
    /// Metres below the water surface; negative is height above it.
    pub water_depth: Option<Selector>,
    /// Metres to dry ground, up to `SHORE_CAP`. Grows only where water reaches.
    pub shore: Option<Selector>,
    /// Grows only where this water type has weight.
    pub water_type: Option<String>,
    /// Grows under water. Otherwise the rule stops at the waterline.
    #[serde(default, deserialize_with = "or_default")]
    pub underwater: bool,
}

/// A smoothstep ramp from `from` to `to`. `from` above `to` fades out instead.
#[derive(Deserialize, Clone, Copy, Debug)]
pub struct Band {
    pub from: f64,
    pub to: f64,
}

/// One band, or several that must all apply.
#[derive(Deserialize, Clone, Debug)]
#[serde(untagged)]
pub enum Selector {
    One(Band),
    All(Vec<Band>),
}

/// Organic patches from a noise field of their own.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NoiseSelector {
    pub scale: f64,
    pub seed_salt: f64,
    pub band: Band,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Layer {
    pub material: String,
    /// Degrees from horizontal.
    pub slope: Option<Selector>,
    /// Absolute world metres.
    pub height: Option<Selector>,
    pub noise: Option<NoiseSelector>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Erosion {
    pub iterations: f64,
    pub talus_deg: f64,
    pub strength: f64,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Deformation {
    Fbm(Octaves),
    Ridged(Ridged),
    Terrace(Terrace),
    Eroded(Eroded),
    Dunes(Dunes),
}

/// An octave stack of simplex noise, shared by every noise-based kind.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Octaves {
    pub amplitude: f64,
    pub noise_scale: f64,
    pub octaves: f64,
    pub persistence: f64,
    pub lacunarity: f64,
    pub curve_exp: f64,
    pub seed_salt: f64,
}

impl Octaves {
    /// Octaves summed. A fractional count rounds up, as the TS loop did.
    pub fn count(&self) -> usize {
        self.octaves.max(0.0).ceil() as usize
    }
}

#[derive(Deserialize, Clone, Debug)]
pub struct Ridged {
    #[serde(flatten)]
    pub stack: Octaves,
    pub sharpness: f64,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Terrace {
    #[serde(flatten)]
    pub stack: Octaves,
    pub steps: f64,
    pub sharpness: f64,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Eroded {
    #[serde(flatten)]
    pub stack: Octaves,
    pub erosion: f64,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Dunes {
    pub amplitude: f64,
    pub wavelength: f64,
    pub angle_deg: f64,
    pub warp: f64,
    pub warp_scale: f64,
    pub sharpness: f64,
    pub seed_salt: f64,
}
