# Interior Layout Lab

Compare 2D layout rules for Sculpted White reception, Graphic Pop lounge, Blue Glass meeting rooms, and Media Display Lounge. Open the generated HTML directly in a browser for an offline study, or run the source with Vite.

```powershell
node tools/interior-layout-generator/build.mjs
Start-Process generated/interior-layout-generator/index.html
npm exec -- vite tools/interior-layout-generator --host 127.0.0.1
```

Choose a preset or paste AML. Turn on **Source seams** to inspect shared edges and add or remove a study partition. Use **Clearances** to see sampled door approaches, connecting aisles, and the reception table orbit. Select a room and switch between its rounded cove and LED bars in **Ceiling plan**. Export the visible sheet as SVG or download the site geometry, furnishings, and fit results as metre-based JSON.

Compare **Reception and windowed lounge**, **Corner lounge with glazing**, and **Three-sided glazed gallery** to see how different opening positions affect the shelf.

## Study inputs

```xml
<architecture version="1">
  <floor id="east" indoors="true" theme="sculpted-white" points="0 0; 6 0; 6 8; 0 8"/>
  <floor id="west" indoors="true" theme="sculpted-white" points="6 0; 12 0; 12 8; 6 8"/>
  <door id="entry" at="2 0" width="1.4"/>
</architecture>
```

These study annotations let adjoining floors share one room when their theme and elevation match. A wall on their common edge blocks the join, even if the wall has a door. A shorter divider can leave the room connected around its end. Exterior areas, corner-only contact, and different themes stay separate. The same floor annotations work on slabs with an orthogonal AML profile.

The study also reads authored `<interior><room footprint="…"/></interior>` groups. Their shared edges use the existing explicit `<join>` convention. Indoor footprint IDs must be unique across one import. Door and window locations need plan coordinates or a straight host and center. Named façade slots appear in the import notes when no plan location is available. Translations and authored elevations are supported, and footprints and wall paths must be orthogonal. The footprint scale keeps doorway and furniture sizes in metres.

## Fit rules

- Reception rounds inward returns, fits couches along straight walls and around corners, and inserts occasional single stools. The center group fits up to four reception tables and pairs of seats, reducing the count when clearances are tight.
- Graphic Pop fits one continuous shelf across the widest blank wall that can take it. The fitter leaves a small scribe at each end. If a full wall is unavailable, it favors a clear portion of a blank wall, then the longest clear span around doors and windows. Chair groups fit after shelving and circulation.
- Blue Glass sizes the length and width of one conference table to the room in 50 mm increments. It tries both axes and adjusts the paired chair rows to the fitted tabletop. Aisles, partitions, and door approaches limit the fit. A desk fits near the glazing only where it leaves the conference and entrance clearances open.
- Media Display fits a continuous perimeter run with a curved banquette, a straight CRT console, and shelves that can turn the next corner into a listening perch. A coffee table sits beside the banquette where it fits. Shorter rooms tighten the corners or shorten the run.
- A rounded cove follows each continuous ceiling perimeter, including around an inner courtyard where it fits. The room can use straight parallel LED bars instead.

Use `blue-glass` or `media-display-lounge` in annotated AML for the new themes. Both default to cove lighting.

The `<floor>` annotations and SVG seam edits are study inputs. The JSON describes 2D fit results and sampled clearances for reviewing the algorithm before the BuildingSpec and 3D port.

```powershell
npm run test:smoke -- interior-layout
npm run test:full -- interior-layout
```
