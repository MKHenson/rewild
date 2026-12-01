import { fetchImage, UIImages } from 'rewild-gpu-ui';
import { resolveAssetUrl } from 'rewild-renderer/lib/managers/AssetUrls';
import { ITEMS } from './Items';
import { PACKS } from './Packs';

const started = new WeakMap<UIImages, Set<string>>();

/** Loads each item icon and pack image once, keyed by its asset path. */
export function loadInventoryArt(images: UIImages): void {
  for (const item of ITEMS.values()) loadArt(images, item.icon);
  for (const pack of PACKS.values()) loadArt(images, pack.image);
}

function loadArt(images: UIImages, key: string): void {
  let keys = started.get(images);
  if (!keys) started.set(images, (keys = new Set()));
  if (keys.has(key)) return;
  keys.add(key);
  fetchImage(resolveAssetUrl(key))
    .then((loaded) => images.add(key, loaded.source))
    .catch((error) => console.warn(`Inventory art ${key}:`, error));
}
