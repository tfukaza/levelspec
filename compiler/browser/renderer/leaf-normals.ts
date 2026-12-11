import * as THREE from "three";
import { foliagePaintedMassGlsl } from "#render-engine";
import { LEAF_STROKE_NORMALS } from "../../generated/contracts/index.ts";
import { readFoliageAtlas } from "./foliage-atlas.ts";

const normalTile = new URL("../../crates/asset-kernels/src/treespec/looks/canopy/assets/leaf-stroke-normals.bin", import.meta.url);
const normalTileBytes = LEAF_STROKE_NORMALS.size ** 2 * 4;
const textures = new Map<number, THREE.DataTexture>();
let defaultPixels: Promise<Uint8Array<ArrayBuffer>> | undefined;

/** Read the shared linear RGBA tile, or ask TreeSpec to paint the requested brush. */
export async function prepareLeafNormals(clumpLeaves: number, paint?: () => Promise<ArrayBuffer>): Promise<THREE.DataTexture> {
  const existing = textures.get(clumpLeaves);
  if (existing) return existing;
  let pixels: Uint8Array<ArrayBuffer>;
  if (clumpLeaves === LEAF_STROKE_NORMALS.paintedMassBrush) {
    defaultPixels ??= readFoliageAtlas(normalTile, normalTileBytes, "raw").catch(error => {
      defaultPixels = undefined;
      throw error;
    });
    try { pixels = await defaultPixels; }
    catch (error) {
      if (!paint) throw error;
      pixels = new Uint8Array(await paint());
    }
  } else {
    if (!paint) throw Error("This leaf brush needs a TreeSpec compiler.");
    pixels = new Uint8Array(await paint());
  }
  if (pixels.byteLength !== normalTileBytes) throw Error("Leaf stroke normals have incomplete or invalid dimensions.");
  const known = textures.get(clumpLeaves);
  if (known) return known;
  const { size } = LEAF_STROKE_NORMALS;
  const texture = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  textures.set(clumpLeaves, texture);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/**
 * The painted bands: six colours (sRGB) from a cool teal shade to a sunlit green, as the washroom shrub's. `msBands`
 * (unset or 0: 6) steps the light into that many bands instead, their colours taken along the same six-colour ramp, so
 * the light and shade sides step gradually. `msDeep` (0 to 0.5, unset 0) puts a very dark cool green below the ramp's
 * darkest colour over that share of the light's range, for the deepest, occluded parts (the six colours then spread
 * over the rest).
 */
export const BAND_GLSL = /* glsl */`
uniform float msBands;
uniform float msDeep;
${foliagePaintedMassGlsl}
vec3 msLeafBand(float light) { return msMassLeafBand(light, msBands, msDeep); }
// The stroke map read at a world point, in the plane facing the camera through origin, tile meters a repeat: two
// copies, the upper's kept strokes blended over the lower by coverage. Returns the normal's x, y along the plane's
// axes t, b (set here) and the leaf's tone in z.
vec3 msLeafMap(sampler2D map, vec3 world, vec3 origin, float tile, out vec3 t, out vec3 b) {
  vec3 view = normalize(cameraPosition - origin);
  t = normalize(cross(vec3(0.0, 0.0, 1.0), view) + vec3(1e-5, 0.0, 0.0));
  b = cross(view, t);
  vec2 uv = vec2(dot(world - origin, t), dot(world - origin, b)) / tile;
  vec2 normalXY = vec2(0.0);
  float tone = 0.27;
  for (int k = 0; k < 2; k++) {
    float a = k == 0 ? 0.3 : 2.1, s = k == 0 ? 1.0 : 0.83;
    vec2 off = k == 0 ? vec2(0.0) : vec2(0.37, 0.61);
    mat2 turn = mat2(cos(a), sin(a), -sin(a), cos(a));
    vec4 c = texture(map, turn * uv * s + off);
    vec2 xy = c.rg * 2.0 - 1.0;
    xy = vec2(cos(a) * xy.x + sin(a) * xy.y, -sin(a) * xy.x + cos(a) * xy.y);
    float cover = k == 0 ? 1.0 : smoothstep(0.62, 0.9, c.a);
    normalXY = mix(normalXY, xy, cover);
    tone = mix(tone, c.b, cover);
  }
  return vec3(normalXY, tone);
}
// Where a normal falls in the bands: by its angle from the sun, not the cosine of it, so a leaf tipped a given angle
// moves the same way through the bands anywhere on the plant. The cosine flattens toward its ends: on the shaded side
// every leaf of a card would fall in the bottom band, and the card read as one flat dark disc.
// The shaded side takes the sky's fill as a floor, as a painter lifts it: a leaf tipped up toward the sky steps up to
// the second or third band, one turned down stays in the first, so leaves facing away from the sun still band leaf by
// leaf rather than merge into one dark patch.
// msContrast stretches the light about the middle of the bands (unset or 0: 1, as before), so more of a plant falls
// in its darkest and lightest bands.
uniform float msContrast;
float msLeafLight(vec3 n, vec3 sun, float offset) { return msMassLeafLight(n, sun, offset, msContrast); }
// The whole plant as one blob: an ellipsoid (msMacroCentre, msMacroRadii) whose surface normal at a point is the
// plant's own facing there. A clump's light shifts by how that blob faces the sun (up to msMacroWeight either way), so
// clumps on the shaded side of the tree read darker as a whole and those toward the sun lighter, each keeping its own
// banding: the tree reads as one object. Weight 0 (unset) leaves the light as it is.
uniform vec3 msMacroCentre;
uniform vec3 msMacroRadii;
uniform float msMacroWeight;
// Ambient occlusion of the whole blob: a clump deep inside the plant, under the leaves around it, darkens by up to
// msOcclusion (bands' light), fading out toward the blob's outer shell. 0 (unset) none.
uniform float msOcclusion;
// The blob's side away from the sun shifts by msMacroShade instead (unset or 0: msMacroWeight), so the shaded side
// can go much darker while the lit side does not burn out.
uniform float msMacroShade;
float msMacro(vec3 world, vec3 sun) {
  return msMassBroadLight(world, sun, msMacroCentre, msMacroRadii, msMacroWeight, msMacroShade, msOcclusion);
}
// Highlights as one more band, above the top one: a leaf whose light (msLeafLight of its own normal from the leaf map)
// passes the highlight level is painted lime, the edge blended over a pixel like the other bands'. Each leaf has one
// normal, so whole leaves light, where the leaf map tips them nearest the sun. Lighter leaves (the map's tone, its
// diffuse) reach it a little sooner. amount 0 turns the band off.
vec3 msLeafPaint(vec3 band, float light, float tone, float amount) {
  return msMassLeafHighlight(band, light, tone, amount, msContrast);
}
// The bands with their edges blended over a pixel (w: the value's change across one, from fwidth), so no stair-steps.
vec3 msLeafBandAA(float t, float w) { return msMassLeafBandAA(t, w, msBands, msDeep); }
`;

/**
 * A flat-faced mesh prepared for the dome: unindexed, each corner carrying its face's normal, its barycentric
 * coordinate and, for each of the face's three edges (the one opposite each corner), the normal of the face across it
 * (the face's own where it has none).
 */
export function domeGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geometry = source.index ? source.toNonIndexed() : source.clone();
  const position = geometry.getAttribute("position");
  const count = position.count;
  const p = (i: number) => new THREE.Vector3().fromBufferAttribute(position, i);
  const key = (v: THREE.Vector3) => `${v.x.toFixed(5)},${v.y.toFixed(5)},${v.z.toFixed(5)}`;
  const normals: THREE.Vector3[] = [];
  const byEdge = new Map<string, number[]>();
  for (let f = 0; f < count / 3; f++) {
    const a = p(3 * f), b = p(3 * f + 1), c = p(3 * f + 2);
    normals.push(new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize());
    for (let e = 0; e < 3; e++) {
      const k1 = key(p(3 * f + e)), k2 = key(p(3 * f + (e + 1) % 3));
      const k = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
      byEdge.set(k, [...(byEdge.get(k) ?? []), f]);
    }
  }
  const face = new Float32Array(count * 3), bary = new Float32Array(count * 3);
  const edges = [new Float32Array(count * 3), new Float32Array(count * 3), new Float32Array(count * 3)];
  for (let f = 0; f < count / 3; f++) {
    for (let corner = 0; corner < 3; corner++) {
      const i = 3 * f + corner;
      normals[f].toArray(face, i * 3);
      bary[i * 3 + corner] = 1;
      for (let e = 0; e < 3; e++) {
        // The edge opposite corner e joins corners e+1 and e+2.
        const k1 = key(p(3 * f + (e + 1) % 3)), k2 = key(p(3 * f + (e + 2) % 3));
        const other = (byEdge.get(k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`) ?? []).find(g => g !== f);
        (other === undefined ? normals[f] : normals[other]).toArray(edges[e], i * 3);
      }
    }
  }
  geometry.setAttribute("aFace", new THREE.BufferAttribute(face, 3));
  geometry.setAttribute("aBary", new THREE.BufferAttribute(bary, 3));
  edges.forEach((values, e) => geometry.setAttribute(`aEdge${e}`, new THREE.BufferAttribute(values, 3)));
  return geometry;
}

/**
 * A smooth mesh (one with vertex normals, such as a canopy hull) prepared for `leafNormalMaterial`: its own normals are
 * already rounded, so the face and edge normals are the vertex normal and no edge bends it further.
 */
export function smoothGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geometry = source.index ? source.toNonIndexed() : source.clone();
  if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
  const normal = geometry.getAttribute("normal") as THREE.BufferAttribute;
  const count = normal.count;
  const values = new Float32Array(normal.array as ArrayLike<number>);
  geometry.setAttribute("aFace", new THREE.BufferAttribute(values, 3));
  for (let e = 0; e < 3; e++) geometry.setAttribute(`aEdge${e}`, new THREE.BufferAttribute(values, 3));
  geometry.setAttribute("aBary", new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  return geometry;
}

/**
 * A surface painted by the leaf normal map, for a mesh from `domeGeometry` or `smoothGeometry`. The face's normal bulges: flat in its
 * middle, curving within `band` (a share of the face) of an edge toward the mean of the two faces there, which both
 * faces reach at the edge (as the contour fuzz uses). The map is laid in the face's plane, `tile` meters a repeat, and
 * varied as the washroom concrete varies its images: irregular cells, each sampled at its own turn and offset (its
 * normals turned with it), so no repeat shows. Banded against `sun`.
 */
export function leafNormalMaterial(sun: THREE.Vector3, normalsMap: THREE.Texture, tile = 0.6, strength = 1, band = 0.35, screen = false, origin = new THREE.Vector3(), offset = 0.1): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      normalsMap: { value: normalsMap }, sun: { value: sun.clone().normalize() }, tile: { value: tile },
      strength: { value: strength }, offset: { value: offset }, band: { value: band },
      screen: { value: screen ? 1 : 0 }, origin: { value: origin.clone() }, highlight: { value: 1 },
    },
    vertexShader: /* glsl */`
attribute vec3 aFace;
attribute vec3 aBary;
attribute vec3 aEdge0;
attribute vec3 aEdge1;
attribute vec3 aEdge2;
varying vec3 vWorld;
varying vec3 vFace;
varying vec3 vBary;
varying vec3 vEdge0;
varying vec3 vEdge1;
varying vec3 vEdge2;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  mat3 m = mat3(modelMatrix);
  vFace = normalize(m * aFace);
  vEdge0 = normalize(m * aEdge0); vEdge1 = normalize(m * aEdge1); vEdge2 = normalize(m * aEdge2);
  vBary = aBary;
  gl_Position = projectionMatrix * viewMatrix * world;
}`,
    fragmentShader: /* glsl */`
uniform sampler2D normalsMap;
uniform vec3 sun;
uniform float tile;
uniform float strength;
uniform float offset;
uniform float band;
uniform float screen;
uniform vec3 origin;
uniform float highlight;
varying vec3 vWorld;
varying vec3 vFace;
varying vec3 vBary;
varying vec3 vEdge0;
varying vec3 vEdge1;
varying vec3 vEdge2;
${BAND_GLSL}
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + 1.0), f.x), f.y);
}
// The bulge: toward each edge, the face's normal bends to the mean of it and the face across, smoothly (a pillow).
vec3 bulge() {
  vec3 n = normalize(vFace);
  vec3 bent = n;
  float w0 = 1.0 - smoothstep(0.0, band, vBary.x), w1 = 1.0 - smoothstep(0.0, band, vBary.y), w2 = 1.0 - smoothstep(0.0, band, vBary.z);
  // Quadratic, so the face stays flat in its middle and turns fastest at its rim.
  w0 *= w0; w1 *= w1; w2 *= w2;
  bent += (normalize(n + normalize(vEdge0)) - n) * w0;
  bent += (normalize(n + normalize(vEdge1)) - n) * w1;
  bent += (normalize(n + normalize(vEdge2)) - n) * w2;
  return normalize(bent);
}
void main() {
  vec3 n = bulge();
  vec3 f = normalize(vFace);
  vec3 t = normalize(abs(f.z) < 0.95 ? cross(vec3(0.0, 0.0, 1.0), f) : cross(vec3(1.0, 0.0, 0.0), f)), b = cross(f, t);
  // The map's plane: the face's own, or (screen) one facing the camera through the plant's origin, so leaves are never
  // foreshortened and stay on the plant as the view turns.
  if (screen > 0.5) {
    vec3 view = normalize(cameraPosition - origin);
    t = normalize(cross(vec3(0.0, 0.0, 1.0), view) + vec3(1e-5, 0.0, 0.0));
    b = cross(view, t);
  }
  vec2 uv = vec2(dot(vWorld - origin, t), dot(vWorld - origin, b)) / tile;
  // Two copies of the map at their own turn, scale and offset, the upper laid over the lower stroke by stroke: a
  // stroke of the upper copy covers what is below wholly or not at all, so no leaf is cut and no repeat shows.
  // The lower copy everywhere; the upper copy's kept strokes over it, blended by their (filtered) coverage, so their
  // edges are smooth. Each copy's normal turns back by its own turn before blending.
  vec2 normalXY = vec2(0.0);
  float tone = 0.27;
  for (int k = 0; k < 2; k++) {
    float a = k == 0 ? 0.3 : 2.1, s = k == 0 ? 1.0 : 0.83;
    vec2 off = k == 0 ? vec2(0.0) : vec2(0.37, 0.61);
    mat2 turn = mat2(cos(a), sin(a), -sin(a), cos(a));
    vec4 c = texture2D(normalsMap, turn * uv * s + off);
    vec2 xy = c.rg * 2.0 - 1.0;
    xy = vec2(cos(a) * xy.x + sin(a) * xy.y, -sin(a) * xy.x + cos(a) * xy.y);
    float cover = k == 0 ? 1.0 : smoothstep(0.62, 0.9, c.a);
    normalXY = mix(normalXY, xy, cover);
    tone = mix(tone, c.b, cover);
  }
  vec3 m = vec3(normalXY, sqrt(max(0.0, 1.0 - dot(normalXY, normalXY))));
  vec4 leaf = vec4(0.0, 0.0, tone, 1.0);
  // The leaf's normal tips the bulging surface normal along the map's own axes.
  vec3 shaded = normalize(n * m.z + (t * m.x + b * m.y) * strength);
  float light = msLeafLight(shaded, sun, offset) + msMacro(vWorld, sun);
  vec3 paint = msLeafBandAA(light, fwidth(light)) * (0.78 + 0.3 * leaf.b);
  gl_FragColor = vec4(msLeafPaint(paint, light, leaf.b, highlight), 1.0);
  #include <colorspace_fragment>
}`,
  });
}
