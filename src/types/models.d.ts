declare module 'models' {
  export type EditorType =
    | 'properties'
    | 'ribbon'
    | 'scene-graph'
    | 'actors'
    | 'levels'
    | 'graph'
    | 'viewport';
  import type { IDragDropAction, ITreeNode, IconType } from 'rewild-ui';
  import type { PhysicsShape } from 'rewild-renderer';
  import type { Graph } from 'rewild-routing';

  export type FactoryKey = 'actor' | 'container' | 'sky';

  export interface ITreeNodeAction extends IDragDropAction {
    node: ITreeNode<IResource>;
  }

  export type Vector3 = [number, number, number];
  export type Vector4 = [number, number, number, number];
  export type PropertyType =
    | 'size'
    | 'speed'
    | 'material'
    | 'position'
    | 'cloudiness'
    | 'foginess'
    | 'windiness'
    | 'windDirection'
    | 'precipitation'
    | 'temperature'
    | 'elevation'
    | 'dayNightCycle'
    | 'weatherState'
    | 'moonPhase'
    | 'randomMoonPhase'
    | 'color'
    | 'target'
    | 'geometry'
    | 'intensity'
    | 'radius'
    | 'targetLevel'
    | 'locked'
    | 'action'
    | 'count'
    | 'spread'
    | 'camera-transform';
  export type PropValueType =
    | 'string'
    | 'text'
    | 'boolean'
    | 'enum'
    | 'vec3'
    | 'float'
    | 'object';

  export type PropValueObject = Record<
    string,
    string | boolean | number | Vector3
  >;
  export type PropValue = string | boolean | number | Vector3 | PropValueObject;
  export type IOption = {
    value: string;
    label: string;
  };
  export type IValueOptions = {
    min?: number;
    max?: number;
    step?: number;
    precision?: number;
  };

  export type IPropertyValue = {
    type: PropertyType;
    value: PropValue;
  };

  export type CustomEditorType =
    | 'camera-capture'
    | 'level-select'
    | 'action-select';

  export type IProperty = {
    label: string;
    valueType: PropValueType;
    hidden?: boolean;
    customEditor?: CustomEditorType;
    valueOptions?: IValueOptions;
    options?: IOption[];
    /** Shown only while this sibling property on the same resource is on (`is: true`) or off (`is: false`). */
    shownWhen?: { property: PropertyType; is: boolean };
  };

  export interface ITemplateTreeNode extends ITreeNode<IResource> {
    factoryKey: FactoryKey;
    template: () => ITreeNode<IResource>;
  }

  // TODO: replace with server-generated types from OpenAPI once models stabilise
  export interface SyncableRecord {
    updatedAt: number;
    syncedAt: number;
    deletedAt: number | null;
    syncError: string | null;
  }

  export type StoredRecord<T> = T & SyncableRecord & { id: string };

  export interface IDataTableQuery<Query> {
    limit?: number;
    cursor?: string | number | unknown;
    where?: [
      keyof Query,
      '==' | '!=' | '<' | '<=' | '>' | '>=',
      number | string | boolean
    ][];
    sort?: [keyof Query, 'asc' | 'desc'][];
  }

  export interface WorldGenConfig {
    version: number;
    seed: number;
    // Id of a code-defined climate preset (CLIMATE_PRESETS in rewild-renderer).
    // The preset's tables are game content and are never persisted; older
    // records without this field resolve to the default preset.
    climatePreset?: string;
    // World height of the ocean surface, in metres. Older records resolve to 0.
    seaLevel?: number;
  }

  export interface IProject {
    id?: string;
    /** The level a game of this project starts in. */
    levelId: string;
    name: string;
    description: string;
    /** Set by the server when the owner uploads an image. */
    imageUrl?: string | null;
  }

  export interface ISceneGraph {
    containers: IContainer[];
    atmosphere: {
      elevation: PropValue;
      cloudiness: PropValue;
      foginess: PropValue;
      windiness: PropValue;
      windDirection?: PropValue;
      precipitation: PropValue;
      temperature: PropValue;
      dayNightCycle: PropValue;
      /** A weather state id to start in, or 'auto' for the nearest to the knobs. */
      weatherState?: PropValue;
      /** 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. */
      moonPhase?: PropValue;
      /** Picks a moon phase at random when the world loads. */
      randomMoonPhase?: PropValue;
    };
    terrain?: WorldGenConfig;
  }

  export interface ILevel {
    id?: string;
    name: string;
    projectId: string;
    hasTerrain: boolean;
    startEvent: string;
    sceneGraph: ISceneGraph;
    /** The level's script. A level without one starts all its containers. */
    graph?: Graph | null;
    /** When a device last removed all of the level's chunk files. */
    chunksClearedAt?: number | null;
  }

  export interface IAsset {
    projectId: string;
    /** Null for a project file, such as the project image. */
    levelId: string | null;
    assetType: string;
    filename: string;
    /** Defaults to application/octet-stream. */
    contentType?: string;
    /** The server version (`updatedAt`) of the copy on this device. Unset until it syncs. */
    version?: number;
  }

  export type ResourceType =
    | 'container'
    | 'actor'
    | 'player-start'
    | 'portal'
    | 'trigger-volume';
  export interface IResource {
    id: string;
    name: string;
    type: ResourceType;
    properties?: IPropertyValue[];
    templateId?: string;
  }

  export interface IActor extends IResource {
    type: 'actor';
  }

  /**
   * Where a placed object sits. With `conform` set, Y is derived from the
   * terrain heightfield rather than read from `position[1]`, so sculpting the
   * ground moves whatever stands on it and there is no stale number to correct.
   */
  export interface IAssetPlacement {
    id: string;
    /** x and z are authoritative; y is only used when `conform` is off. */
    position: Vector3;
    rotation: Vector4;
    /** Derive Y from the heightfield. Absent or false keeps `position[1]`. */
    conform?: boolean;
    /** Metres above the sampled surface. Ignored unless `conform` is set. */
    yOffset?: number;
    /** 0 keeps the stored orientation upright, 1 lays it onto the slope. */
    alignToNormal?: number;
  }

  export interface IContainerPod {
    asset3D: IAssetPlacement[];
  }

  export interface IContainer extends IResource {
    type: 'container';
    pod: IContainerPod;
    actors: IActor[];
    /** The container's script. Older containers have none. */
    graph?: Graph | null;
  }

  export interface IActorTemplates {
    'actor-templates': {
      name: string;
      icon: IconType;
      actors: {
        name: string;
        templateId?: string;
        type?: ResourceType;
        properties?: IPropertyValue[];
      }[];
    }[];
  }

  export interface ITemplateItems {
    assets: ITemplateItem[];
  }

  export type LocomotionMeaning = 'idle' | 'walk' | 'run';

  /** The locomotion sets a template can define and a behaviour can ask for. */
  export type LocomotionSetName = 'normal' | 'flee' | 'injured';

  /** The clips a locomotion set plays, by meaning. */
  export type ILocomotionSet = { [meaning in LocomotionMeaning]?: string };

  /** How a skinned asset's clips map to what its animation controller plays. */
  export interface ICreatureAnimation {
    /** Meaning to clip name, only where they differ. */
    clips?: { [meaning: string]: string };
    /** Named locomotion sets. `normal` is the default, and other sets fall
     *  back to it for a meaning they leave out. */
    locomotion?: { [set in LocomotionSetName]?: ILocomotionSet };
    /** Ground speed in m/s that each locomotion meaning's clip carries the
     *  body at, at normal rate. */
    clipSpeeds?: { [meaning: string]: number };
    /** Meanings played now and then while the creature stands still. */
    idleActions?: string[];
    /** Clips that play over the rest on their own bones only, as a mouth
     *  opens while the body swims on. */
    overlay?: { clips: string[]; bones: string[] };
    /** Bone names for procedural layers. */
    bones?: {
      /** The neck bones then the head, parent first. */
      lookAt?: string[];
      /** Each leg for foot IK, parent first: the upper and lower bones it
       *  bends, the bone they carry, then optionally down to the foot. */
      legs?: string[][];
      /** The spine bones the swim driver bends, parent first, head to tail. */
      spine?: string[];
    };
  }

  export interface ITemplateItemBase extends ICreatureAnimation {
    name: string;
    behaviors?: string[];
    /** Names a creature preset, which makes a skinned asset move on its own. */
    preset?: string;
    /** Names a school fish preset, which makes the asset a school of them. */
    school?: string;
  }

  export interface IResource3D {
    /** Omit on an imported model to use the materials its glTF defines; set it
     *  to override them. Required for a built-in geometry, which has none. */
    materialId?: string;
    geometryId: string;
    physics?: {
      mass?: number;
      friction?: number;
      restitution?: number;
      bodyType?: 'dynamic' | 'fixed' | 'kinematic';
      /** Authored in the model's local space; scatter layers author the same
       *  block as their collider proxy. */
      shape?: PhysicsShape;
    };
  }

  export interface ILight {
    radius: number;
    color: Vector3;
    intensity: number;
  }

  export interface ICharacter extends IResource3D {
    abilities: string[];
  }

  export type ITemplateItem =
    | (ITemplateItemBase & { type: 'asset'; resource: IResource3D })
    | (ITemplateItemBase & { type: 'light'; resource: ILight })
    | (ITemplateItemBase & { type: 'character'; resource: ICharacter });
}
