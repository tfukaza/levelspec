/** Observe the resolved light passes and real depth resources during one untimed
 * WebGPU frame. The function can be installed into a frozen viewer as source. */
export async function inspectWebGpuShadowCopies(view, draw) {
  const {renderer, scene, model} = view;
  const device = renderer.backend?.device;
  if (!device?.pushErrorScope || !device.popErrorScope) throw Error("A live WebGPU error scope is required.");

  const lights = new Map(), lightPasses = [], copies = [];
  scene.traverse(object => {
    if (object.isLight && object.shadow?.camera) lights.set(object.shadow.camera, object);
  });
  const encoder = globalThis.GPUCommandEncoder?.prototype;
  const pending = new Map(), restore = [];
  let activePass, activeCamera, copyHooked = false, validation, renderFailed = false, renderError;

  function hook(object, key, wrap) {
    const original = object?.[key];
    if (typeof original !== "function") return false;
    const own = Object.getOwnPropertyDescriptor(object, key);
    if (own && !("value" in own)) return false;
    const descriptor = own ?? { configurable:true, writable:true };
    if (!Reflect.defineProperty(object, key, { ...descriptor, value: wrap(original) })) return false;
    restore.push(() => own ? Object.defineProperty(object, key, own) : Reflect.deleteProperty(object, key));
    return true;
  }

  function rect(value, key, index, fallback) {
    return value?.[key] ?? value?.[index] ?? fallback;
  }
  function describe(texture) {
    return { label:texture.label, format:texture.format, width:texture.width, height:texture.height,
      layers:texture.depthOrArrayLayers, samples:texture.sampleCount, usage:texture.usage };
  }
  function checkFullDepthCopy(src, dst, size) {
    const source = src.texture, destination = dst.texture;
    const width = rect(size, "width", 0, 0), height = rect(size, "height", 1, 1), layers = rect(size, "depthOrArrayLayers", 2, 1);
    const specs = [{info:src, texture:source, usage:globalThis.GPUTextureUsage.COPY_SRC, role:"source"},
      {info:dst, texture:destination, usage:globalThis.GPUTextureUsage.COPY_DST, role:"destination"}];
    const mismatches = [];
    if (source === destination) mismatches.push("same-texture");
    if (source.format !== destination.format) mismatches.push("format");
    for (const {info, texture, usage, role} of specs) {
      const origin = info.origin, mip = info.mipLevel ?? 0;
      if (!(texture.usage & usage)) mismatches.push(role + "-copy-usage");
      if (texture.sampleCount !== 1) mismatches.push(role + "-sample-count");
      if (mip !== 0 || rect(origin, "x", 0, 0) || rect(origin, "y", 1, 0)
        || rect(origin, "z", 2, 0) || width !== texture.width || height !== texture.height
        || layers !== 1 || texture.depthOrArrayLayers !== 1) mismatches.push(role + "-whole-depth-map");
    }
    return {width,height,layers,mismatches};
  }

  const observeCopy = original => function (src, dst, size) {
    if (/^depth/.test(src?.texture?.format ?? "") || /^depth/.test(dst?.texture?.format ?? "")) {
      copies.push({ light:activePass?.name, lightId:activePass?.lightId, source:describe(src.texture), destination:describe(dst.texture),
        ...checkFullDepthCopy(src,dst,size) });
    }
    return Reflect.apply(original, this, arguments);
  };

  const timeActivePass = (field, include) => original => function () {
    if (!activePass || !include(arguments)) return Reflect.apply(original, this, arguments);
    const start = performance.now(), cpu = activePass.cpu;
    try { return Reflect.apply(original, this, arguments); }
    finally { cpu[field] += performance.now() - start; }
  };

  const inspectPass = original => function (rendererArg, _scene, camera, target) {
    const light = lights.get(camera);
    if (!light) return Reflect.apply(original, this, arguments);
    const previous = activePass, previousCamera = activeCamera, depth = target?.depthTexture;
    const pass = {
      lightId:light.id, name:light.name || (light.type + " " + light.id), type:light.type, mapSize:[target?.width, target?.height],
      stockPcf:rendererArg.shadowMap.type === 1 && !rendererArg.shadowMap.transmitted,
      shadowMaterial:scene.overrideMaterial?.isShadowPassMaterial === true,
      modelAttached:model.parent === scene && model.visible,
      depthOwned:!!depth && depth.renderTarget === target, format:depth?.format, samples:target?.samples,
      stencil:target?.stencilBuffer, layers:target?.depth,
      cubeFace:rendererArg.getActiveCubeFace(), mip:rendererArg.getActiveMipmapLevel(),
      clipped:!!rendererArg.clippingPlanes?.length,
      before:view.shadowCacheStats?.(), cpu:{ captureMs:0, copyMs:0 },
    };
    activePass = pass;
    activeCamera = camera;
    lightPasses.push(pass);
    const start = performance.now();
    try { return Reflect.apply(original, this, arguments); }
    finally {
      const end = performance.now();
      pass.cpu.beforeMs = end - start;
      pass.cpu.setupOtherMs = Math.max(0, pass.cpu.beforeMs - pass.cpu.captureMs - pass.cpu.copyMs);
      pending.set(camera, { pass, end });
      pass.after = view.shadowCacheStats?.();
      pass.compositesCachedDepth = rendererArg.autoClearDepth === false && !model.visible;
      activePass = previous;
      activeCamera = previousCamera;
    }
  };

  const inspectAfter = original => function (_renderer, _scene, camera) {
    const entry = pending.get(camera);
    if (!entry) return Reflect.apply(original, this, arguments);
    pending.delete(camera);
    const start = performance.now();
    entry.pass.cpu.renderMs = start - entry.end;
    try { return Reflect.apply(original, this, arguments); }
    finally { entry.pass.cpu.afterMs = performance.now() - start; }
  };

  device.pushErrorScope("validation");
  try {
    copyHooked = hook(encoder, "copyTextureToTexture", observeCopy);
    if (!hook(scene, "onBeforeRender", inspectPass)) throw Error("Expected a writable scene before-render hook.");
    hook(scene, "onAfterRender", inspectAfter);
    hook(renderer, "render", timeActivePass("captureMs", args => args[0] !== scene && args[1] === activeCamera));
    hook(renderer, "copyTextureToTexture", timeActivePass("copyMs", () => true));
    draw();
  } catch (error) {
    renderFailed = true;
    renderError = error;
  } finally {
    while (restore.length) restore.pop()();
    validation = await device.popErrorScope();
  }
  if (renderFailed) throw renderError;
  return { lightPasses, copies, copyHooked, validationError:validation?.message ?? null };
}
