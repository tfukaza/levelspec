import {
  add, clamp, cos, defineMaterial, div, mix, mul, param, repeat,
  sin, smoothstep, sub, surface, vec2, vec3, waterOptics, waterRipples,
} from "@superspec/material/v1";

export const meta = {"label":"Calm water","version":1,"starter":true,"tags":["water","fountain","river","painterly"],"draftBlend":true};

const tint = param.vec3({ default: vec3(0.0595112381629812, 0.2232279573168085, 0.26225065752969623), range: [0, 1], label: "Water tint (linear RGB)" });
const deepTint = param.vec3({ default: vec3(0.017641954488384078, 0.10946171077829933, 0.1301364766903643), range: [0, 1], label: "Deep water tint (linear RGB)" });
const clarity = param.scalar({ default: 0.72, range: [0, 1], label: "Clarity" });
const roughness = param.scalar({ default: 0.11, range: [0.05, 0.35], label: "Roughness" });
const reflectionStrength = param.scalar({ default: 1, range: [0, 2], label: "Reflection strength" });
const rippleScale = param.scalar({ default: 0.32, range: [0.08, 2], unit: "m", label: "Ripple scale" });
const rippleStrength = param.scalar({ default: 0.25, range: [0, 1], label: "Ripple strength" });
const rippleSpeed = param.scalar({ default: 0.06, range: [0, 0.6], unit: "m/s", label: "Ripple speed" });
const flowSpeed = param.scalar({ default: 0, range: [0, 0.6], unit: "m/s", label: "Flow speed" });
const flowDirection = param.scalar({ default: 0, range: [0, 360], unit: "deg", label: "Flow direction" });

// A 32-wavelength swatch holds groups of ripples at different angles. Integer
// carrier and warp frequencies keep the portable surface and slope seamless.
const tileSize = mul(rippleScale, 32);
const q = mul(div(repeat(surface, vec2(tileSize)), tileSize), 6.283185307179586);
const turn = sin(add(add(q.x, q.y), mul(sin(sub(q.x, mul(q.y, 2))), 0.72)));
const meander = sin(sub(mul(q.x, 2), add(q.y, mul(sin(add(q.y, q.x)), 0.83))));
const phase = add(mul(q, 4), vec2(mul(turn, 1.65), mul(meander, 1.23)));
const eddy = sin(sub(mul(phase.x, 2), phase.y));
const bend = add(mul(sin(add(phase.x, phase.y)), 1.35), mul(eddy, 0.7));
const crossBend = sin(add(sub(phase.x, mul(phase.y, 2)), 0.8));
const patch = add(0.5, add(mul(sin(add(add(phase.x, mul(phase.y, 2)), mul(eddy, 0.7))), 0.31),
  mul(cos(add(sub(mul(phase.x, 2), phase.y), 0.4)), 0.19)));
const crest = add(add(phase.x, mul(phase.y, 6)), bend);
const capillary = add(sub(mul(phase.y, 11), mul(phase.x, 2)), mul(crossBend, 2.2));
const ridge = add(sin(crest), mul(sin(add(mul(crest, 2), 0.65)), 0.19));
const packet = mul(add(0.08, mul(mul(patch, patch), 0.92)), ridge);
const fringe = mul(mul(mul(sub(1, patch), sub(1, patch)), 0.29), sin(capillary));
const swell = mul(sin(add(add(phase.x, mul(phase.y, 2)), mul(eddy, 0.8))), 0.42);
const relief = mul(mul(rippleScale, mul(rippleStrength, 0.057)), add(swell, add(packet, fringe)));
// A broad, muted wash keeps the bed visible between reflected streaks.
const washWeight = add(0.47, add(add(mul(turn, 0.22), mul(meander, 0.18)), mul(patch, 0.06)));
const wash = mix(mul(tint, vec3(0.41, 0.62, 1.01)), mul(tint, vec3(0.94, 1.32, 1.60)), washWeight);

// A few muted sky-coloured slivers break the broad wash into painted strokes.
// Their tips taper as the patch thins; the brighter highlights come from light.
const glimmer = smoothstep(0.03, 0.80, cos(add(sub(mul(phase.y, 2), phase.x), mul(eddy, 0.7))));
const tip = mul(mul(glimmer, smoothstep(0.56, 0.89, patch)), smoothstep(0.91, 0.995, sin(crest)));
const stroke = mul(mul(tip, tip), clamp(mul(rippleStrength, 3), 0, 1));
const skyTint = add(mul(tint, vec3(1.57, 1.58, 1.48)), vec3(0.16, 0.24, 0.31));

export default defineMaterial({
  name: "Calm water",
  normalMapScale: 0.25,
  base: {
    baseColor: clamp(mix(wash, skyTint, stroke), 0, 1),
    roughness,
    metalness: 0,
    opacity: clamp(sub(1, mul(clarity, clarity)), 0.08, 0.95),
    height: relief,
  },
  live: [
    waterRipples({ size: rippleScale, strength: rippleStrength, speed: rippleSpeed, flow: flowSpeed, direction: flowDirection,
      red: tint.x, green: tint.y, blue: tint.z }),
    waterOptics({ clarity, deepRed: deepTint.x, deepGreen: deepTint.y, deepBlue: deepTint.z, reflectionStrength }),
  ],
});
