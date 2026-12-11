import {
  add, clamp, cos, defineMaterial, div, floor, hash, max, mix, mul, param,
  repeat, seed, sin, sub, surface, vec2, vec3,
} from "@superspec/material/v1";
import { joint } from "./facade-fields.material";

export const meta = {"label":"Tokyo office · Teal Tower support cladding","version":1,"starter":true,"tags":["tokyo-office","cladding","painted","tileable"]};

const tint = param.vec3({ default: vec3(0.39, 0.43, 0.422), range: [0, 1], label: "Panel tint (linear RGB)" });
const jointWidth = param.scalar({ default: 0.032, range: [0, 0.08], unit: "m", label: "Panel joint width" });
const roughness = param.scalar({ default: 0.64, range: [0.20, 0.95], label: "Coating roughness" });
const contrast = param.scalar({ default: 0.28, range: [0, 1], label: "Pigment and panel variation" });

// The stone, roof, and link trims all use this 1.50 x 1.20 m construction module.
const tile = repeat(surface, vec2(3.0, 2.4));
const pitch = vec2(1.50, 1.20);
const panel = div(tile, pitch);
const batch = hash(floor(panel), seed("support panel batch"));
const phase = mul(panel, 3.141592653589793);
const wash = mul(sin(add(mul(phase.x, 3), mul(phase.y, 2))), cos(sub(phase.x, mul(phase.y, 4))));
const skim = mul(sin(add(mul(phase.x, 16), mul(phase.y, 23))), cos(sub(mul(phase.x, 11), mul(phase.y, 19))));
const seam = max(joint(tile.x, pitch.x, jointWidth), joint(tile.y, pitch.y, jointWidth));
const lipOffset = mul(jointWidth, 0.58);
const lipWidth = mul(jointWidth, 0.40);
const lip = mul(sub(1, seam), max(
  mul(0.64, joint(sub(tile.x, lipOffset), pitch.x, lipWidth)),
  joint(sub(tile.y, lipOffset), pitch.y, lipWidth),
));
const panelVariation = add(mul(sub(batch, 0.5), 0.085), mul(wash, 0.035));
const pigment = add(1, mul(contrast, add(panelVariation, mul(skim, 0.012))));
const panelTone = add(sub(1, mul(seam, 0.43)), mul(lip, 0.09));
const seamRoughness = sub(mul(seam, 0.12), mul(lip, 0.06));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Teal Tower folded support cladding",
  delivery: "baked",
  normalMapScale: 0.70,
  base: {
    baseColor: clamp(mul(tint, mul(pigment, panelTone)), 0, 1),
    roughness: clamp(add(add(roughness, mul(wash, 0.018)), seamRoughness), 0.20, 0.98),
    metalness: 0.04,
    height: sub(add(mul(skim, 0.00006), mul(lip, 0.00012)), mul(seam, 0.00052)),
  },
});
