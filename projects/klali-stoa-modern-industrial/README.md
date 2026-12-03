# Stoa · Modern Industrial

This Studio scaffold ports Klali's original 64 × 64 m Stoa layout. The sunken
west court, two playable storeys of the central hall, bridge, east colonnade
and raised terrace carry the original brush bounds. The port retains the two
sets of stair geometry and all 30 spawn markers. Eight two-storey offices
occupy the four lane blocks. Each pairs a long court office with a shorter
cross-lane office at the stair landing. Six pedestrian paths mark the
court walks and cross lanes. BuildingSpec uses them and the surrounding
geometry to choose each front. The entrances are visual. Painterly Industrial
Courtyard finishes, grass, trees, and glazing come from the Standard catalog.

Two 64 m offices form the east and west perimeter. The east office has two
storeys of fixed curtain-wall glazing. The west office faces the sunken court
with graphite cladding and ribbon windows on both floors. The central hall
has a ribbed steel factory ground floor and a concrete second-floor gallery.
A set-back third storey has narrow Industrial Courtyard glazing on its outer
façades and along the open lightwell. The north wall of the lightwell has a
concrete power bay. The north and south
spawn yards use factory wall runs for the cover, divider returns, and back walls.
The painted head trim carries the team color. Long cover runs use seeded pipe
layouts fitted to the wall bays. Klali uses the surveyed wall brushes for collision.

The AML selects office wings using the building `subtheme` attribute and
selects the factory walls using `src="@standard/industrial/factory-wall-run.item.json"`
on `visual-item`. Wall dimensions, `services` (`none`, `auto`, or `pipe`),
`seed`, and `trimTint` are ItemSpec parameters on that placement.

Eight outdoor floor parcels use the shipped plaza kit. The sunken court,
two hall approaches and two west landings use staggered stone frontages
aligned to a common paving origin. A continuous 2 m asphalt service lane
links the north and south yards through the east colonnade. It follows the
floor study's east alignment, with eased approaches around the yard walls.
The narrowest openings determine its width. The full-size cargo and parking
study remains separate from the playable map.

[`floor-aml.mjs`](floor-aml.mjs) takes the parcel outlines and levels from
the brush survey and shares road geometry across their gates. The plaza
slabs replace the top 5 cm of the visible supports. The original collision
solids remain intact. Additional planting stays inside the seven existing
ground-level beds. Two catalog timber benches replace placeholders on the
raised arcade. The indoor and upper floors keep their surveyed finishes.

Very Low keeps the glazing, stairs, room partitions and columns. Low adds
worktops, monitors, cabinets and ceiling lights. The standard delivery uses
the authored furnishings. Mobile geometry selection happens before static
batching and resource pruning. Lighting can retain shadows from removed props.

The editable AML and the independent Studio placements are in
[`scene.aml`](scene.aml) and [`studio-props.json`](studio-props.json).
The Studio composition hangs two courtyard plugs from third-floor steel arms
and mounts four on the concrete power wall. The wall leads use the demo's
orange, blue, red, and gold molded-rubber finishes.
[Pendant ItemSpec](hanging-power-plug.item.json) · [Wall outlet ItemSpec](wall-power-outlet.item.json)

Stoa uses painterly cast shadows. The standard bake uses 16 lightmap texels
per metre and allows up to 128 samples per texel for shaded interiors.
The shared lightmap denoiser stays enabled. Both mobile tiers share a 2-texel
per metre lightmap bake with a 4 m probe grid. They use 128-pixel textures,
the distant wall, outlet and foliage geometry, and sampled color on selected
opaque surfaces. The standard
delivery also carries the authored material layers.
Mobile probe bounds cover the arena and perimeter offices. The outer decks
extend beyond the probe volume. Retained samples keep their original spacing
and coefficients.
Set `STOA_MANIFEST` to the published build's `manifest.json` and
`RUST_CLI` to the native compiler when running `node --test layout.test.mjs`.
The assembled check includes imported meshes and instanced placements.
[Lighting profile](stoa-painterly.lighting.ts)

The two ground-floor hall panels above the `hall-spotlights` view have live
spots. The rest of the hall and colonnade fixtures and the BuildingSpec
office fixtures contribute to the bake. Open the hall view with
`fixtures=off` to compare the live spotlights. High and Very High carry local
reflection probes for the central hall, glazed upper gallery, west office, east office and east
perimeter glazing. Compare `perimeter-east-glazing` and `lane-metal-probe` with local
reflections enabled, then open the same view with `reflectionprobes=off`.

## Open in Studio

From the SuperSpec checkout, use the native executables built from the
current Modern Industrial implementation. Use the SuperSpec revision selected by the LevelSpec pin.

```powershell
cargo build --locked --release -p superspec-cli --bin superspec --bin superspec-studio
npm run build:native-viewer
node ../levelspec/projects/klali-stoa-modern-industrial/stage-studio.mjs
& "$env:CARGO_TARGET_DIR/release/superspec-studio.exe" serve --ui generated/native-viewer
```

At the printed address, open `/native.html` and choose **Open scene or project**.
Select `levelspec/generated/klali-stoa-modern-industrial/project.studio.json`.
Choose **Build lighting** to bake the assembled scene, including the independent
plugs and sign. **Open baked scene** shows the selected graphics tier.
Use **Inspect lighting** and click the hallway wall or plug to see how it is lit.
To inspect the architectural layer on its own, open `scene.aml` in the
World editor. After making source changes, run `stage-studio.mjs` again and
reopen the bundle.

```powershell
& "$env:CARGO_TARGET_DIR/release/superspec.exe" validate ../levelspec/projects/klali-stoa-modern-industrial/scene.aml --json
& "$env:CARGO_TARGET_DIR/release/superspec-studio.exe" check ../levelspec/generated/klali-stoa-modern-industrial/project.studio.json
```

The AML was ported from the frozen original brush survey, which matches
Klali's `src/maps/stoa.ts` at `f319476`. The axis conversion is
`[x, y, z] → [x, -z, y]`. Run `node port.mjs --check` from this project to
verify the checked-in port. Running it without `--check` regenerates the AML
from the survey. Run `node --test *.test.mjs` for layout and delivery checks.
Set `RUST_CLI` to the current native executable to include the compiled
entrance direction and landing clearance checks.
The measurements below predate the perimeter-office rebuild.

## Bake and measure the map

Run from the SuperSpec checkout. The first command compiles the frozen brush
survey through Klali and checks that the result matches its movement, spawns
and bot navigation. The publisher includes that gameplay layout in each mobile
map budget. Each tier has a ceiling of 32,000,000 file bytes, including deferred
resources and baked lighting.

```powershell
$project = "../levelspec/projects/klali-stoa-modern-industrial"
$out = "generated/stoa-component-lod"
node "$project/stage-studio.mjs" "$out/draft.project.json"
node ../klali/node_modules/tsx/dist/cli.mjs "$project/game-layout.mjs" "$out/brush-layout.json"
node tools/lighting/publish.mjs "$out/draft.project.json" --out "$out/published" --navigation "$out/brush-layout.json"
```

Open the editable project with its published lighting using
`superspec-studio serve --project generated/stoa-component-lod/published`.
Choose the saved lobby, bridge, lane or north-yard camera to inspect the same
frontages as the game traversal. The perimeter views cover the two office walls
from playable height, including the north glazing and the southeast corner join.

```powershell
node tools/capture-still.mjs "$out/published/project.studio.json" --view perimeter-west --out "$out/perimeter-west.png"
```

The publisher compiles the AML once for the desktop and mobile lighting settings.
Pass `--ultra` to add a separate still-capture build.

Pass the published generation's `tiers` directory to the route benchmark.
The Chrome DevTools slowdown is 6× at 720 × 1280 for Very Low, and 4× at
900 × 1600 and 1920 × 1080 for Low. Each scenario records a cold traversal
and three warmed runs over the lobby, bridge, lane and north yard. Each warmed
run covers 7,200 frames across the four views.

```powershell
$env:BROWSER_ARGS = "--use-angle=d3d11 --ignore-gpu-blocklist"
node "$project/benchmark.mjs" $tiers midrange-phone "$out/benchmarks"
node "$project/benchmark.mjs" $tiers high-end-phone "$out/benchmarks"
node "$project/benchmark.mjs" $tiers basic-laptop "$out/benchmarks"
```

The perimeter route shows both office walls from player height and both spawn
wall junctions. The route uses glTF Y-up metres. [Perimeter route](perimeter-route.json)

```powershell
node "$project/benchmark.mjs" $tiers midrange-phone "$out/perimeter-benchmarks" --views "$project/perimeter-route.json"
```

To test the connected game, install the published tiers into a sibling Klali
checkout. The installer checks the complete mobile bundles, shared collision
and canonical bot layout before making the edition selectable.

```powershell
node tools/delivery/install-klali-stoa.mjs $tiers ../klali
```

Start Klali's local client and game server with that environment, then open
`?map=stoa`. Install the matching SuperSpec renderer before opening the map. Klali's connected benchmark records the GPU, actual drawing
buffer, quality setting, player count, map requests and paced frame times.

With the local game server running, this command measures the Very Low route
from the Klali checkout. Pass the client's URL and game server port. The
connected benchmark runs one first traversal and three warm traversals of
120 seconds each. The acceptance thresholds are at least 59 delivered FPS
and at most 18 ms at the 95th percentile on each warm traversal.

```powershell
node tools/benchmark-stoa.mjs --url "http://127.0.0.1:5767/?map=stoa&graphics=very-low&platform=phone-cellular&port=9767&ws=1" --width 720 --height 1280 --throttle 6 --seconds 120 --trials 3 --views ../levelspec/projects/klali-stoa-modern-industrial/views.json --out generated/stoa-bench/very-low.json
```

### December 1 component LOD measurements

The two mobile editions passed their complete-map byte budgets. Chrome
158 on an RTX 5060 Ti ran the same production client and connected
ten-player match for each timing configuration. Each range covers the
three warmed traversals.

| Edition | Complete bytes | Drawing buffer | CPU slowdown | Delivered FPS | p95 frame time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Very Low | 19,573,907 | 720 × 1280 | 6× | 7.94–9.09 | 170.0–222.3 ms |
| Low | 31,548,923 | 900 × 1600 | 4× | 18.32–19.89 | 63.2–81.0 ms |
| Low | 31,548,923 | 1920 × 1080 | 4× | 12.90–15.04 | 97.4–115.7 ms |

The timing gate remains open. A 30-second warm run on stock Stoa with the
same 6× camera route reached 21.47 FPS and 68.9 ms p95. Stock used 158
draw calls at p95. The office edition used around 1,000 in the same view
sequence. All final edition trials retained ten connected players with
fresh server snapshots.

A separate 30-frame Very Low diagnostic isolated the map in the published
viewer at 6× slowdown. The backdrop reached 13 FPS with 792 draws and
6,618 triangles at p95. The bridge reached 60 FPS with 317 draws and
39,617 triangles at p95. For this backdrop, combine compatible opaque
draws across nearby placements while retaining the association with each
receiver and each component's LOD selection.

### Spatial batching

The mobile profiles use 10 m cells for arena brushes and 16 m for street
and perimeter offices. Static opaque draws can share a cell
when their parent, material, vertex layout and lightmap page match. The
publisher carries each placement's lightmap UVs and triangle ownership into
the batch. Components with a live LOD switch retain their separate draw
trees.

The delivery profile's `sourceMaterials` table matches the material ID on
each AML object. Plain concrete walls, floors and the backdrop use a sampled
vertex tint. Paving, metal, wood and lamp finishes keep their color maps.
Explicit entity IDs and entity patterns take priority, including planter
kerbs, foundations and independent upper-hall props. Both mobile tiers use
the distant street-office component level. Low adds the office dressing
described above.

### Eight-office perimeter stress test

The three perimeter pavilions bring Stoa to eight procedural offices. At
mobile quality all eight offices' pressure caps, jambs, sills and other opaque facade trim
can share draws using a sampled vertex tint. Glass and broad wall surfaces
on the offices keep their pigment textures. Each batch retains placement ownership and its
original baked-lighting coordinates.

The first camera comparison applied trim batching to the three pavilions.

| Map measurement | Very Low | Low |
| --- | ---: | ---: |
| Complete downloadable bytes, including gameplay and deferred assets | 17,174,139 | 29,696,371 |
| Overhead map draws, five offices → eight offices | 1,518 → 1,647 | 1,613 → 1,759 |
| Overhead map draws, eight offices before → after trim batching | 1,766 → 1,647 | 1,873 → 1,759 |
| North glazing map draws, eight offices before → after trim batching | 72 → 45 | 88 → 62 |

These are actual fixed-camera color submissions in Klali at 720 × 1280.
At the north glass on Very Low, an otherwise identical furnished build drew
5,431 triangles. Simplifying the interior brought that to 886. Batching
trim brought it to 940 because a batch can extend past the view frustum.
That overview issued over 1,600 map draws on both tiers.

Repacking the same frozen bake with arena batching and trim on all eight
offices produced these complete game bundles. Stored draws include
alternatives that can be culled or switched off at runtime.

| Pack measurement | Very Low | Low |
| --- | ---: | ---: |
| Complete downloadable bytes | 14,745,603 | 27,258,171 |
| Stored draws, pavilion trim → expanded batching | 2,202 → 1,226 | 2,476 → 1,839 |

In one matched five-camera traversal with ten connected players, mean FPS
went from 15.23 to 11.84 on Very Low and from 13.28 to 10.57 on Low.
Chrome used a 720 × 1280 viewport, a desktop RTX 5060 Ti and 4× CPU throttling.
Host CPU utilization exceeded 99% throughout. These results measure this
stress route; they do not establish a physical phone frame rate.

### Earlier five-office measurements

An earlier 16 m cell build, before the three pavilions, used 19,174,407
bytes on Very Low and 31,083,475 bytes on Low. A fixed backdrop view used 715 draws on Very Low and 710 on
Low, down from 810 and 807. The four matched lobby, bridge, lane and backdrop
views selected the same LOD levels before and after. The connected game still
needs work to meet its mobile timing budget. In two short connected Chrome
comparisons run in opposite order, p95 draws fell by 98–106 at both presets.
Warmed frame times varied across the pairs. The fixed camera comparisons
and connected measurements use the same production game client.
