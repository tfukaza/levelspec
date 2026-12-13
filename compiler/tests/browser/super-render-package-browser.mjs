import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { PNG } from "pngjs";
import { build } from "vite";
import { launchBrowser } from "../../tools/browser.mjs";
import { installRenderPackage } from "../../tools/install-render-package.mjs";
import { libraryPath } from "../../tools/libraries.mjs";
import { nativeExecutableWithCommand, studioExecutable } from "../../tools/native-executable.mjs";

const { values } = parseArgs({ options: { package: { type: "string" }, three: { type: "string" } } });
const invoke = promisify(execFile);
const repository = fileURLToPath(new URL("../../", import.meta.url));
const base = "/qa/super-render/";
const tempRoot = resolve(tmpdir());
const temp = await mkdtemp(join(tempRoot, "super-render-"));
const evidence = resolve(repository, "generated/super-render-acceptance");
await mkdir(evidence, { recursive: true });
const resultDirectory = await mkdtemp(join(evidence, "run-"));

async function native(command, args, options = {}) {
  try {
    return (await invoke(command, args, { cwd: repository, windowsHide: true, timeout: 90000, maxBuffer: 16 * 1024 * 1024, ...options })).stdout;
  } catch (error) {
    throw Error(`${command} ${args[0]} failed.\n${error.stderr || error.stdout || error.message}`, { cause: error });
  }
}

async function copyRoom(source, output) {
  await mkdir(output, { recursive: true });
  const files = (await readdir(source)).filter(name => name === "scene.glb" || name === "drain.glb" || /^lightmap-.*\.bin$/.test(name));
  await Promise.all(files.map(name => copyFile(join(source, name), join(output, name))));
}

function glbJson(bytes) { return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12))); }

async function createFixtures() {
  const cli = await nativeExecutableWithCommand("levelspec-compiler", "lighting", process.env.RUST_CLI);
  assert.ok(cli, "Build the SuperSpec CLI with the lighting resolve command before running this package check.");
  const studio = studioExecutable();
  const out = join(temp, "fixtures");
  await mkdir(out);
  const room = JSON.parse(await native(process.execPath, ["tests/browser/render-smoke.mjs", "--bake-only"],
    { env: { ...process.env, RUST_CLI: cli } })).out;
  const game = join(out, "game-bake");
  const material = join(out, "live-finish.material.ts");
  await writeFile(material, `import { add, defineMaterial, fbm, mul, scaleSpecular, seed, surface, vec3 } from "@superspec/material/v1";
const gloss = fbm(mul(surface, 11), seed("specular"), 3);
export default defineMaterial({ name: "Blue test finish", base: { baseColor: vec3(0.035, 0.18, 0.36), roughness: 0.56, metalness: 0.08 },
  live: [scaleSpecular({ factor: add(0.5, gloss) })] });
`);
  const built = {
    material,
    item: libraryPath("@standard/concrete/circular-pillar.geometry.json"),
    tree: libraryPath("@standard/trees/industrial-courtyard/photographic-young.tree.json"),
  };
  await Promise.all([
    copyRoom(room, join(out, "legacy")),
    native(cli, ["bake", join(room, "scene.aml"), "--game", "--out", game, "--json"]),
    ...["day", "night"].map(name => native(cli, ["lighting", "resolve", `@standard/photographic-${name}.lighting.ts`, "--out", join(out, `${name}.json`)])),
    ...Object.entries(built).map(async ([kind, source]) => {
      const limits = kind === "tree" ? [] : ["--profile", "production", "--resolution", "64"];
      const bytes = await native(studio, ["glb", source, ...limits], { encoding: "buffer" });
      const document = glbJson(bytes);
      assert.ok(document.extensionsRequired?.includes("KHR_texture_basisu"), `${kind} no longer exercises the KTX2 texture path.`);
      if (kind === "material") assert.ok(document.materials[0].extras.materialSpec.live.some(({ arguments: args }) =>
        Object.values(args ?? {}).some(arg => arg?.texture !== undefined)), "MaterialSpec fixture needs a texture-driven live operation.");
      await writeFile(join(out, `${kind}.glb`), bytes);
    }),
    writeFile(join(out, "grade.json"), JSON.stringify({ version: 1, antialiasing: "none", colorAdjustment: { brightness: 0.42 } })),
  ]);
  const gameBytes = await readFile(join(game, "scene.glb"));
  const gameDocument = glbJson(gameBytes);
  assert.ok(gameDocument.scenes[gameDocument.scene].extras.superspec.lighting.lightmapPages
    .every(page => page.transportFormat === "uastc-hdr-luma-chroma"), "The game fixture needs HDR KTX2 lightmaps.");
  await copyRoom(game, join(out, "game"));
  const drain = await readFile(join(room, "drain.glb"));
  const gltf = glbJson(drain);
  gltf.buffers[0].uri = "drain.bin";
  await Promise.all([
    writeFile(join(out, "drain.gltf"), JSON.stringify(gltf)),
    writeFile(join(out, "drain.bin"), drain.subarray(28 + drain.readUInt32LE(12))),
  ]);
  await mkdir(join(out, "missing"));
  await copyFile(join(out, "drain.gltf"), join(out, "missing/drain.gltf"));
  return out;
}

async function buildConsumer(project, fixtures) {
  await Promise.all([
    copyFile(new URL("./fixtures/super-render-consumer.ts", import.meta.url), join(project, "main.ts")),
    writeFile(join(project, "index.html"), '<!doctype html><meta charset="utf-8"><title>Super Render npm consumer</title><style>body{margin:0}canvas{display:block}</style><script type="module" src="./main.ts"></script>'),
    writeFile(join(project, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ES2023", module: "ESNext",
      moduleResolution: "Bundler", noEmit: true, strict: true }, files: ["main.ts"] })),
  ]);
  await native(process.execPath, [createRequire(import.meta.url).resolve("material-typescript/bin/tsc"), "-p", join(project, "tsconfig.json")]);
  await build({ root: project, configFile: false, base, publicDir: false, logLevel: "error" });
  const dist = join(project, "dist");
  const served = ["legacy", "game", "missing", "drain.gltf", "drain.bin", "day.json", "night.json", "grade.json", "material.glb", "item.glb", "tree.glb"];
  await mkdir(join(dist, "fixtures"));
  await Promise.all(served.map(name => cp(join(fixtures, name), join(dist, "fixtures", name), { recursive: true })));
  return dist;
}

async function serve(directory) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".wasm": "application/wasm" };
  const server = createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, "http://127.0.0.1").pathname;
      const file = resolve(directory, decodeURIComponent(pathname.slice(base.length) || "index.html"));
      if (!pathname.startsWith(base) || !file.startsWith(directory + sep)) { response.writeHead(404).end(); return; }
      const bytes = await readFile(file);
      response.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" }).end(bytes);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((success, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", success); });
  return server;
}

function measureImage(bytes, region) {
  const { data, width, height } = PNG.sync.read(bytes);
  const levels = new Set();
  let brightness = 0, samples = 0, green = 0;
  for (let y = Math.floor(height * region[1]); y < height * region[3]; y += 3) {
    for (let x = Math.floor(width * region[0]); x < width * region[2]; x += 3) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const light = (r + g + b) / 3;
      levels.add(Math.round(light / 8)); brightness += light; ++samples;
      if (g >= r + 8 && g >= b + 2) ++green;
    }
  }
  let sky = 0;
  for (let x = 0; x < width; x++) {
    const i = (2 * width + x) * 4;
    sky += (data[i] + data[i + 1] + data[i + 2]) / 3;
  }
  return { levels: levels.size, mean: brightness / samples, green, sky: sky / width };
}

async function checkBackend(browser, url, three, backend) {
  const context = await browser.newContext({ viewport: { width: 192, height: 128 } });
  const page = await context.newPage();
  const errors = [];
  const successful = new Set();
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => { if (response.ok()) successful.add(new URL(response.url()).pathname); });
  try {
    await page.goto(url);
    await page.waitForFunction(() => typeof window.renderAcceptance === "object", undefined, { timeout: 10000 });
    const run = (method, ...args) => page.evaluate(({ backend, method, args }) => window.renderAcceptance[method](backend, ...args),
      { backend, method, args });
    const capture = async (name, region = [0.05, 0.05, 0.95, 0.95]) => {
      const bytes = await page.locator("canvas").screenshot({ path: join(resultDirectory, `${three}-${backend}-${name}.png`) });
      return measureImage(bytes, region);
    };
    await run("room", "game", false);
    const frame = await capture("baked");
    assert.ok(frame.levels >= 12 && frame.green >= 25, `${backend} failed to draw the baked room: ${JSON.stringify(frame)}`);
    assert.ok(frame.sky >= 100, `${backend} clipped the authored sky with the short inspection camera.`);
    assert.ok([...successful].some(path => path.startsWith(base) && /basis_transcoder.*\.wasm$/i.test(path)),
      `${backend} did not load the installed peer's Basis Wasm for the baked HDR lightmap.`);
    await run("room", "game", true);
    const graded = await capture("graded");
    assert.ok(graded.mean < frame.mean * 0.75, `${backend} post-processing JSON did not dim the rendered image.`);
    await run("room", "legacy", false);
    assert.ok((await capture("legacy")).green >= 25, `${backend} did not draw the binary16 lightmap delivery.`);
    const center = [0.42, 0.4, 0.58, 0.6];
    await run("material", "day", false);
    const day = await capture("day", center);
    await run("material", "night", false);
    const night = await capture("night", center);
    assert.ok(Math.abs(night.mean - day.mean) >= 10, `${backend} loaded different lighting without changing the center mesh.`);
    assert.ok(day.sky >= 100 && night.sky < day.sky * 0.65, `${backend} did not display the resolved day and night skies.`);
    const mode = await run("material", "day", true);
    const applied = await capture("material", center);
    assert.ok(Math.abs(applied.mean - day.mean) >= 5, `${backend} bound a MaterialSpec finish without drawing it.`);
    await run("material", "day", true, true);
    await run("failures");
    assert.deepEqual(errors, [], `${backend} emitted uncaught page errors.`);
    return { three, backend, baked: frame, graded, day, night, applied, materialMode: mode };
  } finally { await context.close(); }
}

let browser, tarball = values.package;
const results = [];
try {
  const fixtures = await createFixtures();
  browser = await launchBrowser({ webgpu: true });
  for (const three of values.three ? [values.three] : ["0.185.1", "0.186.0"]) {
    const installed = await installRenderPackage(temp, { three, tarball, types: true });
    tarball = installed.tarball;
    const directory = await buildConsumer(installed.project, fixtures);
    const server = await serve(directory);
    try {
      const url = `http://127.0.0.1:${server.address().port}${base}`;
      for (const backend of ["webgl", "webgpu"]) {
        results.push(await checkBackend(browser, url, three, backend));
        console.log(`@superspec/render ${installed.version} · Three ${three} · ${backend} passed.`);
      }
    } finally { await new Promise(done => server.close(done)); }
  }
  await writeFile(join(resultDirectory, "report.json"), JSON.stringify(results, null, 2) + "\n");
  console.log(`Results: ${resultDirectory}`);
} finally {
  await browser?.close();
  assert.equal(dirname(resolve(temp)), tempRoot);
  assert.ok(resolve(temp).startsWith(join(tempRoot, "super-render-")));
  await rm(temp, { recursive: true, force: true });
}
