# Garage parking study

This SuperSpec scene recreates the centered-parking option from the [Muse garage diagram](https://muse.ai/s/garage-3d-diagram-uv6xdxmqxgxvklu/C16EFVKnaop4UqPHatEo0xFSmbcIeFN3UfpEml-lcQ8). The cutaway exposes the workbench, laundry, and left storage wall. The amber overlay shows the approximate driver-door sweep reaching the cabinet run. The sage overlays mark the two floor lanes beside the car.

| Dimension | Reference |
| --- | ---: |
| Garage interior | 207.5″ × 229″ |
| Car body, mirrors folded | 72.8″ × 184.8″ |
| Left wall to car body | 67.35″ |
| Left cabinet front to car body | 49.35″ |
| Workbench front to car body | 47.35″ |
| Workbench footprint and height | 52″ × 20″ × 37.1″ |
| Overhead rack footprint | 8 ft × 4 ft |

The ceiling is provisionally set at 2.75 m and the rack underside at about 2.23 m. The diagram gives no measured height to the lowest beam. The door sweep is illustrative. Saved views include `cutaway`, `top-down`, `driveway`, and close-ups of the Tesla, storage boxes, and washer.

## Open in SuperSpec

From the SuperSpec checkout, stage the editable World Studio project and open it.

```powershell
node ../levelspec/projects/garage-diagram/stage-studio.mjs
superspec-studio serve --ui generated/native-viewer --project ../levelspec/generated/garage-diagram/studio/project.studio.json
```

Edit the room, model placements, and clearance overlays in [scene.aml](scene.aml). The ItemSpec and MaterialSpec files beside it own the furnished zones, and [garage.lighting.ts](garage.lighting.ts) places the light sources. Run the staging command after editing the sources, then republish lighting from the SuperSpec checkout.

```powershell
node tools/lighting/publish.mjs ../levelspec/generated/garage-diagram/studio/project.studio.json --resolution 512
```

## Detailed models

The sibling 3D Modeling Harness keeps the editable Blender projects, sources, and review evidence under [garage-diagram](../../../3d-modeling-harness/projects/garage-diagram/). This folder keeps the runtime GLBs beside the ItemSpecs used by AML.

| Asset | Garage fit | Harness project |
| --- | --- | --- |
| Tesla Model 3 | Red 2021–23 pre-refresh sedan. The folded mirrors tuck inside the diagram's measured 72.8″ body width. | [Current Blender model and export](../../../3d-modeling-harness/projects/garage-diagram/tesla/likeness-r02/production/README.md) · [Independent review](../../../3d-modeling-harness/projects/garage-diagram/tesla/review/likeness-r02/coordinator/COORDINATION.md) |
| Greenmade 27 gal tote | One closed tote repeated four times, with the upper totes seated 12 mm into the lower lids' raised stops. | [Storage box](../../../3d-modeling-harness/projects/garage-diagram/storage-box/) |
| Front-load washer | White enamel case, detailed controls, and a recessed drum. The diagram leaves the make and model unspecified. | [Washer](../../../3d-modeling-harness/projects/garage-diagram/washer/) |

