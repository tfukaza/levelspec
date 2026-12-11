/**
 * Observe actual draw commands submitted to one Three WebGPU renderer. Install in
 * the browser before scene startup so bundles recorded during warm-up are known.
 * This function is self-contained for Playwright addInitScript. Use only in a
 * diagnostic run, separate from performance timing.
 */
export function installNativeWebGpuDrawAudit() {
  if (window.__superspecDrawAudit) throw Error("A native draw audit is already installed.");
  const methods = ["draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect", "multiDrawIndirect", "multiDrawIndexedIndirect"];
  const nativeKinds = new Set(), faults = new Set();
  const passes = new WeakMap(), bundles = new WeakMap(), encoders = new WeakMap(), buffers = new WeakMap();
  const cleanup = [], scopes = [];
  let currentDraw, describeDraw, collectOwners = false;
  const utilityPipeline = new WeakMap();

  function attribute(row, descriptor, amount) {
    const key = JSON.stringify(descriptor ?? { state: "unknown", owners: [], membership: "unresolved" });
    (row.owners ??= new Map()).set(key, (row.owners.get(key) ?? 0) + amount);
  }
  let active = false, submitted = [], queue, rendererInfo, previousAutoReset, previousThreeDraws = 0;

  function zero() {
    return Object.fromEntries(methods.map(method => [method, 0]));
  }
  function bin() {
    return { commands: zero(), bundleExecutions: 0, bundleDraws: 0 };
  }
  function count(row) {
    return Object.values(row.commands).reduce((sum, n) => sum + n, 0);
  }
  function addCommands(target, source) {
    for (const method of methods) target[method] += source[method];
  }
  function hook(owner, name, observe) {
    if (!owner?.[name]) return;
    const original = owner[name], own = Object.hasOwn(owner, name);
    function wrapped(...args) {
      return observe(this, args, (forwarded = args) => Reflect.apply(original, this, forwarded));
    }
    owner[name] = wrapped;
    cleanup.push(() => {
      if (owner[name] !== wrapped) return;
      if (own) owner[name] = original;
      else delete owner[name];
    });
  }
  hook(GPUCommandEncoder.prototype, "beginRenderPass", (encoder, [descriptor], call) => {
    const pass = call();
    const scope = scopes.at(-1) ?? { phase: "auxiliary", name: "native pass outside Three scene" };
    const row = { ...bin(), ...scope, label: descriptor?.label || encoder.label || "(unlabelled)" };
    let recorded = encoders.get(encoder);
    if (!recorded) encoders.set(encoder, recorded = []);
    recorded.push(row);
    passes.set(pass, row);
    return pass;
  });
  hook(GPUCommandEncoder.prototype, "copyTextureToTexture", (encoder, [src, dest, extent], call) => {
    const result = call();
    if (active && /depth/i.test(String(src?.texture?.format) + " " + String(dest?.texture?.format))) {
      let work = encoders.get(encoder);
      if (!work) encoders.set(encoder, work = []);
      const texels = (extent.width ?? extent[0]) * (extent.height ?? extent[1] ?? 1)
        * (extent.depthOrArrayLayers ?? extent[2] ?? 1);
      work.push({ depthCopy: true, texels });
    }
    return result;
  });
  hook(GPUCommandEncoder.prototype, "finish", (encoder, args, call) => {
    const buffer = call();
    buffers.set(buffer, encoders.get(encoder) ?? []);
    return buffer;
  });
  for (const [owner, store] of [[GPURenderPassEncoder.prototype, passes], [GPURenderBundleEncoder.prototype, bundles]]) {
    hook(owner, "setPipeline", (encoder, [pipeline], call) => {
      const result = call();
      utilityPipeline.set(encoder, /^(mipmap-|transfer-)/.test(pipeline?.label ?? ""));
      return result;
    });
    for (const method of Object.getOwnPropertyNames(owner)) {
      if (/^(?:draw|multiDraw)/.test(method) && !methods.includes(method)) faults.add("Unclassified native draw method " + method);
    }
    for (const method of methods) {
      if (!owner[method]) continue;
      nativeKinds.add(method);
      hook(owner, method, (encoder, args, call) => {
        const result = call();
        let row = store.get(encoder);
        if (!row) {
          if (store === passes) faults.add("Draw on an unobserved render pass");
          store.set(encoder, row = bin());
        }
        let amount = 1;
        if (method.startsWith("multiDraw")) {
          const [, , count, countBuffer] = args;
          if (countBuffer != null) faults.add("GPU count-buffer multi-draw unsupported by this draw verifier");
          else if (Number.isSafeInteger(count) && count >= 0) { amount = count; row.commands[method] += count; }
          else faults.add("Invalid fixed multi-draw count");
        } else row.commands[method]++;
        if (utilityPipeline.get(encoder)) row.utility = (row.utility ?? 0) + amount;
        else if (describeDraw && (store === bundles || (collectOwners && row.phase === "main")))
          attribute(row, describeDraw(currentDraw, method, args), amount);
        return result;
      });
    }
  }
  hook(GPURenderBundleEncoder.prototype, "finish", (encoder, args, call) => {
    const bundle = call();
    bundles.set(bundle, bundles.get(encoder) ?? bin());
    return bundle;
  });
  hook(GPURenderPassEncoder.prototype, "executeBundles", (pass, [input], call) => {
    // The WebIDL sequence can be a one-shot iterable. Consume it once.
    const records = Array.isArray(input) ? input : Array.from(input);
    const result = call([records]), row = passes.get(pass);
    if (!row) { faults.add("Bundle submitted on an unobserved pass"); return result; }
    for (const bundle of records) {
      const cached = bundles.get(bundle);
      if (!cached) { faults.add("Bundle recorded before the audit was installed"); continue; }
      row.bundleExecutions++;
      row.bundleDraws += count(cached);
      addCommands(row.commands, cached.commands);
      row.utility = (row.utility ?? 0) + (cached.utility ?? 0);
      if (describeDraw && collectOwners && row.phase === "main") {
        let known = 0;
        for (const [key, n] of cached.owners ?? []) {
          (row.owners ??= new Map()).set(key, (row.owners.get(key) ?? 0) + n);
          known += n;
        }
        const missing = count(cached) - (cached.utility ?? 0) - known;
        if (missing) attribute(row, undefined, missing);
      }
    }
    return result;
  });
  hook(GPUQueue.prototype, "submit", (actual, [input], call) => {
    if (!active || actual !== queue) return call();
    const submittedBuffers = Array.isArray(input) ? input : Array.from(input);
    const result = call([submittedBuffers]);
    for (const buffer of submittedBuffers) {
      const recorded = buffers.get(buffer);
      if (recorded) submitted.push(...recorded);
      else faults.add("Unobserved command buffer on the selected renderer queue");
    }
    return result;
  });

  function attach(view, ownerDescription) {
    if (rendererInfo) throw Error("A renderer is already attached to the draw audit.");
    const { renderer, scene, camera } = view;
    queue = renderer.backend.device.queue;
    rendererInfo = renderer.info;
    describeDraw = ownerDescription;
    if (describeDraw) {
      const scopeSource = (renderObject, call) => {
        const previous = currentDraw;
        currentDraw = renderObject;
        try { return call(); } finally { currentDraw = previous; }
      };
      hook(renderer.backend, "draw", (_backend, [renderObject], call) => scopeSource(renderObject, call));
      // A deferred batch or bundle can encode a source after backend.draw returned.
      const sourceHook = Symbol.for("superspec.nativeDrawSource"), previous = renderer.backend[sourceHook];
      const observer = previous
        ? (object, call) => scopeSource(object, () => previous.call(renderer.backend, object, call))
        : scopeSource;
      renderer.backend[sourceHook] = observer;
      cleanup.push(() => {
        if (renderer.backend[sourceHook] !== observer) return;
        if (previous) renderer.backend[sourceHook] = previous;
        else delete renderer.backend[sourceHook];
      });
    }
    const sceneDraw = renderer.getRenderObjectFunction?.();
    previousAutoReset = rendererInfo.autoReset;
    rendererInfo.autoReset = false;
    hook(renderer.inspector, "beginRender", (_inspector, [id, root, passCamera, target], call) => {
      const name = root?.name || "", cam = passCamera?.name || "", rt = target?.texture?.name || "";
      let phase = "auxiliary";
      if (/^Shadow Map \[/.test(name) || passCamera?.isLightShadow) phase = "shadows";
      else if (root === scene && passCamera === camera && renderer.getRenderObjectFunction?.() === sceneDraw) phase = "main";
      else if (passCamera?.parent?.isCubeCamera || target?.isWebGLCubeRenderTarget || target?.isCubeRenderTarget
        || /reflection|reflector|mirror/i.test(cam + " " + rt)) phase = "reflections";
      else if (root?.isMesh) phase = "post";
      scopes.push({ id, phase, name: name || cam || rt || phase });
      return call();
    });
    hook(renderer.inspector, "finishRender", (_inspector, [id], call) => {
      const result = call();
      if (scopes.pop()?.id !== id) faults.add("Three render scope mismatch");
      return result;
    });
  }
  function start() {
    if (!rendererInfo) throw Error("Attach a renderer before measuring frames.");
    submitted = [];
    previousThreeDraws = rendererInfo.render.drawCalls;
    active = true;
  }
  function frame() {
    if (!active) throw Error("Start draw measurement before reading a frame.");
    const next = rendererInfo.render.drawCalls, three = next - previousThreeDraws;
    previousThreeDraws = next;
    const byPhase = {}, contributors = {}, commands = zero(), passCountsByPhase = {}, owners = new Map();
    let passCount = 0, depthCopies = 0, depthCopyTexels = 0;
    let total = 0, bundleExecutions = 0, bundleDraws = 0;
    for (const row of submitted) {
      if (row.depthCopy) {
        depthCopies++;
        depthCopyTexels += row.texels;
        continue;
      }
      passCount++;
      passCountsByPhase[row.phase] = (passCountsByPhase[row.phase] ?? 0) + 1;
      const draws = count(row);
      if (!draws) continue;
      total += draws;
      bundleExecutions += row.bundleExecutions;
      bundleDraws += row.bundleDraws;
      const utility = row.utility ?? 0;
      if (utility) byPhase.auxiliary = (byPhase.auxiliary ?? 0) + utility;
      if (draws > utility) byPhase[row.phase] = (byPhase[row.phase] ?? 0) + draws - utility;
      if (collectOwners && row.phase === "main")
        for (const [key, n] of row.owners ?? []) owners.set(key, (owners.get(key) ?? 0) + n);
      const key = row.phase + " / " + row.name + " / " + row.label;
      if (draws > utility) contributors[key] = (contributors[key] ?? 0) + draws - utility;
      if (utility) contributors["auxiliary / texture utility"] = (contributors["auxiliary / texture utility"] ?? 0) + utility;
      addCommands(commands, row.commands);
    }
    submitted = [];
    const inventory = collectOwners ? [...owners].map(([key, draws]) => ({ ...JSON.parse(key), draws })) : undefined;
    return { total, byPhase, contributors, commands, passCount, passCountsByPhase, depthCopies, depthCopyTexels, three, bundleExecutions, bundleDraws, ...(inventory && { inventory }) };
  }
  function stop() {
    active = false;
    if (rendererInfo) rendererInfo.autoReset = previousAutoReset;
    for (const release of cleanup.reverse()) release();
    delete window.__superspecDrawAudit;
    return { faults: [...faults], nativeKinds: [...nativeKinds] };
  }
  window.__superspecDrawAudit = { attach, start, frame, stop, collectOwners(value) { collectOwners = Boolean(value); } };
}