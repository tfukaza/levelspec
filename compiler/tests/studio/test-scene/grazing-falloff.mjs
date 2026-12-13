import assert from "node:assert/strict";

export function grazingFalloffFixtures(portableEdges, lighting) {
  const fixtures = [];
  for (const scope of ["ordinary", "world"]) {
    for (const mode of ["off", "constant", "packed", "missing", "uncovered-off", "uncovered-constant"]) {
      const fixture = structuredClone(portableEdges.get(`portable-edge-${scope}-off.gltf`));
      const record = fixture.extras.superspec.lighting;
      // A low sun opposite the eye isolates the grazing Fresnel part of a black dielectric's specular lobe.
      const altitude = .25;
      record.lights = [{ ...lighting.lights[0], direction: [-Math.sqrt(1 - altitude * altitude), 0, altitude],
        castsShadow: !mode.startsWith("uncovered"), intensity: 3 }];
      fixture.extensionsUsed = [...(fixture.extensionsUsed ?? []), "KHR_materials_specular"];
      const slab = fixture.materials[0];
      Object.assign(slab.pbrMetallicRoughness, { baseColorFactor: [0, 0, 0, 1], metallicFactor: 0, roughnessFactor: .55 });
      slab.extensions = { ...slab.extensions, KHR_materials_specular: { specularFactor: .35 } };
      fixture.scenes[fixture.scene ?? 0].nodes = fixture.nodes.flatMap((node, index) =>
        node.name === "slab" || node.name === "bench" ? [index] : []);
      if (!mode.endsWith("off")) {
        const packed = { texture: mode === "missing" ? 99 : 1, channel: 1, scale: 1, offset: 0 };
        const mask = mode === "constant" || mode === "uncovered-constant" ? { value: 209 / 255 } : packed;
        slab.extras = { ...slab.extras, materialSpec: { version: 2, live: [
          { id: "grazingFalloff", version: 2, stage: "shading-normal", arguments: { from: { value: .3 }, to: { value: .06 }, mask } },
        ] } };
      }
      fixtures.push([`/fixtures/grazing-falloff-${scope}-${mode}.gltf`, JSON.stringify(fixture)]);
    }
  }
  return fixtures;
}

export async function checkGrazingFalloff(page, open, image) {
  const view = { edgeboost: "off", ao: "off", aa: "off", profile: "/fixtures/portable-diffuse-profile.json",
    camera: "6 1.27 .63", target: "1.12 1.27 0", fov: "33" };
  const gain = (before, after) => {
    let pixels = 0;
    for (let at = 0; at < before.length; at += 4) if (after[at] - before[at] > 2) pixels++;
    return pixels;
  };
  for (const backend of ["webgpu"]) { // WebGL draws plain PBR: live operations are WebGPU only.
    const draw = async (scope, mode) => {
      await open(page, `grazing-falloff-${scope}-${mode}.gltf`, backend, backend, view);
      await page.evaluate(async () => window.__worldSpecView.settle?.());
      return (await image()).data;
    };
    for (const scope of ["ordinary", "world"]) {
      const old = await draw(scope, "off"), authored = await draw(scope, "constant");
      const brighter = gain(old, authored);
      assert.ok(brighter > 100, `${backend} ${scope} gains primary grazing specular (${brighter} pixels)`);
      assert.ok(authored.equals(await draw(scope, "packed")), `${backend} ${scope} reads the same authored mask from packed UVs`);
      assert.ok(old.equals(await draw(scope, "missing")), `${backend} ${scope} leaves missing packed grazing inert`);
      assert.ok((await draw(scope, "uncovered-off")).equals(await draw(scope, "uncovered-constant")),
        `${backend} ${scope} retains the material's original F90 when there is no receiving shadow`);
    }
  }
}
