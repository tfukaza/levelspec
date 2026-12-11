import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { arcadeBattenLight, planterCeilingLight, shopFixtureLights } from "./arcade-lighting.mjs";

test("upper emitters are seated at the cool strip and warm bulkhead and stop inside the floor",()=>{
  for (const [fixture, lens, x, y] of [["ceiling-twin-strip",6.68,-1,5.6],["ceiling-bulkhead",6.64,1,-5.6]]){
    const lamp=planterCeilingLight({position:[x,y,6.8],planterLight:{fixture,floorY:3.5,undersideY:3.25}});
    assert.deepEqual(lamp.position,[x,lens,-y]);
    assert.deepEqual(lamp.target,[x,3.5,-y]);
    assert.ok(lamp.position[1]-lamp.range>3.25 && lamp.position[1]-lamp.range<3.5);
    assert.equal(lamp.floorY,3.5);
    assert.equal(lamp.ceilingY,6.8);
    assert.ok(lamp.candela>0 && lamp.penumbra>.7);
  }
  const down=arcadeBattenLight({position:[-4.8,0,3.25]});
  assert.deepEqual(down.position,[-4.8,3.14,-0]);
  assert.equal(down.kind,"arcade-batten");
});

test("Stoa's authored tube accents cover the surveyed strip at each temperature", async () => {
  const layout = JSON.parse(await readFile(new URL("../../stoa/assets/lighting/arcade.fixtures.json", import.meta.url), "utf8"));
  const ceiling = arcadeBattenLight({position:[-4.8,0,3.25]});
  const positions = [[18.07, 2.89, 10.4], [18.07, 2.89, 11.5], [18.07, 2.89, 12.65],
    [18.07, 2.89, 12.66], [18.07, 2.9, 11.4], [18.23, 2.89, 11.4]];
  const lights = shopFixtureLights([...positions, ceiling], layout);
  assert.deepEqual(lights.slice(0, 6).map(light => light.accentColor), [0xe1ecdc, 0xf3e5cd, 0xf3e5cd, undefined, undefined, undefined]);
  assert.equal(lights[6], ceiling);
  assert.deepEqual(lights.slice(7).map(light => [light.accent, light.position, light.candela]), [
    [true, [18.90, 2.08, -3.08], 4.8], [true, [18.91, 2.06, -4.18], 4.8], [true, [20.2, 1.95, 11.57], 9],
  ]);
  assert.deepEqual(shopFixtureLights(positions, { version: 1, tubeAccents: [], spotlights: [] })
    .map(light => light.accentColor), positions.map(() => undefined));
});
