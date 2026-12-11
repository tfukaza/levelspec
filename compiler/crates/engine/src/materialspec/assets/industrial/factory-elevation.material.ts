import {
  defineMaterial, div, floor, fract, min, mix, mul, param, repeat,
  smoothstep, sub, surface, vec2, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Industrial factory wall · distant elevation","version":1,"starter":true,"tags":["industrial","facade","tileable","elevation"]};

const coating = param.vec3({default: vec3(0.81, 0.77, 0.68), range: [0, 1], label: "Sheet coating"});
const frame = param.vec3({default: vec3(0.03, 0.032, 0.037), range: [0, 1], label: "Frame color"});
const trim = param.vec3({default: vec3(0.03, 0.032, 0.037), range: [0, 1], label: "Coping color"});
const height = param.scalar({default: 3.2, range: [1.2, 6], unit: "m", label: "Wall height"});
const liner = param.scalar({default: 0, range: [0, 1], label: "Inside face"});
const cap = param.scalar({default: 0, range: [0, 1], label: "Edge finish"});

// A single cladding bay repeats along the run. All allowed wall heights fit
// the vertical tile, keeping the plinth and coping at the construction datums.
const station = repeat(surface, vec2(4, 6));
const post = sub(1, smoothstep(0.029, 0.047, min(station.x, sub(4, station.x))));
const plinth = sub(1, smoothstep(0.607, 0.633, station.y));
const coping = smoothstep(sub(height, 0.109), sub(height, 0.081), station.y);
const studSpan = sub(height, 0.62);
const intervals = sub(0, floor(div(studSpan, -1.3)));
const pitch = div(sub(studSpan, 0.088), intervals);
const row = fract(div(sub(station.y, 0.664), pitch));
const girt = sub(1, smoothstep(0.033, 0.055, mul(pitch, min(row, sub(1, row)))));
const sheet = mix(coating, frame, post);
const inside = mix(sheet, frame, mul(liner, girt));
const color = mix(mix(inside, vec3(0.61, 0.59, 0.55), plinth), trim, coping);

export default defineMaterial({
  name: "Factory wall elevation",
  delivery: "baked",
  base: {baseColor: mix(color, trim, cap), roughness: 0.69, metalness: 0.12},
});
