param(
  [Parameter(Mandatory = $true)][string]$BackupFile,
  [string]$TargetDb = "modelrelay_restore_verify",
  [string]$ContainerName = "modelrelay-postgres",
  [string]$PostgresUser = "modelrelay"
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path $BackupFile) -or (Get-Item $BackupFile).Length -le 0) {
  throw "Backup file does not exist or is empty: $BackupFile"
}

Write-Host "Creating clean verification database '$TargetDb'..."
docker exec $ContainerName psql -U $PostgresUser -d postgres -c "DROP DATABASE IF EXISTS `"$TargetDb`";"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
docker exec $ContainerName psql -U $PostgresUser -d postgres -c "CREATE DATABASE `"$TargetDb`";"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Restoring '$BackupFile' into '$TargetDb'..."
cmd /c "docker exec -i $ContainerName pg_restore -U $PostgresUser -d $TargetDb --no-owner --no-privileges < `"$BackupFile`""
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Restore completed into verification database '$TargetDb'."
