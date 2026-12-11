import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STUDIO_FRAME_DRAW_LIMIT } from "./studio-performance-policy.ts";
import { profileViewport, profileViewportThroughput, releaseObjects, type FrameProfileTarget, type ViewportProfile,
  type ViewportThroughputProfile } from "#render-engine";
import { parseCameraSequence, sampleCamera, shotDuration, type CameraSequence, type CameraShot } from "../browser/model/camera-sequence.ts";
import { encodeChoreography, type ChoreographyEncoder } from "./choreography-video.ts";

export type ChoreographyTarget = FrameProfileTarget & { controls: OrbitControls; up?: "z";
  renderFilmSnapshot?: (seconds: number) => void;
  inspectFilmSnapshot?: (seconds: number) => ReturnType<typeof import("#render-engine/webgpu").inspectFrameCpuStages> };
type ShotActors = { object: THREE.Object3D; mixer: THREE.AnimationMixer; action: THREE.AnimationAction }[];
const nextFrame = (signal: AbortSignal) => new Promise<number>((done, reject) => {
  signal.throwIfAborted();
  const frame = requestAnimationFrame(time => { signal.removeEventListener("abort", abort); done(time); });
  function abort() { cancelAnimationFrame(frame); reject(signal.reason); }
  signal.addEventListener("abort", abort, { once: true });
});
const yUp = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const zUp = yUp.clone().invert();
const degree = Math.PI / 180;

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function prepare(sequence: CameraSequence, assets: Record<string, Uint8Array>, target: ChoreographyTarget) {
  const children = new Map<CameraShot, ShotActors>();
  const titles = new Map<CameraShot, THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>>();
  const resources = new Set<THREE.Object3D>();
  const loader = new GLTFLoader();
  const fonts = new Map<string, FontFace>();
  const dispose = () => {
    for (const list of children.values()) {
      for (const { object, mixer } of list) { mixer.stopAllAction(); mixer.uncacheRoot(object); object.removeFromParent(); }
    }
    for (const title of titles.values()) {
      title.removeFromParent();
      title.material.map?.dispose();
      title.material.dispose();
      title.geometry.dispose();
    }
    releaseObjects([...resources]);
    for (const face of fonts.values()) document.fonts.delete(face);
  };
  const read = (key: string) => {
    const bytes = Object.hasOwn(assets, key) && assets[key];
    if (!bytes) throw Error(`Missing Studio camera sequence companion ${key}.`);
    return new Uint8Array(bytes).buffer;
  };
  try {
    for (const shot of sequence.shots) {
      const list: ShotActors = [];
      children.set(shot, list);
      for (const actor of shot.actors ?? []) {
        // Choreography actors are self-contained glTF clips. No browser fetches are needed to resolve them.
        const data = read(actor.asset);
        const view = new DataView(data);
        if (data.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw Error(`Invalid actor GLB ${actor.asset}.`);
        const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, view.getUint32(12, true))));
        if ([...(json.buffers ?? []), ...(json.images ?? [])].some(resource => typeof resource.uri === "string" && !resource.uri.startsWith("data:")))
          throw Error(`Actor ${actor.asset} must embed its resources.`);
        const model = await loader.parseAsync(data, "");
        const object = model.scene;
        object.userData.studioChoreographyOwner = `sequence/${sequence.id}/${shot.id}/actor/${list.length}/${actor.asset}`;
        resources.add(object);
        if (!model.animations.length) throw Error(`Actor ${actor.asset} has no animation clip.`);
        object.visible = false;
        object.position.fromArray(actor.position);
        if (actor.rotation) object.rotation.set(...actor.rotation.map(value => value * degree) as [number, number, number]);
        if (actor.space === "world") {
          if (target.up === "z") object.quaternion.premultiply(zUp);
          else object.position.applyQuaternion(yUp);
        }
        object.scale.setScalar(actor.scale ?? 1);
        (actor.space === "camera" ? target.camera : target.scene).add(object);
        const mixer = new THREE.AnimationMixer(object);
        const action = mixer.clipAction(model.animations[0]).setLoop(THREE.LoopOnce, 1).play();
        action.paused = true;
        list.push({ object, mixer, action });
      }
      if (!shot.title) continue;
      let face = fonts.get(shot.title.font);
      if (!face) {
        face = await new FontFace("StudioSequence" + fonts.size, read(shot.title.font)).load();
        document.fonts.add(face);
        fonts.set(shot.title.font, face);
      }
      const bitmap = document.createElement("canvas");
      bitmap.width = 1920;
      bitmap.height = 1080;
      const context = bitmap.getContext("2d")!;
      context.font = `432px ${face.family}`;
      context.letterSpacing = `${shot.title.tracking}px`;
      const metrics = context.measureText(shot.title.text);
      const width = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight;
      context.fillStyle = "#fff";
      const baseline = (1080 + metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
      if (width > 1740) {
        context.translate(960, 0);
        context.scale(1740 / width, 1);
        context.translate(-960, 0);
      }
      const x = (1920 - width) / 2 + metrics.actualBoundingBoxLeft;
      context.fillText(shot.title.text, x, baseline);
      const map = new THREE.CanvasTexture(bitmap);
      map.colorSpace = THREE.SRGBColorSpace;
      const title = new THREE.Mesh(new THREE.PlaneGeometry(2, 2),
        new THREE.MeshBasicMaterial({ map, transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
      title.userData.studioChoreographyOwner = `sequence/${sequence.id}/${shot.id}/title`;
      title.position.z = -1;
      title.frustumCulled = false;
      title.visible = false;
      title.renderOrder = 1_000_000;
      target.camera.add(title);
      titles.set(shot, title);
    }
    return { children, titles, dispose };
  } catch (error) { dispose(); throw error; }
}

function record(canvas: HTMLCanvasElement, fps: number) {
  const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8"].find(value => MediaRecorder.isTypeSupported(value));
  if (!mimeType) throw Error("This browser has no supported WebM encoder.");
  const stream = canvas.captureStream(fps);
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 12_000_000 });
  const chunks: Blob[] = [];
  const result = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = () => resolve(new Blob(chunks, { type: "video/webm" }));
    recorder.onerror = () => reject(Error("The browser could not record the canvas."));
  });
  try { recorder.start(); }
  catch (error) { for (const track of stream.getTracks()) track.stop(); throw error; }
  return async () => {
    try { if (recorder.state !== "inactive") recorder.stop(); return await result; }
    finally { for (const track of stream.getTracks()) track.stop(); }
  };
}

export function installChoreography(anchor: HTMLElement, source: ChoreographyTarget | (() => ChoreographyTarget | undefined), saved?: CameraSequence,
  loadAssets: (sequence: CameraSequence) => Promise<Record<string, Uint8Array>> = async () => ({}), exposure = false) {
  const select = Object.assign(document.createElement("input"), { type: "file", accept: "application/json,.json" });
  const label = document.createElement("label");
  label.append("Camera sequence ", select);
  const makeButton = (text: string) => Object.assign(document.createElement("button"), { type: "button", textContent: text });
  const play = makeButton("Play sequence"), capture = makeButton("Export video"), measure = makeButton("Benchmark sequence");
  const stop = makeButton("Stop sequence");
  const status = Object.assign(document.createElement("output"), { role: "status" });
  const controls = document.createElement("span");
  controls.className = "choreography-controls";
  controls.append(label, play, capture, measure, stop, status);
  anchor.before(controls);
  let sequence = saved;
  let prepared: Awaited<ReturnType<typeof prepare>> | undefined;
  let active: AbortController | undefined;
  let closed = false;
  const buttons = [play, capture, measure];
  const update = () => {
    for (const button of buttons) button.disabled = !sequence || !!active;
    stop.hidden = !active;
  };
  update();
  const getTarget = typeof source === "function" ? source : () => source;
  if (!(getTarget()?.camera instanceof THREE.PerspectiveCamera)) { controls.remove(); return () => {}; }

  type FixedPose = { shot: string; time: number; sample: () => Promise<void> };
  type ThroughputObserver = (shot: string, timing: ViewportThroughputProfile) => void | Promise<void>;
  type RouteSample = { shot: string; time: number };
  type RouteFrame = RouteSample & { cut: boolean };
  type RouteDiagnostics = { onStart?: () => void; samples?: readonly RouteSample[]; inspectFrameIndex?: number };
  async function run(mode: "play" | "play-timing" | "capture" | "benchmark" | "encode" | "probe" | "throughput" | "route-throughput", fps = 30,
    receive?: Parameters<typeof encodeChoreography>[2], fixed?: FixedPose, onThroughputShot?: ThroughputObserver, route?: RouteDiagnostics) {
    if (!sequence || active || closed) throw Error("Select a camera sequence and wait for the current run to finish.");
    const target = getTarget();
    if (!target || !(target.camera instanceof THREE.PerspectiveCamera)) throw Error("Open a perspective view before playing the sequence.");
    const camera = target.camera;
    const plan = sequence;
    const playback = mode === "play-timing" ? {
      timeOrigin: performance.timeOrigin,
      startedMs: performance.now(),
      finishedMs: 0,
      context: target.captureContext?.(),
      frames: [] as { shot: string; time: number; rafMs: number; startMs: number; endMs: number;
        width: number; height: number; visibility: DocumentVisibilityState }[],
    } : undefined;
    const samples = route?.samples, inspectFrameIndex = route?.inspectFrameIndex;
    const inspectSnapshot = inspectFrameIndex !== undefined ? target.inspectFilmSnapshot?.bind(target) : undefined;
    if (inspectFrameIndex !== undefined && (!samples || !inspectSnapshot || !Number.isSafeInteger(inspectFrameIndex)
      || inspectFrameIndex < 0 || inspectFrameIndex >= samples.length)) throw Error("Choose a valid recorded frame for CPU inspection.");
    const snapshot = samples ? target.renderFilmSnapshot?.bind(target) : undefined;
    if (samples && (!exposure || !snapshot || !samples.length))
      throw Error("A fixed route replay requires authored samples and a published snapshot renderer.");
    if (mode === "probe") {
      const shot = plan.shots.find(s => s.id === fixed?.shot);
      if (!exposure || !fixed || !shot || !Number.isFinite(fixed.time) || fixed.time < 0 || fixed.time > shotDuration(shot))
        throw Error("Choose an authored shot and a time inside its duration.");
    }
    const job = active = new AbortController();
    const canvas = target.renderer.domElement;
    const width = canvas.width, height = canvas.height;
    const original = { position: camera.position.clone(), quaternion: camera.quaternion.clone(), fov: camera.fov,
      target: target.controls.target.clone() };
    const enabled = target.controls.enabled;
    const restoreRedraws = target.suspendRedraws?.();
    const oldParent = camera.parent;
    target.controls.enabled = false;
    update();
    select.disabled = true;
    let stopRecorder: (() => Promise<Blob>) | undefined;
    let encoder: ChoreographyEncoder | undefined;
    const results: Record<string, ViewportProfile> = {};
    const throughputShots: Record<string, ViewportThroughputProfile> = {};
    let video: Blob | undefined;
    const context = canvas.getContext(target.backend === "webgl" ? "webgl2" : "webgpu");
    const gl = target.backend === "webgl" ? context as WebGL2RenderingContext | null : null;
    const debug = gl?.getExtension("WEBGL_debug_renderer_info");
    const adapter = target.backend === "webgpu"
      ? (target.renderer.backend as unknown as { device?: GPUDevice }).device?.adapterInfo : undefined;
    const gpu = adapter?.description || adapter?.vendor || gl?.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
    try {
      status.textContent = "Preparing camera sequence…";
      if (!prepared) {
        const staged = await prepare(plan, await loadAssets(plan), target);
        if (job.signal.aborted) staged.dispose();
        else prepared = staged;
      }
      job.signal.throwIfAborted();
      if (!oldParent) target.scene.add(camera);
      if (mode === "encode") {
        if (!receive) throw Error("The offline encoder needs an output.");
        encoder = await encodeChoreography(target, fps, receive);
      }
      if (mode === "route-throughput") {
        let duration = 0;
        const timeline = plan.shots.map(shot => {
          const start = duration;
          duration += shotDuration(shot);
          return { shot, start, end: duration };
        });
        const frames: RouteFrame[] = [];
        let filmSeconds = 0;
        let lastOrdinal = -1, lastTime = 0;
        const replay = samples?.map(({ shot, time }) => {
          const ordinal = timeline.findIndex(entry => entry.shot.id === shot);
          const segment = timeline[ordinal];
          if (!segment || ordinal < lastOrdinal || !Number.isFinite(time) || time < 0 || time > shotDuration(segment.shot)
            || (ordinal === lastOrdinal && time < lastTime)) throw Error("Recorded route samples must follow the authored shot order and time range.");
          lastOrdinal = ordinal;
          lastTime = time;
          return { segment, time };
        });
        let cpuInspection: ReturnType<NonNullable<ChoreographyTarget["inspectFilmSnapshot"]>> | undefined;
        const render = replay && snapshot ? () => {
          if (inspectSnapshot && frames.length - 1 === inspectFrameIndex) cpuInspection = inspectSnapshot(filmSeconds);
          else snapshot(filmSeconds);
        } : () => target.render();
        const timing = await profileViewportThroughput({ ...target, render, suspendRedraws: undefined }, job.signal, {
          warmupMs: 0, durationMs: duration * 1000, drawLimitExclusive: STUDIO_FRAME_DRAW_LIMIT,
          sampleCompletionNotices: true, frameCount: replay?.length,
          onStage(stage) { if (stage === "throughput") route?.onStart?.(); },
          positionFrame(progress) {
            const seconds = duration * progress;
            const sample = replay?.[frames.length];
            const segment = sample?.segment ?? timeline.find(entry => seconds < entry.end) ?? timeline.at(-1)!;
            const time = sample?.time ?? Math.min(shotDuration(segment.shot), seconds - segment.start);
            filmSeconds = segment.start + time;
            const previous = frames.at(-1);
            const cut = !!previous && previous.shot !== segment.shot.id;
            if (!previous || cut) status.textContent = segment.shot.id + " · continuous throughput";
            applyPose(target, camera, segment.shot, time);
            frames.push({ shot: segment.shot.id, time, cut });
          },
        });
        return { report: { sequence: plan.id, backend: target.backend, gpu, width, height, shots: results, encoded: 0,
          routeThroughput: { duration, frames, timing, ...(replay && { fixedSamples: true as const }),
            ...(cpuInspection && { inspectedFrame: { index: inspectFrameIndex, profile: cpuInspection } }) } }, video };
      }
      if (mode === "capture") stopRecorder = record(canvas, fps);
      let encoded = 0, nextCut = 0;
      for (const shot of plan.shots) {
        job.signal.throwIfAborted();
        if (fixed && shot.id !== fixed.shot) continue;
        status.textContent = shot.id;
        if (fixed) {
          applyPose(target, camera, shot, fixed.time);
          await fixed.sample();
          continue;
        }
        const duration = shotDuration(shot);
        if (encoder) {
          nextCut += duration;
          const start = encoded, end = Math.round(nextCut * fps);
          for (; encoded < end; encoded++) {
            job.signal.throwIfAborted();
            if (canvas.width !== width || canvas.height !== height) throw Error("The viewport changed during the sequence.");
            applyPose(target, camera, shot, (encoded - start) / fps);
            await encoder.draw(encoded, encoded === start || encoded % (fps * 2) === 0);
          }
          continue;
        }
        if (mode === "benchmark" || mode === "throughput") {
          // The sequence has already suspended redraws for the whole run.
          const captureTarget = { ...target, suspendRedraws: undefined };
          const options = { durationMs: duration * 1000, drawLimitExclusive: STUDIO_FRAME_DRAW_LIMIT,
            positionFrame: (progress: number) => applyPose(target, camera, shot, duration * progress),
            onStage: (stage: string) => { status.textContent = shot.id + " · " + stage; } };
          if (mode === "benchmark") {
            results[shot.id] = await profileViewport(captureTarget, job.signal, options);
          } else {
            const timing = await profileViewportThroughput(captureTarget, job.signal, options);
            throughputShots[shot.id] = timing;
            await onThroughputShot?.(shot.id, timing);
          }
          continue;
        }
        const start = await nextFrame(job.signal);
        for (let now = start; ; now = await nextFrame(job.signal)) {
          job.signal.throwIfAborted();
          if (mode === "capture" && (canvas.width !== width || canvas.height !== height)) throw Error("The viewport changed during capture.");
          const time = Math.min(duration, (now - start) / 1000);
          const startMs = playback ? performance.now() : 0;
          applyPose(target, camera, shot, time);
          target.render();
          if (playback) playback.frames.push({ shot: shot.id, time, rafMs: now, startMs, endMs: performance.now(),
            width: canvas.width, height: canvas.height, visibility: document.visibilityState });
          if (time === duration) break;
        }
      }
      await encoder?.finish();
      if (stopRecorder) { const stop = stopRecorder; stopRecorder = undefined; video = await stop(); }
      return { report: { sequence: plan.id, backend: target.backend, gpu, width, height, shots: results, encoded,
        ...(mode === "throughput" && { throughputShots }), ...(playback && { playback }) }, video };
    } finally {
      try { if (stopRecorder) await stopRecorder(); }
      finally {
        encoder?.close();
        if (prepared) {
          for (const list of prepared.children.values()) for (const { object } of list) object.visible = false;
          for (const title of prepared.titles.values()) title.visible = false;
        }
        if (!oldParent) camera.removeFromParent();
        camera.position.copy(original.position);
        camera.quaternion.copy(original.quaternion);
        camera.fov = original.fov;
        camera.updateProjectionMatrix();
        target.controls.target.copy(original.target);
        target.controls.enabled = enabled;
        restoreRedraws?.();
        if (!closed) target.render();
        active = undefined;
        update();
        select.disabled = false;
        if (!closed) status.textContent = "";
        if (playback) playback.finishedMs = performance.now();
      }
    }
  }

  function applyPose(target: ChoreographyTarget, camera: THREE.PerspectiveCamera, shot: CameraShot, time: number) {
    const pose = sampleCamera(shot, time);
    camera.position.fromArray(pose.position);
    const look = target.controls.target.fromArray(pose.target);
    if (target.up !== "z") { camera.position.applyQuaternion(yUp); look.applyQuaternion(yUp); }
    camera.lookAt(look);
    camera.fov = pose.fov;
    camera.updateProjectionMatrix();
    const height = Math.tan(camera.fov * degree / 2);
    for (const [item, title] of prepared!.titles) {
      title.visible = item === shot;
      if (!title.visible) continue;
      title.scale.set(height * Math.min(camera.aspect, 16 / 9), height * Math.min(1, camera.aspect * 9 / 16), 1);
      title.material.opacity = Math.min(time * 3, 1);
    }
    for (const [item, list] of prepared!.children) for (const { object, mixer, action } of list) {
      object.visible = item === shot;
      if (!object.visible) continue;
      action.time = Math.min(time, action.getClip().duration);
      mixer.update(0);
    }
  }

  function fail(error: unknown) { if (!closed) status.textContent = error instanceof Error ? error.message : String(error); }
  select.onchange = async () => {
    const file = select.files?.[0];
    if (!file) return;
    try {
      sequence = parseCameraSequence(JSON.parse(await file.text()));
      prepared?.dispose();
      prepared = undefined;
      status.textContent = sequence.id;
    } catch (error) { fail(error); }
    update();
  };
  play.onclick = () => void run("play").catch(fail);
  stop.onclick = () => active?.abort(new DOMException("Sequence stopped.", "AbortError"));
  capture.onclick = () => void run("capture").then(({ video }) => download(video!, `${sequence!.id}.webm`), fail);
  measure.onclick = () => void run("benchmark").then(({ report }) =>
    download(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }), `${sequence!.id}-benchmark.json`), fail);
  // The automation probe reads the same camera, clip pose and canonical mesh selection that produced the captured frame.
  function inspectPose() {
    const target = getTarget();
    if (!target || !(target.camera instanceof THREE.PerspectiveCamera)) throw Error("A perspective view is required.");
    const selected: string[] = [], visibleMeshNames: string[] = [];
    target.scene.traverseVisible(object => {
      if (!(object as THREE.Mesh).isMesh) return;
      visibleMeshNames.push(object.name);
      if (typeof object.userData.source?.id === "string") selected.push(object.userData.source.id);
    });
    const actors: { asset: string; time: number; duration: number; transform: number[][] }[] = [];
    for (const [shot, list] of prepared?.children ?? []) for (const [i, actor] of list.entries()) {
      if (!actor.object.visible) continue;
      const transform: number[][] = [];
      actor.object.traverse(part => transform.push([...part.position.toArray(), ...part.quaternion.toArray(), ...part.scale.toArray()]));
      actors.push({ asset: shot.actors![i].asset, time: actor.action.time, duration: actor.action.getClip().duration, transform });
    }
    const titles = [...(prepared?.titles ?? [])].filter(([, title]) => title.visible)
      .map(([shot, title]) => ({ text: shot.title!.text, opacity: title.material.opacity }));
    return { shot: status.textContent, captureContext: target.captureContext?.(), up: target.up ?? "y", camera: { position: target.camera.position.toArray(),
      target: target.controls.target.toArray(), fov: target.camera.fov }, actors, titles,
      selectionKind: selected.length ? "packet-source-ids" : "visible-mesh-names", selected: selected.length ? selected : visibleMeshNames };
  }
  function frameClock() {
    const target = getTarget();
    return target?.backend === "webgpu" ? target.renderer.info.frame : target?.renderer.info.render.frame;
  }
  async function withShotPose(shot: string, time: number, sample: () => Promise<void>) {
    await run("probe", 60, undefined, { shot, time, sample });
  }
  const runThroughput = (onShot?: ThroughputObserver) => run("throughput", 30, undefined, undefined, onShot);
  const runRouteThroughput = (onStart?: () => void) => run("route-throughput", 30, undefined, undefined, undefined, { onStart });
  const replayRouteSamples = (samples: readonly RouteSample[], onStart?: () => void, inspectFrameIndex?: number) =>
    run("route-throughput", 30, undefined, undefined, undefined, { samples, onStart, inspectFrameIndex });
  const probe = window as Window & { __studioChoreography?: { run: typeof run; inspectPose: typeof inspectPose;
    frameClock: typeof frameClock; withShotPose: typeof withShotPose; runThroughput: typeof runThroughput;
    runRouteThroughput: typeof runRouteThroughput; replayRouteSamples: typeof replayRouteSamples } };
  if (exposure) probe.__studioChoreography = { run, inspectPose, frameClock, withShotPose, runThroughput, runRouteThroughput, replayRouteSamples };
  const dispose = () => {
    closed = true;
    active?.abort();
    prepared?.dispose();
    controls.remove();
    if (probe.__studioChoreography?.run === run) delete probe.__studioChoreography;
    window.removeEventListener("pagehide", dispose);
  };
  window.addEventListener("pagehide", dispose, { once: true });
  return dispose;
}
