// Cast concrete. Pigment and polish are independent inputs in world meters.
import {
  abs, add, adjustNormal, chippedShoulder, clamp, cos, creaseDistance, creaseNormal, defineMaterial, div, dot, ge, max, min, mix, modulateDiffuse, mul, normalize, normal, footprint,
  boundsMax, boundsMin, param, edgeGlint, seed, select, smoothstep, sub, valueNoise, vec2, vec3, world,
} from "@superspec/material/v1";
import { fracture, fractal } from "@standard/modules/noise.material";
import type { Scalar, Vec2, Vec3 } from "@superspec/material/v1";
import { screenEdgeWidth } from "@standard/modules/screen-edge-width.material";
import { facePoreRecess } from "@standard/modules/pores.material";
import { tiledConcretePigment } from "@standard/modules/pigment-tiling.material";

export const meta = {"label":"Cast concrete","starter":true,"version":1};

const gray = param.vec3({ default: vec3(0.36, 0.37, 0.37), range: [0, 1], label: "Base concrete gray (linear RGB)" });
const cool = param.vec3({ default: vec3(0.345, 0.374, 0.381), range: [0, 1], label: "Cool tint (linear RGB)" });
const warm = param.vec3({ default: vec3(0.44, 0.37, 0.29), range: [0, 1], label: "Warm tint (linear RGB)" });
const hueStrength = param.scalar({ default: 0.07, range: [0, 1], label: "Hue variation strength" });
const toneStrength = param.scalar({ default: 0.065, range: [0, 0.5], label: "Brightness variation strength" });
const patternScale = param.scalar({ default: 2.7, range: [0.5, 12], unit: "m", label: "Pattern width" });

const coverage = param.scalar({ default: 0.62, range: [0, 1], label: "Shiny area threshold" });
const polishScale = param.scalar({ default: 0.64, range: [0.12, 4], unit: "m", label: "Shiny patch size" });
const polishFeather = param.scalar({ default: 0.18, range: [0.02, 0.5], label: "Shiny patch edge softness" });
const maximumShine = param.scalar({ default: 0.23, range: [0, 1], label: "Maximum shine" });

const airPoresEnabled = param.bool({ default: true, label: "Enable air pore layer" });
const poreSize = param.scalar({ default: 0.0055, range: [0.0015, 0.02], unit: "m", label: "Air pore pattern size" });
const poreDensity = param.scalar({ default: 0.18, range: [0, 1], label: "Air pore density" });
const poreDepth = param.scalar({ default: 0.00025, range: [0, 0.001], unit: "m", label: "Air pore depth" });

const facing = abs(normal);
const horizontal = ge(facing.z, max(facing.x, facing.y));
const acrossY = ge(facing.y, facing.x);
const onPlane = (point: Vec3): Vec2 => select(horizontal, vec2(point.x, point.y),
  select(acrossY, vec2(point.x, point.z), vec2(point.y, point.z)));
const plane = onPlane(world);

const pigmentSignal = (at: Vec2): Scalar => tiledConcretePigment(at, patternScale);

const edgeWidth = param.scalar({ default: 0.05, range: [0.005, 0.095], unit: "m", label: "Edge finish width" });
const adjustment = param.scalar({ default: 0.85, range: [0, 1], label: "Distance adjustment strength" });
const alignmentAngle = param.scalar({ default: 180, range: [1, 180], unit: "deg", label: "Reflection alignment threshold" });
const edgeBend = param.scalar({ default: 0.8, range: [0, 1], label: "Edge normal adjustment" });
const sheenWidthVariation = param.scalar({ default: 0.32, range: [0, 0.65], label: "Specular width variation" });
const edgeShine = param.scalar({ default: 0.66, range: [0, 1], label: "Edge specular boost" });
const diffuseThreshold = param.scalar({ default: 0.43, range: [0, 1], label: "Edge diffuse heat threshold" });
const diffuseAmount = param.scalar({ default: 0.10, range: [0, 1], label: "Edge diffuse brightening amount" });
const diffuseTint = param.vec3({ default: vec3(0.83, 0.79, 0.74), range: [0, 1], label: "Edge diffuse highlight tint (linear RGB)" });
const rimDiffuseLift = param.scalar({ default: 0.19, range: [0, 1], label: "All edges diffuse lift" });
const shadedEdgeLift = param.scalar({ default: 0.77, range: [0, 3], label: "Shaded edge diffuse lift" });
const sampleCamera = param.vec3({ default: vec3(4.5, -6.1, 4.7), range: [-1000, 1000], unit: "m", label: "Preview camera position" });
const referenceSun = param.vec3({ default: vec3(-0.48210161278656655, -0.2851868695357156, 0.8283999543656497),
  range: [-1, 1], label: "Reference sun direction" });
const inspectEdges = param.bool({ default: false, label: "Inspect chips and sheen" });

const chipSeverity = param.scalar({ default: 0.45, range: [0, 1], label: "Chip severity" });
const wearWidth = param.scalar({ default: 0.036, range: [0.004, 0.08], unit: "m", label: "Edge wear width" });
const chipSize = param.scalar({ default: 0.026, range: [0.008, 0.12], unit: "m", label: "Chip size" });
const chipSizeVariation = param.scalar({ default: 0.8, range: [0, 1], label: "Chip size variation" });
const chipCoverage = param.scalar({ default: 0.24, range: [0, 1], label: "Chip coverage" });

const edgeDistance = creaseDistance("convex", 35, 0.24);
const contactDistance = creaseDistance("contact", 0, 0.24);
// A convex edge hidden at a wall-to-slab joint is not an exposed arris.
const exposed = smoothstep(0.001, 0.006, abs(sub(edgeDistance, contactDistance)));
const chipPlane = vec2(add(world.x, mul(world.y, 0.61)), add(world.z, mul(world.y, 0.79)));
const largeSites = mul(chipSizeVariation, smoothstep(0.66, 0.82,
  valueNoise(mul(chipPlane, 4.6), seed("concrete-edge-chip-size-sites"))));
const smallSpan = mul(chipSize, mix(1, 0.62, chipSizeVariation));
const largeSpan = mul(chipSize, 1.45);
const smallChips = fracture(div(chipPlane, smallSpan), 0.42, seed("concrete-edge-chip-sites"));
const largeChips = fracture(div(chipPlane, largeSpan), 0.42, seed("concrete-edge-large-chip-sites"));
const chipField = mix(smallChips, largeChips, largeSites);
const grit = mix(valueNoise(mul(chipPlane, 95), seed("concrete-edge-chip-grit")),
  0.5, mix(0.54, 1, smoothstep(0.001, 0.004, footprint)));
const chipWidth = min(wearWidth, mul(mul(chipSize, mix(0.52, 1.12, largeSites)), mix(0.65, 1.25, chipField)));
const chip = chippedShoulder({distance:edgeDistance, width:chipWidth, amount:chipCoverage, field:chipField, grit, depth:mix(0.0032, 0.005, largeSites)});
const relief = mul(mul(chip.height, chipSeverity), exposed);
// Feather only the shallow rim so a chip still blocks the finish at its core.
const chipFeather = mix(0.00014, 0.00030, smoothstep(0.001, 0.006, footprint));
const chipped = smoothstep(0, chipFeather, sub(0, relief));
const airPoreHeight = mul(sub(1, chipped), facePoreRecess(plane, onPlane(boundsMin),
  onPlane(sub(boundsMax, boundsMin)), poreSize, poreDensity, poreDepth, footprint));

const bisector = creaseNormal("convex", 35, 0.24);
// Calibrate the projected brush width at the original 22 mm reference,
// then scale both the physical band and its screen-space target together.
const referenceWidth = 0.022;
const distanceWidth = screenEdgeWidth(referenceWidth, adjustment, footprint);
const scaledWidth = mul(distanceWidth, div(edgeWidth, referenceWidth));
// World-space samples meet on both faces of a crease and stay fixed as the camera moves.
const broadWidth = valueNoise(mul(world, 3.3), seed("concrete-edge-sheen-width-runs"));
const fineWidth = valueNoise(mul(world, 12), seed("concrete-edge-sheen-width-breakup"));
const widthNoise = smoothstep(0.18, 0.82, mix(broadWidth, fineWidth, 0.29));
const widthMultiplier = add(1, mul(sheenWidthVariation, sub(mul(2, widthNoise), 1)));
const finishWidth = min(0.24, mul(scaledWidth, widthMultiplier));
const finishFeather = max(mul(0.42, finishWidth), mul(0.55, footprint));
const edgeBand = sub(1, smoothstep(max(0, sub(finishWidth, finishFeather)), finishWidth, edgeDistance));
const toCamera = normalize(sub(sampleCamera, world));
// Bake the directional finish against the authored rig. The live glint still
// follows the renderer's current directional light and shadow.
const finishSun = normalize(referenceSun);
const halfDirection = normalize(add(toCamera, finishSun));
const radians = mul(alignmentAngle, 0.0174532925199433);
const cosine = dot(bisector, halfDirection);
const aligned = smoothstep(cos(radians), cos(mul(radians, 0.72)), cosine);
// A full angle admits every convex edge. Smaller angles restore the alignment gate.
const eligible = select(ge(alignmentAngle, 179.99), 1, aligned);
const candidate = mul(mul(edgeBand, eligible), exposed);
const intactEdge = mul(candidate, sub(1, chipped));
// Both faces use the same normal and the same pigment projection at the ridge.
const joinWidth = clamp(mul(finishWidth, 0.46), 0.004, 0.010);
const ridge = sub(1, smoothstep(mul(joinWidth, 0.20), joinWidth, edgeDistance));
const join = mul(mul(ridge, eligible), exposed);
const bend = mix(edgeBend, 1, mul(ridge, smoothstep(0, 0.65, edgeBend)));
const rounded = adjustNormal(normal, bisector, mul(intactEdge, bend));
const ridgeFacing = abs(bisector);
const ridgeHorizontal = ge(ridgeFacing.z, max(ridgeFacing.x, ridgeFacing.y));
const ridgeAcrossY = ge(ridgeFacing.y, ridgeFacing.x);
const ridgePlane = select(ridgeHorizontal, vec2(world.x, world.y),
  select(ridgeAcrossY, vec2(world.x, world.z), vec2(world.y, world.z)));
const signal = mix(pigmentSignal(plane), pigmentSignal(ridgePlane), join);
const variation = clamp(div(sub(signal, 0.22), 0.62), 0, 1);
const weights = vec3(0.2126, 0.7152, 0.0722);
const tint = mix(cool, warm, variation);
const chroma = sub(tint, vec3(dot(tint, weights)));
const brightness = add(1, mul(toneStrength, sub(mul(variation, 2), 1)));
const concreteColor = mul(add(gray, mul(chroma, hueStrength)), brightness);

const polishKey = seed("concrete-polish-fractal");
const polishPattern = mix(fractal(div(plane, polishScale), polishKey), fractal(div(ridgePlane, polishScale), polishKey), join);
const polishField = smoothstep(0.18, 0.82, polishPattern);
const threshold = sub(1, mul(add(1, polishFeather), coverage));
const polishMask = smoothstep(0, polishFeather, sub(polishField, threshold));

// Give every eligible edge a baseline boost and let better alignment add to it.
// edgeGlint applies this only to the main directional light, with its shadow.
const alignmentWeight = mix(0.60, 1, smoothstep(-0.30, 0.98, cosine));
const specularWeight = mul(edgeShine, mul(intactEdge, alignmentWeight));
// Give the light-facing edge's shaded vertical flank a diffuse lift. Carry
// the lift across the crest over the join so it does not split at the edge.
const awayFromSun = (side: Vec3): Scalar => mul(
  sub(1, smoothstep(0.20, 0.75, abs(side.z))),
  smoothstep(0.02, 0.24, sub(0, dot(side, finishSun))));
const adjacent = sub(mul(bisector, mul(2, dot(bisector, normal))), normal);
const shadedSide = max(awayFromSun(normal), mul(ridge, awayFromSun(adjacent)));
const rimGain = add(rimDiffuseLift, mul(shadedEdgeLift, shadedSide));
const diffuseMask = smoothstep(diffuseThreshold, add(diffuseThreshold, 0.12), specularWeight);
const diffuseColor = mix(concreteColor, max(concreteColor, diffuseTint), mul(diffuseAmount, diffuseMask));
const polishRoughness = mix(0.88, 0.04, mul(maximumShine, polishMask));
const heatColor = mix(vec3(0.68, 0.055, 0.018), vec3(1, 0.75, 0.025),
  smoothstep(0.25, 0.78, specularWeight));
const diagnostics = add(vec3(0.007, 0.009, 0.014), add(mul(heatColor, specularWeight),
  mul(vec3(0.035, 0.34, 0.9), mul(candidate, chipped))));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Cast concrete",
  base: {
    baseColor: select(inspectEdges, vec3(0), clamp(diffuseColor, 0, 1)),
    roughness: select(inspectEdges, 1, mix(polishRoughness, 0.88, chipped)),
    height: add(relief, select(airPoresEnabled, airPoreHeight, 0)),
    normalOffset: sub(rounded, normal),
    emissive: select(inspectEdges, diagnostics, vec3(0)),
    metalness: 0,
  },
  live: [modulateDiffuse({
    factor: add(1, rimGain),
    mask: select(inspectEdges, 0, intactEdge),
  }), edgeGlint({
    specular: 0.95,
    pull: 0,
    diffuse: 0,
    mask: select(inspectEdges, 0, specularWeight),
  })],
});
