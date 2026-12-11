import {
  abs, add, creaseDistance, defineLayer, div, fract, length, min, mul, param,
  smoothstep, sub, vec2, vec3, surface,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo office · Ceramic safety dots","version":1,"starter":false,"tags":["tokyo-office","glass","layer","safety-marking"]};

const lower = param.scalar({ default: 1.38, range: [0.6, 2.8], unit: "m", label: "Lower row" });
const upper = param.scalar({ default: 1.94, range: [0.6, 2.8], unit: "m", label: "Upper row" });
const glaze = param.vec3({ default: vec3(0.74, 0.73, 0.68), range: [0, 1], label: "Matte ceramic ink" });

const across = mul(sub(fract(add(div(surface.x, 0.08), 0.5)), 0.5), 0.08);
const up = min(abs(sub(surface.y, lower)), abs(sub(surface.y, upper)));
const circle = sub(1, smoothstep(0.012, 0.018, length(vec2(across, up))));

const boundary = creaseDistance("boundary", 0, 0.12);
const inset = smoothstep(0.046, 0.063, boundary);

export default defineLayer({
  name: "Matte ceramic safety dots",
  coverage: mul(circle, inset),
  baseColor: glaze,
  roughness: 0.86,
  metalness: 0,
  opacity: 1,
});
