import { parseStyle } from "../../adapters/three/src/style.ts";

/** Use the shared camera contract while keeping the published style compatible with older readers. */
export function attachPublishedCamera(extras, value) {
  const { camera } = parseStyle({ version: 1, camera: value });
  if (camera) extras.superspec = { ...extras.superspec, camera };
}
