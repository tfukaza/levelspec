# Framed Window Block kit

The pilot reconstructs the Tokyo office block from ItemSpec props. The
original building is the reference for exterior shape and street-level detail.
The remix adds one office bay and one floor, retains the same entrance, and
uses the recessed linear drain shared by Silver Slab and Teal Tower.

| Assembly | Fit and reuse |
| --- | --- |
| Window field | The street pitch is 1.39 m and the floor pitch is 3.36 m. Interior panes share the same dimensions. Each interior joint has one mullion. The starter pane and fitted end pane seat under the perimeter frame. An off-grid remainder changes the end pane while keeping the interior pitch. |
| Distant upper street course | `upper-street-course.geometry.json` retains the fitted ends and glass recess for seven through thirteen bays. `@standard/tokyo-office/framed-window-office-courses.prefab.json` enables opaque mullion batches and the upper-course replacement at 40 m. The fascia remains a separate visual, and entrance, ground-floor storefront, and side window assemblies have their own representations. |
| Enclosure | Wall panels own the actual window and service openings. The repeating window inserts, grilles, service doors, footing, roof deck and coping derive dimensions or placements from the enclosure. The west wall and lobby opening are the width datum. |
| Roof fittings | The overrun, mechanical units, duct and conduit have separate placement datums. The deck owns the equipment contact weathering. |
| Entrance | The cast stair, mortar and wearing stones, threshold, fixed lights, pivot leaves and furnishings use their respective mounting datums. Imported artwork and stair geometry reuse the original companions. |
| Drain | The original trench fittings and the shared recessed drain fit the same cast pocket. The remix has a bearing adapter between the cast pocket and stock frame. |
| Forecourt | Width and depth affect the paving mesh. The top slot uses the canonical 3.12 m honed-stone MaterialSpec repeat with a requested density of 128 texels/m. Receiver-specific weathering on other parts retains its own bindings. |

Place individual entries through Item Studio by their `@standard/tokyo-office/framed-kit/`
keys. Shell collision belongs to the building placement wrapper. Its dimensions
follow the envelope independently of the visual props and their LODs.

To stage an editable project from a frozen Tokyo review project, run from the
SuperSpec checkout root and supply the source project directory and a new
destination directory. The destination may be under `generated/`.

```text
node crates/engine/src/studiospec/tools/stage-framed-window-pilot.mjs BASE_PROJECT DESTINATION reconstruction
node crates/engine/src/studiospec/tools/stage-framed-window-pilot.mjs BASE_PROJECT DESTINATION remix
```

The reconstruction uses the source project’s street, fixtures and surrounding
buildings. The remix uses a separate preview court. The resulting
`kit-placements.json` lists the catalog keys, placement transforms and overrides.
