# Engine dependency

LevelSpec compiles AML and owns its standard asset catalog. It uses the SuperSpec native source SDK and the StudioSpec project SDK. The installed `superspec` package supplies the Rust crates, renderer sources and reusable specialist kernels. `@superspec/studio/project` owns the native project and asset-pack formats. The default local install links both packages from a sibling SuperSpec checkout. For a relocatable installation supply their npm tarballs and run `node compiler/tools/engine-sdk.mjs`. Keep the two SDKs at matching reviewed revisions.

`npm run engine:verify` compares the installed engine sources with the distribution and consumer fingerprints. `npm run levelspec -- validate|preview|export ...` runs the LevelSpec compiler. `LEVELSPEC_CLI` selects an already built compiler. The default builds the workspace version. Integrated maps live under `projects/`. Use the [quickstart](../README.md) and [AML reference](../compiler/docs/AML.md).
