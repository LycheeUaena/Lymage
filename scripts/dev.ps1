[CmdletBinding()]
param(
  [ValidateSet('start', 'restart', 'stop', 'status')]
  [string]$Action = 'start',
  [switch]$NoBrowser,
  [string]$DataDir
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$workspace = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runtimeDir = Join-Path $workspace '.tmp\dev'
$statePath = Join-Path $runtimeDir 'processes.json'
$serverLog = Join-Path $runtimeDir 'server.log'
$serverErrorLog = Join-Path $runtimeDir 'server.error.log'
$webLog = Join-Path $runtimeDir 'web.log'
$webErrorLog = Join-Path $runtimeDir 'web.error.log'
$serverUrl = 'http://127.0.0.1:3000'
$webUrl = 'http://localhost:5173'

# Some IDE hosts inject both `Path` and `PATH`. Windows PowerShell's
# Start-Process rejects that environment even though Windows itself accepts it.
function Normalize-ProcessEnvironment {
  $variables = [Environment]::GetEnvironmentVariables([EnvironmentVariableTarget]::Process)
  $groups = $variables.Keys | Group-Object { ([string]$_).ToUpperInvariant() }
  foreach ($group in $groups | Where-Object Count -gt 1) {
    $names = @($group.Group | ForEach-Object { [string]$_ })
    $keep = $names | Where-Object { $_ -ceq 'Path' } | Select-Object -First 1
    if ($null -eq $keep) { $keep = $names[0] }
    $value = [string]$variables[$keep]
    foreach ($name in $names | Where-Object { $_ -cne $keep }) {
      [Environment]::SetEnvironmentVariable($name, $null, [EnvironmentVariableTarget]::Process)
    }
    [Environment]::SetEnvironmentVariable($keep, $value, [EnvironmentVariableTarget]::Process)
  }
}

Normalize-ProcessEnvironment

function Write-Step([string]$Message) {
  Write-Host "[Lymage] $Message" -ForegroundColor Cyan
}

function Write-Success([string]$Message) {
  Write-Host "[Lymage] $Message" -ForegroundColor Green
}

function Read-State {
  if (-not (Test-Path -LiteralPath $statePath)) { return $null }
  try {
    return Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {
    Write-Warning 'The development service state file is invalid and will be ignored.'
    return $null
  }
}

function Test-TrackedProcess($Entry) {
  if ($null -eq $Entry -or $null -eq $Entry.pid -or $null -eq $Entry.startedAt) { return $false }
  $process = Get-Process -Id ([int]$Entry.pid) -ErrorAction SilentlyContinue
  if ($null -eq $process) { return $false }
  try {
    $expected = [DateTimeOffset]::Parse([string]$Entry.startedAt).UtcDateTime
    return [Math]::Abs(($process.StartTime.ToUniversalTime() - $expected).TotalSeconds) -lt 2
  } catch {
    return $false
  }
}

function Stop-TrackedProcess($Entry, [string]$Name) {
  if (-not (Test-TrackedProcess $Entry)) {
    Write-Host "[Lymage] $Name is not running." -ForegroundColor DarkGray
    return
  }
  Write-Step "Stopping $Name (PID $($Entry.pid))..."
  try {
    & taskkill.exe /PID ([string]$Entry.pid) /T /F 2>$null | Out-Null
  } catch {
    Stop-Process -Id ([int]$Entry.pid) -Force -ErrorAction SilentlyContinue
    Write-Warning "Could not terminate the complete $Name process tree."
  }
}

function Stop-DevelopmentServices {
  $state = Read-State
  if ($null -eq $state) {
    Write-Host '[Lymage] No tracked development services were found.' -ForegroundColor DarkGray
    return
  }
  Stop-TrackedProcess $state.server 'server'
  Stop-TrackedProcess $state.web 'web app'
  Remove-Item -LiteralPath $statePath -Force -ErrorAction SilentlyContinue
  Write-Success 'Development services stopped.'
}

function Test-HttpReady([string]$Url) {
  try {
    $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
    return $response.StatusCode -ge 200 -and $response.StatusCode -lt 500
  } catch {
    return $false
  }
}

function Wait-Service([string]$Name, [string]$Url, $Process, [string]$ErrorLog) {
  $deadline = [DateTime]::UtcNow.AddSeconds(45)
  while ([DateTime]::UtcNow -lt $deadline) {
    if (Test-HttpReady $Url) {
      Write-Success "$Name is ready: $Url"
      return
    }
    if ($Process.HasExited) {
      $details = if (Test-Path -LiteralPath $ErrorLog) {
        (Get-Content -LiteralPath $ErrorLog -Tail 20 -ErrorAction SilentlyContinue) -join [Environment]::NewLine
      } else { 'No error log is available.' }
      throw "$Name failed to start.$([Environment]::NewLine)$details"
    }
    if (Test-Path -LiteralPath $ErrorLog) {
      $currentError = Get-Content -LiteralPath $ErrorLog -Raw -ErrorAction SilentlyContinue
      if ($currentError -match 'Failed to start server|EADDRINUSE|Instance lock held') {
        throw "$Name failed to start.$([Environment]::NewLine)$currentError"
      }
    }
    Start-Sleep -Milliseconds 500
    $Process.Refresh()
  }
  throw "$Name did not become ready within 45 seconds. Check: $ErrorLog"
}

function Assert-PortAvailable([string]$Url, [string]$Name) {
  if (Test-HttpReady $Url) {
    throw "$Name URL $Url is already in use. Close the old process first; this script will not terminate untracked processes."
  }
}

function Start-DevelopmentServices {
  $state = Read-State
  if ($null -ne $state -and (Test-TrackedProcess $state.server) -and (Test-TrackedProcess $state.web)) {
    Write-Success "Development services are already running: $webUrl"
    return
  }

  Assert-PortAvailable "$serverUrl/api/v1/health" 'Server'
  Assert-PortAvailable $webUrl 'Web app'

  $pnpm = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
  if ($null -eq $pnpm) { $pnpm = Get-Command pnpm -ErrorAction SilentlyContinue }
  if ($null -eq $pnpm) { throw 'pnpm was not found. Install Node.js 22+ and enable pnpm first.' }

  New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
  Remove-Item -LiteralPath $serverLog, $serverErrorLog, $webLog, $webErrorLog -Force -ErrorAction SilentlyContinue

  Write-Step 'Building shared packages (config / contracts / db)...'
  Push-Location $workspace
  try {
    & $pnpm.Source --filter '@albumvault/config' build
    if ($LASTEXITCODE -ne 0) { throw 'The config build failed.' }
    & $pnpm.Source --filter '@albumvault/contracts' build
    if ($LASTEXITCODE -ne 0) { throw 'The contracts build failed.' }
    & $pnpm.Source --filter '@albumvault/db' build
    if ($LASTEXITCODE -ne 0) { throw 'The db build failed.' }
  } finally {
    Pop-Location
  }

  if ($DataDir) {
    $resolvedDataDir = if ([IO.Path]::IsPathRooted($DataDir)) {
      [IO.Path]::GetFullPath($DataDir)
    } else {
      [IO.Path]::GetFullPath((Join-Path $workspace $DataDir))
    }
    New-Item -ItemType Directory -Force -Path $resolvedDataDir | Out-Null
    $env:ALBUMVAULT_DATA_DIR = $resolvedDataDir
    Write-Host "  Data: $resolvedDataDir" -ForegroundColor DarkGray
  }

  Write-Step 'Starting server and web app in the background...'
  $server = Start-Process -FilePath $pnpm.Source -ArgumentList @('--filter', '@albumvault/server', 'dev') `
    -WorkingDirectory $workspace -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $serverLog -RedirectStandardError $serverErrorLog
  try {
    $web = Start-Process -FilePath $pnpm.Source -ArgumentList @('--filter', '@albumvault/web', 'dev') `
      -WorkingDirectory $workspace -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput $webLog -RedirectStandardError $webErrorLog
  } catch {
    & taskkill.exe /PID ([string]$server.Id) /T /F 2>$null | Out-Null
    throw
  }

  $processState = [ordered]@{
    server = [ordered]@{ pid = $server.Id; startedAt = $server.StartTime.ToUniversalTime().ToString('o') }
    web = [ordered]@{ pid = $web.Id; startedAt = $web.StartTime.ToUniversalTime().ToString('o') }
    urls = [ordered]@{ server = $serverUrl; web = $webUrl }
    dataDir = if ($DataDir) { $env:ALBUMVAULT_DATA_DIR } else { $null }
  }
  $processState | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $statePath -Encoding UTF8

  try {
    Wait-Service 'Server' "$serverUrl/api/v1/health" $server $serverErrorLog
    Wait-Service 'Web app' $webUrl $web $webErrorLog
  } catch {
    Stop-DevelopmentServices
    throw
  }

  Write-Host ''
  Write-Success "Lymage development environment is ready: $webUrl"
  Write-Host "  Server: $serverUrl" -ForegroundColor DarkGray
  Write-Host "  Logs: $runtimeDir" -ForegroundColor DarkGray
  if (-not $NoBrowser) { Start-Process $webUrl }
}

function Show-Status {
  $state = Read-State
  $serverRunning = $null -ne $state -and (Test-TrackedProcess $state.server)
  $webRunning = $null -ne $state -and (Test-TrackedProcess $state.web)
  Write-Host "Server: $(if ($serverRunning) { 'running' } else { 'stopped' })  $serverUrl"
  Write-Host "Web app: $(if ($webRunning) { 'running' } else { 'stopped' })  $webUrl"
  Write-Host "Logs: $runtimeDir"
}

try {
  switch ($Action) {
    'start' { Start-DevelopmentServices }
    'restart' {
      if (-not $DataDir) {
        $previousState = Read-State
        if ($null -ne $previousState -and $null -ne $previousState.dataDir) {
          $DataDir = [string]$previousState.dataDir
        }
      }
      Stop-DevelopmentServices
      Start-DevelopmentServices
    }
    'stop' { Stop-DevelopmentServices }
    'status' { Show-Status }
  }
} catch {
  Write-Host "[Lymage] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
