import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {BuildRegistry} from "../../studiospec/src/build.ts";
import {buildDarkRibbon,darkRibbonGenerator} from "./dark-ribbon.ts";

const registry=new BuildRegistry(new Map([[darkRibbonGenerator,buildDarkRibbon]]));
const build=(parameters: Record<string,unknown>,context: Record<string,unknown>={})=>registry.build({generator:darkRibbonGenerator,parameters,context});
const wide={width:22.21,depth:22.08,floors:9,terminalDistance:174,roofUnit:"mechanical"};

test("published Dark Ribbon variants match the generator and the fitted lobby stays at its street datum",async()=>{
  const stock=await build({floors:7}), expanded=await build(wide), mixed=await build({width:15.37,floors:5,roofUnit:"mechanical",planter:"framed"});
  for(const [path,prefab] of [
    ["studiospec/assets/tokyo-office/dark-ribbon-office.prefab.json",stock],
    ["studiospec/fixtures/dark-ribbon/wide.prefab.json",expanded],["construction/fixtures/tokyo-office-dark-ribbon.prefab.json",mixed]
  ] as const) assert.deepEqual(JSON.parse(await readFile(new URL("../../crates/engine/src/"+path,import.meta.url),"utf8")),prefab);
  const node=(p: typeof stock,id:string)=>p.root.children!.find(n=>n.id===id)!;
  for(const id of ["entry-frontage","entry-glazing","entry-exterior-metalwork","entry-planter"]) assert.deepEqual(node(stock,id),node(expanded,id));
  assert.deepEqual(node(expanded,"wall-street-1").components,node(expanded,"wall-street-9").components);
  assert.equal(node(expanded,"wall-street-9").transform!.position![2]-node(expanded,"wall-street-1").transform!.position![2],26);
  assert.deepEqual(node(expanded,"roof-main-unit").transform!.position,[1.209,4.4,34.33]);
  const lod=expanded.root.components![0].config!;
  assert.equal(lod.distance,174);
  assert.deepEqual((node(expanded,"terminal-shell").components![0].config!.parameters as any).roofWell[0][2],[21.91,21.78]);
  assert.equal((node(expanded,"terminal-shell").components![0].config!.parameters as any).stockRoofPlant,false);
  assert.ok((lod.near as string[]).includes("roof-deck"));
  assert.ok(!(lod.near as string[]).includes("roof-main-unit"));
  assert.ok(!(mixed.root.components![0].config!.near as string[]).includes("entry-planter"));
  assert.equal(node(mixed,"entry-planter").transform!.position![1]+0.437,-7.51+0.567);
});

test("canonical collision and optional terminal LOD are independent of author-supplied proxy boxes",async()=>{
  const ctx={collisionBoxes:[{id:"west",position:[-6,-8,0],size:[0.2,16,3]}]};
  const replaced=await build({terminalDistance:0},ctx);
  assert.ok(!replaced.root.children!.some(n=>n.id==="body" || n.id==="terminal-shell"));
  assert.deepEqual(replaced.root.children!.find(n=>n.id==="west")!.components![0].config?.boxes,[{center:[0.1,8,1.5],size:[0.2,16,3]}]);
  await assert.rejects(build({width:15.38}));await assert.rejects(build({height:27.84,floors:8}));
  await assert.rejects(build({shell:"upper-storeys"}));await assert.rejects(build({}, {collisionBoxes:[{id:"broken"}]}));
});
