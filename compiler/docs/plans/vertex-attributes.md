# Vertex attribute cleanup: handover (2026-11-27)

Status: the Three WebGPU binding diagnostic, shared shader bindings and
native per-domain attribute view are implemented. The portable finish
attribute migration and delivery layout changes are pending.

## Goal

Give published meshes and instances one reusable attribute contract. Declare an
attribute's name, domain, type and decoded meaning in the shared model. Let
authors and shaders use those semantics across foliage, finishes and future
receivers. The exporter and renderer choose the physical encoding and binding.
Preserve the authored values and appearance. The hardware limits establish
whether a binding can run, and measurements guide any further optimization.

## Why it matters

- **WebGPU vertex input limits.** The guaranteed defaults are 8 vertex buffers and 16 vertex
  attributes per pipeline. Three binds each non-interleaved `BufferAttribute` as its own vertex
  buffer, and the exporter never interleaves. A TreeSpec leaf batch counts roughly:
  - 4 base streams;
  - up to 7 named vertex attributes;
  - up to 9 named instance attributes;
  - `_INSTANCE`, `_TINT` and the instance transform.

  That exceeds both limits. WebGL tolerated it. It will block foliage from moving to WebGPU (still
  WebGL-only; see `webgpu-parity.md`).
  - **To confirm first:** how three r186 binds instance transforms and `InstancedBufferAttribute`s
    on WebGPU (uniform or storage buffer, or vertex buffer), and the limits Safari reports on
    iPhone.
- **Bandwidth.** The performance target is 100 fps at 100% resolution on iPhone 17 Pro.
  Everything is float32: a leaf vertex is about 70+ bytes, and packed it could be about 24–32.

## Inventory

### Written for every visual batch

`crates/export/src/gltf.rs`, `write_batches`, about lines 590–700:

- `POSITION`, `NORMAL`, `TEXCOORD_0` and `COLOR_0`, all float32 through
  `Buffer::floats` (`crates/export/src/gltf/buffer.rs:104`). There is no `KHR_mesh_quantization`,
  no byte stride and no meshopt.
- **`_SUPERSPEC_HDR_COLOR`** is written when any colour is above 1. `COLOR_0` is then the same
  colours clamped to 1: two full float3 colour streams. Check whether `COLOR_0` is also written
  when every colour is white, which would be a wasted stream.
- **Generic named attributes.** `custom()` turns the camelCase name into `_UPPER_SNAKE`
  (`shadeNormal` becomes `_SHADE_NORMAL`). Three's GLTFLoader then lowercases it
  (`_shade_normal`).
- **Instances** (`EXT_mesh_gpu_instancing`):
  - `TRANSLATION`, `ROTATION` and `SCALE`;
  - `_INSTANCE` (vec4) and `_TINT` (vec3);
  - the instance-domain named attributes.

### Named attributes in the model

- **Record.** `superspec_model::batches::Attribute` (`crates/model/src/batches.rs:121`), with a
  `Domain` of `Instance` or `Vertex`.
- **Limit.** `MAX_ATTRIBUTES = 12` per domain (`batches.rs:107`), checked in
  `crates/model/src/batches/admission.rs`.
- **Rules.**
  - Components are 1 or 3.
  - Names are 1–32 alphanumeric characters.
  - `instance` and `tint` are reserved.

### TreeSpec names

`crates/engine/src/treespec/output.rs:13-26`, `tree.rs:17-20` and `batches.rs:177`:

- **Vertex.**
  - Scalars: `heightRatio`, `bendWeight`, `random`, `element`, `level`.
  - Vectors: `shadeNormal`, `pivot`.
- **Instance.**
  - Scalars: `root`, `groundNormal`, `threshold`, `variation`, `cluster`, `random`, `bendWeight`.
  - Vectors: `shadeNormal`.
  - Also `openness`, `dab` and `tile`.
  - `openness` already packs two values into one float: high byte with `floor` and low part with
    `fract`; see `foliage-plants.ts:331, 459`.
- **Merging.** `merged()` (`treespec/batches.rs:357`) merges trunk and branches. A name only one
  side has is filled with zeros on the other, so the merged mesh pays for the union.
- **Readers.**
  - `browser/renderer/foliage.ts` (around lines 46, 238–245, 692) and `foliage-plants.ts` (around
    250, 319–331) read them through `named(domain, name, type, default)`. Every name has a
    shader default, so an attribute that is missing is not an error.
  - Also `browser/renderer/batch.ts:114` (`shadeNormal`) and the
    `treespec-gaussian-*.ts` and `.mjs` files.

### Theme finishing scripts

These are written straight into the glTF with glTF-Transform. They bypass the model's validation
and limits.

- **`_MS_ASPECT`.**
  - Writers (one constant float per vertex, the same value for the whole primitive):
    - `worldspec/themes/kowloon/authoring/service-duct-finish.mjs:266` (filled with
      `rows / columns`);
    - `service-duct-branch.mjs:179` (copied from the skin's first value);
    - `service-duct-panels.mjs:45, 188`;
    - `service-pipe-steel.mjs:144`.
  - Readers:
    - WebGL: `adapters/three/src/worldSpecMaterials.ts:242`, which scales the normal-map V by it.
    - Not WebGPU yet: it is the "normal frame", G4 in `webgpu-parity.md`, still gated.
- **`_MS_CREASE` (vec4) and an edge-distance `TEXCOORD_1`** in
  `worldspec/themes/sci_fi_industrial/authoring/industrial-finishes.mjs:179-180`.
  - WebGL reader: `worldSpecMaterials.ts:251`.
  - WebGPU reader: `browser/renderer/webgpu-worldspec-materials.ts:96`.
- **`TEXCOORD_1`** in `service-pipe-finish.mjs:123` and **`TEXCOORD_2`** in
  `service-pipe-steel.mjs:140`.
- **`_cable_station`** in `editor/demos/connector-drag.ts`. This is a demo; check whether it
  ships.

The many `a*` and `i*` names in `browser/renderer` (`aBary`, `aFace`, `iShade`, `iTone` and so
on) are built at runtime for procedural geometry (lawn, tufts, cards). They are not published
attributes and are out of scope, apart from counting toward the same WebGPU limits once those
paths move to WebGPU.

## Brief for implementation agents

Ask each subagent implementing this work to read and apply the
`untangle-codebase` skill to the attribute path they own. Start by tracing
the writers, readers, defaults and compatibility paths. Record duplicated
conventions, hidden dependencies and receiver-specific cases. Use those
findings to choose a shared contract that serves foliage and finish receivers.

Research both the semantic contract and its physical layout. Check the
pinned Three source, the glTF and WebGPU specifications, and the bindings
the renderer actually creates. Compare practical layouts on Rustwater
Station and the shipped broadleaf. Measure decoded values, bytes, GPU
bindings, and upload or frame cost where the layout affects them. Record the
evidence and tradeoffs in the decision log so the next agent can extend the
design. Have a separate agent use the skill to review the touched area at
milestone closeout.

## Decisions from the first binding slice

- Own the shader-facing interpretation in the Three adapter. The foliage
  shader families use one declaration path for the stream name and type.
  The requesting shader still supplies the fallback. The packet writer and
  reader keep the existing model identity and vertex or instance domain.
- Centralize the legacy finish aliases in the adapter. WebGL and WebGPU use
  the same four-component crease input. The normal-frame aspect input
  keeps its existing WebGL binding. The current batch packet admits scalar
  and three-component inputs, so adding a four-component batch attribute
  requires a separate portable contract decision.
- Use the existing model record for native lookups. The domain and name
  identify the attribute. Admission, compaction and reads use the same
  cardinality. The glTF exporter borrows the ordered records and values
  for primitive inputs, GPU instances and expanded nodes. Before-and-after
  fixtures matched byte for byte for both GLBs, the scene packet and the
  update packet.
- Keep semantic names independent of buffer slots and attribute spelling.
  glTF has underscore-prefixed application attributes and a separate
  instance extension. Three r186 lowercases custom primitive keys and
  retains custom instance keys. WebGPU assigns vertex and instance step
  modes to the pipeline's buffer layouts. [glTF mesh attributes](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#meshes-overview) ·
  [glTF instance attributes](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/EXT_mesh_gpu_instancing) ·
  [WebGPU vertex state](https://gpuweb.github.io/gpuweb/#vertex-state)
- Keep the existing carrier layouts for this slice. The focused tests verify
  two domains with the same semantic name, the existing fallback, and a
  loaded glTF crease value in both shader bindings. The layout diagnostic
  still reports Rustwater Station at 6 buffers and 6 locations and the
  nearest broadleaf leaf LOD at 18 buffers and 21 locations with all
  delivered inputs active.

## Implementation order

0. **Measure real bindings.** The diagnostic runs Three's WebGPU layout code
   on Rustwater Station and a shipped TreeSpec broadleaf, including delivered
   LODs. Use it to check device capacity and measure layout changes.
1. **Establish shared semantics.** Define the portable record in
   `superspec-model`. Specify domain, type, interpretation and units where
   applicable. Validate declarations and data together. Shaders request a
   semantic attribute through shared lookup, and the consumer supplies a
   documented default where an attribute is optional.
2. **Prove reuse across receivers.** Route a TreeSpec attribute and a finish
   attribute such as crease data through the same declaration and lookup.
   Give primitive and material constants their natural scope. For example,
   keep `_MS_ASPECT` as a normal-frame parameter with the correct value per
   receiver. Admit old names from existing packets and deliveries and preserve
   their decoded values. Check native, Wasm and adapter consumers.
3. **Remove redundant data when values match.** Verify leaf `heightRatio`
   against the UV fallback where they are equivalent. Keep levels and seeded
   random values where they vary within a mesh. Preserve standard glTF
   `COLOR_0` behaviour for consumers when changing HDR storage.
4. **Choose a physical layout from measurements.** Consider packed named
   slots, vertex interleaving, or quantization where needed for device
   capacity or bandwidth. Keep slot indices and encodings in the delivery
   layer. Check the actual loader and shader, especially for glTF instancing,
   and compare the pipe, duct and plant before and after changes.

## Related work

- `docs/plans/screen-effects-and-antialiasing.md`, phase 6 (thin geometry), needs a per-part
  width or thin flag. Give it a shared semantic declaration and scope before choosing its storage.
- The WebGPU foliage cutover requires the authored values and valid bindings on the target device.

## Constraints for whoever picks this up

- **Visual parity.** Preserve authored values through the contract and reader migration. Check the
  tolerances of any chosen quantization separately.
- **No golden captures.** Tests check behaviour: limits, values a reader receives, and errors that
  point at their source.
- **Test scales.** Follow `docs/TESTING.md`:
  - `npm run test:smoke` after each change;
  - `npm run test:full -- <feature>` when a step is done;
  - `npm run test:all` once at the end.

  Use `cargo test -p <package> --test <target>` for single Cargo targets.
- **Build directory.** Build with `CARGO_TARGET_DIR` outside the checkout.
- **Scene.** Use the washroom (`tests/studio/washroom`) for scene checks and timings. Set
  `BROWSER_ARGS="--use-angle=d3d11 --ignore-gpu-blocklist"` for a real GPU.
- **Affected maps.** For changes that affect a WorldSpec map, follow `docs/WORLDSPEC-WORKFLOW.md`
  for each affected graphics tier.
- **After each milestone,** run the untangle-codebase pass and record it in `untangle-codebase.md`.
- **Commits.** Commit only when the user asks.
