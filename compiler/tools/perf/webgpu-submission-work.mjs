/** Count CPU-side WebGPU submission work in one synchronous, untimed render.
 * Self-contained so an existing frozen viewer can run it via page.evaluate. */
export function inspectWebGpuFrameWork(view, render) {
  const { renderer, scene, camera } = view;
  const { backend, inspector } = renderer;
  if (backend?.isWebGPUBackend !== true) throw Error("A live WebGPU renderer is required.");
  const device = backend.device;
  const mainDraw = renderer.getRenderObjectFunction?.();
  const phases = new Map(), scopes = [], unavailable = [], restore = [];

  function row() {
    const phase = scopes.at(-1)?.phase ?? "setup";
    let counts = phases.get(phase);
    if (!counts) {
      counts = {
        passes: 0, backendDraws: 0, nodeUpdates: 0, geometryUpdates: 0, fullBindingVisits: 0, sharedBindingVisits: 0,
        bindGroupsCreated: 0, bindGroupSets: 0, bundleBindGroupSets: 0, bufferWrites: 0, bufferBytes: 0,
        refresh: { none: 0, shared: 0, full: 0, unrecognized: 0 },
        fullReason: { nodeGraph: 0, animation: 0, dynamicInstances: 0, other: 0 },
      };
      phases.set(phase, counts);
    }
    return counts;
  }

  function wrap(owner, method, label, invoke) {
    const original = owner?.[method];
    const own = owner && Object.getOwnPropertyDescriptor(owner, method);
    if (typeof original !== "function" || (own && !("value" in own))) {
      unavailable.push(label);
      return false;
    }
    const wrapped = function (...args) {
      return invoke(args, () => Reflect.apply(original, this, args));
    };
    if (!Reflect.defineProperty(owner, method, own ? { ...own, value: wrapped }
      : { configurable: true, writable: true, value: wrapped })) {
      unavailable.push(label);
      return false;
    }
    restore.push(() => {
      if (own) Object.defineProperty(owner, method, own);
      else Reflect.deleteProperty(owner, method);
    });
    return true;
  }

  function count(owner, method, field) {
    wrap(owner, method, field, (_args, call) => {
      const result = call();
      row()[field]++;
      return result;
    });
  }

  function phaseFor(root, passCamera, target) {
    const name = root?.name ?? "";
    if (name.startsWith("Shadow Map [") || passCamera?.isLightShadow) return "shadows";
    if (root === scene && passCamera === camera && renderer.getRenderObjectFunction?.() === mainDraw) return "color";
    if (passCamera?.parent?.isCubeCamera || target?.isCubeRenderTarget || target?.isWebGLCubeRenderTarget
      || /reflection|reflector|mirror/i.test((passCamera?.name ?? "") + " " + (target?.texture?.name ?? ""))) return "reflections";
    return root?.isMesh ? "post" : "auxiliary";
  }

  function fullReason(renderObject) {
    // Three r186 stores the observer after needsRefresh. Read it without initializing
    // any state or re-running the observer's first-initialization logic.
    const monitor = renderObject?._monitor;
    if (monitor?.hasNode === true) return "nodeGraph";
    if (monitor?.hasAnimation === true) return "animation";
    const object = renderObject?.object;
    const dynamicDrawUsage = 35048;
    if (object?.isInstancedMesh && (object.instanceMatrix?.usage === dynamicDrawUsage
      || object.instanceColor?.usage === dynamicDrawUsage)) return "dynamicInstances";
    return "other";
  }

  try {
    const begin = wrap(inspector, "beginRender", "render scope begin", ([id, root, passCamera, target], call) => {
      scopes.push({ id, phase: phaseFor(root, passCamera, target) });
      row().passes++;
      return call();
    });
    const finish = wrap(inspector, "finishRender", "render scope end", ([id], call) => {
      try { return call(); }
      finally {
        if (scopes.pop()?.id !== id) throw Error("Unbalanced WebGPU inspector scope.");
      }
    });
    if (!begin || !finish) throw Error("WebGPU pass attribution requires both inspector hooks.");
    wrap(renderer._nodes, "needsRefresh", "render-object refresh", ([renderObject], call) => {
      const refresh = call(), counts = row();
      const kind = refresh === 0 ? "none" : refresh === 1 ? "shared" : refresh === 2 ? "full" : "unrecognized";
      counts.refresh[kind]++;
      if (kind === "full") counts.fullReason[fullReason(renderObject)]++;
      return refresh;
    });
    count(renderer._nodes, "updateForRender", "nodeUpdates");
    count(renderer._geometries, "updateForRender", "geometryUpdates");
    count(renderer._bindings, "updateForRender", "fullBindingVisits");
    count(renderer._bindings, "updateSharedForRender", "sharedBindingVisits");
    count(backend, "draw", "backendDraws");
    count(device, "createBindGroup", "bindGroupsCreated");
    count(globalThis.GPURenderPassEncoder?.prototype, "setBindGroup", "bindGroupSets");
    count(globalThis.GPURenderBundleEncoder?.prototype, "setBindGroup", "bundleBindGroupSets");
    wrap(device?.queue, "writeBuffer", "GPU queue writes", ([_buffer, _bufferOffset, data, offset = 0, size], call) => {
      const result = call();
      // DataView and raw buffers use byte units. TypedArray offsets and lengths use elements.
      const elementBytes = data.BYTES_PER_ELEMENT ?? 1;
      const counts = row();
      counts.bufferWrites++;
      counts.bufferBytes += size === undefined ? data.byteLength - offset * elementBytes : size * elementBytes;
      return result;
    });
    render();
    if (scopes.length) throw Error("Unclosed WebGPU inspector scope.");
    return { phases: Object.fromEntries(phases), unavailable };
  } finally {
    for (const release of restore.reverse()) release();
  }
}
