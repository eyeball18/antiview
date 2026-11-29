# Downloads the latest Antiview from GitHub and copies it over this folder.
# Your settings live in the browser, not here, so nothing of yours is lost.
$ErrorActionPreference = 'Stop'
$repo = 'iooioioioi/antiview'
$here = $PSScriptRoot
$tmp  = Join-Path $env:TEMP ('antiview-update-' + [guid]::NewGuid())

try {
  New-Item -ItemType Directory $tmp | Out-Null
  $zip = Join-Path $tmp 'main.zip'
  Write-Host "Downloading latest from github.com/$repo ..."
  Invoke-WebRequest "https://github.com/$repo/archive/refs/heads/main.zip" -OutFile $zip -UseBasicParsing
  Expand-Archive $zip -DestinationPath $tmp
  $src = Get-ChildItem $tmp -Directory | Select-Object -First 1

  $old = (Get-Content (Join-Path $here 'manifest.json') -Raw | ConvertFrom-Json).version
  $new = (Get-Content (Join-Path $src.FullName 'manifest.json') -Raw | ConvertFrom-Json).version

  Copy-Item (Join-Path $src.FullName '*') $here -Recurse -Force
  Write-Host ""
  Write-Host "Updated: $old -> $new" -ForegroundColor Green
  Write-Host "Now open the Antiview popup and press Reload (or reload it on edge://extensions)."
} catch {
  Write-Host "Update failed: $_" -ForegroundColor Red
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
