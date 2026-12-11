# Static world renderer: GPU-resident world, GPU visibility, record-once submission

Status: proposal, 2026-12-07. It changes the order of [GPU-driven drawing](gpu-driven-instancing.md): GPU
visibility becomes the enabler, not the last stage. It builds on that plan's object table and pools, and on the
retained pass and bundle experiments recorded there.

## Where a Stoa Medium frame goes today

CPU profile of a measured lap, 5060 Ti, retained pass with bundles. The frame is main-thread bound. Shares are
of main-thread time:

| Work | Share | Scales with |
|---|---:|---|
| Submitting the primary pass (Three's per-object path, retained replay, bundle recording) | 54% | visible draws |
| Visibility and detail (`CityVisibility` frame, CPU occlusion raster `coverFace`/`coverPolygon`, placement measures) | 20% | objects in the map |
| Scene matrix update (`updateMatrixWorld`) | 7.5% | all objects, every frame |
| Three's scene walk and render list (`_projectObject`) | 5% | all objects |
| Transparent list | 5.5% | blended draws |
| WebGPU calls themselves (`setVertexBuffer` 5.2%, `setBindGroup` 2%, `writeBuffer` 1.7%, `setIndexBuffer` 1.1%) | ~10% | draws × state changes |

Almost every row is per-object JavaScript run every frame, for a world that does not move. Earlier rounds made
each row cheaper: the retained pass, bundles, joined draws, interleaving. Each gained 10–40%. None changes
how the cost scales.

## What the bundle experiment proved

Bundles replay a recorded draw list with one call, but a bundle has to be recorded again when its contents change.
On the CPU, culling and detail switching change the contents every frame in motion: 800–900 draws were recorded
again each frame, at about the cost of drawing them directly. Keeping culled draws in the bundle drew them for
nothing. **As long as the CPU decides visibility, the draw list cannot be recorded once.** If visibility is decided
on the GPU and written into indirect arguments, the recorded commands never change. Only buffer contents do.

## The cost is Three's per-object path, not WebGPU

A raw-WebGPU micro-benchmark (`generated/draw-groups-check/indirect-bench`, 5060 Ti, 1080p, 200 triangles and
4 float attributes per object, a different visible set every frame) compares three ways to submit:

- **direct:** the CPU encodes every visible draw (pipeline when the kind changes, a bind group per object, vertex and
  index buffers, `drawIndexed`).
  Three's path on Stoa, by comparison, spends about 16 ms per frame submitting about 1,000 draws, even with the
  retained pass replaying most of them.
- **bundle:** one bundle recorded once, a `drawIndexedIndirect` per object, objects in id order.
- **by kind:** the same bundle with objects sorted by kind.

| Objects, visible, kinds | direct CPU / frame | bundle by kind CPU / frame | bundle, id order, frame |
|---|---|---|---|
| 6,000, 900, 300 | 0.55 / 2.19 ms | 0.25 / 1.99 ms | 5.11 ms |
| 6,000, 900, 30 | 0.54 / 2.07 ms | 0.25 / 1.87 ms | 5.28 ms |
| 20,000, 2,000, 300 | 1.45 / 3.92 ms | 0.56 / 3.64 ms | 16.2 ms |

The CPU column is time to encode and submit. The frame column is throughput, which includes the browser's GPU
process. Bundle CPU still includes a JavaScript loop that writes every object's arguments, which a culling compute
pass would remove.

- Encoding 900 draws directly costs 0.55 ms of JavaScript. The same number of draws through Three's path costs
  about 16 ms on Stoa. **Submitting through our own pass is about 30× cheaper per draw before any GPU-driven
  technique.**
- A bundle recorded once is as fast as direct encoding, provided its draws are sorted by kind. Switching pipeline
  on every draw makes it 2.5–4× slower, so the static bundle must be grouped by kind.
- An indirect draw whose instance count is zero still costs in the GPU process. A record-once bundle pays for all
  objects, not just the visible ones (at 20,000 objects the cost is mostly there). So GPU culling should cull
  clusters into compacted per-kind lists, not zero out one argument per object.

## What engines and browser guidance do

- Unreal (GPU Scene, cached mesh draw commands), Unity (GPU Resident Drawer), Bevy 0.16 and Frostbite's GPU-driven
  pipeline keep static objects in GPU tables. A compute pass decides visibility and detail, and draws are
  submitted from cached commands with indirect arguments. An unchanged object costs nothing on the CPU.
- Chrome's guidance for large WebGPU scenes is the same: a render bundle recorded once, a compute pass that culls
  and writes `drawIndexedIndirect` arguments, and per-object data in storage buffers. Per-frame JavaScript then does
  not grow with draw count.
- Babylon.js ships this as "snapshot rendering, fast mode": bundles recorded once, only the scene uniform buffer
  updated. It is their largest WebGPU speedup. Its known failures are the same ones we must design for: visibility
  or instance changes the bundle cannot see.
- Two-phase hierarchical depth occlusion (draw what was visible last frame, build a depth pyramid, test the rest)
  is the standard GPU replacement for CPU occlusion rasters.

Browser limits, checked 2026-12-07:

- Multi-draw indirect is Chromium-only behind a flag.
- Bindless textures are not shipped.
- `indirect-first-instance` is optional, and Safari's status is unconfirmed.

So the design must work with one indirect draw per (kind, range). Object identity cannot rely on `firstInstance`
alone.

## Design

### 1. Delivery writes a GPU-ready static world

The draw plan already groups, merges and lays out the static world at bake time. Extend its executor to emit
these, per graphics tier:

- **Pools.** One interleaved vertex buffer per vertex layout and one index buffer, each written as a few large
  glTF buffer views. An object is a range in them. Attributes used by exactly the same primitives are interleaved,
  so shared accessors stay shared. On Stoa Medium this cuts vertex bindings from 50,644 to 22,086 with no duplicated
  bytes. It is also needed for headroom: the widest creased tile meshes bind exactly 8 vertex buffers, WebGPU's
  default limit, so instancing one would not fit. In the static pass, instance data comes from the row, not a buffer.
- **Object table.** One row per static object per detail level: world 3×4 transform, bounds, kind, range, lightmap
  rectangle, detail-chain link and switch size, shadow and layer flags.
- **Kinds.** A kind is one pipeline and one set of bindings: shader shape, vertex layout, texture set or array,
  lightmap page. The material work in progress (shared tiles, about 50 tiling materials) is what brings kinds from
  about 3,500 down to the low hundreds. The two plans multiply: fewer kinds means fewer pipelines, fewer
  bind-group switches, and more objects per indirect draw.
- **Clusters.** Objects grouped spatially for coarse culling, from the planner's existing cells. A cluster is
  only a culling bound. It never stands in for its members: every object keeps its own test and detail level.
  The far stand-ins of `draw-plan.md` ("Far clusters") stay off. On Stoa they were slower on all four flights,
  because covered roots lost occlusion, vegetation and glazing culling, so close-ups drew more. Revisit them only
  when all of these hold:
  - selection runs on the GPU;
  - covered objects keep their own culling;
  - an A/B over every shot shows no close-up getting slower;
  - stage 0 timings show shot 0 limited by GPU time per draw.

### 2. Runtime: the static world leaves Three's scene graph

- Load: create the pools and tables with a few large uploads, then build one pipeline per kind ahead of the first
  frame. The pipelines come from Three's node materials, so the look stays one implementation. The static world
  is not a set of `Object3D`s, so it costs nothing in `updateMatrixWorld`, `_projectObject` or the render list.
- Per frame, one compute pass:
  - frustum and depth-pyramid test per cluster, then per object;
  - detail level by projected size, replacing `CityVisibility`, `declaredLods` and assembly covers for static
    content;
  - writes the visible object ids per kind, compacted, and each kind's indirect arguments: instance count =
    visible objects of that (kind, range).
- Draw: per pass (depth prepass, primary, each shadow cascade), a render bundle recorded once. It holds one
  `drawIndexedIndirect` per (kind, mesh range), with the object id read from the compacted list by `instance_index`.
  It is recorded again only when kinds or pools change (streaming in a page), not when the camera moves.
- Per-frame CPU: camera and frame uniforms, one compute dispatch, `executeBundles` per pass. It is constant, not
  per-object.
- Shadows reuse the tables with depth-only kinds. Opaque casters already share one depth program, so the shadow
  pass needs only one indirect draw per vertex layout and range.

### 3. What stays in Three

Dynamic and skinned objects, host actors, transparent and sorted draws, decals and overlays (drawn after the
static bundle, so the order problem from the bundle experiment is solved by construction), post-processing, and the
WebGL fallback. The WebGL fallback keeps today's path.

### 4. What remains of Three after stage 5, and whether TSL alone is enough

The user has put a fully bespoke renderer on the table, keeping only TSL if Three's behaviour gets in the way
(2026-12-08). The stages already move toward it.

After stage 5 we own:
- the static world's buffers and tables;
- visibility, detail choice and submission;
- shadows and the prepass for static content;
- pipelines per kind.

Three still provides:
1. TSL and its node builder, which turns our material graphs into WGSL and bind-group layouts.
2. Its renderer for dynamic, skinned, transparent and overlay draws, post-processing, and the WebGL fallback.
3. Scene types the editor and tools use (`Object3D`, `BufferGeometry`, loaders).

Item 1 is the hard one to replace: every material effect is written in TSL. Item 2 can be replaced draw class by
draw class with the same pattern as the static pass. Item 3 is authoring-side and costs nothing per frame.

TSL alone is enough to keep if our pass can get, for each kind:
- WGSL;
- the bind-group layout and the uniforms each binding holds;
- an update hook for frame and camera values.

That means calling the node builder without Three's renderer, which r186 does not support as a public API. The
static pass reads it today through `renderer._nodes` and `_pipelines`. Before going further, a spike should build
one lightmapped architecture material's WGSL and layout through `WGSLNodeBuilder` directly, with our own device and
pass, and compare the still.
- **If it works:** we can drop Three's renderer class by class.
- **If it doesn't:** keep Three's renderer as the material compiler only, building one representative draw per kind
  as now, which is already all the static pass uses it for.

Three behaviours that have cost us design compromises so far, which a bespoke path removes:
- a buffer per attribute;
- per-object bind groups and node refresh;
- render-list sorting we don't control;
- frontFace chosen per object from the matrix determinant;
- `matrixWorld` updated through the graph walk;
- shadows re-rendered through the same per-object path.

## Risks and checks

- **Shaders reading per-object values** (audit 2026-12-07). Most patches read only the world matrix and per-material
  slots. These read per object and must move into the row, or else split kinds:
  - linked material receivers: object frame, anchor and bounds (`materialReceiver.ts`). These already differ
    per mesh under one material;
  - the lightmap page, which is part of material identity today (`staticLighting.ts`);
  - wind frames captured once per mesh (`foliageWind.ts`, one material per mesh);
  - the crown-card eye (`foliageCrown.ts`);
  - grass colour blur membership (`grassColorBlur.webgpu.ts`);
  - `receiveShadow` read at compile time (`materialSun.ts`, `authoredShadow.ts`).
  Two patterns break row placement. `modelWorldMatrix · positionGeometry` skips a row placed through `positionLocal`
  (`materialReceiver.ts`, `paintedLawn.ts`). `dress()` captures the first mesh of a binding group
  (`diffuseTransmission.ts`). Foliage and the editable scene stay in Three at first, so the static pass starts with
  the lightmapped architecture kinds.
  Shared tiles change this list (material session, 2026-12-07):
  - Edge gleam is a vertex attribute plus material slots, so it is not per object.
  - Tiled receivers have tile UVs baked in. Only receivers that decline tiling use `materialReceiver`: about 130 of
    47k on Stoa, fewer once the mask atlas lands. Those stay in Three.
  - Tint and phase variants become material slots.
  - That leaves the lightmap page as the value that splits kinds. In the row it becomes a page index into a
    lightmap texture array. Layers need one size and format per array, so the bake should emit pages in a few fixed
    sizes.
- **Overlays and coincident surfaces.** Fixed in content (see `fix-z-fighting` decisions). The static bundle draws
  only order-free opaque kinds.
- **Indirect cost on the GPU.** A microbenchmark here measured GPU-zeroed indirect draws (6,000 issued, 900
  visible) at a quarter of the speed of CPU-named ranges. That was with every draw issued from JavaScript each
  frame. Stage 1 must measure indirect draws inside one recorded bundle, compacted per kind, on the 5060 Ti. It must
  also measure them on the phone target, whose indirect-draw and bundle behaviour in Safari is unverified.
- **GPU time.** Once the CPU is no longer the limit, the GPU may be: overdraw, shadow maps, and post-processing
  (horizon AO and smoothing run on every frame). Measure GPU time with timestamp queries from stage 0.
- **Hitches.** p95 frame time is 2.7× the median on Stoa, mostly first-use pipeline builds and streaming uploads.
  With kinds known at load, every pipeline is built before the first frame.

## Stages

0. **Measure.** GPU timestamp queries per pass in the benchmark, and a frame breakdown tool
   (`breakdown.mjs`-style: self time by file, inclusive by phase) kept with the benchmark.
   Static locals are already frozen (`publishedGeometry.ts`, `cityVisibility.ts`). The 7.5% is the walk over
   every node and the world multiplies that still run, so it goes only when the static world leaves the graph.
1. **Own static pass, CPU-chosen draws.** This is the largest single gain, from the measurement above.
   - Lightmapped opaque architecture kinds leave Three's render list.
   - Each kind's pipeline and bind groups come from Three's node build of one representative, which the retained
     pass already captures. Per-object values come from the row.
   - Our pass encodes the visible draws directly, sorted by kind, inside Three's primary render pass.
   - The visible list still comes from `CityVisibility`, read as typed arrays instead of `visible` flags.
   - Test Scene first, then Stoa. Measure CPU frame time, GPU time and draw counts against the retained pass.
   Stills must match.
   - **First increment (2026-12-07).** The retained pass encodes its captured draws itself, sorted by pipeline,
     then placement, deduping state (`retainedDraws.ts`, `encode`). Geometry is placed into shared per-layout
     vertex and index chunks (`vertexPools.ts`, `pools`; about 200 MB on Stoa), so draws on one chunk share their
     buffer bindings.
   - Stoa Medium on the 5060 Ti, flown round-robin:
     - FPS: retained about 33–38, encode 34–44, encode with pools 38–43;
     - CPU p95: 66 → 53 ms;
     - shot 0: 13.7 → 17.8 FPS (4,298 draws, still CPU-bound at 54 of 55 ms).
   - Stills differ only where content Z-fights.
   - Where the CPU frame still goes with pools (profile, about 22 ms per frame):

     | Work | ms per frame |
     |---|---|
     | Static pass | 11 |
     | of which Three's path for draws that change (about 120) | 4 |
     | of which shared camera/frame bind-group writes (about 220 groups) | 2 |
     | of which our own loop over 1,090 entries | 2 |
     | of which encoding | 1.4 |
     | Per-object detail choice (`declaredLods`) | 2.9 |
     | Visibility | 1.3 |
     | Texture residency | 1.2 |
     | `updateMatrixWorld` | 2 |
     | Render-list projection | 1.4 |
     | Shadows | 1.3 |

   - **Gather (2026-12-08).** A compute pass copies the visible pooled draws of one pipeline, material, chunk and
     placement into one index range, so each run draws with one call (`indexGather.ts`, `gather`). On Stoa, 5,593 of
     5,609 drawn nodes share one placement. Stills match pools (mean difference ≤ 0.05).
     - Per frame: 541 of 1,198 draws gathered into 208 calls.
     - Shot 0: 4,298 → 2,727 draws, but 16.2 FPS against 17.8, about the same.
     - Stoa-tiles points the same way: it has 2,571 draws at shot 0 against 4,298 for stoa-packed, with the same frame time.
     - Draw count no longer limits shot 0. The CPU work around each object does.
   - Shot 0 alone (profile window over its first 3 s, about 56 ms per frame):

     | Work | ms per frame |
     |---|---|
     | Static pass | 31 |
     | of which Three's shared-group refresh (one per shader build in view) | 7 |
     | of which our per-entry loop | 6 |
     | of which encoding | 6 |
     | Detail, visibility and residency upkeep | 11.5 |
     | Graph walk and projection | 7 |
     | Transparents | 3.7 |
     | Shadows | 2 |

     The material session's census at shot 0 found that 3,200 of the 3,700 drawables in view are owned by detail
     levels.
   - GPU pass timestamps with gather on, 36 samples along the route: 5–8 ms in every shot, 5.6 ms at shot 0.
     The GPU is idle most of shot 0's 56 ms frame. 60 FPS there is a CPU problem only.
   - Conclusion: tuning the refresh saves at most a few ms. About 18 of the 22 ms are per-object CPU work that
     only goes away when the static world leaves the scene graph and the GPU chooses visibility and detail
     (stage 2). Stage 2 is next.
2. **GPU visibility and record-once bundles.**
   Per-frame CPU systems that touch static objects today (map of 2026-12-08):
   - **`DeclaredLods.frame`.** It restores and reapplies every chain each frame: `visible` toggles, re-attaching
     alternates, world-matrix updates. It has no cache for an unchanged camera. At shot 0 that is about 3,200
     owned drawables.
   - **`CityVisibility.frame`.** It recomputes only when the view changes, then rasterises occluders on the CPU
     and tests each mesh. It already leaves out objects owned by detail levels.
   - **`CityTextureResidency.frame`.** For each material surface it measures boxes for frustum and texel demand.
   - **Three.** The graph walk, projection, render list and per-object render objects.
   - **Shadows.** Casters are captured at canonical level 0 into the city shadow cache and replayed between
     captures.

   The stage replaces these for static content with one table and one compute pass:
   - **Table, built at load.** Every fixed, plain, opaque mesh, and every level of every declared chain (sources and
     alternates), plus assembly covers. Each row holds: pool range, kind, world box, chain, level, coverage
     thresholds and the previous level (for hysteresis). Kinds as in stage 1, one representative render object
     each.
   - **Compute pass.** It tests the frustum, then picks a level by projected coverage, mirroring
     `lodSelection.projectedCoverage` with the same thresholds and gap. It appends visible rows to per-kind regions
     with atomics and gathers their indices as `indexGather` does, then writes each kind's indirect arguments.
   - **Draw.** One `drawIndexedIndirect` per kind, recorded once into a bundle and recorded again only when kinds
     change.
   - **The originals.** They leave the scene for the main view and stay owned for picking and shadows. Shadow
     captures attach them for the capture only. `DeclaredLods`, `CityVisibility` and residency skip rows the table
     owns.
   - **Residency.** The compute pass writes the largest texel demand per material, read back one frame late.
   - **Occlusion.** None in the first cut: frustum and level only. GPU time is 5–8 ms, so close-ups can afford
     what software occlusion removed. Add two-phase depth-pyramid occlusion next, and check close-up shots in the
     per-shot A/B before switching it on.

   **First cut, measured on 2026-12-08** (stoa-packed Medium, 5060 Ti, WebGPU, opt-in retained option `table`):
   - Built from `DeclaredLods.chains()`: 571 chains, 3,584 rows, 1,281 groups (one material, layout and placement
     each), 1,649 kinds (group by pool chunk).
   - Selection on the GPU matches `selectRepresentationLod` with 0 level mismatches over 19,200 chain poses
     (`tests/browser/static-table-browser.mjs`).
   - 468 chains whose every level the table draws leave Three's view (`DeclaredLods.setExternal`). Their sources
     are hidden for the view and shown again by `restore()` for shadow capture and picking.
   - Kinds are drawn every frame regardless of what is in view, so the first run was slower: 30.5 FPS against
     34.7 for gather. Each group and each kind now keeps its rows' bounds. Groups wholly outside the frustum are
     neither refreshed nor drawn, and that run reached **46.6 FPS**. Stills match gather (mean difference ≤ 0.24
     per view).
   - Per shot, against gather: every shot is faster. Shot 2 goes from 81 to 110 FPS, shot 7 from 44 to 65, and
     shots 3–8 gain 6–21 FPS. Shots 0 and 1 go from 16 to 20 FPS at about 3,900 draws. At shot 0, 1,587 of those are table kinds (one per visible material). The other 3,458 list entries are
     content the table does not take yet: 930 instanced meshes, 363 under material levels and 37 chains under
     assembly covers, plus meshes outside any chain.
   - **Plain static meshes as rows.** `CityVisibility.plainMeshes()` names the meshes view culling only tests: no
     distance levels, no detail omission, no block group, no cover, no combined draw. They become first-level rows,
     and `CityVisibility.setExternal` hides them from each perspective view without testing them. They stay
     occluders and casters. With them the table holds 5,948 rows and 2,832 handed-over sources. At shot 0 Three's
     list falls from 3,459 to 1,286 entries, but the table's indirect draws rise from 1,587 to 2,584, one per
     visible material. Overall still 46.6 FPS; shot 0 at 21 FPS, stills unchanged.
   - **Shot-0 profile (ms per frame) with the table.**

     | Work | ms |
     |---|---|
     | Static pass | 31.6 |
     | of which shared bind-group writes | 7 |
     | of which encode of about 2,600 draws | 5 |
     | of which the per-entry loop | 6 |
     | beginFrame | 7.4 |
     | Transparents | 3.3 |
     | Scene matrix update | 2.8 |

   - **The shared group writes are per build, not per camera.** About 850 per frame at shot 0. An experiment wrote
     one group per uniform signature and bound it for every encoded draw. No two builds' render-level groups held
     the same nodes (935 distinct signatures for 853 writes), so nothing could be shared, and the option was
     removed. That cost, like the draw count, scales with the number of material builds in view.
   - Next: group kinds by a material-table key once one exists. The material session measured 154 classes against
     639 materials when values and textures are both freed; at shot 0 that divides both the indirect draws and
     the shared writes. Then instanced meshes as rows (597 entries at shot 0) and a record-once bundle for the
     table's draws.

   - **With material tables and material levels (2026-12-08, stoa-tiles Medium).**
     - Material levels became rows. A mesh with one material slot and opaque levels gets one row per material level.
       Each row also names a second chain, chosen at the material height, and draws only when both chains show it.
     - Paged meshes stay Three's. Geometry pages swap such a mesh's geometry with the camera and for shadows.
     - Three draws the main view with a variant of some materials, swapped in after projection. The table learns
       which variant each collected material is drawn with, then collects the world once more with that variant.
       A mesh whose drawn variant changes again stays Three's. Before this, the table was dropped and rebuilt
       every frame.
     - A record-once bundle of the table's draws was tried and removed. It was recorded again about one frame in
       three, and was slower than encoding.
     - Result: **72.2 FPS** over the route (p95 30 ms), against 68.5 for the plain path with material tables and
       shared instancing.
     - Shots 0 and 1 hold at about 31 FPS on about 1,350 draws, still CPU-bound.
       Three's main-view list at shot 0:
       - 685 instanced parts. The delivery instanced every prototype with two or more placements, whatever its size.
         The planner is changing so that small sets merge like any other draw.
       - 336 geometry-paged meshes.
       - 173 meshes in chains that hold an instanced part.
       - 119 meshes under assembly covers.
     - The table's 245 groups replace 733 meshes with about 236 indirect draws.
   - **The limit of placement-keyed groups.** A group's rows share one world placement, because the model matrix
     comes from the proxy's bind group. Merged draw-plan groups sit at one placement and collapse. Placed meshes
     such as paged tiles stay one draw each. `joinedDraws.ts` already shows the way out:
     - each copied vertex carries its row;
     - a storage table of row matrices places it in `setupPosition`;
     - `positionGeometry` keeps object-space effects such as wear unchanged.
     For the table this means copying placed geometry per placement into the pool with a row stream, at the cost
     of that copy.
   - **On by default (2026-12-08).** Published worlds with fixed map transforms replay settled draws through
     encoding, vertex pools, GPU index gather and the static table unless `retainedDraws: false` is passed for
     diagnosis. Fixes made with the switch:
     - A mesh the table draws is checked for a changed placement each frame. One that moved leaves the table,
       counts as `tableDropPlacement` and is drawn by Three at its new place (census reason `unstable`).
     - Vertex pools grow per layout from 1/16 of the chunk limit, doubling, and place first-fit across chunks.
       The byte cap counts allocated chunk bytes, and `poolUsed`/`poolRefused` report the fill.
   - Still open:
     - Chunks keep their tail once the world settles (456 MB allocated against 210 MB used on Stoa before the
       doubling change); shrink the last chunk of each layout to fit.
     - Pooled meshes keep their source buffers as well as the pool copy.
     - Lightmap page arrays stop at the device's texture-array layer limit; check it at load.
     - Rows share one placement per group (above).
     - Any change to an owned mesh rebuilds the whole table rather than its group.
     - Fallbacks to Three's path are counted but not reported in benchmark results.
     - Planner constants (chunk limit, cluster sizes) are not measured per device.
   - **Level warm-up and High (2026-12-08).**
     - Medium's three frames over 33 ms (38–52 ms) were first draws of levels the warm-up lap never selected:
       - foliage lod1 and lod2 built 2 and 3 shaders (23 and 34 ms);
       - one mesh switching to three material levels spent 13 ms of CPU in a 43 ms frame, which looks like
         pipeline creation in the GPU process.
     - `DeclaredLods.levelDraws()` lists every node level, assembly replacement and material level. The WebGPU
       world draws one empty proxy per program and pipeline in the first frames, as the material-table warm-up
       already did. High's measured lap then built no shaders.
     - High (stoa-tiles, 5060 Ti) ran at 54.7 and 63.7 FPS, with shots 0 and 1 at 33–36 FPS. GPU time was 5–6 ms.
       Its static table held 3,424 kinds and drew 3,331 indirect draws at shot 0, against 265 kinds on Medium,
       because publication turned material tables on for Medium only. Publication now builds tables on every tier
       ([the draw plan](draw-plan.md#material-tables-design-2026-12-08)).
     - With tables, High ran at 97–103 FPS, with shot 0 at 59–72 FPS.
     - Pools that start small and double into new chunks split a group's rows across chunks. Each piece became its
       own kind: 356 kinds against 265 over the same rows on Medium. A layout's last chunk now grows in place
       instead: new buffers, a GPU copy, the old buffers freed once the recording frame is submitted. The table
       rebuilds when `VertexPools.generation` changes. Kinds went back to 262.
     - Old and new code flown alternately on one build were within lap noise (110–115 against 107–111 FPS).
       The new code had no frame over 29 ms, while the old one had 56–62 ms frames.
     - A replayed draw kept its build's shared camera group current by having Three update every node the build
       updates, per-object nodes among them: about 5 ms of shot 0. Only the frame and render nodes are updated
       now, as each replayed draw keeps its own object group. Medium went to 118–124 FPS with shot 0 at 76–78 FPS;
       High to 112 FPS with shot 0 at 77. No frame went over 33 ms.
     - On build 7b4c0d37, shot 0 spends 12 ms of CPU a frame: 5.9 ms submitting replayed draws, 1.9 ms selecting
       detail levels. About 2 ms of the submit refreshes 128–153 shared `render` groups. Each holds the same
       37 camera and lighting values plus about six of its own: shadow bias, map size and filter radius (1, 512²
       and 2048²), made anew per build. No two builds share a group, so the camera matrices are written into
       every one each frame. Comparing each value once a frame and writing only what changed saved about 0.2 ms,
       within lap noise, and was not kept. Collapsing the groups needs those shadow values made once per light.
       Neither `shadow.filterNode` nor patching `ShadowNode`'s filter choice reached them on Stoa, so where the
       per-build nodes are made is still open. Selection now forms the camera's view-projection once per camera
       state rather than once per component.

   Later refinements on the same compute pass:
2. (cont.) A compute pass tests clusters and objects:
   - frustum first, then two-phase depth-pyramid occlusion and detail selection;
   - it writes compacted per-kind lists and indirect arguments, and the kind-sorted bundle is recorded once.
   This retires the CPU occlusion raster (the 20% visibility row) for static content. Check it against
   `CityVisibility` for visible-set equality on the benchmark routes; that is sampled agreement, not proof.
3. **Delivery pools and tables.** Move pool building from load time into the draw-plan executor (native and Wasm
   share the planner), with interleaved layouts.
4. **Shadows and prepass** through the same tables and bundles.
5. **Kinds collapse** with the shared-tile materials and texture arrays (the material session's work), then retire
   the retained pass, joined draws and per-object render objects for static content.

Each stage keeps stills equal to the control within the existing visual tolerance and is measured with the
lighting benchmark set (four rooms, courtyard, Stoa) on WebGPU first.

## Sources

- [Chrome: rendering scenes with thousands of different objects](https://developer.chrome.com/docs/modern-web-guidance/guides/performance/large-scene-rendering)
- [Babylon.js WebGPU snapshot rendering](https://documentation-8jdwu8ka4-babylonjs.vercel.app/advanced_topics/webGPU/webGPUSnapshotRendering)
- [three.js: WebGPURenderer per-draw CPU cost on many-mesh scenes](https://discourse.threejs.org/t/webgpurenderer-2x-slower-cpu-and-5-10x-slower-first-frame-than-webglrenderer-on-many-mesh-scenes-r183-same-on-both-backends/91904)
- [gpuweb: multi-draw indirect feature](https://github.com/gpuweb/gpuweb/issues/5175)
- [WebKit: indirect-first-instance](https://bugs.webkit.org/show_bug.cgi?id=251665)
- [PlayCanvas indirect drawing](https://developer.playcanvas.com/user-manual/graphics/advanced-rendering/indirect-drawing/)
