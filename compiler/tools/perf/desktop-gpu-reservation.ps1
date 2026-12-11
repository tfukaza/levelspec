param(
    [Parameter(Mandatory=$true)][string]$Workspace,
    [Parameter(Mandatory=$true)][string]$Entry,
    [Parameter(Mandatory=$true)][string]$Reservations
)

if (!(Test-Path -LiteralPath $Reservations -PathType Leaf)) { return }
$plan = Get-Content -Raw -LiteralPath $Reservations | ConvertFrom-Json
if ($plan.version -ne 1) { throw 'Unsupported desktop GPU reservation version.' }
$requested = [IO.Path]::GetFullPath($Entry, $Workspace)

foreach ($reservation in $plan.order) {
    if (!$reservation.allowedEntries -or !$reservation.ownerStartTicks -or $reservation.ownerProcessId -le 0) {
        throw 'Invalid desktop GPU reservation entry.'
    }
    $owner = Get-Process -Id $reservation.ownerProcessId -ErrorAction SilentlyContinue
    if (!$owner -or $owner.HasExited) { continue }
    try {
        $started = $owner.StartTime
        if ($null -eq $started) { continue }
        $startTicks = $started.ToUniversalTime().Ticks.ToString()
    }
    catch [InvalidOperationException] { continue }
    if ($startTicks -ne $reservation.ownerStartTicks) { continue }

    $ready = $true
    foreach ($file in $reservation.readyFiles) {
        $path = [IO.Path]::GetFullPath($file, $Workspace)
        if (!(Test-Path -LiteralPath $path -PathType Leaf)) { $ready = $false; break }
    }
    if (!$ready) { continue }

    foreach ($allowed in $reservation.allowedEntries) {
        if ([IO.Path]::GetFullPath($allowed, $Workspace) -eq $requested) { return }
    }
    return ($reservation.allowedEntries -join ', ')
}
