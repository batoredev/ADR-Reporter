# Sets up everything for the cloud test that a script can do, in two parts, on the laptop, in PowerShell:
#   powershell -ExecutionPolicy Bypass -File deploy\kaggle\setup-cloud.ps1
# 1. The front door: a free Cloudflare Worker (workers.dev) with one address that never changes. Done once.
# 2. Supabase: the settings and the current API, pointed at the front door. Only after the backup has said BACKUP
#    CHECKED. It can be run again at any time; it changes nothing that is already right. The database needs no change
#    for this version (009 is already in place); -WithSql opens the SQL editor with 009 for a project that lacks it.
# It asks for the access key once and never shows, prints or saves it. Sign-ins open in the browser.
param([switch]$SkipFrontDoor, [switch]$SkipSupabase, [switch]$WithSql, [switch]$Rebuild)
$ErrorActionPreference = "Stop"
$root = Resolve-Path "$PSScriptRoot\..\.."
Set-Location $root
$ref = "keoojymdmpnrwlmngaro"
$wrangler = "wrangler@4.177.0"
$supabase = "supabase@2.106.0"
$branch = (git rev-parse --abbrev-ref HEAD).Trim()

function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Check($ok, $text) { if (-not $ok) { Write-Host "STOPPED: $text" -ForegroundColor Red; exit 1 } }

Write-Host "Use the key that is already in Supabase as OLLAMA_API_KEY and in Kaggle as MODEL_SERVER_TOKEN."
$secure = Read-Host "Paste that access key and press Enter (type new only if you have none yet)" -AsSecureString
$key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
if ($key -eq "new") {
  $b = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  $key = -join ($b | ForEach-Object { $_.ToString("x2") })
  $key | Set-Clipboard
  Read-Host ("A new access key is on the clipboard (not shown). Save it in your password manager and add it in Kaggle " +
    "(Add-ons > Secrets) as MODEL_SERVER_TOKEN, then press Enter")
}
Check ($key.Length -ge 32 -and $key -notmatch "\s") "the key must be 32 characters or more, without spaces."

$frontDoorFile = Join-Path $root "deploy\kaggle\front-door\.address"
if (-not $SkipFrontDoor) {
  Step "1. The front door (Cloudflare Worker)"
  Push-Location "deploy\kaggle\front-door"
  try {
    npx --yes $wrangler whoami *> $null
    if ($LASTEXITCODE -ne 0) { npx --yes $wrangler login; Check ($LASTEXITCODE -eq 0) "Cloudflare sign-in did not finish." }
    if (-not (Select-String -Path wrangler.toml -Pattern "kv_namespaces" -Quiet)) {
      npx --yes $wrangler kv namespace create READER --binding READER --update-config
      Check ($LASTEXITCODE -eq 0) "the front door's store could not be made."
    }
    $out = npx --yes $wrangler deploy 2>&1 | Out-String
    Write-Host $out
    $m = [regex]::Match($out, "https://adr-reader\.[a-z0-9-]+\.workers\.dev")
    Check $m.Success "the front door was not put online (see the lines above)."
    $key | npx --yes $wrangler secret put MODEL_SERVER_TOKEN
    Check ($LASTEXITCODE -eq 0) "the key could not be given to the front door."
    Set-Content -Path ".address" -Value $m.Value -NoNewline
  } finally { Pop-Location }
}
Check (Test-Path $frontDoorFile) "run the script once without -SkipFrontDoor first."
$front = (Get-Content $frontDoorFile -Raw).Trim()
Write-Host "Front door: $front"

$cell = @"
BRANCH = "$branch"
!curl -fsSL "https://raw.githubusercontent.com/batoredev/adr-reporter/{BRANCH}/deploy/kaggle/adr_kaggle_reader.py" -o /tmp/adr_kaggle_reader.py
!ADR_BRANCH="{BRANCH}" ADR_FRONT_DOOR="$front" python -u /tmp/adr_kaggle_reader.py
"@

if (-not $SkipSupabase) {
  Step "2. Supabase"
  $done = Read-Host "Did the Supabase backup end with BACKUP CHECKED? Type yes to go on"
  Check ($done -eq "yes") "run the backup first (docs/CLOUD_TESTING.md, part B). Nothing in Supabase was changed. For the Kaggle cell alone, run this script with -SkipSupabase."
  npx --yes $supabase projects list *> $null
  if ($LASTEXITCODE -ne 0) { npx --yes $supabase login; Check ($LASTEXITCODE -eq 0) "Supabase sign-in did not finish." }

  if ($WithSql) {
    Get-Content "supabase\migrations\009_learning_examples.sql" -Raw | Set-Clipboard
    Start-Process "https://supabase.com/dashboard/project/$ref/sql/new"
    Read-Host "The new table's SQL is on the clipboard. Paste it in the SQL editor that just opened, press Run, then press Enter here (it skips itself if it ran before)"
  }

  npx --yes $supabase secrets set --project-ref $ref `
    "DEMO_MODE=true" "AI_PROVIDER=ollama" "LEARN_FROM_REPORTS=off" `
    "OLLAMA_BASE_URL=$front" "PACK_DETECTOR_URL=$front/detector" "PDF_INSPECTOR_URL=$front/inspect" `
    "OLLAMA_API_KEY=$key" "PDF_INSPECTOR_TOKEN=$key" `
    "OLLAMA_MODEL=qwen3-vl:2b-instruct" "OLLAMA_AGREEMENT_LOW=0.7" "OLLAMA_TEXT_MODEL=adr-structurer:v2" `
    "OLLAMA_CHAT_MODEL=qwen3:4b" "OLLAMA_NUM_CTX=8192" "OLLAMA_TIMEOUT_MS=130000" "AI_READS_ACROSS_SERVERS=2"
  Check ($LASTEXITCODE -eq 0) "the settings were not saved."

  # The branch keeps the API built from its own source, so no packages are needed here; -Rebuild builds it anew.
  if ($Rebuild) { npm run build:api; Check ($LASTEXITCODE -eq 0) "the API could not be built." }
  npx --yes $supabase functions deploy api --project-ref $ref --no-verify-jwt --use-api
  Check ($LASTEXITCODE -eq 0) "the settings are saved but the API was not put online. Run the script again with -SkipFrontDoor."
}
$key = $null
$cell | Set-Clipboard
Write-Host "`nThe Kaggle cell is on the clipboard. Paste it as the notebook's only cell:`n$cell" -ForegroundColor Green

Step "3. Check (start the Kaggle notebook first; it takes a while to say READY)"
try {
  $r = Invoke-RestMethod "https://$ref.supabase.co/functions/v1/api/health/reader"
  Write-Host "reader: $($r.reader), helper: $($r.helper)" -ForegroundColor Green
} catch {
  Write-Host "Not ready yet: $($_.ErrorDetails.Message). Normal while the notebook is not running; see docs/CLOUD_TESTING.md, part C, step 4." -ForegroundColor Yellow
}
