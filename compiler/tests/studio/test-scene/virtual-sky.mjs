import assert from "node:assert/strict";

function binaryFixture(document) {
  const encoded = Buffer.from(JSON.stringify(document));
  const json = Buffer.alloc(Math.ceil(encoded.length / 4) * 4, 32);
  encoded.copy(json);
  // GLB 2 with a JSON chunk. The unchanged Rustwater geometry is an external buffer.
  const header = Buffer.alloc(20);
  header.write("glTF");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(header.length + json.length, 8);
  header.writeUInt32LE(json.length, 12);
  header.write("JSON", 16);
  return Buffer.concat([header, json]);
}

export function virtualSkyFixtures(base) {
  const sample = [31, 209, 128];
  const tint = { tint: { components: sample.map(value => ({ value: value / 255 })) } };
  const boxes = { intensity: { value: 1 }, verticals: { value: 1 }, ...tint };
  const cases = [
    ["zero", false, { intensity: { value: 0 } }],
    ["room", false, { intensity: { value: 1 }, verticals: { value: 0 }, ...tint }],
    ["boxes", false, boxes],
    ["painted", false, { ...boxes, painted: { value: 1 } }],
    ["blended", false, { ...boxes, painted: { value: .5 } }],
    ["dielectric-uncoated", false, { ...boxes, painted: { value: 1 } }],
    ["dielectric-coated", false, { ...boxes, painted: { value: 1 }, coating: { value: 0.8 } }],
    ["radial", false, { ...boxes, radial: { value: 1.7 } }],
    ["radial-unavailable", false, { ...boxes, radial: { value: 1.7 } }],
    ["packed", false, { intensity: { value: 1 }, verticals: { value: 1 } }],
    ["missing", false, { intensity: { texture: 99, channel: 0, scale: 1, offset: 0 } }],
    ["missing-world", true, { intensity: { texture: 99, channel: 0, scale: 1, offset: 0 } }],
    ["authored-world", true, boxes],
    ["unchanged-world", true],
    ["retired-world", true, boxes],
  ];
  return cases.map(([name, world, arguments_]) => {
    const fixture = structuredClone(base);
    if (!world) delete fixture.scenes[fixture.scene ?? 0].extras.worldSpec;
    fixture.extras.superspec.lighting.lights = [];
    for (const node of fixture.nodes) {
      if (node.mesh !== undefined && fixture.meshes[node.mesh].name !== "drain") delete node.mesh;
    }
    const drain = fixture.materials.find(material => material.name === "drain");
    drain.pbrMetallicRoughness.roughnessFactor = .18;
    if (name.startsWith("dielectric-")) drain.pbrMetallicRoughness.metallicFactor = 0;
    delete drain.pbrMetallicRoughness.baseColorTexture;
    if (name === "packed") {
      const source = fixture.images.push({ uri: "edge-arguments.png" }) - 1;
      const texture = fixture.textures.push({ source }) - 1;
      arguments_.tint = { components: [0, 1, 2].map(channel => ({ texture, channel, scale: 1, offset: 0 })) };
    }
    if (name.endsWith("-unavailable")) {
      for (const primitive of fixture.meshes.find(mesh => mesh.name === "drain").primitives) delete primitive.attributes.TEXCOORD_0;
    }
    if (arguments_) {
      drain.extras.materialSpec = { version: 2, live: [{ id: "virtualSky",
        ...(name !== "retired-world" && { version: 2 }), stage: "environment-reflection", arguments: arguments_ }] };
    } else delete drain.extras.materialSpec;
    return [`/fixtures/virtual-sky-${name}.glb`, binaryFixture(fixture)];
  });
}

export async function checkVirtualSky(page, open, image, [x, y, z]) {
  // An eye at shallow elevation sees the first authored softbox direction in the drain.
  const view = { camera: [x + .45, -z - .893, y + .14].join(" "), target: [x, -z, y].join(" "),
    fov: "20", ao: "off", edgeboost: "off", profile: "/fixtures/portable-diffuse-profile.json" };
  const greenGain = (before, after) => {
    let pixels = 0;
    for (let at = 1; at < before.length; at += 4) if (after[at] - before[at] > 5) pixels++;
    return pixels;
  };
  const report = {};
  for (const backend of ["webgpu"]) { // WebGL draws plain PBR: live operations are WebGPU only.
    const warnings = [];
    const recordWarning = message => { if (message.type() === "warning") warnings.push(message.text()); };
    page.on("console", recordWarning);
    const draw = async (asset, withoutLights = true) => {
      await open(page, `virtual-sky-${asset}.glb`, backend, backend, view);
      await page.evaluate(async withoutLights => {
        const view = window.__worldSpecView;
        if (withoutLights) {
          const lights = [];
          view.scene.traverse(object => { if (object.isLight) lights.push(object); });
          for (const light of lights) light.removeFromParent();
          view.scene.environment = null;
        }
        view.render();
        await view.settle?.();
      }, withoutLights);
      return (await image()).data;
    };
    const zero = await draw("zero"), room = await draw("room"), boxes = await draw("boxes");
    const reflected = greenGain(zero, room), pillars = greenGain(room, boxes);
    assert.ok(reflected > 100, `${backend} draws studio radiance without scene lights or environment: ${reflected}`);
    assert.ok(pillars > 20, `${backend} draws the authored softboxes: ${pillars}`);
    assert.ok(boxes.equals(await draw("packed")), `${backend} packed tint matches numeric linear RGB`);
    assert.ok(zero.equals(await draw("missing")), `${backend} ignores an unresolved analytic sky texture`);
    assert.ok(zero.equals(await draw("missing-world")), `${backend} keeps the same neutral response for an unresolved WorldSpec sky texture`);
    assert.ok(boxes.equals(await draw("authored-world")), `${backend} draws versioned studio sky the same with WorldSpec metadata`);
    assert.ok((await draw("unchanged-world", false)).equals(await draw("retired-world", false)),
      `${backend} ignores the versionless WorldSpec sky operation`);
    const painted = await draw("painted"), blended = await draw("blended");
    assert.ok(greenGain(zero, painted) > 100, `${backend} draws the material's filtered panorama`);
    assert.ok(!painted.equals(blended) && !boxes.equals(blended), `${backend} blends both authored responses`);
    const uncoated = await draw("dielectric-uncoated"), coated = await draw("dielectric-coated");
    const coating = greenGain(uncoated, coated);
    assert.ok(coating > 100, `${backend} reflects the panorama from coated dielectric without changing metalness: ${coating}`);
    const radial = greenGain(boxes, await draw("radial"));
    assert.ok(radial > 100, `${backend} draws the authored radial lobe: ${radial}`);
    assert.ok(boxes.equals(await draw("radial-unavailable")), `${backend} preserves studio radiance on an uncharted receiver`);
    assert.ok(warnings.some(warning => /MaterialSpec drain: virtualSky.*TEXCOORD_0/.test(warning)), `${backend} names the receiver missing its radial chart`);
    assert.ok(warnings.some(warning => /MaterialSpec drain: virtualSky texture 99/.test(warning)), `${backend} names the receiver missing its texture`);
    page.off("console", recordWarning);
    report[backend] = { reflected, pillars, radial, coating };
  }
  return report;
}
