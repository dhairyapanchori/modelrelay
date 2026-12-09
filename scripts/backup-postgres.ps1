param(
  [string]$BackupDir = "./backups",
  [string]$ContainerName = "modelrelay-postgres",
  [string]$PostgresUser = "modelrelay",
  [string]$PostgresDb = "modelrelay"
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$outFile = Join-Path $BackupDir "modelrelay_${PostgresDb}_${timestamp}.dump"

Write-Host "Creating PostgreSQL custom-format backup at $outFile..."
cmd /c "docker exec $ContainerName pg_dump -U $PostgresUser -d $PostgresDb -Fc > `"$outFile`""
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$info = Get-Item $outFile
if (-not $info -or $info.Length -le 0) {
  throw "Backup failed: output file is empty"
}
Write-Host "Backup created and verified ($($info.Length) bytes): $outFile"
