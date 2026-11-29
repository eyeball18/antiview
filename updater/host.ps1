# Native messaging host: the browser writes one length-prefixed JSON message to
# stdin and reads one back from stdout. Anything else printed to stdout would
# corrupt the reply, so the update itself runs as a child process.
$ErrorActionPreference = 'Stop'

$stdin = [Console]::OpenStandardInput()
$len = New-Object byte[] 4
[void]$stdin.Read($len, 0, 4)
$size = [BitConverter]::ToInt32($len, 0)
$body = New-Object byte[] $size
$read = 0
while ($read -lt $size) { $read += $stdin.Read($body, $read, $size - $read) }
$msg = [Text.Encoding]::UTF8.GetString($body) | ConvertFrom-Json

# The only thing this host will ever do: run the updater that sits next to it.
if ($msg.cmd -eq 'update') {
  $script = Join-Path (Split-Path $PSScriptRoot -Parent) 'update.ps1'
  $out = & powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $script -Json
  $reply = ($out | Select-Object -Last 1)
  if (-not $reply) { $reply = '{"ok":false,"error":"updater printed nothing"}' }
} else {
  $reply = '{"ok":false,"error":"unknown command"}'
}

$bytes = [Text.Encoding]::UTF8.GetBytes($reply)
$stdout = [Console]::OpenStandardOutput()
$stdout.Write([BitConverter]::GetBytes([int]$bytes.Length), 0, 4)
$stdout.Write($bytes, 0, $bytes.Length)
$stdout.Flush()
