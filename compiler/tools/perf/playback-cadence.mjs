function metrics(intervals, budgetMs) {
  const sorted = intervals.toSorted((a, b) => a - b);
  return {
    intervals: sorted.length,
    p95Ms: sorted[Math.ceil(sorted.length * .95) - 1] ?? null,
    worstMs: sorted.at(-1) ?? null,
    lateIntervals: sorted.filter(interval => interval > budgetMs).length,
  };
}

/** Fewest submissions in a complete one-second window (start, start + 1000]. */
export function worstSecond(frames, timestamp = frame => frame.rafMs) {
  let end = 0, result = null;
  for (let start = 0; start < frames.length; start++) {
    const until = timestamp(frames[start]) + 1000;
    if (until > timestamp(frames.at(-1))) break;
    while (end < frames.length && timestamp(frames[end]) <= until) end++;
    const count = end - start - 1;
    if (!result || count < result.fps) result = {fps:count, shot:frames[start].shot, time:frames[start].time};
  }
  return result;
}

/** Measure the timing of ordinary Play submissions. GPU completion is verified in a separate run. */
export function summarizePlaybackCadence(shots, playback, {
  targetFps = 60, width = 1920, height = 1080, timestampQuantumMs = .1, maxConsecutiveMissedRefreshes = 1,
} = {}) {
  const lookup = new Map(shots.map((shot, i) => [shot.id, i]));
  if (!shots.length || lookup.size !== shots.length || shots.some(({id, duration}) =>
    typeof id !== 'string' || !id || !Number.isFinite(duration) || duration <= 0) ||
    !Number.isFinite(targetFps) || targetFps <= 0 ||
    !Number.isFinite(timestampQuantumMs) || timestampQuantumMs < 0 ||
    !Number.isSafeInteger(maxConsecutiveMissedRefreshes) || maxConsecutiveMissedRefreshes < 0 ||
    !Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw Error('Invalid playback cadence contract.');
  }
  if (!Array.isArray(playback.frames) || !playback.frames.length ||
    !Number.isFinite(playback.startedMs) || !Number.isFinite(playback.finishedMs) ||
    playback.finishedMs < playback.startedMs) throw Error('Missing ordinary Play timing.');
  const refreshMs = 1000 / targetFps;
  const budgetMs = refreshMs + timestampQuantumMs;
  const groups = shots.map(({id}) => ({id, frames: 0, intervals: [], firstTime: null, lastTime: null}));
  const intervals = [], cuts = [], severeHitches = [];
  let worstMissedRefreshStreak = 0;
  let previousFrame, previousOrdinal = -1;
  for (const frame of playback.frames) {
    const ordinal = lookup.get(frame.shot);
    if (ordinal === undefined || ordinal < previousOrdinal || frame.width !== width || frame.height !== height ||
      frame.visibility !== 'visible' || !Number.isFinite(frame.rafMs) || !Number.isFinite(frame.time) ||
      frame.time < 0 || frame.time > shots[ordinal].duration ||
      (previousFrame && (frame.rafMs <= previousFrame.rafMs ||
        ordinal === previousOrdinal && frame.time < previousFrame.time))) throw Error('Playback frame timing or view changed.');
    const group = groups[ordinal];
    group.frames++;
    group.firstTime ??= frame.time;
    group.lastTime = frame.time;
    if (previousFrame) {
      const interval = frame.rafMs - previousFrame.rafMs;
      group.intervals.push(interval);
      intervals.push(interval);
      const missedRefreshes = Math.max(0,Math.floor((interval + timestampQuantumMs) / refreshMs) - 1);
      worstMissedRefreshStreak = Math.max(worstMissedRefreshStreak, missedRefreshes);
      if (missedRefreshes > maxConsecutiveMissedRefreshes) {
        severeHitches.push({shot:frame.shot,time:frame.time,intervalMs:interval,missedRefreshes});
      }
      if (ordinal !== previousOrdinal) cuts.push({from:previousFrame.shot,to:frame.shot,intervalMs:interval});
    }
    previousFrame = frame;
    previousOrdinal = ordinal;
  }
  const summaries = groups.map(({id,frames,firstTime,lastTime,intervals}, index) => ({
    id, frames, firstTime, lastTime, ...metrics(intervals,budgetMs),
    complete: frames >= 2 && firstTime === 0 && Math.abs(lastTime - shots[index].duration) < 1e-8,
  }));
  const routeMs = playback.frames.at(-1).rafMs - playback.frames[0].rafMs;
  const playbackFps = routeMs > 0 ? intervals.length * 1000 / routeMs : null;
  const lateCuts = cuts.filter(cut => cut.intervalMs > budgetMs);
  return {
    targetFps, budgetMs, playbackFps, worstSecond:worstSecond(playback.frames), ...metrics(intervals,budgetMs), shots: summaries, cuts, lateCuts,
    playbackWallMs: playback.finishedMs - playback.startedMs,
    maxConsecutiveMissedRefreshes, worstMissedRefreshStreak, severeHitches,
    meetsCadence: playbackFps !== null && playbackFps >= 1000 / budgetMs && lateCuts.length === 0 && severeHitches.length === 0 &&
      summaries.every(shot => shot.complete && shot.p95Ms !== null && shot.p95Ms <= budgetMs),
  };
}

/** Use the ordinary choreography loop's inlined timestamps. No scene or queue hooks are installed. */
export async function capturePlaybackCadence(marks) {
  const view = window.__worldSpecView, film = window.__studioChoreography;
  if (view?.backend !== 'webgpu' || !film?.run ||
    window.__superspecDrawAudit || window.__completionTraces || window.__stoaFrameFloor) {
    throw Error('Ordinary WebGPU Play requires a clean viewer.');
  }
  const queue = view.renderer.backend.device.queue;
  await queue.onSubmittedWorkDone();
  if (marks) performance.mark(marks.begin);
  const { report } = await film.run('play-timing');
  await queue.onSubmittedWorkDone();
  if (marks) performance.mark(marks.end);
  if (!report.playback || report.playback.context?.studioGraphics?.label !== 'High' ||
    !(report.playback.context.studioGraphics.settings.renderScale === 1)) {
    throw Error('The viewer did not record the expected High Play cadence.');
  }
  return report;
}

/** Use the marked page renderer's Chrome compositor submissions. Excludes browser-process events. */
export function summarizeCompositorCadence(events, {begin, end, targetFps = 60, timestampQuantumMs = .1}) {
  const starts = events.filter(event => event.name === begin);
  const ends = events.filter(event => event.name === end);
  if (starts.length !== 1 || ends.length !== 1 || starts[0].pid !== ends[0].pid ||
    !Number.isFinite(starts[0].ts) || !Number.isFinite(ends[0].ts) || ends[0].ts <= starts[0].ts ||
    !Number.isFinite(targetFps) || targetFps <= 0 ||
    !Number.isFinite(timestampQuantumMs) || timestampQuantumMs < 0) {
    throw Error('Invalid marked Play compositor span.');
  }
  const start = starts[0], finish = ends[0];
  const submissions = events.filter(event => event.pid === start.pid && event.ph === 'X' &&
    event.name === 'Graphics.Pipeline' && event.args?.chrome_graphics_pipeline?.step === 'STEP_SUBMIT_COMPOSITOR_FRAME' &&
    event.ts >= start.ts && event.ts < finish.ts).map(event => event.ts).toSorted((a,b) => a - b);
  const intervals = submissions.slice(1).map((time,index) => (time - submissions[index]) / 1000);
  const budgetMs = 1000 / targetFps + timestampQuantumMs;
  return {
    rendererPid: start.pid, submissions: submissions.length, budgetMs, ...metrics(intervals,budgetMs),
    firstSubmitOffsetMs: submissions.length ? (submissions[0] - start.ts) / 1000 : null,
    lastSubmitOffsetMs: submissions.length ? (submissions.at(-1) - start.ts) / 1000 : null,
    scope: 'Chrome compositor submissions for the marked page renderer.',
  };
}

/** Run the pacing check in a separate, normally synchronized Chrome session. */
export async function captureNormallySynchronizedPlay(page, marks) {
  const session = await page.context().browser().newBrowserCDPSession();
  try {
    const { arguments: flags } = await session.send('Browser.getBrowserCommandLine');
    if (flags.some(flag => /^--(?:disable-frame-rate-limit|disable-gpu-vsync)(?:=|$)/.test(flag))) {
      throw Error('User-visible Play cadence needs a normally synchronized browser.');
    }
  } finally {
    await session.detach();
  }
  return page.evaluate(capturePlaybackCadence, marks);
}



/** Trace compositor submissions on a separate ordinary Play lap. */
export async function captureCompositorPlayback(page) {
  const label = 'superspec-playback-' + Date.now();
  const marks = {begin: label + '-begin', end: label + '-end'};
  const session = await page.context().newCDPSession(page);
  const events = [];
  let tracing = false;
  session.on('Tracing.dataCollected', ({value}) => {
    for (const event of value) {
      if (event.name === marks.begin || event.name === marks.end ||
        event.name === 'Graphics.Pipeline' && event.args?.chrome_graphics_pipeline?.step === 'STEP_SUBMIT_COMPOSITOR_FRAME') {
        events.push(event);
      }
    }
  });
  try {
    await session.send('Tracing.start', {
      categories: 'benchmark,cc,blink.user_timing,viz,disabled-by-default-devtools.timeline.frame',
      transferMode: 'ReportEvents',
    });
    tracing = true;
    const playback = await captureNormallySynchronizedPlay(page, marks);
    const ended = new Promise(resolve => session.once('Tracing.tracingComplete', resolve));
    await session.send('Tracing.end');
    tracing = false;
    await ended;
    return {playback, metrics: summarizeCompositorCadence(events, marks), marks, events};
  } finally {
    try { if (tracing) await session.send('Tracing.end'); }
    finally { await session.detach(); }
  }
}
