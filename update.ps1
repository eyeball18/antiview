# Downloads the latest Antiview from GitHub and copies it over this folder.
# Your settings live in the browser, not here, so nothing of yours is lost.
#
# It also (re)registers the small helper in updater/ that lets the popup's
# Update button do all of this with one click. That part is per-user, needs no
# admin rights, and only ever runs this same script.
#
#   -Json           print one JSON line instead of text (used by the helper)
#   -RegisterOnly   only set up the helper (used by Antiview-Setup.cmd)
param([switch]$Json, [switch]$RegisterOnly)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # also makes the download ~10x faster
$repo = 'eyeball18/antiview'
$here = $PSScriptRoot
$hostName = 'com.antiview.updater'

function Say($text, $color = 'Gray') { if (-not $Json) { Write-Host $text -ForegroundColor $color } }

# Chrome/Edge name an unpacked extension after a hash of its folder path, so the
# helper can be told exactly which extension may call it without asking you.
function Get-UnpackedId($path) {
  $p = (Resolve-Path $path).Path.TrimEnd('\')
  $p = $p.Substring(0, 1).ToUpper() + $p.Substring(1)
  $hash = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::Unicode.GetBytes($p))
  -join ($hash[0..15] | ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })
}

function Register-Helper {
  $id = Get-UnpackedId $here
  $manifest = Join-Path $here 'updater\host.json'
  @{
    name            = $hostName
    description     = 'Antiview one-click updater'
    path            = 'host.cmd'
    type            = 'stdio'
    allowed_origins = @("chrome-extension://$id/")
  } | ConvertTo-Json | Set-Content $manifest -Encoding ascii

  foreach ($browser in 'Google\Chrome', 'Microsoft\Edge') {
    $key = "HKCU:\Software\$browser\NativeMessagingHosts\$hostName"
    New-Item $key -Force | Out-Null
    Set-ItemProperty $key -Name '(default)' -Value $manifest
  }
}

if ($RegisterOnly) { Register-Helper; return }

$result = @{ ok = $false }
$tmp = Join-Path $env:TEMP ('antiview-update-' + [guid]::NewGuid())
try {
  New-Item -ItemType Directory $tmp | Out-Null
  $zip = Join-Path $tmp 'main.zip'
  Say "Downloading latest from github.com/$repo ..."
  # Ask for the newest commit and download that exact snapshot: the branch zip
  # is cached for a while after a push and can hand back the previous version.
  $sha = (Invoke-RestMethod "https://api.github.com/repos/$repo/commits/main" -UseBasicParsing).sha
  Invoke-WebRequest "https://github.com/$repo/archive/$sha.zip" -OutFile $zip -UseBasicParsing
  Expand-Archive $zip -DestinationPath $tmp
  $src = Get-ChildItem $tmp -Directory | Select-Object -First 1

  $old = (Get-Content (Join-Path $here 'manifest.json') -Raw | ConvertFrom-Json).version
  $new = (Get-Content (Join-Path $src.FullName 'manifest.json') -Raw | ConvertFrom-Json).version

  # Never go backwards, whatever the download says.
  if ([version]$new -lt [version]$old) { throw "GitHub has $new, which is older than this copy ($old)" }

  if ([version]$new -gt [version]$old) {
    # manifest.json last: Antiview restarts the moment it sees a newer version
    # there, so every other file has to be in place first.
    Get-ChildItem $src.FullName -Force | Where-Object Name -ne 'manifest.json' |
      ForEach-Object { Copy-Item $_.FullName $here -Recurse -Force }
    Copy-Item (Join-Path $src.FullName 'manifest.json') $here -Force
  }
  Register-Helper

  $result = @{ ok = $true; from = $old; to = $new }
  Say ""
  if ($new -eq $old) { Say "Already up to date ($old)." 'Green' } else { Say "Updated: $old -> $new" 'Green' }
  Say "One-click updates are set up: next time just press Update in the popup."
  Say "Now open the Antiview popup and press Reload (or reload it on edge://extensions)."
} catch {
  $result = @{ ok = $false; error = "$_" }
  Say "Update failed: $_" 'Red'
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}

if ($Json) { $result | ConvertTo-Json -Compress }
