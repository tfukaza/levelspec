import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { LOOK_SLOTS, LodDebugView, type LodDebugMode, disposeRenderGltfLoader, postAntialiasing, readLookOverrides, readPostProcessingQuery,
  type PostProcessingProfile, type ResolvedRenderProfile } from "#render-engine";
import { installOrderedDirectionalShadowGroups, inspectFrameCpuStages, openPublishedWebGpuScene, readPublishedChartInstances, paintLookIds, readPublishedOpaqueCohort, WebGpuDeviceLost, WebGpuFallbackError, WebGpuRenderError, WebGpuUnavailable,
  runtimeSceneSamples, threeSceneSamples, type PublishedWebGpuScene, type WebGpuDeviceFailure } from "#render-engine/webgpu";
import { parseView, viewCamera } from "../browser/renderer/view.ts";
import { installConnectorDrag } from "./demos/connector-drag.ts";
import type { PaintControls } from "./graphics-controls.ts";
import type { PublishedViewerProgress } from "./published-loading.ts";
import { studioCaptureContext } from "./studio-render-profiles.ts";

export { WebGpuFallbackError } from "#render-engine/webgpu";

/** Frame a published scene with Studio's camera, interaction and diagnostic controls. */
export async function openWebGpuGltf(url: URL, host: HTMLElement, query: URLSearchParams, graphics: ResolvedRenderProfile,
  options: PublishedViewerProgress & { postProcessing?: PostProcessingProfile; onFailure: (failure: WebGpuDeviceFailure) => void }) {
  const { settings, diagnostics } = graphics;
  const publishedChartInstances = readPublishedChartInstances(query);
  const publishedOpaqueCohort = readPublishedOpaqueCohort(query);
  const view = parseView(query);
  const onLoadStage = query.has("load-trace") ? (stage: string) => { performance.mark("superspec-published/" + stage); } : undefined;
  if (!("gpu" in navigator) || !navigator.gpu) throw new WebGpuUnavailable("WebGPU is unavailable in this browser or browsing context.");
  const postProcessing = readPostProcessingQuery(query) ?? options.postProcessing;
  const mode = graphics.antialiasing;
  const aa = postAntialiasing(postProcessing, mode, diagnostics.effects.antialiasing) ?? mode;
  const renderer = new WebGPURenderer({ alpha: false, samples: threeSceneSamples(runtimeSceneSamples(aa, graphics.smoothSamples)) });
  const scene = new THREE.Scene();
  const camera = viewCamera(view);
  const yUp = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  camera.up.applyQuaternion(yUp);
  camera.position.applyQuaternion(yUp);
  let controls: OrbitControls | undefined, world: PublishedWebGpuScene | undefined;
  let lodDebug: LodDebugView | undefined;
  let observer: ResizeObserver | undefined, stopDrag: (() => void) | undefined;
  let disposed = false, ready = false, profiling = false;
  let redrawId = 0;
  let directionalProbe: ReturnType<typeof installOrderedDirectionalShadowGroups> | undefined;
  const probeWindow = window as Window & { __worldSpecView?: { renderer: unknown } };
  function renderError(message: string, cause: unknown) {
    return new WebGpuRenderError(`${message} ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
  function reportFailure(failure: WebGpuDeviceFailure) {
    if (ready && !disposed) { dispose(); options.onFailure(failure); }
  }
  const render = () => {
    try { world?.render(); }
    catch (cause) {
      if (!ready) throw cause;
      reportFailure(cause instanceof WebGpuRenderError || cause instanceof WebGpuDeviceLost ? cause : renderError("WebGPU could not render the scene.", cause));
    }
  };
  const setLodDebug = (mode: LodDebugMode | undefined) => {
    if (mode === lodDebug?.mode) return;
    lodDebug?.dispose();
    lodDebug = mode && new LodDebugView(mode);
    world?.setLodDebugView(lodDebug);
    render();
  };
  function dispose() {
    if (disposed) return;
    disposed = true;
    window.removeEventListener("pagehide", dispose);
    cancelAnimationFrame(redrawId); observer?.disconnect(); stopDrag?.();
    controls?.removeEventListener("change", render); controls?.dispose();
    lodDebug?.dispose();
    if (probeWindow.__worldSpecView?.renderer === renderer) delete probeWindow.__worldSpecView;
    try { directionalProbe?.dispose(); world?.dispose(); }
    catch (error) { console.warn("Could not release the published WebGPU scene.", error); }
    finally {
      disposeRenderGltfLoader(renderer);
      renderer.domElement.remove();
      // Three's dispose() re-enters init via setAnimationLoop(null) on an uninitialized renderer.
      if (renderer.initialized) void renderer.dispose().catch(error => console.warn("Could not finish releasing the WebGPU renderer.", error));
    }
  }
  function invalidate() {
    if (!ready || redrawId || disposed || profiling || diagnostics.instrumentation.gpuProbe) return;
    redrawId = requestAnimationFrame(() => { redrawId = 0; render(); });
  }
  try {
    const selected = world = await openPublishedWebGpuScene(url, { renderer, scene, camera, graphics, postProcessing,
      publishedChartInstances, publishedOpaqueCohort, publishedOpaqueCohortSession: diagnostics.instrumentation.gpuProbe && query.get("publishedOpaqueCohortSession") === "on", publishedReceiverBatches: query.get("publishedReceiverBatches") === "on",
      publishedStaticTransforms: query.get("publishedStaticTransforms") === "on",
      publishedLodLeafOcclusion: query.get("publishedLodLeafOcclusion") === "on",
      publishedSelectedLodOccluders: query.get("publishedSelectedLodOccluders") === "on",
      publishedCanonicalLodOcclusion: query.get("publishedCanonicalLodOcclusion") === "on",
      invalidate, onLoadStage, onLoadingResources: () => options.onProgress(0, 0), onProgress: options.onProgress,
      onDeviceFailure: (_reason, failure) => reportFailure(failure) });
    onLoadStage?.("viewport-setup");
    const { model, bounds } = selected;
    controls = new OrbitControls(camera, renderer.domElement);
    controls.target.fromArray(view.target).applyQuaternion(yUp);
    if (!view.fixed && !bounds.isEmpty()) {
      bounds.getCenter(controls.target);
      camera.position.copy(controls.target).addScaledVector(new THREE.Vector3(.8, .9, 1.2), Math.max(1, bounds.getSize(new THREE.Vector3()).length()));
    }
    controls.update();
    const resize = () => {
      if (disposed) return;
      const { clientWidth: width, clientHeight: height } = host;
      if (!width || !height) return;
      renderer.setSize(width, height);
      if (camera instanceof THREE.PerspectiveCamera) camera.aspect = width / height;
      else { camera.right = view.height * width / height / 2; camera.left = -camera.right; }
      camera.updateProjectionMatrix(); render();
    };
    options.onPreparing();
    host.append(renderer.domElement);
    if (settings.renderScale !== 1) renderer.setPixelRatio(settings.renderScale);
    try {
      onLoadStage?.("first-render-and-completion");
      resize();
      await selected.waitForFrame();
      onLoadStage?.("first-frame-complete");
      options.onFirstFrame();
    } catch (cause) {
      if (cause instanceof WebGpuFallbackError || cause instanceof WebGpuRenderError) throw cause;
      throw renderError("WebGPU could not render the scene's first frame.", cause);
    }
    stopDrag = installConnectorDrag(model, camera, renderer.domElement, controls, () => { selected.invalidateShadows(); render(); });
    controls.addEventListener("change", render);
    observer = new ResizeObserver(resize); observer.observe(host);
    window.addEventListener("pagehide", dispose, { once: true });
    ready = true;
    if (diagnostics.instrumentation.gpuProbe) Object.assign(probeWindow, { __worldSpecView: {
      backend: "webgpu", url: url.href, renderer, scene, model, camera, controls, render, chartInstances: selected.chartInstances,
      get graphics() { return { preset: graphics.preset, ...graphics.settings }; },
      setDirectionalShadowGroups(enabled: boolean) {
        if (enabled) directionalProbe ??= installOrderedDirectionalShadowGroups(renderer, scene, model);
        else { directionalProbe?.dispose(); directionalProbe = undefined; }
      },
      directionalShadowGroupStats: () => directionalProbe?.stats(),
      directionalShadowSources: (proxy: THREE.Object3D) => directionalProbe?.originals(proxy),
      settle: selected.settle, invalidateShadows: selected.invalidateShadows,
      setOpaqueCohort: selected.setOpaqueCohort, opaqueCohortStats: selected.opaqueCohortStats,
      setCanonicalLodOcclusion: selected.setCanonicalLodOcclusion,
      canonicalLodOcclusionEnabled: selected.canonicalLodOcclusionEnabled,
      renderCohortSnapshot: selected.renderCohortSnapshot,
      inspectOpaqueCpu: selected.setOpaqueCohort && ((detail: "draws" | "lists", frame = render) =>
        inspectFrameCpuStages({ backend: "webgpu", renderer, scene, camera }, frame, detail)),
      textureStats: selected.textureStats, geometryStats: selected.geometryStats,
      indexedEdgeMaskStats: selected.indexedEdgeMaskStats, receiverBatchStats: selected.receiverBatchStats, staticTransformStats: selected.staticTransformStats,
      shadowBatchStats: selected.shadowBatchStats, shadowCacheStats: selected.shadowCacheStats,
      windShadowCacheEnabled: selected.windShadowCacheEnabled,
      windShadowCoverageEnabled: selected.windShadowCoverageEnabled,
      setIndexedEdgeMaskMode: selected.setIndexedEdgeMaskMode, indexedEdgeMaskTimings: selected.indexedEdgeMaskTimings,
      declaredLods: selected.declaredLods, inspectLighting: selected.inspectLighting, boundLightmapPage: selected.boundLightmapPage,
      setSubmission: selected.setSubmission, setBlockProxyEnabled: selected.setBlockProxyEnabled, blockProxyStats: selected.blockProxyStats,
    } });
    const target = controls.target, renderFilmSnapshot = selected.renderCohortSnapshot;
    const share = () => {
      const zUp = yUp.clone().invert(), parameters = new URLSearchParams(query);
      parameters.set("camera", camera.position.clone().applyQuaternion(zUp).toArray().join(","));
      parameters.set("target", target.clone().applyQuaternion(zUp).toArray().join(","));
      if (camera instanceof THREE.OrthographicCamera) parameters.set("view-height", String(view.height / camera.zoom));
      return parameters;
    };
    const paint: PaintControls = { overrides: readLookOverrides(diagnostics.effects.paint),
      slots: LOOK_SLOTS.map(slot => ({ slot, look: selected.looks[slot], ids: paintLookIds(slot) })) };
    return { dispose, share, paint, setLodDebug, setFidelity: (updated: ResolvedRenderProfile) => {
      selected.setGraphics(updated.settings);
      graphics = updated;
      render();
    },
      lightingTarget: { canvas: renderer.domElement, camera, model, inspect: selected.inspectLighting },
      profileTarget: { backend: "webgpu" as const, renderer, scene, camera, controls,
      get drawBudget() { return graphics.parameters.cpu.drawBudget; }, captureContext: () => ({ ...studioCaptureContext(graphics), publishedChartInstances, publishedOpaqueCohort, publishedReceiverBatches: query.get("publishedReceiverBatches") === "on", publishedStaticTransforms: query.get("publishedStaticTransforms") === "on", publishedLodLeafOcclusion: query.get("publishedLodLeafOcclusion") === "on", publishedSelectedLodOccluders: query.get("publishedSelectedLodOccluders") === "on", publishedCanonicalLodOcclusion: selected.canonicalLodOcclusionEnabled(), publishedShadowBatches: diagnostics.lighting.publishedShadowBatches, publishedWindShadowCache: selected.windShadowCacheEnabled(), publishedWindShadowCoverage: selected.windShadowCoverageEnabled() }),
      ...(diagnostics.instrumentation.gpuProbe && { captureFrameCounters: () => {
        const textures = selected.textureStats(), geometry = selected.geometryStats(), receivers = selected.receiverBatchStats(), transforms = selected.staticTransformStats(), leaves = selected.lodLeafOcclusionStats();
        const canonical = selected.canonicalLodOcclusionStats();
        const cohort = selected.opaqueCohortStats();
        const shadowBatches = selected.shadowBatchStats(), shadowCache = selected.shadowCacheStats();
        return {
          ...(cohort?.bundles && { cohortBundleEligible: cohort.bundles.eligibleDraws, cohortBundleHash: cohort.bundles.sourceHash,
            cohortBundleRuns: cohort.bundles.runs, cohortBundleSingles: cohort.bundles.singles, cohortBundleBuilt: cohort.bundles.built,
            cohortBundleHits: cohort.bundles.hits, cohortBundleDraws: cohort.bundles.executedDraws, cohortBundleDirectDraws: cohort.bundles.directDraws,
            cohortBundleChangedResources: cohort.bundles.resourceVeto, cohortBundleChangedMembers: cohort.bundles.changedMembers,
            cohortBundleInterrupted: cohort.bundles.interruptedRuns, cohortBundleUnsupported: cohort.bundles.unsupportedPass,
            cohortBundleEvictions: cohort.bundles.cacheEvictions, cohortBundleCachedRuns: cohort.bundles.cachedRuns, cohortBundleCachedDraws: cohort.bundles.cachedDraws }),
          ...(cohort && { cohortRegistered: cohort.registered, cohortEligible: cohort.eligible, cohortMissingIdentity: cohort.missingIdentity,
            cohortRegisteredHash: cohort.registeredHash, cohortPrimaryPasses: cohort.primaryPasses, cohortProjected: cohort.projectCandidates,
            cohortSetup: cohort.setupCandidates, cohortSetupHash: cohort.setupHash, cohortBackend: cohort.backendCandidates,
            cohortBackendHash: cohort.backendHash, cohortProjectSkipped: cohort.hierarchySkipped, cohortSetupSkipped: cohort.setupSkipped,
            cohortBackendSkipped: cohort.backendSkipped, cohortPreparedHits: cohort.preparedHits, cohortPreparedMisses: cohort.preparedMisses }),
          ...(shadowBatches && { shadowBatchMembers: shadowBatches.admitted, shadowBatchGroups: shadowBatches.batches, shadowBatchBytes: shadowBatches.residentBytes }),
          ...(shadowCache && { shadowStaticCaptures: shadowCache.staticCaptures, shadowDepthReuses: shadowCache.depthReuses, shadowLiveMapCasters: shadowCache.liveMapCasters, shadowUnsupportedPasses: shadowCache.unsupportedPasses, shadowCopyFailures: shadowCache.copyFailures }),
          allResidentTextures: renderer.info.memory.textures, allResidentGeometries: renderer.info.memory.geometries,
          ...(canonical && { canonicalLodRoots: canonical.admittedRoots, canonicalLodSlices: canonical.roots, canonicalLodRegionTests: canonical.regions,
            canonicalLodRejectedRegions: canonical.rejectedRegions, canonicalLodCheckedLeaves: canonical.checkedLeaves, canonicalLodLeavesHidden: canonical.hidden,
            canonicalLodDeferredSlices: canonical.deferredRoots, canonicalLodSkippedSlices: canonical.budgetSkipped, canonicalLodBuildMs: canonical.buildMs,
            canonicalLodSelectMs: canonical.selectionMs, canonicalLodPrepareMs: canonical.prepareMs, canonicalLodRestoreMs: canonical.restoreMs }),
          ...(leaves && { lodLeafRoots: leaves.roots, lodLeafRegionTests: leaves.regions, lodLeafRejectedRegions: leaves.rejectedRegions, lodLeavesHidden: leaves.hidden, lodLeafDeferredRoots: leaves.deferredRoots, lodLeafBuildMs: leaves.buildMs, lodLeafPrepareMs: leaves.prepareMs }),
          ...(transforms && { staticTransformPasses: transforms.passes, staticTransformSkips: transforms.skipped,
            staticTransformUpdates: transforms.updated, staticTransformNativeBranches: transforms.nativeBranches }),
          ...(receivers && { receiverCharted: receivers.charted, receiverAdmitted: receivers.admitted, receiverVisible: receivers.eligibleVisible,
            receiverUnregistered: receivers.unregistered, receiverChanged: receivers.changed, receiverGroups: receivers.groups,
            receiverSavedDraws: receivers.savedDraws, receiverReplacedTriangles: receivers.replacedTriangles,
            receiverMaterialBreaks: receivers.materialBreaks, receiverPageBreaks: receivers.pageBreaks, receiverOwnerBreaks: receivers.ownerBreaks,
            receiverLayoutBreaks: receivers.layoutBreaks, receiverCellBreaks: receivers.cellBreaks, receiverPlacementBreaks: receivers.placementBreaks,
            receiverStateBreaks: receivers.stateBreaks, receiverCacheHits: receivers.cacheHits, receiverBuiltBytes: receivers.builtBytes,
            receiverResidentBytes: receivers.residentBytes, receiverBudgetSkips: receivers.budgetSkips }),
          ...(textures && { streamedMaterials: textures.materials, textureRequestsStarted: textures.requestsStarted,
            textureRequestsCompleted: textures.requestsCompleted, textureUploadsCompleted: textures.uploadsCompleted,
            texturePending: textures.pending, textureAwaitingUpload: textures.awaitingUpload, textureFailures: textures.failed,
            ...(textures.residentBytes !== undefined && { textureResidentBytes: textures.residentBytes }) }),
          ...(geometry && { geometryPending: geometry.pending, geometryResidentBytes: geometry.residentBytes,
            geometryRegionsVisited: geometry.visitedRegions, geometryPlacements: geometry.placements.length, geometryFailures: geometry.failures.length }),
        };
      } }),
      render: selected.render, renderFilmSnapshot,
      inspectFilmSnapshot: renderFilmSnapshot && ((seconds: number) => inspectFrameCpuStages({ backend: "webgpu", renderer, scene, camera },
        () => renderFilmSnapshot(seconds))),
      waitForFrame: selected.waitForFrame, suspendRedraws: () => {
        profiling = true;
        cancelAnimationFrame(redrawId);
        redrawId = 0;
        return () => { profiling = false; invalidate(); };
      } } };
  } catch (error) {
    dispose();
    throw error;
  }
}
