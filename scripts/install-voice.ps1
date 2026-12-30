$ErrorActionPreference = "Stop"
$project = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path -LiteralPath (Join-Path $project "node_modules\ws\package.json"))) {
  npm install --prefix (Join-Path $project "runtime\voice-node") --ignore-scripts ws@8.19.0
  if ($LASTEXITCODE -ne 0) { throw "Could not install the voice streaming library." }
  Copy-Item -LiteralPath (Join-Path $project "runtime\voice-node\node_modules\ws") -Destination (Join-Path $project "node_modules\ws") -Recurse
}
$voicePython = Join-Path $project "runtime\voice\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $voicePython)) {
  python -m venv (Join-Path $project "runtime\voice")
  if ($LASTEXITCODE -ne 0) { throw "Could not create the voice environment." }
}
& $voicePython -m pip install "torch==2.9.1" "torchaudio==2.9.1" --index-url https://download.pytorch.org/whl/cu130
if ($LASTEXITCODE -ne 0) { throw "Could not install the CUDA speech runtime." }
& $voicePython -m pip uninstall -y moshi
if ($LASTEXITCODE -ne 0) { throw "Could not remove the retired Kyutai runtime." }
$transformersWheel = Join-Path $project "runtime\voice-install\transformers-5.28.0.dev0-py3-none-any.whl"
$transformersSource = "transformers @ https://github.com/huggingface/transformers/archive/refs/heads/main.zip#sha256=cc610cc4f882b1056311c156c6555043b5cc0ca94c6272ba18f13baf1342a91e"
if (Test-Path -LiteralPath $transformersWheel) { $transformersSource = $transformersWheel }
& $voicePython -m pip install $transformersSource "accelerate==1.16.0" "soundfile==0.14.0" "kokoro-onnx==0.6.1" "aiohttp>=3.11,<3.12" "sounddevice>=0.5,<0.6"
if ($LASTEXITCODE -ne 0) { throw "Could not install the speech libraries." }
$env:HF_HOME = Join-Path $project "runtime\voice-models"
$env:HF_HUB_DISABLE_IMPLICIT_TOKEN = "1"
$env:HF_HUB_DISABLE_TELEMETRY = "1"
node (Join-Path $PSScriptRoot "download-voice.mjs")
if ($LASTEXITCODE -ne 0) { throw "Could not download the voice models." }
Write-Output "SimoAI voice is installed."
