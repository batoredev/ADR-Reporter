# Sets up everything for the cloud test that a script can do, in two parts, on the laptop, in PowerShell:
#   powershell -ExecutionPolicy Bypass -File deploy\kaggle\setup-cloud.ps1
# 1. The front door: a free Cloudflare Worker (workers.dev) with one address that never changes. Done once.
# 2. Supabase: the settings and the current API, pointed at the front door. Only after the backup has said BACKUP
#    CHECKED. The database needs no change for this version (009 is already in place); -WithSql opens the SQL editor
#    with 009 for a project that lacks it.
# It asks for the access key once and never shows, prints or saves it. Sign-ins open in the browser. It can be run
# again at any time, also after it stopped halfway: every step either finds its work done or does it again.
# Works in Windows PowerShell 5.1 and PowerShell 7: npx, npm and git are run through Invoke-Native, because in 5.1 a
# warning such a program writes to its error output would otherwise stop the whole script.
param([switch]$SkipFrontDoor, [switch]$SkipSupabase, [switch]$WithSql, [switch]$Rebuild)
$ErrorActionPreference = "Stop"
$root = Resolve-Path "$PSScriptRoot/../.."
Set-Location $root
$ref = "keoojymdmpnrwlmngaro"
$wrangler = "wrangler@4.177.0"
$supabase = "supabase@2.106.0"

function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Check($ok, $text) { if (-not $ok) { Write-Host "STOPPED: $text" -ForegroundColor Red; exit 1 } }

# Runs a program (npx, npm, git) and leaves its exit code in $script:NativeExit. Without -Capture or -Quiet it keeps
# the window, so sign-ins and questions work. -Capture also keeps what it printed in $script:NativeOutput and shows
# it; -Quiet keeps it without showing it. Its error output never stops the script: only the exit code counts.
# Call it as a statement of its own, never as "$x = Invoke-Native ...", which would take the window away.
$script:NativeExit = 0
$script:NativeOutput = ""
function Invoke-Native([scriptblock]$Call, [switch]$Capture, [switch]$Quiet) {
  $saved = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  $global:LASTEXITCODE = 0
  try {
    if ($Capture -or $Quiet) {
      $lines = @(& $Call 2>&1 | ForEach-Object { "$_" })
      $script:NativeExit = $LASTEXITCODE
      $script:NativeOutput = $lines -join "`n"
      if (-not $Quiet) { $lines | ForEach-Object { Write-Host $_ } }
    } else {
      & $Call
      $script:NativeExit = $LASTEXITCODE
    }
  } finally { $ErrorActionPreference = $saved }
  if ($null -eq $script:NativeExit) { $script:NativeExit = 0 }
}

Invoke-Native { git rev-parse --abbrev-ref HEAD } -Quiet
$code = $script:NativeExit
Check ($code -eq 0) "this folder is not a Git checkout of the project."
$branch = $script:NativeOutput.Trim()

Write-Host "Use the key that is already in Supabase as OLLAMA_API_KEY and in Kaggle as MODEL_SERVER_TOKEN."
$secure = Read-Host "Paste that access key and press Enter (type new only if you have none yet)" -AsSecureString
$key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)).Trim()
if ($key -eq "new") {
  $b = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  $key = -join ($b | ForEach-Object { $_.ToString("x2") })
  Set-Clipboard -Value $key
  Read-Host ("A new access key is on the clipboard (not shown). Save it in your password manager and add it in Kaggle " +
    "(Add-ons > Secrets) as MODEL_SERVER_TOKEN, then press Enter")
}
Check ($key.Length -ge 32 -and $key -notmatch "\s") "the key must be 32 characters or more, without spaces."

$frontDoorFile = Join-Path $root "deploy/kaggle/front-door/.address"
if (-not $SkipFrontDoor) {
  Step "1. The front door (Cloudflare Worker)"
  Push-Location "deploy/kaggle/front-door"
  try {
    Invoke-Native { npx --yes $wrangler whoami } -Quiet
    $code = $script:NativeExit
    if ($code -ne 0 -or $script:NativeOutput -match "not authenticated|not logged in") {
      Invoke-Native { npx --yes $wrangler login }
      $code = $script:NativeExit
      Check ($code -eq 0) "Cloudflare sign-in did not finish. Run the script again."
    }
    if (-not (Select-String -Path wrangler.toml -Pattern "kv_namespaces" -Quiet)) {
      Invoke-Native { npx --yes $wrangler kv namespace create READER --binding READER --update-config }
      $code = $script:NativeExit
      Check ($code -eq 0) ("the front door's store could not be made. If it says the name exists, the store was made " +
        "in an earlier run: in Cloudflare, Storage & Databases > KV, delete the store named READER, then run the script again.")
    }
    Invoke-Native { npx --yes $wrangler deploy } -Capture
    $code = $script:NativeExit
    if ($code -ne 0) {
      Write-Host "Trying once more in this window, in case Cloudflare has a question (such as a workers.dev name)."
      Invoke-Native { npx --yes $wrangler deploy }
      $code = $script:NativeExit
      $script:NativeOutput = ""
    }
    $m = [regex]::Match($script:NativeOutput, "https://adr-reader\.[a-z0-9-]+\.workers\.dev")
    $address = if ($m.Success) { $m.Value } else { "" }
    if ($code -eq 0 -and -not $address) {
      $address = (Read-Host "Paste the https://adr-reader....workers.dev address shown above").Trim()
    }
    Check ($code -eq 0 -and $address -match "^https://adr-reader\.[a-z0-9-]+\.workers\.dev$") ("the front door was " +
      "not put online (see the lines above). A first Worker may need a workers.dev name: Cloudflare, Workers & Pages.")
    # The front door trims the key, so the line break PowerShell adds when piping does not matter.
    Invoke-Native { $key | npx --yes $wrangler secret put MODEL_SERVER_TOKEN }
    $code = $script:NativeExit
    Check ($code -eq 0) "the key could not be given to the front door. Run the script again."
    [IO.File]::WriteAllText((Join-Path (Get-Location) ".address"), $address)
  } finally { Pop-Location }
}
Check (Test-Path $frontDoorFile) "run the script once without -SkipFrontDoor first."
$front = ([IO.File]::ReadAllText($frontDoorFile)).Trim()
Write-Host "Front door: $front"

$cell = @"
BRANCH = "$branch"
!curl -fsSL "https://raw.githubusercontent.com/batoredev/adr-reporter/{BRANCH}/deploy/kaggle/adr_kaggle_reader.py" -o /tmp/adr_kaggle_reader.py
!ADR_BRANCH="{BRANCH}" ADR_FRONT_DOOR="$front" python -u /tmp/adr_kaggle_reader.py
"@

if (-not $SkipSupabase) {
  Step "2. Supabase"
  $done = Read-Host "Did the Supabase backup end with BACKUP CHECKED? Type yes to go on"
  Check ($done.Trim() -eq "yes") ("run the backup first (docs/CLOUD_TESTING.md, part B). Nothing in Supabase was " +
    "changed. For the Kaggle cell alone, run this script with -SkipSupabase.")
  Invoke-Native { npx --yes $supabase projects list } -Quiet
  $code = $script:NativeExit
  if ($code -ne 0) {
    Invoke-Native { npx --yes $supabase login }
    $code = $script:NativeExit
    Check ($code -eq 0) "Supabase sign-in did not finish. Run the script again."
  }

  if ($WithSql) {
    Set-Clipboard -Value ([IO.File]::ReadAllText((Join-Path $root "supabase/migrations/009_learning_examples.sql")))
    Start-Process "https://supabase.com/dashboard/project/$ref/sql/new"
    Read-Host "The new table's SQL is on the clipboard. Paste it in the SQL editor that just opened, press Run, then press Enter here (it skips itself if it ran before)"
  }

  Invoke-Native {
    npx --yes $supabase secrets set --project-ref $ref `
      "DEMO_MODE=true" "AI_PROVIDER=ollama" "LEARN_FROM_REPORTS=off" `
      "OLLAMA_BASE_URL=$front" "PACK_DETECTOR_URL=$front/detector" "PDF_INSPECTOR_URL=$front/inspect" `
      "OLLAMA_API_KEY=$key" "PDF_INSPECTOR_TOKEN=$key" `
      "OLLAMA_MODEL=qwen3-vl:2b-instruct" "OLLAMA_AGREEMENT_LOW=0.7" "OLLAMA_TEXT_MODEL=adr-structurer:v2" `
      "OLLAMA_CHAT_MODEL=qwen3:4b" "OLLAMA_NUM_CTX=8192" "OLLAMA_TIMEOUT_MS=130000" "AI_READS_ACROSS_SERVERS=2"
  }
  $code = $script:NativeExit
  Check ($code -eq 0) "the settings were not saved. Run the script again."

  # The branch keeps the API built from its own source, so no packages are needed here; -Rebuild builds it anew.
  if ($Rebuild) {
    Invoke-Native { npm run build:api }
    $code = $script:NativeExit
    Check ($code -eq 0) "the API could not be built."
  }
  Invoke-Native { npx --yes $supabase functions deploy api --project-ref $ref --no-verify-jwt --use-api }
  $code = $script:NativeExit
  Check ($code -eq 0) "the settings are saved but the API was not put online. Run the script again with -SkipFrontDoor."
}
$key = $null
Set-Clipboard -Value $cell
Write-Host "`nThe Kaggle cell is on the clipboard. Paste it as the notebook's only cell:`n$cell" -ForegroundColor Green

Step "3. Check (start the Kaggle notebook first; it takes a while to say READY)"
try {
  $r = Invoke-RestMethod "https://$ref.supabase.co/functions/v1/api/health/reader"
  Write-Host "reader: $($r.reader), helper: $($r.helper)" -ForegroundColor Green
} catch {
  $why = if ($_.ErrorDetails.Message) { $_.ErrorDetails.Message } else { $_.Exception.Message }
  Write-Host ("Not ready yet: $why. Normal while the notebook is not running; see " +
    "docs/CLOUD_TESTING.md, part C, step 4.") -ForegroundColor Yellow
}
