import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lightingOverridesQuery, resolveRenderDiagnostics } from "../../adapters/three/src/renderProfile.ts";
import { resolveGrassBlur, selectsGrassBlur } from "../../adapters/three/src/core/grassBlur.ts";
import { DEFAULT_SHADOW, DEFAULT_STYLE, StyleError, defaultStyle, drawnStyle, parseStyle, sceneStyle, styleFromQuery,
  type Style } from "../../adapters/three/src/style.ts";
import { DEFAULT_LIGHTING, LightingError, defaultLighting, hexFromLinear, lightingFromQuery, linearFromHex, parseLighting,
  projectLighting, storedLighting, styleOf, sunAngles, sunDirection, sunOf, type Lighting, DEFAULT_BAKE, bakeOf, skyOf, type Sky } from "../../adapters/three/src/lighting/record.ts";

/** The fixtures the Rust records are checked against (`crates/model/src/lighting.rs`). */
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`../../crates/model/src/${name}`, import.meta.url), "utf8"));
/** A shipped style, as the catalog reads it. */
const shipped = (path: string): unknown => JSON.parse(readFileSync(new URL(`../../crates/engine/src/${path}`, import.meta.url), "utf8"));
const ILLUSTRATION = "style/assets/illustration.style.json";

/** Whether every field `expected` states has that value in `actual` (`null` for absent). */
function states(actual: unknown, expected: unknown, path: string): void {
  if (expected !== null && typeof expected === "object" && !Array.isArray(expected)) {
    for (const [key, value] of Object.entries(expected)) states((actual as Record<string, unknown> | undefined)?.[key], value, `${path}.${key}`);
  } else assert.deepEqual(actual ?? null, expected, path);
}

test("the viewer's default is the Rust record's default, naming no style", () => {
  assert.deepEqual(DEFAULT_LIGHTING, fixture("lighting.default.json"));
  assert.deepEqual(parseLighting(fixture("lighting.default.json")), DEFAULT_LIGHTING);
  assert.deepEqual(parseLighting({ version: 1 }), DEFAULT_LIGHTING);
  assert.equal(DEFAULT_LIGHTING.style, undefined);
  const sun = sunOf(DEFAULT_LIGHTING)!;
  // The viewer's sun stood at (-3, -5, 8) from the scene.
  assert.deepEqual(sun.direction.map(axis => Math.round(axis * Math.sqrt(98) * 1e9) / 1e9), [-3, -5, 8]);
});

test("published lighting rejects old receiver overrides", () => {
  const receiverOverrides = { "panel/front": "probe", floor: "surface", fixture: "auto" };
  assert.throws(() => parseLighting({ version: 1, bake: { receiverOverrides } }), /bake.receiverOverrides/);
});

test("the shipped styles read as the catalog reads them, and photoreal is the default", () => {
  const { meta, ...photoreal } = parseStyle(shipped("style/assets/photoreal.style.json"));
  assert.equal(meta?.label, "Photoreal");
  assert.deepEqual(photoreal, DEFAULT_STYLE);
  assert.deepEqual(parseStyle({ version: 1 }), DEFAULT_STYLE);
  // Rust's `Style::photoreal()` writes this file whole (crates/model/src/lighting.rs).
  assert.deepEqual(DEFAULT_STYLE, fixture("style.photoreal.json"));
  const illustration = parseStyle(shipped(ILLUSTRATION));
  assert.equal(illustration.shadow.look, "illustration");
  assert.equal(illustration.occlusion?.method, "horizon");
  assert.deepEqual(illustration.post, ["bloom"]);
  assert.equal(DEFAULT_STYLE.occlusion, undefined, "photoreal draws no screen-space occlusion");
});

test("a style refuses unknown fields and out-of-range values by path", () => {
  const fields = (value: unknown): string[] => {
    try { parseStyle(value); } catch (error) { assert.ok(error instanceof StyleError); return error.findings.map(finding => finding.field); }
    return [];
  };
  assert.deepEqual(fields({ version: 1, glow: true }), ["glow"]);
  assert.deepEqual(fields({ version: 2 }), ["version"]);
  assert.deepEqual(fields({ version: 1, shadow: { darkness: 2, look: "toon" } }), ["shadow.darkness", "shadow.look"]);
  assert.deepEqual(fields({ version: 1, post: ["bloom", "bloom"] }), ["post[1]"]);
  assert.deepEqual(fields({ version: 1, edges: { contours: { width: 9 } } }), ["edges.contours.width"]);
  assert.deepEqual(fields({ version: 1, glintBlur: -0.1 }), ["glintBlur"]);
  assert.equal(parseStyle({ version: 1, glintBlur: 0.65 }).glintBlur, 0.65);
  assert.equal(parseStyle({ version: 1 }).glintBlur, undefined);
});

test("the packaged readers admit the portable scene record fixtures", () => {
  const cases = shipped("style/scene-records.fixture.json") as {
    name: string; kind: "style" | "lighting"; record: unknown; findings?: string[];
  }[];
  for (const { name, kind, record, findings } of cases) {
    const read = kind === "style" ? parseStyle : parseLighting;
    if (findings) {
      assert.throws(() => read(record), error => {
        assert.ok(error instanceof StyleError || error instanceof LightingError, name);
        assert.deepEqual(error.findings.map(finding => finding.field), findings, name);
        return true;
      });
    } else {
      const value = read(record);
      assert.deepEqual(read(JSON.parse(JSON.stringify(value))), value, name);
    }
  }
});

test("editable grass blur resolves authored patch and level under explicit URL diagnostics", () => {
  const authored = parseStyle({ version: 1, camera: { grassBlur: { radiusPixels: .8, patch: "lawn-accent", minLevel: 2 } } }).camera?.grassBlur;
  const resolve = (search = "") => resolveGrassBlur(authored, new URLSearchParams(search));
  const selection = resolve()!;
  const draw = { family: "grass", patch: "lawn-accent", level: 2 };
  assert.equal(selection.pixels, .8);
  assert.equal(selectsGrassBlur(selection, draw), true);
  assert.equal(selectsGrassBlur(selection, { ...draw, level: 1 }), false);
  assert.equal(selectsGrassBlur(selection, { ...draw, patch: "lawn" }), false);
  assert.equal(selectsGrassBlur(selection, { ...draw, family: "leaves" }), false);
  assert.equal(resolve("grassblur=off"), null);
  assert.equal(resolve("grassblur=0&grassblurpatch=lawn"), null);
  assert.deepEqual(resolve("grassblur=1.2"), { pixels: 1.2, patch: undefined, from: 3 });
  assert.equal(resolve("grassblur=1.2&grassblurfrom=4")?.from, 4);
  assert.deepEqual(resolve("grassblur=1.2&grassblurfrom=4&grassblurpatch=lawn"), { pixels: 1.2, patch: "lawn", from: 0 });
  assert.equal(resolveGrassBlur({ radiusPixels: 0 }, new URLSearchParams()), null);
  assert.throws(() => parseStyle({ version: 1, camera: { grassBlur: { radiusPixels: .8, minLevel: 0.5 } } }), /camera\.grassBlur\.minLevel/);
  assert.throws(() => parseStyle({ version: 1, camera: { grassBlur: { radiusPixels: .8, patch: "é".repeat(129) } } }), /camera\.grassBlur\.patch/);
});

test("lighting rejects retired look fields in the shared records", () => {
  const cases = fixture("lighting.retired.json") as { name: string; record: unknown; style: unknown }[];
  for (const { name, record, style } of cases) {
    if (style === null && !JSON.stringify(record).includes('"shadow"')) assert.doesNotThrow(() => parseLighting(record), name);
    else assert.throws(() => parseLighting(record), LightingError, name);
  }
});

test("every record Rust refuses is refused, by the same field", () => {
  const cases = fixture("lighting.invalid.json") as { name: string; record: unknown; field?: string; structural?: boolean }[];
  assert.ok(cases.length >= 12);
  for (const { name, record, field, structural } of cases) {
    let error: unknown;
    try { parseLighting(record); } catch (caught) { error = caught; }
    assert.ok(error instanceof LightingError, `${name} must be refused`);
    assert.ok(error.findings.length >= 1 && error.message.startsWith("Invalid lighting record: "), name);
    if (!structural) assert.deepEqual(error.findings.map(finding => finding.field), [field], name);
  }
});

test("indirect-light bake settings and a named style survive saving and opening a profile", () => {
  const profile = parseLighting({ version: 1, style: "@standard/illustration", indirectLighting: { probeSmoothing: 0.75 } });
  assert.deepEqual(profile.indirectLighting, { probeSamples: 64, probeSmoothing: 0.75 });
  assert.equal(profile.style, "@standard/illustration");
  assert.deepEqual(projectLighting({ lighting: storedLighting(profile) }), profile);
  assert.deepEqual(parseLighting({ version: 1, indirectLighting: {} }), DEFAULT_LIGHTING);
});

test("a partial record keeps the other defaults and is a copy", () => {
  const lighting = parseLighting({ version: 1, ambient: { intensity: 0.2 }, lights: [{ intensity: 2 }] });
  const expected = defaultLighting();
  expected.ambient.intensity = 0.2;
  expected.lights[0].intensity = 2;
  assert.deepEqual(lighting, expected);
  lighting.lights[0].color[0] = 0;
  assert.notEqual(DEFAULT_LIGHTING.lights[0].color[0], 0);
  assert.deepEqual(parseLighting({ version: 1, lights: [] }).lights, []);
  assert.equal(sunOf(parseLighting({ version: 1, lights: [] })), undefined);
});

test("the baked-lighting fields read as Rust reads them and are held only when stated", () => {
  const stated = fixture("lighting.baked.json") as Lighting;
  const lighting = parseLighting(stated);
  for (const key of ["sky", "bake", "volumes"] as const) assert.deepEqual(lighting[key], stated[key], key);
  stated.lights.forEach((light, index) => {
    for (const [key, value] of Object.entries(light)) assert.deepEqual((lighting.lights[index] as unknown as Record<string, unknown>)[key], value, `lights[${index}].${key}`);
  });
  assert.deepEqual(parseLighting(JSON.parse(JSON.stringify(lighting))), lighting);
  for (const key of ["sky", "bake", "volumes"] as const) assert.equal(key in DEFAULT_LIGHTING, false, key);
  assert.deepEqual(parseLighting({ version: 1, volumes: [] }), DEFAULT_LIGHTING);
  assert.deepEqual(bakeOf(DEFAULT_LIGHTING), DEFAULT_BAKE);
  assert.equal(bakeOf(lighting).bounces, 3);
});

test("the sky a record means matches the cases Rust checks", () => {
  const cases = fixture("lighting.sky.json") as { name: string; record: unknown; sky: Sky }[];
  assert.ok(cases.length >= 4);
  for (const { name, record, sky } of cases) {
    const actual = skyOf(parseLighting(record));
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(sky).sort(), name);
    for (const [key, value] of Object.entries(sky)) {
      const got = actual[key as keyof Sky];
      if (Array.isArray(value)) value.forEach((channel, index) => assert.ok(Math.abs((got as number[])[index] - channel) < 1e-15, `${name}: ${key}`));
      else assert.equal(got, value, `${name}: ${key}`);
    }
  }
});

test("lighting limits are inclusive and findings are reported together", () => {
  assert.doesNotThrow(() => parseLighting({ version: 1, exposure: 100, ambient: { intensity: 0 }, lights: [{ intensity: 100 }] }));
  assert.throws(() => parseLighting({ version: 2, exposure: -1, bloom: true, lights: [{ shadow: { wrap: 2 } }] }), (error: unknown) => {
    assert.ok(error instanceof LightingError);
    assert.deepEqual(error.findings.map(finding => finding.field).sort(), ["bloom", "exposure", "lights[0].shadow", "version"]);
    return true;
  });
});

test("a project's style is inline, named by its lighting, or photoreal", () => {
  const styles = { "@standard/illustration": shipped(ILLUSTRATION) };
  assert.deepEqual(projectLighting({ kind: "material" }), DEFAULT_LIGHTING);
  assert.deepEqual(styleOf({ kind: "material" } as never, styles), DEFAULT_STYLE);
  const named = { lighting: { version: 1, style: "@standard/illustration" } };
  assert.equal(styleOf(named, styles).shadow.look, "illustration");
  assert.throws(() => styleOf(named, {}), LightingError, "a style the viewer does not ship is refused");
  const own = { ...named, style: { version: 1, shadow: { darkness: 0.5 } } };
  assert.equal(styleOf(own, styles).shadow.darkness, 0.5);
  assert.throws(() => styleOf({ lighting: { version: 1, castShadowFilter: "painted" } }), LightingError);
  assert.throws(() => projectLighting({ lighting: { exposure: 2 } }), LightingError);
  assert.throws(() => projectLighting({ lighting: null }), LightingError);
  assert.throws(() => styleOf({ lighting: null }), LightingError);
  assert.throws(() => styleOf({ style: null }), StyleError);
});

test("page parameters override the light and the look without changing either", () => {
  const query = (text: string): URLSearchParams => new URLSearchParams(text);
  const record = defaultLighting();
  assert.deepEqual(lightingFromQuery(record, query("preview=bake&resolution=256")), DEFAULT_LIGHTING);
  assert.equal(lightingFromQuery(record, query("shadows=off")).lights[0].castsShadow, false);
  const lit = lightingFromQuery(record, query("skylight=0.5"));
  assert.equal(lit.ambient.intensity, record.ambient.intensity * 0.5);
  assert.equal(lit.environment.intensity, record.environment.intensity * 0.5);
  assert.deepEqual(record, DEFAULT_LIGHTING);

  const style = defaultStyle();
  assert.deepEqual(styleFromQuery(style, query("")), DEFAULT_STYLE);
  const drawn = styleFromQuery(style, query("shadowstyle=illustration&ao=on&aointensity=9&contours=on&contourwidth=3&shadowform=0.4"));
  assert.equal(drawn.shadow.look, "illustration");
  assert.deepEqual(drawn.occlusion, { method: "gtao", radius: 0.35, intensity: 4, thickness: 0.5 }, "values are clamped to their range");
  assert.equal(drawn.edges.contours.enabled && drawn.edges.contours.width, 3);
  assert.equal(drawn.shadow.form, 0.4);
  assert.equal(styleFromQuery(drawn, query("shadowstyle=plain&ao=off")).occlusion, undefined);
  const tuned = styleFromQuery(style, query("shadowtint=ffffff&shadowtint2=000000&shadowseed=11.9&shadownoise=x&castshadowfilter=painted")).shadow;
  assert.deepEqual(tuned.tint.map(channel => Math.round(channel * 1e6) / 1e6), [1, 1, 1]);
  assert.deepEqual(tuned.tintAlt, [0, 0, 0]);
  assert.equal(tuned.noise.seed, 11);
  assert.equal(tuned.noise.amount, DEFAULT_SHADOW.noise.amount, "an unreadable value leaves the style's");
  assert.equal(tuned.cast, "painted");
  assert.equal(styleFromQuery(style, query("castshadowfilter=painted")).shadow.cast, "painted");
  assert.deepEqual(style, DEFAULT_STYLE);
  assert.doesNotThrow(() => parseStyle(drawn));
});

test("a tier's switches only turn a style's passes off, and a diagnostic link may turn one on", () => {
  const illustration = parseStyle(shipped(ILLUSTRATION));
  const render = { version: 1, style: illustration };
  const resolved = (text: string): Style => drawnStyle({ render }, resolveRenderDiagnostics(undefined, new URLSearchParams(text)));
  assert.deepEqual(resolved(""), illustration);
  const off = resolved("ao=off&outline=off&edgeboost=off&bloom=off&gi=smooth&shopart=off&contours=off");
  assert.equal(off.occlusion, undefined);
  assert.equal(off.edges.light || off.edges.outline || off.edges.contours.enabled, false);
  assert.equal(off.post, undefined);
  assert.equal(off.indirect.look, "smooth");
  assert.equal(off.surfaces.shop, "off");
  const photoreal = drawnStyle({}, resolveRenderDiagnostics());
  assert.deepEqual(photoreal, DEFAULT_STYLE, "no tier turns a look on");
  assert.equal(drawnStyle({}, resolveRenderDiagnostics(undefined, new URLSearchParams("outline=on"))).edges.outline, true);
});

test("the version 1 render record requires a style and owns bounce appearance", () => {
  assert.throws(() => sceneStyle({ render: { version: 1, effects: [] } }), /version 1 world render record/);
  assert.throws(() => sceneStyle({ render: { version: 2, style: { version: 1 } } }), /version 1 world render record/);
  const current = sceneStyle({ render: { version: 1, style: { version: 1, indirect: { look: "painted", strokeMeters: 0 } } } });
  assert.equal(current.indirect.strokeMeters, 0);
  assert.equal(current.indirect.filter, undefined);
  assert.equal(current.indirect.reflections, "plain");
});

test("a style's indirect section is checked field by field", () => {
  assert.throws(() => parseStyle({ version: 1, indirect: { strokeMeters: -1 } }), /indirect.strokeMeters must be between 0 and 10/);
  assert.throws(() => parseStyle({ version: 1, indirect: { filter: { width: 9 } } }), /indirect.filter.width must be between/);
  assert.throws(() => parseStyle({ version: 1, indirect: { reflections: "blurred" } }), /indirect.reflections must be one of plain, painted/);
  assert.deepEqual(parseStyle({ version: 1, indirect: { filter: {} } }).indirect.filter, { strength: 0, width: 0.45, stroke: 0.9 });
});

test("sun angles and directions convert both ways", () => {
  // Independently known directions: +X on the horizon, +Y on the horizon, overhead, and halfway up toward -X.
  const near = (actual: number[], expected: number[]): void => actual.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) < 1e-12, `${actual} is not ${expected}`));
  near(sunDirection(0, 0), [1, 0, 0]);
  near(sunDirection(90, 0), [0, 1, 0]);
  near(sunDirection(123, 90), [0, 0, 1]);
  near(sunDirection(180, 45), [-Math.SQRT1_2, 0, Math.SQRT1_2]);
  assert.deepEqual(sunAngles([0, -1, 0]), { azimuth: 270, elevation: 0 });
  const sun = sunAngles(DEFAULT_LIGHTING.lights[0].direction);
  // The default sun stands at (-3, -5, 8): behind -X and -Y, well above the horizon.
  assert.ok(Math.abs(sun.azimuth - (180 + Math.atan(5 / 3) * 180 / Math.PI)) < 1e-9);
  assert.ok(Math.abs(sun.elevation - Math.atan(8 / Math.hypot(3, 5)) * 180 / Math.PI) < 1e-9);
  near(sunDirection(sun.azimuth, sun.elevation), DEFAULT_LIGHTING.lights[0].direction);
  // Every direction made from angles is a unit vector the record admits.
  for (const [azimuth, elevation] of [[0, 0], [37.5, -20], [359, 89.9], [200, -90]]) {
    const lighting = defaultLighting();
    lighting.lights[0].direction = sunDirection(azimuth, elevation);
    assert.doesNotThrow(() => parseLighting(lighting));
  }
});

test("colors convert between the records' linear RGB and a color control's hex", () => {
  assert.equal(hexFromLinear([0, 0, 0]), "000000");
  assert.equal(hexFromLinear([1, 1, 1]), "ffffff");
  // The default tints are stated in the style's comments as #2f6fe0 and #3f4fd8, the sun as #ffefdb.
  assert.equal(hexFromLinear(DEFAULT_SHADOW.tint), "2f6fe0");
  assert.equal(hexFromLinear(DEFAULT_SHADOW.tintAlt), "3f4fd8");
  assert.equal(hexFromLinear(DEFAULT_LIGHTING.lights[0].color), "ffefdb");
  assert.equal(hexFromLinear(DEFAULT_LIGHTING.ambient.ground), "777768");
  for (const hex of ["123456", "fedcba", "808080", "0a0b0c"]) assert.equal(hexFromLinear(linearFromHex(hex)), hex);
});

test("a project stores no record for the default light, and an edited one reads back as edited", () => {
  assert.equal(storedLighting(defaultLighting()), undefined);
  const brighter = defaultLighting();
  brighter.exposure = 1.5;
  const stored = storedLighting(brighter)!;
  assert.deepEqual(parseLighting(stored), brighter);
  assert.deepEqual(projectLighting({ lighting: JSON.parse(JSON.stringify(stored)) }), brighter);
});

test("the adapter reads probe volumes in the layout the Rust baker writes", async () => {
  const { PROBE_BYTES, PROBE_VERSION } = await import("../../generated/contracts/index.ts");
  const { bounceProbeBytes } = await import("../../adapters/three/src/worldSpecBounce.ts");
  assert.equal(PROBE_VERSION, 1);
  assert.equal(bounceProbeBytes.rgb16f, PROBE_BYTES);
});
