import init, { Authoring } from "../../generated/wasm/superspec_wasm.js";
import { WebGpuMaterialBake, type ComputeBakeUpload } from "../../browser/renderer/material-bake.webgpu.ts";

export interface ColorBakeReference {
  shader: string;
  frames: { request: Record<string, unknown>; width: number; height: number; samples: number; fields: number;
    settings: number[]; values: number[]; nativePrepareMs: number; nativeColorMs: number }[];
}

export interface DeliveredReceiver {
  project: Record<string, unknown>;
  mesh: string;
  model: string;
}

export function readUpload(compiler: Authoring, reply: string): ComputeBakeUpload & {
  atlasKey: string; sampleKey: string; fieldFormats: NonNullable<ComputeBakeUpload["fieldFormats"]>;
} {
  const result = JSON.parse(reply);
  if (!result.success) throw Error(JSON.stringify(result.diagnostics));
  return { ...result, samples: compiler.compute_bake_samples(), settings: compiler.compute_bake_settings(),
    fields: Array.from({ length: result.fields as number }, (_, index) => compiler.compute_bake_field(index)) };
}

export async function portableMap(glb: Uint8Array, mesh: string, role: "baseColorTexture" | "metallicRoughnessTexture", width: number, height: number) {
  const header = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonBytes = header.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonBytes)));
  const node = json.nodes.find((node: { extras?: { meshId?: string } }) => node.extras?.meshId === mesh);
  const primitive = json.meshes[node.mesh].primitives[0];
  const material = json.materials[primitive.material];
  const image = json.images[json.textures[material.pbrMetallicRoughness[role].index].source];
  if (image.mimeType !== "image/png") throw Error("The CPU publisher did not emit the receiver's PNG.");
  const view = json.bufferViews[image.bufferView];
  const start = 28 + jsonBytes + (view.byteOffset ?? 0);
  const png = glb.subarray(start, start + view.byteLength) as Uint8Array<ArrayBuffer>;
  const bitmap = await createImageBitmap(new Blob([png]), { colorSpaceConversion: "none" });
  try {
    if (bitmap.width !== width || bitmap.height !== height) throw Error("Compute and publication used different atlases.");
    const ctx = new OffscreenCanvas(width, height).getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, width, height).data;
  } finally { bitmap.close(); }
}

export async function compareColorBake(reference: ColorBakeReference, delivered: DeliveredReceiver) {
  await init();
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter || adapter.info.isFallbackAdapter) throw Error("The material compute bake requires a hardware WebGPU adapter.");
  const device = await adapter.requestDevice();
  const compiler = new Authoring();
  const gpu = new WebGpuMaterialBake(device);
  const upload = (reply: string) => readUpload(compiler, reply);
  try {
    const frames = [];
    for (const [index, expected] of reference.frames.entries()) {
      const start = performance.now();
      const request = JSON.stringify(expected.request);
      const result = upload(compiler.stage_color_bake(request, index * 2 + 1));
      const { samples, settings, fields } = result;
      const prepareMs = performance.now() - start;
      const sameContract = result.source === reference.shader && result.width === expected.width && result.height === expected.height &&
        samples.length === expected.samples && fields.length === expected.fields &&
        settings.length === expected.settings.length && settings.every((value, at) => value === expected.settings[at]);
      const { values: color, ...timing } = await gpu.run(result);
      const cpuStarted = performance.now();
      const cpu = JSON.parse(compiler.bake_fields(request, index * 2 + 2, '["finalColor"]'));
      if (!cpu.success) throw Error(JSON.stringify(cpu.diagnostics));
      const cpuColor = compiler.field_texels(0);
      const wasmCpuMs = performance.now() - cpuStarted;
      let largestDifference = 0;
      if (color.length !== expected.values.length) throw Error("The GPU color plane has a different atlas size.");
      if (cpuColor.length !== color.length) throw Error("The CPU and GPU colors have different atlas sizes.");
      for (let i = 0; i < color.length; i++) {
        if (!Number.isFinite(color[i])) throw Error(`Nonfinite color at channel ${i}.`);
        if (cpuColor[i] !== Math.fround(expected.values[i])) throw Error(`Native and Wasm CPU color differ at channel ${i}.`);
        largestDifference = Math.max(largestDifference, Math.abs(color[i] - cpuColor[i]));
      }
      frames.push({ sameContract, texels: color.length / 4, largestDifference, prepareMs, wasmCpuMs, ...timing, pipelines: gpu.compiled });
    }
    compiler.set_asset("test-scene.glb", Uint8Array.from(atob(delivered.model), value => value.charCodeAt(0)));
    const project = JSON.stringify(delivered.project);
    const published = compiler.export_project(project, 10, false);
    const opened = JSON.parse(compiler.open_project_fields(project, 11));
    if (!opened.success) throw Error(JSON.stringify(opened.diagnostics));
    const receiver = upload(compiler.stage_open_project_color_bake(delivered.mesh, 12));
    const { values: color } = await gpu.run(receiver);
    const bytes = await portableMap(published, delivered.mesh, "baseColorTexture", receiver.width, receiver.height);
    const stride = receiver.samples.length / (receiver.width * receiver.height);
    let worstEncoded = 0, coveredTexels = 0;
    const colorAudit: number[] = [];
    for (let pixel = 0; pixel < color.length / 4; pixel++) {
      if (!receiver.samples[pixel * stride]) continue;
      coveredTexels++;
      if (pixel % 37 === 0 && colorAudit.length < 6) colorAudit.push(pixel);
      for (let channel = 0; channel < 3; channel++) {
        const at = pixel * 4 + channel;
        const c = color[at];
        const srgb = Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
        worstEncoded = Math.max(worstEncoded, Math.abs(srgb - bytes[at]));
      }
    }
    const checkedColor = JSON.parse(compiler.read_open_project_sample_bytes(delivered.mesh, 12, "baseColor",
      receiver.sampleKey, Uint32Array.from(colorAudit)));
    if (!checkedColor.success) throw Error(JSON.stringify(checkedColor.diagnostics));
    const colorBytes = colorAudit.flatMap(pixel => [...bytes.subarray(pixel * 4, pixel * 4 + 3)]);
    if (checkedColor.bytes.length !== colorBytes.length || !colorBytes.every((byte, at) => checkedColor.bytes[at] === byte))
      throw Error("Audited packed color differs from its CPU publication.");
    const colorPipelines = gpu.compiled;
    const started = performance.now();
    const packed = upload(compiler.stage_open_project_compute_bake(delivered.mesh, 13, "properties"));
    if (packed.output !== "properties") throw Error("The checked property output was not staged.");
    if (!packed.fieldFormats.includes("r32float") || !packed.fieldFormats.includes("rg32float") || packed.fieldFormats.includes("rgba32float"))
      throw Error("The scalar and paired property fields must bind without unused lanes.");
    const prepareMs = performance.now() - started;
    const { values, properties, ...propertiesTiming } = await gpu.run(packed);
    const { values: repeated, properties: repeatedBytes, ...warmPropertiesTiming } = await gpu.run(packed);
    if (!properties || !repeatedBytes) throw Error("The property dispatch did not pack its data channels.");
    const propertyPixels = await portableMap(published, delivered.mesh, "metallicRoughnessTexture", packed.width, packed.height);
    const cpuStarted = performance.now();
    const evaluated = JSON.parse(compiler.bake_open_project_fields(14, delivered.mesh, '["finalRoughness", "finalMetalness"]'));
    if (!evaluated.success) throw Error(JSON.stringify(evaluated.diagnostics));
    const cpuRoughness = compiler.field_texels(0), cpuMetalness = compiler.field_texels(1);
    const wasmCpuMs = performance.now() - cpuStarted;
    const propertyStride = packed.samples.length / (packed.width * packed.height);
    const property = { coveredTexels: 0, largestDifference: 0, worstEncoded: 0, pipelines: gpu.compiled - colorPipelines,
      prepareMs, wasmCpuMs, ...propertiesTiming, warmPropertiesTiming };
    if ([repeated, cpuRoughness, cpuMetalness, propertyPixels].some(values => values.length !== color.length))
      throw Error("Property bakes have different receiver layouts.");
    for (let pixel = 0; pixel < values.length / 4; pixel++) {
      const at = pixel * 4;
      if (!packed.samples[pixel * propertyStride]) continue;
      property.coveredTexels++;
      property.largestDifference = Math.max(property.largestDifference, Math.abs(cpuRoughness[at] - values[at + 1]), Math.abs(cpuMetalness[at] - values[at + 2]));
      for (let channel = at; channel < at + 4; channel++) {
        if (values[channel] !== repeated[channel] || properties[channel] !== repeatedBytes[channel])
          throw Error("The warm property dispatch changed a texel.");
        property.worstEncoded = Math.max(property.worstEncoded, Math.abs(properties[channel] - propertyPixels[channel]));
      }
    }
    const pending = JSON.parse(compiler.stage_open_project_color_bake(delivered.mesh, 15));
    const cpu = JSON.parse(compiler.bake_open_project_fields(16, delivered.mesh, '["finalColor"]'));
    if (!pending.success || !cpu.success) throw Error("Could not prepare the recovery case.");
    const bad = JSON.parse(compiler.stage_color_bake("{}", 100));
    const failureClearsUpload = !bad.success && !compiler.color_bake_samples().length &&
      !compiler.color_bake_settings().length && !compiler.color_bake_field(0).length;
    const failurePreservesCpu = compiler.field_texels(0).length === color.length;
    const worn = "compute-wear.material.ts", stained = "compute-stain.material.ts";
    const materials = (delivered.project.materials as Record<string, unknown>[]).map(material => ({
      ...material, layers: [{ entry: worn }, { entry: stained }],
    }));
    const weathered = JSON.stringify({ ...delivered.project, materials, modules: {
      ...(delivered.project.modules as Record<string, string>),
      [worn]: `import { defineLayer } from "@superspec/material/v1";
export default defineLayer({ coverage: 0.25, roughness: 0.75 });`,
      [stained]: `import { defineLayer, vec3 } from "@superspec/material/v1";
export default defineLayer({ coverage: 0.25, baseColor: vec3(0.1) });`,
    } });
    const weatheredGlb = compiler.export_project(weathered, 101, false);
    const layersReady = JSON.parse(compiler.open_project_fields(weathered, 102));
    if (!layersReady.success) throw Error(JSON.stringify(layersReady.diagnostics));
    const roughness = upload(compiler.stage_open_project_compute_bake(delivered.mesh, 103, "roughness"));
    const metalness = upload(compiler.stage_open_project_compute_bake(delivered.mesh, 104, "metalness"));
    const layerPipelines = gpu.compiled;
    const audit: number[] = [];
    const layerStride = roughness.samples.length / (roughness.width * roughness.height);
    for (let pixel = 0; pixel < roughness.width * roughness.height && audit.length < 6; pixel += 27) {
      if (roughness.samples[pixel * layerStride]) audit.push(pixel);
    }
    let audited = 0;
    const joined = await gpu.runPropertyPasses(roughness, metalness, {
      roughness: Uint32Array.from(audit),
      async read(output, sampleKey, points) {
        const reply = JSON.parse(compiler.read_open_project_property_samples(delivered.mesh, 105, output, sampleKey, points));
        if (!reply.success) throw Error(JSON.stringify(reply.diagnostics));
        audited += reply.samples.length;
        return Uint8Array.from(reply.samples.flat());
      },
    });
    const publishedLayers = await portableMap(weatheredGlb, delivered.mesh, "metallicRoughnessTexture", roughness.width, roughness.height);
    let layeredCovered = 0, layeredDiffers = 0, largestLayerDifference = 0;
    for (let at = 0; at < joined.properties.length; at += 4) {
      layeredCovered += Number(joined.properties[at + 3] > 0);
      layeredDiffers += Number(joined.properties[at + 1] !== properties[at + 1]);
      for (let channel = 0; channel < 4; channel++)
        largestLayerDifference = Math.max(largestLayerDifference, Math.abs(joined.properties[at + channel] - publishedLayers[at + channel]));
    }
    const rejectedAtlas = await gpu.runPropertyPasses(roughness, { ...metalness, atlasKey: "0".repeat(64) })
      .then(() => false, (error: Error) => error.message.includes("same checked atlas"));
    const rowStart = Math.floor(roughness.height / 3), rowCount = Math.floor(roughness.height / 2);
    const roughRows = upload(compiler.stage_open_project_compute_bake_rows(delivered.mesh, 106, "roughness", rowStart, rowCount));
    const metalRows = upload(compiler.stage_open_project_compute_bake_rows(delivered.mesh, 107, "metalness", rowStart, rowCount));
    const rowStride = roughRows.samples.length / (roughRows.width * rowCount);
    const rowTexel = roughRows.samples.findIndex((value, lane) => lane % rowStride === 0 && value !== 0) / rowStride;
    if (!Number.isInteger(rowTexel) || rowTexel < 0) throw Error("The sample window has no covered texel.");
    let windowIndexed = false;
    const partial = await gpu.runPropertyPasses(roughRows, metalRows, {
      roughness: Uint32Array.of(rowTexel),
      async read(output, sampleKey, texels) {
        windowIndexed = texels[0] === rowStart * roughness.width + rowTexel;
        const reply = JSON.parse(compiler.read_open_project_property_samples(delivered.mesh, 108, output, sampleKey, texels));
        if (!reply.success) throw Error(JSON.stringify(reply.diagnostics));
        return Uint8Array.from(reply.samples.flat());
      },
    });
    const windowExact = partial.properties.every((value, at) => value === joined.properties[rowStart * roughness.width * 4 + at]);
    const rejectedRows = await gpu.runPropertyPasses(roughRows, { ...metalRows, rowStart: rowStart + 1 })
      .then(() => false, (error: Error) => error.message.includes("same checked atlas"));
    return { frames, adapter: adapter.info.description, vendor: adapter.info.vendor,
      delivered: { worstEncoded, coveredTexels, auditedColors: colorAudit.length,
        pipelines: colorPipelines, width: receiver.width, height: receiver.height }, property,
      layered: { layeredCovered, layeredDiffers, largestLayerDifference, rejectedAtlas, audited,
        windowExact, windowIndexed, rejectedRows, pipelines: gpu.compiled - layerPipelines },
      failureClearsUpload, failurePreservesCpu };
  } finally {
    compiler.free();
    device.destroy();
  }
}
