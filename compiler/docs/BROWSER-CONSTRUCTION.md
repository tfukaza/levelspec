# Browser construction

Level Builder edits AML and compiles it with the LevelSpec WebAssembly compiler. Its TypeScript kits and parcel fitter produce the same prefab and physical records consumed by the development CLI. Coordinates use right-handed Z-up metres. A saved editable level contains the AML, generator inputs and source companions. A SuperSpec project contains the resulting game objects, meshes, collision and materials.

## Buildings

The plan tools and CLI resolve the following names through [the kit catalog](../plugins/buildings/catalog.ts). The generator request carries parameters, seed and optional context. Its settled output is an ordinary StudioSpec prefab. The editor’s modular sizing controls read the same [dimension table](../plugins/buildings/dimensions.ts) as the builders.

| Editor kit | Generator | Geometry and representative fixture |
| --- | --- | --- |
| Framed Window office | `construction.framed-window` | Modular street and return elevations, opening, lobby, roof and course LOD. `plugins/buildings/framed-office.test.ts` compares furnished ground, upper-storey and standard kit prefabs. |
| Framed office envelope | `construction.framed-office` | Box-rendered envelope, ground-access portal, roof plant and canonical solids. The same test spawns resized and rotated envelopes and checks visual-only output. |
| Narrow Stepped Midrise | `construction.narrow-stepped` | Stock podium, repeated upper courses, roof and optional equipment. `narrow-stepped.test.ts` checks tall and upper-only variants and shared draws. |
| Screened Service Midrise | `construction.screened-service` | Screen courses, equipment and repeated switchbacks. `screened-service.test.ts` checks stock, taller and upper variants and collision. |
| Banded Corner | `construction.banded-corner` | Projecting bands, repeating wings and coping around an open well. `banded-corner.test.ts` covers the footprint extension and upper shell. |
| Dark Ribbon office | `construction.dark-ribbon` | Ribbon bays, fitted street lobby and optional terminal LOD. `dark-ribbon.test.ts` checks facade, frames and collision. |
| External Stair Block | `construction.external-stair` | Stair approach, switchbacks and roof. `tower-stair.test.ts` checks the published and resized modules. |
| Teal Tower | `construction.teal-tower` | Analytic wings, constant glazing pitch, entrance and terminal shell. `tower-stair.test.ts` checks extensions and retained replacement geometry. |

The browser also compiles AML buildings defined by profiles, entrances and footprints. [Construction](../crates/engine/src/construction/mod.rs) owns this policy. The Wasm target links the same code as the native compiler.

| AML family | Producer and fixtures |
| --- | --- |
| Generic buildings, frontage and massing | `construction/procedural.rs` resolves footprint rings, entrance edges, floor heights and massing. The architecture builder resolves surfaces, openings, collision and walkable geometry. |
| Modern Industrial | `construction/modern_industrial` supplies office, glass office, metal office, ribbon office, service and production hall typologies. The project also retains the rectangular industrial courtyard and massing declarations. See `crates/engine/tests/modern_industrial{,_elevations,_frontage}.rs` and the Photographic and Painterly courtyard starters. |
| Fitted rooms and floorplans | `construction/interior.rs`, `graphic_pop`, `floorplan.rs` and `framed_shell.rs` fit rooms, walls, glazing, lighting, circulation and furniture. The production interior themes are Graphic Pop, Sculpted White and Blue Glass. Module fixtures check room joins and door clearances. |
| Interior layout study | `tools/interior-layout-generator` fits orthogonal annotated footprints and authored wall seams. Its TypeScript planner also covers the 2D Media Display Lounge study. The lab exports fit JSON and SVG. `layout.test.mjs` and `app.test.mjs` cover four themes and interactive wall edits. |

## Plazas, yards and surveyed levels

| Inputs | Browser implementation | Fixture |
| --- | --- | --- |
| Parcel boundary, gates or open program, authored centerline, seed, density, elevation and optional shared paving frame | [Parcel fitter](../tools/plaza-generator/fitted-plaza.ts) runs the layout, reserves door approaches and lowers the exact record to physical AML. `parcel-road.ts` and `parcel-walk.ts` own multi-parcel cuts and seam openings. | `tools/plaza-generator/parcel-road.test.mjs` checks rotated, stacked and disconnected parcels. `fitted-plaza.test.mjs` checks compilation. |
| [Plaza Lab](../tools/plaza-generator/README.md) and fitted gardens | `editor/plaza.html` and **Fit plaza** share `layout.ts`. `garden-blocks.ts` and `garden-shapes.ts` lay out interior groves, lawns, timber decks and walks. `plaza.ts`, `frontage.ts`, `aprons.ts` and `planting.ts` fit borders, bridge landings, courts, furniture and lights. | `layout.test.mjs` covers concave sites, clearances and repeated seeds. `fitted-world.test.mjs` checks compiled surfaces and collision in native and Wasm builds. |
| Industrial yards | `layout.ts` composes logistics, port, utilities and workshop programs. Road alignment, parking and offloading courts, working/staff clearances, paint, paving and equipment share the fitted layout. | `layout.test.mjs` covers the West Court, forklift transfer floors, splayed frontage and clear crosswalks. |
| Authored AML floors using `@standard/plaza.prefab.json` | `construction/plaza` expands stock garden, industrial and pedestrian floor declarations, paths and physical layers in Wasm. | `crates/engine/tests/plaza_asset.rs` and the Stoa floor parcels. |
| Klali Stoa | [Stoa generator](../../projects/klali-stoa-modern-industrial/generate-stoa.ts) expands the checked-in survey, stair flights, freight roads, floor parcels, office envelopes, interiors and hall. The floor atlas uses `floor-treatment.ts` and `floor-loading.ts` to draw alternative loading and walking studies from that survey. | Project `port.mjs --check` verifies the shipped AML. `floor-road.test.mjs` and `floor-parcels.test.mjs` cover the surveyed road and floor connectivity. |
| Tokyo Office Street | [Sidewalk fitter](../../projects/tokyo-office-street/sidewalk.ts) converts the staged city source into paired curb ramps, tactile paving, cover apertures and bollard placements. The Pocket Park example uses authored AML and catalog parts. | The sidewalk fixture checks both receiver profiles, tactile rows and named placements. |

The filesystem publishers in the project directories stage AML and companions, compare authored fixtures or render review sheets. Browser generation needs the original survey or AML and its logical companions. Historical Kowloon building-dresser studies use their archived compiler and data. See the [demo inventory](../../demos/README.md) for those snapshots and the [LevelSpec guide](../../README.md) for active entry points.
