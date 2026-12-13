import { MAX_PROJECT_MODELS } from "../../browser/model/limits.ts";
import roomSource from "../../crates/cli/assets/room-starter.aml?raw";
import { MAX_COMPANION_BYTES, MAX_COMPANIONS, MAX_FILE_BYTES, MAX_PROJECT_FILE_BYTES, megabytes } from "../../browser/model/limits.ts";
import "./style.css";
import { mobileReview } from "../mobile-review.ts";
import * as THREE from "three";
import { editorUsesWebGpu, RustScene } from "../../browser/renderer/scene.ts";
import { contourFuzz } from "../../browser/renderer/contour-fuzz.ts";
import { densityField, densityPoints, densitySurface, sampleDensity, shadeNormals } from "../../browser/renderer/leaf-density.ts";
import { branchCardTexture, branchCardTexturesReady, densityCards } from "../../browser/renderer/density-cards.ts";
import type { PaintFoliageAtlas } from "../../browser/renderer/foliage-atlas.ts";
import { twigStrips } from "../../browser/renderer/twig-strips.ts";
import { grassClumps } from "../../browser/renderer/grass-clumps.ts";
import { grassRelief } from "../../browser/renderer/grass-relief.ts";
import { grassTuftInput, grassTufts, type GrassTuftOptions } from "../../browser/renderer/grass-tufts.ts";
import { decodeGrassTufts } from "../../browser/model/grass-tufts.ts";
import { domeGeometry, leafNormalMaterial, prepareLeafNormals, smoothGeometry } from "../../browser/renderer/leaf-normals.ts";
import { foliageTexturesReady, leafCardTextures } from "../../browser/renderer/foliage-plants.ts";
import { DEFAULT_STYLE, projectLighting, storedLighting, styleOf, sunOf } from "#render-engine";
import { shippedStyles } from "../../browser/runtime/material-library.ts";
import { LightingPanel, type Scene as LitScene } from "./lighting.ts";
import type { MaterialShading, SceneShading } from "../../browser/renderer/shade.ts";
import { gpuBakeUnsupported, scaledDomain, swatchDomain, type FieldTexels, type GpuBake } from "../../browser/renderer/bake.ts";
import { libraryAsset } from "../../browser/runtime/library.ts";
import { imageIdentity } from "../../browser/renderer/textures.ts";
import { decodePacket, type SceneMesh, type ScenePacket, type SourceLocation } from "../../browser/model/packet.ts";
import { authoringCompiler, foliageCompiler, recipeTools } from "../compiler-host.ts";
import { readAmlSelection } from "../open-aml.ts";
import { OCCLUSION_PLANES } from "../../browser/model/occlusion-planes.ts";
import { type OcclusionReport, type AuthoringDiagnostic, type AuthoringMetadata, type AuthoringRequest, type AuthoringResult, type ItemReport, type ParameterValue, type StudioMaterial, type StudioModel } from "../../browser/runtime/authoring.ts";
import { ItemPanel } from "./items.ts";
import { connectAuthoringGraphics } from "../graphics-controls.ts";
import { installViewportProfiler } from "../viewport-profiler.ts";
import { installLodDebug } from "../lod-debug.ts";
import { AmlLoader } from "./aml.ts";
import { Channels } from "./channels.ts";
import { mount } from "./layout.ts";
import { ParameterControls } from "./parameters.ts";
import type { Patch } from "../../browser/runtime/recipe.ts";
import { RecipePanel } from "./recipe.ts";
import { TypeChecker } from "../../browser/runtime/typecheck.ts";
import { receivers } from "./packets.ts";
import { itemShapePreview, onlyItemShapeChanged } from "./item-shape.ts";
import { copyProject, download, mergeAssets, openProject, parseEnvironment, projectFile, type StudioProject } from "./project.ts";
import { initialProject, itemSource, loadStarter, materialExamples } from "./starters.ts";
import { materialModules } from "../../browser/runtime/material-library.ts";
import { itemSamples, loadItemSample, refreshItemCatalog } from "./item-samples.ts";
import { loadPreviewMesh, previewMesh, previewMeshes, previewTopEdge, setPreviewMesh, type PreviewMesh } from "./preview-mesh.ts";

/** A model or material identity: letters, digits, '.', '_' or '-', at most 64 characters. */
function identity(name: string, taken: Iterable<string>): string {
  const base = name.replace(/\.(glb|aml)$/i, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "model";
  const used = new Set(taken);
  let candidate = base;
  for (let n = 2; used.has(candidate); n++) candidate = `${base}-${n}`;
  return candidate;
}

/** A one-box model whose only job is to give the engine a mesh to attach a swatch material to when it compiles a shader. */
/** Pause after a source or seed edit before its GPU preview asks the engine for a shader (the CPU build waits 180 ms). */
const GPU_SOURCE_DEBOUNCE_MS = 40;
const gpuSwatchModel = `<architecture version="1" id="s" name="s"><material id="m" color="#888888"/><box id="b" width="1" depth="1" height="1" material="m"/></architecture>`;

type SceneSource = { model: string } | { companion: string };

function modelSourceName(model: StudioModel): string {
  return model.kind === "aml" ? `${model.id}.aml` : model.entry ?? `${model.id}.geometry.json`;
}

/** Mean, spread and distinct values of a GPU preview's texels: evidence for tests that a bake is non-empty and varies. */
function gpuStats(texels: { baseColor: Uint8Array; normal: Uint8Array; height: Float32Array; properties: Uint8Array }): Record<string, number> {
  const channel = (data: Uint8Array | Float32Array, offset: number, step: number) => {
    let sum = 0, low = Infinity, high = -Infinity;
    const distinct = new Set<number>();
    for (let index = offset; index < data.length; index += step) {
      const value = data[index]; sum += value; low = Math.min(low, value); high = Math.max(high, value); distinct.add(value);
    }
    return { mean: sum / (data.length / step), low, high, distinct: distinct.size };
  };
  const color = channel(texels.baseColor, 0, 4), normal = channel(texels.normal, 0, 4), height = channel(texels.height, 0, 1);
  const roughness = channel(texels.properties, 1, 4), metalness = channel(texels.properties, 2, 4);
  const green = channel(texels.baseColor, 1, 4), blue = channel(texels.baseColor, 2, 4);
  return { colorMeanG: green.mean, colorMeanB: blue.mean, roughnessMean: roughness.mean, metalnessMean: metalness.mean, colorMean: color.mean, colorLow: color.low, colorHigh: color.high, colorDistinct: color.distinct,
    normalXLow: normal.low, normalXHigh: normal.high, normalXDistinct: normal.distinct,
    heightLow: height.low, heightHigh: height.high, heightDistinct: height.distinct };
}

/** Resolves a required static studio control with its intended DOM type. */
function element<T extends HTMLElement>(id: string): T { return document.getElementById(id) as T; }

/** Coordinates draft inputs and atomic accepted previews; compilation and rendering retain independent ownership. */
class Studio {
  private project: StudioProject;
  private accepted?: StudioProject;
  private selected?: string;
  private module: string;
  private sceneSource?: SceneSource;
  private revision = 0;
  private environmentValid = true;
  private timer?: ReturnType<typeof setTimeout>;
  private base?: ScenePacket;
  private visible?: ScenePacket;
  /**
   * Whether the visible scene states lighting of its own. A build of a project with a lighting record carries that
   * record in its manifest, so only a build without one shows the scene's; reopening such a project forgets it.
   */
  private sceneLit = false;
  private draftVisible = false;
  private itemBuildMs = 0;
  private metadata?: AuthoringMetadata;
  private readonly authoring = authoringCompiler();
  private readonly lane = authoringCompiler({ keepWorker: true });
  private readonly recipeTools = recipeTools();
  private readonly typeChecker = new TypeChecker();
  private recipe?: RecipePanel;
  private readonly aml = new AmlLoader();
  private readonly scene: RustScene;
  private readonly parameters: ParameterControls;
  private readonly channels: Channels;
  /** Controls for the project's lighting record; edits go to the viewport at once and to the project (`relight`). */
  private readonly lightingPanel: LightingPanel;
  private readonly code = element<HTMLTextAreaElement>("code");
  private readonly status = element<HTMLOutputElement>("status");
  /** Advances only when the edited document is replaced, not for recompiles of the same source. */
  private documentRevision = 0;
  /** The scene material whose entry, parameters and source the editor shows. */
  private activeMaterial?: string;
  /**
   * Scene projects preview by evaluating their materials in the viewport's shaders, so an edit
   * shows at once; textures are baked when a GLB is exported. `?preview=bake` previews bakes.
   */
  private readonly live = new URLSearchParams(location.search).get("preview") !== "bake";
  private readonly editableWebGpu = editorUsesWebGpu(new URLSearchParams(location.search));
  /**
   * The shaded scene is the first look and the look while a value is being changed; once an edit settles, each mesh is
   * baked on the GPU over its receiver atlas and shows ordinary textured maps (a preview of the bake, never saved or
   * exported). `?preview=shader` keeps the per-pixel look alone.
   */
  private readonly sceneBake = this.live && new URLSearchParams(location.search).get("preview") !== "shader";
  /** The project the scene's GPU bake asks CPU fields for: the one last previewed, parameters included. */
  private bakeProject?: StudioProject;
  /** The scene's items as the engine last reported them (`metadata.items`), by model identity. */
  private items: Record<string, ItemReport> = {};
  private itemPanel?: ItemPanel;
  /** The material each mesh shows, by mesh identity: the assignments' own meshes and the ones item slots bind. */
  private meshBindings: Record<string, string> = {};
  /**
   * An item control is being dragged (a slider or a handle in the viewport): the scene is shown per pixel alone, with
   * no bake, until the value is let go; the settled value is then baked (the roadmap's three evaluation paths).
   */
  private dragging = false;
  /** When the item edit being built began, and what it changed, for `data-item-edit`. */
  private itemEditStarted?: { at: number; model: string; parameter: string; value: ParameterValue; dragging: boolean };
  /** The project the viewport's shaders were last built for, with what the engine returned. */
  private shaded?: { key: string; metadata: AuthoringMetadata; packet: ScenePacket };
  /** The swatch shader the GPU preview last asked the engine for, by source, entry, seed and domain (not parameters). */
  private readonly gpuShadings = new Map<string, { shading: MaterialShading; unsupported: string | null; hybrid?: MaterialShading }>();
  /** The CPU-baked fields of the hybrid preview: what they were baked for (key) and which shader and size they fit (layout). */
  private gpuFields?: { key: string; layout: string; fields: Record<string, FieldTexels> };
  private editStarted = 0;
  private gpuTimer?: ReturnType<typeof setTimeout>;
  private gpuFrame = 0;
  /** Texture size of the CPU build the viewport shows (64 for a draft), which fixes the atlas layout a GPU preview must match. */
  private shownResolution?: number;
  /** The newest revision a GPU preview was tried for, and the newest whose CPU build reached the viewport. */
  private gpuAttempted = 0;
  private cpuRevision = 0;
  private graphicsProbe = false;
  private readonly foliage = foliageCompiler();
  private readonly paintAtlas: PaintFoliageAtlas = async input => {
    const compiler = foliageCompiler();
    try { return await compiler.prepare({ kind: "foliage-atlas", input }, new AbortController().signal); }
    finally { compiler.close(); }
  };

  private async inspectionGrassTufts(ground: THREE.Mesh, relief: THREE.Mesh, options: GrassTuftOptions = {}): Promise<THREE.Mesh[]> {
    try {
      const input = grassTuftInput(ground, options);
      const bytes = await this.foliage.prepare({ kind: "grass", input }, new AbortController().signal);
      return grassTufts(ground, relief, options, decodeGrassTufts(bytes));
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      console.warn("Keeping brush tufts from the browser sampler", error);
      return grassTufts(ground, relief, options);
    }
  }

  constructor(private readonly kind: StudioProject["kind"], sceneWorkspace: boolean) {
    this.project = initialProject(kind); this.module = this.project.entry;
    if (sceneWorkspace) {
      this.project.schemaVersion = 1;
      this.project.models = [{ id: "room", kind: "aml", source: roomSource }];
    }
    this.scene = new RustScene(element("viewport"), (mesh, instance) => this.selection(mesh, instance), true, this.foliage);
    installViewportProfiler(element("preview-graphics"), element("viewport"), this.scene.profileTarget);
    installLodDebug(element("preview-graphics"), element("viewport"), mode => this.scene.setLodDebug(mode));
    element("viewport").addEventListener("webgpuerror", event => {
      this.failure(new Error((event as CustomEvent<string>).detail));
    });
    this.scene.setLodEditing(kind === "geometry");
    connectAuthoringGraphics(element("preview-graphics"), this.scene, profile => {
      // GPU/CPU comparison and test-shape helpers are available through the shared probe setting.
      this.graphicsProbe = profile.diagnostics.instrumentation.gpuProbe;
      if (this.graphicsProbe) Object.assign(window, { __three: THREE, __contourFuzz: contourFuzz, __leafCards: async () => {
        const textures = leafCardTextures();
        await foliageTexturesReady(true, this.paintAtlas);
        return textures;
      }, __leafNormalMaterial: leafNormalMaterial, __domeGeometry: domeGeometry, __smoothGeometry: smoothGeometry,
      __leafNormalTexture: (clumpLeaves = 0) => prepareLeafNormals(clumpLeaves, () => this.foliage.prepare(
        { kind: "stroke-normals", input: { clumpLeaves } }, new AbortController().signal)),
      __densityField: densityField, __densityPoints: densityPoints, __densitySurface: densitySurface, __sampleDensity: sampleDensity, __densityCards: densityCards, __twigStrips: twigStrips, __branchCardTexture: async () => {
        const texture = branchCardTexture();
        await branchCardTexturesReady(this.paintAtlas);
        return texture;
      }, __shadeNormals: shadeNormals, __grassClumps: grassClumps, __grassRelief: grassRelief, __grassTufts: this.inspectionGrassTufts.bind(this) });
    });
    this.parameters = new ParameterControls(element("parameters"), (name, value) => {
      if (JSON.stringify(this.project.parameters[name]) === JSON.stringify(value)) return;
      this.project.parameters[name] = value;
      if (!this.updateMaterialUniforms()) {
        // Standalone item controls submit a completed numeric edit on change.
        const itemShape = this.kind === "geometry" && this.metadata?.parameters?.some(parameter => parameter.name === name && parameter.role === "geometry");
        this.edit(!!itemShape || this.liveScene(this.project));
      }
    }, () => this.liveScene(this.project));
    this.channels = new Channels(element("channels"));
    this.lightingPanel = new LightingPanel(element("lighting-controls"), scene => this.relight(scene));
    if (kind === "geometry") this.itemPanel = new ItemPanel(element("item-list"), (item, parameter, value, dragging) => this.itemEdit(item, parameter, value, dragging));
    if (kind === "material") this.recipe = new RecipePanel(element("recipe-body"), this.recipeTools, {
      revision: () => this.documentRevision,
      entry: () => this.project.entry, module: () => this.module, modules: () => this.project.modules,
      source: () => this.code.value, apply: (patches, source) => this.applyPatches(patches, source),
      insert: text => this.insert(text), override: name => this.project.parameters[name],
    });
    this.showLighting(); this.bindControls(); this.showProject();
    if (sceneWorkspace) this.editModelSource("room", false);
    this.edit();
    window.addEventListener("pagehide", () => this.dispose(), { once: true });
  }

  /** Registers user actions once, leaving later parameter metadata to its own control owner. */
  private bindControls(): void {
    const skybox = element<HTMLInputElement>("preview-skybox"), probe = element<HTMLInputElement>("preview-reflection-probe");
    const updateReflectionPreview = () => this.scene.setReflectionPreview(skybox.checked, probe.checked);
    skybox.addEventListener("change", updateReflectionPreview);
    probe.addEventListener("change", updateReflectionPreview);
    this.code.addEventListener("input", () => {
      const target = this.sceneSource;
      if (!target) this.project.modules[this.module] = this.code.value;
      else if ("companion" in target) this.project.assets[target.companion] = new TextEncoder().encode(this.code.value);
      else {
        const model = this.project.models?.find(model => model.id === target.model);
        if (!model) return;
        model.source = this.code.value;
      }
      this.edit();
    });
    this.code.addEventListener("keydown", event => {
      if (event.key !== "Tab") return;
      event.preventDefault(); this.code.setRangeText("  ", this.code.selectionStart, this.code.selectionEnd, "end");
      this.code.dispatchEvent(new Event("input"));
    });
    element<HTMLSelectElement>("module").addEventListener("change", event => this.showModule((event.target as HTMLSelectElement).value));
    element("set-entry").addEventListener("click", () => {
      this.project.entry = this.module; this.project.parameters = {}; this.syncActive();
      this.showModule(this.module); this.showScene(); this.edit(true);
    });
    element("compile").addEventListener("click", () => this.edit(true));
    element("check-types").addEventListener("click", () => void this.checkTypes());
    element("save-project").addEventListener("click", () => { const file = projectFile(this.project); download(file.name, file.content); });
    element("save-source").addEventListener("click", () => {
      const name = this.sceneSource ? this.sceneSourceName(this.sceneSource) : this.module;
      if (name) download(name.split("/").at(-1)!, this.code.value, "text/plain");
    });
    element("export-glb").addEventListener("click", () => void this.exportGlb());
    element<HTMLTextAreaElement>("environment").addEventListener("input", event => {
      try {
        const environment = parseEnvironment((event.target as HTMLTextAreaElement).value);
        this.environmentValid = true;
        Object.assign(this.project, environment); this.edit();
      } catch (error) { this.environmentValid = false; this.begin(); this.failure(error); }
    });
    this.files("open-project", files => this.openProject(files[0]));
    this.files("open-modules", files => this.openModules(files));
    this.files("open-modules-folder", files => this.openModules(files));
    if (this.kind === "geometry") {
      this.files("open-aml", files => this.openAml(files));
      this.files("open-aml-folder", files => this.openAml(files));
      element("place-source-item").addEventListener("click", () => {
        const pending = this.placeSourceItem();
        const revision = this.revision;
        void pending.catch(error => { if (revision === this.revision) this.failure(error); });
      });
      element<HTMLSelectElement>("foliage-source").addEventListener("change", event => {
        const name = (event.target as HTMLSelectElement).value;
        if (name) this.editSceneSource({ companion: name });
      });
      element("edit-picked-source").addEventListener("click", () => {
        if (!this.selected) return;
        const model = this.modelForMesh(this.selected);
        if (!model) return;
        this.editModelSource(model.id);
        if (model.kind !== "aml" || model.source !== this.accepted?.models?.find(candidate => candidate.id === model.id)?.source) return;
        const manifest = this.visible?.manifest;
        const picked = manifest?.meshes.find(mesh => mesh.id === this.selected)
          ?? manifest?.batches?.find(batch => batch.id === this.selected);
        if (picked) this.selectSourceRange(picked.source, model.source);
      });
      element("edit-picked-material").addEventListener("click", () => {
        const material = this.selected && this.meshBindings[this.selected];
        if (material) { this.activate(material); this.code.focus(); }
      });
    }
    const starterPicker = element<HTMLSelectElement>("starter");
    if (this.kind === "geometry") void refreshItemCatalog(starterPicker).catch(() => {});
    starterPicker.addEventListener("change", event => {
      const starter = (event.target as HTMLSelectElement).value;
      void this.openStarter(starter);
    });
    for (const id of ["seed", "resolution", "inspection"]) element(id).addEventListener("change", () => {
      this.project.seed = element<HTMLInputElement>("seed").valueAsNumber;
      this.project.resolution = Number(element<HTMLSelectElement>("resolution").value);
      this.project.inspection = element<HTMLSelectElement>("inspection").value; this.edit();
    });
    if (this.kind === "material") this.bindMaterialControls();
    else this.bindItemControls();
  }

  /** All file pickers permit corrected same-file reopening and route failures through retained-preview diagnostics. */
  private files(id: string, action: (files: File[]) => Promise<void>): void {
    const input = element<HTMLInputElement>(id);
    input.addEventListener("change", () => {
      const files = [...(input.files ?? [])]; input.value = "";
      if (!files.length) return;
      const pending = action(files);
      const revision = this.revision;
      void pending.catch(error => { if (revision === this.revision) this.failure(error); });
    });
  }

  /** Stages the selected sample as a portable project before replacing the preview. */
  private async openStarter(starter: string): Promise<void> {
    const revision = this.begin("Opening starter…");
    this.documentRevision++;
    try {
      let candidate: StudioProject;
      if (this.kind === "geometry") {
        candidate = Object.hasOwn(itemSamples, starter) ? await loadItemSample(starter, this.recipeTools) : initialProject("geometry", starter === "duct" ? "duct" : "pipe");
      } else {
        candidate = copyProject(this.project);
        const loaded = await loadStarter(starter, this.recipeTools, candidate.modules);
        candidate.assets = mergeAssets(candidate.assets, loaded.assets);
        // Unedited library modules the new starter does not use are dropped: the library supplies them again when they are
        // opened, and a project keeping every opened starter's modules would outgrow the program's module limit. The curated
        // examples the project is seeded with stay.
        const unused = (key: string, source: string) => materialModules[key] === source && !Object.hasOwn(loaded.modules, key)
          && !Object.hasOwn(materialExamples, key);
        const kept = candidate.materials?.length ? candidate.modules
          : Object.fromEntries(Object.entries(candidate.modules).filter(([key, source]) => !unused(key, source)));
        candidate.modules = { ...kept, ...loaded.modules };
        candidate.entry = starter; candidate.parameters = {};
      }
      if (revision !== this.revision) return;
      await this.compileOpenedInputs(candidate, revision, this.kind === "geometry");
    } catch (error) { if (revision === this.revision) this.failure(error); }
  }

  /** True when the project composes imported models with per-mesh materials. */
  private sceneMode(project = this.project): boolean { return this.kind === "geometry" && (project.models?.length ?? 0) > 0; }

  /** The scene material the editor shows, or undefined outside scene mode. */
  private active(project = this.project): StudioMaterial | undefined {
    if (!project.materials?.length) return undefined;
    return project.materials.find(material => material.id === this.activeMaterial) ?? project.materials[0];
  }

  /** Applies a public value edit to the current scene, including its derived material bindings. */
  private updateMaterialUniforms(): boolean {
    const material = this.active();
    if (!material || !this.environmentValid || !this.liveScene(this.project) || this.dragging
        || this.status.dataset.state !== "ready" || !this.shaded || this.visible !== this.shaded.packet) return false;
    // Only the public parameter control calls this path. The displayed program, receiver geometry,
    // assignments and UI declarations are still the accepted ones. Item weathering can derive
    // several bindings from this material; prefer the longest authored ID for dotted names.
    const authored = this.project.materials!.map(item => item.id).sort((a, b) => b.length - a.length);
    const bindings = Object.keys(this.shaded.metadata.materials ?? {}).filter(id =>
      authored.find(base => id === base || id.startsWith(base + ".")) === material.id);
    if (!bindings.length) return false;
    this.syncActive();
    const candidate = copyProject(this.project);
    const previous = this.bakeProject;
    this.bakeProject = candidate;
    const applied = this.editableWebGpu
      ? this.scene.setEditableShadingParameters(Object.fromEntries(bindings.map(id => [id, candidate.parameters])), undefined, false)
      : bindings.every(id => this.scene.setShadingParameters(id, candidate.parameters));
    if (!applied) {
      this.bakeProject = previous;
      return false;
    }
    const revision = ++this.revision;
    this.accepted = candidate;
    element("viewport").dataset.inputRevision = String(revision);
    this.ready(`Revision ${revision} ready · Material parameters updated.`);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (revision === this.revision) void this.recipe?.refresh(); }, 120);
    return true;
  }

  /** Updates the active material binding stored in the authoring project. */
  private syncActive(): void {
    const active = this.active();
    if (!this.sceneMode() || !active) return;
    active.entry = this.project.entry; active.parameters = this.project.parameters; active.seed = this.project.seed;
  }

  /** Shows another material's entry, parameters and source in the editor. */
  private activate(id: string): void {
    this.syncActive();
    const material = this.project.materials?.find(item => item.id === id);
    if (!material) return;
    this.activeMaterial = id; this.documentRevision++;
    this.project.entry = material.entry; this.project.parameters = material.parameters; this.project.seed = material.seed;
    element<HTMLInputElement>("seed").value = String(material.seed);
    this.showModule(material.entry); this.showScene(); this.edit(true);
  }

  /** Adds GLB and AML files as models (companion images join the project's assets). */
  private async addModels(files: File[]): Promise<void> {
    const revision = this.begin("Adding models…");
    this.syncActive();
    const candidate = copyProject(this.project);
    const models = candidate.models ?? [];
    const companions: Record<string, Uint8Array> = {};
    if (files.length > MAX_COMPANIONS || files.reduce((sum, file) => sum + file.size, 0) > MAX_COMPANION_BYTES) throw new Error(`Model selection exceeds ${MAX_COMPANIONS} files or ${megabytes(MAX_COMPANION_BYTES)} in total.`);
    for (const file of files) {
      if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} exceeds the ${megabytes(MAX_FILE_BYTES)} file limit.`);
      const id = identity(file.name, models.map(model => model.id));
      if (/\.glb$/i.test(file.name)) {
        companions[file.name] = new Uint8Array(await file.arrayBuffer());
        models.push({ id, kind: "glb", name: file.name });
      } else if (/\.aml$/i.test(file.name)) {
        models.push({ id, kind: "aml", source: await file.text() });
      } else {
        companions[file.webkitRelativePath || file.name] = new Uint8Array(await file.arrayBuffer());
      }
      if (revision !== this.revision) return;
    }
    if (!models.length || models.length > MAX_PROJECT_MODELS) throw new Error(`A scene composes 1 to ${MAX_PROJECT_MODELS} models.`);
    candidate.assets = mergeAssets(candidate.assets, companions);
    candidate.models = models; candidate.schemaVersion = 1;
    await this.compile(candidate, revision, undefined, true, true);
  }

  /** AML imports identify their entry and companions through the ordinary AML opening path. */
  private async openAml(files: File[]): Promise<void> {
    const revision = this.begin("Opening AML…");
    const { source, assets } = await readAmlSelection(files, () => revision === this.revision);
    if (revision !== this.revision) return;
    const candidate = initialProject("geometry");
    candidate.models = [{ id: "level", kind: "aml", source }];
    candidate.assets = assets;
    candidate.schemaVersion = 1;
    if (await this.compile(candidate, revision, undefined, true, true) && revision === this.revision) {
      this.editModelSource("level", false);
    }
  }

  private async placeSourceItem(): Promise<void> {
    if (!this.sceneMode() || this.sceneSource || !this.module.endsWith(".geometry.json")) return;
    const entry = this.module;
    this.syncActive();
    const candidate = copyProject(this.project);
    const models = candidate.models!;
    if (models.length >= MAX_PROJECT_MODELS) return;
    const revision = this.begin("Placing item…");
    const id = identity(entry.split("/").at(-1)!.replace(/\.geometry\.json$/, ""), models.map(model => model.id));
    models.push({ id, kind: "geometry", entry });
    if (await this.compile(candidate, revision, undefined, true) && revision === this.revision) this.editModelSource(id, false);
  }

  /** Lists models and materials; the active material's row is pressed. */
  private showScene(): void {
    if (this.kind !== "geometry") return;
    const scene = this.sceneMode();
    element("scene-section").dataset.active = String(scene);
    element("scene-section").hidden = !scene;
    element("slot-assignment").hidden = scene;
    const models = element("model-list"); models.replaceChildren();
    for (const model of this.project.models ?? []) {
      const row = document.createElement("li"); row.dataset.model = model.id;
      const label = document.createElement("span"); label.textContent = `${model.id} · ${model.kind.toUpperCase()}`;
      const remove = document.createElement("button"); remove.className = "quiet compact"; remove.textContent = "Remove";
      remove.disabled = this.project.models?.length === 1;
      remove.setAttribute("aria-label", `Remove model ${model.id}`);
      remove.addEventListener("click", () => this.removeModel(model.id));
      row.append(label);
      if (model.kind !== "glb") {
        const edit = document.createElement("button"); edit.className = "quiet compact"; edit.textContent = "Edit source";
        edit.setAttribute("aria-label", `Edit source for ${model.id}`);
        edit.addEventListener("click", () => this.editModelSource(model.id));
        row.append(edit);
      }
      row.append(remove); models.append(row);
    }
    const foliage = element<HTMLSelectElement>("foliage-source");
    foliage.replaceChildren(new Option("Choose a source", ""));
    for (const name of Object.keys(this.project.assets).filter(name => !name.startsWith("@") && /\.(tree|grass)\.json$/i.test(name)).sort()) {
      foliage.add(new Option(name, name));
    }
    element("foliage-sources").hidden = foliage.options.length === 1;
    const materials = element("material-list"); materials.replaceChildren();
    const active = this.active();
    for (const material of this.project.materials ?? []) {
      const row = document.createElement("li"); row.dataset.material = material.id;
      const choose = document.createElement("button"); choose.className = "quiet compact scene-choose";
      choose.setAttribute("aria-pressed", String(material === active));
      // The meshes the material lists itself, and those the scene's items bind to it through their slots.
      const count = new Set([...material.meshes, ...Object.keys(this.meshBindings).filter(mesh => this.meshBindings[mesh] === material.id)]).size;
      choose.textContent = `${material.id} · ${material.entry} · ${count} mesh${count === 1 ? "" : "es"}`;
      choose.addEventListener("click", () => this.activate(material.id));
      const remove = document.createElement("button"); remove.className = "quiet compact"; remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove material ${material.id}`);
      remove.addEventListener("click", () => this.removeMaterial(material.id));
      row.append(choose, remove); materials.append(row);
    }
    element<HTMLButtonElement>("new-material").disabled = !scene;
    element<HTMLButtonElement>("assign-mesh").disabled = !scene || !active;
    element<HTMLButtonElement>("unassign-mesh").disabled = !scene || !active;
  }

  private removeModel(id: string): void {
    if ((this.project.models?.length ?? 0) <= 1) return;
    this.syncActive();
    this.project.models = (this.project.models ?? []).filter(model => model.id !== id);
    if (this.sceneSource && "model" in this.sceneSource && this.sceneSource.model === id) this.showModule(this.module);
    for (const material of this.project.materials ?? []) material.meshes = material.meshes.filter(mesh => !mesh.startsWith(`${id}/`));
    this.showScene(); this.edit(true);
  }

  private modelForMesh(mesh: string): StudioModel | undefined {
    return this.project.models?.find(model => mesh.startsWith(`${model.id}/`));
  }

  private sceneSourceName(target: SceneSource, project = this.project): string | undefined {
    if ("companion" in target) return target.companion;
    const model = project.models?.find(model => model.id === target.model);
    return model && modelSourceName(model);
  }

  private sceneSourceText(target: SceneSource, project = this.project): string | undefined {
    if ("model" in target) return project.models?.find(model => model.id === target.model)?.source;
    const bytes = project.assets[target.companion];
    return bytes && new TextDecoder().decode(bytes);
  }

  private editModelSource(id: string, focus = true): void {
    const model = this.project.models?.find(model => model.id === id);
    if (!model || model.kind === "glb") return;
    if (model.source !== undefined) this.editSceneSource({ model: id }, focus);
    else if (model.entry && Object.hasOwn(this.project.modules, model.entry)) {
      this.showModule(model.entry);
      if (focus) this.code.focus();
    }
  }

  private editSceneSource(target: SceneSource, focus = true): void {
    const name = this.sceneSourceName(target), source = this.sceneSourceText(target);
    if (name === undefined || source === undefined) return;
    this.sceneSource = target;
    const modules = element<HTMLSelectElement>("module");
    modules.querySelector("[data-scene-source]")?.remove();
    const option = new Option(name, "", false, true);
    option.dataset.sceneSource = "true";
    option.disabled = true;
    modules.add(option, 0);
    modules.selectedIndex = 0;
    this.code.value = source;
    element("source-location").textContent = name;
    element<HTMLButtonElement>("set-entry").disabled = true;
    element<HTMLButtonElement>("place-source-item").hidden = true;
    if (focus) this.code.focus();
  }

  private removeMaterial(id: string): void {
    this.syncActive();
    this.project.materials = (this.project.materials ?? []).filter(material => material.id !== id);
    for (const model of this.project.models ?? []) {
      for (const [slot, bound] of Object.entries(model.slots ?? {})) {
        if (bound === id) delete model.slots![slot];
      }
    }
    if (this.activeMaterial === id) {
      const next = this.project.materials[0];
      this.activeMaterial = next?.id;
      if (next) {
        this.project.entry = next.entry; this.project.parameters = next.parameters; this.project.seed = next.seed;
        this.showProject();
      }
    }
    this.showScene(); this.edit(true);
  }

  /**
   * Sets one control of an item model and previews it. While the control is dragged the preview is the per-pixel look
   * alone; the value it is let go on is previewed again with baked maps, of which only the changed parts' are drawn.
   */
  private itemEdit(id: string, parameter: string, value: ParameterValue, dragging: boolean): void {
    const model = this.project.models?.find(candidate => candidate.id === id && candidate.kind === "geometry");
    if (!model) return;
    model.parameters = { ...model.parameters, [parameter]: value };
    this.itemEditStarted = { at: performance.now(), model: id, parameter, value, dragging };
    this.edit(true, dragging);
  }

  /** Draws what the scene's items report: their drag handles and, when asked, features, anchors and decal outlines. */
  private overlays(): void {
    if (this.kind !== "geometry") return;
    const review = mobileReview.matches;
    this.scene.showItemOverlays(Object.entries(this.items).map(([id, item]) => ({ id, features: item.features,
      anchors: item.parts.flatMap(part => part.anchor ? [part.anchor] : []), decals: item.decals, handles: item.handles })),
      { features: !review && element<HTMLInputElement>("item-overlays").checked, handles: !review && element<HTMLInputElement>("item-handles").checked },
      (item, handle, value, done) => this.itemEdit(item, handle.parameter, value, !done));
  }

  /** Takes what a build reports about the scene's items and bindings, and shows it. */
  private showItems(metadata: AuthoringMetadata | undefined, candidate: StudioProject): void {
    this.items = (metadata?.items ?? {}) as Record<string, ItemReport>;
    const bindings: Record<string, string> = {};
    for (const material of candidate.materials ?? []) for (const mesh of material.meshes) bindings[mesh] = material.id;
    // With items, the engine says which meshes their slots bind.
    const nextBindings = { ...bindings, ...(metadata?.bindings as Record<string, string> | undefined) };
    const changed = Object.keys(this.meshBindings).length !== Object.keys(nextBindings).length ||
      Object.entries(nextBindings).some(([mesh, id]) => this.meshBindings[mesh] !== id);
    this.meshBindings = nextBindings;
    if (changed) this.showScene();
    this.itemPanel?.show(this.items);
    this.overlays();
    const viewport = element("viewport");
    viewport.dataset.bindings = JSON.stringify(this.meshBindings);
    if (Object.keys(this.items).length) viewport.dataset.items = JSON.stringify(Object.fromEntries(Object.entries(this.items).map(([id, item]) => [id,
      { generation: item.generation, rebuilt: item.rebuilt, parts: Object.fromEntries(item.parts.map(part => [part.id, part.key])),
        parameters: Object.fromEntries(item.parameters.map(parameter => [parameter.name, parameter.value])), derived: item.derived,
        features: item.features.length, decals: item.decals.map(decal => decal.mesh), handles: item.handles.map(handle => handle.id) }])));
    else delete viewport.dataset.items;
    const edit = this.itemEditStarted;
    if (edit) viewport.dataset.itemEdit = JSON.stringify({ model: edit.model, parameter: edit.parameter, value: edit.value, dragging: edit.dragging, ms: Math.round(performance.now() - edit.at) });
    this.itemEditStarted = undefined;
  }

  private bindMaterialControls(): void {
    element<HTMLSelectElement>("preview-mesh").addEventListener("change", event => {
      const mesh = (event.target as HTMLSelectElement).value;
      if (!Object.hasOwn(previewMeshes, mesh)) return;
      const revision = this.begin("Opening preview mesh…");
      const candidate = copyProject(this.project);
      setPreviewMesh(candidate, mesh as PreviewMesh);
      void this.compileOpenedInputs(candidate, revision, true).catch(error => {
        if (revision === this.revision) {
          element<HTMLSelectElement>("preview-mesh").value = previewMesh(this.project) ?? "swatch";
          this.failure(error);
        }
      });
    });
    element("swatch-edge").addEventListener("click", () => {
      const edge = previewTopEdge(this.project);
      if (!edge) return;
      this.project.edges = [edge];
      this.project.gravity = [0, 0, -1]; this.showEnvironment(); this.edit();
    });
    for (const id of ["mapping", "domain-u", "domain-v"]) element(id).addEventListener("change", () => {
      this.project.mapping = element<HTMLSelectElement>("mapping").value as StudioProject["mapping"];
      this.project.domain = [element<HTMLInputElement>("domain-u").valueAsNumber, element<HTMLInputElement>("domain-v").valueAsNumber];
      this.edit();
    });
  }

  /** Item assignment edits the portable definition, so material choices survive reload and later placement. */
  private bindItemControls(): void {
    this.files("open-glb", files => this.openGlb(files[0]));
    element<HTMLSelectElement>("mesh").addEventListener("change", event => this.scene.select((event.target as HTMLSelectElement).value));
    for (const id of ["item-handles", "item-overlays"]) element(id).addEventListener("change", () => this.overlays());
    mobileReview.addEventListener("change", this.updateReviewOverlays);
    this.files("add-models", files => this.addModels(files));
    element("new-material").addEventListener("click", () => {
      this.syncActive();
      const materials = this.project.materials ??= [];
      const own = /\.material\.ts$/.test(this.module);
      const entry = own ? this.module : "@standard/metal/painted.material.ts";
      if (!own) {
        this.project.modules[entry] ??= materialExamples["@standard/metal/painted.material.ts"];
        this.project.modules["@standard/modules/common.material.ts"] ??= materialExamples["@standard/modules/common.material.ts"];
      }
      const material: StudioMaterial = { id: identity("material", materials.map(item => item.id)), entry,
        parameters: {}, seed: this.project.seed, meshes: [] };
      materials.push(material); this.showProject(); this.activate(material.id);
    });
    element("assign-mesh").addEventListener("click", () => {
      const active = this.active();
      if (active) this.assignSelection(active);
    });
    element("unassign-mesh").addEventListener("click", () => this.assignSelection());
    element("assign-material").addEventListener("click", () => {
      try {
        const source = JSON.parse(this.project.modules[this.project.entry]);
        const slot = element<HTMLSelectElement>("material-slot").value;
        const entry = element<HTMLSelectElement>("material-source").value;
        if (!slot || !entry) throw new Error("Select a material slot and source module.");
        source.slots ??= {};
        const previous = source.slots[slot];
        source.slots[slot] = { entry, parameters: previous?.parameters ?? {}, seed: this.project.seed, mapping: previous?.mapping };
        this.project.modules[this.project.entry] = JSON.stringify(source, null, 2) + "\n";
        this.showModule(this.project.entry); this.edit(true);
      } catch (error) { this.failure(error); }
    });
    this.files("open-material", async files => {
      const revision = this.begin("Opening material project…");
      const material = await openProject(files[0], "material");
      if (!previewMesh(material)) throw new Error("Import a single material project. Open scene projects from StudioSpec’s Open project control.");
      if (revision !== this.revision) return;
      const candidate = copyProject(this.project);
      for (const [name, source] of Object.entries(material.modules)) {
        if (Object.hasOwn(candidate.modules, name) && candidate.modules[name] !== source) {
          throw new Error(`Module ${name} conflicts with the item project. Rename the material module and its imports before assigning it.`);
        }
        candidate.modules[name] = source;
      }
      candidate.assets = mergeAssets(candidate.assets, material.assets);
      if (material.materialLods) candidate.materialLods = { ...candidate.materialLods, ...material.materialLods };
      if (this.sceneMode(candidate)) {
        const materials = candidate.materials ??= [];
        const assignment: StudioMaterial = { id: identity(material.entry.replace(/\.(ms|material\.ts)$/, ""), materials.map(item => item.id)),
          entry: material.entry, parameters: material.parameters, seed: material.seed, meshes: [] };
        materials.push(assignment);
        (candidate.mappings ??= {})[assignment.id] = material.mapping;
        await this.compile(candidate, revision, undefined, true);
        return;
      }
      const source = JSON.parse(candidate.modules[candidate.entry]);
      const slot = element<HTMLSelectElement>("material-slot").value || "surface";
      source.slots ??= {};
      source.slots[slot] = { entry: material.entry, parameters: material.parameters, seed: material.seed,
        mapping: source.slots[slot]?.mapping ?? material.mapping };
      candidate.modules[candidate.entry] = JSON.stringify(source, null, 2) + "\n";
      await this.compile(candidate, revision, undefined, true);
    });
    for (const id of ["collision", "attachments"]) element(id).addEventListener("change", () => this.guides());
    const previewLods = element<HTMLInputElement>("preview-lods");
    previewLods.addEventListener("change", () => {
      this.scene.setLodEditing(!previewLods.checked);
      if (this.sceneMode()) this.edit(true);
    });
  }

  private selectedItemSlot() {
    if (!this.selected) return;
    for (const model of this.project.models ?? []) {
      const slots = this.items[model.id]?.meshSlots;
      const slot = slots?.[this.selected];
      if (slot) return { model, slot, meshes: Object.keys(slots).filter(mesh => slots[mesh] === slot) };
    }
  }

  /** A geometry receiver is assigned through its slot; imported models use individual meshes. */
  private assignSelection(active?: StudioMaterial): void {
    if (!this.selected) return;
    this.syncActive();
    const item = this.selectedItemSlot();
    const meshes = new Set(item?.meshes ?? [this.selected]);
    for (const material of this.project.materials ?? []) material.meshes = material.meshes.filter(mesh => !meshes.has(mesh));
    if (item) {
      const slots = item.model.slots ??= {};
      if (active) slots[item.slot] = active.id;
      else delete slots[item.slot];
    } else if (active) active.meshes.push(this.selected);
    this.showScene(); this.edit(true);
  }

  /** Starts a new input revision before asynchronous reads or Wasm work can publish. */
  private begin(message = "Compiling… Last valid preview remains visible."): number {
    clearTimeout(this.timer); clearTimeout(this.gpuTimer); cancelAnimationFrame(this.gpuFrame);
    this.authoring.cancelPending(); this.lane.cancelPending(); this.aml.cancel();
    this.status.dataset.state = "compiling"; this.status.textContent = message;
    element<HTMLButtonElement>("export-glb").disabled = true;
    return ++this.revision;
  }

  /** Debounces typing without allowing an older worker or texture load to replace the newest draft. */
  private edit(immediate = false, dragging = false): void {
    // Only an item control that is still moving previews without a bake; every other edit is a settled one.
    this.dragging = dragging;
    const revision = this.begin();
    void this.recipe?.refresh();
    if (!this.environmentValid) {
      this.failure(new Error("Correct the runoff edges and gravity draft before compiling or exporting."));
      return;
    }
    this.syncActive();
    const candidate = copyProject(this.project);
    this.editStarted = performance.now();
    if (!immediate && this.kind === "material" && candidate.resolution >= 128 && !this.liveScene(candidate)) {
      // A parameter edit (shader already known) needs no engine call or recompile: bake on the next frame, so a burst of
      // input events costs one bake. A source or seed edit asks the engine for a shader (milliseconds) after a short pause,
      // well before the CPU debounce.
      if (this.cachedShader(candidate)) this.gpuFrame = requestAnimationFrame(() => void this.gpuPreview(candidate, revision));
      else this.gpuTimer = setTimeout(() => void this.gpuPreview(candidate, revision), GPU_SOURCE_DEBOUNCE_MS);
    }
    this.timer = setTimeout(() => void this.compileProgressive(candidate, revision, this.base).catch(error => {
      if (revision === this.revision) this.failure(error);
    }), immediate ? 0 : 180);
  }

  /**
   * Large textures first show a quick low-resolution draft, then refine to the requested size. The draft changes only
   * resolution and scheduling: same source, seed and parameters, never accepted for save or export. A newer edit cancels
   * the refinement, so dragging a control stays cheap and refines once the input settles.
   */
  private async compileProgressive(candidate: StudioProject, revision: number, base?: ScenePacket, opened = false, fit = opened): Promise<void> {
    if (this.kind === "material" && candidate.resolution >= 128 && !this.liveScene(candidate)) {
      // A GPU preview of a swatch comes first when the browser can bake it; any failure leaves the CPU draft to run alone.
      // It runs on the lane's own worker, in parallel with the CPU draft, which never waits for or cancels it.
      void this.gpuPreview(candidate, revision);
      if (revision !== this.revision) return;
      const draft = { ...candidate, resolution: 64 };
      if (!await this.compile(draft, revision, base, false, fit, true)) return;
    }
    const shapeEdit = !opened && this.kind === "geometry" && !!this.accepted
      && onlyItemShapeChanged(this.accepted, candidate, this.metadata?.parameters ?? []);
    await this.compile(candidate, revision, base, opened, fit, false, shapeEdit);
  }

  /** What the engine's swatch shader depends on: source, entry, seed (a named seed's value) and domain, but never parameters. */
  private shaderKey(candidate: StudioProject): string {
    return JSON.stringify([candidate.entry, candidate.modules, candidate.seed, candidate.mapping, candidate.domain, candidate.gravity,
      Object.entries(candidate.assets).map(([name, bytes]) => [name, this.assetId(bytes)])]);
  }

  /** Names an asset's contents for the session: supplied bytes are replaced, never edited in place, so the array is the identity. */
  private assetId(bytes: Uint8Array): number {
    let id = this.assetIds.get(bytes);
    if (id === undefined) this.assetIds.set(bytes, id = ++this.lastAssetId);
    return id;
  }
  private readonly assetIds = new WeakMap<Uint8Array, number>();
  private lastAssetId = 0;

  /** Whether the last shader (or the reason it cannot preview) still describes `candidate`, so only uniforms change. */
  private cachedShader(candidate: StudioProject): boolean { return this.gpuShadings.has(this.shaderKey(candidate)); }

  /** Labels (or clears the label of) textures that are a GPU preview, so they are never taken for a build. */
  private previewLabel(shown: boolean, stage?: string, hybrid?: { fields: string[]; channels: string[]; fresh: boolean }): void {
    const label = document.getElementById("preview-label");
    if (!label) return;
    label.hidden = !shown;
    // Hybrid previews say which channels rest on fields the CPU baked; the others are computed on the GPU alone.
    const lane = hybrid ? ` · hybrid: ${hybrid.channels.join(", ").replace(/_/g, " ")} use CPU-baked ${hybrid.fields.join(", ")}${hybrid.fresh ? "" : " (refreshing)"}; other channels GPU only` : "";
    label.textContent = shown ? `GPU preview${stage === "low" ? " · quick" : ""} · approximate, not the saved bake${lane}` : "";
  }
  /**
   * Shows a swatch edit as GPU-baked textures on the mesh already displayed, ahead of the CPU draft. It follows the
   * draft rules and is weaker: never ready, saved or exportable; the CPU draft and full build replace it; its output
   * is labeled `gpu-preview` and is an approximation of the bake, never a comparison target. Parameter edits only
   * update uniforms and rebake; a new source, entry or seed asks the engine for a new shader. Programs the shader
   * cannot express, or a browser that cannot bake, leave the CPU path alone, with the reason in
   * `data-gpu-preview-fallback`.
   */
  private async gpuPreview(candidate: StudioProject, revision: number): Promise<void> {
    const viewport = element("viewport");
    // `?gpupreview=off` keeps the CPU path alone (for comparisons and debugging).
    if (new URLSearchParams(location.search).get("gpupreview") === "off") return;
    const fallback = (reason: string): void => { viewport.dataset.gpuPreviewFallback = reason; };
    // One attempt per revision: an edit that can skip the debounce tries first, the build flow only if it did not.
    if (this.gpuAttempted === revision) return;
    this.gpuAttempted = revision;
    delete viewport.dataset.gpuPreviewFallback;
    const meshes = this.visible?.manifest.meshes.filter(mesh => mesh.visible) ?? [];
    if (this.sceneMode(candidate) || candidate.inspection !== "final" || candidate.base.kind !== "swatch" || candidate.target.enabled
      || candidate.texelDensity !== undefined || meshes.length !== 1 || !this.shownResolution) return fallback("not a swatch preview");
    const unavailable = this.scene.gpuPreviewUnavailable();
    if (unavailable) return fallback(unavailable);
    // The displayed mesh fixes the layout: the atlas of the CPU build it came from (64 px for a draft).
    const resolution = this.shownResolution;
    const layout = swatchDomain(candidate.domain, resolution, candidate.mapping, candidate.gravity);
    if (!layout) return fallback("swatch layout is not modeled");
    const started = performance.now();
    try {
      const key = this.shaderKey(candidate);
      const image = async (name: string) => candidate.assets[name] ?? libraryAsset(name);
      let shadeMs = 0;
      let known = this.gpuShadings.get(key);
      if (known) { this.gpuShadings.delete(key); this.gpuShadings.set(key, known); }
      else {
        const shadeStarted = performance.now();
        const project = { ...copyProject(candidate), schemaVersion: 1 as const, models: [{ id: "s", kind: "aml" as const, source: gpuSwatchModel }],
          materials: [{ id: "gpu", entry: candidate.entry, parameters: candidate.parameters, seed: candidate.seed, meshes: ["s/b"] }] };
        const result = await this.lane.shadeProject(project, revision);
        if (revision !== this.revision) return;
        type Planned = MaterialShading & { requiredInputs?: string[]; plan?: { shader: MaterialShading["shader"]; seedValues: number[] }; planError?: string };
        const material = (result.metadata?.materials as Record<string, Planned> | undefined)?.gpu;
        if (result.error || result.diagnostics?.length || !material) return fallback("no shader for this program");
        // The swatch domain supplies its rim edges as receiver features, so programs that query them can preview.
        let unsupported = gpuBakeUnsupported(material, true);
        let hybrid: MaterialShading | undefined;
        if (unsupported && material.plan) {
          // The CPU-only parts (runoff) become fields the CPU bakes; the rest stays in the shader (lane H).
          const planned: MaterialShading = { ...material, shader: material.plan.shader, seedValues: material.plan.seedValues };
          const reason = gpuBakeUnsupported(planned, true);
          if (reason) unsupported = reason; else { hybrid = planned; unsupported = null; }
        } else if (unsupported && material.planError) unsupported = `${unsupported}; not partitionable: ${material.planError}`;
        known = { shading: material, unsupported, hybrid };
        this.gpuShadings.set(key, known);
        while (this.gpuShadings.size > 8) this.gpuShadings.delete(this.gpuShadings.keys().next().value!);
        shadeMs = performance.now() - shadeStarted;
      }
      if (known.unsupported) return fallback(known.unsupported);
      const use = known.hybrid ?? known.shading;
      // The contents of the images the program samples: the same shader with another image must bind again.
      const images = JSON.stringify(use.shader.images.map(entry => [entry.name, candidate.assets[entry.name] ? this.assetId(candidate.assets[entry.name]) : "library"]));
      const shading = this.scene.gpuPreviewReady(use, images) ? undefined : use;
      const probe = this.graphicsProbe;
      // Hybrid: the CPU bakes the fields only it can evaluate, once per layout; a change to what they read bakes them again
      // while the previous ones keep showing (stale while revalidating). The CPU build of this edit waits for this, so the
      // field bake (a subset of that build) never competes with it; a newer edit cancels it.
      const cpuFields = use.shader.cpuFields ?? [];
      const hybrid = cpuFields.length > 0;
      // The preview is drawn at the requested size. While the displayed mesh is a draft's, its layout is kept and its grid
      // refined by a whole factor (the same atlas with more texels, gutter included), so the textures land on that mesh
      // exactly. A hybrid preview stays on the displayed grid, the one the CPU bakes its fields on.
      const finer = hybrid ? 1 : Math.floor(candidate.resolution / resolution);
      const domain = finer > 1 ? scaledDomain(layout, 1 / finer) : layout;
      let fields: Record<string, FieldTexels> | undefined;
      let fieldsFresh = true, fieldMs = 0;
      const fieldKey = hybrid ? JSON.stringify([key, resolution, candidate.edges, candidate.gravity, cpuFields.map(field => [field.name,
        field.parameters.map(name => candidate.parameters[name] ?? use.parameters.find(p => p.name === name)?.default)])]) : "";
      if (hybrid) {
        const cached = this.gpuFields;
        if (cached?.key === fieldKey) fields = cached.fields;
        else {
          fieldsFresh = false;
          // The previous fields, if they describe the same layout, keep the preview going at once.
          if (cached?.layout === `${key}:${resolution}`) fields = cached.fields;
        }
      }
      const show = (shown: GpuBake, stage: "low" | "full", imagesMs: number, fresh: boolean): void => {
        // Like a draft: the viewport changes, readiness, saving and export wait for the CPU build.
        this.draftVisible = true;
        viewport.dataset.gpuPreviewRevision = String(revision);
        const cpuOutputs = use.shader.cpuOutputs ?? [];
        viewport.dataset.gpuPreview = JSON.stringify({ profile: shown.profile, key: shown.key, width: shown.width, height: shown.height, stage,
          shader: shading ? "bound" : "reused", units: shown.units,
          // Which channels rest on CPU-supplied fields; the rest are GPU only.
          lane: hybrid ? "hybrid" : "gpu",
          ...(hybrid ? { cpuFields: cpuFields.map(field => field.name), cpuChannels: cpuOutputs,
            gpuChannels: use.shader.outputs.filter(name => !cpuOutputs.includes(name)), fieldsFresh: fresh, fieldMs } : {}),
          timings: { ...shown.timings, images: imagesMs, shade: shadeMs, sinceStart: performance.now() - started, sinceEdit: performance.now() - this.editStarted } });
        if (probe) {
          viewport.dataset.gpuPreviewStats = JSON.stringify(gpuStats(this.scene.readBakedPreview(shown)));
          if (shown.live) viewport.dataset.gpuPreviewLive = JSON.stringify(this.scene.readBakedLive(shown));
        }
        this.previewLabel(true, stage, hybrid ?{ fields: cpuFields.map(f => f.name), channels: cpuOutputs, fresh } : undefined);
        this.status.textContent = `Refining texture… GPU preview shown (${stage === "low" ? "quick, " : ""}approximate).`;
      };
      const current = () => revision === this.revision && this.cpuRevision !== revision;
      // Without fields yet (nothing to show), a hybrid preview waits for them.
      if (!hybrid || fields) {
        await this.scene.bakePreview(meshes[0].id, domain, candidate.parameters, shading, image, probe, current,
          (shown, stage, imagesMs) => show(shown, stage, imagesMs, fieldsFresh), fields, images);
      }
      // A revision that is no longer current asks the lane for nothing: its request would cancel the current one's.
      if (hybrid && !fieldsFresh && current()) {
        const request: Omit<AuthoringRequest, "requestId"> = { kind: this.kind, entry: candidate.entry, source: candidate.modules[candidate.entry],
          modules: candidate.modules, materialLods: candidate.materialLods, parameters: candidate.parameters, seed: candidate.seed, resolution, assets: candidate.assets,
          mapping: candidate.mapping, domain: candidate.domain, edges: candidate.edges, gravity: candidate.gravity };
        const fieldStarted = performance.now();
        const result = await this.lane.bakeFields(request, cpuFields.map(field => field.name), revision);
        if (!current()) return;
        if (result.error || result.diagnostics?.length || !result.fields) return fallback(result.error ?? result.diagnostics?.[0]?.message ?? "the CPU field bake failed");
        const { width, height, fields: texels } = result.fields;
        if (width !== domain.width || height !== domain.height || texels.length !== cpuFields.length) return fallback("the CPU field grid does not match the preview's");
        const baked: Record<string, FieldTexels> = {};
        cpuFields.forEach((field, index) => {
          baked[field.uniform] = { id: `${fieldKey}#${field.name}`, width, height, rgba: texels[index] };
        });
        this.gpuFields = { key: fieldKey, layout: `${key}:${resolution}`, fields: baked };
        fieldMs = performance.now() - fieldStarted;
        await this.scene.bakePreview(meshes[0].id, domain, candidate.parameters, shading && !fields ? shading : undefined, image, probe, current,
          (shown, stage, imagesMs) => show(shown, stage, imagesMs, true), baked, images);
      }
    } catch (error) {
      if (revision !== this.revision) return;
      if (error instanceof DOMException && error.name === "AbortError") return;
      fallback(String(error instanceof Error ? error.message : error));
    }
  }
  /** Show the exact new item while its measured slow finish is evaluated on the same compiler session. */
  private async compileItemShape(request: AuthoringRequest): Promise<AuthoringResult> {
    const revision = request.requestId;
    const materials = this.metadata?.materials as Record<string, { entry: string }> | undefined;
    if (this.itemBuildMs < 50 || !Object.values(materials ?? {}).some(slot => !slot.entry.startsWith("builtin:")))
      return this.authoring.compile(request);
    const shape = await this.authoring.compile({ ...request, kind: "geometry-draft" }).catch(() => undefined);
    if (revision !== this.revision) throw new DOMException("Superseded", "AbortError");
    const pending = this.authoring.compile(request);
    let refining = true;
    if (shape?.packet && this.visible) {
      const current = () => refining && revision === this.revision;
      try {
        const geometry = decodePacket(shape.packet);
        const sameSlots = JSON.stringify(this.metadata?.meshSlots) === JSON.stringify(shape.metadata?.meshSlots)
          && JSON.stringify(this.metadata?.materials) === JSON.stringify(shape.metadata?.materials);
        const draft = sameSlots ? itemShapePreview(geometry, this.visible, current) : Promise.resolve(geometry);
        void draft.then(async preview => {
          if (!current()) return;
          this.draftVisible = true;
          if (await this.scene.apply(preview, current) && current()) {
            element("viewport").dataset.itemShapeRevision = String(revision);
            this.status.textContent = "Showing regenerated item · Updating surface details…";
          }
        }).catch(() => { /* The complete build remains active. */ });
      } catch { /* This shape cannot use the provisional display path. */ }
    }
    return pending.finally(() => { refining = false; });
  }

  /** Executes the shared authoring bridge and commits a complete scene only after renderer acceptance. */
  private async compile(candidate: StudioProject, revision: number, base?: ScenePacket, opened = false, fit = false, draft = false, shapeEdit = false, bakedScene = false): Promise<boolean> {
    if (revision !== this.revision) return false;
    // Scene projects build whole through build_project: every model and every material at once.
    const scene = this.sceneMode(candidate);
    if (scene && !bakedScene && this.liveScene(candidate)) return this.compileLive(candidate, revision, opened, fit);
    if (scene) base = undefined;
    const ids = scene ? new Set<string>() : this.targets(candidate, base);
    const request: AuthoringRequest = { requestId: revision, kind: this.kind, entry: candidate.entry,
      source: candidate.modules[candidate.entry], modules: candidate.modules, materialLods: candidate.materialLods, parameters: candidate.parameters,
      seed: candidate.seed, resolution: candidate.resolution, profile: candidate.profile, texelDensity: candidate.texelDensity, inspection: candidate.inspection === "final" ? undefined : candidate.inspection,
      assets: candidate.assets, mapping: candidate.mapping, domain: candidate.domain, edges: candidate.edges, gravity: candidate.gravity };
    if (this.kind === "material" && base && candidate.target.enabled) request.receivers = receivers(base, ids);
    const built = performance.now();
    const result = await (scene || candidate.lightingProfile || (this.kind === "material" && candidate.base.kind === "glb") ? this.authoring.previewProject(candidate, revision)
      : shapeEdit ? this.compileItemShape(request) : this.authoring.compile(request));
    if (revision !== this.revision) return false;
    // A CPU-baked scene whose materials read the occluder service's planes had them baked for this build.
    if (result.occlusion) this.noteOcclusion(result.occlusion, performance.now() - built);
    if (scene && !result.error && !result.diagnostics?.length) this.readsShadow = result.occlusion?.planes.some(plane => plane.name === "shadow") ?? false;
    // What a scene build says about its items and their bindings, before the metadata is narrowed to the active material.
    const itemMetadata = result.metadata;
    if (scene && result.metadata) {
      // The editor's controls describe the active material; the scene carries every material.
      const materials = (result.metadata.materials ?? {}) as Record<string, AuthoringMetadata>;
      const activeId = candidate.materials?.find(material => material.id === this.activeMaterial)?.id ?? candidate.materials?.[0]?.id;
      result.metadata = { ...(activeId ? materials[activeId] : {}), materials, meshes: result.metadata.meshes };
    }
    if (result.error || !result.packet || result.diagnostics?.length) {
      // Overrides for parameters the new source no longer declares would block every build: drop them and retry once.
      // When they are the only problem, the build stays "compiling" instead of flashing a failure it repairs itself.
      const stale = (finding: AuthoringDiagnostic) => /Unknown public parameter/.test(finding.message);
      if (result.diagnostics?.some(stale)) {
        const retry = this.dropStaleParameters(candidate, revision).then(dropped => {
          if (dropped && revision === this.revision) this.edit(true);
          return dropped;
        });
        // An opened project is not current yet, so its failure is always reported.
        if (!opened && !result.error && result.diagnostics.every(stale) && await retry) return false;
      }
      if (revision !== this.revision) return false;
      this.diagnostics(result.diagnostics ?? [], candidate); void this.recipe?.refresh();
      throw new Error(result.error || "Source could not be compiled.");
    }
    if (this.kind === "geometry") {
      const measured = performance.now() - built;
      if (opened || !this.accepted || candidate.resolution !== this.accepted.resolution || candidate.entry !== this.accepted.entry)
        this.itemBuildMs = measured;
      else if (shapeEdit) this.itemBuildMs = Math.max(this.itemBuildMs, measured);
    }
    const artifact = decodePacket(result.packet);
    if (!artifact.manifest.success) throw new Error(artifact.manifest.diagnostics.map(finding => finding.message).join("\n"));
    const packet = artifact;
    if (!await this.scene.apply(packet, () => revision === this.revision, fit)) return false;
    delete element("viewport").dataset.preview;
    delete element("viewport").dataset.sceneBakeFallback;
    this.shownResolution = candidate.resolution;
    this.cpuRevision = revision;
    delete element("viewport").dataset.gpuPreview; this.previewLabel(false);
    if (draft) {
      this.draftVisible = true;
      // A draft only updates the viewport; readiness, saving, export and inspection wait for the full-size build.
      element("viewport").dataset.draftRevision = String(revision);
      this.status.textContent = "Refining texture… Draft shown.";
      return true;
    }
    if (opened) {
      this.project = candidate; this.base = base;
      this.module = candidate.entry;
      if (fit && !scene) this.selected = candidate.target.mesh;
      if (scene && !candidate.materials?.some(material => material.id === this.activeMaterial)) this.activeMaterial = candidate.materials?.[0]?.id;
      const active = this.active();
      if (active) { this.project.entry = active.entry; this.project.parameters = active.parameters; this.module = active.entry; }
      this.showProject();
    }
    if (opened || scene && this.packetLightingChanged(packet)) this.showLighting(packet.manifest);
    this.accepted = copyProject(candidate);
    this.draftVisible = false;
    this.visible = packet; this.metadata = result.metadata;
    this.sceneLit = candidate.lighting ? !opened && this.sceneLit : !!packet.manifest.lighting;
    // Which material each mesh shows, by material identity, for inspection and tests; and the scene's items.
    if (scene) this.showItems(itemMetadata, candidate);
    else { this.items = {}; this.meshBindings = {}; this.itemPanel?.show({}); this.overlays(); delete element("viewport").dataset.bindings; delete element("viewport").dataset.items; }
    this.diagnostics([]); this.parameters.show(result.metadata?.parameters ?? [], candidate.parameters);
    this.showInspection(result.metadata); this.channels.show(artifact); this.showMeshes(packet); void this.recipe?.refresh();
    element("scene-title").textContent = this.kind === "material" ? previewMeshes[previewMesh(candidate) ?? "swatch"] : packet.manifest.name || candidate.entry;
    element("model-details").textContent = `${packet.manifest.meshes.filter(mesh => mesh.visible).length} meshes · ${packet.manifest.vertexCount.toLocaleString()} vertices · meters, Z up`;
    element("viewport").dataset.inputRevision = String(revision);
    this.guides(); this.ready(`Revision ${revision} ready`);
    return true;
  }

  /**
   * Lights the viewport by the project's lighting record and draws it in its style (the default light and photoreal
   * without them), and shows both in the Lighting panel. The record was admitted when the project was opened.
   */
  private showLighting(resolved?: { lighting?: unknown; style?: unknown }): void {
    const source = { lighting: this.project.lighting ?? resolved?.lighting, style: this.project.style ?? resolved?.style };
    const lighting = projectLighting(source), style = styleOf(source, shippedStyles);
    this.scene.setLighting(lighting, style);
    this.shadowSun = this.sunKey(lighting);
    this.lightingPanel.show({ lighting, style });
    this.noteLighting();
  }

  private packetLightingChanged(packet: ScenePacket): boolean {
    const current = this.visible?.manifest;
    return JSON.stringify([packet.manifest.lighting, packet.manifest.style]) !== JSON.stringify([current?.lighting, current?.style]);
  }

  /** Says in the Lighting panel what stands between the record and the picture: page parameters, and a renderer's own default. */
  private noteLighting(): void {
    // Page parameters stay on top of the record for the session; the panel edits the record itself.
    const query = new URLSearchParams(location.search);
    const overrides = [...query.keys()].filter(name => /^(shadow|ao)/.test(name) || query.has("grassblur") && /^grassblur(?:from|patch)?$/.test(name));
    const notes = overrides.length ? [`This page's parameters (${overrides.join(", ")}) override the look in the viewport; they are not saved.`] : [];
    const occlusion = this.scene.ambientOcclusionDefault;
    if (occlusion) notes.push(`Ambient occlusion is ${occlusion}.`);
    this.lightingPanel.viewer(notes.join(" "));
  }

  /**
   * Takes an edit of the Lighting panel: the viewport is lit and drawn by it at once (no material is rebuilt and
   * nothing is compiled by the engine) and the project stores it, so Save project and Download GLB carry it. The
   * default light and photoreal are stored as no field at all.
   */
  private relight({ lighting, style }: LitScene): void {
    const stored = storedLighting(lighting);
    const inherited = this.project.lightingProfile || this.sceneMode() && this.sceneLit;
    if (inherited || stored) this.project.lighting = stored ?? lighting;
    else delete this.project.lighting;
    if (!inherited && JSON.stringify(style) === JSON.stringify(DEFAULT_STYLE)) delete this.project.style;
    else this.project.style = style;
    this.scene.setLighting(lighting, style);
    this.noteLighting();
    // A sun that moved (or stopped casting shadows) changes the occluder service's `shadow` plane and nothing else:
    // the materials that read it are baked again once the control rests, the others are left alone.
    const sun = this.sunKey(lighting);
    if (sun === this.shadowSun) return;
    this.shadowSun = sun;
    clearTimeout(this.shadowTimer);
    this.shadowTimer = setTimeout(() => {
      // A CPU-baked scene builds again when a material read `shadow` in its last build: the worker bakes the new
      // `shadow` planes and finds the others by key, and only the maps that read `shadow` are baked again.
      if (this.sceneMode(this.project) && !this.liveScene(this.project)) { if (this.readsShadow) this.edit(true); }
      else this.scene.planesChanged(["shadow"]);
    }, 200);
  }
  /** Whether the last CPU build of the scene bound `shadow` planes (see `noteOcclusion`). */
  private readsShadow = false;
  /** The sun the scene's `shadow` planes were last asked for (`sunKey`). */
  private shadowSun?: string;
  private shadowTimer?: ReturnType<typeof setTimeout>;

  /** Whether a project previews through shaders: a scene project showing its final channels. */
  private liveScene(candidate: StudioProject): boolean {
    return this.live && this.sceneMode(candidate) && candidate.inspection === "final" && !element<HTMLInputElement>("preview-lods").checked;
  }

  /**
   * Previews a scene project without baking: the engine composes the models and compiles each
   * material to a shader, and the viewport evaluates them per pixel. When only parameters
   * changed since the last preview, their uniforms are updated and nothing is rebuilt.
   */
  private async compileLive(candidate: StudioProject, revision: number, opened: boolean, fit: boolean): Promise<boolean> {
    const values = Object.fromEntries((candidate.materials ?? []).map(material => [material.id, material.parameters]));
    // Each layer's values reach the current shader or GPU bake through its own uniforms.
    const layerValues = Object.fromEntries((candidate.materials ?? []).filter(material => material.layers?.length)
      .map(material => [material.id, material.layers!.map(layer => layer.parameters as Record<string, unknown>)]));
    // An item that weathers a slot binds its receivers to an assignment of its own, `<material>.<model>.<slot>`,
    // which only the engine's resolved project has: its values are the material's, its layers' the engine lists.
    const derive = (metadata: AuthoringMetadata | undefined) => {
      for (const [id, described] of Object.entries((metadata?.materials ?? {}) as Record<string, { layers?: { parameters?: Record<string, unknown> }[] }>)) {
        if (id in values) continue;
        const base = (candidate.materials ?? []).filter(material => id.startsWith(`${material.id}.`)).sort((a, b) => b.id.length - a.id.length)[0];
        if (!base) continue;
        values[id] = base.parameters;
        if (described.layers?.length) {
          const authoredLayers = layerValues[base.id] ?? [];
          // The compiler appends item layers to the material's own order.
          layerValues[id] = described.layers.map((layer, index) => authoredLayers[index] ?? layer.parameters ?? {});
        }
      }
    };
    derive(this.shaded?.metadata);
    // While an item control is dragged the scene is shown per pixel alone; its settled value is baked. On WebGPU the
    // bake draws on the hidden WebGL view and its maps are read over to the WebGPU looks (`prepareEditableShading`).
    const baking = this.sceneBake && !this.dragging;
    const key = JSON.stringify([candidate.modules, candidate.models, candidate.batches, candidate.mapping, candidate.mappings, candidate.anchors, candidate.gravity, candidate.domain, candidate.edges,
      candidate.lightingProfile, candidate.lightingEffects,
      (candidate.materials ?? []).map(({ id, entry, seed, meshes, layers }) => [id, entry, seed, meshes, layers?.map(layer => [layer.entry, layer.seed, layer.follow])]),
      Object.entries(candidate.assets).map(([name, bytes]) => [name, this.assetId(bytes)]),
      // Baked maps follow the receivers' atlases, which these size.
      baking ? [candidate.resolution, candidate.texelDensity, candidate.texelDensities, candidate.profile] : null]);
    let packet: ScenePacket, metadata: AuthoringMetadata;
    let opening: Record<string, unknown> | undefined, applied = 0;
    const entered = performance.now();
    // Before the uniforms change: a bake they start asks for CPU fields of this project.
    const previous = this.bakeProject;
    this.bakeProject = candidate;
    let reused = false;
    try {
      reused = this.shaded?.key === key && (this.editableWebGpu
        ? this.scene.setEditableShadingParameters(values, layerValues)
        : Object.entries(values).every(([id, parameters]) => this.scene.setShadingParameters(id, parameters, layerValues[id])));
    } catch (error) {
      this.bakeProject = previous;
      throw error;
    }
    if (reused && this.shaded) {
      ({ packet, metadata } = this.shaded);
    } else {
      this.bakeProject = previous;
      // Where the time to a scene's first picture goes (`data-scene-open`, milliseconds): the engine's description with
      // the layouts (the worker's whole turn, the project's way there and the answer's way back included), the page's
      // preparation of the looks, and putting the scene on screen (which waits for the first look's programs).
      const clock = performance.now();
      const result = await this.authoring.shadeProject(candidate, revision, baking, true, false, this.editableWebGpu ? "wgsl" : undefined);
      const described = performance.now();
      if (revision !== this.revision) return false;
      if (result.diagnostics?.some(diagnostic => diagnostic.code === "SEAM_PREVIEW_BAKE")) {
        return this.compile(candidate, revision, undefined, opened, fit, false, false, true);
      }
      if (result.error || !result.packet || !result.metadata || result.diagnostics?.length) {
        this.diagnostics(result.diagnostics ?? [], candidate); void this.recipe?.refresh();
        throw new Error(result.error || "Source could not be compiled.");
      }
      packet = decodePacket(result.packet); metadata = result.metadata;
      derive(metadata);
      const shading ={ materials: metadata.materials, meshes: metadata.shading, gravity: metadata.gravity, domain: metadata.domain } as unknown as SceneShading;
      this.bindShadingAnchors(shading, metadata, candidate);
      // With the receivers' atlas layouts, GPU-baked maps follow the first look; without them the scene stays per pixel.
      const bake = baking && result.layouts ? { layouts: result.layouts, uncapped: candidate.profile === "ultra",
        fields: (requests: { mesh: string; names: string[]; planes: string[][] }[]) => this.sceneFields(requests) } : undefined;
      if (baking && !bake) element("viewport").dataset.sceneBakeFallback = String(metadata.layoutError ?? "the engine returned no receiver layouts");
      else delete element("viewport").dataset.sceneBakeFallback;
      const image = async (name: string) => candidate.assets[name] ?? libraryAsset(name);
      const decorate = this.editableWebGpu
        ? await this.scene.prepareEditableShading(packet, shading, values, image, () => revision === this.revision, undefined, bake, layerValues)
        : await this.scene.prepareShading(shading, values, image, bake, layerValues);
      const prepared = performance.now();
      if (revision !== this.revision) return false;
      this.bakeProject = candidate;
      if (!await this.scene.apply(packet, () => revision === this.revision, fit, decorate)) { this.bakeProject = previous; return false; }
      applied = performance.now();
      // (`readMs`: an opened project's file read and admitted, before this; `keyMs`: finding out that the scene must be
      // described again. The rest of the opening follows below.)
      opening = { revision, ...(opened && this.openStarted !== undefined ? { readMs: Math.round(entered - this.openStarted) } : {}), keyMs: Math.round(clock - entered), engineMs: Math.round(described - clock),
        prepareMs: Math.round(prepared - described), applyMs: Math.round(applied - prepared), ...(result.timings ? { engine: result.timings } : {}) };
      this.shownResolution = undefined;
      this.shaded = { key, metadata, packet };
    }
    const materials = (metadata.materials ?? {}) as Record<string, AuthoringMetadata>;
    if (opened) {
      this.project = candidate; this.base = undefined;
      this.module = candidate.entry;
      if (!candidate.materials?.some(material => material.id === this.activeMaterial)) this.activeMaterial = candidate.materials?.[0]?.id;
      const active = this.active();
      if (active) { this.project.entry = active.entry; this.project.parameters = active.parameters; this.module = active.entry; }
      this.showProject();
    }
    if (opened || this.packetLightingChanged(packet)) this.showLighting(packet.manifest);
    const activeId = candidate.materials?.find(material => material.id === this.activeMaterial)?.id ?? candidate.materials?.[0]?.id;
    const shown: AuthoringMetadata = { ...(activeId ? materials[activeId] : {}), materials, meshes: metadata.meshes };
    // A look the WebGPU renderer could not draw left this revision on WebGL's plain PBR (`RustScene.apply`), without its bake.
    const fellBack = this.editableWebGpu && element("viewport").dataset.backend !== "webgpu";
    element("viewport").dataset.preview = fellBack ? "plain" : baking && !element("viewport").dataset.sceneBakeFallback ? "gpu-bake" : "shader";
    this.accepted = copyProject(candidate);
    this.draftVisible = false;
    this.visible = packet; this.metadata = shown;
    this.sceneLit = candidate.lighting ? !opened && this.sceneLit : !!packet.manifest.lighting;
    this.showItems(metadata, candidate);
    this.diagnostics([]); this.parameters.show(shown.parameters ?? [], candidate.parameters);
    this.showInspection(shown); this.channels.show(packet); this.showMeshes(packet); void this.recipe?.refresh();
    element("scene-title").textContent = packet.manifest.name || candidate.entry;
    element("model-details").textContent = `${packet.manifest.meshes.filter(mesh => mesh.visible).length} meshes · ${packet.manifest.vertexCount.toLocaleString()} vertices · meters, Z up`;
    // `panelsMs`: the panels of the Studio brought up to date, after the scene is on screen.
    if (opening) element("viewport").dataset.sceneOpen = JSON.stringify({ ...opening, panelsMs: Math.round(performance.now() - applied) });
    element("viewport").dataset.inputRevision = String(revision);
    const gpuBaked = element("viewport").dataset.preview === "gpu-bake";
    const layered = Object.values(materials).some(material => (material as { layers?: unknown[] }).layers?.length);
    const preview = fellBack ? `plain PBR on WebGL (WebGPU: ${element("viewport").dataset.backendError ?? "unavailable"})`
      : gpuBaked ? "GPU-baked preview" : this.editableWebGpu ? "WebGPU shader preview" : "shader preview";
    const layerStatus = gpuBaked ? "weathering layers composed in the bake"
      : this.editableWebGpu ? "weathering layers composed per pixel" : "previewing the base material";
    this.guides(); this.ready(`Revision ${revision} ready · ${preview}${layered && !fellBack ? ` · ${layerStatus}` : ""}`);
    return true;
  }

  /**
   * Gives anchored material receivers the mesh's saved anchor, or the anchor of its item part.
   */
  private bindShadingAnchors(shading: SceneShading, metadata: AuthoringMetadata, candidate: StudioProject): void {
    if (!Object.values(shading.materials).some(material => material.mapping === "anchored")) return;
    const anchors = new Map<string, { origin: number[]; u: number[]; v: number[] }>();
    for (const item of Object.values((metadata.items ?? {}) as Record<string, ItemReport>)) {
      for (const part of item.parts) if (part.anchor) for (const mesh of part.meshes) anchors.set(mesh, part.anchor);
    }
    for (const [mesh, anchor] of Object.entries(candidate.anchors ?? {})) anchors.set(mesh, anchor);
    for (const [id, mesh] of Object.entries(shading.meshes)) if (anchors.has(id)) mesh.anchor = anchors.get(id);
  }

  /** What the occluder service's `shadow` plane reads of the lighting record: the direction of a sun that casts shadows. */
  private sunKey(record?: ReturnType<typeof projectLighting>): string {
    const lighting = this.project.lighting ?? (this.project.lightingProfile ? this.visible?.manifest.lighting : undefined);
    const sun = sunOf(record ?? projectLighting({ lighting }));
    return JSON.stringify(sun?.castsShadow ? sun.direction : null);
  }

  /**
   * CPU-baked fields for the scene's GPU bake: the parts of hybrid programs only the CPU evaluates (runoff, and what
   * reads the occluder service's planes), per mesh over its receiver's atlas, on the preview lane's worker. Null when a
   * newer edit superseded the request.
   *
   * Each field is kept by everything it is baked from, so a scene rebuilt for an edit to another material (or a value
   * set back) asks the CPU for nothing, and a moved sun asks only for the fields that read `shadow`. The worker bakes
   * the planes those fields read first and keeps them by content: it casts rays only for planes whose key is new.
   */
  private async sceneFields(requests: { mesh: string; names: string[]; planes: string[][] }[]): Promise<Map<string, { width: number; height: number; fields: Float32Array[]; keys?: string[] } | { error: string }> | null> {
    const baseline = this.bakeProject;
    if (!baseline) return null;
    // The lighting record is not part of a build: the planes are lit by the one in effect now.
    const project: StudioProject = { ...baseline };
    if (this.project.lighting) project.lighting = this.project.lighting; else delete project.lighting;
    // Parameters count whole: finer than that is the engine's to know.
    // The same project snapshot serves many fields. Keep one fixed-size dependency key per field rather
    // than escaping and copying all material source and item definitions into every cache entry.
    const scene = await imageIdentity(new TextEncoder().encode(JSON.stringify([project.modules, project.models, project.batches,
      project.mapping, project.mappings, project.anchors, project.domain, project.gravity, project.edges,
      project.resolution, project.texelDensity, project.texelDensities, project.profile, Object.entries(project.assets).map(([name, bytes]) => [name, this.assetId(bytes)])])));
    if (this.bakeProject !== baseline) return null;
    const sun = this.sunKey();
    const key = (mesh: string, name: string, planes: string[]): string => {
      const bound = this.meshBindings[mesh];
      const material = project.materials?.find(candidate => candidate.id === bound || candidate.meshes.includes(mesh));
      // (A layer's field, `stack.<k>/<name>`, reads the layer's values: the slot's layers are part of what names it.)
      return JSON.stringify([scene, mesh, name, material?.entry, material?.seed, material?.parameters, planes.length ? [planes, planes.includes("shadow") ? sun : null] : null,
        ...(name.startsWith("stack.") && material?.layers ? [material.layers] : [])]);
    };
    type Kept = { width: number; height: number; field: Float32Array; planes?: string };
    const kept = new Map<string, (Kept | undefined)[]>();
    // Meshes whose bake failed, with the engine's reason: the baker shows it for them.
    const failed = new Map<string, string>();
    const missing: { mesh: string; names: string[] }[] = [];
    let occlusion = false;
    for (const request of requests) {
      const fields = request.names.map((name, index) => {
        const at = key(request.mesh, name, request.planes[index] ?? []), field = this.sceneFieldCache.get(at);
        if (field) { this.sceneFieldCache.delete(at); this.sceneFieldCache.set(at, field); }
        return field;
      });
      kept.set(request.mesh, fields);
      const names = request.names.filter((_, index) => !fields[index]);
      if (!names.length) continue;
      missing.push({ mesh: request.mesh, names });
      occlusion ||= request.names.some((_, index) => !fields[index] && (request.planes[index]?.length ?? 0) > 0);
    }
    if (missing.length) {
      let result;
      const started = performance.now();
      try { result = await this.lane.bakeProjectFields(project, missing, this.revision, occlusion); }
      catch (error) { if (error instanceof DOMException && error.name === "AbortError") return null; throw error; }
      if (result.error || !result.projectFields) throw new Error(result.error ?? result.diagnostics?.[0]?.message ?? "the CPU field bake failed");
      // What the last request for CPU fields took (`data-scene-fields-bake`): the whole turn, and the worker's steps.
      element("viewport").dataset.sceneFieldsBake = JSON.stringify({ ms: Math.round(performance.now() - started), ...(result.timings ?? {}) });
      if (result.occlusion) this.noteOcclusion(result.occlusion, performance.now() - started);
      for (const baked of result.projectFields) {
        const request = requests.find(candidate => candidate.mesh === baked.mesh), asked = missing.find(candidate => candidate.mesh === baked.mesh);
        if ("error" in baked) failed.set(baked.mesh, baked.error);
        if (!("fields" in baked) || !request || !asked) continue;
        asked.names.forEach((name, index) => {
          const at = request.names.indexOf(name), planes = request.planes[at] ?? [];
          // The content of the planes the field was baked from, where it read any.
          const read = planes.length && baked.planes ? planes.map(plane => `${plane}=${baked.planes![plane] ?? ""}`).join(",") : undefined;
          const field: Kept = { width: baked.width, height: baked.height, field: baked.fields[index], ...(read === undefined ? {} : { planes: read }) };
          kept.get(request.mesh)![at] = field;
          this.sceneFieldCache.set(key(request.mesh, name, planes), field);
        });
      }
      // Least recently used first; a field is four floats per texel of its receiver's atlas.
      while (this.sceneFieldCache.size > 256) this.sceneFieldCache.delete(this.sceneFieldCache.keys().next().value!);
    }
    const found = new Map<string, { width: number; height: number; fields: Float32Array[]; keys?: string[] } | { error: string }>();
    for (const request of requests) {
      const error = failed.get(request.mesh);
      if (error !== undefined) { found.set(request.mesh, { error }); continue; }
      const fields = kept.get(request.mesh)!;
      // A mesh whose bake failed is left out: the scene's baker says so for that mesh.
      if (!fields.length || fields.some(field => !field || field.width !== fields[0]!.width || field.height !== fields[0]!.height)) continue;
      found.set(request.mesh, { width: fields[0]!.width, height: fields[0]!.height, fields: fields.map(field => field!.field),
        ...(fields.some(field => field!.planes !== undefined) ? { keys: fields.map(field => field!.planes ?? "") } : {}) });
    }
    return found;
  }
  private readonly sceneFieldCache = new Map<string, { width: number; height: number; field: Float32Array; planes?: string }>();

  /** States what the occluder service did for the scene's bakes (`data-occlusion`), for inspection and tests: the last request and the totals. */
  private noteOcclusion(report: OcclusionReport, ms: number): void {
    const count = (baked: boolean) => Object.fromEntries(OCCLUSION_PLANES.map(name => [name, report.planes.filter(plane => plane.name === name && plane.baked === baked).length]).filter(([, planes]) => planes));
    const rays = Object.fromEntries(OCCLUSION_PLANES.map(name => [name, report.planes.filter(plane => plane.name === name).reduce((sum, plane) => sum + plane.rays, 0)]).filter(([, cast]) => cast));
    this.occlusionRuns++;
    element("viewport").dataset.occlusion = JSON.stringify({ run: this.occlusionRuns, ms: report.ms, requestMs: Math.round(ms), baked: count(true), held: count(false), rays,
      texels: Object.fromEntries([...new Map(report.planes.map(plane => [plane.mesh, `${plane.width}x${plane.height}`]))]),
      meshes: [...new Set(report.planes.filter(plane => plane.baked).map(plane => plane.mesh))] });
  }
  private occlusionRuns = 0;

  /** Exports only a captured ready revision; a newer edit cancels delivery without changing the viewport. */
  private async exportGlb(): Promise<void> {
    if (this.status.dataset.state !== "ready" || !this.accepted || !this.environmentValid) return;
    const candidate = copyProject(this.accepted);
    // Lighting is not part of a build, so the accepted snapshot may predate the record now shown: the export carries the current one.
    if (this.project.lighting) candidate.lighting = structuredClone(this.project.lighting); else delete candidate.lighting;
    // And so may the style the record is drawn in.
    if (this.project.style) candidate.style = structuredClone(this.project.style); else delete candidate.style;
    const textures = element<HTMLInputElement>("export-ktx2").checked ? "ktx2" : "png";
    const revision = this.begin(textures === "ktx2" ? "Exporting GLB: baking…" : "Exporting GLB…");
    const started = performance.now();
    try {
      const result = await this.authoring.exportProject(candidate, revision, textures, progress => {
        if (revision !== this.revision) return;
        this.status.textContent = `Exporting GLB: encoding KTX2 textures ${progress.encoded} of ${progress.textures}…`;      });
      if (revision !== this.revision) return;
      if (result.error || !result.download || result.diagnostics?.length) {
        this.diagnostics(result.diagnostics ?? [], candidate);
        throw new Error(result.error || "Project could not be exported.");
      }
      // The export's planes: those the preview already baked are found by key in the page's store.
      if (result.occlusion) this.noteOcclusion(result.occlusion, performance.now() - started);
      download(`${this.kind}.glb`, result.download, "model/gltf-binary");
      this.ready(`GLB downloaded from the current project (${textures === "ktx2" ? "KTX2" : "PNG"} textures, ${(result.download.byteLength / 1048576).toFixed(1)} MB, ${((performance.now() - started) / 1000).toFixed(1)} s).`);
    } catch (error) { if (revision === this.revision) this.failure(error); }
  }

  /** Chooses the requested visible mesh or every mesh using its original material identity. */
  private targets(project: StudioProject, base?: ScenePacket): Set<string> {
    if (!base) return new Set();
    const visible = base.manifest.meshes.filter(mesh => mesh.visible);
    let chosen: SceneMesh | undefined;
    if (project.target.mesh !== undefined) {
      chosen = visible.find(mesh => mesh.id === project.target.mesh);
      if (!chosen) throw new Error(`Selected mesh ${project.target.mesh} is missing from the original model.`);
    } else if (project.target.binding !== undefined) {
      chosen = visible.find(mesh => mesh.material === project.target.binding);
      if (!chosen) throw new Error(`Selected material binding ${project.target.binding} is missing from the original model.`);
    } else chosen = visible[0];
    if (!chosen) throw new Error("The model contains no visible material receivers.");
    project.target.mesh = chosen.id; project.target.binding = chosen.material ?? undefined;
    return new Set(base.manifest.meshes.filter(mesh => mesh.visible && (project.target.scope === "binding" ? mesh.material === chosen.material : mesh.id === chosen.id)).map(mesh => mesh.id));
  }

  /** Keeps original GLB bytes in the project and lets Rust import or generate its model. */
  private async openGlb(file: File): Promise<void> {
    const revision = this.begin("Opening GLB…");
    if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} exceeds the ${megabytes(MAX_FILE_BYTES)} file limit.`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (revision !== this.revision) return;
    const candidate = copyProject(this.project); candidate.assets = mergeAssets(candidate.assets, { [file.name]: bytes });
    const entry = "imported.geometry.json";
    candidate.entry = entry; candidate.parameters = {};
    candidate.modules[entry] = itemSource("glb", file.name);
    delete candidate.models; delete candidate.materials; delete candidate.batches;
    candidate.schemaVersion = 1;
    await this.compile(candidate, revision, undefined, true, true);
  }

  /** When the project being opened was handed over, for `data-scene-open`. */
  private openStarted?: number;

  private async openProject(file: File): Promise<void> {
    const revision = this.begin("Opening project…");
    this.openStarted = performance.now();
    this.documentRevision++;
    if (file.size > MAX_PROJECT_FILE_BYTES) throw new Error(`${file.name} exceeds the ${megabytes(MAX_PROJECT_FILE_BYTES)} project file limit.`);
    const candidate = await openProject(file, this.kind);
    if (revision !== this.revision) return;
    if (this.kind === "material") {
      const mesh = candidate.kind === "material" && previewMesh(candidate);
      if (!mesh) throw new Error("Open this project in StudioSpec. MaterialSpec previews one preset mesh.");
      setPreviewMesh(candidate, mesh);
    }
    // The project's optional `lighting` record is admitted here, so an invalid one is refused before anything is replaced.
    projectLighting(candidate);
    if (revision !== this.revision) return;
    await this.compileOpenedInputs(candidate, revision, true);
  }

  /** Rebuilds an imported base from staged companions so preview, save and export see the same input snapshot. */
  private async compileOpenedInputs(candidate: StudioProject, revision: number, fit: boolean): Promise<void> {
    if (this.kind === "material") await loadPreviewMesh(candidate);
    if (revision !== this.revision) return;
    const base = this.kind === "material" && candidate.base.kind === "aml" ? await this.aml.load(candidate.base.source!, {}, revision) : undefined;
    // An opened project shows its quick draft first, like an edit does.
    if (revision === this.revision) await this.compileProgressive(candidate, revision, base, true, fit);
  }

  /** Stages source modules and texture companions; failed compilation leaves the accepted project untouched. */
  private async openModules(files: File[]): Promise<void> {
    const revision = this.begin("Opening source modules…");
    this.documentRevision++;
    const candidate = copyProject(this.project);
    if (files.length > MAX_COMPANIONS || files.reduce((sum, file) => sum + file.size, 0) > MAX_COMPANION_BYTES) throw new Error(`Source selection exceeds ${MAX_COMPANIONS} files or ${megabytes(MAX_COMPANION_BYTES)} in total.`);
    const folder = files[0].webkitRelativePath?.split("/")[0];
    for (const file of files) {
      if (revision !== this.revision) return;
      if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} exceeds the ${megabytes(MAX_FILE_BYTES)} file limit.`);
      const path = folder ? file.webkitRelativePath.slice(folder.length + 1) : file.name;
      if (/\.material\.ts$|\.geometry\.json$/i.test(path)) candidate.modules[path] = await file.text();
      else candidate.assets[path] = new Uint8Array(await file.arrayBuffer());
    }
    const item = files.find(file => file.name.endsWith(".geometry.json"));
    if (this.kind === "geometry" && item && !this.sceneMode(candidate)) candidate.entry = folder ? item.webkitRelativePath.slice(folder.length + 1) : item.name;
    if (revision === this.revision) await this.compileOpenedInputs(candidate, revision, false);
  }

  /** Reflects accepted project fields without normalizing or evaluating authored source. */
  private showProject(): void {
    const modules = element<HTMLSelectElement>("module"); modules.replaceChildren();
    for (const name of Object.keys(this.project.modules)) modules.add(new Option(name, name));
    this.showModule(Object.hasOwn(this.project.modules, this.module) ? this.module : this.project.entry);
    element<HTMLInputElement>("seed").value = String(this.project.seed);
    const resolution = element<HTMLSelectElement>("resolution");
    if (![...resolution.options].some(option => Number(option.value) === this.project.resolution)) resolution.add(new Option(String(this.project.resolution)));
    resolution.value = String(this.project.resolution);
    this.showEnvironment();
    this.showScene();
    if (this.kind === "material") {
      element<HTMLSelectElement>("mapping").value = this.project.mapping;
      element<HTMLSelectElement>("preview-mesh").value = previewMesh(this.project) ?? "swatch";
      for (const id of ["domain-u", "domain-v"]) element<HTMLInputElement>(id).disabled = this.project.base.kind !== "swatch";
      element<HTMLButtonElement>("swatch-edge").disabled = !previewTopEdge(this.project);
      element<HTMLInputElement>("domain-u").value = String(this.project.domain[0]);
      element<HTMLInputElement>("domain-v").value = String(this.project.domain[1]);
    } else {
      const materials = element<HTMLSelectElement>("material-source"); materials.replaceChildren();
      for (const name of Object.keys(this.project.modules).filter(name => /\.material\.ts$/.test(name))) materials.add(new Option(name, name));
    }
  }

  /** Displays accepted physical inputs without replacing an in-progress JSON draft during compilation. */
  private showEnvironment(): void {
    this.environmentValid = true;
    element<HTMLTextAreaElement>("environment").value = JSON.stringify({ edges: this.project.edges, gravity: this.project.gravity }, null, 2);
  }

  /** Switches editable module while retaining all other source modules in the project. */
  private showModule(name: string): void {
    this.sceneSource = undefined;
    const modules = element<HTMLSelectElement>("module");
    modules.querySelector("[data-scene-source]")?.remove();
    this.module = name; modules.value = name;
    this.code.value = this.project.modules[name] ?? "";
    element("source-location").textContent = `Entry: ${this.project.entry} · ${this.code.value.split("\n").length} lines`;
    const setEntry = element<HTMLButtonElement>("set-entry");
    const composed = this.sceneMode();
    setEntry.disabled = composed ? !this.active() || !/\.material\.ts$/.test(name)
      : this.kind === "geometry" ? !name.endsWith(".geometry.json") : !/\.material\.ts$/.test(name);
    setEntry.textContent = composed ? "Use for active material" : "Use as entry";
    if (this.kind === "geometry") {
      const place = element<HTMLButtonElement>("place-source-item");
      place.hidden = !composed || !name.endsWith(".geometry.json");
      place.disabled = (this.project.models?.length ?? 0) >= MAX_PROJECT_MODELS;
    }
    void this.recipe?.refresh();
  }

  /** Removes parameter overrides that the current source does not declare; true when any were removed. */
  private async dropStaleParameters(candidate: StudioProject, revision: number): Promise<boolean> {
    const project = this.project;
    const checked = await this.recipeTools.check({ entry: candidate.entry, modules: candidate.modules });
    if (!checked.success || revision !== this.revision || project !== this.project) return false;
    const declared = new Set(((checked.metadata as { parameters?: { name: string }[] }).parameters ?? []).map(parameter => parameter.name));
    const stale = Object.keys(this.project.parameters).filter(name => !declared.has(name));
    for (const name of stale) delete this.project.parameters[name];
    return stale.length > 0;
  }

  /** Applies recipe patches in place so selection and scroll stay put, then compiles like any other edit. */
  private applyPatches(patches: Patch[], source: string): void {
    for (const patch of [...patches].sort((a, b) => b.start - a.start)) this.code.setRangeText(patch.text, patch.start, patch.end, "preserve");
    if (this.code.value !== source) this.code.value = source;
    this.code.dispatchEvent(new Event("input"));
    void this.recipe?.refresh();
  }

  /** Inserts catalog examples at the caret. */
  private insert(text: string): void {
    this.code.focus();
    this.code.setRangeText(text, this.code.selectionStart, this.code.selectionEnd, "end");
    this.code.dispatchEvent(new Event("input"));
  }

  /** Keeps UI and ray-picked selection bound to stable mesh and original material identities. */
  private selection(mesh?: SceneMesh, instance?: number): void {
    if (this.kind === "geometry") {
      const model = mesh && this.modelForMesh(mesh.id);
      element("edit-picked-source").hidden = !model || model.kind === "glb";
      element("edit-picked-material").hidden = !mesh || !this.project.materials?.some(material => material.id === this.meshBindings[mesh.id]);
    }
    if (!mesh) return;
    // A picked instance of an instanced batch: the batch's record stands for the mesh, bound as its template is.
    const template = (mesh as SceneMesh & { template?: string }).template;
    if (instance !== undefined || template) {
      this.selected = mesh.id;
      const assigned = this.project.materials?.find(material => material.meshes.includes(template ?? mesh.id));
      element("selection").textContent = `${mesh.id}${instance === undefined ? "" : ` · instance ${instance}`} · ${assigned ? `material ${assigned.id}` : "Original material"}`;
      element("selection").title = `Instanced batch${template ? ` of ${template}` : ""}`;
      return;
    }
    this.selected = mesh.id;
    if (this.sceneMode()) {
      const slot = this.selectedItemSlot()?.slot;
      element("assign-mesh").textContent = slot ? "Assign to selected slot" : "Assign to selected mesh";
      element("unassign-mesh").textContent = slot ? "Unassign selected slot" : "Unassign selected mesh";
    }
    if (this.kind === "geometry") element<HTMLSelectElement>("mesh").value = mesh.id;
    element("selection").textContent = `${mesh.id} · ${this.bindingLabel(mesh)}`;
    const seams = this.metadata?.surfaceSeams?.[mesh.id]
      ?? Object.values(this.items).find(item => item.surfaceSeams?.[mesh.id])?.surfaceSeams?.[mesh.id];
    element("selection").title = [mesh.material ?? "Unassigned",
      ...(seams ?? []).map(seam => `${seam.id} · ${Number((seam.width * 1000).toFixed(2))} mm`)].join("\n");
    if (seams?.length) element("selection").textContent += ` · ${seams.length} ${seams.length === 1 ? "seam" : "seams"}`;
    if (this.kind === "geometry") element<HTMLSelectElement>("material-slot").value = this.metadata?.meshSlots?.[mesh.id] ?? mesh.material ?? "surface";
  }

  /** Shows authored binding/slot names while leaving content identities available for detailed inspection. */
  private bindingLabel(mesh: SceneMesh): string {
    if (this.sceneMode()) {
      const assigned = this.meshBindings[mesh.id] ?? this.project.materials?.find(material => material.meshes.includes(mesh.id))?.id;
      // A mesh of an item also says which of the item's slots it is.
      const slot = Object.values(this.items).map(item => item.meshSlots[mesh.id]).find(Boolean);
      return `${assigned ? `material ${assigned}` : "Original material"}${slot ? ` · slot ${slot}` : ""}`;
    }
    let label = this.metadata?.meshSlots?.[mesh.id] ?? mesh.material ?? "Unassigned";
    if (label.startsWith("studio/material/")) label = this.project.entry;
    if (label.startsWith("studio/import/material/")) label = "Imported material";
    return label;
  }

  /** Rebuilds selectors from accepted mesh records, preserving the current selected identity when possible. */
  private showMeshes(packet: ScenePacket): void {
    if (this.kind === "geometry") {
      const meshes = element<HTMLSelectElement>("mesh"); meshes.replaceChildren();
      for (const mesh of packet.manifest.meshes.filter(mesh => mesh.visible)) {
        const option = new Option(`${mesh.id} · ${this.bindingLabel(mesh)}`, mesh.id);
        option.title = mesh.material ?? "Unassigned"; meshes.add(option);
      }
    }
    const selected = packet.manifest.meshes.find(mesh => mesh.visible && mesh.id === (this.selected ?? this.project.target.mesh))
      ?? packet.manifest.meshes.find(mesh => mesh.visible);
    if (this.kind === "geometry") {
      const slots = element<HTMLSelectElement>("material-slot"); slots.replaceChildren();
      for (const name of new Set(packet.manifest.meshes.filter(mesh => mesh.visible).map(mesh => this.metadata?.meshSlots?.[mesh.id] ?? mesh.material ?? "surface"))) slots.add(new Option(name, name));
    }
    if (selected) this.scene.select(selected.id);
  }

  /** Exposes compiler-declared intermediate fields beside standard PBR channels. */
  private showInspection(metadata?: AuthoringMetadata): void {
    const select = element<HTMLSelectElement>("inspection");
    for (const option of [...select.options]) if (option.dataset.field) option.remove();
    if (metadata?.surfaceSeams && Object.keys(metadata.surfaceSeams).length
      || Object.values(this.items).some(item => item.surfaceSeams && Object.keys(item.surfaceSeams).length)) {
      const option = new Option("Surface seam coverage", "surface_seam_coverage");
      option.dataset.field = "true";
      select.add(option);
    }
    for (const field of metadata?.fields ?? []) {
      const option = new Option(`Field · ${field.name}`, field.name); option.dataset.field = "true"; select.add(option);
    }
    select.value = this.project.inspection;
    const live = (metadata?.live ?? []) as { id: string; requires: string[] }[];
    element("metadata").textContent = [metadata?.dependencies?.length ? `Modules: ${metadata.dependencies.join(", ")}` : "",
      ...live.map(operation => `Live: ${operation.id} · renderer supplies ${operation.requires.join(", ")}`),
      metadata?.collision ? `Collision: ${metadata.collision}` : "",
      ...(metadata?.attachments ?? []).map(point => `${point.name}: ${point.position.map(n => n.toFixed(3)).join(", ")} m`)].filter(Boolean).join("\n");
  }

  /** Strict TypeScript over every `.material.ts` module, on demand; the preview never waits for it. */
  private async checkTypes(): Promise<void> {
    const status = element("type-status");
    const modules = Object.fromEntries(Object.entries(this.project.modules).filter(([name]) => name.endsWith(".material.ts")));
    if (!Object.keys(modules).length) { status.textContent = "No .material.ts modules to type-check."; status.dataset.state = "idle"; return; }
    status.textContent = "Type-checking with strict TypeScript…"; status.dataset.state = "checking";
    const sources = { ...this.project.modules };
    const sdk = (await this.recipeTools.sdk()).files["index.d.ts"];
    const result = await this.typeChecker.check(sdk, modules);
    if (result.error) { status.textContent = `Type check failed: ${result.error}`; status.dataset.state = "error"; return; }
    const stale = Object.keys(modules).some(name => sources[name] !== this.project.modules[name]);
    this.diagnostics(result.findings, { ...this.project, modules: sources }, "type-diagnostics");
    status.dataset.state = result.findings.length ? "error" : "ready";
    status.textContent = (result.findings.length ? `Strict TypeScript: ${result.findings.length} problem${result.findings.length === 1 ? "" : "s"}.` : "Strict TypeScript: no problems.")
      + (stale ? " Sources changed since; check again." : "");
  }

  /** Source offsets from the compiler select the corresponding UTF-16 text range in its module. */
  private diagnostics(findings: AuthoringDiagnostic[], candidate = this.project, containerId = "diagnostics"): void {
    const container = element(containerId); container.replaceChildren();
    for (const finding of findings) {
      const button = document.createElement("button");
      const name = finding.sourceName ?? candidate.entry;
      const model = this.sceneMode(candidate) && candidate.models?.find(model => model.source !== undefined && modelSourceName(model) === name);
      const target = model ? { model: model.id } : undefined;
      const source = target ? this.sceneSourceText(target, candidate) : candidate.modules[name];
      const current = () => target ? this.sceneSourceText(target) : this.project.modules[name];
      button.textContent = `${name}:${finding.line}:${finding.column} ${finding.code?.startsWith("TS") ? finding.code + " " : ""}${finding.message}`;
      button.disabled = source === undefined || source !== current();
      if (button.disabled) button.title = "This finding is from a rejected input; the current source remains unchanged.";
      button.addEventListener("click", () => {
        if (source === undefined || source !== current()) return;
        if (target) this.editSceneSource(target);
        else { this.showModule(name); this.code.focus(); }
        this.selectSourceRange(finding, source);
      });
      container.append(button);
    }
  }

  private selectSourceRange({ offset, end }: Pick<SourceLocation, "offset" | "end">, source = this.code.value): void {
    const index = (i: number) => source.slice(0, i).replace(/\r\n?/g, "\n").length;
    this.code.setSelectionRange(index(offset), index(end ?? offset + 1));
  }

  /** Item overlays remain inspection-only and never become part of exported render or collision data. */
  private guides(): void {
    if (this.kind !== "geometry") return;
    const attachments = !mobileReview.matches && element<HTMLInputElement>("attachments").checked ? this.metadata?.attachments ?? [] : [];
    this.scene.showItemGuides(attachments, element<HTMLInputElement>("collision").checked);
  }

  /** Reports failure while retaining the complete last valid scene and editor inputs. */
  private failure(error: unknown): void {
    if (error instanceof DOMException && error.name === "AbortError") return;
    element<HTMLButtonElement>("export-glb").disabled = true;
    const revision = this.revision;
    // The revision is settled: a GPU preview of it arriving later must not replace the error or the restored preview.
    this.cpuRevision = revision;
    const message = String(error instanceof Error ? error.message : error);
    const report = (restorationError?: unknown) => {
      if (revision !== this.revision) return;
      this.status.dataset.state = "error";
      this.status.textContent = restorationError ? `${message} Preview restoration failed: ${String(restorationError)}`
        : `${message}${this.visible ? " Last valid preview retained." : ""}`;
    };
    if (!this.draftVisible || !this.visible) { report(); return; }
    this.status.textContent = "Restoring last valid preview…";
    void this.scene.apply(this.visible, () => revision === this.revision).then(applied => {
      if (!applied) return;
      this.draftVisible = false;
      this.shownResolution = this.accepted?.resolution;
      delete element("viewport").dataset.gpuPreview; this.previewLabel(false);
      this.guides(); report();
    }).catch(report);
  }

  /** Publishes readiness only after the matching viewport transaction completes. */
  private ready(message: string): void {
    this.status.dataset.state = "ready"; this.status.textContent = message;
    element<HTMLButtonElement>("export-glb").disabled = false;
  }

  /** Releases workers, staged inputs, URLs and renderer resources on page departure. */
  private readonly updateReviewOverlays = () => { this.overlays(); this.guides(); };

  private dispose(): void {
    mobileReview.removeEventListener("change", this.updateReviewOverlays);
    clearTimeout(this.timer);
    this.authoring.close();
    this.lane.close();
    this.recipeTools.dispose();
    this.typeChecker.dispose();
    this.aml.cancel();
    this.channels.clear();
    this.scene.dispose();
  }
}

const kind = document.body.dataset.studio === "geometry" ? "geometry" : "material";
const sceneWorkspace = kind === "geometry" && new URLSearchParams(location.search).get("workspace") === "scene";
if (sceneWorkspace) document.title = "StudioSpec";
mount(kind, sceneWorkspace);
new Studio(kind, sceneWorkspace);
