# StudioSpec game engine

StudioSpec owns the level, object lifecycle, editing and game host. Super Render
owns drawing. An object is an instance of a prefab with stable local child and
component IDs. The same object model represents a prop, an interactive gate,
a generated building and a planted tree.

## Execution and ownership

| Context | What runs | Output |
| --- | --- | --- |
| Development and publication | Registered TypeScript generators and optional Wasm kernels produce prefab data. The native Rust or browser Wasm compiler resolves AML, builds geometry, prepares materials, collision and sampled navigation, and publishes baked tiers. | Versioned prefab sources, resolved scenes and game assets |
| Play | The TypeScript world spawns independent instances, dispatches commands and runs registered fixed updates. A component provider can instantiate a Wasm module. Super Render uses the published draw plan. | Per-world gameplay state and moving render/collision bindings |
| Runtime construction | The game explicitly loads the chosen generator, its model library and its editor. A successful edit installs a new object. Failed or superseded builds preserve the last accepted object. | Updated shape and collision, with navigation marked stale until rebuilt |

MaterialSpec and TreeSpec retain specialist authoring tools. LightingSpec supplies
baked data and runtime lighting controls. Buildings use construction plugins.
Mesh generation, material inputs and LODs belong to reusable build resources.
Game-specific behavior is a registered component. Source files carry data and stable
type keys. Executable modules come from the host registry.

## Running the implementation

- Start the editor with `npm run dev:rust`. Open **Prefabs** to edit an object's
  hierarchy and component configuration. In the AML workspace, place a catalog
  prefab and use **Play** to interact with it. Stop returns to the authored scene.
- The standalone gate example lives in [demos/gate-yard](../../demos/gate-yard).
  The [construction plugins](../../plugins/buildings/README.md) describe the
  editable offices and their baked delivery.
- Generate a prefab from the native distribution with
  `superspec object-build request.json --out office.prefab.json`. For example,
  `{"generator":"construction.narrow-stepped","parameters":{"floors":8},"seed":1}`.
  Place the result with AML and use the ordinary game publication command.
- Host applications import worlds and component providers from `@superspec/studio`.
  Procedural editing uses `@superspec/studio/build`; the Three/Super Render
  binding lives in `@superspec/studio/three`. A TS or Wasm build provider returns
  the same serializable prefab. Run `npm run pack:studio` to build the package.

## Adding game behavior

Register behavior in the game host. An authored component supplies its type,
local ID and data. Each spawn gets a new provider instance.

```ts
import { World, type ComponentProvider, type Prefab } from "@superspec/studio";

const spin: ComponentProvider = (object, config) => {
  let speed = Number(config.degreesPerSecond ?? 30);
  return {
    fixedUpdate(seconds) { object.transform.rotation[2] += seconds * speed; },
    command(name) { if (name === "stop") speed = 0; },
  };
};
const sign: Prefab = {
  format: "studiospec-prefab", version: 1,
  root: { id: "sign", components: [
    { id: "motor", type: "shop.spin", writes: ["transform"], config: { degreesPerSecond: 45 } },
  ] },
};
const world = new World(new Map([["shop.spin", spin]]));
world.spawn("east", sign);
world.spawn("west", sign);
world.command("east", "motor", "stop");
world.advance(1 / 60);
world.dispose();
```

A rendered sign can also carry a `render.model` component. For a published
level, bind the world to the loaded Super Render scene through the Three
adapter. The Gate Yard demonstrates the complete host, including independent
moving collision. [Game host](../../editor/gate-game.ts)

## Cutover status

The TypeScript host, prefab placement and overrides, native/Wasm lowering, game
delivery, AML Play, prefab editor, gate and construction plugins are implemented.
The three critical-power signs use their original GLBs. The other 323 shipped
prop and kit definitions now have ordinary prefabs backed by parametric
`.geometry.json` build resources. Their components bind rendered geometry and
authored collision independently. The portable Rust mesh compiler lives in
`geometry_recipes`. The geometry editor operates on these build resources.
Level Builder writes a generated kit as an ordinary `<object>`. The saved AML
carries both the generated prefab and its editable build request. Reopening a
level uses the saved result. Narrow Stepped, Banded Corner, Dark Ribbon,
Screened Service, External Stair, Teal Tower and Framed Window use this path.
The Framed Window generator supports either the terminal shell or per-storey
street LODs. On the stock Narrow Stepped and Framed Window
towers, the TypeScript and reference native exports matched in geometry,
indices, image payloads and placement transforms.

Screened Service also matched its native reference at six and nine storeys.
The generated stock model preserved 1,820 draws and the taller model with
paired roof vents preserved 2,154. Both comparisons covered mesh and index
data, embedded images, material bindings, draw transforms at GPU precision
and all 15 LOD declarations. Separate collision tests cover stair treads,
headroom, roof fittings and the authored podium under a rotated placement.

Site composition selects a construction prefab with `construction-profile`.
The build step resolves its `construction.generate` settings against the AML
site, floor or building. A standalone structure can also carry this component
alongside ordinary behavior and children.

Tree Studio exposes branch count, arrangement and canopy controls. Its
TypeScript planner expands seeded branch layouts for the shared mesh kernel.
Single, alternating and whorled arrangements produced byte-identical GLBs
through native and browser builds. Painted grass uses a TypeScript tuft planner.

The Test Scene was published at very-low, low, medium and high quality. The
Klali map loader opened all four deliveries and read the same 20,924-byte
canonical collision mesh from each. A staged copy of LevelSpec's Procedural
Graphic Pop scene uses the Framed Window prefab and its authored interior.
Native validation found all three requested walking routes reachable and
reported one coincident collision triangle at the transom.

Both Industrial Courtyard styles place four plugs and four sockets as ordinary
prefabs. Publishing a level with game objects writes its world and collision
alongside each playable tier. A placed model inherits its source geometry's
fixed lighting and its theme's finish parameters. An explicit component
setting overrides those defaults. A graphics profile assigned to the placement
also applies to its component meshes unless a child has its own assignment.

Klali loaded all eight courtyard deliveries and found the same canonical
collision payload in each. For each style, direct-mesh and prefab placements
produced identical draw and triangle counts across all four tiers. The Very
Low visual packages exceeded their project targets in both builds.

| Courtyard style | Direct mesh (bytes) | Prefab (bytes) | Project target (bytes) |
| --- | ---: | ---: | ---: |
| Photographic | 2,049,482 | 2,051,774 | 1,800,000 |
| Painterly | 2,276,233 | 2,278,525 | 2,000,000 |

The LevelSpec harness pins its compiler source. Updating that pin and releasing
the distribution require review. Projects that use the retired catalogs must
convert their placements and rebuild their delivered assets before switching.

The build resource reader requires `studiospec-geometry` version 1. Old ItemSpec
and BuildingSpec catalog keys have been removed. Build-only native construction
kernels in the private `construction` module handle contextual AML operations,
including site fitting, architectural openings and themed interior finishing.
The seven detailed exterior generators live in `plugins/buildings`.
