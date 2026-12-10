//! Terrain generation. Each stage is a pure function of world position and the
//! climate preset, so any chunk can rebuild any sample on its own.

pub mod climate;
pub mod config;
pub mod edit;
pub mod far;
pub mod grid;
pub mod heights;
pub mod lakes;
pub mod mesh;
pub mod paint;
pub mod pour;
pub mod scatter;
pub mod sea;
pub mod splat;
pub mod stream;
pub mod water;

pub use config::ClimateConfig;
pub use far::FarMap;
pub use heights::HeightGenerator;
pub use lakes::{CellReport, Lakes, SeededPin};
pub use paint::PaintMask;
pub use pour::{Footprint, PourSettings, PourSource, WaterPin};
pub use scatter::{ScatterGenerator, ScatterLayer, ScatterRequest};
pub use splat::{Region, SplatGenerator, SplatSpec};
pub use stream::{Stream, StreamLine, StreamMap};
pub use water::{ChunkWater, NeighbourWet, PouredWater, WaterMap, WaterPoint, WaterSampler};

#[cfg(test)]
mod tests;
