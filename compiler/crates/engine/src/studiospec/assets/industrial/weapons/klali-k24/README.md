# Klali K-24

**Version 0.3**: v0.2 with clean surfaces and round hardware. v0.2 brought r15 onto
the Klali family standard (`../README.md`, `../klali_family.py`). The grip is the
shared KG-22 module and the trigger, guard and common controls follow the controls
standard KC-1. A Tokyo Y2K variant ships beside it. This is still LOD0 only. Open
review items from v0.1 are recorded in the harness's `projects/klali-k24/reviews/`.

v0.3 changes, in both variants:

- **No coincident surfaces.** Nothing sits within 0.25 mm of a parallel face that
  it overlaps, so nothing flickers in the distance:
  - The sights rise straight from the top flat instead of standing on a 0.05 mm
    strip.
  - Screws and pin heads sit in pockets of their own outline, with no host face
    under them. The end-plate screws seat on a dark pocket floor, which is the
    floor of their socket.
  - The polymer markings stand 0.45 mm proud with walls, up from 0.12–0.15.
  - The butt pad's base, the rubber pad and the stock now butt against each other
    instead of overlapping.
  - Several hidden parts are moved clear: the charger link, the magazine body's
    end inside the pad, the extractor claw and the case bodies seen in the
    windows.
  - The magazine release's land is a pocket at least 0.5 mm deep.
- **Round hardware.** These are now true circles with 32 segments, at their old
  nominal size:
  - the bolt release, D12.4, and its fence;
  - the sight clamp nuts and heads, D9 and D6;
  - both cross-bolt heads, D7;
  - the socket-screw heads, which were octagons;
  - the pin heads and pin ends, which had 12 segments;
  - the QD cups and the bolt bores.

  The peep ring and the dust-cover bump have 24 segments. The screws keep their
  hex drive sockets.
- **End plates.**
  - The rear screws are D4, 0.75 mm clear of both the stock collar and the split
    line. They were D5, 0.2 mm above the collar.
  - On the Y2K variant both split lines keep 1.0 mm of land inside the R2.5 end
    rounds, up from 0.7. Its rear screws are D3, because only 3.7 mm is left
    between the collar and the split.

An original near-future assault rifle for Klali, built as an ItemSpec game prop
from the `side-v02` side-view concept. It is the K-09 pistol's sibling and shares
its finish. The item, its GLB and finish companions, and the editable modeling originals
live together in `@standard/industrial/weapons/klali-k24/`.
Loading the item does not require Klali, LevelSpec, Blender or the modeling
harness.

`@standard/industrial/weapons/klali-k24/klali-k24.geometry.json` binds `k24.glb` to `k24-finish.material.ts`. The finish is
the K-09 finish, with the satin-wear falloff re-centred on the rifle's length.
Frame, upper and stock colors, indicator glow and shallow brush relief remain
editable finish parameters. The finish provides:

- subtle cool and warm pigment drift;
- lengthwise brush normals along each part's UV U;
- a fine molded grain on the polymer;
- satin wear on bevels toward the muzzle and the butt;
- raised molded dots on the grip panels, the support-hand panel and the magazine
  panel, drawn in metric UV space.

Collision is explicitly `none`.

`k24.blend` is the editable geometry source. Significant exterior parts are named
separately; small hardware that shares a finish is merged into one object per
region to keep the draw calls down. The continuous molded lower, magazine well,
guard and grip share one closed surface. Blender's base palette is for modeling
review only; the production finish is authored in MaterialSpec.

`build-k24.py` rebuilds the mesh and editable source without sibling-project
dependencies. From the SuperSpec root, using Blender 4.5:

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' --background --factory-startup --threads 1 --python crates/engine/src/studiospec/assets/industrial/weapons/klali-k24/build-k24.py -- generated/klali-k24/rebuilt
```

The script imports the family module from the parent `weapons/` folder and writes no
`__pycache__`. Clean rebuilds with `--threads 1` produce a byte-identical GLB. Review regenerated geometry before
replacing the source artifacts; the frozen GLB is the delivery source.

- **Tangents:** the build script computes them itself, because Blender's exported
  MikkTSpace tangents were not byte-stable between builds. They agree with
  MikkTSpace in handedness on every vertex.
- **UVs:** U follows each part's long direction at 0.25 m per tile.
- **Axes:** Blender authoring uses meters and Z-up, with the muzzle toward +X and
  the left flank toward +Y. GLB export uses glTF's Y-up convention, which the
  importer adapts to the shared model.

### Tokyo Y2K variant

`@standard/tokyo-y2k/weapons/klali-k24-y2k.geometry.json` binds `k24-y2k.glb`, built by the
same script, to this folder's finish by its catalog key. The light-grey upper housing
and fore-end (slot 2) become a molded white (`#ecebe6`, roughness 0.4, no metal);
everything else keeps its colour. The geometry differs only in its slots and edges:

- the slanted side grooves become upright pills of the same wall-to-wall width, pitch,
  centre and open area; the forward-assist notches and the M-LOK slots get full pill
  ends; the face-plate vents keep their 22° axis (it keeps them clear of the barrel
  pocket) with full pill ends;
- the housing's top chamfers become R4 rounds, the bottom ones R2 and the end breaks
  R2.5; the end-plate split lines move in to keep their land, and the rail numbers move
  from the right top shoulder onto the top flat beside the rail;
- the lower's molded edges go to R2.5 and the stock perimeter to R3;
- controls stay crisp, and the grip, sockets, nodes and slot order are the standard's.

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' --background --factory-startup --threads 1 --python crates/engine/src/studiospec/assets/industrial/weapons/klali-k24/build-k24.py -- generated/klali-k24/y2k --variant y2k
```

Copy `generated/klali-k24/y2k/k24-y2k.glb` to `crates/engine/src/studiospec/assets/tokyo-y2k/weapons/`.
The Y2K build writes no `.blend`: the editable source is this script and `k24.blend`.

| GLB slot | Finish |
| --- | --- |
| 0 | Molded polymer lower: receiver body, magazine well, trigger guard and the whole grip shell |
| 1 | Molded-dot surfaces: grip panel islands, rear wrap strips, backstrap face and grooves, stock texture panel, support-hand panel ahead of the magazine well |
| 2 | Mid-grey upper housing, fore-end and brass deflector |
| 3 | Dark controls and hardware: sights, sight screws, trigger, selectors, round bolt releases, pins, cross-bolts, screws, magazine release, charging handle, dust cover, stock latch |
| 4 | Satin metal muzzle device, jam nut, barrel and its shoulder ring, sling cups |
| 5 | Raised markings on the upper, including rail numbers |
| 6 | Status indicator lens (emissive) |
| 7 | Recess shadow: groove, rail and vent floors, ports, slots, bores, the magazine well opening |
| 8 | Darker recessed band under the housing |
| 9 | Raised markings on the polymer, including the magazine-well marking block |
| 10 | Heel cap (the family's slot-10 meaning, as on the K-09) |
| 11 | Fixed stock, end-plate collar and the butt pad's hard base |
| 12 | Ribbed rubber butt pad |
| 13 | Curved magazine body with spine ribs |
| 14 | Magazine base pad |
| 15 | Flush emblem inlay on the upper |
| 16 | Magazine dot panel (magazine tint with molded dots) |
| 17 | Brass cases of the magazine's top rounds and the cases behind its witness windows |
| 18 | Copper bullets of the magazine's top rounds |

## Design

The design follows the concept's true left side view:

- the near-rectangular upper housing and its fore-end seam;
- the two slanted groove clusters and the central stepped recess;
- the folded sights, controls and grip panel;
- the stock planes and the markings.

Widths, cross-sections and the unseen right, top, front and rear views follow
published proportions of modern 5.56 mm rifles and furniture: HK416, M4, FN SCAR-L,
CZ BREN 2, SIG MCX and Magpul MOE/CTR/PMAG. These give a 42 mm upper, 36 mm lower,
the family's 47 × 30 mm grip, a 16 mm trigger guard and a 26 mm magazine.

Where the concept conflicted with real ergonomics, real rifles win:

- **Trigger guard:** the family's 46 by 23 mm through-opening (KC-1), its rear wall
  parallel to the grip, over the lower's own molded bar.
- **Trigger:** the family's KT-1 shoe (see below).
- **Grip:** the family's KG-22 module (see below).
- **Barrel and muzzle cap:** resized.
- **Magazine:** a real 5.56 "dogleg". It runs straight below the well, then
  sweeps about 13° forward on concentric arcs. Its base pad is a constant 9.5 mm
  plate, square to the body. At the user's request it hangs 118.9 mm below the
  well lip, like a real 30-round magazine, which is 15 mm shorter than the
  concept's.
- **Grip (v0.2, KG-22):** the module every Klali gun shares, so that all read as one
  manufacturer's products and fit one adult hand:
  - a 22° axis with parallel front strap and backstrap, 47 deep and 30 wide, flat
    flanks with R8 front and R6 back corners (142 mm girth);
  - 88 mm from its datum G0 to the bottom of a separate 6 mm heel cap, square to
    the axis, with a 1.2 mm front finger lip;
  - 70 mm from the trigger face to the web, with the web as one R10 round into the
    beavertail;
  - the K-09-language dotted panel, wrap strip, six backstrap grooves at a 7 mm pitch,
    a parting line at 7 mm and the emblem, all on the module's datums.

  The front strap moved about 25 mm back from v0.1's 30° egg grip; the guard bar runs
  back to it with an R8 fillet. The grooves are notches in the side outline, so they
  cross the 18 mm backstrap face whole and run out on the R6 corners.
- **Controls (v0.2, KC-1):**
  - The trigger is a real shoe with a flat face, a short 22° toe hook, a blunt R1.8
    tip and a rear edge parallel to the grip. It is 7.8 wide, on a 6.0 blade, and
    pivots on its pin 16 mm above the trigger face.
  - The magazine release is a true-circle 10 mm button on a recessed seat in a round
    fence.
  - The pins are 3.6 mm round heads, the status lens a 12 × 2.2 pill and the
    webbing slot a 32 × 7 pill.
- **Charging-handle knob (r13):** a true D16 circle seen along its axis, as the
  user asked, with an 0.8 mm end chamfer and flutes. It replaced an oval knob.
  Every clearance along its path holds: at least 6.0 mm to the receiver.
- **Magazine and well (r13–r14):** the user found the magazines too simple. The
  part hidden inside the well now continues the exterior. It has:
  - spine and side ribs;
  - thick polymer feed lips;
  - the top three rounds, staggered, with rims, extractor grooves and ogives;
  - a catch notch with a lip, and rounds showing through the witness windows.

  The base pad has a release-tab dimple, a pull-loop slot and a retainer. With
  the magazine out (r15), the well shows:
  - a flared mouth, with polymer walls all the way up to the receiver;
  - the catch tip in a pocket in its left wall, and the bolt-catch leg;
  - the lit underside of the upper housing above, with a feed window and a 45°
    feed ramp through which the bolt carrier shows.

  It no longer reads as a dark hole.

### Mechanism and datums

The exterior follows a drawn internal layout: a short-stroke piston, a rotating
bolt with its recoil spring in the upper, a 30-round magazine, an AR-pattern
magazine catch, a bolt catch with a remote round release, and a trigger pack with
the hammer pin ahead of the trigger pin. External features sit where that
mechanism needs them:

- the right ejection port spans the bolt face and the case path;
- the selector lever pivots on a ring-marked hub, with a 30° throw whose
  stations clear the bolt release;
- the fire-control pins sit in one level row through the trigger's pivot, and the
  takedown pins share one height;
- the charging stem fits its slot, with a hold-open notch.

Every control, fastener and plate sits on a datum: the bore axis, the housing
top, the parting plane, the centre plane or the grip axis. Rows share one line,
repeated features have exact pitch, and ambidextrous parts are mirrored.

### Additions beyond the concept

- **Top:** a slotted rail band over the rear receiver, with rail numbers and a
  shallow sight channel ahead of it.
- **Housing:** end plates with split lines and socket screws.
- **Right side:**
  - a stepped ejection port, brass deflector and dust cover;
  - a non-reciprocating charging handle;
  - a magazine-well marking block;
  - an AR-pattern magazine release in a round fence;
  - a fore-end cross-bolt.
- **Underside:** a dotted support-hand panel ahead of the magazine well, M-LOK
  pattern slots and flush sling cups.
- **Lower:**
  - pivot and takedown pins;
  - a bordered fire selector with pictograms;
  - a round bolt release in a round fence;
  - ribs under the trigger guard;
  - the family grip described above, with its heel cap.
- **Magazine:** spine ribs, an over-insertion stop, witness windows following its
  arc, and a dot panel.
- **Muzzle and barrel:** a crowned muzzle device with ports, wrench flats and a
  jam nut; a barrel shoulder ring and thread relief; front-face vents.
- **Sights:** clamp hardware and screws, and a rear peep.
- **Stock:**
  - a flush collar with screws;
  - front and rear QD sockets;
  - a cheek-riser split with a release button;
  - a storage-door outline;
  - a ribbed butt pad and hard base;
  - a sling slot.
- **Graphics and indicator:** flush emblem inlays and a rear status indicator.


## Moving parts and attachments

The parts that animate for reloads and gunfire are separate nodes. Each origin
sits on its pivot, following Klali's gun-part conventions:

| Node | Part | Motion |
| --- | --- | --- |
| `magazine` | Magazine | Drops out along −Z. The part hidden inside the well is fully detailed (see Design), so the reload shows a real magazine. |
| `action` | Bolt carrier | Slides 85 mm, holding open at 66.5 mm. It is seen through the ejection port, with a dark receiver cavity behind it. |
| `trigger` | Trigger | Rotates 12° about +Y on its pin. The origin is the pin, `[-0.00325, 0, -0.033225]`; the Klali gun file must state this pivot, because it is not the box centre. |
| `dust_cover` | Dust cover | Hinges open 150°. |
| `charger` | Non-reciprocating charging handle | Slides back and drops into its notch. A hidden hook drives the carrier to hold-open. |

The item declares these attachments: `muzzle`, `eject`, `grip`, `support`,
`trigger`, `magazine`, `butt`, `sight-rear` and `sight-front`. ItemSpec export
currently flattens nodes. The modeling harness keeps the full moving-parts
record, including pivots, ranges and the charger-to-carrier drive, for the game
integration.

## Detail and level of detail

This is the full-detail LOD0: 57,781 triangles in 37 primitives (the Y2K variant
59,989). No lower levels
are declared yet. The modeling record lists the drop candidates and a proposed
plan for them, derived from the iPhone 17 Pro's pixel size. One more candidate:
the never-visible carrier internals and hidden magazine parts.

| Level | From | Triangles | Drops and simplification |
| --- | --- | --- | --- |
| LOD1 | about 1.5 m | about 11k | marking geometry and sub-millimeter reliefs; fewer segments on round parts |
| LOD2 | about 6 m | about 4k | parts smaller than about 25 mm; recesses flattened; about 8 primitives |

## Validation

Native and Wasm ItemSpec validation covers:

- the actual material-bound asset and its decoded export geometry;
- texture-pixel agreement and glTF validation;
- emissive export of the indicator;
- a finish edit that preserves geometry.

The modeling harness's `projects/klali-k24` archives the authoring record:

- the source concept and the reference packet;
- the mechanism schematics;
- fifteen revisions, including the family-grip design sheet and the user's
  knob, trigger and magazine feedback;
- independent fidelity, topology, and mechanism and industrial-design reviews;
- the meta-reviews of findings;
- saved-mesh diagnostics.

The review and generated delivery files are authoring evidence, not dependencies
of this item.
