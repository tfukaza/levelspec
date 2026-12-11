import { bakedLightingResources } from "../../adapters/three/src/lighting/bakedResources.ts";
import { probeVolumeLayout as layout } from "../../adapters/three/src/lighting/lightingShader.generated.ts";

const xyz = p => Array.isArray(p) && p.length === 3 && [0, 1, 2].every(i => Number.isFinite(p[i]));

export function validProbeBounds(bounds) {
  return bounds && Object.keys(bounds).length === 2 && xyz(bounds.min) && xyz(bounds.max)
    && bounds.min.every((n, i) => n <= bounds.max[i]);
}

// Preserve the native Z-up lattice, including the vertices needed to interpolate
// at both limits. Reflection captures and surface lightmaps are independent.
export async function cropProbeVolumes(json, bounds, read, add) {
  if (!validProbeBounds(bounds)) throw Error("Invalid delivery probeBounds.");
  const cropped = new Map();
  for (const scene of json.scenes) {
    const resources = bakedLightingResources(scene.extras);
    if (resources.probeRegions) {
      resources.probeRegions = resources.probeRegions.filter(region =>
        region.min.every((n, axis) => n <= bounds.max[axis] && region.max[axis] >= bounds.min[axis]));
    }
    const volumes = resources.probeRegions?.map(region => region.volume) ?? [];
    if (resources.probes) volumes.push(resources.probes);
    for (const p of volumes) {
      const bytes = p.version !== layout.version ? 0 : p.encoding === "rgb16f" ? layout.bytes : p.encoding === "sky-bounce-rgba16f" ? layout.localBytes : 0;
      const { dimensions: d, origin, spacing, bufferView } = p;
      if (!bytes || !xyz(d) || !d.every(n => Number.isSafeInteger(n) && n > 0 && n <= layout.maxAxis)
          || d[2] > layout.maxZ || d[0] * d[1] * d[2] > layout.maxProbes
          || !xyz(origin) || !Number.isFinite(spacing) || spacing <= 0
          || json.bufferViews[bufferView]?.byteLength !== d[0] * d[1] * d[2] * bytes)
        throw Error("Invalid irradiance probe volume for probeBounds.");
      const last = origin.map((n, i) => n + (d[i] - 1) * spacing);
      if (p === resources.probes && last.some((n, i) => n < bounds.min[i] || origin[i] > bounds.max[i]))
        throw Error("Delivery probeBounds do not intersect the baked probe grid.");
      const index = (v, round) => v.map((n, i) => Math.max(0, Math.min(d[i] - 1, round((n - origin[i]) / spacing))));
      const first = index(bounds.min, Math.floor), end = index(bounds.max, Math.ceil);
      const size = end.map((n, i) => n - first[i] + 1);
      if (size.every((n, i) => n === d[i])) continue;

      // Different scenes can share one buffer view, even with distinct origins.
      // Never overwrite the source. Equivalent slices share the new storage.
      const key = JSON.stringify([bufferView, bytes, d, first, size]);
      if (!cropped.has(key)) {
        const source = await read(bufferView);
        if (source.length !== json.bufferViews[bufferView].byteLength) throw Error("Truncated probe volume.");
        const result = Buffer.alloc(size[0] * size[1] * size[2] * bytes);
        // Native volume.rs stores six whole volumes, X fastest, for either encoding.
        const stride = bytes / layout.lobes, row = size[0] * stride;
        let at = 0;
        for (let lobe = 0; lobe < layout.lobes; lobe++) {
          for (let z = first[2]; z <= end[2]; z++) {
            for (let y = first[1]; y <= end[1]; y++) {
              const start = (((lobe * d[2] + z) * d[1] + y) * d[0] + first[0]) * stride;
              result.set(source.subarray(start, start + row), at);
              at += row;
            }
          }
        }
        cropped.set(key, add(result));
      }
      p.bufferView = cropped.get(key);
      p.origin = origin.map((n, i) => n + first[i] * spacing);
      p.dimensions = size;
    }
  }
}
