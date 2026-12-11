# Exporting a SuperSpec asset pack

Run `npm run levelspec -- export projects/my-level/level.aml --out generated/my-level.sspack`, or open the level in the LevelSpec web editor and choose **Export asset pack**. A saved World Studio folder can be converted by passing its `project.studio.json` to the same command. The compiler reads the saved composition and its companion map. A failed export preserves the previous pack.

Import the pack in a SuperSpec game project, then place its level prefab or any individual prefab from its asset picker. The root keeps the authored layout. Its objects reference editable materials, embedded glTF meshes, collision, and navigation. Material descriptors remain independently editable. Related descriptors share glTF resource libraries, so mesh assets can retain just their material slots. A repeated prefab shares its definition when its local draws and materials match. Placements that the compiler shaded or generated differently retain those differences. Gameplay components retain their type and configuration. Register their providers in the destination game to run their behavior.

The CLI selects an installed LevelSpec compiler from `bin/`, or uses Cargo to run this workspace's release build. Set `LEVELSPEC_CLI` to test a particular built executable. The browser uses the active native or Wasm backend. All three paths run the same LevelSpec interchange encoder and the same SuperSpec asset-pack writer.

Run `npm run test:assets` for AML and saved-project export, project import, material editing, reuse in another scene, glTF validation, and failure recovery. To compare an imported city with an independent native reference, run:

```sh
node tools/asset-pack/compare-delivery.mjs level.sspack reference.glb collision.glb validation.json
```

Create the visual reference with `glb <source> --portable --no-uv`, the collision reference with `glb <source> --collision --portable --no-uv`, and the navigation reference with `validate <source> --json`. The comparison checks near-detail draws and every authored geometry LOD, draw materials, world positions to millimetre precision, canonical collision, and the sampled navigation record. Asset packs hold editable source assets. The game project's publisher controls its tier budgets.

Run `npm run test:assets:browser` with a built native viewer and `STUDIO_CLI` pointing to its matching Studio binary. Set `LEVELSPEC_EDITOR_MODE=wasm` to test a static Wasm viewer from `compiler/generated/rust-editor`.

Choose **Export SuperSpec project** or pass an output ending in `.ssproject` to open a new game with its whole-level prefab already placed. The project and pack use the same compiled asset inventory.

To verify a published game against its imported asset pack, run `node tools/asset-pack/compare-game.mjs level.sspack path/to/game`. It decodes Meshopt delivery and checks the high-tier world-space triangle stream, each tier’s canonical collision and the original sampled navigation.
