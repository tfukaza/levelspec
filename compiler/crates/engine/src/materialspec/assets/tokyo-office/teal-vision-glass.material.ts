import {
  add, clamp, defineMaterial, div, filterEnvironment, fract, grazingFalloff, mix, mul, param,
  pigmentLod, seed, smoothstep, specularBands, sub, surface, valueNoise, vec2, vec3, virtualSky, type Vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo office · Teal Tower vision glass","version":1,"starter":true,"tags":["tokyo-office","painted","glass","facade"]};

const tint = param.vec3({ default: vec3(0.037, 0.122, 0.156), range: [0, 1], label: "Shadowed glass tint (linear RGB)" });
const room = param.scalar({ default: 0.12, range: [0, 1], label: "Warm light behind the glass" });
const shade = param.scalar({ default: 0, range: [0, 1], label: "Lowered office shade" });
const reflectionTint = vec3(0.077, 0.188, 0.231);
const roughness = 0.1156;
const skyline = valueNoise(mul(surface, vec2(0.07, 0.075)), seed("broad skyline wash"));
const skylineTone = add(0.17, mul(sub(skyline, 0.5), 0.0493));
const paneHeight = fract(div(surface.y, 3.72));
const ceiling = smoothstep(0.38, 0.85, paneHeight);
const warm = mul(room, add(0.24, mul(ceiling, 0.76)));
const shadeHem = mul(shade, smoothstep(0.50, 0.536, paneHeight));
const roomColor = (glass: Vec3): Vec3 => clamp(mix(
  add(glass, mul(vec3(0.052, 0.042, 0.025), warm)),
  vec3(0.161, 0.184, 0.162), mul(shadeHem, 0.22),
), 0, 1);
const broadPigment = roomColor(mix(tint, reflectionTint, 0.17));
const sheet = valueNoise(mul(surface, vec2(0.53, 0.19)), seed("large glass sheet waviness"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Teal Tower opaque vision glass",
  delivery: "linked",
  normalMapScale: 0.125,
  base: {
    baseColor: roomColor(mix(tint, reflectionTint, skylineTone)),
    roughness,
    metalness: 0,
    height: mul(sub(sheet, 0.5), 0.005),
  },
  live: [
    grazingFalloff({ from: 0.78, to: 0.22, mask: 1 }),
    filterEnvironment({ roughness, spread: 0.12 }),
    virtualSky({ intensity: 2.688, verticals: 0.25, painted: 0.94,
      coating: 0.92, red: 0.99, green: 1.02, blue: 1.06 }),
    specularBands({ amount: 0.74 }),
    pigmentLod({ red: broadPigment.x, green: broadPigment.y, blue: broadPigment.z,
      transition: 0.034, middleSize: 3.4, farSize: 11, middleContrast: 0.025, farContrast: 0.036, edgeStrength: 0 }),
  ],
});
