param([switch]$ShowCompanion)
$ErrorActionPreference = "Stop"
$project = Split-Path -Parent $PSScriptRoot
$url = "http://127.0.0.1:3000"

function Test-SimoAI {
  try {
    $health = Invoke-RestMethod "$url/api/health" -TimeoutSec 2
    return $health.ok -eq $true -and $health.app -eq "SimoAI"
  } catch {
    return $false
  }
}

if (-not (Test-SimoAI)) {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { $node = Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe" }
  if (-not (Test-Path -LiteralPath $node)) {
    $node = Join-Path $env:USERPROFILE ".cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
  }
  if (-not (Test-Path -LiteralPath $node)) {
    throw "Node.js was not found."
  }
  $env:PORT = "3000"
  $runtimeLogs = Join-Path $project "outputs"
  New-Item -ItemType Directory -Path $runtimeLogs -Force | Out-Null
  Start-Process -FilePath $node -ArgumentList "src/server.js" -WorkingDirectory $project -WindowStyle Hidden -RedirectStandardOutput (Join-Path $runtimeLogs "simoai-runtime.log") -RedirectStandardError (Join-Path $runtimeLogs "simoai-runtime.err.log")
  for ($attempt = 0; $attempt -lt 120; $attempt++) {
    Start-Sleep -Milliseconds 500
    if (Test-SimoAI) { break }
  }
}

if (-not (Test-SimoAI)) {
  exit 1
}

if ($ShowCompanion) {
  try {
    Invoke-RestMethod "$url/api/companion/open" -Method Post -ContentType "application/json" -Body "{}" -TimeoutSec 10 | Out-Null
  } catch {
    Write-Warning "SimoAI started. Use the Companion button to open its desktop widget."
  }
}

try {
  Invoke-RestMethod "$url/api/runtime/start" -Method Post -TimeoutSec 10 | Out-Null
} catch {
  Write-Warning "SimoAI is open, but its model services are still starting."
}
