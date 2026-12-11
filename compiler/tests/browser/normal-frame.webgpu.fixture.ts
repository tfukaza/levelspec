import * as THREE from "three";
import { WebGPUBackend, WebGPURenderer } from "three/webgpu";
import { normalView, vec4 } from "three/tsl";
import { applyWorldSpecMaterial } from "../../adapters/three/src/worldSpecMaterials.ts";
import { WebGpuDresser } from "../../adapters/three/src/webgpu/dresser.ts";
import { foliageCrownPatch } from "../../adapters/three/src/webgpu/foliageCrown.ts";
import { worldSpecMaterialPatch } from "../../adapters/three/src/webgpu/worldSpecMaterials.ts";

/** Read the view normal after the actual adapter material consumes a chart on UV1. */
export async function normalFrameReference() {
  const webgl = new THREE.WebGLRenderer();
  const webgpu = new WebGPURenderer({ antialias: false });
  const glTarget = new THREE.WebGLRenderTarget(4, 4, { type: THREE.FloatType });
  const gpuTarget = new THREE.RenderTarget(4, 4, { type: THREE.FloatType });
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 3;
  const texture = new THREE.DataTexture(new Uint8Array([167, 191, 231, 255]), 1, 1);
  texture.channel = 1;
  texture.repeat.set(0.6, 0.8);
  texture.rotation = 0.17;
  texture.needsUpdate = true;
  const packed = new THREE.DataTexture(new Uint8Array([167, 191]), 1, 1, THREE.RGFormat);
  packed.channel = 1;
  packed.repeat.copy(texture.repeat);
  packed.rotation = texture.rotation;
  packed.needsUpdate = true;
  const dresser = new WebGpuDresser(webgpu).add(worldSpecMaterialPatch()).add(foliageCrownPatch()).add({
    name: "capture-mapped-normal", applies: () => true,
    dress({ node }) { node.outputNode = vec4(normalView.mul(0.5).add(0.5), 1); },
  });
  const draws = [];
  try {
    await webgpu.init();
    if (!(webgpu.backend as WebGPUBackend).isWebGPUBackend) throw new Error("Normal-frame readback requires WebGPU.");
    const device = (webgpu.backend as WebGPUBackend).device;
    webgl.setRenderTarget(glTarget);
    webgpu.setRenderTarget(gpuTarget);
    for (const [name, aspect, carrier, normalMap, side, reverse, crown = false, tangent = false] of [
      ["legacy", 0.35, true, texture, THREE.FrontSide, false],
      ["material", 0.35, { aspect: 0.35 }, texture, THREE.FrontSide, false],
      ["unit", 1, { aspect: 1 }, texture, THREE.FrontSide, false],
      ["quantized legacy", 23000 / 65535, true, texture, THREE.FrontSide, false],
      ["packed", 0.35, { aspect: 0.35 }, packed, THREE.FrontSide, false],
      ["double-sided reverse face", 0.35, { aspect: 0.35 }, texture, THREE.DoubleSide, true],
      ["back face", 0.35, { aspect: 0.35 }, texture, THREE.BackSide, true],
      ["authored tangent", 0.35, { aspect: 0.35 }, texture, THREE.FrontSide, false, false, true],
      ["crown derivative reverse face", 1, undefined, packed, THREE.DoubleSide, true, true],
      ["crown named tangent reverse face", 1, undefined, texture, THREE.DoubleSide, true, true, true],
    ] as const) {
      const geometry = new THREE.PlaneGeometry(2, 2);
      const uv = geometry.getAttribute("uv");
      geometry.setAttribute("uv1", new THREE.Float32BufferAttribute(Array.from({ length: uv.count }, (_, i) =>
        [uv.getX(i), 0.7 * uv.getY(i)]).flat(), 2));
      if (tangent) geometry.setAttribute("tangent", new THREE.Float32BufferAttribute(
        Array.from({ length: uv.count }, () => [0.8, 0.6, 0, -1]).flat(), 4));
      if (carrier === true) {
        const input = name === "quantized legacy"
          ? new THREE.Uint16BufferAttribute(new Uint16Array(uv.count).fill(Math.round(aspect * 65535)), 1, true)
          : new THREE.Float32BufferAttribute(new Float32Array(uv.count).fill(aspect), 1);
        geometry.setAttribute("_ms_aspect", input);
      }
      const source = () => {
        const material = new THREE.MeshStandardMaterial({ normalMap, normalScale: new THREE.Vector2(0.9, 0.75), side });
        material.userData.materialSpecNormalFrame = carrier;
        if (crown) material.userData.foliageClusterNormals = true;
        return material;
      };
      const glMaterial = source();
      const glScene = new THREE.Scene();
      applyWorldSpecMaterial(glMaterial);
      const compile = glMaterial.onBeforeCompile;
      glMaterial.onBeforeCompile = function (shader, renderer) {
        compile.call(this, shader, renderer);
        shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", "gl_FragColor = vec4(normal * 0.5 + 0.5, 1.0);");
      };
      const glMesh = new THREE.Mesh(geometry, glMaterial);
      if (reverse) glMesh.rotation.y = Math.PI;
      glScene.add(glMesh);

      const gpuScene = new THREE.Scene();
      const gpuGeometry = geometry.clone();
      const mesh = new THREE.Mesh(gpuGeometry, source());
      mesh.rotation.copy(glMesh.rotation);
      gpuScene.add(mesh);
      dresser.dress(gpuScene);
      device.pushErrorScope("validation");
      try {
        webgl.render(glScene, camera);
        const gl = new Float32Array(4);
        webgl.readRenderTargetPixels(glTarget, 1, 2, 1, 1, gl);
        webgpu.render(gpuScene, camera);
        const gpu = await webgpu.readRenderTargetPixelsAsync(gpuTarget, 1, 1, 1, 1);
        if (!(gpu instanceof Float32Array)) throw new Error("Normal-frame readback requires float channels.");
        draws.push({ name, webgl: Array.from(gl), webgpu: Array.from(gpu.slice(0, 4)) });
      } finally {
        const validation = await device.popErrorScope();
        glMaterial.dispose();
        mesh.material.dispose();
        geometry.dispose();
        gpuGeometry.dispose();
        if (validation) throw new Error(validation.message);
      }
    }
    return draws;
  } finally {
    webgl.setRenderTarget(null);
    webgpu.setRenderTarget(null);
    glTarget.dispose();
    gpuTarget.dispose();
    texture.dispose();
    packed.dispose();
    webgl.dispose();
    webgpu.dispose();
  }
}
