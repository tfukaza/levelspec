# Handover: untangle plan phase 4 (the style layer)

Written 2026-11-27 at the end of the session that landed phase 4. The plan of
record is [untangle-codebase.md](untangle-codebase.md), section "Phase 4 plan".
It records every decision and result below in more detail. Read it, `AGENTS.md`
and [docs/TESTING.md](../TESTING.md) first.

## State

`main` is at `5c48743`, not pushed. Phase 4 commits:

| Commit | What |
| --- | --- |
| `0600438` | Steps 1–3: `superspec_types::style::Style`, physical `Lighting`, one TS style runtime |
| `0d347bf` | Step 4 docs and progress notes |
| `62aff29` | Step 5: bounce strokes and reflection filtering are the style's; bakes publish physical data |
| `dfa7a77` | Graphics tiers no longer choose a look |
| `5c48743` | Untangle pass over phase 4 (Studio/native export style, WebGPU probes, shared defaults, washroom driver) |

Step 6 (a scene-wide painterly switch on MaterialSpec and TreeSpec) was
**decided against by the user**. Don't revive it. Their reasoning: painterly
is one art direction among many, like a photographic material or a toon shader
in Cycles. A scene expresses it through what it is made of, not a toggle. So:

- No field, flag, macro or UI switch named "painterly", and no style setting
  that turns material looks off.
- Materials draw what they declare: live ops, `shading: painted`, `illustrate`.
  TreeSpec batches keep their own `profile` and `look`.
- The style holds only scene passes: `shadow`, `occlusion`, `indirect`
  (look, strokes, filter, reflections), `finish`, `edges`, `surfaces` (shop
  art, painted spots), `foliage` (lawn) and `post`. Each picks one look among
  several.

## Key facts

- **Style resolution.**
  - Rust: `engine::style::resolve(lighting)` looks up a record's `style` key.
    `engine::style::of_project(document, lighting)` prefers a project's own
    `style` and is used by both the Wasm export and the native Studio.
  - TS: `adapters/three/src/style.ts` reads, in order, `worldSpecRender`
    version 2, then the legacy record fields and version 1 effects, then
    photoreal. `drawnStyle` applies link overrides and tier switches; these
    can only turn passes off.
- **Shipped styles.**
  - `@standard/photoreal` is the default. Its values are checked in Rust and TS
    against `crates/model/src/style.photoreal.json`.
  - `@kowloon/illustration` is used by Kowloon and the Stoa.
- **Bakes are physical.**
  - `worldSpecBounce` holds only the grid and `strength`.
  - Reflection captures are published as traced.
  - `indirect.reflections: "painted"` Kuwahara-filters a copy when it loads.
  - Older deliveries keep their look. Version 1 worlds read their bounce
    stroke fields (`legacyBounce`). Pre-filtered `kuwahara-linear-rgb8`
    fields are drawn as published.
- **Verified unchanged.**
  - `modern-industrial-bench.glb` and `stoa-industrial-windows-lighting.glb`
    render identically to before, within 1 pixel.

## Open items

1. **WebGPU on a real GPU.**
   - This is the last gate item of phase 4. Headless Chromium fell back to
     WebGL, so WebGPU is unchecked.
   - Run with `BROWSER_ARGS="--use-angle=d3d11 --ignore-gpu-blocklist"`.
   - Under photoreal, the washroom and courtyard should show none of the
     style's passes.
   - Kowloon and the Stoa, under illustration, should match WebGL Medium.
   - WebGPU is the primary renderer, so this matters.
2. **`tests/browser/lighting-washroom-browser.mjs` fails one guard:** "the masked
   comparison covers a real share of the picture".
   - Meshes without material live ops now cover 1.2% of the picture, against
     a 10% minimum.
   - The Studio-vs-game comparison itself passes: mean 0.17, 612 px far off.
   - The scene drifted (nearly every washroom mesh now has live ops); this
     phase didn't cause it.
   - Don't simply lower the threshold. Decide what the guard should cover,
     e.g. compare with live ops on in both hosts, or mask per pass. Ask the
     user if unsure.
3. **`tests/suites.mjs` edit is uncommitted.**
   - The `lighting` feature now owns `engine::lighting`, `engine::style`,
     the style types and the bake tools, and its full scale runs the engine's
     `lighting::` and `style::` unit tests.
   - The file is another session's untracked file, so it was left in the
     working tree. Commit it with that session's work, or once the user says so.
4. **Republish version 2 worlds published before `62aff29`.**
   - Those worlds still carry stroke fields in `worldSpecBounce`, or
     pre-filtered reflections.
   - They draw, but bake with the new tools to get physical data.
5. **LevelSpec pin bump.** It waits for the user's review. Don't change pins
   without approval.
6. **`crates/engine/src/lib.rs` has rustfmt drift** from before this phase.
   It's harmless, but don't fold it into unrelated commits.

The untangle pass for phase 4 (an `AGENTS.md` rule) is done. Start phase 5
only on the user's direction.

## Later phases

The source is the plan's "Order of work" table and the F-sections it names.
Each phase lands green before the next starts. Each one ends with:

- focused checks;
- native/Wasm and consumer boundary checks;
- washroom screenshots per tier on WebGL and WebGPU;
- the map and delivery workflow (`docs/WORLDSPEC-WORKFLOW.md`) for anything
  that touches a WorldSpec map;
- an untangle pass recorded in the plan.

Phases 1–4 each wrote a dated "Phase N plan" under "Progress notes" before
starting, with numbered steps, one commit per step and a gate. Do the same for
phase 5, and check the plan with the user before landing step 1.

### Phase 5: F3 shader IR and WGSL, F13 one TS runtime (next)

It depends on phase 4's split of neutral terms from style terms.

**Goal.** Rust emits every shading term for both targets, WGSL first, so
program materials and WorldSpec scenes run on WebGPU. `@superspec/three`
becomes the only renderer runtime.

**F3.**
- **Split the shader emitter.** `materialspec/program/glsl.rs` becomes
  `program/shader/{ir,wgsl,glsl}.rs`. Add `wgsl_runtime.wgsl` next to
  `glsl_runtime.glsl`.
- **Make every hand-written term a typed, versioned `LiveOperation`** in
  `catalog/library.rs`. Their bodies are emitted from `program/shader/live/*.rs`.
  - The terms are listed in F3: sun-edge visibility, the `materialSpecEdge`
    facing ramp, painted metal sky, sun rim and flash, `lightFloor`, specular
    bands, satin, wear and crease, edge glint, radial sky, service form,
    normal frame, receiver relief, atlas texel legs.
  - The untyped extras protocol is replaced by these entries:
    `materialSpecEdge`, `worldSpecSatin`, `worldSpecSpecularBands`,
    `worldSpecPaintedReflection`.
- **Shrink the TS shaders to binders.** `live.ts`, `worldSpecMaterials.ts` and
  `webgpu-worldspec-materials.ts` only inject Rust-emitted code at fixed hook
  points. On WebGPU those are `direct()`, `indirect()` and `output()` in
  `webgpu-dresser.ts`.
- **Delete the TS regex inference over emitted GLSL** (`atlas.ts`
  `assignedIn`, `repeatedField`, `sourceLiveClasses`, uniform inference).
  Also delete the unused `crates/wasm/src/study_shaders.rs` and the 12 study
  `.glsl` files.
- **Known drift to settle while porting:**
  - the panorama axis differs between `live.ts` and `worldSpecMaterials.ts`;
  - the TSL drops `msCoatingResponse` and the finish reflection.

**F13.**
- **Move the runtime into `adapters/three`.** The viewer (`browser/renderer`,
  82 files) keeps only UI, placement preview and editing overlays. The rest
  moves to `adapters/three/src/{core,lighting,materials,foliage,style}/`.
- **Name files by backend.** Shared logic is `x.ts`, with backends in
  `x.webgpu.ts` and `x.webgl.ts`.
- **Default to WebGPU.** WebGL is chosen only without WebGPU.
- **One rig instead of three:**
  - `rendering.ts`/`game-lighting.ts`;
  - `publishedWorld.ts`/`worldSpecLighting.ts`;
  - `webgpu-lighting.ts`.

  Their shadow-map biases disagree today:
  - `rendering.ts` and `webgpu-lighting.ts` use `-0.0003/0.02`;
  - `publishedWorld.ts` uses `-0.05/(far-near)/0`.

  Settle on one set of biases.
- **Ship WebGPU in the game package.** Today the published package has none.

**The WebGPU port is the parity reference.** Its hand-written TSL is what the
emitted WGSL must match pixel for pixel on the washroom and the courtyard.
F3 then replaces these files:

- `webgpu-worldspec-materials.ts`
- `webgpu-edge-glint.ts`
- `webgpu-illustration-shadow.ts`
- `webgpu-painted-cast.ts`
- `webgpu-world-resolve.ts`
- `webgpu-static-lighting.ts`

`webgpu-paint.ts` (paint slots) and `webgpu-post.ts` seed the style runtime.

**Progress measure.** The gate's `missing` list (`webgpu-lighting.ts`, around
line 165) is the measure for this phase. Today it flags:

- **Style passes:** ambient occlusion, contours, edge boost outside worlds,
  outlines, the specular outline mask, bloom and `paint.missing`.
- **World data and materials:** concrete detail, finishes, `MATERIAL_EXTRAS`,
  shop finishes, instance roles and unsupported render effects.

Each F3 term removes entries. When the list is empty, delete it. From then on,
a feature without a WebGPU backend is a failing check, not a fallback.

**Items deferred to this phase:**
- **`SUN_MATCH`** has two copies, in `staticLighting.ts` and
  `webgpu-lighting.ts`. They merge when F13 merges those files.
- **`RoomEnvironment` reflections in the editor and game renderers** become a
  PMREM of the record sky. It must rebuild when the record changes. The
  `pow(y, .55)` sky and `RoomEnvironment` copies in `webgpu-lighting.ts` go
  with it.
- **Stoa special cases in the WebGPU gate.** The `scene?.name === "Stoa"`
  checks and the `arcade-batten`/`planter-ceiling` kind filter become record
  or theme data. This is F9 work; do it here only if F13 touches those lines.
- **Packet validation.** `browser/model/packet.ts` revalidates the manifest in
  TS. Replace that with one Wasm call into the Rust decoder once F13 gives it
  an asynchronous entry; `geometry-lods.ts` goes with it. This is the last F4
  work.

**Gate:**
- the `missing` list is empty and deleted;
- `renderer=webgpu` matches the TSL reference on the washroom and courtyard;
- the game delivery renders on WebGPU.

Use a real GPU for this gate (`BROWSER_ARGS` above). The phase 4 WebGPU check
(open item 1) is a natural first step.

### Phase 6: F7 models, F8 textures and tiers

It needs F3 (as the GPU accelerator) and F6 (the codec).

**F7. All model generation in Rust.**
- **TreeSpec looks** move into `treespec/looks/{canopy,gaussian,grass}.rs`:
  - **canopy**, from `anime-tree.ts` and `canopy-paint.ts`;
  - **gaussian**, from `treespec-gaussian-*` and `leaf-density.ts`. The splat
    renderer and depth order stay in TS as GPU binding;
  - **grass**, from the grass-tuft, relief and clump code, `painted-mass.ts`
    and its helpers.

  `tests/studio/gaussian-foliage` becomes the check for the gaussian look.
- **Delete the card-based tree prototypes** with their flags and tests:
  `leaf-cards`, `branch-cards`, `twig-strips`, `leaf-brush`, `leaf-sprays`
  and `foliage-blur`.
- **Kowloon's `.mjs` builders become native ItemSpec generators** under
  `kowloon/items/*`:
  - vines, maintenance, wayfinding and the service ducts;
  - `street-trees.mjs` and `grass-field.mjs`, which import `browser/renderer`
    code into shipped assets today;
  - `weed-paint.mjs`.
- **Blender scripts.**
  - They move to `authoring/archive/` as reference only. Their GLBs remain the
    shipped sources.
  - Add the missing items: `power-plug-body`, `power-cable-bundle` and
    `critical-power-01..03`.
  - `editor/demos/modern-industrial.ts` goes through items, not raw GLBs.
- **FBX export** becomes a Rust writer (`crates/export/src/fbx.rs`). The CLI
  stops embedding `convert_fbx.py` and no longer spawns Blender.
- **LOD and decimation** move into `model/lod*` with a meshopt simplifier.
  This ports `block-proxy.mjs`, `city-lod-worker.mjs`, `mobile-geometry.mjs`
  and the `cityClusters.ts` re-clustering.
- **Remove two special cases:**
  - the `kowloon-weed-paint.glb` `include_bytes!` and its two mirrors;
  - AML `src=*.glb`, a second import path that bypasses ItemSpec.

**F8. Textures, delivery and graphics tiers in Rust.**
- **KTX2.** `codec::ktx2` is the only encoder, with per-role profiles. Delete
  `gpu-texture-codec.mjs` and npm `ktx2-encoder`.
- **Mips.** Only `material/lods.rs` makes them. Delete `city-texture-lod.mjs`
  and the `mobile-atlas.mjs` resamplers.
- **Packing.** One atlas packer in `export::delivery::{atlas,lod}`.
- **Procedural textures.** Every one becomes MaterialSpec on the shared
  `noise.rs`. This covers the `bake-*` scripts, `bulkhead-reflection`,
  `markings-art`, `vines/bake-leaves`, the Python brush scripts and the
  `paintedMetalSky.ts` panorama. About 20 sin-hash variants collapse into it.
- **The GPU material baker** (`bake.ts`, `bake-graph.ts`, `scene-bake.ts`,
  `atlas.ts`) becomes a WebGPU accelerator for Rust-emitted WGSL.
  - Its output is checked against the CPU bake and never published directly.
  - `bake-buildings.mjs` calls the Rust CLI bake instead of headless WebGL.
- **Split `authoring/material.rs`** (6.6k lines) into
  `material/{session,planes,bake,encode,share}.rs`. Move its test-only
  instrumentation out of production paths.
- **Graphics tiers** move to a new `crates/graphics`, aligned with
  `GraphicsDetail`'s four levels.
  - `graphicsProfiles.json` and the TS constants are generated from it.
  - Today's `crates/profiles` is renamed `aml-profiles`.
  - Tiers are defined in six disagreeing places today; F8 lists them.
- **`DATA_RECIPE`** has two copies, in `city-data-textures.mjs` and
  `data_textures.rs`. Keep one.

**Gate:** per-tier delivery of the affected assets in the authored map.

### Phase 7: F9 theme adapter, the Kowloon split, F14 theme layout

This phase is mostly moves, once the shared homes exist.

- **A `ThemeAdapter` trait selected in `worldspec::shipped`** owns:
  - item generators and LOD groups;
  - library assets, and the stock, prop and facade images;
  - lot frontages.

  Generic authoring, the crate root and the CLI see only the trait.
- **Move Kowloon's generic code into shared modules:**
  - geometry goes to `geometry::mesh`;
  - the finishes go to `materialspec/finishes`;
  - `graphics_detail`, variants, kit seed streams and the `Arguments` parser
    go to `itemspec/native`;
  - the raster and atlas authoring code goes to shared authoring.

  The phase 1 Kowloon mesh wrappers (`lathe`, `check`, `tube_light`, `cuboid`,
  `beveled_bar`, `conform`, catenary, the `kowloon/mesh.rs` Deref) collapse
  into the theme's kit here.
- **Split by family:** `items.rs` (3.5k lines) and `items/street.rs` (2.8k
  lines). About 60 `pub mod` become private.
- **New themes:**
  - **Stoa:** the tram and Stoa content leave `kowloon/authoring/tram` for
    `themes/stoa/`.
  - **`sci_fi_industrial`** becomes a registered theme. Its GLBs become items
    and its Blender scripts go to the archive.
- **Remove the Stoa special cases** from shared runtime code; they become
  record or theme data:
  - the `"Stoa"` name checks;
  - `STOA_ACCENTS`;
  - the shop spot constants;
  - the `extras.klali` fallback;
  - `acceptsDistantHardwareBounce`'s regex;
  - `ultraArcadeLighting`'s hard-coded sun.
- **Fix `city.rs`'s `try_lock().ok()`.** It silently falls back to a fresh
  session.
- **F14 layout:**
  - Kowloon, Stoa and `sci_fi_industrial` take the theme shape: concern
    directories, `assets/`, `authoring/` and `archive/`.
  - The flat `tests/*-browser.mjs` scripts move under `tests/browser/`.
    Coordinate this with whoever owns `tests/suites.mjs`.
  - `tools/kowloon-export` and `tools/world-lighting` shrink or go.
- **The architecture checker** covers all of `worldspec`, `authoring`,
  `validation` and the rest. It forbids theme names outside theme modules.
- **Move standard images that are Kowloon art** (for example
  `market-hero-props*`) into Kowloon's library. This was deferred from
  phase 1.

**Gate:** the architecture check and the LevelSpec consumer. LevelSpec pins
move only after review.

### Phase 8: comments, then tests

- **Comments.** Remove comments that restate the code, and workaround
  comments whose cause is gone. Keep comments about drivers, formats, units,
  external tools and user rules.
- **Tests.**
  - **The 33 `#[ignore]` tests.** The plan lists them. Each becomes a CLI
    report command or a real behaviour test, or is deleted.
  - **Parity tests for mirrored constants** are replaced by generation (F4).
  - **Golden captures, digests and exact-count pins** that the refactor
    touched are removed, not re-pinned. This is a user rule.

**Gate:** full suites (`npm run test:all` once).

### Phase 9: check and repeat

Subagents search for remaining special cases, hidden links, needless links and
surplus. Fix what they find and repeat until they report nothing worth fixing.

### Unscheduled items carried forward

- **`emitsLight: false`** needs a material field and an AML attribute. Today
  every emissive material lights the bake.
- **Light that arrives without a bounce** (sky and lamps) moves into probes
  when the runtime cuts over. This is step 6 of `baked-lighting.md`, which is
  another session's modified file.
- **A GLB's lightmap needs staging** until F7 gives every scene a compiled
  form.
- **The `scene.ts` URL prototypes** (`leafblur`, `grassblur`, `clumpblur`,
  `strokes`) stay as diagnostics. One that is adopted becomes a style field or
  a material choice, never a painterly switch.

## Working rules this session followed

- **Files that belong to other sessions.** Never commit these:
  - modified: `AGENTS.md`, `Cargo.toml`, `README.md`,
    `crates/types/src/limits.rs`, `docs/plans/baked-lighting.md`,
    `package.json`;
  - untracked: `tests/suites.mjs`, `tools/test.mjs`, `docs/TESTING.md`,
    `.tripo/`, the `klali-k09`/`klali-k24` examples, `tools/kowloon-export/.step0/`
    and the other untracked docs.
- **Staging.**
  - Stage explicit paths only. Never use `git add -A`, `git stash` or
    `git checkout -- <file>`.
  - The repo stores bytes exactly (`* -text`). Keep each file's line endings,
    CRLF or LF, when editing. Check `git diff` for whole-file churn before
    staging.
- **Commits.**
  - Commit with `git -c user.name=tfukaza -c user.email=tfukaza@git.com commit`.
  - End the message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  - Put no model ids anywhere in the repo.
- **Builds.**
  - Always `export CARGO_TARGET_DIR="$LOCALAPPDATA/superspec-target"`, even if
    the user env var exists. An older shell may not have it, and builds then
    land in the repo's `target/`.
  - Packet tests need
    `RUST_CLI="$LOCALAPPDATA/superspec-target/release/superspec.exe"`.
- **Tests.**
  - Never run whole suites while iterating.
  - Use `npm run test:smoke`, `npm run test:full -- <feature>` (e.g.
    `lighting`) or `cargo test -p <pkg> --test <target>`.
  - `npm run check:architecture` checks the crate boundaries.
- **Cleanup.**
  - Stop servers and browsers you start.
  - Run `node tools/disk-usage.mjs --processes` and the `--prune` options it
    documents before long builds.
