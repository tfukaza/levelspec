import { profileViewport, type FrameProfileTarget, type ViewportProfile } from "#render-engine";
import { STUDIO_FRAME_DRAW_LIMIT } from "./studio-performance-policy.ts";
import "./viewport-profiler.css";

const stageLabels = { warmup: "Warming up the viewport…", throughput: "Measuring completed frames…",
  breakdown: "Sampling render passes…", cpuLists: "Measuring object lists…", cpuStages: "Measuring CPU stages…" };
const ms = (value: number | undefined) => value === undefined ? "—"
  : value > 0 && value < .005 ? "<0.01 ms" : `${value.toFixed(2)} ms`;
const button = (label: string) => Object.assign(document.createElement("button"), { type: "button", textContent: label });

function profileTable(label: string, columns: string[], rows: string[][]) {
  const table = document.createElement("table");
  table.setAttribute("aria-label", label);
  const head = table.createTHead().insertRow();
  for (const value of columns) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = value;
    head.append(cell);
  }
  const body = table.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().textContent = value;
  }
  return table;
}

function disclosure(title: string, ...content: HTMLElement[]) {
  const details = document.createElement("details"), summary = document.createElement("summary");
  summary.textContent = title;
  details.append(summary, ...content);
  return details;
}

function note(text: string) {
  return Object.assign(document.createElement("p"), { className: "viewport-profiler-note", textContent: text });
}

function cpuReplay(title: string, replay: ViewportProfile["cpuStages"]) {
  const overhead = replay.overheadMs;
  const delta = `${overhead < 0 ? "−" : "+"}${Math.abs(overhead).toFixed(Math.abs(overhead) < .005 ? 3 : 2)} ms`;
  return [
    note(`${replay.samples} replay pairs · plain ${ms(replay.plainMs)} · instrumented ${ms(replay.instrumentedMs)} · overhead ${delta}`),
    profileTable(title, ["Stage", "Mean calls", "Exclusive mean"],
      replay.stages.map(stage => [stage.label, stage.calls.toFixed(1), ms(stage.exclusiveMs)])),
    ...(replay.unavailable.length ? [note(`No measurements for ${replay.unavailable.join(", ")}.`)] : []),
    ...(replay.notes.length ? [disclosure("Measurement notes", ...replay.notes.map(note))] : []),
  ];
}

/** Studio owns the panel and the current camera. The installed renderer owns the measurements. */
export function installViewportProfiler(anchor: HTMLElement, viewport: HTMLElement, getTarget: () => FrameProfileTarget | undefined) {
  const toggle = button("Profiler"), capture = button("Capture"), download = button("Save JSON");
  toggle.classList.add("desktop-tools");
  const panel = document.createElement("aside"), controls = document.createElement("div");
  const status = document.createElement("output"), results = document.createElement("div");
  panel.className = "viewport-profiler desktop-tools";
  panel.id = "viewport-profiler";
  panel.hidden = true;
  panel.setAttribute("aria-label", "Viewport profiler");
  toggle.setAttribute("aria-controls", panel.id);
  toggle.setAttribute("aria-expanded", "false");
  status.setAttribute("role", "status");
  status.dataset.profileState = "idle";
  status.textContent = "Capture the current viewport.";
  controls.className = "viewport-profiler-actions";
  controls.append(capture, download);
  download.disabled = true;
  panel.append(controls, status, results);
  viewport.after(panel);
  anchor.before(toggle);

  let active: AbortController | undefined, report: ViewportProfile | undefined;
  const stop = () => active?.abort();
  const hide = () => { if (document.hidden) stop(); };
  toggle.onclick = () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute("aria-expanded", String(!panel.hidden));
    if (panel.hidden) stop();
  };
  viewport.addEventListener("pointerdown", stop);
  viewport.addEventListener("wheel", stop, { passive: true });
  document.addEventListener("visibilitychange", hide);

  function display(sample: ViewportProfile) {
    const summary = document.createElement("p"), dominant = document.createElement("p");
    const { frameWallMs: wall, cpuStages, cpuLists } = sample;
    const graphics = sample.captureContext?.studioGraphics;
    const profile = graphics && typeof graphics === "object" && "label" in graphics && typeof graphics.label === "string"
      && "preset" in graphics && typeof graphics.preset === "string" ? `${graphics.label} (${graphics.preset}) · ` : "";
    summary.textContent = `${profile}${sample.backend === "webgpu" ? "WebGPU" : "WebGL"} · ${sample.width} × ${sample.height} · ${sample.fps.toFixed(1)} completed FPS · ${ms(wall.completed)}/frame`;
    const timing = document.createElement("p");
    timing.textContent = `CPU submit p95 ${ms(sample.cpuMs.p95)} · GPU p95 ${ms(sample.gpuMs?.p95)} · ${Math.round(sample.draws.p50).toLocaleString()} draws · ${Math.round(sample.triangles.p50).toLocaleString()} triangles`;
    const peak = sample.drawPeak;
    const drawSummary = note(`Renderer draw counters across all passes · p95 ${sample.draws.p95.toLocaleString()} · peak ${sample.draws.max.toLocaleString()} at frame ${peak.frame + 1} · ${peak.framesAtOrAboveLimit} of ${sample.frames} frames reached ${STUDIO_FRAME_DRAW_LIMIT.toLocaleString()} draws.`);
    const wallDetails = disclosure("Completed frame time",
      profileTable("Wall time per completed frame", ["Interval", "Mean / frame"], [
        ["CPU submission", ms(wall.submit)], ["Queue wait", ms(wall.queueWait)],
        ["Final queue drain", ms(wall.finalDrain)], ["Other loop work", ms(wall.other)], ["Total", ms(wall.completed)]]),
      note("These intervals divide the elapsed time of the warm throughput run. Queue waits include completion notification and browser scheduling. GPU execution is measured separately."));
    wallDetails.open = true;

    const largest = cpuLists?.stages[0];
    const cpuDetails = disclosure(largest ? `CPU stages · ${largest.label} ${ms(largest.exclusiveMs)}` : "CPU stages");
    const fine = cpuReplay("Per-draw CPU stages", cpuStages);
    if (cpuLists) {
      cpuDetails.append(note("The first replay times object lists as a whole. The per-draw replay measures their internal work. Each table sums to its own instrumented total."),
        ...cpuReplay("Render-list CPU stages", cpuLists), disclosure("Per-draw CPU stages", ...fine));
    } else {
      cpuDetails.append(...fine);
    }
    const resource = sample.ranking.toUpperCase();
    const rows = sample.phases.filter(row => row.cpuMs.mean >= .005 || (row.gpuMs?.mean ?? 0) >= .005);
    const first = rows[0];
    const limit = sample.limit === "unknown" ? "GPU timing unavailable"
      : sample.limit === "close" ? "Median CPU submit and GPU times are close" : `Median ${sample.limit === "gpu" ? "GPU" : "CPU submit"} time is higher`;
    dominant.textContent = first ? `${limit}. Largest measured ${resource} cost is ${first.label.toLowerCase()}.` : limit;

    const passTable = profileTable("Mean cost per render pass", ["Pass", "Draws", "CPU mean", "GPU mean"],
      rows.map(row => [row.label, row.draws.mean.toFixed(1), ms(row.cpuMs.mean), ms(row.gpuMs?.mean)]));
    const coverage = note(`${sample.frames} timed frames · ${sample.gpuSamples}/${sample.samples} GPU samples · ${sample.gpuPassSamples} with pass timings`);
    const { warnings, repeatedMeshes, instancedDraws, instances, surfaceBindings } = sample.drawDiagnostics;
    const instancing = document.createElement("p");
    instancing.textContent = `${instances.toLocaleString()} instances in ${instancedDraws.toLocaleString()} viewport draws`;
    const surfaces = document.createElement("p");
    surfaces.textContent = `${surfaceBindings.materials.toLocaleString()} submitted materials · ${surfaceBindings.materialChanges.toLocaleString()} material changes · ${surfaceBindings.baseColorMaps.toLocaleString()} base-color maps`;
    const drawWarnings = document.createElement("ul");
    drawWarnings.className = "viewport-profiler-warnings";
    for (const warning of warnings) {
      const item = document.createElement("li");
      item.textContent = warning;
      drawWarnings.append(item);
    }
    for (const { label, placements, draws, largestCompatibleGroup, instancedBatches } of repeatedMeshes) {
      const item = document.createElement("li");
      const binding = largestCompatibleGroup > 1 ? ` · ${largestCompatibleGroup} share geometry and material` : "";
      const batches = instancedBatches ? ` · ${instancedBatches.toLocaleString()} instance batches` : "";
      item.textContent = `${label} · ${placements.toLocaleString()} placements · ${draws.toLocaleString()} draws${batches}${binding}`;
      drawWarnings.append(item);
    }
    const passDetails = disclosure("Render passes", dominant, passTable, coverage);
    passDetails.open = true;
    const drawDetails = disclosure(warnings.length ? `Draw diagnostics · ${warnings.length} warning${warnings.length === 1 ? "" : "s"}` : "Draw diagnostics",
      instancing, surfaces, ...(drawWarnings.childElementCount ? [drawWarnings] : []));
    results.replaceChildren(summary, timing, drawSummary, wallDetails, cpuDetails, passDetails, drawDetails);
  }

  capture.onclick = async () => {
    if (active) { stop(); return; }
    const target = getTarget();
    if (!target) { status.textContent = "Open a scene before capturing."; return; }
    const controller = active = new AbortController();
    const { signal } = controller;
    const canvas = target.renderer.domElement;
    const { width, height } = canvas;
    const observer = new ResizeObserver(() => {
      if (canvas.width !== width || canvas.height !== height) controller.abort();
    });
    observer.observe(canvas);
    report = undefined;
    results.replaceChildren();
    download.disabled = true;
    capture.textContent = "Stop";
    status.dataset.profileState = "running";
    try {
      report = await profileViewport(target, signal, { drawLimitExclusive: STUDIO_FRAME_DRAW_LIMIT,
        onStage: stage => { status.textContent = stageLabels[stage]; } });
      display(report);
      status.textContent = "Capture complete.";
      status.dataset.profileState = "ready";
      download.disabled = false;
    } catch (error) {
      status.textContent = signal.aborted ? "Capture stopped." : error instanceof Error ? error.message : String(error);
      status.dataset.profileState = signal.aborted ? "idle" : "error";
    } finally {
      observer.disconnect();
      active = undefined;
      capture.textContent = "Capture";
    }
  };
  download.onclick = () => {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + "\n"], { type: "application/json" }));
    Object.assign(document.createElement("a"), { href: url, download: "superspec-viewport-profile.json" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  function dispose() {
    stop();
    toggle.remove();
    panel.remove();
    viewport.removeEventListener("pointerdown", stop);
    viewport.removeEventListener("wheel", stop);
    document.removeEventListener("visibilitychange", hide);
    window.removeEventListener("pagehide", dispose);
  }
  window.addEventListener("pagehide", dispose, { once: true });
  return dispose;
}
