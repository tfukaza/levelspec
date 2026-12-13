import { runWorker } from "../browser/runtime/run-worker.ts";
import { assembleArchive } from "../browser/runtime/level-archive.ts";
import { saveLevelSource } from "./level-source-project.ts";
import { download } from "./studio/project.ts";
import * as THREE from "three";
import { defaultLighting, defaultStyle, projectLighting, styleOf } from "#render-engine";
import { renamedSelection } from "./rename-preview.ts";
import { MAX_COMPANION_BYTES, MAX_COMPANIONS, MAX_FILE_BYTES, megabytes } from "../browser/model/limits.ts";
import "./style.css";
import sample from "../crates/cli/assets/room-starter.aml?raw";
import { readAmlSelection, type AmlSelection } from "./open-aml.ts";
import { foliageCompiler, worldCompiler } from "./compiler-host.ts";
import type { SceneMesh, ScenePacket, SourceLocation } from "../browser/model/packet.ts";
import { SceneUpdateBaseError, SceneUpdates } from "../browser/model/updates.ts";
import { SettlingFindings } from "../browser/runtime/settling-findings.ts";
import { displayedPacket } from "../browser/runtime/displayed-packet.ts";
import { editorUsesWebGpu, RustScene } from "../browser/renderer/scene.ts";
import type { SceneShading } from "../browser/renderer/shade.ts";
import { libraryAsset } from "../browser/runtime/library.ts";
import { parseView, type SceneView } from "../browser/renderer/view.ts";
import type { ValidationReport } from "../browser/model/validation.ts";
import { connectAuthoringGraphics } from "./graphics-controls.ts";
import { installViewportProfiler } from "./viewport-profiler.ts";
import { installLodDebug } from "./lod-debug.ts";
import { lightingInspector } from "./lighting-inspector.ts";
import { LightingBuilds, readWorldProject } from "./lighting-builds.ts";
import { graphicsDeliveryAsset, readWorldProjectSettings, worldProjectSettingsAsset } from "../browser/model/world-project-settings.ts";
import { sequenceCompanions } from "../browser/model/camera-sequence.ts";
import { readStudioPostProcessing, resolveStudioPostProcessing, studioPostProcessingAsset } from "../browser/model/studio-post-processing.ts";
import { architectureAttribute, architectureTag } from "../browser/model/aml-root.ts";
import { postProcessingControls } from "./post-processing.ts";
import { foliageWindControls } from "./foliage-wind.ts";
import courtyardProjects from "../demos/industrial-courtyard/projects.json";
import { mountSitePlan } from "./site-plan.ts";
import { mountLevelPlan } from "./level-plan.ts";
import { mobileReview } from "./mobile-review.ts";
import { StudioPreview, type StudioPreviewMode } from "../browser/runtime/studio-preview.ts";
import { mountStudioPlay } from "./studio-play.ts";

const source = document.querySelector<HTMLTextAreaElement>("#aml")!;
const status = document.querySelector<HTMLOutputElement>("#status")!;
const diagnostics = document.querySelector<HTMLElement>("#diagnostics")!;
const title = document.querySelector<HTMLElement>("#title")!;
const selection = document.querySelector<HTMLElement>("#selection")!;
const editSelection = document.querySelector<HTMLButtonElement>("#edit-selection")!;
const viewport = document.querySelector<HTMLElement>("#viewport")!;
const packButton = document.querySelector<HTMLButtonElement>("#download-pack")!;
const projectButton = document.querySelector<HTMLButtonElement>("#download-project")!;
let archiveFormat: "sspack" | "ssproject" | undefined;
const exportButton = document.querySelector<HTMLButtonElement>("#download-glb")!;
const collisionGuide = document.querySelector<HTMLInputElement>("#collision-guide")!;
const validateButton = document.querySelector<HTMLButtonElement>("#validate")!;
const exportStatus = document.querySelector<HTMLOutputElement>("#export-status")!;
const parameters = new URLSearchParams(location.search);
const builderMode = parameters.get("builder") === "1";
if (!builderMode) {
  const projectFiles = document.querySelector<HTMLDetailsElement>(".world-files")!;
  const showProjectFiles = () => { projectFiles.open = !mobileReview.matches; };
  showProjectFiles();
  mobileReview.addEventListener("change", showProjectFiles);
  window.addEventListener("pagehide", () => mobileReview.removeEventListener("change", showProjectFiles), { once: true });
}
if (parameters.get("backend") === "native") {
  const projects = document.querySelector<HTMLAnchorElement>("#scene-projects")!;
  const destination = new URL(projects.href);
  destination.searchParams.set("backend", "native");
  projects.href = destination.toString();
}
let revision = 0;
const updates = new SceneUpdates();
const assets: Record<string, Uint8Array> = Object.create(null);
let assetImport = 0;
let reading: AbortController | undefined;
type OpenSelection = AmlSelection & { view?: SceneView; lightingSlot?: string };
let pendingOpen: (OpenSelection & { revision: number }) | undefined;
let openedLightingSlot: string | undefined;
const previewQueue = new StudioPreview();
let sampled: { revision: number; report: ValidationReport } | undefined;
let validatingRevision: number | undefined;
let exportingRevision: number | undefined;
let generatingRevision: number | undefined;
const generateButton = document.querySelector<HTMLButtonElement>("#generate-level")!;
generateButton.hidden = !builderMode;
const editableWebGpu = editorUsesWebGpu(parameters);
const nativeHost = import.meta.env.MODE === "native" || parameters.get("backend") === "native";
const lightingBuilds = new LightingBuilds(source, () => ({ source: source.value, assets }), nativeHost);
let displayedSource = "";
let displayedPacketRevision: number | undefined;
let resyncPacketRevision: number | undefined;
let acceptedTransforms = new Map<string, number[][]>();
/** The architecture record last shown; a chunked update keeps the very record while its section is unchanged. */
let acceptedArchitecture: unknown;
let acceptedLightingSlot: string | undefined;
/** Findings and the architecture context of a settling preview arrive in a settle update after its frame. */
const findings = new SettlingFindings();
let inspected: SceneMesh | undefined;
let renamedMesh: string | undefined;
let windOwners = new Set<string>();
function selectedSource(): SourceLocation | undefined {
  const location = inspected?.source;
  if (displayedSource === source.value && location && location.end !== undefined &&
      location.end > location.offset && location.end <= source.value.length && source.value[location.offset] === "<") {
    return location;
  }
}
const updateFoliageWind = foliageWindControls(editSelection.parentElement!, source,
  () => inspected && windOwners.has(inspected.objectId) ? selectedSource() : undefined);

function revealSource(location: SourceLocation): void {
  levelPlan?.showSource();
  source.focus({ preventScroll: true });
  source.setSelectionRange(location.offset, location.end ?? location.offset + 1);
  const lineHeight = parseFloat(getComputedStyle(source).lineHeight);
  source.scrollTop = Math.max(0, (location.line - 1) * lineHeight - source.clientHeight / 3);
  source.scrollLeft = 0;
}

function selectionLabel(name?: string): void {
  selection.textContent = inspected ? `${name ?? inspected.id} · source ${inspected.source.line}:${inspected.source.column}` : "Select a model to inspect it.";
  const location = selectedSource();
  editSelection.disabled = !location;
  levelPlan?.selectProperties(location);
  if (location) sitePlan?.picked(location);
  updateFoliageWind();
}
editSelection.addEventListener("click", () => {
  const location = selectedSource();
  if (location) revealSource(location);
});
const scene = new RustScene(viewport, mesh => {
  inspected = mesh;
  renamedMesh = undefined;
  selectionLabel();
}, false, foliageCompiler());
const graphicsAnchor = document.querySelector<HTMLElement>("#graphics-profile")!;
connectAuthoringGraphics(graphicsAnchor, scene, profile => {
  if (profile.diagnostics.instrumentation.gpuProbe) Object.assign(window, { __three: THREE });
  lightingBuilds.graphics({ ...profile.profile, platform: profile.platform });
});
installViewportProfiler(graphicsAnchor, viewport, scene.profileTarget);
installLodDebug(graphicsAnchor, viewport, mode => scene.setLodDebug(mode));
lightingInspector(graphicsAnchor, viewport);
const walkButton = document.querySelector<HTMLButtonElement>("#walk")!;
const studioPlay = mountStudioPlay(walkButton, scene);
const walkStart = document.createElement("select");
walkStart.className = "desktop-tools";
walkStart.setAttribute("aria-label", "Walk start");
walkStart.hidden = true;
walkButton.before(walkStart);
const walkMarkers = new Map<string, [number, number, number]>();
walkButton.addEventListener("click", () => {
  levelPlan?.orbit();
  const position = walkMarkers.get(walkStart.value);
  if (position && !scene.isInspecting) scene.walkFrom(position);
  else scene.toggleWalk();
});
viewport.addEventListener("footprintgeometryframe", event => {
  if ((event as CustomEvent<number>).detail === revision && status.dataset.state === "compiling")
    status.textContent = "Showing regenerated building · Updating surface details…";
});
viewport.addEventListener("walkstatus", event => { selection.textContent = (event as CustomEvent<string>).detail; });
const walkHelper = document.querySelector<HTMLSelectElement>("#walk-helper")!;
walkHelper.addEventListener("change", () => scene.setWalkHelper(walkHelper.value));
viewport.addEventListener("walkstop", () => { walkHelper.value = "off"; });
const draftLighting = { record: defaultLighting(), style: defaultStyle() };
draftLighting.record.environment.source = "none";
for (const light of draftLighting.record.lights) light.castsShadow = false;
let displayedLighting = { record: defaultLighting(), style: defaultStyle() };
let viewportLighting = displayedLighting;
let lightingRevision: number | undefined;

/** Keep the neutral Draft rig across edits so warmed programs stay usable on the next draw. */
function showLighting(lighting: typeof displayedLighting): void {
  if (lighting === viewportLighting) return;
  scene.setLighting(lighting.record, lighting.style);
  viewportLighting = lighting;
}

const compiler = worldCompiler(async result => {
  if (result.settle) { findings.arrive(result); return; }
  const stage = previewQueue.stage(result.revision);
  if (!stage) return;
  const sourceRevision = revision;
  const current = () => revision === sourceRevision;
  if (stage === "refinement" && scene.isInspecting) {
    await new Promise<void>(resolve => viewport.addEventListener("walkstop", () => resolve(), { once: true }));
    if (!current()) return;
  }
  const draft = stage === "draft";
  status.dataset.workers = String(result.workers ?? 1);
  try {
    if (result.error || !result.buffer) throw new Error(result.error ?? "Compiler returned no scene.");
    const transport = updates.decodePreview(result.buffer, result.packetLayout, false);
    if (transport.manifest.revision !== result.revision) throw new Error("Scene revision mismatch.");
    // A settling preview's findings and context are still the base's; its settle update follows.
    const settling = transport.chunks?.settling === true;
    if (settling) findings.applying(result.revision);
    // The compiler's packet revisions become the editor's, including the base that kept batches' rows name.
    const packet = displayedPacket(transport, sourceRevision,
      { packet: displayedPacketRevision, revision: Number(viewport.dataset.revision) });
    if (!packet.manifest.success) {
      showFindings({ success: false, diagnostics: packet.manifest.diagnostics }, !pendingOpen || pendingOpen.source === source.value);
      if (stage === "refinement") status.textContent = "Finished preview failed · Draft materials remain visible";
      else showError();
      return;
    }
    const selectedAfterRename = renamedMesh;
    const selectionRevision = scene.selectionRevision;
    if (stage !== "refinement") status.textContent = `Preparing preview · Rust compilation ${(result.compileMs ?? 0).toFixed(1)} ms…`;
    const shading: SceneShading = { materials: {}, meshes: {}, gravity: [0, 0, -1], domain: [1, 1] };
    const lighting = draft ? draftLighting : { record: projectLighting(packet.manifest), style: styleOf(packet.manifest) };
    lightingRevision = result.revision;
    if (draft) showLighting(lighting);
    const decorate = editableWebGpu
      ? await scene.prepareEditableShading(packet, shading, {}, libraryAsset, current)
      : undefined;
    if (!current()) return;
    if (!scene.applyRetained(packet) && !await scene.apply(packet, current, false, decorate)) return;
    if (!current()) return;
    updates.accept(transport);
    findings.displayed(result.revision, sourceRevision, settling);
    scene.setBackdrop("#d5d7ce");
    showLighting(lighting);
    displayedLighting = lighting;
    displayedPacketRevision = result.revision;
    if (levelPlan) {
      levelPlan.clearPendingGuide();
      scene.setBackdrop("#ededed");
    }
    if (collisionGuide.checked) scene.showItemGuides([], true);
    let lightingView: SceneView | null | undefined;
    const opening = pendingOpen?.revision === sourceRevision;
    if (opening && pendingOpen) {
      source.value = pendingOpen.source;
      levelPlan?.sync();
      if (pendingOpen.view) scene.showPerspective(pendingOpen.view);
      lightingView = pendingOpen.view ?? null;
      openedLightingSlot = pendingOpen.lightingSlot;
      for (const name of Object.keys(assets)) delete assets[name];
      Object.assign(assets, pendingOpen.assets);
      levelPlan?.setCompanionProps(assets);
      syncProjectLighting();
      syncProjectPostProcessing();
      for (const id of ["#assets", "#asset-folder"]) document.querySelector<HTMLInputElement>(id)!.value = "";
      pendingOpen = undefined;
    } else if (!assets[studioPostProcessingAsset]) syncProjectPostProcessing();
    displayedSource = source.value;
    sitePlan?.document(displayedSource, [...packet.manifest.meshes, ...(packet.manifest.batches ?? [])]);
    windOwners = new Set((packet.manifest.batches ?? [])
      .filter(batch => batch.foliageWind || batch.foliage)
      .map(batch => batch.objectId));
    if (selectedAfterRename && selectionRevision === scene.selectionRevision && packet.manifest.meshes.some(mesh => mesh.id === selectedAfterRename)) scene.select(selectedAfterRename);
    selectionLabel();
    title.textContent = packet.manifest.name;
    status.dataset.state = "ready";
    if (levelPlan) levelPlan.appearance.disabled = false;
    if (settling) {
      // The base's findings stay in view, unclickable, until this revision's arrive.
      showFindings({ success: true, diagnostics: packet.manifest.diagnostics, reviews: packet.manifest.reviews }, false);
    } else showSettled(packet, opening, lightingView);
    updateExports();
    validateButton.disabled = validatingRevision === revision;
    status.title = viewport.dataset.backend === "webgpu" ? "" : viewport.dataset.backendError ?? "";
    const refining = previewQueue.displayed(revision);
    studioPlay.accept(refining ? undefined : packet.manifest.gameObjects);
    status.dataset.previewStage = draft ? "draft" : "finished";
    status.dataset.compileMs = String(result.compileMs ?? 0);
    status.textContent = `Revision ${revision} ready${refining ? " · Draft materials · Refining in background" : draft ? " · Draft materials" : ""}${viewport.dataset.backend === "webgpu" ? "" : " · WebGL preview"} · ${packet.manifest.meshes.length} objects · ${result.workers ?? 1} workers · Rust compile and packet copy ${(result.compileMs ?? 0).toFixed(1)} ms${settling ? findingsPending : ""}`;
    if (generatingRevision === revision && stage !== "refinement") validateLevel();
    else if (validatingRevision === revision) status.textContent = "Checking collision and sampled navigation…";
    else if (sampled?.revision === revision) status.textContent = validationSummary(sampled.report);
  } catch (error) {
    if (!current()) return;
    if (error instanceof SceneUpdateBaseError && resyncPacketRevision !== result.revision) {
      resyncPacketRevision = result.revision;
      const opening = pendingOpen?.revision === revision ? pendingOpen : undefined;
      compiler.compile(opening?.source ?? source.value, result.revision, opening?.assets ?? assets, "scene", undefined, draft);
      return;
    }
    diagnostics.textContent = error instanceof Error ? error.message : String(error);
    if (stage === "refinement") status.textContent = "Finished preview failed · Draft materials remain visible";
    else showError();
  } finally {
    // A failed or superseded preparation leaves the visible revision's lighting in place.
    if (lightingRevision === result.revision) showLighting(displayedLighting);
    findings.applied(result.revision);
  }
});

const findingsPending = " · Findings pending";
findings.connect({
  decode: result => updates.decodePreview(result.buffer!, result.packetLayout, false),
  accept: transport => updates.accept(transport),
  settle: (transport, sourceRevision, shown) => {
    const packet = { ...transport, manifest: { ...transport.manifest, revision: sourceRevision } };
    scene.acceptSettled(packet);
    if (!shown) return;
    showSettled(packet, false, undefined);
    updateExports();
    if (status.textContent?.endsWith(findingsPending)) status.textContent = status.textContent.slice(0, -findingsPending.length);
  },
  current: sourceRevision => sourceRevision === revision && status.dataset.state === "ready",
  failed: (sourceRevision, message) => {
    if (sourceRevision !== revision || !status.textContent?.endsWith(findingsPending)) return;
    status.textContent = `${status.textContent.slice(0, -findingsPending.length)} · Findings failed: ${message}`;
  },
});

/** What waits for the architecture context and findings: walk start markers, the findings list, walking, and the
 * lighting build's move detection. A settling preview shows them when its settle update arrives. */
function showSettled(packet: ScenePacket, opening: boolean, lightingView: SceneView | null | undefined): void {
  const architecture = packet.manifest.architecture;
  const sameArchitecture = architecture !== undefined && architecture === acceptedArchitecture;
  if (!sameArchitecture) {
    const startMarker = walkStart.value;
    walkMarkers.clear();
    walkStart.replaceChildren(new Option("Pick a surface", ""));
    for (const marker of architecture?.metadata ?? []) {
      const { position, label } = marker.attributes;
      if (marker.kind === "marker" && Array.isArray(position) && position.length === 3 && position.every(Number.isFinite)) {
        walkMarkers.set(marker.id, position as [number, number, number]);
        walkStart.add(new Option(typeof label === "string" ? label : marker.id, marker.id));
      }
    }
    if (walkMarkers.has(startMarker)) walkStart.value = startMarker;
    walkStart.hidden = !walkMarkers.size;
  }
  if (sampled?.revision === revision) {
    scene.showNavigation(sampled.report);
    showFindings(sampled.report);
  } else showFindings({ success: true, diagnostics: packet.manifest.diagnostics, reviews: packet.manifest.reviews });
  walkButton.disabled = false;
  const slot = openedLightingSlot ?? `world/${packet.manifest.id}`;
  // Unchanged architecture has unchanged transforms.
  const transforms = sameArchitecture ? acceptedTransforms : new Map((architecture?.objects ?? []).map(({ id, matrix }) => [id, matrix]));
  acceptedArchitecture = architecture;
  const moved = !opening && !sameArchitecture && slot === acceptedLightingSlot && [...transforms].some(([id, matrix]) => {
    const previous = acceptedTransforms.get(id);
    return previous && matrix.some((axis, i) => axis.some((value, j) => value !== previous[i][j]));
  });
  acceptedTransforms = transforms;
  acceptedLightingSlot = slot;
  lightingBuilds.project(slot, lightingView, moved);
}

const validator = worldCompiler(result => {
  if (result.revision !== revision) return;
  validatingRevision = undefined;
  validateButton.disabled = false;
  const report = result.validation;
  if (!report) {
    status.textContent = result.error ?? "Validation returned no report.";
    return;
  }
  sampled = { revision, report };
  showFindings(report);
  scene.showNavigation(report);
  collisionGuide.checked = false;
  updateExports();
  status.textContent = validationSummary(report);
  const routes = report.routes?.map(route => {
    const maximum = route.maximumRoutes == null ? "" : `, declared maximum ${route.maximumRoutes}`;
    return `${route.id} ${route.verifiedRoutes}/${route.requestedRoutes} entrance routes${maximum}`;
  }).join(" · ") ?? "";
  const summary = routes ? "Sampled routes · " + routes : "No route requirements declared.";
  const navigation = report.navigationStatus ? " Navigation: " + report.navigationStatus + "." : "";
  document.querySelector("#details")!.textContent = summary + navigation;
});

/** Admit walking and export only for the current scene and a successful requested generation check. */
function updateExports(): void {
  const checked = sampled?.revision === revision ? sampled.report : undefined;
  const blocked = status.dataset.state !== "ready" || validatingRevision === revision ||
    (generatingRevision === revision && !checked) || checked?.success === false;
  // Walking reads the player from the architecture context.
  walkButton.disabled = (blocked || findings.pending(revision)) && !scene.isInspecting;
  projectButton.disabled = packButton.disabled = exportButton.disabled = blocked || exportingRevision === revision;
}

/** Keep the last check visible when the same revision receives its finished materials. */
function validationSummary(report: ValidationReport): string {
  return `Validation ${report.success ? "completed" : "found errors"} · ${report.diagnostics.length} findings`;
}
collisionGuide.addEventListener("change", () => scene.showItemGuides([], collisionGuide.checked));

/** Each finding opens its AML range and spatial inspection target. */
function showFindings(report: ValidationReport, currentSource = true): void {
  const findingRevision = revision;
  diagnostics.replaceChildren();
  sitePlan?.findings(currentSource ? report.diagnostics : []);
  if (report.error) diagnostics.append(report.error, "\n");
  for (const finding of report.diagnostics) {
    const button = document.createElement("button");
    button.textContent = `${finding.source.line}:${finding.source.column} ${finding.severity} ${finding.code} — ${finding.message}`;
    button.disabled = !currentSource;
    button.style.whiteSpace = "pre-wrap";
    button.style.textAlign = "left";
    button.addEventListener("click", () => {
      if (findingRevision !== revision) return;
      revealSource(finding.source);
      if (finding.spatial) scene.focusBounds(finding.spatial.bounds);
    });
    diagnostics.append(button, "\n");
  }
  for (const review of report.reviews ?? []) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = `${review.id} · ${review.state}`;
    const identity = document.createElement("pre");
    identity.textContent = `Fingerprint ${review.fingerprint}${review.suppression ? `\n${review.suppression.reason}${review.suppression.stale ? " · geometry changed" : ""}` : ""}`;
    details.append(summary, identity);
    diagnostics.append(details);
  }
}

let exportGeneration = 0;
let packing: AbortController | undefined;
/** Supersede both stages of an export when the authored revision changes. */
function cancelExport(): void {
  exportGeneration++;
  packing?.abort();
  exporter.cancelPending();
  exportingRevision = undefined;
  exportStatus.textContent = "";
}
const exporter = worldCompiler(async result => {
  const currentExport = exportGeneration;
  if (result.revision !== revision || status.dataset.state !== "ready") return;
  try {
    if (result.error || !result.buffer) throw Error(result.error ?? "No model returned.");
    let blob: Blob;
    let name: string;
    if (archiveFormat) {
      const format = archiveFormat;
      exporter.reset();
      packing = new AbortController();
      exportStatus.textContent = "Writing materials and game objects…";
      // Meshes, materials and model companions are already embedded by the compiler.
      const companions: Record<string, Uint8Array> = {};
      const sequence = readWorldProjectSettings(assets[worldProjectSettingsAsset]).cameraSequence;
      for (const key of [graphicsDeliveryAsset, studioPostProcessingAsset, worldProjectSettingsAsset,
        ...(sequence ? sequenceCompanions(sequence) : [])]) {
        if (assets[key]) companions[key] = assets[key];
      }
      if (!companions[studioPostProcessingAsset]) {
        const profile = resolveStudioPostProcessing(source.value);
        if (profile) companions[studioPostProcessingAsset] = new TextEncoder().encode(JSON.stringify(profile));
      }
      const pack = await assembleArchive({input: result.buffer, companions, format}, packing.signal);
      if (result.revision !== revision || currentExport !== exportGeneration) return;
      blob = pack.blob;
      name = pack.name;
    } else {
      blob = new Blob([result.buffer], {type:"model/gltf-binary"});
      name = "level.glb";
    }
    download(name, blob);
    exportStatus.textContent = name + " downloaded.";
  } catch (error) {
    if (result.revision === revision && currentExport === exportGeneration) exportStatus.textContent = "Export failed: " + String(error);
  } finally {
    if (currentExport === exportGeneration) {
      packing = undefined;
      exportingRevision = undefined;
      updateExports();
    }
  }
}, (exported, progress) => {
  if (exported === revision) exportStatus.textContent = `Encoding KTX2 textures ${progress.encoded} of ${progress.textures}…`;
});

/** Makes retained older geometry visibly stale without destroying it. */
function showError(): void {
  generatingRevision = undefined;
  walkButton.disabled = true;
  lightingBuilds.paused();
  levelPlan?.clearPendingGuide();
  selectionLabel();
  renamedMesh = undefined;
  pendingOpen = undefined;
  cancelExport();
  projectButton.disabled = packButton.disabled = exportButton.disabled = true;
  validateButton.disabled = true;
  status.dataset.state = "error";
  if (levelPlan) levelPlan.appearance.disabled = false;
  status.textContent = viewport.dataset.revision ? `Edit failed. Showing last valid revision ${viewport.dataset.revision}.` : "Edit failed. No valid scene yet.";
}

/** Coalesces typing while terminating obsolete Wasm work immediately. */
function edit(previewPlacement = false, appearanceOnly = false, generate = false): void {
  generatingRevision = generate ? revision + 1 : undefined;
  walkButton.disabled = true;
  studioPlay.accept();
  pendingOpen = undefined;
  reading?.abort();
  assetImport++;
  revision++;
  sitePlan?.document(source.value);
  syncProjectLighting();
  const name = previewPlacement ? renamedSelection(displayedSource, source.value, inspected) : undefined;
  selectionLabel(name);
  renamedMesh = name;
  if (appearanceOnly) lightingBuilds.paused();
  else lightingBuilds.changed(false);
  previewQueue.cancel();
  compiler.cancelPending();
  validator.cancelPending();
  cancelExport();
  projectButton.disabled = packButton.disabled = exportButton.disabled = true;
  validateButton.disabled = true;
  exportStatus.textContent = "";
  status.dataset.state = "compiling";
  const preview = name ? "name" : undefined;
  status.textContent = preview ? `Previewing ${preview} · Compiling revision ${revision}…` : `Compiling revision ${revision}…${viewport.dataset.revision ? " Previous scene remains visible." : ""}`;
  const nextRevision = revision;
  const nextSource = source.value;
  if (generate) status.textContent = "Generating level geometry…";
  previewQueue.request(nextRevision, previewMode(), (draft, packetRevision) => {
    compiler.compile(nextSource, packetRevision, assets, "scene", displayedPacketRevision, draft);
  });
}

source.value = sample;
const levelPlan = builderMode ? mountLevelPlan(source, viewport, scene) : undefined;
const sitePlan = levelPlan && mountSitePlan(source, scene, levelPlan.replaceSource, revealSource, levelPlan.editBuilding);
if (sitePlan) {
  generateButton.after(sitePlan.details);
  generateButton.addEventListener("click", () => {
    if (status.dataset.state === "ready" && Number(viewport.dataset.revision) === revision) {
      generatingRevision = revision;
      if (validatingRevision !== revision) validateLevel();
    } else {
      edit(false, false, true);
    }
  });
}
const worldPreview = document.querySelector<HTMLSelectElement>("#studio-preview-materials")!;
worldPreview.parentElement!.hidden = !!levelPlan;
const previewMaterials = levelPlan?.appearance ?? worldPreview;
function previewMode(): StudioPreviewMode {
  const value = previewMaterials.value;
  return value === "automatic" || value === "draft" ? value : "finished";
}
previewMaterials.addEventListener("change", () => {
  if (pendingOpen) return;
  edit(false, true);
});

/** Publishes a source and companions only after their scene compiles and displays. */
async function openAml(read: (isCurrent: () => boolean, signal: AbortSignal) => OpenSelection | Promise<OpenSelection>): Promise<void> {
  studioPlay.accept();
  lightingBuilds.paused();
  reading?.abort();
  const generation = ++assetImport;
  const startingRevision = ++revision;
  sitePlan?.cancel();
  generatingRevision = undefined;
  walkButton.disabled = true;
  if (renamedMesh) selectionLabel();
  renamedMesh = undefined;
  pendingOpen = undefined;
  previewQueue.cancel();
  compiler.cancelPending();
  validator.cancelPending();
  cancelExport();
  projectButton.disabled = packButton.disabled = exportButton.disabled = true;
  validateButton.disabled = true;
  status.dataset.state = "compiling";
  status.textContent = "Opening scene… Previous scene remains visible.";
  const isCurrent = () => generation === assetImport && startingRevision === revision;
  try {
    reading = new AbortController();
    const selection = await read(isCurrent, reading.signal);
    if (!isCurrent()) return;
    const { views } = readWorldProjectSettings(selection.assets[worldProjectSettingsAsset]);
    readStudioPostProcessing(selection.assets[studioPostProcessingAsset]);
    const saved = views?.find(view => view.projection !== "orthographic");
    const view = saved && parseView(new URLSearchParams({
      camera: saved.position.join(","), target: saved.target.join(","),
      ...(saved.fov === undefined ? {} : { fov: String(saved.fov) }),
    }));
    // Textareas normalize Windows line endings. Compile the identical text so diagnostics and placement ranges line up.
    pendingOpen = { ...selection, view, source: selection.source.replace(/\r\n?/g, "\n"), revision };
    if (levelPlan) levelPlan.appearance.disabled = true;
    const nextSource = pendingOpen.source;
    previewQueue.request(startingRevision, previewMode(), (draft, packetRevision) => {
      compiler.compile(nextSource, packetRevision, selection.assets, "scene", displayedPacketRevision, draft);
    });
  } catch (error) {
    if (isCurrent()) { diagnostics.textContent = String(error); showError(); }
  }
}
for (const id of ["#open-aml", "#open-folder"]) {
  const input = document.querySelector<HTMLInputElement>(id)!;
  input.addEventListener("change", async () => {
    const files = Array.from(input.files ?? []);
    if (files.length) await openAml(isCurrent => readAmlSelection(files, isCurrent));
    input.value = "";
  });
}
const courtyard = document.querySelector<HTMLSelectElement>("#industrial-courtyard")!;
const profileChoice = document.querySelector<HTMLSelectElement>("#project-lighting-profile")!;
const profileControl = profileChoice.closest("div")!;
const showPostProcessing = postProcessingControls(profileControl, profile => {
  cancelExport();
  updateExports();
  assets[studioPostProcessingAsset] = new TextEncoder().encode(JSON.stringify(profile, null, 2) + "\n");
  scene.setPostProcessing(profile);
  lightingBuilds.presentationChanged();
});
function syncProjectPostProcessing() {
  scene.setProjectLodPolicy(readWorldProjectSettings(assets[worldProjectSettingsAsset]).lodPolicy);
  const profile = resolveStudioPostProcessing(source.value, assets[studioPostProcessingAsset]);
  showPostProcessing(profile);
  scene.setPostProcessing(profile);
}
const quoteXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")
  .replaceAll("'", "&apos;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function syncProjectLighting(): void {
  const tag = source.value.match(architectureTag)?.[2];
  const { lightingProfiles: named } = readWorldProjectSettings(assets[worldProjectSettingsAsset]);
  const lightingProfiles = named ?? Object.keys(assets).filter(path => /\.lighting\.ts$/i.test(path)).sort()
    .map(entry => ({ label: entry, entry }));
  if (!tag || !lightingProfiles.length) {
    profileControl.hidden = true;
    return;
  }
  profileControl.hidden = false;
  const attribute = architectureAttribute(tag, "lighting-profile");
  const current = attribute?.[2] ?? attribute?.[3];
  const options = [new Option("Default", "", false, !current), ...lightingProfiles.map(({ label, entry }) =>
    new Option(label, entry, false, quoteXml(entry) === current))];
  if (!options.some(option => option.selected)) {
    const custom = new Option("Custom", "", false, true);
    custom.disabled = true;
    options.unshift(custom);
  }
  profileChoice.replaceChildren(...options);
}

profileChoice.addEventListener("change", () => {
  const profile = quoteXml(profileChoice.value);
  const next = source.value.replace(architectureTag, (_, preamble: string, tag: string) => {
    const attribute = architectureAttribute(tag, "lighting-profile");
    if (!attribute) return profile ? preamble + tag.replace(/\s*\/?>$/, close => ` lighting-profile="${profile}"` + close)
      : preamble + tag;
    const [assignment, , doubleQuoted, singleQuoted] = attribute;
    const valueStart = assignment.length - (doubleQuoted ?? singleQuoted).length - 1;
    const replacement = profile ? assignment.slice(0, valueStart) + profile + assignment.slice(-1) : "";
    return preamble + tag.slice(0, attribute.index) + replacement + tag.slice(attribute.index! + assignment.length);
  });
  if (next === source.value || levelPlan?.replaceSource(next)) return;
  source.value = next;
  edit();
});

function openProject(directory: URL, lightingSlot: string, starter?: URL) {
  return openAml(async current => {
    const draft = await readWorldProject(directory, current, starter);
    if (draft.composition && current()) {
      location.replace(`./native.html?studioProject=${encodeURIComponent(lightingSlot)}`);
      throw new DOMException("Opening the composed project.", "AbortError");
    }
    return { ...draft, lightingSlot };
  });
}

function openCourtyard() {
  if (courtyard.value === "stoa") {
    return openAml((_current, signal) => runWorker<AmlSelection>(
      new Worker(new URL("./demos/stoa-worker.ts", import.meta.url), {type: "module"}), {}, signal));
  }
  const slot = `industrial-courtyard/${courtyard.value}`;
  const starter = new URL(`demos/industrial-courtyard/projects/${courtyard.value}/`, location.href);
  return nativeHost ? openProject(new URL(`/lighting-builds/${slot}/`, location.href), slot, starter)
    : openProject(starter, slot);
}
const courtyardStyles = document.createElement("optgroup");
courtyardStyles.label = "Industrial Courtyard";
courtyardStyles.append(...courtyardProjects.map(({ id, label }) => new Option(label, id)));
courtyard.replaceChildren(courtyardStyles, new Option("Klali Stoa · Modern Industrial", "stoa"));
document.querySelector("#open-industrial-courtyard")!.addEventListener("click", () => void openCourtyard());
/** Reads a complete asset selection before publishing it; newer selections supersede older reads. */
async function importAssets(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  reading?.abort();
  const generation = ++assetImport;
  const startingRevision = revision;
  try {
    const files = Array.from(input.files ?? []);
    const sizes = new Map(Object.entries(assets).map(([name, bytes]) => [name, bytes.length]));
    const names = new Set<string>();
    for (const file of files) {
      if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} exceeds the ${megabytes(MAX_FILE_BYTES)} file limit.`);
      const name = file.webkitRelativePath || file.name;
      if (names.has(name)) throw new Error(`Duplicate asset path: ${name}. Select their parent folder to preserve distinct paths.`);
      names.add(name);
      sizes.set(name, file.size);
    }
    if (sizes.size > MAX_COMPANIONS || [...sizes.values()].reduce((sum, size) => sum + size, 0) > MAX_COMPANION_BYTES) throw new Error(`Assets exceed ${MAX_COMPANIONS} files or ${megabytes(MAX_COMPANION_BYTES)} in total.`);
    const staged: Record<string, Uint8Array> = Object.create(null);
    for (const file of files) {
      if (generation !== assetImport) return;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (generation !== assetImport) return;
      staged[file.webkitRelativePath || file.name] = bytes;
    }
    if (generation !== assetImport || startingRevision !== revision) return;
    readWorldProjectSettings(staged[worldProjectSettingsAsset]);
    readStudioPostProcessing(staged[studioPostProcessingAsset]);
    Object.assign(assets, staged);
    levelPlan?.setCompanionProps(assets);
    syncProjectPostProcessing();
    if (Object.keys(staged).some(name => name !== studioPostProcessingAsset)) edit();
    else {
      cancelExport();
      updateExports();
      lightingBuilds.presentationChanged();
    }
  } catch (error) {
    if (generation === assetImport && startingRevision === revision) { diagnostics.textContent = String(error); showError(); }
  }
}
for (const id of ["#assets", "#asset-folder"]) document.querySelector<HTMLInputElement>(id)!.addEventListener("change", importAssets);
document.querySelector("#clear-assets")!.addEventListener("click", () => {
  reading?.abort();
  assetImport++;
  for (const key of Object.keys(assets)) delete assets[key];
  levelPlan?.setCompanionProps(assets);
  syncProjectPostProcessing();
  for (const id of ["#assets", "#asset-folder"]) document.querySelector<HTMLInputElement>(id)!.value = "";
  compiler.reset();
  exporter.reset();
  edit();
});
source.addEventListener("input", () => edit(true));
document.querySelector("#restart")!.addEventListener("click", () => { compiler.reset(); edit(); });
document.querySelector("#download")!.addEventListener("click", () => {
  download("level.aml", source.value, "application/xml");
});
document.querySelector("#save-level-source")!.addEventListener("click", () => {
  try {
    const documentId = new DOMParser().parseFromString(source.value, "application/xml").documentElement.id;
    const filename = (documentId.replace(/[^\w.-]+/g, "-") || "level") + ".level.zip";
    download(filename, saveLevelSource({ source: source.value, assets }));
    exportStatus.textContent = filename + " downloaded.";
  } catch (error) {
    exportStatus.textContent = "Could not save level sources: " + String(error);
  }
});
function downloadArchive(format: "sspack" | "ssproject") {
  if (status.dataset.state !== "ready") return;
  archiveFormat = format;
  exportGeneration++;
  projectButton.disabled = packButton.disabled = exportButton.disabled = true;
  exportingRevision = revision;
  exportStatus.textContent = "Preparing editable assets…";
  exporter.compile(source.value, revision, assets, "asset-pack");
}
packButton.addEventListener("click", () => downloadArchive("sspack"));
projectButton.addEventListener("click", () => downloadArchive("ssproject"));
exportButton.addEventListener("click", () => {
  archiveFormat = undefined;
  exportGeneration++;
  if (status.dataset.state !== "ready") return;
  projectButton.disabled = packButton.disabled = exportButton.disabled = true;
  exportingRevision = revision;
  exportStatus.textContent = "Preparing GLB…";
  exporter.compile(source.value, revision, assets, document.querySelector<HTMLInputElement>("#export-ktx2")!.checked ? "glb" : "glb-png");
});
/** Check the current generation against its authored route requirements. */
function validateLevel(): void {
  validateButton.disabled = true;
  validatingRevision = revision;
  updateExports();
  status.textContent = "Checking collision and sampled navigation…";
  validator.compile(source.value, revision, assets, "validate");
}
validateButton.addEventListener("click", validateLevel);
window.addEventListener("pagehide", () => { reading?.abort(); studioPlay.stop(); previewQueue.cancel(); compiler.dispose(); validator.dispose(); cancelExport(); exporter.dispose(); levelPlan?.dispose(); sitePlan?.dispose(); scene.dispose(); }, { once: true });
// A bfcache restore must recreate disposed worker and renderer owners.
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
if (parameters.get("prefabs") === "1") {
  void import("./prefab-studio.ts").then(({ mountPrefabStudio }) => mountPrefabStudio(status, openAml));
} else if (parameters.get("treespec") === "1") {
  void import("./tree-studio.ts").then(({ mountTreeStudio }) => mountTreeStudio(status, openAml));
} else void lightingBuilds.mountedProject.then(project => {
  if (revision !== 0) return;
  if (levelPlan) return edit();
  if (project) return openProject(new URL("/lighting-builds/project/", location.href), "project");
  if (parameters.get("starter") !== "room") return openCourtyard();
  edit();
});
