# LevelSpec

LevelSpec is the procedural level editor and AML compiler built on SuperSpec. Authors can edit the layout live in the web editor or generate AML from an agent or script. LevelSpec owns its language, diagnostics, construction kits, city catalogs, project sources and both Industrial Courtyard styles.

**Export SuperSpec project** downloads an editable `.ssproject` with the level placed in the startup scene. **Export asset pack** produces a standalone collection of ordinary SuperSpec prefabs, materials, meshes and companions. Open a game in SuperSpec and choose **Import pack**. Select the root to place the whole level or reuse individual buildings and materials. LevelSpec retains the independent editable AML source.

## Develop locally

Use Node 24 and the pinned Rust toolchain. The default development install links the sibling SuperSpec checkout. Build the Studio SDK there with `npm ci` and `npm run build --prefix studiospec`. From this checkout run `npm ci` and `node compiler/tools/engine-sdk.mjs`. Use an external `CARGO_TARGET_DIR`.

```sh
npm run levelspec -- validate projects/klali-stoa-modern-industrial/scene.aml --json
npm run levelspec -- preview projects/klali-stoa-modern-industrial/scene.aml
node projects/klali-stoa-modern-industrial/stage-studio.mjs generated/stoa/project.studio.json
npm run levelspec -- export generated/stoa/project.studio.json --out generated/stoa.ssproject
```

Staging includes Stoa's 35 named camera views. The exporter accepts either a `.aml` source or a version 1 World Studio `project.studio.json` entry and resolves its companions with the native compiler. Use an `.sspack` output name to import the same collection into an existing game.

For the browser editor, install the `wasm32-unknown-unknown` Rust target and the matching wasm-bindgen CLI. Run `./tools/rust.ps1 wasm`, then `npm run dev`. For a native-host editor use `npm --prefix compiler run dev:native`. The browser and CLI share the AML compiler.

- [AML reference](compiler/docs/AML.md) and [schema](compiler/schema/aml.xsd)
- [Industrial Courtyard](compiler/demos/industrial-courtyard/README.md) and [sample maps](projects/README.md)
- [Authored maps and game delivery](compiler/docs/WORLDSPEC-WORKFLOW.md)
- [Engine SDK dependency](docs/SUPERSPEC.md)
- [Authoring and review workflows](docs/README.md)
