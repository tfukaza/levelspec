import {
  abs, add, defineLayer, div, ge, max, mix, mul, normal, param, seed, select,
  smoothstep, sub, valueNoise, vec2, vec3, world,
} from "@superspec/material/v1";
import { domainWarp, fractal } from "@standard/modules/noise.material";

const amount = param.scalar({ default: 0.92, range: [0, 1], label: "Maximum deposit opacity" });
const opacityVariation = param.scalar({ default: 0.82, range: [0, 1], label: "Opacity variation" });
const patchSize = param.scalar({ default: 0.57, range: [0.06, 5], unit: "m", label: "Patch scale" });
const gateSize = param.scalar({ default: 1.25, range: [0.15, 12], unit: "m", label: "Distribution scale" });
const threshold = param.scalar({ default: 0.70, range: [0.3, 0.94], label: "Rarity threshold" });
const feather = param.scalar({ default: 0.042, range: [0.01, 0.24], label: "Patch softness" });
const pigmentSize = param.scalar({ default: 0.22, range: [0.02, 2], unit: "m", label: "Pigment scale" });
const pigmentContrast = param.scalar({ default: 0.86, range: [0, 1], label: "Pigment contrast" });
const purpleBrown = param.vec3({ default: vec3(0.078, 0.038, 0.057), range: [0, 1], label: "Purple brown (linear RGB)" });
const darkOrange = param.vec3({ default: vec3(0.205, 0.066, 0.021), range: [0, 1], label: "Dark orange (linear RGB)" });

const facing = abs(normal);
const fromTop = ge(facing.z, max(facing.x, facing.y));
const front = ge(facing.y, facing.x);
const projection = select(fromTop, vec2(world.x, world.y),
  select(front, vec2(world.x, world.z), vec2(world.y, world.z)));
// Offset parallel planes so a ledge and the slab under it have different deposits.
const perpendicular = select(fromTop, world.z, select(front, world.y, world.x));
const plane = add(projection, mul(vec2(0.38, 0.67), perpendicular));
const patch = div(plane, patchSize);
const warped = add(patch, mul(domainWarp(patch, seed("grime-outline")), 0.48));
const body = fractal(warped, seed("grime-shape"));
const gate = valueNoise(div(plane, gateSize), seed("grime-placement"));
const flecks = sub(valueNoise(mul(patch, 16), seed("grime-flecks")), 0.5);
const pinholes = sub(valueNoise(mul(patch, 43), seed("grime-pinholes")), 0.5);
const edgeBreakup = add(mul(flecks, 0.11), mul(pinholes, 0.061));
const deposit = add(mix(body, gate, 0.28), edgeBreakup);
const extent = smoothstep(threshold, add(threshold, feather), deposit);

// Thin and dense deposits share the same outline and pigment. Only the
// coverage changes, so the finish below shows through the thinner areas.
const opacityNoise = mix(
  fractal(mul(patch, 2.8), seed("grime-opacity")),
  valueNoise(mul(patch, 11), seed("grime-opacity-mottle")),
  0.26,
);
const opacityField = smoothstep(0.28, 0.84, opacityNoise);
const localOpacity = mix(1, opacityField, opacityVariation);
export const grimeCoverage = mul(mul(amount, extent), localOpacity);

const pigment = div(plane, pigmentSize);
const broadColor = fractal(pigment, seed("grime-pigment"));
const smallColor = valueNoise(mul(pigment, 3.4), seed("grime-pigment-flecks"));
const fineColor = valueNoise(mul(pigment, 13.5), seed("grime-pigment-residue"));
const band = smoothstep(0.25, 0.75, mix(mix(broadColor, smallColor, 0.30), fineColor, 0.12));
export const grimeColor = mix(purpleBrown, darkOrange, mix(0.5, band, pigmentContrast));

export default defineLayer({
  name: "Patch grime",
  coverage: grimeCoverage,
  baseColor: grimeColor,
});
