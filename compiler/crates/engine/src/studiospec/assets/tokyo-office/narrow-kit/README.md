# Tokyo Office Narrow Stepped Midrise kit

StudioSpec lists the reusable prefab for each part under `@standard/tokyo-office/narrow-kit/`.
Each prefab binds its parametric mesh build input on the same 13.40 × 10.60 m plan.
The main entrance faces local negative Y.

| Parts | Installation |
| --- | --- |
| `ground-foundation`, `ground-podium` | Ground datum. The upper walls seat at Z = 3.75 m. |
| `ground-approach`, `ground-canopy`, `ground-front-glazing` | Ground datum. The stair and lobby floor meet at Z = 0.49 m. The canopy and glazing declare their mounting datums. |
| `ground-return-glazing`, `ground-lobby`, `ground-entry-services`, `ground-service-doors` | Ground datum. The east return and both service doors are closed. |
| `upper-course`, `upper-spandrel-course` | First course at Z = 3.75 m. Repeat on a 3.20 m pitch. Omit the spandrel item for the last course. |
| `upper-header` | Z = 3.75 m plus the combined window-course height. |
| `roof-deck`, `roof-overrun`, `roof-services` | From the header datum plus 1.66 m. |
| `roof-equipment` | At X = 1.73 m, Y = 0.46 m and 0.22 m above the roof datum. Dark Ribbon's paired roof vents fit the same seat. |

The TypeScript construction plugin places the metric model parts and carries repeated
storeys as placement transforms. Window ribs and roof louver blades have
distance variants. Canonical collision tracks the finished stairs, closed
stock portal and selected roof equipment independently of visual distance.
The [variant fixture](../../../fixtures/narrow/variants.aml)
includes stock and tall versions and a manually authored Y2K lobby under the
shared upper envelope.
