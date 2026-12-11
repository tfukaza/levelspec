import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { Mesh, writeGlb } from "../../tests/studio/test-scene/geometry.mjs";
import { compareScreenshot } from "../perf/compare-screenshot.mjs";
import { measureAsset } from "./lod-cost.mjs";

const exec = promisify(execFile);
const invoke = (script, ...args) => exec(process.execPath, ["--experimental-transform-types", script, ...args]);
async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "superspec-golf-"));
  t.after(() => rm(path, {recursive:true, force:true}));
  return path;
}

test("generated import levels address the right source scene and simplify from the original", async t => {
  const dir = await folder(t), input = join(dir, "source.glb"), output = join(dir, "model.glb");
  const ring = new Mesh("ring", [.6,.6,.6]); ring.torus([0,0,0], [0,0,1], 1,.2);
  const file = writeGlb([ring], "near", doc => {
    doc.scenes.push({name:"also near", nodes:[0]});
    doc.scene = 1;
  });
  await writeFile(input,file);
  await invoke("tools/delivery/item-distance-scenes.mjs", input, output, "0.5,0.15", "0.01,0.04", "--geometry");
  const item = JSON.parse(await readFile(join(dir,"model.geometry.json")));
  assert.equal(item.parameters.modelScene.default,1);
  assert.deepEqual(item.lods.map(l => l.parameters.modelScene),[3,5]);
  const original = (await measureAsset(input)).rows[0];
  const selected = await Promise.all([1,3,5].map(sceneIndex => measureAsset(output,{sceneIndex})));
  const costs = selected.map(s => s.rows[0].triangles);
  assert.equal(costs[0],original.triangles);
  assert(costs[0] > costs[1] && costs[1] > costs[2]);
  assert(selected.every(s => s.rows[0].primitives === original.primitives));
});

test("counts instanced leaves, unswitched siblings, a parent replacement once, and independent textures", async t => {
  const dir = await folder(t), path = join(dir,"example.gltf");
  const png = new PNG({width:4,height:4});
  await writeFile(join(dir,"tile.png"),PNG.sync.write(png));
  const material = {pbrMetallicRoughness:{baseColorTexture:{index:0}},normalTexture:{index:0},
    extensions:{MSFT_lod:{ids:[1]}}};
  const mesh = count => ({primitives:[{attributes:{POSITION:count},material:0}]});
  const instanced = {EXT_mesh_gpu_instancing:{attributes:{TRANSLATION:2}}};
  const doc = {asset:{version:"2.0"},scene:0,scenes:[{nodes:[0,1,2],extras:{worldSpecGeometryPages:{version:1}}}],
    nodes:[{mesh:0,extensions:{...instanced,MSFT_lod:{ids:[3]}}},{mesh:1},{mesh:1},{mesh:1},{mesh:1}],
    meshes:[mesh(0),mesh(1)],accessors:[{count:36},{count:6},{count:3}],
    images:[{uri:"tile.png"}],textures:[{source:0}],materials:[material,{}],
    extras:{worldSpecAssemblyLods:{version:1,groups:[{id:"set",coveredNodes:[0,1],levels:[{nodes:[4]}]}]}}};
  await writeFile(path,JSON.stringify(doc));
  const {rows, deferredGeometry} = await measureAsset(path);
  assert(deferredGeometry);
  assert.deepEqual(rows.map(r => [r.primitives,r.triangles,r.activeAssemblies,r.topMipTexels]),[[3,40,0,16],[2,4,1,0]]);
  const leaf = (await measureAsset(path,{leaves:true,materialLevel:0})).rows[1];
  assert.deepEqual([leaf.primitives,leaf.triangles,leaf.activeAssemblies,leaf.images,leaf.topMipTexels],[3,6,0,1,16]);
});

test("position-only unindexed triangles work through the legacy single-level output", async t => {
  const dir = await folder(t), source = join(dir,"triangle.glb"), output = join(dir,"reduced.glb");
  const triangle = new Mesh("triangle",[1,1,1]);
  for (const p of [[0,0,0],[1,0,0],[0,1,0]]) triangle.vertex(p,[0,0,1]);
  triangle.indices = [0,1,2];
  await writeFile(source,writeGlb([triangle],"single",doc => {
    const p = doc.meshes[0].primitives[0];
    delete p.indices; delete p.attributes.NORMAL;
  }));
  await invoke("tools/delivery/item-distance-scenes.mjs",source,output,"0.5","0.01","--distance-only");
  assert.equal((await measureAsset(output)).rows[0].triangles,1);
});

test("assembly snippet keeps placement identities and accepts inherited or increasing distances", async () => {
  const script = "tools/world-delivery/lod-golf.mjs";
  const args = ["assembly","table-set","--host","room","--covers","table,seat","--member-levels","1,2"];
  const {stdout} = await invoke(script,...args);
  assert.equal(stdout.trim(),'<assembly-lod id="table-set" host="room" covers="table seat">\n  <lod member-level="1"/>\n  <lod member-level="2"/>\n</assembly-lod>');
  await assert.rejects(invoke(script,...args,"--distances","50,18"));
});

test("texture candidates normalize normals; screenshot crop exposes a small changed region", async t => {
  const dir = await folder(t), file = join(dir, "normal.png");
  const png = new PNG({width:4,height:4}); png.data.fill(255);
  const original = PNG.sync.write(png); await writeFile(file,original);
  const {stdout} = await invoke("tools/world-delivery/lod-golf.mjs","texture",file,dir,"--role","normal","--divisors","2,4");
  const files = JSON.parse(stdout);
  assert.deepEqual(files.map(v => v.width),[2,1]);
  const channel = PNG.sync.read(await readFile(files[1].path)).data[0];
  assert(Math.abs(channel - 201) <= 1);
  png.data[0] = 0;
  const changed = PNG.sync.write(png);
  assert.equal(compareScreenshot(original,changed,[0,0,1,1]).meanAbsoluteRgb,85);
  assert.equal(compareScreenshot(original,changed,[1,1,3,3]).pixelsOver8,0);
  await assert.rejects(invoke("tools/world-delivery/lod-golf.mjs","texture",file,dir,"--role","normal","--divisors","4,8"),/identical dimensions/);
});

test("LOD screenshot blur discounts a pixel spike and preserves a broad change", async () => {
  const { compareLodScreenshot } = await import("./lod-image-comparison.mjs");
  const width = 24;
  const make = draw => {
    const image = new PNG({ width, height: width });
    for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
      const value = draw(x, y);
      image.data.set([value, value, value, 255], 4 * (y * width + x));
    }
    return PNG.sync.write(image);
  };
  const reference = make(() => 32);
  const spike = make((x, y) => x === 12 && y === 12 ? 224 : 32);
  const broad = make((x, y) => x >= 5 && x < 19 && y >= 5 && y < 19 ? 224 : 32);
  const region = [10, 10, 5, 5];
  const spikeResult = await compareLodScreenshot(reference, spike, region, 2);
  assert.equal(spikeResult.raw.maxChannelDelta, 192);
  assert.ok(spikeResult.blurred.maxChannelDelta < 20);
  const broadResult = await compareLodScreenshot(reference, broad, region, 2);
  assert.ok(broadResult.blurred.meanAbsoluteRgb > 160);
  assert.equal(broadResult.blurred.pixelsOver32, 25);
  assert.deepEqual(await compareLodScreenshot(reference, spike, region), spikeResult.raw);
});
