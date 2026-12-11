import {
  add, clamp, creaseDistance, defineMaterial, gt, mix, mul, object, param, reflectionProbe, seed, select, smoothstep, sub, valueNoise, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Clear architectural glass","version":1,"starter":true,"tags":["glass"],"draftBlend":true};

const tint = param.vec3({ default: vec3(0.16, 0.26, 0.29), range: [0, 1], label: "Glazing tint (linear RGB)" });
const clarity = param.scalar({ default: 0.84, range: [0, 1], label: "See-through" });
const cleanRoughness = param.scalar({ default: 0.095, range: [0.03, 0.6], label: "Clean roughness" });
const residue = param.scalar({ default: 0, range: [0, 1], label: "Optional glazing residue" });
const waviness = param.scalar({ default: 0, range: [0, 0.003], unit: "m", label: "Optional rolled-glass waviness" });
const probeBrightness = param.scalar({ default: 1, range: [0, 4], label: "Probe reflection brightness" });
const probeFilterStrength = param.scalar({ default: 1, range: [0, 2], label: "Probe filter strength" });
const probeVerticalScale = param.scalar({ default: 1.45, range: [0.5, 2], label: "Probe vertical scale" });

// Existing material assignments can still opt into residue or rolled-glass distortion.
const streak = valueNoise(mul(object, vec3(19, 19, 1.5)), seed("glazing-wash"));
const bloom = valueNoise(mul(object, 2.7), seed("glazing-bloom"));
const distance = creaseDistance("boundary", 0, 0.1);
const rim = sub(1, smoothstep(0.002, 0.033, distance));
const film = select(gt(residue, 0), mul(residue, add(mul(streak, mul(bloom, 0.24)), mul(rim, 0.39))), 0);

// Shallow variations from rolled glass. Their slopes bend the reflected image
// on a flat pane, independently of the glazing tint or surface residue.
const rollerWave = valueNoise(mul(object, vec3(4.2, 4.2, 2.5)), seed("glass-roll-wave"));
const rollerRipple = valueNoise(mul(object, vec3(9.0, 9.0, 5.5)), seed("glass-roll-ripple"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Clear architectural glass",
  doubleSided: true,
  base: {
    baseColor: mix(tint, vec3(0.47, 0.49, 0.46), film),
    roughness: mix(cleanRoughness, 0.56, film),
    metalness: 0,
    height: select(gt(waviness, 0), mul(waviness, sub(mix(rollerWave, rollerRipple, 0.25), 0.5)), 0),
    opacity: clamp(add(sub(1, clarity), film), 0, 1),
  },
  live: [reflectionProbe({ brightness: probeBrightness, filterStrength: probeFilterStrength, verticalScale: probeVerticalScale })],
});
