import {
  abs, add, boundsMax, boundsMin, clamp, defineMaterial, div, footprint, ge,
  max, mix, mul, normal, param, seed, select, smoothstep, sub, surface,
  valueNoise, vec2, vec3, world,
} from "@superspec/material/v1";
import { poreFreckles, poreRecess } from "@standard/modules/pores.material";

const concrete = param.vec3({ default: vec3(0.36, 0.34, 0.31), range: [0, 1], label: "Dry concrete (linear RGB)" });
const dirt = param.vec3({ default: vec3(0.047, 0.039, 0.030), range: [0, 1], label: "Grime (linear RGB)" });
const deposit = param.vec3({ default: vec3(0.61, 0.58, 0.50), range: [0, 1], label: "Mineral deposit (linear RGB)" });
const darkness = param.scalar({ default: 0.95, range: [0, 1], label: "Grime strength" });
const reach = param.scalar({ default: 2.25, range: [0.15, 8], unit: "m", label: "Longest runoff trails" });
const spacing = param.scalar({ default: 0.55, range: [0.12, 2], unit: "m", label: "Runoff cluster scale" });
const minerals = param.scalar({ default: 0.18, range: [0, 1], label: "Mineral residue" });
const wetness = param.scalar({ default: 0.20, range: [0, 1], label: "Wet sheen" });
const pointLeak = param.bool({ default: false, label: "Concentrate runoff below one leak" });
const leakX = param.scalar({ default: 0.50, range: [0, 1], label: "Leak center across the receiver (from minimum X or Y)" });
const leakWidth = param.scalar({ default: 0.36, range: [0.08, 2], unit: "m", label: "Leak plume half-width" });
const sourceDrop = param.scalar({ default: 0, range: [0, 8], unit: "m", label: "Source below the receiver top" });
const flatSwatch = param.bool({ default: false, label: "Use horizontal swatch axes for preview" });
const swatchWidth = param.scalar({ default: 2.7, range: [0.1, 12], unit: "m", label: "Swatch width" });

// On X-facing walls use Y across the face, and on Y-facing walls use X.
const facesX = ge(abs(normal.x), abs(normal.y));
const wallAcross = sub(select(facesX, world.y, world.x), select(facesX, boundsMin.y, boundsMin.x));
const across = select(flatSwatch, surface.x, wallAcross);
const spanX = sub(boundsMax.x, boundsMin.x);
const spanY = sub(boundsMax.y, boundsMin.y);
const width = select(flatSwatch, swatchWidth, select(facesX, spanY, spanX));
const depthFromTop = select(flatSwatch, surface.y, sub(boundsMax.z, world.z));
const sourceDistance = div(abs(sub(across, mul(width, leakX))), leakWidth);
const sourceLip = select(pointLeak, mul(0.052, smoothstep(0, 0.84, sourceDistance)), 0);
const fromSource = sub(depthFromTop, add(sourceDrop, sourceLip));
const down = max(0, fromSource);
const wallMask = select(flatSwatch, 1, sub(1, smoothstep(0.28, 0.66, abs(normal.z))));
const belowSource = mul(wallMask, smoothstep(-0.022, 0.008, fromSource));
const plane = vec2(across, depthFromTop);
const broad = valueNoise(mul(plane, 3.7), seed("runoff-concrete-aggregate"));
const mottling = valueNoise(mul(plane, 17), seed("runoff-concrete-mottling"));
const grit = valueNoise(mul(plane, 112), seed("runoff-concrete-grit"));
const pores = poreFreckles(plane, 0.016, 0.36);
const poreDetail = mul(pores, sub(1, smoothstep(0.002, 0.012, footprint)));
const aggregate = add(add(mul(broad, 0.33), mul(mottling, 0.21)), mul(grit, 0.20));
const dryColor = mul(concrete, sub(add(0.63, aggregate), mul(poreDetail, 0.34)));

// Length is chosen along the source. A small lateral drift and two scales of
// streaks give each broad run finer threads without breaking their continuity.
const drift = mul(0.044, sub(valueNoise(vec2(mul(across, 3.8), mul(down, 1.8)), seed("runoff-drift")), 0.5));
const runX = add(across, drift);
const clusterX = div(runX, spacing);
const clusters = valueNoise(vec2(clusterX, 0), seed("runoff-clusters"));
const threads = valueNoise(vec2(mul(runX, 37), mul(down, 0.45)), seed("runoff-threads"));
const hairlines = valueNoise(vec2(mul(runX, 95), mul(down, 0.85)), seed("runoff-hairlines"));
const lengthNoise = valueNoise(vec2(div(across, mul(spacing, 0.29)), 0), seed("runoff-length"));
const longRun = mul(reach, mix(select(pointLeak, 0.56, 0.20), 1, lengthNoise));
const tail = sub(1, smoothstep(mul(longRun, 0.18), longRun, down));
const lip = mul(sub(1, smoothstep(0, mul(reach, 0.18), down)), mix(0.31, 0.88, clusters));
const curtains = mul(smoothstep(0.22, 0.79, clusters), mix(0.23, 0.92, smoothstep(0.22, 0.77, threads)));
const fineRuns = mul(0.44, smoothstep(0.52, 0.85, hairlines));
const speckle = valueNoise(mul(plane, 67), seed("runoff-residue"));
const residue = mix(0.49, 1.06, smoothstep(0.17, 0.78, mix(speckle, mottling, 0.44)));

const plumeCenter = add(mul(width, leakX), mul(2, drift));
const plumeWidth = mul(leakWidth, mix(0.92, 0.47, smoothstep(0, reach, down)));
const radial = div(abs(sub(across, plumeCenter)), plumeWidth);
// A wall box has two short end caps. Keep the localized plume on the long faces.
const longFace = select(flatSwatch, 1, smoothstep(0.40, 0.80, div(width, max(0.01, max(spanX, spanY)))));
const confinement = select(pointLeak, mul(longFace, sub(1, smoothstep(0.12, 1.35, radial))), 1);
const core = select(pointLeak, mul(0.51, sub(1, smoothstep(0, 0.48, radial))), 0);
const flow = mul(belowSource, mul(confinement, tail));
const stain = clamp(mul(residue, add(mul(mul(belowSource, confinement), lip),
  mul(flow, add(core, add(curtains, fineRuns))))), 0, 1);
const damp = clamp(mul(flow, add(core, mul(curtains, 0.8))), 0, 1);
const wetFilm = mul(wetness, smoothstep(0.08, 0.85, damp));
const mineralThreads = smoothstep(0.56, 0.84,
  valueNoise(vec2(mul(runX, 57), mul(down, 0.92)), seed("runoff-minerals")));
const crust = mul(minerals, mul(mineralThreads, mul(residue, mul(flow, sub(1, stain)))));
const stainedColor = mix(dryColor, mul(dirt, mix(0.7, 1.17, residue)), mul(darkness, stain));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Weathered runoff concrete",
  base: {
    baseColor: mix(stainedColor, deposit, crust),
    roughness: mix(mix(0.91, 0.35, wetFilm), 0.93, crust),
    height: add(poreRecess(pores, 0.00085, 0.016, footprint),
      add(mul(sub(grit, 0.5), 0.00018), mul(crust, 0.00038))),
    metalness: 0,
  },
});
