[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$runId = [Guid]::NewGuid().ToString('N')
$workDir = Join-Path ([IO.Path]::GetTempPath()) "kips-local-backup-restore-$runId"
$backupPath = Join-Path $workDir 'kips-local.dump'
$sourceDumpPath = "/tmp/kips-local-backup-$runId.dump"
$sourceSnapshotDir = "/tmp/kips-local-snapshot-$runId"
$targetSnapshotDir = "/tmp/kips-local-snapshot-$runId"
$targetDumpPath = "/tmp/kips-local-backup-$runId.dump"
$targetName = "kips-local-restore-$runId"
$sourceId = $null
$targetId = $null
$workDirOwned = $false
$locationPushed = $false

function Invoke-Docker {
  param([Parameter(Mandatory)][string[]]$Arguments)

  $output = & docker @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "docker $($Arguments -join ' ') failed with exit code $LASTEXITCODE"
  }
  return $output
}

function Invoke-DockerText {
  param([Parameter(Mandatory)][string[]]$Arguments)

  return ((Invoke-Docker -Arguments $Arguments) -join [Environment]::NewLine).Trim()
}

function Assert-SameBytes {
  param(
    [Parameter(Mandatory)][string]$Left,
    [Parameter(Mandatory)][string]$Right,
    [Parameter(Mandatory)][string]$Label
  )

  $leftBytes = [IO.File]::ReadAllBytes($Left)
  $rightBytes = [IO.File]::ReadAllBytes($Right)
  if ($leftBytes.Length -ne $rightBytes.Length) {
    throw "$Label differs after restore"
  }
  for ($i = 0; $i -lt $leftBytes.Length; $i++) {
    if ($leftBytes[$i] -ne $rightBytes[$i]) {
      throw "$Label differs after restore"
    }
  }
  Write-Host "Matched $Label ($($leftBytes.Length) bytes)."
}

function Remove-OwnedRestoreContainer {
  if (-not $targetId -or $targetId -notmatch '^[0-9a-f]{12,64}$') {
    return
  }
  try {
    $owner = (& docker inspect --format '{{index .Config.Labels "kips.local.backup-restore"}}' $targetId 2>$null) -join ''
    if ($LASTEXITCODE -eq 0 -and $owner.Trim() -eq $runId) {
      & docker rm -f $targetId 2>$null | Out-Null
      if ($LASTEXITCODE -ne 0) {
        Write-Warning "The run-owned restore container could not be removed: $targetId"
      }
    } else {
      Write-Warning "The restore container was not removed because ownership could not be verified: $targetId"
    }
  } catch {
    Write-Warning "The restore container cleanup check failed; no broad cleanup was attempted: $targetId"
  }
}

try {
  Push-Location $repoRoot
  $locationPushed = $true

  if (Test-Path -LiteralPath $workDir) {
    throw "Refusing to reuse an existing rehearsal directory: $workDir"
  }
  New-Item -ItemType Directory -Path $workDir -ErrorAction Stop | Out-Null
  $workDirOwned = $true

  $sourceId = (Invoke-DockerText @('compose', 'ps', '-q', 'db'))
  if (-not $sourceId -or $sourceId -notmatch '^[0-9a-f]{12,64}$') {
    throw 'The local Compose db service is not running. Start it with: docker compose up --build -d'
  }
  $sourceService = Invoke-DockerText @('inspect', '--format', '{{index .Config.Labels "com.docker.compose.service"}}', $sourceId)
  if ($sourceService -ne 'db') {
    throw 'Refusing to back up a container that is not this Compose file''s db service'
  }
  $sourceRunning = Invoke-DockerText @('inspect', '--format', '{{.State.Running}}', $sourceId)
  if ($sourceRunning -ne 'true') {
    throw 'The local Compose db service is not running'
  }

  Invoke-Docker @('exec', $sourceId, 'pg_isready', '--username', 'kips_local', '--dbname', 'kips_local') | Out-Null
  Invoke-Docker @('exec', $sourceId, 'pg_dump', '--format=custom', '--no-owner', '--no-acl', '--file', $sourceDumpPath, '--username', 'kips_local', '--dbname', 'kips_local') | Out-Null
  Invoke-Docker @('cp', "${sourceId}:$sourceDumpPath", $backupPath) | Out-Null
  $backup = Get-Item -LiteralPath $backupPath
  if ($backup.Length -le 0) {
    throw 'pg_dump produced an empty backup'
  }
  Write-Host "Created a $($backup.Length)-byte backup from the run-owned Compose db service."

  $existing = & docker container inspect $targetName 2>$null
  if ($LASTEXITCODE -eq 0) {
    throw "Refusing to reuse an existing restore container: $targetName"
  }

  $targetId = ((& docker run --detach --name $targetName --label "kips.local.backup-restore=$runId" --env 'POSTGRES_DB=kips_local' --env 'POSTGRES_USER=kips_local' --env 'POSTGRES_PASSWORD=local-rehearsal-only' 'postgres:16-alpine') -join [Environment]::NewLine).Trim()
  if ($LASTEXITCODE -ne 0 -or $targetId -notmatch '^[0-9a-f]{12,64}$') {
    throw 'Could not create the fresh restore container'
  }
  $targetOwner = Invoke-DockerText @('inspect', '--format', '{{index .Config.Labels "kips.local.backup-restore"}}', $targetId)
  if ($targetOwner -ne $runId) {
    throw 'The fresh restore container was not marked as run-owned'
  }

  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    & docker exec $targetId pg_isready --username kips_local --dbname kips_local *> $null
    if ($LASTEXITCODE -eq 0) {
      $ready = $true
      break
    }
    Start-Sleep -Seconds 1
  }
  if (-not $ready) {
    throw 'The fresh restore database did not become ready'
  }

  Invoke-Docker @('cp', $backupPath, "${targetId}:$targetDumpPath") | Out-Null
  Invoke-Docker @('exec', $targetId, 'pg_restore', '--exit-on-error', '--no-owner', '--no-acl', '--dbname=kips_local', $targetDumpPath) | Out-Null
  Write-Host 'Restored into a new PostgreSQL container with no host port and no volume.'

  $snapshotQueries = [ordered]@{
    'funded-balances' = "COPY (SELECT user_id, credits FROM customer_balance WHERE credits > 0 ORDER BY user_id) TO '$sourceSnapshotDir/funded-balances.csv' WITH (FORMAT csv, HEADER true);"
    'ledger' = "COPY (SELECT id, user_id, reservation_id, amount, kind, created_at AT TIME ZONE 'UTC' AS created_at_utc FROM billing_ledger ORDER BY id) TO '$sourceSnapshotDir/ledger.csv' WITH (FORMAT csv, HEADER true);"
    'paid-orders' = "COPY (SELECT id, user_id, provider, amount_idr, credits, currency, status, ledger_id, created_at AT TIME ZONE 'UTC' AS created_at_utc, quote_id, expires_at AT TIME ZONE 'UTC' AS expires_at_utc, qris_payload FROM payment_order WHERE status = 'paid' ORDER BY id) TO '$sourceSnapshotDir/paid-orders.csv' WITH (FORMAT csv, HEADER true);"
  }

  Invoke-Docker @('exec', $sourceId, 'mkdir', '-p', $sourceSnapshotDir) | Out-Null
  Invoke-Docker @('exec', $targetId, 'mkdir', '-p', $targetSnapshotDir) | Out-Null
  foreach ($entry in $snapshotQueries.GetEnumerator()) {
    $name = $entry.Key
    $query = $entry.Value
    Invoke-Docker @('exec', $sourceId, 'psql', '--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '--username', 'kips_local', '--dbname', 'kips_local', '--command', $query) | Out-Null
    $targetQuery = $query.Replace($sourceSnapshotDir, $targetSnapshotDir)
    Invoke-Docker @('exec', $targetId, 'psql', '--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '--username', 'kips_local', '--dbname', 'kips_local', '--command', $targetQuery) | Out-Null
    $sourceFile = Join-Path $workDir "source-$name.csv"
    $targetFile = Join-Path $workDir "restored-$name.csv"
    Invoke-Docker @('cp', "${sourceId}:$sourceSnapshotDir/$name.csv", $sourceFile) | Out-Null
    Invoke-Docker @('cp', "${targetId}:$targetSnapshotDir/$name.csv", $targetFile) | Out-Null
    Assert-SameBytes -Left $sourceFile -Right $targetFile -Label $name
  }

  Write-Host 'Backup/restore rehearsal passed: funded balances, billing ledger, and paid orders match the source.'
} finally {
  if ($sourceId -and $sourceId -match '^[0-9a-f]{12,64}$') {
    & docker exec $sourceId rm -f $sourceDumpPath *> $null
    & docker exec $sourceId rm -rf $sourceSnapshotDir *> $null
  }
  Remove-OwnedRestoreContainer
  if ($workDirOwned -and (Test-Path -LiteralPath $workDir)) {
    Remove-Item -LiteralPath $workDir -Recurse -Force
  }
  if ($locationPushed) {
    Pop-Location
  }
}
