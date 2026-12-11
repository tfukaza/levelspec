import {
  abs, add, defineMaterial, fract, max, mix, mul, normal, object, param, seed, smoothstep,
  sub, triplanarWeights, valueNoise, vec3, type Scalar, type ScalarInput,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K · Woven contract upholstery","version":1,"starter":true,"tags":["tokyo-y2k","furniture","fabric","upholstery"]};

const tint = param.vec3({ default: vec3(0.055, 0.088, 0.20), range: [0, 1], label: "Yarn tint (linear RGB)" });
const dye = valueNoise(mul(object, 105), seed("yarn tone"));
const thread = (axis: ScalarInput, frequency: ScalarInput): Scalar =>
  sub(1, smoothstep(0.12, 0.48, abs(sub(fract(mul(axis, frequency)), 0.5))));

const warpThread = thread(object.x, 205);
const crossThread = thread(object.y, 188);
const verticalThread = thread(object.z, 188);
const weights = triplanarWeights(normal, 2);
const interlace = (a: Scalar, b: Scalar): Scalar => max(a, mul(b, mix(0.62, 0.87, a)));
const cloth = add(add(mul(weights.x, interlace(crossThread, verticalThread)),
  mul(weights.y, interlace(warpThread, verticalThread))), mul(weights.z, interlace(warpThread, crossThread)));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo Y2K woven upholstery",
  base: {
    baseColor: mul(tint, mix(0.96, 1.04, add(mul(cloth, 0.61), mul(dye, 0.39)))),
    roughness: mix(0.65, 0.73, cloth),
    height: mul(sub(cloth, 0.5), 0.000045),
    metalness: 0,
  },
});
