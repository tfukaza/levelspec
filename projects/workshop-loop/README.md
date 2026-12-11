# Workshop Loop

Workshop Loop is an original industrial circulation study drawn from a blank
project in SuperSpec's 3D Level Builder. A full-turn spiral rises to a deck
at Z = 3 m. A 7 m steel bridge crosses over the ground spawn and leads to the
far deck. The curved ramp returns to ground.

Open [scene.aml](scene.aml) with **Project files** in Level Builder. The six
authored route checks cover the connected loop and ground approaches. The
first-person check starts at the south foot of the spiral, follows the stairs
and bridge, reaches the ramp's ground landing, then traverses the loop in
reverse. It also starts at the separate spawn underneath the bridge.
In the current Standard editor, the blank-canvas blockout replay downloaded
the original AML bytes, reopened the file, and passed all six sampled routes.
The native exporter also published a game directly from that browser download.
Walk reached the same nine checkpoints as the furnished bundle, including both
spiral and ramp landings and the two elevations at the bridge spawn.
The published game's collision matches the compiler output from the same
saved source. Walk traversed the spiral, bridge, and ramp in both directions
using that collision. The bridge supports a walk at Z = 3 m directly above
the supported ground spawn.

The roofed tool room west of the spiral uses ordinary wall, opening, roof and
prop controls. The doorway has a 1.44 m clear approach, and first-person Walk
entered and exited the room. The north loading plaza uses an Industrial program.
Changing its saved furnishings from Dense to Clear and back preserves the
footprint and restores the original generated placements. The occupied room and
furnished plaza preserve the original spawn, markers and circulation checks.

From this repository, use the SuperSpec CLI to verify the project and publish
a portable game bundle into `generated/`.

```text
npm run levelspec -- validate projects/workshop-loop/scene.aml --json
npm run levelspec -- game-export projects/workshop-loop/scene.aml --out generated/workshop-loop-game --json
```

[Verified portable bundle](../../generated/workshop-loop-corrected-game/game.json) · [Traversal receipt](../../../superspec/generated/verification/level-builder-workshop-corrected/delivered-traversal.json)

[Blank-project replay bundle](../../generated/workshop-loop-blank-hosted-game/game.json) · [Replay traversal receipt](../../../superspec/generated/verification/workshop-loop-blank-hosted/delivered-traversal.json)

[Published circuit overview](../../../superspec/generated/verification/workshop-loop-blank-hosted/circuit-overview.png) · [Ground spawn](../../../superspec/generated/verification/workshop-loop-blank-hosted/spawn-under-bridge.png) · [Bridge above the spawn](../../../superspec/generated/verification/workshop-loop-blank-hosted/bridge-directly-above-spawn.png)

[Studio project](project.studio.json) · [SuperSpec Level Builder](../../../superspec/README.md#level-builder)
