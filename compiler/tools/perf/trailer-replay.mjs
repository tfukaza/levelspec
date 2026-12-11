// node tools/perf/trailer-replay.mjs --entry FILE --film SEQUENCE.json --out DIR [--look HISTORICAL-RECEIPT.json] [--paced] [--video] [--laps 2]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { isShaderFailure, launchBrowser } from "superspec/tools/browser.mjs";
import { summarizeCleanContinuousRoute } from "./continuous-route.mjs";
import { captureNormallySynchronizedPlay, summarizePlaybackCadence } from "./playback-cadence.mjs";

const { values } = parseArgs({ options: { entry: {type:"string"}, film: {type:"string"}, look: {type:"string"},
  out: {type:"string"}, viewer:{type:"string"}, paced: {type:"boolean"}, video: {type:"boolean"},
  "require-embedded":{type:"boolean"}, laps: {type:"string",default:"2"} } });
const {entry, film, out} = values;
assert.ok(entry && film && out, "Provide a published .glb or game.json, a camera sequence with its companions and an output directory.");
const laps = Number(values.laps);
assert.ok(Number.isInteger(laps) && laps > 0);
const native = basename(entry) === "game.json";
assert.ok(native || extname(entry) === ".glb");
const root = fileURLToPath(new URL("trailer-replay/", import.meta.url));
await mkdir(out, {recursive:true});
const site = values.viewer ? resolve(values.viewer) : await mkdtemp(resolve(out,"viewer-"));
if (!values.viewer) {
  await build({configFile:false,root,publicDir:false,logLevel:"error",resolve:{dedupe:["three"]},
    build:{outDir:site,emptyOutDir:false,reportCompressedSize:false,chunkSizeWarningLimit:5000}});
}
const viewerHash = createHash("sha256");
for (const path of (await readdir(site,{recursive:true})).sort()) {
  if ((await stat(join(site,path))).isFile()) viewerHash.update(path.replaceAll("\\","/")).update("\0").update(await readFile(join(site,path)));
}
const types = {".js":"text/javascript",".wasm":"application/wasm",".html":"text/html",".json":"application/json",".css":"text/css",".woff2":"font/woff2"};
const mounts = [["/delivery/",dirname(resolve(entry))],["/film/",dirname(resolve(film))],["/",site]];
const server = createServer(async (req,res) => {
  try {
    const path = decodeURIComponent(new URL(req.url,"http://localhost").pathname);
    const [prefix,dir] = mounts.find(([prefix]) => path.startsWith(prefix));
    const file = resolve(dir,path.slice(prefix.length) || "index.html");
    if (!file.startsWith(dir+sep) || !(await stat(file)).isFile()) throw Error("Missing file");
    res.writeHead(200,{"Content-Type":types[extname(file)] ?? "application/octet-stream"});
    createReadStream(file).on("error",()=>res.destroy()).pipe(res);
  } catch { res.writeHead(404).end(); }
});
const digest = data => createHash("sha256").update(data).digest("hex");
const rawFilm = await readFile(film);
const sequence = JSON.parse(rawFilm);
const shots = sequence.shots.map(({id,keyframes}) => ({id,duration:keyframes.at(-1).time}));
const look = values.look ? JSON.parse(await readFile(values.look)) : undefined;
const report = {entry:resolve(entry),entrySha256:digest(await readFile(entry)),filmSha256:digest(rawFilm),
  viewer:site,viewerSha256:viewerHash.digest("hex"),
  companions:{}, shots, mode:values.paced?"synchronized":"uncapped", browser:null, device:null,
  readyMs:null, active:null, measured:[], stills:[], errors:[], complete:false};
for (const shot of sequence.shots) for (const file of [...(shot.actors??[]).map(actor=>actor.asset),shot.title?.font].filter(Boolean))
  report.companions[file] = digest(await readFile(join(dirname(film),file)));
const save = () => writeFile(join(out,"receipt.json"),JSON.stringify(report,null,2));
await new Promise((done,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",done);});
let browser;
try {
  browser = await launchBrowser({webgpu:true,unlimitedFrameRate:!values.paced,inspectCommandLine:true});
  report.browser = browser.version();
  const cdp = await browser.newBrowserCDPSession();
  report.device = (await cdp.send("SystemInfo.getInfo")).gpu.devices;
  await cdp.detach();
  const width=1920,height=1080;
  const page = await browser.newPage({viewport:{width,height},deviceScaleFactor:1});
  page.on("pageerror",e=>report.errors.push(String(e)));
  page.on("console",message=>{if(isShaderFailure(message.text()))report.errors.push(message.text());});
  page.on("response",r=>{if(r.status()>=400&&!r.url().endsWith("favicon.ico"))report.errors.push(r.status()+" "+r.url());});
  await page.goto("http://127.0.0.1:"+server.address().port);
  await page.waitForFunction(()=>typeof window.openReplay==="function");
  const started=performance.now();
  report.active=await page.evaluate(options=>window.openReplay(options),{entry:"/delivery/"+basename(entry),film:sequence,
    postProcessing:look?.postProcessing,width,height});
  report.readyMs=performance.now()-started;
  assert.equal(report.active.backend,"webgpu");
  assert.deepEqual(report.active.size,[width,height]);
  assert.equal(report.active.graphics.preset,"high");
  assert.deepEqual(report.active.film,sequence);
  assert.deepEqual(report.active.companions,report.companions);
  if(values["require-embedded"]) assert.equal(report.active.filmSource,"published project");
  assert.doesNotMatch(report.active.adapter,/swiftshader|llvmpipe|software/i);
  await save();
  console.log("Ready",report.active.adapter,Math.round(report.readyMs/1000)+"s");
  const lap=()=>page.evaluate(async()=> (await window.__studioChoreography.runRouteThroughput()).report.routeThroughput);
  await lap();
  for(let i=0;i<laps;i++) {
    const raw=values.paced?(await captureNormallySynchronizedPlay(page)).playback:await lap();
    const summary=values.paced?summarizePlaybackCadence(shots,raw):summarizeCleanContinuousRoute(shots.map(s=>s.id),raw);
    await writeFile(join(out,"lap-"+(i+1)+".json"),JSON.stringify(raw));
    report.measured.push(summary);
    console.log("Lap",i+1,summary.playbackFps??summary.cleanRouteCompletedFps);
    await save();
  }
  let start=0;
  for(const [i,shot] of shots.entries()) {
    const time=shot.duration/2;
    const {image,...pose}=await page.evaluate(pose=>window.shotStill(pose),{shot:shot.id,time,filmTime:start+time});
    assert.deepEqual(pose.actors.map(a=>a.asset),(sequence.shots[i].actors??[]).map(a=>a.asset));
    assert.deepEqual(pose.titles.map(t=>t.text),sequence.shots[i].title?[sequence.shots[i].title.text]:[]);
    await writeFile(join(out,shot.id+".png"),Buffer.from(image.split(",")[1],"base64"));
    report.stills.push({shot:shot.id,time,...pose});
    start+=shot.duration;
  }
  if(values.video) {
    const download=page.waitForEvent("download",{timeout:180000});
    await page.getByRole("button",{name:"Export video",includeHidden:true}).evaluate(button=>button.click());
    await (await download).saveAs(join(out,sequence.id+".webm"));
  }
  const failure=await page.evaluate(()=>window.replayFailure);
  if(failure)report.errors.push(failure);
  assert.deepEqual(report.errors,[]);
  report.complete=true;
} catch (error) {
  report.errors.push(String(error));
  throw error;
} finally {
  await save();
  try { await browser?.close(); } finally { server.closeAllConnections(); server.close(); }
}
