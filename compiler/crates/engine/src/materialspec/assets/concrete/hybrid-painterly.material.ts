import {
  type Scalar, type ScalarInput, type Vec2, abs, add, clamp, defineMaterial, div, floor, footprint, fract, hash,
  length, max, mix, mul, param, sampleColor, seed, smoothstep, sub, surface, valueNoise, vec2, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Hybrid painterly cast concrete","version":1,"starter":true,"tags":["concrete","cast","painterly","linked"]};

const weather = param.scalar({ default: 0.55, range: [0, 1], label: "Weathering" });
const tint = param.vec3({ default: vec3(0.28077, 0.28562, 0.29581), range: [0, 1], label: "Tint" });
const roughness = param.scalar({ default: 0.74, range: [0.3, 0.94], label: "Roughness" });
const originalDiffuse = sampleColor("@standard/textures/concrete-painterly-4m.png", add(div(surface, 4), vec2(0.37, 0.53)));
const diffuseTint = mul(tint, div(originalDiffuse, vec3(0.20978440, 0.22630698, 0.24002625)));
const turned = vec2(add(mul(surface.x, 0.866), mul(surface.y, 0.5)), sub(mul(surface.y, 0.866), mul(surface.x, 0.5)));
const fieldAt = (at: Vec2, size: ScalarInput, key: ScalarInput): Scalar => valueNoise(div(at, size), key);
const field = (size: ScalarInput, key: ScalarInput): Scalar => fieldAt(surface, size, key);
const coverage = (size: ScalarInput): Scalar => sub(1, smoothstep(0.22, 0.72, div(footprint, size)));
const grain = (at: Vec2, size: ScalarInput, key: ScalarInput): Scalar =>
  mul(coverage(size), sub(fieldAt(at, size, key), 0.5));

// Put each pit inside its own cell, with independent spacing, radius and depth.
// The spot's radius and centre range keep the whole mark clear of cell edges.
const pitCentre = (cell: Vec2, key: ScalarInput): Vec2 =>
  add(vec2(0.29), mul(0.42, vec2(hash(cell, add(key, 31)), hash(cell, add(key, 73)))));
const pitDistance = (offset: Vec2, aspect: ScalarInput): Scalar => length(vec2(mul(offset.x, aspect), offset.y));
const pitProfile = (distance: ScalarInput, radius: ScalarInput): Scalar =>
  sub(1, smoothstep(mul(radius, 0.36), radius, distance));
const pitAt = (chart: Vec2, cell: Vec2, limit: ScalarInput, key: ScalarInput): Scalar =>
  mul(smoothstep(limit, add(limit, 0.14), hash(cell, key)),
    pitProfile(pitDistance(sub(fract(chart), pitCentre(cell, key)), mix(0.9, 1.35, hash(cell, add(key, 151)))),
      mix(0.095, 0.246, hash(cell, add(key, 97)))));
const pits = (at: Vec2, size: ScalarInput, limit: ScalarInput, key: ScalarInput): Scalar =>
  mul(pitAt(div(at, size), floor(div(at, size)), limit, key), coverage(mul(size, 0.67)));

const mottle = sub(field(0.44, seed("pour")), 0.5);
const aggregate = add(mul(grain(surface, 0.011, seed("aggregate")), 0.62),
  add(mul(grain(turned, 0.0051, seed("small-aggregate")), 0.27), mul(grain(surface, 0.0023, seed("cement-grain")), 0.11)));
const pores = max(pits(turned, 0.0049, 0.64, seed("pinholes")),
  mul(0.35, pits(surface, 0.0031, 0.68, seed("fine-pinholes"))));
const cementSpecks = grain(turned, 0.0041, seed("cement-specks"));

// The broad wash supplies colour. Finer, rotated fields break up its edges and interior.
const pigment = add(mul(sub(field(0.24, seed("pigment")), 0.5), 0.63),
  add(mul(grain(turned, 0.061, seed("pigment-breakup")), 0.24), mul(grain(surface, 0.014, seed("pigment-edge")), 0.13)));
const washGrain = add(mul(grain(turned, 0.021, seed("wash-grain")), 0.45), mul(grain(surface, 0.007, seed("wash-fleck")), 0.37));
const wash = mul(smoothstep(-0.17, 0.14, pigment), add(0.61, washGrain));
const chipClusters = smoothstep(0.48, 0.74, fieldAt(turned, 0.057, seed("chip-clusters")));
const chips = mul(chipClusters, max(pits(turned, 0.0105, 0.73, seed("chips")),
  mul(0.50, pits(surface, 0.0057, 0.57, seed("fine-chips")))));

// Sparse fragments of fine fissures with their ends broken up by a larger field.
const fracture = add(fieldAt(turned, 0.031, seed("fissure")), mul(grain(surface, 0.006, seed("fissure-breakup")), 0.16));
const fissure = mul(mul(coverage(0.003), sub(1, smoothstep(0.005, 0.025, abs(sub(fracture, 0.52))))),
  smoothstep(0.66, 0.9, field(0.083, seed("fissure-coverage"))));
const streak = mul(smoothstep(0.56, 0.88, valueNoise(div(surface, vec2(0.013, 0.24)), seed("flow"))),
  smoothstep(0.43, 0.72, field(0.135, seed("flow-coverage"))));
const shade = sub(add(1, add(mul(mottle, 0.24), add(mul(aggregate, 0.28), mul(cementSpecks, 0.085)))), mul(pores, 0.18));
const weatherPigment = mul(weather, add(mul(wash, 0.34), mul(streak, 0.11)));
const base = mul(diffuseTint, sub(shade, add(mul(weather, mul(chips, 0.24)), mul(weather, mul(fissure, 0.17)))));
const aged = mul(base, mix(vec3(1), vec3(0.61, 0.76, 1.09), weatherPigment));

export default defineMaterial({
  name: "Stoa hybrid painterly concrete",
  delivery: "linked",
  base: {
    baseColor: clamp(aged, 0, 1),
    roughness: clamp(add(roughness, add(mul(aggregate, 0.11), add(mul(pores, 0.05), mul(weatherPigment, 0.14)))), 0, 1),
    metalness: 0,
    height: sub(sub(mul(aggregate, 0.00027), mul(pores, 0.00016)),
      mul(weather, mul(max(chips, mul(fissure, 0.40)), 0.00049))),
  },
});
