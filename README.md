# LevelSpec

The **LevelSpec 2 vector preview** adds `.level.svgx` authoring, a local 2D/3D
inspector (`npm run dev`), separate wall/floor/stair meshes, automatic UVs and an
optional Blender bake. See [the SVGX guide](docs/SVGX.md) and [release gates](docs/IMPLEMENTATION.md).
The v1 interfaces described below remain available for compatibility.

Default generate, trace, author, concept and finalize commands now construct native
geometry and publish validated v2 SVGX. Custom proportional declarations use the
[native concept API](docs/CONCEPTS.md). See
[producer APIs, commands and legacy compatibility](docs/PRODUCERS.md).

Reference-aware architectural authoring is an additional preview. See the
[authoring guide](docs/REFERENCE_AUTHORING.md) for buildings, façade repetitions,
roof attachments, GLB props, saved reference cameras, image overlays, and the
checked-in multi-view rooftop acceptance fixture.
For experimental **image-to-playable reconstruction**, including photo comparison,
independent acceptance evidence, an optional vision model and explicit collision
exports, see the [reconstruction guide](docs/RECONSTRUCTION.md).

LevelSpec 2 exports **GLB, glTF, FBX and Quake BSP2** from the CLI and workbench;
see [export formats and tool setup](docs/EXPORTS.md).

A level is a **program**, not a mesh. You write down what a place *is* — rooms,
what is next to what, where the walls and doors and stairs go — and a
deterministic compiler owns every coordinate that comes out of it.

The point is that the compiler can then be held to a standard no hand-built
geometry meets. Across the 9 authored levels and 380 floor plans in this repo,
the compiled output has **0 coplanar-same-normal face pairs and 0 intersecting
volumes**, and its navmesh is **100% reachable with 0 playable islands**. A
naive build of the identical specs — each box individually watertight, correctly
wound, and passing every half-space test — produces hundreds of both.

```
spec (JSON or a drawn plan)
  → compile()        11 passes; every coordinate decided here
  → validate()       geometry, navigation, tactical gates
  → bakeNavmesh()    independent re-derivation from the solids
  → geometry / OBJ / Quake .map / OpenSCAD / CadQuery / DXF / SVG
```

## Drawing a map

Writing a LevelSpec by hand means converting shapes into rectangles in your
head, and you cannot tell whether you got it right until you compile and walk
it. So there is a layer above: you draw the map, one character per cell.

```
layer ground z=0 height=5 roof=no

legend
  T  t_spawn   "T Spawn"   spawn
  L  long_a    "Long A"    lane   +0.8
  /  ramp_up   "Ramp"      ramp
end

plan
##################
#TTTTTT#####LLLLL#
#TTTTTT///////LLL#
##################
end
```

Two rules do most of the work:

- A letter is floor; `#`, `.` and space are not.
- **Where two different areas touch, that is a doorway** — exactly as wide as
  the run of cells that touch. Where they do not touch, there is a wall.

Openings need no declaration, because a gap you draw in a wall *is* the
opening. Areas are not rectangles either — each letter's cells are decomposed
into maximal rectangles on the way out, so an L-shaped site costs nothing.

Use a wall and separately positioned openings when a route needs independent
entrances. Position hints use grid cells; repeated directives receive unique IDs:

```text
wall entry hall
arch entry hall 2 at=4,8
arch entry hall 2 at=12,8
```

One wide doorway counts as one semantic entrance after v2 migration. Two
entrances need a wall pier or separate paths between them.

## The map library

380 floor plans in three sets. `maps/cs/` holds 111 real competitive layouts
and `maps/traced/` another 110: their footprints are traced from published
radar images and their elevation comes from the radar's own shading.
`maps/hand/` holds 159 originals authored directly in the DSL. Every one of
them passes the same gates as a hand-authored level, because that is what they
are.

```bash
python3 tools/trace_radar.py "reference/cs-maps/Mirage/Mirage - Radar.png" \
    --cells 48 --bands 5 --out maps/traced/mirage.plan   # footprint
node tools/finalize.ts                                    # elevation + gates
node tools/plans.ts                                       # compile + report
```

`reference/cs-maps/` is the complete source archive the traces came from — 475
images across 234 map pages, covering CS 1.6 through CS2, official and
community, including cut and unreleased maps. 140 of those are radars (122
single, plus 9 upper/lower pairs for the two-storey maps); the rest are
screenshots and logos kept as provenance rather than as inputs. `index.tsv`
records which map each file belongs to and where it came from.

Not every radar becomes a map. 17 are Danger Zone or open-terrain layouts whose
radars have no distinguishable background, so a trace of them is one solid
rectangle — they are excluded rather than shipped as a filled square.

These are **topology reconstructions, not measured copies** — proportions are
approximate, and no assets, textures, models or map files from any shipped game
are used or reproduced.

## Commands

```bash
npm run compile   # build + validate every authored level, write artifacts
npm run gen       # the procedural generator, still used as a fallback
npm test          # 244 assertions
```

## Why it holds together

Two rules, applied everywhere:

- **One owner per boundary edge.** A wall between two rooms belongs to exactly
  one of them. Overlaps are impossible rather than cleaned up afterwards.
- **One owner per junction square** — the same rule, one dimension down.

Everything else follows. Ramps inset for a wall that already exists rather than
burying a stringer inside it; risers seal every open elevation change so you
cannot walk off a ledge into the void; a flight's ends live in the two areas it
joins so the compiler can read their real heights.

The validators are not warnings. `generateLevel` and `loadAuthored` both throw
rather than hand back a level that fails one, so a broken floor cannot reach a
player.

## License

LevelSpec source code and original documentation are licensed under the
[MIT License](LICENSE). Third-party dependencies and any retained third-party
notices remain subject to their own licenses. Reference photographs, game
radars, screenshots, logos, and other third-party assets are not relicensed
by this license; their inclusion as references does not grant reuse rights.

## AML editor, SuperSpec export and Plaza Lab

LevelSpec is the procedural level editor and AML compiler built on SuperSpec. Authors can edit the layout live in the web editor or generate AML from an agent or script. LevelSpec owns its language, diagnostics, construction kits, city catalogs, project sources and both Industrial Courtyard styles.

**Export SuperSpec project** downloads an editable `.ssproject` with the level placed in the startup scene. **Export asset pack** produces a standalone collection of ordinary SuperSpec prefabs, materials, meshes and companions. Open a game in SuperSpec and choose **Import pack**. Select the root to place the whole level or reuse individual buildings and materials. LevelSpec retains the independent editable AML source.

### Develop locally

The SVGX workbench commands above use the TypeScript compiler. For the AML editor, use Node 24 and the pinned Rust toolchain. The default development install links the sibling SuperSpec checkout. Build the Studio SDK there with `npm ci` and `npm run build --prefix studiospec`. From this checkout run `npm ci` and `node compiler/tools/engine-sdk.mjs`. Use an external `CARGO_TARGET_DIR`.

```sh
npm run levelspec -- validate projects/klali-stoa-modern-industrial/scene.aml --json
npm run levelspec -- preview projects/klali-stoa-modern-industrial/scene.aml
node projects/klali-stoa-modern-industrial/stage-studio.mjs generated/stoa/project.studio.json
npm run levelspec -- export generated/stoa/project.studio.json --out generated/stoa.ssproject
```

Staging includes Stoa's 35 named camera views. The exporter accepts either a `.aml` source or a version 1 World Studio `project.studio.json` entry and resolves its companions with the native compiler. Use an `.sspack` output name to import the same collection into an existing game.

For the browser editor, install the `wasm32-unknown-unknown` Rust target and the matching wasm-bindgen CLI. Run `./tools/rust.ps1 wasm`, then `npm run dev:rust`. For a native-host editor use `npm --prefix compiler run dev:native`. The browser and CLI share the AML compiler.

### Generate a level in the browser

Open **Level Builder** (`/?builder=1`). Under **Project files**, open an authored AML level with its companions, a saved `.level.zip`, or a reference project. Industrial Courtyard offers two material styles. Klali Stoa builds its AML from a measured site survey and includes 35 camera views.

Use **Site plan** to select a parcel or building and locate its AML. Fit a plaza to its boundary in metres, set entrances and road width, then choose the program, furnishings and seed. A shared street can cross several parcels. The editor writes the resulting geometry into the editable AML. The same inputs reproduce the same layout.

Run `npm run plaza` for the [top-down Plaza Lab](compiler/tools/plaza-generator/README.md). In Level Builder, select a plaza or draw three or more corners and choose **Study outline in Plaza Lab**. Compare parks, open squares, container ports and warehouse yards on that outline. Export SVG, metric JSON or fitted construction AML. `npm run build:plaza` creates a standalone offline copy.

Level Builder starts in **Draft**, with simplified materials and a single shadowless sun. Choose **Finished** to preview the authored lighting and materials. **Generate level** builds the authored layout and runs the collision and sampled navigation checks. Select a finding to inspect its location. **Walk** explores the compiled scene.

**Save editable level** keeps the AML, models, camera views and companion settings together. Reopen that ZIP in Level Builder to keep editing the procedural source. Use **Export SuperSpec project** or **Export asset pack** to work with the resulting game objects and materials in SuperSpec.

- [AML reference](compiler/docs/AML.md) and [schema](compiler/schema/aml.xsd)
- [Browser construction kits and supported parcel programs](compiler/docs/BROWSER-CONSTRUCTION.md)
- [Industrial Courtyard](compiler/demos/industrial-courtyard/README.md) and [sample maps](projects/README.md)
- [Authored maps and game delivery](compiler/docs/WORLDSPEC-WORKFLOW.md)
- [Engine SDK dependency](docs/SUPERSPEC.md)
- [Authoring and review workflows](docs/README.md)
