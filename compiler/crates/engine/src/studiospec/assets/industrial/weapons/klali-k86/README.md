# Klali K-86 Widowmaker

**Version 0.2**. Version 0.1 (modeling-harness revision r05) was the first
full-detail release: LOD0 only. Open review items are recorded in the
harness's `projects/klali-widowmaker/reviews/`. Version 0.2 adopts the Klali
family standard in `../README.md`:

- the **KG-22** rifle grip;
- the **KC-1** controls;
- a **Tokyo Y2K** variant.

An original near-future bolt-action sniper rifle for Klali, built as an ItemSpec game prop from concept Option B "Widow": a long grey spine with a thumbhole stock. The front half is the user-chosen option B "BEAM". It is the K-09 pistol's and K-24 rifle's sibling and shares their finish. The item, its GLB and finish companions, and the editable modeling originals
live together in `@standard/industrial/weapons/klali-k86/`. Loading the item does not require Klali, LevelSpec, Blender or the modeling harness.

`@standard/industrial/weapons/klali-k86/klali-k86.geometry.json` binds `k86.glb` to `k86-finish.material.ts`. This is the family finish, with the satin-wear falloff re-centred on the rifle's 1,268 mm length. Frame, upper and stock colors, indicator glow and shallow brush relief remain editable finish parameters. Collision is explicitly `none`.

## Source and rebuilding

`k86.blend` is the editable geometry source. `build-k86.py` rebuilds the mesh and editable source without sibling-project dependencies. It imports the family module `../klali_family.py`, which holds the grip, controls and Y2K numbers. Its header comments cite the concept and project files in the modeling harness, but the geometry they describe is copied into the script. From the SuperSpec root, using Blender 4.5, build the standard item and then the Y2K variant:

```powershell
$blender = 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe'
$script = 'crates/engine/src/studiospec/assets/industrial/weapons/klali-k86/build-k86.py'
& $blender --background --factory-startup --threads 1 --python $script -- generated/klali-k86/rebuilt
& $blender --background --factory-startup --threads 1 --python $script -- generated/klali-k86/y2k --variant y2k
```

- The standard build writes `k86.glb` and `k86.blend`; copy them here.
- The Y2K build writes `k86-y2k.glb` and no `.blend`; copy it to `crates/engine/src/studiospec/assets/tokyo-y2k/weapons/`.

Clean rebuilds with `--threads 1` produce a byte-identical GLB. Review regenerated geometry before replacing the source artifacts; the frozen GLB is the delivery source.

- **Tangents:** computed by the build script.
- **UVs:** U follows each part's long direction at 0.25 m per tile.
- **Axes:** Blender authoring uses meters and Z-up, with the muzzle toward +X and the left flank toward +Y.

## Material slots

| GLB slot | Finish |
| --- | --- |
| 0 | Molded polymer lower: magazine-well block, bed, guard, grip shell, bar, butt upright, monopod boss |
| 1 | Molded-dot grip panels, wrap strip and backstrap |
| 2 | Grey spine: fore-end beam, receiver and comb, cheek riser |
| 3 | Dark controls and hardware: rails, ring mounts, trigger, releases, safety, pins, bolt handle and knob, monopod, bipod |
| 4 | Satin metal: brake, jam nut, fluted barrel, bolt body, sling cups |
| 5 | Raised markings on the spine |
| 6 | Status indicator lens (emissive) |
| 7 | Recess shadow |
| 8 | Darker recessed band under the spine |
| 9 | Markings on the polymer |
| 10 | Heel cap (the family's slot-10 meaning) |
| 11 | Length-of-pull spacers |
| 12 | Rubber: butt pad, scope eyecup, bipod feet |
| 13 | Magazine body |
| 14 | Magazine base pad |
| 15 | Flush emblem inlays |
| 16 | Magazine dot panel |
| 17 | Scope body |
| 18 | Scope glass |
| 19 | Brass cases (the magazine's top rounds and witness-hole backers) |
| 20 | Bullets |

## Design

The rifle follows the concept's side view: the 736 mm spine with family groove clusters and emblem, the thumbhole stock, the 34 mm scope on rings, the right-side bolt, the 10-round magazine and the bipod and monopod. Real .338 Lapua Magnum precision rifles govern the proportions: 1,268 mm overall, a 686 mm barrel, a 350 mm length of pull and a 112 mm bolt throw.

User-requested departures from the concept:

- **Thumbhole:** about 100 × 70 mm.
- **Front half B "BEAM":**
  - the full 62 × 64 mm spine runs to a 22° raked nose with 10 mm plan chamfers, covering 60% of the barrel;
  - an extended top rail and an under-rail, both with raked ends;
  - a heavier fluted barrel;
  - a round 34 mm brake with a canted 22° face and a jam nut;
  - the bipod folds back under the beam;
  - no blocky square ends.
- **Family scale audit:** one adult hand fits every grip in the family. The trigger moved aft to a 71.6 mm reach, and grip girth is about 140–149 mm.
- **Shoulder end (r04–r05):** the user found the butt bare. It now has, following real .338 precision stocks:
  - two 6 mm length-of-pull spacers with split lines and side screws;
  - a pad-height adjuster with a vertical slot, mirrored knurled lock knobs and index ticks;
  - a pad plate and a rubber pad with chamfered heel and toe, a textured contact face, two counterbored retaining screws and the family side grooves;
  - front and rear QD sling cups, a slanted groove cluster on each upright flank, cheek-riser clamp screws and a Picatinny sling segment underneath;
  - a monopod with a knurled adjustment collar, threaded column, ringed rubber foot and cam lock lever.
- **Bolt knob (r04):** the user found the r03 ball knob soft ("a mochi"). It is now a machined knob inside the same envelope: a collar (a D13 round since 0.2) and thread relief, a tapered body with helical flutes and sharp lands, an end chamfer and a flat end face with a hex socket. Version 0.2 sets the flutes and chamfer to KC-1 (below). All bolt poses still clear, by at least 15.7 mm at the knob.
- **Magazine (r04–r05):** a loaded double-stack .338 magazine with real feed lips, the top three rounds modelled (rim, extractor groove, shoulder, bullet ogive), brass-backed witness holes with round counts, a pressed flute, front lug and catch notch. The base pad has a retention plunger and a removal notch. With the magazine out, the well shows polymer walls, a chamfered mouth, lug and catch channels, the metal catch tip and a feed way with a 45° ramp.
- **Trigger (r04):** a proper 8 mm shoe in place of the thin arc. Version 0.2 replaces it with the family KT-1 trigger (below).

### Family standard (0.2)

**KG-22 grip.** The grip is the family's rifle grip module, on the datum G0 (−34.08, −45.4) mm, which puts the web point exactly 70 mm from the trigger face. It replaces the 12° egg grip:

- **Shape:** 22° rake; a 47 × 30 section with flat flanks and R8 front and R6 back corners (girth 142); 88 mm from G0 to the bottom of a separate 6 mm heel cap. The cap is square to the axis and is the section grown by 1.0, with a 1.2 mm front finger lip.
- **Details:** the dotted panel, emblem, wrap strip and parting groove follow the family layout. The front strap meets the guard underside with the R8 fillet.
- **Thumbhole:** the front edge is the 22° backstrap. The rear edge re-rakes to 22° and keeps 96.6 mm of width square to the axis.
- **Backstrap grooves:** only s −2 … 52 of the backstrap is exposed in the thumbhole; below that, the backstrap is the bar. The six grooves keep the 7 mm pitch, the standard stations 46 and 39 and the cluster continued upward (s 46 … 11).
- **Grip into the bar:** below the thumbhole the grip and the bar are one 30 mm block. The backstrap's R6 corners fade out inside the hole's bottom-front R10 corner (s 51.7 … 58.5), so the grip's flat flanks run straight into the bar's with no waist. The parting groove on the backstrap line stays as the split.
- **Heel:** the cap's bottom is square to the axis, so its rear corner sits 11 mm above the bar's z −120 datum. The bar's front face stays on the cap's rear-face line, parallel to the grip axis, down to the datum. The cap's bottom meets it in a square inside corner, and an R10 chin turns it onto the underside. Because the bar continues behind the cap, the cap's back is square to the bar (R2 corners) rather than the section's R7, and its corners tuck into the bar's flanks.

**KC-1 controls.**

- **Trigger:** KT-1, with a flat-faced 7.8 mm shoe on a 6.0 mm blade, a 22° rear edge and a blunt R1.8 tip. It pivots on a Ø3.6 pin at F + (−3, +16), with a 12° pull. The node origin sits on the pin.
- **Guard opening:** 23 × 46 mm from F; the rear wall is parallel to the grip. The guard's flat front face is the magazine-well block's rear wall, at F + 30.
- **Magazine release:** a Ø10 round button on a Ø14 land recessed 0.6 mm.
- **Pins and sockets:**
  - fixed pin heads Ø3.6, 0.3 mm proud;
  - the front takedown pin is a push-pin: a Ø8.5 domed head on the left, a Ø6.3 flush end with a detent groove on the right;
  - QD cups are Ø13 flanges with a Ø9.5 bore, 7 mm deep;
  - the status lens is a 12 × 2.2 full pill.
- **Bolt knob:** keeps its D30 envelope. It takes six flutes on the 60° pitch and a 0.8 mm end break, with crisp lands.
- **Round hardware:** every head, nut, collar and boss outline is a true circle at its nominal size, with its 0.3–0.5 mm breaks:
  - the knob collar is D13 (it was an AF13 hex);
  - the scope rings' cross-bolt nut is D8 (it was an AF8 hex);
  - cap-screw heads and their holes use 24 segments (10–16 before);
  - QD cups use 32 segments (20 before);
  - the bipod bosses use 48 segments (32 before);
  - the riser and butt-pad screw heads and counterbores, the magazine plunger and button, the handle shaft and the adjuster shanks use 24 segments;
  - the monopod lever pin uses 16 segments.
  
  Hex sockets inside the screw heads and the knob's end face stay hexagonal: they are driver sockets, not outlines.
- **Kept from 0.1:**
  - The sear pin, safety and takedown pin keep the z −8.5 pin row. The KT-1 trigger pin sits 5.1 mm above the row: raising the row would push the 7.5 mm safety and the takedown head across the dark band under the spine. The pin sits on the band's edge, so the band dips round it in a spot face: a band-level land 0.8 mm round the head, with the band's own 0.6 mm step outside it. The head stands on one level.
  - The bolt-release paddle moves to the opening's front wall.

### Tokyo Y2K variant

`@standard/tokyo-y2k/weapons/klali-k86-y2k.geometry.json` binds `k86-y2k.glb` to this folder's finish by catalog key.

- **White:** the spine and cheek riser (slot 2) are molded white (`upperColor` #ecebe6, roughness 0.4, metalness 0, edgePolish 0.1, stipple 0.12).
- **Pills:**
  - the family grooves are upright 10.3 × 30.9 pills;
  - the butt grooves are 7 × 35.5 pills;
  - the bar panel, the magazine-block marking field and the stepped flank recess are pills;
  - the scope turret grooves are upright pills;
  - the brake ports keep their 22° axis with full pill ends;
  - the nose and rear split lines are upright with round ends.
- **Rounds:** the spine's long edges are R4 (top) and R2 (bottom); its end faces are R2.5; the nose's plan-chamfer edges are R2; the lower's molded 2.0 edges go to R2.5.
- **Unchanged:** the grip module, the controls, the rails and the geometry under the slots. The attachments are identical.

### Mechanism and datums

The exterior follows a drawn .338 bolt-action layout. Mechanism and usability reviews check it, from multi-direction schematics:

- the turn-bolt with its handle square to the bore;
- an ejection port that spans the bolt body;
- the magazine under the bolt face;
- buildable scope rings with vertical bases;
- a free-floated barrel with a jam-nut-retained brake;
- a bipod on two outboard bosses;
- every front-half part placed by numeric wall, clearance and port constraints.

Every edge sits on a datum (bore axis, spine planes, centre plane, grip axis) or on the family's 22° and 45° angles. Ambidextrous parts are mirrored. The one exception is a right-side M-LOK row and QD cup, recorded as bolt-side accessories.

The usability checks pass:

- the sight line from a natural cheek weld through the scope is clear and parallel to the bore;
- working the bolt clears the eyepiece and the face;
- the magazine drops clear;
- cases eject away from the shooter;
- the support hand fits ahead of the folded bipod.

## Moving parts and attachments

The magazine, bolt (`action`), bolt handle (`handle`, a child of the bolt) and trigger are separate nodes whose origins sit on their pivots, following Klali's gun-part conventions. The bolt travels 112 mm and the handle lifts 55–60°. The item declares these attachments in item space (meters, Z-up):

- `muzzle`
- `eject`
- `grip`
- `support`
- `trigger`
- `magazine`
- `butt`
- `scope-eye`

ItemSpec export currently flattens nodes. The modeling harness keeps the full moving-parts record (pivots, axes, travel and the Klali hold notes) for the game integration.

In 0.2:

- **Trigger node:** the origin is on the KT-1 pin, at `[-0.011163, 0, -0.003366]`, with axis +Y and a 12° pull.
- **`grip` socket:** `[-0.071224, 0, -0.074611]`, direction `[-0.374607, 0, -0.927184]`.
- **`trigger` socket:** unchanged.
- **Record:** the build stats (`k86-build-stats.json`) record both sockets and the trigger node.

## Detail and level of detail

This is the full-detail LOD0, in 29 primitives: 77,650 triangles (the Y2K variant has 81,331). No lower levels are declared yet.

No faces overlap. The z-fighting check (`generated/klali-zfight/zfight.mjs`) finds no same-facing parallel faces within 0.25 mm on either GLB, and one 0.39 mm² pair at 0.38 mm: a witness-hole floor over its faceted case. Version 0.2 removed these overlaps:

- a doubled top face on the butt pad adjuster;
- a folded edge on the trigger's rear edge;
- the bipod legs' side faces, which shared the bosses' end-face planes;
- the bipod tongues' sides, which showed through the boss recesses;
- coplanar rims on the stacked rounds, which now sit 7.475 mm apart.

The r03 topology review estimated about 24.8k triangles for LOD1 and 10.8k for LOD2 before the r04–r05 detail. The biggest candidates are the markings, the scope turret grooves, the lower's density, the modelled rounds and the knurl.

A known nit from 0.1 is deferred to that pass. A corrected shading check found 54 small edges smoothed across more than 30°, mostly at the trigger-guard opening's top-rear corner, which KC-1 has since rebuilt. Re-run the check in that pass.

## Validation

Native and Wasm ItemSpec validation covers:

- the actual material-bound asset and its decoded export geometry;
- texture-pixel agreement and glTF validation;
- emissive export of the indicator;
- a finish edit that preserves geometry.

For 0.2, `generated/klali-k86-family/verify.mjs` runs these checks on both items. Set `K86_VARIANT=y2k` for the Y2K item.

The modeling harness's `projects/klali-widowmaker` archives the authoring record:

- the concept options and the reference packet;
- the front-half option sheets;
- the mechanism and usability drawings;
- five revisions, the last two from user feedback on the butt, bolt knob, magazine and trigger;
- independent fidelity, topology and mechanism reviews, plus a meta-review of findings.

These are authoring evidence, not dependencies of this item.
