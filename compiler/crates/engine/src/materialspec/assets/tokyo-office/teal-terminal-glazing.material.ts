import {
  add, defineMaterial, div, floor, fract, hash, mix, mul,
  repeat, seed, surface, vec2, vec3,
} from "@superspec/material/v1";
import { joint } from "./facade-fields.material";

export const meta = {"label":"Tokyo office · Teal Tower distant glazing","version":1,"starter":true,"tags":["tokyo-office","glazing","facade","tileable","lod"]};

// Four nominal curtain-wall bays and two office courses form a small reusable
// bake. The wing's authored chart follows the curved perimeter in metres.
const tile = repeat(surface, vec2(6.12, 7.44));
const pitch = vec2(1.53, 3.72);
const cell = div(tile, pitch);
const pane = hash(floor(cell), seed("distant pane variation"));
const paneTone = add(0.88, add(mul(pane, 0.22), mul(fract(cell.y), 0.045)));

// Combine the paired sill and head spandrels across each floor line. Give the
// 74 mm pressure cap a slightly wider pigment mark so it survives the mip.
const floorEdge = joint(tile.y, pitch.y, 0.42);
const pressureCap = joint(tile.x, pitch.x, 0.13);
const glass = mul(vec3(0.073, 0.157, 0.179), paneTone);
const spandrel = mix(glass, vec3(0.035, 0.078, 0.093), floorEdge);

export default defineMaterial({
  name: "Teal Tower distant glazing bake",
  delivery: "baked",
  base: {
    baseColor: mix(spandrel, vec3(0.029, 0.059, 0.065), pressureCap),
    roughness: 0.35,
    metalness: 0,
  },
});
