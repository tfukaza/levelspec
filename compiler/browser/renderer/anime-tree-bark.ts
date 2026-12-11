import type { EditableBarkDraw } from "#render-engine/webgpu";
import * as THREE from "three";
import { ANIME_SHADE_GLSL, ANIME_VERTEX_GLSL } from "./anime-tree-crown.ts";

/**
 * Illustrated tree: its trunk and limbs, painted as an illustrator blocks them in. A warm grey-brown in four steps, a
 * clear light side and dark side by the sun (and a little from above), the steps' edges carried up and down the limb
 * by long soft vertical brush strokes rather than any fine grain; darker beneath limbs, and darker as the trunk rises
 * into its crown's shade. Every limb is drawn a little thicker than it is, by a fixed number of pixels
 * (`atMinimum.z`), so twigs are brush lines and never hairlines. Works on a plain mesh and on an instanced one.
 */
export const BARK_RAMP = ["#2f2a25", "#4b4036", "#6d5d4b", "#98866d"] as const;

const VERTEX = /* glsl */`
varying vec3 vWorld;
varying vec3 vNormal;
${ANIME_SHADE_GLSL}
${ANIME_VERTEX_GLSL}
void main() {
  mat4 placed = modelMatrix;
#ifdef USE_INSTANCING
  placed = modelMatrix * instanceMatrix;
#endif
  vec4 world = placed * vec4(position, 1.0);
  vNormal = normalize(mat3(placed) * normal);
  world.xyz += vNormal * atPixel(world.xyz) * atMinimum.z;
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const FRAGMENT = /* glsl */`
uniform vec3 atBark[4];
uniform vec4 atBarkCrown;
varying vec3 vWorld;
varying vec3 vNormal;
${ANIME_SHADE_GLSL}
void main() {
#ifdef AT_DEPTH
  gl_FragColor = vec4(1.0);
#else
  vec3 n = normalize(vNormal);
  vec3 toCamera = normalize(cameraPosition - vWorld);
  float v = msBarkLight(n, vWorld, toCamera, sun, atBarkCrown), step0 = floor(v), edge = fwidth(v) * 1.5 + 0.04;
  float q = clamp(step0, 0.0, 3.0), f = v - step0;
  // Half way to the next step at the top of this one, and half way to the one below at its foot: continuous.
  float toward = f > 0.5 ? clamp(step0 + 1.0, 0.0, 3.0) : clamp(step0 - 1.0, 0.0, 3.0);
  float blend = f > 0.5 ? smoothstep(1.0 - edge, 1.0, f) * 0.5 : (1.0 - smoothstep(0.0, edge, f)) * 0.5;
  vec3 own = q < 0.5 ? atBark[0] : q < 1.5 ? atBark[1] : q < 2.5 ? atBark[2] : atBark[3];
  vec3 next = toward < 0.5 ? atBark[0] : toward < 1.5 ? atBark[1] : toward < 2.5 ? atBark[2] : atBark[3];
  vec3 colour = mix(own, next, blend);
  gl_FragColor = vec4(colour, 1.0);
  #include <colorspace_fragment>
#endif
}`;

/**
 * The bark's material and the one that casts its shadow. `uniforms` are `animeUniforms`; the crown's shade starts at
 * the height `shadeFrom` (meters, in the scene) and is full at `shadeFull`.
 */
const editableDraws = new WeakMap<THREE.Material, EditableBarkDraw>();

export function editableBarkDraw(material: THREE.Material): EditableBarkDraw | undefined { return editableDraws.get(material); }

export function animeBark(uniforms: Record<string, THREE.IUniform>, shadeFrom: number, shadeFull: number): { material: THREE.ShaderMaterial; depth: THREE.ShaderMaterial } {
  const all = { ...uniforms, atBark: { value: BARK_RAMP.map(hex => new THREE.Color(hex)) }, atBarkCrown: { value: new THREE.Vector4(shadeFrom, shadeFull, 0.2, 0) } };
  const material = new THREE.ShaderMaterial({ uniforms: all, vertexShader: VERTEX, fragmentShader: FRAGMENT });
  material.toneMapped = false;
  editableDraws.set(material, { family: "bark", uniforms: all });
  return { material, depth: new THREE.ShaderMaterial({ uniforms: all, vertexShader: VERTEX, fragmentShader: FRAGMENT, defines: { AT_DEPTH: 1 } }) };
}
