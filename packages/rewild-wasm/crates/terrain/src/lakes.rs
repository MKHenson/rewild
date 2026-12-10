//! Seeded pins: at most one per cell of a coarse grid, each with a flow. A pin
//! is a pure function of the seed, the climate and its cell, so any chunk
//! finds every pin near it with no data from other chunks. The pour decides
//! what each becomes: a lake in a hollow, a stream down a slope, a lagoon
//! where it reaches the sea. The ground is never shaped for one.
//!
//! Positions are in lake space, the world sample positions the height
//! generator reads (see `heights`).

use serde::Serialize;

use crate::climate::ocean_coverage;
use crate::config::LakeConfig;
use crate::HeightGenerator;
use math::{hash01, hash_cell, to_int32};

/// The ocean's body ID in the water map.
pub const OCEAN_BODY_ID: u32 = 0;

/// Cubic metres a second a seeded pin's flow is picked between, evenly on a
/// log scale. PIN_FLOW_MIN and PIN_FLOW_MAX in WaterPins.ts.
pub const PIN_FLOW_MIN: f64 = 0.0005;
pub const PIN_FLOW_MAX: f64 = 5.0;

/// A seeded pin.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SeededPin {
    pub cell_x: i32,
    pub cell_y: i32,
    pub body_id: u32,
    /// Lake space.
    pub u: f64,
    pub v: f64,
    /// Cubic metres a second.
    pub flow: f64,
}

/// A seeded pin's body ID: the top bit set, so it is never the ocean's or a
/// placed pin's.
pub fn lake_body_id(cell_x: i32, cell_y: i32) -> u32 {
    0x8000_0000 | ((cell_x as u32 & 0x7fff) << 16) | (cell_y as u32 & 0xffff)
}

/// What became of one cell's roll, for debugging.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    #[serde(rename = "no roll")]
    NoRoll,
    #[serde(rename = "crowded")]
    Crowded,
    #[serde(rename = "ocean")]
    Ocean,
    #[serde(rename = "pin")]
    Pin,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CellReport {
    pub cell_x: i32,
    pub cell_y: i32,
    pub outcome: Outcome,
    /// The candidate's place in lake space; NaN with no roll.
    pub u: f64,
    pub v: f64,
    pub pin: Option<SeededPin>,
}

struct Candidate {
    cell_x: i32,
    cell_y: i32,
    hash: u32,
    u: f64,
    v: f64,
}

// Of two candidates too close to both stand, the one with the higher hash
// wins; every chunk sees the same pair and makes the same choice.
fn outranks(a: &Candidate, b: &Candidate) -> bool {
    if a.hash != b.hash {
        return a.hash > b.hash;
    }
    if a.cell_x != b.cell_x {
        a.cell_x > b.cell_x
    } else {
        a.cell_y > b.cell_y
    }
}

/// The flow at `t`, 0..1, evenly on a log scale from PIN_FLOW_MIN to
/// PIN_FLOW_MAX.
pub fn pin_flow(t: f64) -> f64 {
    PIN_FLOW_MIN * (PIN_FLOW_MAX / PIN_FLOW_MIN).powf(t)
}

/// The seeded pins of one world.
pub struct Lakes<'a> {
    ground: &'a HeightGenerator,
    config: &'a LakeConfig,
    seed: i32,
}

impl<'a> Lakes<'a> {
    /// The world's pins, or None when its climate has none.
    pub fn of(ground: &'a HeightGenerator) -> Option<Self> {
        let config = ground.climate().lakes.as_ref()?;
        Some(Self { ground, config, seed: to_int32(ground.seed() + config.seed_salt) })
    }

    // Cells either side a candidate can be too close to.
    fn spacing_range(&self) -> i32 {
        1 + (self.config.spacing / self.config.cell_size).ceil() as i32
    }

    // In the sea, not merely below sea level: the ocean's coverage reaches a
    // little way over dry land.
    fn in_sea(&self, u: f64, v: f64) -> bool {
        let Some(c) = &self.ground.climate().continent else {
            return false;
        };
        let s = self.ground.sample(u, v);
        s.height < self.ground.sea_level() && ocean_coverage(c, s.continent) > 0.0
    }

    fn candidate(&self, cell_x: i32, cell_y: i32) -> Option<Candidate> {
        let c = self.config;
        let hash = hash_cell(cell_x, cell_y, self.seed);
        if hash01(hash, 0) >= c.chance {
            return None;
        }
        Some(Candidate {
            cell_x,
            cell_y,
            hash,
            u: (cell_x as f64 + hash01(hash, 2)) * c.cell_size,
            v: (cell_y as f64 + hash01(hash, 3)) * c.cell_size,
        })
    }

    fn is_spaced(&self, c: &Candidate) -> bool {
        let range = self.spacing_range();
        let spacing = self.config.spacing;
        for dy in -range..=range {
            for dx in -range..=range {
                if dx == 0 && dy == 0 {
                    continue;
                }
                let Some(other) = self.candidate(c.cell_x + dx, c.cell_y + dy) else {
                    continue;
                };
                if !outranks(&other, c) {
                    continue;
                }
                let (du, dv) = (other.u - c.u, other.v - c.v);
                if du * du + dv * dv < spacing * spacing {
                    return false;
                }
            }
        }
        true
    }

    // The pin a spaced candidate becomes, or None out at sea.
    fn settle(&self, c: &Candidate) -> Option<SeededPin> {
        if self.in_sea(c.u, c.v) {
            return None;
        }
        Some(SeededPin {
            cell_x: c.cell_x,
            cell_y: c.cell_y,
            body_id: lake_body_id(c.cell_x, c.cell_y),
            u: c.u,
            v: c.v,
            flow: pin_flow(hash01(c.hash, 4)),
        })
    }

    /// Every pin in the lake-space box [u0, u1] × [v0, v1].
    pub fn find(&self, u0: f64, v0: f64, u1: f64, v1: f64) -> Vec<SeededPin> {
        let size = self.config.cell_size;
        let cell = |x: f64| (x / size).floor() as i32;
        let mut pins = Vec::new();
        for cell_y in cell(v0)..=cell(v1) {
            for cell_x in cell(u0)..=cell(u1) {
                let Some(c) = self.candidate(cell_x, cell_y) else {
                    continue;
                };
                if c.u < u0 || c.u > u1 || c.v < v0 || c.v > v1 || !self.is_spaced(&c) {
                    continue;
                }
                if let Some(pin) = self.settle(&c) {
                    pins.push(pin);
                }
            }
        }
        pins
    }

    /// The pin cell (`cell_x`, `cell_y`) holds, if any.
    pub fn at_cell(&self, cell_x: i32, cell_y: i32) -> Option<SeededPin> {
        let c = self.candidate(cell_x, cell_y)?;
        if !self.is_spaced(&c) {
            return None;
        }
        self.settle(&c)
    }

    /// What every cell overlapping the lake-space box did: rolled nothing,
    /// lost to a neighbour, fell in the sea, or holds a pin. For debugging.
    pub fn inspect(&self, u0: f64, v0: f64, u1: f64, v1: f64) -> Vec<CellReport> {
        let size = self.config.cell_size;
        let cell = |x: f64| (x / size).floor() as i32;
        let mut reports = Vec::new();
        for cell_y in cell(v0)..=cell(v1) {
            for cell_x in cell(u0)..=cell(u1) {
                let mut report =
                    CellReport { cell_x, cell_y, outcome: Outcome::NoRoll, u: f64::NAN, v: f64::NAN, pin: None };
                if let Some(c) = self.candidate(cell_x, cell_y) {
                    report.u = c.u;
                    report.v = c.v;
                    if !self.is_spaced(&c) {
                        report.outcome = Outcome::Crowded;
                    } else if let Some(pin) = self.settle(&c) {
                        report.outcome = Outcome::Pin;
                        report.pin = Some(pin);
                    } else {
                        report.outcome = Outcome::Ocean;
                    }
                }
                reports.push(report);
            }
        }
        reports
    }
}

/// Lake space of sample (0, 0) of a field at chunk offset (`offset_x`,
/// `offset_y`).
pub fn field_origin(width: usize, height: usize, offset_x: f64, offset_y: f64) -> (f64, f64) {
    (offset_x - width as f64 / 2.0, -offset_y - height as f64 / 2.0)
}

/// Lake space of world (`x`, `z`), at `meters_per_sample`: the sample nearest
/// the point, with v running down world z. Mirrors `worldToLakeSpace`.
pub fn world_to_lake(x: f64, z: f64, meters_per_sample: f64) -> (f64, f64) {
    (x / meters_per_sample - 0.5, -z / meters_per_sample - 0.5)
}

/// World (x, z) of lake space (`u`, `v`). The inverse of `world_to_lake`.
pub fn lake_to_world(u: f64, v: f64, meters_per_sample: f64) -> (f64, f64) {
    ((u + 0.5) * meters_per_sample, -(v + 0.5) * meters_per_sample)
}
