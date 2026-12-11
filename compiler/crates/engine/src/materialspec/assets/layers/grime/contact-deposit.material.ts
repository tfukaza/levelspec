import {
  add, defineLayer, featureDistance, max, mix, mul, param, seed, smoothstep, sub,
  valueNoise, vec2, vec3,
} from "@superspec/material/v1";
import { domainWarp, fractal } from "@standard/modules/noise.material";
import { brushSpace, resolvedGrain } from "@standard/modules/painterly-grime-fields.material";

const amount = param.scalar({ default: 0.55, range: [0, 1], label: "Deposit opacity" });
const near = param.scalar({ default: 0.015, range: [0, 1], unit: "m", label: "Contact band" });
const far = param.scalar({ default: 0.25, range: [0.03, 2], unit: "m", label: "Deposit reach" });
const patchScale = param.scalar({ default: 0.32, range: [0.08, 2], unit: "m", label: "Patch scale" });
const color = param.vec3({ default: vec3(0.08, 0.073, 0.061), range: [0, 1], label: "Deposit color" });
const roughness = param.scalar({ default: 0.88, range: [0, 1], label: "Deposit roughness" });

// A fixed contact gives the deposit its origin. Broad clusters alter its
// reach along the contact, and smaller marks break the exposed perimeter.
const patch = brushSpace(patchScale, 0);
const warped = add(patch, mul(domainWarp(patch, seed("contact-outline")), 0.36));
const clusters = smoothstep(0.25, 0.72, fractal(warped, seed("contact-clusters")));
const limit = max(far, add(near, 0.001));
const reach = mix(mix(near, limit, 0.36), limit, clusters);
const band = sub(1, smoothstep(near, reach, featureDistance("contact", 2)));
const grains = mix(0.5, valueNoise(mul(warped, vec2(8, 11)), seed("contact-grain")),
  resolvedGrain(patchScale, 11));
const residue = mix(0.52, 1, smoothstep(0.22, 0.8, mix(clusters, grains, 0.27)));

export default defineLayer({
  name: "Weathered contact deposit",
  coverage: mul(mul(amount, band), residue),
  baseColor: color,
  roughness,
});
