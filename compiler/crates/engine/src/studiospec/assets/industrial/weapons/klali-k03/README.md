# Klali K-03

An original near-future bayonet knife for Klali, built as an ItemSpec game prop
from concept Option C (clip-point bayonet). It belongs to the K-09 pistol and
K-24 rifle family and shares their finish. The item, its GLB and finish companions, and the editable modeling originals
live together in `@standard/industrial/weapons/klali-k03/`. Loading the item does not require Klali,
LevelSpec, Blender or the modeling harness.

`@standard/industrial/weapons/klali-k03/klali-k03.geometry.json` binds `k03.glb` to `k03-finish.material.ts`. This is the
family finish, with its satin-wear falloff re-centred on the knife's length.
These remain editable finish parameters:

- handle color;
- blade color;
- shallow brush relief.

The finish keeps:

- the subtle cool and warm pigment drift;
- lengthwise brush normals along each part's UV U;
- the fine molded grain on the polymer;
- satin wear toward the point and the butt cap;
- raised molded dots on the grip panel, drawn in metric UV space.

Collision is explicitly `none`.

`k03.blend` is the editable geometry source. `build-k03.py` rebuilds the mesh and
editable source without sibling-project dependencies; it imports only the family
module `../klali_family.py`. From the SuperSpec root, using Blender 4.5:

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' --background --factory-startup --threads 1 --python crates/engine/src/studiospec/assets/industrial/weapons/klali-k03/build-k03.py -- generated/klali-k03/rebuilt
```

Clean rebuilds produce a byte-identical GLB, with or without `--threads 1`.
Review regenerated geometry before replacing the source artifacts; the frozen GLB
is the delivery source.

### Tokyo Y2K variant

`@standard/tokyo-y2k/weapons/klali-k03-y2k.geometry.json` is the Tokyo Y2K variant of
the [family standard](../README.md#3-tokyo-y2k-variant). It binds `k03-y2k.glb` in
the same folder to this folder's finish by its full catalog key. Its slots,
parameters, seeds and attachments match the standard item, except for these:

- **Slot 2, the blade:** white ceramic. The `bladeColor` default is `#ecebe6`, with
  roughness 0.35, metalness 0, edge polish 0.1 and stipple 0.12.
- **Slot 6, the edge band:** the ceramic edge, tint linear [0.88, 0.875, 0.85],
  roughness 0.3, metalness 0 and edge polish 0.15.

The geometry differs from the standard build in three places:

- **Spine and ricasso bottom:** the 0.5 chamfers become a true R1.0 round, in three
  30° rows. The cutting edge, the swedge and the plunge stay sharp.
- **Handle grooves:** the six slanted 3.0 × 11.42 grooves become upright pills,
  3.0 × 12.06 (`pill_for_slot`). Their count, pitch, centre, open area and depth are
  unchanged.
- **Jimping:** the six slanted notches become upright U-notches, 1.5 wide with a
  semicircular floor. They keep their centre and open area, so they run 1.36 deep
  instead of 1.2.

The guard, the release pill, the T-slot, the latch window, the fuller and the
lanyard hole are unchanged. The handle already has an R8/R9 section and R4 front
corners, so it gets no further rounds. Rebuild the variant, then copy
`generated/klali-k03/y2k/k03-y2k.glb` to `crates/engine/src/studiospec/assets/tokyo-y2k/weapons/`:

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' --background --factory-startup --threads 1 --python crates/engine/src/studiospec/assets/industrial/weapons/klali-k03/build-k03.py -- generated/klali-k03/y2k --variant y2k
```

The Y2K build writes no `.blend`. Its editable source is this script with the
variant switch. The Y2K GLB has 14,390 triangles in the same 10 primitives.

Conventions:

- **Tangents:** the build script computes them itself, as on the K-09 and K-24.
- **UVs:** U follows each part's long direction at 0.25 m per tile.
- **Axes:** Blender authoring uses meters and Z-up, with the point toward +X and
  the left flank toward +Y.
- **Origin:** the guard's rear face on the handle axis, which is the index
  finger's station.
- **Export:** GLB export uses glTF's Y-up convention, which the importer adapts
  to the shared model.

| GLB slot | Finish |
| --- | --- |
| 0 | Polymer handle |
| 1 | Grip panel (molded dots) |
| 2 | Satin blade flats and grind |
| 3 | Dark controls and hardware: release pill, hex screw, latch tooth |
| 4 | Dark guard metal and muzzle ring (the K-24 muzzle-device finish) |
| 5 | Etched blade markings |
| 6 | Edge band, the brightest blade tone |
| 7 | Recess shadow: groove floors, release pocket, jimping notches, T-slot, latch window, counterbore, lanyard bore |
| 8 | Butt cap (darker satin steel) |
| 9 | Grip emblem, the quieter family grip mark |

## Design

The design follows the concept's side view:

- a 175 mm clip-point blade, 5.5 mm stock and 34 mm deep, with a saber grind;
- a visible 2.6 mm edge-bevel band, a stepped fuller and thumb jimping;
- a 10 mm crossguard with a 28 mm muzzle ring and a 22 mm bore;
- a 125 mm family handle: a dotted grip panel, a slanted groove cluster, a
  release pill and hex hardware;
- a butt cap with a T-slot and a lanyard hole.

Widths and sections follow real service bayonets and fighting knives: a handle of
26 × 34 mm with a 105 mm girth. A family scale audit checked the handle against
the same adult hand as the K-09 and K-24 grips.

### Departures from the concept

These are user-approved or derived from the concept's own geometry:

- the plunge is a constant 1.0 mm band, and the sharp edge ends at it;
- small markings are enlarged to 2.6 mm so that strokes and counters stay at
  least 0.4 mm wide;
- the ring keeps 1 mm side-view rounds, because its front view governs.

### Mechanism and datums

The exterior follows a drawn construction:

- **Blade and tang:** one steel part. The tang runs full length through the
  guard and the overmolded handle.
- **Guard and ring:** one casting, brazed onto the tang.
- **Latch:** the two release pills form one crossbolt through a slot on the
  tang's neutral axis. Pressing it lifts a spring-loaded lever whose upturned
  end is the latch tooth in the T-slot. The tooth's rear face and the window's
  aft wall are arcs about the lever pivot, so the tooth drops 1.97 mm without
  touching them.
- **Butt cap:** held by a binding screw through the cap and tang.

Every edge sits on a datum: the blade axis, the spine, the centre plane, or the
family 20.38° and 22° angles. Ambidextrous parts are mirrored.

### Bayonet fit

The K-03 is a bayonet-style knife that does **not** mount on the K-24. This is
the user's decision. Mounting would need three changes to the rifle:

- a 21.8 mm muzzle device standing about 129 mm proud of the fore-end;
- a T-lug;
- about 61 mm more barrel.

The ring and T-slot are drawn to a real mounting geometry, so a future rifle can
take the knife.

## Attachments and animation

The knife has no reload, so no moving parts are split out. The latch lever,
spring and pins are hidden and not modeled.

The item declares these attachments for Klali's draw and slash animations, in
item space (meters, Z-up):

| Attachment | Where | Direction |
| --- | --- | --- |
| `grip` | the hand point on the handle axis | down, toward the edge |
| `tip` | the point | forward |
| `guard` | exposed guard metal on the front face | forward |
| `ring` | the muzzle-ring front face on its bore axis | forward |
| `lanyard` | the lanyard hole | across the cap |

The modeling harness keeps a resampled edge polyline for slash trails.

## Detail and level of detail

This is the full-detail LOD0: 13,738 triangles in 10 primitives. No lower levels
are declared yet. The topology review's LoD plan:

| Level | Triangles | Primitives | Simplification |
| --- | --- | --- | --- |
| LOD1 | about 4.5–5.5k | about 10 | markings, jimping and panel walls move into the finish; the fuller becomes a single step; round parts get fewer rows |
| LOD2 | about 600–900 | at most 5 | — |

## Validation

Native and Wasm ItemSpec validation covers:

- the actual material-bound asset and its decoded export geometry;
- texture-pixel agreement;
- glTF validation;
- that nothing exports as emission;
- a finish edit that preserves geometry.

The modeling harness's `projects/klali-knife` archives the authoring record:

- the concept and the reference packet;
- the multi-direction mechanism drawings;
- three revisions;
- independent fidelity, topology, and mechanism and industrial-design reviews;
- a narrow verification;
- saved-mesh diagnostics.

These are authoring evidence, not dependencies of this item.
