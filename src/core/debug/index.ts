import { IProject } from 'models';
import { Renderer } from 'rewild-renderer';
import { registerChunkSnapshotDevCommands } from './ChunkSnapshotDevCommands';
import { registerRenderQualityCommands } from './RenderQualityCommands';
import { registerShadowDebugCommands } from './ShadowDebugCommands';
import { registerAoDebugCommands } from './AoDebugCommands';
import { registerMotionDebugCommands } from './MotionDebugCommands';
import { registerSceneDebugCommands } from './SceneDebugCommands';
import { registerSkyDebugCommands } from './SkyDebugCommands';
import { registerAtmosphereDebugCommands } from './AtmosphereDebugCommands';
import { registerPbrHarnessCommands } from './PbrHarnessCommands';
import { registerGltfImportCommands } from './GltfImportCommands';
import { registerLakeDebugCommands } from './LakeDebugCommands';
import { registerSkinnedDebugCommands } from './SkinnedDebugCommands';
import { registerSwimDebugCommands } from './SwimDebugCommands';
import { registerWaterDebugCommands } from './WaterDebugCommands';
import { registerWaterEditDevCommands } from './WaterEditDevCommands';
import { registerPlayerDebugCommands } from './PlayerDebugCommands';
import { registerTerrainDebugCommands } from './TerrainDebugCommands';
import { registerCreatureDebugCommands } from './CreatureDebugCommands';
import { registerUIDebugCommands } from './UIDebugCommands';
import { registerActionDebugCommands } from './ActionDebugCommands';
import {
  registerScatterDebugCommands,
  registerWindDebugCommands,
} from './ScatterDebugCommands';

// One-stop registration for the window console commands, called wherever a
// renderer is bound to a loaded project (editor sync + game load). Commands
// close over the given renderer/project, so re-registering on a later load
// simply repoints them.
export function registerDebugCommands(renderer: Renderer, project: IProject) {
  registerRenderQualityCommands(renderer);
  registerSceneDebugCommands(renderer);
  registerSkyDebugCommands(renderer);
  registerAtmosphereDebugCommands(renderer);
  registerShadowDebugCommands(renderer);
  registerAoDebugCommands(renderer);
  registerMotionDebugCommands(renderer);
  registerPbrHarnessCommands(renderer);
  registerGltfImportCommands(renderer);
  registerSkinnedDebugCommands(renderer);
  registerSwimDebugCommands(renderer);
  registerScatterDebugCommands(renderer);
  registerWindDebugCommands(renderer);
  registerLakeDebugCommands(renderer);
  registerWaterDebugCommands(renderer);
  registerWaterEditDevCommands(renderer, project);
  registerChunkSnapshotDevCommands(renderer, project);
  registerTerrainDebugCommands(renderer);
  registerPlayerDebugCommands();
  registerCreatureDebugCommands();
  registerUIDebugCommands(renderer);
  registerActionDebugCommands();
}
