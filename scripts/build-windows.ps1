$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$workspace = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$releaseRoot = Join-Path $workspace 'release'
$runtimeConfig = Get-Content (Join-Path $workspace 'packaging\windows\runtime.json') -Raw | ConvertFrom-Json
$rootPackage = Get-Content (Join-Path $workspace 'package.json') -Raw | ConvertFrom-Json
$stageRoot = Join-Path $releaseRoot ("windows-x64-" + [string]$rootPackage.version + "-" + [string]$PID)
$nativeBuild = Join-Path $releaseRoot 'native-build'
$nodeVersion = [string]$runtimeConfig.nodeVersion

function Assert-WorkspacePath([string]$Path) {
  $full = [System.IO.Path]::GetFullPath($Path)
  if (-not $full.StartsWith($workspace + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to modify a path outside the workspace: $full"
  }
}

Assert-WorkspacePath $releaseRoot
if (Test-Path -LiteralPath $stageRoot) { Remove-Item -LiteralPath $stageRoot -Recurse -Force }
if (Test-Path -LiteralPath $nativeBuild) { Remove-Item -LiteralPath $nativeBuild -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stageRoot, $nativeBuild | Out-Null
$payloadRoot = Join-Path $stageRoot 'current'
New-Item -ItemType Directory -Force -Path $payloadRoot | Out-Null

Push-Location $workspace
try {
  & pnpm build
  if ($LASTEXITCODE -ne 0) { throw 'pnpm build failed' }

  $appRoot = Join-Path $payloadRoot 'app'
  New-Item -ItemType Directory -Force -Path $appRoot | Out-Null
  Copy-Item -LiteralPath (Join-Path $workspace 'package.json') -Destination $appRoot
  Copy-Item -LiteralPath (Join-Path $workspace 'pnpm-lock.yaml') -Destination $appRoot
  Copy-Item -LiteralPath (Join-Path $workspace 'pnpm-workspace.yaml') -Destination $appRoot
  foreach ($project in @('apps\server', 'packages\config', 'packages\contracts', 'packages\db')) {
    $source = Join-Path $workspace $project
    $destination = Join-Path $appRoot $project
    New-Item -ItemType Directory -Force -Path $destination | Out-Null
    Copy-Item -LiteralPath (Join-Path $source 'package.json') -Destination $destination
    Copy-Item -LiteralPath (Join-Path $source 'dist') -Destination $destination -Recurse
  }

  $pnpmArguments = @('--dir', $appRoot)
  $modulesManifest = Join-Path $workspace 'node_modules\.modules.yaml'
  if (Test-Path -LiteralPath $modulesManifest) {
    $storeLine = Get-Content -LiteralPath $modulesManifest | Where-Object { $_ -match '^storeDir:\s+' } | Select-Object -First 1
    if ($storeLine) {
      $storePath = ($storeLine -replace '^storeDir:\s+', '').Trim()
      if ((Split-Path $storePath -Leaf) -eq 'v3') { $storePath = Split-Path $storePath -Parent }
      $pnpmArguments += @('--store-dir', $storePath)
    }
  }
  $pnpmArguments += @('install', '--prod', '--offline', '--frozen-lockfile', '--config.node-linker=hoisted')
  & pnpm @pnpmArguments
  if ($LASTEXITCODE -ne 0) { throw 'production dependency installation failed' }
  foreach ($developmentOnly in @('typescript', '@types')) {
    $developmentPath = Join-Path (Join-Path $appRoot 'node_modules') $developmentOnly
    if (Test-Path -LiteralPath $developmentPath) {
      Remove-Item -LiteralPath $developmentPath -Recurse -Force
    }
  }

  # pnpm intentionally does not materialize private workspace packages in the
  # staged root's node_modules. Copy the compiled packages as real directories
  # so the portable ZIP does not depend on workspace links surviving extraction.
  $workspaceScope = Join-Path (Join-Path $appRoot 'node_modules') '@albumvault'
  New-Item -ItemType Directory -Force -Path $workspaceScope | Out-Null
  foreach ($workspacePackage in @('config', 'contracts', 'db')) {
    Copy-Item -LiteralPath (Join-Path (Join-Path $appRoot 'packages') $workspacePackage) `
      -Destination (Join-Path $workspaceScope $workspacePackage) -Recurse -Force
  }

  Copy-Item -LiteralPath (Join-Path $workspace 'apps\web\dist') -Destination (Join-Path $payloadRoot 'web') -Recurse
  Copy-Item -LiteralPath (Join-Path $workspace 'drizzle\migrations') -Destination (Join-Path $payloadRoot 'migrations') -Recurse
  Copy-Item -LiteralPath (Join-Path $workspace 'apps\server\models') -Destination (Join-Path $appRoot 'apps\server\models') -Recurse

  $runtimeRoot = Join-Path $payloadRoot 'runtime'
  New-Item -ItemType Directory -Force -Path $runtimeRoot | Out-Null
  $archiveName = "node-v$nodeVersion-win-x64.zip"
  $downloadRoot = Join-Path $workspace '.tmp\runtime'
  $archivePath = Join-Path $downloadRoot $archiveName
  New-Item -ItemType Directory -Force -Path $downloadRoot | Out-Null
  if (-not (Test-Path -LiteralPath $archivePath)) {
    Invoke-WebRequest "https://nodejs.org/dist/v$nodeVersion/$archiveName" -OutFile $archivePath
  }
  $checksums = (Invoke-WebRequest "https://nodejs.org/dist/v$nodeVersion/SHASUMS256.txt").Content
  $checksumLine = ($checksums -split "`n" | Where-Object { $_ -match "\s$([regex]::Escape($archiveName))$" } | Select-Object -First 1)
  if (-not $checksumLine) { throw "Node checksum not found for $archiveName" }
  $expectedHash = ($checksumLine -split '\s+')[0].ToLowerInvariant()
  $actualHash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $expectedHash) { throw "Node archive checksum mismatch for $archiveName" }

  $extractRoot = Join-Path $downloadRoot "node-v$nodeVersion-win-x64"
  if (-not (Test-Path -LiteralPath (Join-Path $extractRoot 'node.exe'))) {
    if (Test-Path -LiteralPath $extractRoot) { Remove-Item -LiteralPath $extractRoot -Recurse -Force }
    Expand-Archive -LiteralPath $archivePath -DestinationPath $downloadRoot -Force
  }
  Copy-Item -LiteralPath (Join-Path $extractRoot 'node.exe') -Destination $runtimeRoot
  Copy-Item -LiteralPath (Join-Path $extractRoot 'LICENSE') -Destination (Join-Path $runtimeRoot 'NODE-LICENSE.txt')

  Push-Location $appRoot
  try {
    & (Join-Path $runtimeRoot 'node.exe') --input-type=module -e 'await import(process.argv[1]); await import(process.argv[2]); await import(process.argv[3]);' `
      '@albumvault/config' '@albumvault/contracts' '@albumvault/db'
    if ($LASTEXITCODE -ne 0) { throw 'Packaged workspace dependency validation failed' }
  } finally {
    Pop-Location
  }

  # Keep the media runtime separate from application dependencies. The pinned BtbN
  # lgpl-shared asset omits GPL-only codecs and keeps the LGPL libraries replaceable.
  $ffmpeg = $runtimeConfig.ffmpeg
  $ffmpegArchive = Join-Path $downloadRoot ([string]$ffmpeg.assetName)
  if (-not (Test-Path -LiteralPath $ffmpegArchive)) {
    $assetUrl = "https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/assets/$($ffmpeg.assetId)"
    Invoke-WebRequest -Headers @{ Accept = 'application/octet-stream'; 'User-Agent' = 'Lymage-Windows-Builder' } `
      -Uri $assetUrl -OutFile $ffmpegArchive
  }
  $actualFfmpegHash = (Get-FileHash -LiteralPath $ffmpegArchive -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualFfmpegHash -ne ([string]$ffmpeg.sha256).ToLowerInvariant()) {
    throw "FFmpeg archive checksum mismatch for $($ffmpeg.assetName)"
  }
  $ffmpegExtractRoot = Join-Path $downloadRoot 'ffmpeg-lgpl-shared'
  if (Test-Path -LiteralPath $ffmpegExtractRoot) { Remove-Item -LiteralPath $ffmpegExtractRoot -Recurse -Force }
  Expand-Archive -LiteralPath $ffmpegArchive -DestinationPath $ffmpegExtractRoot -Force
  $ffmpegExe = Get-ChildItem -LiteralPath $ffmpegExtractRoot -Recurse -File -Filter 'ffmpeg.exe' | Select-Object -First 1
  $ffprobeExe = Get-ChildItem -LiteralPath $ffmpegExtractRoot -Recurse -File -Filter 'ffprobe.exe' | Select-Object -First 1
  if (-not $ffmpegExe -or -not $ffprobeExe -or $ffmpegExe.DirectoryName -ne $ffprobeExe.DirectoryName) {
    throw 'Expected FFmpeg and FFprobe in the same extracted directory'
  }
  $mediaToolsRoot = Join-Path $payloadRoot 'media-tools'
  New-Item -ItemType Directory -Force -Path $mediaToolsRoot | Out-Null
  Get-ChildItem -LiteralPath $ffmpegExe.DirectoryName -Force | Copy-Item -Destination $mediaToolsRoot -Recurse -Force
  $ffmpegLicense = Get-ChildItem -LiteralPath $ffmpegExtractRoot -Recurse -File -Filter 'LICENSE.txt' | Select-Object -First 1
  if (-not $ffmpegLicense) { throw 'FFmpeg distribution did not contain LICENSE.txt' }
  Copy-Item -LiteralPath $ffmpegLicense.FullName -Destination (Join-Path $mediaToolsRoot 'FFMPEG-LICENSE.txt')
  $ffmpegVersion = & (Join-Path $mediaToolsRoot 'ffmpeg.exe') -version 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0 -or $ffmpegVersion -match '--enable-gpl|--enable-nonfree') {
    throw 'Refusing to package an FFmpeg build containing GPL or nonfree components'
  }
  Set-Content -LiteralPath (Join-Path $mediaToolsRoot 'BUILD-INFO.txt') -Value $ffmpegVersion -Encoding utf8
  Copy-Item -LiteralPath (Join-Path $workspace 'THIRD_PARTY_NOTICES.md') -Destination $payloadRoot
  Copy-Item -LiteralPath (Join-Path $workspace 'LICENSE') -Destination $payloadRoot

  $cmake = Get-Command cmake -ErrorAction SilentlyContinue
  if ($cmake) {
    & $cmake.Source -S (Join-Path $workspace 'native\windows') -B $nativeBuild -A x64
    if ($LASTEXITCODE -ne 0) { throw 'CMake configuration failed' }
    & $cmake.Source --build $nativeBuild --config Release
    if ($LASTEXITCODE -ne 0) { throw 'Native launcher build failed' }
    Copy-Item -LiteralPath (Join-Path $nativeBuild 'Release\Lymage.exe') -Destination $stageRoot
    Copy-Item -LiteralPath (Join-Path $nativeBuild 'Release\LymageUpdater.exe') -Destination $stageRoot
  } else {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (-not (Test-Path -LiteralPath $vswhere)) { throw 'CMake or Visual Studio C++ Build Tools is required' }
    $visualStudio = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (-not $visualStudio) { throw 'Visual Studio C++ Build Tools was not found' }
    $developerPrompt = Join-Path $visualStudio 'Common7\Tools\VsDevCmd.bat'
    $environmentLines = & $env:ComSpec /d /s /c "`"$developerPrompt`" -no_logo -arch=x64 -host_arch=x64 && set"
    foreach ($line in $environmentLines) {
      if ($line -cmatch '^([^=]+)=(.*)$' -and $matches[1] -cne 'Path' -and $matches[1] -cne 'PATH') {
        Set-Item -Path "Env:$($matches[1])" -Value $matches[2]
      }
    }
    $developerPath = $environmentLines | Where-Object { $_ -cmatch '^PATH=' } | Select-Object -First 1
    if ($developerPath) { $env:Path = $developerPath.Substring(5) }
    $toolsLine = $environmentLines | Where-Object { $_ -cmatch '^VCToolsInstallDir=' } | Select-Object -First 1
    if (-not $toolsLine) { throw 'Visual Studio C++ tools environment was not initialized' }
    $toolsRoot = $toolsLine.Substring('VCToolsInstallDir='.Length)
    $compiler = Join-Path $toolsRoot 'bin\Hostx64\x64\cl.exe'
    if (-not (Test-Path -LiteralPath $compiler)) { throw 'MSVC compiler was not found' }
    $launcherOutput = Join-Path $nativeBuild 'Lymage.exe'
    $launcherObject = Join-Path $nativeBuild 'launcher.obj'
    & $compiler /nologo /std:c++20 /EHsc /O2 /MT /W4 /utf-8 /DUNICODE /D_UNICODE /DWIN32_LEAN_AND_MEAN /DNOMINMAX /Fo:$launcherObject `
      (Join-Path $workspace 'native\windows\launcher.cpp') /link /SUBSYSTEM:WINDOWS /OUT:$launcherOutput shell32.lib user32.lib
    if ($LASTEXITCODE -ne 0) { throw 'Native launcher build failed' }
    Copy-Item -LiteralPath $launcherOutput -Destination $stageRoot
    $updaterOutput = Join-Path $nativeBuild 'LymageUpdater.exe'
    $updaterObject = Join-Path $nativeBuild 'updater.obj'
    & $compiler /nologo /std:c++20 /EHsc /O2 /MT /W4 /utf-8 /DUNICODE /D_UNICODE /DWIN32_LEAN_AND_MEAN /DNOMINMAX /Fo:$updaterObject `
      (Join-Path $workspace 'native\windows\updater.cpp') /link /SUBSYSTEM:WINDOWS /OUT:$updaterOutput shell32.lib user32.lib
    if ($LASTEXITCODE -ne 0) { throw 'Native updater build failed' }
    Copy-Item -LiteralPath $updaterOutput -Destination $stageRoot
  }

  $manifest = @{
    appVersion = [string]$rootPackage.version
    nodeVersion = $nodeVersion
    architecture = 'x64'
    builtAt = (Get-Date).ToUniversalTime().ToString('o')
  } | ConvertTo-Json
  Set-Content -LiteralPath (Join-Path $payloadRoot 'build-manifest.json') -Value $manifest -Encoding utf8
  Copy-Item -LiteralPath (Join-Path $workspace 'packaging\windows\update-config.json') -Destination (Join-Path $stageRoot 'update-config.json')

  $makeNsis = Get-Command makensis -ErrorAction SilentlyContinue
  if (-not $makeNsis) {
    $commonNsis = Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe'
    if (Test-Path -LiteralPath $commonNsis) { $makeNsis = Get-Item -LiteralPath $commonNsis }
  }
  if (-not $makeNsis) { throw 'NSIS makensis was not found' }
  $portablePackage = Join-Path $releaseRoot ("Lymage-Portable-" + [string]$rootPackage.version + "-win-x64.zip")
  if (Test-Path -LiteralPath $portablePackage) { Remove-Item -LiteralPath $portablePackage -Force }
  Compress-Archive -Path (Join-Path $stageRoot '*') -DestinationPath $portablePackage -CompressionLevel Optimal
  & $makeNsis.FullName "/DSTAGE_DIR=$stageRoot" "/DOUTPUT_DIR=$releaseRoot" "/DAPP_VERSION=$($rootPackage.version)" (Join-Path $workspace 'packaging\windows\installer.nsi')
  if ($LASTEXITCODE -ne 0) { throw 'NSIS installer build failed' }
  $setupPackage = Join-Path $releaseRoot ("Lymage-Setup-" + [string]$rootPackage.version + "-win-x64.exe")
  $checksums = Get-FileHash -Algorithm SHA256 -LiteralPath $setupPackage, $portablePackage | ForEach-Object { "$($_.Hash.ToLowerInvariant())  $(Split-Path -Leaf $_.Path)" }
  Set-Content -LiteralPath (Join-Path $releaseRoot 'SHA256SUMS.txt') -Value $checksums -Encoding ascii
} finally {
  Pop-Location
}

Write-Host "Windows package created in $releaseRoot"
