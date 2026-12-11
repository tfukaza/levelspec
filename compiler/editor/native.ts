import { NativeSession } from "../browser/runtime/native-session.ts";
import { decodePacket } from "../browser/model/packet.ts";
import { FOLIAGE_STARTERS } from "../generated/contracts/index.ts";
import { projectLighting, styleOf } from "#render-engine";
import { editablePacketFallback, RustScene } from "../browser/renderer/scene.ts";
import type { SceneShading } from "../browser/renderer/shade.ts";
import { libraryAsset } from "../browser/runtime/library.ts";
import { readWorldProjectSettings, worldProjectSettingsAsset } from "../browser/model/world-project-settings.ts";
import { connectAuthoringGraphics } from "./graphics-controls.ts";
import { installViewportProfiler } from "./viewport-profiler.ts";
import { installLodDebug } from "./lod-debug.ts";
import { lightingInspector } from "./lighting-inspector.ts";
import { planTreeGrowth } from "../plugins/treespec/growth.ts";
import { foliageCompiler } from "./native-host.ts";
import { composedLightingSlot, LightingBuilds, readWorldProject, type LightingDraft } from "./lighting-builds.ts";
import { isLightingSlot } from "./project-lighting.ts";
import { authoringArchive, openWorldDraft } from "./studio/project.ts";
import { readPostProcessingQuery } from "#render-engine/profiles";
import { installChoreography } from "./native-choreography.ts";
import { nativeLoading as loading } from "./published-loading.ts";

const element = <T extends HTMLElement>(id: string) => document.querySelector<T>("#" + id)!;
const status = element<HTMLOutputElement>("status");
const diagnostics = element("diagnostics");
const viewport = element("viewport");
const scene = new RustScene(viewport, mesh => {
  element("selection").textContent = mesh ? `${mesh.id} · ${mesh.source.line}:${mesh.source.column}` : "";
}, false, foliageCompiler());
const reviewQuery = new URLSearchParams(location.search);
const reviewPresentation = readPostProcessingQuery(reviewQuery);
const builds = new LightingBuilds(status, () => draft!, true, () => scene.cameraView);
connectAuthoringGraphics(status, scene, profile => builds.graphics({ ...profile.profile, platform: profile.platform }));
installViewportProfiler(status, viewport, scene.profileTarget);
installLodDebug(status, viewport, mode => scene.setLodDebug(mode));
lightingInspector(status, viewport);
const exporter = element<HTMLButtonElement>("export");
const collisionExport = element<HTMLButtonElement>("export-collision");
const collisionGuide = element<HTMLInputElement>("collision-guide");
collisionGuide.onchange = () => scene.showItemGuides([], collisionGuide.checked);
function allowExports(enabled: boolean) {
  exporter.disabled = collisionExport.disabled = !enabled;
}
const walk = element<HTMLButtonElement>("walk");
const native = new NativeSession();
let revision = 0;
let project: File | undefined;
let draft: LightingDraft | undefined;
let pending: AbortController | undefined;
let releaseChoreography: (() => void) | undefined;

async function checked(response: Response) {
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw Error(body.diagnostics?.map((d: { sourceName: string; line: number; column: number; message: string }) => [d.sourceName && (d.sourceName + ":" + d.line + ":" + d.column), d.message].filter(Boolean).join(" · ")).join("\n")
      || body.error || `Request failed (${response.status}).`);
  }
  return response;
}
async function build(action: string, file: File, id: number) {
  const kind = foliageKind(file) ?? "project";
  const body = kind === "tree" && file.size <= 1024 * 1024 ? planTreeGrowth(await file.text()) : file;
  if (id !== revision) throw new DOMException("Build superseded.", "AbortError");
  const response = await native.request(action, body, kind);
  return (await checked(response)).arrayBuffer();
}
function foliageKind(file: File) {
  if (/\.tree\.json$/i.test(file.name)) return "tree";
  if (/\.grass\.json$/i.test(file.name)) return "grass";
}
async function open(file?: File, url?: URL, saved?: { slot: string; draft: LightingDraft }) {
  const id = ++revision;
  pending?.abort(); native.cancel();
  const controller = pending = new AbortController();
  const isProject = !!file && /\.(json|zip)$/i.test(file.name);
  const cover = !!(url || saved);
  allowExports(false);
  builds.paused();
  loading.start("resources", url ? "Downloading scene assets…" : isProject ? "Building native scene…" : "Loading scene…", cover);
  diagnostics.textContent = "";
  try {
    const data = url ? await (await checked(await fetch(url, { signal: controller.signal }))).arrayBuffer()
      : isProject ? await build("scene", file!, id) : await file!.arrayBuffer();
    if (id !== revision) return;
    if (cover) {
      loading.start("first-frame", "Preparing the first view…");
      // Paint the new status before decoding and preparing a potentially large packet.
      await new Promise(resolve => setTimeout(resolve, 0));
      if (id !== revision) return;
    }
    const packet = decodePacket(data);
    if (!packet.manifest.success) throw Error("The packet contains an unsuccessful build.");
    const composition = saved?.draft ?? (isProject && file && !foliageKind(file) ? await openWorldDraft(file, true) : undefined);
    const lightingSlot = composition ? saved?.slot ?? await composedLightingSlot(packet.manifest.id) : "";
    if (id !== revision) return;
    const lighting = projectLighting(packet.manifest);
    const current = () => id === revision;
    const shading: SceneShading = { materials: {}, meshes: {}, gravity: [0, 0, -1], domain: [1, 1] };
    const webgpu = reviewQuery.get("renderer") === "webgpu";
    const fallback = webgpu && editablePacketFallback(packet, shading);
    const decorate = webgpu && !fallback ? await scene.prepareEditableShading(packet, shading, {},
      async name => composition?.assets[name] ?? await libraryAsset(name), current) : undefined;
    if (!await scene.apply(packet, current, true, decorate) || !current()) return;
    if (fallback) diagnostics.textContent = fallback;
    if (collisionGuide.checked) scene.showItemGuides([], true);
    scene.setLighting(lighting, styleOf(packet.manifest));
    if (reviewPresentation) scene.setPostProcessing(reviewPresentation);
    project = isProject ? file : undefined;
    draft = composition;
    const settings = readWorldProjectSettings(draft?.assets[worldProjectSettingsAsset]);
    scene.setProjectLodPolicy(settings.lodPolicy);
    releaseChoreography?.();
    releaseChoreography = installChoreography(status, () => {
      const target = scene.profileTarget();
      return target && { ...target, up: "z" };
    }, settings.cameraSequence, async () => draft?.assets ?? {}, reviewQuery.has("choreography-probe"));
    if (draft) builds.changed(false);
    builds.project(lightingSlot);
    element("title").textContent = packet.manifest.name;
    walk.disabled = false;
    const meshes = packet.manifest.meshes.length;
    const batches = packet.manifest.batches?.length ?? 0;
    const counts = meshes || !batches ? [`${meshes} meshes`] : [];
    if (batches) counts.push(`${batches} batches`);
    loading.finish(["Ready", ...counts].join(" · "));
  } catch (error) {
    if (id !== revision) return;
    loading.fail(error, cover);
    diagnostics.textContent = String(error);
  } finally {
    if (id === revision) allowExports(!!project);
  }
}
element<HTMLInputElement>("file").onchange = event => {
  const input = event.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (file) void open(file);
};
if (FOLIAGE_STARTERS.length) {
  const select = document.createElement("select");
  select.setAttribute("aria-label", "Foliage starter");
  select.add(new Option("Open shipped foliage", ""));
  for (const [kind, label] of [["tree", "Trees and shrubs"], ["grass", "Grass patches"]] as const) {
    const group = document.createElement("optgroup");
    group.label = label;
    for (const starter of FOLIAGE_STARTERS) {
      if (starter.kind === kind) group.append(new Option(starter.label, starter.key));
    }
    if (group.children.length) select.append(group);
  }
  select.onchange = () => {
    const starter = FOLIAGE_STARTERS.find(starter => starter.key === select.value);
    select.value = "";
    if (starter) void open(new File([starter.source], starter.key.slice(starter.key.lastIndexOf("/") + 1)));
  };
  status.before(select);
}
walk.onclick = () => scene.toggleWalk();
async function exportModel(action: "glb" | "collision") {
  if (!project) return;
  const id = ++revision;
  allowExports(false);
  status.textContent = "Exporting…";
  try {
    const bytes = await build(action, project, id);
    if (id !== revision) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([bytes], { type: "model/gltf-binary" }));
    link.download = project.name.replace(/\.(json|zip)$/i, action === "collision" ? ".collision.glb" : ".glb");
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    status.textContent = "Export ready.";
  } catch (error) {
    if (id === revision) { diagnostics.textContent = String(error); status.textContent = "Export failed."; }
  } finally { if (id === revision) allowExports(!!project); }
}
exporter.onclick = () => void exportModel("glb");
collisionExport.onclick = () => void exportModel("collision");
window.addEventListener("pagehide", () => {
  revision++; pending?.abort(); releaseChoreography?.(); scene.dispose();
  native.close();
}, { once: true });
const source = reviewQuery.get("scene");
const slot = reviewQuery.get("studioProject");
if (slot && isLightingSlot(slot)) {
  loading.start("project", "Loading project assets…");
  void readWorldProject(new URL(`/lighting-builds/${slot}/`, location.href), () => revision === 0).then(saved => {
    if (revision !== 0) return;
    if (!saved.composition) throw Error("This project does not contain a Studio composition.");
    const document = JSON.parse(saved.composition);
    document.modules[document.entry] = saved.source;
    const packet = source && new URL(source, location.href);
    if (packet && (packet.origin !== location.origin || !packet.pathname.startsWith("/artifacts/")))
      throw Error("A staged draft packet must come from the local Studio artifacts directory.");
    return open(new File([authoringArchive({ ...document, assets: saved.assets })], "world.studio.zip"), packet || undefined, { slot, draft: saved });
  }).catch(error => {
    if (revision === 0) { loading.fail(error); diagnostics.textContent = String(error); }
  });
} else if (source) {
  const url = new URL(source, location.href);
  void open(undefined, url);
}
