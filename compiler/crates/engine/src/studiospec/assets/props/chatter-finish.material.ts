import {
  abs, add, defineMaterial, mix, mul, normal, object, param, seed, smoothstep, sub, uv,
  valueNoise, vec2, vec3,
} from "@superspec/material/v1";

const tint = param.vec3({ default: vec3(0.275, 0.207, 0.130), range: [0, 1], label: "Finish color" });
const roughness = param.scalar({ default: 0.59, range: [0.24, 0.85], label: "Roughness" });
const metalness = param.scalar({ default: 0, range: [0, 1], label: "Metalness" });
const relief = param.scalar({ default: 0.000035, range: [0, 0.00025], unit: "m", label: "Brush depth" });
const stipple = param.scalar({ default: 0, range: [0, 1], label: "Molded stipple" });
const edgePolish = param.scalar({ default: 0, range: [0, 1], label: "Edge polish" });

// Object-space pigment crosses UV chart boundaries and follows the prop when placed.
const wash = valueNoise(mul(object, 25), seed("pigment wash"));
const flecks = valueNoise(mul(object, 105), seed("pigment flecks"));
const variation = mix(wash, flecks, 0.24);
const cool = mul(tint, vec3(0.89, 0.94, 1.02));
const warm = mul(tint, vec3(1.09, 1.04, 0.97));

// The mesh aligns U with the long axis of each surface. Lower frequency along U
// stretches the shallow strokes so they soften highlights into irregular bands.
const strokes = valueNoise(mul(uv, vec2(8, 72)), seed("long brushstrokes"));
const breakup = valueNoise(mul(uv, vec2(17, 114)), seed("brush breakup"));
const brush = mix(strokes, breakup, 0.19);
const burnish = smoothstep(0.48, 0.86, mix(variation, brush, 0.28));

// Tiny grains follow the molded part across its seams. Directional brush relief
// is still present beneath the grip insert's pebbled finish.
const grains = valueNoise(mul(object, 950), seed("molded stipple"));
const pebble = smoothstep(0.26, 0.79, grains);
const moldedHeight = mul(sub(pebble, 0.5), 0.000028);

// Darken wide steel faces and let irregular satin points collect along the
// bevels, strongest near the ends where the change of plane reads clearly.
const bevel = mul(smoothstep(0.12, 0.52, abs(normal.z)), smoothstep(0.26, 0.87, abs(normal.y)));
const ends = smoothstep(0.026, 0.095, abs(sub(object.x, 0.014)));
const patina = valueNoise(mul(uv, vec2(29, 163)), seed("satin steel wear"));
const polish = mul(mul(edgePolish, bevel), mul(mix(0.22, 1, ends), smoothstep(0.32, 0.79, patina)));

const pigment = mul(mix(cool, warm, variation), mix(0.985, 1.015, brush));
const moldTint = mix(1, mix(0.97, 1.03, pebble), stipple);
const sheen = mix(1, 1.2, polish);
const brushHeight = mul(sub(brush, 0.5), mul(relief, mix(0.26, 0.8, metalness)));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Chatter prop finish",
  base: {
    baseColor: mul(mul(pigment, moldTint), sheen),
    roughness: add(
      sub(sub(roughness, mul(burnish, 0.04)), mul(polish, 0.10)),
      add(mul(sub(brush, 0.5), 0.035), mul(sub(pebble, 0.5), mul(stipple, 0.06))),
    ),
    metalness,
    height: add(brushHeight, mul(moldedHeight, stipple)),
  },
});
