# GPU-driven drawing: object table, shared pools, ranged submission

Status: proposal, 2026-12-07. Reordered by [the static world renderer](static-world-renderer.md). That plan
measured raw WebGPU submission at about 30× cheaper per draw than Three's path. Own submission now comes first,
and GPU visibility makes record-once bundles possible. Nothing here is built yet. It replaces separate
render objects for the fixed map and will retire the opt-in joined draws
(`webgpu/joinedDraws.ts`) once it covers what they cover.

## Why

On the Stoa trailer the frame is bound by main-thread work per draw, not by the
GPU (see [the draw plan](draw-plan.md#frame-cost-in-the-renderer)). Three r186
gives every object its own uniform buffer and refreshes it on every draw, and
every `InstancedMesh` its own shader build. The Stoa Medium entry holds 1,772
instanced nodes, 1,763 of them with four instances or fewer, so instancing
saves few draws and costs a build each.

Unity (SRP Batcher, GPU Resident Drawer), Unreal (cached draw commands, GPU
scene) and Bevy 0.16 all solve this the same way: objects keep their identity,
their data lives in shared GPU storage, and an unchanged object costs nothing
per frame. Merging meshes in world space is not what they rely on.

## Design

- **Object table.** One storage buffer, one row per fixed object: world
  transform (3×4), world bounds (centre and half extents), material index,
  range (first index, index count, base vertex) and flags. A row is written
  when its object changes and at no other time. Hiding, moving or animating a
  member by transform is a row update, never a rebake.
- **Geometry pools.** Vertices and indices of one vertex layout share buffers;
  a member is a range. `joinedDraws.ts` already builds these with byte budgets
  and release on disposal, and is the starting point.
- **Draw kinds.** One kind is one pipeline and one set of bindings: material
  class, vertex layout, lightmap page, shadow and layer state. Per-material
  values come from the row's material index. Textures stay in sheets and
  arrays, since browsers do not ship bindless.
- **Submission.** Per kind, one render object draws the visible members. The
  shader reads its row by object id. An `InstancedMesh` becomes rows that share
  one range, so its instances need no build of their own and small groups cost
  nothing extra.
- **Visible list.** Per kind, a `Uint32Array` of object ids and a count,
  rewritten only when the view changes. Today the CPU fills it from the
  culled camera list. Later a compute pass compacts the same ids after a
  frustum and depth-pyramid test over the bounds column; the table needs
  nothing more for that.
- **Shadows** draw from the same table with depth-only kinds and their own
  visible lists.
- **Outside the table:** skinned and morphing meshes, host actors, anything
  marked `dynamic`, transparent draws that need sorting, and the WebGL
  fallback. They stay ordinary Three objects.

## Browser limits that shape it (checked 2026-12-07)

- Multi-draw indirect is Chrome-only and behind a flag. One draw per visible
  member is still issued from JavaScript, so the CPU chooses the visible list
  for now. A microbenchmark in three r186 (6,000 members, 900 visible): separate
  meshes 393 FPS, GPU-zeroed indirect draws 450, CPU-named ranges 1,898,
  `BatchedMesh` 2,128.
- Bindless textures are a draft proposal.
- Compute shaders and storage buffers are available, including on the phone
  target.

## Ownership

- This session: the object table, pools and submission, starting from
  `joinedDraws.ts`, `webgpu/publishedWorld.ts` and `publishedScene.ts`.
- The draw-call session: the visible set (`cityVisibility.ts`,
  `declaredLods.ts`, `assemblyLods.ts`, `lodOwnership.ts`, `cityPlacement.ts`),
  first on the CPU and later the compute form.
- The row format and the visible-list format above are the contract between
  the two.

## Stages

1. **Spike on the Test Scene.** Rows with transforms for plain fixed meshes,
   so members of a kind no longer need one shared placement. Decide between
   Three's `BatchedMesh` (keeps our node materials working, one material per
   batch) and a custom instanced draw reading the table. Checks: culling,
   detail switching, lightmap pages, outlines and shadow subsets behave as
   before, and stills match.
2. **Instances.** `EXT_mesh_gpu_instancing` nodes become rows. Target: the
   Stoa first-draw hitches at 0.66 and 0.68 of the route go away and builds
   per lap fall with them.
3. **Wind and shadows** through the table; retire `joinedDraws` as a separate
   path and its option.
4. **Own static pass** bypassing Three's per-object path, if stage 1 to 3
   leave per-kind cost that matters.
5. **GPU culling and multi-draw** when browsers ship it.

## Open questions

- How Three's WebGPU backend submits a `BatchedMesh` (one draw per member with
  an id, or another form), and whether a custom node material can read an
  object id per ranged draw without it.
- Whether material values per row fit our node patches (lighting, lightmaps,
  probes), or kinds must stay split per material at first.
- Memory on the phone target: pools copy geometry that the originals also
  hold until those are released.

## Stage 1 and 2 result (2026-12-07, RTX 3080, Stoa Medium 1080p, same delivery)

`JoinedDraws` now places members by row, not by a shared placement:
- One `ObjectRows` storage table holds a world matrix per fixed draw and per instance.
- Each joined vertex carries its row, and an instance adds `instanceIndex`.
- A prototype hook on `NodeMaterial.setupPosition` applies the row before Three's own position steps.
- Placement no longer splits kinds; a mirrored placement does, so its winding is kept.
- `InstancedMesh` without per-instance colour joins too, even alone, so it needs no build per object.
- A new buffer is compiled between frames with `compileAsync`, in the primary pass's target, at most two per frame.
  Its members draw as themselves until it is ready.

| Run | FPS | p50 ms | >50 ms | >100 ms | >200 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| joined off | 24.6 | 36.3 | 139 | 52 | 5 | 459 |
| joined on, built when first drawn | 19.4 | 35.7 | 69 | 33 | 18 | 2,195 |
| joined on, built ahead (two laps) | 20.9–22.2 | 34.6–36.5 | 161–178 | 69 | 5 | 614–720 |

- Building ahead removes the hitches that joining added.
- Joining saves about 225 of 1,135 primary-pass draws (20%). The scene has 3,496 kinds (material × layout) in 1,208
  buffers, using 217 MiB, so material diversity, not placement, now limits joining.
- The option stays off.
- **Next:** a material index per row. Materials that share a sheet and a shader shape then share a kind. Answer the
  open question above on what our node patches read per material before committing to it.

## What joining across materials needs, and what it is worth (2026-12-07)

- **Textures, not values, separate the materials.** Stoa Medium's 2,004 materials use 1,674 distinct texture sets.
  Only 104 groups share their textures, and those differ mostly in effect arguments.
- **A material index per row is therefore not enough.** Pages must also be layers of array textures, with the layer
  named per row. By texture size, format and effect set the materials fall into about 330 kinds; the top 100 hold
  1,648 of them.
- **Ceiling.** A throwaway run joined every material of one shader shape under the first one's textures (wrong
  pixels, right cost). Kinds fell from 3,496 to 743 and saved draws rose from 20% to 58% of the primary pass:
  33.0 FPS and a 25.4 ms median frame, against 24.6 FPS and 36.3 ms with joining off (RTX 3080, one lap).
- **Shadows need none of this.** Opaque casters already share one depth program and read no material texture, so
  the shadow pass can join through the rows now.

## Shared base, separate surface layer (direction set 2026-12-07)

Stoa's source names 30 materials; the bake made 27,031 receiver rasters and only 108 receivers shared a tile.
Recipes paint what belongs to one surface (edge wear, rounding, chips, runoff, grime, weathering, seams) into the
same pixels as the repeating face pattern, so nothing can be shared. Pixel equality with the old bake is not
required: a material must keep its look and style.

- **Base:** one repeating tile per material, in meters, shared by every surface that uses it.
- **Surface layer:** everything that depends on one surface's size, shape, orientation or placement is kept out of
  the base and applied in its own phase, so it never splits the base.
  - *Edges* (wear, chips, rounding, glints): distance to edge per vertex, plus shared noise, in the shader.
  - *Grime, weathering, runoff, stains:* low-frequency masks. Carry them at lightmap density on the pages and
    second coordinates every baked receiver already has, a few channels the base shader reads.
  - *Decals, posters, signs, seams:* their own quads over the surface with a shared atlas, drawn after the opaque
    base. They join by atlas, not by the surface under them.
- **Steps:** (1) `bake --shared-material-tiles <meters>`: base tile only, surface effects left out, to see the
  worst look and the best cost; (2) edges from vertices; (3) masks on lightmap pages; (4) decals as an overlay
  phase; (5) make it the default and retire per-receiver rasters and material sheets.

## Retained static pass (first form of stage 4, 2026-12-07)

`webgpu/retainedDraws.ts` (`retainedDraws: true`, off by default) is the first
step of our own static pass. A CPU profile of Stoa Medium put Three's
per-object refresh (node, binding and pipeline updates before each draw) at
over half of the frame. For fixed opaque meshes in the main colour pass the
class keeps each mesh's render object and, while nothing has changed, submits
it straight to the backend without that refresh.

- **Eligible:** a plain mesh with one material, no children, callbacks or
  morphs, not moving, not blended, not foliage. Instanced meshes are not
  covered yet.
- **Staying correct:** a draw is replayed only while its material, material
  version, geometry, lights and clipping are the ones it was last refreshed
  with. Each frame one member per shader build takes Three's full path so
  values shared by the build stay fresh, and materials are re-checked in
  rotation (every 30 frames). A check that writes or rebinds private state
  sends that material's members through the full path once; a build whose
  values are written on consecutive checks is treated as live for 120 frames.
  Texture slots are compared every frame, so streamed textures show at once.
- **Limit:** a private material change outside the standard texture slots can
  show up to 30 frames late. The class relies on Three r186 internals.
- **Measured (5060 Ti, Stoa Medium, one flight each):** 28.8 FPS on against
  26.8 off, CPU p95 per frame 70 ms against 93 ms; about 800 of 1,190 draws
  replayed per frame, 150 checked, 60 refreshed. Route stills equal the
  control within noise. Repeat flights and an in-motion check are still owed.
- **Next:** instanced meshes and the shadow pass, then feeding the pass from
  the visible list so it stops walking Three's render list.

## Shared tiles: first Stoa result and the work queue (2026-12-07)

First materials-only bake of Stoa with `--shared-material-tiles 4` (5060 Ti): 9,564 receivers on 103 tiles,
25,626 still charted, 696 s of evaluation. The delivery receipt it is compared with (108 tiled, 27,031 charted,
566 s) is a different kind of build, so only the direction is known. A like-for-like baseline is owed.

**Why most receivers were declined (read from the code).** Every placed item and slot is its own assignment
(`authoring/project.rs`, `item-<digest>`), and the tile test was all-or-nothing per request. Most materials use
the default Object mapping, whose box projection rejects a sloped or curved triangle, so one bevel sent a whole
item to charts. The bake report now counts declined receivers by rule (`repeatDeclined`).

**Done, not yet measured.** `build_request` splits a request when shared tiles are on: receivers a tile fits take
the tile, the others keep charts (`repeat_receivers` in `material/repeated.rs`; paging leaves tiled receivers
whole). Covered by `shared_tiles_serve_the_receivers_they_fit_and_chart_the_others`.

Queue, in the order to try. Each item names where to act and how to tell it worked. Bakes run on the RTX 3080.

1. **Baseline and split, measured.** Bake Stoa materials-only three ways: flag off, flag on before the split,
   flag on with it. Record tiled and charted receivers, tiles, evaluation seconds, `repeatDeclined`.
   *Worked if:* charted receivers fall well below half and evaluation time falls with them.
2. **Sloped flat faces.** In `mapped_mesh`, a triangle the box projection would stretch falls back to
   `metric_plane_axes` of its own face (what Metric mapping already does), instead of declining the receiver.
   Coplanar neighbours get the same axes, so a flat bevel or ramp tiles without a seam; a crease between two
   faces already shows an edge. Shared tiles only. *Worked if:* the `mesh` count in `repeatDeclined` drops to
   the curved receivers. Look check: ramps and bevels on stills.
3. **Curved surfaces.** Per-face projection facets a cylinder. Use the receiver's own UVs where they are
   near-isometric: scale them to meters by the median edge ratio and accept a stretch tolerance (start at 10%)
   in place of the exact test. Receivers outside the tolerance stay charted. *Worked if:* pipes, ducts and
   rounded props tile without visible swimming; count what is left.
4. **Weathering layers on items.** `accepts_repeat` declines any layer but seams. Under shared tiles, bake the
   base as a tile and the layers as a mask at lightmap density, read by the base shader (step 3 of the
   direction above). First cut to size the win: drop item layers under the flag and count the receivers that
   move, then decide how much of the mask path is needed for the look.
5. **Lower levels that change parameters.** `repeat_keeps_lod_layout` declines them. A tile per level is cheap
   (one small bake); bind them as the material's levels. Only if `lod layout` is a large count.
6. **Fewer tiles per material.** The tile key holds the assignment's seed, parameters and tile size, so one
   authored material can still make many tiles. Under the flag: one seed per material (a few variants, per the
   variant budget) and tile sizes snapped to powers of two per density class. *Worked if:* tiles approach the
   number of authored materials (30 for Stoa) times a few variants.
7. **Tile period per material.** One global period is a placeholder. Take the period from the recipe's own
   largest feature (catalog metadata, default 2 m) so fine materials do not bake 4 m of pixels and coarse ones
   do not show their repeat. Hide the repeat at runtime with the existing wear noise if it reads.
8. **Edges from vertices** (step 2 of the direction). The runtime already carries per-vertex edge coverage,
   distance and mask for the glint (`webgpu/indexedEdgeMasks.ts`, `edgeGlint.ts`). Drive edge wear and chips
   from the same fields with shared noise, so tiled receivers get their edges back. Needs those attributes on
   tiled meshes (`repeat_mesh` keeps `vertex_attributes`); check they survive.
9. **Delivery and the runtime.** Tiles wrap, so they cannot sit in a material sheet. Bind tiles of one size and
   format as layers of one array texture with the layer per object row, which is what joining across
   materials needs (see above; the pipeline session owns the row side). Until then confirm sheets skip tiled
   materials and the draw plan merges receivers of one tile.
10. **Full bake, publish, stills, flight.** After 1 to 3: full Stoa build with the flag (through the Studio
    project build or `bake` + publish), fixed-shot stills for the look, then flights on the 5060 Ti for FPS,
    draws, texture sets, texture memory and the 0.8 to 1.1 s upload stalls the pipeline session saw.
11. **Bake time.** Under the flag, skip atlas layout for receivers that will be tiled (`layout.rs` still lays
    out every assignment), and bake each tile's margin only on the two far borders it blends.

Open risks: recipes that read live inputs per texel are evaluated once for the tile; a very large tile's margin
can pass the repeat pixel limit; the Stoa delivery is built by a Studio project build, which does not take the
CLI flag yet.

### Retained pass, second round (2026-12-07)

Three rules were added after flights showed wrong pictures or a WebGPU error:

- **Disposed textures.** Streaming destroys a texture's GPU copy; a draw that still binds it must take Three's path
  before it is replayed (`Destroyed texture used in a submit` otherwise).
- **Shared bind groups.** Three keeps camera and frame values in bind groups shared by builds that read the same set of
  uniforms, and writes them only for a draw on its path. Stoa has nearly one such group per build. A build that has
  come up clean three checks in a row is no longer checked every frame; its nodes are updated and its shared group
  written directly, once per frame, before its draws are replayed. Skipping that write draws with an old camera.
- **Placement.** Each draw's world placement, and a small instance group's placements (up to 16 instances), are
  compared by value every frame. Three uploads a small group's placements with every draw, so a version is not enough.

Measured on the 5060 Ti, Stoa Medium, stills equal to the control: 34.8 FPS (one flight) against 24.9–27.1 off and
28.8–31.0 for the first round. Per frame: 853 of 1,099 draws replayed, 149 checked, 98 refreshed, 105 shared groups
written. Still open: instance groups read as changed on every check because Three re-uploads their placements, which
keeps about 130 builds on Three's path; and the shadow pass is not treated.

A routine re-upload of a small group's placements no longer counts as a change (the placement hash already catches a
real edit). Two flights against one control, stills equal (largest view 0.01% of pixels over 24 levels): 37.4 and
30.8 FPS against 25.5 off. Per frame: 1,034 of 1,235 draws replayed, 135 checked, 20 changes (from 104). The spread
between the two flights is larger than the change, so more flights are needed before calling a number.

### Render bundles over the retained pass (2026-12-07)

`bundles: true` records replayed draws into render bundles, one per spatial cell (`bundleCell`, 16 m by default,
from each draw's bounds centre, because merged groups all sit at the origin), and plays a cell with one
`executeBundles`. Order rules found by flights:

- **Order-dependent draws flush.** Overlays that test depth without writing it (decals, stains) must come after the
  surfaces under them. Bundles held to the end of the opaque list turned 54–73% of two views pale. A draw that is not
  order-free (blended, no depth write, or no colour write), and a change of Three's sort band, play the held bundles
  first.
- **A refreshed draw keeps its place.** A draw that takes Three's path to be brought up to date is captured and put in
  its cell's bundle, not drawn ahead of the cells.
- **Cells play in a fixed order** (by cell index), so coincident surfaces are not decided differently each frame.

Result on the 5060 Ti, Stoa Medium: 38–43 FPS against 35 for the retained pass alone and 24–25 off. The gain is
capped by re-recording. Cells change whenever culling or a level switch changes their contents, and a moving camera
re-records 800–900 draws per frame, which costs about what drawing them directly does. Two attempts to cut that were
measured and reverted: keeping culled draws in their bundle (22–31 FPS; it drew about 800 culled draws and wrote
340–380 shared groups per frame), and taking overlays out of bundles (25–29 FPS; overlays then always took Three's
path). Cells of 8 m re-record more (28 FPS), and 32 m cells measured the same as 16 m.

The one view that still differed (1.4–1.6% of pixels, a road on its ground slab) did so at every cell size and in id
order. Its cause is coincident surfaces in the content, which the draw order only chose between, so it is fixed in
the generators that emit them, not by copying Three's order.

Remaining cost per frame in motion: about 225 shared group writes (2.5 ms), Three's whole path for 150–200 draws
(about 4 ms), and `setVertexBuffer` (1.4 ms; most Stoa primitives bind 7 separate float attributes). The shadow pass
is not treated yet.

### Result after per-receiver reasons and face-plane layout (RTX 3080, 2026-12-07)

Stoa materials-only with `--shared-material-tiles 4`:

| | before | split only | split + face plane |
|---|---|---|---|
| receivers on shared tiles | 9,564 | 9,564 | 46,748 |
| receivers with their own chart | 25,626 | 25,626 | 64 |
| tiles baked | 103 | 103 | 154 |
| material evaluation | 861 s | 838 s | 470 s |
| whole bake | 1,066 s | 1,041 s | 510 s |
| sheet materials | 112 | 112 | 10 |

The split alone moved nothing: in almost every declined request every receiver failed, because Object and
Anchored mapping reject any face their box projection stretches, and most item surfaces have one. Laying such a
face out in its own plane (shared tiles only) is what moved them. Still declined: 280 receivers of recipes with
their own period (no face-plane fallback for them yet), 103 with weathering layers, 26 whose recipe reads
receiver planes or named features, 32 beside a declined receiver, 1 whose seams could not be placed.

## Shared tiles on any surface: plan (2026-12-07)

Goal: every surface, flat, sloped, curved, organic or generated, wears its material's shared tile at the
material's density, without its own bake, without visible stretch, and with surface conditions (wet, worn,
dirty) applied on top at runtime. Today a tile reaches a surface only through UVs computed at bake time
(`mapped_mesh` in `material/repeated.rs`): per face plane under shared tiles, so a curved surface is tiled facet
by facet and the pattern jumps at every facet edge. Three mappings, chosen per receiver at bake time:

1. **Plane (done).** Flat faces. Bake-time UVs in meters, no runtime cost.
2. **Along the surface.** Parts whose generator knows a parameterization in meters: pipes and ducts (around x
   along), sweeps and extrusions (arc length x path length), profiles, trim. Grain and brush direction follow
   the part's long axis, as the repository's art direction asks. Bake time: accept a receiver's own UVs when they
   are near-isometric (start at 10% stretch), scale them to meters, and stretch the period around a closed
   section so a whole number of tiles meets at the wrap (stretch at most 1/(2n) for n repeats). Where:
   `mapped_mesh` (new branch), ItemSpec generators keep meter-scaled UVs (check `crates/engine/src/itemspec`).
3. **Projected at runtime.** Everything else: organic and dense curved shapes, terrain, generated rubble. The
   receiver carries no tile UVs; its material is marked projected, and the shader samples the same tile three
   ways (or two, biplanar) in object space, scaled to meters, blended by normal. Normal maps need a tangent frame
   per projection (whiteout or reoriented blend), not a single UV tangent. Object space keeps the pattern on
   moving and instanced objects. Cost: two or three samples per map on those surfaces only, pruned where a
   weight is near zero. Where: bake marks the receiver (`repeat_mesh` returns a projected mesh), the material
   record gains a projection field (`superspec-types` material, glTF export, material sheets skip it), and a
   WebGPU node patch beside `webgpu/surfaceDetail.ts` swaps UV sampling for the projection; WebGL keeps UVs.
   Bake-time recipes already have `triplanarWeights`; the runtime has none yet.

Choice order per receiver: plane when the face is flat; along the surface when its UVs pass the stretch test;
otherwise projected. The 280 receivers of recipes with their own period, declined now, take the same path.

**Repetition.** One tile over a large wall or plaza shows its period. In order of cost: a random offset and
quarter-turn per object (free, per-row UV transform); a low-frequency variation in world space that modulates tint
and roughness (one noise, no texture); hex-tile blending of the tile for large receivers only (three samples).
Pair with a period per material (queue item 7).

**Surface conditions at runtime, over the shared base.** Each is a small shader function driven by geometry or a
world value, so the base never splits and weather can change live:

- *Wet:* darken albedo by the material's porosity, lower roughness, puddles on up-facing low areas from a
  world-space mask, rain ripple normals. A material declares its porosity.
- *Edges:* wear and chips from the per-vertex edge distance the glint already reads (`indexedEdgeMasks.ts`).
- *Dust, snow, moss:* by up-facing normal, height above ground and the baked ambient occlusion.
- *Grime and runoff:* masks on the lightmap UVs every baked receiver already has, at lightmap density.
- *Decals:* their own quads with a shared atlas, after the opaque pass.

**Order.** (a) Projected mapping for curved surfaces, since the face-plane fallback will show facet seams on
them; (b) along-the-surface UVs for generator parts with a direction; (c) repetition breaking; (d) wet and the
other runtime conditions; (e) edges from vertices. Each step: a behaviour test (a cylinder receiver shares the
material's tile and its texel density is even around it), a Stoa bake on the 3080, stills, then a flight.

**Repetition, reusing the concrete's cell tiling.** `materialspec/assets/modules/pigment-tiling.material.ts`
already breaks repetition at bake time: a jittered Voronoi lattice, each cell sampling the source with its own
random offset and rotation, a narrow feather (0.18 cells) between cells, the 3x3 neighbourhood bounded so no farther
site can win, and lattice slots chosen modulo three so mip derivatives stay stable at neighbourhood edges. The same
function can run in the runtime shader over a shared tile, for any material: cells of about one tile period in the
surface's tile coordinates (plane, along-surface or each projection), offsets anywhere in the tile (the tile is
periodic, so an offset is seamless and the source's mirror wrap is not needed), rotation limited or off (the user's
preference is offset over rotation; with rotation the normal map's tangent xy is turned by the cell angle). Cost:
nine distance tests per pixel and one sample per map inside a cell, two or three in the feather. Tier it: Medium and
up use cells; Low keeps the plain tile with a per-object offset. Where: a WGSL port of the module's lattice and
feather in a node beside `webgpu/surfaceDetail.ts`, applied where tiled materials sample base, normal and packed
maps; derivatives taken from the unshifted coordinates and passed to explicit-gradient samples.

### Published and flown (RTX 3080, one flight each, 2026-12-07)

Full publish of Stoa with `--shared-material-tiles 4` through `tools/lighting/publish.mjs` (which now passes the
option on): 18 minutes on the workstation; 47,424 receivers on 170 tiles, 64 charted. Medium tier against the
current `stoa-packed` build, same machine, no retained pass:

| | per-receiver bake | shared tiles |
|---|---|---|
| materials / texture sets / images | 2,004 / 1,673 / 13,881 | 750 / 644 / 3,781 |
| meshes | 7,783 | 4,594 |
| Medium tier on disk | 1,162 MiB | 316 MiB |
| FPS | 23.8 | 35.0 |
| frame p50 / p95 / max | 36.8 / 105.6 / 870 ms | 27.9 / 51.2 / 106 ms |
| resident textures | 913 MiB | 70 MiB |
| first frame | 68.9 s | 53.9 s |

680 of the 750 materials are tile materials, about four per tile; likely each tile's distance levels, not yet
checked. Look (route stills, `generated/shared-tiles/stills/compare-*.jpg`): materials keep their look; white
facades read slightly flatter where per-surface edge lightening is gone (step 2 brings edges back from vertices);
one close dark wall shows coarser grain. Not yet: the 5060 Ti final flights, High and Low, the retained pass on top.

### Edge highlights on shared tiles: design (2026-12-07, not built yet)

A shared tile is baked on a flat sample with no creases, so the `edgeGlint` live operation's edge inputs (`mask`,
`distance`, `coverage`) come out as one constant each (`bake_tile` evaluates them at `Sample::default()`), and tiled
surfaces lose their edge highlight. The user has ruled this non-negotiable. Design:

1. **Distance on the mesh.** Tile meshes keep one vertex per triangle corner (`mapped_mesh`). Each corner carries
   the in-plane distance to up to three crease lines of its face. Distance to a straight line is linear over a
   triangle, so interpolation is exact. Creases come from `receiver::physical_features` (the receiver's creases,
   part edges and contacts), so buried joins stay dark as they do in a chart bake. A line is only used by a
   triangle it does not cross.
2. **Profile per material.** Evaluate the recipe's live fields across a synthetic crease
   (`Program::evaluator_with_features`) at even steps of distance, at a fine footprint, averaged along the edge.
   Fields that change with distance become a short table; the rest stay constants. Which creases count (kind and
   angle) is decided by the same evaluation, not by naming a selector.
3. **Delivery.** A new live argument form, a table over distance with its reach, not a texture: the delivery
   stages compress, mip and pack textures by mesh UV and would corrupt a ramp read by another coordinate.
4. **Runtime.** `edgeGlintPatch` reads the smallest corner distance per fragment and interpolates the table, where
   it reads a texture or `edgeDecode_*` attribute today. The screen-space widening already works from `distance`.
   WebGL gets the same lookup or keeps the constants.
5. **Checks.** A tiled box shows the mask near its creases and none mid-face; an edge buried by a contact shows
   none; then Stoa stills against the per-surface bake.

### Coverage on the other scenes, and curved surfaces laid flat (2026-12-07)

Industrial Courtyard, materials only, `--shared-material-tiles 4` (RTX 3080 machine): all 5,928 receivers take a
shared tile, 29 tiles, nothing declined, 161 s. With Stoa at 99.9%, coverage of baked receivers is no longer the
gap; what a tile looks like on a curved receiver is.

Under shared tiles each triangle was laid out in its own plane, so on a smoothly shaded curved receiver the tile
jumped at every facet edge. `unfolded_patches` (`material/repeated.rs`) now lays such a patch flat: triangles joined
by edges whose corner normals agree form a patch, the first lies in its own plane, and each next one is turned about
the edge it shares with a placed neighbor. Every triangle keeps its true size, so density is even, and the tile runs
on across facets. A pipe or arch keeps one line where the tile jumps (where the two directions around meet); a
surface that cannot lie flat keeps a few. Flat faces and flat-shaded facets are untouched. The bake report counts
them as `repeatUnfoldedReceivers`. No runtime cost and no new material.

Left for the runtime projection (mapping 3 above): surfaces with strong double curvature, where unfolding leaves
many jump lines, and the closing line of a pipe where it shows.

## Surface layers over a shared base: one mechanism (direction set 2026-12-07)

Every surface wears a shared base tile plus a small overlay specific to its mesh. Edge gleam, edge wear, grime,
runoff, moss, wetness and decals all go through the same three parts, so none of them is a special case:

1. **A signal the mesh carries.** Per-vertex geometry values (distance to the nearest crease, to a contact, height
   above ground): exact, and they split no material. A low-resolution mask per receiver, a few channels on the
   lightmap UVs beside the lightmap, saying where a layer sits. Decal quads for the few places that need real
   pixels.
2. **A response curve the layer declares.** A short table per layer and material, baked once: how strongly the
   layer applies as its signal changes. Baked by evaluating the layer's own recipe against a synthetic signal, so
   no selector or band shape is named in the pipeline.
3. **What the layer does.** Tint, roughness, normal, or a live operation's inputs. Its fine detail comes from
   its own shared tile; the mask only says where.

The layer recipes under `materialspec/assets/layers/` stay the authoring form. What changes is what the bake keeps
of them: where each sits (signal), not its pixels on each receiver. Coverage is as sharp as its signal: exact for
vertex signals, soft at lightmap density for masks, with the layer's tile breaking the outline up.

Order: (1) vertex signals and curve tables, with the edge gleam as first layer (design above); (2) edge wear and
chips on the same signal; (3) the mask atlas, with grime and runoff; (4) wetness and dust from world values;
(5) decal quads. Each keeps draws joinable: no step may add a material per receiver.

### First layer built: edge gleam from the crease signal (2026-12-07)

- **Bake.** `material/crease_signal.rs`. Each tile's live fields are evaluated across a synthetic crease, averaged
  along it. A field that a crease changes within a centimetre responds; its softest responding convex and concave
  angle, and boundaries, form its crease set. The signal follows the set most fields share (painterly concrete:
  the glint's `mask`, `distance`, `coverage` on convex creases from 35 degrees; its stain distance, which follows
  every crease, stays its far value). Each responding field becomes `LiveArgument::Curve { signal:
  "creaseDistance", reach, values }`, 32 values over its own reach. Tiled meshes get `_CREASE` (three distances
  per corner) from the receiver's creases, part edges and contacts; a crease a contact runs along is buried and
  gives none.
- **Runtime.** Curves are material slots: one or two `mat4` tables, scale and last index, so materials of one
  form share a program. Whether a mesh has `_crease` is part of the program and binding key. A mesh without it
  reads the far value. WebGL and every other operation read the far value.
- **Checks.** Bake: corner distances, buried and soft creases, a line past its segment, and a tiled box whose
  mask is a curve while its specular stays a constant. Runtime: argument validation and program sharing (no GPU),
  and a real-WebGPU frame (5060 Ti): with the falling curve the edge reads 146 against 90 mid-face, the reversed
  curve flips that, and the same material without the signal is flat at 90.
- **Watch.** WebGPU's default limit is eight vertex buffers. A tiled mesh with position, normal, UV, lightmap UV,
  colour, `_CREASE` and instancing is near it. Tile meshes also carry a constant white colour that could go.

### Coverage after unfolding and patterned fallback (Stoa, 2026-12-07)

47,060 receivers on 156 tiles; 11,897 with a curved patch laid flat. Left: 103 with weathering layers (step 3
above), 26 whose recipe reads receiver planes or named features, 1 seam. The 280 receivers of patterned recipes
now share their tiles.

**Why tiles multiply.** The report's tiles per recipe show one recipe baked at many parameter sets: 24
facade-panel tiles, 10–21 per showroom finish, 22 molded-polymer tiles in the lounge. These are mostly colour
variants. Next lever: bake such recipes once, neutral, and apply the parameter that only tints as a per-material
value at runtime, so variants differ by uniforms and not by textures. This needs the recipe's dependency
analysis to show the varying parameter reaches base colour only through a final tint.

**Paths and roads (noted 2026-12-07).** Generated paths fit this model directly. The base tile runs along the path
(arc length by distance across), and what makes a road specific is a distance: a worn centre, tyre tracks, kerb
dirt, gravel fraying into grass. So path generators emit metre-true along/across coordinates and per-vertex
`centerDistance` and `edgeDistance` signals beside `creaseDistance`, and materials declare curves over them. The
edge distance also drives the blend into terrain. Markings and covers are decals. Writing these signals is part
of a path generator's output, because recovering them from a finished mesh is much harder.

### Lightmap pages for the static-world pass (noted 2026-12-07)

The static-world renderer (`static-world-renderer.md`) keeps only the lightmap page index per object. For it, the bake should emit lightmap pages in a few fixed sizes per tier, one format per size, so each size becomes one texture array. Keep the per-geometry `superspecLightmapPage` reference; the runtime maps it to an array layer at load. Neutral tiles with a runtime tint and UV offset as material slots fit that pass unchanged.

### Future: vertex streams under WebGPU's buffer limit (noted 2026-12-07)

WebGPU allows 16 vertex attributes but, by default, only 8 vertex buffers, and most adapters allow no more. Three binds each non-interleaved glTF attribute as its own buffer. The widest shared-tile primitives on Stoa reached exactly 8: COLOR_0, NORMAL, POSITION, TANGENT, TEXCOORD_0, TEXCOORD_1, `_CREASE` and `_SUPERSPEC_LIGHT_UV`. An instanced draw needs one more. Engines avoid this by interleaving, so the limit is a packing artifact, not a cap on mesh signals.

- Done: the exporter leaves out COLOR_0 when every vertex is white, which glTF reads as the default.
- To do: check whether TEXCOORD_1 and `_SUPERSPEC_LIGHT_UV` name the same accessor (`tools/delivery/static-draws.mjs` writes both from one), and bind it once.
- To do: interleave static vertex streams at delivery (one or two buffers per primitive). This fits stage 3 of `static-world-renderer.md`.
- To do: pull vertices from storage buffers in our own static pass, which removes the limit.
- New mesh signals (wear, grime mask coordinates, wetness) should share vec4 attributes rather than add one stream each.

### Why one recipe bakes many tiles, and tints moved to the material (2026-12-07)

The bake now records, per recipe, how many distinct values each parameter and the seed took across its baked tiles (`repeatTileParameters` in the material bake receipt). On Stoa with shared tiles (156 tiles, 42 recipes):
- Tint varies in nearly every recipe: facade panels 24, window frame 15, concrete 11, metal painterly 8.
- Roughness and metalness come next: facade 14, window frame 13 and 12, metal painterly 7.
- Then pattern geometry, which genuinely needs its own tile: facade panel width, height and joint width; window frame brush depth and frequency.
- The joint `phase` offset did not vary on Stoa.

The first lever is tints, shared through the material's base colour factor:
- A vec3 parameter is treated as a tint when the recipe only multiplies its base colour by it. This is measured, not declared: the recipe is evaluated on a 9×9 grid over one tile period, with the parameter at its range's top and at the requested value.
- Every other output must match. The base colour must equal the neutral one scaled by the ratio, within one 8-bit sRGB step, so a clamp or a non-multiplicative use keeps its own tile.
- The tile is baked with the neutral tint. The receiver's material carries the ratio as glTF `baseColorFactor` and its own live operations, evaluated with the requested inputs (pigment LOD colours follow the tint). Runtime merges already carry per-material colour in their slot tables.
- This applies only with shared tiles on (`--shared-material-tiles`).

The check is general: any scalar or vec3 parameter with a finite range top is tried at neutral rungs (1, 0.8, 0.64, 0.5 of the top). Height, opacity, emissive and normals must be identical, and base colour, roughness and metalness must each equal the neutral value times one least-squares factor in [0, 1], within one 8-bit step. The material then carries `baseColorFactor` (only when the colour moved), roughness and metalness multiplied by their factors, and live operations and the crease response recomputed from the requested inputs. So a parameter that only scales a channel, or only feeds live operations (edge glint strength, for example), no longer splits a tile.

On Stoa (materials-only bake): 156 tiles before, 143 with tints at the range top, 136 with the rungs, 112 with metalness, roughness scaling and live-only parameters. The 103 layered receivers and 26 recipe declines are unchanged.

What still splits tiles, in order:
- Pattern geometry, which needs its own tile: facade panel width, height, joint width and contrast (21 tiles), factory elevation height.
- Additive roughness (`add(roughness, noise)`, mixes): needs a runtime roughness offset slot, since glTF only multiplies.
- Tints that pass through a module before reaching the base colour (concrete, 11 values).
- Seed variants (window frame, glass, seal, brushed metal).
