// node tools/perf/compare-trailer.mjs REFERENCE_DIR CANDIDATE_DIR [--check] [--target-fps 70]
import assert from "node:assert/strict";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { compareScreenshot } from "./compare-screenshot.mjs";
import { worstCompletionSecond } from "./continuous-route.mjs";

const {positionals:dirs,values} = parseArgs({allowPositionals:true,options:{check:{type:"boolean"},"target-fps":{type:"string"}}});
assert.equal(dirs.length, 2, "Supply reference and candidate replay directories.");
const [reference, candidate] = await Promise.all(dirs.map(async dir => JSON.parse(await readFile(join(dir, "receipt.json")))));
for (const receipt of [reference, candidate]) {
  assert.ok(receipt.complete && receipt.measured.length > 0);
  assert.equal(receipt.stills.length, receipt.shots.length);
}
assert.ok(reference.viewerSha256 && candidate.viewerSha256,"Both runs must identify their renderer bundle.");
for (const key of ["viewerSha256","filmSha256","companions","shots","browser","mode"]) assert.deepEqual(candidate[key],reference[key],key);
for (const key of ["backend","adapter","size","graphics","shadowEnabled","shadowSize"]) {
  assert.deepEqual(candidate.active[key],reference.active[key],key);
}
const paced = reference.mode === "synchronized";
const targetFps = Number(values["target-fps"] ?? (paced ? 60 : 70));
assert.ok(Number.isFinite(targetFps) && targetFps > 0, "Target FPS must be positive.");
const rate = lap => paced ? lap.playbackFps : lap.cleanRouteCompletedFps;
const shotTime = (lap,id) => paced ? lap.shots.find(shot=>shot.id===id)?.p95Ms : lap.cleanShots?.[id]?.completedFps;
const enabled = pose => ({
  materialTables: (pose.table?.meshes ?? 0) > 0,
  retained: (pose.retained?.replayed ?? 0) + (pose.retained?.tableDraws ?? 0) > 0,
  instances: (pose.instancing?.instances ?? 0) > 0,
  lod: (pose.lod?.nodes.total ?? 0) > 0,
  assemblies: pose.lod?.assemblies?.length ?? 0,
  warmup: (pose.warmup?.proxies ?? 0) > 0 && pose.warmup.frames >= 2,
  cachedShadows: (pose.shadows?.staticCaptures ?? 0) > 0 && !pose.shadows.copyFailures,
});
function assemblyCoverage(pose) {
  return (pose.lod?.assemblies ?? []).map(({id,coveredSourceIds}) => [id,[...coveredSourceIds].sort()])
    .sort(([a],[b]) => a.localeCompare(b));
}
const shots = [];
for (const [i,{id}] of reference.shots.entries()) {
  const [a,b] = [reference.stills[i],candidate.stills[i]];
  for (const key of ["shot","time","camera","actors","titles"]) assert.deepEqual(b[key],a[key],id+" "+key);
  const images = await Promise.all(dirs.map(dir => readFile(join(dir,id+".png"))));
  const diff = compareScreenshot(...images);
  shots.push({id, reference:reference.measured.map(lap=>shotTime(lap,id)), candidate:candidate.measured.map(lap=>shotTime(lap,id)),
    draws:[a.draws,b.draws], optimizations:[enabled(a),enabled(b)], buildingGroups:[a.lod?.groups,b.lod?.groups],
    sameAssemblyCoverage:isDeepStrictEqual(assemblyCoverage(a),assemblyCoverage(b)), meanRgbError:diff.meanAbsoluteRgb,
    fractionOver8:diff.pixelsOver8/diff.pixels, imageMatches:diff.meanAbsoluteRgb<=.5 && diff.pixelsOver8/diff.pixels<=.01});
}
const samePostProcessing = isDeepStrictEqual(reference.active.postProcessing,candidate.active.postProcessing);
const allStillsMatch = shots.every(s=>s.imageMatches);
const worstSeconds = await Promise.all([reference,candidate].map((receipt,i) =>
  Promise.all(receipt.measured.map(async (lap,n) => paced ? lap.worstSecond :
    worstCompletionSecond(JSON.parse(await readFile(join(dirs[i],`lap-${n+1}.json`))))))));
const candidateMeetsTiming = candidate.measured.every(lap=>paced
  ? lap.meetsCadence
  : !lap.cleanMissingShots.length && lap.cleanRouteCompletedFps >= targetFps &&
    candidate.shots.every(({id}) => lap.cleanShots?.[id]?.completedFps >= targetFps))
  && worstSeconds[1].every(window=>window && window.fps >= targetFps);
const comparableLighting = samePostProcessing && reference.active.bake.lightmapPages > 0 &&
  candidate.active.bake.lightmapPages > 0 && reference.active.bake.probes === candidate.active.bake.probes &&
  reference.active.bake.reflections === candidate.active.bake.reflections;
const retainedFeatures = shots.every(({optimizations:[a,b],sameAssemblyCoverage,buildingGroups:[before,after]}) =>
  sameAssemblyCoverage && ["materialTables","retained","instances","lod","warmup","cachedShadows"].every(key=>!a[key] || b[key]) &&
  (after?.total ?? 0) >= (before?.total ?? 0) &&
  (candidate.active.renderPath !== "fixed-scenery" || after?.tested > 0));
console.log(JSON.stringify({mode:reference.mode,targetFps,shotMetric:paced?"p95Ms":"completedFps",
  routeFps:[reference,candidate].map(r=>r.measured.map(rate)), worstSeconds,
  bake:[reference.active.bake,candidate.active.bake],
  samePostProcessing,comparableLighting,retainedFeatures,candidateMeetsTiming,
  pacedAcceptance:paced?candidate.measured.map(lap=>({passed:lap.meetsCadence,worstSecond:lap.worstSecond,lateCuts:lap.lateCuts})):undefined,
  allStillsMatch,shots},null,2));
if (values.check && !(comparableLighting && retainedFeatures && candidateMeetsTiming && allStillsMatch)) process.exitCode = 1;
