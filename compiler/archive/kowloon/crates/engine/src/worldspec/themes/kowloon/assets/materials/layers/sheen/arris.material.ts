import {
  defineLayer, param, add, sub, mul, min, max, mix, smoothstep, vec2,
  valueNoise, seed, object, footprint, creaseDistance, featureDistance,
} from "@superspec/material/v1";

const width = param.scalar({ default: 0.023, range: [0.006, 0.05], unit: "m", label: "Burnished edge width" });
const faceRoughness = param.scalar({ default: 0.71, range: [0.55, 0.9], label: "Polished face roughness" });
const edgeRoughness = param.scalar({ default: 0.43, range: [0.3, 0.65], label: "Burnished edge roughness" });

// Trowel marks vary gloss on the scale of a hand, with finer aggregate
// breaking up the transition. A continuous projection follows curved walls.
const at = vec2(add(object.x, mul(object.z, 0.37)), add(object.y, mul(object.z, 0.81)));
const pasteWarp = vec2(valueNoise(mul(at, 1.8), seed("paste-u")), valueNoise(mul(at, 1.8), seed("paste-v")));
const p = add(at, mul(sub(pasteWarp, 0.5), 0.38));
const trowel = add(add(mul(valueNoise(mul(p, 2.3), seed("trowel")), 0.54),
  mul(valueNoise(mul(p, 8.7), seed("paste")), 0.31)), mul(valueNoise(mul(p, 32), seed("grain")), 0.15));
const sheen = smoothstep(0.25, 0.78, trowel);
const reach = add(width, footprint);
const convex = creaseDistance("convex", 28, reach);
const join = min(min(creaseDistance("concave", 28, reach), creaseDistance("contact", 28, reach)),
  featureDistance("joint", reach));
const arris = mul(
  mul(sub(1, smoothstep(mul(width, 0.22), reach, convex)), smoothstep(0.002, 0.016, join)),
  mix(0.56, 0.96, sheen),
);

export default defineLayer({
  name: "Kowloon arris sheen",
  coverage: max(mul(0.35, sheen), arris),
  roughness: mix(faceRoughness, edgeRoughness, arris),
});
