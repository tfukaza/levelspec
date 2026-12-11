import { Box3, DataArrayTexture, Mesh, MeshStandardMaterial, OrthographicCamera, PlaneGeometry, Raycaster, Scene, Vector3, type Object3D } from "three";
import { openScene } from "../../../adapters/three/src/publishedScene.ts";

async function inspectWaterAttachments(backend: "webgl" | "webgpu") {
  const scene = new Scene(), camera = new OrthographicCamera(-5, 5, 2, -2, .1, 30);
  camera.position.set(0, 6, 2);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const url = (name: string) => new URL(name, document.baseURI);
  const view = await openScene(url("host.gltf"), { backend, scene, camera, size: [320, 128] });
  const receiver = new Mesh(new PlaneGeometry(1, 1), new MeshStandardMaterial());
  receiver.rotation.x = -Math.PI / 2;
  const original = receiver.material;
  function coverage(object: Object3D) {
    object.updateMatrixWorld(true);
    const center = new Box3().setFromObject(object).getCenter(new Vector3());
    const hit = new Raycaster(center.add(new Vector3(0, 4, 0)), new Vector3(0, -1, 0)).intersectObject(object, true)[0];
    if (!hit) throw Error("No top face in the attached water polygon.");
    return view.inspectLighting(hit)?.reflections;
  }
  try {
    const first = await view.loadAsset(url("water.glb"));
    const second = await view.loadAsset(url("water.glb"));
    second.model.position.x = 4;
    scene.add(receiver);
    const finish = await view.loadMaterial(url("finish.glb"), { selector: 0 });
    const binding = await finish.bind(receiver);
    const inside = coverage(first.model), outside = coverage(second.model), material = coverage(receiver);
    view.render();
    await view.waitForFrame();

    // Both props and the separately bound finish borrow the host's atlas.
    let disposedAtlases = 0;
    const dispose = DataArrayTexture.prototype.dispose;
    DataArrayTexture.prototype.dispose = function () { ++disposedAtlases; return dispose.call(this); };
    try { first.dispose(); binding.dispose(); finish.dispose(); }
    finally { DataArrayTexture.prototype.dispose = dispose; }
    second.model.position.x = 0;
    const moved = coverage(second.model);
    view.render();
    await view.waitForFrame();
    return { inside, outside, material, moved, mode: binding.mode, restored: receiver.material === original, disposedAtlases };
  } finally {
    scene.remove(receiver);
    receiver.geometry.dispose();
    original.dispose();
    await view.dispose();
  }
}
Object.assign(window, { inspectWaterAttachments });
