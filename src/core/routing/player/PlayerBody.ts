import { LYING_EYE_ABOVE_FEET } from './Posture';

// The body is 1.78 m tall; eye heights are over the capsule centre (0.89 m up).
export const STANDING_EYE_HEIGHT: f32 = 0.77;
export const CROUCH_EYE_HEIGHT: f32 = 0.11;
export const CAPSULE_HALF_HEIGHT: f32 = 0.59;
export const CAPSULE_RADIUS: f32 = 0.3;
// Distance from the capsule's centre to its base.
export const CAPSULE_HALF_EXTENT: f32 = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS;
// A swimmer's capsule is half as long, so they can dive close to the bed.
export const SWIM_HALF_HEIGHT: f32 = 0.15;
export const SWIM_HALF_EXTENT: f32 = SWIM_HALF_HEIGHT + CAPSULE_RADIUS;
// How far the capsule centre moves up as the swimmer's capsule shrinks to it.
export const SWIM_CENTRE_SHIFT: f32 = CAPSULE_HALF_EXTENT - SWIM_HALF_EXTENT;
// A swimmer's eye over their capsule centre: as far above its top as standing.
export const SWIM_EYE_HEIGHT: f32 = STANDING_EYE_HEIGHT - SWIM_CENTRE_SHIFT;
export const SWIM_EYE_ABOVE_FEET: f32 = SWIM_HALF_EXTENT + SWIM_EYE_HEIGHT;
// The standing eye's height above the feet; water depths are measured by it.
export const EYE_ABOVE_FEET: f32 = CAPSULE_HALF_EXTENT + STANDING_EYE_HEIGHT;
// The eye's height over the capsule centre once a body lies on the ground.
export const LYING_EYE: f32 = LYING_EYE_ABOVE_FEET - CAPSULE_HALF_EXTENT;
// Lowest the capsule centre may sit when no ground height is known — keeps its
// base on y=0 rather than below it.
export const MIN_CAPSULE_Y: f32 = CAPSULE_HALF_EXTENT;
