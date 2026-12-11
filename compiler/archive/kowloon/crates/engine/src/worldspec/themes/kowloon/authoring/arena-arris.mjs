import * as THREE from "three";
import { screenArrisPackedGlsl } from "../../../../../../../adapters/three/src/lighting/materialLook.generated.ts";

/** Read ordinary map bytes and pack the stored half-float arris on the same device. */
export function openArenaArrisReadback(renderer, width, height, padding) {
  const target = new THREE.WebGLRenderTarget(width, height, {
    depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
  });
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: { properties: { value: null }, signedArris: { value: null }, padding: { value: padding } },
    vertexShader: "in vec3 position; void main() { gl_Position = vec4(position, 1.0); }",
    fragmentShader: screenArrisPackedGlsl,
  });
  const geometry = new THREE.PlaneGeometry(2, 2), scene = new THREE.Scene(), camera = new THREE.Camera();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  return {
    read(bake) {
      const { width, height, baseColor, normal } = bake;
      const read = source => {
        const pixels = new Uint8Array(width * height * 4);
        renderer.readRenderTargetPixels(source, 0, 0, width, height, pixels);
        return pixels;
      };
      material.uniforms.properties.value = bake.properties;
      material.uniforms.signedArris.value = bake.emissive;
      material.uniformsNeedUpdate = true;
      target.viewport.set(0, 0, width, height);
      const previous = renderer.getRenderTarget(), clear = renderer.autoClear;
      try {
        renderer.autoClear = false;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        return { baseColor: read(baseColor.renderTarget), normal: read(normal.renderTarget), properties: read(target) };
      } finally {
        renderer.setRenderTarget(previous);
        renderer.autoClear = clear;
      }
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      target.dispose();
    },
  };
}
