# Tokyo Y2K interiors

Open **Sample item → Standard asset library → Tokyo y2k** in Item Studio. Each of
the four families has separate wall, ceiling, floor, stair, door, and window
definitions. Reference them as `@standard/tokyo-y2k/<family>/<part>.geometry.json`.

| Family | Architectural details |
| --- | --- |
| `sculpted-white` | Molded plaster returns, recessed opal light boxes, disk pendants, embossed rubber, and cast stair treads. |
| `blue-glass` | Raked blue laminate with ceramic frit, stainless clamps, folded ceiling cassettes, and mineral tile. |
| `graphic-pop` | Red lacquer inlays, checker vinyl, fluorescent ceiling troffers, and a stair with red side cladding. |
| `media-lounge` | Molded acoustic pads, CRT wall recesses, disk ceiling panels, and low guide lights. |

All four use metres and a local Z-up coordinate system. Dimensions and finish
controls are declared in each definition. Architectural infill has opaque PBR
finishes, including the blue laminate, etched panels, vision panels and windows.
The default geometry includes the near-view fittings and edge profiles.

Use the integrated modules to carry a room's architecture into its fittings.

| Assembly | Placement and fit |
| --- | --- |
| Sculpted White curved waiting bay | `curved-wall`, `curved-cove`, and `furniture/curved-banquette` share the same floor-level placement, `radius`, and clockwise `turn`. At the default 2.30 m radius and −90° turn, their center is local `[0, -2.30]`, their tangent starts in +X, and the last section is at `[2.30, -2.30]`. The cove includes an upward-facing opal strip and an opaque fascia. |
| Blue Glass meeting suite | `service-spine` supplies the rounded enamel plinth, cable lid, inset opal strip, and a 0.74 m worktop attachment. Its front is local −Y. Align a desk top to the spine's worktop and use the light attachment for a corresponding local fixture. |
| Graphic Pop casework | `casework-surround` supplies the floor datum, end fittings, top fascia and light trough for `furniture/media-rack` bays. Four standard 1.55 m racks fit at local X = `0.837 + 1.55 × bay`, Y = 0.23 m, Z = 0, using zero-based bay numbers and a rack height of 2.4 m. In the built-in grid, choose `wideDisplayBay` and the first `wideDisplayRow` using one-based indices. `wideDisplayRows` opens up to three adjacent tiers. Set `showcaseDepth` below the existing open depth to fit a closer back panel. For a shallow multi-tier display, `showcaseSpotPositions` locates the pinholes by their fractional distance across each tier, starting from the bottom tier. |
| Media Lounge booth | `curved-booth-wall` and the curved banquette share the floor-level start and quarter-turn geometry. Use a dark banquette finish to carry the violet cove and acoustic panels down to the seating. The stair also supports a short lit stage step. |

| Module | Default fit |
| --- | --- |
| Floor | 3 × 3 m. The XY origin is the near left corner and the walking surface is local Z = 0. |
| Ceiling | 3 × 3 m. Place the origin at the room's soffit elevation. Fixtures can project below it. |
| Wall | 3 × 2.7 m. The origin is the bottom left of the front face. +X runs along the bay and thickness extends toward +Y. Match the assembly depth to the selected family. |
| Door | 1.10 × 2.20 m rough opening. Place at the lower-left edge and set its width, height and depth to the host. |
| Window | 1.50 × 1.20 m rough opening. Place at the lower-left edge at the host sill elevation. |
| Stair | 5.04 m run, 3.00 m rise and 1.40 m width. The flight ascends in +X. Its lower and upper attachments are on the tread centerline. |

In AML, place these modules with `<visual-item>` and supply the chosen ItemSpec
controls in `parameters`. Keep the native slabs, stair flight, wall cutouts and
window blockers as the level's collision and navigation inputs. Graphic Pop and
Media Lounge walls provide explicit visual cutout variants. Use a separate host
with the door or window module for Sculpted White and Blue Glass. Door swing
controls set the authored leaf pose. A level implementing interactive door motion
owns the live collider and state changes.
