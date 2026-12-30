import { IResource } from 'models';
import {
  Mesh,
  Renderer,
  Sprite3D,
  SpritePass,
  Transform,
} from 'rewild-renderer';
import { InteractionLayer } from '../InteractionLayer';
import { Asset3D } from './Asset3D';

const DEFAULT_RADIUS = 3;
const ICON_SIZE = 0.3;

/** An unseen sphere that a graph can react to the player entering and leaving. */
export class TriggerVolumeAsset extends Asset3D {
  radius = DEFAULT_RADIUS;
  private outline: Mesh | null = null;

  constructor() {
    super(new Transform());
    this.transform.userData.volume = this;
  }

  /** Shows an icon in the editor, and an outline while it is selected. */
  addVisualHelper(renderer: Renderer): void {
    const outline = new Mesh(
      renderer.geometryManager.get('sphere'),
      renderer.materialManager.get('trigger-volume-wireframe')
    );
    outline.castShadow = false;
    outline.transform.userData.isHelper = true;
    outline.transform.layers.set(InteractionLayer.Helper);
    outline.transform.visible = false;
    // Clicks pass through to what is inside.
    outline.transform.raycast = () => {};
    this.outline = outline;
    this.transform.addChild(outline.transform);

    const pass = new SpritePass();
    pass.spriteUniforms.diffuseColor.setRGB(0.2, 1, 0.5);
    pass.spriteUniforms.diffuseAlpha = 1;
    pass.spriteUniforms.texture =
      renderer.textureManager.get('waypoint-marker').gpuTexture;
    const icon = new Sprite3D(
      renderer.geometryManager.get('sprite-quad'),
      pass
    );
    icon.transform.layers.set(InteractionLayer.Helper);
    icon.transform.scale.set(ICON_SIZE, ICON_SIZE, ICON_SIZE);
    this.transform.addChild(icon.transform);
    this.applyRadius();
  }

  mount(): void {
    super.mount();
    this.applyProperties();
  }

  applyProperties(resource: IResource = this.data): void {
    const radius = this.buildObjectFromProperties(resource)?.radius;
    this.radius =
      typeof radius === 'number' && radius > 0 ? radius : DEFAULT_RADIUS;
    this.applyRadius();
  }

  private applyRadius(): void {
    this.outline?.transform.scale.set(this.radius, this.radius, this.radius);
  }
}
