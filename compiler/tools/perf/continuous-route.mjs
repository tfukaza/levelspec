import { worstSecond } from "./playback-cadence.mjs";

/** Fewest GPU completion notices observed in a complete one-second window of an uncapped lap. */
export function worstCompletionSecond({frames,timing}) {
  const intervals = timing.completionNoticeIntervalsMs;
  if (!intervals || !frames.length) return null;
  let elapsed = 0;
  const notices = [{completedMs:0, shot:frames[0].shot, time:0}];
  for (const [index, frame] of frames.entries()) {
    elapsed += intervals[index];
    notices.push({completedMs:elapsed, shot:frame.shot, time:frame.time});
  }
  return worstSecond(notices, frame => frame.completedMs);
}

/** Captures a GPU endpoint after each submitted frame on one uninterrupted route.
 * Kept separate from the clean wall-clock lap because the markers add GPU work. */
export async function captureContinuousGpuRoute() {
  const film = window.__studioChoreography, view = window.__worldSpecView;
  if (view.backend !== "webgpu" || !film.runRouteThroughput) throw Error("Continuous WebGPU choreography is unavailable.");
  const {device} = view.renderer.backend;
  if (!device.features.has("timestamp-query")) throw Error("Continuous acceptance needs WebGPU timestamp queries.");
  const queue = device.queue;
  const original = queue.onSubmittedWorkDone, own = Object.getOwnPropertyDescriptor(queue, "onSubmittedWorkDone");
  const chunkSize = 512, chunks = [], notices = [];
  let marks = 0, start, armed = false;

  function mark() {
    const index = marks++;
    if (index % chunkSize === 0) chunks.push(device.createQuerySet({type:"timestamp",count:chunkSize}));
    const encoder = device.createCommandEncoder({label:"Continuous trailer frame endpoint"});
    const pass = encoder.beginComputePass({timestampWrites:{querySet:chunks.at(-1),endOfPassWriteIndex:index % chunkSize}});
    pass.end();
    queue.submit([encoder.finish()]);
  }

  function arm() {
    if (armed) throw Error("The route attempted to reset its continuous clock.");
    start = performance.now();
    mark();
    Object.defineProperty(queue, "onSubmittedWorkDone", own ? {...own,value:submitted}
      : {configurable:true,writable:true,value:submitted});
    armed = true;
  }

  function submitted(...args) {
    const index = marks - 1;
    mark();
    const wait = Reflect.apply(original, this, args);
    wait.then(() => {notices[index] = performance.now();}, () => {notices[index] = null;});
    return wait;
  }

  let resolveBuffer, readback;
  try {
    const {report} = await film.runRouteThroughput(arm);
    const frames = report.routeThroughput?.frames.length;
    if (!armed || frames !== marks - 1 || frames !== notices.length || Array.from(notices).some(value => !Number.isFinite(value)))
      throw Error("Continuous renderer frames, hardware markers and completion notices did not align.");
    const bytes = chunks.length * chunkSize * 8;
    resolveBuffer = device.createBuffer({size:bytes,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC});
    readback = device.createBuffer({size:bytes,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
    const encoder = device.createCommandEncoder({label:"Read continuous trailer frame endpoints"});
    for (const [i, query] of chunks.entries()) {
      encoder.resolveQuerySet(query,0,Math.min(chunkSize,marks-i*chunkSize),resolveBuffer,i*chunkSize*8);
    }
    encoder.copyBufferToBuffer(resolveBuffer,0,readback,0,bytes);
    queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const times = new BigUint64Array(readback.getMappedRange(),0,marks);
    if (times.some((time,index) => !time || index > 0 && time < times[index-1]))
      throw Error("Missing or nonmonotonic continuous hardware timestamps.");
    const intervals = Array.from(times.subarray(1),(time,index)=>Number(time-times[index])/1e6);
    const fenceIntervals = notices.map((time,index) => time - (index ? notices[index-1] : start));
    if (fenceIntervals.some(ms => !Number.isFinite(ms) || ms < 0)) throw Error('Invalid continuous completion notices.');
    return {report,intervals,fenceIntervals};
  } finally {
    if (armed) {
      if (own) Object.defineProperty(queue,"onSubmittedWorkDone",own);
      else Reflect.deleteProperty(queue,"onSubmittedWorkDone");
    }
    readback?.destroy();
    resolveBuffer?.destroy();
    for (const query of chunks) query.destroy();
  }
}

function groupRouteFrames(expected, frames) {
  const order = new Map(expected.map((id, index) => [id, index]));
  const groups = new Map(expected.map(id => [id, []]));
  const cuts = [];
  let previous = -1, previousTime = -Infinity;
  for (const [index, frame] of frames.entries()) {
    const ordinal = order.get(frame.shot);
    const cut = previous >= 0 && ordinal !== previous;
    if (ordinal === undefined || ordinal < previous || !Number.isFinite(frame.time) || frame.time < 0
      || (ordinal === previous && frame.time < previousTime) || frame.cut !== cut)
      throw Error("Continuous frame labels do not match the authored film order.");
    groups.get(frame.shot).push(index);
    if (cut) cuts.push({from:expected[previous], to:frame.shot, index});
    previous = ordinal;
    previousTime = frame.time;
  }
  return { groups, cuts, missing: expected.filter(id => groups.get(id).length === 0) };
}

function timeShots(groups, intervals, targetFps, limit) {
  return Object.fromEntries([...groups].map(([id, indices]) => {
    const sorted = indices.map(index => intervals[index]).toSorted((a, b) => a - b);
    const elapsed = sorted.reduce((sum, ms) => sum + ms, 0);
    const fps = elapsed > 0 ? sorted.length * 1000 / elapsed : null;
    const p95 = sorted[Math.ceil(.95 * sorted.length) - 1] ?? null;
    return [id, {frames:sorted.length, completedFps:fps, p95Ms:p95,
      meetsTiming:fps !== null && fps >= targetFps && p95 <= limit}];
  }));
}

function attributeCutTiming(cuts, intervals, timing) {
  const timeline = timing.submissionTimeline;
  if (timeline) {
    const {startOffsetsMs, durationsMs} = timeline;
    if (![startOffsetsMs, durationsMs].every(samples => Array.isArray(samples) && samples.length === timing.frames
      && Array.from(samples).every(ms => Number.isFinite(ms) && ms >= 0))
      || startOffsetsMs.some((offset, i) => i > 0 && offset < startOffsetsMs[i - 1]))
      throw Error("Invalid continuous submission timeline.");
  }
  return cuts.map(cut => ({
    ...cut, completedIntervalMs: intervals[cut.index],
    ...(timeline && {
      submissionStartOffsetMs: timeline.startOffsetsMs[cut.index],
      synchronousSubmissionMs: timeline.durationsMs[cut.index],
      previousSynchronousSubmissionMs: timeline.durationsMs[cut.index - 1],
    }),
  }));
}

/** Qualify the ordinary completed-frame replay before running any GPU observers. */
export function summarizeCleanContinuousRoute(expected, {frames,timing,fixedSamples}, targetFps = 60) {
  if (fixedSamples) throw Error("Fixed samples are diagnostic and cannot qualify continuous playback.");
  if (!expected.length || new Set(expected).size !== expected.length || !Number.isFinite(targetFps) || targetFps <= 0)
    throw Error("Invalid continuous acceptance contract.");
  if (!frames.length || frames.length !== timing.frames) throw Error("The clean route has inconsistent frame labels.");
  if (!Number.isFinite(timing.fps) || timing.fps <= 0) throw Error("Missing completed route throughput.");

  const intervals = timing.completionNoticeIntervalsMs;
  if (intervals !== undefined && (!Array.isArray(intervals) || intervals.length !== frames.length
    || Array.from(intervals).some(ms => !Number.isFinite(ms) || ms < 0)))
    throw Error("Missing clean WebGPU completion notices.");

  const route = groupRouteFrames(expected, frames);
  const limit = 1000 / targetFps;
  const cleanCuts = intervals ? attributeCutTiming(route.cuts, intervals, timing) : null;
  // The completion promises share the browser's task queue. Their notices can
  // bunch together, so keep their p95 visible and qualify the sustained rate.
  const cleanShots = intervals ? timeShots(route.groups, intervals, targetFps, Infinity) : null;
  return {
    cleanShots, cleanCuts, cleanMissingShots:route.missing, cleanRouteCompletedFps:timing.fps,
    cleanOverBudgetCuts:cleanCuts?.filter(cut => cut.completedIntervalMs > limit) ?? null,
    meetsTiming:!route.missing.length && timing.fps >= targetFps && cleanShots !== null
      && Object.values(cleanShots).every(shot => shot.meetsTiming),
  };
}

/** Attribute hardware endpoints to the frame they finish, including the first
 * frame in the incoming shot. The diagnostic never changes the clean result. */
export function summarizeContinuousGpuRoute(expected, {frames,timing,fixedSamples}, intervals, clean, targetFps = 60) {
  const result = summarizeCleanContinuousRoute(expected, clean, targetFps);
  if (fixedSamples) throw Error("Fixed samples are diagnostic and cannot qualify continuous playback.");
  if (!frames.length || frames.length !== timing.frames || frames.length !== intervals.length
    || Array.from(intervals).some(ms => !Number.isFinite(ms) || ms < 0))
    throw Error("Missing continuous hardware frame evidence.");
  if (!Number.isFinite(timing.fps) || timing.fps <= 0) throw Error("Missing completed route throughput.");

  const measured = groupRouteFrames(expected, frames);
  const limit = 1000 / targetFps;
  const cuts = attributeCutTiming(measured.cuts, intervals, timing);
  const shots = timeShots(measured.groups, intervals, targetFps, limit);
  return {
    ...result, shots, cuts, missingShots:measured.missing, overBudgetCuts:cuts.filter(cut => cut.completedIntervalMs > limit),
    measuredRouteCompletedFps:timing.fps,
    diagnosticMeetsTiming:!measured.missing.length && Object.values(shots).every(shot => shot.meetsTiming),
  };
}
