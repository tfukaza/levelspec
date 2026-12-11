# Procedural Blue Glass meeting rooms

Open either Studio project with a SuperSpec compiler that supports the
`blue-glass` ground-floor interior theme.

- [Compact Studio project](compact/project.studio.json) fits four seats in a
  single meeting room.
- [Expanded Studio project](expanded/project.studio.json) fits six seats
  across two adjoining commons areas. Their AML join generates one room and
  one table.

Both projects use the stock Framed Window storefront and open into a clear
interior meeting partition. The generated table, chairs, and collision use
the fitted footprint. The AML routes sample the storefront and the meeting
entrance. The expanded project also samples the far side of the meeting room.

Use the current native `superspec` executable when publishing from SuperSpec.

```powershell
node tools/lighting/publish.mjs ../levelspec/demos/tokyo-y2k-interiors/procedural-blue-glass/expanded/project.studio.json --out generated/blue-glass-ground --superspec $env:SUPERSPEC --resolution 512 --receivers hybrid --ultra
```
