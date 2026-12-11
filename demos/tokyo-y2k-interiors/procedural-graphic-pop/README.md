# Procedural Graphic Pop ground floor

Open [the Studio project](project.studio.json) with a SuperSpec build that
supports procedural interiors. The AML defines an entry lobby, a commons,
and a display area that joins the commons. The Tokyo Framed Window BuildingSpec
fits the storefront, partitions, built-in display run, room lighting, and seating.
The concealed linear cove washer follows the same fitted ceiling profile and
keeps its baked light output consistent per metre of the run.

From the SuperSpec checkout, publish a fresh build with the current native
compiler. Set `SUPERSPEC` to the path of that executable in PowerShell.

```powershell
node tools/lighting/publish.mjs ../levelspec/demos/tokyo-y2k-interiors/procedural-graphic-pop/project.studio.json --out generated/graphic-pop-ground --superspec $env:SUPERSPEC --resolution 512 --receivers hybrid --ultra
```

The AML routes check the street approach, the lobby-to-commons doorway and the
walk to the display area. To examine the closed visual and collision poses,
set each door's `open` attribute to `false` in a review copy. The open-pose
routes should then report the two door crossings as blocked.
