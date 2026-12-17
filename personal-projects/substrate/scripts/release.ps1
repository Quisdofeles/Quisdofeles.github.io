# Release a new version of Substrate:. (built and signed on this PC, about 1-2 minutes)
#   powershell -ExecutionPolicy Bypass -File scripts/release.ps1 0.2.0
#
# 1. Syncs with GitHub and bumps the version everywhere.
# 2. Builds and signs the installer here, with the key in %USERPROFILE%\.tauri\.
# 3. Commits only the Substrate files, tags substrate-vX.Y.Z and pushes.
# 4. Publishes a GitHub Release with the installer, its signature and latest.json.
# Installed copies pick it up on their next launch or "Check for updates".
# (A backup GitHub Actions build can be started by hand: see substrate-release.yml.)
param([Parameter(Mandatory = $true)][string]$Version)
$ErrorActionPreference = "Stop"

$Version = $Version.TrimStart("v")
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 0.2.0" }

$app = Split-Path -Parent $PSScriptRoot
$repo = (git -C $app rev-parse --show-toplevel).Trim()
$slug = "Quisdofeles/Quisdofeles.github.io"
$tag = "substrate-v$Version"
$keyDir = Join-Path $env:USERPROFILE ".tauri"
$buildDir = Join-Path $env:USERPROFILE ".substrate-build"
if (git -C $repo tag --list $tag) { throw "Tag $tag already exists" }
if (-not (Test-Path "$keyDir\substrate-updater.key")) { throw "Signing key not found in $keyDir" }

# A window opened before Rust or the GitHub CLI was installed doesn't know where they are:
# add their usual folders, and stop now (before changing anything) if either is still missing.
# (A missing program doesn't set $LASTEXITCODE, so Assert-Ok below can't catch it.)
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:ProgramFiles\GitHub CLI;$env:PATH"
foreach ($tool in "cargo", "gh") {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool not found: install it or open a new window" }
}

$ErrorActionPreference = "Continue" # native tools write progress to stderr
function Assert-Ok($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed" } }

# Pick up commits pushed from elsewhere (other projects share this repo).
git -C $repo pull --rebase --autostash -q origin main; Assert-Ok "Syncing with GitHub"

$utf8 = New-Object System.Text.UTF8Encoding $false
function Set-Version($file, $pattern, $replacement) {
  $text = [IO.File]::ReadAllText($file)
  $regex = [regex]$pattern
  if (-not $regex.IsMatch($text)) { throw "No version found in $file" }
  [IO.File]::WriteAllText($file, $regex.Replace($text, $replacement, 1), $utf8)
}
Set-Version "$app\package.json" '"version":\s*"[^"]*"' "`"version`": `"$Version`""
Set-Version "$app\src-tauri\tauri.conf.json" '"version":\s*"[^"]*"' "`"version`": `"$Version`""
Set-Version "$app\src-tauri\Cargo.toml" '(?m)^version\s*=\s*"[^"]*"' "version = `"$Version`""

Push-Location $app
npm install --package-lock-only --silent; Assert-Ok "Refreshing package-lock.json"
Push-Location src-tauri; cargo update --workspace --offline 2>&1 | Out-Null; Assert-Ok "Refreshing Cargo.lock"; Pop-Location

# Build and sign.
$env:CARGO_TARGET_DIR = $buildDir
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw "$keyDir\substrate-updater.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content -Raw "$keyDir\substrate-updater-password.txt").Trim()
Write-Host "Building v$Version..."
npx tauri build 2>&1 | Out-Null; Assert-Ok "Build (run 'npx tauri build' to see the error)"
Pop-Location

$installerName = "Substrate_${Version}_x64-setup.exe"
$installer = "$buildDir\release\bundle\nsis\$installerName"
if (-not (Test-Path "$installer.sig")) { throw "Build finished but $installerName.sig is missing" }

# latest.json: what installed copies read to find and verify the update.
$entry = [ordered]@{
  signature = (Get-Content -Raw "$installer.sig").Trim()
  url       = "https://github.com/$slug/releases/download/$tag/$installerName"
}
$latest = [ordered]@{
  version   = $Version
  notes     = "Substrate:. v$Version"
  pub_date  = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  platforms = [ordered]@{ "windows-x86_64" = $entry; "windows-x86_64-nsis" = $entry }
}
$latestPath = "$buildDir\release\bundle\latest.json"
[IO.File]::WriteAllText($latestPath, ($latest | ConvertTo-Json -Depth 5), $utf8)

# Commit, tag, push.
$paths = @("personal-projects/substrate", ".github/workflows/substrate-release.yml")
git -C $repo add -- $paths
git -C $repo commit -q -m "Substrate:. v$Version" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $paths; Assert-Ok "Commit"
git -C $repo tag $tag
git -C $repo push -q origin HEAD; Assert-Ok "Push"
git -C $repo push -q origin $tag; Assert-Ok "Tag push"

# Publish.
gh release create $tag $installer "$installer.sig" $latestPath --repo $slug --latest `
  --title "Substrate:. v$Version" `
  --notes "Substrate:. v$Version. Installed copies update themselves automatically. For a first install, download $installerName below."
Assert-Ok "Publishing the release"
Write-Host "Released https://github.com/$slug/releases/tag/$tag"
