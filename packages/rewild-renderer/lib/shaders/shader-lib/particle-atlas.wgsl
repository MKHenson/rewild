// Images in an atlas for particles (particles.wgsl, sea-spray.wgsl): an even
// grid of `grid` images across and down, one picked per particle by its
// random value.

// The texture coordinate of `local` (0..1 within one image, y down) in the
// image of `grid` that `random` 0..1 picks.
fn atlasUV(local : vec2f, random : f32, grid : vec2f) -> vec2f {
  let size = max(grid, vec2f(1.0));
  let count = size.x * size.y;
  let cell = min(floor(fract(random * 13.37) * count), count - 1.0);
  let row = floor(cell / size.x);
  let column = cell - size.x * row;
  return (vec2f(column, row) + local) / size;
}
