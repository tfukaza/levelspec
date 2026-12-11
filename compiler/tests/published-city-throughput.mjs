/** Sample authored, time-spaced camera keys once, outside the render timer. */
export function sampleBenchmarkRoute(keys, frames) {
  if (!keys) return;
  if (!Array.isArray(keys) || keys.length < 2 || !Number.isInteger(frames) || frames < 1)
    throw Error("A camera route needs at least two keys and one output frame.");
  const point = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  for (const [i, key] of keys.entries()) {
    if (!Number.isFinite(key?.seconds) || (i ? key.seconds <= keys[i - 1].seconds : key.seconds !== 0)
      || !point(key.eye) || !point(key.target) || !(Number.isFinite(key.fov ?? 70) && (key.fov ?? 70) > 0 && (key.fov ?? 70) < 180))
      throw Error("Camera keys need increasing seconds starting at zero, eye and target triples, and a valid vertical FOV.");
  }
  let right = 1;
  return Array.from({ length: frames }, (_, i) => {
    const time = i / Math.max(1, frames - 1) * keys.at(-1).seconds;
    while (right + 1 < keys.length && time > keys[right].seconds) right++;
    const a = keys[right - 1], b = keys[right];
    const t = (time - a.seconds) / (b.seconds - a.seconds);
    const mix = (x, y) => x + (y - x) * t;
    return { eye: a.eye.map((x, j) => mix(x, b.eye[j])), target: a.target.map((x, j) => mix(x, b.target[j])),
      fov: mix(a.fov ?? 70, b.fov ?? 70) };
  });
}

// Playwright serializes this function into the published viewer page.
export async function measureCityThroughput({ view, frames, warmup = 0, poses, wallBreakdown = false }) {
  if (!Number.isSafeInteger(frames) || frames < 1 || !Number.isSafeInteger(warmup) || warmup < 0)
    throw Error("Throughput requires a positive frame count and a nonnegative warmup.");
  const probe = window.__worldSpecView;
  const { renderer, camera, render, settle, textureStats, declaredLods, backend = "webgl" } = probe;
  const webgpu = backend === "webgpu";
  const device = webgpu && renderer.backend.device;
  const gl = webgpu ? undefined : renderer.getContext();
  if (webgpu ? !device?.queue?.onSubmittedWorkDone : typeof gl.fenceSync !== "function")
    throw Error("The renderer does not expose GPU submission completion.");
  const debug = gl?.getExtension("WEBGL_debug_renderer_info");
  const gpu = webgpu ? (device.adapterInfo?.description || device.adapterInfo?.vendor || "WebGPU adapter") :
    gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  const bufferWidth = () => gl?.drawingBufferWidth ?? renderer.domElement.width;
  const bufferHeight = () => gl?.drawingBufferHeight ?? renderer.domElement.height;
  const width = bufferWidth(), height = bufferHeight();
  const info = renderer.info;
  const nodeFrame = webgpu ? renderer.inspector?.nodeFrame : undefined;
  if (webgpu && !nodeFrame) throw Error("Uncapped WebGPU rendering requires the renderer's node frame clock.");
  function drawFrame() {
    // Three's animation loop normally advances this clock once per refresh.
    // A second camera pose within the same refresh needs fresh scene and post passes.
    if (nodeFrame) { nodeFrame.update(); info.frame = nodeFrame.frameId; }
    render();
  }
  const autoReset = info.autoReset, oldFov = camera.fov;
  const oldPosition = camera.position.clone(), oldRotation = camera.quaternion.clone();
  const channel = new MessageChannel();
  const nextTask = () => new Promise(resolve => {
    channel.port1.onmessage = resolve;
    channel.port2.postMessage(null);
  });
  const queueDepth = 3, pending = [];
  function fence() {
    if (webgpu) {
      pending.push(device.queue.onSubmittedWorkDone().then(() => null, error => error ?? Error("WebGPU queue failed.")));
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) throw Error("WebGL could not create a completion fence for " + view.name);
    pending.push(sync);
    gl.flush();
  }
  async function waitOldest() {
    if (webgpu) {
      let timer;
      try {
        const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(Error("WebGPU queue completion timed out.")), 30000); });
        const error = await Promise.race([pending.shift(), timeout]);
        if (error) throw error;
        if (window.__worldSpecView !== probe) throw Error("The WebGPU device changed during the benchmark.");
      } finally { clearTimeout(timer); }
      return;
    }
    const sync = pending[0], deadline = performance.now() + 30000;
    for (;;) {
      const status = gl.clientWaitSync(sync, 0, 0);
      if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) break;
      if (status !== gl.TIMEOUT_EXPIRED || gl.isContextLost()) throw Error("WebGL completion fence failed for " + view.name);
      if (performance.now() >= deadline) throw Error("Timed out waiting for WebGL completion for " + view.name);
      // WebGL sync status can advance only after control returns to the event loop.
      await nextTask();
    }
    gl.deleteSync(sync);
    pending.shift();
  }
  function setPose(frame) {
    const t = frames > 1 ? frame / (frames - 1) : 0;
    const sample = poses?.[frame];
    const eye = sample?.eye ?? view.eye.map((v, axis) => v + ((view.endEye?.[axis] ?? v) - v) * t);
    const target = sample?.target ?? view.target.map((v, axis) => v + ((view.endTarget?.[axis] ?? v) - v) * t);
    if (sample && camera.fov !== sample.fov) { camera.fov = sample.fov; camera.updateProjectionMatrix(); }
    camera.position.fromArray(eye);
    camera.lookAt(...target);
    camera.updateMatrixWorld();
  }
  try {
    info.autoReset = false;
    camera.fov = 70;
    camera.updateProjectionMatrix();
    setPose(0);
    drawFrame();
    await settle?.();
    fence();
    for (let i = 0; i < warmup; i++) {
      if (pending.length === queueDepth) await waitOldest();
      drawFrame();
      fence();
    }
    while (pending.length) await waitOldest();

    const samples = [];
    let waitMs = 0, poseMs = 0, recordMs = 0;
    const start = performance.now();
    for (let i = 0; i < frames; i++) {
      if (pending.length === queueDepth) {
        const before = wallBreakdown ? performance.now() : 0;
        await waitOldest();
        if (wallBreakdown) waitMs += performance.now() - before;
      }
      const poseStart = wallBreakdown ? performance.now() : 0;
      setPose(i);
      info.reset();
      const cpuStart = performance.now();
      if (wallBreakdown) poseMs += cpuStart - poseStart;
      drawFrame();
      const submitEnd = performance.now();
      const cpuMs = submitEnd - cpuStart;
      fence();
      samples.push({ cpuMs, calls: webgpu ? info.render.drawCalls : info.render.calls, triangles: info.render.triangles });
      if (wallBreakdown) recordMs += performance.now() - submitEnd;
    }
    const drainStart = wallBreakdown ? performance.now() : 0;
    while (pending.length) await waitOldest();
    const end = performance.now(), elapsedMs = end - start;
    const submitMs = samples.reduce((sum, sample) => sum + sample.cpuMs, 0);
    const drainMs = end - drainStart;
    // Exclusive wall-clock intervals. Waiting for completion also includes notification and scheduling.
    const frameWallMs = { completed: elapsedMs / frames, submit: submitMs / frames, outsideSubmit: (elapsedMs - submitMs) / frames };
    if (wallBreakdown) Object.assign(frameWallMs, {
      queueWait: waitMs / frames, finalDrain: drainMs / frames, poseAndReset: poseMs / frames, fenceAndRecord: recordMs / frames,
      other: (elapsedMs - submitMs - waitMs - drainMs - poseMs - recordMs) / frames,
    });
    if (gl && (gl.isContextLost() || gl.getError() !== gl.NO_ERROR)) throw Error("WebGL error measuring throughput for " + view.name);
    if (width !== bufferWidth() || height !== bufferHeight()) throw Error("Drawing-buffer size changed during throughput measurement.");
    function summary(key) {
      const values = samples.map(sample => sample[key]).sort((a, b) => a - b);
      return { median: values[Math.floor(frames / 2)], p95: values[Math.ceil(frames * .95) - 1],
        max: values.at(-1), mean: values.reduce((sum, value) => sum + value, 0) / frames };
    }
    return { name: view.name, moving: !!(poses || view.endEye), width, height, gpu, backend, frames, warmup, queueDepth,
      elapsedMs, frameWallMs, completedFps: 1000 * frames / elapsedMs, cpuMs: summary("cpuMs"),
      calls: summary("calls"), triangles: summary("triangles"), textures: info.memory?.textures,
      textureResidency: textureStats?.(), declaredLods: declaredLods?.(), samples };
  } finally {
    if (gl) for (const sync of pending) gl.deleteSync(sync);
    channel.port1.close();
    channel.port2.close();
    info.autoReset = autoReset;
    camera.position.copy(oldPosition);
    camera.quaternion.copy(oldRotation);
    camera.fov = oldFov;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
}
