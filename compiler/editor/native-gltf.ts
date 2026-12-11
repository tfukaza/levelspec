import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { bakedLightingResources, LodDebugView, openScene, readPostProcessingQuery, type LodDebugMode, type PostProcessingProfile, type ResolvedRenderProfile } from "#render-engine";
import { parseView, viewCamera } from "../browser/renderer/view.ts";
import { installConnectorDrag } from "./demos/connector-drag.ts";
import type { PublishedViewerProgress } from "./published-loading.ts";
import { studioCaptureContext } from "./studio-render-profiles.ts";

/** Inspect published glTF directly, resolving external textures and buffers beside the entry file. */
export async function openGltf(url: URL, host: HTMLElement, query: URLSearchParams, graphics: ResolvedRenderProfile, progress: PublishedViewerProgress,
  postProcessing?: PostProcessingProfile) {
  const cleanup: (() => void)[] = [];
  const loading = new AbortController();
  const cancel = () => loading.abort();
  const dispose = () => {
    window.removeEventListener("pagehide", dispose);
    cancel();
    while (cleanup.length) {
      try { cleanup.pop()!(); }
      catch (error) { console.warn("Could not release a published viewer resource.", error); }
    }
  };
  window.addEventListener("pagehide", cancel, { once: true });
  try {
    const view = await createGltfView(url, host, query, graphics, progress, loading.signal, release => cleanup.push(release), postProcessing);
    loading.signal.throwIfAborted();
    window.addEventListener("pagehide", dispose, { once: true });
    return { ...view, dispose };
  } catch (error) {
    dispose();
    throw error;
  } finally { window.removeEventListener("pagehide", cancel); }
}

async function createGltfView(url: URL, host: HTMLElement, query: URLSearchParams, graphics: ResolvedRenderProfile, progress: PublishedViewerProgress,
  loading: AbortSignal, onDispose: (release: () => void) => void, postProcessing?: PostProcessingProfile) {
  const { settings, diagnostics } = graphics;
  const scene = new THREE.Scene();
  const view = parseView(query);
  const camera = viewCamera(view);
  const yUp = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  camera.up.applyQuaternion(yUp);
  camera.position.applyQuaternion(yUp);
  let ready = false, profiling = false;
  const world = await openScene(url, {
    scene, camera, graphics, signal: loading,
    postProcessing: readPostProcessingQuery(query) ?? postProcessing,
    onLoadingResources: () => progress.onProgress(0, 0), onProgress: progress.onProgress,
    invalidate: diagnostics.instrumentation.gpuProbe ? undefined : () => {
      if (ready && !profiling && !loading.aborted) world.render();
    },
  });
  const { renderer, canvas, model, bounds, render } = world;
  onDispose(() => world.dispose());
  let lodDebug: LodDebugView | undefined;
  onDispose(() => lodDebug?.dispose());
  const setLodDebug = (mode: LodDebugMode | undefined) => {
    if (mode === lodDebug?.mode) return;
    lodDebug?.dispose();
    lodDebug = mode && new LodDebugView(mode);
    world.setLodDebugView(lodDebug);
    render();
  };
  const reflectionFloor = query.get("planar-reflection");
  if (reflectionFloor) {
    const { installPlanarReflection } = await import("./demos/planar-reflection.ts");
    loading.throwIfAborted();
    onDispose(installPlanarReflection(model, scene, reflectionFloor));
  }
  onDispose(() => canvas.remove());
  host.append(canvas);
  const controls = new OrbitControls(camera, canvas);
  onDispose(() => controls.dispose());
  controls.enabled = false;
  controls.target.fromArray(view.target).applyQuaternion(yUp);
  if (!view.fixed && !bounds.isEmpty()) {
    bounds.getCenter(controls.target);
    camera.position.copy(controls.target).addScaledVector(new THREE.Vector3(.8, .9, 1.2), Math.max(1, bounds.getSize(new THREE.Vector3()).length()));
  }
  controls.update();
  let viewportWidth = 0, viewportHeight = 0;
  const configureViewport = () => {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) {
      viewportWidth = viewportHeight = 0;
      return false;
    }
    if (width === viewportWidth && height === viewportHeight) return false;
    viewportWidth = width;
    viewportHeight = height;
    world.resize(width, height);
    if (camera instanceof THREE.PerspectiveCamera) camera.aspect = width / height;
    else { camera.right = view.height * width / height / 2; camera.left = -camera.right; }
    camera.updateProjectionMatrix();
    return true;
  };
  const resize = (redraw = false) => {
    const changed = configureViewport();
    if ((changed || (redraw && viewportHeight > 0)) && !renderer.getContext().isContextLost()) render();
  };
  progress.onPreparing();
  const hasViewport = configureViewport();
  if (hasViewport && !renderer.getContext().isContextLost()) {
    try { await world.prepare(progress.onPreparing); }
    catch (error) {
      loading.throwIfAborted();
      console.warn("Initial render preparation failed. Continuing with the first draw.", error);
    }
  }
  loading.throwIfAborted();
  resize(true);
  if (hasViewport && !renderer.getContext().isContextLost()) progress.onFirstFrame();
  let warmup;
  if (diagnostics.loading.warmup && world.warmup && !renderer.getContext().isContextLost()) {
    warmup = await world.warmup();
    loading.throwIfAborted();
    resize(true);
  }
  ready = true;
  controls.enabled = true;
  const stopDrag = installConnectorDrag(model, camera, canvas, controls, () => {
    world.invalidateShadows();
    render();
  });
  if (stopDrag) onDispose(stopDrag);
  const probe = window as Window & { __worldSpecView?: { renderer: unknown } };
  if (diagnostics.instrumentation.gpuProbe) Object.assign(probe, { __worldSpecView: {
    backend: "webgl", renderer, scene, camera, controls, render, warmup, initialColor: world.initialColor, firstTextures: world.firstTextures,
    get graphics() { return { preset: graphics.preset, ...graphics.settings }; },
    settle: world.settle, textureStats: world.textureStats, geometryStats: world.geometryStats,
    setSubmission: world.setSubmission, setBlockProxyEnabled: world.setBlockProxyEnabled, blockProxyStats: world.blockProxyStats,
    declaredLods: world.declaredLods, inspectLighting: world.inspectLighting,
  } });
  onDispose(() => { if (probe.__worldSpecView?.renderer === renderer) delete probe.__worldSpecView; });
  const observer = new ResizeObserver(() => resize());
  const redrawRestored = () => resize(true);
  onDispose(() => {
    observer.disconnect();
    canvas.removeEventListener("webglcontextrestored", redrawRestored);
    controls.removeEventListener("change", render);
  });
  observer.observe(host);
  canvas.addEventListener("webglcontextrestored", redrawRestored);
  controls.addEventListener("change", render);
  const share = () => {
    const zUp = yUp.clone().invert();
    const parameters = new URLSearchParams(query);
    parameters.set("camera", camera.position.clone().applyQuaternion(zUp).toArray().join(","));
    parameters.set("target", controls.target.clone().applyQuaternion(zUp).toArray().join(","));
    if (camera instanceof THREE.OrthographicCamera) parameters.set("view-height", String(view.height / camera.zoom));
    return parameters;
  };
  const resources = bakedLightingResources(model.userData);
  const bounce = world.worldSpec && !world.staticLightingComplete
    ? resources.probeRegions?.[0]?.volume ?? resources.probes : undefined;
  return { share, setLodDebug, setFidelity: (updated: ResolvedRenderProfile) => {
    world.setGraphics(updated.settings);
    graphics = updated;
    render();
  }, lightingTarget: { canvas, camera, model, inspect: world.inspectLighting },
    paintedLighting: world.worldSpec, bounce, bounceFilter: world.style.indirect.filter,
    paintedCastShadows: world.style.shadow.cast === "painted",
    profileTarget: { backend: "webgl" as const, renderer, scene, camera, controls, render,
      get drawBudget() { return graphics.parameters.cpu.drawBudget; }, captureContext: () => studioCaptureContext(graphics), suspendRedraws: () => {
      profiling = true;
      return () => { profiling = false; };
    } } };
}
