//! The one WASM module the rewild workers load. Each library crate does its
//! work in plain Rust, and this crate only exposes it to JS.

use wasm_bindgen::prelude::*;

/// A built BVH. Take each array once, then call `free()`.
#[wasm_bindgen]
pub struct BvhBuild {
    nodes: Vec<u32>,
    tri_indices: Vec<u32>,
}

#[wasm_bindgen]
impl BvhBuild {
    /// The nodes, in the layout `BVHTree` reads. Copied into a new
    /// `Uint32Array`. Empty after the first call.
    #[wasm_bindgen(js_name = takeNodes)]
    pub fn take_nodes(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.nodes)
    }

    /// The reordered triangle indices. Copied into a new `Uint32Array`. Empty
    /// after the first call.
    #[wasm_bindgen(js_name = takeTriIndices)]
    pub fn take_tri_indices(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.tri_indices)
    }
}

/// Builds a BVH over `vertices` (flat xyz). See `bvh::build`.
///
/// `strategy` is `'sah'` or `'center'`, as in `BVHOptions`.
#[wasm_bindgen(js_name = buildBvh)]
pub fn build_bvh(
    vertices: &[f32],
    indices: Option<Vec<u32>>,
    strategy: &str,
    max_depth: u32,
    max_leaf_triangles: u32,
) -> Result<BvhBuild, JsError> {
    let strategy = match strategy {
        "sah" => bvh::Strategy::Sah,
        "center" => bvh::Strategy::Center,
        other => return Err(JsError::new(&format!("unknown BVH strategy '{other}'"))),
    };
    let built = bvh::build(
        vertices,
        indices.as_deref(),
        bvh::Options {
            strategy,
            max_depth,
            max_leaf_triangles,
        },
    );
    Ok(BvhBuild {
        nodes: built.node_words(),
        tri_indices: built.tri_indices,
    })
}

/// Recomputes the bounds of a built BVH's `nodes` in place after `vertices`
/// move. See `bvh::refit`.
#[wasm_bindgen(js_name = refitBvh)]
pub fn refit_bvh(nodes: &mut [u32], vertices: &[f32], tri_indices: &[u32]) {
    bvh::refit(bvh::Node::from_words_mut(nodes), vertices, tri_indices);
}

/// A far map for the horizon, built a few rows at a time. See
/// `terrain::FarMap`. Take its arrays once it is done, then call `free()`.
#[wasm_bindgen]
pub struct FarMapBuild(terrain::FarMap);

#[wasm_bindgen]
impl FarMapBuild {
    /// A map of `texels`² over `span` metres centred on world (`centreX`,
    /// `centreZ`) of `generator`'s world, placing its far sprite layers'
    /// instances over it if `sprites`.
    #[wasm_bindgen(constructor)]
    pub fn new(generator: &TerrainGenerator, centre_x: f64, centre_z: f64, span: f64, texels: u32, sprites: bool) -> FarMapBuild {
        let slots = if sprites { generator.scatter.far_sprite_slots() } else { Vec::new() };
        FarMapBuild(terrain::FarMap::new(centre_x, centre_z, span, texels as usize, &slots))
    }

    /// Builds up to `rows` more rows of `generator`'s world; returns whether
    /// the map is complete.
    pub fn build(&mut self, generator: &TerrainGenerator, rows: u32) -> bool {
        self.0.build(&generator.heights, &generator.splat, &generator.scatter, rows as usize)
    }

    /// The sprite layers' slots, in the order `takeSprites` holds them.
    #[wasm_bindgen(js_name = spriteSlots)]
    pub fn sprite_slots(&self) -> Vec<u32> {
        self.0.sprites.iter().map(|layer| layer.slot as u32).collect()
    }

    /// Instances per sprite layer, in the order `takeSprites` holds them.
    #[wasm_bindgen(js_name = spriteCounts)]
    pub fn sprite_counts(&self) -> Vec<u32> {
        self.0.sprites.iter().map(|layer| (layer.instances.len() / terrain::scatter::FAR_SPRITE_STRIDE) as u32).collect()
    }

    /// Every sprite layer's instances in turn, FAR_SPRITE_STRIDE floats each:
    /// world x, world z, scale, and a roll from 0 to 1.
    #[wasm_bindgen(js_name = takeSprites)]
    pub fn take_sprites(&mut self) -> Vec<f32> {
        self.0.sprites.iter_mut().flat_map(|layer| std::mem::take(&mut layer.instances)).collect()
    }

    /// rg16float bits per texel: height, then continent.
    #[wasm_bindgen(js_name = takeGround)]
    pub fn take_ground(&mut self) -> Vec<u16> {
        std::mem::take(&mut self.0.ground)
    }

    /// Palette weights as two RGBA8 planes.
    #[wasm_bindgen(js_name = takeWeights)]
    pub fn take_weights(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.weights)
    }
}

/// A built chunk mesh. Take each array once, then call `free()`.
#[wasm_bindgen]
pub struct TerrainMeshBuild(terrain::mesh::Mesh);

#[wasm_bindgen]
impl TerrainMeshBuild {
    #[wasm_bindgen(js_name = takeVertices)]
    pub fn take_vertices(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.0.vertices)
    }

    #[wasm_bindgen(js_name = takeUvs)]
    pub fn take_uvs(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.0.uvs)
    }

    #[wasm_bindgen(js_name = takeNormals)]
    pub fn take_normals(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.0.normals)
    }

    #[wasm_bindgen(js_name = takeIndices)]
    pub fn take_indices(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.0.indices)
    }
}

/// The mesh of a `size` × `size` chunk at `lod` over `heights`, which carries
/// `apron` rings of neighbour samples. See `terrain::mesh::build`.
#[wasm_bindgen(js_name = buildTerrainMesh)]
pub fn build_terrain_mesh(
    heights: &[f32],
    size: u32,
    apron: u32,
    lod: u32,
    horizontal_scale: f64,
) -> Result<TerrainMeshBuild, JsError> {
    terrain::mesh::build(heights, size as usize, apron as usize, lod, horizontal_scale)
        .map(TerrainMeshBuild)
        .map_err(|e| JsError::new(&e))
}

/// Terrain generation for one world. Build once per climate preset, seed and
/// sea level, then generate chunks and sample points from it.
#[wasm_bindgen]
pub struct TerrainGenerator {
    heights: terrain::HeightGenerator,
    splat: terrain::SplatGenerator,
    scatter: terrain::ScatterGenerator,
}

/// An owned paint mask, copied in for one call.
struct OwnedMask {
    weights: Vec<u8>,
    size: usize,
    step: f64,
}

impl OwnedMask {
    fn view(&self) -> terrain::PaintMask<'_> {
        terrain::PaintMask {
            size: self.size,
            step: self.step,
            channels: self.weights.len() / (self.size * self.size),
            weights: &self.weights,
        }
    }
}

fn owned_mask(weights: Vec<u8>, size: u32, step: u32) -> Result<OwnedMask, JsError> {
    let plane = (size * size) as usize;
    if plane == 0 || !weights.len().is_multiple_of(plane) {
        return Err(JsError::new("Paint mask weights do not fill whole planes."));
    }
    Ok(OwnedMask { weights, size: size as usize, step: step as f64 })
}

/// What a chunk adds to scatter placement. See `terrain::ScatterRequest`.
#[wasm_bindgen]
#[derive(Default)]
pub struct ScatterRequestData {
    biome_mask: Option<OwnedMask>,
    density_mask: Option<OwnedMask>,
    kills: Vec<u32>,
    region: Option<terrain::scatter::SampleBox>,
    with_ids: bool,
    water: terrain::ChunkWater,
    shore: Option<OwnedMask>,
    ground: Option<Vec<f32>>,
}

#[wasm_bindgen]
impl ScatterRequestData {
    #[wasm_bindgen(constructor)]
    pub fn new() -> ScatterRequestData {
        ScatterRequestData::default()
    }

    /// The chunk's painted biomes, channel-major planes.
    #[wasm_bindgen(js_name = setBiomeMask)]
    pub fn set_biome_mask(&mut self, weights: Vec<u8>, size: u32, step: u32) -> Result<(), JsError> {
        self.biome_mask = Some(owned_mask(weights, size, step)?);
        Ok(())
    }

    /// The chunk's painted scatter density, channel-major planes.
    #[wasm_bindgen(js_name = setDensityMask)]
    pub fn set_density_mask(&mut self, weights: Vec<u8>, size: u32, step: u32) -> Result<(), JsError> {
        self.density_mask = Some(owned_mask(weights, size, step)?);
        Ok(())
    }

    /// Kill keys of the chunk's plucked instances, in any order.
    #[wasm_bindgen(js_name = setKills)]
    pub fn set_kills(&mut self, mut keys: Vec<u32>) {
        keys.sort_unstable();
        self.kills = keys;
    }

    /// Places only the cells overlapping chunk samples (x0, y0)–(x1, y1).
    #[wasm_bindgen(js_name = setRegion)]
    pub fn set_region(&mut self, x0: f64, y0: f64, x1: f64, y1: f64) {
        self.region = Some(terrain::scatter::SampleBox { x0, y0, x1, y1 });
    }

    /// Report each instance's kill key.
    #[wasm_bindgen(js_name = setWithIds)]
    pub fn set_with_ids(&mut self, with_ids: bool) {
        self.with_ids = with_ids;
    }

    #[wasm_bindgen(js_name = setWater)]
    pub fn set_water(&mut self, water: ChunkWaterData) {
        self.water = water.0;
    }

    /// The chunk's water map shore distance, one texel every `step` samples.
    #[wasm_bindgen(js_name = setShore)]
    pub fn set_shore(&mut self, shore: Vec<u8>, size: u32, step: u32) -> Result<(), JsError> {
        self.shore = Some(owned_mask(shore, size, step)?);
        Ok(())
    }

    /// The chunk's ground as its mesh is drawn, sunk under streams, which
    /// instances stand on. One per LOD-0 sample.
    #[wasm_bindgen(js_name = setGround)]
    pub fn set_ground(&mut self, ground: Vec<f32>) {
        self.ground = Some(ground);
    }
}

/// A chunk's scatter, one entry per layer that placed anything, in slot
/// order. Take each layer's arrays once, then call `free()`.
#[wasm_bindgen]
pub struct ScatterBuild(Vec<terrain::scatter::LayerInstances>);

#[wasm_bindgen]
impl ScatterBuild {
    #[wasm_bindgen(getter, js_name = layerCount)]
    pub fn layer_count(&self) -> usize {
        self.0.len()
    }

    /// Entry `i`'s library slot.
    pub fn slot(&self, i: usize) -> usize {
        self.0[i].slot
    }

    /// Entry `i`'s instance count.
    pub fn count(&self, i: usize) -> usize {
        self.0[i].count
    }

    /// Entry `i`'s instances, `INSTANCE_STRIDE` floats each.
    #[wasm_bindgen(js_name = takeData)]
    pub fn take_data(&mut self, i: usize) -> Vec<f32> {
        std::mem::take(&mut self.0[i].data)
    }

    /// Entry `i`'s kill keys; empty unless asked for.
    #[wasm_bindgen(js_name = takeIds)]
    pub fn take_ids(&mut self, i: usize) -> Vec<u32> {
        std::mem::take(&mut self.0[i].ids)
    }
}

fn from_js<T: serde::de::DeserializeOwned>(value: JsValue) -> Result<T, JsError> {
    serde_wasm_bindgen::from_value(value).map_err(|e| JsError::new(&e.to_string()))
}

fn to_js<T: serde::Serialize>(value: &T) -> Result<JsValue, JsError> {
    let serializer = serde_wasm_bindgen::Serializer::new().serialize_missing_as_null(true);
    value.serialize(&serializer).map_err(|e| JsError::new(&e.to_string()))
}

/// A chunk's water beside the ocean, copied in for one call: the pours that
/// reach it or its neighbours. See `terrain::ChunkWater`.
#[wasm_bindgen]
#[derive(Default)]
pub struct ChunkWaterData(terrain::ChunkWater);

#[wasm_bindgen]
impl ChunkWaterData {
    #[wasm_bindgen(constructor)]
    pub fn new() -> ChunkWaterData {
        ChunkWaterData::default()
    }

    /// A pour. `chunks` holds (cx, cy) pairs and `coverage` their planes in
    /// the same order. `sea` is the world sample where a lagoon meets the
    /// sea, empty for a lake. See `terrain::PouredWater`.
    #[wasm_bindgen(js_name = addPour)]
    #[allow(clippy::too_many_arguments)]
    pub fn add_pour(
        &mut self,
        body_id: u32,
        level: f64,
        pin_i: i32,
        pin_j: i32,
        sea: Vec<i32>,
        chunk_size: u32,
        step: u32,
        chunks: Vec<i32>,
        coverage: Vec<u8>,
    ) -> Result<(), JsError> {
        let plane = terrain::water::water_map_size(chunk_size as usize, step as usize).pow(2);
        if !chunks.len().is_multiple_of(2) || coverage.len() != plane * chunks.len() / 2 || !matches!(sea.len(), 0 | 2) {
            return Err(JsError::new("Poured lake planes do not match its chunks."));
        }
        let chunks: Vec<_> = chunks
            .as_chunks::<2>()
            .0
            .iter()
            .zip(coverage.chunks_exact(plane))
            .map(|(&[cx, cy], p)| terrain::pour::ChunkCoverage { cx, cy, coverage: p.to_vec() })
            .collect();
        let sea = (sea.len() == 2).then(|| (sea[0], sea[1]));
        self.0.pours.push(terrain::PouredWater::new(
            body_id,
            level,
            sea,
            (pin_i, pin_j),
            chunk_size as usize,
            step as usize,
            &chunks,
        ));
        Ok(())
    }

    /// A stream `width` metres across. `points` holds (x, z, surface) per
    /// point, `shares` the share of its flow per point, and `runs` the first
    /// point of each run and the end of the last. See `terrain::StreamLine`.
    #[wasm_bindgen(js_name = addStream)]
    pub fn add_stream(&mut self, width: f64, points: Vec<f32>, runs: Vec<u32>, shares: Vec<f32>) -> Result<(), JsError> {
        let count = points.len() / 3;
        if !points.len().is_multiple_of(3) || shares.len() != count || runs.len() < 2 || runs.iter().any(|&r| r as usize > count) || runs.windows(2).any(|r| r[1] < r[0]) {
            return Err(JsError::new("Stream points do not match its runs."));
        }
        let points = points
            .chunks_exact(3)
            .zip(shares)
            .map(|(p, share)| terrain::stream::StreamPoint { x: p[0], z: p[1], surface: p[2], share })
            .collect();
        let runs = runs.iter().map(|&r| r as usize).collect();
        self.0.streams.push(terrain::StreamLine { width, points, runs });
        Ok(())
    }
}

/// A pour's footprint and the stream from its outlet. Take its coverage and
/// ponds once, then call `free()`.
#[wasm_bindgen]
pub struct PourBuild {
    footprint: terrain::Footprint,
    read: Vec<(i32, i32)>,
    body_id: u32,
    stream: Option<terrain::StreamLine>,
    stream_chunks: Vec<i32>,
    stream_end: u32,
    stream_depth: f64,
    stream_flow: f64,
    ponds: Vec<Option<terrain::Footprint>>,
}

impl PourBuild {
    fn new(
        footprint: terrain::Footprint,
        stream: Option<terrain::Stream>,
        read: Vec<(i32, i32)>,
        body_id: u32,
        settings: &terrain::PourSettings,
    ) -> Self {
        let Some(stream) = stream else {
            return PourBuild {
                footprint,
                read,
                body_id,
                stream: None,
                stream_chunks: Vec::new(),
                stream_end: 0,
                stream_depth: 0.0,
                stream_flow: 0.0,
                ponds: Vec::new(),
            };
        };
        let line = stream.line();
        let stream_chunks = line.chunks(settings.chunk_size, settings.meters_per_sample).iter().flat_map(|&(cx, cy)| [cx, cy]).collect();
        let stream_end = match stream.end {
            terrain::stream::StreamEnd::Sea => 0,
            terrain::stream::StreamEnd::Lake => 1,
            terrain::stream::StreamEnd::Pond => 2,
            terrain::stream::StreamEnd::Steps => 3,
            terrain::stream::StreamEnd::Ponds => 4,
            terrain::stream::StreamEnd::Held => 5,
        };
        PourBuild {
            footprint,
            read,
            body_id,
            stream: Some(line),
            stream_chunks,
            stream_end,
            stream_depth: stream.depth,
            stream_flow: stream.flow,
            ponds: stream.ponds.into_iter().map(Some).collect(),
        }
    }
}

#[wasm_bindgen]
impl PourBuild {
    #[wasm_bindgen(getter, js_name = bodyId)]
    pub fn body_id(&self) -> u32 {
        self.body_id
    }

    #[wasm_bindgen(getter)]
    pub fn level(&self) -> f64 {
        self.footprint.level
    }

    /// 0: an outlet, 1: its flow, 2: the cap.
    #[wasm_bindgen(getter)]
    pub fn limit(&self) -> u32 {
        match self.footprint.limit {
            terrain::pour::Limit::Outlet => 0,
            terrain::pour::Limit::Flow => 1,
            terrain::pour::Limit::Cap => 2,
        }
    }

    /// Samples under water.
    #[wasm_bindgen(getter)]
    pub fn samples(&self) -> u32 {
        self.footprint.samples as u32
    }

    /// The world sample the water started from, as [i, j].
    pub fn start(&self) -> Vec<i32> {
        vec![self.footprint.start.0, self.footprint.start.1]
    }

    /// [i, j, height, water, sea], with water and sea 0 or 1; empty with no
    /// outlet.
    pub fn outlet(&self) -> Vec<f64> {
        self.footprint.outlet.map_or_else(Vec::new, |o| {
            vec![o.i as f64, o.j as f64, o.height, o.water as u8 as f64, o.sea as u8 as f64]
        })
    }

    /// [i0, j0, i1, j1], inclusive; empty with no lake.
    pub fn bounds(&self) -> Vec<i32> {
        self.footprint.bounds.map_or_else(Vec::new, |b| vec![b.i0, b.j0, b.i1, b.j1])
    }

    /// (cx, cy) pairs of the chunks the coverage planes belong to.
    #[wasm_bindgen(js_name = coverageChunks)]
    pub fn coverage_chunks(&self) -> Vec<i32> {
        self.footprint.chunks.iter().flat_map(|c| [c.cx, c.cy]).collect()
    }

    /// The coverage planes, in `coverageChunks` order.
    #[wasm_bindgen(js_name = takeCoverage)]
    pub fn take_coverage(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.footprint.chunks).into_iter().flat_map(|c| c.coverage).collect()
    }

    /// (cx, cy) pairs of every chunk the pour read.
    pub fn read(&self) -> Vec<i32> {
        self.read.iter().flat_map(|&(cx, cy)| [cx, cy]).collect()
    }

    /// Whether water runs out of the lake as a stream.
    #[wasm_bindgen(getter, js_name = hasStream)]
    pub fn has_stream(&self) -> bool {
        self.stream.is_some()
    }

    /// Metres across the stream; 0 with none.
    #[wasm_bindgen(getter, js_name = streamWidth)]
    pub fn stream_width(&self) -> f64 {
        self.stream.as_ref().map_or(0.0, |s| s.width)
    }

    /// Metres from the stream's bed to its surface; 0 with none.
    #[wasm_bindgen(getter, js_name = streamDepth)]
    pub fn stream_depth(&self) -> f64 {
        self.stream_depth
    }

    /// Cubic metres a second the stream carries; 0 with none.
    #[wasm_bindgen(getter, js_name = streamFlow)]
    pub fn stream_flow(&self) -> f64 {
        self.stream_flow
    }

    /// What the stream ran into. 0: the sea, 1: other water, 2: a pond with
    /// no outlet, 3: its step limit, 4: its pond limit, 5: the lake has no
    /// outlet, only the water running into it.
    #[wasm_bindgen(getter, js_name = streamEnd)]
    pub fn stream_end(&self) -> u32 {
        self.stream_end
    }

    /// (x, z, surface) per point of the stream's runs, end to end.
    #[wasm_bindgen(js_name = streamPoints)]
    pub fn stream_points(&self) -> Vec<f32> {
        self.stream.as_ref().map_or_else(Vec::new, |s| s.points.iter().flat_map(|p| [p.x, p.z, p.surface]).collect())
    }

    /// The share of the stream's flow per point: 1 throughout, unless a limit
    /// cut it short, when it falls to 0 at its end.
    #[wasm_bindgen(js_name = streamShares)]
    pub fn stream_shares(&self) -> Vec<f32> {
        self.stream.as_ref().map_or_else(Vec::new, |s| s.points.iter().map(|p| p.share).collect())
    }

    /// The first point of each run, then the end of the last.
    #[wasm_bindgen(js_name = streamRuns)]
    pub fn stream_runs(&self) -> Vec<u32> {
        self.stream.as_ref().map_or_else(Vec::new, |s| s.runs.iter().map(|&r| r as u32).collect())
    }

    /// (cx, cy) pairs of the chunks the stream or its wet banks reach.
    #[wasm_bindgen(js_name = streamChunks)]
    pub fn stream_chunks(&self) -> Vec<i32> {
        self.stream_chunks.clone()
    }

    /// Ponds the stream filled on its way.
    #[wasm_bindgen(getter, js_name = pondCount)]
    pub fn pond_count(&self) -> usize {
        self.ponds.len()
    }

    /// Pond `n` as a pour of its own, once.
    #[wasm_bindgen(js_name = takePond)]
    pub fn take_pond(&mut self, n: usize) -> Option<PourBuild> {
        let footprint = self.ponds.get_mut(n)?.take()?;
        let body_id = terrain::stream::pond_body_id(self.body_id, n);
        Some(PourBuild {
            footprint,
            read: Vec::new(),
            body_id,
            stream: None,
            stream_chunks: Vec::new(),
            stream_end: 0,
            stream_depth: 0.0,
            stream_flow: 0.0,
            ponds: Vec::new(),
        })
    }
}

/// A chunk's stream map. Take each array once, then call `free()`.
#[wasm_bindgen]
pub struct StreamMapBuild(terrain::stream::ChunkStreamMap);

#[wasm_bindgen]
impl StreamMapBuild {
    /// 0..255 per LOD-0 sample: how much of it is stream.
    #[wasm_bindgen(js_name = takeCoverage)]
    pub fn take_coverage(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.map.coverage)
    }

    /// World height of the stream's surface per sample.
    #[wasm_bindgen(js_name = takeSurface)]
    pub fn take_surface(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.0.map.surface)
    }

    /// RG8 snorm flow direction in world (x, z) per sample.
    #[wasm_bindgen(js_name = takeFlow)]
    pub fn take_flow(&mut self) -> Vec<i8> {
        std::mem::take(&mut self.0.map.flow)
    }

    /// 0..255 per sample: how wet the ground is by the stream.
    #[wasm_bindgen(js_name = takeWet)]
    pub fn take_wet(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.map.wet)
    }

    /// 0..255 per sample of the chunk and a one-sample apron around it.
    #[wasm_bindgen(js_name = takeApronCoverage)]
    pub fn take_apron_coverage(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.apron_coverage)
    }

    /// The stream's surface per sample of the chunk and its apron.
    #[wasm_bindgen(js_name = takeApronSurface)]
    pub fn take_apron_surface(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.0.apron_surface)
    }
}

/// The sea's pour into a chunk, and every chunk it read.
#[wasm_bindgen]
pub struct SeaPourBuild {
    pour: Option<PourBuild>,
    read: Vec<i32>,
}

#[wasm_bindgen]
impl SeaPourBuild {
    /// The pour, once; undefined where nothing joins the sea.
    #[wasm_bindgen(js_name = takePour)]
    pub fn take_pour(&mut self) -> Option<PourBuild> {
        self.pour.take()
    }

    /// (cx, cy) pairs of every chunk the pour read.
    pub fn read(&self) -> Vec<i32> {
        self.read.clone()
    }
}

/// `chunks` (cx, cy) pairs and `heights` their LOD-0 planes in the same order,
/// keyed by chunk.
fn known_chunk_heights(chunk_size: u32, chunks: &[i32], heights: &[f32]) -> Result<std::collections::HashMap<(i32, i32), Vec<f32>>, JsError> {
    let plane = (chunk_size * chunk_size) as usize;
    if !chunks.len().is_multiple_of(2) || heights.len() != plane * chunks.len() / 2 {
        return Err(JsError::new("Known chunk heights do not match their chunks."));
    }
    Ok(chunks.as_chunks::<2>().0.iter().zip(heights.chunks_exact(plane)).map(|(&[cx, cy], h)| ((cx, cy), h.to_vec())).collect())
}

/// A chunk's resolved water. Take each array once, then call `free()`.
#[wasm_bindgen]
pub struct ResolvedWaterBuild(terrain::water::ResolvedWater);

#[wasm_bindgen]
impl ResolvedWaterBuild {
    #[wasm_bindgen(getter)]
    pub fn covered(&self) -> bool {
        self.0.covered
    }

    #[wasm_bindgen(js_name = takeCoverage)]
    pub fn take_coverage(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.coverage)
    }

    #[wasm_bindgen(js_name = takeLevels)]
    pub fn take_levels(&mut self) -> Vec<f64> {
        std::mem::take(&mut self.0.levels)
    }

    #[wasm_bindgen(js_name = takeTypeWeights)]
    pub fn take_type_weights(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.type_weights)
    }

    #[wasm_bindgen(js_name = takeBodyIds)]
    pub fn take_body_ids(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.0.body_ids)
    }
}

/// A chunk's water map. Take each array once, then call `free()`.
#[wasm_bindgen]
pub struct WaterMapBuild(terrain::WaterMap);

#[wasm_bindgen]
impl WaterMapBuild {
    #[wasm_bindgen(getter, js_name = baseLevel)]
    pub fn base_level(&self) -> f64 {
        self.0.base_level
    }

    #[wasm_bindgen(getter, js_name = maxLevel)]
    pub fn max_level(&self) -> f64 {
        self.0.max_level
    }

    #[wasm_bindgen(getter)]
    pub fn shows(&self) -> bool {
        self.0.shows
    }

    /// f16 bits: water surface height − baseLevel.
    #[wasm_bindgen(js_name = takeLevel)]
    pub fn take_level(&mut self) -> Vec<u16> {
        std::mem::take(&mut self.0.level)
    }

    /// f16 bits: terrain height − baseLevel.
    #[wasm_bindgen(js_name = takeHeights)]
    pub fn take_heights(&mut self) -> Vec<u16> {
        std::mem::take(&mut self.0.heights)
    }

    #[wasm_bindgen(js_name = takeCoverage)]
    pub fn take_coverage(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.water.coverage)
    }

    #[wasm_bindgen(js_name = takeTypeWeights)]
    pub fn take_type_weights(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.water.type_weights)
    }

    #[wasm_bindgen(js_name = takeBodyIds)]
    pub fn take_body_ids(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.0.water.body_ids)
    }

    /// Metres to the nearest dry texel, up to `terrain::water::SHORE_CAP`.
    #[wasm_bindgen(js_name = takeShore)]
    pub fn take_shore(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.shore)
    }

    /// 1 where water stands at the texel.
    #[wasm_bindgen(js_name = takeWet)]
    pub fn take_wet(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.wet)
    }

    /// RGBA8 weights over the sea's tints.
    #[wasm_bindgen(js_name = takeTintWeights)]
    pub fn take_tint_weights(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.tint_weights)
    }

    /// 0..255: scale on the surf's strength, 255 for full surf.
    #[wasm_bindgen(js_name = takeSurf)]
    pub fn take_surf(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.surf)
    }

    /// RGBA8: how much of the surface each of the climate's water covers
    /// covers.
    #[wasm_bindgen(js_name = takeCoverWeights)]
    pub fn take_cover_weights(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.cover_weights)
    }

    /// The first texel each covering body owns, in texel order.
    #[wasm_bindgen(js_name = bodyTexels)]
    pub fn body_texels(&self) -> Vec<u32> {
        self.0.body_texels.clone()
    }

    /// The world level at each of `bodyTexels`.
    #[wasm_bindgen(js_name = bodyLevels)]
    pub fn body_levels(&self) -> Vec<f64> {
        self.0.body_texels.iter().map(|&t| self.0.water.levels[t as usize]).collect()
    }
}

#[wasm_bindgen]
impl TerrainGenerator {
    /// `climate` is a `ClimateConfig`; `splat` is `{ palette, coastMaterials }`
    /// (see `terrain::SplatSpec`); `scatterLayers` is the scatter layer library
    /// in slot order. Throws if any is invalid.
    #[wasm_bindgen(constructor)]
    pub fn new(
        climate: JsValue,
        splat: JsValue,
        scatter_layers: JsValue,
        seed: f64,
        sea_level: f64,
        meters_per_sample: f64,
    ) -> Result<TerrainGenerator, JsError> {
        let climate: terrain::ClimateConfig = from_js(climate)?;
        let spec: terrain::SplatSpec = from_js(splat)?;
        let layers: Vec<terrain::ScatterLayer> = from_js(scatter_layers)?;
        let scatter = terrain::ScatterGenerator::new(climate.clone(), layers, seed, sea_level, meters_per_sample)
            .map_err(|e| JsError::new(&e))?;
        let heights = terrain::HeightGenerator::new(climate.clone(), seed, sea_level, meters_per_sample)
            .map_err(|e| JsError::new(&e))?;
        let splat = terrain::SplatGenerator::new(climate, &spec, seed, sea_level, meters_per_sample)
            .map_err(|e| JsError::new(&e))?;
        Ok(TerrainGenerator { heights, splat, scatter })
    }

    /// A `width` × `height` height field at chunk offset (`offsetX`,
    /// `offsetY`). See `terrain::HeightGenerator`.
    pub fn heights(&self, width: u32, height: u32, offset_x: f64, offset_y: f64) -> Vec<f32> {
        self.heights.generate(width as usize, height as usize, offset_x, offset_y)
    }

    /// The un-eroded ground at lake-space (u, v).
    pub fn ground(&self, u: f64, v: f64) -> f64 {
        self.heights.sample(u, v).height
    }

    /// The biomes at lake-space (u, v), as a chunk resolves them, into
    /// `biomes` and `weights`; returns how many. `maskWeights` is the painted
    /// biome mask of the chunk there, if any (empty for none), and (`localX`,
    /// `localY`) the point's sample in that chunk. Each output holds the
    /// climate's biome count plus four.
    #[wasm_bindgen(js_name = biomesAt)]
    #[allow(clippy::too_many_arguments)]
    pub fn biomes_at(
        &self,
        u: f64,
        v: f64,
        mask_weights: &[u8],
        mask_size: u32,
        mask_step: u32,
        local_x: f64,
        local_y: f64,
        biomes: &mut [i32],
        weights: &mut [f64],
    ) -> usize {
        let mask = (!mask_weights.is_empty()).then(|| terrain::PaintMask {
            size: mask_size as usize,
            step: mask_step as f64,
            channels: mask_weights.len() / (mask_size * mask_size) as usize,
            weights: mask_weights,
        });
        let climate = self.heights.climate();
        let mut active = terrain::paint::ActiveBiomes::new(climate, mask.as_ref());
        active.resolve(climate, &self.heights.climate_at(u, v), mask.as_ref(), local_x, local_y);
        for i in 0..active.count {
            biomes[i] = active.biomes[i] as i32;
            weights[i] = active.weights[i];
        }
        active.count
    }

    /// Every seeded pin in the lake-space box [u0, u1] × [v0, v1], as
    /// `SeededPin` records.
    #[wasm_bindgen(js_name = seededPins)]
    pub fn seeded_pins(&self, u0: f64, v0: f64, u1: f64, v1: f64) -> Result<JsValue, JsError> {
        let pins = terrain::Lakes::of(&self.heights).map_or_else(Vec::new, |l| l.find(u0, v0, u1, v1));
        to_js(&pins)
    }

    /// Pours the seeded pin of cell (`cellX`, `cellY`) over chunks of
    /// `chunkSize` samples, with texels every `step`. `knownChunks` holds
    /// (cx, cy) pairs of sculpted chunks and `knownHeights` their LOD-0
    /// heights in the same order; every other chunk is generated. Undefined
    /// where the cell holds no pin.
    #[wasm_bindgen(js_name = pourSeededPin)]
    pub fn pour_seeded_pin(
        &self,
        chunk_size: u32,
        step: u32,
        cell_x: i32,
        cell_y: i32,
        known_chunks: Vec<i32>,
        known_heights: Vec<f32>,
    ) -> Result<Option<PourBuild>, JsError> {
        let known = known_chunk_heights(chunk_size, &known_chunks, &known_heights)?;
        let Some(pin) = terrain::Lakes::of(&self.heights).and_then(|l| l.at_cell(cell_x, cell_y)) else {
            return Ok(None);
        };
        let settings = terrain::PourSettings::of(&self.heights, chunk_size as usize, step as usize);
        let (footprint, stream, read) = terrain::pour::pour_seeded(&self.heights, &settings, &pin, known);
        Ok(Some(PourBuild::new(footprint, stream, read, pin.body_id, &settings)))
    }

    /// Pours placed pin `id` at world (`x`, `z`) with `flow` cubic metres a
    /// second. Chunks as for `pourSeededPin`.
    #[wasm_bindgen(js_name = pourPin)]
    #[allow(clippy::too_many_arguments)]
    pub fn pour_pin(
        &self,
        chunk_size: u32,
        step: u32,
        id: u32,
        x: f64,
        z: f64,
        flow: f64,
        known_chunks: Vec<i32>,
        known_heights: Vec<f32>,
    ) -> Result<PourBuild, JsError> {
        let known = known_chunk_heights(chunk_size, &known_chunks, &known_heights)?;
        let settings = terrain::PourSettings::of(&self.heights, chunk_size as usize, step as usize);
        let pin = terrain::WaterPin { x, z, flow };
        let (footprint, stream, read) = terrain::pour::pour_pin(&self.heights, &settings, &pin, known);
        Ok(PourBuild::new(footprint, stream, read, terrain::pour::pin_body_id(id), &settings))
    }

    /// The sea's pour into chunk (`cx`, `cy`), owned by the ocean. Chunks as
    /// for `pourSeededPin`; the second element of the result lists every chunk
    /// read. The build is undefined where nothing joins the sea.
    #[wasm_bindgen(js_name = pourSea)]
    pub fn pour_sea(
        &self,
        chunk_size: u32,
        step: u32,
        cx: i32,
        cy: i32,
        known_chunks: Vec<i32>,
        known_heights: Vec<f32>,
    ) -> Result<SeaPourBuild, JsError> {
        let known = known_chunk_heights(chunk_size, &known_chunks, &known_heights)?;
        let settings = terrain::PourSettings::of(&self.heights, chunk_size as usize, step as usize);
        let (footprint, read) = terrain::pour::pour_sea_chunk(&self.heights, &settings, cx, cy, known);
        let read: Vec<i32> = read.iter().flat_map(|&(cx, cy)| [cx, cy]).collect();
        let pour = footprint
            .map(|footprint| PourBuild::new(footprint, None, Vec::new(), terrain::lakes::OCEAN_BODY_ID, &settings));
        Ok(SeaPourBuild { pour, read })
    }

    /// What every pin cell overlapping the lake-space box did, as
    /// `LakeCellReport` records. For debugging.
    #[wasm_bindgen(js_name = inspectLakes)]
    pub fn inspect_lakes(&self, u0: f64, v0: f64, u1: f64, v1: f64) -> Result<JsValue, JsError> {
        let reports = terrain::Lakes::of(&self.heights).map_or_else(Vec::new, |l| l.inspect(u0, v0, u1, v1));
        to_js(&reports)
    }

    /// The water of a `chunkSize` chunk at chunk offset (`offsetX`,
    /// `offsetY`), one texel every `step` samples, from the ocean and `water`.
    pub fn water(
        &self,
        chunk_size: u32,
        step: u32,
        offset_x: f64,
        offset_y: f64,
        water: Option<ChunkWaterData>,
    ) -> ResolvedWaterBuild {
        ResolvedWaterBuild(terrain::water::resolve(
            &self.heights,
            chunk_size as usize,
            step as usize,
            offset_x,
            offset_y,
            water.map(|w| w.0).unwrap_or_default(),
        ))
    }

    /// The water map of a chunk with LOD-0 `heights`, or undefined where no
    /// water comes near the ground. `neighbourWet` holds nine texel planes of
    /// the neighbours' wet texels, the ones `neighbourPresent` flags; see
    /// `terrain::NeighbourWet`. See `terrain::water::build_map`.
    #[wasm_bindgen(js_name = waterMap)]
    #[allow(clippy::too_many_arguments)]
    pub fn water_map(
        &self,
        chunk_size: u32,
        step: u32,
        offset_x: f64,
        offset_y: f64,
        heights: &[f32],
        water: Option<ChunkWaterData>,
        neighbour_wet: &[u8],
        neighbour_present: u32,
    ) -> Result<Option<WaterMapBuild>, JsError> {
        let size = terrain::water::water_map_size(chunk_size as usize, step as usize);
        if neighbour_present != 0 && neighbour_wet.len() != 9 * size * size {
            return Err(JsError::new("Neighbour wet planes do not match the water map size."));
        }
        let neighbours = terrain::NeighbourWet { wet: neighbour_wet, present: neighbour_present };
        Ok(terrain::water::build_map(
            &self.heights,
            chunk_size as usize,
            step as usize,
            offset_x,
            offset_y,
            heights,
            water.map(|w| w.0).unwrap_or_default(),
            neighbours,
        )
        .map(WaterMapBuild))
    }

    /// The stream map of a `chunkSize` chunk at chunk offset (`offsetX`,
    /// `offsetY`) with LOD-0 `heights`, from the streams in `water`, or
    /// undefined where none reaches it. See `terrain::stream::chunk_stream_map`.
    #[wasm_bindgen(js_name = streamMap)]
    pub fn stream_map(
        &self,
        chunk_size: u32,
        offset_x: f64,
        offset_y: f64,
        heights: &[f32],
        water: Option<ChunkWaterData>,
    ) -> Result<Option<StreamMapBuild>, JsError> {
        let size = chunk_size as usize;
        if heights.len() != size * size {
            return Err(JsError::new("Stream map heights do not match the chunk size."));
        }
        let lines = water.map(|w| w.0.streams).unwrap_or_default();
        let mps = self.heights.meters_per_sample();
        Ok(terrain::stream::chunk_stream_map(mps, size, offset_x, offset_y, heights, &lines).map(StreamMapBuild))
    }

    /// Every scatter instance a `chunkSize` chunk at chunk offset (`offsetX`,
    /// `offsetY`) with LOD-0 `heights` carries. See
    /// `terrain::ScatterGenerator::generate`.
    pub fn scatter(
        &self,
        heights: &[f32],
        chunk_size: u32,
        offset_x: f64,
        offset_y: f64,
        request: ScatterRequestData,
    ) -> Result<ScatterBuild, JsError> {
        let request_data = request;
        let request = terrain::ScatterRequest {
            biome_mask: request_data.biome_mask.as_ref().map(OwnedMask::view),
            density_mask: request_data.density_mask.as_ref().map(OwnedMask::view),
            kills: &request_data.kills,
            region: request_data.region,
            with_ids: request_data.with_ids,
            water: request_data.water,
            shore: request_data.shore.as_ref().map(OwnedMask::view),
            ground: request_data.ground.as_deref(),
        };
        self.scatter
            .generate(&self.heights, heights, chunk_size as usize, offset_x, offset_y, request)
            .map(ScatterBuild)
            .map_err(|e| JsError::new(&e))
    }

    /// Writes the inclusive texel window (`x0`, `y0`)–(`x1`, `y1`) of a chunk's
    /// splat map into `out`, which holds the whole map. `maskWeights` is the
    /// chunk's painted biome mask, if any, with its `maskSize` and `maskStep`.
    /// `shore` is its water map shore distance, if any, one texel every
    /// `shoreStep` samples. See `terrain::SplatGenerator::generate`.
    #[allow(clippy::too_many_arguments)]
    pub fn splat(
        &self,
        heights: &[f32],
        width: u32,
        height: u32,
        offset_x: f64,
        offset_y: f64,
        mask_weights: Option<Vec<u8>>,
        mask_size: u32,
        mask_step: u32,
        water: Option<ChunkWaterData>,
        shore: Option<Vec<u8>>,
        shore_step: u32,
        x0: u32,
        y0: u32,
        x1: u32,
        y1: u32,
        out: &mut [u8],
    ) -> Result<(), JsError> {
        let mask = mask_weights.as_deref().map(|weights| terrain::PaintMask {
            size: mask_size as usize,
            step: mask_step as f64,
            channels: weights.len() / (mask_size * mask_size) as usize,
            weights,
        });
        let shore = match shore {
            Some(texels) => {
                let size = terrain::water::water_map_size(width as usize, shore_step as usize) as u32;
                Some(owned_mask(texels, size, shore_step)?)
            }
            None => None,
        };
        let shore = shore.as_ref().map(OwnedMask::view);
        let region = terrain::Region {
            x0: x0 as usize,
            y0: y0 as usize,
            x1: x1 as usize,
            y1: y1 as usize,
        };
        self.splat.generate(
            &self.heights,
            heights,
            width as usize,
            height as usize,
            offset_x,
            offset_y,
            mask.as_ref(),
            water.map(|w| w.0).unwrap_or_default(),
            shore.as_ref(),
            region,
            out,
        );
        Ok(())
    }

    /// The sea biomes at lake-space (u, v) over water `depth` metres from bed
    /// to surface, into `weights`, one per sea biome; returns their sum, the
    /// sea's share there. `typeWeights` are the water's weights over the water
    /// palette, `shore` metres to dry ground. 0 for a climate with no sea.
    #[wasm_bindgen(js_name = seaBiomesAt)]
    #[allow(clippy::too_many_arguments)]
    pub fn sea_biomes_at(
        &self,
        u: f64,
        v: f64,
        depth: f64,
        coverage: f64,
        shore: f64,
        type_weights: &[f64],
        weights: &mut [f64],
    ) -> f64 {
        let climate = self.heights.climate();
        let (Some(sea), Some(mut resolver)) = (&climate.sea, terrain::sea::SeaResolver::new(climate)) else {
            return 0.0;
        };
        let water = terrain::sea::SeaWater { depth, coverage, shore, types: type_weights };
        let values = self.heights.climate_at(u, v);
        let share = resolver.resolve(sea, &climate.temperature, &values, &water);
        for (out, &w) in weights.iter_mut().zip(&resolver.weights) {
            *out = w;
        }
        share
    }
}

/// A patch of LOD-0 heights over world samples from (`x0`, `z0`), `width` a
/// row, for one brush edit. See `terrain::edit::Patch`.
#[allow(clippy::too_many_arguments)]
fn edit_patch<'a>(
    heights: &'a mut [f32],
    flags: &'a [u8],
    x0: i32,
    z0: i32,
    width: u32,
    span: u32,
    meters_per_sample: f64,
    planes: &[usize],
) -> Result<terrain::edit::Patch<'a>, JsError> {
    let width = width as usize;
    if !heights.len().is_multiple_of(width) || flags.len() != heights.len() {
        return Err(JsError::new("Patch heights and flags do not fill whole rows."));
    }
    if planes.iter().any(|&len| len != heights.len()) {
        return Err(JsError::new("Patch planes do not match its heights."));
    }
    if span == 0 || !span.is_multiple_of(2) {
        return Err(JsError::new(&format!("A chunk span of {span} samples is not even.")));
    }
    Ok(terrain::edit::Patch { heights, flags, x0, z0, width, span: span as i32, meters_per_sample })
}

/// Applies a sculpt stamp to a patch and returns the (cx, cy) of each chunk it
/// changed. `brush` is a `SculptBrushType`. `baseline` holds the generated
/// heights over the patch for `'reset'`, and may be empty otherwise.
/// `target` is the flatten height and `kernel` the smooth half-width. See
/// `terrain::edit::sculpt`.
#[wasm_bindgen(js_name = sculptStamp)]
#[allow(clippy::too_many_arguments)]
pub fn sculpt_stamp(
    heights: &mut [f32],
    flags: &[u8],
    x0: i32,
    z0: i32,
    width: u32,
    span: u32,
    meters_per_sample: f64,
    baseline: &[f32],
    brush: &str,
    centre_x: f64,
    centre_z: f64,
    radius: f64,
    amount: f64,
    target: f64,
    kernel: u32,
) -> Result<Vec<i32>, JsError> {
    use terrain::edit::Brush;
    let brush = match brush {
        "raise" => Brush::Raise,
        "lower" => Brush::Lower,
        "smooth" => Brush::Smooth { kernel: kernel as usize },
        "flatten" => Brush::Flatten { target },
        "reset" => Brush::Reset,
        other => return Err(JsError::new(&format!("unknown sculpt brush '{other}'"))),
    };
    let planes: &[usize] = if matches!(brush, Brush::Reset) { &[baseline.len()] } else { &[] };
    let mut patch = edit_patch(heights, flags, x0, z0, width, span, meters_per_sample, planes)?;
    let stamp = terrain::edit::SculptStamp { brush, centre_x, centre_z, radius, amount };
    Ok(terrain::edit::sculpt(&mut patch, &stamp, baseline).chunks())
}
