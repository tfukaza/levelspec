# Shipped catalog LOD review

The catalog roots in `crates/catalog/libraries.json` define the scope of this
review. Counts below describe native geometry or the resources bound by an
exported glTF primitive. Frame rate also depends on placement, visibility, the
selected level and the renderer.

## MaterialSpec

Studio exported 146 standalone finishes through their catalog binding on a box.
At a requested swatch resolution of 256 pixels, 123 finishes exposed cheaper
far levels. All 246 exported bindings with multiple levels used fewer core PBR
texels at their farthest level. The remaining 23 finishes
use constant channels, already-small images, or alpha-tested lettering. The
15 layers and 13 helper modules contribute through their owning finishes.

| Finish | Near bound images | Far bound images | Near texels | Far texels |
| --- | ---: | ---: | ---: | ---: |
| Built-in concrete | 2 | 1 | 8,388,608 | 16,384 |
| Built-in cabinet enamel | 3 | 2 | 786,432 | 32,768 |
| Y2K woven upholstery | 3 | 3 | 23,040 | 1,536 |

Image-backed finishes use their original UVs and repeat. Sixty-nine small image
companions occupy 1.34 MB on disk in total. The table counts distinct base
color, metallic/roughness, normal, emissive and occlusion images in one
primitive binding. It excludes live shader inputs, environment maps, lightmaps
and mip residency. Use `node tools/materialspec/audit-lods.mjs` with a current
Studio CLI to reproduce it. [All finish bindings](../../generated/catalog-lod-review/material-export/costs.json)

## ItemSpec and BuildingSpec

All 309 ItemSpec definitions compiled. Of those, 247 expose a geometry
chain that reduces vertices, triangles, meshes or bound slots. The standard
stair's reduction requires its rail-enabled placement. The other 62 retain
one level, with a maximum of 630 triangles at default parameters. The
meeting-room lettering and street registers were tested with cheaper geometry.
The alternatives saved little geometry or increased primitive submissions.
The other 60 single-level items have at most 248 triangles. [Native inventory](../../generated/catalog-lod-review/items.json) · [Single-level decisions](../../generated/catalog-lod-review/single-level-review.md)

The six densest former single-level imports drop from 248,682 to 58,679
triangles in their shaded GLBs. Their draw and material counts stay constant.
These exports exposed a receiver bake failure where opposing vertex normals
cancelled at a sample. The receiver now uses the triangle's face normal at
that sample. [Six shaded exports](../../generated/catalog-lod-review/dense-import-exports.json)

The shaded factory window goes from 166 to 9 exported primitives, 82 to 9
distinct bound material indices, 8,616 to 1,350 exported vertices and 2,872 to
450 triangles. Its far mesh retains the opening, sill and mullions. The
distinction between source slots and delivered materials matters here. At the
source, the same change goes from five named slots to four. [Factory window export](../../generated/catalog-lod-review/factory-window-export.json)

The Dark Ribbon street course goes from 15 to 5 mesh primitives, 408 to 204
vertices and 10 to 5 materials. Teal Tower's upper vision and crown bays go
from 9 to 3 mesh primitives and 94 to 6 triangles each. The tinted glass and
backing are retained. The building inventory identifies the procedural,
composed and pilot cases. [Component measurements](../../generated/catalog-lod-review/building-components/evidence.json) · [Building inventory](../../generated/catalog-lod-review/buildings.json) · [Item inventory](../../generated/catalog-lod-review/items.json)

Of the 13 building definitions, 11 have component or assembly LODs in their
review fixtures. The two undressed envelope fixtures each finish at one
primitive and 12 triangles. Finished exports give a better picture of the
cost of an entire building, including geometry that stays fixed.

| Entire building | Near → far primitives | Near → far vertex references | Near → far material indices |
| --- | ---: | ---: | ---: |
| Teal Tower, 39 storeys | 1,315 → 1,222 | 2,869,068 → 445,828 | 680 → 677 |
| Dark Ribbon, five storeys | 859 → 734 | 30,612 → 19,124 | 334 → 308 |
| Framed Window, three storeys | 958 → 958 | 44,812 → 24,680 | 689 → 689 |

Framed Window still submits the same number of primitives at distance. The
alternative course grouping helped a distant view and increased nearby draws,
so it remains a separate pilot. [Whole-building measurements](../../generated/catalog-lod-review/building-review.md)

## TreeSpec

All 19 shipped tree, shrub, tussock and grass definitions exported with
multi-level chains. Sixteen gained a cheaper terminal level. Birch now ends
at 143 triangles, down from 7,842 in its previous far level. A 2 × 1.5 m
enclosed painted lawn ends at 96 triangles and one material. Ground-following
tufts remain available on sloping and masked terrain. The mixed planting
test switched away and back for all 13 placements on WebGPU across the six
Studio profiles. [Foliage inventory, captures and per-profile results](../../generated/catalog-lod-review/trees/report.md)

## Klali Stoa trailer

The two editable Studio drafts use the same AML, composition and actor
assets. The control has 423 geometry LOD groups and the revised catalog
produces 500. Across the whole scene, selecting every nearest level yields
1,543,546 triangles in either draft. Selecting every farthest level gives
555,964 triangles in the control and 391,542 in the candidate. The nominal
far primitive count drops from 25,658 to 23,880 before camera culling.
Embedding the alternatives grows the draft packet from 217.2 to 244.2 MB.
These file sizes include all levels and do not measure resident GPU memory.
[Draft counts](../../generated/catalog-lod-review/trailer-packet-costs.json)

The uncapped RTX 5060 Ti run used WebGPU at native 1920 × 1080. Studio High
resolved to texture density 1, mesh offset 0, geometry bias 1.2, material bias
1.25, 8× anisotropy and a 4096-pixel sun shadow map. Both packets ran on the
same archived viewer with the saved post-processing and a first and warm
traversal of all nine shots. Warm throughput fell from 9.23 to 7.20 FPS.
The aerial shot submitted 25,909 versus 24,096 median draws and 630,406
versus 520,206 median triangles. West Office submitted 1,047 versus 1,029
draws, while its p95 CPU duration rose from 57.1 to 85.8 ms.
[Paired nine-shot results](../../generated/catalog-lod-review/trailer-comparison.json)

An instrumented traversal spent 21.9% of sampled wall time inside the
editable packet's geometry LOD frame function, including descendants.
The canonical mesh count visited for group bounds rose from 19,822 to
36,910. Each frame transformed all eight corners of their boxes, including
untouched meshes whose vertices already use world coordinates. The renderer
now unions those boxes directly and continues to transform edited or
reparented meshes. [Sampled CPU stacks](../../generated/catalog-lod-review/trailer-cpu-summary.json)

With only that bounds change applied to the frozen viewer, the revised
catalog reached **10.75 FPS warm** and **10.67 FPS on first traversal**.
West Office reached 27.10 FPS warm, the aerial shot 3.77 FPS and first-person
movement 6.81 FPS. The aerial view still submitted roughly 24,100 draws
per frame. [Revised viewer and catalog](../../generated/catalog-lod-review/trailer-bounds.json)

| Studio High, nine shots | Previous catalog | Revised catalog |
| --- | ---: | ---: |
| Archived viewer, first / warm FPS | 9.30 / 9.23 | 7.09 / 7.20 |
| Bounds optimization, first / warm FPS | 11.99 / 12.45 | 10.67 / 10.75 |

On the updated viewer the revised catalog was 13.7% slower over the full warm
route, while the aerial shot improved from 3.42 to 3.77 FPS. West Office went
from 33.73 to 27.10 FPS. The draft still retains 68,073 meshes across all
levels, up from 52,615. Runtime level management and submission costs remain
material even where only one level is visible. The combined change improved
warm throughput by 16.5% over the original setup. Each condition has one warm
traversal, and this comparison covers the editable trailer. The published
game and the 60 FPS target require separate verification.
[All four matched runs](../../generated/catalog-lod-review/trailer-final.json)

## Follow-up plan

1. Expose the resident geometry and material levels as independent Studio
   views. Check level changes and restoration through editable packets and
   published glTF on both backends. Keep overview pages and meshes without
   a reported level distinguishable.
2. Use the editable Stoa packet to measure the cost of reapplying an
   unchanged geometry selection. Preserve canonical picking, shadow passes,
   assembly handoff and live placement edits. Replay the same uncapped
   nine-shot High route with a matched viewer and unchanged packet.
3. Check editable WebGPU material overrides against the displayed level.
   Exercise a near/far/return transition using real material bindings and
   retain source-program behavior for any unsupported alternative.
4. On the longest industrial factory walls, join continuous horizontal profiles
   within an uninterrupted run at LOD2. Compare both closer levels, openings,
   collision and the actual trailer camera before accepting the edit.

The visibility change leaves an unchanged selection alone. Across all 21 Stoa
camera keyframes, the revised selector produced the same visibility hash for
68,823 meshes and batches. Mean camera selection time fell from 7.70 to
6.04 ms; restoring a canonical shadow view and reselecting camera geometry
took 8.32 ms versus 9.18 ms. [CPU comparison](../../generated/editable-lod-perf/plan.md)

Studio's published test scene displayed geometry levels 0, 1 and 2 on WebGL
and WebGPU. A real zoom on an editable WebGPU material switched the lit panel
from red to green and back to the original red, while the material view showed
the corresponding 0, 1 and 0 colors. Unsupported custom shader variants retain
the canonical binding. [Published WebGPU](../../generated/lod-visual-review/published-webgpu.json) · [Published WebGL](../../generated/lod-visual-review/published-webgl.json) · [Editable WebGPU material check](../../generated/lod-debug-review/editable-material/webgpu.json)

The Stoa overview shows which parts of one building draw at different levels.
The fire escapes are blue (LOD0), the upper window bands are cyan (LOD1), and
parts of the perimeter are green (LOD2). Gray means the renderer has no
geometry level to report for that surface. [Geometry view](../../generated/lod-visual-review/stoa-webgpu-geometry.png) · [Same camera with ordinary shading](../../generated/lod-visual-review/stoa-webgpu-normal.png)

At 38 m the two 62 m upper factory walls now draw seven uninterrupted girts
and flashings per wall. Each wall drops from 556 to 241 authored surfaces and
from 5,424 to 1,344 triangles at LOD2. Both closer meshes are identical to
their controls. The compiled project retains all 1,036 collider meshes and
29 openings. [Native and packet comparison](../../generated/lod-visual-review/factory-wall/README.md)

### Uncapped follow-up on the Stoa trailer

All four conditions used the same nine-shot editable trailer, assets, saved
post-processing and 1920 × 1080 Studio High profile on the RTX 5060 Ti.
The diagnostic view was off. The desktop GPU lock serialized the runs. Chrome
reported frame-rate limiting and GPU vsync disabled. Each condition has one
first and one warm traversal. [Per-shot measurements](../../generated/lod-visual-review/timing-summary.json)

| Viewer and packet | First FPS | Warm FPS | Aerial median draws |
| --- | ---: | ---: | ---: |
| Previous viewer and packet | 10.42 | 11.09 | 24,049 |
| Only the visibility selector changed | 10.86 | 11.50 | 24,097 |
| Same selector build with revised walls | 10.50 | 11.08 | 23,311 |
| Current Studio build with revised walls | 10.77 | 11.63 | 23,334 |

On the matched selector build, the wall revision removed 786 median aerial
draws. The warm aerial shot went from 3.91 to 4.10 FPS, while warm
whole-route throughput fell from 11.50 to 11.08 FPS in these single runs.
The current build includes other shared renderer changes. Its warm office
shot reached 28.53 FPS, first-person movement 7.60 FPS and the aerial shot
4.19 FPS. Aerial CPU p95 was 259 ms and GPU p95 was 15.8 ms. The current
editable trailer remains well below the 60 FPS goal.

### Next draw-call experiment

In the bird's-eye control, the profiler saw 104 visible copies of one
chair-back top face across 104 draws. Its largest compatible group was one.
The editable packet path can allocate a distinct geometry and material object
for each placed mesh, and either identity splits the profiler's groups. This
receipt leaves the actual lighting and material differences unresolved.
[Control receipt](../../generated/lod-visual-review/timing-control.json) · [Draw accounting](../../adapters/three/src/drawDiagnostics.ts)

For a batching pilot, retain each placement's camera selection and compact its
chosen opaque, rigid geometry into spatial batches using the local mesh,
vertex attributes and effective material binding. Compare lightmap charts,
texture and UV channel, tint and shadow state, and record what splits each
partition. Preserve instance-to-placement lookup for editing and picking.
At the same camera, all 104 occurrences should remain visible with one draw
per eligible partition. Verify a single-chair edit, near/far/return movement,
matched lighting and canonical shadow coverage before comparing CPU p95 and
uncapped nine-shot throughput.

### Finished meeting furniture and material LOD

The finished native glTF witness contains two Stoa meeting tables with four Opal swivel chairs each. At geometry LOD1, each set has 168 visible primitives. Every primitive still has three authored material renditions with screen-coverage thresholds of 0.24, 0.06 and 0. The renderer selects a material using the individual primitive's world bounds. A front face and an end cap can therefore use different finishes at the same camera position. [Published selector](../../adapters/three/src/declaredLods.ts) · [Editable selector](../../browser/renderer/packet-material-lods.ts)

| Geometry LOD1 partition count | North set | South set |
| --- | ---: | ---: |
| Distinct complete material bindings across the set | 121 | 130 |
| Bindings separated by source owner | 136 | 139 |
| Bindings preserving each independent selector's bounds | 168 | 168 |

The counts match after removing material names, resolving texture samplers, decoding PNGs and comparing the channels each opaque material samples. Uniform textures were compared by value independent of their dimensions. Across the witness, only eight of 1,220 sampled image-and-role pairs were uniform. Every primitive's chain still contained distinct bindings. Per set, 118 primitives use the live reflection probe, 14 use distance-dependent pigment, and 36 use ordinary PBR. The bound and material differences persist for the ordinary PBR surfaces too. This establishes static draw compatibility. Two primitives with different bounds can still happen to select the same level during a particular frame. [Reproducible binding inventory](../../generated/table-set-lod/finished-material-bindings.mjs) · [Frozen witness results](../../generated/table-set-lod/finished-material-bindings.json)

For this pair the compiler retains the original child draws and texture selectors. A future runtime experiment could evaluate the existing selectors, then submit only the currently compatible primitives together. If every primitive happened to choose the coarsest material, source-owner and finish partitions alone would leave 133 north and 136 south draws before other pass constraints. Investigate the cost of building those lists against the remaining draw savings. Preserve each surface's physical UVs, normal maps, probe and pigment behavior when considering atlas or shader changes.

### Factory wall elevations and exterior material reuse

Industrial factory wall runs use a closed elevation panel at geometry LOD3, starting at 80 m. Its three face groups distinguish the exterior coating and plinth, the interior girts, and the exposed ends. A 62 m Stoa upper wall drops from 241 submissions and 1,344 triangles at LOD2 to three submissions and 12 triangles. The 12.5 m service wall in the same test drops from 97 submissions and 1,460 triangles to the same terminal cost. Editing the run dimensions or finish regenerates the elevation. [Factory wall ItemSpec](../../crates/engine/src/studiospec/assets/industrial/factory-wall-run.geometry.json) · [Elevation finish](../../crates/engine/src/materialspec/assets/industrial/factory-elevation.material.ts)

On the RTX 5060 Ti, the published WebGPU viewer drew the two walls from the exterior, interior and an oblique angle in seven calls and 25 triangles, including the common fullscreen pass. The previous far level used 339 calls and 2,805 triangles from all three angles. The silhouettes had matching image bounds, and the oblique review shows where distant specular glare disappears. The close captures matched pixel for pixel. The two canonical collision bodies matched byte for byte. The map contains 36 uses of this catalog wall. Camera position determines how many qualify in a given frame. [Matched views](../../generated/far-wall-run/matched-facades.png) · [Runtime counters](../../generated/far-wall-run/views.json) · [Collision](../../generated/far-wall-run/collision-parity.json) · [Placement inventory](../../generated/far-wall-run/map-inventory.json)

The packed Tokyo exterior sample contained 1,872 primitives with 680 distinct material signatures after comparing sampled texture channels. Ignoring only edge glint would reduce that count to 636. All 44 differences came from spatial masks, coverage or distances around features such as the Dark Ribbon mullions and rooftop vent hoods. The factory wall pair showed no such reduction. A separate controlled Tokyo contact-grime pair changed baked base color on nine of 22 matched primitives and retained 18 material IDs in both exports. Reusing distinct authored masks requires a way to preserve which texels each surface samples, such as atlas coordinates per instance. [Exterior binding audit](../../generated/far-wall-run/exterior-materials.json) · [Reproduce the audit](../../generated/far-wall-run/exterior-materials.mjs)

## Verification

For this follow-up, 52 focused LOD checks, six geometry-page checks,
TypeScript and both render-smoke backends passed. The milestone run stopped
at existing Rust formatting differences across the shared checkout.
[LOD checks](../../generated/lod-visual-review/lod-tests.log) · [Geometry-page checks](../../generated/lod-visual-review/geometry-pages.log) · [WebGPU and WebGL smoke receipt](../../generated/render-smoke/run-WqUEf4/receipt.json) · [Milestone log](../../generated/lod-visual-review/milestone.log)

Focused native checks covered catalog validation, material projects, independent
themes, seamed receiver flags, item scenes, building openings and foliage.
The TypeScript, Wasm compiler and architecture boundary checks passed. The
compact baked scene rendered on both WebGPU and WebGL in a fresh build of the
updated viewer. All 19 packet LOD and placement tests passed, including mesh
and parent movement, reparenting, manual matrices, geometry edits and batch
bounds during an instance move. The test registration check passed.
The milestone suite stopped at its first check,
repository-wide Rust formatting, in the shared working tree.
[Render smoke receipt](../../generated/render-smoke/run-0Eiihu/receipt.json) · [Packet and placement tests](../../generated/catalog-lod-review/bounds-tests.log) · [Milestone check](../../generated/catalog-lod-review/milestone-check.log)
