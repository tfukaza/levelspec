export const meta = {"label":"Klali K86 showroom display finish","version":1,"tags":["klali","showroom"]};

import {
  abs, add, defineMaterial, div, floor, fract, length, mix, mul, normal, object, param, seed, smoothstep, sub, uv,
  valueNoise, vec2, vec3,
} from "@superspec/material/v1";

const tint = param.vec3({ default: vec3(0.060, 0.062, 0.066), range: [0, 1], label: "Finish color" });
// The range reaches down to 0.06 for the scope glass (slot 18); every other slot stays above 0.24.
const roughness = param.scalar({ default: 0.6, range: [0.06, 0.85], label: "Roughness" });
const metalness = param.scalar({ default: 0, range: [0, 1], label: "Metalness" });
const relief = param.scalar({ default: 0.000035, range: [0, 0.00025], unit: "m", label: "Brush depth" });
const stipple = param.scalar({ default: 0, range: [0, 1], label: "Molded stipple" });
const edgePolish = param.scalar({ default: 0, range: [0, 1], label: "Edge polish" });
const glow = param.scalar({ default: 0, range: [0, 8], label: "Indicator glow" });
const dots = param.scalar({ default: 0, range: [0, 1], label: "Grip dots" });
const dotPitch = param.scalar({ default: 0.0022, range: [0.0012, 0.006], unit: "m", label: "Grip dot pitch" });

// Object-space pigment crosses UV chart boundaries and follows the prop when placed.
// Neutral greys keep a slight cool/warm drift so broad planes do not read as flat fills.
const wash = valueNoise(mul(object, 25), seed("pigment wash"));
const flecks = valueNoise(mul(object, 105), seed("pigment flecks"));
const variation = mix(wash, flecks, 0.24);
const cool = mul(tint, vec3(0.93, 0.97, 1.04));
const warm = mul(tint, vec3(1.06, 1.02, 0.97));

// The mesh aligns U with the long axis of each part. Lower frequency along U
// stretches the shallow strokes so curved highlights break into soft bands.
const strokes = valueNoise(mul(uv, vec2(8, 72)), seed("long brushstrokes"));
const breakup = valueNoise(mul(uv, vec2(17, 114)), seed("brush breakup"));
const brush = mix(strokes, breakup, 0.19);
const burnish = smoothstep(0.48, 0.86, mix(variation, brush, 0.28));

// Fine molded grain follows the polymer across its seams.
const grains = valueNoise(mul(object, 950), seed("molded stipple"));
const pebble = smoothstep(0.26, 0.79, grains);
const moldedHeight = mul(sub(pebble, 0.5), 0.000028);

// A staggered grid of raised molded dots for grip panels. UVs are metric
// (one unit spans 0.25 m), so the pitch stays physical across the panel.
const cells = mul(uv, div(0.25, dotPitch));
const stagger = fract(mul(floor(cells.y), 0.5));
const cell = sub(fract(add(cells, vec2(stagger, 0))), vec2(0.5, 0.5));
const pip = sub(1, smoothstep(0.2, 0.34, length(cell)));
const dotHeight = mul(pip, mul(dots, 0.00022));

// Satin wear collects on bevels, strongest toward the muzzle and the butt.
// The K-86 spans object X from -0.350 m (butt) to 0.918 m (muzzle).
const bevel = mul(smoothstep(0.12, 0.52, abs(normal.z)), smoothstep(0.26, 0.87, abs(normal.y)));
const ends = smoothstep(0.17, 0.62, abs(sub(object.x, 0.284)));
const patina = valueNoise(mul(uv, vec2(29, 163)), seed("satin wear"));
const polish = mul(mul(edgePolish, bevel), mul(mix(0.22, 1, ends), smoothstep(0.32, 0.79, patina)));

const pigment = mul(mix(cool, warm, variation), mix(0.985, 1.015, brush));
const moldTint = mix(1, mix(0.97, 1.03, pebble), stipple);
const sheen = mix(1, 1.2, polish);
const brushHeight = mul(sub(brush, 0.5), mul(relief, mix(0.26, 0.8, metalness)));
const color = mul(mul(mul(pigment, moldTint), sheen), mix(1, mix(0.92, 1.12, pip), dots));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "K-86 prop finish",
  base: {
    baseColor: color,
    roughness: add(
      sub(sub(roughness, mul(burnish, 0.04)), mul(polish, 0.10)),
      add(mul(sub(brush, 0.5), 0.035), mul(sub(pebble, 0.5), mul(stipple, 0.06))),
    ),
    metalness,
    height: add(add(brushHeight, mul(moldedHeight, stipple)), dotHeight),
    emissive: mul(tint, glow),
  },
});
