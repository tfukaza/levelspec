import * as THREE from "three";
import type { FoliageCanopy, FoliageLook } from "../model/packet.ts";
import { batchAttributeDeclarations, foliagePlantGlsl, foliagePlantHullGlsl, foliagePlantLeavesGlsl } from "#render-engine";
import type { FoliageTextureJob, FoliageTextureResult } from "./foliage-texture-worker.ts";
import { foliageAtlasLoader, paintFoliageAtlas, prefetchFoliageAtlas, type PaintFoliageAtlas } from "./foliage-atlas.ts";
import { followPaintedFinishing, programSun, programTime } from "./shade.ts";
import { FAMILY_FUNCTIONS, FAMILY_UNIFORMS, fieldUniforms, programChunk, receiverUniforms, type FoliageProfile, type FoliageProgram } from "./foliage.ts";
import { BATCH_INPUTS, LEAF_CARD_ATLAS } from "../../generated/contracts/index.ts";
import { configureShadowOnlyMaterial, setMaterialFlags } from "#render-engine";

/**
 * The plant families of the foliage view (roadmap stage 7, TreeSpec phase 5): a plant's levels of detail are batches
 * of the families `bark`, `leaves`, `hull` and `shadow` (`superspec_types::batch::FoliageFamily`), drawn like grass by
 * fixed shader families with parameters, never by shader code.
 *
 * - **Wind**: the whole plant sways about its base (`msFoliageOrigin`) by a gust sampled there, each point by its
 *   `bendWeight` (bark vertices, a leaf cluster's instance, hull vertices), so a cluster moves with the branch it hangs
 *   from and branches do not tear where they join. Leaf cards flutter about their cluster by their own `bendWeight`.
 * - **Leaves** are paint dabs: each cluster turns toward the camera by `canopy.facing`, is scaled by `canopy.dab`, rolled
 *   by its random value and cut out (`canopy.cutout` against a brush-edged coverage). Its paint is the recipe evaluated
 *   once per cluster in the vertex stage at the cluster's centre with the canopy shade normal (from the metaball hull)
 *   as `normal`, the sun's cast shadow there folded into the band; a share (`canopy.highlights`) of the clusters on the
 *   lit side of the band are highlight leaves.
 * - **Bark** and **hull** evaluate the recipe per pixel with their shade normals. The hull's silhouette is broken into
 *   dabs (fragments where it turns away from the view are cut by a world-anchored noise).
 * - **Shadow**: the hull's proxy, drawn only by the sun's shadow camera (`SHADOW_PROXY_LAYER`); it is what the canopy casts.
 * - **Lit** profile: the light loop with the shade normal tipped toward the card, plus two-sided diffuse (`canopy.wrap`),
 *   light through the leaves from behind (`canopy.translucency`) and glossy clusters (`canopy.glint`).
 */

/** The layer only the sun's shadow camera draws: a plant's shadow proxy. */
export const SHADOW_PROXY_LAYER = 7;

export function isPlant(look: FoliageLook): boolean { return look.family !== "grass"; }

/**
 * The canopy jag (a prototype set from the page's query, not yet a canopy parameter): a noise anchored to the plant
 * that moves the threshold of the canopy's shade band, so its light and shade edge is bitten. `jag=fbm` is the
 * painterly-shader study's (two planar fBM samples of the plant-local point, `ilFbm`), `jag=leaf` the leaf brush
 * sampled the same way; `jagscale` is meters per noise lobe, `jagstrength` its
 * amplitude in the band's units. Leaves read it once per cluster, the hull per pixel.
 */
const JAG = (() => {
  const query = typeof location === "undefined" ? new URLSearchParams() : new URLSearchParams(location.search);
  const mode = ({ fbm: 1, leaf: 2 } as Record<string, number>)[query.get("jag") ?? ""] ?? 0;
  // Defaults from a sweep on the washroom shrub (about 1.3 m across): a lobe about a quarter of the canopy's width.
  return { mode, scale: Number(query.get("jagscale") ?? 0.3) || 0.3, strength: Number(query.get("jagstrength") ?? 0.97) };
})();
/** Noise lobes across the shipped brush tile, so a lobe spans `jagscale` meters as fBM's do. */
const BRUSH_LOBES = 3;
const { melt: DEFAULT_MELT, grid: CARD_GRID, cellSize: CARD_SIZE, seed: CARD_SEED, maxMelt: MAX_MELT } = LEAF_CARD_ATLAS;
const PLANT = (() => {
  const query = typeof location === "undefined" ? new URLSearchParams() : new URLSearchParams(location.search);
  const number = (name: string, fallback: number) => { const v = Number(query.get(name)); return query.has(name) && Number.isFinite(v) ? v : fallback; };
  return {
    shade: number("plantshade", 0.25), jitter: number("leafjitter", 0.15),
    // How far a card's dome tips the dab's normal; how much each leaf's own noise moves its band; the paint's melt (texels).
    curve: number("cardcurve", 1.6), noise: number("leafnoise", 0.2), melt: Math.round(number("melt", DEFAULT_MELT)), debug: number("carddebug", 0), backing: number("backing", 1) > 0, bounce: number("bounce", 0.16), sparkle: number("sparkle", 1), lift: number("lift", 1.0), core: number("core", 0.7), round: number("cardround", 0.6),
    // The backlit rim glow is off by default (`?glow=` brings it back).
    selfShadow: number("selfshadow", 0.4), buried: number("buried", 0.4), glow: number("glow", 0),
  };
})();
const CARD_WIDTH = CARD_GRID * CARD_SIZE, CARD_HEIGHT = 2 * CARD_WIDTH;
const CARD_PLANE_BYTES = CARD_WIDTH * CARD_HEIGHT * 4;
type CardPixels = { data: Uint8Array; normals: Uint8Array };

const leafAtlas = foliageAtlasLoader(() => {
  const asset = new URL("../../crates/asset-kernels/src/treespec/looks/canopy/assets/leaf-card-atlas.bin", import.meta.url);
  return PLANT.melt === DEFAULT_MELT ? prefetchFoliageAtlas(asset, CARD_PLANE_BYTES * 2) : undefined;
});

function leafCardPlanes(pixels: Uint8Array): CardPixels {
  return { data: pixels.subarray(0, CARD_PLANE_BYTES), normals: pixels.subarray(CARD_PLANE_BYTES) };
}

async function generatedLeafCards(melt: number, paint?: PaintFoliageAtlas): Promise<CardPixels> {
  if (melt >= 0 && melt <= MAX_MELT) {
    const pixels = await paintFoliageAtlas(paint, { kind: "leaf", melt }, CARD_PLANE_BYTES * 2);
    if (pixels) return leafCardPlanes(pixels);
  }
  let worker: Worker | undefined;
  try {
    const source = worker = new Worker(new URL("./foliage-texture-worker.ts", import.meta.url), { type: "module" });
    const request: FoliageTextureJob = { grid: CARD_GRID, size: CARD_SIZE, seed: CARD_SEED, melt };
    return await new Promise<CardPixels>((done, reject) => {
      source.onmessage = ({ data }: MessageEvent<FoliageTextureResult>) => {
        if ("error" in data) reject(Error(data.error));
        else if (data.pigment.byteLength === CARD_PLANE_BYTES && data.normals.byteLength === CARD_PLANE_BYTES)
          done({ data: new Uint8Array(data.pigment), normals: new Uint8Array(data.normals) });
        else reject(Error("The leaf-card worker returned incomplete texture planes."));
      };
      source.onerror = source.onmessageerror = reject;
      source.postMessage(request);
    });
  } catch {
    const { leafCardAtlas } = await import("./leaf-cards.ts");
    return leafCardAtlas(CARD_GRID, CARD_SIZE, CARD_SEED, melt);
  } finally { worker?.terminate(); }
}

/** Resolves when the foliage textures requested by the scene hold their texels. */
export async function foliageTexturesReady(leafCards: boolean, paint?: PaintFoliageAtlas): Promise<void> {
  const textures = [];
  if (leafCards) {
    const { cards, normals } = leafCardTextures();
    textures.push(leafAtlas.ready(paint, async packed => {
      const pixels = await packed;
      const planes = pixels ? leafCardPlanes(pixels) : await generatedLeafCards(PLANT.melt, paint);
      (cards.image as { data: Uint8Array }).data = planes.data;
      (normals.image as { data: Uint8Array }).data = planes.normals;
      cards.needsUpdate = normals.needsUpdate = true;
    }));
  }
  if (brushTexture) {
    const request = loadLeafBrush(brushTexture);
    textures.push(request.catch(error => {
      if (brushLoading === request) brushLoading = undefined;
      throw error;
    }));
  }
  await Promise.all(textures);
}

type CardTextures = { cards: THREE.DataTexture; normals: THREE.DataTexture };
let cardTextures: CardTextures | undefined;
let emptyCards: THREE.DataTexture | undefined;

/** Stable texture objects hold the leaf-card pigment and normal planes once ready. */
export function leafCardTextures(): CardTextures {
  if (!cardTextures) {
    const texture = () => {
      const t = new THREE.DataTexture(new Uint8Array(CARD_PLANE_BYTES), CARD_WIDTH, CARD_HEIGHT, THREE.RGBAFormat, THREE.UnsignedByteType);
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.generateMipmaps = true;
      t.needsUpdate = true;
      return t;
    };
    cardTextures = { cards: texture(), normals: texture() };
  }
  leafAtlas.prefetch();
  return cardTextures;
}

const BRUSH_SIZE = 512;
let brushTexture: THREE.DataTexture | undefined;
let unusedBrush: THREE.DataTexture | undefined;
let brushLoading: Promise<void> | undefined;

function loadLeafBrush(texture: THREE.DataTexture): Promise<void> {
  if (!brushLoading) {
    const url = new URL("../../crates/asset-kernels/src/treespec/looks/canopy/assets/leaf-brush-r8.bin", import.meta.url);
    brushLoading = fetch(url).then(async response => {
      if (!response.ok) throw Error(`Cannot load the leaf brush tile (HTTP ${response.status}).`);
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.byteLength !== BRUSH_SIZE * BRUSH_SIZE) throw Error("The leaf brush tile has invalid dimensions.");
      (texture.image as { data: Uint8Array }).data = data;
      texture.needsUpdate = true;
    });
    // A scene can request the atlas well before it reaches foliageTexturesReady.
    void brushLoading.catch(() => {});
  }
  return brushLoading;
}

function redTile(size: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array(size * size), size, size, THREE.RedFormat, THREE.UnsignedByteType);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** A linear, repeating height tile. Request the shipped bytes when a feature samples them. */
export function leafBrushTexture(): THREE.DataTexture {
  brushTexture ??= redTile(BRUSH_SIZE);
  loadLeafBrush(brushTexture);
  return brushTexture;
}

// The brush is read at its full level in the vertex stage (once per leaf cluster) and filtered across a pixel's
// footprint in the fragment stage (the hull), so its fine leaves do not alias into speckle at a distance.
const jagFunctions = (fragment: boolean) => /* glsl */`
#define MS_JAG_SAMPLE(uv) ${fragment ? "texture(msFoliageBrush, uv).r" : "textureLod(msFoliageBrush, uv, 0.0).r"}
float msJagHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
float msJagValue(vec2 p) {
  vec2 cell = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(msJagHash(cell), msJagHash(cell + vec2(1.0, 0.0)), f.x), mix(msJagHash(cell + vec2(0.0, 1.0)), msJagHash(cell + vec2(1.0)), f.x), f.y);
}
float msJagFbm(vec2 p) { return msJagValue(p) * 0.5714 + msJagValue(p * 2.0) * 0.2857 + msJagValue(p * 4.0) * 0.1429; }
// The jag at a plant-local point (Z up): two planar samples, across and up, summed about zero.
float msFoliageJagAt(vec3 local) {
  if (msFoliageJagParams.x < 0.5) return 0.0;
  vec2 a = local.xz / msFoliageJagParams.y + msFoliageOrigin.xy, b = local.yz / msFoliageJagParams.y + msFoliageOrigin.yx;
  float n = msFoliageJagParams.x < 1.5 ? msJagFbm(a) + msJagFbm(b)
    : MS_JAG_SAMPLE(a / ${BRUSH_LOBES.toFixed(1)}) + MS_JAG_SAMPLE(b / ${BRUSH_LOBES.toFixed(1)} + 0.5);
  return (n - 1.0) * msFoliageJagParams.z;
}
`;

/** The uniforms of a plant look's canopy parameters. */
export function canopyUniforms(canopy: FoliageCanopy, look: Pick<FoliageLook, "family" | "level">, leafCards: boolean): Record<string, THREE.IUniform> {
  const { family, level } = look;
  const usesBrush = (JAG.mode === 2 && (family === "hull" || family === "leaves")) || (family === "hull" && FRINGE.cut > 0);
  let leaf: CardTextures | undefined;
  if (family === "leaves") {
    if (leafCards) leaf = leafCardTextures();
    else {
      // Plain leaves draw their procedural silhouette. Keep safe sampler bindings for the inactive dab branch.
      if (!emptyCards) {
        emptyCards = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
        emptyCards.needsUpdate = true;
      }
      leaf = { cards: emptyCards, normals: emptyCards };
    }
  }
  return {
    // x: jag mode (0 off, 1 fBM, 2 leaf brush), y: meters per lobe, z: strength.
    msFoliageJagParams: { value: new THREE.Vector3(JAG.mode, JAG.scale, JAG.strength) },
    // The hull fringe also samples this tile when its outline is clipped.
    msFoliageBrush: { value: usesBrush ? leafBrushTexture() : (unusedBrush ??= redTile(1)) },
    ...(leaf ? { msFoliageCards: { value: leaf.cards }, msFoliageCardNormals: { value: leaf.normals } } : {}),
    // x: the cards' dome curvature, y: per-leaf band noise.
    msFoliageCardShade: { value: new THREE.Vector2(PLANT.curve, PLANT.noise) },
    msFoliageCardDebug: { value: PLANT.debug },
    // The fake bounce light's floor: the least linear luminance a small plant's leaves keep (`?bounce=`).
    msFoliageBounce: { value: PLANT.bounce },
    // In band thresholds: x, how far the leaves' shadow toward the sun darkens; y, how far being buried darkens; z, how
    // far the glow with the sun behind lightens (`?selfshadow=`, `?buried=`, `?glow=`).
    msFoliageSelf: { value: new THREE.Vector3(PLANT.selfShadow, PLANT.buried, PLANT.glow) },
    // How readily sparkles show (`?sparkle=`, 0 hides them).
    msFoliageSparkle: { value: PLANT.sparkle },
    // How much bounce light lifts a small plant's darker bands (`?lift=`; 0.35 raises the darkest by 35%).
    msFoliageLift: { value: PLANT.lift },
    // How dark the most buried clumps go (a multiplier; `?core=`).
    msFoliageCore: { value: PLANT.core },
    // How much each card's own lit side brightens and far side darkens within a band (`?cardround=`).
    msFoliageCardRound: { value: PLANT.round },
    // How much darker the plant's side away from the sun steps (band threshold at the far side), and how far a dab's
    // leaves may stray from its band.
    msFoliagePlantShade: { value: PLANT.shade },
    // Back the near and middle leaf dabs with a hull in deep shade.
    msFoliageBackingShade: { value: family === "hull" && level <= 1 && PLANT.backing ? 2 : 0 },
    msFoliageLeafJitter: { value: PLANT.jitter },
    // x: facing, y: dab size, z: cutout, w: share of highlight leaves.
    msFoliageCanopy: { value: new THREE.Vector4(canopy.facing, canopy.dab, canopy.cutout, canopy.highlights) },
    msFoliageCanopyHighlight: { value: new THREE.Color().setRGB(...canopy.highlight, THREE.LinearSRGBColorSpace) },
    // x: translucency, y: glint, z: wrap.
    msFoliageLit: { value: new THREE.Vector3(canopy.translucency, canopy.glint, canopy.wrap) },
    // The plant's base, which the patch sets from its bark's placement.
    msFoliageOrigin: { value: new THREE.Vector3() },
    // Set when the patch holds several plants, one per instance (foliage.ts).
    msFoliageRows: { value: 0 },
    // The canopy surface's leafy outline (prototype, from the query): x: meters the surface swells at its outline,
    // y: meters across one tile of the leaf brush there, z: how much of the outline band the brush cuts.
    msFoliageFringe: { value: new THREE.Vector3(FRINGE.width, FRINGE.tile, FRINGE.cut) },
  };
}
/**
 * Whether the canopy masses are drawn as 2D strokes whose edges a leaf brush redraws (`?strokes=1`, stroke-edges.ts):
 * the `hull` family then writes a stroke id in alpha and leaves its outline whole, for the edge pass to paint.
 */
export const STROKES = typeof location !== "undefined" && new URLSearchParams(location.search).get("strokes") === "1";
/** Bands a stroke's id tells apart (the recipe's band count; `?strokebands=`), so band edges are stroke edges. */
export const STROKE_BANDS = Math.max(1, Math.min(8, Math.round(Number(typeof location === "undefined" ? 4 : new URLSearchParams(location.search).get("strokebands") ?? 4) || 4)));
const FRINGE = (() => {
  const query = typeof location === "undefined" ? new URLSearchParams() : new URLSearchParams(location.search);
  const number = (name: string, fallback: number) => { const v = Number(query.get(name)); return query.has(name) && Number.isFinite(v) ? v : fallback; };
  return STROKES ? { width: 0, tile: 1, cut: 0 } : { width: number("fringe", 0.035), tile: number("fringetile", 0.35), cut: number("fringecut", 0.9) };
})();

/**
 * Meters a plant's point moves along its shade normal before it reads the sun's cast shadow: the canopy's shadow proxy
 * stands just inside the backing shell and the leaves, and at a low sun the depth steps of the shadow map would stripe
 * them where the two surfaces nearly meet.
 */
function plantChunk(chunk: { declarations: string; inputs: string }): { declarations: string; inputs: string } {
  return { ...chunk, inputs: chunk.inputs.replace("msFoliageCast(root, ground)", "msFoliageCast(msPlantShadowPoint(root, ground), ground)") };
}

const VERTEX = { bendWeight: "0.0", heightRatio: "clamp(uv.y, 0.0, 1.0)" } as const;
const INSTANCE = { shadeNormal: "vec3(0.0, 0.0, 1.0)", threshold: "0.0", variation: "0.5", random: "0.0", bendWeight: "0.0" } as const;

const PLANT_UNIFORMS = /* glsl */`
uniform vec4 msFoliageLevel;
uniform float msFoliageFar;
uniform vec4 msFoliageWind;
uniform vec2 msFoliageWindAzimuth;
uniform vec4 msFoliageCanopy;
uniform vec3 msFoliageCanopyHighlight;
uniform vec3 msFoliageLit;
uniform vec3 msFoliageOrigin;
// 1: each instance is a whole plant (a species row), standing on its own placement; 0: one plant, on msFoliageOrigin.
uniform float msFoliageRows;
uniform vec3 msFoliageSunLight;
uniform vec3 msFoliageJagParams;
uniform vec3 msFoliageFringe;
uniform sampler2D msFoliageBrush;
varying vec3 vFoliageColor;
varying float vFoliageBand;
varying float vFoliageHeight;
varying float vFoliageVariation;
varying float vFoliageRandom;
varying float vFoliageHighlight;
varying float vFoliageCard;
varying float vFoliageDab;
varying float vFoliageElement;
varying float vFoliageSparse;
varying float vFoliageGlow;
varying float vFoliageOpen;
varying vec3 vFoliageDark;
varying vec3 vFoliageLight;
varying vec3 vFoliageDarker;
varying vec3 vFoliageLighter;
uniform float msFoliagePlantShade;
uniform vec4 msFoliagePlantMass;
uniform float msFoliageLeafJitter;
uniform sampler2D msFoliageCards;
uniform sampler2D msFoliageCardNormals;
uniform vec2 msFoliageCardShade;
uniform float msFoliageCardDebug;
uniform float msFoliageBackingShade;
uniform float msFoliageBounce;
uniform vec3 msFoliageSelf;
uniform float msFoliageSparkle;
uniform float msFoliageLift;
uniform float msFoliageCore;
uniform float msFoliageCardRound;
// An ambient cube's value toward the unit d: +axis values in high, -axis in low, weighted by d's squared components.
varying vec3 vFoliageCardX;
varying vec3 vFoliageCardY;
varying vec3 vFoliageWorld;
varying vec3 vFoliageShade;
varying vec3 vFoliageAnchor;
varying vec2 vFoliageUv;
`;

function vertexStage(look: FoliageLook, profile: FoliageProfile, program: FoliageProgram | undefined, attributes: ReadonlySet<string>): string {
  const declared = new Set<string>();
  const lines: string[] = [];
  const named = batchAttributeDeclarations(attributes, declared, lines);
  const leaves = look.family === "leaves";
  const { vertex, instance } = BATCH_INPUTS;
  const vertexBend = named(vertex.bendWeight, VERTEX.bendWeight);
  const height = named(vertex.heightRatio, VERTEX.heightRatio);
  const threshold = named(instance.threshold, INSTANCE.threshold);
  const variation = named(instance.variation, INSTANCE.variation);
  const random = named(instance.random, INSTANCE.random);
  const shadeNormal = leaves ? named(instance.shadeNormal, INSTANCE.shadeNormal) : "";
  const clusterBend = leaves ? named(instance.bendWeight, INSTANCE.bendWeight) : "";
  // A leaf card's index in its cluster, so each card of a cluster draws its own leaf.
  // A hull's part (TreeSpec's clumps and sprigs) is its stroke for the edge pass.
  const element = leaves || look.family === "hull" ? named(vertex.element, "0.0") : "0.0";
  // How open the instance is through the plant's own leaves toward ±x, ±y, ±z (TreeSpec's mass model), negated for a
  // paint dab on a clump; fully open (and no dab) without one. `dab` is read from its sign: no attribute slot is spare.
  const openRaw = leaves ? named(instance.openness, "vec3(255.999)") : "vec3(255.999)";
  const openness = `abs(${openRaw})`;
  const dab = `(${openRaw}.x < 0.0 ? 1.0 : 0.0)`;
  // A sparkle (a highlight leaf just outside a clump) is negative in y.
  const sparkle = `(${openRaw}.y < 0.0)`;
  // The plant's middle and size, for shading the whole plant as one mass (0 size: off).
  const plantExtent = "msFoliagePlantMass.w";
  // Leaves take their paint per cluster here; bark and hull per pixel in the fragment stage.
  const chunk = leaves && program ? plantChunk(programChunk(program.shading.shader, attributes, declared)) : undefined;
  const painted = profile === "painted";
  const color = !chunk ? "vec3(0.2, 0.4, 0.12) * mix(0.55, 1.0, 0.5 + 0.5 * shade.z)"
    : painted ? `(${program!.shading.shader.painted ?? "ms_base_color"})` : "ms_base_color";
  return `
#define MS_FOLIAGE
${FAMILY_UNIFORMS}
${PLANT_UNIFORMS}
${lines.join("\n")}
bool msFoliageRejected = false;
vec3 msFoliageOffset = vec3(0.0);
${FAMILY_FUNCTIONS}
${foliagePlantGlsl}
${leaves ? foliagePlantLeavesGlsl : ""}
${look.family === "hull" ? foliagePlantHullGlsl : ""}
${jagFunctions(false)}
${chunk?.declarations ?? ""}
void msFoliageVertex(inout vec3 objectNormal) {
  mat4 place = modelMatrix;
#ifdef USE_INSTANCING
  place = modelMatrix * instanceMatrix;
#endif
  vec3 anchor = (place * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 base = msFoliageRows > 0.5 ? anchor : msFoliageOrigin;
  vec3 original = (place * vec4(position, 1.0)).xyz;
  vec3 point = original;
  float away = length(cameraPosition - ${leaves ? "anchor" : "base"});
  // Thinning toward the next level's share by the stable threshold; nothing past far.
  bool keep = msGrassKeep(away, ${threshold}, msFoliageLevel, msFoliageFar);
  msFoliageRejected = !keep;
  if (!keep) return;
  mat3 turn = mat3(place);
  vec3 normalWorld = normalize(turn * objectNormal);
  vec3 shade = normalWorld;
  float rank = ${random};
  float weight = ${leaves ? clusterBend : vertexBend};
  vec2 travel = vec2(cos(msFoliageWindAzimuth.x), sin(msFoliageWindAzimuth.x));
${leaves ? `  shade = normalize(${shadeNormal});
  // A paint dab: the cluster turned toward the camera about its centre, scaled and rolled by its random value.
  // A sparkle is a fleck: about half a leaf.
  float size = length(turn[1]) * (${sparkle} ? 0.3 : 1.0);
  vec3 centre = (place * vec4(0.0, 0.5, 0.0, 1.0)).xyz;
  vec3 view = normalize(cameraPosition - centre);
  vec3 side = msPlantCardSide(view);
  vec3 up = cross(view, side);
  float roll = 6.2831853 * fract(rank * 3.17 + 0.21);
  // A paint dab (TreeSpec's mass model) is a square card wholly facing the camera; a leaf keeps its card's shape.
  bool isDab = ${dab} > 0.5;
  // A dab at the plant's rim (edge-on to the view, or far out from the plant's middle) draws a sparse card, more often
  // the farther out it lies.
  vFoliageSparse = msPlantCardSparse(centre, shade, view, msFoliagePlantMass, rank);
  vFoliageGlow = 0.0;
  vFoliageOpen = 1.0;
  vec2 local = msPlantCardRoll(isDab ? uv - 0.5 : vec2(position.x, position.y - 0.5), roll);
  vec3 dab = centre + (side * local.x + up * local.y) * size * (isDab ? 1.0 : msFoliageCanopy.y);
  // The card's own axes in the world (its +x and +y after the roll), for its baked dome normals.
  vFoliageCardX = side * cos(roll) + up * sin(roll);
  vFoliageCardY = -side * sin(roll) + up * cos(roll);
  // Every billboard faces the camera wholly, as the painterly study's do. Each is nudged toward the camera by its own
  // stable amount, so two overlapping cards at nearly one depth resolve to one in front instead of fighting per pixel.
  point = dab + view * (fract(rank * 7.31 + 0.13) * 0.03 * size);
  vec3 card = dot(normalWorld, view) < 0.0 ? -normalWorld : normalWorld;
  normalWorld = normalize(mix(shade, mix(card, view, msFoliageCanopy.x), 0.3));
  // Flutter: each card about its cluster by the card's own weight.
  if (msFoliageWindAzimuth.y > 0.0) {
    float flap = msFoliageWindAzimuth.y * ${vertexBend} * sin(msFoliageTime * (3.1 + 2.3 * rank) + 6.2831853 * rank);
    point = anchor + msFoliageTurn(point - anchor, vec2(-travel.y, travel.x), flap);
  }
` : ""}  // Sway: the plant leans about its base by a gust at the base, each point by its bend weight.
  if (msFoliageWind.x > 0.0) {
    vec3 lean = msPlantWind(base, weight, msFoliageTime, msFoliageWind, travel);
    vec2 direction = lean.xy;
    float sway = lean.z;
    point = base + msFoliageTurn(point - base, direction, sway);
    normalWorld = msFoliageTurn(normalWorld, direction, sway);
    shade = msFoliageTurn(shade, direction, sway);
  }
${look.family === "hull" ? `  // The outline swells: where the surface turns edge-on to the view it moves out along its normal, so the leaf
  // brush in the fragment stage can leave leaf clumps standing past the true outline as well as bite into it.
  {
    point += msPlantHullFringe(normalWorld, normalize(cameraPosition - point), msFoliageFringe.x);
  }
` : ""}  vec3 delta = point - original;
  vec3 a = turn[0], b = turn[1], c = turn[2];
  msFoliageOffset = vec3(dot(a, delta) / dot(a, a), dot(b, delta) / dot(b, b), dot(c, delta) / dot(c, c));
  objectNormal = normalize(vec3(dot(a, normalWorld) / dot(a, a), dot(b, normalWorld) / dot(b, b), dot(c, normalWorld) / dot(c, c)));
  vFoliageWorld = point;
  vFoliageShade = shade;
  vFoliageAnchor = anchor;
  vFoliageUv = uv;
  vFoliageHeight = ${height};
  vFoliageVariation = ${variation};
  vFoliageRandom = rank;
${leaves ? `  vFoliageCard = msPlantCardRank(rank, ${element});` : ""}
  vFoliageDab = ${dab};
  vFoliageElement = ${element};
  vFoliageHighlight = 0.0;
${leaves ? (chunk ? `  {
    vec3 root = centre, clumpRoot = anchor, ground = shade;
    float height = 0.5, instanceRandom = rank;
    vec3 tint = vec3(1.0);
#ifdef USE_INSTANCING_COLOR
    tint = instanceColor;
#endif
    msFoliageJag = msFoliageJagAt(centre - base);
    // The whole plant shaded as one mass (the painterly study's cluster shade): the farther a point lies from the
    // plant's middle on the side away from the sun, the higher its band threshold, so its clumps step darker.
    msFoliageJag += msPlantDepthShade(centre, msFoliagePlantMass, normalize(msFoliageSun), msFoliagePlantShade);
    // Light through the plant's own leaves (an ambient cube of the instance's openness): toward the sun it is the
    // leaves' shadow on each other, every way it is how buried the instance is, and with the sun behind it and both the
    // sun and the camera seeing through, the light that comes through the leaves (a simplified subsurface glow).
    vec3 openHigh = floor(${openness}) / 255.0, openLow = fract(${openness});
    vec3 toSun = normalize(msFoliageSun), toEye = normalize(cameraPosition - centre);
    float sunOpen = msPlantOpenness(toSun, openHigh, openLow), eyeOpen = msPlantOpenness(toEye, openHigh, openLow);
    float ambientOpen = msPlantAmbientOpenness(openHigh, openLow);
    // Backlight: how far the camera looks toward the sun, times how much sun reaches the leaf (light through the leaves
    // reaches the eye from any leaf the sun lights from behind). Painted as a warm tint in the fragment stage.
    float glow = msPlantLeafGlow(toSun, toEye, ${plantExtent}, sunOpen, eyeOpen);
    vFoliageGlow = glow;
    vFoliageOpen = ${plantExtent} > 0.0 ? ambientOpen : 1.0;
    msFoliageJag += msFoliageSelf.x * (1.0 - sunOpen) + msFoliageSelf.y * (1.0 - ambientOpen) - 0.3 * msFoliageSelf.z * glow;
    ${chunk.inputs}
    msFoliageBand = 1.0;
    ms_evaluate();
    vFoliageColor = ${color};
    vFoliageBand = msFoliageBand;
    vFoliageDark = vFoliageColor;
    vFoliageLight = vFoliageColor;
    vFoliageDarker = vFoliageColor;
    vFoliageLighter = vFoliageColor;
    // ?carddebug=3: openness toward the sun (red), every way (green), the glow (blue).
    if (msFoliageCardDebug > 2.5) vFoliageColor = vFoliageDark = vFoliageLight = vFoliageDarker = vFoliageLighter = vec3(sunOpen, ambientOpen, glow);
    if (${dab} > 0.5) {
      // A dab's leaves may fall a band either side of the dab's own: the paint a band darker and lighter, which the
      // fragment stage picks per leaf (leaf noise in the normals), so band edges run along leaves.
      float own = msFoliageJag;
      msFoliageJag = own + msFoliageLeafJitter;
      ms_evaluate();
      vFoliageDark = ${color};
      msFoliageJag = own - msFoliageLeafJitter;
      ms_evaluate();
      vFoliageLight = ${color};
      // Two bands either way, so a leaf can bridge a jump of two between neighbouring dabs.
      msFoliageJag = own + 2.0 * msFoliageLeafJitter;
      ms_evaluate();
      vFoliageDarker = ${color};
      msFoliageJag = own - 2.0 * msFoliageLeafJitter;
      ms_evaluate();
      vFoliageLighter = ${color};
      msFoliageJag = own;
    }
  }` : `  vFoliageColor = ${color};
  vFoliageBand = min(smoothstep(-0.1, 0.1, dot(shade, normalize(msFoliageSun))), msFoliageCast(centre, shade));`) + `
  // Highlight leaves: a stable share of the clusters, where the band is lit.
  vFoliageHighlight = vFoliageDab < 0.5 && fract(rank * 5.71 + 0.37) < msFoliageCanopy.w ? smoothstep(0.5, 0.95, vFoliageBand) : 0.0;
  if (${sparkle}) {
    // A sparkle shows only in the clump's brightest light, where it faces the sun or turns edge-on at the silhouette
    // (the painterly study's sun cap and contour arc), each at its own threshold so they thin in and out.
    float show = msPlantSparkle(vFoliageBand, shade, normalize(msFoliageSun), view, rank, msFoliageSparkle);
    if (show < 0.25) msFoliageRejected = true;
    // 2: a sparkle, painted lighter than a highlight leaf.
    vFoliageHighlight = 2.0;
  }` : ""}
}
`;
}

/** The fragment stage: the dab cutout, per-pixel paint of bark and hull, and the lit profile's additions. */
function fragmentStage(look: FoliageLook, profile: FoliageProfile, program: FoliageProgram | undefined): { declarations: string; color: string; roughness: string; lights: string } {
  const leaves = look.family === "leaves", hull = look.family === "hull";
  const painted = profile === "painted";
  const chunk = !leaves && program ? plantChunk(programChunk(program.shading.shader, new Set(), new Set(), true)) : undefined;
  const evaluated = !chunk ? `msPlantSurfacePigment(ground, msFoliageSun, vec3(${hull ? "0.2, 0.4, 0.12" : "0.24, 0.17, 0.11"}))`
    : painted ? `(${program!.shading.shader.painted ?? "ms_base_color"})` : "ms_base_color";
  const declarations = `
${FAMILY_UNIFORMS}
${PLANT_UNIFORMS}
${FAMILY_FUNCTIONS}
${foliagePlantGlsl}
${leaves ? foliagePlantLeavesGlsl : ""}
${hull ? foliagePlantHullGlsl : ""}
${jagFunctions(true)}
${chunk?.declarations ?? ""}`;
  const color = leaves ? `
  {
    // A leaf drawn over its card (+V from the stalk to the tip): ovate and pointed, each card's own width, widest
    // point, tip and bent midrib, its outline loosened by a little noise as a brush would leave it.
    float r1 = vFoliageCard;
    vec3 paint;
    // Band debug (?carddebug=1: each billboard's own band; 2: the band each pixel ends in): the band's index, 0 to 3.
    float debugBand = floor(clamp(vFoliageBand * 6.0, 0.0, 5.999)), debugShift = 0.0;
    // Where on its billboard the backlight shows: a single leaf wholly, a clump card only toward its rim.
    float glowMask = 1.0;
    if (vFoliageDab > 0.5) {
      // A leaf card from the atlas (leaf-cards.ts): one of 16 (the roll turns it), dense cards (rows 0 to 3) in the
      // plant's body and sparse ones (rows 4 to 7) at its rim.
      vec2 at = msPlantCardAtlasUv(vFoliageUv, r1, vFoliageSparse);
      vec4 card = texture(msFoliageCards, at);
      if (card.a < 0.5) discard;
      // The card is a clump: its baked dome normal tips the dab's normal, so bands run along the clump's curve, and
      // each leaf's own noise (its hue, a stable random per leaf) moves the band edge leaf by leaf.
      vec2 dome = texture(msFoliageCardNormals, at).rg * 2.0 - 1.0;
      glowMask = smoothstep(0.55, 0.85, length(dome));
      float normalLight = msPlantCardNormalLight(vFoliageShade, normalize(msFoliageSun), vFoliageCardX,
                                                 vFoliageCardY, dome, msFoliageCardShade.x);
      // Where a pixel covers several leaves of the card (seen small), their per-leaf values blend into noise: the
      // per-leaf shift fades out there, so a far card keeps clean bands rather than a dither.
      float texels = max(fwidth(at.x) * 1024.0, fwidth(at.y) * 2048.0);
      float steps = msPlantCardSteps(normalLight, card.g, msFoliageCardShade.y, texels, msFoliageLeafJitter);
      vec3 band = steps <= -2.0 ? vFoliageDarker : steps <= -1.0 ? vFoliageDark : steps >= 2.0 ? vFoliageLighter : steps >= 1.0 ? vFoliageLight : vFoliageColor;
      debugShift = steps;
      // Within the band: the leaf's tone (its rim darker, its tip lighter) and a lean warm or cool.
      paint = msPlantCardPigment(band, card.r, card.g, normalLight, msFoliageCardRound);
    } else {
      vec2 leaf = msPlantLeafSilhouette(vFoliageUv, r1);
      if (leaf.x <= 0.0 || leaf.y < 0.0) discard;
      paint = msPlantLeafPigment(vFoliageColor, vFoliageVariation, r1, leaf.x);
    }
    // The original leaf light floor and backlighting share the painted canopy inputs.
    paint = msPlantLeafBounce(paint, vFoliageOpen, msFoliagePlantMass.w, msFoliageBounce,
                              msFoliageLift, msFoliageCore, vFoliageGlow, glowMask, msFoliageSelf.z);
    diffuseColor.rgb = ${painted ? `vFoliageHighlight > 1.5
      ? vec3(0.62, 1.0, 0.02) * (0.9 + 0.1 * vFoliageVariation)
      : mix(paint, msFoliageCanopyHighlight * (0.9 + 0.2 * vFoliageVariation), vFoliageHighlight)` : "paint"};
    if (msFoliageCardDebug > 2.5) diffuseColor.rgb = vFoliageColor;
    else if (msFoliageCardDebug > 0.5) {
      // Bands 0 to 3 as blue, cyan, yellow, red; single leaves (not billboards) a shade paler.
      // Bands 0 to 5 as blue, cyan, green, yellow, orange, red.
      float index = msFoliageCardDebug > 1.5 ? clamp(debugBand + debugShift, 0.0, 5.0) : debugBand;
      vec3 hue = index < 0.5 ? vec3(0.1, 0.2, 0.9) : index < 1.5 ? vec3(0.1, 0.8, 0.9) : index < 2.5 ? vec3(0.2, 0.8, 0.2)
        : index < 3.5 ? vec3(0.95, 0.85, 0.1) : index < 4.5 ? vec3(0.95, 0.5, 0.1) : vec3(0.9, 0.15, 0.1);
      diffuseColor.rgb = vFoliageDab > 0.5 ? hue : mix(hue, vec3(1.0), 0.45);
    }
  }` : `
  {
    vec3 root = vFoliageWorld, clumpRoot = vFoliageAnchor, ground = normalize(vFoliageShade);
    float height = vFoliageHeight, instanceRandom = 0.0;
    vec3 tint = vec3(1.0);
${hull ? `    // The outline painted with the leaf brush, as if the surface were flattened into the picture: the brush is read
    // in the plane facing the camera through the plant's base (so it stays on the plant, not the screen), and across
    // the band where the surface turns edge-on only its leaf clumps survive, standing out past the outline (the
    // vertex stage swelled it there) and biting into it.
    float tone = msPlantHullTone(root);
    {
      vec3 base = msFoliageRows > 0.5 ? vFoliageAnchor : msFoliageOrigin;
      vec3 toCamera = normalize(cameraPosition - base);
      vec2 plane = msPlantHullChart(root, base, toCamera, msFoliageFringe.y);
      float leaves = texture(msFoliageBrush, plane).r;
      if (leaves < msPlantHullCut(ground, normalize(cameraPosition - root), msFoliageFringe.z)) discard;
    }
` : ""}${hull ? "    msFoliageJag = msFoliageJagAt(root - (msFoliageRows > 0.5 ? vFoliageAnchor : msFoliageOrigin)) + (msFoliagePlantMass.w > 0.0 ? msFoliageBackingShade : 0.0);\n" : ""}${chunk ? `    ${chunk.inputs}
    msFoliageBand = 1.0;
    ms_evaluate();
` : ""}    diffuseColor.rgb = ${evaluated}${hull ? " * tone" : ""};
${hull && STROKES ? `    // The stroke's id for the edge pass (1 to 248; 0 is nothing, 255 an occluder): its part (offset per plant) times
    // ${STROKE_BANDS} bands plus its band, so a change of band inside a stroke is an edge the leaf brush paints too, as the
    // painterly study's cards each carried one band.
    float strokeBand = clamp(floor(msFoliageBand * ${STROKE_BANDS.toFixed(1)}), 0.0, ${(STROKE_BANDS - 1).toFixed(1)});
    float strokePart = mod(floor(vFoliageElement + 0.5) + floor(fract(dot(msFoliageOrigin.xy, vec2(7.31, 3.17))) * 97.0), ${Math.floor(248 / STROKE_BANDS).toFixed(1)});
    diffuseColor.a = (strokePart * ${STROKE_BANDS.toFixed(1)} + strokeBand + 1.0) / 255.0;
` : ""}  }`;
  const roughness = leaves ? `
  roughnessFactor = mix(roughnessFactor, 0.3, step(fract(vFoliageRandom * 7.13 + 0.5), msFoliageLit.y));` : "";
  // Two-sided diffuse and light through the leaves, in the light loop's units (the sun's irradiance, Lambert).
  const lights = `
  {
    vec3 L = normalize(msFoliageSun), N = normalize(vFoliageShade), V = normalize(cameraPosition - vFoliageWorld);
    float d = dot(N, L), sunlit = msFoliageCast(vFoliageWorld, N);
    float wrapped = max(0.0, (d + msFoliageLit.z) / (1.0 + msFoliageLit.z)) - max(0.0, d);
    float through = ${leaves ? "msFoliageLit.x * (0.35 * max(0.0, -d) + pow(max(0.0, dot(-V, L)), 4.0)) * mix(0.35, 1.0, sunlit)" : "0.0"};
    reflectedLight.directDiffuse += msFoliageSunLight * BRDF_Lambert(diffuseColor.rgb) * (msFoliageLit.z * wrapped * sunlit + through);
  }`;
  return { declarations, color, roughness, lights };
}

/**
 * A plant family's material: unlit (`MeshBasicMaterial`, the scene's painted finishing) for the painted profile, the
 * light loop (`MeshStandardMaterial`) for the lit one; the shadow proxy draws nothing on screen. `shared` holds the
 * scene's foliage uniforms, `level` the batch's own.
 */
export function treeMaterial(look: FoliageLook, profile: FoliageProfile, program: FoliageProgram | undefined, attributes: ReadonlySet<string>,
  shared: Record<string, THREE.IUniform>, level: Record<string, THREE.IUniform>): THREE.Material {
  if (look.family === "shadow") {
    const material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    setMaterialFlags(material, { shadowOnly: true });
    configureShadowOnlyMaterial(material, "webgl");
    return material;
  }
  const painted = profile === "painted";
  const material: THREE.Material = painted ? new THREE.MeshBasicMaterial({ color: 0xffffff }) : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0 });
  if (painted) followPaintedFinishing(material);
  material.side = THREE.FrontSide;
  // A stroke writes its id in alpha: without blending three.js leaves alpha as the shader set it.
  if (STROKES && look.family === "hull") material.blending = THREE.NoBlending;
  const vertex = vertexStage(look, profile, program, attributes);
  const fragment = fragmentStage(look, profile, program);
  const uniforms: Record<string, THREE.IUniform> = {
    ...(program ? { ...receiverUniforms(), ...program.uniforms, ...fieldUniforms(program.shading.shader), msTime: programTime, msSunDirection: programSun } : {}),
    ...shared, ...level,
  };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    const call = painted
      ? ["#include <begin_vertex>", "{ vec3 msFoliageNormal = normal; msFoliageVertex(msFoliageNormal); }\n#include <begin_vertex>"]
      : ["#include <beginnormal_vertex>", "#include <beginnormal_vertex>\n  msFoliageVertex(objectNormal);"];
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${vertex}`)
      .replace(call[0], call[1])
      .replace("#include <begin_vertex>", "#include <begin_vertex>\n  transformed += msFoliageOffset;")
      .replace("#include <fog_vertex>", "#include <fog_vertex>\n  if (msFoliageRejected) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);");
    let fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${fragment.declarations}`)
      .replace("#include <color_fragment>", `#include <color_fragment>${fragment.color}`);
    if (!painted) {
      fragmentShader = fragmentShader
        .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>${fragment.roughness}`)
        .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>${look.family === "bark" ? "" : fragment.lights}`);
    }
    shader.fragmentShader = fragmentShader;
  };
  const key = material.customProgramCacheKey;
  material.customProgramCacheKey = () => `foliage:${look.family}:${profile}:${program?.shading.shader.id ?? program?.shading.shader.source.length ?? "none"}:${[...attributes].sort().join(",")}|${key.call(material)}`;
  material.userData.foliageUniforms = uniforms;
  material.userData.sceneFields = [...new Set((program?.shading.shader.renderInputs ?? [])
    .filter(input => input.kind === "field" && input.glsl === "sampler2D").map(input => input.name!))];
  return material;
}
