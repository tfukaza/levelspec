import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {Scene} from "three";
import {BuildRegistry} from "../../studiospec/src/build.ts";
import {World} from "../../studiospec/src/world.ts";
import {BoxScene} from "../../studiospec/three/box-scene.ts";
import {buildScreenedService, screenedServiceGenerator} from "./screened-service.ts";

const registry = new BuildRegistry(new Map([[screenedServiceGenerator,buildScreenedService]]));
const build = (parameters: Record<string,unknown>={},seed=0,context={}) => registry.build({generator:screenedServiceGenerator,parameters,seed,context});
test("stock, taller and upper-storey prefabs reproduce catalog modules, roof seats and repeated switchbacks",async()=>{
  for (const [path,params] of [
    ["assets/tokyo-office/screened-service-midrise",{}],["fixtures/screened/tall",{floors:9,roofUnit:"paired-vents"}],
    ["fixtures/screened/upper",{height:32.47,shell:"upper-storeys"}],
  ] as const) {
    const prefab = await build(params);
    assert.deepEqual(prefab,JSON.parse(await readFile(new URL("../../crates/engine/src/studiospec/"+path+".prefab.json",import.meta.url),"utf8")));
  }
  const a=await build(), b=await build({floors:9,roofUnit:"paired-vents"}), upper=await build({shell:"upper-storeys"},1);
  for (const [prefab,n,roof] of [[a,6,26.3],[b,9,37.1]] as const) {
    const children = new Map(prefab.root.children!.map(v=>[v.id,v]));
    const visual = (id: string)=>children.get(id)!.components![0].config!;
    assert.deepEqual(visual("stair-course").repeat,{count:n,step:[0,0,3.6]});
    assert.deepEqual(visual("office-course").repeat,{count:n-3,step:[0,0,3.6]});
    assert.deepEqual(children.get("roof-deck")!.transform!.position,[0,0,roof]);
    const paired=n===9;
    assert.deepEqual(children.get("roof-main-unit")!.transform!.position,[-4.18,paired ? -0.17 : -3.66,roof+0.43]);
    assert.match(String(visual("roof-main-unit").src),paired ? /paired-roof-vents/ : /roof-west-unit/);
  }
  assert(!upper.root.children!.some(n=>n.id.startsWith("ground-")));
  assert.deepEqual(await build({},3), await build({floors:9}));
  for(const params of [{width:10},{height:30},{floors:5},{floors:10},{height:28.87,floors:9},{roofUnit:"chiller"},{collisionBoxes:[{}]}])
    await assert.rejects(build(params));
});

test("the live object retains tread tops, raised soffits and the collision override",async()=>{
  for(const custom of [false,true]) {
    const prefab=await build({},0,custom ? {collisionBoxes:[{id:"test-proxy",position:[0,0,0],size:[1,1,1]}]} : {});
    const host=new BoxScene(new Scene(),"z");
    host.providers.set("render.model",()=>({}));
    const world=new World(host.providers);
    try {
      world.spawn("test",prefab); host.sync();
      assert.equal(host.containsPoint([0.5,0.5,0.5]),true);
      assert.equal(host.containsPoint([3,-4.05,0.36]),!custom);
      assert.equal(host.containsPoint([3,-4.05,0.38]),false);
      assert.equal(host.containsPoint([3,-3.1,4.0]),false);
      assert.equal(host.containsPoint([3,-3.1,4.66]),!custom);
    } finally { world.dispose(); host.dispose(); }
  }
});
