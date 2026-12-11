# Tokyo Screened Service Midrise kit

The `construction.screened-service` plugin assembles the parts in
`@standard/tokyo-office/screened-kit/`. The stock baked object is
`@standard/tokyo-office/screened-service-midrise.prefab.json`. The original
`@standard/tokyo-office/screened-service-midrise.geometry.json` is the reference
for the exterior and stair geometry. Both catalog forms use smoked upper
office glazing, clear street glazing, and satin sash frames. The standalone
item keeps the fixed-height enclosure and open depth behind its lower screen.
The procedural kit fits a wall-mounted service riser to that space.

| Assembly | Catalog parts | Fitting rule |
| --- | --- | --- |
| Street | `ground-core`, `ground-office`, `ground-entry-screen`, `ground-approach`, `ground-vestibule-glazing` | Place at the building origin. The upper enclosure bears on the ground core at 3.76 m and the office panel ends at 3.79 m. The recessed drain in the approach receives the grate in the existing `frontage/screened-service-entry` item. That item also carries the lobby hardware and visible interior backing. |
| Office bays | `office-course`, `office-header` | The 3.60 m module includes the recessed opening, glazing, frame, sill, and head flashing. It begins at 3.79 m at the front face. The 0.85 m header closes the top of the last bay behind the upper screen. |
| Enclosure and screen | `envelope`, `lower-screen`, `upper-screen`, `west-rainwater` | Lower screen begins at 2.97 m and meets the fixed upper screen at 14.96 m in the reference. Party-wall door openings follow the 3.60 m stair datum. Variant heights extend the enclosure, lower screen, and supported rainwater run without scaling the openings or hardware. |
| Exterior stair | `stair-course`, `stair-landing`, `stair-door`, `stair-supports`, `stair-roof` | A standard course joins two same-pitch flights through the rear turn. Its arrival and the front landing are flush at 3.788 m above the course origin. The precast front guard turns the corner to the raked side cheek, which follows the flight to the rear turn. The inset closed service door has a separate threshold level with the landing. The roof course joins the last standard landing to the 26.30 m roof deck in the reference. |
| Roof | `roof-deck`, `roof-housings`, `roof-west-unit`, `roof-hardware` | The enclosure supplies the roof surface. Coping and the stair bridge seat at that surface, and the housing curbs sit on it. The west unit's bearing is 0.43 m above the deck. The Dark Ribbon paired vents fit the same 2.18 by 7.42 m curb. Intake and ridge details travel with their respective housing. |

The reference has six standard stair courses. Each additional course raises the
deck and roof by 3.60 m. The legal six-to-nine-course range uses unscaled
prototypes for the standard stair, its landing and door, and the office bay.
Height-dependent enclosure and riser pieces take the additional course count
as `extraFloors`. The 115 m stair and roof alternatives simplify small rail
profiles or intake detail and retain the building outline, door openings, and
primary fall protection.

For an authored ground floor, use `shell="upper-storeys"` with building
membership. The generated envelope and supports begin at 3.60 m. The first
generated landing top is 3.788 m, which is the connection level an authored
stair or corridor needs to meet. The generated prefab owns the stair's canonical
collision and the kit supplies the visible geometry. The stock closed doors
terminate at the service core.
