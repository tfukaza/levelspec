import { graphicsBundlePreset, graphicsBundleUrl, graphicsPackUrl, resolveRenderProfile, writeRenderProfile,
  type PostProcessingProfile, type ResolvedRenderProfile } from "#render-engine";
import { installBounceFilterControls, installGraphicsControls, installPaintControls, loadRenderProfile,
  navigateGraphicsProfile } from "./graphics-controls.ts";
import type { PublishedLoading } from "./published-loading.ts";
import { latestLighting, watchLatestLighting, type LightingBuild } from "./project-lighting.ts";
import { installViewportProfiler } from "./viewport-profiler.ts";
import { installLodDebug } from "./lod-debug.ts";
import { lightingInspector } from "./lighting-inspector.ts";
import { installChoreography } from "./native-choreography.ts";
import type { CameraSequence } from "../browser/model/camera-sequence.ts";

export async function showPublishedGltf(url: URL, host: HTMLElement, status: HTMLOutputElement, query: URLSearchParams, loading: PublishedLoading,
  project?: { slot: string; generation: string; tiers: LightingBuild["tiers"]; postProcessing?: PostProcessingProfile;
    sequence?: CameraSequence; sequenceAssets?: (plan: CameraSequence) => Promise<Record<string, Uint8Array>> }) {
  const requested = query.get("renderer") ?? "auto";
  if (!["auto", "webgpu", "webgl"].includes(requested)) throw Error("renderer must be auto, webgpu or webgl.");
  let share: (() => URLSearchParams) | undefined;
  let setFidelity: ((updated: ResolvedRenderProfile) => void) | undefined;
  let gpu: Awaited<ReturnType<typeof import("./native-webgpu.ts").openWebGpuGltf>> | undefined;
  let failure: Error | undefined;
  let releaseProfiler: (() => void) | undefined;
  let releaseLodDebug: (() => void) | undefined;
  window.addEventListener("pagehide", () => releaseLodDebug?.(), { once: true });
  let releaseInspection: (() => void) | undefined;
  let releaseChoreography: (() => void) | undefined;
  const inspect = lightingInspector(status, host);
  window.addEventListener("pagehide", () => releaseInspection?.(), { once: true });
  const currentQuery = () => {
    const next = share?.() ?? new URLSearchParams(query);
    const mode = new URLSearchParams(location.search).get("lod-view");
    if (mode) next.set("lod-view", mode);
    else next.delete("lod-view");
    return next;
  };
  const select = document.createElement("select");
  select.setAttribute("aria-label", "Renderer");
  for (const [value, label] of [["auto", "Auto"], ["webgpu", "WebGPU"], ["webgl", "WebGL"]])
    select.add(new Option(label, value));
  select.value = requested;
  select.onchange = () => {
    const next = currentQuery();
    next.set("renderer", select.value);
    location.search = next.toString();
  };
  const label = document.createElement("label");
  label.append("Renderer ", select);
  status.before(label);
  const bundlePreset = graphicsBundlePreset(url);
  if (bundlePreset && !query.has("graphics") && !query.has("profile")) query.set("graphics", bundlePreset);
  let graphics = await loadRenderProfile(query);
  const bundle = graphicsBundleUrl(url, graphics, project?.tiers);
  let entry = bundle ?? url;
  // Direct bundle links from before Ultra have no receipt to advertise the old four tiers.
  if (!project && bundle && graphicsBundlePreset(bundle) === "ultra" && bundle.pathname !== url.pathname) {
    const response = await fetch(bundle, { method: "HEAD" });
    if (response.status === 404 || response.ok && response.headers.get("content-type")?.includes("text/html"))
      entry = graphicsBundleUrl(url, { preset: "high", variant: graphics.variant })!;
  }
  const variant = !bundle && graphicsPackUrl(url, graphics.variant);
  if (variant && variant.origin === location.origin) {
    const response = await fetch(variant, { method: "HEAD" }).catch(() => undefined);
    if (response?.ok && !response.headers.get("content-type")?.includes("text/html")) entry = variant;
  }

  if (project) {
    status.dataset.bakeGeneration = project.generation;
    watchLatestLighting(async signal => {
      const latest = await latestLighting(project.slot, signal);
      if (signal.aborted || !latest || latest.generation === project.generation) return;
      const next = new URL(location.href);
      next.search = currentQuery().toString();
      if (next.href === location.href) location.reload();
      else location.replace(next.href);
    });
  }
  installGraphicsControls(status, graphics, profile => {
    const next = resolveRenderProfile(profile);
    const target = graphicsBundleUrl(url, next, project?.tiers) ?? graphicsPackUrl(url, next.variant) ?? url;
    // Changes to construction-time passes and a different pack reopen at the saved camera.
    // Within a delivery, changing a ceiling only updates the active camera scheduler.
    if (setFidelity && next.preset === graphics.preset && target.href === entry.href
        && next.settings.renderScale === graphics.settings.renderScale
        && (["gpu", "cpu", "memory", "delivery"] as const).every(group => JSON.stringify(next.parameters[group])
          === JSON.stringify(graphics.parameters[group]))
        && JSON.stringify(next.diagnostics) === JSON.stringify(graphics.diagnostics)) {
      setFidelity(next);
      graphics = next;
      writeRenderProfile(query, profile);
      const link = new URL(location.href);
      link.search = currentQuery().toString();
      history.replaceState(history.state, "", link);
      return next;
    }
    navigateGraphicsProfile(currentQuery(), profile);
  });
  async function openWebGl(reason?: string) {
    releaseProfiler?.();
    releaseLodDebug?.();
    releaseInspection?.();
    releaseChoreography?.();
    const view = currentQuery();
    share = undefined;
    const previous = gpu;
    gpu = undefined;
    previous?.dispose();
    const progress = loading.open("WebGL", reason);
    const { openGltf } = await import("./native-gltf.ts");
    const gl = await openGltf(entry, host, view, graphics, progress, project?.postProcessing);
    setFidelity = gl.setFidelity;
    releaseProfiler = installViewportProfiler(status, host, () => gl.profileTarget);
    releaseInspection = inspect(gl.lightingTarget);
    releaseLodDebug = installLodDebug(status, host, gl.setLodDebug);
    releaseChoreography = installChoreography(status, gl.profileTarget, project?.sequence, project?.sequenceAssets, query.has("choreography-probe"));
    share = gl.share;
    if (gl.bounce && graphics.diagnostics.materials.bounce === "painted")
      installBounceFilterControls(status, graphics, gl.bounceFilter, currentQuery);
    if (gl.paintedLighting) {
      const painted = gl.paintedCastShadows;
      const toggle = document.createElement("button");
      toggle.textContent = "Painted cast shadows";
      toggle.setAttribute("aria-pressed", String(painted));
      toggle.onclick = () => {
        const diagnostics = graphics.profile.diagnostics;
        navigateGraphicsProfile(currentQuery(), { ...graphics.profile, diagnostics: {
          ...diagnostics, look: { ...diagnostics?.look, castShadowFilter: painted ? "standard" : "painted" },
        } });
      };
      status.before(toggle);
    }
    loading.ready("webgl", reason ? `Ready · WebGL · ${reason}` : "Ready · WebGL");
  }
  if (requested === "webgl") return openWebGl();
  if (!("gpu" in navigator) || !navigator.gpu) {
    if (requested === "auto") return openWebGl("WebGPU unavailable");
    throw Error("WebGPU is unavailable in this browser or browsing context.");
  }
  const progress = loading.open("WebGPU");
  const module = await import("./native-webgpu.ts");
  async function settleFailure(error: unknown) {
    if (requested === "auto" && error instanceof module.WebGpuFallbackError) {
      console.warn("WebGPU fell back to WebGL", error);
      return openWebGl(error.message);
    }
    throw error;
  }
  try {
    gpu = await module.openWebGpuGltf(entry, host, query, graphics, { ...progress, postProcessing: project?.postProcessing, onFailure: error => {
      if (failure) return;
      failure = error;
      if (gpu) void settleFailure(error).catch(loading.fail);
    } });
  } catch (error) {
    return settleFailure(failure ?? error);
  }
  share = gpu.share;
  setFidelity = gpu.setFidelity;
  if (failure) return settleFailure(failure);
  installPaintControls(status, graphics, gpu.paint, currentQuery);
  releaseProfiler = installViewportProfiler(status, host, () => gpu?.profileTarget);
  releaseInspection = inspect(gpu.lightingTarget);
  releaseLodDebug = installLodDebug(status, host, gpu.setLodDebug);
  releaseChoreography = installChoreography(status, gpu.profileTarget, project?.sequence, project?.sequenceAssets, query.has("choreography-probe"));
  loading.ready("webgpu", "Ready · WebGPU");
}
