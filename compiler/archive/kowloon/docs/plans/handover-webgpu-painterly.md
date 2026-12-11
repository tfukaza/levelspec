# Handover: WebGPU painterly looks (paint slots)

Written 2026-11-27. The WebGPU port's plan of record is
[webgpu-parity.md](webgpu-parity.md); its "Painterly effects" section has the
slot table. Also read:

- `AGENTS.md`;
- [docs/TESTING.md](../TESTING.md);
- [handover-style-phase4.md](handover-style-phase4.md). Another session's style
  layer landed on top of this work and changed how looks are chosen. Its
  working rules (staging, commits, builds, foreign files) apply here too.

## Goal

The user's direction:

- **WebGPU is the primary renderer**, and the whole pipeline should run on it.
  WebGL is only a fallback for browsers without WebGPU.
- **Port WorldSpec's painterly effects to WebGPU**, in a way that makes each
  effect easy to switch on or off, or to swap for a different effect.

The measure of progress is the WebGPU gate. `webGpuSceneProfile` in
`browser/renderer/webgpu-lighting.ts` returns `missing`, the features WebGPU
can't draw for a scene. Any entry sends the scene to WebGL.

## State

`main` is at `5c48743`, not pushed. Don't push.

- **`38dc83f`**, this work: switchable slots, painted fixture shadows and
  painted spots.
- **`0600438`..`5c48743`**, the other session's style layer. It rewired the
  slots onto the scene's `Style` (below).

I haven't rerun the tests since the style commits. Run the focused checks
under "Checks" before changing anything.

### The slot registry (`browser/renderer/webgpu-paint.ts`)

- **Slots:**
  - `PAINT_SLOTS = sunShade, castShadow, bounce, lawn, shopSurfaces, spots`.
  - Each slot has looks registered by id with
    `registerPaintLook({ slot, id, unsupported?(facts), install(context) })`.
- **Choosing looks:**
  - `choosePaint(facts, diagnostics)` picks one look per slot.
  - It returns the looks, plus `missing` for any look that isn't registered
    or reports itself unsupported.
  - `webGpuSceneProfile` adds those to the gate's `missing`.
- **Where the request comes from:** since the style layer, each slot reads
  the resolved `Style` (`adapters/three/src/style.ts`, `drawnStyle`):

  | Slot | Reads | Plain look |
  | --- | --- | --- |
  | `sunShade` | illustration shadow look | `plain` |
  | `castShadow` | `style.shadow.cast` | `standard` |
  | `bounce` | `style.indirect.look` (`smooth`/`painted`), only with a probe volume and strength > 0 | `off` |
  | `lawn` | `style.foliage.lawn` (`tufts`/`strokes`) | `tufts` |
  | `shopSurfaces` | `style.surfaces.shop` (`paint` → `default`, `wash`, `brush`, `palette`) | `off` |
  | `spots` | `style.surfaces.paintedSpots` | `plain` |
- **Overrides:**
  - The `paint` diagnostic overrides the choice: `paint=off`, or
    `paint=castShadow:standard,bounce:smooth`. `parsePaint` and `writePaint`
    read and write it. `renderProfile.ts` validates it as `effects.paint`.
  - The viewer's **Painterly** menu (`installPaintControls` in
    `editor/graphics-controls.ts`, wired in `editor/native-entry.ts`) writes
    the same diagnostic.
- **Installing:**
  - `installPaint(context)` runs each chosen look's `install`. It's called
    from `dress()` in `editor/native-webgpu.ts`, after the reflection probes.
  - The context gives a look `patch()` (a `WebGpuDresser` patch), `hdr()` (a
    post stage), `onDispose()`, the sun, the shop fixtures (`ShopLights`) and
    the bake.
  - Finish hooks run in the order patches are added.

### Ported and verified

- **`sunShade:illustration`**
  - Done for world materials (`webgpu-illustration-shadow.ts`).
  - Under illustrated grass it reports `illustrated grass` as missing.
- **`castShadow:painted`**
  - Covers the sun and the shop fixtures' spot lights, in
    `webgpu-painted-cast.ts`: `paintCastShadow`, `shadowFrame` and the WGSL
    `cityPaintPlanar`/`cityCloserDepth`.
  - Point-light shadows aren't ported; published scenes never cast them.
- **`spots:painted`**
  - `ShopLights.paintPools()` (`adapters/three/src/shopLights.ts`) gives
    paintable fixtures (arcade battens, planter ceilings) their painted pool
    maps. Every other light gets a neutral map.
- **Courtyard** (`generated/demos/stoa-industrial-windows/stoa-industrial-windows-lighting.glb`):
  - It runs on WebGPU automatically.
  - The registry refactor was pixel-identical to the previous capture.
  - Light added by the shop fixtures, WebGL vs WebGPU: 0.176 vs 0.175 mean,
    96.8% of lit pixels shared, correlation 0.983.
  - Captures are in `generated/step3-lighting/p-check`. The UI check script
    is `generated/step3-lighting/paint-ui.mjs`.
- **Tests at `38dc83f`:** city-runtime 215/215, static-lighting 6/6, `tsc`
  clean. The tests:
  - `tests/browser/webgpu-paint.test.ts`
  - `tests/browser/webgpu-painted-cast.test.ts` (checks `shadowFrame` in both
    coordinate systems)
  - `tests/browser/gltf-lights.test.ts`
  - `tests/browser/shop-lights.test.ts`

## Next: the remaining looks

All four are used by the Kowloon map. In order:

### 1. `bounce:smooth` and `bounce:painted` (largest; nothing written yet)

The plain probe bounce isn't on WebGPU at all. No `webgpu-*.ts` file reads
`worldSpecBounce` except the gate. So this ports the base bounce as well as
the painted one.

**WebGL source.** `adapters/three/src/worldSpecBounce.ts`, which the style
layer changed:

- `probeTexture` loads the volume.
- `applyBounce(material, …, indirect: IndirectStyle)` now reads `look`,
  `strokeMeters`, `strokeDetail` and `filter` from the style, not the record.
- Its variants are `WS_PAINTED_BOUNCE`, `WS_SMOOTH_BOUNCE`,
  `WS_BOUNCE_DETAIL`, `WS_BOUNCE_FILTER` and `WS_DISTANT_HARDWARE_BOUNCE`
  (gated by `acceptsDistantHardwareBounce`).
- The opaque paint finish adds wash, glaze and mark.

Also read `bounceEdge.ts` and `paintedBrush.ts`. Older version 1 worlds keep
their stroke fields through `legacyBounce` in `style.ts`.

**Planned design:**

- **Texture format.** WebGPU has no RGB formats. Repack the volume (RGB16F or
  RGB8 `Data3DTexture`, dimensions x, y, 6z) to RGBA16F or RGBA8.
- **Variants.** Generate the WGSL per variant with JS templates (`wgslFn`),
  mirroring WebGL's `#ifdef`s.
- **Derivatives.** They must sit in uniform control flow. Compute `dFdx` and
  `dFdy` in TSL at the top level and pass them in. WGSL `dpdy` runs opposite
  to GLSL, so negate `dFdy`.
  - The face normal is `cross(dFdx(wsPos), dFdy(wsPos).negate())`.
  - The probe sample point is `p + n * spacing * .48`.
- **Order.**
  - Multiply by `materialAO` where the material has an AO map.
  - Add `radiance * BRDF_Lambert(diffuseContribution)` in a finish hook. It
    must come after the illustration finish, because on WebGL
    `styleWorldShadows` multiplies the tone first and `applyBounce` adds to
    `outgoingLight` afterwards. Slot order already gives that.
  - Emissive is added after the lighting model in node materials, so finish
    hooks see `outgoingLight` without it.
  - Then the painted wash, glaze and mark finish, for opaque, non-grass
    materials. The `cityBrushPigment` wgslFn in `webgpu-painted-cast.ts` can
    be reused.
- **Registration.** Put the code in a new `browser/renderer/webgpu-bounce.ts`.
  Register `bounce:smooth` and `bounce:painted` in `webgpu-paint.ts`.
- **Verification.**
  - Use Kowloon (below) with `renderer=webgpu`.
  - Compare the bounce's contribution, `gi=off` against on, on both
    renderers, as was done for the fixture light.
  - The GI filter controls (`installBounceFilterControls`) are wired only on
    WebGL today.

### 2. `lawn:strokes`

The source is `adapters/three/src/paintedLawn.ts`:

- `stylePaintedStroke` draws the billboards.
- `installPaintedLawns` runs where the style asks for strokes.

### 3. Illustrated grass

This is the grass-field branches of `styleWorldShadows` in
`worldSpecLighting.ts`: the lawn band, turf alpha, and the soft tufts'
constant-alpha blend. Lift the `illustrated grass` refusal in
`sunShade:illustration` once it's done.

### 4. `shopSurfaces:default|wash|brush|palette`

The source is `adapters/three/src/shopPaint.ts`: modes 1–4, gated by camera
position. On WebGPU it becomes an HDR post stage through `context.hdr()`.

## Open questions and known gaps

- **Naming, which may conflict with a user decision.** The user decided
  against any scene-wide "painterly" switch (see
  [handover-style-phase4.md](handover-style-phase4.md)), and the untangle plan
  (`untangle-codebase.md`, Phase 4 "Runtime" bullet) says `paint=` becomes
  `style=` with per-slot overrides, which may only turn passes off.
  - Today the viewer still has a menu labelled **Painterly**, with an
    all-off checkbox and look pickers, and `paint=` can pick a look other
    than the style's.
  - Ask the user before reworking it. One option: fold `paint=` into the
    `style=` overrides, rename the menu "Style", and keep per-slot look
    choice only as a diagnostic.
- **The painted penumbra band** is about twice as wide on WebGPU as on WebGL.
- **Base glass** is about 5 levels darker on WebGPU.
- **Kowloon blockers that aren't painterly.** Even with every look ported,
  Kowloon falls back to WebGL until these are done:
  - ambient occlusion and bloom;
  - concrete detail, finishes and shop finishes;
  - the material extras: normal frame, service form, radial virtual sky and
    foliage crown normals.

  Several belong to the phase 5 F3 work in `untangle-codebase.md`, so check
  with the user before porting them by hand.
- **Phase 4 open item 1** (WebGPU on a real GPU) overlaps this work. Headless
  Chromium falls back to WebGL; use a real GPU for every WebGPU check.

## Verification scenes

- **Courtyard:** `generated/demos/stoa-industrial-windows/stoa-industrial-windows-lighting.glb`.
- **Kowloon map, named "Stoa":**
  `../levelspec/generated/stoa-step0-lighting/{medium,low,very-low}-after/stoacity.glb`.
- Don't use the washroom for these checks.
- Keep Medium's look.
- Tests check behaviour, not golden captures, digests or exact counts.
- Real GPU: `BROWSER_ARGS="--use-angle=d3d11 --ignore-gpu-blocklist"`.
- `tools/kowloon-export/.step0/zoom.mjs` (uncommitted) crops and zooms
  captures.

## Checks

```powershell
npm run test:city-runtime
```

```powershell
npm run test:smoke
```

```powershell
npx tsc --noEmit -p .
```

Register new test files in `package.json` `test:city-runtime` and in
`tests/suites.mjs`. `tests/suites.mjs` is another session's untracked file,
so edit it but don't commit it.

## Working rules

- **Windows first.** Prefer Windows over WSL. In PowerShell, refresh PATH
  before using git:
  `$env:Path = [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")`.
- **Commits.**
  - `git -c user.name=tfukaza -c user.email=tfukaza@git.com commit -F <msgfile>`.
    Never change the git config.
  - End the message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Staging.**
  - Stage explicit paths only, and keep each file's line endings.
  - Leave the other sessions' files alone; the phase 4 handover lists them.
    `tools/architecture/src/main.rs` and `rules.rs` were also modified by
    someone else at one point.
- **No external lighting software.**
- **Cleanup.** Stop the servers and browsers you start.
