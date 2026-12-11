# Klali K-57 Hailstorm

**Version 0.3.** Version 0.1 came from modeling-harness revision r05 and was the
first full-detail release (LOD0 only); its open review items are recorded in the
harness's `projects/klali-hailstorm/reviews/`. Version 0.2 adopts the family
standards in `../README.md`:

- the **KG-22** grip, shared by every Klali rifle;
- the **KC-1** controls;
- a **Tokyo Y2K** variant.

Version 0.3 fixes the trigger, the reach and the finger lip, and makes the hardware round:

- The trigger pivots at the family's F + (−3, 16) and travels 3.4 mm at F, like the other guns.
- The grip moves 2.65 mm forward.
- The front strap gets the family's 1.2 mm finger lip.
- Every screw head and the magazine hub become true circles.

An original sci-fi armour-piercing submachine gun for Klali, built as an ItemSpec game prop from concept Option A "Sleet". It is a bullpup slab with a thumbhole grip. A flat 50-round magazine lies along the top in an open channel, under a sight bridge with a reflex window. It is a sibling of the K-09, K-24, K-03 and K-86, and shares their finish. The item, its GLB and finish companions, and the editable modeling originals
live together in `@standard/industrial/weapons/klali-k57/`. Loading the item doesn't need Klali, LevelSpec, Blender or the modeling harness.

`@standard/industrial/weapons/klali-k57/klali-k57.geometry.json` binds `k57.glb` to two finishes:

- **`k57-finish.material.ts`:** the family finish, with its satin-wear falloff re-centred on the 510 mm gun.
- **`k57-glass.material.ts`:** a faint tinted sight glass. Its opacity is below 1, so the reflex window draws blended. The family finish has no opacity output, and binding a slot replaces the source GLB's opacity.

Frame and upper colors, indicator glow and shallow brush relief remain editable finish parameters. Collision is explicitly `none`.

`k57.blend` is the editable geometry source. `build-k57.py` rebuilds the mesh and the editable source. Its only sibling dependency is the family module `../klali_family.py`, which holds the grip, controls and Y2K numbers. Its header cites concept and project files in the modeling harness, but their numbers are copied into the script. From the SuperSpec root, using Blender 4.5:

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' --background --factory-startup --threads 1 --python crates/engine/src/studiospec/assets/industrial/weapons/klali-k57/build-k57.py -- generated/klali-k57/rebuilt
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' --background --factory-startup --threads 1 --python crates/engine/src/studiospec/assets/industrial/weapons/klali-k57/build-k57.py -- generated/klali-k57/y2k --variant y2k
```

Clean rebuilds produce a byte-identical GLB. Review regenerated geometry before replacing the source artifacts; the frozen GLB is the delivery source. The second command writes `k57-y2k.glb`, which goes to `crates/engine/src/studiospec/assets/tokyo-y2k/weapons/`. It writes no `.blend`.

### Tokyo Y2K variant

`@standard/tokyo-y2k/weapons/klali-k57-y2k.geometry.json` binds `k57-y2k.glb` to the same two finishes, by their full catalog keys. Its slots, seeds, parameters and attachments match this item, with two exceptions:

- The grey upper (slot 2) is a molded white: `upperColor` defaults to `#ecebe6`, with roughness 0.4, metalness 0, edgePolish 0.1 and stipple 0.12.
- The geometry differs only in slots and edges, so every socket is shared:
  - Slanted grooves and rounded-rectangle cutouts become upright or concentric pills of the same open area.
  - The brake ports keep their axis and get full pill ends.
  - Seams and pad ribs get semicircular ends.
  - Housing edges are rounded: R2.5 on the upper and sight block faces, R3 on the exposed upper profile corners, R1.5 on the collar and bridge plates, and R2.5 on the trigger hole's top edge.
  - Controls keep their crisp breaks.

## Conventions

- **Tangents:** the build script computes them itself.
- **UVs:** U follows each part's long direction at 0.25 m per tile.
- **Axes:** Blender authoring uses meters and Z-up, with the muzzle toward +X and the left flank toward +Y. The origin is the trigger face on the upper/lower parting plane.

## Material slots

| GLB slot | Finish |
| --- | --- |
| 0 | Frame-colour polymer lower: support loop, grip bar, butt |
| 1 | Dotted grip islands, wrap strips and backstrap grooves |
| 2 | Grey upper band, rear block, collar and sight bridge (molded white in the Y2K variant) |
| 3 | Dark controls and hardware: pins, screws, selector, release buttons, trigger, charging bar and ears |
| 4 | Satin metal: muzzle device and barrel neck |
| 5 | Raised markings on the upper and the magazine scale |
| 6 | Emissive status lens and round-counter digits |
| 7 | Recess shadow, case chute and the magazine's inner walls |
| 9 | Markings on polymer |
| 10 | Heel cap |
| 12 | Ribbed rubber butt pad |
| 13 | Smoked magazine body and window frames |
| 14 | Magazine hardware: front lug, turntable cap, follower |
| 15 | Flush emblem inlays |
| 18 | Reflex sight glass (`k57-glass.material.ts`) |
| 19 | Brass cases |
| 20 | Pale bullet noses |

Slots 8, 11, 16 and 17 keep the family's index meanings, but nothing in this gun uses them.

## Design

The gun is sized to a real 5.7 × 28 mm PDW: 510 mm long, with a 264 mm barrel, a 336 mm length of pull and a 50-round magazine of 254 × 52 × 26 mm.

The sci-fi push comes from:

- the open magazine channel showing every round;
- the integrated reflex sight with a round counter;
- the vents and the massing.

There are no decorative light bands. Per the user, glow is limited to the status lens and the counter digits.

### Departures

These are user or coordinator decisions:

- **Muzzle:** round and crowned, with no blocky square ends.
- **Magazine path:** the real top-feed motion is pop, rock, draw and lift. The concept had a straight lift.
- **Status lens:** moved above the counter, so the game's hip view, its only first-person view, shows it.
- **Charging ears:** raised 6 mm to clear the support thumb.
- **Support-loop grip island:** squared to its bar, as in the family grip language.
- **Butt rake:** square to the family's 22° rake.
- **Magazine:** an opaque smoked body with framed windows. A hidden scalloped centre septum stops the background showing between the rounds.

### Mechanism and datums

Real top-feed PDW research and the multi-direction mechanism and usability reviews set the following:

- **Feed:** rounds lie across the bore, and a rear turntable turns each one 90° onto the centre line over the bolt. The magazine has a floor exit and sprung rim detents.
- **Action:** a closed-bolt blowback with a 64 mm stroke, and cases dropping through a chute below.
- **Charging:** the charging bar runs inside the housing.
- **Trigger (KC-1 KT-1):** a flat-faced trigger, which the user asked for in place of an earlier thin crescent. This design became the family's KT-1. Its geometry:
  - a 7.8 mm shoe with 0.5 mm breaks;
  - a toe ledge on the family 22° rake and a blunt R1.8 tip 11 mm below F;
  - a rear edge parallel to the 22° grip;
  - a straight 6.0 mm blade with 0.4 mm breaks, in a 6.8 mm slot.

  It pulls 12° about a Ø3.6 pin at the family pivot, F + (−3, 16), so the face travels 3.4 mm at F, as on the K-09, K-24 and K-86.

  The lower band under the upper is only 10 mm tall, so the lower grows a trigger-housing boss: a tab at concept X 171–193 that rises to Z −6 into a pocket in the upper's underside. The pin and the blade top run inside it, and the pin's heads stay hidden behind the upper's 13 mm overhang. The pocket is flush with the 30 mm flanks, so no gap shows at the seam.
- **Grip (KG-22):** the grip bar is the family rifle module:
  - a 22° rake;
  - a 47 × 30 flat-flank section with R8 front and R6 back corners (girth 142);
  - the dotted panel, the wrap strip and six backstrap grooves;
  - the emblem and the hand socket.

  The thumbhole's front edge is the backstrap. Its rear edge re-rakes to 22° and keeps the 51.5 mm width.
- **Thumbhole loop adaptations:** the family standard is written for a free-standing grip, so the loop adapts it:
  - The heel cap stays a horizontal plate under the loop's continuous bottom rail. Its ends follow the strap lines, its plan corners are R9 and R7, and its bottom lies 93.8 mm down the front strap rather than 88.
  - The case chute moves 10 mm rearward, to concept X 334–370, clear of the re-raked thumbhole. The `eject` socket moves with it.
  - **Reach:** the junction G0 sits 4 mm above F, so the web point W0 sits 21.6 mm above F. With a 70 mm reach to W0, the backstrap at F's height lay 75.3 mm behind F. The siblings measure 72.66 (K-09), 66.09 (K-86) and 62.70 (K-24) on the same line. The grip moves 2.65 mm forward to match the K-09, the only sibling whose web point also sits above its trigger. The reach to W0 becomes 67.5 mm.
  - **Finger lip:** the cap is 11 mm below the strap's lower end, under the rail, so the family's 1.2 mm lip goes on the strap instead. The strap stands 1.2 mm proud just above the trigger hole's R6 rear-bottom corner and blends back over 5 mm.

Every edge sits on a datum: the bore axis, the muzzle face, the centre plane or the family's 22° rake.

Usability checks pass:

- **Sight line:** clear and parallel to the bore at every ear position.
- **Grip:** girth 142 mm, and 67.5 mm reach to W0. Measured horizontally at the trigger's height, the backstrap is 72.66 mm behind F on its line, or 73.6 mm on the mesh because of the thumbhole's R6 corner.
- **Trigger at full pull:** the face travels 3.4 mm at F. The shoe's rear edge stays 10.5 mm ahead of the front strap (14.2 at rest).
- **Ears:** 12.6 mm from the support thumb.
- **Magazine rock:** clear at 10°.
- **Ejection:** clears the hand.

**Other KC-1 controls:**

- **Magazine release:** true-circle Ø10 buttons on Ø14 lands recessed 0.6 mm, with a 2 mm stroke.
- **Pins:** the hammer pin has round Ø3.6 heads, and the trigger pin is hidden in the boss. The front and rear takedowns are push-pins: an Ø8.5 head on the left, and on the right an Ø6.3 flush end in a detent groove.
- **Screws and hub:** true circles at the old hexes' circumscribed sizes:
  - the sight-block and bridge-plate screws are Ø6.8;
  - the front-face and top screws are Ø6.4;
  - each has a round drive recess;
  - the turntable hub is Ø8.4.

  Slot and pill ends are drawn in 15° steps.
- **Status lens:** a 12 × 2.2 pill, above the unchanged round-counter window.
- **Sling slot:** a 32 × 7 webbing pill.

## Moving parts and attachments

These are separate nodes, each with its origin on its pivot, following Klali's gun-part conventions:

- **`magazine`:** its origin is the seat. The release pinches both round buttons, then the magazine pops, rocks 10°, draws back and lifts out upward. The authored path must be played, because a straight lift would hit the sight bridge.
- **`action`:** the charging bar and ears. It travels 64 mm on every shot.
- **`trigger`:** 12° about its pivot pin (KT-1). Its origin is on the pivot, at [−0.007, 0, 0.001] m. The `trigger` attachment stays at the shoe face, [−0.004, 0, −0.015].

The item declares these attachments:

- `muzzle`
- `eject` (straight down from the chute)
- `grip`
- `support`
- `trigger`
- `magazine`
- `butt`
- `sight-eye`

ItemSpec export currently flattens nodes. The modeling harness keeps the full moving-parts record and the Klali hold notes.

## Detail and level of detail

This is the full-detail LOD0: 47,663 triangles in 23 primitives (Y2K: 49,129). No lower levels are declared yet. A decimation probe suggests about 15k triangles for LOD1 and 6.8k for LOD2. The main candidates are:

- the 50 modelled rounds;
- the markings, baked into the finish;
- the lower's density.

## Validation

Native and Wasm ItemSpec validation covers:

- the actual material-bound asset and its decoded export geometry;
- texture-pixel agreement and glTF validation;
- emissive export of the lens and counter;
- a finish edit that preserves geometry.

Version 0.3 ran these checks on both variants (`generated/klali-k57-family/verify.mjs`, with `K57_VARIANT=y2k` for the Y2K item). The coplanar-face detector (`generated/klali-zfight/zfight.mjs`) finds no groups at 0.25 or 0.4 mm on either source GLB.

The modeling harness's `projects/klali-hailstorm` archives the authoring record:

- the concept options and the reference packet;
- the mechanism and usability drawings;
- five revisions, the last two on the trigger;
- independent fidelity, topology and mechanism reviews;
- the verification and meta-reviews.

These are authoring evidence, not dependencies of this item.
