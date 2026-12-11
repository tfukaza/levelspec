import {
  add, clamp, defineMaterial, div, edgeGlint, floor, gt, hash, max, metricEdgeMask, mix, mul, param,
  pigmentLod, seed, select, sub, surface, surfaceDetail, valueNoise, vec2, vec3,
} from "@superspec/material/v1";
import { dryStroke, joint } from "./facade-fields.material";

export const meta = {"label":"Tokyo office · Painterly facade panels","version":1,"starter":true,"tags":["tokyo-office","painted","cladding","facade"]};

const tint = param.vec3({ default: vec3(0.57, 0.61, 0.62), range: [0, 1], label: "Panel tint (linear RGB)" });
const panelWidth = param.scalar({ default: 1.25, range: [0.15, 40], unit: "m", label: "Panel width" });
const panelHeight = param.scalar({ default: 0.85, range: [0.15, 25], unit: "m", label: "Panel height" });
const jointWidth = param.scalar({ default: 0.027, range: [0, 0.6], unit: "m", label: "Panel joint width" });
const jointDarkening = param.scalar({ default: 0.43, range: [0, 0.85], label: "Joint shadow depth" });
const phase = param.vec2({ default: vec2(0), range: [-200, 200], unit: "m", label: "Horizontal and vertical joint offset" });
const roughness = param.scalar({ default: 0.65, range: [0.2, 0.95], label: "Coating roughness" });
const contrast = param.scalar({ default: 0.65, range: [0, 1], label: "Pigment and panel variation" });
const distanceVariation = param.scalar({ default: 1, range: [0, 1], label: "Distant pigment variation" });
const edgeSheen = param.scalar({ default: 0.88, range: [0, 1], label: "Exposed edge gleam" });
const edgeLight = param.scalar({ default: 0, range: [0, 0.12], label: "Daylight edge lift" });
const edgeDirectionality = param.scalar({ default: 1, range: [0, 1], label: "Directional edge gain" });
const edgeBounce = param.scalar({ default: 1.1, range: [0, 3], label: "Indirect edge lift (stops)" });
const closeGrain = param.scalar({ default: 0.027, range: [0, 0.12], label: "Fine finish grain" });

const at = add(surface, phase);
const panel = floor(div(at, vec2(panelWidth, panelHeight)));
const paintBatch = hash(panel, seed("panel pigment"));
const broad = valueNoise(mul(at, vec2(0.23, 0.47)), seed("facade washes"));
const wash = mix(mul(tint, vec3(1.012, 1.004, 0.994)), mul(tint, vec3(0.975, 0.994, 1.027)), mul(contrast, broad));
const brush = dryStroke(valueNoise(mul(at, vec2(2.0, 15.0)), seed("horizontal paint strokes")));
const pigment = valueNoise(mul(at, vec2(0.67, 3.5)), seed("broad horizontal brush"));
const brushShade = add(mul(sub(pigment, 0.5), 0.072), mul(sub(brush, 0.5), 0.025));
const shade = add(1, mul(contrast, add(mul(sub(paintBatch, 0.5), 0.10), brushShade)));
const seamWidth = mul(jointWidth, 1.12);
const seam = max(joint(at.x, panelWidth, seamWidth), joint(at.y, panelHeight, seamWidth));
// The sealant remains recessed. A narrow painted shoulder catches light on one side.
const shoulderWidth = mul(jointWidth, 0.44);
const shoulderOffset = add(mul(seamWidth, 0.5), mul(shoulderWidth, 0.55));
const shoulder = mul(sub(1, seam), max(
  mul(joint(sub(at.x, shoulderOffset), panelWidth, shoulderWidth), 0.62),
  joint(sub(at.y, shoulderOffset), panelHeight, shoulderWidth),
));
const seamTaper = select(gt(jointWidth, 0), mul(shoulder, mix(0.72, 1, pigment)), 0);
const edgeWidth = param.scalar({ default: 0.024, range: [0.002, 0.06], unit: "m", label: "Exposed edge width" });
const edge = metricEdgeMask({ width: edgeWidth, minAngle: 28 });
const edgeCoverage = mul(edgeSheen, mix(0.84, 1, pigment));
const polished = mul(edgeCoverage, edge.coverage);
const panelTone = add(sub(1, mul(seam, jointDarkening)), mul(seamTaper, 0.12));
const coarseTint = mul(tint, panelTone);

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo painterly architectural cladding",
  base: {
    baseColor: clamp(mul(mul(wash, shade), panelTone), 0, 1),
    roughness: mix(add(roughness, mul(brush, 0.045)), 0.32, max(polished, mul(seamTaper, 0.57))),
    metalness: 0.04,
    height: sub(add(mul(brush, 0.00012), mul(seamTaper, 0.00011)), mul(seam, 0.00049)),
  },
  live: [
    edgeGlint({ mask: polished, specular: mul(2.3, edgeDirectionality), pull: 0.15, diffuse: 0, brightness: 0.82,
      directDiffuse: add(mul(0.16, edgeDirectionality), edgeLight), bounce: mul(edgeBounce, edgeDirectionality),
      distance: edge.profileDistance, coverage: edgeCoverage, screenWidth: 1.95 }),
    surfaceDetail({ cellSize: 0.012, relief: mul(closeGrain, 0.45), pigment: closeGrain }),
    pigmentLod({ red: coarseTint.x, green: coarseTint.y, blue: coarseTint.z,
      transition: 0.009, middleSize: 0.95, farSize: 4.1,
      middleContrast: mul(0.029, distanceVariation), farContrast: mul(0.027, distanceVariation), edgeStrength: 0 }),
  ],
});
