import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { graphicsBundleEntry, graphicsBundlePreset } from "../../adapters/three/src/graphicsSettings.ts";

/** The viewer selects a published graphics tier using its URL. Keep that part of the path even on a local preview server. */
export function artifactLocation(file) {
  const absolute = resolve(file);
  const tier = graphicsBundlePreset(pathToFileURL(absolute));
  const directory = dirname(absolute);
  return tier ? { root: resolve(directory, ...graphicsBundleEntry(tier).split("/").slice(1).map(() => "..")), entry: graphicsBundleEntry(tier) }
    : { root: directory, entry: encodeURIComponent(basename(absolute)) };
}
