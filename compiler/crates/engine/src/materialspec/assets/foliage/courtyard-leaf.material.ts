import { abs, add, defineMaterial, diffuseTransmission, floor, fract, mul, param, smoothstep, sub, uv, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Courtyard leaf","version":1,"starter":true,"tags":["foliage"]};
const strength = param.scalar({ default: 0.28, range: [0, 1], label: "Transmission" });
const tint = param.vec3({ default: vec3(0.62, 0.94, 0.27), range: [0, 1], label: "Transmitted tint (linear)" });

// Match the sprig stamp layout. The stem leans with the variant in each atlas row.
const row = mul(sub(1, uv.y), 4);
const x = fract(mul(uv.x, 4));
const y = fract(row);
const lean = mul(sub(floor(row), 1.5), 0.047);
const stem = add(0.5, mul(lean, sub(y, 0.25)));
const mask = add(0.18, mul(0.82, smoothstep(0.006, 0.034, abs(sub(x, stem)))));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Courtyard leaf",
  base: { baseColor: vec3(0.22, 0.33, 0.09), roughness: 1, metalness: 0 },
  doubleSided: true,
  live: [diffuseTransmission({ strength, red: tint.x, green: tint.y, blue: tint.z, mask })],
});
