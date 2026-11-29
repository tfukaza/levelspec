# Archived demos

The Level editor opens the [Industrial Courtyard](../industrial-courtyard/README.md),
which incorporates the industrial connectors, concrete and glazing from the
earlier work. These bench scenes preserve the authored layouts used in prior
material and lighting studies.

| Scene | Study |
| --- | --- |
| [Kowloon Bench](kowloon-bench/scene.aml) | Open casements, tiled wall, timber seat and service fixtures |
| [Modern Industrial Bench](modern-industrial-bench/scene.aml) | Stock Industrial connectors in an observation room with fitted glazing and finishes |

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
