import {
  add, clamp, defineMaterial, div, edgeGlint, filterEnvironment, floor, fract, grazingFalloff, hash, max, mix,
  mul, param, pigmentLod, seed, smoothstep, specularBands, sub, surface, valueNoise, vec2, vec3, virtualSky, type Vec3,
} from "@superspec/material/v1";
import { joint } from "./facade-fields.material";

export const meta = {"label":"Tokyo office · Painterly curtain wall","version":1,"starter":true,"tags":["tokyo-office","painted","glass","facade"]};

const tint = param.vec3({ default: vec3(0.10, 0.22, 0.25), range: [0, 1], label: "Shadowed glass tint (linear RGB)" });
const reflectionTint = param.vec3({ default: vec3(0.43, 0.59, 0.64), range: [0, 1], label: "Painted sky tint (linear RGB)" });
const bayWidth = param.scalar({ default: 1.45, range: [0.25, 40], unit: "m", label: "Glazing bay width" });
const floorHeight = param.scalar({ default: 3.4, range: [0.25, 25], unit: "m", label: "Glazing course height" });
const mullionWidth = param.scalar({ default: 0.085, range: [0, 1], unit: "m", label: "Mullion width" });
const transomWidth = param.scalar({ default: 0.15, range: [0, 2], unit: "m", label: "Transom width" });
const phase = param.vec2({ default: vec2(0), range: [-200, 200], unit: "m", label: "Horizontal and vertical grid offset" });
const roughness = param.scalar({ default: 0.42, range: [0.16, 0.9], label: "Glass roughness" });
const contrast = param.scalar({ default: 0.45, range: [0, 1], label: "Painted reflection variation" });
const skyReflection = param.scalar({ default: 0.26, range: [0, 1], label: "Painted sky reflection" });
const reflectionCoating = param.scalar({ default: 0.78, range: [0, 1], label: "Reflective dielectric coating" });
const skyPaint = param.scalar({ default: 0.88, range: [0, 1], label: "Painted panorama blend" });
const reflectionSpread = param.scalar({ default: 0.081, range: [0, 0.28], unit: "rad", label: "Reflection Kuwahara spread" });
const reflectionBands = param.scalar({ default: 0.74, range: [0, 1], label: "Reflection color bands" });
const waviness = param.scalar({ default: 0.003, range: [0, 0.018], unit: "m", label: "Broad glass waviness" });
const roomDetail = param.scalar({ default: 0, range: [0, 1], label: "Distant occupied-room variation" });
const visionTransmission = param.scalar({ default: 0, range: [0, 0.55], label: "Upper-floor view through vision glass" });

const at = add(surface, phase);
const cell = floor(div(at, vec2(bayWidth, floorHeight)));
const pane = hash(cell, seed("pane tone"));
const skyline = valueNoise(mul(at, vec2(0.07, 0.075)), seed("broad skyline wash"));
const reflection = valueNoise(mul(at, vec2(0.43, 0.14)), seed("vertical reflections"));
const wash = sub(mix(skyline, reflection, 0.22), 0.5);
const paneTone = add(0.17, mul(contrast, mul(sub(pane, 0.5), 0.055)));
const paneGlass = mix(tint, reflectionTint, paneTone);
const paintedGlass = mix(tint, reflectionTint, add(paneTone, mul(contrast, mul(wash, 0.085))));
const rails = max(joint(at.x, bayWidth, mullionWidth), joint(at.y, floorHeight, transomWidth));
const railTint = mix(mul(tint, vec3(0.48, 0.52, 0.57)), reflectionTint, 0.12);
// The bright shoulder belongs to the frame's glazing-side lip, one side of each joint.
const verticalLip = joint(sub(at.x, mul(mullionWidth, 0.59)), bayWidth, mul(mullionWidth, 0.38));
const horizontalLip = joint(sub(at.y, mul(transomWidth, 0.57)), floorHeight, mul(transomWidth, 0.30));
const glazingLip = mul(max(mul(verticalLip, 0.52), horizontalLip), mix(0.72, 0.89, pane));

// Paired bays share a suite state, with only small differences in the shade drop.
const suite = floor(div(cell, vec2(2, 1)));
const occupied = hash(suite, seed("office suite state"));
const paneHeight = fract(div(at.y, floorHeight));
const shadeEdge = mix(0.42, 0.74, mix(occupied, pane, 0.18));
const drawnShade = mul(smoothstep(0.64, 0.82, occupied), smoothstep(shadeEdge, add(shadeEdge, 0.07), paneHeight));
const ceilingWash = mul(smoothstep(0.55, 0.86, paneHeight), sub(1, drawnShade));
const workRoom = mul(smoothstep(0.22, 0.41, occupied), sub(1, smoothstep(0.54, 0.71, occupied)));
const shadeStrength = mul(mul(roomDetail, drawnShade), 0.19);
const roomWash = mul(vec3(0.058, 0.043, 0.023), mul(roomDetail, mul(workRoom, add(0.22, mul(ceilingWash, 0.78)))));
const finishColor = (glass: Vec3): Vec3 => clamp(mix(mix(add(mix(glass, vec3(0.23, 0.244, 0.227), shadeStrength), roomWash),
  railTint, rails), reflectionTint, mul(glazingLip, 0.22)), 0, 1);
const broadPigment = finishColor(paneGlass);
const visibleRoom = mul(mix(0.74, 1, workRoom), sub(1, mul(drawnShade, 0.38)));
const opacity = sub(1, mul(visionTransmission, mul(visibleRoom, sub(1, rails))));

// Shallow broad distortion bends the reflected sky across large coated panes.
// The frame stays straight where the glass meets a mullion or transom.
const sheet = valueNoise(mul(at, vec2(0.53, 0.19)), seed("large glass sheet waviness"));
const glassRelief = mul(sub(sheet, 0.5), waviness);
const glassRoughness = mul(roughness, 0.34);

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo painterly office glazing",
  delivery: "linked",
  normalMapScale: 0.125,
  base: {
    baseColor: finishColor(paintedGlass),
    roughness: mix(mix(glassRoughness, 0.62, rails), 0.28, glazingLip),
    metalness: mix(0, 0.44, rails),
    height: mix(glassRelief, 0.00018, rails),
    opacity,
  },
  live: [
    edgeGlint({ mask: glazingLip, specular: 1.85, pull: 0.12, diffuse: 0, directDiffuse: 0.055, bounce: 0.78 }),
    grazingFalloff({ from: 0.78, to: 0.22, mask: sub(1, rails) }),
    filterEnvironment({ roughness: glassRoughness, spread: reflectionSpread }),
    virtualSky({ intensity: mul(skyReflection, 3.2), verticals: 0.25, painted: skyPaint,
      coating: mul(reflectionCoating, sub(1, rails)), red: 0.99, green: 1.02, blue: 1.06 }),
    specularBands({ amount: reflectionBands }),
    pigmentLod({ red: broadPigment.x, green: broadPigment.y, blue: broadPigment.z,
      transition: 0.034, middleSize: 3.4, farSize: 11, middleContrast: 0.025, farContrast: 0.036, edgeStrength: 0 }),
  ],
});
