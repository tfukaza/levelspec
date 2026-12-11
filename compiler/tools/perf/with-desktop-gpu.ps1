# Run a foreground Node benchmark exclusively across checkouts in this Windows desktop session.
param([string]$ScriptPath)
$ErrorActionPreference = 'Stop'
# An advanced parameter binder consumes Node options such as --out as
# abbreviated PowerShell common parameters. Forward the remaining argv verbatim.
$benchmarkArgs = $args
$entry = (Resolve-Path -LiteralPath $ScriptPath).Path
$mutex = [Threading.Mutex]::new($false, 'Local\SuperSpec.DesktopGpuBenchmark')
$acquired = $false
try {
    try { $acquired = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (!$acquired) {
        [Console]::Error.WriteLine('Another desktop GPU benchmark holds the slot. Retry after its owner releases it.')
        exit 75
    }
    $workspace = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
    $reservations = Join-Path $workspace 'generated/desktop-gpu-priority.json'
    $reservedFor = & (Join-Path $PSScriptRoot 'desktop-gpu-reservation.ps1') -Workspace $workspace -Entry $entry -Reservations $reservations
    if ($reservedFor) {
        [Console]::Error.WriteLine("Desktop GPU slot reserved for $reservedFor. Retry after that owner finishes.")
        exit 75
    }
    [Console]::Error.WriteLine("GPU slot acquired at $([DateTime]::UtcNow.ToString('o')) for $entry")
    & node $entry @BenchmarkArgs
    $code = $LASTEXITCODE
} finally {
    if ($acquired) {
        $mutex.ReleaseMutex()
        [Console]::Error.WriteLine("GPU slot released at $([DateTime]::UtcNow.ToString('o'))")
    }
    $mutex.Dispose()
}
exit $code
