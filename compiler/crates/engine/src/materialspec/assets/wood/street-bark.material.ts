import { add, clamp, defineMaterial, mix, mul, noise, param, seed, sin, smoothstep, sub, uv, vec2, vec3 } from "@superspec/material/v1";
import type { Scalar, ScalarInput, Vec2 } from "@superspec/material/v1";

export const meta = {"label":"Street tree bark","version":1,"starter":true,"tags":["wood","bark"]};

const tint = param.vec3({ default: vec3(0.22, 0.18, 0.145), range: [0, 1], label: "Bark tint" });
const relief = param.scalar({ default: 0.0012, range: [0, 0.003], unit: "m", label: "Furrow depth" });

// Blend shifted copies in the last quarter of each axis. Both value and slope
// reach the opposite edge, so the normal map can wrap with the color.
const repeatU = (u: ScalarInput, v: ScalarInput, width: ScalarInput, blend: ScalarInput, key: ScalarInput): Scalar =>
  mix(noise(vec2(u, v), key), noise(vec2(sub(u, width), v), key), blend);
const tileNoise = (p: Vec2, x: ScalarInput, y: ScalarInput, key: ScalarInput): Scalar =>
  mix(
    repeatU(mul(p.x, x), mul(p.y, y), x, smoothstep(0.72, 1, p.x), key),
    repeatU(mul(p.x, x), mul(sub(p.y, 1), y), x, smoothstep(0.72, 1, p.x), key),
    smoothstep(0.72, 1, p.y),
  );

const wave = (phase: ScalarInput): Scalar => sin(mul(6.283185307179586, phase));
const bend = mul(sub(tileNoise(uv, 4, 7, seed("bend")), 0.5), 1.4);
const grain = add(add(mul(uv.x, 13), bend), mul(0.24, wave(add(mul(uv.x, 7), uv.y))));
const fissures = sub(tileNoise(uv, 17, 6, seed("fissures")), 0.5);
const furrows = add(mul(0.54, wave(grain)), mul(1.85, fissures));
const split = mul(0.17, wave(add(mul(grain, 2), tileNoise(uv, 9, 6, seed("splits")))));
const ridges = smoothstep(-0.39, 0.54, add(furrows, split));
const pores = tileNoise(uv, 38, 19, seed("grain"));
const colorVariation = tileNoise(uv, 5, 4, seed("pigment"));
const pigment = mix(mul(tint, vec3(0.75, 0.80, 0.85)), mul(tint, vec3(1.21, 1.12, 1.01)), colorVariation);
const texture = mul(mix(0.56, 1.23, ridges), mix(0.78, 1.20, pores));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Street tree bark",
  base: {
    baseColor: clamp(mul(pigment, texture), 0, 1),
    roughness: mix(0.96, 0.77, ridges),
    height: mul(relief, add(ridges, mul(0.16, pores))),
    metalness: 0,
  },
});
