import './SetupWorkerUtils';
import wasmUrl from '../../../../../rewild-wasm/pkg/rewild_wasm_bg.wasm';
import { buildChunkMesh } from './buildChunkMesh';
import { waterMapTransferables } from '../WaterMap';
import { streamMapTransferables } from '../StreamMap';
import { loadRewildWasm } from '../../../wasm/RewildWasm';
import { resolveClimatePreset } from '../Biomes';
import { pourTransferables, pourWater } from '../WaterPours';

const wasmReady = loadRewildWasm(wasmUrl);

self.onmessage = async (event: MessageEvent) => {
  await wasmReady;
  if (event.data.type === 'pour') {
    const { seed, climatePreset, seaLevel, chunkSize, step, origin, known } =
      event.data;
    const result = pourWater(
      seed,
      resolveClimatePreset(climatePreset),
      seaLevel,
      chunkSize,
      step,
      origin,
      known
    );
    self.postMessage(result, { transfer: pourTransferables(result.lake) });
    return;
  }
  const {
    splat,
    vertices,
    uvs,
    normals,
    indices,
    heights,
    scatter,
    water,
    stream,
    ring,
  } = buildChunkMesh(event.data);

  // splat, water, stream and ring are absent when the build skipped them. An
  // absent field must stay absent rather than become null: a null water map
  // means dry.
  self.postMessage(
    {
      splat,
      vertices,
      uvs,
      normals,
      indices,
      heights,
      scatter,
      water,
      stream,
      ring,
    },
    {
      transfer: [
        ...(splat ? [splat.buffer] : []),
        vertices.buffer,
        uvs.buffer,
        normals.buffer,
        indices.buffer,
        heights.buffer,
        ...(ring ? [ring.buffer] : []),
        ...scatter.map((layer) => layer.data.buffer),
        ...waterMapTransferables(water ?? null),
        ...streamMapTransferables(stream ?? null),
      ],
    }
  );
};
