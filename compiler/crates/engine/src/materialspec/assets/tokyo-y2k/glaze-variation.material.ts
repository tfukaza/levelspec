import {
  add, clamp, mix, mul, object, seed, sub, valueNoise, vec3,
} from "@superspec/material/v1";
import type { Scalar, ScalarInput, Vec3 } from "@superspec/material/v1";

// One broad field varies pigment and sheen together. Object-space metres
// keep the bands continuous across UV islands and avoid a fine texture layer.
const wash = valueNoise(mul(object, vec3(3.6, 3.6, 5.4)), seed("glaze wash"));
const glazeTone = mix(vec3(0.968, 0.979, 0.993), vec3(1.032, 1.021, 1.007), wash);
const sheenVariation = sub(wash, 0.5);

export function glazedColor(color: Vec3, amount: ScalarInput): Vec3 {
  return clamp(mix(color, mul(color, glazeTone), amount), 0, 1);
}

export function glazedRoughness(roughness: ScalarInput, amount: ScalarInput): Scalar {
  return clamp(add(roughness, mul(sheenVariation, mul(amount, 0.022))), 0.04, 1);
}
