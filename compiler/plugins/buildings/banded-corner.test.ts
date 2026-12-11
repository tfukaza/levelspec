import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Vector3 } from "three";
import { BuildRegistry } from "../../studiospec/src/build.ts";
import { modelSources } from "../../studiospec/src/model.ts";
import { prismQuery } from "../../studiospec/three/prisms.ts";
import { buildBandedCorner, bandedCornerGenerator } from "./banded-corner.ts";

const registry = new BuildRegistry(new Map([[bandedCornerGenerator,buildBandedCorner]]));
const build = (parameters: Record<string,unknown>, seed=0) => registry.build({generator:bandedCornerGenerator,parameters,seed});
const fixtures = [
  ["assets/tokyo-office/banded-corner.prefab.json", {floors:6}],
  ["fixtures/banded/extended.prefab.json", {width:40.16,depth:28.08,floors:9,roofUnit:"mechanical"}],
  ["fixtures/banded/upper.prefab.json", {height:34.35,shell:"upper-storeys"}],
] as const;

test("stock, extended and upper Banded Corner prefabs reproduce the authored placement catalog", async () => {
  for (const [path,parameters] of fixtures) {
    const url=new URL("../../crates/engine/src/studiospec/"+path,import.meta.url);
    assert.deepEqual(await build(parameters),JSON.parse(await readFile(url,"utf8")));
  }
  const stock=await build({}), extended=await build(fixtures[1][1]);
  const parts=(p: typeof stock) => new Map(p.root.children!.map(n=>[n.id,n]));
  const a=parts(stock), b=parts(extended);
  const near=a.get("ribbon-2-street-stock")!.components![0].config!, far=b.get("ribbon-9-east-stock")!.components![0].config!;
  assert.equal(near.src,far.src);
  assert.deepEqual(near.repeat,{count:7,step:[4.08,0,0]});
  assert.deepEqual(far.repeat,{count:6,step:[4.08,0,0]});
  assert.equal(modelSources(stock).size,modelSources(await build({floors:9})).size);
  assert.deepEqual(b.get("ribbon-9-street-end")!.transform!.position,[22.538,-12,30.85]);
  assert.deepEqual(b.get("street-entry")!.transform!.position,[16.74,-11.9,0]);
  assert.deepEqual(a.get("roof-membrane")!.transform!.position,[-16,-12,39.85]);
  assert.deepEqual(b.get("roof-main-unit")!.transform!.position,[-7.55,5.2,49.45]);
  assert.equal(b.get("roof-main-unit")!.components![0].config!.src,"@standard/tokyo-office/framed-kit/roof-mechanical-unit.geometry.json");
  assert.deepEqual(await build({},1),await build({floors:5}));
  assert.deepEqual(await build({},2),await build({floors:7}));
  for(const parameters of [{width:36.09},{height:34.35,floors:4},{floors:2},{depth:25}]) await assert.rejects(build(parameters));
});

test("coping retains an open inner well and solid boundaries in runtime and invalid holes are rejected",async()=>{
  const p=await build({floors:3,shell:"upper-storeys"});
  const config=p.root.children!.find(n=>n.id==="roof-parapet")!.components![0].config!;
  const contains=prismQuery(config);
  assert.equal(contains(new Vector3(0,0,0.4)),false);
  assert.equal(contains(new Vector3(0,-11.8,0.4)),true);
  assert.equal(contains(new Vector3(0,-11.72,0.4)),true);
  assert.equal(contains(new Vector3(0,-11.8,0.6)),false);
  for(const holes of [
    [[[0,0],[20,0],[20,5]]],
    [[[0,0],[2,0],[2,2],[0,2]],[[1,1],[3,1],[3,3],[1,3]]],
    [[[0,0],[4,0],[4,4],[0,4]],[[1,1],[2,1],[2,2],[1,2]]],
  ]) assert.throws(()=>prismQuery({...config,holes}));
});
