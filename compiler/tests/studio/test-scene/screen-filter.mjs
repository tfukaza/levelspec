import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = name => readFile(new URL(`../../../crates/asset-kernels/src/materialspec/look_shader/screen_kuwahara.${name}`, import.meta.url), "utf8");

/** Distinct colors on opposite sides of a subpixel tap expose any foreign receiver in the filter. */
export async function checkKuwaharaBoundary(page) {
  const [glsl, wgsl] = await Promise.all([source("glsl"), source("wgsl")]);
  const output = await page.evaluate(async ({ glsl, wgsl }) => {
    const width = 9, height = 8;
    const colors = new Uint8Array(width * height * 4), mask = new Uint8Array(colors.length);
    const probes = [[3, 1], [5, 1], [3, 6]];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = 4 * (y * width + x);
      colors.set(x < 5 ? [x < 2 ? 0 : x === 2 ? 255 : 128, 0, 0, 255] : [0, 255, 0, 255], at);
      if (x < 5) mask.set([64, 96, 255, x === 3 && y === 6 ? 128 : 255], at);
    }

    const gl = new OffscreenCanvas(width, height).getContext("webgl2", { antialias: false });
    const compile = (type, text) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      return shader;
    };
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, `#version 300 es
      in vec2 p; out vec2 vUv;
      void main() { gl_Position = vec4(p, 0.0, 1.0); vUv = p * .5 + .5; }`));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float;
      out vec4 color;
      #define texture2D texture
      #define varying in
      #define gl_FragColor color
      ${glsl}`));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const buffer = gl.createBuffer(), where = gl.getAttribLocation(program, "p");
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, Float32Array.of(-1, -1, 1, -1, -1, 1, 1, 1), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(where);
    gl.vertexAttribPointer(where, 2, gl.FLOAT, false, 0, 0);
    for (const [index, name, data, filter] of [[0, "tDiffuse", colors, gl.LINEAR], [1, "tMask", mask, gl.NEAREST]]) {
      gl.activeTexture(gl.TEXTURE0 + index);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform1i(gl.getUniformLocation(program, name), index);
    }
    gl.uniform2f(gl.getUniformLocation(program, "texel"), 1.4 / width, 1.4 / height);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const webgl = probes.map(([x, y]) => {
      const pixel = new Uint8Array(4);
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return [...pixel];
    });

    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw Error("The Kuwahara boundary check requires WebGPU.");
    const device = await adapter.requestDevice();
    const textures = [colors, mask].map(data => {
      const texture = device.createTexture({ size: [width, height], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      device.queue.writeTexture({ texture }, data, { bytesPerRow: width * 4 }, [width, height]);
      return texture;
    });
    const sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });
    const size = probes.length * 16;
    const result = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readback = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const code = `${wgsl}
        @group(0) @binding(0) var color: texture_2d<f32>;
        @group(0) @binding(1) var linear: sampler;
        @group(0) @binding(2) var materials: texture_2d<f32>;
        @group(0) @binding(3) var<storage, read_write> results: array<vec4f>;
        @compute @workgroup_size(1) fn probe(@builtin(global_invocation_id) id: vec3u) {
          let points = array<vec2f, ${probes.length}>(${probes.map(([x, y]) => `vec2f(${x}.5, ${y}.5)`).join(", ")});
          results[id.x] = msScreenKuwahara(color, linear, materials, points[id.x] / vec2f(${width}, ${height}), vec2f(1.4) / vec2f(${width}, ${height}));
        }`;
      const module = device.createShaderModule({ code });
      const pipeline = await device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: "probe" } });
      const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: textures[0].createView() }, { binding: 1, resource: sampler },
        { binding: 2, resource: textures[1].createView() }, { binding: 3, resource: { buffer: result } },
      ] });
      const encoder = device.createCommandEncoder();
      const dispatch = encoder.beginComputePass();
      dispatch.setPipeline(pipeline);
      dispatch.setBindGroup(0, bind);
      dispatch.dispatchWorkgroups(probes.length);
      dispatch.end();
      encoder.copyBufferToBuffer(result, 0, readback, 0, size);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const floats = new Float32Array(readback.getMappedRange());
      const webgpu = probes.map((_, index) => Array.from(floats.subarray(index * 4, (index + 1) * 4), value => Math.round(value * 255)));
      return { webgl, webgpu };
    } finally { device.destroy(); }
  }, { glsl, wgsl });

  for (const pixels of Object.values(output)) assert.deepEqual(pixels, [[128, 0, 0, 255], [0, 255, 0, 255], [128, 0, 0, 255]]);
}
