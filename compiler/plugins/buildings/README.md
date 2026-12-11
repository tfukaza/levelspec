# Construction plugins

StudioSpec's development CLI and web editor run the same TypeScript generators. Both emit ordinary game-object prefabs in metres, with right-handed Z-up coordinates.

| Generator | Editable inputs | Output |
| --- | --- | --- |
| `construction.banded-corner` | 4.08 m width and depth modules, floor count or height, upper-storeys shell, roof plant and collision | Recessed stone plinth, repeated glazing, coping and open roof well |
| `construction.dark-ribbon` | Width, depth, floors or height, roof unit, planter and terminal distance | Ribbon courses, fitted reception, replaceable equipment and a 160 m terminal shell |
| `construction.narrow-stepped` | Floor count or matching height, solid or upper-storeys shell, roof equipment or paired vents, collision | Full stock Narrow Stepped Midrise models, 3.20 m facade courses and independent roof and podium collision on the original 13.40 × 10.60 m footprint |
| `construction.framed-window` | Width, depth, floor count or height, shell, roof unit, collision, storefront door, interior prefab, distance LOD | Catalog facade, lobby, roof and entrance models, a 150 m terminal shell or 40 m street course replacements, and physical steps and thresholds |
| `construction.framed-office` | Width, depth, floor count, shell and optional interior prefab | A simplified Framed Window Office envelope with a fitted facade grid, independent collision and a ground-access doorway |
| `construction.screened-service` | Floors or height, shell, roof unit | Screened elevations with switchback stair treads, soffits and roof landings |
| `construction.external-stair` | Floors or height, shell, roof unit | Two exterior stair runs with fitted landings and a separate roof flight |
| `construction.teal-tower` | Width, depth, floors or height, shell, roof unit, planter, collision and terminal distance | Two curved curtain-wall wings, a recessed podium and a distant canopy |

For a stock midrise, save this request as `tower.build.json`.

```json
{"generator":"construction.narrow-stepped","parameters":{"floors":8,"shell":"solid","roofUnit":"equipment"}}
```

```sh
superspec object-build tower.build.json --out tower.prefab.json
```

Place the result in AML beside the map with `<object id="tower" src="tower.prefab.json"/>`. The native compiler publishes its geometry, embedded materials and collision using the usual scene build. Repeated courses reference the same model.

For a game with live editing, publish the required model prototypes with `superspec-studio` on the path or set `STUDIO_CLI` to that executable.

```sh
node tools/publish-model-library.mjs tower.prefab.json --out generated/tower
```

Serve the generated files under the web game's `tower/` directory. Open `office.html?kit=narrow-stepped&library=./tower/model-library.json`. The game loads the baked prefab and one GLB per distinct prototype. **Edit building** loads the generator on demand. Applying a valid floor count reuses the loaded models and replaces the collision. Download the prefab to build and bake the edited level. A library built from an upper-storeys shell supports upper-storeys editing with the prototypes it contains.

The stock `office.html` starter uses the framed-office envelope and an authored lobby from `@standard/architecture/office-lobby.prefab.json`. To supply your own interior, put a checked prefab in `context.interior` and select `parameters.shell = "ground-access"`. Its origin sits on the finished lobby floor.

To enable dimension edits on the detailed Framed Window kit, build the supported parameter choices as prefabs. Pass each additional prefab to the library publisher with `--include edited.prefab.json`. The publisher deduplicates their geometry and materials by source and parameters. Open `office.html?kit=framed-window&library=./office/model-library.json`. An additional floor reuses the facade courses and fetches its corresponding terminal-shell prototype when the edit is applied.

Set `lod` to `street-courses` to replace each office row's frame and panes at distance while retaining the detailed podium, fascia and instanced mullions. `lodDistance` overrides the selected mode's default transition in metres.

For a Framed Window office with an authored floorplan, set `shell` to `ground-access` and `context.amlInterior` to `true`. Add an `<interior>` child to the AML `<object>` placement. Level Builder’s **Edit buildings** panel creates that placement and edits rooms, joins, openings and theme in their original source locations. The TypeScript generator assembles its exterior. The shared native/Wasm builder fits the frontage, room finishes, furniture, reflections and collision. [Rotated two-room example](../../crates/engine/src/construction/fixtures/framed-ground.aml)

Teal fits each curtain-wall course to a building-local XY guide. Each `render.model` guide has a `start`, a `closed` flag and an ordered `segments` array. A segment has a `to` point and can supply two cubic Bézier `controls`. A closed guide ends at its start. The game-model publisher compiles the fitted bays with the scene CLI (`superspec` or `RUST_CLI`) and keys the template by geometry source, parameters and guide. Include each edited wing shape you intend to ship in a standalone game. Level Builder can compile newly drawn shapes through its browser Wasm host.
