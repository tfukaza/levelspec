# Dark Ribbon office kit

The authored `@standard/tokyo-office/dark-ribbon-block.geometry.json` supplies the
reference geometry, finishes and fittings. Place the procedural version from
`@standard/tokyo-office/dark-ribbon-office.prefab.json` or open a part prefab in StudioSpec
under `@standard/tokyo-office/dark-ribbon-kit/`.

| Part | Geometry and fit |
| --- | --- |
| Lobby wall, frontage and glazing | The wall owns its through-openings and seats. The stair, canopy, reception finish and backing, and transparent glazing use the fixed west-side entrance datum. The stock lobby is a visual room. |
| Street and rear ribbon courses | The 3.25 m storey course keeps each window band at its own recess depth. Additional full bays retain the reference mullion rhythm. |
| Service courses, corner covers and crown | A dark recessed gasket backs each course joint. Folded metal covers terminate the four corners outside the panel interfaces. |
| Foundation, roof deck and coping | The footprint determines the span. Roof-access contact sediment follows the fixed hatch, while each mounted vent has its own flashing and weathering. |
| Reception planter and roof vents | Both parts use local bearing datums. The kit seats are also compatible with the Framed Window planter and main roof unit. |

Floor count changes the placement of repeated courses and the location of the
roof. Each course of an elevation shares its local source and parameters with
identical courses. Larger footprints need differently sized shell courses,
coping and decks. The generator preserves canonical envelope collision
independently of the visual components.

The terminal shell groups each elevation into a continuous panel with recessed
window ribbons and an open street portal. The parapet encloses the visible roof
well while the corner wraps, entry canopy and roof housings retain the building's
silhouette. BuildingSpec supplies the coping outline and roof well with the shell
dimensions. Authored roof-unit and planter swaps keep their independent placements.
Set `parameters.terminalDistance` in the generator request to override the transition distance.
The [terminal fixture](../../../fixtures/dark-ribbon/terminal.aml)
includes the stock footprint and a wider rotated variant.
