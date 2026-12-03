# Industrial Courtyard

The shared layout is [scene.aml](scene.aml). It adapts the Stoa Industrial
Windows study from the ground-level view of the three hanging cables. The
3.50 m courtyard datum, open lightwell, stacked glazed galleries, staggered
plug mounts and floor ports are retained. The courtyard has one walkable
level. The compact garden is centered under the open roof, with a clear
walking loop around the raised bed and open approaches on three sides.
The glazed lightwell is 6.70 m wide, with one extra bay toward the south
to bring daylight farther into the courtyard.

Use [views.json](views.json) for the original square composition, plug detail,
and an orthographic layout inspection. The overview uses the study's
`[0, -5.6, 4.95]` camera and 85° field of view. Socket and plug-body ItemSpecs
retain the stock meshes. Red, orange and gold leads keep the upper drops
and original port locations. Below the drops, orange routes west and red
and gold route east around the raised bed. The floor is smooth concrete
with a short tile threshold at the south entrance.

The Industrial courtyard-window ItemSpec uses the study's parametric
frame, gasket, spacer and glass assembly. All runs use a 0.825 m bay pitch,
with three bays in each lower opening and eleven in each elevated run. The
frame fronts face the court on all floors, giving the center panes roughly
0.739 m of clear width. The two elevated rows share their mullion grid and
glazing planes. The concrete edges project 0.33 m into the lightwell from
that glazing datum. Thin invisible panes provide collision independently
of the visual ItemSpec. The lower plug-wall aperture looks through the
gallery to the far storey joint.
Two benches run along the east and west walls beside the north piers, with the two active
fixtures behind the saved overview camera.
An inferred skylight above the opposite gallery lights the lower aperture's far
wall. It sits east of the original view cone, where direct sun can
illuminate that surface in the physical bake.

The first floor includes paired round concrete pillars and four curved inside
returns. The Standard circular-pillar ItemSpec sweeps a capped round shaft
and the curved-wall ItemSpec sweeps a closed wall section around an arc.
Their curved surfaces and ends have separate material slots. Pillar radius
and height, and wall radius, sweep, thickness and height, can be edited
through ItemSpec controls. The courtyard's visible assemblies use the
active theme's concrete finish. Native AML supplies canonical collision
from matching round pillars and a closed corner outline with two
circular arcs. The collision outline uses the scene's 4 mm curve
tolerance. The exported corner contours bound the visual-to-collision
offset below 4 mm at both wall faces.

## Build and publish

The generated variants differ only in the root theme and LightingSpec
profile. The source, camera views and collision are shared.

```sh
node demos/industrial-courtyard/variant.mjs
node --experimental-transform-types demos/industrial-courtyard/publish.mjs --superspec /path/to/superspec
node demos/industrial-courtyard/verify.mjs --studio /path/to/superspec-studio
node demos/industrial-courtyard/verify.mjs --studio /path/to/superspec-studio --renderer webgl --compare
```

Build the SuperSpec native viewer before running the browser checks.
The publisher writes the standard, reduced and minimal deliveries,
canonical collision, and the game record under
`generated/industrial-courtyard/delivery`. Game delivery uses the production
MaterialSpec bake. The standard delivery uses a 2048-pixel lighting page,
0.35 m irradiance probes and 256-pixel reflection captures. The reduced
and minimal deliveries use a separate 1024-pixel lighting page, 1.5 m
probes and 128-pixel captures, along with their own texture budgets.
`--resolution` and `--mobile-resolution` override the page sizes.
`--probes` and `--reflections` set the same budget in both bakes.
The checks open the game
record's visual entry at all four real-time presets and capture the same
two cameras in each. Collision geometry and the six sampled routes must
match across all four variants. The second pass compares the photographic
overview from the same visual GLB, checking the two glazed sides and the
daylight opening against the expected color ranges. It also checks that
daylight reaches the lower plug-wall aperture, the upper aperture stays
shaded, and near-white pixels cover at most 0.6% of the sampled west rails.

For a still, use `superspec bake ... --ultra` and SuperSpec's
`tools/capture-still.mjs` with one of the two named perspective views.
This uses the offline material and lighting budgets and a supersampled image.

When packaging SuperSpec from a separate checkout, pass the directory
produced by `variant.mjs` as `SUPERSPEC_COURTYARD_DEMO` to the viewer build.
The Level editor opens the photographic day layout by default when the
demo is bundled.

## Theme bindings

| Material role | Receivers |
| --- | --- |
| `wall-concrete` | Enclosure, gallery slabs, plug wall, smooth courtyard floor and garden kerb |
| `paving-tile` | South entry threshold |
| `service-metal` | Floor ports, bench supports and fixtures |
| `bench-wood` | Bench seat |

The window assemblies and connectors resolve material slots from their
ItemSpecs. The cable jackets use the Industrial molded-rubber MaterialSpec
with independent pigments. Small local finishes cover the opening sill,
window shims, planting soil and fixture lenses.

The architectural concrete and paving use metric MaterialSpec projection.
The curved Standard items use authored meter UVs so a pattern follows the
shaft and the corner's inner and outer faces at the same physical scale.

The centered bed measures 1.54 m across by 3.24 m long. The two tree anchors
follow the overview axis north–south at the 3.70 m soil datum. The taller
rear tree reaches into the shared day rig's sun path near the top of its
crown. Its lower branches and the shorter front tree sit under the gallery shade.
`courtyard-tree` binds the Gaussian Birch in the painterly variant and the
Stoa sprig-card Street tree in the photographic variant. Both use the Standard
painted grass for `courtyard-grass`.
`garden-grass-origin` is the planting-bed center, and `garden-soil-plan`
defines its clipped polygon. The two bay lighting origins are
`service-bay-fixture-a` and `service-bay-fixture-b`.

## Physical checks

```sh
superspec validate demos/industrial-courtyard/scene.aml --json
superspec build demos/industrial-courtyard/scene.aml --out generated/industrial-courtyard/layout-check --json
```

The native validator finds six ground-level corridors covering the south
entry, both sides of the garden and the ground below the plug wall. The
delivery check compares all six route witnesses, the player dimensions and
the collision GLB across the four variants.
