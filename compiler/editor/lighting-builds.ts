import { authoringArchive } from "./studio/project.ts";
import type { SceneView } from "../browser/renderer/view.ts";
import { writePostProcessingQuery, writeRenderProfile, type RenderProfile } from "#render-engine/profiles";
import { resolveStudioPostProcessing, studioPostProcessingAsset } from "../browser/model/studio-post-processing.ts";
import { graphicsDeliveryAsset, readWorldProjectSettings, worldProjectSettingsAsset } from "../browser/model/world-project-settings.ts";
import { isLightingSlot, latestLighting, watchLatestLighting, type LightingBuild, type LightingInputs } from "./project-lighting.ts";
import { sha256Hex } from "../browser/runtime/content-hash.ts";

export type LightingDraft = { source: string; composition?: string; assets: Record<string, Uint8Array> };
type WorldProject = { schemaVersion: 1; kind: "world"; entry: string; assets: Record<string, string>; composition?: string; lighting: string | null };
const headers = { "X-SuperSpec": "1" };
const companionHashes = new WeakMap<Uint8Array, Promise<string>>();

export async function composedLightingSlot(id: string): Promise<string> {
  const name = /^[a-z0-9-]{1,128}$/.test(id) ? id : "_" + (await sha256Hex(new TextEncoder().encode(id))).slice(0, 32);
  return "world-composed/" + name;
}

export async function matchesLightingInputs(inputs: LightingInputs, draft: LightingDraft): Promise<boolean> {
  if (inputs.source !== await sha256Hex(new TextEncoder().encode(draft.source.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n")))) return false;
  if (inputs.composition !== (draft.composition === undefined ? undefined : await sha256Hex(new TextEncoder().encode(draft.composition)))) return false;
  if (JSON.stringify(readWorldProjectSettings(draft.assets[worldProjectSettingsAsset]).lodPolicy) !== JSON.stringify(inputs.lodPolicy)) return false;
  if (Object.hasOwn(draft.assets, graphicsDeliveryAsset) !== Object.hasOwn(inputs.companions, graphicsDeliveryAsset)) return false;
  for (const [name, expected] of Object.entries(inputs.companions)) {
    const bytes = Object.hasOwn(draft.assets, name) && draft.assets[name];
    if (!bytes) return false;
    let hash = companionHashes.get(bytes);
    if (!hash) companionHashes.set(bytes, hash = sha256Hex(bytes));
    if (expected !== await hash) return false;
  }
  return true;
}

/** Load just the editable inputs. Large bake files stay on disk until the viewer requests them.
 * A reader that names its companions and declines the scene text receives an empty source. */
export async function readWorldProject(base: URL, signal: () => boolean, starter?: URL, onlyAssets?: readonly string[], withSource = true): Promise<LightingDraft> {
  const fetchEntry = (directory: URL) => fetch(new URL("project.studio.json", directory), { cache: "no-store" });
  let receipt = await fetchEntry(base);
  if (receipt.status === 404 && starter) {
    base = starter;
    receipt = await fetchEntry(base);
  }
  if (!receipt.ok) throw Error("World Studio project is unavailable.");
  if (!signal()) throw new DOMException("Project opening superseded.", "AbortError");
  const read = async (path: string) => {
    const parts = path.split("/");
    if (parts.length < 3 || parts[0] !== "sources" || parts.some(part => !part || part === "." || part === ".." || /[\\:]|[. ]$/.test(part)))
      throw Error(`Invalid World Studio source path ${path}.`);
    const response = await fetch(new URL(parts.map(encodeURIComponent).join("/"), base));
    if (!response.ok) throw Error(`Missing World Studio source ${path}.`);
    if (!signal()) throw new DOMException("Project opening superseded.", "AbortError");
    return response;
  };
  const record = await receipt.json() as WorldProject;
  if (record.schemaVersion !== 1 || record.kind !== "world" || (record.lighting !== null && !/^builds\/[a-f0-9-]+\/lighting\.json$/.test(record.lighting))
    || typeof record.entry !== "string" || (record.composition !== undefined && (typeof record.composition !== "string" || !record.composition))
    || !record.assets || typeof record.assets !== "object" || Array.isArray(record.assets))
    throw Error("Unsupported World Studio project.");
  const source = withSource ? await (await read(record.entry)).text() : "";
  const composition = !onlyAssets && record.composition ? await (await read(record.composition)).text() : undefined;
  const assets: LightingDraft["assets"] = Object.create(null);
  for (const [name, path] of Object.entries(record.assets)) {
    if (onlyAssets && !onlyAssets.includes(name)) continue;
    assets[name] = new Uint8Array(await (await read(path)).arrayBuffer());
  }
  return { source, composition, assets };
}

/** Keeps the editor's draft separate from the most recent complete build on disk. */
export class LightingBuilds {
  private readonly host = document.createElement("div");
  private readonly status = document.createElement("output");
  private readonly button = document.createElement("button");
  private readonly save = document.createElement("button");
  private readonly open = document.createElement("a");
  private slot?: string;
  private view?: SceneView;
  private latest?: LightingBuild;
  private graphicsProfile: RenderProfile = { version: 1, quality: "medium", platform: "baseline" };
  private serial = 0;
  private refreshSerial = 0;
  private ready = false;
  private moved = false;
  private stale = false;
  private available = false;
  private canBuild = false;
  private supportsComposition = false;
  private composed = false;
  private pending?: "save" | "build";
  private error?: string;
  readonly mountedProject: Promise<boolean>;

  constructor(anchor: Element, private readonly draft: () => LightingDraft, native: boolean, private readonly currentView?: () => SceneView) {
    this.host.className = "lighting-build-controls";
    this.host.hidden = true;
    this.button.type = "button";
    this.button.textContent = "Build lighting";
    this.button.onclick = () => void this.commit("build");
    this.save.type = "button";
    this.save.textContent = "Save Studio project";
    this.save.onclick = () => void this.commit("save");
    this.status.setAttribute("role", "status");
    this.status.id = "lighting-build-status";
    this.open.textContent = "Open baked scene";
    this.open.target = "_blank";
    this.open.rel = "noopener";
    this.open.addEventListener("click", () => this.render());
    this.host.append(this.save, this.button, this.open, this.status);
    anchor.after(this.host);
    this.mountedProject = native ? fetch("/api/lighting-builds", { headers }).then(async response => {
      if (!response.ok || !response.headers.get("Content-Type")?.includes("application/json")) return false;
      const capability = await response.json();
      this.available = true;
      this.canBuild = capability.build === true;
      this.supportsComposition = capability.composed === true;
      this.render();
      watchLatestLighting(signal => this.refresh(signal));
      return capability.project === true;
    }).catch(() => false) : Promise.resolve(false);
  }

  project(slot: string, view?: SceneView | null, moved = false): void {
    if (!isLightingSlot(slot)) {
      this.slot = undefined;
      this.latest = undefined;
      this.refreshSerial++;
      this.render();
      return;
    }
    if (this.slot !== slot) {
      this.slot = slot;
      this.view = undefined;
      this.latest = undefined;
      this.error = undefined;
      this.moved = this.stale = false;
      void this.refresh();
    }
    if (view !== undefined) this.view = view ?? undefined;
    this.composed = this.draft().composition !== undefined;
    this.moved ||= moved;
    this.ready = true;
    this.check();
  }

  paused(): void { this.ready = false; this.render(); }

  changed(moved: boolean): void {
    this.ready = false;
    this.moved ||= moved;
    this.error = undefined;
    this.save.textContent = "Save Studio project";
    this.check();
  }

  graphics(profile: RenderProfile): void {
    this.graphicsProfile = profile;
    this.render();
  }

  presentationChanged(): void {
    this.save.textContent = "Save Studio project";
    this.render();
  }

  private async refresh(signal?: AbortSignal): Promise<void> {
    if (!this.slot || !this.available) return;
    const serial = ++this.refreshSerial;
    try {
      const latest = await latestLighting(this.slot, signal);
      if (signal?.aborted || serial !== this.refreshSerial || this.latest?.generation === latest?.generation) return;
      this.latest = latest;
      this.check();
    } catch { /* Leave the last observed build available on a transient failure. */ }
  }

  private check(): void {
    const serial = ++this.serial;
    if (this.latest) {
      this.stale = true;
      void matchesLightingInputs(this.latest.inputs, this.draft()).then(matches => {
        if (serial !== this.serial) return;
        this.stale = !matches;
        if (matches) this.moved = false;
        this.render();
      }).catch(() => {});
    } else this.stale = false;
    this.render();
  }

  private render(): void {
    this.host.hidden = !this.available || !this.slot;
    this.button.hidden = this.save.hidden = !this.canBuild;
    const needsUpgrade = this.composed && !this.supportsComposition;
    this.button.disabled = this.save.disabled = !this.ready || this.pending !== undefined || needsUpgrade;
    this.status.dataset.state = this.error ? "error" : this.stale ? "stale" : this.latest ? "valid" : "unbuilt";
    if (this.latest) this.status.dataset.bakeGeneration = this.latest.generation;
    else delete this.status.dataset.bakeGeneration;
    this.status.textContent = this.error ?? (needsUpgrade ? "Update the native Studio host to build this composition."
      : this.pending === "build" ? "Building lighting for all graphics tiers…"
      : this.pending === "save" ? "Saving Studio project…"
      : this.stale ? this.moved ? "Objects moved. Rebuild lighting." : "Scene inputs changed. Rebuild lighting."
      : this.latest?.warnings?.length ? `Lighting built with warnings. ${this.latest.warnings.join(" ")}`
      : this.latest ? "Lighting is up to date." : "Lighting has yet to be built.");
    this.open.hidden = !this.latest || !this.ready || this.stale;
    if (this.open.hidden || !this.latest) return;
    const url = new URL("./native.html", location.href);
    url.searchParams.set("bakedProject", this.slot!);
    writeRenderProfile(url.searchParams, this.graphicsProfile);
    const { source, assets } = this.draft();
    writePostProcessingQuery(url.searchParams, resolveStudioPostProcessing(source, assets[studioPostProcessingAsset]));
    const { planarReflectionFloor } = readWorldProjectSettings(assets[worldProjectSettingsAsset]);
    if (planarReflectionFloor) {
      url.searchParams.set("renderer", "webgl");
      url.searchParams.set("planar-reflection", planarReflectionFloor);
    }
    const view = this.currentView?.() ?? this.view;
    if (view) {
      url.searchParams.set("camera", view.position.join(","));
      url.searchParams.set("target", view.target.join(","));
      url.searchParams.set("fov", String(view.fov));
      if (view.projection === "orthographic") {
        url.searchParams.set("projection", view.projection);
        url.searchParams.set("view-height", String(view.height));
      }
      if (view.roll) url.searchParams.set("roll", String(view.roll));
    }
    this.open.href = url.href;
  }

  private async commit(action: "save" | "build"): Promise<void> {
    if (this.pending || !this.ready || !this.slot) return;
    const slot = this.slot;
    const currentDraft = this.draft();
    const draft = { ...currentDraft, assets: { ...currentDraft.assets } };
    this.pending = action;
    this.error = undefined;
    this.render();
    try {
      const { composition, ...snapshot } = draft;
      const response = await fetch(`/api/lighting-builds/${slot}${action === "save" ? "/save" : ""}`, {
        method: "POST", headers, body: authoringArchive(snapshot, composition),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error ?? "Studio project operation failed.");
      if (slot === this.slot) {
        if (action === "build") {
          this.refreshSerial++;
          this.latest = result;
        }
        const current = this.draft();
        const names = Object.keys(draft.assets);
        if (draft.source === current.source && draft.composition === current.composition && names.length === Object.keys(current.assets).length
          && names.every(name => draft.assets[name] === current.assets[name])) {
          this.save.textContent = "Studio project saved";
        }
        this.check();
      }
    } catch (error) {
      if (slot === this.slot) this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.pending = undefined;
      this.render();
    }
  }
}
