# Engine dependency

LevelSpec compiles AML and owns its standard asset catalog. It uses the SuperSpec native source SDK and the StudioSpec project SDK. The installed `superspec` package supplies the Rust crates, renderer sources and reusable specialist kernels. `@superspec/studio/project` owns the native project and asset-pack formats. The default local install links both packages from a sibling SuperSpec checkout. For a relocatable installation supply their npm tarballs and run `node compiler/tools/engine-sdk.mjs`. Keep the two SDKs at matching reviewed revisions.

`npm run engine:verify` compares the installed engine sources with the distribution and consumer fingerprints. `npm run levelspec -- validate|preview|export ...` runs the LevelSpec compiler. `LEVELSPEC_CLI` selects an already built compiler. The default builds the workspace version. Integrated maps live under `projects/`. Use the [quickstart](../README.md) and [AML reference](../compiler/docs/AML.md).

## Verified courtyard handoff

The native and browser exporters use the same asset writer. The Photographic project contains 5,860 assets, including 127 prefabs and 5,480 editable materials. Its native project and asset pack are each about 87 MB. The Painterly asset pack is about 184 MB. These sizes include the editable asset library.

The generic game publisher was checked in Chromium at every graphics tier. The High versions preserve 507,682 Photographic triangles and 528,524 Painterly triangles. Both styles retain the canonical 2,048 collision triangles and sampled navigation at every tier. Reported near-geometry submissions for the generic publisher are below.

| Style | Very Low | Low | Medium | High |
| --- | ---: | ---: | ---: | ---: |
| Photographic | 144 | 151 | 220 | 246 |
| Painterly | 209 | 258 | 359 | 381 |

The earlier city publisher recorded 39 and 136 submissions respectively on High. Keep that difference visible when comparing performance. Reproduce the geometry check with the [export comparison tool](../tools/asset-pack/README.md).

## Verified Stoa handoff

Stage the Klali Stoa project to include the camera routes alongside the level and graphics settings. From the LevelSpec checkout, run:

```sh
node projects/klali-stoa-modern-industrial/stage-studio.mjs generated/stoa/project.studio.json
npm run levelspec -- export generated/stoa/project.studio.json --out generated/stoa.ssproject
```

The exported project contains 34,083 assets and 35 authored views in 804 MB. The mobile probe volumes reach 24 m to include the court office roof equipment. All 20 Stoa layout checks pass against the compiled geometry and collision. Export the same staged source with the `.sspack` extension to import its level prefab into another game.
