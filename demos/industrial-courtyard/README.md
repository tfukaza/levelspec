# Industrial Courtyard

The shared layout is [scene.aml](scene.aml). It adapts the Stoa Industrial
Windows study from the ground-level view of the three hanging cables. The
original 3.50 m courtyard datum, open lightwell, stacked glazed galleries,
staggered plug mounts and cable paths are retained. The courtyard has one
walkable level with the basement, its stairs and bridges removed. The small
garden sits beyond the feet of the cables, under the open roof.

Use [views.json](views.json) for the original square composition, plug detail,
and an orthographic layout inspection. The overview uses the study's
`[0, -5.6, 4.95]` camera and 85° field of view. Socket and plug-body ItemSpecs
retain the stock meshes. All three leads use the study's cubic curves and
original red, orange and gold source tints. Standard brushed metal,
Industrial molded rubber and the alternate garden assets resolve through
their normal recipe and foliage bindings.

## Build and publish

The generated variants differ only in the root theme and LightingSpec
profile. The source, camera views and collision are shared.

```sh
node demos/industrial-courtyard/variant.mjs
node --experimental-transform-types demos/industrial-courtyard/publish.mjs --superspec /path/to/superspec
node demos/industrial-courtyard/verify.mjs --studio /path/to/superspec-studio
node demos/industrial-courtyard/verify.mjs --studio /path/to/superspec-studio --renderer webgl
```

Build the SuperSpec native viewer before running the browser checks.
The publisher writes the standard, reduced and minimal deliveries,
canonical collision, and the game record under
`generated/industrial-courtyard/delivery`. The checks open the game
record's visual entry at all four real-time presets and capture the same
two cameras in each. Collision geometry and the six sampled routes must
match across all four variants.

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
| `wall-concrete` | Enclosure, gallery slabs, plug wall and garden kerb |
| `paving-tile` | Continuous entry and courtyard paving |
| `service-metal` | Trim, bench supports and fixtures |
| `bench-wood` | Bench seat |
| `window-glass`, `window-metal` | Glazed bands and their dark mullions |
| `garden-soil` | Raised planting bed |
| `fixture-diffuser` | Gallery fixture lenses |

Tree origins are `garden-tree-a` and `garden-tree-b`. Both sit at the soil
elevation of 3.70 m. `garden-grass-origin` is the planting-bed center, and
`garden-soil-plan` defines its clipped polygon. The two bay lighting origins
are `service-bay-fixture-a` and `service-bay-fixture-b`.

## Physical checks

```sh
superspec validate demos/industrial-courtyard/scene.aml --json
superspec build demos/industrial-courtyard/scene.aml --out generated/industrial-courtyard --json
```

The native validator finds six ground-level corridors covering the south
entry, both sides of the garden and the ground below the plug wall. The
delivery check compares all six route witnesses, the player dimensions and
the collision GLB across the four variants.
