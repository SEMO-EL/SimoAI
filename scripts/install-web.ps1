$ErrorActionPreference = "Stop"
$project = Split-Path -Parent $PSScriptRoot
$image = "searxng/searxng:2026.11.23-a7163d091"
$dockerReady = $false
try {
  docker info --format '{{.ID}}' 2>$null | Out-Null
  $dockerReady = $LASTEXITCODE -eq 0
} catch {}
if (-not $dockerReady) {
  docker desktop start
  if ($LASTEXITCODE -ne 0) { throw "Docker Desktop could not start." }
}
docker pull $image
if ($LASTEXITCODE -ne 0) { throw "Could not download SearXNG." }
if (-not (Test-Path -LiteralPath (Join-Path $project "node_modules\jsdom\package.json"))) {
  npm install --prefix (Join-Path $project "runtime\web-node") --ignore-scripts @mozilla/readability@0.6.0 jsdom@27.0.1
  if ($LASTEXITCODE -ne 0) { throw "Could not install webpage reading." }
  Get-ChildItem -LiteralPath (Join-Path $project "runtime\web-node\node_modules") -Directory |
    Where-Object { -not $_.Name.StartsWith(".") } |
    ForEach-Object {
      $destination = Join-Path $project ("node_modules\" + $_.Name)
      if (-not (Test-Path -LiteralPath $destination)) { Copy-Item -LiteralPath $_.FullName -Destination $destination -Recurse }
    }
}
$existing = docker container ls --all --filter "name=^/simoai-searxng$" --format '{{.Names}}'
if ($existing) {
  $owner = docker inspect --format '{{index .Config.Labels "com.simoai.service"}}' simoai-searxng
  if ($owner -ne "search") { throw "The container name simoai-searxng belongs to another application." }
}
if (-not $existing) {
  $cache = Join-Path $project "outputs\search-cache"
  New-Item -ItemType Directory -Path $cache -Force | Out-Null
  $config = Join-Path $project "config\searxng.yml"
  $secret = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
  docker create --name simoai-searxng --label com.simoai.service=search --restart no --cpus 1 --memory 512m --memory-swap 512m --publish 127.0.0.1:8888:8080 --env "SEARXNG_SECRET=$secret" --env FORCE_OWNERSHIP=false --env GRANIAN_WORKERS=1 --mount "type=bind,source=$config,target=/etc/searxng/settings.yml,readonly" --mount "type=bind,source=$cache,target=/var/cache/searxng" --log-opt max-size=2m --log-opt max-file=2 $image
  if ($LASTEXITCODE -ne 0) { throw "Could not create the SimoAI search container." }
}
docker start simoai-searxng
if ($LASTEXITCODE -ne 0) { throw "Could not start SearXNG." }
Write-Output "SimoAI web search is installed on port 8888."
