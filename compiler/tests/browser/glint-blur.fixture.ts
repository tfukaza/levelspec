import { DataTexture, FloatType, LinearSRGBColorSpace, Mesh, NearestFilter, NoBlending, OrthographicCamera, PlaneGeometry, RenderTarget, Scene } from "three";
import { MeshBasicNodeMaterial, WebGPUBackend, WebGPURenderer } from "three/webgpu";
import { texture, uv, vec4 } from "three/tsl";
import { glintBlurEffect, glintLayer, keepSharpLayer } from "../../adapters/three/src/core/glintBlur.webgpu.ts";
import { WebGpuPost } from "../../adapters/three/src/core/post.webgpu.ts";
import { withMaterialScreenLayers } from "../../adapters/three/src/core/screenLayers.webgpu.ts";

/** Read the real HDR recomposition before encoding, at even, odd and single-pixel sizes. */
export async function validateGlintBlur() {
  const renderer = new WebGPURenderer({ samples: 0 });
  try {
    await renderer.init();
    renderer.outputColorSpace = LinearSRGBColorSpace;
    const backend = renderer.backend as WebGPUBackend & { device: GPUDevice };
    if (!backend.isWebGPUBackend) throw Error("The glint experiment requires WebGPU.");
    const receipts = [];
    for (const [width, height] of [[32, 24], [31, 23], [1, 1]]) {
      const data = new Uint8Array(width * height * 4);
      const source = new DataTexture(data, width, height);
      source.minFilter = source.magFilter = NearestFilter;
      const material = new MeshBasicNodeMaterial({ toneMapped: false, transparent: true, blending: NoBlending });
      const paint = texture(source, uv());
      material.colorNode = paint.rgb;
      material.opacityNode = paint.a;
      const setup = material.setup.bind(material);
      const layers = new Map([[glintLayer, vec4(paint.rgb, 1)]]);
      material.setup = builder => withMaterialScreenLayers(material, builder, layers, () => setup(builder));
      const geometry = new PlaneGeometry(2, 2);
      const scene = new Scene().add(new Mesh(geometry, material));
      const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
      camera.position.z = 1;
      const target = new RenderTarget(width, height, { type: FloatType, depthBuffer: false });
      const post = new WebGpuPost(renderer, scene, camera, 1);
      renderer.setSize(width, height);
      renderer.setRenderTarget(target);
      const draw = async (amount: number) => {
        const draws: { kind: string; size?: [number, number]; layers?: string[] }[] = [];
        const native = renderer.render;
        renderer.render = function(object, camera) {
          const active = this.getRenderTarget();
          draws.push({ kind: object === scene ? "scene" : object.name,
            size: active && [active.width, active.height] || undefined,
            layers: active?.textures.map(texture => texture.name) });
          return native.call(this, object, camera);
        };
        backend.device.pushErrorScope("validation");
        try {
          post.use(amount === 0 ? { name: "glintBlur", hdr: color => color } : glintBlurEffect(amount, true)).render();
          const raw = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
          const values = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / Float32Array.BYTES_PER_ELEMENT);
          return { values: values.slice(), draws };
        } finally {
          renderer.render = native;
          const error = await backend.device.popErrorScope();
          if (error) throw Error(error.message);
        }
      };
      try {
        for (const field of ["constant", "corner", "interior"] as const) {
          for (let i = 0; i < data.length; i += 4) data.set([0, 0, 0, 153], i);
          if (field === "constant") for (let i = 0; i < data.length; i += 4) data.set([127, 66, 43], i);
          else data.set([217, 121, 49], field === "corner" ? 0 : 4 * (Math.floor(height / 2) * width + Math.floor(width / 2)));
          source.needsUpdate = true;
          const before = await draw(0);
          const after = await draw(.8);
          if (before.values[3] <= 0 || before.values[3] >= 1) throw Error("Expected a source alpha suitable for comparing coverage.");
          const total = [0, 0, 0], spread = [0, 0, 0];
          let maximum = 0;
          for (let i = 0; i < before.values.length; i += 4) {
            if (before.values[i + 3] !== after.values[i + 3]) throw Error(`Glint blur changed alpha at ${i / 4}.`);
            for (let c = 0; c < 3; c++) {
              total[c] += before.values[i + c];
              spread[c] += after.values[i + c];
              maximum = Math.max(maximum, Math.abs(before.values[i + c] - after.values[i + c]));
            }
          }
          const error = Math.max(...total.map((value, c) => Math.abs(value - spread[c]) / value));
          if (!Number.isFinite(error) || error > .002) throw Error(`Lost ${error} of ${field} radiance at ${width}×${height}.`);
          if (field === "constant" ? maximum > .001 : width > 1 && maximum < .1) throw Error(`Unexpected ${field} blur response ${maximum}.`);
          const scenes = after.draws.filter(draw => draw.kind === "scene");
          const passes = after.draws.filter(draw => draw.kind.startsWith("Glint blur "));
          if (scenes.length !== 1 || !scenes[0].layers?.includes(keepSharpLayer) || passes.length !== 2 ||
              passes.some(pass => pass.size?.[0] !== Math.ceil(width / 2) || pass.size[1] !== Math.ceil(height / 2))) {
            throw Error(`Glint blur did not share one scene pass and two half-size passes: ${JSON.stringify(after.draws)}.`);
          }
          receipts.push({ width, height, field, relativeEnergyError: error, maximum });
        }
      } finally {
        post.dispose();
        renderer.setRenderTarget(null);
        target.dispose();
        geometry.dispose();
        material.dispose();
        source.dispose();
      }
    }
    return receipts;
  } finally {
    if (renderer.initialized) await renderer.dispose();
  }
}
