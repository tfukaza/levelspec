param([ValidateSet('test','build','wasm','wasm-threads','wasm-tests','check','fmt')][string]$Task = 'test')
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot '../compiler/tools/rust.ps1') $Task
if ($LASTEXITCODE -ne 0) { throw "LevelSpec Rust $Task failed." }
