# SuperSpec v0.1 cutover

SuperSpec and Super Render release as `0.1.0`. First-party authored files,
scene packets, graphics profiles and delivery records use format version `1`.

## Port a project

- Use core AML with a shipped Standard or Modern Industrial theme. Replace
  historical city and dressing extensions with native construction, building
  footprints, `<object>` placements and `<foliage>`. A prefab can supply
  render geometry, canonical collision and gameplay independently.
- Use current catalog keys. Industrial windows, power connectors and signs
  use `@standard/`. Resolve each material and its companions through the
  catalog. Keep projects and project-local assets together when opening them.
- Place a prop using its `.prefab.json` key. Its `render.model` and
  `collision.geometry` components can share a `.geometry.json` resource
  with parametric parts, material slots, attachment names and LODs.
  Use the placement's `overrides` for instance parameters. [Prefab placement](AML.md#placing-game-objects)
- Generate an editable building with a registered StudioSpec construction
  plugin. Save its generated prefab alongside the AML or inline on the
  placement. For an AML site layout, set `construction-profile` to the site
  prefab. [Building plugins](../plugins/buildings/README.md)
- Put tree branching in `growth.rules` and review the regenerated silhouette
  and LODs. [TreeSpec migration](../crates/engine/src/treespec/README.md)
- Regenerate the scene packet, material caches, baked lighting, and every
  delivered graphics tier from current sources. Install the complete delivery
  with its buffers, images, collision and navigation companions.

## Build and deliver

Build the native tools with `cargo build --locked --release -p superspec-cli`.
Use `npm run build:native-viewer` or build the Wasm compiler and run
`npm run build:viewer` for browser authoring. Package the game host with
`npm run pack:studio` and Super Render with `npm run pack:render`. Install the
tarballs in the game and register its TypeScript or Wasm component providers
before loading published placements. [Game host example](plans/studiospec-game-engine.md#adding-game-behavior)

Install publication dependencies with `npm ci --prefix tools/world-delivery`.
The World Studio publisher is `tools/lighting/publish.mjs`. LevelSpec owns the
Modern Industrial Stoa sources and Klali loads the Standard, Low and Very Low
deliveries. Verify the LevelSpec source pin and use the corresponding renderer
package when publishing the game.

The [Kowloon archive](../archive/kowloon/README.md) and
[Stoa archive](../archive/stoa/README.md) retain historical sources.
