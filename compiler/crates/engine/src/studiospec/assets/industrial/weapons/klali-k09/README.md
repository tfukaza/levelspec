# Klali K-09

**Version 0.2** (revision r16). It follows the Klali family standard in
[`../README.md`](../README.md): the KG-22 grip, the KC-1 controls and a Tokyo Y2K
variant. Version 0.1 (modeling-harness revision r15) was the first full-detail
release. Both versions are LOD0 only. Open review items are recorded in the
harness's `projects/klali-k09/reviews/`.

An original near-future compact pistol for Klali, built as an ItemSpec game prop
from the `side-v08` side-view concept. The item, its GLB and finish companions, and the editable modeling originals
live together in `@standard/industrial/weapons/klali-k09/`. Loading the item does not require Klali, LevelSpec,
Blender or the modeling harness.

`@standard/industrial/weapons/klali-k09/klali-k09.geometry.json` binds `k09.glb` to `k09-finish.material.ts`. Frame color,
upper color, indicator glow and shallow brush relief remain editable finish
parameters. The finish keeps subtle cool and warm pigment drift, lengthwise
brush normals along each part's UV U, a fine molded grain on the polymer, and
satin wear on bevels toward the muzzle and rear plate. The grip panels and
backstrap receive a staggered grid of raised molded dots, drawn in metric UV
space so the pitch stays physical. Collision is explicitly `none`.

`k09.blend` is the editable geometry source. Significant exterior parts are
named separately; the continuous molded frame, guard and grip share one closed
surface. Blender's base palette supports modeling review only; the production
finish is authored in MaterialSpec.

`build-k09.py` rebuilds the mesh and editable source without sibling-project
dependencies; it imports the family module `../klali_family.py`. From the SuperSpec
root, using Blender 4.5:

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' --background --factory-startup --threads 1 --python crates/engine/src/studiospec/assets/industrial/weapons/klali-k09/build-k09.py -- generated/klali-k09/rebuilt
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' --background --factory-startup --threads 1 --python crates/engine/src/studiospec/assets/industrial/weapons/klali-k09/build-k09.py -- generated/klali-k09/y2k --variant y2k
```

The first command writes `k09.glb` and `k09.blend`; the second writes `k09-y2k.glb`
(no `.blend`), which goes to `@standard/tokyo-y2k/weapons/`.

Clean single-threaded rebuilds produce a byte-identical GLB. With Blender's default threading, one tangent can vary in its last bit, so the script warns when `--threads 1` is missing. Review regenerated geometry before
replacing the source artifacts; the frozen GLB is the delivery source. UV U
follows each part's long direction at 0.25 m per tile. Blender authoring uses
meters and Z-up with the muzzle toward +X and the left flank toward +Y; GLB
export uses glTF's Y-up convention, which the importer adapts to the shared model.

| GLB slot | Finish |
| --- | --- |
| 0 | Molded polymer frame and guard |
| 1 | Grip panels, backstrap and rear wrap strips (molded dots) |
| 2 | Mid-grey upper housing (white in the Y2K item) |
| 3 | Dark controls, sights, trigger and pins |
| 4 | Satin metal: bore, crown, guide-rod face, barrel, the magazine's steel liner and feed lips, and the magazine catch's teeth |
| 5 | Raised markings on the upper |
| 6 | Status indicator lens (emissive) |
| 7 | Recess shadow: serration floors, cutouts, port and rail slots, and the top of the magazine-well shaft |
| 8 | Darker polymer band: the dust-cover band and the magazine-well walls |
| 9 | Raised markings on the polymer |
| 10 | Heel cap, magazine baseplate and magazine body |
| 11 | Flush emblem inlay on the upper |
| 12 | Brass cartridge cases and the brass behind the witness holes |
| 13 | Copper bullets in the magazine |

The design follows the concept's true left side view, including its
near-rectangular upper, slanted serrations, centre cutout, controls, grip panel
and markings. Widths, cross-sections and the unseen right, top, front and rear
views follow measured and published proportions of modern compact pistols
(Glock 19 Gen5, CZ P-10 C, FN 509, HK VP9, SIG P320 Compact, M&P9 2.0 Compact):
a 25.5 mm upper, 16.2 mm trigger guard with a flat front face, 7.8 mm trigger,
30 mm grip with a 32 mm magazine-well flare, controls that stand proud of the
frame, and a standard-pitch accessory rail. Where the concept conflicted with
real ergonomics, real pistols win. Since v0.2 the grip, guard and trigger are the
family's (below). Additions beyond
the concept include an underside accessory rail, a rounded-rectangle muzzle
recess, a stepped right-side ejection port, ambidextrous slide stop and
magazine release, a takedown lever, a trigger safety blade, backstrap grooves,
a magazine-well flare, a heel-cap finger lip and a rear-plate status indicator.

## Family standard (v0.2)

The family brief is [`../README.md`](../README.md); its numbers live in
`../klali_family.py`, which the build imports.

- **KG-22 grip, K-09 exception.** Front strap and backstrap are parallel at 22°
  from the datum G0 (x −15.47, z −39.7), placed so the trigger face F reaches the
  web point in 70 mm. The section is 47 × 30 with flat flanks and R8 front and R6
  back corners. The grip is 58 long: the frame ends at a cap split square to the
  axis (s 52) and a separate heel cap (s 52–58, the section grown 1.0, a 0.4 break
  on its split, an R1.5 bottom round and a 1.2 mm finger lip) carries the
  baseplate pocket. The band flares to 32 at the split. The dotted panel's top
  edge is at s −4 and relieved concentrically round the release land. Six 2 mm
  backstrap grooves sit at a 7 mm pitch, and the family emblem sits on the panel.
  The web is an R10 round from the tang's underside.
- **Magazine.** It follows the grip: its frame, well, catch window, notches and the
  catch teeth turn from 29.3° to 22° about the Klali seat. They also move 3.8 mm
  back square to the axis, so the well keeps a 4 mm front wall. Its top keeps its
  heights under the slide. The baseplate is flush with the heel cap's bottom.
- **KC-1 controls.**
  - The KT-1 trigger shoe hangs from a pin at F + (−3, 16) and pulls 12° about +Y.
    The trigger node's origin is on that pin. The safety blade stays in its face.
  - The guard opening is 23 × 46. Its rear wall is the front strap continued
    upward. The bar is 6 thick, 16.2 wide, with a flat bottom and R4 edges. Over
    its last 5 mm before the strap plane its flanks open on a straight taper,
    square to the bore, to the grip's 30. The R8 crotch is swept along the
    bar/strap junction with one radius flank to flank, and the outline's corner
    round grows from R4 on the bar to R8 on the strap round the crotch.
  - The magazine release is a round Ø10 button standing 1.5 above a Ø14 land that is
    recessed 0.6. Where it sits on the grip's swell, a round boss carries the flank
    level round the land. The button is 2.4 mm aft of v0.1's pill. A press is 2 mm
    along the flank normal, recorded in the nodes record.
  - Pin heads are Ø3.6, and the trigger pin and the front pin row are on the pivot.
  - The status lens is a 12 × 2.2 pill. The plate screws sit in a row above it.

## Tokyo Y2K variant

`@standard/tokyo-y2k/weapons/klali-k09-y2k.geometry.json` binds `k09-y2k.glb`. It uses
the same finish by its full key, so it carries no copy. Its `material/2` is a molded
white, `#ecebe6` by default. The geometry is the standard build with the family's
Y2K changes:

- **Rounds.** The upper's top long edges and rear top edge are R3.0, and its bottom
  long edges are R1.5. Its end faces are R2.0, and there is no rear taper.
- **Pills.** The serrations become upright pills of the same width, count and
  centres. The cutout becomes a horizontal pill, and the anti-glare grooves and
  split slots get pill ends. The rail groove has full round ends.
- **Frame.** The dust-cover and guard molded edges go to R2.5.

The sockets and slots match the standard item.
Apart from what a reload exposes (the magazine, the empty well and the release's
catch teeth), no internal mechanism is modeled.

The exterior follows a drawn internal layout: a striker-fired, locked-breech
action whose magazine release withdraws a catch tooth from the magazine's notch.
External features sit where that layout needs them:

- **Ejection port:** spans the breech face and the case path.
- **Trigger pin:** on the KT-1 pivot, doubles as the slide-stop pivot, in one row with the
  locking-block pin, with matching heads.
- **Slide-lock notches:** sit over the slide stop's lug.
- **Rear cover plate and indicator lens:** centred on the striker axis.
- **Magazine release:** a round button on a recessed round land (KC-1). Its catch
  tooth stands in a window in each well side wall (v0.1's rocker could not carry a
  round button centred behind its pin).

Every control, plate and serration sits on a datum:

- **Baseplate and heel cap:** the cap's split and bottom, the baseplate and the
  panel's bottom edge are square to the 22° grip axis.
- **Slide stops:** their steps line up, under one ramp.
- **Serrations:** walls exactly parallel.

At the user's request the slide is 9 mm shorter at the muzzle, the G19 length,
so the pistol is 187.7 mm long.

The user's later feedback (r13–r15) changed these parts:

- **Tang:** shortened from 11 mm to a subtler 5 mm behind the slide. Only the
  overhang is trimmed; its top is a flat with split normals, so it shades flat
  in first person.
- **Rear end:** the side the player sees most in first person. It has:
  - a cover plate in a 0.4 mm seam with a flat land, held by two socket-head
    screws;
  - the indicator lens on the striker axis, with "K-09" engraved under it;
  - a rear sight with V-grooves at 1.2 mm pitch across its face, and a notch
    whose floor sits on a groove land.
- **Trigger:** since v0.2 the family's KT-1 shoe. The safety blade sits flush in a
  slot that ends in a 45° run-out.
- **Magazine:** a G19-class double-stack body, made detailed because a reload
  shows it. It has:
  - a polymer body over a steel liner;
  - feed lips that turn in over the staggered top rounds, at least 0.40 mm
    thick through their rear ends;
  - rounds with rims, extractor grooves and primers;
  - a follower with a nose;
  - front flutes and a rear spine with witness holes. The holes show brass and
    carry counts 12, 9 and 6 from the top.
  - catch notches in both sides;
  - its own narrower baseplate, 24.0 mm wide on a 22.0 mm body, sitting flush
    in the heel cap.
- **Empty well:** with the magazine out, the well reads as a moulded well and
  not a dark hole. It has:
  - polymer walls with ribs up past the catch windows;
  - the release's metal catch tooth in a window in each side wall;
  - a lit receiver block with a feed way and ramp closing the top.

The slide (`action`), the magazine and the trigger are separate nodes whose
origins sit on their pivots, following Klali's gun-part conventions:

- **Slide:** recoils 38 mm.
- **Magazine:** hidden in the grip at rest. It drops along the grip axis
  (22°) and clears the well by at least 0.35 mm over its whole path.
- **Trigger:** turns 12° about +Y through its pivot pin (KT-1), its node origin on
  the pin.
- **Slide stop:** static.
- **Magazine release:** both buttons press 2 mm along the flank normal; the
  press is recorded in the nodes record. The buttons and the catch teeth are
  exported as part of the body.

The item declares these attachments: `muzzle`, `eject`, `grip`, `support`,
`trigger`, `magazine`, `sight-rear` and `sight-front`. ItemSpec export currently
flattens nodes; the modeling harness keeps the full moving-parts record for the
game integration.

This is the full-detail LOD0: 39,034 triangles in 43 primitives (Y2K 42,674). No lower levels
are declared yet. The first LoD candidates are:

- the never-visible interior: the hidden rounds, the magazine body inside the grip,
  and the barrel and rod inside the slide;
- the heel cap's hidden split face;
- the finest reliefs;
- a no-visual-change merge to about 24 primitives.

Native and Wasm ItemSpec validation covers the actual material-bound asset,
decoded export geometry and texture-pixel agreement, glTF validation, emissive
export of the indicator, and a finish edit that preserves geometry. The source
concept, independent fidelity, topology, and mechanism and industrial-design
reviews, the mechanism sketch and saved-mesh diagnostics are archived in the sibling modeling harness's `projects/klali-k09`. The review
and generated delivery files are authoring evidence, not dependencies of this item.
