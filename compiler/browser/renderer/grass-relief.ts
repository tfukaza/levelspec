import * as THREE from "three";
import { followPaintedFinishing, programSun } from "./shade.ts";
import { sceneFieldUniforms } from "./scene-fields.ts";

/**
 * Grass relief (an experiment): the lawn as a field of grass clumps given by one height function, drawn three ways so
 * their look and cost can be compared:
 *
 * - `normal`: the lawn's own mesh, its shading normal tipped by the height's slope (a procedural normal map);
 * - `displace`: the lawn's triangles divided finely and each vertex raised along the ground's normal by the height;
 * - `parallax`: the lawn's mesh lifted by the relief's full height, each pixel marching its view ray down through the
 *   height field to where it meets the clumps (parallax occlusion mapping), its depth written at the hit.
 *
 * The height (meters, 0 to `height`): clumps on two jittered cell grids, each a soft dome whose crown is ridged by
 * blades fanning out from its centre (a cosine of the angle around it, sharpened, stronger toward the rim); the taller
 * clump wins where two overlap (a smooth maximum). A slow fractal scales the clumps up and down over the meadow and a fine
 * one roughens everything. Every method paints the same way: the ground's own colour under the point (`ground.color`),
 * a little darker in the hollows, under the lawn's shade band on the relief's normal with the sun's cast shadow.
 */
export type ReliefMode = "normal" | "displace" | "parallax";

export interface GrassReliefOptions {
  /** Highest relief (m). */
  height?: number;
  /** Clump cell size (m). */
  cell?: number;
  /** Blade ridges around a clump, and how much they cut its crown (0 none, 1 deep). */
  blades?: number;
  ridge?: number;
  /** How far fractal noise warps the clumps' outlines (m), the mounds' frequency (1/m) and weight, fine roughness. */
  warp?: number;
  moundScale?: number;
  moundWeight?: number;
  fine?: number;
  /** Cushion fullness (above 1 the top flattens; its foot always eases out) and the blend where clumps meet (of a clump's size). */
  /** The pattern: rolling warped-noise humps (default), cushion clumps on a 3D grid, or the concrete's fracture noise. */
  pattern?: "rolling" | "fracture" | "domes";
  /** Fracture pattern: patch scales (m), cushion edge width (of the noise's range) and jaggedness. */
  bigPatch?: number;
  smallPatch?: number;
  edge?: number;
  jaggedness?: number;
  dome?: number;
  /** Tone per clump (share) and the crowns' lighter, warmer lift (share). */
  tone?: number;
  crown?: number;
  blend?: number;
  /** Dark patches lift toward lightness viewMid (luma) as the view looks down on them, by viewFade at most (0 off). */
  viewMid?: number;
  viewFade?: number;
  /** Darkening in the hollows (share). */
  cavity?: number;
  /** Divisions of each lawn triangle's edge (displace). */
  divisions?: number;
  /** March steps (parallax). */
  steps?: number;
  shadeTint?: [number, number, number];
  threshold?: number;
  range?: number;
  /** The foliage's shadow-map uniforms, for the sun's cast shadow. */
  shadow?: Record<string, THREE.IUniform>;
}

export const RELIEF_GLSL = /* glsl */`
uniform vec4 reliefShape; // x: height (m), y: cell (m), z: blades, w: ridge
uniform vec4 reliefMore;  // x: warp (m), y: mound frequency (1/m), z: mound weight, w: fine roughness
uniform vec4 reliefPatch; // fracture pattern: x big patch scale (m), y small patch scale (m), z cushion edge width, w jaggedness
uniform vec2 reliefDome;  // x: dome profile exponent (0.5 round cushion, 2 soft hump), y: blend where clumps meet
float reliefHash(vec3 c) { return fract(sin(dot(c, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
vec3 reliefHash3(vec3 c) {
  return fract(sin(vec3(dot(c, vec3(127.1, 311.7, 74.7)), dot(c, vec3(269.5, 183.3, 246.1)), dot(c, vec3(113.5, 271.9, 124.6)))) * 43758.5453);
}
// Smooth value noise in 3D, 0 to 1.
float reliefNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p), s = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(reliefHash(i), reliefHash(i + vec3(1, 0, 0)), s.x), mix(reliefHash(i + vec3(0, 1, 0)), reliefHash(i + vec3(1, 1, 0)), s.x), s.y);
  float b = mix(mix(reliefHash(i + vec3(0, 0, 1)), reliefHash(i + vec3(1, 0, 1)), s.x), mix(reliefHash(i + vec3(0, 1, 1)), reliefHash(i + vec3(1, 1, 1)), s.x), s.y);
  return mix(a, b, s.z);
}
float reliefFractal(vec3 p) { return 0.5 * reliefNoise(p) + 0.3 * reliefNoise(p * 2.03 + 7.1) + 0.2 * reliefNoise(p * 4.07 + 3.3); }
// Two directions along the surface at a point with this normal.
void reliefFrame(vec3 n, out vec3 t1, out vec3 t2) {
  t1 = normalize(abs(n.z) < 0.9 ? cross(n, vec3(0.0, 0.0, 1.0)) : cross(n, vec3(1.0, 0.0, 0.0)));
  t2 = cross(n, t1);
}
// Clumps as blobs in space on a jittered 3D grid: where the surface passes through one, a dome rises, so the pattern
// is the same on a slope, a bank or flat ground. Blades ridge each crown unevenly, fanning out from its centre along the surface.
// The tone of the clumps at the last reliefClumps point (their randoms, blended as their heights are).
float reliefTone = 0.5;
float reliefClumps(vec3 p, vec3 n, float cell) {
  vec3 q = p / cell, base = floor(q);
  vec3 t1, t2;
  reliefFrame(n, t1, t2);
  // Clumps join by a p-norm of their heights (higher p, a sharper join): smooth everywhere, so the crevice between two
  // clumps is rounded and no seam shows at a clump's rim; tones blend with the same weights.
  float sharp = 1.0 / max(reliefDome.y, 0.05), weight = 0.0, toned = 0.0;
  reliefTone = 0.5;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
    vec3 c = base + vec3(float(x), float(y), float(z));
    vec3 r = reliefHash3(c);
    float size = 0.6 + 0.45 * reliefHash(c + 3.7);
    // Distance along the surface only: every blob within a cell above or below the surface shows at its full width,
    // its height fading with that distance (to nothing at one cell, the search's reach), so clumps pack tightly.
    vec3 off = q - (c + 0.1 + 0.8 * r);
    float along = dot(off, n);
    vec3 d = (off - n * along) / size;
    float d2 = dot(d, d);
    if (d2 >= 1.0 || abs(along) >= 1.0) continue;
    float slab = 1.0 - smoothstep(0.35, 1.0, abs(along));
    // Height in proportion to the clump's width, so every clump keeps one shape.
    // A cushion: a softly flattened top, rounded shoulders and a foot that eases out to the ground (zero slope at the
    // rim), so two clumps that meet form a rounded crevice, not a V.
    float dome = pow(1.0 - d2, reliefDome.x) * size;
    float angle = atan(dot(d, t2), dot(d, t1));
    // Irregular blade ridges: noise read around a circle about the clump's centre (so it closes on itself), drifting
    // outward, so blades are uneven in width and spacing rather than a regular star.
    float ring = reliefShape.z / 6.2831853;
    float ridges = reliefNoise(vec3(cos(angle) * ring, sin(angle) * ring, sqrt(d2) * 1.5 + r.z * 40.0));
    ridges = smoothstep(0.25, 0.85, ridges);
    float crown = dome * slab * (1.0 - reliefShape.w * sqrt(d2) * (1.0 - ridges));
    float w = pow(max(crown, 0.0), sharp);
    weight += w;
    toned += w * r.x;
  }
  if (weight > 1e-8) reliefTone = toned / weight;
  return pow(weight, 1.0 / sharp);
}
// The relief at a surface point p with ground normal n, 0 to height. Clumps (their outlines warped by fractal noise,
// so they are ragged lobes, not round pebbles) are gathered into mounds by a smooth low-frequency noise: in a mound they
// stand full and run together, between mounds they are low and sparse; fine fractal roughness goes over all.
#ifdef RELIEF_FRACTURE
// The concrete's fracture (@standard/modules/noise.material.ts) in 3D: three rotated octaves of value noise (gain 0.28), the point
// warped by two more fractals, and fine erosion added only near the mid contour, so patches are coherent inside and
// ragged at their edges.
vec3 reliefTurn(vec3 p) { return mat3(0.8, 0.6, 0.0, -0.48, 0.64, 0.6, 0.36, -0.48, 0.8) * p * 2.03 + vec3(13.7, 9.2, 5.1); }
float reliefConcrete(vec3 p) {
  vec3 b = reliefTurn(p), c = reliefTurn(b);
  return (reliefNoise(p) * 0.5 + reliefNoise(b) * 0.14 + reliefNoise(c) * 0.0392) / 0.6792;
}
float reliefFracture(vec3 p, float jag) {
  vec3 warp = vec3(reliefConcrete(p * 2.3 + vec3(7.1, 31.8, 3.3)), reliefConcrete(p * 2.3 + vec3(53.2, 9.4, 17.9)), reliefConcrete(p * 2.3 + vec3(21.4, 44.6, 8.8))) - 0.5;
  float broad = reliefConcrete(p + warp * 0.18 * jag);
  float detail = (reliefNoise(p * 13.0) - 0.5) * 0.2 + (reliefNoise(p * 31.0 + 17.3) - 0.5) * 0.11 + (reliefNoise(p * 73.0 + 39.1) - 0.5) * 0.06;
  return broad + detail * jag * (1.0 - smoothstep(0.045, 0.18, abs(broad - 0.5)));
}
// Patches of the fracture at two scales, each rising as a soft cushion from its eroded edge; the larger carries the
// smaller on top. The patch's own fracture value tones it.
float reliefHeight(vec3 p, vec3 n) {
  float big = reliefFracture(p / reliefPatch.x, reliefPatch.w);
  float small = reliefFracture(p / reliefPatch.y + vec3(31.7, 5.9, 12.2), reliefPatch.w);
  float w = reliefPatch.z;
  float a = smoothstep(0.5 - w, 0.5 + w, big), b = smoothstep(0.5 - w, 0.5 + w, small);
  // Rounded shoulders: the cushion's top eases off as well as its foot.
  a = sqrt(a) * a * (3.0 - 2.0 * a); b = sqrt(b) * b * (3.0 - 2.0 * b);
  reliefTone = clamp(0.5 + (big - 0.5) * 1.5 + (small - 0.5) * 0.8, 0.0, 1.0);
  float h = 0.6 * a + 0.4 * b * mix(0.6, 1.0, a) + reliefMore.w * (reliefFractal(p * 12.0) - 0.5);
  return reliefShape.x * clamp(h, 0.0, 1.0);
}
#elif defined(RELIEF_ROLLING)
// Rolling humps, not cells: smooth fractal noise in 3D with its point bent by more fractal noise (a domain warp), raised
// softly above a level, so the ground swells and dips in organic blobs and never meets itself in lines. A second, finer
// warped layer rides on top. Its own value tones it.
float reliefHeight(vec3 p, vec3 n) {
  vec3 q = p / reliefPatch.x;
  vec3 warp = vec3(reliefFractal(q * 0.9 + 3.1), reliefFractal(q * 0.9 + 17.4), reliefFractal(q * 0.9 + 29.8)) - 0.5;
  float big = reliefFractal(q + warp * reliefPatch.w);
  float small = reliefFractal(p / reliefPatch.y + warp * reliefPatch.w * 0.6 + 41.7);
  float w = reliefPatch.z;
  float a = smoothstep(0.5 - w, 0.5 + w, big), b = smoothstep(0.5 - w, 0.5 + w, small);
  reliefTone = clamp(0.5 + (big - 0.5) * 1.6, 0.0, 1.0);
  return reliefShape.x * clamp(0.65 * a + 0.35 * b * mix(0.5, 1.0, a), 0.0, 1.0);
}
#else
float reliefHeight(vec3 p, vec3 n) {
  vec3 warp = vec3(reliefFractal(p * 3.5), reliefFractal(p * 3.5 + 5.2), reliefFractal(p * 3.5 + 9.7)) - 0.5;
  float clumps = reliefClumps(p + warp * reliefMore.x, n, reliefShape.y);
  float mound = smoothstep(0.3, 0.72, reliefNoise(p * reliefMore.y + 11.3) * 0.7 + reliefFractal(p * reliefMore.y * 2.6 + 4.1) * 0.3);
  float h = clumps * mix(0.3, 1.0, mound) + reliefMore.z * mound * 0.6 + reliefMore.w * (reliefFractal(p * 12.0) - 0.5);
  return reliefShape.x * clamp(h / (1.0 + 0.6 * reliefMore.z), 0.0, 1.0);
}
#endif
// The ground normal tipped by the relief's slope along the surface at p.
vec3 reliefNormal(vec3 p, vec3 n) {
  vec3 t1, t2;
  reliefFrame(n, t1, t2);
  float e = 0.006;
  float g1 = (reliefHeight(p + t1 * e, n) - reliefHeight(p - t1 * e, n)) / (2.0 * e);
  float g2 = (reliefHeight(p + t2 * e, n) - reliefHeight(p - t2 * e, n)) / (2.0 * e);
  return normalize(n - t1 * g1 - t2 * g2);
}
`;

export const PAINT_GLSL = /* glsl */`
uniform vec3 msSunDirection;
uniform highp sampler2D groundColor;
uniform vec4 groundRect;
uniform vec3 shadeTint;
uniform vec3 shadeBand; // x: threshold, y: range, z: cavity
uniform vec2 reliefTint; // x: tone per clump (share), y: crown lift (share)
// The dark patches fade as the view looks down on the surface: ground darker than x (luma) is lifted toward it, by z at
// most (0 none, 1 fully when seen from straight above); y unused.
uniform vec3 reliefView;
uniform highp sampler2DShadow msFoliageShadow;
uniform mat4 msFoliageShadowMatrix;
uniform vec4 msFoliageShadowParams;
float reliefCast(vec3 world, vec3 normal) {
  if (msFoliageShadowParams.x < 0.5) return 1.0;
  vec4 c = msFoliageShadowMatrix * vec4(world + normal * msFoliageShadowParams.z, 1.0);
  c.xyz /= c.w;
  if (c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0) return 1.0;
  float depth = c.z + msFoliageShadowParams.y, lit = 0.0;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) lit += texture(msFoliageShadow, vec3(c.xy + vec2(float(x), float(y)) * msFoliageShadowParams.w * 1.5, depth));
  return lit / 9.0;
}
vec3 reliefPaint(vec3 world, vec3 n, float h, float tone) {
  vec2 uv = clamp((world.xy - groundRect.xy) / (groundRect.zw - groundRect.xy), 0.0, 1.0);
  float up = clamp(h / max(reliefShape.x, 1e-4), 0.0, 1.0);
  // Darker in the hollows, lighter and a little warmer on the crowns, each clump its own tone.
  vec3 ground = texture(groundColor, uv).rgb;
  // The dark gaps between blades show when looking across the grass and hide when looking down on it: a dark patch is
  // lifted toward the middle lightness as the view turns from grazing to straight down on this point.
  float lightness = dot(ground, vec3(0.2126, 0.7152, 0.0722));
  float down = smoothstep(0.3, 0.85, abs(dot(n, normalize(cameraPosition - world))));
  ground *= mix(1.0, max(reliefView.x / max(lightness, 1e-4), 1.0), down * reliefView.z);
  vec3 base = ground * mix(1.0 - shadeBand.z, 1.0, up) * (1.0 + (tone - 0.5) * 2.0 * reliefTint.x);
  base *= mix(vec3(1.0), vec3(1.12, 1.1, 0.85), reliefTint.y * smoothstep(0.45, 1.0, up));
  float band = min(smoothstep(-shadeBand.y, shadeBand.y, dot(n, normalize(msSunDirection)) - shadeBand.x), reliefCast(world, n));
  return base * mix(shadeTint, vec3(1.0), band);
}
`;

/** The lawn's triangles in world space, each edge divided into `n` (n² triangles each), with normals. */
function divided(ground: THREE.Mesh, n: number): THREE.BufferGeometry {
  ground.updateWorldMatrix(true, false);
  const source = ground.geometry.index ? ground.geometry.toNonIndexed() : ground.geometry;
  const position = source.getAttribute("position"), normal = source.getAttribute("normal");
  const turn = new THREE.Matrix3().getNormalMatrix(ground.matrixWorld);
  const out: number[] = [], normals: number[] = [];
  const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], q = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const at = (u: number, v: number) => {
    const w = 1 - u - v;
    const point = p[0].clone().multiplyScalar(w).addScaledVector(p[1], u).addScaledVector(p[2], v);
    const nn = q[0].clone().multiplyScalar(w).addScaledVector(q[1], u).addScaledVector(q[2], v).normalize();
    return [point, nn] as const;
  };
  // Each lawn triangle's grid of points is shared by its small triangles (indexed), so a displaced mesh runs the
  // relief once per point, not three times per small triangle. Points on a shared lawn edge are repeated, but each copy
  // lands exactly where the other does (the same position and normal), so no crack opens.
  const index: number[] = [];
  for (let i = 0; i + 2 < position.count; i += 3) {
    for (let k = 0; k < 3; k++) {
      p[k].fromBufferAttribute(position, i + k).applyMatrix4(ground.matrixWorld);
      if (normal) q[k].fromBufferAttribute(normal, i + k).applyMatrix3(turn).normalize(); else q[k].set(0, 0, 1);
      if (q[k].z < 0) q[k].negate();
    }
    const first = out.length / 3;
    // Row a holds n - a + 1 points (b from 0 to n - a); the point (a, b) is at its row's start plus b.
    const rowStart: number[] = [];
    for (let a = 0, count = 0; a <= n; a++) { rowStart.push(first + count); count += n - a + 1; }
    for (let a = 0; a <= n; a++) for (let b = 0; b <= n - a; b++) {
      const [point, nn] = at(a / n, b / n);
      out.push(point.x, point.y, point.z);
      normals.push(nn.x, nn.y, nn.z);
    }
    const id = (a: number, b: number) => rowStart[a] + b;
    for (let a = 0; a < n; a++) for (let b = 0; b < n - a; b++) {
      index.push(id(a, b), id(a + 1, b), id(a, b + 1));
      if (a + b < n - 1) index.push(id(a + 1, b), id(a + 1, b + 1), id(a, b + 1));
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(index.length > 65535 ? new THREE.Uint32BufferAttribute(index, 1) : new THREE.Uint16BufferAttribute(index, 1));
  return geometry;
}

const VERTEX = /* glsl */`
uniform float lift; // 0: none, 1: by the relief (displace), 2: by its full height (parallax shell)
varying vec3 vWorld;
varying vec3 vGround;
varying vec3 vBase;
${RELIEF_GLSL}
void main() {
  vec3 world = (modelMatrix * vec4(position, 1.0)).xyz;
  vBase = world;
  vGround = normalize(mat3(modelMatrix) * normal);
  if (lift > 1.5) world += vGround * reliefShape.x;
  else if (lift > 0.5) world += vGround * reliefHeight(world, vGround);
  vWorld = world;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

function fragment(mode: ReliefMode, steps: number): string {
  const body = mode === "parallax" ? `
  // From the top of the relief down along the view ray until it meets the clumps.
  vec3 v = normalize(vWorld - cameraPosition);
  float down = max(-dot(v, ground), 0.12);
  float reach = reliefShape.x / down;
  float stepLength = reach / float(${steps});
  float t = 0.0, before = 0.0;
  vec3 point = vWorld;
  bool met = false;
  for (int i = 0; i < ${steps}; i++) {
    t = float(i + 1) * stepLength;
    point = vWorld + v * t;
    float below = -dot(point - vWorld, ground);
    if (below >= reliefShape.x - reliefHeight(point + ground * below - ground * reliefShape.x, ground)) { met = true; break; }
    before = t;
  }
  if (met) for (int i = 0; i < 5; i++) {
    float mid = 0.5 * (before + t);
    vec3 m = vWorld + v * mid;
    float mb = -dot(m - vWorld, ground);
    if (mb >= reliefShape.x - reliefHeight(m + ground * mb - ground * reliefShape.x, ground)) t = mid; else before = mid;
  }
  point = vWorld + v * t;
  vec4 clip = projectionMatrix * viewMatrix * vec4(point, 1.0);
  gl_FragDepth = clamp(0.5 * clip.z / clip.w + 0.5, 0.0, 1.0);
  float pb = -dot(point - vWorld, ground);
  vec3 base = point + ground * pb - ground * reliefShape.x;
  float h = reliefHeight(base, ground);
  float tone = reliefTone;
  vec3 n = reliefNormal(base, ground);` : `
  vec3 point = vWorld;
  // The point on the undisplaced lawn this one rose from.
  vec3 base = vBase;
  float h = reliefHeight(base, ground);
  float tone = reliefTone;
  vec3 n = reliefNormal(base, ground);`;
  return /* glsl */`
#include <common>
uniform mat4 projectionMatrix;
varying vec3 vWorld;
varying vec3 vGround;
varying vec3 vBase;
${RELIEF_GLSL}
${PAINT_GLSL}
void main() {
  vec3 ground = normalize(vGround);${body}
  gl_FragColor = vec4(reliefPaint(point, n, h, tone), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;
}

/** The lawn drawn with grass relief by `mode`; the caller hides the lawn itself. */
export function grassRelief(ground: THREE.Mesh, mode: ReliefMode, options: GrassReliefOptions = {}): THREE.Mesh {
  const geometry = divided(ground, mode === "displace" ? options.divisions ?? 3 : 1);
  const field = sceneFieldUniforms("ground.color");
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: fragment(mode, options.steps ?? 32),
    defines: options.pattern === "fracture" ? { RELIEF_FRACTURE: "" } : options.pattern === "domes" ? {} : { RELIEF_ROLLING: "" },
    uniforms: {
      msSunDirection: programSun, groundColor: field.texture, groundRect: field.rect,
      lift: { value: mode === "displace" ? 1 : mode === "parallax" ? 2 : 0 },
      reliefShape: { value: new THREE.Vector4(options.height ?? (options.pattern === "fracture" ? 0.12 : 0.08), options.cell ?? 0.35, options.blades ?? 14, options.ridge ?? 0) },
      reliefMore: { value: new THREE.Vector4(options.warp ?? 0.03, options.moundScale ?? 0.9, options.moundWeight ?? 0.2, options.fine ?? 0) },
      shadeTint: { value: new THREE.Vector3(...(options.shadeTint ?? [0.3, 0.44, 0.66])) },
      shadeBand: { value: new THREE.Vector3(options.threshold ?? 0.76, options.range ?? 0.42, options.cavity ?? 0.15) },
      reliefPatch: { value: new THREE.Vector4(options.bigPatch ?? (options.pattern === "fracture" ? 1.0 : 0.7), options.smallPatch ?? (options.pattern === "fracture" ? 0.35 : 0.25), options.edge ?? (options.pattern === "fracture" ? 0.12 : 0.18), options.jaggedness ?? (options.pattern === "fracture" ? 0.9 : 1.2)) },
      reliefView: { value: new THREE.Vector3(options.viewMid ?? 0.48, 0, options.viewFade ?? 1) },
      reliefTint: { value: new THREE.Vector2(options.tone ?? 0.2, options.crown ?? 0.8) },
      reliefDome: { value: new THREE.Vector2(options.dome ?? 0.5, options.blend ?? 0.08) },
      ...(options.shadow ?? {}),
    },
  });
  followPaintedFinishing(material);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `grass/relief-${mode}`;
  mesh.receiveShadow = true;
  // The scene's `?clumpblur=` pass may blend its colours among themselves.
  mesh.userData.clumpBlur = true;
  mesh.userData.grassRelief = { mode, triangles: (geometry.index?.count ?? geometry.getAttribute("position").count) / 3, vertices: geometry.getAttribute("position").count };
  return mesh;
}
