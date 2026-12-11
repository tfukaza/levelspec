import { libraryKey } from "./library-key.ts";
import { materialImageUrls } from "./material-images.ts";

const items = import.meta.glob<string>([
  "../../crates/engine/src/studiospec/assets/**/*.{glb,gltf,bin,png,jpg,jpeg,ktx2}",
  "../../crates/engine/src/treespec/assets/**/*.{png,jpg,jpeg}",
], { query: "?url", import: "default", eager: true });
const urls = new Map([
  ...Object.entries(materialImageUrls),
  ...Object.entries(materialImageUrls).flatMap(([key, url]) => {
    const name = /^@standard\/images\/([^/]+)$/.exec(key)?.[1];
    return name ? [[`superspec-material:${name}`, url] as const] : [];
  }),
  ...Object.entries(items).map(([path, url]) => [libraryKey(path), url] as const),
]);
const loaded = new Map<string, Promise<Uint8Array>>();

/** Resolves explicit catalog identities from the engine distribution; authored paths stay host-supplied. */
export function libraryAsset(name: string): Promise<Uint8Array> {
  let pending = loaded.get(name);
  if (!pending) {
    pending = (async () => {
      const url = urls.get(name);
      if (!url) throw new Error(`Missing shipped asset ${name}.`);
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Cannot load ${name} (${response.status}).`);
      return new Uint8Array(await response.arrayBuffer());
    })().catch(error => { loaded.delete(name); throw error; });
    loaded.set(name, pending);
  }
  return pending;
}

/** Discover further dependencies after their model or buffer has been mounted. */
export async function mountLibraryAssets(
  discover: () => string,
  mount: (name: string, bytes: Uint8Array) => void,
  prepareTextures: () => Promise<unknown>,
  supplied: string[] = [],
  includeOptional = true,
): Promise<void> {
  const mounted = new Set(supplied);
  const unavailable = new Set<string>();
  for (;;) {
    const assets = JSON.parse(discover()) as string[] | { required: string[]; optional: string[]; discoveryInputs?: string[] };
    const required = Array.isArray(assets) ? assets : assets.required;
    const names = required.filter(name => !mounted.has(name));
    // Finish discovery through imported models before optional images use the asset budget.
    if (names.length) {
      if (names.some(name => /\.(glb|gltf|ktx2)$/i.test(name))) await prepareTextures();
      const bytes = await Promise.all(names.map(libraryAsset));
      for (const [index, name] of names.entries()) {
        mount(name, bytes[index]);
        mounted.add(name);
      }
      // A mount can reveal new dependencies only if discovery tried to read it.
      if (!includeOptional && !Array.isArray(assets) && assets.discoveryInputs
        && !assets.discoveryInputs.some(name => names.includes(name))) return;
      continue;
    }
    const optional = !includeOptional || Array.isArray(assets) ? [] : assets.optional.filter(name =>
      !mounted.has(name) && !unavailable.has(name));
    if (!optional.length) return;
    const optionalBytes = await Promise.all(optional.map(name => libraryAsset(name).catch(() => undefined)));
    for (const [index, name] of optional.entries()) {
      const bytes = optionalBytes[index];
      if (bytes) {
        try {
          mount(name, bytes);
          mounted.add(name);
          continue;
        } catch {
          // An unadmitted acceleration image leaves the authored recipe available.
        }
      }
      unavailable.add(name);
    }
  }
}
