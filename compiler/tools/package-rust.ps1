param(
    [string]$Output,
    [switch]$SkipBuild,
    [switch]$NativeOnly
)
$ErrorActionPreference = 'Stop'
$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$originalTargetDir = $env:CARGO_TARGET_DIR
Push-Location $repository
try {
    if (-not $Output) {
        $Output = 'generated/native-release'
    }
    $destination = if ([IO.Path]::IsPathRooted($Output)) { [IO.Path]::GetFullPath($Output) } else { [IO.Path]::GetFullPath((Join-Path $repository $Output)) }
    if (Test-Path -LiteralPath $destination) { throw "Release destination already exists: $destination" }
    $targetDir = if ($originalTargetDir) {
        [IO.Path]::GetFullPath($originalTargetDir)
    } else {
        Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'superspec-target'
    }
    $env:CARGO_TARGET_DIR = $targetDir
    $windowsHost = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
    $commands = @('levelspec-compiler', 'superspec-studio', 'superspec-materials')
    $executableNames = $commands | ForEach-Object { if ($windowsHost) { "$_.exe" } else { $_ } }
    $release = Join-Path $targetDir 'release'
    $nativeStage = Join-Path $repository 'generated/distributions/superspec/bin'
    $nativeViewer = Join-Path $repository 'generated/native-viewer'
    $reviewer = Join-Path $repository 'generated/rust-editor'
    if (-not $SkipBuild) {
        & (Join-Path $PSScriptRoot 'rust.ps1') build
        New-Item -ItemType Directory -Force -Path $nativeStage | Out-Null
        foreach ($name in $executableNames) {
            Copy-Item -LiteralPath (Join-Path $release $name) -Destination (Join-Path $nativeStage $name) -Force
        }
        npm run build:native-viewer
        if ($LASTEXITCODE -ne 0) { throw 'Native viewer build failed.' }
        if (-not $NativeOnly) {
            & (Join-Path $PSScriptRoot 'rust.ps1') wasm
            npm run build:viewer
            if ($LASTEXITCODE -ne 0) { throw 'Reference reviewer build failed.' }
        }
    }
    if ($SkipBuild -and -not (Test-Path -LiteralPath $nativeStage -PathType Container)) {
        $nativeStage = $release
    }
    foreach ($name in $executableNames) {
        if (-not (Test-Path -LiteralPath (Join-Path $nativeStage $name) -PathType Leaf)) { throw "Stage the release executable $name first. Rebuild without -SkipBuild." }
    }
    foreach ($page in @('index.html', 'preview.html', 'material.html', 'geometry.html', 'native.html')) {
        if (-not (Test-Path -LiteralPath (Join-Path $nativeViewer $page) -PathType Leaf)) { throw "Build the native viewer and $page assets first." }
    }
    if (-not $NativeOnly -and -not (Test-Path -LiteralPath (Join-Path $reviewer 'index.html') -PathType Leaf)) {
        throw 'Build the reference reviewer first, or pass -NativeOnly to package native Studio alone.'
    }
    $viewers = @($nativeViewer)
    if (-not $NativeOnly) { $viewers += $reviewer }
    $courtyardIndex = Get-Content -LiteralPath (Join-Path $repository 'demos/industrial-courtyard/projects.json') -Raw | ConvertFrom-Json
    $courtyard = foreach ($project in $courtyardIndex) {
        $folder = "projects/$($project.id)"
        $entry = "$folder/project.studio.json"
        $record = Get-Content -LiteralPath (Join-Path $nativeViewer "demos/industrial-courtyard/$entry") -Raw -ErrorAction Stop | ConvertFrom-Json
        $entry
        "$folder/$($record.entry)"
        foreach ($asset in $record.assets.PSObject.Properties.Value) { "$folder/$asset" }
    }
    foreach ($viewer in $viewers) {
        foreach ($file in $courtyard) {
            $sample = Join-Path $viewer "demos/industrial-courtyard/$file"
            if (-not (Test-Path -LiteralPath $sample -PathType Leaf)) {
                throw "The release is missing $sample. Rebuild the viewer to bundle the Industrial Courtyard demo."
            }
        }
    }
    if (-not $NativeOnly) {
        foreach ($file in $courtyard) {
            $relative = "demos/industrial-courtyard/$file"
            $nativeHash = (Get-FileHash -LiteralPath (Join-Path $nativeViewer $relative)).Hash
            $reviewerHash = (Get-FileHash -LiteralPath (Join-Path $reviewer $relative)).Hash
            if ($nativeHash -ne $reviewerHash) {
                throw "The native and browser viewers bundle different versions of $file. Build both from the same demo stage."
            }
        }
    }
    $studio = Join-Path $nativeStage $executableNames[1]
    $inventory = & $studio catalog | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $inventory.success -or -not $inventory.library.Count) {
        throw 'The native Studio catalog must provide the shipped library inventory.'
    }
    $sourceDirectory = Join-Path $repository 'crates/engine/src'
    foreach ($asset in $inventory.library) {
        if (-not (Test-Path -LiteralPath (Join-Path $sourceDirectory $asset.source) -PathType Leaf)) {
            throw "Catalog asset $($asset.key) is missing from $($asset.source)."
        }
    }
    New-Item -ItemType Directory -Path $destination | Out-Null
    node (Join-Path $PSScriptRoot 'pack-object-runner.mjs') (Join-Path $destination 'object-build')
    if ($LASTEXITCODE -ne 0) { throw 'Could not package the procedural object build host.' }
    foreach ($name in $executableNames) {
        Copy-Item -LiteralPath (Join-Path $nativeStage $name) -Destination (Join-Path $destination $name)
    }
    Copy-Item -LiteralPath $nativeViewer -Destination (Join-Path $destination 'native-viewer') -Recurse
    if (-not $NativeOnly) { Copy-Item -LiteralPath $reviewer -Destination (Join-Path $destination 'reviewer') -Recurse }
    $libraries = Join-Path $destination 'libraries'
    foreach ($asset in $inventory.library) {
        $relative = $asset.key.Substring(1)
        $file = Join-Path $libraries $relative
        New-Item -ItemType Directory -Path (Split-Path -Parent $file) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $sourceDirectory $asset.source) -Destination $file
    }
    Copy-Item -LiteralPath (Join-Path $repository '../LICENSE') -Destination (Join-Path $destination 'LICENSE')
    @'
SuperSpec native preview and compiler

Run ./levelspec-compiler --help (levelspec-compiler.exe on Windows).
Run ./superspec-studio serve and open the printed address for native authoring.
With the optional reviewer package, ./levelspec-compiler preview my-project/level.aml opens the reference preview.
Run ./superspec-studio --help for material, item and saved-world source checks and exports.
Run ./levelspec-compiler bake scene.aml --out baked to bake a scene's lighting.
The preview server also serves /material.html and /geometry.html for browser authoring.
The packaged reviewer and libraries directories belong beside the executable. The libraries directory
contains the standard and theme assets indexed by the compiler.
The native host compiles scenes in Rust. The bundled object-build host runs registered procedural generators. StudioSpec runs gameplay in the browser.
Quake tools are optional external programs for the corresponding export commands.
'@ | Set-Content -LiteralPath (Join-Path $destination 'README.txt') -Encoding utf8
    Write-Output $destination
} finally {
    $env:CARGO_TARGET_DIR = $originalTargetDir
    Pop-Location
}
