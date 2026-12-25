# Installs Ascend Realms on Windows (issue #165).
#
#   irm https://github.com/GooseGustin/Ascend-Realms/releases/latest/download/install.ps1 | iex
#
# It downloads the binary and the release's SHA256SUMS, refuses to continue
# unless they match, puts the binary on your user PATH and runs `ascend install`,
# which sets up start-at-login and the browser extension's link to the Service.
# It never touches a vault and needs no administrator rights.
#
# Early builds are unsigned, so Windows SmartScreen may warn the first time the
# binary runs. Choose "More info", then "Run anyway".
#
# Settings, for testing or a mirror (environment variables):
#   ASCEND_RELEASE_BASE  where the release files are (default: GitHub's latest release)
#   ASCEND_INSTALL_DIR   where the binary goes (default: %LOCALAPPDATA%\Ascend\bin)
#   ASCEND_SKIP_INSTALL  set to 1 to stop after the binary is in place
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$base = if ($env:ASCEND_RELEASE_BASE) { $env:ASCEND_RELEASE_BASE } else { "https://github.com/GooseGustin/Ascend-Realms/releases/latest/download" }
$dir = if ($env:ASCEND_INSTALL_DIR) { $env:ASCEND_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Ascend\bin" }

if (-not [Environment]::Is64BitOperatingSystem) { throw "ascend install: Ascend needs 64-bit Windows." }
$asset = "ascend-windows-x64.exe"

$work = Join-Path ([IO.Path]::GetTempPath()) ("ascend-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $work | Out-Null
try {
  Write-Host "Downloading $asset ..."
  Invoke-WebRequest -UseBasicParsing -Uri "$base/$asset" -OutFile (Join-Path $work $asset)
  Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS" -OutFile (Join-Path $work "SHA256SUMS")

  $line = Get-Content (Join-Path $work "SHA256SUMS") | Where-Object { $_ -match "\s\*?$([regex]::Escape($asset))\s*$" } | Select-Object -First 1
  if (-not $line) { throw "ascend install: SHA256SUMS has no entry for $asset." }
  $expected = ($line -split "\s+")[0].ToLowerInvariant()
  $actual = (Get-FileHash -Algorithm SHA256 (Join-Path $work $asset)).Hash.ToLowerInvariant()
  if ($expected -ne $actual) {
    throw "ascend install: checksum mismatch for $asset (expected $expected, got $actual). Nothing was installed."
  }
  Write-Host "Checksum verified."

  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $target = Join-Path $dir "ascend.exe"
  # A running binary cannot be overwritten but can be renamed, so a reinstall
  # over a running Service moves the old file aside first.
  if (Test-Path $target) { Move-Item -Force $target "$target.old" }
  Copy-Item (Join-Path $work $asset) $target
  Write-Host "Installed $target"

  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if (($userPath -split ";") -notcontains $dir) {
    [Environment]::SetEnvironmentVariable("Path", ($userPath.TrimEnd(";") + ";" + $dir), "User")
    $env:Path = $env:Path + ";" + $dir
    Write-Host "Added $dir to your PATH; open a new terminal to use `ascend` there."
  }
} finally {
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}

if ($env:ASCEND_SKIP_INSTALL -eq "1") { return }
& (Join-Path $dir "ascend.exe") install
