import {
  add, clamp, defineMaterial, max, mix, mul, param, pigmentLod, seed, sub, surface, valueNoise, vec2, vec3,
} from "@superspec/material/v1";
import { joint } from "./facade-fields.material";

export const meta = {"label":"Tokyo office · Painterly bronze service screen","version":1,"starter":true,"tags":["tokyo-office","metal","painted","screen"],"draftBlend":true};

const tint = param.vec3({ default: vec3(0.31, 0.28, 0.22), range: [0, 1], label: "Oxidized wire tint (linear RGB)" });
const meshPitch = param.scalar({ default: 0.13, range: [0.035, 0.6], unit: "m", label: "Mesh spacing" });
const wireWidth = param.scalar({ default: 0.022, range: [0.004, 0.1], unit: "m", label: "Wire width" });
const roughness = param.scalar({ default: 0.61, range: [0.24, 0.96], label: "Wire roughness" });
const transparency = param.scalar({ default: 0.63, range: [0, 1], label: "Open field transparency" });

const verticalWire = joint(surface.x, meshPitch, wireWidth);
const weft = joint(surface.y, meshPitch, mul(wireWidth, 0.72));
const wire = max(verticalWire, weft);
const patina = valueNoise(mul(surface, vec2(1.8, 0.46)), seed("vertical bronze patina"));
const stroke = valueNoise(mul(surface, vec2(14, 2.2)), seed("vertical wire brush"));
const pigment = mix(mul(tint, vec3(0.94, 0.965, 0.985)), mul(tint, vec3(1.07, 1.045, 1.015)), patina);
const wireTone = add(0.96, mul(wire, 0.20));
const coarseTint = mul(tint, wireTone);

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo painterly bronze service screen",
  doubleSided: true,
  base: {
    baseColor: clamp(mul(pigment, wireTone), 0, 1),
    roughness: add(roughness, mul(stroke, 0.04)),
    metalness: 0.39,
    opacity: mix(sub(1, transparency), 1, wire),
    height: add(mul(wire, 0.00035), mul(stroke, 0.00004)),
  },
  live: [pigmentLod({ red: coarseTint.x, green: coarseTint.y, blue: coarseTint.z,
    transition: 0.006, middleSize: 0.66, farSize: 2.8, middleContrast: 0.024, farContrast: 0.019, edgeStrength: 0 })],
});
