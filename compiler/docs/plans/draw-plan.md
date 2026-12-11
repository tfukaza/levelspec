# Draw plan: one grouping contract from generators to the GPU

The Klali trailer pack reached the renderer as 69,227 mesh nodes with 67,506
unique geometries averaging 34 triangles, 30,825 materials and almost no
instancing. An offline proof that merged the same scene by texture array,
sidedness and 32 m cell raised an unlit replay from single digits to about
200 FPS (`generated/klali-trailer-60/static-batch-proof`). Nothing in the
pipeline would have reported the problem or applied that grouping on its own.
This plan makes grouping a compiler-owned stage that every spec passes through.

## The contract

Architecture, ItemSpec, BuildingSpec and TreeSpec all lower into one
`superspec_model::Scene`. `superspec_model::draw_plan::plan` classifies that
scene once and returns a `superspec_types::draw::DrawPlan`:

- **Groups.** Each visible mesh placement and instance batch belongs to exactly
  one `DrawGroup`. A group is one object for culling, detail selection and
  sorting. Its strategy is `merged`, `instanced`, `batch` or `single`.
- **Submissions.** A group costs one submission per baked-light page its
  members' triangles lie on (`submissions`). Source and planned draw totals
  count submissions, which is what an export delivers as primitives.
- **Compatibility.** Static draws merge when they share pass, sidedness,
  material, vertex layout, baked lighting, detail rule and level, graphics
  tier, authored group and culling cell (16 m by default). Placements whose
  geometry levels switch at the same distances and coverages share a detail
  rule, so one level of several neighbours is one draw that switches for all
  of them. An assembly level joins only its own assembly. Blended draws join
  only draws of their own top-level item, or of their named group, which then
  sorts as one object. Members of a named group are clustered into boxes of up
  to 64 m in place of the grid.
  Repeated local prototypes without per-placement lightmap data instance
  scene-wide. Instance batches of one mesh artifact, material, collision,
  foliage settings, attribute layout and graphics tier are one `batch` group
  whichever objects place them: an object emits its own batch for each part
  it places, often with one instance. A level of a detail chain joins the same
  level of chains that switch by its rule in its culling cell, and the joined
  batch switches for all of them. A batch under an assembly cover keeps its own
  group. The executor concatenates the members' instance attributes into one
  node and keeps a batch with a transform of its own apart.
- **Blockers.** A draw that stays alone records why: `authored`, `dynamic`,
  `blend`, `decal`, `unique-material` or `alone`. `unique-material` means the
  draw matches its neighbours in everything except material identity.
- **Material classes.** A class is a material's structure with texture
  identities removed. The summary reports `materialClassDraws`: the submissions
  that would remain if materials of one class shared a texture array or atlas.
  The gap between `plannedDraws` and `materialClassDraws` is the work owed by
  the material bake.
- **Owners.** The summary lists the top-level owners with the most source
  draws, their planned draws and material counts.

The plan never edits geometry. Executors consume it.

## Authoring

Grouping is automatic. Authors and generators state exceptions on any AML node,
and children inherit them:

| Attribute | Meaning |
| --- | --- |
| `batch="auto"` | Default. Merge static compatible draws; instance repeated prototypes. |
| `batch="merge"` | Merge into cell geometry even where instancing is available. |
| `batch="instance"` | Keep the shared prototype; never bake it into a merge. |
| `batch="separate"` | One submission per draw, for parts a game moves, hides or picks alone. |
| `batch-group="name"` | Members merge only with others of the same name, and are one object for culling, detail and sorting. |

An ItemSpec states the same for every placement of itself with a top-level
`"batchGroup": "name"`. It travels on the item's geometry detail group
(`GeometryLodGroup.batchGroup`), so the item must declare `lods` and one
that does not is rejected with `ITEM_BATCH_GROUP`. A `batch-group` on the
placement or an ancestor in AML comes first.

A named group is a statement that its members belong together, and the
planner uses it three ways:

- Members merge across the ordinary 16 m cells while they fit one box of 64 m
  (`Options::group_cell_meters`). The boxes follow the members, so a group
  that straddles a grid line is not cut there.
- Placements whose detail levels switch by one rule share each level, as
  unnamed neighbours do, over that wider box.
- Blended members sort as one object with the group, not per placement.

Give placements different names to keep them apart, for example one name per
facade so each wall of windows switches on its own.

`dynamic="true"` already implies separate submissions. BuildingSpec generators
write the same attributes on the nodes they emit, and a `<building>` placement
passes them to its generated group.

## What a new spec, item or material has to do

Nothing, in the ordinary case. The plan, the material sheets and the executor
read only the portable scene: placements, materials, detail groups, baked
light pages and the AML attributes above. None of them names a scene, an
item or a theme, and none may. A reduction that needs to recognise one asset
is a missing general rule, so fix the rule.

| Adding | Grouped because | The author may add |
| --- | --- | --- |
| An ItemSpec | Its meshes are static placements with slot materials. Neighbours of one material merge; baked receivers of one material class share a sheet. | `batchGroup` when placements belong together; `lods` so levels can be shared. |
| A BuildingSpec theme or generator | It emits AML nodes and item placements like any author. | `batch` and `batch-group` on the nodes it emits. |
| A TreeSpec species | Its leaves and bark are instance batches. Batches of one mesh from several trees share a submission unless they are detail levels. | Nothing. |
| A MaterialSpec material | Its class is its structure without texture identities, so two uses with different maps can share a sheet. | Keep per-use differences in maps or arguments, not in the program, so uses stay one class. |

What keeps a draw apart is reported, not hidden: the plan's blockers, the
owner table and `materialClassDraws` say where a new asset costs
submissions. Check a new asset with `node tools/delivery/draw-plan.mjs` on a
scene that places it several times.

Measurements go through this pipeline and Super Render. A viewer or pack
prepared for one scene (such as
`generated/klali-trailer-60/static-batch-proof`) can show what is possible,
and what it shows is then built here as a general rule. It is not a
delivery path and its numbers are not the product's.

## Delivery and the gate

Visual glTF exports carry the plan at `extras.superspecDrawPlan`.
`tools/delivery/draw-plan.mjs` prints it and measures it against a budget:

```
node tools/delivery/draw-plan.mjs scene.glb --max-planned-draws 2500 --max-owner-draws 60 --min-triangles-per-draw 400
```

It exits 1 over budget and 2 when a scene carries no plan.
`superspec_model::draw_plan::check_budget` returns the same findings as
`DRAW_BUDGET` diagnostics. Budgets are project values and belong in delivery
profiles.

## Status

Done:

- Portable records (`crates/types/src/draw.rs`) and the planner
  (`crates/model/src/draw_plan.rs`), shared by native and Wasm.
- AML `batch` and `batch-group`, with inheritance, schema and source-linked
  rejection of unknown values.
- The plan in visual glTF exports, and the delivery budget tool.
- Tests: `superspec-model --test draw_plan`, `superspec-export --test draw_plan`,
  `tools/delivery/draw-plan.test.mjs` and `tools/delivery/draw-plan-merge.test.mjs`.

- A plan-driven executor, `tools/delivery/draw-plan-merge.mjs`. It turns each
  `merged` group into one node and primitive with member transforms baked in,
  and each `instanced` group into one `EXT_mesh_gpu_instancing` node per shared
  mesh with `batchPlacementOwners`. A group that spans owners records
  per-source triangle ranges (`worldSpecStaticBatch`). Assembly coverage moves
  to the new node. A member on several baked-light pages joins the group's
  draw of each page and brings only the vertices that page uses. Members
  under different `MSFT_lod` chains that stand in one frame and carry the same
  switching record hang from a new chain that switches for all of them; a
  chain left with nothing to draw is removed. Members the
  delivered bytes cannot join (animated, differing extras, mirrored or sheared
  placements) stay as they were and are counted by reason.
- Publication runs the executor on every graphics tier.
  `tools/lighting/publish.mjs` calls `publishDrawGroups`
  (`tools/world-delivery/draw-groups.mjs`) on each tier's entry before its
  geometry is paged, Ultra included. It stores the new geometry under
  `draw-groups/`, removes the bytes it replaced and keeps every buffer view
  index. A tier staged by `stageMobileCity` executes the plan inside staging,
  after the tier's own batching, so the result is compacted and compressed with
  the rest. There, an entity whose profile sets `batchStatic: false` stays
  apart. Entities that share a delivery profile join one another. An entity the
  tier still thins by itself (`triangleFraction` with `simplifyErrorMeters`)
  joins only its own draws, so the later stage finds it by its identity.
- The tier's own batching runs first and may gather planned meshes into a draw
  of its own (a flat finish does this per entity). It reports each such draw
  with the planned meshes it holds, and the executor lets that draw stand in
  for them: it joins the first group that reaches it. Entities with the same
  flat finish share one flat material, so their gathered draws are compatible.
- A published entry keeps the plan's summary and drops its member lists.
  `scenes[].extras.worldSpecDrawGroups` records what was executed and why the
  remaining members stayed apart. Each tier's publication report carries the
  same under `drawGroups`.

- Material sheets (`crates/model/src/material_sheets.rs`,
  `Scene::share_material_sheets`). `bake` runs it before the audit. Baked
  receiver materials of one class are packed into shared sheets of up to 2048
  texels, their coordinates move into their rectangle, and one material per
  sheet replaces them. Receivers are placed owner by owner so neighbours land
  on one sheet. A receiver joins only when its coordinates stay inside its
  image, its maps are PNGs of one size and it has no program of its own.
  Channels that only live arguments read are stored again in the sheet's
  common range; receivers share a sheet only while that range is at most four
  times their own, so a value moves by at most two of its original steps. A
  sheet has one mip chain in place of per-receiver distance maps.
  `--no-material-sheets` turns the pass off. Tests:
  `superspec-model --test material_sheets`.

The planner and gate run on every visual export, the sheets on every bake and
the executor on every published tier.

## First measurement

The Industrial Courtyard painterly demo
(`demos/industrial-courtyard/projects/painterly/sources/authored/scene.aml`,
debug CLI, `glb --textures png`, 2026-12-06):

| | Count |
| --- | ---: |
| Source draws | 6,563 |
| Planned draws | 4,070 |
| Planned draws if a material class shared its maps | 1,875 |
| Triangles | 838,754 |
| Materials, material classes | 2,071, 748 |
| Singles blocked only by material identity | 3,263 |
| Singles blocked by blending | 160 |

Each of the eight large window runs is 462 draws across 235 to 260 materials
for 6,136 triangles. Executing the plan merged 3,030 source draws into 581 and
left triangle count, surface area, bounds, centroid and per-material triangle
totals unchanged; draws reachable from the scene fell from 5,742 to 3,445. The
file grew from 176.1 to 180.8 MB because merged streams no longer share
byte-identical accessors.

## Publication check

The same scene baked with the release CLI (`bake --resolution 512 --probes 4
--reflections 64`, 2026-12-06) and passed through `publishDrawGroups`:

| | Before | After |
| --- | ---: | ---: |
| Draws reachable from the scene | 6,667 | 4,542 |
| Planned merged members executed | | 2,783 into 506 |
| Pack size | 201 MB | 204 MB (+2.9 MB) |
| Stage time | | 0.5 s |

162 planned members stayed apart because the bake split them across lightmap
pages, and 60 planned instances because the bake wrote them in world space
with no shared mesh. WebGL captures at 1280 wide through
`tools/capture-still.mjs`: `plug-bay-detail` is pixel-identical before and
after. `courtyard-overview` differs in 1,229 pixels inside one region, and two
captures of the unmerged scene differ in 1,382 pixels in the same region, so
the difference is capture noise. The render smoke scene merges 3 draws into 1
and is pixel-identical.

## Material sheet check

The same scene at the demo's standard page size (`bake --probes 4
--reflections 64`, release CLI, 2026-12-06), then `publishDrawGroups`:

| | Without sheets | With sheets |
| --- | ---: | ---: |
| Materials | 2,071 | 95 in 60 sheets |
| Draws as baked | 6,902 | 6,902 |
| Planned draws | | 727 |
| Draws reachable after publication | | 771 |
| Stage time | | 0.9 s |

Each large window run falls from 490 draws to between 17 and 36. The
remaining draws are 476 merged groups, 259 singles (151 with a material no
neighbour shares, mostly tiling surfaces that cannot enter a sheet) and 36
primitives of members left alone on a page.

WebGL captures at 1280 wide against the bake without sheets:
`courtyard-overview` has 0.07% of pixels more than 8 codes away and
`plug-bay-detail` 0.21%, with a mean difference of 1.5 to 1.7 codes from the
coarser live channels. Limits tried on this scene:

| Shared range over own range, sheet edge | Draws | Pixels over 8 codes |
| --- | ---: | ---: |
| 1.25, 1024 | 1,040 | 0.05%, 0.08% |
| 4, 2048 (default) | 771 | 0.07%, 0.21% |
| unlimited, 2048 | 660 | 11.2%, 9.0% |

A forced 512 texel page size multiplies submissions: the same scene baked
with `--resolution 512` delivers 7,488 draws and publishes 1,723, because a
window run then touches about ten pages.

## Shared detail switching check

Each window, socket and plug placement has its own two-level chain, so one
material of eight neighbouring windows was sixteen draws. With placements of
one switching rule sharing each level (same bake, 2026-12-06):

| | Per-placement chains | Shared chains |
| --- | ---: | ---: |
| Planned draws | 727 | 433 |
| Draws in the published entry, all levels | 771 | 477 |
| Draws with every chain at its nearest level | 501 | 294 |
| Draws with every chain at its farthest level | 287 | 222 |
| Singles with a material no neighbour shares | 151 | 84 |
| Stage time | 0.9 s | 0.9 s |

The bake without sheets or merging draws 6,081 near and 883 far. The captures
differ from that bake as before (0.05% and 0.21% of pixels over 8 codes). A
shared chain is selected by the bounds of all its placements, so up to a
cell's worth of neighbours change level together; the two captures do not
show a transition, and no moving camera has been checked.

## Named group check

The courtyard's window, socket and plug ItemSpecs now state `batchGroup`
(`courtyard-window`, `courtyard-power-socket`, `courtyard-power-plug`). Same
bake, 2026-12-06:

| | Shared chains | With named groups |
| --- | ---: | ---: |
| Planned draws | 433 | 310 |
| Draws in the published entry, all levels | 477 | 354 |
| Draws with every chain at its nearest level | 294 | 217 |
| Draws with every chain at its farthest level | 222 | 184 |
| Planned draws of the fourteen windows together | about 330 | 23 |

The fourteen windows are one object: sixteen near draws, five far and two of
glass. They change level together, chosen from the bounds of all of them, so
from inside the courtyard they stay at the near level (about 80,000
triangles). The captures differ from the plain bake as before (0.05% and 0.21%
of pixels over 8 codes). A first version used a 64 m grid for named groups and
saved little, because the courtyard is centred on the origin and any grid cuts
it in four; the boxes now follow the members.

## Far clusters

**Off by default since 2026-12-07** (`Options::cluster_tiers` is 0). On the
Stoa trailer, Medium, RTX 5060 Ti, the far-cluster build was slower on all four
flights (18.1 and 20.9 FPS against 20.0 and 26.4), even after covers were made
to take over only while they draw less than what view culling leaves of their
sources. Its 40 covers held 5,397 roots, which then lost the culling, vegetation
and glazing paths that skip LOD-owned nodes. Draw count is being taken on at run
time instead ([GPU-driven drawing](gpu-driven-instancing.md)). The planner,
executor and renderer support stay, tested with explicit tiers, until that path
replaces them. What follows describes them when enabled.

Groups are cut at 16 m cells so culling and detail switching stay local. From
far above that cut is all cost: the courtyard on High drew 348 objects for
51,000 triangles, 317 of them 64 triangles or fewer.
`tools/delivery/draw-splits.mjs` counts this for any delivered scene, near
and with every chain at its farthest level, and prints the draw count each
rule alone would leave:

```
node tools/delivery/draw-splits.mjs scene.glb [--json]
```

The plan therefore also names **clusters**. A cluster is a far stand-in for
every group whose centre falls in a wider cell (64 m, then 256 m; cells count
from the corner of the scene so a small site is not cut at the origin). It
holds each member's farthest level and costs one draw per kind of draw,
material and lightmap page. It takes over half a cell edge away, or where its
members' metric detail rules stop switching if that is farther. Up close the
groups draw as before. A wider cluster that holds nothing more than the one
inside it is not planned. Left out: moving draws, draws an authored assembly
already replaces, and large draws with no coarser level. `farDraws` in the
plan summary is the draw count with every chain at its last level and
clusters in place.

The executor builds each stand-in as detached nodes and one cover in
`extras.worldSpecAssemblyLods`, the record authored assemblies already use,
so the renderer needs no new switch. A placement switches whole, so a chain
that also holds a draw the cluster does not name stays out
(`keptClusters` in `worldSpecDrawGroups` counts these by reason), and a
stage passes `finished(node)` to keep out geometry it still reduces. The
renderer keeps a cover's plain sources in view culling while the cover is
inactive, and lets a chain or a cover hold a level that draws nothing, which
merged draws leave behind.

Courtyard, 2026-12-07, RTX 5060 Ti, WebGPU, 1920×1080 uncapped. The overhead
route (`--route overhead`) orbits 70 m above the site:

| Tier | Far draws in the entry | Overhead draw calls | Overhead CPU p95 | Overhead FPS |
| --- | ---: | ---: | ---: | ---: |
| Very Low | 290 → 188 | 294 → 192 | 1.6 → 1.8 ms | 751 → 631 |
| Low | 252 → 146 | 255 → 150 | 1.5 → 1.4 ms | 824 → 869 |
| Medium | 348 → 183 | 347 → 193 | 11.4 → 4.6 ms | 130 → 292 |
| High | 348 → 183 | 335 → 193 | 11.5 → 6.4 ms | 147 → 233 |

Near-view draws in the entry are unchanged (358 on High). The ground route
stays inside the cluster's bounds and is unchanged within noise (High 71 →
74 FPS, GPU-bound). The entries are no larger (2.9 → 2.8 MB on High). The two
lowest tiers were already under 2 ms of CPU overhead, so their frame rates
only show run-to-run noise. What remains far off is one draw per material and
lightmap page; folding those is phase 2 below. The takeover has not been
checked with a moving camera, and a cluster takes its members out of
per-group culling beyond its distance.

## Frame cost in the renderer

Stoa trailer (`stoa-packed`), Medium, WebGPU, 1920×1080 uncapped. On the RTX
5060 Ti the frame is CPU-bound and scales with draws. With GPU timestamps on,
GPU time p50 is 5.9 ms while the frame p50 is 50–63 ms. CPU per frame is about
20–30 ms under 600 draws, 60–70 ms at 1,000–2,000 and over 120 ms above 2,000.
Half resolution and anti-aliasing off change nothing. Shadows off gives
14 → 22 FPS. Turning off the shadow cache gives 6 FPS. Frames over 2,000 draws
come from two route stretches (the opening shot and about 0.6–0.7 of the route),
not from shadow recaptures. `generated/texture-streaming/run.mjs` flies a lap
with `--gpuSamples`, `--diag`, `--aa`, `--trace` and `--cohort`, and `costs.mjs`
splits CPU by draw band. Compare by route position: an uncapped lap samples
cheap segments more often once frames get faster.

What a frame spends in our own code, and what changed (RTX 3080, two to three
laps each, route stills equal within run-to-run noise):

| Change | FPS |
| --- | ---: |
| Before | 18.1–20.6 |
| Cache instanced bounds in LOD and residency measurement; fixed leaves skip the world-matrix walk by default | 22.5–22.9 |
| Same tree, rebuilt as control | 23.0–23.9 |
| No view selection after a shadow pass unless the scene is projected again; cache camera receivers' world boxes | 25.9–26.7 |

Rules that came out of it:

- Three queues the colour draws before its nested light pass, so the city may
  stay canonical after a shadow pass. `ShadowViewSelection` selects the view
  again only when the scene is projected once more in that frame.
- Per-frame measurement keeps world-space boxes while a placement, its geometry
  and its instances are unchanged. Nothing recomputes bounds every frame.
- The render-bundle cohort (`publishedOpaqueCohort=bundle`) gave no gain on
  Stoa (21.0 and 22.7 against 23.9 and 23.0 FPS), because Three still visits
  every cached render object. It stays an opt-in experiment.

What is left, in order of size:

- **Three's per-draw refresh**, about a fifth of main-thread time. Any material
  with a node property, and any shadow receiver, gets a full refresh every draw:
  node, geometry and binding updates. Three's `object.static` shortcut never
  applies. Skipping it for static draws needs every per-frame uniform moved to a
  shared render or frame group first, or animation freezes.
- **Detail selection in `beginFrame`.** `declaredLods.frame` walks ancestors per
  entry for visibility and world matrices.
- **Draw count** in the two heavy stretches, with the draw-count work above.

## Remaining phases

1. **Retire rediscovery.** `tools/delivery/static-draws.mjs` still finds its
   own compatible draws on reduced tiers before the plan runs, because it also
   flattens finishes into vertex colour. Move that into the plan as a material
   class decision and drop the second grouping pass.
2. **Finish sharing materials within a class.** Sheets cover baked receiver
   maps. Still apart: tiling surfaces (a texture array with the layer per
   vertex, as the static batch proof does), classes that differ only by a
   constant (fold into factors or vertex colour), and instance batches.
   Lightmap pages of one class now share a group (see "Lightmap page arrays"
   below); material tables are the next split to remove. Within a sheet class, the live range allowance is
   what multiplies sheets, not their size: the courtyard's largest class keeps
   19 sheets at 2048 texels and 16 at 4096, most holding two receivers, and
   they leave about 90 small draws apart on High. Storing each receiver's
   live channel decoding per vertex, or those channels at 16 bits, would let
   one sheet hold a class without coarsening it.
3. **Default to shared prototypes.** Make `building-shared-item` the default
   for BuildingSpec items and address lightmaps per instance, so instancing is
   not limited to probe lighting. The Modern Industrial theme currently builds
   every item per placement in world space.
4. **Runtime groups.** Load each group as one object. Select detail, cull and
   collect shadow casters per group. Publish region trees and a per-subtree
   static flag in place of browser-side rebuilds and the whole-map animation
   check.
5. **ItemSpec statements everywhere.** `batchGroup` reaches the plan only
   through an item's detail group, so an item without `lods` is refused
   it. Carry item statements per owner, accept `batch` on item parts and
   merge an item's face groups into one primitive per binding.
6. **Budgets in delivery profiles.** Read `drawBudget` per tier in
   `graphics-delivery.mjs` and fail publication over budget.

## Not verified

- Material sheets on reduced tiers and through `publishLighting`. The staged
  tiers build their own atlases from the baked materials and have not been run
  on a sheet bake. KTX2 delivery of sheets is not measured.
- Blended merges were checked on the courtyard's window glass only.
- Shared detail chains while the camera moves, and on project-distance and
  coverage policies other than the courtyard's. Two shared chains that hold
  the near and far draws of the same placements switch by their own bounds,
  so they can change a frame apart.
- Far clusters on a map larger than one wide cell, where nested tiers and
  per-cluster culling matter.

- The Klali trailer map has not been re-exported with a plan, and no frame
  time has been measured on a merged scene.
- WebGPU image comparisons. Benchmarks and captures now default to WebGPU
  through installed Chrome (`launchBrowser({ webgpu: true })`); the earlier
  image comparisons ran on WebGL only.
- A full `publishLighting` run and the reduced tiers on a real map. The GPU
  texture stages need a current `superspec-materials` build. The staged path
  is covered by `tools/world-delivery/draw-groups.test.mjs`.
- Instanced execution on a real scene. The planner predicts instancing from
  local placements, but the bake wrote those members in world space, so none
  shared a mesh. The planner and exporter need one rule (phase 3).
- Lightmap pages are compared as the set of pages a mesh touches. A mesh that
  spans pages still splits at export.
- Group identities are positional (`draw-N`) and change when the scene does.

## Texture residency per-frame cost (2026-12-07)

A CPU profile of Stoa Medium (5060 Ti, retained pass on) put the residency frame step at about 3.3 ms per
frame: placement measurement of camera receivers (world-matrix updates up their parent chains) 1.86 s,
box tests 0.65 s, region walk 0.50 s over about 1,150 frames. Stoa has camera receivers, so the step never
took the early exit for a still camera. `CityTextureResidency.frame` now measures demand at most ten times a
second while the eye stays within 25 cm and the view direction within about 2°; uploads still run every frame,
and a fidelity change measures at once. Not yet measured; `tests/browser/city-texture-residency.test.ts` and
a profiled flight are owed.

## Lightmap page arrays (2026-12-08)

Stoa Medium is CPU-bound: about 5.6 ms of GPU time at shot 0 against a 56 ms frame, and per-object work
grows with the drawables the walk sees. A census at shot 0 (stoa-tiles) found 2,547 LOD-owned meshes,
637 LOD-owned instanced meshes and 293 plain meshes. A runtime merge of the plain meshes per 16 m cell
saved 49 draws: the drawables live in declared LOD chains, so merging belongs in the plan, which
already keeps chains whole.

Counting static primitives over every LOD level of stoa-tiles Medium, by what the merge key keeps apart:

| Merge key | Primitives |
|---|---|
| Today: cell, layout, LOD, material, lightmap page | 3,413 |
| Without the page (page arrays) | 1,710 |
| Without material differences in value only (material tables) | 2,178 |
| Both | 900 |
| Ignoring material entirely | 638 |

The page was the largest single splitter. Pages are now grouped into classes: the smallest square
layer of 256 to 4096 texels that holds the page, the transport format and the planes present (chroma,
sky). `tools/delivery/lightmap-page-classes.mjs` and `adapters/three/src/webgpu/lightmapArrays.ts` share
the layer list. Delivery partitions merges by class instead of page; a merge over several pages writes
`_SUPERSPEC_LIGHT_UV` as float (u, v, page) and `superspecLightmapPages` in the primitive's extras. On
WebGPU each class is one `texture_2d_array` per plane, BC6H blocks copied layer by layer or data
planes placed top-left, plus a table indexed by page id holding the page's share of the layer, its layer
and its GI scale. Program and binding keys name the class, so all receivers of one class share them.
WebGL and consumers that need one integer page (chart instances, receiver batches, opaque sources)
leave paged receivers to probe lighting or their ordinary draw. Joined draws keep the page list in
their key. Bigger layers cost memory: a page is padded up to its layer.

Every step that reads a primitive's page must read the list too. The first republish missed this in
mobile tier pruning (`tools/world-delivery/mobile-resources.mjs`), which dropped pages that only merged
primitives named; their receivers fell back to probe lighting. Page arrays are uploaded while loading:
a class holds up to several hundred MiB, and uploading it in the first frame that draws one of its
receivers cost 1–2 s hitches mid-flight.

Every runtime question "is this receiver baked?" must count paged receivers too. `lightmapPage` has no
single page for a receiver spanning several, and the probe, illustration-shadow and diffuse-transmission
patches used it as that test: merged walls got directional probes on top of their page arrays and
rendered dark and blue. They now ask `receivesBakedLight`, which accepts a receiver when every page its
coordinates name is loaded. The loader also loads every page a document primitive names, not only those
of meshes in the scene at load, since streamed levels arrive later. In a delivery that carries pages per
vertex, one-page receivers take the paged form at load (`promotePagedLightUv`, before dressing, and for
each streamed level): a placement's levels swap geometry under one dressed material, and delivery merges
each level on its own.

First A/B on stoa-tiles Medium (5060 Ti, before the pruning fix, so paged receivers were probe-lit):
static primitives over all levels 3,895 → 2,337; draws p50 942 → about 630; shot 0 steady frame
55 → 44 ms.

Corrected (5060 Ti, stoa-tiles Medium, uncapped 1080p, after the fixes above): 47.6 FPS against 34–35
for the per-page build, draws p50 611 against 982, with matching stills. Per ninth of the route
(FPS / draws): 22/2055, 17/1912, 115/267, 45/792, 42/631, 19/895, 39/954, 71/513, 57/718. Shots 0, 1 and
5 stay far below 60; their draws are mostly distinct materials, which material tables address next. Four
frames still take 0.4–1.6 s.

## Material tables (design, 2026-12-08)

After page arrays, what still splits a group on stoa-tiles Medium is the material itself: 639 materials and
1,724 static primitives across all levels. Freeing a group from material differences, measured offline:

| Material differences one primitive may hold | Material classes | Static primitives with page arrays |
|---|---|---|
| None (today) | 639 | 1,724 |
| Base colour, roughness, metalness and emissive factors | 604 | 1,598 |
| Every number, textures kept | 589 | 1,567 |
| Every texture, numbers kept | 380 | 1,563 |
| Every number and every texture | 154 | 937 |

Factors alone (vertex colour) buy almost nothing; the live-operation arguments (channel decodes, edge and
pigment parameters) and the per-material texture pages split as much as the factors do, and only freeing
both collapses the classes. A material table therefore needs both halves:

- **Delivery.** Within a plan group, members whose materials share a structure (live operation ids and
  versions, texture lanes present, alpha mode, sidedness, extras keys) merge into one primitive. The
  primitive's material lists the member materials in slot order (`superspecMaterialTable`) and each vertex
  carries its slot (`_SUPERSPEC_MATERIAL_SLOT`, u8 or u16). The member materials stay in the document as the
  source of values and textures. Texture lanes of one table are delivered at one size and format per lane, so
  the runtime can stack them; delivery resizes the exceptions.
- **Runtime.** A table material is dressed once. Every number a patch reads through `MaterialSlots.value`
  comes instead from a uniform array indexed by the vertex slot, and every texture through
  `MaterialSlots.texture` from a texture array layer. Three's own base inputs (colour, roughness, metalness,
  emissive and their maps) are not slots today: they are read from the drawn material by reference, so a
  table material sets those nodes itself from the same tables.
- **Static table.** The GPU-driven static table groups rows by kind; a table material is one kind, so its
  member materials stop multiplying indirect draws.

Order of work: first the delivery-side grouping with a dry-run count, then the runtime table slots behind a
diagnostic, then the switch.

Texture sizes (stoa-tiles Medium): the scene draws 270 materials (the rest are their distance levels) in 55
classes once numbers and textures are free; 31 classes have several members. Within most classes the lane
sizes differ (192, 416 and 512 texel KTX2 tiles beside PNG pages), so stacking all of them would resize
textures and change texel density. Keeping each lane's delivered size and format in the class costs little:
189 classes and 983 static primitives, against 153 and 921 with sizes free and 1,724 today. Tables therefore
key on delivered size and format and never resample.

Delivery (done, off by default): `mergeDrawGroups(..., { materialTables: { textureKey } })` joins planned groups
of one kind (pass, authored group, level, cell) whose materials share `materialTableClasses`, admitting single
groups blocked by a unique material; blended draws keep their own. A joined primitive carries a float
`_SUPERSPEC_MATERIAL_SLOT` and `superspecMaterialTable` (material indices in slot order); its `material`
stays the first member. Publication must not turn it on before the runtime draws tables.

Tables are document-wide per class (`extras.superspecMaterialTables.tables[i].materials`, slot order fixed once
given), not per primitive: a placement's levels swap geometry under one dressed material and delivery merges each
level on its own, so per-primitive tables would read the wrong slots on another level (the same failure page arrays
had with one-page levels). A primitive names its table (`superspecMaterialTable`) and lists `[slot, index end]`
per material (`superspecMaterialRanges`); members are ordered by material so each material's triangles are one
range. Tier compaction keeps table members, which no primitive names, and renumbers the tables with the materials.

Runtime plan:
1. Correctness first: a loader step turns a table primitive into geometry groups over its ranges with the member
   materials, so tables draw right (one draw per material, as today) wherever the table material is unavailable.
2. Table material, one per document table and distance level: dress every member with the same patches, check
   their shapes agree, then read each `MaterialSlots` value from a uniform array indexed by the flat vertex slot and
   each texture from an array layer (lanes share size and format by construction). Three's base inputs (colour,
   roughness, metalness, emissive, normal and occlusion maps) move into slots as well, which also lets ordinary
   materials of one shape share more.
3. Residency moves whole tables: every member's lane texture at one level, the array rewritten by layer.
4. One-material receivers of a tabled class take a constant slot at load (as one-page receivers take a page), so
   all levels and variants draw through the class's table material.

Runtime status (2026-12-08). Steps 1, 2 and 4 run, behind `materials.tableMaterials` (on by default).
Publication builds tables on every tier in its one packing pass (`stageMobileCity`). They are a lossless step
with no tier setting; `--skip-lossless materialTables` leaves them out to diagnose them. (While only Medium opted in, stoa-tiles High had 3,424 static-table kinds and
33 FPS at shot 0 against Medium's 265.) Step 3 is not done: tables stack the near image
of each streamed pair and are not streamed. What the first flights taught:

- **Shared tiles differ only by transform.** Members of a table often share one tile image and differ by
  `KHR_texture_transform`. Stacks hold untransformed views and the table applies each member's transform from two
  slot-indexed rows; a stacker that deduplicates by image alone collapses them onto one layer (wrong colours).
- **Uniform buffers per stage are limited** (12 on WebGPU). One uniform array per lane exceeded it; every lane
  that differs between members now packs into one shared vec4 array, read by slot and offset.
- **Material levels need their own tables.** A mesh whose material the camera chooses draws one table material
  per level (`DeclaredLods.tableMaterials`); skipping them left most of the scene on per-material draws.
- **Instanced meshes built a shader each.** Three keys an `InstancedMesh`'s render object by its uuid, because the
  build captures that mesh's matrix buffer, so every instanced object (and each pass it draws in) built its own
  shader in the frame that first showed it. A table graph is large, so a build took about 20 ms, and up to 142 of
  them fell in one frame (3 s). Warming one proxy per table material did not help for that reason.
  `webgpu/sharedInstancing.ts` makes instanced meshes read their matrices and colours as instance-rate vertex
  attributes resolved per drawn object, so one build serves every instanced object of a shape; meshes whose
  geometry leaves no room for the instance buffers under the device's vertex limits keep three's own instancing.
- Refusals are counted by reason (`tableMaterialStats()`). On stoa-tiles Medium the remaining ones are patches
  that are not yet shared (world materials, virtual sky, environment look, specular bands), member textures that
  cannot stack, values that cannot pack, and members of different shapes.
- **Tables do not shorten shot 0 by themselves.** On stoa-tiles Medium (5060 Ti) shot 0 stays near 31 FPS with
  tables (1,372 draws) and without (1,221): frame time there is CPU per drawn object, about 20 µs, and most of it is
  Three's per-object update and binding work, not encoding. A write found while checking one member marks its
  whole material as changed, so a table material with hundreds of members refreshes them all.
- **Light prototypes merge where their cell merges anyway.** Instancing any prototype placed twice gave the medium
  tier 1,864 instanced nodes, 734 of them one instance and the median eight triangles. The planner now merges a
  prototype whose placements copy at most `prototype_merge_triangles` (4,096) when each placement's cell holds a
  compatible draw that merges anyway; heavier prototypes and `batch="instance"` keep instancing.
- **A table binds what its members bind for each mesh.** Tables were cached by members and vertex layout alone,
  so a table first built on a mesh whose lightmap pages fall in one page class served meshes of another class; their
  pages had no row in its class table and drew without baked light (stoa-tiles roofs tan instead of sunlit white).
  The table key now holds each member's patch binding keys for the mesh, as a member's own node does
  (`lightmap-page-arrays` test). Tables are worth 71.7 against 58.6 FPS on stoa-tiles Medium.
- **Per-frame values belong to the frame's group.** Clocks written per object (foliage wind, water ripples) and
  uniform buffers three rewrites with unchanged bytes each marked whole materials changed, so most retained draws
  took three's full path every frame. With both fixed, stoa-tiles Medium on the 5060 Ti went from 78.7 to 112.2 and
  110.6 FPS over two laps, shot 0 from about 34 to 64–68 FPS, worst one-second window 62.4 FPS, no frame over 33 ms.
- **Merged light prototypes, flown.** After republishing with light prototypes merged, the tier has 3,428 nodes
  (from 4,204), 1,185 instanced (from 1,864) and 1,778 instances (from 3,824). Shot 0 draws about 1,311 instead of
  1,389. stoa-tiles Medium on the 5060 Ti averaged 119.4 FPS, shot 0 70.9 FPS, worst one-second window 64.9 FPS.
  Stills differ by 1–3% in glass reflections only. Three frames exceeded 33 ms (38–52 ms, progress 0.14 and 0.20);
  their cause is still open. Single-instance foliage batches, each with its own mesh, are the next instancing lever.
- **Batches across objects (2026-12-08).** The Medium tier had 1,185 instanced nodes for 1,778 instances: 734 held
  one instance and 361 two. They were engine batches, one per placed object and part (roof-stair closures, tree
  shadows, lawn tufts), and many shared a mesh artifact. 978 of them are levels of per-object detail chains; the other
  207 fall into 101 sets of one mesh and drawing state. The planner now plans such a set as one `batch` group and
  the executor joins it. Each object's mesh record carries its own name, so the executor compares primitives.
  Published (build c3792c67), Medium had 1,079 instanced nodes and shot 0 1,195 draws (from 1,312). Medium flew at
  120–123 FPS, shot 0 at 79–81 FPS; High at 116 FPS, shot 0 at 87. No frame went over 33 ms.
  The chained 978 fall into 399 sets of one switching rule (five in the scene), level, mesh and drawing state. A
  chained batch now joins the same level of chains that switch by its rule in its 16 m cell, as chained meshes do: the
  executor hangs each joined level from a chain of its own (`sharedLevel`), and the objects' chains retire once
  every level is taken.
  Published (build 416fc8fc), Medium had 995 instanced nodes; shot 0 drew 1,171. Only 84 chained nodes joined: the
  other 894 fall into 469 sets scene-wide, held apart by the 16 m cell, as trees stand farther apart. Medium flew at
  127.6 and 130.3 FPS, shot 0 at 83–85 FPS, worst one-second window 80 FPS; High at 118.7 FPS, shot 0 at 84. No frame
  went over 33 ms. Stills matched those before the batch and bind-group changes: mean difference at most 0.09 of 255,
  at most 0.05% of pixels over 12.
  The planner now joins chained batch levels within 64 m (`detail_batch_cell_meters`), the widest any tier uses; a
  tier whose ladder rung keeps switch distances close (`detailBatches: "close"`, High and Ultra) splits them by 16 m
  in delivery (`detailBatchCell`). Published (build 7b4c0d37), Medium had 952 instanced nodes, High 995. Medium flew
  at 124.9 and 125.0 FPS, shot 0 at 82–90 FPS, no frame over 33 ms, stills matching build 416fc8fc. High flew at
  121.8 and 120.2 FPS, shot 0 at 86–94 FPS, every shot at 86 FPS or more, no frame over 33 ms.
