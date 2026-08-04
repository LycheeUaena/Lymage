#include <windows.h>

#include <filesystem>
#include <fstream>
#include <string>

namespace {

std::wstring quote(const std::wstring& value) {
  return L"\"" + value + L"\"";
}

std::wstring argumentValue(const wchar_t* name) {
  using CommandLineParser = LPWSTR*(WINAPI*)(LPCWSTR, int*);
  HMODULE shell32 = LoadLibraryW(L"shell32.dll");
  if (!shell32) return {};
  const auto parser = reinterpret_cast<CommandLineParser>(GetProcAddress(shell32, "CommandLineToArgvW"));
  if (!parser) {
    FreeLibrary(shell32);
    return {};
  }
  int argc = 0;
  LPWSTR* argv = parser(GetCommandLineW(), &argc);
  if (!argv) {
    FreeLibrary(shell32);
    return {};
  }
  std::wstring result;
  for (int index = 0; index + 1 < argc; ++index) {
    if (std::wstring(argv[index]) == name) {
      result = argv[index + 1];
      break;
    }
  }
  LocalFree(argv);
  FreeLibrary(shell32);
  return result;
}
bool waitForParent(const std::wstring& value) {
  if (value.empty()) return true;
  wchar_t* end = nullptr;
  const unsigned long pid = wcstoul(value.c_str(), &end, 10);
  if (!end || *end != L'\0' || pid == 0) return false;
  HANDLE parent = OpenProcess(SYNCHRONIZE, FALSE, pid);
  if (!parent) return true;
  const DWORD result = WaitForSingleObject(parent, 60000);
  CloseHandle(parent);
  return result != WAIT_FAILED && result != WAIT_TIMEOUT;
}

bool runPowerShell(const std::filesystem::path& script, const std::filesystem::path& archive,
                   const std::filesystem::path& root, const std::wstring& version) {
  std::wstring command = L"powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File " +
                        quote(script.wstring()) + L" -Archive " + quote(archive.wstring()) +
                        L" -Root " + quote(root.wstring()) + L" -Version " + quote(version);
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  PROCESS_INFORMATION process{};
  if (!CreateProcessW(nullptr, command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr,
                      root.c_str(), &startup, &process)) {
    return false;
  }
  CloseHandle(process.hThread);
  WaitForSingleObject(process.hProcess, INFINITE);
  DWORD exitCode = 1;
  GetExitCodeProcess(process.hProcess, &exitCode);
  CloseHandle(process.hProcess);
  return exitCode == 0;
}

std::filesystem::path tempScriptPath() {
  std::wstring buffer(MAX_PATH, L'\0');
  const DWORD length = GetTempPathW(static_cast<DWORD>(buffer.size()), buffer.data());
  buffer.resize(length);
  return std::filesystem::path(buffer) / (L"LymageUpdater-" + std::to_wstring(GetCurrentProcessId()) + L".ps1");
}

bool writeScript(const std::filesystem::path& path) {
  static constexpr char script[] = R"PS(
param(
  [Parameter(Mandatory = $true)][string]$Archive,
  [Parameter(Mandatory = $true)][string]$Root,
  [Parameter(Mandatory = $true)][string]$Version
)
$ErrorActionPreference = 'Stop'
$stage = Join-Path ([System.IO.Path]::GetTempPath()) ('Lymage-stage-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage -Force | Out-Null
try {
  Expand-Archive -LiteralPath $Archive -DestinationPath $stage -Force
  $next = Join-Path $stage 'current'
  if (-not (Test-Path -LiteralPath (Join-Path $next 'runtime\node.exe'))) { throw 'Update archive is incomplete.' }
  $current = Join-Path $Root 'current'
  $previous = Join-Path $Root 'previous'
  if (Test-Path -LiteralPath $previous) { Remove-Item -LiteralPath $previous -Recurse -Force }
  if (Test-Path -LiteralPath $current) { Move-Item -LiteralPath $current -Destination $previous -Force }
  Move-Item -LiteralPath $next -Destination $current -Force
  foreach ($file in @('Lymage.exe', 'LymageUpdater.exe', 'update-config.json')) {
    $source = Join-Path $stage $file
    if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination (Join-Path $Root $file) -Force }
  }
  $uninstall = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Lymage'
  if (Test-Path $uninstall) { Set-ItemProperty -Path $uninstall -Name DisplayVersion -Value $Version }
  Start-Process -FilePath (Join-Path $Root 'Lymage.exe')
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
)PS";
  std::ofstream stream(path, std::ios::binary | std::ios::trunc);
  stream << script;
  return stream.good();
}

}  // namespace

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
  const std::filesystem::path archive(argumentValue(L"--archive"));
  const std::filesystem::path root(argumentValue(L"--root"));
  const std::wstring parentPid = argumentValue(L"--wait-pid");
  const std::wstring version = argumentValue(L"--version");
  if (archive.empty() || root.empty() || version.empty() || !std::filesystem::is_regular_file(archive)) return 2;
  if (!waitForParent(parentPid)) return 3;

  const auto script = tempScriptPath();
  const bool written = writeScript(script);
  const bool applied = written && runPowerShell(script, archive, root, version);
  std::error_code error;
  std::filesystem::remove(script, error);
  return applied ? 0 : 1;
}
