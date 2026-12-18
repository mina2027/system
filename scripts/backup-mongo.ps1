# نسخة احتياطية لقواعد MongoDB على Windows (PowerShell) باستخدام حاويات Docker Compose.
# الاستخدام من جذر المستودع:
#   powershell -ExecutionPolicy Bypass -File scripts/backup-mongo.ps1
# ملاحظة: نستخدم ملفاً مؤقتاً داخل الحاوية ثم docker compose cp لأن إعادة توجيه
# المخرجات الثنائية في PowerShell 5 قد تُفسد الأرشيف.
param(
  [string]$OutDir = "",
  [int]$KeepDays = 30
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$composeFile = Join-Path $root "infrastructure\docker\docker-compose.yml"
$envFile = Join-Path $root ".env"
if (-not $OutDir) { $OutDir = Join-Path $root "backups\mongo" }
if (-not (Test-Path $envFile)) { throw "ملف البيئة غير موجود: $envFile (انسخ .env.example إلى .env أولاً)" }
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }

$stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$outFile = Join-Path $OutDir "mongo-$stamp.archive.gz"
$inside = "/tmp/mongo-$stamp.archive.gz"

Push-Location $root
try {
  docker compose --env-file $envFile -f $composeFile exec -T mongo mongodump --uri="mongodb://127.0.0.1:27017/?replicaSet=rs0" --archive="$inside" --gzip
  if ($LASTEXITCODE -ne 0) { throw "فشل mongodump" }
  docker compose --env-file $envFile -f $composeFile cp "mongo:$inside" $outFile
  if ($LASTEXITCODE -ne 0) { throw "فشل نسخ الأرشيف من الحاوية" }
  docker compose --env-file $envFile -f $composeFile exec -T mongo rm -f "$inside" | Out-Null
  $size = (Get-Item $outFile).Length
  if ($size -le 0) { Remove-Item $outFile -Force; throw "الأرشيف الناتج فارغ" }
  Write-Host "تم إنشاء النسخة: $outFile ($([math]::Round($size / 1MB, 2)) MB)"
  if ($KeepDays -gt 0) {
    Get-ChildItem $OutDir -Filter "mongo-*.archive.gz" |
      Where-Object { $_.LastWriteTimeUtc -lt (Get-Date).ToUniversalTime().AddDays(-$KeepDays) } |
      Remove-Item -Force
  }
} finally {
  Pop-Location
}
