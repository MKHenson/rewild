import { Color } from 'rewild-common';
import { Transform } from 'rewild-renderer';
import { SpotLight } from 'node_modules/rewild-renderer/lib/core/lights/SpotLight';

// Modelled on a 1000-lumen LED torch: ~5,000 cd peak, ANSI throw 141m — the
// distance at which it lights a surface as brightly as a full moon (moon key
// light intensity 18). Intensity is set so the beam meets that at 141m under
// its own decay: 18 * 141^1.2 ≈ 6800.
//
// Decay is below inverse-square because exposure is fixed: real 1/d² spans
// too many stops between 5m and 100m for one exposure to show both, and
// without eye adaptation the near ground blows out while the far end vanishes.
const INTENSITY: f32 = 5800;
const DECAY: f32 = 1.2;
// Window stays near 1 through the 141m throw and reaches zero at range.
const RANGE: f32 = 400;
// Flashlight hangs below the camera eye line (chest/hip level) to create natural shadow offset.
const BODY_DROP: f32 = 0.5;
const DEG2RAD = Math.PI / 180;

/** The torch the player carries. It starts off each game. */
export class PlayerFlashlight {
  private readonly light: SpotLight;
  private _on = false;

  constructor() {
    const light = new SpotLight(new Color(1, 0.95, 0.85), INTENSITY);
    light.range = RANGE;
    light.decay = DECAY;
    // ~10° hotspot fading into a ~40° spill, typical of a reflector torch.
    light.innerAngle = 5 * DEG2RAD;
    light.outerAngle = 20 * DEG2RAD;
    light.castShadow = true;
    this.light = light;
    this.on = false;
  }

  get on(): boolean {
    return this._on;
  }

  set on(value: boolean) {
    this._on = value;
    this.light.intensity = value ? INTENSITY : 0.0;
  }

  /** Puts the light in the scene, switched off. */
  mount(scene: Transform): void {
    this.on = false;
    scene.addChild(this.light.transform);
  }

  unMount(): void {
    this.light.transform.removeFromParent();
  }

  /** Puts the light just under the eye, pointing where the camera looks. */
  place(x: f32, y: f32, z: f32, yaw: f32, pitch: f32): void {
    const flashY = y - BODY_DROP;
    this.light.transform.position.set(x, flashY, z);
    const cosPitch = Math.cos(pitch);
    this.light.target.position.set(
      x - Math.sin(yaw) * cosPitch,
      flashY + Math.sin(pitch),
      z - Math.cos(yaw) * cosPitch
    );
  }
}
