import { Renderer } from 'rewild-renderer';

export function registerMotionDebugCommands(renderer: Renderer) {
  (window as any).showMotionVectors = (on?: boolean, scale?: number) => {
    const debug = renderer.motionDebug;
    if (typeof on !== 'boolean') {
      console.log(
        `showMotionVectors(on, scale?) — currently ${debug.enabled}, scale ` +
          `${debug.scale}. Hue is the direction of motion, brightness its ` +
          'length up to scale scene pixels. Mid grey is no motion.'
      );
      return;
    }
    debug.enabled = on;
    if (typeof scale === 'number') debug.scale = scale;
  };

  (window as any).setTemporalUpscale = (
    on?: boolean,
    maxHistory?: number,
    skyMaxHistory?: number
  ) => {
    const taau = renderer.temporalUpscale;
    if (typeof on !== 'boolean') {
      console.log(
        `setTemporalUpscale(on, maxHistory?, skyMaxHistory?) — currently ` +
          `${taau.enabled}, history caps ${taau.maxHistory} and ` +
          `${taau.skyMaxHistory}. On rebuilds the scene at 2x its size from ` +
          'jittered frames, and the passes after it draw at that size. A ' +
          'higher cap is smoother when still and ghosts more in motion.'
      );
      return;
    }
    // The setting, not the pass: the renderer sets the pass from it each frame.
    renderer.quality.upscaler = on ? 'taau' : 'off';
    if (typeof maxHistory === 'number') taau.maxHistory = maxHistory;
    if (typeof skyMaxHistory === 'number') taau.skyMaxHistory = skyMaxHistory;
    renderer.metrics.reset();
    console.log(
      `Temporal upscale ${on ? 'ON' : 'OFF'}, caps ${taau.maxHistory} and ` +
        `${taau.skyMaxHistory}. Metrics window cleared.`
    );
  };

  (window as any).setTemporalSharpness = (amount?: number) => {
    const taau = renderer.temporalUpscale;
    if (typeof amount !== 'number') {
      console.log(
        `setTemporalSharpness(0..1) — currently ${taau.sharpness}. The tone ` +
          'map sharpens by this much while the temporal upscale is on.'
      );
      return;
    }
    taau.sharpness = Math.min(Math.max(amount, 0), 1);
  };

  (window as any).setTemporalJitter = (on?: boolean) => {
    const motion = renderer.frameMotion;
    if (typeof on !== 'boolean') {
      console.log(
        `setTemporalJitter(on) — currently ${motion.jitterEnabled}. Jitter ` +
          'shakes the image by up to half a pixel until a temporal resolve ' +
          'exists. Motion vectors leave it out.'
      );
      return;
    }
    motion.jitterEnabled = on;
  };
}
