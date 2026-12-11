# Tokyo Y2K interiors

Open any of the four current studies with the lighting files beside its AML entry. The `.views.json` files hold saved eye-level and detail cameras.

| Scene | Room |
| --- | --- |
| [Sculpted White](sculpted-white.aml) | A fitted window perch leads into the celadon waiting pocket. The curved counter connects to an east-wall worktop. A clear public aisle leads to the rear corridor. |
| [Media and Display Lounge](media-display-lounge.aml) | The curved booth, CRT console, recessed display corner, and wall-supported listening perch form one perimeter. A continuous lit hood ties the shelves across the corner. |
| [Blue Glass](blue-glass.aml) | One six-seat table follows a plumb opaque cobalt partition. Clear floor-to-ceiling glazing with slim metal framing opens the rear and east views. |
| [Graphic Pop](graphic-pop.aml) | A full-height ruby and ivory cubby wall turns the stair corner under a fitted soffit. The lounge and worktable share a continuous white floor. |

The [procedural Graphic Pop pilot](procedural-graphic-pop/README.md) fits a lobby and commons into the Framed Window office using AML room plans.

Earlier studies remain available for comparison.

| Scene | Room |
| --- | --- |
| [Media Lounge](media-lounge.aml) | The curved booth and raised loveseat each have a round table. A low console sits under the built-in screens. |
| [Display Lounge](display-lounge.aml) | The staggered display shelf and capsule tower wrap onto adjacent walls. Two sofas share a low table off the entrance path. |

Use a native SuperSpec build that includes the Tokyo Y2K catalog. The studio assets are in the sibling SuperSpec checkout, and the AML refers to them by catalog key. For the current development checkout, run this command from LevelSpec after building the native SuperSpec CLI.

```powershell
& "$env:CARGO_TARGET_DIR/debug/superspec.exe" validate demos/tokyo-y2k-interiors/sculpted-white.aml --json
```

The LevelSpec launcher checks the pinned distribution. [Consuming SuperSpec](../../docs/SUPERSPEC.md)

The room shells and internal partitions are opaque. Blue Glass uses transparent exterior panes backed by separate collision geometry. The desktop CRT’s tinted housing surrounds an opaque chassis. AML validation exercises geometry and sampled navigation. Lighting bakes and renders are generated separately.

## Mounted Klali displays

The Graphic Pop and Media and Display Lounge entries above include the mounted Klali display props. Open the same room entry to review the current architecture, furniture, finish and display lighting together.

Both rooms group the four Klali models and the K-03 knife on fitted decorative mounts. Graphic Pop integrates three 160 mm-deep display tiers into the white-lit cubby wall. The Media and Display Lounge uses five 145 mm-deep rounded recesses built into the staggered casework. Both use recessed pinhole spotlights aimed at the mounted props. The `klali-wall-display` view frames each display.

## Floor plan and sightlines

Sculpted White and the Media and Display Lounge were drawn in plan before rebuilding the ceiling, built-ins and lighting. The lounge uses its middle for arrival and browsing. Its continuous rear deck and recessed toe line connect the booth and CRT console to the east-hand run. The display hood and concealed opal strip turn with the upper shelves. Sculpted White groups the waiting table and visitor chair inside one curved waiting pocket. Its desk has public and staff approaches on opposite sides.

The finished main-room ceilings are 3.120 m in Sculpted White and 3.167 m in the Media and Display Lounge, each raised 0.420 m. The lounge entry retains its 2.420 m vestibule. Both rooms and Graphic Pop use polished mineral resin with a fine sheen variation and box-projected room captures over the walking surface. The `floor-reflections` and `floor-finish` views show the low-angle finish under the installed lighting.

## Fitting furniture to the shell

Share the wall’s floor origin, rotation, radius and signed turn between the wall, its bench and its cove. Place the table inside the seating arc and leave room to enter around at least one end. Align freestanding groups with a room feature such as a pendant row, floor inset or service rail.

Plan the last shelf bay and the corner return together. Carry shelf heights, toe recess and light through the turn. In Graphic Pop the cabinet head meets the finished ceiling and the end meets the stair-side termination. Keep the joinery clear of the stair and walking aisle.

Check the approach and exits with doors in their authored pose. Keep physical proxies for the furniture that shapes those routes. These demos use simplified collision proxies and sampled routes. Review the furniture at standing eye height in the baked scene, including seams, floor contact and the light that reaches built-in recesses.

In the combined lounge, closely spaced emitters light the straight and curved ceiling coves. An area light at the booth fixture softens the table shadow. The display bays use directional washes and the open entry door leads into a small lit vestibule.

## Ceiling construction and services

Sculpted White has three backed plaster joints with a 6 mm opening and 9 mm recess. The reception pendants share a surface conduit that ends at their canopies and a ceiling feed cover. Separate supply and return grilles serve the waiting area and corridor, with an access hatch beside the return.

The Media and Display Lounge uses six staggered ceiling panels below the opaque roof. Their 8 mm joints have backing set 5 mm behind the finished plane. Separate supply and return grilles occupy the center panel and booth. A clipped conduit joins the display downlight and junction box, with an access hatch in the same service zone. Two 3 mm splices detail the rear satin rail.

Blue Glass has a rounded cove below four broad plaster panels with backed joints. The finished field is at 2.883 m. A continuous 2.700 m perimeter soffit meets the glazing and cobalt partition heads. The boardroom uses flush downlights, separate air grilles and a ceiling hatch. See `ceiling-cove`.

Graphic Pop has a warm plaster recess over the seating and worktable, with a concealed opal strip following the rounded perimeter. The field finishes at 2.830 m and the surrounding 2.700 m plane meets both cabinet runs. The raised stair soffit retains clearance above the landing. The service grilles and hatch occupy the work-zone panel. See `ceiling-tray`, `ceiling-fit` and `stair-ceiling-throat`.

The `ceiling-services` and `ceiling-joinery` views show service details at standing eye height. Small fittings use shared probe bounce. The ceiling services have opaque backing.

## Furniture and lighting

Use baked surface lighting on large fixed receivers and shared probe bounce for small spotlit fittings where individual lightmaps would be noisy. The lounge's six wall-mounted CRTs share two mounting rows, use three static display programs and receive direct light from local runtime spotlights. The Macintosh sits over a fitted drawer stack with folded satin pulls, backed reveals and a projecting worktop edge. The reception counter collision follows its curved footprint. Use the saved detail views to check attachments and finishes and the authored routes to verify sampled standing circulation.

Blue Glass and Graphic Pop use a concealed ceiling wash and baked area or line lights. Blue Glass subdivides the cove lights along the continuous housing to keep the wash even. Its clear façade recipe uses a constant tint and a soft local reflection without authored surface relief. In Graphic Pop, each standard cubby and every wide display tier has recessed fittings across both runs. The polished white floor picks up soft reflections from the room.

The `window-perch`, `desk-connection`, `connected-millwork`, and `listening-perch` views show furniture meeting the architecture. The `console-electronics`, `desktop-shell`, and `screen-wall` views show the molded electronics and metal finishes. The room checks sample approaches to the waiting area, public and staff sides of the desk, media booth, display wall and listening perch.

In Display Lounge, the serpentine sofa and staggered cubby cabinet receive room bounce from probes. The crescent loveseat uses surface lighting to keep the broad curved shell evenly shaded. A dedicated interior probe volume covers the cubby face and individual recesses so they can borrow the white wash without surface lightmaps. The capsule tower uses surface lightmaps. Three runtime spotlights provide direct light and shadows. Contact ambient occlusion stays active in the baked view with a 10.5 cm radius and 7.5 cm thickness for seams and floor contacts.

Fourteen directional line lights in `display-lounge.lighting.ts` extend the staggered shelf's white wash down the recesses. Each line uses three samples in the bake. The shelf controls its diffuser through `lampOutput`, and the tower uses `lightOutput`. When dimming or moving the staggered shelf, adjust the corresponding `display-bay-` lines and rebuild lighting.

## Graphic Pop anime finish study

The finish study is generated from the current Graphic Pop room. It sets up the brighter seating, directional edge gleam, color bands, and a polished floor. The saved Studio project uses a WebGL floor reflection preview and retains a box-projected probe response for game delivery.

From the sibling SuperSpec checkout, stage and publish the study with the current native build.

```sh
node ../levelspec/demos/tokyo-y2k-interiors/stage-graphic-pop-anime.mjs generated/graphic-pop-anime/source
npm run lighting:publish -- generated/graphic-pop-anime/source/project.studio.json --out generated/graphic-pop-anime/published --ultra
npm run lighting:screenshot -- generated/graphic-pop-anime/published/project.studio.json --graphics ultra
```

[Procedural Sculpted White reception](procedural-sculpted-white/project.studio.json) uses the shared Framed Window ground-floor layout and fits a cool white reception and waiting area.
