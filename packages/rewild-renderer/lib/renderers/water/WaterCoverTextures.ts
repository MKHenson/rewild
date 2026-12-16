import { Renderer } from '../..';
import { resolveAssetUrl } from '../../managers/AssetUrls';
import { DataTexture } from '../../textures/DataTexture';
import { ITexture } from '../../textures/ITexture';
import { TextureArray } from '../../textures/TextureArray';
import { TextureProperties } from '../../textures/Texture';
import { waterCoverArrayUrls } from '../terrain/Water';

/** The textureManager key of the water covers' texture array: the colour
 *  images, then the normal maps (getWaterCoverLayer, getWaterCoverNormal).
 *  It is linear, since a normal map must not be decoded as colour, so the
 *  shader decodes the colour images from sRGB itself. */
export const WATER_COVER_ARRAY = 'water-cover-array';

/**
 * Loads the water covers' images into one texture array and registers it
 * with the texture manager, or a clear stand-in while there are none.
 */
export async function initWaterCoverTextures(
  renderer: Renderer
): Promise<void> {
  const urls = waterCoverArrayUrls().map(resolveAssetUrl);
  const array: ITexture = urls.length
    ? new TextureArray(
        new TextureProperties(WATER_COVER_ARRAY, true, 'linear'),
        urls
      )
    : // One clear texel. No cover samples it, but the water shader still
      // binds an array, and a one-layer texture binds as a 2d-array view.
      new DataTexture(
        new TextureProperties(WATER_COVER_ARRAY, false, 'linear'),
        new Uint8Array(4),
        1,
        1
      );
  await array.load(renderer);
  renderer.textureManager.addTexture(array);
}
