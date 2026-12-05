/** m/s a body must drop into the water at to be heard. */
export const HIT_WATER_SPEED = 2.5;

/** The sounds creatures make, at world positions. The game plays them. */
export interface CreatureSounds {
  /** A fish `length` metres long breaks the surface. */
  splash(x: number, y: number, z: number, length: number): void;
  /** A body `length` metres long drops into the water at `speed` m/s. */
  hitWater(
    x: number,
    y: number,
    z: number,
    length: number,
    speed: number
  ): void;
  /** A bite lands. */
  bite(x: number, y: number, z: number): void;
  /** A sting lands. */
  sting(x: number, y: number, z: number): void;
  /** A whale blows at the surface, `size` times a full-sized one. */
  blow(x: number, y: number, z: number, size: number): void;
  /** A creature `size` times full-sized calls with `sound`. */
  call(sound: string, x: number, y: number, z: number, size: number): void;
}
