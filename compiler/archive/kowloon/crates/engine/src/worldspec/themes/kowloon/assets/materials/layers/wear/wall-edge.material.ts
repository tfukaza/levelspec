import {
  defineLayer, param, select, add, sub, mul, min, mix, dot, smoothstep, vec2,
  valueNoise, seed, object, normal, below, footprint, creaseDistance, creaseNormal, featureDistance,
} from "@superspec/material/v1";

const width = param.scalar({ default: 0.022, range: [0.006, 0.05], unit: "m", label: "Nominal polished width" });
const edgeRoughness = param.scalar({ default: 0.33, range: [0.27, 0.62], label: "Polished edge roughness" });
const strength = param.scalar({ default: 0.95, range: [0, 1], label: "Edge polish strength" });
const normalPull = param.scalar({ default: 0.32, range: [0, 0.5], label: "Edge normal pull" });
const structural = param.bool({ default: false, label: "Follow authored exterior corners" });

// Sample in object metres so the runs stay in place through camera moves and instance rotations.
const position = vec2(add(object.x, mul(object.z, 0.37)), add(object.y, mul(object.z, 0.81)));
const streakWarp = vec2(valueNoise(mul(position, 1.6), seed("width-warp-x")),
  valueNoise(mul(position, 1.6), seed("width-warp-y")));
const warped = add(position, mul(sub(streakWarp, 0.5), 0.26));
const widthField = add(mul(valueNoise(mul(warped, 2.7), seed("width-run")), 0.72),
  mul(valueNoise(mul(warped, 11), seed("width-breaks")), 0.28));
const bandWidth = mul(width, mix(0.30, 2, smoothstep(0.24, 0.75, widthField)));

// Independently seed the wear so wide areas can stay matte and narrow stretches can catch light.
const coarsePolish = valueNoise(mul(warped, 3.8), seed("polish-run"));
const finePolish = mix(valueNoise(mul(warped, 43), seed("polish-grit")), 0.5, smoothstep(0.003, 0.012, footprint));
const polishField = add(mul(coarsePolish, 0.78), mul(finePolish, 0.22));
const catchLight = mix(0.08, 1, smoothstep(0.26, 0.71, polishField));

const edgeAngle = 32;
const reach = add(mul(width, 2), footprint);
const crease = creaseDistance("convex", edgeAngle, reach);
// A composed facade has separately meshed bays. Its authored corners identify
// the visible outside edge even when the compiler sees two touching receivers.
const distance = select(structural, featureDistance("corner", reach), crease);
const profile = sub(1, smoothstep(mul(bandWidth, 0.18), add(bandWidth, footprint), distance));
const guardReach = 0.06;
const concave = creaseDistance("concave", edgeAngle, guardReach);
const inside = select(structural, concave, min(concave, creaseDistance("contact", edgeAngle, guardReach)));
const join = min(min(inside, featureDistance("joint", guardReach)), featureDistance("opening", guardReach));
const guard = smoothstep(0.002, 0.019, join);

// A slight turn toward the adjoining face lets real lights pick out the arris. The
// narrow normal turn and the broader polish both fit the existing normal and MR maps.
const middle = creaseNormal("convex", edgeAngle, add(bandWidth, footprint));
const across = sub(middle, mul(normal, dot(middle, normal)));
const roundover = sub(1, smoothstep(0, add(mul(bandWidth, 0.55), footprint), crease));

export default defineLayer({
  name: "Kowloon exterior wall edge polish",
  coverage: mul(mul(mul(strength, profile), catchLight), guard),
  roughness: min(below.roughness, edgeRoughness),
  normalOffset: mul(across, mul(roundover, normalPull)),
  blend: { normalOffset: "add" },
});
