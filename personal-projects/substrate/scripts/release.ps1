# Release a new version of Substrate:.
#   powershell -ExecutionPolicy Bypass -File scripts/release.ps1 0.2.0
# Bumps the version everywhere, commits only the Substrate files, tags substrate-vX.Y.Z
# and pushes. GitHub Actions then builds the installer and publishes the release;
# installed copies pick it up on their next launch or "Check for updates".
param([Parameter(Mandatory = $true)][string]$Version)
$ErrorActionPreference = "Stop"

$Version = $Version.TrimStart("v")
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 0.2.0" }

$app = Split-Path -Parent $PSScriptRoot
$repo = (git -C $app rev-parse --show-toplevel).Trim()
$tag = "substrate-v$Version"
if (git -C $repo tag --list $tag) { throw "Tag $tag already exists" }

# Pick up commits pushed from elsewhere (other projects share this repo).
git -C $repo pull --rebase --autostash -q origin main
if ($LASTEXITCODE -ne 0) { throw "Could not sync with GitHub; resolve that first" }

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

# Refresh lock files so they carry the new version.
$ErrorActionPreference = "Continue" # native tools write progress to stderr
Push-Location $app; npm install --package-lock-only --silent; Pop-Location
Push-Location "$app\src-tauri"; cargo update --workspace --offline 2>&1 | Out-Null; Pop-Location
if ($LASTEXITCODE -ne 0) { throw "Could not refresh Cargo.lock" }

$paths = @("personal-projects/substrate", ".github/workflows/substrate-release.yml")
git -C $repo add -- $paths
git -C $repo commit -m "Substrate:. v$Version" -- $paths
git -C $repo tag $tag
git -C $repo push -q origin HEAD
if ($LASTEXITCODE -ne 0) { throw "Push failed" }
git -C $repo push -q origin $tag
if ($LASTEXITCODE -ne 0) { throw "Tag push failed" }
Write-Host "Pushed $tag. Build progress: https://github.com/Quisdofeles/Quisdofeles.github.io/actions"
