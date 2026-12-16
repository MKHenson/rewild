use crate::config::*;
use crate::water::ChunkWater;
use crate::HeightGenerator;

fn stack(amplitude: f64, noise_scale: f64, seed_salt: f64) -> Octaves {
    Octaves {
        amplitude,
        noise_scale,
        octaves: 5.0,
        persistence: 0.5,
        lacunarity: 2.0,
        curve_exp: 1.5,
        seed_salt,
    }
}

fn biome(name: &str, deformations: Vec<Deformation>, erosion: Option<Erosion>) -> Biome {
    Biome { name: name.into(), deformations, erosion, layers: Vec::new(), scatter: Vec::new(), water_covers: Vec::new() }
}

/// Two biomes split by temperature, every deformation kind, erosion and a
/// continent, at scales small enough that one chunk crosses all of them.
fn climate(erosion: bool) -> ClimateConfig {
    let plain = biome("plain", vec![Deformation::Fbm(stack(20.0, 60.0, 0.0))], None);
    let mountain = biome(
        "mountain",
        vec![
            Deformation::Eroded(Eroded { stack: stack(120.0, 90.0, 0.0), erosion: 1.0 }),
            Deformation::Ridged(Ridged { stack: stack(60.0, 40.0, 7.0), sharpness: 2.0 }),
            Deformation::Terrace(Terrace { stack: stack(30.0, 70.0, 9.0), steps: 5.0, sharpness: 0.6 }),
            Deformation::Dunes(Dunes {
                amplitude: 4.0,
                wavelength: 12.0,
                angle_deg: 30.0,
                warp: 0.5,
                warp_scale: 40.0,
                sharpness: 0.5,
                seed_salt: 3.0,
            }),
        ],
        erosion.then_some(Erosion { iterations: 6.0, talus_deg: 30.0, strength: 0.5 }),
    );
    ClimateConfig {
        temperature: ClimateAxis { scale: 150.0, seed_salt: 11.0, cuts: vec![0.5], blend_half_width: 0.1 },
        moisture: ClimateAxis { scale: 150.0, seed_salt: 13.0, cuts: vec![], blend_half_width: 0.1 },
        continent: Some(ContinentConfig {
            scale: 300.0,
            seed_salt: 17.0,
            coast: 0.45,
            blend_half_width: 0.03,
            shelf_width: 0.05,
            shelf_depth: 8.0,
            slope_width: 0.1,
            ocean_depth: 60.0,
            coastal_moisture: Some(0.1),
            coastal_moisture_reach: Some(0.1),
            shallows: Vec::new(),
        }),
        coast: None,
        water: Vec::new(),
        lakes: None,
        evaporation: 1.0,
        biomes: vec![plain, mountain],
        cells: vec![vec![0], vec![1]],
        sea: None,
        water_covers: Vec::new(),
    }
}

fn generator(erosion: bool) -> HeightGenerator {
    HeightGenerator::new(climate(erosion), 4321.0, 2.0, 2.0).unwrap()
}

const SIZE: usize = 65;

#[test]
fn shallows_raise_the_sea_bed_out_to_their_reach() {
    use crate::climate::{continent_seabed_depth, seabed_depth, shallows_land_scale};
    let mut c = climate(false).continent.unwrap();
    let kind = |name: &str, rise: f64, inland: f64| Shallows {
        name: name.into(),
        scale: 200.0,
        seed_salt: 5.0,
        band: Band { from: 0.4, to: 0.6 },
        reach: 0.1,
        falloff: None,
        depth: 1.5,
        rise,
        inland,
        hills: 2.0,
        hill_scale: 20.0,
    };
    c.shallows = vec![kind("rocks", 0.001, 0.0), kind("strand", 0.08, 0.05)];
    let out = |u: f64| c.coast - u;
    let at = |c: &ContinentConfig, u: f64, w: [f64; 2], hill: f64| {
        seabed_depth(c, out(u), &[w[0], w[1], 0.0, 0.0], &[hill; 4])
    };
    assert_eq!(at(&c, 0.08, [0.0, 0.0], 0.5), continent_seabed_depth(&c, out(0.08)));
    assert!((at(&c, 0.08, [1.0, 0.0], 0.0) - 1.5).abs() < 1e-9);
    assert!((at(&c, 0.08, [1.0, 0.0], 0.5) - 0.5).abs() < 1e-9);
    assert!((at(&c, 0.04, [0.0, 1.0], 0.0) - 0.75).abs() < 1e-9);
    assert!((at(&c, 0.08, [1.0, 1.0], 0.0) - 1.5).abs() < 1e-9);
    assert_eq!(at(&c, 0.2, [1.0, 0.0], 0.5), continent_seabed_depth(&c, out(0.2)));
    assert_eq!(at(&c, -0.01, [1.0, 0.0], 0.5), 0.0);
    assert_eq!(shallows_land_scale(&c, out(-0.01), &[1.0, 0.0, 0.0, 0.0]), 1.0);
    assert_eq!(shallows_land_scale(&c, out(0.0), &[0.0, 1.0, 0.0, 0.0]), 0.0);
    assert_eq!(shallows_land_scale(&c, out(0.0), &[0.0, 0.5, 0.0, 0.0]), 0.0);
    assert_eq!(shallows_land_scale(&c, out(-0.06), &[0.0, 1.0, 0.0, 0.0]), 1.0);
}

#[test]
fn is_deterministic() {
    let a = generator(true).generate(SIZE, SIZE, 128.0, -64.0);
    let b = generator(true).generate(SIZE, SIZE, 128.0, -64.0);
    assert_eq!(a, b);
}

#[test]
fn shares_exact_edges_with_its_neighbours() {
    let g = generator(true);
    let step = (SIZE - 1) as f64;
    for (ox, oy) in [(0.0, 0.0), (448.0, -320.0), (-2048.0, 1024.0)] {
        let here = g.generate(SIZE, SIZE, ox, oy);
        let east = g.generate(SIZE, SIZE, ox + step, oy);
        let north = g.generate(SIZE, SIZE, ox, oy + step);
        for k in 0..SIZE {
            assert_eq!(here[SIZE - 1 + k * SIZE], east[k * SIZE], "east edge at {ox},{oy} row {k}");
            assert_eq!(here[k], north[k + (SIZE - 1) * SIZE], "north edge at {ox},{oy} column {k}");
        }
    }
}

#[test]
fn erodes_without_changing_the_field_size() {
    let g = generator(true);
    let eroded = g.generate(SIZE, SIZE, 0.0, 0.0);
    let raw = generator(false).generate(SIZE, SIZE, 0.0, 0.0);
    assert_eq!(eroded.len(), SIZE * SIZE);
    assert_ne!(eroded, raw);
}

#[test]
fn skips_erosion_only_where_it_would_move_nothing() {
    let mut c = super::tests::lakes::lake_climate();
    c.lakes = None;
    c.biomes[1].erosion = Some(Erosion { iterations: 6.0, talus_deg: 30.0, strength: 0.5 });
    let g = HeightGenerator::new(c, 9001.0, 0.0, 2.0).unwrap();
    let step = (SIZE - 1) as f64;
    let (mut skipped, mut eroded) = (0, 0);
    for j in -6..6 {
        for i in -6..6 {
            let (ox, oy) = (i as f64 * step * 3.0, j as f64 * step * 3.0);
            let grid = g.eroded_grid(SIZE, SIZE, ox, oy);
            if g.erodes_within(&grid) {
                eroded += 1;
            } else {
                skipped += 1;
            }
            assert_eq!(g.generate(SIZE, SIZE, ox, oy), g.generate_on(&grid, SIZE, SIZE, ox, oy, true));
        }
    }
    assert!(skipped > 0 && eroded > 0, "{skipped} skipped, {eroded} eroded");
}

#[test]
fn samples_the_ground_it_generates() {
    let g = generator(false);
    let (ox, oy) = (300.0, -200.0);
    let field = g.generate(SIZE, SIZE, ox, oy);
    for (i, j) in [(0, 0), (17, 40), (64, 64)] {
        let x = i as f64 - SIZE as f64 / 2.0 + ox;
        let y = j as f64 - SIZE as f64 / 2.0 - oy;
        assert_eq!(field[i + j * SIZE], g.sample(x, y).height as f32);
    }
}

#[test]
fn lowers_open_ocean_onto_the_sea_bed() {
    let g = generator(false);
    let mut found = false;
    for k in 0..400 {
        let (x, y) = (k as f64 * 37.0, k as f64 * -23.0);
        if g.continent(x, y) < 0.3 {
            found = true;
            assert!(g.sample(x, y).height < 2.0 - 8.0);
        }
    }
    assert!(found, "no open ocean sampled");
}

fn rejection(c: ClimateConfig) -> String {
    HeightGenerator::new(c, 1.0, 0.0, 2.0).err().expect("preset was accepted")
}

#[test]
fn rejects_bad_presets() {
    let mut c = climate(true);
    c.cells = vec![vec![0]];
    assert!(rejection(c).contains("temperature rows"));

    let mut c = climate(true);
    c.cells[1][0] = 5;
    assert!(rejection(c).contains("out of range"));

    let mut c = climate(true);
    c.biomes[1].erosion.as_mut().unwrap().iterations = 49.0;
    assert!(rejection(c).contains("iterations"));

    let mut c = climate(true);
    c.evaporation = 0.0;
    assert!(rejection(c).contains("evaporation"));
}

#[test]
fn interpolates_climate_close_to_the_exact_fields() {
    use crate::climate::ClimateField;
    use math::Simplex;
    // The default preset's scales; the other tests shrink them to fit a chunk.
    let mut c = climate(false);
    c.temperature.scale = 1500.0;
    c.moisture.scale = 1200.0;
    c.continent.as_mut().unwrap().scale = 4500.0;
    let simplex = Simplex::new(4321.0);
    let field = ClimateField::new(4321.0, &c);
    let mut worst: f64 = 0.0;
    for k in 0..2000 {
        let (x, y) = (k as f64 * 13.7 - 9000.0, k as f64 * -7.3 + 4000.0);
        let (a, b) = (field.sample(&c, &simplex, x, y), field.exact(&c, &simplex, x, y));
        worst = worst
            .max((a.temperature - b.temperature).abs())
            .max((a.continent - b.continent).abs());
    }
    // Coast and biome blends span 0.03 and more of these fields.
    assert!(worst < 1e-3, "worst climate error {worst}");
}

mod splat {
    use super::*;
    use crate::{PaintMask, Region, SplatGenerator, SplatSpec};

    fn layer(material: &str, slope: Option<Band>, height: Option<Band>, noise: Option<NoiseSelector>) -> Layer {
        Layer { material: material.into(), slope: slope.map(Selector::One), height: height.map(Selector::One), noise }
    }

    /// The heights climate with layers, noise patches and a coast.
    fn surfaced() -> ClimateConfig {
        let mut c = climate(false);
        c.biomes[0].layers = vec![
            layer("grass", None, None, None),
            layer("rock", Some(Band { from: 20.0, to: 40.0 }), None, None),
        ];
        c.biomes[1].layers = vec![
            layer("rock", None, None, None),
            layer(
                "snow",
                None,
                Some(Band { from: 80.0, to: 120.0 }),
                Some(NoiseSelector { scale: 30.0, seed_salt: 5.0, band: Band { from: 0.3, to: 0.6 } }),
            ),
        ];
        c.coast = Some(CoastConfig {
            beach_height: 3.0,
            wet_height: 0.5,
            seabed_depth: 2.0,
            blend: 1.0,
            slope: Band { from: 30.0, to: 15.0 },
        });
        c
    }

    fn spec() -> SplatSpec {
        SplatSpec {
            palette: ["grass", "rock", "snow", "sand", "wet", "seabed"].map(String::from).to_vec(),
            coast_materials: ["sand", "wet", "seabed"].map(String::from).to_vec(),
        }
    }

    fn generator() -> SplatGenerator {
        SplatGenerator::new(surfaced(), &spec(), 4321.0, 2.0, 2.0).unwrap()
    }

    fn whole() -> Region {
        Region { x0: 0, y0: 0, x1: SIZE - 1, y1: SIZE - 1 }
    }

    fn splat(g: &SplatGenerator, heights: &[f32], mask: Option<&PaintMask>, region: Region, out: &mut [u8]) {
        let ground = HeightGenerator::new(surfaced(), 4321.0, 2.0, 2.0).unwrap();
        g.generate(&ground, heights, SIZE, SIZE, 128.0, -64.0, mask, ChunkWater::default(), None, region, out);
    }

    fn heights() -> Vec<f32> {
        HeightGenerator::new(surfaced(), 4321.0, 2.0, 2.0).unwrap().generate(SIZE, SIZE, 128.0, -64.0)
    }

    /// The texel's weights summed, as bytes.
    fn channel_sum(out: &[u8], texel: usize) -> u32 {
        let plane = SIZE * SIZE * 4;
        (0..4).map(|slot| out[plane + texel * 4 + slot] as u32).sum()
    }

    /// Palette channel `channel`'s weight at `texel`, as a byte: the weight of
    /// the slot whose id names it, 0 if no slot does.
    fn weight_of(out: &[u8], texel: usize, channel: usize) -> u8 {
        let plane = SIZE * SIZE * 4;
        (0..4)
            .filter(|&slot| out[plane + texel * 4 + slot] > 0 && out[texel * 4 + slot] as usize == channel)
            .map(|slot| out[plane + texel * 4 + slot])
            .sum()
    }

    #[test]
    fn sums_to_one_at_every_texel() {
        let mut out = vec![0u8; SIZE * SIZE * 8];
        splat(&generator(), &heights(), None, whole(), &mut out);
        for texel in 0..SIZE * SIZE {
            let sum = channel_sum(&out, texel);
            assert!((251..=259).contains(&sum), "texel {texel} sums to {sum}");
        }
    }

    #[test]
    fn uses_more_than_one_material() {
        let mut out = vec![0u8; SIZE * SIZE * 8];
        splat(&generator(), &heights(), None, whole(), &mut out);
        let used = (0..6).filter(|&c| (0..SIZE * SIZE).any(|t| weight_of(&out, t, c) > 0)).count();
        assert!(used >= 3, "only {used} materials used");
    }

    #[test]
    fn leaves_texels_outside_the_region_alone() {
        let mut out = vec![7u8; SIZE * SIZE * 8];
        let region = Region { x0: 10, y0: 20, x1: 30, y1: 25 };
        splat(&generator(), &heights(), None, region, &mut out);
        for y in 0..SIZE {
            for x in 0..SIZE {
                let inside = (10..=30).contains(&x) && (20..=25).contains(&y);
                assert_eq!(channel_sum(&out, x + y * SIZE) == 7 * 4, !inside, "texel {x},{y}");
            }
        }
    }

    #[test]
    fn saturated_paint_replaces_the_climate() {
        // Every texel painted fully as the mountain (biome 1), whose base is rock.
        let size = (SIZE - 1) / 4 + 1;
        let mut weights = vec![0u8; size * size * 2];
        weights[size * size..].fill(255);
        let mask = PaintMask { size, step: 4.0, channels: 2, weights: &weights };
        // Above the beach and below the snow line.
        let flat = vec![50.0f32; SIZE * SIZE];
        let mut out = vec![0u8; SIZE * SIZE * 8];
        splat(&generator(), &flat, Some(&mask), whole(), &mut out);
        for texel in 0..SIZE * SIZE {
            assert_eq!(weight_of(&out, texel, 1), 255, "texel {texel} is not rock");
        }
    }

    mod encode {
        use crate::splat::{encode_texel, MAX_SPLAT_LAYERS};

        #[test]
        fn keeps_the_strongest_four_strongest_first() {
            let mut splat = [0.0; MAX_SPLAT_LAYERS];
            splat[6] = 0.4;
            splat[2] = 0.3;
            splat[0] = 0.15;
            splat[5] = 0.1;
            splat[3] = 0.05;
            let (ids, weights) = encode_texel(&splat);
            assert_eq!(ids, [6, 2, 0, 5]);
            assert_eq!(weights, [102, 77, 38, 26]);
        }

        #[test]
        fn leaves_unused_slots_empty() {
            let mut splat = [0.0; MAX_SPLAT_LAYERS];
            splat[4] = 1.0;
            assert_eq!(encode_texel(&splat), ([4, 0, 0, 0], [255, 0, 0, 0]));
        }

        #[test]
        fn breaks_ties_toward_the_lower_id() {
            let mut splat = [0.0; MAX_SPLAT_LAYERS];
            splat[7] = 0.5;
            splat[1] = 0.5;
            assert_eq!(encode_texel(&splat).0, [1, 7, 0, 0]);
        }
    }

    #[test]
    fn rejects_a_material_missing_from_the_palette() {
        let mut s = spec();
        s.palette.retain(|m| m != "snow");
        let err = SplatGenerator::new(surfaced(), &s, 1.0, 0.0, 2.0).err().expect("accepted");
        assert!(err.contains("snow"));
    }

    mod layers {
        use super::*;
        use crate::splat::layer_weights;

        fn weights(layers: &[Layer], height: f64, slope: f64, noise: f64) -> Vec<f64> {
            let mut out = vec![0.0; layers.len()];
            layer_weights(layers, height, slope, |_| noise, &mut out);
            out
        }

        /// Dirt, then rock on steep ground, then snow up high that slides off
        /// cliffs (an inverted slope band).
        fn mountain() -> Vec<Layer> {
            vec![
                layer("dirt", None, None, None),
                layer("rock", Some(Band { from: 30.0, to: 45.0 }), None, None),
                layer("snow", Some(Band { from: 40.0, to: 25.0 }), Some(Band { from: 100.0, to: 130.0 }), None),
            ]
        }

        fn mottled(band: Band) -> Vec<Layer> {
            vec![
                layer("base", None, None, None),
                layer("patch", None, None, Some(NoiseSelector { scale: 20.0, seed_salt: 11.0, band })),
            ]
        }

        #[test]
        fn gives_a_single_layer_all_the_weight() {
            let solo = [layer("only", None, None, None)];
            assert_eq!(weights(&solo, 0.0, 0.0, 0.0), [1.0]);
            assert_eq!(weights(&solo, 500.0, 89.0, 0.0), [1.0]);
        }

        #[test]
        fn sums_to_one_and_never_goes_negative() {
            for h in (0..=200).step_by(10) {
                for s in (0..=90).step_by(5) {
                    let w = weights(&mountain(), h as f64, s as f64, 0.0);
                    assert!((w.iter().sum::<f64>() - 1.0).abs() < 1e-10);
                    assert!(w.iter().all(|&v| v >= 0.0), "{w:?} at {h} m, {s}°");
                }
            }
        }

        #[test]
        fn lets_a_partial_top_layer_reveal_what_is_beneath() {
            // High, but too steep for snow: the rock beneath takes it all.
            assert_eq!(weights(&mountain(), 150.0, 60.0, 0.0), [0.0, 1.0, 0.0]);
            assert_eq!(weights(&mountain(), 150.0, 0.0, 0.0), [0.0, 0.0, 1.0]);
        }

        #[test]
        fn buries_lower_layers_under_a_selectorless_layer() {
            let plain = |names: &[&str]| names.iter().map(|n| layer(n, None, None, None)).collect::<Vec<_>>();
            assert_eq!(weights(&plain(&["a", "b"]), 50.0, 20.0, 0.0), [0.0, 1.0]);
            assert_eq!(weights(&plain(&["a", "b", "c"]), 50.0, 20.0, 0.0), [0.0, 0.0, 1.0]);
        }

        #[test]
        fn splits_and_ramps_by_noise() {
            let biome = mottled(Band { from: 0.45, to: 0.55 });
            assert_eq!(weights(&biome, 50.0, 20.0, 0.2), [1.0, 0.0]);
            assert_eq!(weights(&biome, 50.0, 20.0, 0.8), [0.0, 1.0]);
            assert!((weights(&biome, 50.0, 20.0, 0.5)[1] - 0.5).abs() < 1e-9);
        }

        #[test]
        fn inverts_with_the_band() {
            let inverted = mottled(Band { from: 0.55, to: 0.45 });
            assert_eq!(weights(&inverted, 50.0, 20.0, 0.8)[1], 0.0);
            assert_eq!(weights(&inverted, 50.0, 20.0, 0.2)[1], 1.0);
        }

        #[test]
        fn multiplies_noise_with_the_other_selectors() {
            let mut biome = mottled(Band { from: 0.45, to: 0.55 });
            biome[1].slope = Some(Selector::One(Band { from: 10.0, to: 20.0 }));
            assert_eq!(weights(&biome, 50.0, 0.0, 0.8), [1.0, 0.0]);
            assert_eq!(weights(&biome, 50.0, 30.0, 0.2), [1.0, 0.0]);
            assert_eq!(weights(&biome, 50.0, 30.0, 0.8), [0.0, 1.0]);
        }

        #[test]
        fn multiplies_several_bands_into_a_plateau() {
            let mut biome = vec![layer("base", None, None, None), layer("band", None, None, None)];
            biome[1].height = Some(Selector::All(vec![Band { from: 10.0, to: 20.0 }, Band { from: 60.0, to: 50.0 }]));
            assert_eq!(weights(&biome, 35.0, 0.0, 0.0), [0.0, 1.0]);
            assert_eq!(weights(&biome, 5.0, 0.0, 0.0), [1.0, 0.0]);
            assert_eq!(weights(&biome, 70.0, 0.0, 0.0), [1.0, 0.0]);
        }

        #[test]
        fn leaves_entries_past_the_layer_count_alone() {
            let mut out = [-1.0; 4];
            layer_weights(&[layer("only", None, None, None)], 0.0, 0.0, |_| 0.0, &mut out);
            assert_eq!(out, [1.0, -1.0, -1.0, -1.0]);
        }
    }
}

mod lakes {
    use super::*;
    use crate::lakes::{pin_flow, Outcome, PIN_FLOW_MAX, PIN_FLOW_MIN};
    use crate::{Lakes, SeededPin};

    pub fn lake_config() -> LakeConfig {
        LakeConfig { cell_size: 400.0, seed_salt: 70001.0, chance: 1.0, spacing: 10.0 }
    }

    /// Gentle plains, steep mountains and a coast, at scales a few pin cells
    /// cross.
    pub fn lake_climate() -> ClimateConfig {
        let plain = biome("plain", vec![Deformation::Fbm(stack(12.0, 400.0, 0.0))], None);
        let mountain =
            biome("mountain", vec![Deformation::Ridged(Ridged { stack: stack(160.0, 160.0, 7.0), sharpness: 2.0 })], None);
        let mut c = climate(false);
        c.temperature = ClimateAxis { scale: 900.0, seed_salt: 11.0, cuts: vec![0.6], blend_half_width: 0.05 };
        if let Some(continent) = c.continent.as_mut() {
            continent.scale = 2400.0;
            continent.coast = 0.4;
        }
        c.biomes = vec![plain, mountain];
        c.water = vec![WaterType { name: "ocean".into() }, WaterType { name: "lake".into() }];
        c.lakes = Some(lake_config());
        c
    }

    pub fn ground(c: ClimateConfig) -> HeightGenerator {
        HeightGenerator::new(c, 9001.0, 0.0, 2.0).unwrap()
    }

    pub const AREA: f64 = 400.0 * 6.0;

    pub fn pins_in(g: &HeightGenerator) -> Vec<SeededPin> {
        Lakes::of(g).map_or_else(Vec::new, |l| l.find(-AREA, -AREA, AREA, AREA))
    }

    fn in_sea(g: &HeightGenerator, u: f64, v: f64) -> bool {
        let s = g.sample(u, v);
        let continent = g.climate().continent.clone().unwrap();
        s.height < g.sea_level() && crate::climate::ocean_coverage(&continent, s.continent) > 0.0
    }

    #[test]
    fn finds_the_same_pins_from_any_box_they_lie_in() {
        let g = ground(lake_climate());
        let pins = pins_in(&g);
        assert!(pins.len() > 10);
        assert_eq!(pins_in(&g), pins);
        let finder = Lakes::of(&g).unwrap();
        for pin in pins.iter().take(5) {
            let found = finder.find(pin.u - 1.0, pin.v - 1.0, pin.u + 1.0, pin.v + 1.0);
            assert_eq!(found, vec![pin.clone()]);
        }
    }

    #[test]
    fn keeps_pins_their_spacing_apart() {
        let pins = pins_in(&ground(lake_climate()));
        for (i, a) in pins.iter().enumerate() {
            for b in &pins[i + 1..] {
                assert!((a.u - b.u).hypot(a.v - b.v) >= lake_config().spacing);
            }
        }
    }

    #[test]
    fn picks_flows_evenly_on_a_log_scale_over_the_whole_pin_range() {
        assert!((pin_flow(0.0) - PIN_FLOW_MIN).abs() < 1e-12);
        assert!((pin_flow(1.0) - PIN_FLOW_MAX).abs() < 1e-9);
        assert!((pin_flow(0.5) - (PIN_FLOW_MIN * PIN_FLOW_MAX).sqrt()).abs() < 1e-9);
        let mut flows: Vec<f64> = pins_in(&ground(lake_climate())).iter().map(|p| p.flow).collect();
        flows.sort_by(f64::total_cmp);
        assert!(flows.iter().all(|&f| (PIN_FLOW_MIN..=PIN_FLOW_MAX).contains(&f)));
        assert!(flows[0] < 0.005 && flows[flows.len() - 1] > 0.5, "{flows:?}");
        let median = flows[flows.len() / 2];
        let middle = (PIN_FLOW_MIN * PIN_FLOW_MAX).sqrt();
        assert!(median > middle / 10.0 && median < middle * 10.0, "{median}");
    }

    #[test]
    fn places_pins_on_steep_ground_as_well_as_gentle() {
        let g = ground(lake_climate());
        let slope = |p: &SeededPin| {
            let h = |du: f64, dv: f64| g.sample(p.u + du, p.v + dv).height;
            let (dx, dy) = (h(2.0, 0.0) - h(-2.0, 0.0), h(0.0, 2.0) - h(0.0, -2.0));
            (dx.hypot(dy) / (4.0 * g.meters_per_sample())).atan().to_degrees()
        };
        let pins = pins_in(&g);
        assert!(pins.iter().any(|p| slope(p) > 15.0));
        assert!(pins.iter().any(|p| slope(p) < 5.0));
    }

    #[test]
    fn makes_no_pins_in_the_sea_or_without_a_lake_config() {
        let g = ground(lake_climate());
        let pins = pins_in(&g);
        assert!(pins.iter().all(|p| !in_sea(&g, p.u, p.v)));
        let reports = Lakes::of(&g).unwrap().inspect(-AREA, -AREA, AREA, AREA);
        assert!(reports.iter().any(|r| r.outcome == Outcome::Ocean));
        let mut ocean = lake_climate();
        ocean.continent.as_mut().unwrap().coast = 2.0;
        assert!(pins_in(&ground(ocean)).is_empty());
        let mut none = lake_climate();
        none.lakes = None;
        assert!(Lakes::of(&ground(none)).is_none());
    }

    #[test]
    fn gives_every_pin_its_own_body() {
        let pins = pins_in(&ground(lake_climate()));
        let mut ids: Vec<_> = pins.iter().map(|p| p.body_id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), pins.len());
        assert!(!ids.contains(&crate::lakes::OCEAN_BODY_ID));
    }

    #[test]
    fn reports_every_cell_and_the_pins_find_finds() {
        let g = ground(lake_climate());
        let lakes = Lakes::of(&g).unwrap();
        let size = lake_config().cell_size;
        let reports = lakes.inspect(0.0, 0.0, size * 3.0 - 1.0, size * 3.0 - 1.0);
        assert_eq!(reports.len(), 9);
        let mut reported: Vec<_> = reports.iter().filter_map(|r| r.pin.as_ref().map(|p| p.body_id)).collect();
        let mut found: Vec<_> = lakes.find(0.0, 0.0, size * 3.0 - 1.0, size * 3.0 - 1.0).iter().map(|p| p.body_id).collect();
        reported.sort();
        found.sort();
        assert_eq!(reported, found);
        for r in &reports {
            assert_eq!(r.outcome == Outcome::Pin, r.pin.is_some());
        }
    }
}

mod water {
    use super::lakes::{ground, lake_climate, pins_in};
    use super::*;
    use crate::water::{
        build_map, resolve, to_f16, SHORE_CAP, SWASH_REACH, WET_BAND_REACH,
    };
    use crate::pour::{pour_seeded, Footprint, Limit, PourSettings, POUR_CAP};
    use crate::{NeighbourWet, PouredWater, SeededPin};

    const CHUNK: usize = 65;
    const STEP: usize = 4;
    const TEXELS: usize = (CHUNK - 1) / STEP + 1;

    fn with_coast(coast: f64) -> HeightGenerator {
        let mut c = lake_climate();
        c.continent.as_mut().unwrap().coast = coast;
        c.lakes = None;
        ground(c)
    }

    fn flat(height: f32) -> Vec<f32> {
        vec![height; CHUNK * CHUNK]
    }

    fn from_f16(half: u16) -> f64 {
        let sign = if half & 0x8000 != 0 { -1.0 } else { 1.0 };
        let exponent = ((half >> 10) & 0x1f) as i32;
        let mantissa = (half & 0x3ff) as f64;
        if exponent == 0 {
            return sign * mantissa * 2f64.powi(-24);
        }
        sign * (1.0 + mantissa / 1024.0) * 2f64.powi(exponent - 15)
    }

    #[test]
    fn rounds_to_half_precision_as_the_ts_does() {
        // toFloat16 in float16.ts.
        assert_eq!(to_f16(0.0), 0);
        assert_eq!(to_f16(1.0), 0x3c00);
        assert_eq!(to_f16(-2.5), 0xc100);
        assert_eq!(to_f16(65520.0), 0x7c00);
        assert_eq!(to_f16(1.0e-7), 0x0002);
        assert_eq!(to_f16(f64::NAN), 0x7e00);
    }

    #[test]
    fn is_none_inland_and_where_the_ground_stands_above_the_sea() {
        let inland = with_coast(-1.0);
        assert!(build_map(&inland, CHUNK, STEP, 0.0, 0.0, &flat(-5.0), ChunkWater::default(), NeighbourWet::default()).is_none());
        let sea = with_coast(2.0);
        assert!(build_map(&sea, CHUNK, STEP, 0.0, 0.0, &flat(5.0), ChunkWater::default(), NeighbourWet::default()).is_none());
    }

    #[test]
    fn finds_a_single_hollow_below_sea_level_between_texels() {
        let sea = with_coast(2.0);
        let mut heights = flat(5.0);
        heights[3 + 5 * CHUNK] = -1.0;
        assert!(build_map(&sea, CHUNK, STEP, 0.0, 0.0, &heights, ChunkWater::default(), NeighbourWet::default()).unwrap().shows);
    }

    #[test]
    fn keeps_a_map_that_shows_no_water_for_ground_within_the_wet_band() {
        let sea = with_coast(2.0);
        let mut heights = flat(5.0);
        heights[3 + 5 * CHUNK] = ((SWASH_REACH + WET_BAND_REACH) / 2.0) as f32;
        let map = build_map(&sea, CHUNK, STEP, 0.0, 0.0, &heights, ChunkWater::default(), NeighbourWet::default()).unwrap();
        assert!(!map.shows);
    }

    #[test]
    fn stores_terrain_heights_relative_to_the_base_level() {
        let sea = HeightGenerator::new(with_coast(2.0).climate().clone(), 9001.0, 1000.0, 2.0).unwrap();
        let heights: Vec<f32> = (0..CHUNK * CHUNK).map(|i| 1000.0 - 3.0 + (i % 7) as f32 * 0.9).collect();
        let map = build_map(&sea, CHUNK, STEP, 0.0, 0.0, &heights, ChunkWater::default(), NeighbourWet::default()).unwrap();
        assert_eq!(map.base_level, 1000.0);
        for my in 0..TEXELS {
            for mx in 0..TEXELS {
                let source = heights[mx * STEP + my * STEP * CHUNK] as f64 - 1000.0;
                // Within 3 m of the level, f16 steps are under 2 mm.
                assert!((from_f16(map.heights[mx + my * TEXELS]) - source).abs() < 0.002);
            }
        }
    }

    // Metres between texels in `with_coast` worlds.
    const TEXEL_M: f64 = STEP as f64 * 2.0;

    #[test]
    fn measures_shore_distance_rising_from_the_coast() {
        let sea = with_coast(2.0);
        let mut heights = flat(-5.0);
        for y in 0..CHUNK {
            for x in 0..=8 {
                heights[x + y * CHUNK] = 5.0;
            }
        }
        let map = build_map(&sea, CHUNK, STEP, 0.0, 0.0, &heights, ChunkWater::default(), NeighbourWet::default()).unwrap();
        let row = TEXELS / 2;
        for mx in 0..TEXELS {
            let expected = if mx <= 2 { 0.0 } else { (mx - 2) as f64 * TEXEL_M };
            assert_eq!(map.shore[mx + row * TEXELS] as f64, expected, "texel {mx}");
        }
    }

    #[test]
    fn caps_shore_distance_in_open_water() {
        let sea = with_coast(2.0);
        let map = build_map(&sea, CHUNK, STEP, 0.0, 0.0, &flat(-30.0), ChunkWater::default(), NeighbourWet::default()).unwrap();
        assert!(map.shore.iter().all(|&d| d as f64 == SHORE_CAP));
    }

    #[test]
    fn reads_a_neighbours_wet_texels_over_the_generated_ones() {
        let sea = with_coast(2.0);
        let mut island = flat(-30.0);
        for y in 0..CHUNK {
            for x in 56..CHUNK {
                island[x + y * CHUNK] = 5.0;
            }
        }
        let left = build_map(&sea, CHUNK, STEP, 0.0, 0.0, &island, ChunkWater::default(), NeighbourWet::default()).unwrap();
        assert_eq!(left.wet[TEXELS - 1], 0);
        assert_eq!(left.wet[0], 1);

        let mut planes = vec![0u8; 9 * TEXELS * TEXELS];
        planes[3 * TEXELS * TEXELS..4 * TEXELS * TEXELS].copy_from_slice(&left.wet);
        let neighbours = NeighbourWet { wet: &planes, present: 1 << 3 };
        // The shared edge is the same ground in both chunks.
        let mut beside = flat(-30.0);
        for y in 0..CHUNK {
            beside[y * CHUNK] = 5.0;
        }
        let span = (CHUNK - 1) as f64;
        let right = build_map(&sea, CHUNK, STEP, span, 0.0, &beside, ChunkWater::default(), neighbours).unwrap();
        let alone = build_map(&sea, CHUNK, STEP, span, 0.0, &flat(-30.0), ChunkWater::default(), NeighbourWet::default()).unwrap();
        let row = TEXELS / 2;
        for mx in 1..6 {
            assert_eq!(right.shore[mx + row * TEXELS] as f64, mx as f64 * TEXEL_M, "texel {mx}");
            assert_eq!(alone.shore[mx + row * TEXELS] as f64, SHORE_CAP);
        }
    }

    #[test]
    fn counts_dry_ground_in_the_next_chunk() {
        let mut c = lake_climate();
        c.continent.as_mut().unwrap().scale = 40.0;
        c.continent.as_mut().unwrap().coast = 0.5;
        c.lakes = None;
        let g = ground(c);
        let span = (CHUNK - 1) as f64;
        let chunk = |ox: f64, oy: f64| {
            let heights = g.generate(CHUNK, CHUNK, ox, oy);
            build_map(&g, CHUNK, STEP, ox, oy, &heights, ChunkWater::default(), NeighbourWet::default())
        };
        let mut compared = 0;
        for k in 0..12 {
            let (ox, oy) = (k as f64 * span, 0.0);
            let (Some(left), Some(right)) = (chunk(ox, oy), chunk(ox + span, oy)) else {
                continue;
            };
            for i in 0..TEXELS {
                let a = left.shore[i * TEXELS + TEXELS - 1] as f64;
                let b = right.shore[i * TEXELS] as f64;
                if a == 0.0 && b == 0.0 || a == SHORE_CAP && b == SHORE_CAP {
                    continue;
                }
                assert_eq!(a, b, "offset {ox}");
                compared += 1;
            }
        }
        assert!(compared > 0, "no shared edge crosses a coast");
    }

    #[test]
    fn shares_edge_texels_with_its_neighbours() {
        let mut c = lake_climate();
        c.continent.as_mut().unwrap().scale = 40.0;
        c.continent.as_mut().unwrap().coast = 0.5;
        let g = ground(c);
        let span = (CHUNK - 1) as f64;
        let at = |ox: f64, oy: f64| resolve(&g, CHUNK, STEP, ox, oy, ChunkWater::default());
        let (centre, right, below) = (at(0.0, 0.0), at(span, 0.0), at(0.0, span));
        let (mut wet, mut dry) = (0, 0);
        for i in 0..TEXELS {
            assert_eq!(right.coverage[i * TEXELS], centre.coverage[i * TEXELS + TEXELS - 1]);
            assert_eq!(below.coverage[(TEXELS - 1) * TEXELS + i], centre.coverage[i]);
        }
        for &c in &centre.coverage {
            if c == 255 {
                wet += 1;
            } else if c == 0 {
                dry += 1;
            }
        }
        assert!(wet > 0 && dry > 0);
    }

    // The first seeded pin whose pour `pick` takes, the pour, and a chunk
    // offset whose centre sample sits on the sample it filled from.
    fn lake_chunk(pick: impl Fn(&Footprint, &PouredWater) -> bool) -> (HeightGenerator, SeededPin, f64, f64, PouredWater) {
        let g = ground(lake_climate());
        let settings = PourSettings { chunk_size: CHUNK, step: STEP, meters_per_sample: 2.0, evaporation: 1.0, cap: POUR_CAP };
        for pin in pins_in(&g) {
            let (footprint, _, _) = pour_seeded(&g, &settings, &pin, Default::default());
            let poured = footprint.water(pin.body_id, &settings);
            if !pick(&footprint, &poured) {
                continue;
            }
            let (i, j) = poured.pin;
            let (ox, oy) = ((i as f64 - 0.5).round(), -(j as f64 - 0.5).round());
            return (g, pin, ox, oy, poured);
        }
        panic!("no seeded pin pours as asked");
    }

    // A lake that fills to an outlet on dry ground, a few texels across.
    fn a_lake(footprint: &Footprint, poured: &PouredWater) -> bool {
        footprint.limit == Limit::Outlet && poured.sea.is_none() && footprint.samples > 400
    }

    #[test]
    fn fills_a_lake_with_lake_water_from_its_pin() {
        let (g, pin, ox, oy, poured) = lake_chunk(a_lake);
        let level = poured.level;
        let water = resolve(&g, CHUNK, STEP, ox, oy, ChunkWater { pours: vec![poured], ..Default::default() });
        let t = (TEXELS - 1) / 2;
        let texel = t + t * TEXELS;
        assert_eq!(water.coverage[texel], 255);
        assert_eq!(water.body_ids[texel], pin.body_id);
        assert_eq!(water.levels[texel], level);
        assert_eq!(water.type_weights[texel * 4 + 1], 255);
    }

    // A pour over chunk (0, 0)'s texel columns `columns`, every row.
    fn columns_pour(body_id: u32, level: f64, columns: std::ops::RangeInclusive<usize>) -> PouredWater {
        let mut coverage = vec![0u8; TEXELS * TEXELS];
        for my in 0..TEXELS {
            for mx in columns.clone() {
                coverage[mx + my * TEXELS] = 255;
            }
        }
        let chunks = [crate::pour::ChunkCoverage { cx: 0, cy: 0, coverage }];
        PouredWater::new(body_id, level, None, (0, 0), CHUNK, STEP, &chunks)
    }

    #[test]
    fn gives_water_beside_a_higher_lake_to_the_lower_one_it_spills_into() {
        let g = with_coast(-1.0);
        let pours = vec![columns_pour(1, 10.0, 0..=7), columns_pour(2, 5.0, 8..=16)];
        let water = resolve(&g, CHUNK, STEP, 0.0, 0.0, ChunkWater { pours, ..Default::default() });
        let row = TEXELS / 2 * TEXELS;
        assert_eq!((water.body_ids[row + 4], water.levels[row + 4]), (1, 10.0));
        for mx in 8..TEXELS {
            assert_eq!((water.body_ids[row + mx], water.levels[row + mx], water.coverage[row + mx]), (2, 5.0, 255), "texel {mx}");
        }
    }

    #[test]
    fn lends_a_texel_between_two_lakes_the_lower_level() {
        let g = with_coast(-1.0);
        let pours = vec![columns_pour(1, 10.0, 0..=6), columns_pour(2, 5.0, 8..=16)];
        let water = resolve(&g, CHUNK, STEP, 0.0, 0.0, ChunkWater { pours, ..Default::default() });
        let row = TEXELS / 2 * TEXELS;
        assert_eq!((water.coverage[row + 7], water.levels[row + 7]), (0, 5.0));
    }

    #[test]
    fn gives_a_pond_under_a_higher_lake_to_the_lake() {
        let g = with_coast(-1.0);
        let pours = vec![columns_pour(2, 5.0, 6..=9), columns_pour(1, 10.0, 0..=16)];
        let water = resolve(&g, CHUNK, STEP, 0.0, 0.0, ChunkWater { pours, ..Default::default() });
        let row = TEXELS / 2 * TEXELS;
        for mx in 0..TEXELS {
            assert_eq!((water.body_ids[row + mx], water.levels[row + mx]), (1, 10.0), "texel {mx}");
        }
    }

    #[test]
    fn keeps_a_pond_a_higher_lake_only_reaches_the_edge_of() {
        let g = with_coast(-1.0);
        let pours = vec![columns_pour(2, 5.0, 6..=12), columns_pour(1, 10.0, 0..=7)];
        let water = resolve(&g, CHUNK, STEP, 0.0, 0.0, ChunkWater { pours, ..Default::default() });
        let row = TEXELS / 2 * TEXELS;
        assert_eq!((water.body_ids[row + 10], water.levels[row + 10]), (2, 5.0));
    }

    #[test]
    fn runs_a_stream_from_a_seeded_pin_on_steep_ground() {
        let g = ground(lake_climate());
        let settings = PourSettings { chunk_size: CHUNK, step: STEP, meters_per_sample: 2.0, evaporation: 1.0, cap: POUR_CAP };
        let steep = |p: &SeededPin| {
            let h = |du: f64, dv: f64| g.sample(p.u + du, p.v + dv).height;
            (h(2.0, 0.0) - h(-2.0, 0.0)).hypot(h(0.0, 2.0) - h(0.0, -2.0)) / 8.0 > 0.5
        };
        let pins: Vec<_> = pins_in(&g).into_iter().filter(steep).take(5).collect();
        assert!(!pins.is_empty());
        for pin in pins {
            let (_, stream, _) = pour_seeded(&g, &settings, &pin, Default::default());
            let stream = stream.expect("water on steep ground runs as a stream");
            let first = stream.runs[0][0];
            let (x, z) = crate::lakes::lake_to_world(pin.u, pin.v, 2.0);
            assert!(((first.x as f64) - x).hypot((first.z as f64) - z) < 6.0, "starts at the pin");
        }
    }

    #[test]
    fn leaves_no_lake_water_unpoured() {
        let (g, _, ox, oy, _) = lake_chunk(a_lake);
        let water = resolve(&g, CHUNK, STEP, ox, oy, ChunkWater::default());
        assert!(water.type_weights.chunks(4).all(|w| w[1] == 0));
    }

    #[test]
    fn blends_a_lagoon_from_lake_water_at_the_pin_to_sea_water_at_the_sea() {
        // Over every texel row, from its pin at column 0 to the sea at column
        // 16. Sample i of texel column mx is mx·STEP − 32.
        let g = with_coast(-1.0);
        let coverage = vec![255u8; TEXELS * TEXELS];
        let chunks = [crate::pour::ChunkCoverage { cx: 0, cy: 0, coverage }];
        let lagoon = PouredWater::new(7, 0.0, Some((32, 0)), (-32, 0), CHUNK, STEP, &chunks);
        let water = resolve(&g, CHUNK, STEP, 0.0, 0.0, ChunkWater { pours: vec![lagoon], ..Default::default() });
        let row = TEXELS / 2 * TEXELS;
        let (pin, mouth) = (row, row + TEXELS - 1);
        assert_eq!((water.body_ids[pin], water.levels[pin]), (7, 0.0));
        assert!(water.type_weights[pin * 4 + 1] > water.type_weights[pin * 4]);
        assert!(water.type_weights[mouth * 4] > water.type_weights[mouth * 4 + 1]);
    }
}

mod mesh {
    use crate::mesh::{build, lod_step, Mesh};

    const SIZE: usize = 33;

    // A field with an apron ring, from world sample position.
    fn field(apron: usize, offset: (i64, i64), height: impl Fn(f64, f64) -> f64) -> Vec<f32> {
        let f = SIZE + 2 * apron;
        let mut h = Vec::with_capacity(f * f);
        for y in 0..f {
            for x in 0..f {
                let wx = (x as i64 - apron as i64 + offset.0) as f64;
                let wy = (y as i64 - apron as i64 + offset.1) as f64;
                h.push(height(wx, wy) as f32);
            }
        }
        h
    }

    fn hills(x: f64, y: f64) -> f64 {
        (x * 0.3).sin() * 4.0 + (y * 0.17).cos() * 6.0
    }

    fn normal(m: &Mesh, i: usize) -> [f32; 3] {
        [m.normals[i * 3], m.normals[i * 3 + 1], m.normals[i * 3 + 2]]
    }

    #[test]
    fn lays_one_vertex_every_lod_step_plus_a_skirt_per_edge() {
        let h = field(0, (0, 0), |_, _| 0.0);
        for lod in [0, 1, 2, 4, 8] {
            let m = build(&h, SIZE, 0, lod, 2.0).unwrap();
            let vpl = (SIZE - 1) / lod_step(lod) + 1;
            assert_eq!(m.vertices.len(), (vpl * vpl + 4 * vpl) * 3);
            assert_eq!(m.uvs.len(), m.vertices.len() / 3 * 2);
            assert_eq!(m.normals.len(), m.vertices.len());
            assert_eq!(m.indices.len(), ((vpl - 1) * (vpl - 1) + 4 * (vpl - 1)) * 6);
            let count = (m.vertices.len() / 3) as u32;
            assert!(m.indices.iter().all(|&i| i < count));
        }
    }

    #[test]
    fn centres_the_chunk_and_runs_z_against_the_sample_rows() {
        let m = build(&field(0, (0, 0), |_, _| 0.0), SIZE, 0, 0, 2.0).unwrap();
        let half = (SIZE - 1) as f32;
        assert_eq!(&m.vertices[..3], &[-half, 0.0, half]);
        let last = (SIZE * SIZE - 1) * 3;
        assert_eq!(&m.vertices[last..last + 3], &[half, 0.0, -half]);
        assert_eq!(&m.uvs[(SIZE * SIZE - 1) * 2..SIZE * SIZE * 2], &[1.0, 1.0]);
    }

    #[test]
    fn faces_every_surface_triangle_up() {
        let m = build(&field(1, (0, 0), hills), SIZE, 1, 0, 2.0).unwrap();
        let surface = (SIZE - 1) * (SIZE - 1) * 6;
        let v = |i: u32| {
            let i = i as usize * 3;
            [m.vertices[i] as f64, m.vertices[i + 1] as f64, m.vertices[i + 2] as f64]
        };
        for t in m.indices[..surface].chunks(3) {
            let (a, b, c) = (v(t[0]), v(t[1]), v(t[2]));
            let (e1, e2) = ([b[0] - a[0], b[2] - a[2]], [c[0] - a[0], c[2] - a[2]]);
            // y of (b - a) × (c - a).
            assert!(e1[1] * e2[0] - e1[0] * e2[1] > 0.0);
        }
    }

    #[test]
    fn tilts_normals_against_the_slope() {
        // Rising 1 m per sample toward +x, at 2 m per sample.
        let m = build(&field(1, (0, 0), |x, _| x), SIZE, 1, 0, 2.0).unwrap();
        let n = normal(&m, SIZE * 16 + 16);
        let expected = 1.0 / 5f32.sqrt();
        assert!((n[0] + expected).abs() < 1e-6 && (n[1] - 2.0 * expected).abs() < 1e-6 && n[2].abs() < 1e-6);
        let flat = build(&field(0, (0, 0), |_, _| 3.0), SIZE, 0, 0, 2.0).unwrap();
        assert!(flat.normals.chunks(3).all(|n| n == [0.0, 1.0, 0.0]));
    }

    #[test]
    fn shades_shared_edges_as_the_neighbour_does_with_an_apron() {
        let span = (SIZE - 1) as i64;
        let left = build(&field(1, (0, 0), hills), SIZE, 1, 0, 2.0).unwrap();
        let right = build(&field(1, (span, 0), hills), SIZE, 1, 0, 2.0).unwrap();
        for y in 0..SIZE {
            assert_eq!(normal(&right, y * SIZE), normal(&left, y * SIZE + SIZE - 1));
        }
        // A coarser LOD shades its edge from the same gradient.
        let coarse = build(&field(1, (span, 0), hills), SIZE, 1, 2, 2.0).unwrap();
        let vpl = (SIZE - 1) / lod_step(2) + 1;
        for gy in 0..vpl {
            assert_eq!(normal(&coarse, gy * vpl), normal(&left, gy * lod_step(2) * SIZE + SIZE - 1));
        }
    }

    #[test]
    fn hangs_skirts_below_the_edge_they_copy() {
        let m = build(&field(0, (0, 0), hills), SIZE, 0, 0, 2.0).unwrap();
        let surface = SIZE * SIZE;
        for (i, edge) in (0..SIZE).enumerate() {
            let s = (surface + i) * 3;
            assert_eq!(m.vertices[s], m.vertices[edge * 3]);
            assert!(m.vertices[s + 1] < m.vertices[edge * 3 + 1]);
            assert_eq!(normal(&m, surface + i), normal(&m, edge));
        }
    }

    #[test]
    fn rejects_a_field_that_does_not_fit() {
        let h = field(0, (0, 0), |_, _| 0.0);
        assert!(build(&h, SIZE, 1, 0, 2.0).is_err());
        assert!(build(&h, SIZE, 0, 3, 2.0).is_err());
        assert!(build(&h, SIZE, 0, 0, 0.0).is_err());
    }
}

mod scatter {
    use super::lakes::{ground, lake_climate};
    use super::*;
    use crate::scatter::{
        kill_key, rule_density, rule_water, Collider, Jitter, LayerInstances, SampleBox, ScatterGenerator, ScatterLayer,
        ScatterRequest, INSTANCE_STRIDE,
    };
    use crate::PaintMask;

    const SIZE: usize = 65;

    fn rule(layer: &str, density: f64) -> ScatterRule {
        ScatterRule {
            layer: layer.into(),
            density,
            slope: None,
            height: None,
            noise: None,
            water_depth: None,
            shore: None,
            water_type: None,
            underwater: false,
        }
    }

    fn layer(name: &str, footprint: f64, align: f64) -> ScatterLayer {
        ScatterLayer {
            name: name.into(),
            footprint,
            jitter: Jitter { scale: Band { from: 0.8, to: 1.2 }, yaw: None, tilt: Some(10.0), position: None },
            align_to_normal: Some(align),
            y_offset: Some(0.25),
            collider: None,
            far_sprites: false,
        }
    }

    fn library() -> Vec<ScatterLayer> {
        vec![layer("rock", 2.0, 1.0), layer("grass", 1.0, 0.0), layer("painted", 1.5, 0.0)]
    }

    /// Rocks in every biome, grass only on the plain, and a layer only paint
    /// grows.
    fn scatter_climate() -> ClimateConfig {
        let mut c = lake_climate();
        c.lakes = None;
        c.biomes[0].scatter = vec![rule("rock", 0.6), rule("grass", 0.8)];
        c.biomes[1].scatter = vec![rule("rock", 0.9)];
        c
    }

    struct World {
        ground: HeightGenerator,
        scatter: ScatterGenerator,
    }

    fn world() -> World {
        let c = scatter_climate();
        World { ground: ground(c.clone()), scatter: ScatterGenerator::new(c, library(), 9001.0, 0.0, 2.0).unwrap() }
    }

    impl World {
        fn place(&self, ox: f64, oy: f64, request: ScatterRequest) -> Vec<LayerInstances> {
            let heights = self.ground.generate(SIZE, SIZE, ox, oy);
            self.scatter.generate(&self.ground, &heights, SIZE, ox, oy, request).unwrap()
        }
    }

    fn with_ids<'a>() -> ScatterRequest<'a> {
        ScatterRequest { with_ids: true, ..Default::default() }
    }

    fn total(layers: &[LayerInstances]) -> usize {
        layers.iter().map(|l| l.count).sum()
    }

    // Each instance as (slot, x, z) in global millimetres, for a chunk at
    // chunk offset (ox, oy) of 2 m samples.
    fn global(layers: &[LayerInstances], ox: f64, oy: f64) -> Vec<(usize, i64, i64)> {
        layers
            .iter()
            .flat_map(|l| {
                l.data.chunks(INSTANCE_STRIDE).map(move |d| {
                    let x = d[0] as f64 + ox * 2.0;
                    let z = d[2] as f64 - oy * 2.0;
                    (l.slot, (x * 1000.0).round() as i64, (z * 1000.0).round() as i64)
                })
            })
            .collect()
    }

    fn spacings(position: Option<f64>) -> f64 {
        let mut c = lake_climate();
        c.lakes = None;
        for biome in c.biomes.iter_mut() {
            biome.scatter = vec![rule("rock", 1.0)];
        }
        let mut rock = layer("rock", 2.0, 1.0);
        rock.jitter.position = position;
        let g = ground(c.clone());
        let s = ScatterGenerator::new(c, vec![rock], 9001.0, 0.0, 2.0).unwrap();
        let heights = g.generate(SIZE, SIZE, 0.0, 0.0);
        let placed = s.generate(&g, &heights, SIZE, 0.0, 0.0, ScatterRequest::default()).unwrap();
        let points: Vec<(f64, f64)> = placed[0].data.chunks(INSTANCE_STRIDE).map(|d| (d[0] as f64, d[2] as f64)).collect();
        assert!(points.len() > 100);
        let mut closest = f64::INFINITY;
        for (i, a) in points.iter().enumerate() {
            for b in &points[i + 1..] {
                closest = closest.min(((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt());
            }
        }
        closest
    }

    #[test]
    fn keeps_neighbours_a_footprint_apart_at_half_the_cell() {
        assert!(spacings(None) < 1.0, "the whole cell lets neighbours crowd");
        assert!(spacings(Some(0.5)) >= 2.0 - 1e-3);
    }

    mod rules {
        use super::*;

        fn pebbles() -> ScatterRule {
            ScatterRule {
                slope: Some(Selector::One(Band { from: 40.0, to: 10.0 })),
                height: Some(Selector::One(Band { from: 0.0, to: 50.0 })),
                ..rule("pebbles", 0.4)
            }
        }

        #[test]
        fn scales_the_density_by_the_product_of_its_selectors() {
            assert!((rule_density(&pebbles(), 100.0, 0.0, 0.0) - 0.4).abs() < 1e-12);
            assert_eq!(rule_density(&pebbles(), 100.0, 60.0, 0.0), 0.0);
            assert_eq!(rule_density(&pebbles(), -10.0, 0.0, 0.0), 0.0);
            assert_eq!(rule_density(&pebbles(), 100.0, 0.0, 0.0), rule_density(&pebbles(), 100.0, 0.0, 1.0));
        }

        #[test]
        fn applies_a_noise_selector_when_the_rule_carries_one() {
            let noisy = ScatterRule {
                noise: Some(NoiseSelector { scale: 100.0, seed_salt: 1.0, band: Band { from: 0.4, to: 0.6 } }),
                ..pebbles()
            };
            assert_eq!(rule_density(&noisy, 100.0, 0.0, 0.2), 0.0);
            assert!((rule_density(&noisy, 100.0, 0.0, 0.8) - 0.4).abs() < 1e-12);
        }

        #[test]
        fn multiplies_a_pair_of_bands_into_a_plateau() {
            let treeline = ScatterRule {
                height: Some(Selector::All(vec![Band { from: 40.0, to: 100.0 }, Band { from: 150.0, to: 110.0 }])),
                ..pebbles()
            };
            let at = |h: f64| rule_density(&treeline, h, 0.0, 0.0);
            assert_eq!(at(20.0), 0.0);
            assert!((at(70.0) - 0.2).abs() < 1e-9);
            assert!((at(105.0) - 0.4).abs() < 1e-9);
            assert!((at(130.0) - 0.2).abs() < 1e-9);
            assert_eq!(at(160.0), 0.0);
        }

        #[test]
        fn keeps_a_rule_out_of_the_water_unless_it_grows_underwater() {
            let plain = rule("rock", 1.0);
            assert_eq!(rule_water(&plain, 2.0, 1.0, 1.0, 0.0, 0.0), 0.0);
            assert_eq!(rule_water(&ScatterRule { underwater: true, ..plain.clone() }, 2.0, 1.0, 1.0, 0.0, 0.0), 1.0);
            assert_eq!(rule_water(&plain, 2.0, 0.0, 1.0, 0.0, 0.0), 1.0);
        }

        #[test]
        fn thins_only_a_rule_without_water_conditions_by_the_beach() {
            let plain = rule("rock", 1.0);
            assert_eq!(rule_water(&plain, -1.0, 1.0, 1.0, 0.75, 0.0), 0.25);
            let shore = ScatterRule { water_depth: Some(Selector::One(Band { from: -4.0, to: -2.0 })), ..plain };
            assert_eq!(rule_water(&shore, -1.0, 1.0, 1.0, 0.75, 0.0), 1.0);
        }

        #[test]
        fn grows_by_depth_coverage_and_type_weight() {
            let shelf = ScatterRule {
                underwater: true,
                water_depth: Some(Selector::One(Band { from: 1.0, to: 3.0 })),
                ..rule("weed", 1.0)
            };
            assert_eq!(rule_water(&shelf, 0.5, 1.0, 1.0, 0.0, 0.0), 0.0);
            assert_eq!(rule_water(&shelf, 4.0, 1.0, 1.0, 0.0, 0.0), 1.0);
            assert_eq!(rule_water(&shelf, 4.0, 0.5, 1.0, 0.0, 0.0), 0.5);
            assert_eq!(rule_water(&shelf, 4.0, 0.0, 1.0, 0.0, 0.0), 0.0);
            let lake = ScatterRule { water_type: Some("lake".into()), ..rule("reed", 1.0) };
            assert_eq!(rule_water(&lake, -1.0, 1.0, 0.0, 0.0, 0.0), 0.0);
            assert_eq!(rule_water(&lake, -1.0, 1.0, 0.5, 0.0, 0.0), 0.5);
        }

        #[test]
        fn grows_by_shore_distance_only_in_the_water() {
            let kelp = ScatterRule {
                underwater: true,
                shore: Some(Selector::All(vec![Band { from: 10.0, to: 30.0 }, Band { from: 200.0, to: 150.0 }])),
                ..rule("kelp", 1.0)
            };
            assert_eq!(rule_water(&kelp, 4.0, 1.0, 1.0, 0.0, 5.0), 0.0);
            assert_eq!(rule_water(&kelp, 4.0, 1.0, 1.0, 0.0, 60.0), 1.0);
            assert_eq!(rule_water(&kelp, 4.0, 1.0, 1.0, 0.0, 240.0), 0.0);
            assert_eq!(rule_water(&kelp, 4.0, 0.0, 1.0, 0.0, 60.0), 0.0);
        }

        #[test]
        fn packs_a_kill_key_as_the_ts_does() {
            // scatterKillKey(3, 5, 7) in ScatterKillSet.ts.
            assert_eq!(kill_key(3, 5, 7), (3 << 24) | (7 << 12) | 5);
            assert_eq!(kill_key(255, 4095, 4095), 0xffff_ffff);
            assert_eq!(kill_key(0, 0, 0), 0);
        }
    }

    #[test]
    fn is_a_pure_function_of_its_inputs() {
        let w = world();
        let a = w.place(128.0, -64.0, with_ids());
        let b = w.place(128.0, -64.0, with_ids());
        assert!(total(&a) > 100);
        for (x, y) in a.iter().zip(&b) {
            assert_eq!((x.slot, &x.data, &x.ids), (y.slot, &y.data, &y.ids));
        }
    }

    #[test]
    fn places_only_the_layers_its_biomes_grow_in_slot_order() {
        let layers = world().place(0.0, 0.0, ScatterRequest::default());
        let slots: Vec<_> = layers.iter().map(|l| l.slot).collect();
        assert!(slots.windows(2).all(|w| w[0] < w[1]));
        assert!(!slots.contains(&2));
    }

    #[test]
    fn keeps_instances_inside_the_chunk_with_unit_rotations() {
        let layers = world().place(0.0, 0.0, ScatterRequest::default());
        let edge = (SIZE - 1) as f32;
        for l in &layers {
            for d in l.data.chunks(INSTANCE_STRIDE) {
                assert!(d[0] >= -edge && d[0] < edge && d[2] <= edge && d[2] > -edge);
                let q = (d[3] * d[3] + d[4] * d[4] + d[5] * d[5] + d[6] * d[6]).sqrt();
                assert!((q - 1.0).abs() < 1e-5);
                assert!((0.8..=1.2).contains(&d[7]) && (0.0..1.0).contains(&d[8]));
            }
        }
    }

    #[test]
    fn places_a_cell_on_a_shared_border_in_one_chunk_only() {
        let w = world();
        let span = (SIZE - 1) as f64;
        let mut both = global(&w.place(0.0, 0.0, ScatterRequest::default()), 0.0, 0.0);
        both.extend(global(&w.place(span, 0.0, ScatterRequest::default()), span, 0.0));
        let count = both.len();
        both.sort();
        both.dedup();
        assert_eq!(both.len(), count);
    }

    #[test]
    fn places_inside_a_region_exactly_what_the_whole_chunk_does() {
        let w = world();
        let whole = w.place(0.0, 0.0, with_ids());
        let region = SampleBox { x0: 10.0, y0: 20.0, x1: 30.0, y1: 40.0 };
        let part = w.place(0.0, 0.0, ScatterRequest { region: Some(region), ..with_ids() });
        assert!(total(&part) > 0 && total(&part) < total(&whole));
        for l in &part {
            let full = whole.iter().find(|f| f.slot == l.slot).unwrap();
            for (i, id) in l.ids.iter().enumerate() {
                let j = full.ids.iter().position(|f| f == id).unwrap();
                assert_eq!(
                    &l.data[i * INSTANCE_STRIDE..(i + 1) * INSTANCE_STRIDE],
                    &full.data[j * INSTANCE_STRIDE..(j + 1) * INSTANCE_STRIDE]
                );
            }
        }
    }

    #[test]
    fn drops_exactly_the_instances_the_kill_set_names() {
        let w = world();
        let whole = w.place(0.0, 0.0, with_ids());
        let mut kills: Vec<u32> = whole.iter().flat_map(|l| l.ids.iter().step_by(3).copied()).collect();
        kills.sort();
        let kept = w.place(0.0, 0.0, ScatterRequest { kills: &kills, ..with_ids() });
        assert_eq!(total(&kept), total(&whole) - kills.len());
        assert!(kept.iter().all(|l| l.ids.iter().all(|id| kills.binary_search(id).is_err())));
    }

    // A density mask over the test library, every channel `fill(channel)`.
    fn density_weights(fill: impl Fn(usize) -> u8) -> Vec<u8> {
        let size = (SIZE - 1) / 4 + 1;
        (0..library().len() + 1).flat_map(|c| std::iter::repeat_n(fill(c), size * size)).collect()
    }

    fn density_mask(weights: &[u8]) -> PaintMask<'_> {
        let size = (SIZE - 1) / 4 + 1;
        PaintMask { size, step: 4.0, channels: library().len() + 1, weights }
    }

    #[test]
    fn grows_a_painted_layer_no_biome_grows() {
        let weights = density_weights(|c| if c == 2 { 255 } else { 0 });
        let layers = world().place(0.0, 0.0, ScatterRequest { density_mask: Some(density_mask(&weights)), ..Default::default() });
        assert!(layers.iter().any(|l| l.slot == 2 && l.count > 0));
    }

    #[test]
    fn clears_every_layer_through_the_exclusion_channel() {
        let weights = density_weights(|c| if c >= 2 { 255 } else { 0 });
        let layers = world().place(0.0, 0.0, ScatterRequest { density_mask: Some(density_mask(&weights)), ..Default::default() });
        assert_eq!(total(&layers), 0);
    }

    #[test]
    fn ignores_a_density_mask_with_the_wrong_channel_count() {
        let w = world();
        let plain = total(&w.place(0.0, 0.0, ScatterRequest::default()));
        let weights = vec![255u8; 17 * 17 * 2];
        let mask = PaintMask { size: 17, step: 4.0, channels: 2, weights: &weights };
        assert_eq!(total(&w.place(0.0, 0.0, ScatterRequest { density_mask: Some(mask), ..Default::default() })), plain);
    }

    #[test]
    fn rejects_a_footprint_too_fine_for_a_kill_key_and_the_wrong_heights() {
        let c = scatter_climate();
        let fine = vec![layer("rock", 0.0001, 0.0), layer("grass", 1.0, 0.0), layer("painted", 1.0, 0.0)];
        let g = ground(c.clone());
        let s = ScatterGenerator::new(c, fine, 9001.0, 0.0, 2.0).unwrap();
        let heights = g.generate(SIZE, SIZE, 0.0, 0.0);
        assert!(s.generate(&g, &heights, SIZE, 0.0, 0.0, ScatterRequest::default()).is_err());
        assert!(s.generate(&g, &heights[1..], SIZE, 0.0, 0.0, ScatterRequest::default()).is_err());
    }

    #[test]
    fn sinks_an_instance_on_a_slope_by_its_foot_as_far_as_it_stays_upright() {
        let c = scatter_climate();
        let g = ground(c.clone());
        // A plane rising 0.1 m per metre along x, at 2 m samples.
        let heights: Vec<f32> = (0..SIZE * SIZE).map(|i| 20.0 + 0.2 * (i % SIZE) as f32).collect();
        let layers = |collider: Option<f64>| -> Vec<ScatterLayer> {
            let mut l = library();
            l[0].align_to_normal = Some(0.5);
            l.into_iter().map(|l| ScatterLayer { collider: collider.map(|r| Collider { radius: Some(r) }), ..l }).collect()
        };

        for (collider, foot) in [(None, 2.0 * 0.1), (Some(0.4), 0.4 * 1.5)] {
            let library = layers(collider);
            let s = ScatterGenerator::new(c.clone(), library.clone(), 9001.0, 0.0, 2.0).unwrap();
            let placed = s.generate(&g, &heights, SIZE, 0.0, 0.0, ScatterRequest::default()).unwrap();
            assert!(total(&placed) > 0);

            for l in &placed {
                let align = library[l.slot].align_to_normal.unwrap();
                for d in l.data.chunks(INSTANCE_STRIDE) {
                    let ground = 20.0 + 0.1 * (d[0] as f64 + 64.0);
                    let expected = ground + 0.25 - foot * 0.1 * d[7] as f64 * (1.0 - align);
                    assert!((d[1] as f64 - expected).abs() < 1e-3, "slot {} at {} not {}", l.slot, d[1], expected);
                }
            }
        }
    }

    #[test]
    fn rejects_a_rule_for_a_layer_the_library_lacks() {
        let mut c = scatter_climate();
        c.biomes[0].scatter.push(rule("missing", 1.0));
        assert!(ScatterGenerator::new(c, library(), 9001.0, 0.0, 2.0).is_err());
    }

    mod far_sprites {
        use super::*;
        use crate::lakes::{lake_to_world, world_to_lake};
        use crate::scatter::{FarSample, LakeRect};

        /// Inland everywhere, with trees at `density` in both biomes on ground
        /// below 50 m.
        fn forest(density: f64) -> (HeightGenerator, ScatterGenerator) {
            let mut c = scatter_climate();
            c.continent = None;
            c.coast = None;
            for biome in c.biomes.iter_mut() {
                biome.scatter.push(ScatterRule {
                    height: Some(Selector::One(Band { from: 60.0, to: 50.0 })),
                    ..rule("tree", density)
                });
            }
            let mut library = library();
            library.push(ScatterLayer { far_sprites: true, ..layer("tree", 5.0, 0.0) });
            (ground(c.clone()), ScatterGenerator::new(c, library, 9001.0, 0.0, 2.0).unwrap())
        }

        fn flat(height: f64) -> impl Fn(f64, f64) -> FarSample + Copy {
            move |_, _| FarSample { height, ..FarSample::default() }
        }

        fn area(u0: f64, u1: f64, v0: f64, v1: f64) -> LakeRect {
            LakeRect { u0, v0, u1, v1 }
        }

        #[test]
        fn maps_world_to_lake_space_and_back() {
            let (u, v) = world_to_lake(31.0, -47.0, 2.0);
            assert_eq!((u, v), (15.0, 23.0));
            assert_eq!(lake_to_world(u, v, 2.0), (31.0, -47.0));
        }

        #[test]
        fn lists_only_the_layers_drawn_as_far_sprites() {
            let (_, s) = forest(0.5);
            assert_eq!(s.far_sprite_slots(), vec![3]);
            assert!(world().scatter.far_sprite_slots().is_empty());
        }

        #[test]
        fn resolves_the_rules_placement_does() {
            let (_, s) = forest(0.5);
            assert!((s.far_density(3, 10.0, 20.0, &flat(0.0)(0.0, 0.0)) - 0.5).abs() < 1e-9);
            assert_eq!(s.far_density(3, 10.0, 20.0, &flat(80.0)(0.0, 0.0)), 0.0);
        }

        #[test]
        fn places_sprites_at_the_density_the_footprint_allows_within_the_box() {
            let (_, s) = forest(0.5);
            let mut out = Vec::new();
            s.place_far_sprites(3, area(0.0, 1000.0, -1000.0, 0.0), flat(10.0), &mut out);
            // 5 m footprints at 2 m samples: cells 5 samples across.
            let expected = 0.5 * 1000.0 * 1000.0 / 25.0;
            let count = out.len() as f64 / 4.0;
            assert!((count - expected).abs() < expected * 0.05, "{count} not near {expected}");
            for sprite in out.chunks(4) {
                let (u, v) = (sprite[0] as f64 / 2.0 - 0.5, -sprite[1] as f64 / 2.0 - 0.5);
                assert!((0.0..1000.0).contains(&u) && (-1000.0..0.0).contains(&v));
                assert!((0.8..=1.2).contains(&sprite[2]) && (0.0..1.0).contains(&sprite[3]));
            }

            let mut none = Vec::new();
            s.place_far_sprites(3, area(0.0, 1000.0, -1000.0, 0.0), flat(80.0), &mut none);
            assert!(none.is_empty());
        }

        #[test]
        fn splits_a_box_into_bands_without_losing_or_repeating_a_sprite() {
            let (_, s) = forest(0.5);
            let mut whole = Vec::new();
            s.place_far_sprites(3, area(0.0, 400.0, 0.0, 400.0), flat(10.0), &mut whole);
            let mut banded = Vec::new();
            for band in 0..7 {
                let (v0, v1) = (band as f64 * 400.0 / 7.0, (band + 1) as f64 * 400.0 / 7.0);
                s.place_far_sprites(3, area(0.0, 400.0, v0, v1), flat(10.0), &mut banded);
            }
            let sorted = |d: &[f32]| {
                let mut v: Vec<[u32; 4]> = d.chunks(4).map(|c| [c[0].to_bits(), c[1].to_bits(), c[2].to_bits(), c[3].to_bits()]).collect();
                v.sort();
                v
            };
            assert_eq!(sorted(&banded), sorted(&whole));
        }
    }
}

mod climate_rules {
    use super::*;
    use crate::climate::{
        coastal_moisture_at, continent_land_weight, continent_seabed_depth, ocean_coverage, reachable_biomes,
        resolve_biomes,
    };
    use crate::splat::coast_weights;

    fn continent() -> ContinentConfig {
        climate(false).continent.unwrap()
    }

    fn coast() -> CoastConfig {
        CoastConfig {
            beach_height: 2.5,
            wet_height: 0.6,
            seabed_depth: 1.5,
            blend: 1.0,
            slope: Band { from: 30.0, to: 15.0 },
        }
    }

    #[test]
    fn keeps_all_the_land_height_inland_and_none_on_the_sea_bed() {
        let c = continent();
        assert_eq!(continent_land_weight(&c, c.coast + c.blend_half_width), 1.0);
        assert_eq!(continent_land_weight(&c, c.coast - c.blend_half_width), 0.0);
        assert!((continent_land_weight(&c, c.coast) - 0.5).abs() < 1e-9);
    }

    #[test]
    fn falls_from_the_coast_across_the_shelf_to_the_ocean_floor() {
        let c = continent();
        assert_eq!(continent_seabed_depth(&c, c.coast + 0.1), 0.0);
        assert_eq!(continent_seabed_depth(&c, c.coast), 0.0);
        assert!((continent_seabed_depth(&c, c.coast - c.shelf_width) - c.shelf_depth).abs() < 1e-9);
        assert!((continent_seabed_depth(&c, c.coast - c.shelf_width - c.slope_width) - c.ocean_depth).abs() < 1e-9);
        let mut previous = 0.0;
        let mut v = c.coast;
        while v >= 0.0 {
            let depth = continent_seabed_depth(&c, v);
            assert!(depth >= previous - 1e-9);
            previous = depth;
            v -= 0.005;
        }
    }

    #[test]
    fn covers_the_whole_coast_blend_with_ocean_and_fades_out_inland() {
        let c = continent();
        let half = c.blend_half_width;
        assert_eq!(ocean_coverage(&c, 0.0), 1.0);
        assert_eq!(ocean_coverage(&c, c.coast + half), 1.0);
        assert!((ocean_coverage(&c, c.coast + 1.5 * half) - 0.5).abs() < 1e-9);
        assert_eq!(ocean_coverage(&c, c.coast + 2.0 * half), 0.0);
    }

    #[test]
    fn adds_coastal_moisture_at_the_coast_and_seaward_fading_inland() {
        let c = continent();
        let (amount, reach) = (c.coastal_moisture.unwrap(), c.coastal_moisture_reach.unwrap());
        assert_eq!(coastal_moisture_at(&c, c.coast - 0.1), amount);
        assert_eq!(coastal_moisture_at(&c, c.coast), amount);
        assert!((coastal_moisture_at(&c, c.coast + reach / 2.0) - amount / 2.0).abs() < 1e-9);
        assert_eq!(coastal_moisture_at(&c, c.coast + reach), 0.0);
        assert_eq!(coastal_moisture_at(&ContinentConfig { coastal_moisture: None, ..c }, 0.0), 0.0);
    }

    #[test]
    fn lays_dry_sand_wet_sand_and_sea_bed_down_the_beach() {
        let sharp = CoastConfig { blend: 0.5, ..coast() };
        assert_eq!(coast_weights(&sharp, 2.0, 0.0, 1.0), (1.0, [1.0, 0.0, 0.0]));
        assert_eq!(coast_weights(&sharp, 0.0, 0.0, 1.0).1, [0.0, 1.0, 0.0]);
        assert_eq!(coast_weights(&sharp, -5.0, 0.0, 1.0).1, [0.0, 0.0, 1.0]);
        let c = coast();
        assert_eq!(coast_weights(&c, c.beach_height + c.blend + 1.0, 0.0, 1.0).0, 0.0);
        assert_eq!(coast_weights(&c, 1.0, 45.0, 1.0).0, 0.0);
        assert_eq!(coast_weights(&c, 1.0, 0.0, 0.0).0, 0.0);
    }

    #[test]
    fn splits_exactly_the_beach_total_even_when_blends_overlap() {
        let overlapping = CoastConfig { wet_height: 0.2, seabed_depth: 0.5, blend: 3.0, ..coast() };
        for c in [coast(), overlapping] {
            let mut h = -8.0;
            while h <= 8.0 {
                let (total, bands) = coast_weights(&c, h, 10.0, 0.7);
                assert!((bands.iter().sum::<f64>() - total).abs() < 1e-9);
                assert!(bands.iter().all(|&w| w >= 0.0));
                h += 0.25;
            }
        }
    }

    #[test]
    fn reaches_every_biome_any_sample_between_the_bounds_resolves() {
        let c = climate(false);
        let g = generator(false);
        for (ox, oy) in [(0.0, 0.0), (448.0, -320.0), (-2048.0, 1024.0), (900.0, 900.0)] {
            let grid = g.climate_grid(ox, oy, SIZE, SIZE);
            let (lo, hi) = grid.bounds();
            let reachable = reachable_biomes(&c, &lo, &hi);
            for j in 0..SIZE {
                for i in 0..SIZE {
                    let blend = resolve_biomes(&c, &grid.at(ox + i as f64, oy + j as f64));
                    assert!(blend.biomes[..blend.count].iter().all(|b| reachable.contains(b)));
                }
            }
        }
    }

    #[test]
    fn builds_the_same_far_map_a_few_rows_at_a_time() {
        let c = climate(false);
        let ground = generator(false);
        let spec = crate::SplatSpec { palette: vec![], coast_materials: vec![] };
        let splat = crate::SplatGenerator::new(c.clone(), &spec, 4321.0, 2.0, 2.0).unwrap();
        let scatter = crate::ScatterGenerator::new(c, vec![], 4321.0, 2.0, 2.0).unwrap();
        let mut whole = crate::FarMap::new(500.0, -700.0, 4000.0, 8, &[]);
        assert!(whole.build(&ground, &splat, &scatter, usize::MAX));
        assert!(whole.sprites.is_empty());
        let mut sliced = crate::FarMap::new(500.0, -700.0, 4000.0, 8, &[]);
        let mut frames = 0;
        while !sliced.build(&ground, &splat, &scatter, 3) {
            frames += 1;
        }
        assert_eq!(frames, 5);
        assert_eq!((sliced.ground, sliced.weights), (whole.ground, whole.weights));
    }

    #[test]
    fn places_the_same_far_sprites_a_few_rows_at_a_time() {
        use crate::scatter::{Jitter, ScatterLayer};
        let mut c = climate(false);
        c.continent = None;
        c.coast = None;
        for biome in c.biomes.iter_mut() {
            biome.scatter = vec![ScatterRule {
                layer: "tree".into(),
                density: 0.4,
                slope: None,
                height: None,
                noise: None,
                water_depth: None,
                shore: None,
                water_type: None,
                underwater: false,
            }];
        }
        let tree = ScatterLayer {
            name: "tree".into(),
            footprint: 20.0,
            jitter: Jitter { scale: Band { from: 1.0, to: 1.0 }, yaw: None, tilt: None, position: None },
            align_to_normal: None,
            y_offset: None,
            collider: None,
            far_sprites: true,
        };
        let ground = generator(false);
        let spec = crate::SplatSpec { palette: vec![], coast_materials: vec![] };
        let splat = crate::SplatGenerator::new(c.clone(), &spec, 4321.0, 2.0, 2.0).unwrap();
        let scatter = crate::ScatterGenerator::new(c, vec![tree], 4321.0, 2.0, 2.0).unwrap();
        let slots = scatter.far_sprite_slots();
        let mut whole = crate::FarMap::new(500.0, -700.0, 4000.0, 8, &slots);
        assert!(whole.build(&ground, &splat, &scatter, usize::MAX));
        let mut sliced = crate::FarMap::new(500.0, -700.0, 4000.0, 8, &slots);
        let mut frames = 0;
        while !sliced.build(&ground, &splat, &scatter, 3) {
            frames += 1;
        }
        assert_eq!(frames, 7);
        assert_eq!(whole.sprites.len(), 1);
        let instances = &whole.sprites[0].instances;
        // 4 km square, 40 m cells, density 0.4.
        let count = instances.len() / 4;
        assert!((3600..4400).contains(&count), "{count}");
        for sprite in instances.chunks(4) {
            assert!((-1500.0..2500.0).contains(&sprite[0]) && (-2700.0..1300.0).contains(&sprite[1]));
        }
        assert_eq!(&sliced.sprites[0].instances, instances);
    }
}

mod sea {
    use super::lakes::{ground, lake_climate};
    use super::*;
    use crate::scatter::{Jitter, ScatterGenerator, ScatterLayer, ScatterRequest};
    use crate::climate::ClimateSample;
    use crate::sea::{BiomeWater, BiomeWaterSample, SeaResolver, SeaWater, MAX_WATER_TINTS};
    use crate::water::build_map;
    use crate::{NeighbourWet, Region, SplatGenerator, SplatSpec};
    use math::Simplex;

    const SIZE: usize = 65;
    const OCEAN: [f64; 4] = [1.0, 0.0, 0.0, 0.0];
    const LAKE: [f64; 4] = [0.0, 1.0, 0.0, 0.0];

    fn bed(name: &str, material: &str, scatter: Vec<ScatterRule>) -> SeaBiome {
        SeaBiome {
            name: name.into(),
            layers: vec![Layer { material: material.into(), slope: None, height: None, noise: None }],
            scatter,
            tint: None,
            surf: None,
            water_covers: Vec::new(),
        }
    }

    fn zone(name: &str, water_type: Option<&str>, depth: Option<Band>) -> SeaZone {
        SeaZone { name: name.into(), water_type: water_type.map(String::from), depth: depth.map(Selector::One), shore: None, shallows: None, shallows_kind: None, handover: None }
    }

    fn weed(density: f64) -> ScatterRule {
        ScatterRule {
            layer: "weed".into(),
            density,
            slope: None,
            height: None,
            noise: None,
            water_depth: None,
            shore: None,
            water_type: None,
            underwater: false,
        }
    }

    /// Shallows and open water in the ocean, and a lake bed. Cold and warm
    /// shallows differ; the open water and the lake bed are one biome each.
    fn sea() -> SeaConfig {
        SeaConfig {
            handover: Band { from: 0.0, to: 1.0 },
            zones: vec![
                zone("shallows", Some("ocean"), Some(Band { from: 12.0, to: 8.0 })),
                zone("open", Some("ocean"), Some(Band { from: 8.0, to: 12.0 })),
                zone("lake", Some("lake"), None),
            ],
            biomes: vec![
                bed("cold-shallows", "rock", vec![weed(0.8)]),
                bed("warm-shallows", "sand", vec![weed(0.8)]),
                bed("open", "mud", Vec::new()),
                bed("lake-bed", "silt", Vec::new()),
            ],
            cells: vec![vec![0, 2, 3], vec![1, 2, 3]],
            tints: Vec::new(),
        }
    }

    fn sea_climate(coast: f64) -> ClimateConfig {
        let mut c = lake_climate();
        c.lakes = None;
        c.continent.as_mut().unwrap().coast = coast;
        c.sea = Some(sea());
        c
    }

    fn water(depth: f64, types: &[f64]) -> SeaWater<'_> {
        SeaWater { depth, coverage: 1.0, shore: 50.0, types }
    }

    fn resolve(c: &ClimateConfig, temperature: f64, at: &SeaWater) -> (f64, Vec<f64>) {
        let mut resolver = SeaResolver::new(c).unwrap();
        let values = ClimateSample { temperature, ..Default::default() };
        let share = resolver.resolve(c.sea.as_ref().unwrap(), &c.temperature, &values, at);
        (share, resolver.weights.clone())
    }

    #[test]
    fn weighs_nothing_above_the_water() {
        let c = sea_climate(0.4);
        assert_eq!(resolve(&c, 0.2, &water(0.0, &OCEAN)).0, 0.0);
        assert_eq!(resolve(&c, 0.2, &water(-3.0, &OCEAN)).0, 0.0);
        assert_eq!(resolve(&c, 0.2, &SeaWater { coverage: 0.0, ..water(4.0, &OCEAN) }).0, 0.0);
    }

    #[test]
    fn takes_the_bed_over_across_the_handover() {
        let c = sea_climate(0.4);
        let (share, weights) = resolve(&c, 0.2, &water(0.5, &OCEAN));
        assert!(share > 0.0 && share < 1.0);
        assert!((weights.iter().sum::<f64>() - share).abs() < 1e-12);
        assert_eq!(resolve(&c, 0.2, &water(2.0, &OCEAN)).0, 1.0);
    }

    #[test]
    fn a_zone_handover_replaces_the_seas() {
        let mut c = sea_climate(0.4);
        c.sea.as_mut().unwrap().zones[2].handover = Some(Band { from: 0.0, to: 0.2 });
        let (share, weights) = resolve(&c, 0.2, &water(0.3, &LAKE));
        assert_eq!(share, 1.0);
        assert_eq!(weights[3], 1.0);
        assert!(resolve(&c, 0.2, &water(0.3, &OCEAN)).0 < 1.0);
    }

    #[test]
    fn picks_the_biome_by_temperature_and_zone() {
        let c = sea_climate(0.4);
        let (_, cold) = resolve(&c, 0.1, &water(3.0, &OCEAN));
        assert_eq!(cold, vec![1.0, 0.0, 0.0, 0.0]);
        let (_, warm) = resolve(&c, 0.9, &water(3.0, &OCEAN));
        assert_eq!(warm, vec![0.0, 1.0, 0.0, 0.0]);
        let (_, open) = resolve(&c, 0.9, &water(20.0, &OCEAN));
        assert_eq!(open, vec![0.0, 0.0, 1.0, 0.0]);
        let (_, lake) = resolve(&c, 0.1, &water(3.0, &LAKE));
        assert_eq!(lake, vec![0.0, 0.0, 0.0, 1.0]);
    }

    #[test]
    fn blends_zones_and_temperature_bands() {
        let c = sea_climate(0.4);
        let (_, zones) = resolve(&c, 0.1, &water(10.0, &OCEAN));
        assert!(zones[0] > 0.0 && zones[2] > 0.0);
        assert!((zones.iter().sum::<f64>() - 1.0).abs() < 1e-12);
        let (_, bands) = resolve(&c, 0.6, &water(3.0, &OCEAN));
        assert!(bands[0] > 0.0 && bands[1] > 0.0);
        assert!((bands.iter().sum::<f64>() - 1.0).abs() < 1e-12);
        let half = [0.5, 0.5, 0.0, 0.0];
        let (_, lagoon) = resolve(&c, 0.1, &water(3.0, &half));
        assert!((lagoon[0] - 0.5).abs() < 1e-12 && (lagoon[3] - 0.5).abs() < 1e-12);
    }

    #[test]
    fn rejects_a_mis_shaped_cell_grid() {
        let mut c = sea_climate(0.4);
        c.sea.as_mut().unwrap().cells = vec![vec![0, 2, 3]];
        assert!(HeightGenerator::new(c.clone(), 1.0, 0.0, 2.0).is_err());
        c.sea.as_mut().unwrap().cells = vec![vec![0, 2], vec![1, 2]];
        assert!(HeightGenerator::new(c.clone(), 1.0, 0.0, 2.0).is_err());
        c.sea.as_mut().unwrap().cells = vec![vec![0, 2, 9], vec![1, 2, 3]];
        assert!(HeightGenerator::new(c, 1.0, 0.0, 2.0).is_err());
    }

    fn land_layers(c: &mut ClimateConfig) {
        for biome in c.biomes.iter_mut() {
            biome.layers = vec![Layer { material: "grass".into(), slope: None, height: None, noise: None }];
        }
    }

    fn spec() -> SplatSpec {
        SplatSpec {
            palette: ["grass", "rock", "sand", "mud", "silt"].map(String::from).to_vec(),
            coast_materials: Vec::new(),
        }
    }

    fn splat(c: ClimateConfig) -> Vec<u8> {
        let g = ground(c.clone());
        let heights = g.generate(SIZE, SIZE, 0.0, 0.0);
        let s = SplatGenerator::new(c, &spec(), 9001.0, 0.0, 2.0).unwrap();
        let mut out = vec![0u8; SIZE * SIZE * 8];
        let region = Region { x0: 0, y0: 0, x1: SIZE - 1, y1: SIZE - 1 };
        s.generate(&g, &heights, SIZE, SIZE, 0.0, 0.0, None, ChunkWater::default(), None, region, &mut out);
        out
    }

    /// Palette channel `c`'s weight at `texel`: the weight of the slot whose id
    /// names it, 0 if no slot does.
    fn channel(out: &[u8], texel: usize, c: usize) -> u8 {
        let plane = SIZE * SIZE * 4;
        (0..4)
            .filter(|&slot| out[plane + texel * 4 + slot] > 0 && out[texel * 4 + slot] as usize == c)
            .map(|slot| out[plane + texel * 4 + slot])
            .sum()
    }

    #[test]
    fn surfaces_the_open_ocean_with_its_bed() {
        let mut c = sea_climate(2.0);
        land_layers(&mut c);
        let out = splat(c);
        for texel in 0..SIZE * SIZE {
            assert_eq!(channel(&out, texel, 3), 255, "texel {texel} is not mud");
        }
    }

    #[test]
    fn leaves_dry_ground_to_the_land() {
        let mut c = sea_climate(-1.0);
        land_layers(&mut c);
        let with_sea = splat(c.clone());
        c.sea = None;
        assert_eq!(with_sea, splat(c));
    }

    fn library() -> Vec<ScatterLayer> {
        vec![ScatterLayer {
            name: "weed".into(),
            footprint: 1.0,
            jitter: Jitter { scale: Band { from: 1.0, to: 1.0 }, yaw: None, tilt: None, position: None },
            align_to_normal: None,
            y_offset: None,
            collider: None,
            far_sprites: false,
        }]
    }

    fn placed(c: ClimateConfig) -> usize {
        let g = ground(c.clone());
        let heights = g.generate(SIZE, SIZE, 0.0, 0.0);
        let s = ScatterGenerator::new(c, library(), 9001.0, 0.0, 2.0).unwrap();
        s.generate(&g, &heights, SIZE, 0.0, 0.0, ScatterRequest::default()).unwrap().iter().map(|l| l.count).sum()
    }

    #[test]
    fn grows_sea_rules_only_where_their_biome_is() {
        let mut shallow = sea_climate(2.0);
        shallow.sea.as_mut().unwrap().zones[0].depth = None;
        shallow.sea.as_mut().unwrap().zones[1].depth = Some(Selector::One(Band { from: 1000.0, to: 1001.0 }));
        assert!(placed(shallow) > 0);
        assert_eq!(placed(sea_climate(2.0)), 0, "open water grows no weed");
        let mut dry = sea_climate(-1.0);
        dry.sea.as_mut().unwrap().zones[0].depth = None;
        assert_eq!(placed(dry), 0, "dry ground grows no weed");
    }

    fn tint(name: &str) -> WaterTint {
        WaterTint { name: name.into(), depth: None, noise: None, edge: None }
    }

    /// `sea_climate` with the cold shallows and the open water tinted, as
    /// tints 0 and 1.
    fn tinted_climate(coast: f64) -> ClimateConfig {
        let mut c = sea_climate(coast);
        let sea = c.sea.as_mut().unwrap();
        sea.tints = vec![tint("algae"), tint("blue")];
        sea.biomes[0].tint = Some("algae".into());
        sea.biomes[2].tint = Some("blue".into());
        c
    }

    fn full_sample(c: &ClimateConfig, temperature: f64, at: &SeaWater, wx: f64) -> BiomeWaterSample {
        let mut biome_water = BiomeWater::new(c, 9001.0).unwrap();
        let values = ClimateSample { temperature, ..Default::default() };
        let mut out = BiomeWaterSample::default();
        biome_water.sample(c, &Simplex::new(9001.0), &values, at, wx, 0.0, &mut out);
        out
    }

    fn sample_at(c: &ClimateConfig, temperature: f64, at: &SeaWater, wx: f64) -> ([f64; MAX_WATER_TINTS], f64) {
        let out = full_sample(c, temperature, at, wx);
        (out.tints, out.surf)
    }

    fn cover_rule(cover: &str, amount: f64) -> WaterCoverRule {
        WaterCoverRule { cover: cover.into(), amount, water_type: None, depth: None, shore: None, noise: None }
    }

    /// `sea_climate` with scum and algae covers.
    fn covered_climate(coast: f64) -> ClimateConfig {
        let mut c = sea_climate(coast);
        c.water_covers = vec![WaterCover { name: "scum".into() }, WaterCover { name: "algae".into() }];
        c
    }

    fn tints_at(c: &ClimateConfig, temperature: f64, at: &SeaWater, wx: f64) -> [f64; MAX_WATER_TINTS] {
        sample_at(c, temperature, at, wx).0
    }

    #[test]
    fn weighs_the_water_up_to_the_waterline_without_the_handover() {
        let c = sea_climate(0.4);
        let mut resolver = SeaResolver::new(&c).unwrap();
        let values = ClimateSample { temperature: 0.1, ..Default::default() };
        let at = SeaWater { coverage: 0.5, ..water(0.1, &OCEAN) };
        let sea = c.sea.as_ref().unwrap();
        assert!(resolver.resolve(sea, &c.temperature, &values, &at) < 0.5);
        assert_eq!(resolver.resolve_water(sea, &c.temperature, &values, &at), 1.0);
        assert_eq!(resolver.weights, vec![1.0, 0.0, 0.0, 0.0]);
    }

    #[test]
    fn tints_the_water_of_the_biomes_that_name_a_tint() {
        let c = tinted_climate(0.4);
        assert_eq!(tints_at(&c, 0.1, &water(3.0, &OCEAN), 0.0), [1.0, 0.0, 0.0, 0.0]);
        assert_eq!(tints_at(&c, 0.9, &water(3.0, &OCEAN), 0.0), [0.0; 4], "warm shallows stay clear");
        assert_eq!(tints_at(&c, 0.9, &water(20.0, &OCEAN), 0.0), [0.0, 1.0, 0.0, 0.0]);
        let (_, zones) = resolve(&c, 0.1, &water(10.0, &OCEAN));
        let blend = tints_at(&c, 0.1, &water(10.0, &OCEAN), 0.0);
        assert!((blend[0] - zones[0]).abs() < 1e-12 && (blend[1] - zones[2]).abs() < 1e-12);
        assert!(BiomeWater::new(&sea_climate(0.4), 9001.0).is_none());
    }

    #[test]
    fn fades_a_tint_by_its_depth_band() {
        let mut c = tinted_climate(0.4);
        c.sea.as_mut().unwrap().tints[0].depth = Some(Selector::One(Band { from: 4.0, to: 1.5 }));
        assert_eq!(tints_at(&c, 0.1, &water(1.0, &OCEAN), 0.0)[0], 1.0);
        let mid = tints_at(&c, 0.1, &water(2.75, &OCEAN), 0.0)[0];
        assert!(mid > 0.0 && mid < 1.0);
        assert_eq!(tints_at(&c, 0.1, &water(5.0, &OCEAN), 0.0)[0], 0.0);
    }

    #[test]
    fn leaves_clear_patches_between_a_noisy_tint() {
        let mut c = tinted_climate(0.4);
        c.sea.as_mut().unwrap().tints[0].noise =
            Some(NoiseSelector { scale: 10.0, seed_salt: 5.0, band: Band { from: 0.4, to: 0.6 } });
        let at = water(3.0, &OCEAN);
        let samples: Vec<f64> = (0..400).map(|i| tints_at(&c, 0.1, &at, i as f64 * 3.0)[0]).collect();
        assert!(samples.iter().any(|&w| w == 0.0), "no clear water");
        assert!(samples.iter().any(|&w| w == 1.0), "no fully tinted water");
    }

    #[test]
    fn ragged_edges_a_tint_without_touching_its_full_or_empty_water() {
        let mut c = tinted_climate(0.4);
        c.sea.as_mut().unwrap().tints[0].depth = Some(Selector::One(Band { from: 12.0, to: 2.0 }));
        c.sea.as_mut().unwrap().tints[0].edge = Some(EdgeNoise { scale: 10.0, seed_salt: 7.0, width: 0.2 });
        let along = |depth: f64| -> Vec<f64> {
            let at = water(depth, &OCEAN);
            (0..400).map(|i| tints_at(&c, 0.1, &at, i as f64 * 3.0)[0]).collect()
        };
        assert!(along(1.5).iter().all(|&w| (w - 1.0).abs() < 1e-12), "full water stays tinted");
        assert!(along(13.0).iter().all(|&w| w == 0.0), "empty water stays clear");
        let mid = along(7.0);
        assert!(mid.iter().any(|&w| w > 0.99) && mid.iter().any(|&w| w < 0.01), "the edge does not wander");
    }

    #[test]
    fn scales_the_surf_by_the_biomes_over_the_water() {
        let mut c = sea_climate(0.4);
        c.sea.as_mut().unwrap().biomes[0].surf = Some(0.4);
        assert_eq!(sample_at(&c, 0.1, &water(3.0, &OCEAN), 0.0).1, 0.4);
        assert_eq!(sample_at(&c, 0.9, &water(3.0, &OCEAN), 0.0).1, 1.0, "warm shallows keep full surf");
        let (_, zones) = resolve(&c, 0.1, &water(10.0, &OCEAN));
        let blend = sample_at(&c, 0.1, &water(10.0, &OCEAN), 0.0).1;
        assert!((blend - (zones[0] * 0.4 + (1.0 - zones[0]))).abs() < 1e-12);
        let mut wild = c.clone();
        wild.sea.as_mut().unwrap().biomes[0].surf = Some(1.5);
        assert!(HeightGenerator::new(wild, 1.0, 0.0, 2.0).is_err());
    }

    #[test]
    fn lays_covers_from_land_biomes_by_their_weights() {
        let mut c = covered_climate(0.4);
        // lake_climate: plain in the cold band, mountain in the warm.
        c.biomes[0].water_covers = vec![cover_rule("scum", 0.8)];
        let cold = full_sample(&c, 0.1, &water(3.0, &LAKE), 0.0);
        assert!((cold.covers[0] - 0.8).abs() < 1e-12);
        assert_eq!(full_sample(&c, 0.9, &water(3.0, &LAKE), 0.0).covers[0], 0.0);
        let edge = full_sample(&c, 0.6, &water(3.0, &LAKE), 0.0).covers[0];
        assert!(edge > 0.0 && edge < 0.8, "the cover blends across the biome edge");
    }

    #[test]
    fn keeps_a_typed_cover_off_other_water() {
        let mut c = covered_climate(0.4);
        c.biomes[0].water_covers = vec![WaterCoverRule { water_type: Some("lake".into()), ..cover_rule("scum", 1.0) }];
        assert_eq!(full_sample(&c, 0.1, &water(3.0, &LAKE), 0.0).covers[0], 1.0);
        assert_eq!(full_sample(&c, 0.1, &water(3.0, &OCEAN), 0.0).covers[0], 0.0);
    }

    #[test]
    fn lays_covers_from_sea_biomes_and_shares_out_a_full_surface() {
        let mut c = covered_climate(0.4);
        c.sea.as_mut().unwrap().biomes[0].water_covers = vec![cover_rule("algae", 0.9)];
        c.biomes[0].water_covers = vec![cover_rule("scum", 0.9)];
        let at = full_sample(&c, 0.1, &water(3.0, &OCEAN), 0.0);
        assert!((at.covers[0] - 0.5).abs() < 1e-12 && (at.covers[1] - 0.5).abs() < 1e-12);
        let mut deep = c.clone();
        deep.sea.as_mut().unwrap().biomes[0].water_covers[0].depth = Some(Selector::One(Band { from: 4.0, to: 2.0 }));
        assert_eq!(full_sample(&deep, 0.1, &water(5.0, &OCEAN), 0.0).covers[1], 0.0);
    }

    #[test]
    fn rejects_bad_covers() {
        let mut unknown = covered_climate(0.4);
        unknown.biomes[0].water_covers = vec![cover_rule("lilies", 0.5)];
        assert!(HeightGenerator::new(unknown, 1.0, 0.0, 2.0).is_err());
        let mut much = covered_climate(0.4);
        much.biomes[0].water_covers = vec![cover_rule("scum", 1.5)];
        assert!(HeightGenerator::new(much, 1.0, 0.0, 2.0).is_err());
        let mut twice = covered_climate(0.4);
        twice.water_covers[1].name = "scum".into();
        assert!(HeightGenerator::new(twice, 1.0, 0.0, 2.0).is_err());
        let mut many = covered_climate(0.4);
        many.water_covers = ["a", "b", "c", "d", "e"].map(|n| WaterCover { name: n.into() }).to_vec();
        assert!(HeightGenerator::new(many, 1.0, 0.0, 2.0).is_err());
    }

    #[test]
    fn rejects_bad_tints() {
        let mut unknown = tinted_climate(0.4);
        unknown.sea.as_mut().unwrap().biomes[1].tint = Some("kelp".into());
        assert!(HeightGenerator::new(unknown, 1.0, 0.0, 2.0).is_err());
        let mut twice = tinted_climate(0.4);
        twice.sea.as_mut().unwrap().tints[1].name = "algae".into();
        assert!(HeightGenerator::new(twice, 1.0, 0.0, 2.0).is_err());
        let mut many = tinted_climate(0.4);
        many.sea.as_mut().unwrap().tints = ["a", "b", "c", "d", "e"].map(tint).to_vec();
        many.sea.as_mut().unwrap().biomes[0].tint = Some("a".into());
        many.sea.as_mut().unwrap().biomes[2].tint = Some("b".into());
        assert!(HeightGenerator::new(many, 1.0, 0.0, 2.0).is_err());
    }

    #[test]
    fn writes_the_tints_and_surf_into_the_water_map() {
        let g = ground(tinted_climate(2.0));
        let heights = vec![-30.0f32; SIZE * SIZE];
        let map = build_map(&g, SIZE, 4, 0.0, 0.0, &heights, ChunkWater::default(), NeighbourWet::default()).unwrap();
        let texels = map.water.size * map.water.size;
        assert_eq!(map.tint_weights.len(), texels * 4);
        for t in 0..texels {
            assert_eq!(&map.tint_weights[t * 4..t * 4 + 4], &[0, 255, 0, 0], "texel {t} is not open water");
        }
        let clear = build_map(&ground(sea_climate(2.0)), SIZE, 4, 0.0, 0.0, &heights, ChunkWater::default(), NeighbourWet::default()).unwrap();
        assert!(clear.tint_weights.iter().all(|&w| w == 0));
        assert!(map.surf.iter().all(|&s| s == 255) && clear.surf.iter().all(|&s| s == 255));
        let mut calm = tinted_climate(2.0);
        calm.sea.as_mut().unwrap().biomes[2].surf = Some(0.2);
        let calm = build_map(&ground(calm), SIZE, 4, 0.0, 0.0, &heights, ChunkWater::default(), NeighbourWet::default()).unwrap();
        assert!(calm.surf.iter().all(|&s| s == 51), "open water holds a fifth of the surf");
        assert!(calm.cover_weights.iter().all(|&w| w == 0));
        let mut scummed = covered_climate(2.0);
        for biome in scummed.biomes.iter_mut() {
            biome.water_covers = vec![cover_rule("algae", 0.6)];
        }
        let scummed = build_map(&ground(scummed), SIZE, 4, 0.0, 0.0, &heights, ChunkWater::default(), NeighbourWet::default()).unwrap();
        for t in 0..texels {
            assert_eq!(&scummed.cover_weights[t * 4..t * 4 + 4], &[0, 153, 0, 0], "texel {t} lacks its algae");
        }
    }

    #[test]
    fn rejects_an_unknown_sea_layer() {
        let mut c = sea_climate(2.0);
        c.sea.as_mut().unwrap().biomes[0].scatter = vec![ScatterRule { layer: "coral".into(), ..weed(0.5) }];
        assert!(ScatterGenerator::new(c, library(), 9001.0, 0.0, 2.0).is_err());
    }
}

mod pour {
    use crate::pour::*;
    use crate::stream::*;

    const CHUNK: usize = 17;
    const STEP: usize = 4;
    const METERS: f64 = 2.0;

    /// A height field from a function of sample (i, j) giving the ground and
    /// any other water's level.
    struct Field<F: Fn(i32, i32) -> (f32, f32)>(F);

    impl<F: Fn(i32, i32) -> (f32, f32)> PourSource for Field<F> {
        fn read(&mut self, cx: i32, cy: i32, heights: &mut [f32], water: &mut [f32]) {
            let span = CHUNK as i32 - 1;
            for y in 0..CHUNK {
                for x in 0..CHUNK {
                    let (i, j) = (cx * span - span / 2 + x as i32, -cy * span - span / 2 + y as i32);
                    let (h, w) = (self.0)(i, j);
                    heights[x + y * CHUNK] = h;
                    water[x + y * CHUNK] = w;
                }
            }
        }

        fn sea_level(&self) -> Option<f32> {
            Some(0.0)
        }
    }

    fn ground(f: impl Fn(i32, i32) -> f32) -> Field<impl Fn(i32, i32) -> (f32, f32)> {
        Field(move |i, j| (f(i, j), f32::NAN))
    }

    fn settings(cap: usize) -> PourSettings {
        PourSettings { chunk_size: CHUNK, step: STEP, meters_per_sample: METERS, evaporation: 1.0, cap }
    }

    /// A pin at sample (i, j) whose lake can spread over `samples` samples.
    fn pin(i: i32, j: i32, samples: f64) -> WaterPin {
        let flow = samples * METERS * METERS / largest_area(1.0, 1.0);
        WaterPin { x: i as f64 * METERS, z: -j as f64 * METERS, flow }
    }

    fn radius(i: i32, j: i32) -> f32 {
        ((i * i + j * j) as f32).sqrt()
    }

    /// A cone 20 samples across in a rim 30 high, with a notch at 25 toward
    /// +i, and open ground at 0 outside.
    fn notched_bowl(i: i32, j: i32) -> f32 {
        let r = radius(i, j);
        if r < 20.0 {
            r
        } else if r <= 24.0 {
            if i > 0 && j.abs() <= 1 {
                25.0
            } else {
                30.0
            }
        } else {
            0.0
        }
    }

    /// The sea past i = −30, land at 5 elsewhere, and `dug` ground at −2.
    fn coast(dug: impl Fn(i32, i32) -> bool) -> Field<impl Fn(i32, i32) -> (f32, f32)> {
        Field(move |i, j| {
            if i < -30 {
                (-5.0, 0.0)
            } else if dug(i, j) {
                (-2.0, f32::NAN)
            } else {
                (5.0, f32::NAN)
            }
        })
    }

    #[test]
    fn the_sea_fills_a_channel_dug_from_the_coast() {
        let channel = |i: i32, j: i32| j.abs() <= 1 && i <= 40;
        let print = pour_sea(&mut coast(channel), &settings(POUR_CAP), 1, 0).expect("the sea pours in");
        assert_eq!(print.level, 0.0);
        assert_eq!(print.samples, 71 * 3);
        assert_eq!(print.bounds, Some(SampleBox { i0: -30, j0: -1, i1: 40, j1: 1 }));
        let outlet = print.outlet.expect("an outlet");
        assert!(outlet.sea && outlet.water && outlet.i == -31, "{outlet:?}");
    }

    #[test]
    fn the_sea_leaves_a_hollow_that_does_not_join_it() {
        let hollow = |i: i32, j: i32| j.abs() <= 1 && (10..=20).contains(&i);
        assert!(pour_sea(&mut coast(hollow), &settings(POUR_CAP), 1, 0).is_none());
    }

    #[test]
    fn pins_own_bodies_apart_from_the_sea_and_generated_lakes() {
        let id = pin_body_id(7);
        assert_ne!(id, crate::lakes::OCEAN_BODY_ID);
        assert_eq!(id & 0x8000_0000, 0);
        assert_ne!(pin_body_id(8), id);
    }

    #[test]
    fn fills_a_bowl_to_its_lowest_gap() {
        let print = pour(&mut ground(notched_bowl), &settings(POUR_CAP), &pin(0, 0, 1e9));
        assert_eq!(print.limit, Limit::Outlet);
        assert_eq!(print.level, 25.0);
        let outlet = print.outlet.expect("an outlet");
        assert!(outlet.i > 20 && outlet.j.abs() <= 2 && !outlet.water, "{outlet:?}");
        assert_eq!(outlet.height, 0.0);

        let lake = |i: i32, j: i32| radius(i, j) < 20.0;
        let expected = (-20..=20).flat_map(|j| (-20..=20).map(move |i| (i, j))).filter(|&(i, j)| lake(i, j)).count();
        assert_eq!(print.samples, expected);
        assert_eq!(print.bounds, Some(SampleBox { i0: -19, j0: -19, i1: 19, j1: 19 }));
    }

    #[test]
    fn a_pin_on_the_wall_of_a_bowl_runs_down_and_fills_it() {
        let print = pour(&mut ground(notched_bowl), &settings(POUR_CAP), &pin(12, -5, 1e9));
        assert_eq!(print.limit, Limit::Outlet);
        assert_eq!(print.level, 25.0);
        assert!(print.samples > 1000, "{}", print.samples);
    }

    /// The notched bowl with a dimple 4 deep and 2 wide in its wall at
    /// (15, 0), which spills toward the floor.
    fn dimpled_bowl(i: i32, j: i32) -> f32 {
        let d = (((i - 15) * (i - 15) + j * j) as f32).sqrt();
        notched_bowl(i, j) - if d < 2.0 { 4.0 * (1.0 - d / 2.0) } else { 0.0 }
    }

    #[test]
    fn water_spilling_from_a_dip_runs_on_and_fills_the_bowl_below() {
        let print = pour(&mut ground(dimpled_bowl), &settings(POUR_CAP), &pin(16, 0, 1e9));
        assert_eq!(print.limit, Limit::Outlet);
        assert_eq!(print.level, 25.0);
        assert!(print.samples > 1000, "{}", print.samples);
    }

    #[test]
    fn covers_every_texel_next_to_the_lake() {
        let print = pour(&mut ground(notched_bowl), &settings(POUR_CAP), &pin(0, 0, 1e9));
        let span = CHUNK as i32 - 1;
        let size = (CHUNK - 1) / STEP + 1;
        let step = STEP as i32;
        assert!(!print.chunks.is_empty());
        for chunk in &print.chunks {
            assert_eq!(chunk.coverage.len(), size * size);
            for my in 0..size as i32 {
                for mx in 0..size as i32 {
                    let i = chunk.cx * span - span / 2 + mx * step;
                    let j = -chunk.cy * span - span / 2 + my * step;
                    let near = (j - step + 1..j + step)
                        .any(|lj| (i - step + 1..i + step).any(|li| radius(li, lj) < 20.0));
                    let covered = chunk.coverage[(mx + my * size as i32) as usize];
                    assert_eq!(covered, if near { 255 } else { 0 }, "texel ({i}, {j}) of chunk ({}, {})", chunk.cx, chunk.cy);
                }
            }
        }
        let reach = |c: i32| (c * span - span / 2 <= 19 + step) && (c * span + span / 2 >= -19 - step);
        for cy in -3..=3 {
            for cx in -3..=3 {
                let listed = print.chunks.iter().any(|c| (c.cx, c.cy) == (cx, cy));
                assert_eq!(listed, reach(cx) && reach(-cy), "chunk ({cx}, {cy})");
            }
        }
    }

    #[test]
    fn low_flow_in_a_wide_basin_gives_a_pond_below_the_rim() {
        let basin = |i: i32, j: i32| {
            let r = radius(i, j);
            if r < 200.0 {
                r * 0.1
            } else {
                100.0
            }
        };
        let pond = pour(&mut ground(basin), &settings(POUR_CAP), &pin(0, 0, 50.0));
        assert_eq!(pond.limit, Limit::Flow);
        assert!(pond.outlet.is_none());
        assert!(pond.samples > 0 && pond.samples <= 50, "{} samples", pond.samples);
        assert!(pond.level < 1.0, "level {}", pond.level);

        let lake = pour(&mut ground(basin), &settings(POUR_CAP), &pin(0, 0, 2000.0));
        assert_eq!(lake.limit, Limit::Flow);
        assert!(lake.samples > pond.samples * 10 && lake.level > pond.level);
        assert!(lake.area(METERS) <= 2000.0 * METERS * METERS);
    }

    #[test]
    fn a_pin_on_a_slope_gives_no_lake() {
        let print = pour(&mut ground(|i, _| i as f32 * 0.5), &settings(POUR_CAP), &pin(4, 7, 1e9));
        assert_eq!(print.limit, Limit::Outlet);
        assert_eq!(print.level, 2.0);
        assert_eq!(print.outlet.map(|o| o.i), Some(3));
        assert_eq!(print.samples, 0);
        assert!(print.bounds.is_none() && print.chunks.is_empty());
    }

    #[test]
    fn the_cap_stops_a_runaway_pour() {
        let print = pour(&mut ground(radius), &settings(500), &pin(0, 0, 1e9));
        assert_eq!(print.limit, Limit::Cap);
        assert!(print.outlet.is_none());
        assert!(print.samples > 400 && print.samples <= 500, "{} samples", print.samples);
    }

    #[test]
    fn a_hollow_below_sea_level_joins_the_sea() {
        let mut coast = Field(|i: i32, j: i32| {
            if i < -10 {
                (-10.0, 0.0)
            } else if i <= 0 && j.abs() <= 3 {
                (-2.0, f32::NAN)
            } else {
                (5.0, f32::NAN)
            }
        });
        let print = pour(&mut coast, &settings(POUR_CAP), &pin(-3, 0, 1e9));
        assert_eq!(print.limit, Limit::Outlet);
        assert_eq!(print.level, 0.0);
        let outlet = print.outlet.expect("an outlet");
        assert!(outlet.water && outlet.sea && outlet.i == -11, "{outlet:?}");
        assert_eq!(print.samples, 11 * 7);
    }

    /// A basin at −3 behind a sill at −1, then a channel at −2 that reaches
    /// the sea past i = 15 when `open`, else ends at dry ground.
    fn channel(open: bool) -> Field<impl Fn(i32, i32) -> (f32, f32)> {
        Field(move |i: i32, j: i32| {
            if j.abs() > 3 || i < -5 {
                (5.0, f32::NAN)
            } else if i <= 5 {
                (-3.0, f32::NAN)
            } else if i <= 7 {
                (-1.0, f32::NAN)
            } else if i <= 15 {
                (-2.0, f32::NAN)
            } else if open {
                (-5.0, 0.0)
            } else {
                (5.0, f32::NAN)
            }
        })
    }

    #[test]
    fn the_sea_backs_up_a_channel_below_sea_level() {
        let print = pour(&mut channel(true), &settings(POUR_CAP), &pin(0, 0, 1e9));
        assert_eq!(print.level, 0.0);
        assert!(print.outlet.is_some_and(|o| o.sea && o.i == 16), "{:?}", print.outlet);
        assert_eq!(print.samples, 21 * 7);
    }

    #[test]
    fn a_basin_below_sea_level_cut_off_from_it_keeps_its_own_level() {
        let print = pour(&mut channel(false), &settings(POUR_CAP), &pin(0, 0, 1e9));
        assert_eq!(print.level, -1.0);
        assert!(print.outlet.is_some_and(|o| !o.water && o.i == 8), "{:?}", print.outlet);
        assert_eq!(print.samples, 11 * 7);
    }

    #[test]
    fn spills_into_lower_water() {
        let mut tarn = Field(|i: i32, j: i32| {
            let lake = notched_bowl(i, j);
            if radius(i, j) > 24.0 && i > 0 {
                (-1.0, 3.0)
            } else {
                (lake, f32::NAN)
            }
        });
        let print = pour(&mut tarn, &settings(POUR_CAP), &pin(0, 0, 1e9));
        assert_eq!(print.level, 25.0);
        assert!(print.outlet.is_some_and(|o| o.water && !o.sea && o.height == 3.0));
    }

    /// The notched bowl spilling into a valley that falls toward +i and
    /// meets the sea past i = 112, with a dip 3 deep at (60, 0) when `dip`.
    fn valley(dip: bool) -> Field<impl Fn(i32, i32) -> (f32, f32)> {
        Field(move |i: i32, j: i32| {
            if radius(i, j) <= 24.0 {
                return (notched_bowl(i, j), f32::NAN);
            }
            if i <= 0 {
                return (40.0, f32::NAN);
            }
            let mut h = 22.0 - 0.25 * (i - 24) as f32 + 0.5 * j.abs() as f32;
            if h < 0.0 {
                return (-5.0, 0.0);
            }
            let d = (((i - 60) * (i - 60) + j * j) as f32).sqrt();
            if dip && d < 3.0 {
                h -= 3.0 * (1.0 - d / 3.0);
            }
            (h, f32::NAN)
        })
    }

    fn falls(run: &[StreamPoint]) -> bool {
        run.windows(2).all(|p| p[1].surface <= p[0].surface)
    }

    #[test]
    fn a_stream_runs_from_the_outlet_down_to_the_sea() {
        let (print, stream) = pour_running(&mut valley(false), &settings(POUR_CAP), &pin(0, 0, 1e9));
        assert_eq!(print.level, 25.0);
        let stream = stream.expect("a stream");
        assert_eq!(stream.end, StreamEnd::Sea);
        assert_eq!(stream.runs.len(), 1);
        assert!(stream.ponds.is_empty());
        let run = &stream.runs[0];
        assert_eq!(run[0].surface, 25.0, "it leaves the lake at its level");
        assert!(falls(run));
        assert!(run.iter().all(|p| p.share == 1.0), "nothing cut it short");
        let last = run.last().unwrap();
        assert!(last.x as f64 >= 112.0 * METERS && last.z.abs() < 2.0 * METERS as f32, "{last:?}");
    }

    #[test]
    fn a_stream_on_a_slope_runs_near_its_fall_line() {
        // A plane that falls 15° off the +i axis, with the sea below 0.
        let fall = 15f32.to_radians();
        let (ci, cj) = (fall.cos(), fall.sin());
        let mut slope = Field(move |i: i32, j: i32| {
            let h = 60.0 - 0.2 * (i as f32 * ci + j as f32 * cj);
            if h < 0.0 { (-5.0, 0.0) } else { (h, f32::NAN) }
        });
        let (_, stream) = pour_running(&mut slope, &settings(POUR_CAP), &pin(0, 0, 1e9));
        let stream = stream.expect("a stream");
        let (first, last) = (stream.runs[0][0], *stream.runs.last().unwrap().last().unwrap());
        let reach = (last.x - first.x).hypot(last.z - first.z) as f64;
        assert!(reach >= 290.0 * METERS, "it runs down to the sea: {reach} m");
        let heading = (first.z - last.z).atan2(last.x - first.x).to_degrees();
        // Eight directions only, so the closest it can run is within 22.5°.
        assert!((heading - 15.0).abs() < 22.5, "it runs at {heading}°, not near 15°");
    }

    #[test]
    fn a_stream_bends_on_gentle_ground_and_keeps_its_ends() {
        let plain = Field(|i: i32, j: i32| {
            if radius(i, j) <= 24.0 {
                return (notched_bowl(i, j), f32::NAN);
            }
            if i <= 0 {
                return (40.0, f32::NAN);
            }
            let h = 22.0 - 0.1 * (i - 24) as f32;
            if h < 0.0 { (-5.0, 0.0) } else { (h, f32::NAN) }
        });
        let (_, stream) = pour_running(&mut { plain }, &settings(POUR_CAP), &pin(0, 0, 1e9));
        let stream = stream.expect("a stream");
        assert_eq!(stream.end, StreamEnd::Sea);
        let run = &stream.runs[0];
        assert_eq!(run[0].surface, 25.0);
        assert!(falls(run));
        let (first, last) = (run[0], *run.last().unwrap());
        let (dx, dz) = (last.x - first.x, last.z - first.z);
        let length = dx.hypot(dz);
        let off = |p: &StreamPoint| ((p.x - first.x) * dz - (p.z - first.z) * dx).abs() / length;
        let widest = run.iter().map(off).fold(0.0f32, f32::max);
        assert!(widest > 2.0, "it bends: {widest} m off the straight line at most");
        assert!(last.x as f64 >= 244.0 * METERS, "it still reaches the sea: {last:?}");
    }

    #[test]
    fn a_stream_cut_short_by_its_pond_limit_tapers_to_nothing() {
        let pitted = Field(move |i: i32, j: i32| {
            let (h, w) = (valley(false).0)(i, j);
            let pit = i > 26 && i % 2 == 0 && j == 0 && w.is_nan();
            (if pit { h - 1.0 } else { h }, w)
        });
        let (_, stream) = pour_at_running(&mut { pitted }, &settings(POUR_CAP), (0, 0), 1e9);
        let stream = stream.expect("a stream");
        assert_eq!(stream.end, StreamEnd::Ponds);
        let shares: Vec<f32> = stream.runs.iter().flatten().map(|p| p.share).collect();
        assert_eq!(shares[0], 1.0);
        assert_eq!(*shares.last().unwrap(), 0.0);
        assert!(shares.windows(2).all(|s| s[1] <= s[0]), "{shares:?}");
    }

    #[test]
    fn a_dip_on_the_way_becomes_a_pond() {
        // A pin's own pour fills the dips just below it as one lake, so this
        // pours from the bowl's floor alone, as a generated lake does.
        let (_, stream) = pour_at_running(&mut valley(true), &settings(POUR_CAP), (0, 0), 1e9);
        let stream = stream.expect("a stream");
        assert_eq!(stream.end, StreamEnd::Sea);
        assert_eq!(stream.ponds.len(), 1);
        assert_eq!(stream.runs.len(), 2);
        let pond = &stream.ponds[0];
        assert_eq!(pond.limit, Limit::Outlet);
        let b = pond.bounds.expect("the pond holds water");
        assert!(b.i0 >= 56 && b.i1 <= 64, "{b:?}");
        assert!(stream.runs.iter().all(|r| falls(r)));
        assert_eq!(stream.runs[1][0].surface as f64, pond.level, "it leaves the pond at its level");
    }

    #[test]
    fn a_lake_with_no_outlet_has_no_stream() {
        let (print, stream) = pour_running(&mut valley(false), &settings(POUR_CAP), &pin(0, 0, 50.0));
        assert_eq!(print.limit, Limit::Flow);
        assert!(stream.is_none());
    }

    #[test]
    fn water_poured_above_its_lake_runs_down_into_it() {
        let (print, stream) = pour_running(&mut valley(false), &settings(POUR_CAP), &pin(0, 15, 50.0));
        assert_eq!(print.limit, Limit::Flow);
        let stream = stream.expect("a stream into the lake");
        assert_eq!(stream.end, StreamEnd::Held);
        assert_eq!(stream.runs.len(), 1);
        let run = &stream.runs[0];
        assert_eq!((run[0].x, run[0].z), (0.0, -15.0 * METERS as f32), "it starts at the pin");
        assert!(falls(run));
        assert!(run.last().unwrap().surface as f64 <= print.level, "it runs into the lake");
    }

    #[test]
    fn a_hollow_between_the_pin_and_its_lake_fills_as_a_pond() {
        // The bowl, with a hollow 6 deep on its slope at (0, 12).
        let mut field = Field(|i: i32, j: i32| {
            let d = ((i * i + (j - 12) * (j - 12)) as f32).sqrt();
            let hollow = if d < 3.0 { 6.0 * (1.0 - d / 3.0) } else { 0.0 };
            (notched_bowl(i, j) - hollow, f32::NAN)
        });
        let (print, stream) = pour_running(&mut field, &settings(POUR_CAP), &pin(0, 12, 50.0));
        assert_eq!(print.limit, Limit::Flow);
        assert!(print.level < 8.0, "the lake fills the bowl's floor: {}", print.level);
        let stream = stream.expect("a stream into the lake");
        assert_eq!(stream.end, StreamEnd::Held);
        assert_eq!(stream.ponds.len(), 1, "the hollow holds a pond");
        let b = stream.ponds[0].bounds.expect("the pond holds water");
        assert!(b.j0 >= 9 && b.j1 <= 15, "{b:?}");
        assert_eq!(stream.runs.len(), 1);
        let run = &stream.runs[0];
        assert_eq!(run[0].surface as f64, stream.ponds[0].level, "it leaves the pond at its level");
        assert!(falls(run));
    }

    /// The notched bowl, then past its notch a dip walled in to 27 that
    /// drains only back over the notch at 25, then the valley to the sea.
    fn walled_dip() -> Field<impl Fn(i32, i32) -> (f32, f32)> {
        Field(|i: i32, j: i32| {
            if radius(i, j) <= 24.0 {
                return (notched_bowl(i, j), f32::NAN);
            }
            if i <= 27 {
                return (if i >= 25 && j.abs() <= 1 { 20.0 } else { 40.0 }, f32::NAN);
            }
            if i == 28 {
                return (if j.abs() <= 1 { 27.0 } else { 40.0 }, f32::NAN);
            }
            let h = 22.0 - 0.25 * (i - 24) as f32 + 0.5 * j.abs() as f32;
            if h < 0.0 { (-5.0, 0.0) } else { (h, f32::NAN) }
        })
    }

    #[test]
    fn a_pin_lake_takes_in_a_dip_that_fills_back_into_it() {
        let (print, stream) = pour_running(&mut walled_dip(), &settings(POUR_CAP), &pin(0, 0, 1e9));
        assert_eq!(print.level, 27.0, "the lake rises over the dip to its far rim");
        let stream = stream.expect("a stream");
        assert_eq!(stream.end, StreamEnd::Sea);
        assert!(stream.ponds.is_empty());
        let run = &stream.runs[0];
        assert_eq!(run[0].surface, 27.0);
        assert!(run.last().unwrap().x as f64 >= 112.0 * METERS);
    }

    #[test]
    fn a_generated_lake_keeps_its_level_and_has_no_way_out_into_such_a_dip() {
        let (print, stream) = pour_at_running(&mut walled_dip(), &settings(POUR_CAP), (0, 0), 1e9);
        assert_eq!(print.level, 25.0);
        assert!(stream.is_none());
    }

    /// The notched bowl's floor rising to the notch at 25, whose channel
    /// drops 3 a sample past it.
    fn notch_over_a_drop(i: i32, j: i32) -> f32 {
        let r = radius(i, j);
        if r < 20.0 {
            r * 1.2
        } else if i > 0 && j.abs() <= 2 {
            if r <= 21.0 { 25.0 } else { (25.0 - 3.0 * (i - 21) as f32).max(1.0) }
        } else {
            30.0
        }
    }

    #[test]
    fn a_lake_shows_no_water_over_the_drop_past_its_outlet() {
        let s = settings(POUR_CAP);
        let print = pour_at(&mut ground(notch_over_a_drop), &s, (0, 0), 1e9);
        assert_eq!(print.level, 25.0);
        let poured = print.water(1, &s);
        let mut c = super::lakes::lake_climate();
        c.continent.as_mut().unwrap().coast = -1.0;
        c.lakes = None;
        let g = super::lakes::ground(c);
        let (span, size) = (CHUNK as i32 - 1, (CHUNK - 1) / STEP + 1);
        let mut shown = 0;
        for cy in -2..=2 {
            for cx in -2..=2 {
                let at = |x: usize, y: usize| (cx * span - span / 2 + x as i32, -cy * span - span / 2 + y as i32);
                let heights: Vec<f32> = (0..CHUNK * CHUNK).map(|n| {
                    let (i, j) = at(n % CHUNK, n / CHUNK);
                    notch_over_a_drop(i, j)
                }).collect();
                let pours = vec![poured.clone()];
                let water = crate::water::ChunkWater { pours, ..Default::default() };
                let offset = ((cx * span) as f64, (cy * span) as f64);
                let Some(map) = crate::water::build_map(&g, CHUNK, STEP, offset.0, offset.1, &heights, water, Default::default()) else {
                    continue;
                };
                let w = &map.water;
                for y in 0..CHUNK {
                    for x in 0..CHUNK {
                        let (i, j) = at(x, y);
                        let (fx, fy) = (x as f64 / STEP as f64, y as f64 / STEP as f64);
                        let (x0, y0) = ((fx.floor() as usize).min(size - 2), (fy.floor() as usize).min(size - 2));
                        let (tx, ty) = (fx - x0 as f64, fy - y0 as f64);
                        let blend = |v: &dyn Fn(usize) -> f64| {
                            let row = |r: usize| v(x0 + r * size) * (1.0 - tx) + v(x0 + 1 + r * size) * tx;
                            row(y0) * (1.0 - ty) + row(y0 + 1) * ty
                        };
                        let coverage = blend(&|t| w.coverage[t] as f64);
                        let level = blend(&|t| w.levels[t]);
                        let ground = notch_over_a_drop(i, j) as f64;
                        if radius(i, j) > 21.0 && coverage > 0.0 && ground < level {
                            shown += 1;
                        }
                    }
                }
            }
        }
        assert_eq!(shown, 0, "samples past the outlet under water");
    }

    /// A slope falling toward +i to the sea, with a hollow 8 deep at i = 30
    /// and another at i = 70.
    fn two_hollows() -> Field<impl Fn(i32, i32) -> (f32, f32)> {
        let hollow = |i: i32, j: i32, ci: i32| {
            let d = (((i - ci) * (i - ci) + j * j) as f32).sqrt();
            if d < 5.0 { 8.0 * (1.0 - d / 5.0) } else { 0.0 }
        };
        Field(move |i: i32, j: i32| {
            let h = 60.0 - 0.5 * i as f32 + 0.6 * j.abs() as f32 - hollow(i, j, 30) - hollow(i, j, 70);
            if h < 0.0 { (-5.0, 0.0) } else { (h, f32::NAN) }
        })
    }

    #[test]
    fn a_flow_too_small_to_fill_the_upper_hollow_never_reaches_the_lower() {
        let (print, stream) = pour_running(&mut two_hollows(), &settings(POUR_CAP), &pin(10, 0, 20.0));
        assert_eq!(print.limit, Limit::Flow);
        let b = print.bounds.expect("the upper hollow holds water");
        assert!(b.i0 >= 25 && b.i1 <= 35, "{b:?}");
        assert_eq!(stream.expect("the run from the pin").end, StreamEnd::Held);
    }

    #[test]
    fn water_fills_each_hollow_to_its_rim_on_the_way_down() {
        let (print, stream) = pour_running(&mut two_hollows(), &settings(POUR_CAP), &pin(10, 0, 1e9));
        let b = print.bounds.expect("the lower hollow holds the lake");
        assert!(b.i0 >= 65 && b.i1 <= 75, "{b:?}");
        let stream = stream.expect("a stream");
        assert_eq!(stream.end, StreamEnd::Sea);
        assert_eq!(stream.ponds.len(), 1, "the upper hollow is a pond");
        let pond = &stream.ponds[0];
        assert_eq!(pond.limit, Limit::Outlet);
        assert!(pond.level > print.level + 10.0, "{} over {}", pond.level, print.level);
        assert_eq!(stream.runs.len(), 3, "pin to pond, pond to lake, lake to sea");
    }

    #[test]
    fn ponds_own_bodies_apart_from_the_sea_lakes_and_pins() {
        for parent in [0, 7, pin_body_id(3), crate::lakes::lake_body_id(-4, 9)] {
            for n in 0..40 {
                let id = pond_body_id(parent, n);
                assert_ne!(id, crate::lakes::OCEAN_BODY_ID);
                assert_eq!(id & 0xc000_0000, 0, "{id:#x}");
            }
            assert_ne!(pond_body_id(parent, 0), pond_body_id(parent, 1));
        }
    }

    #[test]
    fn a_stream_is_as_wide_as_its_flow_gives() {
        assert!(stream_width(0.0) > 0.0);
        let pin_flows = [0.0005, 0.005, 0.05, 0.5, 5.0];
        assert!(pin_flows.windows(2).all(|f| stream_width(f[1]) > stream_width(f[0])), "every pin flow gives its own width");
        assert!(stream_width(100.0) > stream_width(1.0));
        assert!(stream_depth(100.0) > stream_depth(1.0));
    }

    #[test]
    fn the_stream_map_draws_a_stream_and_its_wet_banks() {
        let point = |x: f32, surface: f32| StreamPoint { x, z: 0.0, surface, share: 1.0 };
        let line = StreamLine { width: 6.0, points: vec![point(0.0, 10.0), point(40.0, 9.0)], runs: vec![0, 2] };
        let size = 41;
        let heights = vec![9.5f32; size * size];
        // Texel (x, y) is world (2(x − 10), 2(20 − y)).
        let map = StreamMap::build(&[line.clone()], size, (-10.0, -20.0), METERS, Some(&heights));
        assert!(map.any);
        let at = |x: usize, y: usize| x + y * size;
        assert_eq!(map.coverage[at(20, 20)], 255);
        assert!((map.surface[at(20, 20)] - 9.5).abs() < 1e-4);
        assert_eq!((map.flow[at(20, 20) * 2], map.flow[at(20, 20) * 2 + 1]), (127, 0));
        assert_eq!(map.coverage[at(20, 15)], 0);
        assert_eq!(map.coverage[at(5, 20)], 0, "nothing upstream of its start");
        assert_eq!(map.wet[at(20, 18)], 255, "wet through to twice the stream's width");
        assert_eq!(map.wet[at(20, 10)], 0);
        assert_eq!(map.wet[at(20, 16)], 0, "wet to twice the stream's width, then dry within a metre");
        let (coverage, surface) = map.at(20.0, 20.0);
        assert!(coverage > 0.99 && (surface - 9.5).abs() < 1e-4);

        let dry = StreamMap::build(&[line], size, (-10.0, -20.0), METERS, Some(&vec![20.0; size * size]));
        assert_eq!(dry.wet[at(20, 18)], 0, "banks well above the water stay dry");
    }

    #[test]
    fn the_stream_map_narrows_with_the_share_of_flow() {
        let point = |x: f32, share: f32| StreamPoint { x, z: 0.0, surface: 10.0, share };
        let line = StreamLine { width: 8.0, points: vec![point(0.0, 1.0), point(40.0, 0.0)], runs: vec![0, 2] };
        let size = 41;
        // Texel (x, y) is world (2(x − 10), 2(20 − y)).
        let map = StreamMap::build(&[line], size, (-10.0, -20.0), METERS, None);
        let at = |x: usize, y: usize| map.coverage[x + y * size];
        assert_eq!(at(12, 19), 255, "2 m off the line near its full-width start");
        assert_eq!(at(30, 19), 0, "2 m off the line at its end");
        assert!(at(28, 20) > 0);
    }

    #[test]
    fn a_thin_stream_is_drawn_at_the_least_width_and_still_dies_out() {
        let point = |x: f32, share: f32| StreamPoint { x, z: 0.0, surface: 10.0, share };
        let line = StreamLine { width: 0.1, points: vec![point(0.0, 1.0), point(40.0, 0.0)], runs: vec![0, 2] };
        assert_eq!(line.width_at(1.0), MIN_DRAWN_WIDTH);
        assert_eq!(line.width_at(0.0), 0.0);
        let size = 41;
        // Texel (x, y) is world (2(x − 10), 2(20 − y)).
        let map = StreamMap::build(&[line], size, (-10.0, -20.0), METERS, None);
        assert!(map.coverage[10 + 20 * size] > 0, "on the line at its start");
        assert!(map.coverage[11 + 20 * size] > 0, "2 m along, a metre wide either side");
    }

    #[test]
    fn a_chunk_stream_map_aprons_match_the_neighbours_samples() {
        let point = |z: f32| StreamPoint { x: 16.5, z, surface: 10.0, share: 1.0 };
        let line = StreamLine { width: 3.0, points: vec![point(20.0), point(-20.0)], runs: vec![0, 2] };
        let (size, side) = (CHUNK, CHUNK + 2);
        let heights = vec![10.5f32; size * size];
        let step = (size - 1) as f64;
        let left = chunk_stream_map(METERS, size, 0.0, 0.0, &heights, &[line.clone()]).unwrap();
        let right = chunk_stream_map(METERS, size, step, 0.0, &heights, &[line]).unwrap();
        for y in 0..size {
            let inner = 1 + (y + 1) * side;
            for x in 0..size {
                assert_eq!(left.apron_coverage[inner + x], left.map.coverage[x + y * size]);
            }
            for (a, b) in [(side - 1, 1), (side - 2, 0)] {
                let apron = a + (y + 1) * side;
                assert_eq!(left.apron_coverage[apron], right.map.coverage[b + y * size], "row {y}");
                assert_eq!(left.apron_surface[apron], right.map.surface[b + y * size], "row {y}");
            }
        }
        assert!(left.apron_coverage.iter().any(|&c| c == 255));
    }

    #[test]
    fn a_stream_lists_the_chunks_it_reaches() {
        let point = |x: f32| StreamPoint { x, z: 0.0, surface: 0.0, share: 1.0 };
        let line = StreamLine { width: 2.0, points: vec![point(0.0), point(100.0)], runs: vec![0, 2] };
        let span = (CHUNK - 1) as f64 * METERS;
        let chunks = line.chunks(CHUNK, METERS);
        let last = (100.0 / span).round() as i32;
        for cx in 0..=last {
            assert!(chunks.contains(&(cx, 0)), "chunk ({cx}, 0) of {chunks:?}");
        }
        assert!(!chunks.iter().any(|&(_, cy)| cy.abs() > 1));
    }
}
