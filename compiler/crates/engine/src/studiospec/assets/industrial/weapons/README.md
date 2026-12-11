# Klali weapon family standard

This is the shared design standard for the Klali weapons in this folder: the
K-09 pistol, K-24 rifle, K-57 "Hailstorm" bullpup SMG, K-86 bolt-action sniper
and K-03 bayonet. Each weapon's folder (`klali-kXX/`) holds its item, GLB, finish,
Blender build script, `.blend` and README. This file covers three things:

1. **KG-22**, one grip module for all four guns.
2. The **Tokyo Y2K variant**: every weapon gets a white housing, pill-shaped slots
   and gently rounded edges.
3. **KC-1**, one controls standard (trigger, guard, magazine release and the other
   recurring controls), in section 6.

`klali_family.py` holds the numbers and helpers. Each build script imports it as
follows:

```python
import sys
from pathlib import Path
sys.dont_write_bytecode = True                       # no __pycache__ in the catalog library
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import klali_family as kf
```

To check the module, run its self-test with Blender's Python:

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' --background --factory-startup --python-expr "import sys; sys.dont_write_bytecode=True; sys.path.insert(0, r'crates/engine/src/studiospec/assets/industrial/weapons'); import klali_family as kf; kf._self_test()"
```

**Evidence:** `generated/klali-grip-standard/`.

- `grip-compare-left.png` shows the four current grips. They are aligned on the
  trigger point, as orthographic left views on a 10 mm grid.
- `grip-standard-overlay.png` draws KG-22 in red on each current gun. Blue marks the
  current hand socket and green the standard one.
- `grip-sections.png` compares the current sections at the socket with the KG-22
  section.

**Frames:** units are mm. World axes follow Blender authoring: muzzle +X, left flank
+Y, Z up. Side-view points are `(x, z)`.

## 1. Current grips (measured 2026-12-05 from the shipped GLBs)

The measurements come from ray-cast silhouettes and plane sections of
`klali-kXX/kXX.glb`. The trigger point **F** is the item's `trigger` attachment
(the shoe face). **G0** is where the front strap leaves the guard or frame underside.

| | K-09 | K-24 | K-57 | K-86 |
|---|---|---|---|---|
| Rake, front / backstrap (° from vertical) | 28.6 / 30.1 | 30.1 / 26.0 | 14.0 / 13.4 | 13.7 / 17.0 (design 12) |
| Depth square to the axis, at the socket | 47.8 | 55.7 (57.9 at t30) | 45.6 | 49.1–50.6 |
| Width | 29.8 (32 flare at the base) | 30.0–31.6 | 30.0 | 28.4–29.5 |
| Section | flat-flanked slab, R≈3.8 corners | egg, strap faces 13–18 | flat slab, R≈4 | egg, strap faces 19–22 |
| G0 `(x, z)` | (−17.7, −39.7) | (−0.3, −81.2) | (−26.3, −11.0) | (≈−31, −45.4) |
| G0 to heel bottom | ≈56 | ≈89 (97.5 from the audit's datum) | ≈95 | ≈85 (89.3 from the audit's datum) |
| Grip socket `(x, z)` (m) | (−0.0550, −0.0554) | (−0.0538, −0.1165) | (−0.0578, −0.0433) | (−0.0638, −0.0688) |

All four grips are 28–32 mm wide, so the width already matches. The rake ranges
from 12° to 30°, the depth from 45.6 to 57.9 mm, and the section takes two
different shapes.

The harness audit (`3d-modeling-harness/projects/klali-family-scale/scale-audit.md`)
found the same imbalance in its depth and girth findings (F1, F3, F5–F7). The K-09
backstrap fix (C1) has since landed: its depth is now 47.8.

## 2. KG-22: the canonical grip

### References

- **Pistols:** Glock 19 22°, SIG P320C 18°
  ([gununiversity](https://gununiversity.com/?p=43129),
  [Athlon](https://athlonoutdoors.com/article/glock-vs-sig-fanboys/)).
- **AR-15 grips:** A2 and Magpul MOE about 25°; Magpul MOE-K2 and BCM Gunfighter
  Mod 3 about 17°
  ([rifleconfigurator](https://www.rifleconfigurator.com/guides/best-ar15-pistol-grips-2026),
  [primaryarms](https://www.primaryarms.com/product/2274),
  [truenorth](https://truenorth-usa.com/blogs/news/grip-angle-and-wrist-position)).
  The sources give no manufacturer drawings, so treat these angles as ±2°.
- **Grip size and fit:**
  - G19 grip 30 wide and 46–50 deep.
  - A2 and HK416-type grips 47–53 deep.
  - GLOCK G19 Gen5 published trigger distance 70.
  - ANSUR II 50th-percentile male hand: breadth 88, index-pad reach 72.4; fingers
    3–5 need 54.6 of strap.
  - User band for girth: 140–160.

  These are the audit's numbers, with its sources.
- **Family datums:** the family already uses 22° (the K-57 support bar, its trigger
  toe and the family groove slant) and its audit median rake is 21.5°.

### The standard (`klali_family.py`)

**Grip frame `(n, s)`:**

- `s` runs down the front strap from G0, and `n` runs back across the grip.
- `world = G0 + s·(−sin22°, −cos22°) + n·(−cos22°, +sin22°)`.
- Use `kf.grip_world(g0, n, s)` and `kf.grip_local(g0, x, z)`.

| Quantity | Value | Constant |
|---|---|---|
| Rake (front strap **and** backstrap; they are parallel, no taper) | **22.0°** | `GRIP_RAKE_DEG` |
| Depth square to the axis | **47.0** | `GRIP_DEPTH` |
| Width over the flanks | **30.0** | `GRIP_WIDTH` |
| Section | flat flanks at \|y\| 15; **R8** front corners (14 mm flat strap); **R6** back corners (18 mm flat backstrap); girth **142.0** | `grip_section()` |
| Reach from F to the web point W0 = `grip_world(G0, 47, 0)` | **70.0** | `TRIGGER_REACH`, `grip_datum(F, z_G0)` |
| Length, G0 to the heel-cap bottom face | rifles **88.0**; K-09 **58.0** | `GRIP_LENGTH` |
| Front strap to guard underside | side-view fillet **R8**; G0 is its tangent point | `STRAP_TOP_FILLET` |
| Backstrap to tang, stock or loop | concave side-view radius **≥ R10** | `WEB_FILLET_MIN` |
| Heel cap (slot 10, a separate plate) | **6.0** along the axis. Split and bottom faces square to the axis. Plan = section grown **1.0** (32 × 49). Split edge 0.4 × 45°. Bottom perimeter **R1.5**. Front finger lip 1.2 proud, blended over 5 | `CAP_*`, `grip_section(grow=CAP_GROW)` |
| Dotted panel (slot 1) | Recess 0.8 deep with a 0.8 wall run (45°); floor at \|y\| 14.2. **Corners before fillets** (`panel_corners(kind)`): front edge n 6.0; rear edge n 40.0 (7 in); top edge square to the axis at s **10.0** on rifles and **−4.0** on the K-09; bottom edge 8.0 above the cap split; bottom-front clip with 6.0 legs. **Radii** P1–P5: 3, 14, 3, 4, 4 | `PANEL_*` |
| Wrap strip (slot 1, flush) | Behind the line n 41.0; a 1.0 polymer rib separates it from the panel | `strip_line_n()` |
| Backstrap grooves | **6**: 2.0 wide, 1.0 deep, 7.0 pitch, wrapping to \|y\| 8. Square to the backstrap, placed bottom-up from the panel's bottom edge. Rifles at s 74, 67, 60, 53, 46, 39; K-09 at s 44, 37, 30, 23, 16, 9 | `GROOVES`, `groove_stations(kind)` |
| Emblem | `GRIP_MARK`, 17 long, uniform scale. Origin 5 in from the panel's front and top edges: (11, 15) on rifles, (11, 1) on the K-09; mirrored on the right | `EMBLEM`, `emblem_origin(kind)` |
| Hand socket `grip` | At n 23.5, s = ½ (L − 6) (rifles 41, K-09 26), y 0. Direction (−0.374607, 0, −0.927184) | `hand_socket(g0, kind)` |
| Edge breaks | Rounds come from the section. Panel wall 45°. Controls on and near the grip keep crisp 0.3–0.5 breaks | — |

**Why these numbers:**

- **22°** sits inside the modern band (P320 18, MOE-K2 and Mod 3 17, Glock 22,
  A2 25). It matches the family's existing 22° datums and the median, and no gun has
  to move more than 10°.
- **47 × 30** is the G19 and A2/HK416 envelope. It holds the K-09's double-stack
  magazine with the depth that gun already has.
- **R8 / R6 corners on flat flanks** keep the K-09's CAD-like slab language: flanks
  datum-aligned to the centre plane, no egg or "mochi" bulge. The girth of 142 sits
  inside the user's 140–160 band, near the old family median of 138.7.
- **Reach 70** is the G19 Gen5 figure and suits the M50 hand.
- **L 88** fits the four-finger M50 hand plus the cap, inside the 82–110 range of
  AR grips. It shortens the K-24 by about 9 and the K-57 by about 7, lengthens the
  K-86 by about 3, and leaves room for 54.6 of strap below the middle finger.

**One rifle module.** The K-24, K-57 and K-86 grips below G0 are the same solid:
profile, section, panel, strip, grooves, cap, emblem and socket. Above G0, each gun
blends the module into its own guard, tang, stock or loop with the fillets above.
The rifle grips do **not** copy the pistol's length. A 58 mm grip is a three-finger
compact grip, and AR-class grips run 82–110.

### The K-09 exception (stated, kept minimal)

The section is **identical**: 47 × 30 with R8/R6. At 47 deep, the magazine (well
about 23.5 × 33) keeps a wall of 4 mm or more all round. The K-09 differs in only
three ways:

1. **Length 58** instead of 88. The compact frame takes a G19-class 15-round
   magazine, and the little finger sits at the cap edge, as on a G19 (audit row: 56.4
   is OK). A full-size K-09 would also need a longer magazine.
2. **Panel top at s −4.** On a pistol, the grip zone continues above the guard
   junction up to the dust-cover band, and the hand's palm sits there.
3. **Magazine-well flare.** The frame band flares from 30 to 32 at the cap split
   (`FLARE` 1.1, plus the cap). The rifle bands stay 30, and their 32-wide cap stands
   1.0 proud on each side.

**The magazine follows the grip.** The K-09 magazine and well axis is 29.3° now
(magazine attachment `direction`). It must become **22.0°**. That moves the magazine
body, the baseplate (now square to the 22° axis, as the cap is), the well walls, the
catch window and teeth, the release rockers' catch geometry and the magazine
attachment. All of these rotate about the magazine seat. Keep 0.45 clearances.

### Placement per gun

For each gun:

- `G0 = kf.grip_datum(F, z_G0)`, where F is `(x, z)` of the item's `trigger`
  attachment in mm, and `z_G0` is the gun's current junction height.
- `W0` is the web point and `F→strap` is the horizontal distance at F's height
  (`trigger_to_strap`).
- New socket = `kf.hand_socket(G0, kind)`. The values below come from that call and
  are in `generated/klali-grip-standard/grip-standard-overlay.json`.

| Gun | kind | F (mm) | z_G0 | G0 now → KG-22 | W0 | F→strap | Heel bottom z | New `grip` position (m) |
|---|---|---|---|---|---|---|---|---|
| K-09 | pistol | (10.5, −29.7) | −39.7 | x −17.7 → **−15.47** | (−59.0, −22.1) | 22.0 | −93.5 | [−0.046994, 0, −0.055004] |
| K-24 | rifle | (−0.3, −49.2) | −81.2 | x −0.3 → **−25.18** | (−68.8, −63.6) | 12.0 | −162.8 | [−0.06233, 0, −0.110411] |
| K-57 | rifle | (−4.0, −15.0) | −11.0 | x −26.3 → **−27.00** | (−70.6, 6.6) | 24.6 | −92.6 | [−0.064152, 0, −0.040211] |
| K-86 | rifle | (−8.2, −19.4) | −45.4 | x ≈−31 → **−34.08** | (−77.7, −27.8) | 15.4 | −127.0 | [−0.071224, 0, −0.074611] |

Notes on the placement:

- **K-24:** the front strap moves back about 25 mm at G0. The backstrap stays about
  where it is (W0 −68.8 against today's −67.7), so the K-24 is effectively slimmed
  from the front, from 57 to 47. The guard bar extends back to the new G0 with the R8
  fillet.
- **The other three** move by 3 mm or less at G0 and re-rake about it.
- **Hand socket direction**, all guns: (−0.374607, 0, −0.927184).
- **`support` attachment:**
  - **K-09:** use the `grip` position plus y 0.0142, with the same direction
    (`hand_socket(g0, "pistol", 0.0142)`).
  - **K-24 and K-86:** unchanged (it sits on the fore-end).
  - **K-57:** unchanged. It is already on the 22° support bar.
- **Generator-side records** of the socket also change: K-24
  `write_moving_parts` ~line 6776 (grip at 6807–6871, `GRIP_HAND_S` line 3653), and
  K-57 `nodes_record` line 3178 (grip at 3211). Update them in the same change as the
  item.json.

### Thumbhole and frame-loop clearance (K-57, K-86)

The grip bar is the standard module. The loop adapts to it:

- The hole's front edge **is** the 22° backstrap line.
- The hole's rear edge re-rakes to 22° and keeps its measured width, square to the
  axis:
  - **K-57:** 51.5. Today `g2` is the backstrap and `tx` the rear edge, both on 14°
    (lines 2023–2034).
  - **K-86:** about 96.6 (approved 100 × 70, `THUMB` at line 1950).
- **Minimum finger and thumb room** behind the backstrap: **≥ 25**, measured square to
  the axis over the whole hand zone. Both holes clear it by 2× or more.
- Below the hole, the grip bar meets the loop's bottom rail at the heel cap, as now
  (K-57 `Z_BOT`/`CAP_X` line 2049; K-86 `CAP_T` line 1933, which becomes the 6.0 cap
  at s 82–88).
- **K-57:** `Fx`/`Hx` (support bar and trigger-hole front, 22°) are unchanged. The
  front strap, `g1`, becomes the 22° front-strap line through G0.

## 3. Tokyo Y2K variant

The user's direction for the Y2K variant: "the part that's light gray today, make it
white, and little grooves and cutouts, try to make it like a pill shape instead of a
parallelogram. And don't go too overboard, but see if we can round off some of the
edges too." The grip standard (section 2) applies to both variants.

### Variant switch

The switch is the same in every script:

- `-- <outdir>` builds the standard `kXX.glb` and `kXX.blend`, unchanged except for
  the grip standard.
- `-- <outdir> --variant y2k` builds `kXX-y2k.glb` and writes no `.blend`.
- In `main(out)`, use these helpers:
  - `variant = kf.variant_from_argv()`
  - `stem = kf.output_stem("kXX", variant)`
  - `if kf.writes_blend(variant): bpy.ops.wm.save_as_mainfile(...)`
- Name side outputs with the stem: K-57 `k57-build-stats.json` and `k57-nodes.json`
  (lines 3285–3286), K-86 `k86-build-stats.json`, and K-03 `k03-build-report.json`
  and `k03-tangent-check.json`.
- The `if __name__` line keeps `sys.argv[sys.argv.index("--") + 1]` (or
  `kf.out_dir_from_argv()`).
- Pass the variant into the builders as an explicit argument, or as one module-level
  `VARIANT` set in `main`. Do **not** fork the script.
- The slot order and the slot count stay the same in both variants, so one finish
  serves both.

### Pill slots

`kf.pill_outline(cx, cy, length, width, angle_deg=90, end_segments=8,
side_segments=1, max_len=None)` returns a counter-clockwise `Vector` loop with no
repeated closing point, the same form as `rounded_rect` and `obround`. The pill has
straight sides with full semicircular ends: end radius = width / 2, and `length` is
measured tip to tip. Its axis is at `angle_deg` from the frame's first axis; 90 is
upright.

To keep a slot's open area, call `kf.pill_for_slot(w, h)`. It returns
`(h + 0.2146·w, w)`.

Rules:

- **Shape:**
  - Every small groove, vent, serration and cutout that is a slanted parallelogram,
    a slanted slot or a rounded rectangle with corner r < w/2 becomes a pill.
  - Its axis is square to the part's datum: upright on side faces whose datum is the
    bore, and across the part on top faces.
- **Count and position:** keep the count, the pitch and the slot centre (the old
  outline's centroid). Keep the open area with `pill_for_slot`. Keep depth, rim and
  materials (the `groove_stages` and `slot_spec` stages).
- **Serrations** (slide or upper grip serrations): use **upright pill grooves** of the
  serration's wall-to-wall width, at the same pitch and count.
- **Exceptions:** features whose shape is functional keep their direction or shape:
  - Picatinny / MIL-STD-1913 cross-slots: rectangular by standard.
  - Ejection ports, magazine wells and windows, guard openings, thumbholes and
    trigger slots: openings, not decorative cutouts. They take the round radii below.
  - Muzzle-brake ports: their gas direction is functional. They keep their axis but
    get full pill ends.
  - Panel split slots and seams of 1.2 width or less: these are lines, not cutouts.
    Only their ends become semicircular.
  - Markings and emblems.
- **M-LOK slots and existing obrounds** already have full semicircular ends (r = w/2)
  and stay as they are. Rounded rectangles with r < w/2 become pills.

### Edge rounding

"Don't go too overboard":

- Round only the large and mid-size exterior edges listed in `kf.Y2K_ROUNDS`.
  Chamfers become true rounds of the stated radius, through the script's existing
  round machinery (`round_rows` and edge-param tuples, or `fillet` on side
  profiles).
- **Controls stay crisp** (0.3–0.5): triggers, levers, buttons, sights, the charging
  handle, the bolt knob and the guard opening's inner edge.
- Inside corners, pockets, the grip module and the markings do not change.

### White

The **light-grey slot is `material/2` on all five weapons**: `upperColor` on the guns
and `bladeColor` on the K-03.

In the Y2K item, `material/2` becomes a molded white:

| Parameter | Value |
|---|---|
| `tint` | the item's colour parameter, default **`#ecebe6`** (linear 0.839, 0.831, 0.791) |
| `roughness` | 0.4 |
| `metalness` | 0 |
| `edgePolish` | 0.1 |
| `stipple` | 0.12 (molded grain) |
| `relief` | `{ "parameter": "brushDepth" }`, kept |

The finish's object-space cool/warm pigment drift and its lengthwise brush normals
along UV U apply unchanged.

Everything else keeps its colour. On white, the slot-5 raised markings (linear 0.36)
and the slot-15 emblem inlay read as darker grey print. That is intended, so keep
them.

**K-03 only:** the blade becomes **white ceramic**:

- `material/2`: values as above, with roughness 0.35.
- `material/6` (the edge band, today the brightest steel): becomes the ceramic edge,
  tint linear [0.88, 0.875, 0.85], roughness 0.3, metalness 0, edgePolish 0.15
  (`kf.Y2K_CERAMIC_EDGE`).
- The blade markings (slot 5) stay as they are.

### Y2K item files

Each Y2K item is `crates/engine/src/studiospec/assets/tokyo-y2k/weapons/klali-kXX-y2k.geometry.json`:

- `"id": "klali-kXX-y2k"`.
- The generator asset is **`"./kXX-y2k.glb"`**, in that same folder. Same-folder
  companions take a leading `./`.
- Every slot `entry` uses the **full catalog key** of the shared finish:
  `"@standard/industrial/weapons/klali-kXX/kXX-finish.material.ts"`. The K-57 slot 18
  uses `"@standard/industrial/weapons/klali-k57/k57-glass.material.ts"`.
- Do not copy the finish.
- Parameters, seeds, slot parameters and attachments match the industrial item,
  apart from the `material/2` (and K-03 `material/6`) values above and the default
  of the light-grey colour parameter.
- Attachments follow the grip standard. Both variants share the geometry apart from
  edges and slots, so sockets are identical.

**Cross-folder keys resolve.** The catalog build walks every library root
recursively (`crates/catalog/build.rs`, `walk`) and indexes every `.material.ts`
under its key. For an item, `superspec_catalog::item_material_source`
(`crates/catalog/src/lib.rs` ~line 186) loads any `@standard/...` entry through
`material_module`, with its library imports. Shipped items already rely on this
across folders, for example `industrial/column-shoe.geometry.json` uses
`@standard/window/frame.material.ts`.

**Before calling a Y2K item done:** follow MaterialSpec integration acceptance and
the map and delivery workflow in `docs/WORLDSPEC-WORKFLOW.md` for any map that
places it. Open it from the Item Studio picker.

## 4. Per-gun brief

The line numbers are in each `klali-kXX/build-kXX.py` as of 2026-12-05. Build the
grip in the KG-22 frame with `kf`'s constants. Do not re-derive the numbers locally.

### K-09 (`klali-k09/build-k09.py`)

**Grip:**

- **Frame and section.** Re-rake the frame grip to 22° about G0 (−15.47, −39.7).
  Replace the grip axis constants: `GRIP_AXIS`, `GRIP_CHART_AXIS` (1529–1530) and
  `GRIP_AXIS_LINE`/`GRIP_DOWN`/`GRIP_BACK` (1373–1386). Replace `grip_line`,
  `grip_concept`/`grip_ns` (2291–2297) and `grip_world`/`grip_s_at` (4341–4347) with
  `kf.grip_world`/`grip_local`. The section becomes `kf.grip_section()`. The width
  field `W_GRIP` 15.0 (1518) is kept. `ROUND_SPAN`/`ROUND_LOSS` (1528) become the
  R8/R6 corners.
- **Panel.** `GRIP_FIELD_PATH` (1449), `_PANEL_TOP`/`_PANEL_REAR` (1234–1235) and
  the `STRIP_LINE_PATH` group (~1500) become `kf.panel_corners("pistol")` filleted
  with `PANEL_RADII`, plus the strip line at n 41.
- **Grooves and heel cap.** `BACKSTRAP_GROOVES` (1507) becomes 6 at 7.0 pitch
  (`groove_stations("pistol")`). The heel cap (`build_heel_cap`, 3624;
  `heel_planes` 4656) gets its split and bottom square to the axis, at s 52 and 58,
  with plan `grip_section(grow=1.0)`.
- **Junctions.** Keep the guard, the slide, the tang overhang over the web (C1) and
  the magazine-release land (`mag_pill` 4108, on the frame above the panel). The
  `GRIP_ZONE_PATH` (1492) and fillets (1540–1541) are rebuilt on the new strap.
- **Magazine.** Re-rake it to 22° (see the exception above): `build_magazine`
  (4678), the well (`pocket_loop`, `band_well_loop` 4670–4674), `CATCH_WINDOW`
  (1340), the rocker slot, and the item's `magazine` attachment direction
  (−0.374607, 0, −0.927184).
- **Sockets.** `grip` [−0.046994, 0, −0.055004]; `support` the same with y 0.0142.

**Y2K:**

- **White part:** the upper housing (`build_upper`, 2843; slot 2).
- **Pills:**
  - `FRONT_SERRATIONS` (4) and `REAR_SERRATIONS` (5): `serration` (2678) and
    `SERRATION_PATH` (2609–2626), slanted 21.2°, about 3.5 wall to wall and 11.4
    tall, 5.71 pitch. They become upright pills: width 3.5, length
    `pill_for_slot(3.5, 11.4)`, same centres.
  - `CUTOUT` (2633), a 14.7 × 6.5 rounded rectangle with r 1.6: becomes a pill
    14.7 × 6.5, horizontal.
  - `TOP_SERRATION_X` (1276), the anti-glare grooves: get pill ends across the top.
  - `RAIL_GROOVE` (1513) already has round ends: make r = half width.
  - `SPLIT_SLOTS` (2607) are lines (round ends only).
  - The rail cross-slots `RAIL_SLOTS_MM` are unchanged.
- **Rounds:** see `Y2K_ROUNDS["k09"]`.
  - `profile()` (2653): the top chamfer 2.0 × 1.4 becomes R3.0, and the bottom step
    becomes R1.5.
  - `REAR_CHAMFER` (1269) becomes R3.0.
  - `END_BREAK` (2606) becomes R2.0.
  - The frame's dust-cover and guard molded edges go to 2.5.

### K-24 (`klali-k24/build-k24.py`)

**Grip:**

- **Frame and section.** Rebuild it as the rifle module, G0 (−25.18, −81.2).
  `GRIP_A`, `GRIP_STRAP_TOP`, `GRIP_O` and `GRIP_N` (1396–1399) go to 22°. Drop
  `GRIP_LENGTHEN`/`GRIP_SLIM` and `grip_fit` (1400–1411). `_grip_bottom` and
  `END_PLANE_DEG` (1465–1471) become a cap square to the axis at s 82–88. This
  breaks the 13.166° chevron with the magazine pad; the cap is a separate datum now.
  `grip_datums`/`family_panel_corners`/`family_panel` (1636–1745) become the
  `kf.panel_corners("rifle")` values; the construction already matches.
- **Egg field.** `W_GRIP`, `W_STRAP_FRONT`, `W_STRAP_BACK`, `EGG_C` and `EGG_FADE`
  (1762–1775) are replaced by the flat-flank section.
- **Grooves, parting line and cap.** `BACKSTRAP_GROOVES` (1768) becomes 6 at 7.0.
  `PARTING`/`SEAM_A`/`SEAM_B` (1600–1605, 1783): keep a grip parting groove square to
  the axis at s 7 (3 above the panel top). `GRIP_CAP_H` (1780) stays at 6.0.
  `build_heel_cap` (3088) gets the plan `grip_section(grow=1.0)`.
- **Guard.** The guard's rear-bottom fillet (`STRAP_FILLET` 1498 R8,
  `OPENING_REAR` 1494) runs back to the new G0.
- **Socket.** `grip` [−0.06233, 0, −0.110411]. Update `GRIP_HAND_S` (3653) to 41 and
  `write_moving_parts` (6807–6871).

**Y2K:**

- **White part:** the upper housing and fore-end (`build_upper`, 3769; slot 2).
- **Pills:**
  - `FRONT_GROOVES` and `REAR_GROOVES` (3571–3572), `GROOVE_PATH` (3569): the
    slanted parallelogram about 13 × 41 concept units at S 0.70, axis
    `GROOVE_AXIS`. They become upright pills of the same wall-to-wall width, at the
    same pitch.
  - `SERRATIONS` (3619), the forward-assist notches 0.9 wide: upright pills
    0.9 × 8.0.
  - `VENTS` (3623) and `FRONT_VENTS` (3663, `front_vents` 3988): pills.
  - `slot_spec` (1887): pass `radius = half` for the M-LOK slots (`MID_MLOK` 1815).
  - `INDICATOR_SLOT` (3676): a pill.
  - Leave the charge slot (`CHARGE_SLOT` 3603), the ejection port (3579) and the
    feed window as they are, apart from rounds.
- **Rounds:**
  - `TOP_BREAK` (3545) 3.0 × 2.8 becomes R4.0.
  - `BOTTOM_BREAK` 1.5 becomes R2.0.
  - `END_BREAK` 0.8 becomes R2.5.
  - `EDGE_MOLDED` (1784) 2.0 becomes 2.5.
  - The stock perimeter (`StockDesign` 5068) goes to R3.

### K-57 (`klali-k57/build-k57.py`)

**Grip:**

- **Grip bar.** The bar is the rifle module, G0 (−27.0, −11.0). `g1`/`g2` (2023–2027)
  become the 22° front and back strap lines through G0 (in concept X, Z mm). The
  skeleton's 14° (`T14`) applies to the bar **and** the thumbhole edges `tx`
  (2031); `T22` covers both. `GRIP_D` (2048) becomes 47.0.
- **Grip frame and heel.** `grip_nt`/`grip_pt` (2111–2116) are re-based on the 22°
  axis. `Z_BOT`, `CAP_X` and `CAP_T` (2047–2057) make the cap square to the axis at
  s 82–88, with the heel bottom near z −92.6.
- **Section and panel.** `round_outline` (2135) and `LowerDesign` (2178) take the
  R8/R6 section. The panel and emblem come from `kf`; `_grip_emblem` is at 2245.
- **Sockets.** `grip` [−0.064152, 0, −0.040211], dir 22°. Update `nodes_record`
  (3211). `support` is unchanged.
- **Thumbhole.** Width 51.5, square to the axis; see above.

**Y2K:**

- **White part:** the upper band, rear block, collar and sight bridge (slot 2):
  `build_upper` 2585, `build_collar` 2644 and `build_bridge` 2664.
- **Pills:**
  - `groove_outline` (1337) slanted 22°: the uses at 2596 (6 × 7.73 × 21.53, pitch
    11.55), 2758 and 2894 (3.2 × 12) become `pill_outline(xc, zc,
    *pill_for_slot(w, h))` upright.
  - `obround` uses (1377; the ear slot 2593, the sling 2210, the lens 2708) are
    already pills.
  - `rrect` recesses with r < w/2 (2600–2602) become pills.
- **Rounds:**
  - `Plate("upper"/"block", ch0/ch1=1.5)` (2589, 2669) chamfers become R2.5.
  - The upper's `corner_loop` corners (2587, radius 0.0) become R3.0 on the outer
    profile corners.
  - The collar and bridge ch 1.0 become R1.5.
  - Lower molded edges go to R2.5.
  - The ears (2896) and the trigger stay crisp.

### K-86 (`klali-k86/build-k86.py`)

**Grip:**

- **Grip frame.** The grip is the rifle module, G0 (−34.08, −45.4). Set `GRIP_DEG`
  (1927) to 22.0. `GRIP_F0`, `GRIP_A` and `GRIP_N` follow.
- **Section.** `GRIP_D` (1932) becomes 47.0. `W_EGG`, `EGG_P`, `EGG_P_UPPER` and
  `W_GRIP_BACK` (1940–1942) give way to the flat-flank R8/R6 section.
- **Cap, panel, strip and grooves.**
  - `CAP_T`/`CAP_LIP` (1933–1934) become the 6.0 cap at s 82–88, 1.0 grow.
  - `PARTING_T` (1935) is set to s 7.
  - `GRIP_PANEL` (1938) becomes `kf.panel_corners("rifle")` and `PANEL_RADII`.
  - `STRIP_N` (1936) becomes 41.0.
  - `BACK_GROOVES_T` (1937) becomes `groove_stations("rifle")`.
  - `grip_panel_loop` (2047) and `grip_emblem_loops` (2062) follow.
  - `_notch_backstrap` (2177) follows.
- **Thumbhole.** `THUMB` (1950): the front edge is the backstrap line; the width stays
  about 96.6 square to the axis.
- **Guard.** `GUARD_HOLE`'s rear edge "on the grip axis" (1948) goes to 22°.
- **Socket.** `grip` [−0.071224, 0, −0.074611].

**Y2K:**

- **White part:** the spine (fore-end beam, receiver, comb and cheek riser; slot 2).
- **Pills:**
  - `groove_outline` (1531) slanted 22°, 10.3 × 28.7, pitch 15.4: `FRONT_GROOVES` 5
    and `REAR_GROOVES` 6 (1539–1540, used at 1786) become upright pills
    10.3 × 30.9.
  - The split slots (1791–1793) are lines: give them round ends only, and make the
    nose one upright.
  - `BUTT_GROOVES` (3369–3370) become pills 7.0 × `pill_for_slot(7, 34)`.
  - The muzzle-brake ports (2774) keep their axis with full pill ends.
  - Rounded rectangles with r < w/2 at 1803–1806, 1906 and 2054–2059 become pills
    where they are decorative cutouts.
  - The rail slots (3519–3581) are unchanged.
- **Rounds:**
  - `TOP_BREAK` (1559) 3.0 × 2.8 becomes R4.0.
  - `BOTTOM_BREAK` 1.5 becomes R2.0.
  - `END_BREAK` 0.8 becomes R2.5.
  - The `NOSE_CHAMFER` (1556) vertical edges get R2.
  - Lower molded edges go to R2.5.
  - The bolt knob, the handle and the safety stay crisp.

### K-03 (`klali-k03/build-k03.py`)

**Grip:** none. The knife handle (`H_*`, 1525) is a hammer-grip oval, so KG-22 does
not apply.

**Y2K:**

- **White part:** the blade (`build_blade`, 1147; slot 2) becomes white ceramic. The
  edge band (slot 6) becomes the ceramic edge.
- **Pills:**
  - `GROOVES` (1531) handle grooves, slanted (`LEAN`) 3.0 × 11.42, r 0.8:
    `groove_loops` (1672) becomes upright pills 3.0 × `pill_for_slot(3.0, 11.42)`.
  - `pill_loops` (1682) and the fuller (`FULLER_OUT` 947, r = h/2) are already
    pills.
  - The jimping notches become pill-ended.
  - The T-slot and latch window (`SLOT` 2018, `WINDOW` 2040) are functional and are
    unchanged.
- **Rounds:**
  - `SPINE_BREAK` (938) 0.5 chamfer becomes R1.0, on the spine and the ricasso only.
    The cutting edge and the swedge stay sharp.
  - `G_ROUND` (1804) 1.0 becomes R1.5 on the handle perimeter.
  - The guard and the release stay crisp.

## 5. Rebuild commands

Run these from the SuperSpec root. Standard first, then Y2K:

```powershell
$blender = 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe'
$w = 'crates/engine/src/studiospec/assets/industrial/weapons'
foreach ($g in 'k09','k24','k57','k86','k03') {
  & $blender --background --factory-startup --threads 1 --python "$w/klali-$g/build-$g.py" -- "generated/klali-$g/rebuilt"
  & $blender --background --factory-startup --threads 1 --python "$w/klali-$g/build-$g.py" -- "generated/klali-$g/y2k" --variant y2k
}
```

Review the regenerated output before copying it into the library:

- `generated/klali-kXX/rebuilt/kXX.glb` and `kXX.blend` go to `klali-kXX/`.
- `generated/klali-kXX/y2k/kXX-y2k.glb` goes to `crates/engine/src/studiospec/assets/tokyo-y2k/weapons/`.

Update each item's attachments from `kf.hand_socket(...)`. Capture the per-gun views
and the family sheet as in the earlier revisions (`generated/progress/`). Then
re-run the scripts in `generated/klali-grip-standard/scripts/` to check the
overlay: the red standard should coincide with the rebuilt grips.

## 6. Controls standard (KC-1)

This standard covers the parts that recur across the four guns, in both variants.
The K-03 knife is out of scope.

**Reference point.** Every part is placed from the trigger face point **F**, the
item's `trigger` attachment. That is the same point the grip's 70 mm reach is
measured from (`grip_datum`), so grip, trigger and guard form one rigid layout. F
does not move, so the `trigger` socket keeps its position on every gun.

**Local frame:** mm from F, x forward (muzzle), z up.

**Style rules:**

- Crisp 0.3–0.5 breaks on controls.
- True circles for buttons and knobs.
- Protrusions stay subtle.
- No change in function: each gun keeps its mechanism, handedness and moving
  parts.

### Current state (measured from the shipped GLBs)

Raw numbers: `generated/klali-grip-standard/controls-measured.txt`.

| | K-09 | K-24 | K-57 | K-86 |
|---|---|---|---|---|
| Trigger width (shoe / blade) | 7.8 | 8.0 | 7.8 / 6.0 | 8.0 |
| Trigger shape | concave crescent (concept) | curved face, flat rear | flat face, toe ledge, R1.8 tip (r04) | concave crescent ×0.885 (concept) |
| Trigger height (above / below F) | 13.7 / 9.9 | 5.0 / 12.9 | 11.5 / 14.0 | 7.8 / 11.8 |
| Pivot and pull | pin x +3 on the front pin row | 10° about its top (`TRIGGER_TOP_M`) | `TRIGGER_PIN` (concept 180, −19) | 8° about `TRIGGER_PIN`, pin row z −8.5 |
| Guard opening (L × H) | 40.3 × 22.8 | 50.1 × 23.0 | — (the support loop, 83 × 80) | 66.5 × 22.0 |
| Opening top above F | 11.6 | 4.4 | 14.0 (hole top) | 7.4 |
| Guard bar (thickness × width) | 5.2 × 16.2 | 13.5 × 15.3 (the lower) | 11 × 29 (loop rail) | 10.0 × 16.0 |
| Magazine release | 12 × 6 pill on a 13.5 × 7.5 land, both sides, rockers | round Ø11 in a raised hex fence, right side | hex r6.2 on the collar, both sides | hex r7 (`HEX_RELEASE`), both sides |
| Cross-pin heads | Ø3.0 | Ø4.5 | hex | Ø3.6 |
| Status lens | 6.4 × 1.8 R0.85 | 12 × 2.2 R1.0 | 10 × 3.6 obround (round-counter window) | 12 × 2.2 R1.0 |

### References

- **Pistol triggers:**
  - The K-09 README's modern-pistol survey (G19 Gen5, P320C, VP9, P-10 C):
    trigger 7.8 wide, guard 16.2 wide, guard opening about 23 × 40.
  - A Glock Gen5 GPT shoe measured "almost 10 mm"
    ([outdoorlife](https://www.outdoorlife.com/gear/best-glock-triggers/)).
  - Stock Glock Gen5 travel about 0.38 in, and Gen4 take-up about 0.244 in
    ([pewpewtactical](https://www.pewpewtactical.com/best-glock-triggers/),
    [TTAG](https://thetruthaboutguns.com/gear-review-apex-tactical-glock-enhancement-trigger-and-plunger)).
- **AR-15:**
  - Magazine release button about 0.45 in.
  - QD sockets for 0.375 in studs.
  - Takedown pins 0.25 in, with about 8.5 mm heads.
- **No published inner-opening drawing** exists for mil-spec AR guards
  ([ar15discounts](https://ar15discounts.com/products/mil-spec-ar-15-aluminum-trigger-guard/),
  [primaryarms](https://blog.primaryarms.com/?p=10399)). The opening therefore
  follows the pistol survey plus 6 mm of gloved-finger room.

### Trigger KT-1 (`TRIGGER_*`, `trigger_outline`, `trigger_half_width`, `trigger_pose`, `trigger_node`)

- **Shape:** a real shoe with a flat face, a short toe hook and a blunt tip, on a
  defined blade. It is not a crescent. This is the K-57 r04 language, put on the
  family datums.
- **Side outline from F, before fillets:**
  - Face: flat and square to the bore, from the blade down to z −5.0 (R3).
  - Toe: ramps forward and down on 22° to a 3.5 mm toe ledge at (3.5, −6.41) (R1.5).
  - Tip: blunt **R1.8** at (3.5, −11.0).
  - Sole: flat, back to the heel at (−3.5, −11.0) (R2).
  - Rear edge: rises **parallel to the grip (22°)** to the knee at (−7.8, −0.36)
    (R3.6).
  - Blade: runs straight up, its rear at x −7.8, to 4 above the pivot (hidden).
  - Shoe depth at F is 7.8.
- **Widths:**
  - Shoe **7.8** below z +1.0; blade **6.0** above z +3.0; linear taper between.
  - The frame slot is 6.8 (0.4 clear each side).
  - Breaks: **0.5 × 45°** on the shoe, **0.4** on the blade.
- **Pivot:**
  - Pin Ø3.6 at **(−3.0, +16.0)** from F, 6 inside the frame above the opening top.
  - The K-57 matches it: a trigger-housing boss on the lower rises into a pocket in
    the upper, so the pin is 4 inside the frame. Its pin heads are hidden behind the
    upper's overhang.
- **Pull:**
  - **12°** about **+Y** through the pivot; the shoe swings aft.
  - Face travel 3.4 mm at F on every gun.
  - Reset is the same arc back to 0°.
  - Clearances (self-tested): at rest and at full pull, the tip clears the bar by
    1.0 or more and the shoe stays 2 or more inside both walls.
- **Moving-part node:**
  - The origin is **on the pivot**, rotation axis [0, 1, 0], `pull_deg` 12,
    `reset_deg` 0 (`trigger_node(F, pivot_z)`).
  - The trigger mesh is authored at rest in that node's frame.
- **Y2K:** same part. Controls stay crisp.

### Guard (`GUARD_*`, `guard_opening`, `guard_front_x`, `guard_outline_points`)

- **Opening:**
  - **23.0 high**: top at F + 10.0 (the frame edge the blade leaves), bottom at
    F − 13.0.
  - **46.0 long at F's height**: front inner wall F + 24.0, square to the bore; rear
    inner wall F − 22.0, **parallel to the grip axis (22°)**.
  - Corners R2 top-front, R4 top-rear, R5 bottom-rear, R5 bottom-front.
  - 0.8 × 45° break round the opening on both flanks.
- **The rear wall and the front strap.** On the K-09, F → strap is 22.0, so the
  rear wall **is the front strap continued upward**, as on a G19. On the rifles the
  wall sits above the grip; the strap starts lower, at G0.
- **Bar:**
  - 16.0 wide, at least 6.0 thick; its bottom is at F − 19.0.
  - Section bottom corners R3.
  - Underside square to the bore.
  - It meets the front strap with the grip's R8 fillet (`STRAP_TOP_FILLET`). Where a
    rifle lower continues below the bar (K-24, K-86), the underside stays the
    lower's own line down to G0. Do not move the grip's z_G0.
- **Front face:** flat, square to the bore, 6.0 ahead of the inner wall (F + 30.0).
  12.5 flat across with R1.85 side rounds and a side-view R4 into the underside.
  Where the magazine-well block stands within about 10 mm ahead, the bar runs into
  it instead (K-24, K-86).

### Magazine release KMR-1 (`MAG_RELEASE_*`, `mag_release_loops`)

- **Button:** a **true-circle Ø10.0**, its face standing 1.5 above its land. The
  face is flat with a 0.4 × 45° break.
- **Land:** Ø14.0, recessed 0.6 into the flank. The button therefore stands only
  **0.9** above the surrounding flank.
- **Press:** 2.0 along the flank normal.
- **Fence:** only where one exists today (the K-24's anti-drop fence), and it
  becomes a **round** ring: inner Ø13.0, wall 2.0, 1.2 proud.
- **Per gun (function):** position, handedness and the catch mechanism behind the
  button stay as they are.

### Other recurring controls

| Part | Standard | Guns |
|---|---|---|
| Fixed cross-pin heads | Ø3.6, 0.3 proud, 0.3 break, round (no hex) | all four (K-57 hex pins become round) |
| Takedown push-pins | Ø8.5 domed head 0.6 proud on the left; Ø6.3 flush end with a 1.0 detent groove on the right (the K-24's LOW-01) | K-24, K-57 (front and rear takedown), K-86 (front takedown pin) |
| Status-indicator lens | 12.0 × 2.2 **full pill** (R1.1), 0.15 below its face | K-09 (6.4 × 1.8 now; its rear plate is 15 wide), K-24, K-86 |
| QD sling socket | flange Ø13.0, ring Ø11.2, bore Ø9.5 (0.375 in stud), 7.0 deep | K-24, K-86 (`QD_R` 5.0 now) |
| Webbing slot | 32 × 7 pill (1.25 in webbing) | K-24, K-57 (16 × 7 now, too short for 1 in webbing) |
| Round knobs | true circles; flutes on a 60° pitch (44° flute, 16° land); 0.8 × 45° end-face break; 0.3–0.5 elsewhere | K-24 charging knob (D16), K-86 bolt knob (D30): language unified, sizes kept |

### Kept per gun (deliberately)

- **K-57 guard.** The trigger hole is the bullpup's support loop, and the hand
  wraps it. Only the trigger (pivot F + 16) and the bar's 0.8 opening break follow
  KC-1.
- **K-57 status window.** The 10 × 3.6 obround is a round-counter display, not a
  status lens. Its size is set by the digits.
- **K-09 trigger safety blade.** This is the striker pistol's trigger-safety
  function. It keeps its 1.9 half-width slot in the KT-1 face.
- **Selector and safety levers.** The mechanisms and throws differ:
  - K-24: AR selector, 90°.
  - K-86: rotating safety, 45°, on its pin row.
  - K-57: ambidextrous paddle.
  - K-09: none.

  Only the breaks (0.4) and true-circle hubs are unified.
- **Charging and bolt operation.** The mechanisms and travel differ: K-24 side
  charger, K-57 charging bar and ears, K-86 bolt handle and knob. Knob language is
  unified (table above); sizes are kept.
- **Bolt and slide releases.** The mechanisms differ: K-09 slide-stop lever, K-24
  hex button, K-86 paddle ahead of the guard. Their breaks follow the 0.3–0.5 rule.
- **K-09 takedown lever.** This is the pistol's takedown function, a lever, not a
  push-pin.
- **Sights and rails.** These are function-specific.

### Per gun

`trigger` sockets are **unchanged**, all with direction [−1, 0, 0]:

- K-09 [0.010543, 0, −0.029698]
- K-24 [−0.00025, 0, −0.049225]
- K-57 [−0.004, 0, −0.015]
- K-86 [−0.008163, 0, −0.019366]

New trigger node origins on the pivot (m), with axis [0, 1, 0] and 12° pull:

- K-09 [0.007543, 0, −0.013698]
- K-24 [−0.00325, 0, −0.033225]
- K-57 [−0.007, 0, 0.003]
- K-86 [−0.011163, 0, −0.003366]

Guard world values (mm):

| Gun | Opening top / bottom z | Front wall x | Rear wall x at F's height | Bar bottom z |
|---|---|---|---|---|
| K-09 | −19.70 / −42.70 | 34.54 | −11.46 (on the front strap) | −48.70 |
| K-24 | −39.23 / −62.23 | 23.75 | −22.25 | ≤ −68.23 (the lower's underside to G0 −81.2 stays) |
| K-86 | −9.37 / −32.37 | 15.84 | −30.16 | −38.37 |

Line numbers below are from 2026-12-05 and may have moved under the per-gun edits.
Search by name.

**K-09:**

- **Trigger.** Replace `TRIGGER_PATH`, `TRIGGER_PATH_R12`, `TRIGGER_FACE_PATH`,
  `trigger_map` and `TRIGGER_SHIFT`/`TRIGGER_FORWARD`/`TRIGGER_STRETCH` (~3135–3162)
  in `build_trigger` (~3347) with `kf.trigger_outline()` placed at F. Keep the
  safety blade (`BLADE_SLOT_HALF` ~3153) in the face.
- **Pin and pull axis.** `TRIGGER_PIN` (~4100) moves to F + (−3, 16): world (7.54,
  −13.70) mm. It was x +3.0 on the front pin row, so the `PINS[0]` row moves with it.
  `TRIGGER_AXIS` (~1549) becomes the pivot rotation.
- **Guard.** `OPENING_CONCEPT`/`OPENING_PATH` and `GUARD_TOP`/`GUARD_REAR`/
  `GUARD_HEIGHT`/`GUARD_FRONT` (~1412–1440) become `kf.guard_opening()` at F.
  `GUARD_EDGE`/`GUARD_BOTTOM_EDGE`/`OPENING_EDGE` (~1534) become the KC-1 breaks;
  `W_GUARD` 8.1 is kept (16.2).
- **Magazine release.** `mag_release` (~4155), `mag_pill` and
  `MAG_LENGTH`/`MAG_WIDTH` (~1464) become a Ø10 round on a Ø14 land. **Move
  `MAG_CENTRE` (~1459) 2.4 aft, to (−20.0, −28.7)**, so the land clears the
  opening's rear-wall break by 1.1 or more. Then re-fit the rocker openings
  (`cut_rocker_openings`) and the catch window to the round button. Their function
  is unchanged.
- **Lens and pins.** `INDICATOR` (~2647) becomes 12.0 × 2.2 full pill.
  `PIN_RADIUS` (~1516) becomes 1.8.

**K-24:**

- **Trigger.** Replace `TRIGGER_PATH_R12`, `TRIGGER_AXIS`, `TRIGGER_SHOE`,
  `TRIGGER_TOP_M` and `_trigger_shoe_path`/`TRIGGER_PATH` (~4364–4412) in
  `build_trigger` (~4462) with KT-1.
- **Pivot and pull.** The node origin goes to the pivot (−3.25, −33.23) mm.
  `TRIGGER_PULL_DEG`/`TRIGGER_PIN_DEG` (~3648) become 12° about the pivot. The
  pivot lands next to today's trigger pin `PINS[0]` (~5396); put the pin on it.
  Update `write_moving_parts` (~6776).
- **Guard.** `OPENING_TOP`/`OPENING_BOTTOM`/`OPENING_FRONT`/`OPENING_REAR`/
  `OPENING_RADII` (~1493–1495) become `kf.guard_opening()` at F. The top rises
  5.6 and the length goes 50 → 46. `GUARD_FRONT`/`GUARD_REGION` follow.
- **Magazine release.** `MAG_RELEASE` (~5398, r5.5) becomes r5.0. The
  `MAG_RELEASE_PROUD` 2.6 becomes 1.5 on a 0.6 land. The hex fence (`FENCE_*`,
  `mag_release_loops` ~5413) becomes a round fence of Ø13 inner, 2.0 wall, 1.2
  proud.
- **Pins and sockets.** `PIN_R` (~5397) becomes 1.8. `TAKEDOWN_PINS` (~5402) are
  already KC-1. The QD values (~1822) are already KC-1. `SLING_SLOT` (~5040) is
  already 32 × 7; make it a pill.
- **Lens and knob.** `INDICATOR_SLOT` (~3676) gets R1.1. The charging knob
  (`build_charging_handle` ~5636) gets the 0.8 end break; it has it already.

**K-57:**

- **Trigger.** `TRIGGER_OUTLINE` and its constants (~2062–2095) become KT-1. Its
  shape is already the source of KT-1; the changes are the rear edge 14° → 22°,
  the shoe chamfers 0.6 → 0.5 and the tip at F − 11. `TRIGGER_PIN` moves to the
  pivot at F + (−3, 16), with a housing boss on the lower. Update `nodes_record` with `trigger_node(F, 16)`.
- **Magazine release.** The hex release buttons in `build_collar` (~2648–2656, hex
  r6.2) become Ø10 round on a Ø14 land, at the same places.
- **Pins and sling slot.** The hex pins in the lower-flank hardware (~2329) become
  round KC-1 heads; the front and rear takedowns become KC-1 push-pins. `SLING`
  (~2050) becomes a 32 × 7 pill if the butt has room; otherwise keep the length
  and make it a pill.

**K-86:**

- **Trigger.** Replace `TRIGGER_PATH`/`TRIGGER_SCALE`/`TRIGGER_SHOE`/
  `TRIGGER_ORIGIN` (~3272–3287) in `build_trigger` (~3309) with KT-1.
- **Pin and pull.** `TRIGGER_PIN`/`TRIGGER_PULL` (~3887) go to the pivot
  (−11.16, −3.37) mm, 12°. The trigger pin rises 5.1 off `PIN_ROW_Z` −8.5. Either
  move the pin row (sear pin and safety pivot) with it, keeping D12's one-row rule,
  or keep the row and accept the trigger pin above it. The row move is preferred.
- **Guard.** `GUARD_HOLE`/`GUARD_RADII`/`GUARD_REAR_SHIFT` and `TRIGGER_SHIFT`
  (~1946–1949) become `kf.guard_opening()` at F. The length goes 66.5 → 46: the
  gloved-finger room is now the family's.
- **Magazine release.** `HEX_RELEASE` (~3274, hex r7) becomes a Ø10 round on a Ø14
  land at the same centre (58, −25), both sides. The catch pivot `PINS[2]` is kept.
- **Pins, sockets and knob.**
  - `PINS` heads (r1.8) are already KC-1. The M10 front takedown pin becomes a
    KC-1 push-pin.
  - `QD_R` (~1962) and `BUTT_QDS` follow `QD_CUP`.
  - `INDICATOR` (~1581) gets R1.1.
  - The bolt knob (`KNOB_*` ~2834–2847) keeps D30 and takes the 60° flute pitch
    (8 flutes now, at 45°) and the 0.8 end break.

**Evidence:** `generated/klali-grip-standard/controls-standard-overlay.png` (and
`kXX-controls-overlay.png`).

- **Red:** KT-1 trigger at rest, its pivot, the guard opening, the bar bottom and
  the front face, and the Ø10/Ø14 magazine release.
- **Pink:** the full-pull pose.
- **Grey:** the current gun, on a 10 mm grid through F.

Scripts: `generated/klali-grip-standard/scripts/measure-controls.py` and
`render3.py`.
