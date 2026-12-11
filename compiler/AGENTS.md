# LevelSpec compiler and city authoring

Do not use the `efficient-3d-modeling` skill for work in this repository.
Delegate 3D modeling tasks to subagents.
Use the `buildingspec-generator-review` skill when available for StudioSpec construction generator work, including modular sizing, instancing, cache reuse, bundle and render costs, surface mapping, joints, and LOD.
SuperSpec authoring, rendering, baking and delivery skills use the [shared LOD directives](../node_modules/superspec/docs/LOD.md#shared-authoring-and-review-directives). Point new SuperSpec skills there for LOD decisions and keep project-specific budgets in their delivery profiles.
When making distance variants, apply [LOD golf](../node_modules/superspec/docs/LOD.md#lod-golf) to mesh, texture and submission costs. Compare candidate hierarchies at the intended transition size and record the visual tradeoff.
For Klali props, carry the market bucket's subtle color variation across finishes.
Orient long, shallow brushstroke normals along each part's long axis or wood
grain so curved highlights break into soft bands. Keep the material recognizable.

Read `../README.md`, `docs/AML.md` and `docs/plans/extraction-decisions.md` first.
The product direction is in `docs/plans/spec-modularization.md` and `docs/plans/material-spec.md`.

StudioSpec owns game objects, prefab instances and Play. Put browser gameplay
and live construction algorithms in registered TypeScript modules. Use optional
Wasm providers for shared kernels. Development tools may bake a generator into
a fixed asset before delivery. New ordinary props and buildings use StudioSpec
prefabs. MaterialSpec, TreeSpec and LightingSpec own their specialist workflows.
Follow [the engine migration](docs/plans/studiospec-game-engine.md) while
converting existing callers and fixtures.

Keep native and Wasm compiler semantics shared. Domain coordinates are meters,
right-handed Z-up. Preserve render visibility, canonical collision, navigation and
validation status independently. Sampled navigation is not continuous proof.

Colocate implementation fixtures and city assets with their owning LevelSpec compiler modules. This application depends on the installed SuperSpec SDK. Its Industrial Courtyard demo and delivery tools live in `demos/industrial-courtyard/`.

The installed SuperSpec SDK supplies portable engine records and rendering. Portable records belong in `superspec-types` and `superspec-model`; catalog content
and lookup belong in `superspec-catalog`. Exporter consumes the model directly.
Inside the compiler, generic `materialspec` and `geometry_recipes` code must not import
`worldspec` or physical assembly. Keep AML and physical adaptation explicit.
WorldSpec's build coordinator accepts a theme adapter, and theme planning state
belongs to the selected theme. Physical lowering stays private behind typed
stages. `worldspec::shipped` selects the default profile and theme. Session
bookkeeping, shared `assets` and `runtime` modules depend on shared primitives.
Keep catalog references canonical and active source contracts at their declared
version. Preserve retired themes under `archive/`.
Run `npm run check:architecture` to check these Rust and Cargo boundaries.
Offline authoring algorithms live behind the compiler's `authoring`
feature; filesystem, font downloads and output publication remain CLI adapters.

Static draw grouping is part of the default pipeline, not an option or a separate
viewer: `bake` shares materials in sheets and every published tier executes the
scene's draw plan before Super Render loads it. Read
[the draw plan](docs/plans/draw-plan.md) before any draw-count, batching or frame-time
work, and publish a scene again before measuring it. Keep the planner, sheets and
executor free of scene, item and theme names. Do not build a viewer, pack or asset for
one benchmark; turn what an experiment shows into a general rule in this pipeline.

Raster keys contain every pixel-affecting input, not placement names. Keep source
identity, artifact identity and placement identity separate. Eliminate duplicate
work before parallelizing. Preserve texture density, seeds, physical output and
visual behavior unless a change explicitly authorizes them. Distinguish cold work,
warm reuse, source decoding, rasterization, binding and GPU upload in measurements.

Retain behavior tests, independently derived expectations, failure recovery and
source-linked errors. Remove tests or comments only when their meaning is obsolete
or already covered. Review structural changes independently and run focused checks
plus native/Wasm and consumer boundary checks before a cutover.

Do not run the whole suite (`cargo test --workspace`, `npm run test:all`) while
iterating. It takes a long time. Use the scales in [docs/TESTING.md](docs/TESTING.md):
`npm run test:render:smoke` first for render changes, then use
`npm run test:smoke -- <feature>` for the affected contracts. For other changes,
`npm run test:smoke` checks the features the working tree touches. Use
`npm run test:full -- <feature>` when a feature's work is done, and
`npm run test:all` once after a large task, milestone or cutover. To run one Cargo
target, use `cargo test -p <package> --test <target>`. Register every new test in
`tests/suites.mjs`.

Do not alter source distribution pins until the corresponding changes are reviewed.
Generated output belongs under `generated/` or an explicit external target directory.

Keep disk and processes clean. Build with `CARGO_TARGET_DIR` outside the checkout and
never into the repository's `target/`; one shared target directory serves every session.
Cargo keeps every feature, flag and toolchain configuration's build, and each engine
test binary is hundreds of megabytes, so `node tools/disk-usage.mjs` reports usage and
`--prune --generated --days 3` removes stale builds and old `generated/` runs. Run it
before long builds or bakes and whenever free space is low. Stop the servers, previews
and browsers you start once you are done with them; `node tools/disk-usage.mjs
--processes --kill` stops dev processes left running for over 12 hours.

Ship reusable materials and props in their owning spec's catalog library with their
companions. Reference them by canonical key from items, themes and AML. Give material
entries descriptive catalog metadata and set `starter: true` on finishes meant to open
in Material Studio. Verify each new asset opens from its Studio picker. Follow
[MaterialSpec integration acceptance](docs/WORLDSPEC-WORKFLOW.md#materialspec-integration-acceptance)
before calling a material complete. Use the same source and companions through
MaterialSpec, StudioSpec prefabs, TreeSpec, WorldSpec and export. Verify the applicable
receiver roles through ordinary authoring, build and runtime entry points. Fix
lost bindings, missing dependencies and dropped effects in the shared pipeline.

For MaterialSpec, prefab or TreeSpec changes that affect a WorldSpec map,
follow [the map update and delivery workflow](docs/WORLDSPEC-WORKFLOW.md).
Verify the affected asset in the authored map and in the game delivery for
each affected graphics tier. A standalone preview only verifies the asset.

The default render fixture is `tests/studio/test-scene/quick.aml`. Reuse the Test
Scene for scene-level checks, timings and screenshots. Its shared extended models
under `tests/studio/test-scene/` support the material, mesh geometry, lighting and
foliage checks that need more geometry. Extend these fixtures when a check needs
more coverage.
Swatch and starter tests keep using the shipped starters. To render on a real GPU
instead of headless SwiftShader, set
`BROWSER_ARGS="--use-angle=d3d11 --ignore-gpu-blocklist"`.

After each milestone (a finished plan phase, a new spec or theme, a format or
pipeline cutover), run the untangle-codebase skill over the touched area before
starting the next one. List what has drifted (duplicate paths, stale versions,
code in asset folders, misplaced owners, dead tests), record the fixes in
`docs/plans/untangle-codebase.md`, and land them as small reviewed commits.
