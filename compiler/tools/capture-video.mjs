import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isShaderFailure, launchBrowser } from "./browser.mjs";
import { latestProjectLighting, matchesProjectLighting, projectEntry, projectInputs } from "./lighting/project.mjs";
import { matchesCatalogInputs, nativeExecutable, studioExecutable } from "./native-executable.mjs";
import { writePostProcessingQuery } from "../adapters/three/src/postProcessing.ts";
import { listening } from "./still-capture.mjs";
import { mp4 } from "./video/mp4.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  out: { type: "string" }, ui: { type: "string" }, renderer: { type: "string", default: "webgpu" },
  graphics: { type: "string", default: "medium" }, profile: { type: "string" }, width: { type: "string", default: "1920" },
  height: { type: "string", default: "1080" }, fps: { type: "string", default: "30" },
  crt: { type: "string" }, benchmark: { type: "boolean" }, "saved-look": { type: "boolean" }, "budget-ms": { type: "string" },
  "source-project": { type: "string" },
  draft: { type: "boolean" }, "draft-packet": { type: "string" },
  trials: { type: "string", default: "1" },
} });
const [input] = positionals;
const extension = values.out && extname(values.out).toLowerCase();
const mode = values.benchmark ? "benchmark" : extension === ".mp4" ? "encode" : "capture";
if (positionals.length !== 1 || basename(input) !== projectEntry || !values.out
    || !(values.benchmark ? [".json"] : [".webm", ".mp4"]).includes(extension))
  throw Error("Usage: node tools/capture-video.mjs PROJECT.studio.json --out FILE.mp4 [--graphics medium] [--profile studio:medium] [--renderer webgl|webgpu]"
    + " or --benchmark --out FILE.json [--trials 3] [--budget-ms 18]");
const width = Number(values.width), height = Number(values.height), fps = Number(values.fps), trials = Number(values.trials);
if (![width, height, fps, trials].every(value => Number.isSafeInteger(value) && value > 0)
    || width > 4096 || height > 4096 || fps > 60 || trials > 20)
  throw Error("Invalid capture dimensions, frame rate, or trial count.");
const budget = values["budget-ms"] === undefined ? undefined : Number(values["budget-ms"]);
if (values["saved-look"] && !values.benchmark) throw Error("--saved-look is a benchmark option.");
if (budget !== undefined && (!values.benchmark || !Number.isFinite(budget) || budget <= 0)) throw Error("Invalid benchmark frame budget.");
if (values.crt !== undefined && (values.benchmark || !values.crt.trim() || Number(values.crt) < 0 || Number(values.crt) > 1
    || !Number.isFinite(Number(values.crt)))) throw Error("CRT strength for export must be between zero and one.");
if (!["webgl", "webgpu"].includes(values.renderer)) throw Error("Choose WebGL or WebGPU.");
const root = dirname(resolve(input));
const { project, latest } = await latestProjectLighting(root);
if (values.draft && !project.composition) throw Error("Draft video needs a Studio composition.");
if (!values.draft) {
  if (!latest?.tiers[values.graphics]) throw Error(`Build the ${values.graphics} lighting tier before capturing.`);
  if (!await matchesProjectLighting(project, latest.inputs) ||
      !await matchesCatalogInputs(nativeExecutable("levelspec-compiler", process.env.RUST_CLI), latest.inputs.catalog))
    throw Error("The project or a catalog input changed. Build lighting before exporting.");
}
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const sourceHash = async source => digest((await readFile(source, "utf8")).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"));
const source = values.draft ? await sourceHash(project.source) : latest.inputs.source;
const packet = values["draft-packet"] && resolve(values["draft-packet"]);
if (packet && !values.draft) throw Error("Use --draft-packet only with --draft.");
const packetHash = packet && digest(await readFile(packet));
if (values["source-project"]) {
  const canonical = await projectInputs(resolve(values["source-project"]));
  const matches = values.draft ? !!canonical.composition && await sourceHash(canonical.source) === source
    && (await readFile(canonical.composition)).equals(await readFile(project.composition))
    : await matchesProjectLighting(canonical, latest.inputs);
  if (!matches) throw Error("The chosen scene was built from a different project revision.");
}
const inputRecord = { generation: values.draft ? null : latest.generation, source, draft: Boolean(values.draft),
  ...(packetHash && { draftPacket: packetHash }), graphics: values.graphics };
if (values.benchmark || mode === "encode") {
  inputRecord.assetHashes = Object.fromEntries(await Promise.all(Object.entries(project.assets)
    .map(async ([name, file]) => [name, digest(await readFile(file))])));
  if (project.composition) inputRecord.compositionHash = digest(await readFile(project.composition));
  inputRecord.postProcessing = project.postProcessing;
}
const output = resolve(values.out);
await mkdir(dirname(output), { recursive: true });
if (values.benchmark)
  await writeFile(output, JSON.stringify({ ...inputRecord, valid: false, renderer: values.renderer, width, height }, null, 2) + "\n");
const server = spawn(studioExecutable(), ["serve", "--project", root, ...(packet ? ["--artifacts", dirname(packet)] : []),
  ...(values.ui ? ["--ui", resolve(values.ui)] : [])],
  { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
const exited = once(server, "close");
exited.catch(() => {});
let browser;
try {
  const origin = await listening(server, exited);
  browser = await launchBrowser({ unlimitedFrameRate: values.benchmark, webgpu: values.renderer === "webgpu" });
  if (values.benchmark) {
    const session = await browser.newBrowserCDPSession();
    try {
      const { arguments: args } = await session.send("Browser.getBrowserCommandLine");
      inputRecord.frameRateFlags = args.filter(arg => ["--disable-frame-rate-limit", "--disable-gpu-vsync"].includes(arg));
      if (new Set(inputRecord.frameRateFlags).size !== 2) throw Error("Chromium did not apply both uncapped benchmark flags.");
    } finally { await session.detach(); }
  }
  const runs = [];
  const strengths = values.benchmark && !values["saved-look"] ? [0, 1] : [values.crt === undefined ? undefined : Number(values.crt)];
  for (const strength of strengths) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, acceptDownloads: true });
    try {
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => {
        if (isShaderFailure(message.text())) errors.push(message.text());
      });
      const query = new URLSearchParams({ [values.draft ? "studioProject" : "bakedProject"]: "project", renderer: values.renderer, graphics: values.graphics,
        platform: "baseline", "choreography-probe": "", ...(values.draft && { warmup: "off" }), gpuprobe: "" });
      if (values.profile) query.set("profile", values.profile);
      if (packet) query.set("scene", "/artifacts/" + encodeURIComponent(basename(packet)));
      if (strength !== undefined) writePostProcessingQuery(query, { version: 1, ...project.postProcessing, crtStrength: strength });
      await page.goto(origin + "/native.html?" + query, { waitUntil: "domcontentloaded", timeout: 180000 });
      await page.addStyleTag({ content: "header, .caption { display: none !important; } main.file-preview { height: 100dvh !important; }"
        + " body.native-project-view { display: block; }" });
      const status = page.locator('#status:is([data-state="ready"], [data-state="error"])');
      try { await status.waitFor({ state: "attached", timeout: 300000 }); }
      catch (error) {
        const detail = await page.locator("#status").textContent({ timeout: 1000 }).catch(() => null);
        throw Error([error.message, detail, ...errors].filter(Boolean).join("\n"), { cause: error });
      }
      if (await status.getAttribute("data-state") !== "ready")
        throw Error([await status.textContent(), await page.locator("#diagnostics").textContent(), ...errors].filter(Boolean).join("\n"));
      const viewport = page.locator("#viewport");
      const activeBackend = await viewport.getAttribute("data-backend");
      if (values.benchmark && activeBackend && activeBackend !== values.renderer)
        throw Error(`Requested ${values.renderer}, but the viewport opened with ${activeBackend}. ${await page.locator("#diagnostics").innerText()}`);
      const activeSettings = await viewport.getAttribute("data-graphics");
      console.error(`Ready · ${values.renderer} · ${values.graphics} · ${strength === undefined ? "saved CRT" : "CRT " + strength}`);
      if (mode === "encode") {
        let description;
        const samples = [];
        await page.exposeFunction("studioVideoChunk", ({ data, key, config }) => {
          if (config && !description) description = Uint8Array.from(config);
          samples.push({ data: Buffer.from(data, "base64"), key });
        });
        const { report } = await page.evaluate(fps => window.__studioChoreography.run("encode", fps, window.studioVideoChunk), fps);
        if (errors.length) throw Error(errors.join("\n"));
        if (report.backend !== values.renderer || report.width !== width || report.height !== height)
          throw Error("The encoded backend or drawing buffer differs from the requested output.");
        if (!description || !samples[0]?.key || samples.length !== report.encoded) throw Error("The H.264 recording is incomplete.");
        await writeFile(output, mp4({ width: report.width, height: report.height, fps, description, samples }));
        console.log(JSON.stringify({ output, ...inputRecord, profile: values.profile, ...(activeSettings && { renderSettings: JSON.parse(activeSettings) }), crt: strength, fps, ...report }));
      } else if (mode === "capture") {
        const downloaded = page.waitForEvent("download", { timeout: 325_000 });
        const [download, report] = await Promise.all([downloaded, page.evaluate(async fps => {
          const { report, video } = await window.__studioChoreography.run("capture", fps);
          const href = URL.createObjectURL(video);
          Object.assign(document.createElement("a"), { href, download: report.sequence + ".webm" }).click();
          return report;
        }, fps)]);
        if (errors.length) throw Error(errors.join("\n"));
        await download.saveAs(output);
        console.log(JSON.stringify({ output, ...inputRecord, profile: values.profile, ...(activeSettings && { renderSettings: JSON.parse(activeSettings) }), crt: strength, fps, ...report }));
      } else {
        for (let trial = 0; trial <= trials; trial++) {
          const { report } = await page.evaluate(() => window.__studioChoreography.run("benchmark"));
          if (errors.length) throw Error(errors.join("\n"));
          if (report.backend !== values.renderer) throw Error(`Requested ${values.renderer}, but measured ${report.backend}.`);
          if (report.width !== width || report.height !== height) throw Error(`Unexpected drawing buffer ${report.width}x${report.height}.`);
          const shots = Object.values(report.shots);
          if (!shots.length || shots.some(shot => !(shot.frames > 0 && shot.fps > 0 && Number.isFinite(shot.fps))))
            throw Error("Incomplete trailer throughput measurements.");
          const frames = shots.reduce((sum, shot) => sum + shot.frames, 0);
          const measuredSeconds = shots.reduce((sum, shot) => sum + shot.frames / shot.fps, 0);
          console.error(`${report.sequence} · traversal ${trial + 1}/${trials + 1} · ${shots.length} shots · ${(frames / measuredSeconds).toFixed(2)} FPS`);
          runs.push({ crt: strength ?? "saved", phase: trial === 0 ? "first traversal" : "warm",
            completedFps: frames / measuredSeconds, frames, measuredSeconds,
            ...(activeSettings && { renderSettings: JSON.parse(activeSettings) }), ...report });
        }
      }
    } finally { await page.close(); }
  }
  if (values.benchmark) {
    const warm = runs.filter(run => run.phase === "warm");
    const violations = budget === undefined ? [] : warm.flatMap(run => Object.entries(run.shots)
      .map(([shot, result]) => ({ crt: run.crt, shot, cpuP95Ms: result.cpuMs.p95, gpuP95Ms: result.gpuMs?.p95 ?? null,
        meanCompletedFrameMs: 1000 / result.fps }))
      .filter(result => Math.max(result.cpuP95Ms, result.gpuP95Ms ?? 0, result.meanCompletedFrameMs) > budget));
    await writeFile(output, JSON.stringify({ ...inputRecord, valid: true, browser: browser.version(), budgetMs: budget, violations, runs }, null, 2) + "\n");
    if (violations.length) process.exitCode = 1;
    console.log(JSON.stringify({ output, warmRuns: warm.length, violations }));
  }
} finally {
  try { await browser?.close(); }
  finally { server.kill(); await exited.catch(() => {}); }
}
