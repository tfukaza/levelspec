import type { EditableLeafDraw } from "#render-engine/webgpu";
import { foliageImpostorGlsl } from "#render-engine";
import * as THREE from "three";
import { BATCH_INPUTS } from "../../generated/contracts/index.ts";
import type { SceneBatch, ScenePacket } from "../model/packet.ts";
import { preparedCanopyGeometry } from "./prepared-canopy-geometry.ts";
import { ANIME_SHADE_GLSL, ANIME_VERTEX_GLSL, coverageAlpha, crownShade, generator, type Crown } from "./anime-tree-crown.ts";
import { blurCanopyCards, canopyPaintStrength, sprigAtlasRgba, sprigAtlasSize, sprigGrid, sprigLength, sprigWidth } from "./canopy-paint.ts";

/**
 * Illustrated street canopy. Whorls of two-triangle cards rotate about their
 * length to face the camera. Each carries a sprig of seven or nine leaflets.
 * Occluded whorls take a wider brush and their neighbours' filtered pigment
 * and normals. The offline impostor normal bake keeps its geometric leaf stamp.
 */
export interface LeafOptions {
  /** A leaf's length in meters and its width over its length. */
  length?: number; width?: number;
  /** Leaves in a whorl: the fewest, and how many more at random. */
  whorl?: number; whorlMore?: number;
  /** The share of the open stations that carry highlight leaves. */
  glints?: number;
  seed?: number;
  /** `bake`: what the fragments write instead of a colour, for an impostor atlas (anime-tree-impostors.ts). */
  bake?: THREE.IUniform<number>;
}

let stamp: THREE.DataTexture | undefined;
function leafStamp(bytes: Uint8Array): THREE.DataTexture {
  const texture = new THREE.DataTexture(bytes, sprigAtlasSize, sprigAtlasSize);
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export async function prepareLeafStamp(load: () => Promise<ArrayBuffer>, signal: AbortSignal): Promise<void> {
  if (stamp) return;
  const bytes = await load();
  signal.throwIfAborted();
  if (bytes.byteLength !== sprigAtlasSize * sprigAtlasSize * 4) throw Error("Invalid prepared leaf coverage stamp.");
  stamp ??= leafStamp(new Uint8Array(bytes));
}

const VERTEX = /* glsl */`
attribute vec4 iOrigin;
attribute vec4 iAlong;
attribute vec4 iShade;
attribute vec3 iTone;
attribute vec3 iRim;
uniform float atKeep;
varying vec2 vUv;
varying vec2 vCoverageUv;
varying float vLight;
varying float vWarm;
varying float vPaint;
varying vec3 vNormal;
varying float vOcclusion;
varying vec3 vToCamera;
varying float vJitter;
${ANIME_SHADE_GLSL}
${ANIME_VERTEX_GLSL}
void main() {
  vec3 origin = (modelMatrix * vec4(iOrigin.xyz, 1.0)).xyz;
  origin += atSway(origin, iTone.y, 1.0);
  vec3 along = normalize(mat3(modelMatrix) * iAlong.xyz);
  vec3 toCamera = isOrthographic ? normalize(vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2])) : normalize(cameraPosition - origin);
  // The leaf turns about its length to face the camera: its width is always seen whole.
  vec3 across = msLeafAcross(along, toCamera);
  // Far off, a leaf is drawn larger: never shorter than a few pixels.
  // Far off, fewer leaves are drawn (atKeep, the share kept), each larger, so the crown keeps its fullness.
  float grow = max(inversesqrt(atKeep), atPixel(origin) * atMinimum.x / iOrigin.w);
  // A slight droop toward its tip, and a flutter there in the wind.
  vec3 tip = vec3(0.0, 0.0, -0.1 * position.y * position.y * iOrigin.w) + atSway(origin, iTone.y + 0.37, 0.6 * position.y);
  vUv = vec2(position.x + 0.5, position.y);
  vec2 extent = vec2(1.0);
  vCoverageUv = vUv;
#ifndef AT_SINGLE
  extent = vec2(${sprigWidth}, ${sprigLength});
  float brush = floor(iRim.z / ${canopyPaintStrength} * ${sprigGrid - 1}.0 + 0.5);
  float sprig = min(floor(iRim.y * ${sprigGrid}.0), ${sprigGrid - 1}.0);
  vCoverageUv = (vec2(brush, sprig) + vUv) / ${sprigGrid}.0;
#endif
  vec3 world = msLeafShape(origin, along, across, position.xy, vec2(iOrigin.w, iAlong.w), extent, grow, tip);
  vNormal = normalize(mat3(modelMatrix) * iShade.xyz);
  vOcclusion = iShade.w;
  vJitter = iTone.x;
  vLight = atGlint(atSeen(atLightValue(vNormal, iShade.w, iTone.x), vNormal, toCamera), iTone.z);
  // Seen from beneath, a cluster is not one dark mass: its core is dark, its rim lit (iRim.x: how far out the leaf is,
  // in its cluster's radii), and a few rim leaves catch the sun through them, warm.
  float below = smoothstep(0.0, -0.45, toCamera.z);
  float rim = iRim.x;
  float underside = 0.04 + 0.62 * pow(rim, 1.6) + (iTone.x - 0.5) * 0.18 - 0.22 * iShade.w;
  vLight = mix(vLight, clamp(underside, 0.0, 1.0), below * 0.85);
  vWarm = below * rim * rim * step(0.8, iRim.y) * clamp(sun.z * 1.6, 0.0, 1.0);
  vPaint = iRim.z * (1.0 - smoothstep(0.4, 0.7, vLight));
  vToCamera = toCamera;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

const FRAGMENT = /* glsl */`
uniform float atBake;
uniform sampler2D atCoverage;
uniform bool atUseCoverage;
varying vec2 vUv;
varying vec2 vCoverageUv;
varying float vLight;
varying vec3 vNormal;
varying float vOcclusion;
varying vec3 vToCamera;
varying float vJitter;
varying float vWarm;
varying float vPaint;
${ANIME_SHADE_GLSL}
${foliageImpostorGlsl}
void main() {
#ifdef AT_DEPTH
#ifndef AT_SINGLE
  if (texture2D(atCoverage, vCoverageUv).a < 0.5) discard;
#endif
  gl_FragColor = vec4(1.0);
#else
  // Within the leaf: a lighter tip, a darker half, a broad soft midrib.
  float inside = (vUv.y - 0.5) * 0.07;
#ifdef AT_SINGLE
  inside -= step(0.5, vUv.x) * 0.04 + (1.0 - smoothstep(0.03, 0.12, abs(vUv.x - 0.5))) * 0.07;
#endif
  inside *= 1.0 - vPaint;
  if (atBake > 0.5) {
    // An impostor's texels: the light's normal in the view's frame and the leaf's own shift of light, or its occlusion.
    vec3 n = normalize(mat3(viewMatrix) * vNormal);
#ifdef AT_SINGLE
    float tone = msImpostorBladePigment(vUv, vJitter, vPaint);
#else
    float tone = clamp(vJitter + inside * 2.0, 0.0, 1.0);
#endif
    gl_FragColor = atBake < 1.5 ? vec4(n.xy * 0.5 + 0.5, tone, 1.0) : vec4(vOcclusion, n.z * 0.5 + 0.5, 0.0, 1.0);
    return;
  }
  vec3 colour = atRampColour(clamp(vLight + inside, 0.0, 1.0), vPaint);
  colour = mix(colour, atRamp[6] * vec3(1.06, 1.0, 0.78), vWarm * 0.8);
  vec4 stamp = texture2D(atCoverage, vCoverageUv);
  float coverage = stamp.a;
  if (coverage < (atUseCoverage ? 0.02 : 0.5)) discard;
  // A broad feather spans many pixels, but 4x MSAA has only five coverage
  // values. Distribute adjacent levels between pixels so it reads as a wash.
  if (atUseCoverage && coverage < 0.98) {
    float noise = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
    coverage = clamp(coverage + 0.24 * (noise - 0.5), 0.0, 1.0);
  }
  gl_FragColor = vec4(atBackLight(colour * stamp.rgb, vNormal, vToCamera, vOcclusion), atUseCoverage ? coverage : 1.0);
  #include <colorspace_fragment>
#endif
}`;

/** The leaves of `crown` as one instanced mesh (named `anime/leaves`); `uniforms` are `animeUniforms`. */
export function animeLeaves(crown: Crown, uniforms: Record<string, THREE.IUniform>, options: LeafOptions = {}): THREE.Mesh {
  const length = (options.length ?? 0.3) * crown.scale, widthShare = options.width ?? 0.4;
  const whorl = options.whorl ?? 5, whorlMore = options.whorlMore ?? 3, glints = options.glints ?? 0;
  const random = generator(options.seed ?? 29);
  const between = (a: number, b: number) => a + (b - a) * random();
  const origins: number[] = [], alongs: number[] = [], shades: number[] = [], tones: number[] = [], rims: number[] = [];
  const up = new THREE.Vector3(0, 0, 1), axis = new THREE.Vector3(), u = new THREE.Vector3(), w = new THREE.Vector3(), d = new THREE.Vector3(), middle = new THREE.Vector3(), foot = new THREE.Vector3();
  // `buried`: how far the leaf lies under its own whorl's other leaves, as occlusion.
  const leaf = (from: THREE.Vector3, size: number, width: number, cluster: Crown["clusters"][number], phase: number, boost: number, buried = 0) => {
    middle.copy(from).addScaledVector(d, 0.5 * size);
    const shade = crownShade(crown, cluster, middle);
    // A leaf reaching toward the light is lit a little more than its place alone says.
    shade.normal.addScaledVector(d, 0.3).normalize();
    origins.push(from.x + d.x * 0.03 * size, from.y + d.y * 0.03 * size, from.z + d.z * 0.03 * size, size);
    alongs.push(d.x, d.y, d.z, width);
    shades.push(shade.normal.x, shade.normal.y, shade.normal.z, Math.min(1, boost > 0 ? shade.occlusion * 0.6 : shade.occlusion + buried));
    tones.push(random(), phase, boost);
    // How far out in its cluster the leaf is (flat, in the cluster's radii), and whether it catches the sun from beneath.
    rims.push(Math.min(1, Math.hypot((middle.x - cluster.centre.x) / cluster.radii.x, (middle.y - cluster.centre.y) / cluster.radii.y)), random(), 0);
  };
  for (const station of crown.stations) {
    const cluster = crown.clusters[station.cluster];
    // The whorl opens along the twig, leaning out of its cluster and upward, with a turn of its own.
    axis.copy(station.direction).multiplyScalar(0.55).addScaledVector(station.normal, 0.6).addScaledVector(up, 0.25)
      .add(new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(0.7)).normalize();
    u.crossVectors(axis, Math.abs(axis.z) < 0.9 ? up : new THREE.Vector3(1, 0, 0)).normalize();
    w.crossVectors(axis, u);
    const count = whorl + Math.floor(random() * (whorlMore + 1)), turn = random() * Math.PI * 2, phase = random();
    // A third of them are fans: their leaves to one side only, lying flatter.
    const fan = random() < 0.35, sweep = fan ? between(0.4, 0.6) : 1, big = between(0.8, 1.2);
    for (let k = 0; k <= count; k++) {
      // The last leaf stands at the whorl's tip, along its axis.
      const terminal = k === count;
      const azimuth = turn + (k + between(-0.35, 0.35)) / count * Math.PI * 2 * sweep, tilt = terminal ? between(0, 0.35) : between(fan ? 1.0 : 0.7, 1.5);
      d.copy(axis).multiplyScalar(Math.cos(tilt)).addScaledVector(u, Math.cos(azimuth) * Math.sin(tilt)).addScaledVector(w, Math.sin(azimuth) * Math.sin(tilt));
      d.z -= between(0.02, 0.25); d.normalize();
      const size = length * big * between(0.65, 1.3) * (terminal ? 0.9 : 1);
      leaf(station.position, size, size * widthShare * between(0.7, 1.3), cluster, phase, 0, terminal ? 0 : 0.08 + 0.26 * random());
    }
    if (random() < glints && station.occlusion < 0.4 && station.normal.z > 0.25) {
      // Highlights: two or three small leaves standing above the whorl.
      for (let k = 0, some = 2 + Math.floor(random() * 2); k < some; k++) {
        d.copy(station.normal).multiplyScalar(0.6).addScaledVector(axis, 0.5).add(new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(1.1)).normalize();
        foot.copy(station.position).addScaledVector(station.normal, 0.45 * length).add(new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(0.5 * length));
        const size = length * between(0.5, 0.75);
        leaf(foot, size, size * widthShare * between(0.8, 1.2), cluster, phase, between(0.2, 0.34));
      }
    }
  }
  if (!options.bake) {
    blurCanopyCards(origins, shades, tones, length).forEach((weight, i) => { rims[i * 3 + 2] = weight; });
  }
  // Instances in a random order, so that the first so many of them are an even thinning of the crown: far off, only
  // they are drawn (see `FAR_LEAVES`).
  const count = tones.length / 3, order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const shuffled = (values: number[], size: number) => { const out = new Float32Array(values.length); order.forEach((from, to) => out.set(values.slice(from * size, from * size + size), to * size)); return out; };
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(options.bake
    ? [0, 0, 0, 0.44, 0.26, 0, 0.36, 0.62, 0, 0, 1, 0, -0.36, 0.62, 0, -0.44, 0.26, 0]
    : [-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  geometry.setIndex(options.bake ? [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5] : [0, 1, 2, 0, 2, 3]);
  geometry.setAttribute("iOrigin", new THREE.InstancedBufferAttribute(shuffled(origins, 4), 4));
  geometry.setAttribute("iAlong", new THREE.InstancedBufferAttribute(shuffled(alongs, 4), 4));
  geometry.setAttribute("iShade", new THREE.InstancedBufferAttribute(shuffled(shades, 4), 4));
  geometry.setAttribute("iTone", new THREE.InstancedBufferAttribute(shuffled(tones, 3), 3));
  geometry.setAttribute("iRim", new THREE.InstancedBufferAttribute(shuffled(rims, 3), 3));
  return leafDraw(geometry, count, crown.centre.clone(), uniforms, options.bake);
}

/** Bind the same camera-facing leaf shader to the compiler's prepared draw rows. */
export function preparedLeafGeometry(packet: ScenePacket, batch: SceneBatch): THREE.InstancedBufferGeometry {
  const input = BATCH_INPUTS.instance;
  return preparedCanopyGeometry(packet, batch, {
    iOrigin: ["translation", input.partLength], iAlong: [input.axisDirection, input.partWidth], iShade: [input.shadeNormal, input.occlusion],
    iTone: [input.pigmentVariation, input.windPhase, input.glint], iRim: [input.rimFraction, input.variation, input.brushWeight],
  });
}

export function preparedAnimeLeaves(packet: ScenePacket, batch: SceneBatch, centre: THREE.Vector3,
  uniforms: Record<string, THREE.IUniform>, bake?: THREE.IUniform<number>): THREE.Mesh {
  const mesh = leafDraw(preparedLeafGeometry(packet, batch), batch.instanceCount, centre, uniforms, bake);
  mesh.userData.animeTree.prepared = true;
  return mesh;
}

const editableDraws = new WeakMap<THREE.Mesh, EditableLeafDraw>();

export function editableLeafDraw(mesh: THREE.Mesh): EditableLeafDraw | undefined { return editableDraws.get(mesh); }

function leafDraw(geometry: THREE.InstancedBufferGeometry, count: number, centre: THREE.Vector3,
  uniforms: Record<string, THREE.IUniform>, bake?: THREE.IUniform<number>): THREE.Mesh {
  geometry.instanceCount = count;
  const keep = { value: 1 };
  const all = { ...uniforms, atBake: bake ?? { value: 0 }, atKeep: keep,
    atCoverage: { value: bake ? null : (stamp ??= leafStamp(sprigAtlasRgba())) }, atUseCoverage: { value: false } };
  const defines = bake ? { AT_SINGLE: 1 } : {};
  const material = new THREE.ShaderMaterial({ uniforms: all, vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.DoubleSide, defines, alphaToCoverage: !bake });
  if (!bake) coverageAlpha(material);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "anime/leaves";
  mesh.customDepthMaterial = new THREE.ShaderMaterial({ uniforms: all, vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.DoubleSide, defines: { ...defines, AT_DEPTH: 1 } });
  // The view's camera sets how many leaves are drawn, by its distance from the crown (the sun's shadow pass, drawn with
  // its orthographic camera, keeps what the view last drew).
  const selectView = (camera: THREE.Camera) => {
    if (!(camera as THREE.PerspectiveCamera).isPerspectiveCamera || bake) return;
    const share = farShare(camera.position.distanceTo(centre));
    keep.value = share;
    geometry.instanceCount = Math.max(1, Math.ceil(count * share));
  };
  const antialias = new WeakMap<THREE.WebGLRenderer, boolean>();
  mesh.onBeforeRender = (renderer, _scene, camera) => {
    const target = renderer.getRenderTarget();
    if (!target && !antialias.has(renderer)) antialias.set(renderer, !!renderer.getContextAttributes().antialias);
    all.atUseCoverage.value = target ? target.samples > 1 : antialias.get(renderer)!;
    selectView(camera);
  };
  if (!bake && all.atCoverage.value) editableDraws.set(mesh, {
    family: "leaf", uniforms, selectView, keep, stamp: all.atCoverage.value,
    extent: [sprigWidth, sprigLength], grid: sprigGrid, brushStrength: canopyPaintStrength,
  });
  mesh.userData.animeTree = { instances: count, triangles: count * (bake ? 4 : 2) };
  return mesh;
}

/**
 * Far leaves: within `near` meters of the crown every leaf is drawn; beyond, the share drawn falls as (near / distance)
 * to the power `falloff`, to no less than `least`, the kept leaves growing by its inverse square root.
 */
export const FAR_LEAVES = { near: 25, falloff: 1.5, least: 0.25 } as const;
function farShare(distance: number): number {
  return distance <= FAR_LEAVES.near ? 1 : Math.max(FAR_LEAVES.least, (FAR_LEAVES.near / distance) ** FAR_LEAVES.falloff);
}
