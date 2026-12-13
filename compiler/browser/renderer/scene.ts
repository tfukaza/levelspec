import * as THREE from "three";
import { disposePacketMesh, LocalGeometryPool, LocalMaterialPool, publishPacketMeshes } from "./packet-meshes.ts";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { LiveProgram, PacketChunk, SceneBatch, SceneMaterial, SceneMesh, ScenePacket } from "../model/packet.ts";
import { chunkOf } from "../model/chunk-preview.ts";
import { TEXTURE_SAMPLER_CHANNELS, type TextureSampler } from "../model/texture-samplers.ts";
import { canopyInput, decodeCanopy, type CanopyDraw } from "../runtime/canopy.ts";
import { decodePaintedMass, massInput, type PaintedMassDraw } from "../runtime/painted-mass.ts";
import { prepareImpostorReference } from "./anime-tree-impostors.ts";
import { prepareLeafStamp } from "./anime-tree-leaves.ts";
import type { FoliageCompiler, FoliageRequest } from "../runtime/foliage-compiler.ts";
import { GroundFields, findGround, missingSceneFields, reportMissingField } from "./scene-fields.ts";
import { PacketPaneBatches } from "./packet-pane-batches.ts";
import { PacketStaticBatches } from "./packet-static-batches.ts";
import { SHADE_NORMAL, applyBatchRows, batchGeometry, batchInstances, instancedBatch, keptBatches, lightByShadeNormal, stressInstances, type BatchRowChange } from "./batch.ts";
import { bindMeshAttributes, matchesMeshAttributes } from "./mesh-attributes.ts";
import type { NavigationMesh, ValidationReport } from "../model/validation.ts";
import { ProgramTextureCache, TexturePool, imageIdentity, textureViewKey } from "./textures.ts";
import { deliveredProgram, hasPixelRelief, programMaterial, programSun, programTime, setPaintedFinishing, setParameters, setSeeds, shaderIdentity, waterRippleMotion, zoneTexture, type MaterialShading, type MeshShading, type SceneShading, type ZoneRows } from "./shade.ts";
import type { bindWgslMaterial, EditableFoliageBinding, EditableGrassBoundary, EditableGroundFieldName, EditableGroundFields, EditableWebGpuScene, GrassBlurView,
  MaterialWgslEntry, MaterialWgslPlan, MaterialWgslShader } from "#render-engine/webgpu";
import { GpuBaker, gpuBakeUnsupported, matchesMesh, scaledDomain, type AtlasMaps, type BakeDomain, type FieldTexels, type GpuBake, type StackInput } from "./bake.ts";
import { atlasLayouts, commitPositions, type AtlasLayout, type AtlasProgramLayout, type ProjectLayouts } from "./atlas.ts";
import { hashFloats } from "./layout-digest.ts";
import { SceneBaker, type FieldSource, type PreparedScene, type SceneBakeTarget } from "./scene-bake.ts";
import type { BakeBridge, BridgedAtlasMaps } from "./bake-bridge.webgpu.ts";
import { bakedLiveOperations } from "./live-arguments.ts";
import { SceneLighting, applyFoliageDeformation, type ShadowStyle } from "#render-engine/webgl";
import { ReflectionPreview } from "./reflection-preview.ts";
import { parseView, viewCamera, type SceneView } from "./view.ts";
import { fitNearPlane } from "./depth-range.ts";
import { InspectionWalk } from "./walk.ts";
import { ItemOverlays, type HandleChange, type OverlayItem } from "./item-overlays.ts";
import { FoliageView, type FoliageProfile } from "./foliage.ts";
import { animeTreeLook } from "./anime-tree.ts";
import { STROKES, STROKE_BANDS, foliageTexturesReady, leafBrushTexture } from "./foliage-plants.ts";
import { branchCardTexturesReady } from "./density-cards.ts";
import type { PaintFoliageAtlas } from "./foliage-atlas.ts";
import { prepareLeafNormals } from "./leaf-normals.ts";
import { preparePaintedMassTextures } from "./painted-mass.ts";
import { STROKE_LAYER, StrokeEdges } from "./stroke-edges.ts";
import { BLUR_LAYER, FoliageBlur } from "./foliage-blur.ts";
import { PlacementTransforms, type PlacementMove } from "./placement-preview.ts";
import { footprintGeometry, disposeFootprintGeometry, type FootprintGeometry } from "./footprint-geometry.ts";
import { retainedPlants } from "./plant-reuse.ts";
import { rigidMaterialTranslation, type MaterialOrigin } from "./material-translation.ts";
import { PacketLods } from "./packet-lods.ts";
import { configurePacketMaterial, exactPacketMap, liveTextures, PACKET_MATERIAL_MAPS, PacketMaterialLods, type LiveSource, type PreparedPacketMaterialLod } from "./packet-material-lods.ts";
import { LodDebugView, type LodDebugMode, type LodDebugVisit } from "#render-engine";
import { featureBinding, featureTexture, featureUniforms } from "./feature-texture.ts";
import { LEAF_STROKE_NORMALS } from "../../generated/contracts/index.ts";
import { beginFoliageWindFrame, compileWorldStage, defaultLighting, defaultStyle, hasDepthShadowCaster, hasFoliageWind, isShadowOnly, lightingOverridesQuery,
  grassBlurLayer, inspectSurfaceLighting, postAntialiasing, postDisplayAntialiasing, resolveGrassBlur, resolveGraphicsSettings, selectsGrassBlur, warmupMesh, webGlSceneSamples, WebGlDisplayPost,
  type AntialiasingMode, type FrameProfileTarget, type LodSelectionPolicy, type RenderRuntimeProfile, type Lighting, type PostProcessingProfile, type Style } from "#render-engine";

type CaptureGraphics = (settings: RenderRuntimeProfile["settings"]) => Readonly<Record<string, unknown>>;

function settingsKey(value: unknown): string | undefined {
  return JSON.stringify(value, (_, entry) => entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry);
}

/** Builds a translucent inspection surface from Rust-owned navigation polygons. */
function navigationSurface(data: NavigationMesh, color: number): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(data.vertices.flat(), 3));
  const indices: number[] = [];
  for (const polygon of data.polygons) {
    for (let i = 1; i + 1 < polygon.length; i++) indices.push(polygon[0], polygon[i], polygon[i + 1]);
  }
  geometry.setIndex(indices);
  const surface = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false }));
  surface.position.z = 0.025;
  return surface;
}

/** Where a mesh's geometry lives: its chunk's own arrays in a chunked packet (no scene-wide join), else the scene's. */
interface MeshArrays {
  positions: Float32Array; normals: Float32Array; uvs: Float32Array; colors: Float32Array; indices: Uint32Array;
  vertexStart: number; indexStart: number; chunk?: PacketChunk;
}
function meshArrays(packet: ScenePacket, source: SceneMesh): MeshArrays {
  const at = packet.chunks && chunkOf(packet, source);
  if (at) {
    const { chunk } = at;
    return { positions: chunk.positions, normals: chunk.normals, uvs: chunk.uvs, colors: chunk.colors, indices: chunk.indices,
      vertexStart: at.vertexStart, indexStart: at.indexStart, chunk };
  }
  return { positions: packet.positions, normals: packet.normals, uvs: packet.uvs, colors: packet.colors, indices: packet.indices,
    vertexStart: source.vertexStart, indexStart: source.indexStart };
}

/** The identity of a mesh's geometry in a chunked packet: its chunk's data and its place there. A chunk kept by an update
 * keeps its data token, so its meshes are kept without comparing their values. */
function chunkGeometry(arrays: MeshArrays): string | undefined {
  return arrays.chunk && `${arrays.vertexStart}/${arrays.indexStart}`;
}

/** Compares uploaded attributes against current Rust buffers without allocating replacement geometry. */
function sameGeometry(mesh: THREE.Mesh, packet: ScenePacket, source: SceneMesh, arrays = meshArrays(packet, source)): boolean {
  if (arrays.chunk && mesh.userData.chunkGeometry === arrays.chunk.geometry) return mesh.userData.chunkRange === chunkGeometry(arrays);
  const matches = (current: ArrayLike<number>, incoming: ArrayLike<number>, start: number, count: number): boolean => {
    if (current.length !== count) return false;
    for (let i = 0; i < count; i++) if (current[i] !== incoming[start + i]) return false;
    return true;
  };
  // A mesh showing GPU-baked maps is drawn with its atlas's geometry; the packet's is kept beside it (scene-bake.ts).
  const geometry = (mesh.userData.sourceGeometry as THREE.BufferGeometry | undefined) ?? mesh.geometry;
  if (!matchesMeshAttributes(geometry, packet.meshAttributes?.get(source.id))) return false;
  const tangents = packet.manifest.meshTangents?.[source.id];
  const currentTangents = geometry.getAttribute("tangent");
  if (Boolean(tangents) !== Boolean(currentTangents)) return false;
  if (tangents && currentTangents) {
    if (currentTangents.count !== tangents.length) return false;
    for (let vertex = 0; vertex < tangents.length; vertex++) {
      for (let axis = 0; axis < 4; axis++) {
        if (currentTangents.array[vertex * 4 + axis] !== Math.fround(tangents[vertex][axis])) return false;
      }
    }
  }
  const { vertexStart, indexStart } = arrays;
  return matches(geometry.getAttribute("position").array, arrays.positions, vertexStart * 3, source.vertexCount * 3)
    && matches(geometry.getAttribute("normal").array, arrays.normals, vertexStart * 3, source.vertexCount * 3)
    && matches(geometry.getAttribute("uv").array, arrays.uvs, vertexStart * 2, source.vertexCount * 2)
    && matches(geometry.getAttribute("color").array, arrays.colors, vertexStart * 3, source.vertexCount * 3)
    && matches(geometry.getIndex()!.array, arrays.indices, indexStart, source.indexCount);
}

/** A shaded material as the viewer holds it: the uniforms every mesh of it shares, and its plan's when it bakes from one. */
interface ShadedMaterial {
  uniforms: Record<string, THREE.IUniform>;
  material: MaterialShading;
  /** The parameter values last applied, to tell a change from a repeat. */
  values: string;
  plan?: { uniforms: Record<string, THREE.IUniform>; material: MaterialShading };
  /** A layered slot's weathering layers, lowest first, as its GPU bake composes them (`SceneBakeTarget.stack`). */
  layers?: { id: string; material: MaterialShading; uniforms: Record<string, THREE.IUniform>; reads: Record<string, string>; values: string }[];
  /** The stack material each channel of a layered slot's result comes from. */
  channels?: Record<string, string>;
  /** Why a layered slot's layers cannot be composed on the GPU. */
  stackError?: string;
}
/** A material's shading with the hybrid plan the engine adds for programs with CPU-only parts (`shade_project`). */
type PlannedShading = MaterialShading & { plan?: { shader: MaterialShading["shader"]; seedValues: number[] } };
/** A layer of a layered slot as `shade_project` describes it (`metadata.layers`). */
interface LayerShading {
  id: string; entry: string; parameters?: Record<string, unknown>; reads?: Record<string, string>;
  metadata?: { parameters?: { name: string; default: unknown }[] };
  plan?: { shader: MaterialShading["shader"]; seedValues: number[] }; planError?: string;
  wgsl?: { shader: MaterialWgslEntry; seeds: Record<string, number> };
  wgslError?: string;
}
/** A layered slot's shading: its base program with its layers and where each channel of the result comes from. */
type LayeredShading = MaterialShading & { layers?: LayerShading[]; channels?: Record<string, string> };
/**
 * Asks `prepareShading` for GPU-baked maps once the first look is shown: the receivers' atlas layouts from the engine
 * (`layout_project`) and, for programs with CPU-only parts, a source of their CPU-baked fields.
 */
export interface SceneBakeRequest { layouts: ProjectLayouts; fields?: FieldSource; vertexTints?: boolean | ((id: string) => boolean); allowanceMiB?: number; uncapped?: boolean }
/** Materials prepared for a scene's meshes while the scene before it is still displayed: put on them, or given up. */
export interface SceneLook {
  backend?: "webgpu";
  prepareMaterialLod?(mesh: THREE.Mesh, definition: SceneMaterial, material: THREE.Material): import("three/webgpu").NodeMaterial | null | undefined;
  commit(): void;
  discard(): void;
}

function shadingReceiver(source: SceneMesh | SceneBatch): string {
  return ("template" in source && source.template) || source.id;
}

/**
 * Whether the editor draws its looks on WebGPU: the default wherever the browser offers it.
 * `?renderer=webgl` keeps the plain-PBR WebGL fallback.
 */
export function editorUsesWebGpu(parameters: URLSearchParams): boolean {
  return parameters.get("renderer") !== "webgl" && typeof navigator !== "undefined" && "gpu" in navigator;
}

type LiveRegistry = { register(material: THREE.Material, live: LiveSource["operations"], lookup: LiveSource["lookup"]): string[]; forget(material: THREE.Material): void };

/**
 * Put a packet material's live operations in the WebGPU look's operation set before its portable material is
 * prepared, and return the operations the look draws for it. The look forgets what it registered when it goes.
 */
function registerLive(renderer: { operations: LiveRegistry }, material: THREE.Material, registered: Set<THREE.Material>): string[] {
  const live = material.userData.liveSource as LiveSource | undefined;
  if (!live) return [];
  registered.add(material);
  return renderer.operations.register(material, live.operations, live.lookup);
}

/** Whether a material has live operations the WebGPU look would draw per material (the foliage crown draws a light ramp). */
function drawsLive(material: THREE.Material): boolean {
  return (material.userData.liveSource as LiveSource | undefined)?.operations.some(operation => operation.id !== "lightRamp") ?? false;
}
/** The uniforms of a program material that describe its mesh, not its program (see `programMaterial`). */
const RECEIVER_UNIFORMS = ["ms_features", "ms_feature_count", "ms_feature_selectors", "ms_zones", "ms_zone_count", "ms_gravity", "ms_bounds_min", "ms_bounds_max", "msObjectFromWorld", "msAnchorFromWorld", "msMapping"];

function receiverUniforms(material: THREE.Material): Record<string, THREE.IUniform> {
  const uniforms = material.userData.programUniforms as Record<string, THREE.IUniform | undefined>;
  const receiver: Record<string, THREE.IUniform> = {};
  for (const name of RECEIVER_UNIFORMS) {
    const uniform = uniforms[name];
    if (uniform) receiver[name] = uniform;
  }
  return receiver;
}

/**
 * How long a newly shaded scene waits for its baked maps alone before its per-pixel looks start compiling beside them
 * (whichever is ready first is then shown first).
 */
const FIRST_LOOK_HEDGE_MS = 2000;
/**
 * Atlas texels beyond which a scene's maps are known to take longer than the hedge on any GPU (the procedural building,
 * 77 million texels, bakes in about 8 s on a fast one), so its per-pixel looks start compiling at once.
 */
const FIRST_LOOK_HEAVY_TEXELS = 24_000_000;

/** The geometry a scene's packet gave a mesh, whichever look the mesh shows (scene-bake.ts keeps it beside a baked look's). */
function sourceGeometry(mesh: THREE.Mesh): THREE.BufferGeometry {
  return (mesh.userData.sourceGeometry as THREE.BufferGeometry | undefined) ?? mesh.geometry;
}

type EditableBinding = Pick<ReturnType<typeof bindWgslMaterial>, "prepareParameters">
  & Partial<Pick<ReturnType<typeof bindWgslMaterial>, "layerCount" | "setScreenAntialiasing">>;
interface EditableLook {
  foliage: Map<THREE.Mesh, EditableFoliageBinding>;
  fields?: EditableGroundFields;
  grassBoundary?: EditableGrassBoundary;
  grassBlur?: GrassBlurView;
  features: ReadonlyMap<readonly number[], ReturnType<typeof featureBinding>>;
  zones: ReadonlyMap<ZoneRows, { texture: THREE.DataTexture; count: number }>;
  materials: Map<THREE.Mesh, import("three/webgpu").NodeMaterial>;
  bindings: Map<string, EditableBinding[]>;
  /** Packet materials whose live operations the look registered with the renderer. */
  registered: Set<THREE.Material>;
  /** The live operations the look draws on each mesh. */
  drawn: Map<THREE.Mesh, string[]>;
  /** With GPU-baked maps: each baked mesh's per-pixel look, which `materials` holds while the mesh is not showing its maps. */
  perPixel?: Map<THREE.Mesh, import("three/webgpu").NodeMaterial>;
  /** With GPU-baked maps: the programs the bake draws, by material, whose uniforms follow the look's values. */
  bake?: Map<string, ShadedMaterial>;
  /** With GPU-baked maps: the bake targets' GLSL looks (`SceneBakeTarget.shader`), never drawn here, owned by the look. */
  receiverLooks?: THREE.Material[];
}

/** A baked look on WebGPU: the baked maps on the WebGPU device and the material drawing them (`bridgeBakedLook`). */
interface WebGpuBakedLook { source: THREE.MeshStandardMaterial; node: import("three/webgpu").NodeMaterial; drawn: string[]; maps: BridgedAtlasMaps }

/** A material image that does not decode: a fault of the project, not of the renderer drawing it. */
class MaterialImageError extends Error {}

/** Puts a material's values on the uniforms its GPU bake reads, layers included (`ShadedMaterial`). */
function applyShadedValues(entry: ShadedMaterial, values: Record<string, unknown>, layers?: Record<string, unknown>[]): "changed" | "unchanged" | "mismatch" {
  // A layered slot's layers' values (each layer's own parameters), when the bake composes them.
  const changedLayers = entry.layers && layers ? entry.layers.filter((layer, index) => JSON.stringify(layers[index] ?? {}) !== layer.values) : [];
  if (entry.layers && layers && layers.length !== entry.layers.length) return "mismatch";
  const next = JSON.stringify(values);
  if (next === entry.values && !changedLayers.length) return "unchanged";
  for (const layer of changedLayers) {
    const given = layers![entry.layers!.indexOf(layer)] ?? {};
    layer.values = JSON.stringify(given);
    setParameters(layer.uniforms, layer.material, given);
  }
  entry.values = next;
  setParameters(entry.uniforms, entry.material, values);
  if (entry.plan) setParameters(entry.plan.uniforms, entry.plan.material, values);
  return "changed";
}

/** Feature and zone textures are uploaded as float32, including their signed directions. */
function hashNumbers(values: number[]): string {
  return hashFloats(Float32Array.from(values));
}

/**
 * One shaded mesh and the programs that follow its first look: the material it shows now (`first`), how to make the one
 * with per-pixel relief (`pixel`, where the program has a height) and how to make the one it settles on (`settled`: the
 * same relief with every noise inline, which compiles slowest and draws fastest; see `programMaterial`).
 */
interface ReliefRefinement { mesh: THREE.Mesh; first: THREE.Material; source: string; pixel?: () => THREE.MeshStandardMaterial; settled?: () => THREE.MeshStandardMaterial }

/**
 * One mesh that shows GPU-baked maps and the per-pixel look it shows while a value changes: `settled` makes that look
 * in the form that draws fastest and compiles slowest (see `programMaterial`), which takes the first one's place once
 * the scene is up and nothing else wants the GPU (`settleEditLooks`). `source` names the program.
 */
interface EditLook { mesh: THREE.Mesh; source: string; settled: () => THREE.MeshStandardMaterial }

/** How long the baked scene must have been at rest before a per-pixel look for edits starts compiling in its settled form. */
const EDIT_LOOK_REST_MS = 250;

/** Minimal Z-up scene adapter. Owns GPU resources; all model geometry and materials arrive from Rust. */
export class RustScene {
  private packetLods?: PacketLods;
  private readonly cachePacketLodBounds = new URLSearchParams(location.search).get("packetLodBounds") === "on";
  private packetMaterialLods?: PacketMaterialLods;
  private lodDebug?: LodDebugView;

  setLodDebug(mode: LodDebugMode | undefined): void {
    this.lodDebug?.dispose();
    this.lodDebug = mode ? new LodDebugView(mode) : undefined;
    this.invalidate();
  }

  private readonly visitDebugLevels: LodDebugVisit = (mode, mark) => {
    if (mode === "material") this.packetMaterialLods?.visitDebugLevels(mark);
    else {
      this.foliage.visitDebugLevels(mark);
      this.packetLods?.visitDebugLevels(mark);
    }
  };

  private materialLodHooks() {
    const materials = this.packetMaterialLods;
    return materials?.size ? { restoreMaterials: () => materials.restore(),
      frameMaterials: (camera: THREE.Camera, height: number, editing: boolean) =>
        materials.frame(camera, height, editing, this.graphics.lodPolicy, this.graphics.materialLevelOffset, this.editableLook?.materials) } : {};
  }
  private selectPacketLods(height: number): void {
    const { geometryLodBias, materialLodBias, meshLevelOffset } = this.graphics;
    this.packetLods?.frame(this.camera, height * geometryLodBias, this.lodEditing || !this.previewLods,
      height * materialLodBias, this.reducedGeometry, meshLevelOffset, this.graphics.lodPolicy);
  }
  private lodEditing = false;
  private readonly lodSize = new THREE.Vector2();
  private graphics = resolveGraphicsSettings();
  private captureGraphics?: CaptureGraphics;
  private reducedGeometry = false;
  private readonly surfaceDetailQuality = { value: this.graphics.artisticDistanceScale ?? 1 };
  private drawBudget: FrameProfileTarget["drawBudget"];
  private screenAntialiasing?: AntialiasingMode;
  private profileAntialiasing?: AntialiasingMode;
  private graphicsAntialiasing: AntialiasingMode = "msaa";
  private graphicsAntialiasingOverride?: AntialiasingMode;
  private displayAntialiasing?: boolean;
  private smoothSamples: 1 | 4 = 4;
  private projectLodPolicy?: LodSelectionPolicy;
  private viewLodPolicy?: LodSelectionPolicy;
  private postProcessing?: PostProcessingProfile;
  private displayPost?: WebGlDisplayPost;
  private previewLods = true;
  /** Editing handles/layouts use canonical geometry; world previews select authored levels. */
  setLodEditing(editing: boolean): void {
    this.lodEditing = editing;
    void this.texturePool.setDensity(editing || !this.previewLods ? 1 : this.graphics.maxTextureDensity);
    this.invalidate();
  }

  /** Frames an opened scene at its saved perspective, respecting camera settings in the link. */
  showPerspective(view: SceneView): void {
    if (this.view.fixed || !(this.camera instanceof THREE.PerspectiveCamera)) return;
    this.camera.position.fromArray(view.position);
    this.controls.target.fromArray(view.target);
    this.camera.fov = view.fov;
    this.view.fov = view.fov;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.host.dataset.camera = JSON.stringify({
      position: view.position, target: view.target, projection: view.projection, fov: view.fov,
    });
    this.invalidate();
  }
  private readonly renderer = new THREE.WebGLRenderer({ antialias: true });
  /** Foliage batches drawn by their shader families (foliage.ts); `?foliage=lit|painted` overrides each batch's profile. */
  private readonly foliage = new FoliageView(this.renderer, new URLSearchParams(location.search).get("foliage"));
  /** A plant's leaves blurred among themselves (`?leafblur=<meters>`, foliage-blur.ts). */
  readonly foliageBlur = (() => {
    const query = new URLSearchParams(location.search);
    const meters = Number(query.get("leafblur"));
    return meters > 0 ? new FoliageBlur(this.renderer, meters, Number(query.get("leafblurmix") ?? 0.6), query.get("leafrepaint") === "1") : null;
  })();
  private readonly grassBlurQuery = new URLSearchParams(location.search);
  private grassBlur = resolveGrassBlur(undefined, this.grassBlurQuery);
  private grassBlurPass?: FoliageBlur;

  private grassBlurBinding(meshes: Iterable<THREE.Mesh>): GrassBlurView | undefined {
    const selection = this.grassBlur;
    if (!selection) return;
    const targets = new Set<THREE.Mesh>();
    for (const mesh of meshes) if (selectsGrassBlur(selection, mesh.userData.foliage)) targets.add(mesh);
    if (targets.size) return { pixels: selection.pixels, meshes: targets };
  }

  private updateGrassBlur(camera: Style["camera"]): void {
    const before = this.grassBlur;
    const next = resolveGrassBlur(camera?.grassBlur, this.grassBlurQuery);
    this.grassBlur = next;
    const editable = this.editableLook;
    if (!editable) return;
    if (next && before && before.patch === next.patch && before.from === next.from) {
      if (editable.grassBlur) editable.grassBlur.pixels = next.pixels;
    } else editable.grassBlur = this.grassBlurBinding(editable.foliage.keys());
  }

  /**
   * Soft parts' colours blurred among themselves (`?clumpblur=<pixels>`, foliage-blur.ts soft; `?clumpblurmix=` how
   * much): meshes that set `userData.clumpBlur` (the grass clumps, grass-clumps.ts) keep their soft coverage while the
   * borders between their lit and shaded parts run together.
   */
  readonly clumpBlur = (() => {
    const query = new URLSearchParams(location.search);
    const pixels = Number(query.get("clumpblur"));
    return pixels > 0 ? new FoliageBlur(this.renderer, 0, Number(query.get("clumpblurmix") ?? 1), false, { layer: 11, pixels, soft: true, detailLayer: 12 }) : null;
  })();
  /** The canopy masses' leafy stroke edges (`?strokes=1`; `strokeband`, `strokeamount`, `stroketile` in meters). */
  readonly strokeEdges = STROKES ? (() => {
    const query = new URLSearchParams(location.search);
    const number = (name: string, fallback: number) => { const v = Number(query.get(name)); return query.has(name) && Number.isFinite(v) ? v : fallback; };
    return new StrokeEdges(this.renderer, leafBrushTexture(), { band: number("strokeband", 0.05), amount: number("strokeamount", 0.9), tile: number("stroketile", 0.7), bite: number("strokebite", 0.3), bands: STROKE_BANDS });
  })() : null;
  private foliageReported = "";
  private readonly scene = new THREE.Scene();
  private playingObjects = false;

  /** Allow an independent Play world to draw active objects over the retained edit scene. */
  openPlaySurface() {
    this.playingObjects = true;
    const redraw = () => {
      if (this.shadows) this.renderer.shadowMap.needsUpdate = true;
      this.editableRenderer?.invalidateShadows();
      this.scheduleRedraw();
    };
    return { model: this.models, redraw,
      release: () => { this.playingObjects = false; redraw(); } };
  }
  private readonly backdrop = new THREE.Color("#d5d7ce");
  private reflectionPreview?: ReflectionPreview;
  private previewProbesEnabled = true;
  private readonly view = parseView(new URLSearchParams(location.search));
  private readonly camera = viewCamera(this.view);
  private readonly controls: OrbitControls;
  private readonly walk: InspectionWalk;
  private walking = false;
  private readonly resize: ResizeObserver;
  private readonly models = new THREE.Group();
  private staticBatches?: PacketStaticBatches;
  private paneBatches?: PacketPaneBatches;
  private readonly batchPanes = new URLSearchParams(location.search).get("packetPaneBatches") === "on";
  private readonly paneTint = new URLSearchParams(location.search).get("packetPaneTint") === "on";
  private readonly batchPacketDraws = new URLSearchParams(location.search).get("packetStaticBatches") === "on";
  private readonly packetBatchCellMeters = (() => {
    const value = Number(new URLSearchParams(location.search).get("packetBatchCellMeters"));
    return Number.isFinite(value) && value > 0 ? value : 8;
  })();
  private readonly packetBatchMaxSources = (() => {
    const value = Number(new URLSearchParams(location.search).get("packetBatchMaxSources"));
    return Number.isSafeInteger(value) && value >= 2 ? value : 256;
  })();
  private readonly batchPacketInstances = new URLSearchParams(location.search).get("packetInstanceBatches") === "on";
  private readonly compactPacketBatches = new URLSearchParams(location.search).get("packetBatchIndex") === "on";
  private readonly cachePacketVisibility = new URLSearchParams(location.search).get("packetVisibilityCache") === "on";
  private readonly cachePacketBatches = new URLSearchParams(location.search).get("packetBatchCache") === "on";
  private batchPass: "idle" | "fixture-depth" | "canonical-color" | "batch-color" = "idle";
  private readonly drawPacketColor = (draw: () => void) => {
    this.batchPass = "batch-color";
    const selection = this.cachePacketVisibility && !this.editableLook?.foliage.size && this.placementRevision === undefined
      ? this.packetLods?.cameraVisibilityRevision : undefined;
    this.staticBatches!.draw(draw, this.cachePacketBatches, selection);
  };
  private readonly placementTransforms = new PlacementTransforms();
  private batchPlacementOwners: Record<string, string[]> = {};
  private placementRevision?: number;
  private pendingPlacement?: { moves: readonly PlacementMove[]; revision: number };
  private regeneratedFootprint?: FootprintGeometry;
  private displayedMaterialDefinitions: ScenePacket["manifest"]["materials"] = [];
  private preparingFootprint?: FootprintGeometry;
  private previousPlantPacket?: ScenePacket;
  private readonly texturePool = new TexturePool(this.renderer, () => this.invalidate());
  private textureLeases = new Set<string>();
  /** Shaded materials by identity: the uniforms every mesh of the material shares. */
  private shading = new Map<string, ShadedMaterial>();
  private readonly programImages = new ProgramTextureCache();
  private navigation?: THREE.Group;
  private itemGuides?: THREE.Group;
  /** Features, anchors, decal outlines and drag handles of the scene's items (item-overlays.ts). */
  private readonly itemOverlays: ItemOverlays;
  private collisionIds = new Set<string>();
  private selected?: string;
  /** Explicit selection changes, including a click on empty space, supersede a pending rename. */
  selectionRevision = 0;
  private sceneId?: string;
  private displayedRevision?: number;
  /** A settle update for the displayed scene, held while a walk is under way. */
  private settledForWalk?: ScenePacket;
  private frame = 0;
  private closed = false;
  /**
   * How this view lights and renders its scene, whatever the materials: the lights, shadows and their look, ambient
   * occlusion, tone mapping. Built from the scene's lighting record (`setLighting`; the shipped look until one is
   * given), with the page's parameters on top as session overrides.
   */
  private readonly lights: SceneLighting;
  private authoredLighting?: { record: Lighting; style: Style; city: boolean };
  /** Whether the viewer casts and receives shadows (the record's sun casts them, unless `?shadows=off`). */
  get shadows(): boolean { return this.lights.shadows; }
  get cameraView(): SceneView {
    return {
      ...this.view, fixed: true, position: this.camera.position.toArray(), target: this.controls.target.toArray(),
      ...(this.camera instanceof THREE.PerspectiveCamera ? { fov: this.camera.fov } : { height: this.view.height / this.camera.zoom }),
    };
  }
  /** The shadows' look, patched into every scene material; it draws three.js's plain shadows while the style is `plain`. */
  private get shadowStyle(): ShadowStyle { return this.lights.shadowStyle; }

  /** Draws one frame now: through the ambient occlusion when it is on, else straight to the canvas. */
  private draw(): void {
    if (this.foliageWind) beginFoliageWindFrame();
    if (this.pendingPlacement) {
      const { moves, revision } = this.pendingPlacement;
      this.staticBatches?.invalidateSources();
      this.pendingPlacement = undefined;
      this.packetLods?.setEditingSources(new Set(moves.flatMap(move => move.owners)));
      const shown = this.placementTransforms.apply(this.models.children as THREE.Mesh[], this.batchPlacementOwners, moves);
      if (!shown) this.packetLods?.setEditingSources(new Set());
      this.editableRenderer?.invalidateShadows();
      this.placementRevision = shown ? revision : undefined;
      if (shown && moves.some(move => move.footprint)) {
        this.host.dataset.footprintDragLook = this.placementTransforms.hulls.children.some(mesh => mesh.visible) ? "hull" : "resident-materials";
      } else delete this.host.dataset.footprintDragLook;
      if (this.navigation) this.navigation.visible = !shown;
    }
    // The near plane follows the view, so depth stays precise far away (depth-range.ts).
    fitNearPlane(this.camera, this.walking ? null : this.controls.target);
    this.camera.updateMatrixWorld();
    const { geometryLodBias, renderScale } = this.graphics;
    const lodBias = this.previewLods ? geometryLodBias * renderScale : false;
    if (this.editableLook && this.editableRenderer) {
      this.editableRenderer.size(this.host.clientWidth, this.host.clientHeight, this.renderer.getPixelRatio());
      const height = this.editableRenderer.renderer.getDrawingBufferSize(this.lodSize).y;
      if (this.editableLook.foliage.size) this.foliage.update(this.models, this.camera, this.lights.sun, this.shadows, lodBias,
        () => this.editableRenderer!.invalidateShadows(), { viewport: height * geometryLodBias, ceiling: this.graphics.meshLevelOffset ?? 0, policy: this.graphics.lodPolicy });
      this.selectPacketLods(height);
      if (this.lodDebug) {
        const { renderer } = this.editableRenderer;
        renderer.info.reset();
        this.lodDebug.draw(renderer, this.scene, this.camera, this.models, this.visitDebugLevels);
        this.frameStats = { calls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles };
      } else {
        const materials = this.packetMaterialLods?.gpuBindings(this.editableLook.materials) ?? this.editableLook.materials;
        const batchColor = !this.playingObjects && this.staticBatches && !this.lights.pendingFixtureShadows;
        this.batchPass = batchColor ? "canonical-color" : this.staticBatches ? "fixture-depth" : "idle";
        const presenter = this.editableRenderer, look = this.editableLook;
        const render = () => presenter.render(materials, this.editableFrame(), look.foliage, look.fields, look.grassBoundary,
          look.grassBlur, batchColor ? this.drawPacketColor : undefined);
        this.frameStats = !this.playingObjects && this.paneBatches ? this.paneBatches.draw(presenter.renderer, this.camera, this.scene, render) : render();
      }
      this.notePlacementFrame();
      return;
    }
    // Foliage first: its tiles are culled and its levels chosen for this view (foliage.ts).
    const height = this.renderer.getDrawingBufferSize(this.lodSize).y;
    const foliage = this.foliage.update(this.models, this.camera, this.lights.sun, this.shadows, lodBias, undefined,
      { viewport: height * geometryLodBias, ceiling: this.graphics.meshLevelOffset ?? 0, policy: this.graphics.lodPolicy });
    this.selectPacketLods(height);
    // Draw calls and triangles of the whole frame: the shadow pass, the scene and any passes after it.
    this.renderer.info.reset();
    if (this.lodDebug) {
      // The regular color pass composites these foliage layers separately.
      const layers = this.camera.layers.mask;
      try {
        if (this.strokeEdges) this.camera.layers.enable(STROKE_LAYER);
        if (this.foliageBlur) this.camera.layers.enable(BLUR_LAYER);
        if (this.clumpBlur) { this.camera.layers.enable(11); this.camera.layers.enable(12); }
        this.lodDebug.draw(this.renderer, this.scene, this.camera, this.models, this.visitDebugLevels);
      } finally { this.camera.layers.mask = layers; }
      this.frameStats = { calls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles };
      this.notePlacementFrame();
      return;
    }
    // Stroke edges: the canopy masses leave the scene's own pass and are painted over it with leafy edges.
    let strokeAnchor: THREE.Vector3 | null = null;
    if (this.strokeEdges) {
      for (const mesh of this.models.children) {
        if (mesh.userData.foliage?.family !== "hull") continue;
        mesh.layers.set(STROKE_LAYER);
        const origin = ((mesh as THREE.Mesh).material as THREE.Material).userData?.foliageUniforms?.msFoliageOrigin?.value as THREE.Vector3 | undefined;
        if (mesh.visible && origin && !strokeAnchor) strokeAnchor = origin.clone();
      }
    }
    // Foliage blur: a plant's leaves leave the scene's own pass and are drawn over it with their colours blended.
    let blurAnchor: THREE.Vector3 | null = null;
    if (this.foliageBlur) {
      for (const mesh of this.models.children) {
        // A plant's leaves, or a part that asks for the blur (the painted-mass prototype's, with its own anchor).
        const asks = mesh.userData.blurAnchor as THREE.Vector3 | undefined;
        if (mesh.userData.foliage?.family !== "leaves" && !asks) continue;
        mesh.layers.set(BLUR_LAYER);
        const origin = asks ?? ((mesh as THREE.Mesh).material as THREE.Material).userData?.foliageUniforms?.msFoliageOrigin?.value as THREE.Vector3 | undefined;
        if (mesh.visible && origin && !blurAnchor) blurAnchor = origin.clone();
      }
    }
    const grassLayers: [THREE.Object3D, number][] = [];
    const grassBlur = this.grassBlur;
    if (grassBlur) for (const mesh of this.models.children) {
      if (!mesh.visible || !mesh.layers.test(this.camera.layers) || !selectsGrassBlur(grassBlur, mesh.userData.foliage)) continue;
      grassLayers.push([mesh, mesh.layers.mask]);
      mesh.layers.set(grassBlurLayer);
    }
    let clumpAnchor: THREE.Vector3 | null = null;
    if (this.clumpBlur) {
      for (const mesh of this.models.children) {
        // Parts with `clumpDetail` go after the blurred ones, unblurred (the thin grass tufts).
        if (mesh.userData.clumpDetail) { mesh.layers.set(12); continue; }
        if (!mesh.userData.clumpBlur) continue;
        mesh.layers.set(11);
        if (mesh.visible && !clumpAnchor) clumpAnchor = this.controls.target.clone();
      }
    }
    try {
      const aa = this.profileAntialiasing;
      this.lights.render(aa === undefined ? undefined : webGlSceneSamples(aa));
      if (this.clumpBlur) this.clumpBlur.render(this.scene, this.camera as THREE.PerspectiveCamera, clumpAnchor);
      if (grassBlur && grassLayers.length) {
        this.grassBlurPass ??= new FoliageBlur(this.renderer, 0, 1, true, { layer: grassBlurLayer, soften: true });
        this.grassBlurPass.render(this.scene, this.camera as THREE.PerspectiveCamera, this.controls.target, grassBlur.pixels);
      } else if (this.grassBlurPass) {
        this.grassBlurPass.dispose();
        this.grassBlurPass = undefined;
      }
      if (this.foliageBlur) this.foliageBlur.render(this.scene, this.camera as THREE.PerspectiveCamera, blurAnchor);
      if (this.strokeEdges) this.strokeEdges.render(this.scene, this.camera as THREE.PerspectiveCamera, strokeAnchor, this.strokeEdges.options.tile);
      this.displayPost?.apply(this.renderer, postDisplayAntialiasing(aa, this.displayAntialiasing));
    } finally {
      for (const [mesh, layers] of grassLayers) mesh.layers.mask = layers;
    }
    this.frameStats = { calls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles };
    this.notePlacementFrame();
    if (!foliage) { if (this.foliageReported) { delete this.host.dataset.foliage; this.foliageReported = ""; } return; }
    // The boundary field follows the sun, its shadow map (made during the frame) and the ground: when it was made again,
    // the next frame shows the blades it keeps.
    if (this.foliage.afterFrame(this.groundFields?.ground() ?? null)) this.invalidate();
    const stats = this.foliage.stats;
    const changed = `${stats.packs}:${stats.boundaryMade}:${this.foliage.profileOverride}`;
    if (changed !== this.foliageReported) {
      this.foliageReported = changed;
      this.host.dataset.foliage = JSON.stringify(this.foliage.describe());
    }
  }

  private notePlacementFrame(): void {
    if (this.placementRevision !== undefined) this.host.dataset.placementFrame = String(this.placementRevision);
    if (this.regeneratedFootprint && this.host.dataset.footprintGeometryFrame !== String(this.placementRevision)) {
      this.host.dataset.footprintGeometryFrame = String(this.placementRevision);
      this.host.dispatchEvent(new CustomEvent("footprintgeometryframe", { detail: this.placementRevision }));
    }
  }

  profileTarget = (): (FrameProfileTarget & { controls: OrbitControls }) | undefined => {
    if (this.closed || !this.models.children.length || this.walking) return;
    const { graphics, editableLook, postProcessing, captureGraphics } = this;
    const revision = this.host.dataset.revision;
    const editable = editableLook && this.editableRenderer;
    const render = () => {
      if (this.closed || this.walking || this.graphics !== graphics || this.postProcessing !== postProcessing ||
          this.editableLook !== editableLook || this.host.dataset.revision !== revision)
        throw Error("The viewport changed during the capture.");
      this.draw();
    };
    const view = { scene: this.scene, camera: this.camera, controls: this.controls, render, drawBudget: this.drawBudget,
      ...((this.staticBatches || this.paneBatches) && { captureFrameCounters: () => {
        const stats = this.staticBatches?.stats, panes = this.paneBatches?.stats;
        const batchColor = this.batchPass === "batch-color";
        return {
          ...(stats && { packetBatchGroups: stats.groups, packetBatchEligible: stats.eligible,
          packetBatchColorPass: Number(batchColor), packetBatchFixtureDepth: Number(this.batchPass === "fixture-depth"),
          packetBatchHierarchyFallback: Number(batchColor && this.staticBatches!.hierarchyFallback),
          packetBatchCanonicalColor: Number(this.batchPass === "canonical-color"),
          packetBatchActive: batchColor ? stats.active : 0, packetBatchReplaced: batchColor ? stats.replaced : 0,
          packetBatchIndexBytesUpdated: batchColor ? stats.indexBytesUpdated : 0 }),
          ...(panes && { packetPaneEligible: panes.eligible, packetPanePasses: panes.passes, packetPaneVisible: panes.visible,
            packetPaneRuns: panes.runs, packetPaneSaved: panes.saved, packetPaneIndexBytes: panes.indexBytesUpdated }),
        };
      } }),
      captureContext: captureGraphics && (() => ({ ...captureGraphics(graphics), ...(this.staticBatches && { packetStaticBatches: this.staticBatches.stats }), ...(this.paneBatches && { packetPaneBatches: this.paneBatches.stats }) })), suspendRedraws: () => {
      this.profiling = true;
      return () => {
        this.profiling = false;
        this.clock.last = undefined;
        this.invalidate();
      };
    } };
    return editable ? { ...view, backend: "webgpu", renderer: editable.renderer } : { ...view, backend: "webgl", renderer: this.renderer };
  };

  /**
   * Draws every foliage patch with `profile` (null: each batch's own) and resolves when its programs are compiled, with
   * how long that took (tests and measurements: the cold compile of a profile).
   */
  async setFoliageProfile(profile: FoliageProfile | null): Promise<{ compileMs: number }> {
    const changed = [...this.editableLook?.foliage ?? []].find(([mesh, draw]) =>
      "profile" in draw && draw.profile !== (profile ?? mesh.userData.foliage.profile));
    if (changed) {
      const [mesh] = changed;
      throw Error("Reopen the project to change the editable WebGPU " + mesh.userData.foliage.family + " profile on " + mesh.name + ".");
    }
    const made = this.foliage.setProfile(profile);
    const started = performance.now();
    const meshes = this.foliage.meshes();
    await this.compileLooks(meshes.map(mesh => ({ mesh, geometry: mesh.geometry, material: mesh.material as THREE.Material }))).catch(() => { /* compiled at the first draw */ });
    this.foliageReported = "";
    this.invalidate();
    return { compileMs: made.length ? performance.now() - started : 0 };
  }

  /** The foliage the view draws now, with the blades its vertex stage keeps counted on the CPU (tests and measurements). */
  foliageState(): { described: ReturnType<FoliageView["describe"]>; blades: ReturnType<FoliageView["countDrawnBlades"]> } {
    return { described: this.foliage.describe(), blades: this.foliage.countDrawnBlades(this.camera) };
  }

  /** Draw calls and triangles of the frame last drawn, every pass counted. */
  private frameStats = { calls: 0, triangles: 0 };
  private readonly localGeometries = new LocalGeometryPool();
  private readonly localMaterials = new LocalMaterialPool();
  /** Draws a frame now and says what it took (tests and measurements). */
  measureFrame(): { calls: number; triangles: number } {
    this.draw();
    return { ...this.frameStats };
  }

  /** Fits the sun's shadow camera to the models' bounds and asks for one new shadow map; the light direction is unchanged. */
  private fitShadows(): void {
    this.editableRenderer?.invalidateShadows();
    if (!this.reflectionPreview) { this.lights.fit(this.models); return; }
    const bounds = new THREE.Box3().setFromObject(this.models);
    this.lights.fitBounds(bounds);
    this.reflectionPreview.fit(bounds);
  }

  /** Display the compiler's new shape while MaterialSpec prepares its detailed finish, preserving the accepted scene. */
  async previewFootprintGeometry(packet: ScenePacket, current: () => boolean): Promise<void> {
    const revision = packet.manifest.revision;
    const live = () => !this.closed && current() && this.placementRevision === revision && !this.pendingPlacement;
    const owners = this.placementTransforms.footprintOwners();
    if (!owners || !live()) return;
    const accepted = new Map<string, { assignment: string | null; material: THREE.Material; mesh: THREE.Mesh }>();
    const roles = new Map<string, { assignment: string; material: THREE.Material } | null>();
    const programs = this.editableLook ? undefined : this.sceneBaker?.footprintPrograms();
    const definitions = new Map(this.displayedMaterialDefinitions.map(material => [material.id, JSON.stringify(material)]));
    const sameBinding = new Set<string | null>([null, ...packet.manifest.materials
      .filter(material => definitions.get(material.id) === JSON.stringify(material)).map(material => material.id)]);
    const stock = new Map<string, THREE.Material>();
    const role = (source: SceneMesh) => source.objectId + "|" + source.material + "|" + source.id.slice(source.objectId.length).replace(/-\d+(?=\/)/g, "-#");
    for (const item of this.models.children as THREE.Mesh[]) {
      const source = item.userData.source as SceneMesh;
      if (!owners.has(source.objectId) || !source.visible || Array.isArray(item.material)) continue;
      const material = programs?.get(item) ?? item.material;
      if (!sameBinding.has(source.material)) continue;
      const look = { assignment: source.material, material, mesh: item };
      accepted.set(source.id, look);
      if (!item.userData.shaded && source.material && (material as THREE.MeshStandardMaterial).map) stock.set(source.material, material);
      const key = role(source), family = item.userData.shaded ?? source.material ?? "";
      const existing = roles.get(key);
      if (existing === undefined) roles.set(key, { assignment: family, material });
      else if (existing && existing.assignment !== family) roles.set(key, null);
    }
    const mesh = await footprintGeometry(packet, owners, live, source => {
      const direct = accepted.get(source.id);
      if (direct?.assignment === source.material) {
        const item = direct.mesh;
        if (item.userData.sourceGeometry && item.userData.sourceGeometry !== item.geometry && item.material !== direct.material
          && sameGeometry(item, packet, source)) return { retained: item };
        return direct.material;
      }
      // A new repeated bay can use its siblings' agreed program. A new or ambiguous slot keeps its packet colors.
      return roles.get(role(source))?.material ?? (source.material ? stock.get(source.material) : undefined);
    });
    if (!mesh) return;
    if (!live()) { disposeFootprintGeometry(mesh); return; }
    this.discardFootprintGeometry();
    this.preparingFootprint = mesh;
    mesh.receiveShadow = this.shadows;
    this.updateMeshShadow(mesh);
    for (const child of mesh.children) {
      if (!(child instanceof THREE.Mesh)) continue;
      child.receiveShadow = this.shadows;
      this.updateMeshShadow(child);
    }
    try {
      await this.compileLooks(mesh.material.map(material => ({ mesh, geometry: mesh.geometry, material })));
      if (live() && this.preparingFootprint === mesh) {
        this.preparingFootprint = undefined;
        this.placementTransforms.showRegenerated(mesh.userData.retained);
        this.regeneratedFootprint = mesh;
        this.host.dataset.footprintMaterialCoverage = JSON.stringify(mesh.userData.coverage);
        this.scene.add(mesh);
        // The accepted sun map can shadow a newly exposed facade with the wall that moved away.
        if (this.shadows) this.renderer.shadowMap.needsUpdate = true;
        this.invalidate();
      }
    } finally {
      if (this.preparingFootprint === mesh) {
        this.preparingFootprint = undefined;
        disposeFootprintGeometry(mesh);
      }
    }
  }

  private discardFootprintGeometry(): void {
    if (this.preparingFootprint) {
      disposeFootprintGeometry(this.preparingFootprint);
      this.preparingFootprint = undefined;
    }
    if (!this.regeneratedFootprint) return;
    this.scene.remove(this.regeneratedFootprint);
    // The next draw shows either another gesture or the accepted scene after rollback.
    if (this.shadows) this.renderer.shadowMap.needsUpdate = true;
    disposeFootprintGeometry(this.regeneratedFootprint);
    this.regeneratedFootprint = undefined;
    delete this.host.dataset.footprintGeometryFrame;
    delete this.host.dataset.footprintMaterialCoverage;
  }

  /** Keep the newest input for the next draw. Shadow maps and contact fields refresh with the authoritative revision. */
  previewPlacements(moves: readonly PlacementMove[], revision: number): boolean {
    this.discardFootprintGeometry();
    const hadPreview = this.placementRevision !== undefined || this.pendingPlacement !== undefined;
    if (!hadPreview && !moves.length) return false;
    delete this.host.dataset.placementFrame;
    if (moves.length) {
      if (!hadPreview) this.walk.stop();
      this.pendingPlacement = { moves, revision };
    } else {
      this.pendingPlacement = undefined;
      this.placementTransforms.clear();
      this.packetLods?.setEditingSources(new Set());
      this.placementRevision = undefined;
      delete this.host.dataset.footprintDragLook;
      if (this.navigation) this.navigation.visible = true;
    }
    this.invalidate();
    return moves.length > 0;
  }

  /**
   * Lights the view by a scene's lighting record (see `lighting.ts`) and draws it in its style; the page's parameters
   * and the exposure control stay on top of them. Values change in place; only turning shadows, their look or
   * occlusion on or off recompiles programs.
   */
  setLighting(record: Lighting, style: Style = defaultStyle(), city = false): void {
    const before = this.authoredLighting;
    this.authoredLighting = { record, style, city };
    const { camera, ...look } = style;
    this.updateGrassBlur(camera);
    if (before && before.city === city) {
      const { camera: previousCamera, ...previousLook } = before.style;
      if (settingsKey(camera) !== settingsKey(previousCamera)
          && settingsKey(record) === settingsKey(before.record) && settingsKey(look) === settingsKey(previousLook)) {
        if (camera) this.lights.style.camera = camera;
        else delete this.lights.style.camera;
        this.stateLighting();
        this.invalidate();
        return;
      }
    }
    const hadShadows = this.shadows;
    const castFilter = this.lights.style.shadow.cast;
    this.lights.set(record, style, city);
    // Every look a mesh may show: the ones drawn now, and baked meshes' per-pixel and baked looks.
    if (this.editableLook) for (const material of new Set([...this.editableLook.materials.values(), ...this.editableLook.perPixel?.values() ?? [],
      ...[...this.webGpuBakedLooks.values()].map(look => look.node)])) {
      const toneMapped = material.userData.materialSpecPaint ? this.lights.style.finish.toneMapping : material.toneMapped;
      if (hadShadows !== this.shadows || castFilter !== this.lights.style.shadow.cast || toneMapped !== material.toneMapped) {
        material.toneMapped = toneMapped;
        material.needsUpdate = true;
      }
    }
    // Grass casts no shadow: its blades take the ground's shade at their roots (foliage.ts). A plant casts from its bark
    // and its canopy's shadow proxy (foliage-plants.ts).
    for (const mesh of this.models.children) {
      if (!(mesh instanceof THREE.Mesh)) continue;
      mesh.receiveShadow = this.shadows && [mesh.material].flat().some(material => !isShadowOnly(material));
      this.updateMeshShadow(mesh);
    }
    this.foliage.invalidate();
    this.fitShadows();
    this.stateLighting();
    this.invalidate();
  }

  private updateMeshShadow(mesh: THREE.Mesh): void {
    mesh.castShadow = this.shadows && !mesh.userData.decal
      && (mesh.userData.foliage ? mesh.userData.foliageCasts === true : hasDepthShadowCaster(mesh.material));
  }

  /** Apply display quality without rebuilding the packet, material recipes or export data. */
  setProjectLodPolicy(policy?: LodSelectionPolicy): void {
    this.projectLodPolicy = policy;
    this.graphics = { ...this.graphics, lodPolicy: this.viewLodPolicy ?? policy };
    this.invalidate();
  }

  setGraphicsProfile({ settings, diagnostics, legacyAssetPreset: preset, reducedGeometry, drawBudget, smoothSamples,
    antialiasing, displayAntialiasing }: RenderRuntimeProfile, captureGraphics?: CaptureGraphics): void {
    if (this.closed) return;
    this.viewLodPolicy = settings.lodPolicy;
    this.captureGraphics = captureGraphics;
    this.graphics = { ...settings, lodPolicy: settings.lodPolicy ?? this.projectLodPolicy };
    this.reducedGeometry = reducedGeometry ?? false;
    this.surfaceDetailQuality.value = settings.artisticDistanceScale ?? 1;
    if (this.editableRenderer) this.editableRenderer.surfaceDetailQuality.value = settings.artisticDistanceScale ?? 1;
    this.drawBudget = drawBudget;
    this.previewProbesEnabled = diagnostics.materials.reflectionProbes;
    if (this.reflectionPreview && !this.previewReflections) this.reflectionPreview.enabled.value = this.previewProbesEnabled;
    this.smoothSamples = smoothSamples;
    this.graphicsAntialiasing = antialiasing;
    this.graphicsAntialiasingOverride = diagnostics.effects.antialiasing;
    this.displayAntialiasing = displayAntialiasing;
    this.updatePostProcessing();
    this.previewLods = diagnostics.visibility.lod;
    void this.texturePool.setDensity(this.lodEditing || !this.previewLods ? 1 : settings.maxTextureDensity);
    const pixelRatio = Math.min(devicePixelRatio, 2) * settings.renderScale;
    if (this.renderer.getPixelRatio() !== pixelRatio) {
      this.renderer.setPixelRatio(pixelRatio);
      this.lights.resize();
    }
    this.texturePool.setAnisotropy(settings.materialAnisotropy);
    this.lights.setSunShadowMapSize(settings.sunShadowMapSize);
    this.lights.setFixtureShadowMapSize(settings.fixtureShadowMapSize);
    if (this.lights.setOverrides(lightingOverridesQuery(diagnostics))) {
      const authored = this.authoredLighting;
      this.setLighting(authored?.record ?? defaultLighting(), authored?.style, authored?.city);
    }
    this.host.dataset.graphics = JSON.stringify({
      preset, ...settings, pixelRatio, sunShadowMapSize: this.lights.sun.shadow.mapSize.x,
    });
    this.invalidate();
  }

  /** Update the editable viewport without recompiling scene inputs. */
  setPostProcessing(profile?: PostProcessingProfile): void {
    if (this.closed || this.postProcessing === profile) return;
    this.postProcessing = profile;
    this.updatePostProcessing();
    this.invalidate();
  }

  private updatePostProcessing(): void {
    const profile = this.postProcessing;
    const mode = postAntialiasing(profile, this.graphicsAntialiasing, this.graphicsAntialiasingOverride);
    this.profileAntialiasing = mode;
    this.displayPost?.dispose();
    this.displayPost = profile && new WebGlDisplayPost({ edgeBlur: false, displayAA: true }, profile);
    const materialMode = mode ?? this.graphicsAntialiasing;
    if (this.screenAntialiasing === materialMode) return;
    this.screenAntialiasing = materialMode;
    for (const bindings of this.editableLook?.bindings.values() ?? []) {
      for (const binding of bindings) binding.setScreenAntialiasing?.(materialMode);
    }
  }

  setBackdrop(color: string): void {
    this.backdrop.set(color);
    this.invalidate();
  }

  setReflectionPreview(skybox: boolean, probe: boolean): void {
    const preview = this.reflectionPreview;
    if (!preview) return;
    this.scene.background = skybox ? preview.skybox : this.backdrop;
    this.lights.setPreviewEnvironment(skybox ? preview.skybox : undefined);
    preview.enabled.value = probe;
    this.invalidate();
  }

  /** Why ambient occlusion the record leaves to its default is not drawn by this renderer (`software-occlusion.ts`), or null. */
  get ambientOcclusionDefault(): string | null { return this.lights.occlusionDefault; }

  /** States on the host what is drawn (`data-rendering`) and the record in effect with the session's overrides (`data-lighting`), for inspection and tests. */
  private stateLighting(): void {
    this.host.dataset.rendering = JSON.stringify({ shadows: this.shadows, shadowStyle: this.lights.styledShadows, ambientOcclusion: this.lights.occluding, contours: this.lights.outlining,
      ...(this.lights.edgeBlurring ? { edgeBlur: true } : {}),
      // Set where ambient occlusion nobody asked for is left off by this renderer's own default (software-occlusion.ts).
      ...(this.lights.occlusionDefault ? { ambientOcclusionDefault: this.lights.occlusionDefault } : {}) });
    this.host.dataset.lighting = JSON.stringify(this.lights.lighting);
    // The scene's style as authored; what is drawn also bears the page's and the tier's switches.
    this.host.dataset.style = JSON.stringify(this.authoredLighting?.style ?? defaultStyle());
  }

  /**
   * `inspect` hears what is selected: a mesh, or an instanced batch (its record, which has a mesh's fields) with the
   * index of the instance picked.
   */
  private canopyWork?: AbortController;

  constructor(private readonly host: HTMLElement, private readonly inspect: (mesh?: SceneMesh, instance?: number) => void,
    private readonly previewReflections = false, private readonly canopy?: FoliageCompiler) {
    // Frame statistics are reset by `draw`, once for all the passes of a frame.
    this.renderer.info.autoReset = false;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.host.dataset.backend = "webgl";
    this.scene.background = this.backdrop;
    if (previewReflections) this.reflectionPreview = new ReflectionPreview();
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener("change", this.scheduleRedraw);
    this.controls.target.fromArray(this.view.target);
    this.controls.update();
    this.walk = new InspectionWalk(this.renderer.domElement, this.camera, this.scheduleRedraw, active => {
      this.walking = active;
      this.controls.enabled = !active;
      if (!active) this.controls.target.copy(this.camera.position).addScaledVector(this.camera.getWorldDirection(new THREE.Vector3()), 3);
      // A settle that arrived during the walk: the next walk starts from its context.
      const settled = active ? undefined : this.settledForWalk;
      if (settled) queueMicrotask(() => {
        if (this.settledForWalk !== settled) return;
        this.settledForWalk = undefined;
        if (settled.manifest.revision === this.displayedRevision && !this.walk.engaged) this.walk.setPacket(settled);
      });
    }, text => host.dispatchEvent(new CustomEvent("walkstatus", { detail: text })));
    // The lights, shadows and ambient occlusion of the shipped look, until a scene brings its own record (`setLighting`).
    // Inspection overlays are drawn in the image but cast and receive no occlusion.
    this.lights = new SceneLighting(this.renderer, this.scene, this.camera, new URLSearchParams(location.search),
      // Foliage too: the occlusion's depth and normals are drawn without its shader families, so every candidate blade
      // would stand there unbent; it is left out of them and drawn in the image as usual.
      () => [...[this.navigation, this.itemGuides, this.itemOverlays.group].filter((group): group is THREE.Group => group !== undefined), ...this.foliage.meshes()],
      "z", (sun, finish) => {
        if (sun) programSun.value.fromArray(sun).normalize();
        else programSun.value.set(0, 0, 0);
        setPaintedFinishing(finish);
      });
    this.lights.set(defaultLighting(), defaultStyle());
    this.scene.add(this.models);
    this.scene.add(this.placementTransforms.hulls);
    this.scene.add(this.placementTransforms.pieces);
    this.stateLighting();
    host.append(this.renderer.domElement);
    this.itemOverlays = new ItemOverlays(this.renderer.domElement, this.camera, this.controls, this.invalidate,
      summary => { if (summary) host.dataset.itemOverlays = summary; else delete host.dataset.itemOverlays; });
    this.scene.add(this.itemOverlays.group);
    this.renderer.domElement.addEventListener("click", this.pick);
    this.renderer.domElement.addEventListener("webglcontextrestored", this.contextRestored);
    this.resize = new ResizeObserver(() => {
      const width = Math.max(1, host.clientWidth), height = Math.max(1, host.clientHeight);
      this.renderer.setSize(width, height);
      this.lights.resize();
      if (this.camera instanceof THREE.PerspectiveCamera) this.camera.aspect = width / height;
      else {
        this.camera.left = -this.view.height * width / height / 2;
        this.camera.right = -this.camera.left;
        this.camera.top = this.view.height / 2;
        this.camera.bottom = -this.camera.top;
      }
      this.camera.updateProjectionMatrix();
      this.invalidate();
    });
    this.resize.observe(host);
    document.addEventListener("visibilitychange", this.visibilityChanged);
    if (new URLSearchParams(location.search).get("animate") === "1") this.setContinuous(true);
    this.render();
  }

  /** A settle update brings the displayed scene's findings and architecture context; its geometry is the displayed
   * packet's, so only what reads the context (walking) takes the new packet. A walk under way takes it when it stops. */
  acceptSettled(packet: ScenePacket): void {
    if (packet.manifest.revision !== this.displayedRevision) return;
    if (this.walk.engaged) this.settledForWalk = packet;
    else this.walk.setPacket(packet);
  }

  /** Refresh picking and inspection on an unchanged display without rebinding geometry or restarting material jobs. */
  applyRetained(packet: ScenePacket): boolean {
    if (this.closed || packet.retainedFrom === undefined || packet.retainedFrom !== this.displayedRevision) return false;
    const descriptors = [...packet.manifest.meshes, ...(packet.manifest.batches ?? [])];
    if (descriptors.length !== this.models.children.length || descriptors.some((source, i) => source.id !== this.models.children[i].name)) return false;
    this.previewPlacements([], packet.manifest.revision);
    descriptors.forEach((source, index) => { this.models.children[index].userData.source = source; });
    this.staticBatches?.invalidateSources();
    this.packetLods?.dispose();
    this.packetLods = new PacketLods(this.scene, this.models, packet.manifest.geometryLods ?? [], this.materialLodHooks(), packet.manifest.assemblyLods, packet.manifest.batchPlacementOwners, this.cachePacketLodBounds);
    this.sceneId = packet.manifest.id;
    this.displayedRevision = packet.manifest.revision;
    this.host.dataset.revision = String(packet.manifest.revision);
    this.host.dataset.reusedMeshes = String(packet.manifest.meshes.length);
    if (this.previousPlantPacket) this.previousPlantPacket = packet;
    this.host.dataset.reusedPlantBatches = String(this.models.children.filter(mesh =>
      mesh.userData.paintedMass || mesh.userData.animeBark).length);
    this.clearNavigation();
    this.walk.setPacket(packet);
    this.inspect(descriptors.find(source => source.id === this.selected));
    this.invalidate();
    return true;
  }

  /** The caller supplies the very same isolated, building-local appearance project. Install the
   * compiler's new positions and collision packet while preserving uploaded atlases and programs. */
  async applyMaterialTranslation(packet: ScenePacket, previous: ScenePacket, owner: string, from: MaterialOrigin, to: MaterialOrigin, current: () => boolean): Promise<boolean> {
    const descriptors = packet.manifest.meshes;
    // The WebGPU editor's looks are bound to their receivers' frames: the scene is built again instead.
    if (this.closed || this.editableLook || previous.manifest.revision !== this.displayedRevision || descriptors.length !== this.models.children.length
      || !this.sceneBaker?.canMoveMaterialFrame(owner, from) || !rigidMaterialTranslation(previous, packet, owner, from, to)
      || descriptors.some((d, i) => d.id !== this.models.children[i].name)) return false;
    const moved = from.some((value, axis) => value !== to[axis]);
    const staged = new Map<THREE.Mesh, THREE.BufferGeometry>();
    let slice = performance.now();
    if (moved) for (const [i, descriptor] of descriptors.entries()) {
      if (descriptor.objectId !== owner) continue;
      const mesh = this.models.children[i] as THREE.Mesh, original = sourceGeometry(mesh), next = new THREE.BufferGeometry();
      next.setAttribute("position", new THREE.BufferAttribute(packet.positions.subarray(descriptor.vertexStart * 3, (descriptor.vertexStart + descriptor.vertexCount) * 3), 3));
      next.setAttribute("color", original.getAttribute("color"));
      next.setIndex(original.getIndex());
      next.computeBoundingBox();
      next.computeBoundingSphere();
      staged.set(mesh, next);
      if (performance.now() - slice >= 4) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (!current() || this.closed) return false;
        slice = performance.now();
      }
    }
    const install = await this.sceneBaker.prepareMaterialMove(owner, to, staged, current);
    if (!install || !current() || this.closed || previous.manifest.revision !== this.displayedRevision || !this.sceneBaker.canMoveMaterialFrame(owner, from)) return false;
    this.previewPlacements([], packet.manifest.revision);
    for (const [i, descriptor] of descriptors.entries()) {
      const mesh = this.models.children[i] as THREE.Mesh;
      mesh.userData.source = descriptor;
      if (descriptor.objectId !== owner || !moved) continue;
      commitPositions(sourceGeometry(mesh), staged.get(mesh)!);
      // A program-only look (a painted recipe, for example) has no baked entry of its own.
      const frame = (mesh.material as THREE.Material).userData.programUniforms?.msMaterialOrigin;
      if (frame) (frame.value as THREE.Vector3).fromArray(to);
    }
    install();
    this.staticBatches?.invalidateSources();
    this.packetLods?.dispose();
    // The moved material frame may have new procedural origins. Keep its live
    // original look until the next complete packet prepares matching alternatives.
    this.packetMaterialLods?.dispose(); this.packetMaterialLods = undefined;
    this.packetLods = new PacketLods(this.scene, this.models, packet.manifest.geometryLods ?? [], this.materialLodHooks(), packet.manifest.assemblyLods, packet.manifest.batchPlacementOwners, this.cachePacketLodBounds);
    if (moved) this.host.dataset.meshes = JSON.stringify(this.models.children.map(object => {
      const mesh = object as THREE.Mesh;
      return { id: mesh.name, bounds: [mesh.geometry.boundingBox!.min.toArray(), mesh.geometry.boundingBox!.max.toArray()], vertices: mesh.geometry.getAttribute("position").count };
    }));
    this.collisionIds = new Set(packet.manifest.colliders);
    this.clearNavigation();
    this.walk.setPacket(packet);
    this.inspect(descriptors.find(source => source.id === this.selected));
    this.displayedRevision = packet.manifest.revision;
    this.host.dataset.revision = String(packet.manifest.revision);
    this.host.dataset.reusedMeshes = String(descriptors.length);
    if (moved) {
      this.updateCameraRange(this.models);
      this.fitShadows();
      this.refreshSceneFields();
    }
    this.invalidate();
    return true;
  }

  /** Atomically replaces a scene and preserves selection; explicit new-file opens may request camera framing. */
  async apply(packet: ScenePacket, current: () => boolean = () => true, fit = false, decorate?: (meshes: THREE.Mesh[]) => Promise<SceneLook>): Promise<boolean> {
    this.canopyWork?.abort();
    const canopyWork = this.canopyWork = this.canopy ? new AbortController() : undefined;
    const created: THREE.Mesh[] = [];
    const textures = new Map<string, THREE.Texture>();
    const leases = new Set<string>();
    const identities = packet.assetIdentities ??= new Map<string, Promise<string>>();
    const previousMeshes = new Map(this.models.children.map(object => [object.name, object as THREE.Mesh]));
    const reused: { mesh: THREE.Mesh; source: SceneMesh; transform?: readonly number[]; rows?: { change: BatchRowChange; before: number } }[] = [];
    const ordered: THREE.Mesh[] = [];
    const preparedLodMaterials: PreparedPacketMaterialLod[] = [];
    let look: SceneLook | undefined;
    let committed = false;
    const assets = new Map(packet.manifest.assets.map(asset => [asset.id, asset]));
    const materials = new Map(packet.manifest.materials.map(material => [material.id, material]));
    const descriptorsById = new Map([...packet.manifest.meshes, ...(packet.manifest.batches ?? [])].map(source => [source.id, source]));
    const reflects = (material?: SceneMaterial) => material?.live?.some(operation => operation.id === "reflectionProbe" || operation.id === "waterOptics");
    if (!this.reflectionPreview && [...descriptorsById.values()].some(source => {
      if (!source.visible || source.material === null) return false;
      const material = materials.get(source.material);
      return reflects(material) || material?.lods?.some(level => reflects(level.material));
    })) {
      this.reflectionPreview = new ReflectionPreview();
      this.reflectionPreview.enabled.value = this.previewProbesEnabled;
    }
    const decals = new Set(packet.manifest.decals ?? []);
    const checkCurrent = (): void => {
      if (!current() || this.closed) throw new Error("Scene replacement cancelled.");
    };
    /** A decoded image is shared, with a view for each color space and sampler. */
    const texture = async (id: string | null, color: boolean, sampler?: TextureSampler, exact = false): Promise<THREE.Texture | null> => {
      if (id === null) return null;
      const key = textureViewKey(id, color, sampler, exact);
      const cached = textures.get(key);
      if (cached) return cached;
      const asset = assets.get(id)!;
      // The pool can already hold this exact texture during a shape edit. A view
      // costs no pixel copy; the KTX2 decoder owns its transferable copy on a miss.
      const view = packet.assets.subarray(asset.byteStart, asset.byteStart + asset.byteLength);
      const bytes = view.buffer instanceof ArrayBuffer ? view as Uint8Array<ArrayBuffer> : view.slice();
      let identity = identities.get(id);
      if (!identity) {
        identity = imageIdentity(bytes);
        identities.set(id, identity);
      }
      const content = await identity;
      checkCurrent();
      const value = await this.texturePool.acquire(content, bytes, asset.mime, color, leases, sampler, exact);
      textures.set(key, value);
      return value;
    };
    try {
      const requests = new Map<string, { id: string; color: boolean; sampler?: TextureSampler; exact?: boolean }>();
      // Instanced batches are drawn beside the meshes: a batch's record has a mesh's fields, and its data is its own.
      const batches = packet.manifest.batches ?? [];
      // Batches whose instance sets the update kept keep their meshes; changed rows are applied at commit.
      const keptSets = this.batchStress ? new Map() : keptBatches(packet, this.displayedRevision, previousMeshes);
      const retained = !this.batchStress && retainedPlants(this.previousPlantPacket, packet, batch => {
        const mesh = previousMeshes.get(batch.id);
        const mass = batch.foliage?.mass;
        if (mass && mesh?.userData.canopyLook !== animeTreeLook(mass)) return false;
        return Boolean(mesh && (mesh.userData.paintedMass || mesh.userData.animeBarkMaterial === mesh.material));
      });
      const canopy = this.canopy;
      const foliage = (async () => {
        const illustrated = new Map<string, ReadonlyMap<number, CanopyDraw>>();
        const masses = new Map<string, PaintedMassDraw[]>();
        if (!canopy || !canopyWork || this.batchStress) return { illustrated, masses };
        let requestedStamp = false;
        let requestedImpostor = false;
        for (const batch of batches) {
          if (canopyWork.signal.aborted || !current()) break;
          const mass = batch.foliage?.mass;
          if (!batch.visible || !batch.instanceCount || !mass || retained && retained.has(batch.id)) continue;
          const look = animeTreeLook(mass);
          if (!look) {
            try {
              const bytes = await canopy.prepare({ kind: "mass", input: massInput(mass, packet, batch) }, canopyWork.signal);
              masses.set(batch.id, decodePaintedMass(bytes, batch.instanceCount));
            } catch (error) {
              if (canopyWork.signal.aborted || !current()) break;
              console.warn(`Keeping the browser painted mass for ${batch.id}`, error);
            }
            continue;
          }
          if (look === "leaves" && !requestedStamp) {
            requestedStamp = true;
            try {
              await prepareLeafStamp(() => canopy.prepare({ kind: "canopy-stamp", input: null }, canopyWork.signal), canopyWork.signal);
            } catch (error) {
              if (canopyWork.signal.aborted || !current()) break;
              console.warn("Keeping the browser leaf coverage stamp", error);
            }
          }
          if (look === "impostors" && !requestedImpostor) {
            requestedImpostor = true;
            try {
              await prepareImpostorReference(() => canopy.prepare({ kind: "canopy", input: {
                look: "impostor-atlas", cell: 0.2, twigs: [], placements: [],
              } }, canopyWork.signal), canopyWork.signal);
            } catch (error) {
              if (canopyWork.signal.aborted || !current()) break;
              console.warn("Keeping the browser impostor atlas model", error);
            }
          }
          try {
            const bytes = await canopy.prepare({ kind: "canopy", input: canopyInput(packet, batch, look) }, canopyWork.signal);
            illustrated.set(batch.id, decodeCanopy(bytes, batch.instanceCount, look));
          } catch (error) {
            if (canopyWork.signal.aborted || !current()) break;
            console.warn(`Keeping the browser canopy for ${batch.id}`, error);
          }
        }
        return { illustrated, masses };
      })();
      for (const descriptor of [...packet.manifest.meshes, ...batches]) {
        const definition = descriptor.visible && descriptor.material !== null ? materials.get(descriptor.material) : undefined;
        if (!definition) continue;
        for (const [role, color] of PACKET_MATERIAL_MAPS) {
          const id = definition[TEXTURE_SAMPLER_CHANNELS[role]];
          const sampler = definition.textureSamplers?.[role];
          const exact = exactPacketMap(definition, role);
          if (id != null) requests.set(textureViewKey(id, color, sampler, exact), { id, color, sampler, exact });
        }
        for (const id of liveTextures(definition.live)) requests.set(textureViewKey(id, false, undefined, true), { id, color: false, exact: true });
      }
      const pending = [...requests.values()];
      let nextTexture = 0;
      const prepared = await Promise.allSettled(Array.from({ length: Math.min(8, pending.length) }, async () => {
        while (nextTexture < pending.length) {
          checkCurrent();
          const request = pending[nextTexture++];
          await texture(request.id, request.color, request.sampler, request.exact);
        }
      }));
      const failed = prepared.find(result => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      const preparedFoliage = await foliage;
      checkCurrent();
      // A scene without shaded materials replaces one that may show GPU-baked looks: its meshes get their own back first.
      if (!decorate) this.sceneBaker?.reset();
      // `?batchstress=N` (tests only) draws every batch with N instances on a lattice through the scene's bounds.
      const stress = batches.length ? this.batchStress : 0;
      const volume = new THREE.Box3();
      if (stress) for (const mesh of packet.manifest.meshes) if (mesh.visible) volume.union(new THREE.Box3(new THREE.Vector3(...mesh.bounds[0]), new THREE.Vector3(...mesh.bounds[1])));
      let sliceStarted = performance.now();
      const paintedMassMeshes: THREE.Mesh[] = [];
      let leafCards = false;
      const signatures = new Map<string | null, string>();
      for (const descriptor of [...packet.manifest.meshes, ...batches] as (SceneMesh & Partial<SceneBatch>)[]) {
        // These meshes still belong to the pending group. Let input and drawing run
        // between batches of preparation, before publishing anything to the live scene.
        if (decorate && performance.now() - sliceStarted >= 5) {
          await new Promise<void>(done => setTimeout(done, 0));
          sliceStarted = performance.now();
        }
        checkCurrent();
        const batch = descriptor.instanceCount === undefined ? undefined : descriptor as SceneBatch;
        const definition = descriptor.material === null ? undefined : materials.get(descriptor.material);
        let signature = signatures.get(descriptor.material);
        if (signature === undefined) {
          signature = JSON.stringify(definition ? {
            ...definition, id: undefined,
            ...Object.fromEntries(PACKET_MATERIAL_MAPS.map(([role, color]) => {
              const source = TEXTURE_SAMPLER_CHANNELS[role];
              const id = definition[source];
              return [source, id == null ? null : textures.get(textureViewKey(id, color, definition.textureSamplers?.[role], exactPacketMap(definition, role)))?.uuid];
            })),
          } : null);
          signatures.set(descriptor.material, signature);
        }
        const previous = previousMeshes.get(descriptor.id);
        const local = packet.localDraws?.get(descriptor.id);
        const keptSet = batch && keptSets.get(batch.id);
        if (keptSet && previous && previous === keptSet.mesh && previous.userData.materialSignature === signature) {
          reused.push({ mesh: previous, source: descriptor, rows: { change: keptSet.rows, before: keptSet.before } });
          ordered.push(previous);
          continue;
        }
        if (batch && previous && retained && retained.has(batch.id)) {
          reused.push({ mesh: previous, source: descriptor });
          ordered.push(previous);
          continue;
        }
        const arrays = batch || local ? undefined : meshArrays(packet, descriptor);
        if (!batch && previous && !(previous as THREE.InstancedMesh).isInstancedMesh && (previous.userData.source?.visible ?? previous.visible) === descriptor.visible && previous.userData.materialSignature === signature
          && (local ? previous.userData.localGeometry === local.geometry : !previous.userData.localGeometry && sameGeometry(previous, packet, descriptor, arrays))) {
          // A mesh of a rebuilt chunk with the same values now belongs to the new chunk's data.
          if (arrays?.chunk) { previous.userData.chunkGeometry = arrays.chunk.geometry; previous.userData.chunkRange = chunkGeometry(arrays); }
          reused.push({ mesh: previous, source: descriptor, transform: local?.transform });
          ordered.push(previous);
          continue;
        }
        const lease = local && this.localGeometries.acquire(local.geometry);
        const geometry = lease?.geometry ?? (batch ? batchGeometry(packet, batch) : new THREE.BufferGeometry());
        const lookup = (id: string) => textures.get(textureViewKey(id, false, undefined, true));
        const configure = (value: THREE.MeshStandardMaterial) =>
          configurePacketMaterial(value, definition, { batch: !!batch, visible: descriptor.visible, wireframe: this.view.wireframe, texture, lookup });
        const materialLease = local && !decorate && !definition?.lods?.length
          ? this.localMaterials.acquire(signature, value => {
            this.shadowStyle?.apply(value);
            return configure(value);
          }) : undefined;
        const material = materialLease?.material ?? new THREE.MeshStandardMaterial();
        // Live operations and GPU previews chain onto the shadow style.
        if (!materialLease) this.shadowStyle?.apply(material);
        let mesh: THREE.Mesh;
        if (batch) {
          const own = batchInstances(packet, batch);
          const center = new THREE.Vector3(...batch.localBounds[0]).add(new THREE.Vector3(...batch.localBounds[1])).multiplyScalar(0.5);
          // Foliage batches never take rows (`keptBatches`), so only the others get room for added instances.
          mesh = instancedBatch(geometry, material, stress && !volume.isEmpty() ? stressInstances(own, stress, volume, center) : own, !stress && !batch.foliage);
          // A batch shown as it is (no material) is lit by its instances' shade normals where it has them.
          if (!definition && !stress && own.named?.some(attribute => attribute.name === SHADE_NORMAL && attribute.components === 3)) lightByShadeNormal(material);
        } else mesh = new THREE.Mesh(geometry, material);
        if (local && lease) {
          mesh.matrixAutoUpdate = false;
          mesh.matrix.fromArray(local.transform);
          mesh.matrixWorldNeedsUpdate = true;
          mesh.userData.localGeometry = local.geometry;
          mesh.userData.releaseLocalGeometry = lease.release;
        }
        if (materialLease) mesh.userData.releaseLocalMaterial = materialLease.release;
        const decal = decals.has(descriptor.id);
        mesh.receiveShadow = this.shadows;
        ordered.push(mesh);
        created.push(mesh);
        if (!batch && !local && arrays) {
          const { vertexStart, indexStart } = arrays, vertexEnd = vertexStart + descriptor.vertexCount;
          geometry.setAttribute("position", new THREE.BufferAttribute(arrays.positions.slice(vertexStart * 3, vertexEnd * 3), 3));
          geometry.setAttribute("normal", new THREE.BufferAttribute(arrays.normals.slice(vertexStart * 3, vertexEnd * 3), 3));
          geometry.setAttribute("uv", new THREE.BufferAttribute(arrays.uvs.slice(vertexStart * 2, vertexEnd * 2), 2));
          geometry.setAttribute("color", new THREE.BufferAttribute(arrays.colors.slice(vertexStart * 3, vertexEnd * 3), 3));
          if (arrays.chunk) { mesh.userData.chunkGeometry = arrays.chunk.geometry; mesh.userData.chunkRange = chunkGeometry(arrays); }
          const tangents = packet.manifest.meshTangents?.[descriptor.id];
          if (tangents) geometry.setAttribute("tangent", new THREE.Float32BufferAttribute(tangents.flat(), 4));
          bindMeshAttributes(geometry, packet.meshAttributes?.get(descriptor.id));
          geometry.setIndex(new THREE.BufferAttribute(arrays.indices.slice(indexStart, indexStart + descriptor.indexCount), 1));
          geometry.computeBoundingBox();
          geometry.computeBoundingSphere();
        }
        await (materialLease?.ready ?? configure(material));
        if (definition?.shadowOnly === true) mesh.receiveShadow = false;
        // WebGL draws plain PBR; the WebGPU look records the live operations it draws when it commits.
        mesh.userData.liveOperations = [];
        if (decal) {
          // Drawn over its surface: the sheet wins the depth test against it and writes no depth of its own.
          mesh.userData.decal = true;
          mesh.renderOrder = 1;
          material.depthWrite = false;
          material.polygonOffset = true;
          material.polygonOffsetFactor = -2;
          material.polygonOffsetUnits = -4;
        }
        // A foliage batch is drawn by its shader families (foliage.ts); its recipe's program arrives with the scene's shading.
        if (batch?.foliage && !stress) {
          mesh.userData.preparedCanopy = preparedFoliage.illustrated.get(batch.id);
          const mass = preparedFoliage.masses.get(batch.id);
          const foliageLook = batch.foliage.mass ? animeTreeLook(batch.foliage.mass) : undefined;
          mesh.userData.preparedMass = mass;
          mesh.userData.canopyLook = foliageLook;
          if (batch.instanceCount && batch.foliage.mass && !foliageLook) {
            if (preparePaintedMassTextures(mass)) leafCards = true;
            paintedMassMeshes.push(mesh);
          }
          if (this.foliage.prepare(mesh as THREE.InstancedMesh, batch.foliage)) leafCards = true;
        }
        // A delivered painted material is drawn by its program wherever this view has no shading of its own for it;
        // its baked maps are the fallback a renderer without the program shows.
        else if (definition?.program && descriptor.visible && !decorate) mesh.material = this.deliveredLook(material, definition.program, descriptor, batch !== undefined, geometry);
        if (batch?.foliageWind && !stress) {
          mesh.userData.foliageWind = batch.foliageWind;
        }
        if (batch && !stress) applyFoliageDeformation(mesh, false);
        this.updateMeshShadow(mesh);
        mesh.name = descriptor.id;
        mesh.visible = descriptor.visible;
        mesh.userData.source = descriptor;
        mesh.userData.worldSpecOutline = descriptor.worldSpecOutline;
        mesh.userData.materialSignature = signature;
      }
      let textureWork = Promise.resolve();
      const prepareTexture = canopy && canopyWork ? (request: FoliageRequest) => {
        const result = textureWork.then(() => canopy.prepare(request, canopyWork.signal));
        textureWork = result.then(() => {}, () => {});
        return result;
      } : undefined;
      const paintAtlas: PaintFoliageAtlas | undefined = prepareTexture && (input => prepareTexture({ kind: "foliage-atlas", input }));
      if (paintedMassMeshes.length) {
        const clumpLeaves = LEAF_STROKE_NORMALS.paintedMassBrush;
        const paintedNormals = await prepareLeafNormals(clumpLeaves, prepareTexture && (() =>
          prepareTexture({ kind: "stroke-normals", input: { clumpLeaves } })));
        for (const mesh of paintedMassMeshes) mesh.userData.paintedMassNormals = paintedNormals;
        checkCurrent();
      }
      // Shaded materials are made and compiled while the scene before this one stays on screen, untouched.
      try {
        look = await decorate?.(ordered);
      } catch (error) {
        // A look the WebGPU renderer cannot draw leaves the revision on WebGL's plain PBR, with the reason shown.
        checkCurrent();
        // A project fault (an image that does not decode) fails the revision on every renderer: it is reported, not drawn around.
        if (!decorate || error instanceof MaterialImageError) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        console.warn("Drawing this revision on WebGL:", error);
        this.host.dataset.backendError = reason;
        this.host.dispatchEvent(new CustomEvent("webgpufallback", { detail: reason }));
        look = undefined;
      }
      for (const mesh of ordered) {
        const descriptor = descriptorsById.get(mesh.name) as SceneMesh & Partial<SceneBatch>;
        const definition = descriptor?.material ? materials.get(descriptor.material) : undefined;
        if (!definition?.lods?.length || !descriptor.visible || mesh.userData.foliage || Array.isArray(mesh.material)) continue;
        const levels: THREE.Material[] = [];
        const prepareGpu = look?.prepareMaterialLod;
        const gpuLevels: PreparedPacketMaterialLod["gpuLevels"] = prepareGpu ? [] : undefined;
        try {
          for (const level of definition.lods) {
            checkCurrent();
            const fallback = new THREE.MeshStandardMaterial(); this.shadowStyle?.apply(fallback);
            try {
              for (const id of liveTextures(level.material.live)) await texture(id, false, undefined, true);
              await configurePacketMaterial(fallback, level.material, { batch: descriptor.instanceCount !== undefined,
                visible: true, wireframe: this.view.wireframe, texture, lookup: id => textures.get(textureViewKey(id, false, undefined, true)) });
              if (mesh.userData.decal) {
                fallback.depthWrite = false; fallback.polygonOffset = true; fallback.polygonOffsetFactor = -2; fallback.polygonOffsetUnits = -4;
              }
              levels.push(level.material.program
                ? this.deliveredLook(fallback, level.material.program, { ...descriptor, material: level.material.id }, descriptor.instanceCount !== undefined, mesh.geometry)
                : fallback);
            } catch (error) { fallback.dispose(); throw error; }
            if (prepareGpu && gpuLevels) gpuLevels.push(prepareGpu(mesh, level.material, levels[levels.length - 1]));
          }
          preparedLodMaterials.push({ mesh, levels, gpuLevels,
            screenCoverage: definition.lods[0].screenCoverage === undefined ? undefined : definition.lods.map(level => level.screenCoverage!),
            distances: definition.lods[0].distance === undefined ? undefined : definition.lods.map(level => level.distance!) });
        } catch (error) {
          for (const material of levels) material.dispose();
          for (const material of gpuLevels ?? []) material?.dispose();
          checkCurrent(); console.warn("Keeping original packet material", definition.id, error);
        }
      }
      // Finish preparing foliage texture data before publishing the scene that samples it.
      // Packed images can load concurrently. Their fallback requests share one compiler revision stream.
      await Promise.all([foliageTexturesReady(leafCards, paintAtlas), branchCardTexturesReady(paintAtlas)]);
      // A scene of baked maps: its new materials are compiled the same way, as the meshes that will show them and
      // without blocking the page. Drawn uncompiled, the frame that first shows them waits for every program (measured
      // on the washroom: 1.5 s of one task for a first build, where this leaves the page responsive).
      if (!decorate) {
        const warmedLocal = new Map<THREE.Material, boolean>();
        const fresh = created.filter(mesh => {
          if (!mesh.visible) return false;
          if (!mesh.userData.releaseLocalMaterial || Array.isArray(mesh.material)) return true;
          // These local meshes have the same attribute layout and shader features.
          if (warmedLocal.get(mesh.material) === mesh.receiveShadow) return false;
          warmedLocal.set(mesh.material, mesh.receiveShadow);
          return true;
        });
        let compiled = false;
        const gl = this.renderer.getContext();
        await Promise.race([
          this.compileLooks([...fresh.map(mesh => ({ mesh, geometry: mesh.geometry, material: mesh.material as THREE.Material })),
            ...preparedLodMaterials.flatMap(entry => entry.levels.map(material => ({ mesh: entry.mesh, geometry: entry.mesh.geometry, material })))]).catch(() => { /* compiled at the first draw instead */ }),
          // A lost context never reports its programs complete, and a superseded scene need not wait for them.
          new Promise<void>(done => {
            const poll = (): void => { if (compiled || this.closed || gl.isContextLost() || !current()) done(); else setTimeout(poll, 50); };
            poll();
          }),
        ]);
        compiled = true;
      }
      if (decorate && preparedLodMaterials.length)
        await this.compileLooks(preparedLodMaterials.flatMap(entry => entry.levels.map(material => ({ mesh: entry.mesh, geometry: entry.mesh.geometry, material }))));
      checkCurrent();
      // A reused mesh must enter the new scene in its compiler-provided world coordinates.
      this.discardFootprintGeometry();
      this.placementTransforms.clear();
      this.pendingPlacement = undefined;
      this.placementRevision = undefined;
      delete this.host.dataset.footprintDragLook;
      delete this.host.dataset.placementFrame;
      if (this.navigation) this.navigation.visible = true;
      for (const item of reused) {
        if (item.transform) {
          item.mesh.matrix.fromArray(item.transform);
          item.mesh.matrixWorldNeedsUpdate = true;
        }
        item.mesh.userData.source = item.source;
        item.mesh.userData.worldSpecOutline = item.source.worldSpecOutline;
        // A reused mesh may still show a GPU preview; the build's own maps replace it.
        this.restoreBaked(item.mesh);
      }
      delete this.host.dataset.gpuPreviewKey; delete this.host.dataset.gpuLiveOperations;
      // The build's own maps are shown from here on, on reused and new meshes alike.
      this.bakerInstance?.display(null);
      if (look?.backend !== "webgpu") this.clearEditableShading();
      look?.commit();
      this.packetLods?.dispose();
      this.packetMaterialLods?.dispose();
      this.staticBatches?.dispose();
      this.paneBatches?.dispose();
      // LOD pools and drag previews have given every kept batch its base rows back: its changed rows go in now.
      let batchRowsApplied = 0;
      for (const item of reused) if (item.rows && applyBatchRows(item.mesh as THREE.InstancedMesh, item.rows.change, packet, item.source as SceneBatch, item.rows.before)) batchRowsApplied++;
      const next = this.models;
      publishPacketMeshes(next, ordered);
      committed = true;
      this.texturePool.release(this.textureLeases);
      this.textureLeases = leases;
      this.paneBatches = this.batchPanes && this.editableLook ? new PacketPaneBatches(next, packet.manifest.materials, this.editableLook.materials, this.paneTint) : undefined;
      this.staticBatches = this.batchPacketDraws && this.editableLook
        ? new PacketStaticBatches(next, packet.manifest.materials, packet.manifest.geometryLods ?? [], this.editableLook.materials, this.packetBatchCellMeters, this.compactPacketBatches, this.packetBatchMaxSources, this.batchPacketInstances)
        : undefined;
      this.foliageWind = hasFoliageWind(next);
      this.host.dispatchEvent(new Event("lighting-inspection-clear"));
      this.packetMaterialLods = new PacketMaterialLods(preparedLodMaterials);
      this.packetLods = new PacketLods(this.scene, next, packet.manifest.geometryLods ?? [], this.materialLodHooks(), packet.manifest.assemblyLods, packet.manifest.batchPlacementOwners, this.cachePacketLodBounds);
      this.displayedMaterialDefinitions = packet.manifest.materials;
      this.previousPlantPacket = batches.some(b => b.foliage?.mass) ? packet : undefined;
      this.batchPlacementOwners = packet.manifest.batchPlacementOwners ?? {};
      this.fitShadows();
      this.refreshSceneFields();
      this.host.dataset.reusedMeshes = String(reused.length);
      this.host.dataset.reusedPlantBatches = String(retained ? retained.size : 0);
      // Batches drawn on from the previous revision, and how many of them took row changes.
      this.host.dataset.keptBatches = JSON.stringify({ kept: reused.filter(item => item.rows).length, rowsApplied: batchRowsApplied });
      // Counts of uploaded material maps by kind: "compressed" (KTX2) or "image" (PNG, JPEG).
      const kinds: Record<string, number> = {};
      for (const mesh of ordered) {
        const material = mesh.material as THREE.MeshStandardMaterial;
        for (const map of [material.map, material.normalMap, material.roughnessMap, material.emissiveMap, material.aoMap]) {
          if (!map) continue;
          const kind = (map as THREE.CompressedTexture).isCompressedTexture ? "compressed" : "image";
          kinds[kind] = (kinds[kind] ?? 0) + 1;
        }
      }
      this.host.dataset.textureKinds = JSON.stringify(kinds);
      this.reportLiveOperations(ordered);
      this.clearNavigation();
      const sceneBounds = this.updateCameraRange(next);
      if ((fit || this.sceneId !== packet.manifest.id) && next.children.length && !this.view.fixed) {
        const center = sceneBounds.getCenter(new THREE.Vector3());
        const radius = Math.max(1, sceneBounds.getSize(new THREE.Vector3()).length());
        this.controls.target.copy(center);
        this.camera.position.copy(center).add(new THREE.Vector3(0.8, -1.2, 0.9).multiplyScalar(radius));
        this.controls.update();
        this.sceneId = packet.manifest.id;
      }
      this.host.dataset.camera = JSON.stringify({ position: this.camera.position.toArray(), target: this.controls.target.toArray(), projection: this.view.projection, fov: this.view.fov, viewHeight: this.view.height, roll: this.view.roll });
      const selection = packet.manifest.meshes.find(mesh => mesh.id === this.selected)
        ?? batches.find(batch => batch.id === this.selected);
      this.selected = selection?.id;
      this.inspect(selection);
      this.draw();
      if (this.foliageWind && !document.hidden) this.invalidate();
      // Public inspection data reflects uploaded geometry, not author-supplied manifest bounds.
      const instanced = (object: THREE.Object3D): object is THREE.InstancedMesh => (object as THREE.InstancedMesh).isInstancedMesh === true;
      this.host.dataset.meshes = JSON.stringify(next.children.filter(object => !instanced(object)).map(object => {
        const mesh = object as THREE.Mesh;
        const bounds = mesh.userData.localGeometry ? (mesh.userData.source as SceneMesh).bounds
          : [mesh.geometry.boundingBox!.min.toArray(), mesh.geometry.boundingBox!.max.toArray()];
        return { id: mesh.name, bounds, vertices: mesh.geometry.getAttribute("position").count };
      }));
      // Instanced batches as uploaded: the bounds are the ones culling and shadow fitting use (every instance's).
      const drawn = next.children.filter(instanced);
      if (drawn.length) this.host.dataset.batches = JSON.stringify(drawn.map(mesh => ({ id: mesh.name, instances: mesh.count,
        bounds: [mesh.boundingBox!.min.toArray(), mesh.boundingBox!.max.toArray()], vertices: sourceGeometry(mesh).getAttribute("position").count,
        tints: mesh.instanceColor !== null, values: sourceGeometry(mesh).hasAttribute("msInstance"),
        attributes: Object.keys(sourceGeometry(mesh).attributes).filter(name => /^ms(Instance|Vertex)_/.test(name)).sort() })));
      else delete this.host.dataset.batches;
      this.host.dataset.revision = String(packet.manifest.revision);
      this.displayedRevision = packet.manifest.revision;
      // The decals drawn, for inspection and tests.
      if (decals.size) this.host.dataset.decals = JSON.stringify([...decals]);
      else delete this.host.dataset.decals;
      this.collisionIds = new Set(packet.manifest.colliders);
      this.clearItemGuides();
      this.walk.setPacket(packet);
      return true;
    } catch (error) {
      if (!current() || this.closed) return false;
      throw error;
    } finally {
      if (this.canopyWork === canopyWork) {
        canopyWork?.abort();
        this.canopyWork = undefined;
      }
      if (!committed) {
        for (const mesh of created) disposePacketMesh(mesh);
        this.texturePool.release(leases);
        look?.discard();
        for (const material of new Set(preparedLodMaterials.flatMap(entry => entry.levels))) material.dispose();
        for (const material of new Set(preparedLodMaterials.flatMap(entry => entry.gpuLevels ?? []))) material?.dispose();
      }
    }
  }

  private updateCameraRange(models: THREE.Group): THREE.Box3 {
    const bounds = new THREE.Box3().setFromObject(models);
    if (!bounds.isEmpty()) {
      const extent = bounds.getSize(new THREE.Vector3()).length();
      const distance = this.camera.position.distanceTo(bounds.getCenter(new THREE.Vector3()));
      this.camera.far = Math.max(1000, distance + extent * 10);
      this.controls.maxDistance = this.camera.far * 0.4;
      this.camera.updateProjectionMatrix();
    }
    return bounds;
  }

  /**
   * Prepares materials that evaluate their MaterialSpec program per pixel (see shade.ts) and
   * returns the step that puts them on a scene's meshes, for `apply`. `values` are parameter
   * overrides by material; `image` supplies the bytes of each image a program samples.
   */
  async prepareShading(shading: SceneShading, values: Record<string, Record<string, unknown>>,
    image: (name: string) => Promise<Uint8Array>, bake?: SceneBakeRequest, layerValues: Record<string, Record<string, unknown>[]> = {}): Promise<(meshes: THREE.Mesh[]) => Promise<SceneLook>> {
    const layouts = bake ? atlasLayouts(bake.layouts) : undefined;
    const { prepared, layered } = await this.shadedMaterials(shading, values, image, bake, layerValues);
    // The per-pixel look of a layered slot shows its base alone (first look, edits and drags); the bake shows its layers.
    if (layered.length) this.host.dataset.layers = JSON.stringify({ materials: layered, perPixel: "base only", baked: bake ? "gpu-composed" : "none" });
    else delete this.host.dataset.layers;
    const make = (entry: { uniforms: Record<string, THREE.IUniform>; material: MaterialShading }, spec: MeshShading, mode: "pixel" | "quad", noise: "looped" | "inline", instanced: boolean, attributes: readonly string[] = [], vertexColors = false) =>
      this.programLook(shading, entry, spec, mode, noise, instanced, attributes, vertexColors);
    return async meshes => {
      // The first look uses the relief that compiles fast. With baking, GPU-baked maps follow (scene-bake.ts); without
      // it the per-pixel relief programs do, in the background (`refineRelief`).
      const refine: ReliefRefinement[] = [];
      const editLooks: EditLook[] = [];
      const keptInline = new Set<string>();
      const keptLooks: { mesh: THREE.Mesh; geometry: THREE.BufferGeometry; material: THREE.Material }[] = [];
      const targets: SceneBakeTarget[] = [];
      const made: { mesh: THREE.Mesh; material: THREE.MeshStandardMaterial; shaded: string }[] = [];
      // The programs the bakes will draw with start compiling at once (the driver compiles them off the page's thread).
      if (bake) this.precompileBakes(prepared, bake);
      for (const mesh of meshes) {
        // A foliage batch takes its look's recipe (a project material, often assigned to no mesh) into its shader families.
        const foliage = mesh.userData.foliage as SceneBatch["foliage"];
        if (foliage) {
          // The crown supplies the illustrated bark shader; the retained mesh already shares it with every bark LOD.
          if (mesh.userData.animeBark) continue;
          // A plant's shadow proxy draws only depth into the sun's shadow map: it has no program.
          const entry = foliage.material && foliage.family !== "shadow" ? prepared.get(foliage.material) : undefined;
          if (entry) made.push({ mesh, material: this.foliage.withProgram(mesh as THREE.InstancedMesh, { shading: entry.material, uniforms: entry.uniforms }) as THREE.MeshStandardMaterial, shaded: foliage.material! });
          continue;
        }
        // An instanced batch is shaded and baked as its template: the mesh it was made from, where that mesh stood.
        // The engine describes the template as it does every receiver, so the batch's one bake is the template's.
        const template = (mesh.userData.source as SceneBatch | undefined)?.template;
        const instanced = (mesh as THREE.InstancedMesh).isInstancedMesh === true;
        const receiverId = instanced && template ? template : mesh.name;
        const spec = shading.meshes[receiverId];
        const entry = spec && prepared.get(spec.material);
        if (!spec || !entry) continue;
        const layout = layouts?.get(receiverId);
        // The first look is the program that compiles fastest: derivative relief, noises in loops (`?noise=inline`: inline
        // from the start). A program whose settled look for edits the displayed scene holds compiled starts with that.
        const identity = shaderIdentity(entry.material.shader);
        const kept = layout !== undefined && this.noise === "settle" && this.inlineLooks.has(identity);
        if (kept) keptInline.add(identity);
        const first = this.noise === "inline" || kept ? "inline" : "looped";
        // The geometry's attributes: render inputs a program reads that the mesh lacks take their fallbacks.
        const attributes = Object.keys(sourceGeometry(mesh).attributes);
        // The World view uses the same authored vertex paint in its real-time and baked finishes.
        const carryPaint = attributes.includes("color") && (typeof bake?.vertexTints === "function" ? bake.vertexTints(receiverId) : bake?.vertexTints === true);
        const material = make(entry, spec, "quad", first, instanced, attributes, carryPaint);
        if (kept) keptLooks.push({ mesh, geometry: sourceGeometry(mesh), material });
        made.push({ mesh, material, shaded: spec.material });
        const pixel = this.pixelRelief && hasPixelRelief(entry.material);
        if (pixel || this.noise === "settle") {
          refine.push({ mesh, first: material, source: shaderIdentity(entry.material.shader),
            pixel: pixel ? () => make(entry, spec, "pixel", first, instanced, attributes, carryPaint) : undefined,
            settled: this.noise === "settle" ? () => make(entry, spec, pixel ? "pixel" : "quad", "inline", instanced, attributes, carryPaint) : undefined });
        }
        // A painted material is always drawn by its program: the sun and its shade band are live. Its baked maps are
        // the fallback delivered for renderers without the program, never this view's look.
        if (layout && !entry.material.shader.painted) {
          targets.push(this.bakeTarget(mesh, receiverId, spec, entry, material, layout, shading));
          // What the mesh shows while a value changes keeps the relief that compiles fast and settles on the noise form that draws fast.
          if (this.noise === "settle" && !kept) editLooks.push({ mesh, source: identity, settled: () => make(entry, spec, "quad", "inline", instanced, attributes, carryPaint) });
        }
      }
      // The per-pixel looks, compiled as the meshes that will show them and without blocking the page: drawn
      // uncompiled, each program would stall a frame for as long as it compiles (seconds for a heavy one).
      const looks = made.map(item => ({ mesh: item.mesh, geometry: sourceGeometry(item.mesh), material: item.material as THREE.Material }));
      // Looks made in the settled form the displayed scene holds take their share of its compiled programs now, while
      // that scene's materials still hold them (they are disposed when this one is committed). Not waited for.
      if (keptLooks.length) void this.compileLooks(keptLooks).catch(() => { /* compiled with the rest instead */ });
      let shaders: Promise<void> | undefined, discarded = false;
      const compileShaders = () => shaders ??= discarded ? Promise.resolve() : this.compileLooks(looks).catch(() => { /* compiled at the first draw instead */ });
      delete this.host.dataset.firstLook;
      const started = performance.now();
      let shaderReady = false;
      // The baked looks are prepared from here on, while the scene before this one stays on screen.
      const baked = bake ? (this.sceneBaker ??= this.newSceneBaker()).prepare(targets, bake.fields, bake.vertexTints) : undefined;
      if (!baked) { await compileShaders(); shaderReady = true; }
      else if (this.shaderFirst) {
        // `?firstlook=shader`: the per-pixel look always comes first and the maps follow it.
        await compileShaders(); shaderReady = true;
      } else {
        // Whichever look is ready first is the first on screen. The maps usually are (their programs are the lighter
        // ones), and they are what a settled scene shows anyway; then the per-pixel looks compile behind them, for
        // edits. Those start compiling beside the bake only when the maps take long, so a light scene never has the
        // two sets of programs compete for the driver.
        // A scene whose maps are sure to take longer than the hedge does not wait it out: its atlases alone say so.
        const texels = targets.reduce((sum, target) => sum + target.layout.width * target.layout.height, 0);
        const hedge = new Promise<void>(done => setTimeout(done, texels > FIRST_LOOK_HEAVY_TEXELS ? 0 : FIRST_LOOK_HEDGE_MS)).then(compileShaders).then(() => "shader" as const);
        const first = await Promise.race([baked.ready.then(() => "baked" as const), hedge]);
        if (first === "shader") shaderReady = true;
        else {
          // Meshes that get no maps (or have no atlas) show their per-pixel look from the start.
          const withMaps = new Set(targets.map(target => target.mesh));
          for (const mesh of baked.unprepared()) withMaps.delete(mesh);
          const unbaked = looks.filter(look => !withMaps.has(look.mesh));
          if (unbaked.length) await this.compileLooks(unbaked).catch(() => {});
        }
        this.host.dataset.firstLook = first;
      }
      this.host.dataset.firstLookMs = String(Math.round(performance.now() - started));
      return {
        discard: () => { discarded = true; baked?.discard(); for (const item of made) item.material.dispose(); },
        commit: () => {
          // Three releases a program when its last material is disposed. Acquire the
          // new materials' references while the displayed scene still holds them.
          const compiling = shaderReady ? undefined : compileShaders();
          const run = this.commitShading(prepared, made, refine, baked, shaderReady, editLooks, keptInline);
          if (compiling) void compiling.then(() => { if (run === this.reliefRun && !this.closed) this.sceneBaker?.shadersReady(); });
        },
      };
    };
  }

  /**
   * The GLSL programs of a shaded scene's materials, with the uniforms of their parameters, seeds and images. With a
   * bake, also what the bake draws: a hybrid program's plan, and a layered slot's layers. Returns the layered slots too.
   */
  private async shadedMaterials(shading: SceneShading, values: Record<string, Record<string, unknown>>, image: (name: string) => Promise<Uint8Array>,
    bake: SceneBakeRequest | undefined, layerValues: Record<string, Record<string, unknown>[]>): Promise<{ prepared: Map<string, ShadedMaterial>; layered: string[] }> {
    const prepared = new Map<string, ShadedMaterial>();
    const layered: string[] = [];
    for (const [id, material] of Object.entries(shading.materials)) {
      const entry: ShadedMaterial = { uniforms: await this.programUniforms(material, values[id] ?? {}, image), material, values: JSON.stringify(values[id] ?? {}) };
      // A program with CPU-only parts is baked from its plan: a shader that reads those parts as CPU-baked fields.
      const plan = (material as PlannedShading).plan;
      // So is one that reads external planes: its plain shader has only their fallbacks.
      if (bake && plan && (gpuBakeUnsupported(material, true) || plan.shader.cpuFields?.some(field => field.planes?.length))) {
        const planned: MaterialShading = { ...material, shader: plan.shader, seedValues: plan.seedValues };
        entry.plan = { material: planned, uniforms: await this.programUniforms(planned, values[id] ?? {}, image) };
      }
      // A layered slot: its per-pixel look is its base alone; its bake composes the layers' plans over the base's planes.
      const layers = (material as LayeredShading).layers;
      if (layers?.length) {
        layered.push(id);
        if (bake) {
          entry.layers = []; entry.channels = (material as LayeredShading).channels ?? {};
          for (const [index, layer] of layers.entries()) {
            if (!layer.plan) { entry.stackError = `weathering layer ${layer.entry} has no GPU plan${layer.planError ? `: ${layer.planError}` : ""}`; break; }
            const own: MaterialShading = { shader: layer.plan.shader, seedValues: layer.plan.seedValues, parameters: layer.metadata?.parameters ?? [], mapping: material.mapping };
            const given = layerValues[id]?.[index] ?? layer.parameters ?? {};
            entry.layers.push({ id: layer.id, material: own, uniforms: await this.programUniforms(own, given, image), reads: layer.reads ?? {}, values: JSON.stringify(given) });
          }
        }
      }
      prepared.set(id, entry);
    }
    return { prepared, layered };
  }

  /** A mesh's per-pixel GLSL look of `entry`'s program (see `programMaterial`), styled for this view. */
  private programLook(shading: SceneShading, entry: { uniforms: Record<string, THREE.IUniform>; material: MaterialShading }, spec: MeshShading,
    mode: "pixel" | "quad", noise: "looped" | "inline", instanced: boolean, attributes: readonly string[] = [], vertexColors = false): THREE.MeshStandardMaterial {
    const material = programMaterial(entry.material, spec, shading.gravity, entry.uniforms, mode, noise, instanced,
      attributes);
    this.shadowStyle?.apply(material);
    material.wireframe = this.view.wireframe;
    material.side = THREE.DoubleSide;
    material.vertexColors = vertexColors;
    return material;
  }

  /** The bake programs start compiling at once (the driver compiles them off the page's thread). */
  private precompileBakes(prepared: Map<string, ShadedMaterial>, bake: SceneBakeRequest): void {
    const baker = this.bakerInstance ??= this.newBaker();
    baker.setSceneAllowance(bake.allowanceMiB, bake.uncapped);
    for (const entry of prepared.values()) {
      // A painted material is never shown with GPU-baked maps, so nothing bakes its program here.
      if (entry.material.shader.painted) continue;
      if (entry.layers && !entry.stackError) baker.precompileStack((entry.plan ?? entry).material, { channels: entry.channels ?? {},
        layers: entry.layers.map(layer => ({ id: layer.id, shading: layer.material, uniforms: {}, reads: layer.reads, receiver: "" })) });
      else baker.precompileAtlas((entry.plan ?? entry).material);
    }
  }

  /** What the scene bake draws for a receiver mesh: `material` is its per-pixel GLSL look, whose receiver uniforms the bake reads. */
  private bakeTarget(mesh: THREE.Mesh, receiverId: string, spec: MeshShading, entry: ShadedMaterial, material: THREE.Material,
    layout: AtlasLayout, shading: SceneShading): SceneBakeTarget {
    const use = entry.plan ?? entry;
    // The program's shared uniforms (the plan's, when it bakes from one) with this receiver's own.
    const receiver = receiverUniforms(material);
    const stack = entry.layers ? this.stackOf(entry, receiver, spec) : undefined;
    const zones = spec.zones ? `|zones ${spec.zones.count}:${spec.zones.rows.length}:${hashNumbers(spec.zones.rows)}` : "";
    return { mesh, material: spec.material, shader: material, shading: use.material, uniforms: { ...use.uniforms, ...receiver }, layout, materialOrigin: spec.materialOrigin,
      receiver: `${spec.features.length}:${hashNumbers(spec.features)}${zones}`, extent: (shading.domain as [number, number] | undefined) ?? [1, 1],
      ...(receiverId === mesh.name ? {} : { fieldsId: receiverId }),
      ...(typeof stack === "string" ? { unsupported: stack } : stack ? { stack } : {}) };
  }

  /** The look of a delivered painted material (`SceneMaterial.program`): its program, drawn in place of `fallback`. */
  private deliveredLook(fallback: THREE.MeshStandardMaterial, program: LiveProgram, descriptor: SceneMesh, instanced: boolean, geometry: THREE.BufferGeometry): THREE.Material {
    const { shading, uniforms } = deliveredProgram(program);
    const material = programMaterial(shading, { material: descriptor.material ?? "", boundsMin: descriptor.bounds[0], boundsMax: descriptor.bounds[1], features: [] },
      [0, 0, -1], uniforms, "quad", "looped", instanced, Object.keys(geometry.attributes));
    this.shadowStyle?.apply(material);
    material.side = fallback.side;
    material.wireframe = fallback.wireframe;
    fallback.dispose();
    return material;
  }

  private groundFields?: GroundFields;
  /**
   * Draws the scene fields programs on screen sample (`sampleField`) from the scene's ground: the mesh `?ground=` names,
   * or the widest flat mesh (`findGround`). A field no ground supplies is said once on the console and read as zero.
   * States what was drawn on the host (`data-scene-fields`).
   */
  refreshSceneFields(): void {
    if (this.editableLook?.fields) {
      this.host.dataset.sceneFields = JSON.stringify(this.editableLook.fields.description);
      return;
    }
    const meshes = this.models.children as THREE.Mesh[];
    const read = new Set([...meshes.flatMap(mesh => ((mesh.material as THREE.Material).userData?.sceneFields as string[] | undefined) ?? []),
      ...this.packetMaterialLods?.fieldReads ?? []]);
    if (!read.size) { delete this.host.dataset.sceneFields; return; }
    const ground = this.sceneGround(meshes);
    const made = ground ? (this.groundFields ??= new GroundFields(this.renderer)).make(this.scene, [ground]) : null;
    this.foliage.invalidate();
    for (const name of read) if (!made || !name.startsWith("ground.")) reportMissingField(name, "on screen");
    this.host.dataset.sceneFields = JSON.stringify({ ground: ground?.name ?? null, fields: [...read], missing: missingSceneFields(), ...(made ?? {}) });
  }

  private sceneGround(meshes: THREE.Mesh[]): THREE.Mesh | undefined {
    const named = new URLSearchParams(location.search).get("ground");
    if (named) return meshes.find(mesh => mesh.name === named);
    // Grass reads the ground under its roots: where the scene has grass, the ground is the mesh it grows on.
    const grass = new THREE.Box3();
    for (const mesh of meshes) {
      if (mesh.userData.foliage?.family !== "grass" || !(mesh as THREE.InstancedMesh).isInstancedMesh) continue;
      (mesh as THREE.InstancedMesh).computeBoundingBox();
      grass.union((mesh as THREE.InstancedMesh).boundingBox!.clone().applyMatrix4(mesh.matrixWorld));
    }
    return findGround(meshes, grass.isEmpty() ? undefined : grass);
  }

  /** The per-pixel look first, whatever is ready first (`?firstlook=shader`). */
  private readonly shaderFirst = new URLSearchParams(location.search).get("firstlook") === "shader";

  /** Compiles materials as the meshes that will show them, with the displayed scene's lights, shadows and environment, without blocking the page. */
  private async compileLooks(items: { mesh: THREE.Mesh; geometry: THREE.BufferGeometry; material: THREE.Material }[]): Promise<void> {
    if (!items.length) return;
    const stage = new THREE.Group();
    for (const { mesh, geometry, material } of items) stage.add(warmupMesh(mesh, material, geometry));
    const target = this.lights.ambientOcclusion?.colorTarget ?? this.renderer.getRenderTarget();
    await compileWorldStage(this.renderer, stage, this.camera, this.scene, target);
  }

  /** Puts prepared per-pixel materials on their meshes and starts what follows them: baked maps, or the per-pixel relief. Returns the run it started. */
  private commitShading(prepared: Map<string, ShadedMaterial>, made: { mesh: THREE.Mesh; material: THREE.MeshStandardMaterial; shaded: string }[],
    refine: ReliefRefinement[], baked: PreparedScene | undefined, shaderReady: boolean, editLooks: EditLook[] = [], keptInline = new Set<string>()): number {
    {
      // Meshes kept from the scene before may show baked looks; they get their per-pixel ones back before those are replaced.
      this.sceneBaker?.reset();
      this.shading = prepared;
      for (const { mesh, material, shaded } of made) {
        (mesh.material as THREE.Material).dispose();
        mesh.material = material;
        this.updateMeshShadow(mesh);
        mesh.userData.liveOperations = material.userData.liveOperations;
        mesh.userData.shaded = shaded;
      }
      const run = ++this.reliefRun;
      // The settled looks this scene's meshes were made with are the ones it holds from here on.
      this.inlineLooks = keptInline;
      delete this.host.dataset.reliefMs;
      delete this.host.dataset.noise;
      delete this.host.dataset.noiseMs;
      if (baked) {
        delete this.host.dataset.relief;
        // Meshes that cannot be baked keep the per-pixel look and get its better relief once the others show their maps.
        this.unbakedRefinement = () => {
          this.unbakedRefinement = undefined;
          const unbaked = new Set(this.sceneBaker?.unbaked());
          const left = refine.filter(item => unbaked.has(item.mesh));
          if (left.length && run === this.reliefRun) void this.refineRelief(left, run);
        };
        // The looks shown while a value changes settle on their faster form last of all: once every map is on screen
        // and the first per-pixel looks are compiled (`data-noise` then says `inline`, as in the shader preview).
        this.editLookSettling = editLooks.length ? () => {
          this.editLookSettling = undefined;
          if (run === this.reliefRun) void this.settleEditLooks(editLooks, run);
        } : undefined;
        if (keptInline.size && !editLooks.length) { this.host.dataset.noise = "inline"; this.host.dataset.noiseMs = "0"; }
        // The scene prepared for these meshes takes the place of the one before it: maps that are ready show at once.
        baked.commit(shaderReady);
        return run;
      }
      delete this.host.dataset.sceneBake;
      this.host.dataset.relief = refine.some(item => item.pixel) ? "quad" : this.pixelRelief ? "pixel" : "quad";
      // After `apply` has drawn the first look.
      if (refine.length) setTimeout(() => void this.refineRelief(refine, run), 0);
      return run;
    }
  }

  private sceneBaker?: SceneBaker;
  private unbakedRefinement?: () => void;

  /**
   * The source of some external planes changed (the sun moved: `shadow`): the displayed scene's meshes whose materials
   * read them get their CPU fields and their maps again (see `SceneBaker.planesChanged`). Returns how many meshes.
   */
  planesChanged(names: string[]): number { return this.sceneBaker?.planesChanged(names) ?? 0; }

  /** The WebGPU copies of baked maps, shared by the meshes whose maps share textures (`bridgeBakedLook`). */
  private bakeBridge?: BakeBridge;
  /** The WebGPU looks of baked meshes, by the baked look's WebGL material (`SceneBakeHost.bakedLook`). */
  private readonly webGpuBakedLooks = new Map<THREE.Material, WebGpuBakedLook>();

  private newSceneBaker(): SceneBaker {
    let baking = false;
    return new SceneBaker({
      baker: () => this.bakerInstance ??= this.newBaker(),
      style: material => { this.shadowStyle?.apply(material); material.wireframe = this.view.wireframe; },
      // On WebGPU a baked look is compiled on the WebGPU device when its maps arrive there.
      compile: (items, backend) => backend === "webgpu" ? Promise.resolve() : this.compileLooks(items),
      bakedLook: (mesh, maps, material, geometry, program, uniforms, current) => this.bridgeBakedLook(mesh, maps, material, geometry, program, uniforms, current),
      shown: (mesh, look, material) => this.showEditableLook(mesh, look, material),
      dropped: material => this.dropBakedLook(material),
      displayed: mesh => !this.closed && this.models.children.includes(mesh),
      draw: () => this.invalidate(),
      report: status => {
        this.host.dataset.sceneBake = JSON.stringify(status);
        // The first shadow map can contain the per-pixel mesh. Refresh it once the final atlas geometry is installed.
        if (baking && status.state === "baked" && this.shadows) {
          this.fitShadows();
          this.invalidate();
        }
        baking = status.state === "baking";
        if (status.state === "baked") this.unbakedRefinement?.();
        if (status.state === "baked" && status.shaderReady) this.editLookSettling?.();
      },
    });
  }

  private editLookSettling?: () => void;

  /**
   * The WebGPU look of a mesh's baked maps: the maps read over from the WebGL bake (bake-bridge.webgpu.ts) on a copy of
   * the baked look's standard material, with the program's live operations reading the baked argument textures
   * (`AtlasMaps.live`) and the arguments computed from parameters evaluated from `uniforms` (a parameter edit bakes
   * again), compiled on the mesh's atlas geometry before the mesh shows it. Replaces the mesh's earlier one.
   */
  private async bridgeBakedLook(mesh: THREE.Mesh, maps: AtlasMaps, source: THREE.MeshStandardMaterial, geometry: THREE.BufferGeometry,
    program: AtlasProgramLayout, uniforms: Record<string, THREE.IUniform>, current: () => boolean): Promise<boolean | { unsupported: string }> {
    const renderer = this.editableRenderer;
    if (!renderer || this.webgpuFailure) return false;
    const live = bakedLiveOperations(program.liveOperations, uniforms);
    if (!live) return { unsupported: "a live operation's argument cannot be evaluated from the parameters for the baked look" };
    const { BakeBridge } = await import("./bake-bridge.webgpu.ts");
    this.bakeBridge ??= new BakeBridge(this.renderer);
    const bridged = await this.bakeBridge.bridge(maps, () => current() && !this.closed);
    if (!bridged) return false;
    const copy = source.clone();
    copy.map = bridged.baseColor;
    copy.normalMap = bridged.normal;
    copy.roughnessMap = copy.metalnessMap = bridged.properties;
    if (bridged.emissive) copy.emissiveMap = bridged.emissive;
    let node: import("three/webgpu").NodeMaterial | undefined;
    try {
      const prepared = renderer.prepareBakedMaterial(mesh, copy, live, id => bridged.live[id]);
      node = prepared.material;
      await renderer.prepare(new Map([[mesh, node]]), this.editableFrame(), () => current() && !this.closed, undefined, undefined, new Map([[mesh, geometry]]));
      if (!current() || this.closed) throw new DOMException("Superseded", "AbortError");
      const previous = this.webGpuBakedLooks.get(source);
      this.webGpuBakedLooks.set(source, { source: copy, node, drawn: prepared.drawn, maps: bridged });
      if (previous) {
        if (this.editableLook?.materials.get(mesh) === previous.node) this.showEditableLook(mesh, "baked", source);
        this.releaseBakedLook(previous);
      }
      return true;
    } catch (error) {
      renderer.operations.forget(copy);
      node?.dispose(); copy.dispose(); bridged.dispose();
      if (error instanceof DOMException && error.name === "AbortError") return false;
      throw error;
    }
  }

  private liveReportQueued = false;
  /** `data-live-operations`: the live operations each displayed mesh draws now, by mesh (the look it shows changes them). */
  private reportLiveOperations(meshes: readonly THREE.Object3D[] = this.models.children): void {
    this.host.dataset.liveOperations = JSON.stringify(Object.fromEntries(meshes
      .filter(mesh => (mesh.userData.liveOperations as string[] | undefined)?.length)
      .map(mesh => [mesh.name, mesh.userData.liveOperations])));
  }

  /** Puts a baked mesh's per-pixel WGSL look or its baked WebGPU look into the editable look (`SceneBakeHost.shown`). */
  private showEditableLook(mesh: THREE.Mesh, look: "shader" | "baked", material: THREE.Material): void {
    const editable = this.editableLook, perPixel = editable?.perPixel?.get(mesh);
    if (!editable || !perPixel) return;
    const baked = look === "baked" ? this.webGpuBakedLooks.get(material) : undefined;
    editable.materials.set(mesh, baked?.node ?? perPixel);
    mesh.userData.liveOperations = baked ? baked.drawn : editable.drawn.get(mesh) ?? [];
    // Once for the meshes a bake shows together.
    if (!this.liveReportQueued) {
      this.liveReportQueued = true;
      queueMicrotask(() => { this.liveReportQueued = false; if (!this.closed) this.reportLiveOperations(); });
    }
    this.invalidate();
  }

  private dropBakedLook(material: THREE.MeshStandardMaterial): void {
    const look = this.webGpuBakedLooks.get(material);
    if (!look) return;
    this.webGpuBakedLooks.delete(material);
    for (const [mesh, shown] of this.editableLook?.materials ?? []) {
      if (shown === look.node) this.editableLook!.materials.set(mesh, this.editableLook!.perPixel?.get(mesh) ?? shown);
    }
    this.releaseBakedLook(look);
  }

  private releaseBakedLook(look: WebGpuBakedLook): void {
    this.editableRenderer?.operations.forget(look.source);
    look.node.dispose(); look.source.dispose(); look.maps.dispose();
  }

  /** A shape preview borrows the displayed materials. Let it release them before replacing a program and its textures. */
  private async waitForMaterialRelease(current: () => boolean): Promise<void> {
    while (current() && (this.placementRevision !== undefined || this.pendingPlacement)) {
      await new Promise<void>(done => setTimeout(done, 50));
    }
  }
  /**
   * Programs (by `shaderIdentity`) whose settled per-pixel look for edits is compiled and held by the displayed scene.
   * The next scene's materials are made while that scene is still displayed, so one of the same program made in the
   * same form shares its compiled program instead of going through the looped form again.
   */
  private inlineLooks = new Set<string>();

  /**
   * Replaces the per-pixel looks of meshes that show baked maps (what they show while a value changes) by the same
   * programs in the form that draws fastest, a program at a time and after everything else: nothing here delays the
   * first picture or the maps, since it starts only when the scene is baked and at rest, and nothing blocks an edit,
   * since each program compiles off the page's thread while the first look stays in use, and a program is only begun
   * while the scene is at rest. `data-noise` turns to `inline` when the last one is in place, `data-noise-ms` says how
   * long after the scene was first complete. A newer scene abandons the run.
   */
  private async settleEditLooks(items: EditLook[], run: number): Promise<void> {
    const started = performance.now();
    const current = () => run === this.reliefRun && !this.closed && !this.renderer.getContext().isContextLost();
    const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
    /** Waits until the baked scene has been at rest for a moment (no bake, no change settling); false when the run is over. */
    const rest = async (): Promise<boolean> => {
      for (let since = performance.now(); current();) {
        if (!this.sceneBaker?.settled()) since = performance.now();
        else if (performance.now() - since >= EDIT_LOOK_REST_MS) { await this.gpuFinished(); return current(); }
        await pause(50);
      }
      return false;
    };
    // Meshes that got no maps keep their per-pixel look on screen; `refineRelief` settles those.
    const unbaked = new Set(this.sceneBaker?.unbaked());
    const programs = new Map<string, EditLook[]>();
    for (const item of items) if (!unbaked.has(item.mesh)) programs.set(item.source, [...programs.get(item.source) ?? [], item]);
    let replaced = 0;
    for (const [source, group] of programs) {
      if (!await rest()) return;
      const made = group.map(item => ({ item, material: item.settled() }));
      try { await this.compileLooks(made.map(({ item, material }) => ({ mesh: item.mesh, geometry: sourceGeometry(item.mesh), material }))); }
      catch { for (const entry of made) entry.material.dispose(); continue; }
      // The swap itself is a few assignments; it waits for a moment when no bake holds the old looks' uniforms.
      for (let tries = 0; current() && this.sceneBaker && made.length; tries++) {
        await this.waitForMaterialRelease(current);
        if (!current()) break;
        for (const entry of [...made]) {
          const old = this.sceneBaker.replaceShader(entry.item.mesh, entry.material, receiverUniforms(entry.material));
          if (!old) continue;
          old.dispose(); replaced++;
          made.splice(made.indexOf(entry), 1);
        }
        // A mesh this scene does not bake after all (it stays on its first look), or a bake under way: asked again, a few times.
        if (!made.length || tries >= 40) break;
        await pause(50);
      }
      // A scene built again while this program is still in use finds it compiled, and starts with it (`prepareShading`).
      if (!made.length) this.inlineLooks.add(source);
      for (const entry of made) entry.material.dispose();
      if (!current()) return;
      this.invalidate();
    }
    if (!replaced) return;
    this.host.dataset.noise = "inline";
    this.host.dataset.noiseMs = String(Math.round(performance.now() - started));
  }

  /** Per-pixel relief in the shader preview unless the page asks for the cheaper one alone (`?relief=quad`). */
  private readonly pixelRelief = new URLSearchParams(location.search).get("relief") !== "quad";
  /**
   * The form of the per-pixel programs (see `programMaterial`): by default the looped form first and the inline one
   * once it has compiled behind it (`settle`); `?noise=looped` keeps the looped form and `?noise=inline` uses the
   * inline one from the first look, as before the looped form existed.
   */
  private readonly noise = (value => value === "looped" || value === "inline" ? value : "settle")(new URLSearchParams(location.search).get("noise"));
  private reliefRun = 0;

  /**
   * Swaps shaded meshes from the first-look program to the ones that follow it, a program at a time and off the
   * critical path: each program is compiled without blocking, then put on its meshes and drawn once, which is where
   * the driver finishes compiling it. First the per-pixel relief: `data-relief` turns to `pixel` when the GPU has drawn
   * the last of them, and `data-relief-ms` says how long that took after the first look. Then the programs the meshes
   * settle on, which draw the same picture in less time: `data-noise` turns to `inline` and `data-noise-ms` says when.
   * A newer scene abandons the run.
   */
  private async refineRelief(items: ReliefRefinement[], run: number): Promise<void> {
    const started = performance.now();
    // The first look must reach the screen before anything competes with it: its own programs finish compiling at their first draw.
    await this.gpuFinished();
    await new Promise(done => requestAnimationFrame(done));
    const pixel = items.filter(item => item.pixel);
    if (!await this.swapLooks(pixel, run, item => item.pixel!())) return;
    if (pixel.length) {
      this.host.dataset.relief = "pixel";
      this.host.dataset.reliefMs = String(Math.round(performance.now() - started));
    }
    const settled = items.filter(item => item.settled);
    delete this.host.dataset.noise;
    if (!settled.length || !await this.swapLooks(settled, run, item => item.settled!())) return;
    this.host.dataset.noise = "inline";
    this.host.dataset.noiseMs = String(Math.round(performance.now() - started));
  }

  /** Gives each of `items` the material `make` makes for it, a program at a time; false when a newer scene abandoned the run. */
  private async swapLooks(items: ReliefRefinement[], run: number, make: (item: ReliefRefinement) => THREE.MeshStandardMaterial): Promise<boolean> {
    const current = () => run === this.reliefRun && !this.closed && !this.renderer.getContext().isContextLost();
    const programs = new Map<string, ReliefRefinement[]>();
    for (const item of items) programs.set(item.source, [...programs.get(item.source) ?? [], item]);
    for (const group of programs.values()) {
      if (!current()) return false;
      const made = group.map(item => ({ item, material: make(item) }));
      const discard = () => { for (const entry of made) if (entry.item.mesh.material !== entry.material) entry.material.dispose(); };
      try { await this.compileLooks(made.map(({ item, material }) => ({ mesh: item.mesh, geometry: item.mesh.geometry, material }))); }
      catch { discard(); continue; }
      await this.waitForMaterialRelease(current);
      if (!current()) { discard(); return false; }
      for (const entry of made) {
        const { item, material } = entry;
        // A mesh that left the scene or was given another material keeps what it has.
        if (item.mesh.material !== item.first || !this.models.children.includes(item.mesh)) continue;
        item.first.dispose();
        this.staticBatches?.invalidateSources();
        item.mesh.material = material;
        item.mesh.userData.liveOperations = material.userData.liveOperations;
        // What the mesh shows now is what a later swap replaces.
        item.first = material;
      }
      discard();
      this.draw();
      await this.gpuFinished();
    }
    return current();
  }

  /** Resolves when the GPU has executed everything issued so far, without blocking the page (a fence, polled). */
  private gpuFinished(): Promise<void> {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = typeof gl.fenceSync === "function" ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
    if (!sync) return Promise.resolve();
    gl.flush();
    return new Promise(done => {
      const poll = (): void => {
        if (!this.closed && !gl.isContextLost() && gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) { setTimeout(poll, 4); return; }
        gl.deleteSync(sync);
        done();
      };
      poll();
    });
  }

  /**
   * A layered slot's stack over one mesh, for its GPU bake: each layer's plan with the layer's own uniforms and the
   * mesh's receiver uniforms, its features as the layer queries them (`layerFeatures`, which `shade_project` gives each
   * mesh of a layered slot). A string says why the stack cannot be composed on the GPU.
   */
  private stackOf(entry: ShadedMaterial, receiver: Record<string, THREE.IUniform>, spec: MeshShading): StackInput | string {
    if (entry.stackError) return entry.stackError;
    const features = spec.layerFeatures;
    const layers = entry.layers!.map((layer, index) => {
      const own = features?.[index] ?? [];
      if (layer.material.shader.features && !features) return undefined;
      // The receiver's zones as the layer's shader queries them (`layerZones`), evaluated in its bake.
      const queries = layer.material.shader.zones?.length ? spec.layerZones?.[index] ?? { rows: [], count: 0 } : null;
      const zoned = queries ? { ms_zones: { value: this.layerZoneTexture(queries) }, ms_zone_count: { value: queries.count } } : {};
      const zones = queries ? `|zones ${queries.count}:${queries.rows.length}:${hashNumbers(queries.rows)}` : "";
      return { id: layer.id, shading: layer.material, reads: layer.reads, receiver: `${own.length}:${hashNumbers(own)}${zones}`,
        uniforms: { ...layer.uniforms, ...receiver, ...featureUniforms(this.layerFeatureTexture(own), own.length / 12), ...zoned } };
    });
    if (layers.some(layer => !layer)) return "the engine gives no features for the slot's layers";
    return { channels: entry.channels ?? {}, layers: layers as StackInput["layers"] };
  }

  /** Zone textures of layers (`zoneTexture`), by content, shared by every layer and mesh with the same rows; the oldest are dropped. */
  private readonly layerZones = new Map<string, THREE.DataTexture>();
  private layerZoneTexture(zones: ZoneRows): THREE.DataTexture {
    const key = `${zones.count}:${zones.rows.length}:${hashNumbers(zones.rows)}`;
    let texture = this.layerZones.get(key);
    if (texture) { this.layerZones.delete(key); this.layerZones.set(key, texture); return texture; }
    texture = zoneTexture(zones);
    this.layerZones.set(key, texture);
    while (this.layerZones.size > 2048) {
      const [oldest, dropped] = this.layerZones.entries().next().value!;
      dropped.dispose(); this.layerZones.delete(oldest);
    }
    return texture;
  }

  /** Feature textures of layers (three texels per feature, one feature per row), by content; the oldest are dropped. */
  private readonly layerFeatures = new Map<string, THREE.DataTexture>();
  private layerFeatureTexture(features: number[]): THREE.DataTexture {
    const key = `${features.length}:${hashNumbers(features)}`;
    let texture = this.layerFeatures.get(key);
    if (texture) { this.layerFeatures.delete(key); this.layerFeatures.set(key, texture); return texture; }
    texture = featureTexture(features, { maxTextureSize: this.renderer.capabilities.maxTextureSize });
    this.layerFeatures.set(key, texture);
    // Kept for a few scenes' worth of meshes; a texture dropped while still bound is uploaded again where it is drawn.
    while (this.layerFeatures.size > 2048) {
      const [oldest, dropped] = this.layerFeatures.entries().next().value!;
      dropped.dispose(); this.layerFeatures.delete(oldest);
    }
    return texture;
  }

  /** A program's parameter, seed and image uniforms; images decode once per bytes and color role. */
  private async programUniforms(material: MaterialShading, values: Record<string, unknown>,
    image: (name: string) => Promise<Uint8Array>): Promise<Record<string, THREE.IUniform>> {
    const uniforms: Record<string, THREE.IUniform> = {};
    setParameters(uniforms, material, values);
    setSeeds(uniforms, material);
    for (const entry of material.shader.images) {
      uniforms[entry.uniform] = { value: await this.cachedProgramTexture(entry.name, entry.linear, image) };
    }
    return uniforms;
  }

  private async cachedProgramTexture(name: string, linear: boolean, image: (name: string) => Promise<Uint8Array>): Promise<THREE.Texture> {
    const bytes = await image(name);
    try { return await this.programImages.acquire(bytes, linear); }
    catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
      throw new MaterialImageError(`Could not decode material image ${name}:${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }
  }

  private editableRenderer?: EditableWebGpuScene;
  private editableLook?: EditableLook;
  /** Why the WebGPU renderer failed; later revisions draw on WebGL. */
  private webgpuFailure?: string;

  private editableFrame() {
    return { lighting: this.lights.lighting, style: this.lights.style, exposure: this.renderer.toneMappingExposure,
      previewSky: this.reflectionPreview?.skybox === this.scene.background ? this.reflectionPreview.skybox : undefined,
      toneMapping: this.renderer.toneMapping, shadows: this.shadows, postProcessing: this.postProcessing,
      antialiasing: this.profileAntialiasing, displayAntialiasing: this.displayAntialiasing, smoothSamples: this.smoothSamples };
  }

  /** Drop the WebGPU look; packet materials the next look registered again stay registered. */
  private clearEditableShading(keep?: ReadonlySet<THREE.Material>): void {
    if (!this.editableLook) return;
    // Baked meshes go back to their per-pixel looks, and their baked looks are dropped with the bake's scene.
    if (this.editableLook.bake) this.sceneBaker?.reset();
    for (const material of this.editableLook.registered) if (!keep?.has(material)) this.editableRenderer?.operations.forget(material);
    for (const mesh of this.editableLook.drawn.keys()) mesh.userData.liveOperations = [];
    for (const material of new Set([...this.editableLook.materials.values(), ...this.editableLook.perPixel?.values() ?? []])) material.dispose();
    for (const look of this.editableLook.receiverLooks ?? []) look.dispose();
    for (const feature of this.editableLook.features.values()) feature.texture.dispose();
    for (const zone of this.editableLook.zones.values()) zone.texture.dispose();
    this.editableLook.grassBoundary?.dispose();
    this.editableLook.fields?.dispose();
    this.editableLook = undefined;
    this.editableRenderer?.renderer.domElement.remove();
    this.renderer.domElement.style.opacity = "";
    this.host.dataset.backend = "webgl";
  }

  /** Stage native WGSL material variants using the same receivers and camera as the other scene looks. */
  async prepareEditableShading(packet: ScenePacket, shading: SceneShading, values: Record<string, Record<string, unknown>>,
    image: (name: string) => Promise<Uint8Array>, current: () => boolean,
    vertexTints?: (receiverId: string) => boolean, bake?: SceneBakeRequest,
    layerValues: Record<string, Record<string, unknown>[]> = {}): Promise<(meshes: THREE.Mesh[]) => Promise<SceneLook>> {
    // With receiver layouts, GPU-baked maps follow the WGSL looks: the bake draws the programs' GLSL on the WebGL
    // renderer (scene-bake.ts) and each mesh's maps are read over to WebGPU when they are complete (`bridgeBakedLook`).
    const layouts = bake ? atlasLayouts(bake.layouts) : undefined;
    const bakeShading = bake ? (await this.shadedMaterials(shading, values, image, bake, layerValues)).prepared : undefined;
    const { EditableWebGpuScene, EditableGroundFields, EditableGrassBoundary, bindEditableFoliage, bindPlantSurfaceMaterial, bindRootMaterial, bindWgslMaterial,
      isEditableGroundField, linkedMaterialOperations } = await import("#render-engine/webgpu");
    const sources = new Map([...packet.manifest.meshes, ...(packet.manifest.batches ?? [])].map(source => [source.id, source]));
    return async meshes => {
      // A renderer that failed once is not tried again; the scene draws on WebGL (see `apply`).
      if (this.webgpuFailure) throw new Error(this.webgpuFailure);
      const materials: EditableLook["materials"] = new Map();
      const registered: EditableLook["registered"] = new Set();
      const drawn: EditableLook["drawn"] = new Map();
      const bindings: EditableLook["bindings"] = new Map();
      const foliage: EditableLook["foliage"] = new Map();
      const images = new Map<string, { color?: THREE.Texture; data?: THREE.Texture }>();
      let fields: EditableGroundFields | undefined;
      let grassBoundary: EditableGrassBoundary | undefined;
      const features = new Map<readonly number[], ReturnType<typeof featureBinding>>();
      const zones = new Map<ZoneRows, { texture: THREE.DataTexture; count: number }>();
      const entriesOf = (shader: MaterialWgslShader) => [shader, shader.relief, shader.shadowMask];
      const receiverFeatures = (shader: MaterialWgslShader, rows: number[]) => {
        if (!entriesOf(shader).some(entry => entry?.inputs.some(input => input.kind === "features"))) return;
        let feature = features.get(rows);
        if (!feature) {
          feature = featureBinding(featureTexture(rows, { tiled: true }), rows.length / 12);
          features.set(rows, feature);
        }
        return feature;
      };
      const receiverZones = (shader: MaterialWgslShader, rows: ZoneRows | null | undefined, source: string) => {
        if (!entriesOf(shader).some(entry => entry?.inputs.some(input => input.kind === "zones"))) return;
        if (!rows) throw new Error(source + ": missing authored receiver zones.");
        let zone = zones.get(rows);
        if (!zone) {
          zone = { texture: zoneTexture(rows, 2048), count: rows.count };
          zones.set(rows, zone);
        }
        return zone;
      };
      const targets: SceneBakeTarget[] = [];
      let baked: PreparedScene | undefined;
      const discard = () => {
        baked?.discard();
        for (const target of targets) target.shader.dispose();
        for (const material of registered) if (!this.editableLook?.registered.has(material)) this.editableRenderer?.operations.forget(material);
        for (const material of materials.values()) material.dispose();
        for (const feature of features.values()) feature.texture.dispose();
        for (const zone of zones.values()) zone.texture.dispose();
        grassBoundary?.dispose();
        fields?.dispose();
      };
      // The bake draws the program's GLSL over the receiver's atlas; a painted material is always drawn by its program.
      // Says whether the mesh is baked.
      const bakeTarget = (mesh: THREE.Mesh, receiverId: string, spec: SceneShading["meshes"][string], instanced: boolean): boolean => {
        const layout = layouts?.get(receiverId), glsl = bakeShading?.get(spec.material);
        if (!layout || !glsl || glsl.material.shader.painted) return false;
        const attributes = Object.keys(sourceGeometry(mesh).attributes);
        const carryPaint = attributes.includes("color") && (typeof bake!.vertexTints === "function" ? bake!.vertexTints(receiverId) : bake!.vertexTints === true);
        // Never drawn here: it carries the receiver uniforms the bake reads.
        const receiverLook = this.programLook(shading, glsl, spec, "quad", "looped", instanced, attributes, carryPaint);
        targets.push(this.bakeTarget(mesh, receiverId, spec, glsl, receiverLook, layout, shading));
        return true;
      };
      const remember = (id: string, binding: EditableBinding) => {
        const shared = bindings.get(id) ?? [];
        shared.push(binding);
        bindings.set(id, shared);
      };
      const loadImages = async (shader: MaterialWgslEntry) => {
        for (const input of shader.inputs) {
          if (input.kind !== "image") continue;
          const ready = images.get(input.name) ?? {};
          const role = input.linear ? "data" : "color";
          ready[role] ??= await this.cachedProgramTexture(input.name, input.linear, image);
          images.set(input.name, ready);
        }
      };
      try {
        const renderer = this.editableRenderer ??= new EditableWebGpuScene(this.scene, this.camera, this.lights.sun, reason => {
          this.webgpuFailure = reason;
          this.clearEditableShading();
          this.host.dataset.backendError = reason;
          this.host.dispatchEvent(new CustomEvent("webgpuerror", { detail: reason }));
        });
        renderer.surfaceDetailQuality.value = this.graphics.artisticDistanceScale ?? 1;
        renderer.antialiasing = this.profileAntialiasing;
        // Portable receivers of `reflectionProbe` sample the Studio preview capture, as linked programs do below.
        renderer.reflectionProbe = this.reflectionPreview?.probe;
        const draws = this.foliage.editableDraws(meshes, this.lights.style.finish.toneMapping);
        const impostor = [...draws.values()].find(draw => draw.family === "impostor");
        const impostors = impostor && await renderer.prepareImpostorAtlas(impostor, current);
        const required = new Set<EditableGroundFieldName>();
        const rootSlots = { painted: new Map<string, MaterialWgslPlan>(), lit: new Map<string, MaterialWgslPlan>() };
        let boundaryRoot: string | null | undefined;
        for (const [mesh, draw] of draws) {
          if (draw.family !== "grass" && draw.family !== "plant-leaf") continue;
          if (draw.family === "plant-leaf" && this.foliageBlur) throw Error("Editable WebGPU cannot draw leaf blur on " + mesh.name + ".");
          if (draw.family === "grass" && draw.boundary) {
            const selected = draw.rootMaterial ?? null;
            if (boundaryRoot !== undefined && boundaryRoot !== selected) {
              throw new Error("Incompatible shade-boundary materials " + (boundaryRoot ?? "built-in pigment") + " and " +
                (selected ?? "built-in pigment") + " on grass " + mesh.name + ".");
            }
            boundaryRoot = selected;
          }
          const material = draw.family === "grass" ? draw.rootMaterial : draw.material;
          if (!material) continue;
          const profile = draw.family === "grass" ? draw.profile : "painted";
          if (draw.family === "grass" && rootSlots[profile].has(material)) continue;
          const entry = shading.materials[material];
          const lit = profile === "lit";
          const plan = lit ? entry?.wgslRootBaseColor : entry?.wgslRoot;
          const error = lit ? entry?.wgslRootBaseColorError : entry?.wgslRootError;
          if (!plan) throw new Error(error ?? "No WGSL " + profile + (draw.family === "grass" ? " root material " : " leaf material ") + material + " on " + mesh.name + ".");
          for (const input of plan.shader.inputs) {
            if (input.kind !== "field") continue;
            if (draw.family === "plant-leaf" || !isEditableGroundField(input.name)) {
              throw new Error(material + " on " + mesh.name + " requires the scene field " + input.name + ".");
            }
            required.add(input.name);
          }
          rootSlots[profile].set(material, plan);
        }
        const bounded = boundaryRoot !== undefined;
        if (required.size || bounded) {
          const ground = this.sceneGround(meshes);
          if (!ground) {
            const roots = new Set([...rootSlots.painted.keys(), ...rootSlots.lit.keys()]);
            throw new Error((bounded ? "Grass shade-boundary fields" : "Root material " + [...roots].join(", ")) + " require a ground receiver.");
          }
          const spec = shading.meshes[ground.name];
          const assigned = spec && shading.materials[spec.material];
          if (required.has("ground.color") && assigned) {
            const plan = assigned.wgslBaseColor;
            if (!plan) throw new Error(assigned.wgslBaseColorError ?? "No WGSL base color for ground " + ground.name + ".");
            await loadImages(plan.shader);
            fields = new EditableGroundFields(ground, required, { plan, parameters: assigned.parameters, values: values[spec.material], images,
              receiverFeatures: receiverFeatures(plan.shader, spec.features),
              receiverZones: receiverZones(plan.shader, spec.zones, ground.name),
              frame: { ...spec, mapping: assigned.mapping, domain: shading.domain, gravity: shading.gravity } }, bounded);
            remember(spec.material, fields);
          } else {
            fields = new EditableGroundFields(ground, required, undefined, bounded);
          }
        }
        const roots = { painted: new Map<string, ReturnType<typeof bindRootMaterial>>(), lit: new Map<string, ReturnType<typeof bindRootMaterial>>() };
        for (const profile of ["painted", "lit"] as const) {
          for (const [id, plan] of rootSlots[profile]) {
            const { parameters } = shading.materials[id];
            await loadImages(plan.shader);
            const binding = bindRootMaterial(plan, parameters, values[id], images, fields?.textures ?? new Map(),
              renderer.materialLight.sun_direction as import("three/webgpu").Node<"vec3">, renderer.pointShadow);
            roots[profile].set(id, binding);
            remember(id, binding);
          }
        }
        if (fields?.plan) grassBoundary = new EditableGrassBoundary(fields.plan, renderer.pointShadow,
          boundaryRoot ? roots.painted.get(boundaryRoot) : undefined);
        type SurfaceProgram = ReturnType<typeof bindPlantSurfaceMaterial>;
        const surfacePrograms = { "plant-bark": new Map<string, SurfaceProgram>(), "plant-hull": new Map<string, SurfaceProgram>() };
        for (const [mesh, draw] of draws) {
          let surface: SurfaceProgram | undefined;
          if ((draw.family === "plant-bark" || draw.family === "plant-hull") && draw.material) {
            const programs = surfacePrograms[draw.family];
            surface = programs.get(draw.material);
            if (!surface) {
              const entry = shading.materials[draw.material];
              const hull = draw.family === "plant-hull";
              const shader = hull ? entry?.wgslSurfacePaint?.shader : entry?.wgsl;
              const seeds = hull ? entry?.wgslSurfacePaint?.seeds : entry?.wgslSeeds;
              const error = hull ? entry?.wgslSurfacePaintError : entry?.wgslError;
              const receiver = draw.material + " on " + (hull ? "hull " : "bark ") + mesh.name;
              if (!shader) throw new Error(error ?? "No WGSL program for " + receiver + ".");
              if (shader.live?.length) throw new Error(receiver + " requires unsupported live operations.");
              await loadImages(shader);
              surface = bindPlantSurfaceMaterial(shader, entry.parameters, values[draw.material], seeds, images,
                renderer.materialLight.sun_direction as import("three/webgpu").Node<"vec3">, renderer.pointShadow);
              programs.set(draw.material, surface);
              remember(draw.material, surface);
            }
          }
          const root = draw.family === "grass" && draw.rootMaterial ? roots[draw.profile].get(draw.rootMaterial)
            : draw.family === "plant-leaf" && draw.material ? roots.painted.get(draw.material) : undefined;
          const shadow = draw.family === "plant-leaf" || (!root && draw.family === "grass" && (draw.shadowTip || draw.boundary))
            ? renderer.pointShadow : undefined;
          const binding = bindEditableFoliage(draw, shadow, root, draw.family === "grass" && draw.boundary ? grassBoundary : undefined, surface, impostors);
          foliage.set(mesh, binding);
          materials.set(mesh, binding.material);
        }
        for (const mesh of meshes) {
          const source = sources.get(mesh.name);
          if (!source?.visible || mesh.userData.foliage) continue;
          const instanced = (mesh as THREE.InstancedMesh).isInstancedMesh === true;
          const receiverId = shadingReceiver(source);
          const spec = shading.meshes[receiverId];
          const entry = spec && shading.materials[spec.material];
          if (!entry) {
            if (Array.isArray(mesh.material)) {
              if (mesh.material.some(drawsLive)) {
                throw new Error(`WebGPU editable scenes do not bind live operations on the multi-material mesh ${mesh.name}.`);
              }
            } else {
              const operations = registerLive(renderer, mesh.material, registered);
              const material = renderer.preparePortableMaterial(mesh, mesh.material);
              if (material) {
                materials.set(mesh, material);
                if (operations.length) drawn.set(mesh, operations);
              }
            }
            continue;
          }
          const layered = entry as LayeredShading;
          const shader = entry.wgslStackBase?.shader ?? entry.wgsl;
          // A program with no per-pixel WGSL look on this mesh (one that reads CPU-baked fields needs its atlas for them;
          // relief on an instanced receiver) is drawn from its GPU-baked maps, bridged to WebGPU, and by its packet
          // material until they arrive. Only a mesh the scene cannot bake leaves the WebGPU renderer, with the reason.
          const bakedOnly = (reason: string): void => {
            const packetMaterial = mesh.material;
            const standIn = !Array.isArray(packetMaterial) && bakeTarget(mesh, receiverId, spec, instanced)
              ? renderer.preparePortableMaterial(mesh, packetMaterial)
                ?? renderer.renderer.library.fromMaterial(packetMaterial) as import("three/webgpu").NodeMaterial | null : undefined;
            if (!standIn) throw new Error(reason + (bake ? "" : " The scene is not GPU-baked."));
            materials.set(mesh, standIn);
          };
          if (!shader) {
            bakedOnly(entry.wgslError ?? "No WGSL program for " + spec.material + " on " + mesh.name + ".");
            continue;
          }
          await loadImages(shader);
          const baseFeatures = receiverFeatures(shader, spec.features);
          const baseZones = receiverZones(shader, spec.zones, mesh.name);
          let stack: NonNullable<Parameters<typeof bindWgslMaterial>[2]>["stack"];
          if (entry.wgslStackBase) {
            const layers = [];
            if (!layered.channels || !layered.layers?.length) throw new Error("WGSL material stack is missing its checked layer order.");
            for (const [index, layer] of layered.layers.entries()) {
              if (!layer.wgsl) throw new Error(layer.wgslError ?? layer.entry + ": missing WGSL material layer.");
              await loadImages(layer.wgsl.shader);
              const rows = spec.layerFeatures?.[index];
              if (!rows && layer.wgsl.shader.inputs.some(input => input.kind === "features")) {
                throw new Error(layer.entry + ": missing authored receiver features.");
              }
              layers.push({
                id: layer.id, source: layer.entry, ...layer.wgsl,
                parameters: layer.metadata?.parameters ?? [], values: layer.parameters, reads: layer.reads ?? {},
                receiverFeatures: rows && receiverFeatures(layer.wgsl.shader, rows),
                receiverZones: receiverZones(layer.wgsl.shader, spec.layerZones?.[index], layer.entry),
              });
            }
            stack = { channels: layered.channels, layers, relief: entry.wgslStackRelief, shadowMask: entry.wgslStackShadowMask };
            const sampled = new Set<THREE.Texture>(), samplers = new Set<THREE.Texture>();
            for (const leaf of [...entriesOf(shader), ...layers.map(layer => layer.shader)]) {
              for (const input of leaf?.inputs ?? []) {
                if (input.kind !== "image") continue;
                const texture = images.get(input.name)![input.linear ? "data" : "color"]!;
                sampled.add(texture);
                samplers.add(texture);
              }
            }
            if (baseFeatures) sampled.add(baseFeatures.texture);
            if (baseZones) sampled.add(baseZones.texture);
            for (const layer of layers) {
              if (layer.receiverFeatures) sampled.add(layer.receiverFeatures.texture);
              if (layer.receiverZones) sampled.add(layer.receiverZones.texture);
            }
            await renderer.checkMaterialResources(spec.material, sampled.size, samplers.size);
          }
          let binding: ReturnType<typeof bindWgslMaterial>;
          try {
            binding = bindWgslMaterial(shader, entry.parameters, {
              values: values[spec.material], seeds: entry.wgslStackBase?.seeds ?? entry.wgslSeeds,
              waterRippleMoving: waterRippleMotion(entry),
              images, receiverFeatures: baseFeatures, receiverZones: baseZones, stack,
              screenAntialiasing: this.screenAntialiasing,
              surfaceDetailQuality: renderer.surfaceDetailQuality,
              receivers: [mesh],
              receiver: { ...spec, mapping: entry.mapping, domain: shading.domain, gravity: shading.gravity, instanced },
              render: renderer.materialLight, sunEdge: renderer.materialSunEdge, environment: renderer.materialEnvironment,
              reflectionProbe: this.reflectionPreview?.probe,
              toneMappedPaint: this.lights.style.finish.toneMapping,
            });
          } catch (error) {
            bakedOnly(error instanceof Error ? error.message : String(error));
            continue;
          }
          const { material } = binding;
          material.vertexColors = sourceGeometry(mesh).hasAttribute("color") && vertexTints?.(receiverId) === true;
          material.side = THREE.DoubleSide;
          material.wireframe = this.view.wireframe;
          const programKey = material.customProgramCacheKey.bind(material);
          material.customProgramCacheKey = () => `${programKey()}|sun-cast:${this.lights.style.shadow.cast}`;
          materials.set(mesh, material);
          const linked = linkedMaterialOperations(material);
          if (linked.length) drawn.set(mesh, linked);
          remember(spec.material, binding);
          bakeTarget(mesh, receiverId, spec, instanced);
        }
        renderer.size(this.host.clientWidth, this.host.clientHeight, this.renderer.getPixelRatio());
        await renderer.prepare(materials, this.editableFrame(), current, fields, grassBoundary);
        if (bake && bakeShading && targets.length) {
          this.precompileBakes(bakeShading, bake);
          baked = (this.sceneBaker ??= this.newSceneBaker()).prepare(targets, bake.fields, bake.vertexTints, "webgpu");
        }
      } catch (error) {
        discard();
        throw error;
      }
      return {
        backend: "webgpu", discard,
        prepareMaterialLod: (mesh, definition, material) => {
          const source = sources.get(mesh.name);
          const receiver = source && shading.meshes[shadingReceiver(source)];
          // A live WGSL look can carry per-placement features, edits or layer
          // parameters absent from the portable raster. Keep that binding until
          // the alternate can be bound with the same receiver contract.
          if (receiver && shading.materials[receiver.material]) return;
          if (definition.program || definition.shading === "painted" || definition.heightTexture
              || !(material instanceof THREE.MeshStandardMaterial)) return;
          registerLive(this.editableRenderer!, material, registered);
          return this.editableRenderer!.preparePortableMaterial(mesh, material) ?? null;
        },
        commit: () => {
          this.clearEditableShading(registered);
          for (const [mesh, operations] of drawn) mesh.userData.liveOperations = operations;
          for (const slots of bindings.values()) {
            for (const binding of slots) binding.setScreenAntialiasing?.(this.screenAntialiasing);
          }
          this.sceneBaker?.reset();
          this.shading.clear();
          this.reliefRun++;
          this.editableLook = { materials, foliage, bindings, fields, grassBoundary, grassBlur: this.grassBlurBinding(foliage.keys()), features, zones, registered, drawn,
            ...(baked ? { perPixel: new Map(targets.map(target => [target.mesh, materials.get(target.mesh)!])), bake: bakeShading,
              receiverLooks: targets.map(target => target.shader) } : {}) };
          const canvas = this.editableRenderer!.renderer.domElement;
          Object.assign(canvas.style, { position: "absolute", inset: "0", pointerEvents: "none" });
          canvas.dataset.renderer = "webgpu";
          canvas.setAttribute("aria-hidden", "true");
          this.host.prepend(canvas);
          this.renderer.domElement.style.opacity = "0";
          this.host.dataset.backend = "webgpu";
          delete this.host.dataset.backendError;
          delete this.host.dataset.sceneBake;
          delete this.host.dataset.relief;
          // The WGSL looks are compiled: maps that are ready show at once, the others when they are.
          baked?.commit(true);
        },
      };
    };
  }

  /** The shader source pass 1 compiles for the last GPU preview program (diagnostics: `?gpuprobe`). */
  gpuPreviewSource(): string | undefined {
    const material = this.gpuUniforms?.material;
    return material ? GpuBaker.pass1Source(material.shader.source) : undefined;
  }

  private bakerInstance?: GpuBaker;
  /** The program the GPU preview last bound, with what names its images' contents (the caller's identity for them). */
  private gpuUniforms?: { material: MaterialShading; uniforms: Record<string, THREE.IUniform>; images: string };

  /** Why GPU preview baking is not available in this viewer, or null. */
  gpuPreviewUnavailable(): string | null {
    return (this.bakerInstance ??= this.newBaker()).unavailable();
  }

  private newBaker(): GpuBaker {
    const baker = new GpuBaker(this.renderer);
    // `?bakekeys=whole`: every texture of a bake is keyed by every value, as before textures were keyed by what they read.
    baker.nodeKeys = new URLSearchParams(location.search).get("bakekeys") !== "whole";
    // `?intrinsic=off`: a layered slot's base is evaluated per receiver, not read from shared lattice tiles.
    baker.intrinsicTiles = new URLSearchParams(location.search).get("intrinsic") !== "off";
    // `?bakekeep=all`: a mesh's maps hold every texture of its bake, not only the ones it shows (see `keepIntermediates`).
    baker.keepIntermediates = new URLSearchParams(location.search).get("bakekeep") === "all";
    // `?bakepace=timer`: the bands of a large bake are a timer apart, not paced by the GPU (see `bandPacing`).
    baker.bandPacing = new URLSearchParams(location.search).get("bakepace") === "timer" ? "timer" : "gpu";
    const band = Number(new URLSearchParams(location.search).get("bakeband"));
    if (Number.isFinite(band) && band >= 1024) baker.bandTexels = band;
    baker.onLost = () => { this.gpuUniforms = undefined; this.inlineLooks.clear(); this.sceneBaker?.lost(); this.clearBakedPreview(); };
    return baker;
  }

  /**
   * Whether `shading`'s shader is compiled for baking and its uniforms are bound, so only parameters need updating.
   * `images` identifies the contents of the images the program samples: the same source with another image binds again.
   */
  gpuPreviewReady(shading: MaterialShading, images = ""): boolean {
    return this.bakerInstance?.compiledFor(shading) === true && this.gpuUniforms !== undefined && shaderIdentity(this.gpuUniforms.material.shader) === shaderIdentity(shading.shader)
      && this.gpuUniforms.material.seedValues.join() === shading.seedValues.join() && this.gpuUniforms.images === images;
  }

  /**
   * Texture units the material of `mesh` will use while it shows a GPU preview, besides live argument textures: three.js
   * binds one unit per sampler, so the packed properties texture counts for roughness and for metalness.
   */
  private previewUnits(mesh: THREE.Mesh): number {
    const material = mesh.material as THREE.MeshStandardMaterial;
    let units = 5;
    for (const map of [material.aoMap, material.lightMap, material.alphaMap, material.bumpMap, material.displacementMap]) if (map) units++;
    if (material.envMap ?? this.scene.environment) units++;
    if (this.shadows && mesh.receiveShadow) units++;
    return units;
  }

  /** Texture units the program a material was last drawn with binds: its active sampler uniforms. */
  private boundUnits(material: THREE.Material): number | undefined {
    const program = (this.renderer.properties.get(material) as { currentProgram?: { program?: WebGLProgram } }).currentProgram?.program;
    if (!program) return undefined;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const samplers = new Set<number>([gl.SAMPLER_2D, gl.SAMPLER_CUBE, gl.SAMPLER_3D, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_2D_SHADOW, gl.SAMPLER_CUBE_SHADOW,
      gl.SAMPLER_2D_ARRAY_SHADOW, gl.INT_SAMPLER_2D, gl.INT_SAMPLER_3D, gl.INT_SAMPLER_CUBE, gl.INT_SAMPLER_2D_ARRAY,
      gl.UNSIGNED_INT_SAMPLER_2D, gl.UNSIGNED_INT_SAMPLER_3D, gl.UNSIGNED_INT_SAMPLER_CUBE, gl.UNSIGNED_INT_SAMPLER_2D_ARRAY]);
    let units = 0;
    for (let index = 0, count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number; index < count; index++) {
      const uniform = gl.getActiveUniform(program, index);
      if (uniform && samplers.has(uniform.type)) units += uniform.size;
    }
    return units;
  }

  /**
   * Bakes a material over `domain` on the GPU and shows it on `meshId` as a PREVIEW: the textures
   * replace the mesh's baked maps until the next `apply` or `clearBakedPreview`, which restore them.
   * `shading` may be omitted to rebake the last program with new `values` (uniform updates only).
   * Never produces anything that can be saved or exported. Throws when the GPU cannot bake; the
   * caller then keeps the CPU path.
   */
  async bakePreview(meshId: string, domain: BakeDomain, values: Record<string, unknown>, shading?: MaterialShading,
    image?: (name: string) => Promise<Uint8Array>, measure = false, current: () => boolean = () => true,
    onShown?: (bake: GpuBake, stage: "low" | "full", imagesMs: number) => void, fields?: Record<string, FieldTexels>, images = ""): Promise<GpuBake | null> {
    const baker = this.bakerInstance ??= this.newBaker();
    if (!current()) return null;
    const mesh = this.models.children.find(object => object.name === meshId) as THREE.Mesh | undefined;
    if (!mesh) throw new Error("GPU preview target mesh is not displayed.");
    let imagesMs = 0;
    if (shading) {
      if (!image) throw new Error("GPU preview needs image bytes.");
      const started = performance.now();
      const uniforms = await this.programUniforms(shading, values, image);
      // A newer edit may have bound its own program while the images decoded; this one must not replace it.
      if (!current()) return null;
      this.gpuUniforms = { material: shading, uniforms, images };
      imagesMs = performance.now() - started;
    }
    const bound = this.gpuUniforms;
    if (!bound) throw new Error("GPU preview has no program to bake.");
    setParameters(bound.uniforms, bound.material, values);
    if (!matchesMesh(domain, mesh.geometry.getAttribute("position").array, mesh.geometry.getAttribute("uv").array)) {
      throw new Error("GPU preview layout does not match the displayed mesh.");
    }
    // The caller may have moved on (a newer edit, or the CPU result for this one) while shaders compile or bands draw.
    const alive = () => current() && this.models.children.includes(mesh);
    let shown: GpuBake | null = null;
    // A bake that gave way (the CPU result of its edit landed first) still leaves its program compiled and drawn once, at a
    // tiny size and off the critical path, so the next edit's preview is instant instead of paying the driver's first-draw compile.
    const warm = (): void => {
      if (baker.hasDrawn(bound.material) || (bound.material.shader.cpuFields?.length && !fields)) return;
      setTimeout(() => void baker.warm(bound.material, bound.uniforms, domain, fields), 0);
    };
    // Large targets show a quarter-size bake first, then refine to the requested size; a newer edit cancels the refinement.
    const viewerUnits = this.previewUnits(mesh);
    if (domain.width >= 256) {
      const low = await baker.bake(bound.material, bound.uniforms, scaledDomain(domain, 4), { measure, current: alive, fields, viewerUnits });
      if (!low || !alive()) { warm(); return null; }
      this.showBaked(mesh, low); onShown?.(low, "low", imagesMs); shown = low;
      await new Promise(done => setTimeout(done, 0));
      if (!alive()) return shown;
    }
    const bake = await baker.bake(bound.material, bound.uniforms, domain, { measure, current: alive, fields, viewerUnits });
    if (!bake || !alive()) { if (!shown) warm(); return shown; }
    this.showBaked(mesh, bake); onShown?.(bake, "full", imagesMs);
    return bake;
  }

  /** Reads the last GPU preview's texels (tests and diagnostics only). */
  readBakedLive(bake: GpuBake): ReturnType<GpuBaker["readLive"]> {
    return this.bakerInstance!.readLive(bake);
  }

  readBakedPreview(bake: GpuBake): ReturnType<GpuBaker["readBack"]> {
    return this.bakerInstance!.readBack(bake);
  }

  private showBaked(mesh: THREE.Mesh, bake: GpuBake): void {
    this.staticBatches?.invalidateSources();
    const material = mesh.material as THREE.MeshStandardMaterial;
    if (!mesh.userData.bakedOriginal) {
      mesh.userData.bakedOriginal = {
        map: material.map, normalMap: material.normalMap, roughnessMap: material.roughnessMap, metalnessMap: material.metalnessMap,
        emissiveMap: material.emissiveMap, emissive: material.emissive.clone(), emissiveIntensity: material.emissiveIntensity,
        roughness: material.roughness, metalness: material.metalness, normalScale: material.normalScale.clone(),
      };
    }
    const shown = mesh.userData.bakedOriginal;
    const changed = material.map !== bake.baseColor;
    material.map = bake.baseColor;
    material.normalMap = bake.normal;
    material.roughnessMap = material.metalnessMap = bake.properties;
    material.emissiveMap = bake.emissive;
    material.emissive.set(0xffffff);
    material.emissiveIntensity = 1;
    material.roughness = 1; material.metalness = 1;
    material.normalScale.setScalar(1);
    if (changed) material.needsUpdate = true;
    mesh.userData.bakedPreview = { key: bake.key, profile: bake.profile, original: shown };
    this.host.dataset.gpuPreviewKey = bake.key;
    this.host.dataset.gpuLiveOperations = JSON.stringify(mesh.userData.liveOperations ?? []);
    this.bakerInstance?.display(bake);
    // Draw now, as `apply` does, without the frame loop's control update (which can nudge the camera by a rounding step).
    this.draw();
    // What the material's program really binds, now that it has been drawn; the bake's own figure was the estimate.
    const units = this.boundUnits(material);
    if (units !== undefined) {
      bake.units.viewer = units;
      if (units > bake.units.limit) {
        this.restoreBaked(mesh);
        delete this.host.dataset.gpuPreviewKey; delete this.host.dataset.gpuLiveOperations;
        this.draw();
        throw new Error(`GPU preview needs ${units} texture units to show its maps and lighting arguments; this device has ${bake.units.limit}.`);
      }
    }
  }

  /** Puts a mesh's CPU-baked maps back after a GPU preview. */
  private restoreBaked(mesh: THREE.Mesh): void {
    const original = mesh.userData.bakedOriginal;
    if (!original) return;
    const material = mesh.material as THREE.MeshStandardMaterial;
    material.map = original.map; material.normalMap = original.normalMap;
    material.roughnessMap = original.roughnessMap; material.metalnessMap = original.metalnessMap;
    material.emissiveMap = original.emissiveMap; material.emissive.copy(original.emissive); material.emissiveIntensity = original.emissiveIntensity;
    material.roughness = original.roughness; material.metalness = original.metalness; material.normalScale.copy(original.normalScale);
    material.needsUpdate = true;
    delete mesh.userData.bakedOriginal; delete mesh.userData.bakedPreview;
    // Nothing shows the preview's targets any more (a swatch has one mesh).
    this.bakerInstance?.display(null);
  }

  /** Removes any GPU preview from the displayed meshes, restoring their CPU-baked maps. */
  clearBakedPreview(): void {
    for (const object of this.models.children) this.restoreBaked(object as THREE.Mesh);
    delete this.host.dataset.gpuPreviewKey; delete this.host.dataset.gpuLiveOperations;
    this.invalidate();
  }

  /** Updates a shaded material's parameters in place: no build and no new shader. */
  setShadingParameters(material: string, values: Record<string, unknown>, layers?: Record<string, unknown>[]): boolean {
    if (this.editableLook) {
      return this.setEditableShadingParameters({ [material]: values }, layers && { [material]: layers }, false);
    }
    const entry = this.shading.get(material);
    if (!entry) return false;
    const applied = applyShadedValues(entry, values, layers);
    if (applied === "mismatch") return false;
    if (applied === "unchanged") return true;
    // Meshes showing baked maps of this material go back to the per-pixel look until the change settles.
    this.sceneBaker?.invalidate(material);
    this.invalidate();
    return true;
  }

  /** Validate all affected bindings before publishing any uniforms from this revision. */
  setEditableShadingParameters(values: Record<string, Record<string, unknown>>,
    layers: Record<string, Record<string, unknown>[]> = {}, complete = true): boolean {
    const bound = this.editableLook?.bindings;
    if (!bound) return false;
    const updates: Array<() => void> = [];
    for (const [id, bindings] of bound) {
      if (!Object.hasOwn(values, id)) {
        if (complete) return false;
        continue;
      }
      const given = layers[id];
      if (given) {
        const surfaces = bindings.filter(binding => binding.layerCount !== undefined);
        if (!surfaces.length || surfaces.some(binding => binding.layerCount !== given.length)) return false;
      }
      for (const binding of bindings) {
        updates.push(binding.prepareParameters(values[id], binding.layerCount === undefined ? undefined : given));
      }
    }
    // A material drawn only from its baked maps (no per-pixel WGSL look) has no binding: its bake takes the values.
    const bakedOnly = [...this.editableLook?.bake ?? []].filter(([id]) => Object.hasOwn(values, id) && !bound.has(id));
    if (!updates.length && !bakedOnly.length) return false;
    for (const update of updates) update();
    // The bake's programs take the same values; meshes showing maps of a changed material show it per pixel until it is baked again.
    let mismatch = false;
    for (const [id, entry] of this.editableLook?.bake ?? []) {
      if (!Object.hasOwn(values, id)) continue;
      const applied = applyShadedValues(entry, values[id], layers[id]);
      if (applied === "changed") this.sceneBaker?.invalidate(id);
      else if (applied === "mismatch" && !bound.has(id)) mismatch = true;
    }
    if (mismatch) return false;
    this.editableRenderer?.invalidateShadows();
    this.invalidate();
    return true;
  }

  /** Selects the same stable mesh identity used by pointer picking, without moving the camera. */
  select(id?: string): void {
    const mesh = this.models.children.find(object => object.name === id && object.visible);
    this.selectionRevision++;
    this.selected = mesh?.name;
    this.inspect(mesh?.userData.source);
  }

  /** Adjusts preview lighting exposure without changing model data, textures, camera or authored material values. */
  setExposure(value: number): void {
    if (!Number.isFinite(value) || value < 0.25 || value > 3) throw new Error("Preview exposure must be between 0.25 and 3.");
    this.lights.setExposure(value);
    this.invalidate();
  }

  /** Displays authored attachment frames and canonical collision independently of render materials. */
  showItemGuides(attachments: { name: string; position: number[]; direction?: number[] }[], collision: boolean): void {
    this.clearItemGuides();
    const group = new THREE.Group();
    for (const attachment of attachments) {
      if (attachment.position.length !== 3 || !attachment.position.every(Number.isFinite)) continue;
      const position = new THREE.Vector3(...attachment.position);
      const direction = new THREE.Vector3(...(attachment.direction ?? [0, 0, 1])).normalize();
      if (direction.lengthSq() === 0) direction.set(0, 0, 1);
      const marker = new THREE.ArrowHelper(direction, position, 0.3, 0xe2a65f, 0.08, 0.05);
      marker.name = attachment.name;
      group.add(marker);
    }
    if (collision) for (const object of this.models.children) {
      if (!this.collisionIds.has(object.name)) continue;
      const original = object as THREE.Mesh;
      const mesh = new THREE.Mesh(original.geometry.clone(), new THREE.MeshBasicMaterial({
        color: 0x40d6c5, wireframe: true, transparent: true, opacity: 0.6, depthTest: false,
      }));
      group.add(mesh);
    }
    this.itemGuides = group;
    this.scene.add(group);
    this.host.dataset.attachments = JSON.stringify(attachments);
    this.host.dataset.collisionVisible = String(collision);
    this.invalidate();
  }

  /**
   * Shows what the scene's items report about themselves (`metadata.items`): features, pattern anchors and decal
   * outlines when `features`, and the declared drag handles when `handles`. `change` hears the value a dragged handle
   * asks its control for. The overlays stay until they are replaced; `data-item-overlays` states what is drawn.
   */
  showItemOverlays(items: OverlayItem[], options: { features: boolean; handles: boolean }, change?: HandleChange): void {
    this.itemOverlays.show(items, options, change);
  }

  /** Releases only resources created for item inspection, never the accepted scene geometry. */
  private clearItemGuides(): void {
    if (!this.itemGuides) return;
    this.scene.remove(this.itemGuides);
    this.itemGuides.traverse(object => {
      const drawable = object as THREE.Mesh;
      drawable.geometry?.dispose();
      const materials = Array.isArray(drawable.material) ? drawable.material : [drawable.material];
      for (const material of materials) material?.dispose();
    });
    this.itemGuides = undefined;
  }

  /** Displays the Rust navigation surface and witnessed route polylines in Z-up coordinates. */
  showNavigation(report: ValidationReport): void {
    this.clearNavigation();
    this.clearItemGuides();
    if (!report.navigation) return;
    const group = new THREE.Group();
    group.add(navigationSurface(report.navigation, 0x1bc5db));
    if (report.water) group.add(navigationSurface(report.water.navigation, 0x247cff));
    for (const route of report.routes ?? []) {
      if (!route.path.length) continue;
      const lineGeometry = new THREE.BufferGeometry().setFromPoints(route.path.map(p => new THREE.Vector3(p[0], p[1], p[2] + 0.08)));
      group.add(new THREE.Line(lineGeometry, new THREE.LineBasicMaterial({ color: 0xffca28 })));
    }
    this.navigation = group;
    this.scene.add(group);
    this.invalidate();
  }

  /** Centers the inspection camera on the bounds attached to a Rust finding. */
  focusBounds(bounds: number[][]): void {
    const box = new THREE.Box3(new THREE.Vector3(...bounds[0]), new THREE.Vector3(...bounds[1]));
    const center = box.getCenter(new THREE.Vector3());
    const direction = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(direction, Math.max(3, box.getSize(new THREE.Vector3()).length() * 1.5));
    this.controls.update();
  }

  /** Releases temporary validation overlays when the compiled source changes. */
  private clearNavigation(): void {
    if (!this.navigation) return;
    this.scene.remove(this.navigation);
    for (const object of this.navigation.children) {
      const drawable = object as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
      drawable.geometry.dispose();
      drawable.material.dispose();
    }
    this.navigation = undefined;
  }

  /** Projects an editor pointer onto a horizontal work plane in domain metres. */
  editorPlanePoint(clientX: number, clientY: number, elevation: number): THREE.Vector3 | null {
    const bounds = this.renderer.domElement.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;
    const pointer = new THREE.Vector2((clientX - bounds.left) / bounds.width * 2 - 1, 1 - (clientY - bounds.top) / bounds.height * 2);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(pointer, this.camera);
    return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -elevation), new THREE.Vector3());
  }

  /** Adds an editor-only guide outside the compiled model and collision. */
  editorOverlay(layer: THREE.Object3D): () => void {
    this.scene.add(layer);
    this.invalidate();
    return this.invalidate;
  }

  /** Resolves a screen pick to the stable source identity supplied by Rust. */
  private readonly pick = (event: MouseEvent): void => {
    if (this.walk.capture()) return;
    // The click that ends a handle drag selects nothing.
    if (this.itemOverlays.consumedClick()) return;
    // This draw has the new shape but its placement IDs still belong to the accepted packet.
    if (this.regeneratedFootprint) return;
    const bounds = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2((event.clientX - bounds.left) / bounds.width * 2 - 1, 1 - (event.clientY - bounds.top) / bounds.height * 2);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(pointer, this.camera);
    const hit = ray.intersectObjects(this.models.children).find(({ object, face }) => {
      if (!object.visible && !this.packetLods?.canPick(object)) return false;
      if (!(object instanceof THREE.Mesh)) return true;
      const material = Array.isArray(object.material) ? object.material[face?.materialIndex ?? 0] : object.material;
      return !material || !isShadowOnly(material);
    });
    if (hit && this.walk.pick(hit.point)) return;
    if (this.host.dataset.inspectLighting === "true") {
      const result = hit && inspectSurfaceLighting(hit, {
        root: this.models, sun: this.lights.sun, shadows: this.lights.sun.castShadow, up: "z", sky: !!this.scene.environment,
        previewReflection: this.reflectionPreview?.enabled.value === true
          && (hit.object.userData.liveOperations?.includes("reflectionProbe") || hit.object.userData.liveOperations?.includes("waterOptics")),
        mode: "live",
      });
      this.host.dispatchEvent(new CustomEvent("lighting-inspection-result", { detail: result }));
    }
    const mesh: SceneMesh | undefined = hit?.object.userData.source;
    this.selectionRevision++;
    this.selected = mesh?.id;
    // A batch reports the instance hit, by its index in the batch.
    const instance = mesh && (hit!.object as THREE.InstancedMesh).isInstancedMesh ? hit!.instanceId : undefined;
    if (mesh) this.host.dataset.picked = JSON.stringify({ id: mesh.id, ...(instance === undefined ? {} : { instance }) });
    else delete this.host.dataset.picked;
    this.inspect(mesh, instance);
  };

  toggleWalk(): void {
    if (this.placementRevision === undefined && !this.pendingPlacement) this.walk.toggle();
    else this.host.dispatchEvent(new CustomEvent("walkstatus", { detail: "Walking resumes when the placement finishes compiling." }));
  }
  walkFrom(position: readonly [number, number, number]): void {
    if (this.placementRevision === undefined && !this.pendingPlacement) this.walk.startAt(new THREE.Vector3(...position), true);
    else this.host.dispatchEvent(new CustomEvent("walkstatus", { detail: "Walking resumes when the placement finishes compiling." }));
  }
  get isInspecting(): boolean { return this.walk.engaged; }
  setWalkHelper(helper: string): void { this.walk.setHelper(helper); }

  /** A restored context has an empty shadow map, and the map is only drawn on request. */
  private readonly contextRestored = (): void => {
    if (this.shadows) this.renderer.shadowMap.needsUpdate = true;
    // The baked maps went with the old context. Baked again once every listener has run (the GPU baker's own comes later).
    setTimeout(() => { if (!this.closed) this.sceneBaker?.rebake(); }, 0);
    this.invalidate();
  };

  private readonly invalidate = (): void => {
    this.staticBatches?.invalidateSources();
    this.scheduleRedraw();
  };

  /** Camera motion re-evaluates visibility while retaining compiled surface bindings. */
  private readonly scheduleRedraw = (): void => {
    if (!this.closed && this.frame === 0) this.frame = requestAnimationFrame(this.render);
  };

  /** Static procedural scenes remain idle between interaction frames; the time-driven mode draws every frame. */
  private render = (now?: number): void => {
    if (this.closed) return;
    this.frame = 0;
    if (this.profiling) return;
    if (!this.walking) this.controls.update();
    if (this.foliageWind && this.shadows) {
      this.renderer.shadowMap.needsUpdate = true;
      this.editableRenderer?.invalidateShadows();
    }
    if (!this.continuous || document.hidden) {
      this.draw();
      const water = this.editableRenderer?.takeWaterRippleFrame();
      if ((this.foliageWind || water) && !document.hidden) this.invalidate();
      return;
    }
    this.animatedFrame(now ?? performance.now());
    this.frame = requestAnimationFrame(this.render);
  };

  /** Whether `?batchstress=N` asks for N instances of every batch (tests only; see `stressInstances`). */
  private readonly batchStress = Math.max(0, Math.min(1_000_000, Math.floor(Number(new URLSearchParams(location.search).get("batchstress")) || 0)));

  private continuous = false;
  private foliageWind = false;
  private profiling = false;
  /** Timing of the time-driven mode: the frame before, the frames of the window being summed and the GPU's timer queries in flight. */
  private clock: { last?: number; frames: number; interval: number; longest: number; cpu: number; over: number; gpu: number[]; pending: WebGLQuery[]; shown: number } =
    { frames: 0, interval: 0, longest: 0, cpu: 0, over: 0, gpu: [], pending: [], shown: 0 };
  private budgetReadout?: HTMLOutputElement;
  /** A frame's share of a second at 60 frames a second, which the readout measures against (milliseconds). */
  private static readonly FRAME_BUDGET_MS = 1000 / 60;

  /**
   * The time-driven render mode: off by default, when the viewer draws only what changed (`invalidate`). On, it draws
   * every animation frame and advances `msTime`, the seconds that program materials have as a uniform (shade.ts), by
   * the time that passed, so a material that reads time moves. It stops while the page is hidden and resumes where the
   * time stood. A readout in the viewport's corner and `data-frame-budget` say how the frames compare with the budget
   * of 16.7 ms: the interval between frames, the page's own time to issue one, the GPU's time for one (where the
   * browser offers timer queries), and the frame's draw calls and triangles. `?animate=1` turns it on from the start.
   */
  setContinuous(on: boolean): void {
    if (on === this.continuous) return;
    this.continuous = on;
    this.host.dataset.continuous = String(on);
    this.clock = { frames: 0, interval: 0, longest: 0, cpu: 0, over: 0, gpu: [], pending: this.clock.pending, shown: performance.now() };
    if (on) {
      if (!this.budgetReadout) {
        const readout = this.budgetReadout = document.createElement("output");
        readout.className = "frame-budget";
        Object.assign(readout.style, { position: "absolute", right: "8px", top: "8px", zIndex: "2", padding: "2px 6px", font: "11px/1.4 ui-monospace, monospace",
          color: "#fff", background: "rgba(20, 22, 24, 0.72)", borderRadius: "3px", pointerEvents: "none", whiteSpace: "pre" });
        if (getComputedStyle(this.host).position === "static") this.host.style.position = "relative";
        this.host.append(readout);
      }
      this.invalidate();
    } else {
      this.budgetReadout?.remove(); this.budgetReadout = undefined;
      delete this.host.dataset.frameBudget;
    }
  }

  /** Seconds the time-driven mode has run, the value of `msTime`. */
  get time(): number { return programTime.value; }

  /** One frame of the time-driven mode: advances the time, draws, and accounts for the frame. */
  private animatedFrame(now: number): void {
    const clock = this.clock;
    // The first frame, and the first after the page was hidden, advance nothing.
    const interval = clock.last === undefined ? 0 : now - clock.last;
    clock.last = now;
    // A long stall (a breakpoint, a busy page) moves the time by at most a tenth of a second.
    programTime.value += Math.min(interval, 100) / 1000;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    // One query at a time may be open; results arrive a few frames later.
    const query = timer && clock.pending.length < 4 ? gl.createQuery() : null;
    if (timer && query) gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
    const started = performance.now();
    this.draw();
    const cpu = performance.now() - started;
    if (timer && query) { gl.endQuery(timer.TIME_ELAPSED_EXT); clock.pending.push(query); }
    if (timer) {
      const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT) as boolean;
      while (clock.pending.length && gl.getQueryParameter(clock.pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const done = clock.pending.shift()!;
        if (!disjoint) clock.gpu.push((gl.getQueryParameter(done, gl.QUERY_RESULT) as number) / 1e6);
        gl.deleteQuery(done);
      }
    }
    if (interval > 0) {
      clock.frames++; clock.interval += interval; clock.cpu += cpu;
      clock.longest = Math.max(clock.longest, interval);
      // A frame is over budget when it took more than one and a half budgets to arrive (a missed refresh at 60 Hz).
      if (interval > RustScene.FRAME_BUDGET_MS * 1.5) clock.over++;
    }
    if (now - clock.shown < 500 || !clock.frames) return;
    const gpu = [...clock.gpu].sort((a, b) => a - b);
    const budget = {
      budgetMs: +RustScene.FRAME_BUDGET_MS.toFixed(1), frames: clock.frames, intervalMs: +(clock.interval / clock.frames).toFixed(2), longestMs: +clock.longest.toFixed(2),
      cpuMs: +(clock.cpu / clock.frames).toFixed(2), gpuMs: gpu.length ? +gpu[gpu.length >> 1].toFixed(2) : null, overBudget: clock.over,
      calls: this.frameStats.calls, triangles: this.frameStats.triangles, time: +programTime.value.toFixed(3),
    };
    this.host.dataset.frameBudget = JSON.stringify(budget);
    if (this.budgetReadout) {
      this.budgetReadout.value = `${budget.intervalMs.toFixed(1)} ms/frame of ${budget.budgetMs} (longest ${budget.longestMs.toFixed(1)}, ${budget.overBudget} over)\n`
        + `page ${budget.cpuMs.toFixed(1)} ms, GPU ${budget.gpuMs === null ? "n/a" : `${budget.gpuMs.toFixed(2)} ms`}, ${budget.calls} draws, ${budget.triangles.toLocaleString()} triangles`;
    }
    Object.assign(clock, { frames: 0, interval: 0, longest: 0, cpu: 0, over: 0, gpu: [], shown: now });
  }

  /** The time-driven mode draws nothing while the page is hidden, and the time does not jump when it is shown again. */
  private readonly visibilityChanged = (): void => {
    if (!this.continuous && !this.foliageWind) return;
    if (this.continuous) {
      this.host.dataset.continuousPaused = String(document.hidden);
      this.clock.last = undefined;
    }
    if (document.hidden) { cancelAnimationFrame(this.frame); this.frame = 0; }
    else this.invalidate();
  };

  /** Ends animation, listeners, controls and GPU ownership when the editor leaves the page. */
  dispose(): void {
    this.lodDebug?.dispose();
    this.canopyWork?.abort();
    this.canopy?.close();
    this.discardFootprintGeometry();
    this.placementTransforms.dispose();
    this.walk.dispose();
    this.closed = true;
    this.clearNavigation();
    this.clearItemGuides();
    this.itemOverlays.dispose();
    cancelAnimationFrame(this.frame);
    document.removeEventListener("visibilitychange", this.visibilityChanged);
    this.packetLods?.dispose();
    this.packetMaterialLods?.dispose();
    this.foliageBlur?.dispose();
    this.clumpBlur?.dispose();
    this.strokeEdges?.dispose();
    this.foliage.dispose();
    this.grassBlurPass?.dispose();
    this.budgetReadout?.remove();
    this.resize.disconnect(); this.controls.removeEventListener("change", this.scheduleRedraw); this.controls.dispose();
    this.renderer.domElement.removeEventListener("click", this.pick);
    this.renderer.domElement.removeEventListener("webglcontextrestored", this.contextRestored);
    this.sceneBaker?.dispose();
    this.clearEditableShading();
    this.editableRenderer?.dispose();
    this.staticBatches?.dispose();
    this.paneBatches?.dispose();
    publishPacketMeshes(this.models, []);
    this.texturePool.dispose();
    this.bakerInstance?.dispose();
    this.programImages.dispose();
    this.lights.dispose();
    this.displayPost?.dispose();
    this.scene.environment = null;
    this.reflectionPreview?.dispose();
    this.renderer.dispose(); this.renderer.domElement.remove();
  }
}
