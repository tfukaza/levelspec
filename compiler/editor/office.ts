import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { openScene } from "../adapters/three/src/publishedScene.ts";
import { selectRepresentationLod } from "../adapters/three/src/lodSelection.ts";
import { World, checkPrefab, record, type Prefab } from "../studiospec/src/index.ts";
import { BoxScene } from "../studiospec/three/box-scene.ts";
import { modelProvider } from "../studiospec/three/models.ts";
import { modelSources, readModel } from "../studiospec/src/model.ts";
import type { ObjectEdit } from "../studiospec/src/build.ts";

async function openOffice() {
  const host = document.querySelector<HTMLElement>("#viewport")!;
  const status = document.querySelector<HTMLOutputElement>("#status")!;
  const selection = document.querySelector<HTMLOutputElement>("#selection")!;
  const edit = document.querySelector<HTMLButtonElement>("#edit")!;
  const save = document.querySelector<HTMLButtonElement>("#save")!;
  const form = document.querySelector<HTMLFormElement>("#dimensions")!;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#d9e0e5");
  const camera = new THREE.PerspectiveCamera(40, host.clientWidth / Math.max(1, host.clientHeight), 0.05, 350);
  const query = new URLSearchParams(location.search);
  const library = query.get("library");
  const narrow = query.get("kit") === "narrow-stepped";
  const framed = query.get("kit") === "framed-window";
  if ((narrow || framed) && !library) throw Error("This kit needs a published model library.");
  const title = narrow ? "Narrow Stepped Midrise" : library && !framed ? "Model library" : "Framed Window Office";
  document.querySelector("header strong")!.textContent = title;
  document.title = title + " · StudioSpec";
  camera.position.set(28, narrow ? 32 : 21, narrow ? 43 : 36);
  const response = await fetch(library ?? "./starters/framed-office.prefab.json");
  if (!response.ok) throw Error(`Could not load office prefab (HTTP ${response.status}).`);
  const payload: unknown = await response.json();
  if (library && (!record(payload) || payload.format !== "studiospec-model-library" || payload.version !== 1 || !record(payload.models))) {
    throw Error("Invalid StudioSpec model library.");
  }
  const published: unknown = library && record(payload) ? payload.prefab : payload;
  checkPrefab(published);
  if (narrow && published.root.id !== "narrow-stepped-midrise") throw Error("This library does not contain a Narrow Stepped Midrise.");
  if (framed && published.root.id !== "framed-window") throw Error("This library does not contain a Framed Window Office.");
  const view = await openScene(null, { scene, camera, backend: "webgl", fixedMapTransforms: false,
    size: [host.clientWidth, host.clientHeight], graphics: { version: 1, quality: "low" } });
  host.append(view.canvas);
  view.canvas.setAttribute("aria-label", title + ", drag to orbit");
  const orbit = new OrbitControls(camera, view.canvas);
  orbit.target.set(0, narrow ? 14 : 9, 0);
  orbit.update();
  const resize = new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = host;
    if (w && h) {
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      view.resize(w, h);
      view.render();
    }
  });
  resize.observe(host);
  orbit.addEventListener("change", () => {
    active?.geometry.selectLods((bounds,distance,previous) => selectRepresentationLod(bounds,camera,host.clientHeight,2,previous,
      {kind:"distance",values:[0,distance]}));
    view.render();
  });
  const ground = new THREE.Mesh(new THREE.BoxGeometry(80, 0.1, 80), new THREE.MeshStandardMaterial({ color: "#b8bab7" }));
  ground.position.y = -0.05;
  ground.receiveShadow = true;
  scene.add(ground);

  let active: { geometry: BoxScene; world: World; group: THREE.Scene; prefab: Prefab } | undefined;
  const templates = new Map<string, THREE.Object3D>();
  let session: ObjectEdit | undefined;
  let closed = false;
  let selectedPath = "";
  const pick = new THREE.Raycaster();
  view.canvas.addEventListener("dblclick", event => {
    const rect = view.canvas.getBoundingClientRect();
    pick.setFromCamera(new THREE.Vector2(2 * (event.clientX - rect.left) / rect.width - 1,
      1 - 2 * (event.clientY - rect.top) / rect.height), camera);
    const hit = pick.intersectObjects(scene.children, true).find(({object}) => {
      for (let node: THREE.Object3D | null = object; node; node = node.parent) if (!node.visible) return false;
      return true;
    });
    let object: THREE.Object3D | null = hit?.object ?? null;
    while (object && !active?.world.get(object.name)) object = object.parent;
    selectedPath = object?.name ?? "";
    selection.hidden = !selectedPath;
    selection.value = selectedPath;
  });
  function install(prefab: Prefab) {
    const group = new THREE.Scene();
    const geometry = new BoxScene(group);
    const world = new World(new Map(geometry.providers).set("render.model", modelProvider(geometry, templates)));
    try {
      world.spawn("office", prefab);
      geometry.sync();
    } catch (error) {
      world.dispose();
      geometry.dispose();
      throw error;
    }
    const old = active;
    active = { world, geometry, group, prefab };
    old?.group.removeFromParent();
    scene.add(group);
    old?.world.dispose();
    old?.geometry.dispose();
    if (selectedPath && !active.world.get(selectedPath)) { selectedPath = ""; selection.hidden = true; }
    const sphere = new THREE.Box3().setFromObject(group).getBoundingSphere(new THREE.Sphere());
    if (sphere.radius > 0) {
      const direction = camera.position.clone().sub(orbit.target).normalize();
      const fov = THREE.MathUtils.degToRad(camera.fov / 2);
      const angle = Math.min(fov, Math.atan(Math.tan(fov) * camera.aspect));
      orbit.target.copy(sphere.center);
      camera.position.copy(sphere.center).addScaledVector(direction, 1.06 * sphere.radius / Math.sin(angle));
      orbit.update();
    }
    view.render();
  }

  function dispose() {
    closed = true;
    session?.cancel();
    resize.disconnect();
    orbit.dispose();
    active?.world.dispose();
    active?.geometry.dispose();
    active?.group.removeFromParent();
    ground.removeFromParent();
    ground.geometry.dispose();
    ground.material.dispose();
    view.dispose();
  }
  window.addEventListener("pagehide", dispose, { once: true });
  const mounted = new Map<string, Promise<THREE.Object3D>>();
  const store = new THREE.Group();
  async function prepare(prefab: Prefab, signal?: AbortSignal) {
    if (library && record(payload) && record(payload.models)) {
      for (const key of modelSources(prefab).keys()) {
        signal?.throwIfAborted();
        if (templates.has(key)) continue;
        const file = payload.models[key];
        if (typeof file !== "string" || !/^[a-f0-9]{64}\.glb$/.test(file)) throw Error("Missing prepared model " + key);
        const promise = mounted.get(file) ?? view.loadAsset(new URL(file, response.url), {parent:store}).then(handle => handle.model);
        mounted.set(file,promise);
        try { templates.set(key, await promise); } catch (error) { mounted.delete(file); throw error; }
      }
    }
  }
  try {
    await prepare(published);
    install(published);
  } catch (error) { dispose(); throw error; }
  status.value = "Published office · Drag to orbit";
  edit.disabled = save.disabled = false;
  edit.hidden = !!library && !narrow && !framed;
  let roofUnit = "equipment";
  let door = "none", seed = 0;
  let lod = "terminal", lodDistance = 150;
  const collidable = published.root.children?.some(child => child.id === "collision") ?? false;
  if (narrow) {
    for (const id of ["width", "depth"]) document.querySelector<HTMLInputElement>("#" + id)!.closest("label")!.hidden = true;
    const course = published.root.children?.find(child => child.id === "upper-course")?.components?.find(c => c.type === "render.model");
    const floors = document.querySelector<HTMLInputElement>("#floors")!;
    floors.min = "3"; floors.removeAttribute("max");
    floors.value = String(readModel(course?.config ?? {}).repeat?.count ?? 1);
    const shells = document.querySelector<HTMLSelectElement>("#shell")!;
    shells.querySelector('[value="ground-access"]')?.remove();
    shells.value = published.root.children?.some(c => c.id === "ground-podium") ? "solid" : "upper-storeys";
    // An upper-storeys-only library omits the podium templates.
    if (shells.value === "upper-storeys") shells.querySelector('[value="solid"]')?.remove();
    const roof = published.root.children?.find(child => child.id === "roof-main-unit")?.components?.find(c => c.type === "render.model");
    if (readModel(roof?.config ?? {}).src.includes("/paired-roof-vents.")) roofUnit = "paired-vents";
  }
  if (framed) {
    const parts = published.root.children ?? [];
    const model = (id: string) => parts.find(p => p.id === id)?.components?.[0]?.config;
    const deck = readModel(model("roof-deck") ?? {}).parameters;
    const floors = parts.filter(node => /^office-\d+-frame$/.test(node.id)).length;
    document.querySelector<HTMLInputElement>("#floors")!.value = String(floors);
    document.querySelector<HTMLInputElement>("#width")!.value = (Number(deck.width) - 0.05).toFixed(2);
    document.querySelector<HTMLInputElement>("#depth")!.value = (Number(deck.depth) - 0.05).toFixed(2);
    lod = model("terminal-shell") ? "terminal" : "street-courses";
    lodDistance = Number(published.root.components?.find(c => c.type === "render.lod")?.config?.distance);
    const shell = document.querySelector<HTMLSelectElement>("#shell")!;
    shell.value = model("entry-lobby") ? "solid" : model("foundation") ? "ground-access" : "upper-storeys";
    if (readModel(model("roof-main-unit") ?? {}).src.includes("/paired-roof-vents.")) roofUnit = "paired-vents";
    if (shell.value === "ground-access" && model("storefront-pivot-leaves")) {
      door = readModel(model("storefront-pivot-leaves")!).src.includes("pivot-open.") ? "open" : "closed";
    }
    seed = model("entry-recessed-drain") ? 1 : 0;
  }
  edit.onclick = async () => {
    edit.disabled = true;
    try {
      const { BuildRegistry, ObjectEdit } = await import("../studiospec/src/build.ts");
      const [id, build] = narrow
        ? await import("../plugins/buildings/narrow-stepped.ts").then(m => [m.narrowSteppedGenerator, m.buildNarrowStepped] as const)
        : framed ? await import("../plugins/buildings/framed-window.ts").then(m => [m.framedWindowGenerator,m.buildFramedWindow] as const)
        : await import("../plugins/buildings/framed-office.ts").then(m => [m.framedOfficeGenerator, m.buildFramedOffice] as const);
      if (closed) return;
      const lobby = published.root.children?.find(child => child.id === "interior")?.children?.[0];
      session = new ObjectEdit(new BuildRegistry(new Map([[id, async input => {
        const prefab = build(input);
        await prepare(prefab,input.signal);
        return prefab;
      }]])));
      edit.hidden = true;
      form.hidden = false;
      status.value = "Construction plugin ready";
      form.onsubmit = async event => {
        event.preventDefault();
        const parameters = Object.fromEntries(["width", "depth", "floors"].map(key =>
          [key, document.querySelector<HTMLInputElement>(`#${key}`)!.valueAsNumber]));
        try {
          const shell = document.querySelector<HTMLSelectElement>("#shell")!.value;
          const context = shell === "ground-access" && lobby
            ? { interior: { format: "studiospec-prefab", version: 1, root: lobby } } : {};
          const values = narrow ? { floors: parameters.floors, shell, roofUnit, collidable }
            : framed ? { ...parameters,shell,roofUnit,collidable,lod,lodDistance,door:shell === "ground-access" ? door : "none" } : { ...parameters, shell };
          await session!.update({ generator: id, parameters: values, context, seed }, install);
          status.value = "Building and collision updated · Navigation requires a new bake";
        } catch (error) {
          if (!(error instanceof DOMException && error.name === "AbortError")) status.value = String(error);
        }
      };
    } catch (error) {
      status.value = String(error);
      edit.disabled = false;
    }
  };
  save.onclick = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(active!.prefab)], { type: "application/json" }));
    link.download = (active!.prefab.root.id || "office") + ".prefab.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  };
}
openOffice().catch(error => { document.querySelector<HTMLOutputElement>("#status")!.value = String(error); });
