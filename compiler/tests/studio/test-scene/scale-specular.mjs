import assert from "node:assert/strict";

/** Build material variations on the Rustwater slab and its bench shadow. */
export function scaleSpecularFixtures(portableEdges, lighting) {
  const fixtures = new Map();
  const scaleFactor = { texture: 1, channel: 2, scale: 4, offset: 1 };
  const scaleValue = { value: 128 / 255 * scaleFactor.scale + scaleFactor.offset };
  for (const scope of ["ordinary", "world"]) for (const illumination of ["sun", "no-sun"]) {
    const modes = illumination === "sun" ? ["off", "gain", "packed", "missing"] : ["off", "gain", "cut", "negative"];
    for (const mode of modes) {
      const fixture = structuredClone(portableEdges.get(`portable-edge-${scope}-off.gltf`));
      const record = fixture.extras.superspec.lighting;
      record.lights = illumination === "sun" ? [{ ...lighting.lights[0], intensity: 2.5 }] : [];
      fixture.extensionsUsed = [...(fixture.extensionsUsed ?? []), "KHR_lights_punctual"];
      // The independent glTF light illuminates both sides of the bench's sun shadow.
      fixture.extensions = { KHR_lights_punctual: { lights: [{ type: "directional", intensity: .6 }] } };
      const fill = fixture.nodes.push({ name: "Fill", rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
        extensions: { KHR_lights_punctual: { light: 0 } } }) - 1;
      const receiver = fixture.nodes.findIndex(node => node.name === "slab"), caster = fixture.nodes.findIndex(node => node.name === "bench");
      fixture.scenes[fixture.scene ?? 0].nodes = [fill, receiver, caster];
      const slab = fixture.materials[0];
      Object.assign(slab.pbrMetallicRoughness, { baseColorFactor: [.22, .38, .28, 1], metallicFactor: 1, roughnessFactor: .58 });
      // No diffuse albedo, environment, emission, or legacy metal reflection contributes to the test surface.
      slab.extras = { ...slab.extras, worldSpecSurface: {} };
      const factor = mode === "cut" ? { value: .45 } : mode === "negative" ? { value: -.2 }
        : mode === "packed" ? scaleFactor : mode === "missing" ? { ...scaleFactor, texture: 99 } : scaleValue;
      if (mode !== "off") slab.extras.materialSpec = { live: [{ id: "scaleSpecular", version: 1, stage: "lighting-composition", arguments: { factor } }] };
      fixtures.set(`scale-specular-${scope}-${illumination}-${mode}.gltf`, fixture);
    }
  }
  return Array.from(fixtures, ([name, scene]) => ["/fixtures/" + name, JSON.stringify(scene)]);
}

/** Check the primary specular lobe and the sun’s coverage independently of its shadow intensity. */
export async function checkScaleSpecular(page, open, image) {
  for (const backend of ["webgl", "webgpu"]) {
    const view = { edgeboost: "off", ao: "off", aa: "off", profile: "/fixtures/portable-diffuse-profile.json",
      camera: "1 3.8 3.5", target: "1 .6 0", fov: "44" };
    const specular = async (scope, illumination, mode, variation) => {
      await open(page, `scale-specular-${scope}-${illumination}-${mode}.gltf`, backend, backend, view);
      await page.evaluate(async variation => {
        const frame = window.__worldSpecView;
        if (variation) {
          let sun;
          frame.scene.traverse(child => { if (child.isDirectionalLight && child.castShadow) sun = child; });
          if (!sun) throw Error("The fixture has no authored casting sun.");
          if (variation === "outside") {
            sun.position.x += 40;
            sun.target.position.x += 40;
            Object.assign(sun.shadow.camera, { left: -1, right: 1, top: 1, bottom: -1 });
            sun.shadow.camera.updateProjectionMatrix();
            sun.shadow.needsUpdate = true;
            frame.renderer.shadowMap.needsUpdate = true;
          } else sun.shadow.intensity = 0;
          frame.render();
          // Three renders the same shadow camera at most once per animation frame.
          for (let i = 0; i < 8 && sun.shadow.needsUpdate; i++) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            frame.render();
          }
          if (sun.shadow.needsUpdate) throw Error("The edited sun shadow camera did not render.");
        }
        await frame.settle?.();
      }, variation);
      return (await image()).data;
    };
    const brighter = (before, after) => {
      let count = 0;
      for (let at = 0; at < before.length; at += 4) if (after[at + 1] - before[at + 1] > 2) count++;
      return count;
    };
    for (const scope of ["ordinary", "world"]) {
      const off = await specular(scope, "sun", "off"), gain = await specular(scope, "sun", "gain");
      assert.ok(brighter(off, gain) > 200, `${backend} ${scope} gains specular from its authored sun`);
      assert.ok(gain.equals(await specular(scope, "sun", "packed")), `${backend} ${scope} decodes the same specular factor from a packed argument`);
      assert.ok(off.equals(await specular(scope, "sun", "missing")), `${backend} ${scope} ignores a missing packed specular factor`);
      assert.ok((await specular(scope, "sun", "off", "outside")).equals(await specular(scope, "sun", "gain", "outside")),
        `${backend} ${scope} applies no specular gain outside the authored sun's shadow coverage`);
      const intensityOff = await specular(scope, "sun", "off", "unattenuated");
      const intensityGain = await specular(scope, "sun", "gain", "unattenuated");
      let shadowedSlab = 0, preserved = 0;
      for (let at = 0; at < off.length; at += 4) {
        const green = intensityOff[at + 1];
        if (green < 18 || green <= 1.15 * Math.max(intensityOff[at], intensityOff[at + 2]) || off[at + 1] > .75 * green) continue;
        shadowedSlab++;
        if (Math.abs(intensityGain[at + 1] - green) <= 1) preserved++;
      }
      assert.ok(shadowedSlab > 100 && preserved > .98 * shadowedSlab,
        `${backend} ${scope} keeps the raw bench occlusion at zero stock shadow strength (${preserved}/${shadowedSlab})`);
      assert.ok(brighter(intensityOff, intensityGain) > 200, `${backend} ${scope} still gains specular outside the bench shadow`);
      const noSun = await specular(scope, "no-sun", "off"), cut = await specular(scope, "no-sun", "cut");
      assert.ok(noSun.equals(await specular(scope, "no-sun", "gain")), `${backend} ${scope} does not substitute the fill for an absent sun`);
      assert.ok(brighter(cut, noSun) > 200, `${backend} ${scope} cuts specular even without a sun`);
      assert.ok(brighter(await specular(scope, "no-sun", "negative"), cut) > 200, `${backend} ${scope} clamps negative specular factors to zero`);
    }
  }
}
