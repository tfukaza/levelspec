import {
  add, boundsMax, creaseDistance, creaseNormal, defineMaterial, div, dot, featureDistance,
  floor, footprint, ge, max, min, mix, mul, normal, object, param, seed, select,
  smoothstep, sub, valueNoise, vec2, vec3, abs,
} from "@superspec/material/v1";
import { cellRandom, fracture, modulo } from "@standard/modules/noise.material";

const exportScreenArris = param.bool({ default: false, label: "Export screen-space arris data" });

const at = select(ge(boundsMax.x, boundsMax.y), vec2(object.x, object.y), vec2(object.y, object.x));
const grit = valueNoise(mul(at, 46), seed("arcade-form-grit"));
const resolved = sub(1, smoothstep(0.003, 0.021, footprint));

// Leave the concrete between joints neutral. Short staggered runs retain traces
// of the casting seams without coloring every successive board.
const course = add(at.y, 0.28);
const row = floor(div(course, 1.14));
const station = add(at.x, mul(row, 0.83));
const run = floor(div(station, 2.15));
const casting = cellRandom(vec2(run, row), seed("arcade-casting-joints"));
const along = sub(modulo(station, 2.15), mix(0.72, 1.36, casting.x));
const across = sub(modulo(course, 1.14), mix(0.48, 0.66, casting.y));
const jointWidth = mix(0.003, 0.007, grit);
const inRun = sub(1, smoothstep(mix(0.17, 0.61, casting.z), mix(0.28, 0.74, casting.z), abs(along)));
const trace = mul(inRun, sub(1, smoothstep(0.001, add(jointWidth, footprint), abs(across))));
const returnTrace = mul(sub(1, smoothstep(0.13, 0.31, abs(sub(across, 0.18)))),
  sub(1, smoothstep(0.001, add(jointWidth, footprint), abs(sub(along, mix(0.08, 0.26, casting.z))))));
const seam = mul(max(trace, mul(returnTrace, 0.64)), mix(0.48, 1, casting.z));

// Patch edges start at real slab corners or actual ceiling hanger plates.
const rim = creaseDistance("convex", 33, 0.26);
const hanger = featureDistance("hanger", 0.19);
const localPatch = fracture(mul(at, 10.1), 0.82, seed("arcade-soffit-patches"));
const atRim = sub(1, smoothstep(0.025, add(0.115, mul(localPatch, 0.095)), rim));
const atHanger = sub(1, smoothstep(0.038, add(0.092, mul(localPatch, 0.075)), hanger));
const damp = mul(max(atRim, mul(atHanger, 0.66)), smoothstep(0.50, 0.78, localPatch));
const depositGrain = valueNoise(mul(at, 70), seed("arcade-soffit-minerals"));
const deposits = mul(damp, smoothstep(0.53, 0.76, add(mul(depositGrain, 0.35), mul(localPatch, 0.65))));
const lip = max(sub(1, smoothstep(0.006, add(0.042, footprint), rim)),
  mul(0.78, sub(1, smoothstep(0.04, add(0.067, footprint), hanger))));
const spallField = fracture(mul(at, 29), 0.91, seed("arcade-soffit-spalls"));
const spall = mul(lip, smoothstep(0.53, 0.76, add(mul(spallField, 0.72), mul(localPatch, 0.28))));
const edgeRun = valueNoise(mul(at, 2.8), seed("arcade-arris-width"));
const arrisWidth = mix(0.005, 0.021, edgeRun);
const intact = mul(smoothstep(0.28, 0.74, edgeRun), sub(1, max(spall, mul(damp, 0.85))));
const arris = mul(sub(1, smoothstep(0, add(arrisWidth, footprint), rim)), intact);
const creaseMiddle = creaseNormal("convex", 33, 0.05);
const creaseAdjacent = sub(mul(creaseMiddle, mul(2, dot(creaseMiddle, normal))), normal);
const body = mul(vec3(0.477, 0.464, 0.443), sub(add(1, mul(sub(grit, 0.5), 0.014)),
  add(mul(seam, 0.052), mul(damp, 0.15))));
const surfaceRoughness = add(mul(seam, 0.072), mul(max(deposits, spall), 0.116));
const matteRoughness = add(0.86, surfaceRoughness);

export default defineMaterial({
  name: "Kowloon arcade board-formed soffit",
  base: {
    baseColor: mix(mix(body, vec3(0.54, 0.528, 0.494), mul(deposits, 0.58)),
      vec3(0.327, 0.322, 0.309), mul(spall, 0.62)),
    roughness: add(0.86, sub(surfaceRoughness, select(exportScreenArris, 0, mul(arris, 0.12)))),
    emissive: select(exportScreenArris,
      vec3(min(1, div(rim, mul(2, arrisWidth))), 0, div(mul(0.12, intact), matteRoughness)), vec3(0)),
    metalness: 0,
    height: sub(mul(sub(grit, 0.5), mul(0.00028, resolved)),
      add(mul(seam, 0.00055), mul(spall, 0.00145))),
    normalOffset: mul(creaseAdjacent, mul(arris, 0.075)),
  },
});
