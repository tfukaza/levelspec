/// <reference types="@webgpu/types" />
import type { MaterialBakeFieldFormat, MaterialBakeOutput } from "../../generated/contracts/index.ts";

export interface ComputeBakeUpload {
  output: MaterialBakeOutput;
  source: string;
  width: number;
  height: number;
  rowStart?: number;
  atlasHeight?: number;
  atlasKey?: string;
  sampleKey?: string;
  workgroupEdge: number;
  samples: Float32Array<ArrayBuffer>;
  settings: Uint32Array<ArrayBuffer>;
  fields: Float32Array<ArrayBuffer>[];
  fieldFormats?: MaterialBakeFieldFormat[];
}

const components = { r32float: 1, rg32float: 2, rgba32float: 4 } as const satisfies Record<MaterialBakeFieldFormat, number>;

export function validComputeBakeOutput(output: unknown): output is MaterialBakeOutput {
  return output === "baseColor" || output === "properties" || output === "roughness" || output === "metalness";
}

export function validComputeBakeRows(rowStart: number, height: number, atlasHeight: number) {
  return [rowStart, height, atlasHeight].every(Number.isSafeInteger) && rowStart >= 0 && height > 0 && rowStart + height <= atlasHeight;
}

/** The audit selects local texels. Its CPU reader receives full-atlas coordinates. */
export interface PropertySampleAudit {
  roughness?: Uint32Array;
  metalness?: Uint32Array;
  read(output: "roughness" | "metalness", sampleKey: string, texels: Uint32Array): Promise<Uint8Array>;
}

/** Dispatch the Rust material pass over its checked atlas. Values are linear
 * floats. The publication path owns image encoding and fallback. */
export class WebGpuMaterialBake {
  private pipelines = new Map<string, Promise<GPUComputePipeline>>();

  constructor(private readonly device: GPUDevice) {}

  get compiled() { return this.pipelines.size; }

  /** Combine the two final channel producers of one prepared property map. */
  async runPropertyPasses(roughness: ComputeBakeUpload, metalness: ComputeBakeUpload, audit?: PropertySampleAudit) {
    if (roughness.output !== "roughness" || metalness.output !== "metalness" ||
        !roughness.atlasKey || roughness.atlasKey !== metalness.atlasKey ||
        roughness.width !== metalness.width || roughness.height !== metalness.height ||
        (roughness.rowStart ?? 0) !== (metalness.rowStart ?? 0) ||
        (roughness.atlasHeight ?? roughness.height) !== (metalness.atlasHeight ?? metalness.height)) {
      throw Error("MaterialSpec property passes require roughness and metalness from the same checked atlas.");
    }
    const rough = await this.run(roughness);
    const metal = await this.run(metalness);
    const properties = rough.properties!;
    const other = metal.properties!;
    for (let at = 0; at < properties.length; at += 4) {
      if (properties[at + 3] !== other[at + 3])
        throw Error(`MaterialSpec property passes disagree on atlas coverage at texel ${at / 4}.`);
      properties[at + 2] = other[at + 2];
    }
    for (const [output, upload, channel] of [["roughness", roughness, 1], ["metalness", metalness, 2]] as const) {
      const texels = audit?.[output];
      if (!audit || !texels?.length) continue;
      if (!upload.sampleKey || texels.some((pixel, index) =>
        pixel >= properties.length / 4 || (index > 0 && pixel <= texels[index - 1]) || properties[pixel * 4 + 3] !== 255)) {
        throw Error("MaterialSpec property sample audit requires ordered covered texels and the staged input key.");
      }
      const offset = (upload.rowStart ?? 0) * upload.width;
      const corrected = await audit.read(output, upload.sampleKey, offset ? texels.map(pixel => offset + pixel) : texels);
      if (!(corrected instanceof Uint8Array) || corrected.length !== texels.length * 2)
        throw Error("MaterialSpec property sample audit returned the wrong byte count.");
      texels.forEach((pixel, index) => { properties[pixel * 4 + channel] = corrected[index * 2 + channel - 1]; });
    }
    const timings = ({ compileMs, submitMs, queueAndReadbackMs, packMs }: typeof rough) =>
      ({ compileMs, submitMs, queueAndReadbackMs, packMs });
    return { properties, roughness: timings(rough), metalness: timings(metal) };
  }

  private async pipeline(source: string, fields: number): Promise<GPUComputePipeline> {
    const { device } = this;
    const storage = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({
      binding, visibility: GPUShaderStage.COMPUTE, buffer: { type },
    });
    const layout = device.createBindGroupLayout({ entries: [
      storage(0, "read-only-storage"),
      storage(1, "read-only-storage"),
      storage(2, "storage"),
      ...Array.from({ length: fields }, (_, index): GPUBindGroupLayoutEntry => ({
        binding: index + 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" },
      })),
    ] });
    const module = device.createShaderModule({ code: source });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter(message => message.type === "error");
    if (errors.length) throw Error(errors.map(error => `WGSL bake line ${error.lineNum}: ${error.message}`).join("\n"));
    return device.createComputePipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: "ms_bake" },
    });
  }

  async run(upload: ComputeBakeUpload) {
    const { output: layout, source, width, height, workgroupEdge, samples, settings, fields } = upload;
    const formats = upload.fieldFormats ?? fields.map(() => "rgba32float" as const);
    const { device } = this;
    const limits = device.limits;
    const pixels = width * height, bytes = pixels * 16;
    const dimensionLimit = Math.min(limits.maxTextureDimension2D, limits.maxComputeWorkgroupsPerDimension * workgroupEdge);
    const storageLimit = Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize);
    const atlasHeight = upload.atlasHeight ?? height;
    if (!validComputeBakeOutput(layout) ||
        !validComputeBakeRows(upload.rowStart ?? 0, height, atlasHeight) || width * atlasHeight > 0x100000000 ||
        ![width, height].every(value => Number.isSafeInteger(value) && value > 0 && value <= dimensionLimit) ||
        !Number.isInteger(workgroupEdge) || workgroupEdge < 1 || workgroupEdge > Math.min(limits.maxComputeWorkgroupSizeX, limits.maxComputeWorkgroupSizeY) ||
        workgroupEdge ** 2 > limits.maxComputeInvocationsPerWorkgroup ||
        bytes > storageLimit || samples.byteLength < bytes || samples.byteLength % bytes !== 0 || samples.byteLength > storageLimit ||
        settings.byteLength < 16 || settings.byteLength % 16 !== 0 || settings.byteLength > storageLimit || settings[0] !== width || settings[1] !== height ||
        fields.length > limits.maxSampledTexturesPerShaderStage || !Array.isArray(formats) || formats.length !== fields.length ||
        fields.some((field, index) => !Object.hasOwn(components, formats[index]) || field.byteLength !== pixels * components[formats[index]] * 4)) {
      throw Error("The staged MaterialSpec compute bake exceeds this WebGPU device's binding layout or limits.");
    }
    const compileStarted = performance.now();
    let pending = this.pipelines.get(source);
    if (!pending) {
      if (this.pipelines.size >= 32) this.pipelines.delete(this.pipelines.keys().next().value!);
      pending = this.pipeline(source, fields.length);
      this.pipelines.set(source, pending);
    }
    const pipeline = await pending.catch(error => {
      if (this.pipelines.get(source) === pending) this.pipelines.delete(source);
      throw error;
    });
    const uploadStarted = performance.now();
    const resources: (GPUBuffer | GPUTexture)[] = [];
    const buffer = (size: number, usage: GPUBufferUsageFlags) => {
      const value = device.createBuffer({ size, usage });
      resources.push(value);
      return value;
    };
    try {
      const inputs = buffer(samples.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      const uniforms = buffer(settings.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      const output = buffer(bytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
      const readback = buffer(bytes, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      device.queue.writeBuffer(inputs, 0, samples);
      device.queue.writeBuffer(uniforms, 0, settings);
      const entries: GPUBindGroupEntry[] = [inputs, uniforms, output].map((value, binding) => ({ binding, resource: { buffer: value } }));
      for (const [index, field] of fields.entries()) {
        const format = formats[index];
        const texture = device.createTexture({ size: [width, height], format,
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
        resources.push(texture);
        device.queue.writeTexture({ texture }, field, { bytesPerRow: width * components[format] * 4 }, [width, height]);
        entries.push({ binding: index + 3, resource: texture.createView() });
      }
      const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
      const command = device.createCommandEncoder();
      const pass = command.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind);
      pass.dispatchWorkgroups(Math.ceil(width / workgroupEdge), Math.ceil(height / workgroupEdge));
      pass.end();
      command.copyBufferToBuffer(output, 0, readback, 0, bytes);
      device.queue.submit([command.finish()]);
      const queued = performance.now();
      await readback.mapAsync(GPUMapMode.READ);
      const values = new Float32Array(readback.getMappedRange()).slice();
      readback.unmap();
      const read = performance.now();
      let properties: Uint8Array<ArrayBuffer> | undefined;
      if (layout !== "baseColor") {
        properties = new Uint8Array(values.length);
        const stride = samples.length / pixels;
        // Scale in the shader's precision so exact half steps (e.g. roughness 0.9) round up.
        const byte = (value: number) => Math.round(Math.fround(value * 255));
        for (let pixel = 0, at = 0; pixel < pixels; pixel++, at += 4) {
          if (!samples[pixel * stride]) continue;
          const roughness = values[at + 1], metalness = values[at + 2];
          if (values[at] !== 1 || values[at + 3] !== 1 || !(roughness >= 0 && roughness <= 1 && metalness >= 0 && metalness <= 1))
            throw Error(`MaterialSpec compute properties are outside the checked channel range at texel ${pixel}.`);
          properties[at] = properties[at + 3] = 255;
          properties[at + 1] = byte(roughness);
          properties[at + 2] = byte(metalness);
        }
      }
      return { values, compileMs: uploadStarted - compileStarted, submitMs: queued - uploadStarted,
        queueAndReadbackMs: read - queued, ...(properties && { properties, packMs: performance.now() - read }) };
    } finally {
      for (const resource of resources) resource.destroy();
    }
  }
}
