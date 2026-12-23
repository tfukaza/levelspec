/**
 * Test suites by feature and scale, run by `tools/test.mjs` (see docs/TESTING.md).
 *
 * Every Cargo test target and every Node test or browser driver in the repository belongs to at
 * least one feature here, or to `manual` with the reason it is not run automatically.
 * `node tools/test.mjs check` fails when one is missing, so a new test file needs a line here.
 *
 * Scales:
 *   smoke  fast checks for the edit-test loop. The render scene uses an already built viewer in its quick command.
 *          Aim for under a minute per feature once compiled.
 *   full   everything the feature owns: slow Cargo targets, Node tests and browser drivers,
 *          together with the builds they read (`needs`).
 * `all` runs `cargo test --workspace`, every feature's full non-Cargo steps and the repository
 * checks, so it also covers targets a feature list would miss.
 *
 * Step shapes:
 *   cargo(package, [targets], { lib, features })  integration targets of one package; `lib` adds
 *                                       the package's unit tests, filtered by the given module
 *                                       path substrings (true for all of them)
 *   pkg(...packages)                    every test target of whole packages
 *   node([files], { flags, needs })     one `node --test` run
 *   script(file, { flags, args, needs, env })  one browser driver or Node script, run on its own
 */

const cargo = (pkg, tests = [], options = {}) => ({ kind: "cargo", pkg, tests, ...options });
const pkg = (...packages) => ({ kind: "pkg", packages });
const engine = (...tests) => cargo("superspec-engine", tests);
const engineLib = (...filters) => cargo("superspec-engine", [], { lib: filters });
const node = (files, options = {}) => ({ kind: "node", files, ...options });
const ts = (files, options = {}) => node(files, { flags: ["--experimental-transform-types"], ...options });
const script = (file, options = {}) => ({ kind: "script", file, ...options });

/** Builds and fixtures steps can need. Each runs at most once per invocation. */
export const prerequisites = {
  contracts: {
    summary: "Rust-derived TypeScript wire contracts",
    run: ["npm", "run", "contracts"],
  },
  cli: { summary: "release superspec, superspec-studio and friends", run: ["cargo", "build", "-p", "levelspec-cli", "--release", "--locked"] },
  wasm: { summary: "compiler Wasm in generated/wasm", wasm: { pkg: "superspec-wasm", artifact: "superspec_wasm", out: "generated/wasm" } },
  "wasm-tests": { summary: "kernel acceptance Wasm in generated/wasm-tests", wasm: { pkg: "superspec-kernel-acceptance", artifact: "superspec_kernel_acceptance", out: "generated/wasm-tests" } },
  "rust-ui": { summary: "Studio UI in generated/rust-editor", needs: ["wasm", "contracts"], run: ["npm", "--ignore-scripts", "run", "build:rust-ui"] },
  "native-viewer": { summary: "native viewer in generated/native-viewer", needs: ["contracts"], run: ["npm", "--ignore-scripts", "run", "build:native-viewer"] },
  headless: { summary: "headless bake bundle in generated/headless", needs: ["contracts", "headless-deps"], run: ["npm", "--ignore-scripts", "run", "build:headless"] },
  "headless-deps": {
    summary: "tools/headless dependencies",
    exists: "tools/headless/node_modules/@napi-rs/canvas/package.json",
    hint: "npm ci --prefix tools/headless",
  },
  "batch-fixtures": {
    summary: "exporter batch fixtures in generated/batches",
    run: ["cargo", "test", "--manifest-path", "../node_modules/superspec/Cargo.toml", "-p", "superspec-export", "--test", "batches", "--locked"],
    env: { BATCH_FIXTURE_OUTPUT: "generated/batches" },
  },
  "item-scene-parity": {
    summary: "native item scene packets for the Wasm parity check",
    run: ["cargo", "test", "-p", "superspec-engine", "--test", "item_scene", "--locked", "--", "native_item_scene_packet_for_parity"],
    env: { ITEM_SCENE_PARITY_OUTPUT: "generated/item-scene-parity" },
  },
  "item-zone-parity": {
    summary: "native weathering-zone packets for the Wasm parity check",
    run: ["cargo", "test", "-p", "superspec-engine", "--test", "item_zones", "--locked", "--", "native_zone_scene_packet_for_parity"],
    env: { ZONE_PARITY_OUTPUT: "generated/item-zone-parity" },
  },
  "layers-parity": {
    summary: "native layered-slot packets for the Wasm parity check (release, authoring)",
    run: ["cargo", "test", "--release", "-p", "superspec-engine", "--features", "authoring", "--test", "material_layers", "--locked", "--", "native_layered_packets_for_parity"],
    env: { LAYERS_PARITY_OUTPUT: "generated/verification/stage2/layers-parity" },
  },
  "material-live": {
    summary: "CPU reference for the live-program GPU check",
    run: ["cargo", "test", "-p", "superspec-engine", "--test", "material_live", "--locked", "--", "the_cpu_reference_fixture_is_written"],
    env: { MATERIAL_LIVE_GLSL_OUTPUT: "generated/verification/material-live-glsl.json",
      MATERIAL_COMPUTE_OUTPUT: "generated/verification/material-compute-color.json" },
  },
  "material-bake-parity": {
    summary: "native MaterialSpec packets across material and plane edits",
    run: ["cargo", "test", "-p", "superspec-engine", "--test", "material_bake_profile", "--locked", "--", "write_parity_fixture", "--ignored"],
    env: { PARITY_OUT: "generated/verification/material-bake-parity.json" },
  },
  "rustwater-lawn": {
    summary: "authored Rustwater grass batches for the native and Wasm editable draw check",
    run: ["cargo", "test", "-p", "superspec-engine", "--test", "treespec_batches", "--locked", "--", "write_washroom_lawn", "--ignored"],
    env: { TREESPEC_OUTPUT: "generated/verification/treespec" },
  },
  "rustwater-trees": {
    summary: "authored Rustwater shrub and broadleaf TreeSpec batches",
    run: ["cargo", "test", "-p", "superspec-engine", "--test", "treespec_batches", "--locked", "--", "write_washroom_trees", "--ignored"],
    env: { TREESPEC_OUTPUT: "generated/verification/treespec" },
  },
  "rustwater-accent-lawn": {
    summary: "authored Rustwater lawn and translucent brush-tip batches",
    run: ["cargo", "test", "-p", "superspec-engine", "--test", "treespec_batches", "--locked", "--", "write_washroom_lawn", "--ignored"],
    env: { LAWN_ACCENT: "1", TREESPEC_OUTPUT: "generated/verification/treespec-accent" },
  },
  "world-delivery-deps": {
    summary: "World delivery dependencies",
    exists: "tools/world-delivery/node_modules/sharp/package.json",
    hint: "npm ci --prefix tools/world-delivery",
  },
};

export const features = {
  "asset-packs": {
    summary: "Editable AML assets through CLI, native and Wasm editor export",
    owns: ["../tools/asset-pack/**", "../tools/levelspec.mjs", "crates/interchange/**", "crates/cli/src/workflows/pack_input.rs"],
    smoke: [node(["../tools/asset-pack/level.test.mjs"], {needs:["cli"]}), pkg("levelspec-interchange")],
    full: [
      script("../tools/asset-pack/browser.mjs", {needs:["cli","native-viewer"]}),
      script("../tools/asset-pack/browser.mjs", {needs:["rust-ui"],env:{LEVELSPEC_EDITOR_MODE:"wasm"}}),
    ],
  },
  studiospec: {
    summary: "Game objects, prefab compilation, runtime behavior and build plugins",
    owns: ["studiospec/**", "crates/engine/src/studiospec/**", "crates/model/src/prefab.rs", "plugins/buildings/**", "plugins/gates/**", "demos/gate-yard/**", "editor/gate-*", "editor/studio-play.ts", "editor/play.html", "editor/office.*"],
    smoke: [node(["../projects/tokyo-office-street/sidewalk.test.ts", "plugins/buildings/framed-office.test.ts", "plugins/buildings/narrow-stepped.test.ts", "plugins/buildings/banded-corner.test.ts", "plugins/buildings/screened-service.test.ts", "plugins/buildings/dark-ribbon.test.ts", "plugins/buildings/tower-stair.test.ts"], {flags:["--preserve-symlinks"]}), engine("game_objects", "narrow_game_objects", "banded_game_objects", "screened_game_objects", "dark_ribbon_game_objects", "external_stair_game_objects", "teal_game_objects")],
    full: [script("tests/browser/studiospec-gate-browser.mjs", { needs: ["cli"] }), script("tests/browser/studiospec-office-browser.mjs", { needs: ["cli"] }),
      script("tests/browser/studiospec-play-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/studiospec-prefab-browser.mjs", { needs: ["rust-ui"] })],
  },
  "interior-layout": {
    summary: "Interactive interior plans, floor joins, clearance-aware furnishing, and ceiling layouts",
    owns: ["tools/interior-layout-generator/**"],
    smoke: [node(["tools/interior-layout-generator/layout.test.mjs"])],
    full: [node(["tools/interior-layout-generator/app.test.mjs"])],
  },
  "plaza-generator": {
    summary: "SVG site import, deterministic plaza and yard layout, and blueprint downloads",
    owns: ["tools/plaza-generator/**", "editor/plaza.html", "editor/plaza.mjs", "crates/engine/tests/plaza_asset.rs", "crates/engine/src/construction/plaza*", "crates/engine/src/construction/plaza/**", "crates/engine/src/construction/assets.rs", "crates/engine/src/construction/assets/**"],
    smoke: [node(["tools/plaza-generator/layout.test.mjs", "tools/plaza-generator/parcel-road.test.mjs", "tools/plaza-generator/fitted-plaza.test.mjs"])],
    full: [node(["tools/plaza-generator/app.test.mjs"]), ts(["tools/plaza-generator/fitted-world.test.mjs"], {needs:["cli","wasm","contracts"]}), engine("plaza_asset"), engineLib("construction::plaza::walk_paths::", "construction::plaza::layers::")],
  },

  core: {
    summary: "Portable records, codecs, geometry, catalog and profiles (types, model, codec, geometry, catalog, profiles)",
    owns: ["crates/types/**", "crates/model/**", "crates/codec/**", "crates/geometry/**", "crates/graphics/**", "crates/catalog/**", "crates/profiles/**", "Cargo.toml", "Cargo.lock", "superspec.manifest.json", "tools/source-manifest*"],
    smoke: [
      pkg("superspec-catalog", "superspec-profiles", "levelspec-engine-acceptance", "levelspec-aml"),
      
    ],
    full: [
      script("tests/browser/rust-kernels-browser.mjs", { needs: ["wasm-tests"] }),
    ],
  },

  aml: {
    summary: "AML parsing, source registry, scene contract, validation and updates",
    owns: ["crates/aml/**", "crates/engine/src/source/**", "crates/engine/src/source.rs", "crates/engine/src/resolve.rs", "crates/engine/src/validation/**", "crates/engine/src/validation.rs", "crates/engine/src/review.rs", "crates/engine/src/visibility.rs", "crates/engine/src/updates.rs", "crates/engine/src/architecture/**", "crates/engine/src/architecture.rs", "crates/engine/tests/tokyo_stair.rs", "schema/**", "tests/fixtures/aml/**"],
    smoke: [
      pkg("superspec-aml"),
      engine("scene_contract", "source_registry", "updates", "preview_rows", "profile_admission", "composition_validation", "architecture", "visual_scene", "physical_routes", "tokyo_stair"),
    ],
    full: [],
  },

  materialspec: {
    summary: "Material programs, TypeScript recipes, layers, bakes and the material catalog",
    owns: ["crates/material-compute/**", "crates/engine/src/materialspec/**", "crates/engine/src/authoring/material*", "crates/engine/src/authoring/material/**", "crates/engine/src/authoring/occlusion*", "editor/studio/**", "tests/studio/test-scene/**", "tests/sdk-types/**", "docs/material-*.md", "crates/engine/src/worldspec/themes/*/assets/materials/**", "tools/libraries.mjs"],
    smoke: [engine("material_production","material_root","material_shader"),
      cargo("superspec-material-compute", [], { lib: true }),
      cargo("superspec-engine", [], { features: ["authoring"], lib: ["authoring::material::gpu_normals::tests::"] }),
      engine("material_program", "material_masks", "material_primitives", "material_cutout", "material_planes", "material_features", "material_named_features", "material_catalog", "material_ts", "material_parameter_metadata", "material_render_inputs", "material_fields", "material_layer_opacity", "material_live", "surface_raster"),
      engineLib("materialspec::", "authoring::material", "authoring::paging::tests", "authoring::surface_seams::tests"),
    ],
    full: [
      cargo("superspec-engine", [], { features: ["authoring"], lib: ["native_gpu_shipped_material_lowering"] }),
      ...(process.env.SUPERSPEC_TEST_MATERIAL_GPU && process.platform === "win32" ? [{
        kind: "command", name: "native material hardware publication",
        run: ["cargo", "test", "--locked", "-p", "superspec-engine", "--features", "authoring", "--lib", "native_gpu_", "--", "--ignored"],
      }] : []),
      engine("material_atlas", "material_bake_profile", "material_lanes", "material_layers", "material_project", "authoring_material"),
      engineLib("authoring::layout::tests::metric_atlases_use_square_texels_on_skewed_receivers"),
      engineLib("authoring::layout::tests::fragmented_metric_walls_retain_density_and_world_projection"),
      engineLib("authoring::layout::tests::production_authored_density_obeys_the_delivery_texture_edge"),
      cargo("levelspec-cli", ["recipe_tools"]),
      { kind: "command", name: "check:sdk", run: ["npm", "run", "check:sdk"] },
      script("tests/studio/test-scene/occlusion.mjs"),
      script("tests/browser/material-program-browser.mjs", { needs: ["wasm-tests"] }),
      script("tests/browser/material-ts-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/material-scene-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/material-test-scene-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/material-webgpu-studio-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/material-webgpu-bake-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/material-webgpu-look-parity-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/material-bake-keys-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/material-gpu-preview-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/material-ktx2-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/layer-opacity-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/live-program-browser.mjs", { needs: ["material-live", "wasm", "contracts"] }),
      script("tests/material-bake-parity.mjs", { needs: ["wasm", "material-bake-parity"] }),
      script("tests/stage2-layers-parity.mjs", { needs: ["wasm", "layers-parity"] }),
      script("tests/browser/stage2-gpu-layers-browser.mjs", { needs: ["rust-ui"] }),
    ],
  },

  "geometry-recipes": {
    summary: "Item definitions, composition, parts, placements, zones and item scenes",
    owns: ["crates/engine/src/studiospec/assets/**", "crates/asset-kernels/src/geometry_recipes/**", "tests/studio/test-scene/items/**", "crates/engine/src/worldspec/themes/*/assets/items/**"],
    smoke: [
      engine("item_compose", "item_definition", "item_geometry", "item_parts", "item_placements", "item_zones", "item_scene"),
      engineLib("geometry_recipes::"),
    ],
    full: [
      engine("item_lods", "item_building_bench"),
      script("tests/item-scene-parity.mjs", { needs: ["wasm", "item-scene-parity"] }),
      script("tests/item-zone-parity.mjs", { needs: ["wasm", "item-zone-parity"] }),
      script("tests/browser/item-zone-gpu-browser.mjs", { needs: ["rust-ui", "item-zone-parity"] }),
      script("tests/browser/item-test-scene-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/item-anchored-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/item-occlusion-browser.mjs", { needs: ["rust-ui"] }),
    ],
  },

  treespec: {
    summary: "Grass, shrubs, trees and foliage batches",
    owns: ["crates/engine/src/treespec/**", "plugins/treespec/**", "editor/tree-studio.ts", "tests/studio/gaussian-foliage/**", "crates/engine/src/worldspec/themes/*/assets/trees/**", "browser/renderer/foliage-atlas.ts", "tests/browser/foliage-atlas.test.ts"],
    smoke: [engine("foliage_gaussian","foliage_prepared"),
      engine("treespec_tree", "treespec_grass", "treespec_batches"),
      
      engineLib("treespec::"),
      node(["tests/studio/gaussian-foliage/depth-order.test.mjs", "tests/browser/foliage-atlas.test.ts"]),
    ],
    full: [
      engine("treespec_verification"),
      script("tests/browser/tree-studio-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/foliage-starters-browser.mjs", { needs: ["cli", "native-viewer"] }),
      script("tests/browser/editable-foliage-browser.mjs", { args: ["--wasm"], needs: ["rust-ui"] }),
      script("tests/browser/editable-foliage-browser.mjs", { args: ["--native"], needs: ["cli", "native-viewer"] }),
      script("tests/browser/editable-plant-bark-browser.mjs", { args: ["--wasm"], needs: ["rustwater-lawn", "rustwater-trees", "rust-ui"] }),
      script("tests/browser/editable-plant-bark-browser.mjs", { args: ["--native"], needs: ["rustwater-lawn", "rustwater-trees", "cli", "native-viewer"] }),
      script("tests/browser/editable-plant-bark-browser.mjs", { args: ["--wasm", "--leaves"], needs: ["rustwater-lawn", "rustwater-trees", "rust-ui"] }),
      script("tests/browser/editable-plant-bark-browser.mjs", { args: ["--native", "--leaves"], needs: ["rustwater-lawn", "rustwater-trees", "cli", "native-viewer"] }),
      script("tests/browser/editable-plant-bark-browser.mjs", { args: ["--wasm", "--leaf-atlas"], needs: ["rustwater-lawn", "rustwater-trees", "rust-ui"] }),
      script("tests/browser/editable-plant-bark-browser.mjs", { args: ["--wasm", "--hulls"], needs: ["rustwater-lawn", "rustwater-trees", "rust-ui"] }),
      script("tests/browser/editable-plant-bark-browser.mjs", { args: ["--native", "--hulls"], needs: ["rustwater-lawn", "rustwater-trees", "cli", "native-viewer"] }),
      script("tests/browser/editable-plant-bark-browser.mjs", { args: ["--wasm", "--packed-leaves"], needs: ["rustwater-lawn", "rustwater-trees", "rust-ui"] }),
      script("tests/browser/editable-plant-bark-browser.mjs", { args: ["--native", "--packed-leaves"], needs: ["rustwater-lawn", "rustwater-trees", "cli", "native-viewer"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--wasm"], needs: ["rustwater-lawn", "rust-ui"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--native"], needs: ["rustwater-lawn", "cli", "native-viewer"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--wasm", "--shadow"], needs: ["rustwater-lawn", "rust-ui"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--native", "--shadow"], needs: ["rustwater-lawn", "cli", "native-viewer"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--wasm", "--root-material"], needs: ["rustwater-lawn", "rust-ui"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--native", "--root-material"], needs: ["rustwater-lawn", "cli", "native-viewer"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--wasm", "--boundary"], needs: ["rustwater-lawn", "rust-ui"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--native", "--boundary"], needs: ["rustwater-lawn", "cli", "native-viewer"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--wasm", "--brush"], needs: ["rustwater-accent-lawn", "rust-ui"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--native", "--brush"], needs: ["rustwater-accent-lawn", "cli", "native-viewer"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--wasm", "--lit"], needs: ["rustwater-lawn", "rust-ui"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--native", "--lit"], needs: ["rustwater-lawn", "cli", "native-viewer"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--wasm", "--camera-blur"], needs: ["rustwater-lawn", "rust-ui"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--native", "--camera-blur", "--brush"], needs: ["rustwater-accent-lawn", "cli", "native-viewer"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--wasm", "--camera-blur", "--lit"], needs: ["rustwater-lawn", "rust-ui"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--native", "--camera-blur", "--lit"], needs: ["rustwater-lawn", "cli", "native-viewer"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--wasm", "--authored-camera", "--brush"], needs: ["rustwater-accent-lawn", "rust-ui"] }),
      script("tests/browser/editable-grass-browser.mjs", { args: ["--native", "--authored-camera", "--brush"], needs: ["rustwater-accent-lawn", "cli", "native-viewer"] }),
    ],
  },

  worldspec: {
    summary: "World build coordinator, sessions, caches, assets and themes-independent runtime",
    owns: ["crates/profiles/src/modern_industrial.rs", "crates/engine/tests/modern_industrial*.rs", "crates/engine/tests/plaza_pieces.rs", "crates/engine/tests/retained_budgets.rs", "crates/engine/src/budgets.rs", "crates/engine/tests/support/catalog_asset.rs", "crates/engine/tests/support/industrial_entry.rs", "crates/engine/src/worldspec/*.rs", "crates/engine/src/construction/**", "crates/engine/src/studiospec/**", "crates/engine/src/worldspec/layouts/**", "crates/engine/src/worldspec/fixtures/**", "crates/engine/src/worldspec/themes/sci_fi_industrial/**", "crates/engine/src/session.rs", "crates/engine/src/runtime/**", "crates/engine/src/assets/**", "crates/engine/src/authoring/**", "crates/engine/src/reconstruction/**", "crates/engine/src/tracing/**", "crates/engine/src/lib.rs", "tests/framed-window-bundle.mjs"],
    smoke: [
      engine("floor_gap_review", "hosted_window", "shared_session", "session_cache", "independent_theme", "modern_industrial", "modern_industrial_frontage"),
      engineLib("architecture::assembly_lod", "construction::build", "construction::composition_tests", "construction::framed_shell", "construction::graphic_pop", "construction::interior", "construction::procedural::massing", "construction::visual_lod", "studiospec::assembly::reflections", "studiospec::preview", "studiospec::audit", "worldspec::retained", "runtime::", "authoring::item_memo::"),
    ],
    full: [
      engine("modern_industrial_elevations", "plaza_pieces", "retained_budgets"),
      cargo("levelspec-cli", ["authored_world"]),
      cargo("superspec-engine", [], { lib: true }),
      script("tests/framed-window-bundle.mjs", { needs: ["cli"] }),
      script("tests/teal-tower-bundle.mjs", { needs: ["cli"] }),
      script("tests/tokyo-stair-bundle.mjs", { needs: ["cli"] }),
    ],
  },

  lighting: {
    summary: "Lighting records, scene styles, the Rust baker, static and baked lighting, bounced light and light probes",
    owns: ["crates/lightingspec/**", "crates/dxr/**", "crates/engine/src/lighting/**", "crates/engine/src/style/**", "crates/types/src/lighting.rs", "crates/types/src/style.rs", "crates/types/src/bake.rs", "crates/model/src/lighting.rs", "crates/export/src/lighting*", "crates/export/src/baked*", "crates/export/tests/lighting.rs", "browser/**/lighting*", "adapters/three/src/style.ts", "tools/lighting/**", "tools/bake-world-lighting.mjs", "crates/engine/src/worldspec/themes/*/assets/lighting/**", "crates/engine/src/worldspec/themes/*/assets/styles/**"],
    smoke: [
      cargo("levelspec-export-acceptance", ["lighting"]),
      node(["tools/lighting/albedo.test.mjs"]),
      node(["tests/browser/rust-lighting.test.ts"], { needs: ["contracts"] }),
    ],
    full: [
      cargo("superspec-dxr", [], { lib: true }),
      cargo("superspec-engine", [], { features: ["authoring"], lib: ["lighting::", "style::"] }),

      script("tests/browser/lighting-test-scene-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/lighting-project-browser.mjs", { needs: ["cli", "native-viewer", "world-delivery-deps"] }),
    ],
  },

  export: {
    summary: "GLB and KTX2 export, LODs, batches and the Kowloon city publishers",
    owns: ["crates/codec/**", "crates/export/**", "third_party/basisu_c_sys/src/safe.rs", "tools/delivery/**", "tools/world-delivery/**", "tools/native-executable.mjs"],
    smoke: [
      cargo("levelspec-export-acceptance", ["glb","preparation","draw_plan"]),
    ],
    full: [
      cargo("levelspec-export-acceptance", ["ktx2","live","quake"]),
      cargo("levelspec-cli", ["export_process"]),
      { kind: "command", name: "material bake cache integrity", run: ["cargo", "test", "--locked", "-p", "levelspec-cli", "--bin", "levelspec-compiler", "material_cache::tests"] },
      cargo("superspec-engine", [], { features: ["authoring"], lib: ["authoring::material::planar::"] }),
      { kind: "command", name: "native delivery texture transport", run: ["cargo", "test", "--locked", "-p", "levelspec-cli", "--bin", "superspec-materials", "delivery_textures::tests"] },
      ts(["tests/browser/geometry-pages.test.mjs", "tools/world-delivery/*.test.mjs", "tools/delivery/*.test.mjs"], { needs: ["cli", "world-delivery-deps"] }),
      script("tests/browser/rust-export-browser.mjs", { needs: ["cli", "wasm"] }),
      script("tests/browser/exported-lods-browser.mjs", { needs: ["cli", "native-viewer"] }),
      script("tests/browser/building-component-lods.mjs", { needs: ["cli", "native-viewer"] }),
    ],
  },

  "render-scene": {
    summary: "Compact native bake and browser capture of the render test scene",
    owns: ["tests/studio/test-scene/quick.aml", "tests/browser/regional-probe-recovery.mjs"],
    smoke: [script("tests/browser/render-smoke.mjs", { needs: ["cli", "native-viewer"] })],
    full: [
      script("tests/browser/render-smoke.mjs", { needs: ["cli", "native-viewer"], args: ["--regional", "--renderer", "both"] }),
      script("tests/browser/regional-probe-recovery.mjs", { needs: ["cli", "native-viewer"] }),
    ],
  },

  runtime: {
    summary: "Browser renderer: packets, batches, LODs, city runtime, WebGPU paint and shadows",
    owns: ["browser/**", "adapters/**", "src/**", "tools/install-render-package.mjs", "tools/perf/native-webgpu-draws.mjs", "tests/browser/native-webgpu-draws.test.mjs", "tools/perf/webgpu-submission-work.mjs", "tests/browser/webgpu-submission-work.test.mjs", "tools/perf/webgpu-shadow-copy-evidence.mjs", "tests/browser/webgpu-shadow-copy-evidence.test.mjs", "tools/perf/continuous-route.mjs", "tests/browser/continuous-route.test.mjs",
      "tests/browser/water-opaque-depth*", "tests/browser/fixtures/water-opaque-depth*.ts", "tests/browser/water-attachments*", "tests/browser/fixtures/water-attachments.ts"],
    smoke: [
      ts(["tests/browser/rust-packet.test.ts", "tests/browser/rust-updates.test.ts", "tests/browser/rust-batches.test.ts", "tests/browser/atlas.test.ts", "tests/browser/bake-graph.test.ts", "tests/browser/screen-antialiasing.test.ts", "tests/browser/continuous-route.test.mjs", "tests/browser/webgpu-shadow-copy-evidence.test.mjs", "tests/browser/webgpu-submission-work.test.mjs", "tests/browser/native-webgpu-draws.test.mjs", "tests/graphics-profiles.test.mjs"], { needs: ["contracts"] }),
    ],
    full: [
      script("tests/browser/super-render-package-browser.mjs", { needs: ["cli", "contracts"] }),
      script("tests/browser/surface-detail-browser.mjs", { needs: ["cli", "native-viewer"], env: { RENDER_SMOKE_RENDERER: "webgl" } }),
      script("tests/browser/pigment-lod-browser.mjs", { needs: ["cli", "native-viewer"], env: { RENDER_SMOKE_RENDERER: "webgl" } }),
      script("tests/browser/water-browser.mjs", { needs: ["cli", "wasm", "native-viewer"] }),
      script("tests/browser/water-opaque-depth-browser.mjs"),
      script("tests/browser/water-attachments-browser.mjs", { needs: ["cli", "contracts"] }),
      script("tests/browser/water-optics-browser.mjs", { needs: ["cli", "native-viewer"] }),
      script("tests/browser/edge-glint-brightness.mjs", { needs: ["cli", "native-viewer"] }),
      script("tests/browser/published-shadow-cache-browser.mjs", { needs: ["cli", "contracts"] }),
      script("tests/browser/published-shadow-batches-browser.mjs", { args: ["--allow-missing-software-adapter"] }),
      script("tests/browser/lightmap-page-arrays-browser.mjs", { args: ["--allow-missing-software-adapter"] }),
      script("tests/browser/published-crease-curves-browser.mjs", { args: ["--allow-missing-software-adapter"] }),
      script("tests/browser/static-table-browser.mjs", { args: ["--allow-missing-software-adapter"] }),
      script("tests/browser/texture-stacks-browser.mjs", { args: ["--allow-missing-software-adapter"] }),
      script("tests/browser/shared-instancing-browser.mjs", { args: ["--allow-missing-software-adapter"] }),
      node(["tests/browser/webgpu-vertex-inputs.test.mjs"], { needs: ["cli"] }),
      node(["tests/published-city-bench.test.mjs", "tests/published-city-throughput.test.mjs"], { needs: ["contracts"] }),
      ts(["tests/browser/packet-lods.test.ts", "tests/browser/packet-meshes.test.ts", "tests/browser/compact-preview.test.ts", "tests/browser/chunk-preview.test.ts", "tests/browser/batch-rows.test.ts", "tests/browser/preview-worker.test.ts", "tests/browser/settling-findings.test.ts", "tests/browser/packet-pane-batches.test.ts", "tests/browser/packet-material-lods.test.ts","tests/browser/first-frame-programs.test.ts", "tests/browser/bake-bridge.test.ts"], { needs: ["contracts"] }), ts(["tests/browser/tinted-instances.test.ts"], { needs: ["contracts"], flags: ["--experimental-transform-types", "--preserve-symlinks"] }),
      script("tests/browser/tinted-instances-browser.mjs", { needs: ["contracts"] }),
      script("tests/browser/bake-graph-browser.mjs", { needs: ["contracts"] }),
      script("tests/browser/rust-scene-browser.mjs", { needs: ["cli", "wasm", "wasm-tests", "contracts"] }),
      script("tests/browser/batch-scene-browser.mjs", { needs: ["wasm", "batch-fixtures", "contracts"] }),
    ],
  },

  studio: {
    summary: "CLI processes, native Studio, editors and the TypeScript build",
    owns: ["crates/cli/**", "crates/wasm/**", "demos/industrial-courtyard/**", "editor/**", "browser/model/camera-sequence.ts", "tools/browser.mjs", "tools/capture-still.mjs", "tools/capture-video.mjs", "tools/still-capture.mjs", "tools/studio-camera-sequence.mjs", "tools/studio-review.mjs", "tools/test.mjs", "tests/suites.mjs", "vite.*.ts", "tsconfig.json", "package.json"],
    smoke: [
      cargo("levelspec-cli", ["process_contract", "scene_process", "studio_process", "visibility"]),
      engineLib("studiospec::preview::tests::draft_keeps_catalog_glass_translucent_without_baking_maps"),
      ts(["tests/browser/level-source-project.test.ts", "tests/browser/camera-sequence.test.ts", "tests/browser/studio-archive.test.ts", "tests/browser/placement-preview.test.ts", "tests/browser/studio-preview.test.ts"], { needs: ["contracts"] }),
    ],
    full: [
      cargo("levelspec-cli", ["preview_process"]),
      { kind: "command", name: "check (tsc)", needs: ["contracts"], run: ["npm", "--ignore-scripts", "run", "check"] },
      script("tests/native-studio.mjs", { flags: ["--experimental-transform-types"], needs: ["cli", "native-viewer", "wasm"], env: { CHECK_WASM_PARITY: "1" } }),
      script("tests/browser/rust-editor-browser.mjs", { needs: ["cli", "rust-ui"] }),
      script("tests/browser/reference-levels-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/site-generation-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/level-builder-static-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/level-builder-source-browser.mjs"),
      script("tests/browser/level-building-editor-browser.mjs", { needs: ["rust-ui"] }),
      script("tests/browser/rust-preview-browser.mjs", { needs: ["cli", "rust-ui"] }),
      script("tests/browser/rust-studio-browser.mjs", { needs: ["cli", "rust-ui"] }),
      script("tests/browser/authoring-world-browser.mjs", { needs: ["cli", "wasm"] }),
      script("tests/browser/authoring-graphics-browser.mjs", { needs: ["cli", "native-viewer"] }),
      script("tests/browser/studio-profiler-browser.mjs", { needs: ["cli", "native-viewer"] }),
      script("tests/browser/studio-review-browser.mjs", { needs: ["cli", "native-viewer"] }),
      script("tests/browser/native-published-loading-browser.mjs", { flags: ["--experimental-transform-types"], needs: ["cli", "native-viewer"] }),
    ],
  },
};

/** Tests and scripts no scale runs, and why. `check` accepts these as owned. */
export const manual = {
  "crates/engine/tests (#[ignore])": "ignored surveys, benchmarks and fixture writers; run them by name as their file headers say",
  "tests/shader-compile-bench.mjs": "benchmark",
  "tests/published-city-bench.mjs": "benchmark of a published city",
  "tests/published-city-calibration.mjs": "benchmark calibration",
  "tests/published-city-passes.mjs": "benchmark pass breakdown",
  "tests/published-city-throughput.mjs": "benchmark",
  "tests/browser/published-webgpu-browser.mjs": "needs a browser with WebGPU and optionally a baked washroom GLB",
  "tests/browser/published-aa-baseline.mjs": "Rustwater AA benchmark; requires a baked scene and an actual WebGPU adapter",
  "tests/browser/world-placement-browser.mjs": "needs a running native Studio (STUDIO_URL) and an AML path",
  "tests/browser/stage2-weathering-browser.mjs": "needs the Stage 2 Studio build (generated/stage2/vite.stage2.config.mjs)",
  "tests/browser/treespec-browser.mjs": "picture review; needs GLBs from ignored release treespec_verification tests",
  "tests/browser/treespec-batches-browser.mjs": "picture review; needs fixtures from ignored release TreeSpec tests",
  "tests/browser/tree-test-scene-browser.mjs": "picture review; needs ignored release treespec_batches fixtures",
  "tests/browser/grass-test-scene-browser.mjs": "picture review; needs ignored release treespec_batches fixtures",
  "tests/browser/grass-scene-browser.mjs": "picture review; needs ignored release treespec_batches fixtures",
  "tests/browser/painted-mass-shrub-browser.mjs": "picture review; needs ignored release treespec_batches fixtures",
  "tests/browser/anime-tree-browser.mjs": "picture review; needs the anime-tree lab build and lane plants",
  "tests/anime-tree-sheet.mjs": "picture sheet",
  "tests/scene-frames.mjs": "shared frame helper, not a test",
  "tests/branch-cards-preview.mts": "picture preview",
  "tests/branch-family-preview.mts": "picture preview",
  "tests/leaf-brush-preview.mts": "picture preview",
  "tests/leaf-cards-preview.mts": "picture preview",
  "tests/leaf-normals-preview.mts": "picture preview",
  "tests/studio/foliage-studies/leaf-sprays-preview.mts": "picture preview",
};

/** Repository-wide checks `all` runs before the tests. */
export const repositoryChecks = [
  { name: "cargo fmt", run: ["cargo", "fmt", "--check"] },
  { name: "architecture", run: ["npm", "run", "check:architecture"] },
];
