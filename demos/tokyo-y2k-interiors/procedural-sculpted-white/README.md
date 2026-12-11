# Procedural Sculpted White reception

Open [the Studio project](project.studio.json) with a SuperSpec build that
supports the Sculpted White interior theme. The Framed Window ground-floor
plan generates a storefront lobby, reception counter and curved waiting
area. The waiting wall, banquette, fitted end shelf and rounded ceiling cove
share a corner layout. The cool white plaster uses recessed ceiling joints,
and the polished resin floor sits inside the room reflection volume.

From the SuperSpec checkout, publish the Studio project with the current
native compiler. Set `SUPERSPEC` to that executable in PowerShell.

```powershell
node tools/lighting/publish.mjs ../levelspec/demos/tokyo-y2k-interiors/procedural-sculpted-white/project.studio.json --out generated/sculpted-white-ground --superspec $env:SUPERSPEC --resolution 512 --receivers hybrid --ultra
```

The authored routes sample the storefront approach, the reception threshold
and the waiting-area approach with both doors open.
