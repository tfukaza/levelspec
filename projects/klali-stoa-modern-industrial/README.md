# Stoa · Modern Industrial

This Studio project starts from Klali's original 64 × 64 m Stoa layout. The
central hall, bridge, east colonnade and raised terrace use the surveyed
collision bounds. The west stair entries retain the surveyed levels. The port
keeps all 30 spawn markers. Six two-storey offices and two maintenance
buildings occupy the four lane blocks. Six pedestrian paths mark the court
walks and cross lanes. BuildingSpec uses them and the surrounding geometry
to choose the small office fronts. Standard catalog finishes, grass, trees,
and glazing carry the Painterly Industrial Courtyard theme through the site.

West Administration handles visitor check-in and meetings. The East Service
Works maintains the plant and rooftop equipment. Its north and south buildings
use the Tokyo External Stair Block, with both steel switchback stair banks
facing east over the service side and the steel footbridge connecting the
east arcade to the central hall. Both blocks and their first treads meet the
service court at street level. The fitted building and stair colliders follow
the new structures. Short factory-panel screens shelter the nearby team
starts while providing an eastward exit into the service lane. The narrow
maintenance flights have no designated gameplay routes.

The east perimeter office has two storeys of fixed curtain-wall glazing.
Two graphite ribbon offices frame the Tokyo Framed Window office on the west
perimeter. Its 12 × 18 m basement occupies the entire former sunken court.
The first floor is flush with street grade. Glazed doors open into the north
and south lobbies beside furnished offices. Both 2.30 m stairs descend from
these lobbies entirely inside the building. Each stair arrives in the meeting
room at its end of the basement. One interior door from each meeting room
leads into the central reception room. The east stair leads directly into
reception from the hallway toward the central courtyard.
The central hall ground floor uses exposed rolled steel columns, crossbeams
and stringers beneath the concrete gallery. The east footbridge uses two
steel plate girders with a tread-plate deck and retains its surveyed span
and landing heights.
Industrial factory windows sit flush with the ground-floor concrete. The upper
courtyard glazing continues the outer concrete wall planes. The highest level
forms a 14 × 18 m ring around an 8.8 × 12.4 m sky opening. The upper concrete
slabs project 0.25 m into the lightwell. Rounded returns join all four
second-storey courtyard walls around the grass bed.

The north and south spawn yards use factory wall runs for the cover, divider
returns, and back walls.
The painted head trim carries the team color. Long cover runs use seeded pipe
layouts fitted to the wall bays.

The north and south courtyard balconies use four runs of industrial pipe
fence. Each follows its balcony return, ends at the original center opening,
and takes its team color from the ItemSpec `tint` override. The original guard
brushes still supply the surveyed collision.

The AML selects office wings using the building `subtheme` attribute and
selects the factory walls using `src="@standard/industrial/factory-wall-run.geometry.json"`
on `visual-item`. Wall dimensions, `services` (`none`, `auto`, or `pipe`),
`seed`, and `trimTint` are ItemSpec parameters on that placement.

Seven outdoor floor parcels use the shipped plaza kit. The two hall approaches
and two west landings use staggered stone frontages
aligned to a common paving origin. A continuous 2 m asphalt service lane
links the north and south yards through the east colonnade. It follows the
floor study's east alignment, with eased approaches around the yard walls.
The narrowest openings determine its width. The full-size cargo and parking
study remains separate from the playable map.

The seven surveyed flights use the Standard Tokyo stair ItemSpec for the
visible construction. The port carries each run's clear width, tread levels,
and color at the first and last treads from the survey. The finer movement slices retain their authored
collision and the court entries keep their fitted 2.30 m clear widths.

[`floor-aml.mjs`](floor-aml.mjs) takes the parcel outlines and levels from
the brush survey and shares road geometry across their gates. The plaza
slabs replace the top 5 cm of the visible supports. The original collision
solids remain intact beneath the parcels. Additional planting stays inside
the retained beds. Two catalog timber benches replace placeholders on the
raised arcade.

Very Low keeps the glazing, stairs, room partitions and columns. Low adds
worktops, monitors, cabinets and ceiling lights. The standard delivery uses
the authored furnishings. Mobile geometry selection happens before static
batching and resource pruning. Lighting can retain shadows from removed props.

The editable AML and the independent Studio placements are in
[`scene.aml`](scene.aml) and [`studio-props.json`](studio-props.json).
The Studio composition uses the original Industrial Courtyard sockets and
plugs on the inner second-storey walls. The orange north leads and blue south
leads hang from the fittings, pass out through their respective balconies,
and end at white terminals facing each team’s spawn yard. The custom white
fitting is also available as an editable ItemSpec.
[Custom fitting and terminal](team-socket.geometry.json) · [Cable feed](team-feed.geometry.json)

Stoa uses painterly cast shadows. The standard bake uses 16 lightmap texels
per metre and allows up to 128 samples per texel for shaded interiors.
The shared lightmap denoiser stays enabled. Both mobile tiers share a 2-texel
per metre lightmap bake with a 4 m probe grid. They use 128-pixel textures,
the distant wall, outlet and foliage geometry, and sampled color on selected
opaque surfaces. The standard
delivery also carries the authored material layers.
Stoa's graphics delivery sets `sharedMaterialTileMeters` to 4. The lighting publisher
uses that world-space repeat period across eligible receivers on every tier. For a
comparison bake, pass `--shared-material-tiles <metres>` to override the saved value.
Mobile probe bounds cover the arena, perimeter offices, and west office roof. The outer decks
extend beyond the probe volume. Retained samples keep their original spacing
and coefficients.
Set `STOA_COMPILED` to the `levelspec-compiler pack-input` output or `STOA_MANIFEST` to the published build's `manifest.json`, and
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

## Replay the baked High trailer

Staging includes the nine-shot, 34.05-second camera sequence, three animated Klali actor models and the poster font. Select **Play sequence** in Studio. The desktop benchmark uses the same choreography and the installed Super Render player at 1920 × 1080.

From the LevelSpec root, point `$reference` at the archived High tier's `scene.glb`, `$look` at its historical benchmark JSON containing `postProcessing`, and `$game` at the newly published native `game.json`. Use separate output directories for each trial.

```powershell
$runner = 'compiler/tools/perf/trailer-replay.mjs'
$film = 'projects/klali-stoa-modern-industrial/trailer/stoa-trailer.json'
& compiler/tools/perf/with-desktop-gpu.ps1 $runner --entry $reference --look $look --film $film --out generated/trailer/reference
$viewer = (Get-Content -Raw generated/trailer/reference/receipt.json | ConvertFrom-Json).viewer
& compiler/tools/perf/with-desktop-gpu.ps1 $runner --entry $game --film $film --viewer $viewer --require-embedded --out generated/trailer/export
node compiler/tools/perf/compare-trailer.mjs generated/trailer/reference generated/trailer/export --check --target-fps 70
```

Each run warms the full route before timing. Repeat in reverse order to check drift. Run both arms again with `--paced` to record ordinary playback, per-shot p95, late cuts and the worst one-second window. Add `--video` to save a WebM after measurement. Each output directory contains the raw laps, nine stills and the resolved lighting, graphics and renderer counters.

To isolate the export step after a source or catalog change, repeat the comparison with the newly baked High `scene.glb` as the reference. The report checks assembly membership, counts the building bounds tested and culled at each pose, and compares all nine stills. The uncapped 70 FPS check applies to every shot and every full one-second window of GPU completion notices in each measured lap. Synchronized playback defaults to a 60 FPS target.

### Measured High export

At 1920 × 1080 on an RTX 5060 Ti, the December 11 replay measured the same fully lit scene directly from its LevelSpec bake and through its exported SuperSpec project.

The public `levelspec export` command reproduced the benchmarked 1,319,193,779-byte project byte for byte, with SHA-256 `0f5a229369d221b1373a73325ef0c5f3dec796220a6f9df46d5e95b951ec3aa8`.

| Measurement | Direct High bake | Exported project |
| --- | ---: | ---: |
| GPU-completed FPS, two laps | 119.9 / 121.1 | 125.9 / 125.0 |
| Worst full second in each lap, FPS | 81 / 88 | 80 / 90 |
| Display-paced playback, mean / worst second, FPS | 57.3 / 55 | 57.2 / 55 |

All nine stills passed the image comparison, and each shot issued the same draw count through both paths. Both loaded 43 lightmap pages, diffuse probes and reflections. LevelSpec's export annotated 190 draw roots across 12 buildings. The west-office shot culled 11 buildings with one bounds test per building. All 35 assembly LODs survived publication, including the courtyard office's 171 children and its 150 m switch.

The archived city had 258 geometry LOD chains and the current city has 248. Four courtyard sockets now share one switch and four plugs share another, as specified by their authored batch groups. They retain the same triangle counts at 0, 8 and 22 m. The other 246 chains match the archive.

## Open in Studio

From the SuperSpec checkout, use the native executables built from the
current Modern Industrial implementation. The sibling LevelSpec source
pin is still on its reviewed distribution.

```powershell
cargo build --locked --release -p superspec-cli --no-default-features --bin superspec --bin superspec-studio
npm run build:native-viewer
node ../levelspec/projects/klali-stoa-modern-industrial/stage-studio.mjs
& "$env:CARGO_TARGET_DIR/release/superspec-studio.exe" serve --ui generated/native-viewer
```

At the printed address, open `/native.html` and choose **Open scene or project**.
Select `levelspec/generated/klali-stoa-modern-industrial/project.studio.json`.
Choose **Build lighting** to bake the assembled scene, including the independent
plugs. **Open baked scene** shows the selected graphics tier.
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
Native validation reports a coincident hidden collision face in each stock
Tokyo block where the rear west jamb meets the upper core. The stair approaches,
spawn exits, and sampled lane and bridge routes pass with those joints in place.
The measurements below describe the earlier brush-survey edition. The Tokyo
office changes physical geometry. The installed Klali `modern-industrial`
edition still selects the frozen brush layout on the server and requires that
layout at install time. The Tokyo revision uses the WorldSpec collision and
sampled routes in its Studio project and portable delivery.

### Storefront frames missing in WebGL

The `court-office-entry` view exposed a stale viewer build. The GLB contained
the opaque frame meshes, including the mullions, transom and pivot door rails.
The viewer prepended the `pigmentLod` noise helper without a terminating
newline, so Three's next directive reached WebGL as `}#define STANDARD`.
The fragment shader failed to compile and the affected frame draws disappeared.
The separate glazing and safety-dot draws were still visible.

Adding only the missing newline to the old viewer restored the frames and
cleared the shader errors with the same GLB, camera and WebGL preset. A fresh
build from the current source also passed. The sampler regression check
covers the same boundary when the following directive enables baked rough
reflections.
[Noise helper](../../../superspec/adapters/three/src/surfaceNoise.ts) ·
[Sampler regression](../../../superspec/tests/browser/material-samplers.test.ts)

## Bake and measure the map

Run from the SuperSpec checkout. The publisher includes the authored collision
and validation in each mobile map budget. Each mobile tier has a ceiling of
32,000,000 file bytes, including deferred resources and baked lighting.

```powershell
$project = "../levelspec/projects/klali-stoa-modern-industrial"
$out = "generated/stoa-tokyo-review"
node "$project/stage-studio.mjs" "$out/draft.project.json"
node tools/lighting/publish.mjs "$out/draft.project.json" --out "$out/published"
```

Open the editable project with its published lighting using
`superspec-studio serve --project generated/stoa-tokyo-review/published`.
Use the saved `court-office-*`, `hall-steel-frame`, and `steel-bridge*` cameras
to inspect the revised areas.

```powershell
node tools/capture-still.mjs "$out/published/project.studio.json" --view court-office-conference --out "$out/court-office-conference.png"
```

The publisher compiles the AML once for the desktop and mobile lighting settings.
Pass `--ultra` to add a separate still-capture build.

The first Tokyo layout's composed production build reached the 1 GiB retained-resource
limit. The architecture-only review build published the map and its collision in
all four tiers. The Very Low and Low packages measured 34,318,971 and 34,890,135
bytes against the 32,000,000-byte budget. Those figures are for the earlier
architecture-only review build.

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

For the earlier brush-survey edition, install its published tiers into a sibling
Klali checkout. The installer checks the complete mobile bundles, shared collision
and canonical bot layout before making that edition selectable.

```powershell
node tools/delivery/install-klali-stoa.mjs $tiers ../klali
$env:SUPERSPEC_RENDER_SOURCE = (Get-Location).Path
```

Start Klali's local client and game server with that environment, then open
`?map=stoa&visual=modern-industrial`. The checkout selector lets Vite use the
SuperSpec renderer under test with its matching baked-lighting and component
LOD formats. Klali's connected benchmark records the GPU, actual drawing
buffer, quality setting, player count, map requests and paced frame times.

With the local game server running, this command measures the Very Low route
from the Klali checkout. Pass the client's URL and game server port. The
connected benchmark runs one first traversal and three warm traversals of
120 seconds each. The acceptance thresholds are at least 59 delivered FPS
and at most 18 ms at the 95th percentile on each warm traversal.

```powershell
node tools/benchmark-stoa.mjs --url "http://127.0.0.1:5767/?map=stoa&visual=modern-industrial&graphics=very-low&platform=phone-cellular&port=9767&ws=1" --width 720 --height 1280 --throttle 6 --seconds 120 --trials 3 --views ../levelspec/projects/klali-stoa-modern-industrial/views.json --out generated/stoa-bench/very-low.json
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
