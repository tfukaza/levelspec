# Archived demos

The Level editor opens the [Industrial Courtyard](../industrial-courtyard/README.md),
which incorporates the industrial connectors, concrete and glazing from the
earlier work. This archive preserves the former showcases, material and lighting
studies, and reference maps.

| Scene | Study |
| --- | --- |
| [Kowloon Courtyard](kowloon-courtyard/scene.aml) | Playable courtyard with a ramp, stairs, a bridge, and Kowloon ItemSpec façades |
| [Kowloon Bench](kowloon-bench/scene.aml) | Open casements, tiled wall, timber seat and service fixtures |
| [Modern Industrial Bench](modern-industrial-bench/scene.aml) | Stock Industrial connectors in an observation room with fitted glazing and finishes |
| [Daiban](daiban/scene.aml) | Bounded courtyard study with multilevel circulation. See the [reference packet](../../reference/daiban/README.md). |
| [Dust II](dust2/README.md) | Approximate complete map with recorded elevation, collision and route checks. |

Daiban and Dust II are self-contained AML files. From the LevelSpec checkout,
run `npm run levelspec -- preview demos/archive/daiban/scene.aml` or
`npm run levelspec -- preview demos/archive/dust2/scene.aml`. The maps remain
fixtures for LevelSpec's engine acceptance tests.

At archival, native validation passed four sampled routes in Daiban and sixteen
in Dust II. Visual compilation reported `AML_UV` for `middle-west-floor` in
Daiban and `e174` in Dust II. The archived AML files preserve the original bytes.

## Kowloon Courtyard

Use the [Kowloon Archive distribution](../../../superspec/README.md#kowloon-archive).
Open the entire `kowloon-courtyard` folder in its editor to include the three local
textures, or run the archive compiler on its `scene.aml`.

The courtyard keeps its original building lots and native boundary walls. Five
ItemSpec placements supply the street façades. The ItemSpec families set the
storey heights and details, so the skyline and storefront appearance differ
from the earlier building-dresser captures.

## Bench studies

Run the legacy publisher from the sibling SuperSpec checkout. It reads these
AML sources and provides the textures, window assets and baked lighting used
by the original bench publications. Build the SuperSpec native and headless
tools before running it.

```sh
node --experimental-transform-types tools/kowloon-export/publish-bench-demo.mjs
node --experimental-transform-types tools/kowloon-export/publish-bench-demo.mjs --modern-industrial
```

Both commands publish under SuperSpec's `generated/demos` directory.
Pass `--diffuse-only` for the diffuse reference render. Environment variables
`RUST_CLI` and `STUDIO_CLI` select specific compiler executables.
