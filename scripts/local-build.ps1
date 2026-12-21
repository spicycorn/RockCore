#requires -Version 5.1
<#
  local-build.ps1 - the only entry point for local builds.

  Every byte a build produces must land in exactly two places:
    1) the shared toolchain dir  (%USERPROFILE%\dev-tools by default, read from the registry)
    2) this repo's .build dir    (git-ignored; Rust artifacts go to .build/rust-target
                                  via the repo-root .cargo/config.toml)

  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\local-build.ps1 -Cmd "npx tauri build" -Workdir app
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\local-build.ps1 -Cmd "npm run build" -Workdir app

  Design notes (each one is a pitfall already measured on this machine):
    * Long-term processes (editors, agents) do NOT inherit user env vars set after they
      started, so every var is read from the registry instead of from the process block.
    * The registry values are REG_EXPAND_SZ and reference each other
      (RUSTUP_HOME=%DEV_TOOLS%\rust\rustup), so each value must be expanded once more.
    * Calling cargo without RUSTUP_HOME/CARGO_HOME makes it create %USERPROFILE%\.rustup
      and %USERPROFILE%\.cargo - i.e. pollute the home dir. Always go through this script.
    * LOCALAPPDATA is the only place tauri's bundler will download NSIS and
      nsis_tauri_utils.dll into; there is no dedicated switch, so it is redirected here.
    * USERPROFILE is never modified: too many tools behave strangely when it lies.
    * Body kept ASCII on purpose: a BOM-less UTF-8 .ps1 is read as ANSI by
      Windows PowerShell 5.1, which would garble non-ASCII comments and messages.
#>
param(
  [Parameter(Mandatory = $true)][string]$Cmd,
  [string]$Workdir = '',
  [string]$ToolRoot = ''
)
$ErrorActionPreference = 'Stop'

function Get-UserEnv([string]$Name, [string]$Fallback) {
  $v = [Environment]::GetEnvironmentVariable($Name, 'User')
  if ([string]::IsNullOrWhiteSpace($v)) { $v = $Fallback }
  return [Environment]::ExpandEnvironmentVariables($v)
}

$repo  = Split-Path -Parent $PSScriptRoot
$build = Join-Path $repo '.build'
foreach ($d in @($build, (Join-Path $build 'tmp'), (Join-Path $build 'localappdata'), (Join-Path $build 'out'))) {
  if (-not (Test-Path $d)) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
}

# 1) toolchain + caches: registry first, fallback under %USERPROFILE%\dev-tools
if (-not $ToolRoot) { $ToolRoot = Join-Path $env:USERPROFILE 'dev-tools' }
$env:DEV_TOOLS        = Get-UserEnv 'DEV_TOOLS' $ToolRoot
$env:RUSTUP_HOME      = Get-UserEnv 'RUSTUP_HOME' (Join-Path $env:DEV_TOOLS 'rust\rustup')
$env:CARGO_HOME       = Get-UserEnv 'CARGO_HOME'  (Join-Path $env:DEV_TOOLS 'rust\cargo')
$env:NPM_CONFIG_CACHE = Get-UserEnv 'NPM_CONFIG_CACHE' (Join-Path $env:DEV_TOOLS 'npm-cache')
$env:COREPACK_HOME    = Get-UserEnv 'COREPACK_HOME' (Join-Path $env:DEV_TOOLS 'corepack')

if (-not (Test-Path (Join-Path $env:CARGO_HOME 'bin\cargo.exe'))) {
  Write-Error "cargo.exe not found under '$env:CARGO_HOME\bin'. Install the toolchain first (see the dev-tools deployment doc, section 7)."
  exit 3
}

# 2) everything without its own redirect switch goes into the repo's .build
$env:LOCALAPPDATA = Join-Path $build 'localappdata'
$env:TEMP = Join-Path $build 'tmp'
$env:TMP  = $env:TEMP
$env:TMPDIR = $env:TEMP

# 3) PATH is only changed for this process (no registry, no system PATH, no USERPROFILE)
$env:PATH = "$env:CARGO_HOME\bin;$env:PATH"

# 4) load the MSVC environment. Prefer the documented standard path, then vswhere;
#    do NOT recurse the whole Build Tools tree (it is a junction to a 3.4 GB tree).
$vcCandidates = @()
$vcStandard = Join-Path $env:DEV_TOOLS 'vs-buildtools\VC\Auxiliary\Build\vcvars64.bat'
if (Test-Path $vcStandard) { $vcCandidates += $vcStandard }
foreach ($installer in @((Join-Path $env:DEV_TOOLS 'vs-buildtools\Common7\Tools\vswhere.exe'), (Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'))) {
  if (Test-Path $installer) {
    $ip = & $installer -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
    if ($ip) {
      $p = Join-Path $ip 'VC\Auxiliary\Build\vcvars64.bat'
      if (Test-Path $p) { $vcCandidates += $p }
    }
  }
}
if ($vcCandidates.Count -eq 0) {
  $vcCandidates = (Get-ChildItem (Join-Path $env:DEV_TOOLS 'vs-buildtools') -Recurse -Filter 'vcvars64.bat' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
}
if (-not $vcCandidates) {
  Write-Error "vcvars64.bat not found under '$env:DEV_TOOLS\vs-buildtools'. Install VS Build Tools first (deployment doc, section 8)."
  exit 3
}
$vc = $vcCandidates[0]
Write-Host "vcvars     : $vc"                                       -ForegroundColor DarkGray
Write-Host "toolchain  : $env:DEV_TOOLS"                            -ForegroundColor Cyan
Write-Host "artifacts  : $build"                                    -ForegroundColor Cyan
Write-Host "temp/appdata: $(Join-Path $build 'tmp') / $(Join-Path $build 'localappdata')" -ForegroundColor DarkGray

cmd /c "`"$vc`" >nul 2>&1 && set" | ForEach-Object {
  if ($_ -match '^(?<k>[A-Za-z_][A-Za-z0-9_\(]*)=(?<v>.*)$') {
    Set-Item -Path ("env:" + $matches.k) -Value $matches.v
  }
}

# 5) run the requested command inside the repo (optionally in a sub dir)
$here = if ($Workdir) { Join-Path $repo $Workdir } else { $repo }
if (-not (Test-Path $here)) { Write-Error "workdir not found: $here"; exit 4 }
Push-Location $here
try {
  Write-Host "run        : $Cmd"                                    -ForegroundColor Cyan
  Write-Host "cwd        : $here"                                   -ForegroundColor DarkGray
  cmd /c $Cmd
  $code = $LASTEXITCODE
} finally {
  Pop-Location
}
Write-Host "exit code  : $code" -ForegroundColor $(if ($code -eq 0) { 'Green' } else { 'Red' })
exit $code
