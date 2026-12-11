import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeFrame, PassNode, Scene, PerspectiveCamera } from "three/webgpu";
import type { FrameProfileTarget } from "#render-engine";
import { installChoreography, type ChoreographyTarget } from "../../editor/native-choreography.ts";
import { encodeChoreography } from "../../editor/choreography-video.ts";
import { parseCameraSequence, sampleCamera, shotDuration, type CameraShot } from "../../browser/model/camera-sequence.ts";
import { readWorldProjectSettings } from "../../browser/model/world-project-settings.ts";

const shot: CameraShot = {
  id: "bridge",
  keyframes: [
    { time: 0, position: [0, 0, 2], target: [5, 0, 2], fov: 60 },
    { time: 2, position: [1, 0, 2], target: [5, 1, 2], fov: 57 },
    { time: 5, position: [3, 2, 2], target: [8, 1, 2], fov: 55 },
  ],
};
const cameraSequence = { version: 1, id: "stoa", shots: [shot] };

test("Studio settings retain shot order and the camera can seek in either direction", () => {
  const saved = readWorldProjectSettings(new TextEncoder().encode(JSON.stringify({ cameraSequence })));
  assert.deepEqual(saved.cameraSequence, cameraSequence);
  assert.equal(shotDuration(shot), 5);
  const key = shot.keyframes[1];
  assert.deepEqual(sampleCamera(shot, 8), shot.keyframes[2]);
  assert.deepEqual(sampleCamera(shot, 2), { position: key.position, target: key.target, fov: key.fov });
  assert.deepEqual(sampleCamera(shot, 1), { position: [.375, 0, 2], target: [5, .375, 2], fov: 58.875 });
  assert.deepEqual(sampleCamera(shot, -1), shot.keyframes[0]);
});

test("Studio rejects ambiguous cuts, invalid motion and external actor companions", () => {
  assert.throws(() => parseCameraSequence({ ...cameraSequence, shots: [shot, shot] }), /unique/);
  const keyframes = [shot.keyframes[0], { ...shot.keyframes[1], time: 0 }];
  assert.throws(() => parseCameraSequence({ ...cameraSequence, shots: [{ ...shot, keyframes }] }), /Invalid keyframe/);
  const actors = [{ space: "world", asset: "../other/actor.glb", position: [0, 0, 0] }];
  assert.throws(() => parseCameraSequence({ ...cameraSequence, shots: [{ ...shot, actors }] }), /Invalid actor/);
});

test("interactive choreography survives viewport reflow and restores the editor camera", async t => {
  const browser = Object.assign(new EventTarget(), {
    __studioChoreography: undefined as undefined | { run(mode: "play"): Promise<unknown> },
  });
  const element = () => ({ append() {}, before() {}, remove() {} });
  let now = 0;
  const globals = {
    window: browser, document: { createElement: element },
    requestAnimationFrame: (draw: (time: number) => void) => {
      queueMicrotask(() => draw(now += 1000));
      return now;
    },
    cancelAnimationFrame() {},
  };
  for (const [key, replacement] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: replacement });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key));
  }
  const camera = new PerspectiveCamera(), scene = new Scene(), aim = camera.position.clone();
  const canvas = { width: 420, height: 300, getContext: () => null };
  const poses: number[][] = [];
  const view = { backend: "webgpu", scene, camera, renderer: { domElement: canvas, backend: {} },
    controls: { enabled: true, target: aim }, up: "z",
    render() { poses.push(camera.position.toArray()); canvas.height = 250; },
  } as unknown as ChoreographyTarget;
  const release = installChoreography(element() as unknown as HTMLElement, view,
    { version: 1, id: "resize", shots: [shot] }, undefined, true);
  try {
    await browser.__studioChoreography!.run("play");
    assert.deepEqual(poses[0], shot.keyframes[0].position);
    assert.deepEqual(poses.at(-2), shot.keyframes.at(-1)!.position);
    assert.deepEqual(poses.at(-1), [0, 0, 0]);
  } finally { release(); }
});

test("continuous throughput submits both shots on one clock with no warmup between them", async t => {
  type TimelineReport = { routeThroughput: {
    duration: number; fixedSamples?: boolean; frames: { shot: string; time: number; cut: boolean }[];
    inspectedFrame?: { index: number; profile: { instrumentedMs: number } };
    timing: { frames: number; width: number; height: number; fps: number; completionNoticeIntervalsMs: number[] };
  } };
  const browser = Object.assign(new EventTarget(), {
    __studioChoreography: undefined as undefined | { runRouteThroughput(begin: () => void): Promise<{ report: TimelineReport }>;
      replayRouteSamples(samples: {shot:string; time:number}[], begin?: () => void, inspectFrameIndex?: number): Promise<{report: TimelineReport}> },
  });
  const element = () => ({ append() {}, before() {}, remove() {} });
  let ms = 0, starts = 0, fences = 0, rendered = 0;
  const globals = {
    window: browser, document: { createElement: element }, performance: { now: () => ms },
  };
  for (const [key, next] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: next });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  const sequence = parseCameraSequence({ ...cameraSequence, shots: [
    { id: "street", keyframes: [shot.keyframes[0], { ...shot.keyframes[1], time: .024 }] },
    { id: "lobby", keyframes: [{ ...shot.keyframes[0], position: [10, 0, 2] },
      { ...shot.keyframes[1], time: .024, position: [11, 0, 2] }] },
  ] });
  const camera = new PerspectiveCamera(), scene = new Scene(), geometry = { drawRange: { start: 0, count: 3 } };
  const info = { frame: 0, autoReset: true, render: { drawCalls: 0, triangles: 0 },
    reset() { this.render.drawCalls = this.render.triangles = 0; } };
  const renderer = {
    domElement: { width: 1920, height: 1080, getContext: () => null }, info, inspector: { nodeFrame: new NodeFrame() },
    backend: { device: { queue: { onSubmittedWorkDone() { fences++; return Promise.resolve(); } } } },
  };
  const positions: number[] = [], authoredSeconds: number[] = [], inspected: number[] = [];
  const target = {
    backend: "webgpu", scene, camera, renderer, controls: { enabled: true, target: camera.position.clone() }, up: "z",
    render() {
      rendered++; ms += 8; positions.push(camera.position.x); info.render.drawCalls++;
      scene.onAfterRender(renderer as never, scene, camera, geometry as never, {} as never, null);
    },
    renderFilmSnapshot(this: ChoreographyTarget, seconds: number) {
      authoredSeconds.push(seconds);
      ms += 60;
      this.render();
    },
    inspectFilmSnapshot(this: ChoreographyTarget, seconds: number) {
      inspected.push(seconds);
      this.renderFilmSnapshot!(seconds);
      return { instrumentedMs: 68, stages: [], unavailable: [], notes: [] };
    },
  } as unknown as ChoreographyTarget;
  const restore = installChoreography(element() as unknown as HTMLElement, target, sequence, undefined, true);
  try {
    const { report } = await browser.__studioChoreography!.runRouteThroughput(() => { starts++; });
    const { frames, duration, timing } = report.routeThroughput;
    assert.equal(duration, .048);
    assert.equal(timing.frames, 6);
    assert.equal(starts, 1);
    assert.equal(fences, timing.frames);
    assert.equal(rendered, timing.frames + 1, "only the viewport restoration draws outside the measured run");
    assert.equal(timing.fps, 125);
    assert.deepEqual(timing.completionNoticeIntervalsMs, [8, 8, 8, 8, 8, 8]);
    assert.deepEqual([timing.width,timing.height], [1920,1080]);
    assert.deepEqual(frames.map(frame => frame.shot), ["street","street","street","lobby","lobby","lobby"]);
    assert.deepEqual(frames.map(frame => frame.cut), [false,false,false,true,false,false]);
    assert.ok(Math.abs(frames[3].time) < 1e-8);
    assert.equal(positions[3], 10);
    assert.equal(positions.at(-1), 0);
    assert.equal(authoredSeconds.length, 0);

    const samples = [{shot:"street",time:.016},{shot:"lobby",time:.004},{shot:"lobby",time:.023}];
    const replay = (await browser.__studioChoreography!.replayRouteSamples(samples, undefined, 1)).report.routeThroughput;
    assert.equal(replay.fixedSamples, true);
    assert.equal(replay.timing.frames, 3);
    assert.deepEqual(replay.frames, samples.map((sample,i) => ({...sample,cut:i===1})));
    assert.deepEqual(authoredSeconds, [.016,.024+.004,.024+.023]);
    assert.deepEqual(inspected,[.024+.004]);
    assert.equal(replay.inspectedFrame?.index,1);
    assert.equal(replay.inspectedFrame?.profile.instrumentedMs,68);
    assert.deepEqual(replay.timing.completionNoticeIntervalsMs, [68,68,68]);
    assert.equal(positions.at(-1), 0);
    await assert.rejects(browser.__studioChoreography!.replayRouteSamples(samples.toReversed()), /authored shot order/);
    await assert.rejects(browser.__studioChoreography!.replayRouteSamples(samples, undefined, 3), /valid recorded frame/);
  } finally { restore(); }
});

test("play timing retains both ends of each shot across a stall and excludes the editor restore", async t => {
  type Result = {report: {playback?: {startedMs:number; finishedMs:number;
    frames: {shot:string; time:number; rafMs:number; startMs:number; endMs:number}[]}}};
  const browser = Object.assign(new EventTarget(), {
    __studioChoreography: undefined as undefined | { run(mode: "play" | "play-timing"): Promise<Result> },
  });
  const element = () => ({ append() {}, before() {}, remove() {} });
  let clock = 0;
  const globals = { window: browser, document: { createElement: element, visibilityState: "visible" },
    performance: { now: () => clock },
    requestAnimationFrame: (callback: (now: number) => void) => { queueMicrotask(() => callback(clock += 16)); return 1; },
    cancelAnimationFrame() {},
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key));
  }
  const camera = new PerspectiveCamera(), scene = new Scene(), poses: number[][] = [];
  const view = { backend: "webgpu", scene, camera, controls: { enabled: true, target: camera.position.clone() }, up: "z",
    renderer: { domElement: { width: 1920, height: 1080, getContext: () => null }, backend: {} },
    render() { poses.push(camera.position.toArray()); clock += 6000; },
  } as unknown as ChoreographyTarget;
  const release = installChoreography(element() as unknown as HTMLElement, view,
    { ...cameraSequence, version: 1, shots: [shot, { ...shot, id: "next" }] }, undefined, true);
  try {
    const plain = await browser.__studioChoreography!.run("play");
    const reference = poses.splice(0);
    assert.equal(plain.report.playback, undefined);
    const {report} = await browser.__studioChoreography!.run("play-timing");
    assert.deepEqual(poses, reference);
    const frames = report.playback!.frames;
    assert.ok(report.playback!.startedMs <= frames[0].startMs);
    assert.ok(report.playback!.finishedMs >= frames.at(-1)!.endMs + 6000);
    assert.deepEqual(frames.map(f => [f.shot, f.time]), [["bridge",0],["bridge",5],["next",0],["next",5]]);
    assert.deepEqual(frames.map(f => f.endMs - f.startMs), [6000,6000,6000,6000]);
    assert.equal(frames[2].rafMs - frames[1].rafMs, 6016);
    assert.equal(reference.length, frames.length + 1);
  } finally { release(); }
});

test("offline Studio encoding renders each WebGPU pose through a fresh scene pass in a single animation tick", async t => {
  const nodeFrame = new NodeFrame();
  const pass = new PassNode("color", new Scene(), new PerspectiveCamera());
  const canvas = { width: 4, height: 4, sample: -1 };
  let pose = 0;
  const samples: number[] = [];
  pass.updateBefore = () => { canvas.sample = pose; };
  const target = {
    backend: "webgpu", renderer: { domElement: canvas, info: {}, inspector: { nodeFrame } },
    render() { nodeFrame.updateBeforeNode(pass); },
  } as unknown as FrameProfileTarget;
  const globals = ["VideoFrame", "VideoEncoder"] as const;
  const originals = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  t.after(() => globals.forEach((key, i) => {
    if (originals[i]) Object.defineProperty(globalThis, key, originals[i]!);
    else Reflect.deleteProperty(globalThis, key);
  }));
  Object.defineProperty(globalThis, "VideoFrame", { configurable: true, value: class {
    sample = canvas.sample;
    close() {}
  } });
  Object.defineProperty(globalThis, "VideoEncoder", { configurable: true, value: class {
    static async isConfigSupported() { return { supported: true }; }
    encodeQueueSize = 0;
    configure() {}
    encode(frame: { sample: number }) { samples.push(frame.sample); }
    async flush() {}
    close() {}
  } });
  const encoder = await encodeChoreography(target, 30, async () => {});
  try {
    for (const value of [13, 8, 42]) {
      pose = value;
      await encoder.draw(samples.length, samples.length === 0);
    }
    await encoder.finish();
    assert.deepEqual(samples, [13, 8, 42]);
  } finally { encoder.close(); pass.dispose(); }
});
