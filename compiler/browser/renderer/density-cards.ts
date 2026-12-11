import * as THREE from "three";
import type { DensityRows } from "../runtime/painted-mass.ts";
import { BAND_GLSL } from "./leaf-normals.ts";
import { type DensityField, gradient, outward, sampleDensity } from "./leaf-density.ts";
import { foliageAtlasLoader, paintFoliageAtlas, prefetchFoliageAtlas, type PaintFoliageAtlas } from "./foliage-atlas.ts";
import { BRANCH_CARD_ATLAS } from "../../generated/contracts/index.ts";

/**
 * Density cards (prototype): leaf cards through the foliage below the painted core (leaf-density.ts), so the plant
 * thins from its solid mass through looser leaves to single shoots instead of ending at the core's outline.
 *
 * Candidate points on a jittered grid through the field are kept by how dense the field is there: many near the core,
 * few at the faint rim, none in empty air or deep inside the core (where nothing would show). A card's look follows the
 * density too: the dense atlas cards near the core, sparse ones further out, each smaller as the field thins. Every
 * card faces the camera, turned by its own angle, and is shaded as the core is: the field's outward normal (its falling
 * gradient) tipped by the surface's own leaf map at the card's world position, so light carries on from the core into
 * the loose leaves around it.
 */
export interface DensityCardOptions {
  /** The core's level (a share of the field's `full`): cards fill the field below it. */
  level: number;
  /** Below this share of `full` the field is empty air. */
  floor?: number;
  /** Meters between candidate points. */
  spacing?: number;
  /** Share of candidates kept at the core's level; fewer as the field thins. */
  keep?: number;
  /** Card size at the core, meters; smaller toward the rim. */
  size?: number;
  /** Above `level` by this share, candidates are inside the core and dropped (a little over 1 lets cards straddle it). */
  inside?: number;
  /**
   * How much a card turns to face the camera: 1 always facing it (a billboard), 0 fixed in the world at its own
   * orientation (a game tree's card: it keeps its place as the view turns and goes thin edge-on), between a blend.
   */
  facing?: number;
  /**
   * Hybrid: with a branch card atlas (branch-cards.ts), the sparser cards are branchlets instead of round sparse
   * clumps, rooted at their point and reaching out of the foliage (drooping a little), `branchSize` meters long, a
   * `branchKeep` share of them kept (being bigger, fewer are needed), and shaded by their own leaves' normals.
   */
  branches?: THREE.Texture;
  branchSize?: number;
  branchKeep?: number;
  /**
   * The plant's leafy twigs (flat `[x, y, z, ...]` per twig, from its base toward its tip): a branchlet points the way
   * its nearest twig grows there, so the sprays follow the branches they hang from.
   */
  twigs?: number[][];
  /**
   * How much the denser (non-spray) cards face the camera, apart from `facing` (the sprays'): 1, a plain billboard
   * shaded by the foliage's normal alone, keeps the dense foliage's bands calm.
   */
  denseFacing?: number;
  /**
   * How strongly the denser cards' own leaf tilts and the leaf map move a leaf across the bands (1 fully, as the
   * sprays); lower keeps the dense foliage's light and shade in broad masses from its overall form.
   */
  denseDetail?: number;
  /**
   * A smoother field (the same sites, a wider kernel) by which a card's tier is chosen, so the tiers spread over a
   * wider band than the painted core's own falloff; without it, the field itself.
   */
  tierField?: DensityField;
  /**
   * A smoother field whose outward direction lights the cards (their orientation still follows the field and twigs),
   * so light and shade follow the plant's broad form and not the bumps of single clusters.
   */
  shadeField?: DensityField;
  /** With shadeField: the share of the field's own (bumpier) outward kept in a card's light, 0 to 1. */
  shadeMix?: number;
  /** A random tilt of each card's light normal (length of a random offset added before normalizing), 0 none. */
  shadeJitter?: number;
  /** Sprays' length against the family's, and how far (a share of their length) their roots sink into the foliage. */
  sprayScale?: number;
  tuck?: number;
  /** With the family: the denser cards are round family cards (true) or the original lobed clump cards (false). */
  roundFamily?: boolean;
  /** With the family: the round cards' size against a spray's of the same kind, and the share of them kept. */
  roundSize?: number;
  roundKeep?: number;
  /**
   * Variety (all off by default, as the milestone's cards): `shapes`, the share of the denser cards that are not round
   * but lie flat and wide (aspect 1.4 to 2.2, a small tilt, as a spray of leaves along a limb); `variation` (0 to 1),
   * how much cards differ in size, with half of them mirrored; `sparkles`, tiny bright leaf cards per denser card
   * toward the foliage's outside (`sparkleSize` meters), drawn only where the light is high, so lit clumps sparkle.
   */
  shapes?: number;
  variation?: number;
  sparkles?: number;
  sparkleSize?: number;
  seed?: number;
  sun: THREE.Vector3;
  leafMap: { texture: THREE.Texture; tile: number; origin: THREE.Vector3; strength?: number; offset?: number };
}

let branchTexture: THREE.DataTexture | undefined;
const [BRANCH_COLUMNS, BRANCH_ROWS] = BRANCH_CARD_ATLAS.grid;
const BRANCH_WIDTH = BRANCH_COLUMNS * BRANCH_CARD_ATLAS.cellSize;
const BRANCH_HEIGHT = BRANCH_ROWS * BRANCH_CARD_ATLAS.cellSize;
const BRANCH_BYTES = BRANCH_WIDTH * BRANCH_HEIGHT * 4;
const branchGroupCells = BRANCH_CARD_ATLAS.rowFamilies.length * BRANCH_COLUMNS;
const [smallBranch, mediumBranch, largeBranch] = BRANCH_CARD_ATLAS.lengths.map((_, family) => ({
  cells: (BRANCH_CARD_ATLAS.rowFamilies.filter(row => row === family).length * BRANCH_COLUMNS).toFixed(1),
  start: (BRANCH_CARD_ATLAS.rowFamilies.findIndex(row => row === family) * BRANCH_COLUMNS).toFixed(1),
}));
export const massBranchAtlas = { columns: BRANCH_COLUMNS, rows: BRANCH_ROWS, groupCells: branchGroupCells,
  families: [smallBranch, mediumBranch, largeBranch].map(({ start, cells }) => ({ start: Number(start), cells: Number(cells) })) };

const branchAtlas = foliageAtlasLoader(() => {
  const url = new URL("../../crates/asset-kernels/src/treespec/looks/canopy/assets/branch-card-atlas.bin", import.meta.url);
  return prefetchFoliageAtlas(url, BRANCH_BYTES);
});

export async function branchCardTexturesReady(paint?: PaintFoliageAtlas): Promise<void> {
  const texture = branchTexture;
  if (!texture) return;
  await branchAtlas.ready(paint, async packed => {
    const data = await packed ?? await paintFoliageAtlas(paint, { kind: "branch" }, BRANCH_BYTES)
      ?? (await import("./branch-cards.ts")).branchFamilyAtlas().data;
    (texture.image as { data: Uint8Array }).data = data;
    texture.needsUpdate = true;
  });
}

/** The mipmapped texture of branch sprays and two densities of crown cards. */
export function branchCardTexture(): THREE.DataTexture {
  if (!branchTexture) {
    branchTexture = new THREE.DataTexture(new Uint8Array(BRANCH_BYTES), BRANCH_WIDTH, BRANCH_HEIGHT, THREE.RGBAFormat, THREE.UnsignedByteType);
    branchTexture.magFilter = THREE.LinearFilter;
    branchTexture.minFilter = THREE.LinearMipmapLinearFilter;
    branchTexture.generateMipmaps = true;
    branchTexture.needsUpdate = true;
  }
  branchAtlas.prefetch();
  return branchTexture;
}

function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function scatterDensityCards(field: DensityField, options: DensityCardOptions): DensityRows {
  const { level, floor = 0.1, spacing = 0.18, keep = 0.9, inside = 1.12, seed = 3,
    branches, branchSize = 0.75, branchKeep = 0.9, twigs = [], roundSize = 0.7, roundKeep = 0.6, roundFamily = true,
    tierField, shadeField, sprayScale = 0.75, tuck = 0.3, shadeMix = 0, shadeJitter = 0, shapes = 0, sparkles = 0, sparkleSize = 0.14 } = options;
  // The variety's own stream, so turning it on moves no card.
  const extra = generator(seed * 57 + 5);
  // Per card: its width and height against a round card's, and 1 for a sparkle.
  const forms: number[] = [];
  // Its own stream, so the jitter never moves the cards.
  const jitter = generator(seed * 31 + 17);
  const shade = (q: THREE.Vector3, n: THREE.Vector3) => {
    const s = shadeField ? outward(shadeField, q, n).lerp(n, shadeMix).normalize() : n.clone();
    const j = new THREE.Vector3(jitter() - 0.5, jitter() - 0.5, jitter() - 0.5).multiplyScalar(2 * shadeJitter);
    return s.add(j).normalize();
  };
  // Every twig's points with the way it grows there, bucketed by cell for the nearest lookup.
  const twigCell = 0.5, twigPoints = new Map<string, { p: THREE.Vector3; d: THREE.Vector3 }[]>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / twigCell)},${Math.floor(y / twigCell)},${Math.floor(z / twigCell)}`;
  for (const flat of twigs) {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i + 2 < flat.length; i += 3) pts.push(new THREE.Vector3(flat[i], flat[i + 1], flat[i + 2]));
    for (let i = 0; i < pts.length; i++) {
      const d = pts[Math.min(i + 1, pts.length - 1)].clone().sub(pts[Math.max(i - 1, 0)]);
      if (d.lengthSq() < 1e-10) continue;
      const k = key(pts[i].x, pts[i].y, pts[i].z);
      if (!twigPoints.has(k)) twigPoints.set(k, []);
      twigPoints.get(k)!.push({ p: pts[i], d: d.normalize() });
    }
  }
  // The nearest twig point within 0.6 m: where on it, and the way it grows there.
  const nearestTwig = (q: THREE.Vector3): { p: THREE.Vector3; d: THREE.Vector3 } | null => {
    let best: { p: THREE.Vector3; d: THREE.Vector3 } | null = null, bestD = 0.36;
    const cx = Math.floor(q.x / twigCell), cy = Math.floor(q.y / twigCell), cz = Math.floor(q.z / twigCell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const t of twigPoints.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
        const d = t.p.distanceToSquared(q);
        if (d < bestD) { bestD = d; best = t; }
      }
    }
    return best;
  };
  const kinds: number[] = [];
  const random = generator(seed);
  const centres: number[] = [], normals: number[] = [], randoms: number[] = [], looks: number[] = [];
  const planes: number[] = [], axes: number[] = [];
  const lo = field.origin, span = field.dims.map(d => (d - 1) * field.cell);
  const steps = span.map(s => Math.floor(s / spacing));
  const p = new THREE.Vector3();
  const middle = new THREE.Vector3(lo.x + span[0] / 2, lo.y + span[1] / 2, lo.z + span[2] / 2);
  for (let z = 0; z < steps[2]; z++) for (let y = 0; y < steps[1]; y++) for (let x = 0; x < steps[0]; x++) {
    p.set(lo.x + (x + random()) * spacing, lo.y + (y + random()) * spacing, lo.z + (z + random()) * spacing);
    const share = sampleDensity(field, p) / field.full;
    if (share < floor || share > level * inside) continue;
    // How far from air to the core this point is, 0 to 1.
    const depth = Math.min(1, (share - floor) / (level - floor));
    // Kept on an eased ramp, so the cards thin out gradually toward the rim, where the twig strips take over, with no
    // step where they stop.
    const ramp = depth * depth * (3 - 2 * depth);
    if (random() > keep * Math.pow(ramp, 1.3)) continue;
    const n = gradient(field, p).negate();
    if (n.lengthSq() < 1e-12) n.subVectors(p, middle);
    n.normalize();
    // With the family, three tiers that blend into each other with the density, picked at random by overlapping
    // weights: full round cards in the core, open round ones (leaves missing, thinning to their rim) between, and
    // sprays on the twigs at the rim. Without it, dense cards near the core and sparse toward the rim.
    let tier: number;
    if (branches) {
      const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
      // The tier's depth, from the smoother field when there is one.
      const td = tierField ? Math.min(1, Math.max(0, (sampleDensity(tierField, p) / tierField.full - floor) / (level - floor))) : depth;
      const wDense = smooth(0.5, 0.95, td), wSpray = 1 - smooth(0.05, 0.5, td);
      const wMid = Math.max(0, 1 - wDense - wSpray), r = random() * (wDense + wMid + wSpray);
      tier = r < wDense ? 0 : r < wDense + wMid ? 1 : 2;
    } else tier = random() > Math.min(1, Math.max(0, (depth - 0.25) / 0.5)) ? 2 : 0;
    const sparse = tier === 2 ? 1 : 0;
    // A spray grows from a twig: its root on the nearest one (none near: no card), so none floats in the air.
    if (sparse && branches && random() > branchKeep) continue;
    const twig = sparse && branches ? nearestTwig(p) : null;
    if (sparse && branches && !twig) continue;
    if (twig) p.copy(twig.p);
    // Its size by the density: large in the fuller foliage, medium, small at the faint rim (blended at random). Kinds:
    // 0 to 2 sprays, 3 to 5 full round cards, 6 to 8 open round ones; -1 an original lobed clump card (no family, or
    // roundFamily off).
    const size3 = Math.min(2, Math.max(0, Math.floor(depth * 3 + (random() - 0.5) * 0.9)));
    const family = branches && (twig || roundFamily);
    const kind = family ? (twig ? size3 : (tier === 0 ? 3 : 6) + size3) : -1;
    // A round card fills its circle, so it is drawn smaller than a spray and fewer are kept, or they bury the branches
    // and sprays; an open one a little larger, its leaves farther apart.
    if (family && !twig && random() > roundKeep) continue;
    const length = branchSize * BRANCH_CARD_ATLAS.lengths[size3] * (twig ? sprayScale : roundSize * (tier === 1 ? 1.15 : 1));
    kinds.push(kind, family ? length : 0);
    centres.push(p.x, p.y, p.z);
    { const s = shade(p, n); normals.push(s.x, s.y, s.z); }
    let plane: THREE.Vector3, up: THREE.Vector3;
    if (sparse && branches) {
      // A branchlet lies along the way out of the foliage, sagging a little: its up is that way, and its plane holds
      // it, turned about it at random but mostly lying flat (its normal toward the sky), as a spray carries its leaves.
      // A spray grows on with its twig: it points the way the nearest twig grows (or, with none near, out from the
      // trunk and out of the foliage), a little outward still, and sags under its leaves.
      const radial = new THREE.Vector3(p.x - middle.x, p.y - middle.y, 0);
      if (radial.lengthSq() > 1e-8) radial.normalize();
      up = (twig ? twig.d.clone().addScaledVector(n, 0.35) : n.clone().addScaledVector(radial, 0.6))
        .addScaledVector(new THREE.Vector3(0, 0, 1), -0.7 - 0.2 * random()).normalize();
      // Tucked in: the root sinks back into the foliage, so the spray reaches out of the mass rather than standing off it.
      const back = up.clone().multiplyScalar(-tuck * length);
      for (let a = 0; a < 3; a++) centres[centres.length - 3 + a] += back.getComponent(a);
      // Its leaves face the sky, as a spray holds them to the light: the card's plane is the one through its direction
      // whose normal is nearest up, rolled a little at random about its direction.
      plane = new THREE.Vector3(0, 0, 1).projectOnPlane(up);
      if (plane.lengthSq() < 1e-6) plane.copy(radial.lengthSq() > 0 ? radial : new THREE.Vector3(1, 0, 0)).projectOnPlane(up);
      plane.normalize().applyAxisAngle(up, (random() - 0.5) * 0.9);
    } else {
      // The card's own orientation in the world, as a game tree's cards have: its plane faces out of the foliage with
      // a random tilt, its up roughly against gravity, turned a little at random about its normal.
      plane = n.clone().add(new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(1.4)).normalize();
      up = new THREE.Vector3(0, 0, 1).projectOnPlane(plane);
      if (up.lengthSq() < 1e-6) up.set(1, 0, 0).projectOnPlane(plane);
      up.normalize().applyAxisAngle(plane, (random() - 0.5) * 1.4);
    }
    planes.push(plane.x, plane.y, plane.z);
    axes.push(up.x, up.y, up.z);
    randoms.push(random());
    looks.push(sparse + 0.5 * (0.65 + 0.35 * depth));
    if (!twig && shapes > 0 && extra() < shapes) {
      const aspect = 1.4 + 0.8 * extra();
      forms.push(1.1 * Math.sqrt(aspect), 1 / Math.sqrt(aspect), 0);
      // A wide card lies along its limb: the way the nearest twig grows (or, with none near, out from the trunk), flatter
      // than the twig rises, kept in place of its plane (the vertex stage lays it into the picture).
      const limb = nearestTwig(p)?.d.clone() ?? new THREE.Vector3(p.x - middle.x, p.y - middle.y, 0);
      limb.z *= 0.4;
      if (limb.lengthSq() > 1e-8) { limb.normalize(); planes.splice(planes.length - 3, 3, limb.x, limb.y, limb.z); }
    } else forms.push(1, 1, 0);
    // Sparkles: tiny cards a little out of the foliage from a denser card near its outside.
    if (family && !twig && sparkles > 0 && depth < 0.8) for (let k = extra() < sparkles % 1 ? Math.ceil(sparkles) : Math.floor(sparkles); k > 0; k--) {
      const q = p.clone().addScaledVector(n, 0.1 + 0.12 * extra()).add(new THREE.Vector3(extra() - 0.5, extra() - 0.5, extra() - 0.5).multiplyScalar(0.3));
      kinds.push(6, sparkleSize * (0.8 + 0.5 * extra()));
      centres.push(q.x, q.y, q.z);
      normals.push(...normals.slice(-3));
      planes.push(plane.x, plane.y, plane.z);
      axes.push(up.x, up.y, up.z);
      randoms.push(extra());
      looks.push(0.5);
      forms.push(1, 1, 1);
    }
  }
  // A spray on the end of every leafy twig, rooted three quarters along it and growing on its way, so no twig ends
  // in a bare stub past the foliage.
  if (branches) for (const flat of twigs) {
    const count = Math.floor(flat.length / 3);
    if (count < 3) continue;
    const point = (i: number) => new THREE.Vector3(flat[i * 3], flat[i * 3 + 1], flat[i * 3 + 2]);
    const root = point(Math.round((count - 1) * 0.6)), tip = point(count - 1);
    const along = tip.clone().sub(point(count - 2));
    if (along.lengthSq() < 1e-10 || tip.distanceTo(point(0)) < 0.3) continue;
    along.normalize();
    const n = gradient(field, root).negate();
    if (n.lengthSq() < 1e-12) n.subVectors(root, middle);
    n.normalize();
    const up = along.clone().addScaledVector(n, 0.25).addScaledVector(new THREE.Vector3(0, 0, 1), -0.6 - 0.2 * random()).normalize();
    const plane = new THREE.Vector3(0, 0, 1).projectOnPlane(up);
    if (plane.lengthSq() < 1e-6) plane.set(1, 0, 0).projectOnPlane(up);
    plane.normalize().applyAxisAngle(up, (random() - 0.5) * 0.9);
    const size3 = random() < 0.6 ? 1 : 0;
    const length = branchSize * BRANCH_CARD_ATLAS.lengths[size3] * sprayScale;
    kinds.push(size3, length);
    root.addScaledVector(up, -tuck * length);
    centres.push(root.x, root.y, root.z);
    { const s = shade(root, n); normals.push(s.x, s.y, s.z); }
    planes.push(plane.x, plane.y, plane.z);
    axes.push(up.x, up.y, up.z);
    randoms.push(random());
    looks.push(1 + 0.5 * 0.65);
    forms.push(1, 1, 0);
  }
  return {
    aCentre: new Float32Array(centres), aNormal: new Float32Array(normals), aRandom: new Float32Array(randoms), aLook: new Float32Array(looks),
    aPlane: new Float32Array(planes), aAxis: new Float32Array(axes), aKind: new Float32Array(kinds), aForm: new Float32Array(forms),
  };
}

export function densityCards(field: DensityField | undefined, cards: THREE.Texture, options: DensityCardOptions, prepared?: DensityRows): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
  const { size = 0.55, facing = 0.5, sun, leafMap, branches, branchSize = 0.75, denseFacing = 1, denseDetail = 1, variation = 0 } = options;
  if (!prepared && !field) throw Error("Density cards need a field or prepared rows.");
  const rows = prepared ?? scatterDensityCards(field!, options);
  const quad = new THREE.PlaneGeometry(1, 1);
  const instanced = new THREE.InstancedBufferGeometry();
  instanced.index = quad.index;
  instanced.setAttribute("position", quad.getAttribute("position"));
  instanced.setAttribute("uv", quad.getAttribute("uv"));
  const widths = { aCentre: 3, aNormal: 3, aRandom: 1, aLook: 1, aPlane: 3, aAxis: 3, aKind: 2, aForm: 3 } as const;
  for (const name of Object.keys(widths) as (keyof DensityRows)[]) instanced.setAttribute(name, new THREE.InstancedBufferAttribute(rows[name], widths[name]));
  instanced.instanceCount = rows.aRandom.length;
  const material = new THREE.ShaderMaterial({
    uniforms: {
      cards: { value: cards }, size: { value: size }, sun: { value: sun.clone().normalize() }, facing: { value: facing },
      branches: { value: branches ?? cards }, hybrid: { value: branches ? 1 : 0 }, branchSize: { value: branchSize },
      denseFacing: { value: branches ? denseFacing : facing }, denseDetail: { value: denseDetail },
      leafMap: { value: leafMap.texture }, mapTile: { value: leafMap.tile }, mapOrigin: { value: leafMap.origin.clone() },
      mapStrength: { value: leafMap.strength ?? 1 }, offset: { value: leafMap.offset ?? 0.1 }, highlight: { value: 1 },
      variation: { value: variation },
    },
    vertexShader: /* glsl */`
attribute vec3 aCentre;
attribute vec3 aNormal;
attribute float aRandom;
attribute float aLook;
attribute vec3 aPlane;
attribute vec3 aAxis;
attribute vec2 aKind;
attribute vec3 aForm;
varying float vKind;
varying float vSpark;
uniform float variation;
uniform vec3 sun;
uniform float size;
uniform float facing;
uniform float hybrid;
uniform float branchSize;
uniform float denseFacing;
varying float vFacing;
varying vec2 vUv;
varying float vRandom;
varying float vSparse;
varying vec3 vNormal;
varying vec3 vWorld;
varying vec3 vCard;
varying vec3 vSideAxis;
varying vec3 vUpAxis;
void main() {
  vec3 centre = (modelMatrix * vec4(aCentre, 1.0)).xyz;
  vec3 view = normalize(cameraPosition - centre);
  vSparse = floor(aLook);
  // A branch card (the hybrid's sparse cards) keeps its up the way out of the foliage, also as it faces the camera.
  bool branch = hybrid > 0.5 && vSparse > 0.5;
  vec3 plane = normalize(mat3(modelMatrix) * aPlane), upW = normalize(mat3(modelMatrix) * aAxis);
  // The camera's axes and the card's own, blended by facing. The card's are turned (a half turn in its plane, or a
  // mirror) to agree with the camera's as nearly as they can, so the blend never passes through zero. A branch card's
  // camera up is its own up laid into the picture, and it is never turned over: its stem stays at its root.
  vec3 sideC = normalize(cross(vec3(0.0, 0.0, 1.0), view) + vec3(1e-5, 0.0, 0.0)), upC = cross(view, sideC);
  if (branch) {
    vec3 laid = upW - view * dot(upW, view);
    if (length(laid) > 1e-3) { upC = normalize(laid); sideC = normalize(cross(upC, view)); }
  }
  vec3 sideW = cross(upW, plane);
  if (dot(sideW, sideC) < 0.0) sideW = -sideW;
  if (!branch && dot(upW, upC) < 0.0) upW = -upW;
  // The sprays turn by facing, the denser cards by denseFacing.
  float f = branch ? facing : denseFacing;
  vFacing = f;
  vec3 side = normalize(mix(sideW, sideC, f)), up = normalize(mix(upW, upC, f));
  // The card's own normal, turned toward the viewer, for its shading.
  vCard = dot(plane, view) < 0.0 ? -plane : plane;
  // A wide card (its plane holds its limb's way): its long side along the limb as the picture shows it, its up the
  // picture's up across it, facing the camera; it reads as a spray lying along the limb.
  bool wide = !branch && aForm.x != aForm.y;
  if (wide) {
    vec3 laid = plane - view * dot(plane, view);
    if (length(laid) > 1e-3) {
      side = normalize(laid);
      up = normalize(cross(view, side));
      if (dot(up, upC) < 0.0) up = -up;
    }
    vCard = view;
  }
  // Rolled at random only as far as it faces the camera: a world card's turn is in its own up. A branch card only
  // sways a little about its root.
  float roll = branch ? 0.5 * (fract(aRandom * 7.0) - 0.5) : 6.2831853 * fract(aRandom * 7.0) * f;
  // A wide card is not rolled round: it keeps its limb's way, sagging a little.
  if (wide) roll = 0.25 * (fract(aRandom * 7.0) - 0.5);
  vec2 corner = mat2(cos(roll), sin(roll), -sin(roll), cos(roll)) * (position.xy * aForm.xy);
  float s = (hybrid > 0.5 && aKind.x > -0.5 ? aKind.y : size * 2.0 * fract(aLook)) * (0.9 + 0.2 * fract(aRandom * 13.7)) * (1.0 + variation * 0.9 * (fract(aRandom * 57.1) - 0.5));
  vKind = aKind.x;
  vSpark = aForm.z;
  // A branch card stands on its root (the bottom of the card, where its stem starts) on the twig; the others on their
  // middle.
  vec3 world = centre + (side * corner.x + up * (corner.y + (branch ? 0.47 : 0.0))) * s;
  vSideAxis = side;
  vUpAxis = up;
  // Half the cards mirrored, with the variety on.
  vUv = variation > 0.0 && fract(aRandom * 91.3) < 0.5 ? vec2(1.0 - uv.x, uv.y) : uv;
  vRandom = aRandom;
  vNormal = normalize(mat3(modelMatrix) * aNormal);
  vWorld = world;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  // A sparkle away from the light is not drawn at all.
  if (aForm.z > 0.5 && dot(vNormal, normalize(sun)) < 0.25) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`,
    fragmentShader: /* glsl */`
uniform sampler2D cards;
uniform sampler2D leafMap;
uniform vec3 sun;
uniform float mapTile;
uniform vec3 mapOrigin;
uniform float mapStrength;
uniform float offset;
uniform float highlight;
uniform float facing;
uniform sampler2D branches;
uniform float hybrid;
uniform float denseDetail;
varying float vKind;
varying float vSpark;
varying float vFacing;
varying vec2 vUv;
varying float vRandom;
varying float vSparse;
varying vec3 vNormal;
varying vec3 vWorld;
varying vec3 vCard;
varying vec3 vSideAxis;
varying vec3 vUpAxis;
${BAND_GLSL}
void main() {
  // The foliage's outward normal, tipped toward the card's own as far as it keeps its own orientation, so cards at
  // different angles take different light, as a game tree's do. A card facing the camera wholly takes the foliage's.
  vec3 base = normalize(normalize(vNormal) + normalize(vCard) * 0.7 * (1.0 - vFacing));
  if (hybrid > 0.5 && vKind > -0.5) {
    // A family card (branch-cards.ts): a spray (kinds 0 to 2: rows 0, 1-2, 3), its stem at the card's bottom, or a
    // round stemless one (kinds 3 to 5: rows 4, 5-6, 7). Shaded by its own leaves' normals in the card's axes, and
    // their tones, so the bands fall on its leaves wherever it turns.
    float k = floor(vKind + 0.5);
    // Sprays rows 0-3, full round cards rows 4-7, open round cards rows 8-11.
    float size3 = mod(k, 3.0), rows = k > 5.5 ? ${(2 * branchGroupCells).toFixed(1)} : k > 2.5 ? ${branchGroupCells.toFixed(1)} : 0.0;
    float pick = fract(vRandom * 31.7);
    float cell = rows + (size3 < 0.5 ? ${smallBranch.start} + floor(pick * ${smallBranch.cells}) : size3 < 1.5
      ? ${mediumBranch.start} + floor(pick * ${mediumBranch.cells}) : ${largeBranch.start} + floor(pick * ${largeBranch.cells}));
    vec2 at = (vec2(mod(cell, ${BRANCH_COLUMNS.toFixed(1)}), floor(cell / ${BRANCH_COLUMNS.toFixed(1)})) + 0.01 + clamp(vUv, 0.0, 1.0) * 0.98)
      / vec2(${BRANCH_COLUMNS.toFixed(1)}, ${BRANCH_ROWS.toFixed(1)});
    vec4 branch = texture2D(branches, at);
    if (branch.a < 0.5) discard;
    vec2 own = branch.rg * 2.0 - 1.0;
    float z = sqrt(max(0.0, 1.0 - dot(own, own)));
    // A spray keeps its leaves' full detail; a round card's is scaled by denseDetail.
    float d = k < 2.5 ? 1.0 : denseDetail;
    vec3 n = normalize(base * z + (normalize(vSideAxis) * own.x + normalize(vUpAxis) * own.y) * 1.1 * d);
    // Then the leaf pattern normal map, as every other part takes it: its leaves tip the card's leaf, and its tone
    // shares the card's, so the pattern runs on from the core into the sprays.
    vec3 mt, mb;
    vec3 mapLeaf = msLeafMap(leafMap, vWorld, mapOrigin, mapTile, mt, mb);
    float mz = sqrt(max(0.0, 1.0 - dot(mapLeaf.xy, mapLeaf.xy)));
    n = normalize(n * mz + (mt * mapLeaf.x + mb * mapLeaf.y) * mapStrength * d);
    float tone = 0.5 * branch.b + 0.5 * mapLeaf.z * 1.6;
    float light = msLeafLight(n, sun, offset) + msMacro(vWorld, sun);
    vec3 paint = msLeafBandAA(light, fwidth(light)) * (0.78 + 0.3 * tone);
    gl_FragColor = vec4(msLeafPaint(paint, light, tone, highlight), 1.0);
    // A sparkle: only in high light, a warm green a step above the top band.
    if (vSpark > 0.5) { if (light < 0.66) discard; gl_FragColor = vec4(vec3(0.42, 0.62, 0.16) * (0.85 + 0.3 * tone), 1.0); }
    #include <colorspace_fragment>
    return;
  }
  // One of the atlas's 16 dense cards (rows 0 to 3) or 16 sparse ones (rows 4 to 7).
  float cell = floor(fract(vRandom * 31.7) * 16.0) + 16.0 * vSparse;
  vec2 at = (vec2(mod(cell, 4.0), floor(cell / 4.0)) + 0.02 + clamp(vUv, 0.0, 1.0) * 0.96) / vec2(4.0, 8.0);
  vec4 card = texture2D(cards, at);
  if (card.a < 0.5) discard;
  vec3 t, b;
  vec3 leaf = msLeafMap(leafMap, vWorld, mapOrigin, mapTile, t, b);
  float z = sqrt(max(0.0, 1.0 - dot(leaf.xy, leaf.xy)));
  vec3 n = normalize(base * z + (t * leaf.x + b * leaf.y) * mapStrength * denseDetail);
  float light = msLeafLight(n, sun, offset) + msMacro(vWorld, sun);
  vec3 paint = msLeafBandAA(light, fwidth(light)) * (0.78 + 0.3 * leaf.z);
  gl_FragColor = vec4(msLeafPaint(paint, light, leaf.z, highlight), 1.0);
  #include <colorspace_fragment>
}`,
  });
  const mesh = new THREE.Mesh(instanced, material);
  mesh.frustumCulled = false;
  mesh.userData.densityCards = { cards: rows.aRandom.length };
  return mesh;
}
