# Indoor and outdoor draw grouping

Status: research and proposal, 2026-12-07. Nothing here is built. It extends
[the draw plan](draw-plan.md) and has to stay compatible with
[GPU-driven drawing](gpu-driven-instancing.md).

## The idea

Outdoors, coarse grouping pays: whole buildings or blocks become one far
stand-in, which cuts submissions where most of a view is distant geometry.
Indoors it backfires: a group that spans a wall is drawn whenever one pixel of
it is visible, so walls stop hiding anything. AML already knows a lot about
which parts of a map are enclosed, so the compiler can choose the grouping per
region. Where nothing says, use the conservative rule: no far clusters, which
is today's default.

## What other engines do

- **Unreal (World Partition HLOD).** HLODs are built per layer and per cell.
  Epic's own UEFN guidance recommends excluding indoor assets (furniture,
  indoor walls, interior floors) from HLOD generation and keeping the building
  shell in it. Exclusion is per actor (`Include Component in HLOD`,
  `Exclude from HLOD Levels`), so authors state it. The default layer matters:
  an actor with no layer is silently left out.
  [World Partition HLOD](https://dev.epicgames.com/documentation/unreal-engine/world-partition-hierarchical-level-of-detail-in-unreal-engine),
  [UEFN streaming and HLODs](https://dev.epicgames.com/documentation/en-us/uefn/streaming-and-hlods-in-unreal-editor-for-fortnite),
  [Houdini HLOD layers](https://www.sidefx.com/docs/houdini/unreal/worldpartition/hlodlayers.html)
- **Godot 3 (rooms and portals).** The level is split by hand into rooms and
  portals, and `RoomGroup`'s stated main use is separating indoor from outdoor.
  A house can sit inside an outdoor "terrain room" with exit portals. Entering
  or leaving the outdoor group is also the hook to switch outdoor lights and
  effects off indoors. The cost is manual partitioning, and Godot 4 dropped the
  system. [Advanced room and portal usage](https://docs.godotengine.org/en/3.6/tutorials/3d/portals/advanced_room_and_portal_usage.html)
- **Source (visleafs, areaportals, viscluster).** `func_areaportal` closes
  visibility between areas at doorways, and props behind it draw only if seen
  through the portal's frustum. `func_viscluster` declares big open areas as
  mutually visible to save compile time, at a runtime cost. So the split is
  again explicit: open areas are coarse, enclosed areas are cut at openings.
  [Areaportal](https://developer.valvesoftware.com/wiki/Areaportal),
  [func_viscluster](https://developer.valvesoftware.com/wiki/Func_viscluster),
  [Visibility optimization](https://developer.valvesoftware.com/wiki/Visibility_optimization)
- **Unity (baked occlusion).** Unity's own docs say occlusion culling pays
  mainly when the frame is GPU-bound by overdraw, and best in small rooms
  joined by corridors. Its CPU cost can cancel the gain elsewhere. Static
  batches can still be culled per original object, because a batch keeps its
  members' ranges.
  [Unity occlusion culling](https://docs.unity.com/en-us/engine/6000.0/manual/cameras/occlusion-culling/occlusion-culling),
  [Best practices](https://unity.com/blog/engine-platform/occlusion-culling-best-practices-unity-4-3)
- **GPU-driven pipelines (Assassin's Creed Unity).** Objects keep their
  identity; culling runs per instance and then per cluster of triangles on the
  GPU, so grouping no longer has to trade culling for draw count. That removed
  1–2 orders of magnitude of draw calls.
  [Aaltonen and Haar, SIGGRAPH 2015](https://advances.realtimerendering.com/s2015/aaltonenhaar_siggraph2015_combined_final_footer_220dpi.pdf)

What they share:

1. The indoor/outdoor split is decided offline and stored, not detected per
   frame. The camera crossing a door does not change a mode. Each region simply
   carries the grouping that suits it.
2. Authors state it, or a tool derives it and authors can override it. Nobody
   relies on a runtime guess.
3. The building shell belongs to the outside, and the contents belong to the
   inside.
4. Coarse stand-ins and occlusion do not mix unless the stand-in keeps its
   members' ranges (Unity's static batches, GPU-driven tables). Our far
   clusters do not, which is why they lost culling on Stoa.

## What SuperSpec has today

- `superspec_model::draw_plan` merges compatible static draws per 16 m cell,
  and named groups per 64 m box. Far clusters (64 m, 256 m) exist but are off
  (`Options::cluster_tiers = 0`) since they were slower on the Stoa trailer.
- `CityVisibility` has a software occlusion buffer (80×48). The published-world
  occlusion paths (`publishedLodLeafOcclusion`, `publishedCanonicalLodOcclusion`)
  are options; check which are on in each tier before measuring.
- Sources that say "indoors":
  - LightingSpec `VolumeKind::Interior`: "an enclosed space: sky reaches it
    only through openings". It shapes probes today, and only test fixtures
    author it.
  - BuildingSpec `<interior>` and `<room>`: building-local footprints and
    ceiling heights, so exact room boxes, plus `<join>` (one open area) and
    `<door>`/`<window>` openings. BuildingSpec already fits reflection
    captures to joined room outlines (`buildingspec/interior/reflections.rs`).
  - AML `<room>`, `<zone>`, `<volume>` with a `role`.
  - Shelter: `lighting::probe_plan::sheltered_receivers` finds draws under a
    thin wide roof. The lightmap baker also knows each receiver's sky
    visibility.
- The renderer is CPU-bound per draw on Stoa (GPU 5.9 ms against a 50–63 ms
  frame). So any split that adds draws has to remove more through culling than
  it adds, or wait for GPU-driven drawing.

## Proposal

### 1. One enclosure per placement

The plan gives every visible placement an **enclosure**:

| Value | Meaning |
| --- | --- |
| `interior:<id>` | Inside one enclosed space. Joined rooms share one id. |
| `exterior` | Outside, including building shells, roofs and façades. |
| `unknown` | Nothing says. Treated as today. |

Sources, highest first:

1. An explicit AML attribute, inherited by children like `batch`:
   `enclosure="interior"`, `enclosure="exterior"`, or `enclosure="name"` to
   join an interior by name. Generators write it on the nodes they emit.
2. BuildingSpec rooms. Contents generated for a room (casework, furniture,
   inward finishes, ceiling panels) take that room's id, with joined rooms
   merged. Shell and façade nodes take `exterior`. The generator knows this
   when it emits the node, so it writes the attribute rather than leaving it
   to a box test.
3. LightingSpec `interior` volumes and AML `<room>`/`<zone>` boxes. A placement
   whose bounds lie at least, say, 90% inside one volume takes that volume.
   This covers hand-authored maps such as the Y2K rooms and the washroom.
4. Otherwise `unknown`. An automatic shelter or sky-visibility guess is a later
   option (stage 4), and only as a report, never as an automatic change to
   grouping.

Glass, doors and windows in an opening between two spaces take the side whose
generator owns them: the façade owns exterior slots, the room owns interior
doors. A placement that straddles two volumes with no stated owner is
`unknown`. The plan reports it, so the straddle is visible rather than guessed.

Portable records: the enclosure value travels on the plan's group
(`superspec_types::draw::DrawGroup`), and the room list with boxes and openings
goes in the plan summary. Both are plain data, so native and Wasm see the same
plan.

### 2. Planner rules per enclosure

- **Compatibility.** Enclosure joins the existing merge key, beside cell and
  authored group. Nothing merges across a wall between two rooms, or between
  a room and the outside. This rule matters most, since today's 16 m cell
  happily merges two rooms and the corridor between them.
- **Interior cells.** Inside a room, the room replaces the 16 m grid, the same
  way a named group's box does. Rooms larger than the group box (64 m) fall
  back to the grid inside the room. A small room then costs one draw per
  material, as it does now, while a 16 m cell spanning three rooms costs three
  draws per shared material instead of one. The plan summary reports that added
  cost.
- **Far clusters.** Only `exterior` placements can join a cluster. Interior
  contents are left out, so a building's far stand-in is its shell. At that
  distance the contents show only through glazing, so they need their own
  far rule: drop them past a distance, or keep their farthest level. Decide by
  measurement.
- **`unknown`.** Behaves exactly as today. With clusters off by default,
  nothing changes for maps that state nothing.

### 3. Runtime

There is no indoor/outdoor mode switch. The plan already places each group
spatially, so:

- inside a room, the camera sees fine groups that the room's walls and the
  occlusion buffer can hide, plus exterior groups (and clusters, if on)
  through windows;
- outside, the camera sees exterior groups and clusters, and the interior
  groups behind façades are occluded or out of the frustum.

The plan's room list also gives the runtime cheap wins later, independent of
grouping. These are not part of this plan:

- **Room-first culling.** If the camera is in room A, skip every interior
  group of rooms with no opening facing the view. It is a coarse portal test
  using BuildingSpec's `<door>`/`<window>` records.
- **Indoor effects.** Godot's RoomGroup hook: outdoor-only lights, rain or fog
  switched by the camera's enclosure. Interior probes already use the same
  volumes.

### 4. With GPU-driven drawing

[GPU-driven drawing](gpu-driven-instancing.md) keeps objects as rows in one
table and makes a draw cost almost nothing per member, the AC Unity approach.
Once that lands:

- Merging in world space matters much less, and far clusters may be retired
  as that plan already says.
- The enclosure still matters, for culling: per-room visible lists,
  room-first rejection, and occlusion by room. Build the enclosure as plan
  data now and it moves over unchanged. The grouping rules in step 2 are the
  part that may be temporary.

So the order should put the classification first, since it survives either
renderer, and the grouping change second.

## Stages

Each stage is measured on the published tiers through Super Render, with
CPU and GPU time split, per [the draw plan's](draw-plan.md) measuring rules.
Scenes: the [lighting benchmark set](../performance/y2k-rooms-and-stoa.md)
(four Y2K rooms, courtyard, Stoa trailer) and the washroom.

1. **Classify and report.** Compute the enclosure for every placement, and
   add to the plan summary: placements and draws per enclosure, straddlers,
   and the draws that today merge across enclosures. No grouping change. Done
   when the Y2K rooms, washroom and a BuildingSpec `<interior>` fixture report
   the rooms an author would draw, and straddlers are listed with their source
   node.
2. **Split by enclosure.** Add enclosure to the merge key and use room boxes
   as interior cells. Measure draws and frame time, inside and outside, with
   and without occlusion on. Keep it if inside views gain from culling and
   outside views lose nothing. If it only adds draws (CPU-bound), record that
   and hold it for GPU-driven drawing.
3. **Exterior-only clusters.** Re-run the cluster tiers with interior
   contents excluded, on the courtyard (where clusters won overhead) and
   Stoa (where they lost). Turn clusters on by default only if Stoa no longer
   regresses. Otherwise keep them off and say why in the draw plan.
4. **Suggested enclosures.** Report placements that sky visibility and
   shelter mark as enclosed but no author stated, as authoring hints. Whether
   they ever apply automatically is a separate decision, made from stage 2
   numbers.

## Open questions

- **Open-air rooms.** A roofless courtyard inside a building, or an arcade.
  It is probably `exterior` with an authored `enclosure` override when walls
  hide enough to matter. Is there a case where it should be interior?
- **Interior contents seen from far through glazing.** Drop them, keep their
  last level, or bake them into the façade's glazing as an interior-mapping
  material? The third option is the usual open-world answer and would make
  exterior-only clusters lossless at range.
- **Shadows.** Indoor groups cast into the sun's cascades only through
  openings. Could enclosure drop interior groups from the sun shadow pass
  outright? That is a separate measurement, possibly a bigger win than draw
  grouping.
- **How large a room before the grid takes over.** It is 64 m to match named
  groups, but a warehouse hall might want the grid at 16 m.
- **The Klali trailer map.** It has not been re-exported with a plan. Which of
  its interiors carry BuildingSpec rooms, and which would need authored
  `enclosure`?
