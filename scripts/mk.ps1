# Helper for the markup mod on Windows: what mk.sh does on macOS.
# Run with Windows PowerShell 5.1 (powershell.exe), which every Windows has:
#   powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File mk.ps1 <cmd> <args...>
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$cmd = $args[0]

function Stamp { Get-Date -Format 'yyyyMMdd-HHmmss' }

function Inbox($dir) {
  $inbox = Join-Path $dir 'inbox'
  New-Item -ItemType Directory -Force -Path $inbox | Out-Null
  $inbox
}

function Use-Clipboard {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  if (-not ('MkClip' -as [type])) {
    Add-Type -Namespace '' -Name MkClip -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();'
  }
}

# Writes the clipboard's picture to $out and prints the path, or prints the
# path of a copied image file; exits 4 when the clipboard holds neither.
function Save-Clipboard($out) {
  $c = [System.Windows.Forms.Clipboard]
  if ($c::ContainsImage()) {
    $img = $c::GetImage()
    try { $img.Save($out, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $img.Dispose() }
    $out
    return
  }
  if ($c::ContainsFileDropList()) {
    $c::GetFileDropList() | Select-Object -First 1
    return
  }
  exit 4
}

# A Python 3 that really runs: the py launcher first, then python3 and python
# (the Microsoft Store's stand-in for python answers 9009 and is passed over).
function Find-Python {
  foreach ($try in @(@('py', '-3'), @('python3'), @('python'))) {
    $exe = $try[0]
    if (-not (Get-Command $exe -ErrorAction SilentlyContinue)) { continue }
    $pre = @($try | Select-Object -Skip 1)
    try {
      # No double quotes in the code: PowerShell 5.1 strips them from native arguments.
      $found = & $exe @pre -c 'import sys; print(sys.executable if sys.version_info >= (3, 8) else str())' 2>$null
    } catch { continue }
    if ($LASTEXITCODE -eq 0 -and $found) { return ([string]$found).Trim() }
  }
  $null
}

switch ($cmd) {
  'clip' {
    Use-Clipboard
    Save-Clipboard (Join-Path (Inbox $args[1]) "clipboard-$(Stamp).png")
  }
  'shot' {
    # The system's region snip copies to the clipboard; wait for it to change.
    Use-Clipboard
    $out = Join-Path (Inbox $args[1]) "screenshot-$(Stamp).png"
    $before = [MkClip]::GetClipboardSequenceNumber()
    Start-Process 'ms-screenclip:'
    $until = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $until) {
      Start-Sleep -Milliseconds 300
      if ([MkClip]::GetClipboardSequenceNumber() -ne $before -and [System.Windows.Forms.Clipboard]::ContainsImage()) {
        Start-Sleep -Milliseconds 200
        Save-Clipboard $out
        exit 0
      }
    }
    exit 5
  }
  'b64' {
    # b64 <out> <write|append>: base64 on stdin, decoded into the file.
    $out = $args[1]
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $out) | Out-Null
    $bytes = [Convert]::FromBase64String(([Console]::In.ReadToEnd()).Trim())
    $mode = if ($args[2] -eq 'append') { [System.IO.FileMode]::Append } else { [System.IO.FileMode]::Create }
    $f = [System.IO.File]::Open($out, $mode, [System.IO.FileAccess]::Write)
    try { $f.Write($bytes, 0, $bytes.Length) } finally { $f.Close() }
  }
  'serve' {
    # serve <server.py> <data dir>: starts the canvas server, detached and windowless.
    New-Item -ItemType Directory -Force -Path $args[2] | Out-Null
    $python = Find-Python
    if (-not $python) { [Console]::Error.WriteLine('markup: no Python 3 found (py, python3 or python)'); exit 3 }
    $windowless = Join-Path (Split-Path -Parent $python) 'pythonw.exe'
    if (Test-Path $windowless) { $python = $windowless }
    Start-Process -FilePath $python -ArgumentList @("`"$($args[1])`"", "`"$($args[2])`"") -WindowStyle Hidden
  }
  'rm' {
    Remove-Item -LiteralPath $args[1] -Force -ErrorAction SilentlyContinue
  }
  default { exit 64 }
}
