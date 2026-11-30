<# :
@echo off
rem Antiview setup: double-click this file. It installs Antiview into
rem Documents\Antiview, sets up automatic updates and opens a browser
rem window with the extensions page address ready to paste.
powershell -NoProfile -ExecutionPolicy Bypass -Command "iex ([IO.File]::ReadAllText('%~f0'))"
echo.
pause
goto :eof
#>
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$repo = 'iooioioioi/antiview'
# Documents, so the folder is one click away in the Load unpacked window.
$dest = if ($env:ANTIVIEW_DEST) { $env:ANTIVIEW_DEST } else { Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Antiview' }
$tmp = Join-Path $env:TEMP ('antiview-setup-' + [guid]::NewGuid())

function Step($n, $text) { Write-Host "  $n  " -ForegroundColor Cyan -NoNewline; Write-Host $text }

try {
  Write-Host ''
  Write-Host '  Antiview setup' -ForegroundColor Cyan
  Write-Host ''
  Write-Host '  Downloading the latest version...'
  New-Item -ItemType Directory $tmp | Out-Null
  $sha = (Invoke-RestMethod "https://api.github.com/repos/$repo/commits/main" -UseBasicParsing).sha
  $zip = Join-Path $tmp 'antiview.zip'
  Invoke-WebRequest "https://github.com/$repo/archive/$sha.zip" -OutFile $zip -UseBasicParsing
  Expand-Archive $zip -DestinationPath $tmp
  $src = Get-ChildItem $tmp -Directory | Select-Object -First 1
  New-Item -ItemType Directory $dest -Force | Out-Null
  Copy-Item (Join-Path $src.FullName '*') $dest -Recurse -Force
  $version = (Get-Content (Join-Path $dest 'manifest.json') -Raw | ConvertFrom-Json).version

  # Automatic updates: registers the small helper in updater\ for this user only.
  if (-not $env:ANTIVIEW_DEST) {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dest 'update.ps1') -RegisterOnly
  }

  Write-Host "  Installed Antiview $version in $dest" -ForegroundColor Green
  Write-Host ''

  # Chrome if it is installed, otherwise Edge. Browsers refuse to open their
  # extensions page from a script, so open a new window and copy the address.
  $browser = $null; $page = 'chrome://extensions'
  foreach ($exe in 'chrome.exe', 'msedge.exe') {
    foreach ($root in 'HKCU:', 'HKLM:') {
      $key = "$root\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$exe"
      if (-not $browser -and (Test-Path $key)) {
        $browser = (Get-ItemProperty $key).'(default)'
        if ($exe -eq 'msedge.exe') { $page = 'edge://extensions' }
      }
    }
  }
  Set-Clipboard -Value $page
  if ($browser -and -not $env:ANTIVIEW_DEST) { Start-Process $browser '--new-window' }

  Write-Host '  3 clicks left, in the browser window that just opened:'
  Write-Host ''
  Step 1 "Press Ctrl+V, then Enter. (That pastes $page, already copied.)"
  Step 2 'Turn on Developer mode (switch at the top right; in Edge, on the left).'
  Step 3 'Click Load unpacked, open Documents, click Antiview, then Select Folder.'
  Write-Host ''
  Write-Host '  Done. Pin Antiview from the puzzle-piece menu. It updates itself from now on.' -ForegroundColor Green
} catch {
  Write-Host ''
  Write-Host "  Setup failed: $_" -ForegroundColor Red
  Write-Host '  Check your internet connection and run it again.'
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
