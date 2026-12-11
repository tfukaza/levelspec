import { PerspectiveCamera, Scene } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { openScene } from "superspec/adapters/three/src/publishedScene.ts";
import { bakedLightingResources } from "superspec/adapters/three/src/lighting/bakedResources.ts";
import { parseCameraSequence, sequenceCompanions } from "../../../browser/model/camera-sequence.ts";
import { installChoreography } from "../../../editor/native-choreography.ts";
import { loadPublishedTier } from "superspec/project-editor/game-loader.mjs";
import { openPublishedProject } from "superspec/project-editor/published-scene.ts";

window.openReplay = async function ({ entry, film, postProcessing, width, height }) {
  const scene = new Scene();
  const camera = new PerspectiveCamera(46, width / height, .05, 400);
  const options = { backend: "webgpu", scene, camera, size: [width, height],
    onFailure(error) { window.replayFailure = String(error); } };
  const url = new URL(entry, location.href);
  const view = entry.endsWith("/game.json")
    ? await openPublishedProject(await loadPublishedTier(url, "high"), { ...options, quality:"high" })
    : await openScene(url, { ...options, graphics: { version: 1, quality: "high" }, postProcessing });
  document.querySelector("main").append(view.canvas);
  const controls = new OrbitControls(camera, view.canvas);
  const embedded = view.sequence;
  const sequence = parseCameraSequence(embedded ? JSON.parse(new TextDecoder().decode(embedded.files[embedded.entry])) : film);
  const files = Object.fromEntries(await Promise.all(sequenceCompanions(sequence).map(async file => {
    if (embedded) {
      if (!Object.hasOwn(embedded.files, file)) throw Error("Missing project sequence companion " + file);
      return [file, embedded.files[file]];
    }
    const response = await fetch("/film/" + file);
    if (!response.ok) throw Error("Could not load " + file);
    return [file, new Uint8Array(await response.arrayBuffer())];
  })));
  const hashes = {};
  for (const [name, data] of Object.entries(files)) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    hashes[name] = Array.from(digest, value => value.toString(16).padStart(2, "0")).join("");
  }
  const target = { ...view, scene, camera, controls,
    captureContext: () => ({ studioGraphics: { label: "High", settings: view.graphics.settings } }) };
  installChoreography(document.querySelector("main"), target, sequence, async () => files, true);
  window.__worldSpecView = view;
  view.render();
  await view.settle();
  const bake = bakedLightingResources(view.model.userData);
  return { backend: view.backend, film:sequence, filmSource:embedded ? "published project" : "companion files", companions:hashes,
    renderPath:view.renderPath ?? "published-glb", lighting:view.canvas.getAttribute("aria-description"),
    bake:{lightmapPages:bake.lightmapPages?.length ?? 0, probes:Boolean(bake.probes), regions:bake.probeRegions?.length ?? 0,
      reflections:Boolean(bake.reflections)}, postProcessing:entry.endsWith("/game.json") ? view.postProcessing : postProcessing,
    adapter: view.adapter, size: view.drawingBuffer(), graphics: view.graphics,
    shadowEnabled: view.renderer.shadowMap.enabled, shadowSize: view.sun?.shadow.mapSize.toArray() };
};

window.shotStill = async function ({ shot, time, filmTime }) {
  const film = window.__studioChoreography, world = window.__worldSpecView;
  let result;
  await film.withShotPose(shot, time, async () => {
    world.render();
    await world.settle();
    if (world.renderCohortSnapshot) world.renderCohortSnapshot(filmTime);
    else world.render();
    const { camera, actors, titles } = film.inspectPose();
    let instanceDraws = 0, instances = 0;
    world.model.traverseVisible(object => {
      if (object.isInstancedMesh && object.count > 0) { instanceDraws++; instances += object.count; }
    });
    result = { image: world.canvas.toDataURL("image/png"), camera, actors: actors.map(({asset,time}) => ({asset,time})), titles,
      draws: world.readDraws(), triangles: world.renderer.info.render.triangles, instancing:{draws:instanceDraws,instances},
      table: world.tableMaterialStats?.(), retained: world.retainedDrawStats?.(), shadows: world.shadowCacheStats?.(),
      warmup: world.warmupStats?.(), lod: world.declaredLods?.(), geometry: world.geometryStats?.() };
  });
  return result;
};
