#include <windows.h>
#include <shellapi.h>

#include <atomic>
#include <cwchar>
#include <filesystem>
#include <memory>
#include <string>
#include <thread>

namespace {

constexpr wchar_t kWindowClass[] = L"LymageTrayWindow";
constexpr wchar_t kWindowTitle[] = L"Lymage";
constexpr wchar_t kMutexName[] = L"Local\\Lymage.Desktop.Singleton";
constexpr UINT kTrayId = 1;
constexpr UINT kTrayMessage = WM_APP + 1;
constexpr UINT kReadyMessage = WM_APP + 2;
constexpr UINT kFailureMessage = WM_APP + 3;
constexpr UINT kOpenMessage = WM_APP + 4;
constexpr UINT kQuitMessage = WM_APP + 5;
constexpr UINT kUpdateMessage = WM_APP + 6;
constexpr UINT kMenuOpen = 1001;
constexpr UINT kMenuExit = 1002;
constexpr char kReadyPrefix[] = "ALBUMVAULT_READY=";
constexpr char kUpdatePrefix[] = "ALBUMVAULT_UPDATE=";

HWND g_window = nullptr;
NOTIFYICONDATAW g_tray{};
HANDLE g_childProcess = nullptr;
HANDLE g_childThread = nullptr;
HANDLE g_childInput = nullptr;
HANDLE g_childOutput = nullptr;
std::thread g_outputThread;
std::wstring g_url;
std::atomic_bool g_quitting{false};
UINT g_taskbarCreated = 0;
std::filesystem::path executableDirectory() {
  std::wstring buffer(32768, L'\0');
  const DWORD length = GetModuleFileNameW(nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
  buffer.resize(length);
  return std::filesystem::path(buffer).parent_path();
}

std::filesystem::path dataDirectory() {
  std::wstring profile(32768, L'\0');
  const DWORD length = GetEnvironmentVariableW(L"USERPROFILE", profile.data(), static_cast<DWORD>(profile.size()));
  profile.resize(length);
  return std::filesystem::path(profile) / L".albumvault";
}

std::wstring utf8ToWide(const std::string& value) {
  if (value.empty()) return {};
  const int size = MultiByteToWideChar(CP_UTF8, 0, value.data(), static_cast<int>(value.size()), nullptr, 0);
  if (size <= 0) return {};
  std::wstring result(static_cast<size_t>(size), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, value.data(), static_cast<int>(value.size()), result.data(), size);
  return result;
}

void appendLog(const char* data, DWORD size) {
  std::error_code error;
  const auto directory = dataDirectory();
  std::filesystem::create_directories(directory, error);
  const auto path = directory / L"desktop.log";
  const HANDLE file = CreateFileW(path.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                  nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return;
  DWORD written = 0;
  WriteFile(file, data, size, &written, nullptr);
  CloseHandle(file);
}

void openFrontend() {
  if (g_url.empty()) return;
  ShellExecuteW(nullptr, L"open", g_url.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

void installTrayIcon() {
  g_tray = {};
  g_tray.cbSize = sizeof(g_tray);
  g_tray.hWnd = g_window;
  g_tray.uID = kTrayId;
  g_tray.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
  g_tray.uCallbackMessage = kTrayMessage;
  g_tray.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
  wcscpy_s(g_tray.szTip, L"Lymage 正在启动");
  Shell_NotifyIconW(NIM_ADD, &g_tray);
  g_tray.uVersion = NOTIFYICON_VERSION_4;
  Shell_NotifyIconW(NIM_SETVERSION, &g_tray);
}

void updateTrayReady() {
  g_tray.uFlags = NIF_TIP;
  wcscpy_s(g_tray.szTip, L"Lymage - 双击打开");
  Shell_NotifyIconW(NIM_MODIFY, &g_tray);
}

void showTrayMenu(POINT point) {
  HMENU menu = CreatePopupMenu();
  if (!menu) return;
  AppendMenuW(menu, MF_STRING | (g_url.empty() ? MF_GRAYED : 0), kMenuOpen, L"打开 Lymage");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(menu, MF_STRING, kMenuExit, L"退出");
  SetForegroundWindow(g_window);
  TrackPopupMenu(menu, TPM_RIGHTBUTTON | TPM_BOTTOMALIGN | TPM_LEFTALIGN, point.x, point.y, 0,
                 g_window, nullptr);
  DestroyMenu(menu);
}

void readChildOutput() {
  char chunk[4096];
  std::string pending;
  DWORD count = 0;
  while (ReadFile(g_childOutput, chunk, sizeof(chunk), &count, nullptr) && count > 0) {
    appendLog(chunk, count);
    pending.append(chunk, count);
    size_t newline = 0;
    while ((newline = pending.find('\n')) != std::string::npos) {
      std::string line = pending.substr(0, newline);
      pending.erase(0, newline + 1);
      if (!line.empty() && line.back() == '\r') line.pop_back();
      if (line.starts_with(kReadyPrefix)) {
        auto url = std::make_unique<std::wstring>(utf8ToWide(line.substr(sizeof(kReadyPrefix) - 1)));
        PostMessageW(g_window, kReadyMessage, 0, reinterpret_cast<LPARAM>(url.release()));
      } else if (line.starts_with(kUpdatePrefix)) {
        auto update = std::make_unique<std::wstring>(utf8ToWide(line.substr(sizeof(kUpdatePrefix) - 1)));
        PostMessageW(g_window, kUpdateMessage, 0, reinterpret_cast<LPARAM>(update.release()));
      }
    }
  }

  if (!g_quitting.load()) {
    PostMessageW(g_window, kFailureMessage, 0, 0);
  }
}

bool startServer() {
  SECURITY_ATTRIBUTES security{sizeof(security), nullptr, TRUE};
  HANDLE childInputRead = nullptr;
  HANDLE childOutputWrite = nullptr;
  if (!CreatePipe(&childInputRead, &g_childInput, &security, 0) ||
      !CreatePipe(&g_childOutput, &childOutputWrite, &security, 0)) {
    if (childInputRead) CloseHandle(childInputRead);
    if (g_childInput) CloseHandle(g_childInput);
    if (g_childOutput) CloseHandle(g_childOutput);
    if (childOutputWrite) CloseHandle(childOutputWrite);
    g_childInput = nullptr;
    g_childOutput = nullptr;
    return false;
  }
  SetHandleInformation(g_childInput, HANDLE_FLAG_INHERIT, 0);
  SetHandleInformation(g_childOutput, HANDLE_FLAG_INHERIT, 0);

  const auto root = executableDirectory();
  const auto nodePath = root / L"current" / L"runtime" / L"node.exe";
  const auto entryPath = root / L"current" / L"app" / L"apps" / L"server" / L"dist" / L"index.js";
  const auto webRoot = root / L"current" / L"web";
  const auto migrationsRoot = root / L"current" / L"migrations";
  const auto mediaToolsRoot = root / L"current" / L"media-tools";
  if (!std::filesystem::is_regular_file(nodePath) || !std::filesystem::is_regular_file(entryPath)) {
    CloseHandle(childInputRead);
    CloseHandle(childOutputWrite);
    CloseHandle(g_childInput);
    CloseHandle(g_childOutput);
    g_childInput = nullptr;
    g_childOutput = nullptr;
    return false;
  }

  SetEnvironmentVariableW(L"ALBUMVAULT_DESKTOP", L"1");
  SetEnvironmentVariableW(L"ALBUMVAULT_WEB_ROOT", webRoot.c_str());
  SetEnvironmentVariableW(L"ALBUMVAULT_MIGRATIONS_DIR", migrationsRoot.c_str());
  SetEnvironmentVariableW(L"LYMAGE_MEDIA_TOOLS_ROOT", mediaToolsRoot.c_str());
  const auto updateConfig = root / L"update-config.json";
  SetEnvironmentVariableW(L"ALBUMVAULT_UPDATE_CONFIG", updateConfig.c_str());
  SetEnvironmentVariableW(L"ALBUMVAULT_INSTALL_ROOT", root.c_str());

  std::wstring command = L"\"" + nodePath.wstring() + L"\" \"" + entryPath.wstring() + L"\"";
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  startup.dwFlags = STARTF_USESTDHANDLES;
  startup.hStdInput = childInputRead;
  startup.hStdOutput = childOutputWrite;
  startup.hStdError = childOutputWrite;
  PROCESS_INFORMATION process{};
  const BOOL created = CreateProcessW(nodePath.c_str(), command.data(), nullptr, nullptr, TRUE,
                                      CREATE_NO_WINDOW, nullptr, root.c_str(), &startup, &process);
  CloseHandle(childInputRead);
  CloseHandle(childOutputWrite);
  if (!created) {
    CloseHandle(g_childInput);
    CloseHandle(g_childOutput);
    g_childInput = nullptr;
    g_childOutput = nullptr;
    return false;
  }

  g_childProcess = process.hProcess;
  g_childThread = process.hThread;
  g_outputThread = std::thread(readChildOutput);
  return true;
}

std::wstring quoteArgument(const std::wstring& value) {
  return L"\"" + value + L"\"";
}

bool launchUpdater(const std::wstring& request) {
  const size_t separator = request.find(L'\t');
  if (separator == std::wstring::npos) return false;
  const std::filesystem::path archive(request.substr(0, separator));
  const std::wstring version = request.substr(separator + 1);
  const auto root = executableDirectory();
  const auto source = root / L"LymageUpdater.exe";
  if (!std::filesystem::is_regular_file(archive) || !std::filesystem::is_regular_file(source) || version.empty()) return false;
  wchar_t temporary[MAX_PATH]{};
  if (GetTempPathW(MAX_PATH, temporary) == 0) return false;
  const auto updater = std::filesystem::path(temporary) / (L"LymageUpdater-" + std::to_wstring(GetCurrentProcessId()) + L".exe");
  std::error_code error;
  std::filesystem::copy_file(source, updater, std::filesystem::copy_options::overwrite_existing, error);
  if (error) return false;
  std::wstring command = quoteArgument(updater.wstring()) + L" --archive " + quoteArgument(archive.wstring()) + L" --root " + quoteArgument(root.wstring()) + L" --wait-pid " + std::to_wstring(GetCurrentProcessId()) + L" --version " + quoteArgument(version);
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  PROCESS_INFORMATION process{};
  const BOOL created = CreateProcessW(updater.c_str(), command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, root.c_str(), &startup, &process);
  if (!created) return false;
  CloseHandle(process.hThread);
  CloseHandle(process.hProcess);
  return true;
}
void stopServer() {
  if (!g_childProcess) return;
  g_quitting.store(true);
  if (g_childInput) {
    constexpr char command[] = "shutdown\n";
    DWORD written = 0;
    WriteFile(g_childInput, command, sizeof(command) - 1, &written, nullptr);
    CloseHandle(g_childInput);
    g_childInput = nullptr;
  }
  if (WaitForSingleObject(g_childProcess, 60000) == WAIT_TIMEOUT) {
    TerminateProcess(g_childProcess, 1);
    WaitForSingleObject(g_childProcess, 2000);
  }
  if (g_childOutput) {
    CloseHandle(g_childOutput);
    g_childOutput = nullptr;
  }
  if (g_outputThread.joinable()) g_outputThread.join();
  CloseHandle(g_childThread);
  CloseHandle(g_childProcess);
  g_childThread = nullptr;
  g_childProcess = nullptr;
}

LRESULT CALLBACK windowProcedure(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
  if (message == g_taskbarCreated) {
    installTrayIcon();
    if (!g_url.empty()) updateTrayReady();
    return 0;
  }
  switch (message) {
    case WM_COMMAND:
      if (LOWORD(wParam) == kMenuOpen) openFrontend();
      if (LOWORD(wParam) == kMenuExit) PostMessageW(window, WM_CLOSE, 0, 0);
      return 0;
    case kTrayMessage: {
      const UINT event = LOWORD(lParam);
      if (event == WM_LBUTTONDBLCLK) openFrontend();
      if (event == WM_CONTEXTMENU || event == WM_RBUTTONUP) {
        POINT point{};
        GetCursorPos(&point);
        showTrayMenu(point);
      }
      return 0;
    }
    case kReadyMessage: {
      std::unique_ptr<std::wstring> url(reinterpret_cast<std::wstring*>(lParam));
      g_url = *url;
      updateTrayReady();
      openFrontend();
      return 0;
    }
    case kUpdateMessage: {
      std::unique_ptr<std::wstring> update(reinterpret_cast<std::wstring*>(lParam));
      g_quitting.store(true);
      stopServer();
      if (!launchUpdater(*update)) {
        MessageBoxW(window, L"Unable to start the Lymage updater.", kWindowTitle, MB_OK | MB_ICONERROR);
      }
      PostMessageW(window, WM_CLOSE, 0, 0);
      return 0;
    }
    case kFailureMessage:
      MessageBoxW(window,
                  L"Lymage 服务未能启动。请查看 %USERPROFILE%\\.albumvault\\desktop.log。",
                  kWindowTitle, MB_OK | MB_ICONERROR);
      PostMessageW(window, WM_CLOSE, 0, 0);
      return 0;
    case kOpenMessage:
      openFrontend();
      return 0;
    case kQuitMessage:
      PostMessageW(window, WM_CLOSE, 0, 0);
      return 0;
    case WM_CLOSE:
      stopServer();
      DestroyWindow(window);
      return 0;
    case WM_DESTROY:
      Shell_NotifyIconW(NIM_DELETE, &g_tray);
      PostQuitMessage(0);
      return 0;
    default:
      return DefWindowProcW(window, message, wParam, lParam);
  }
}

bool hasArgument(const wchar_t* argument) {
  return std::wstring(GetCommandLineW()).find(argument) != std::wstring::npos;
}

}  // namespace

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
  const bool quitOnly = hasArgument(L"--quit");
  HANDLE mutex = CreateMutexW(nullptr, FALSE, kMutexName);
  if (!mutex) return 1;
  if (GetLastError() == ERROR_ALREADY_EXISTS) {
    if (HWND existing = FindWindowW(kWindowClass, kWindowTitle)) {
      PostMessageW(existing, quitOnly ? kQuitMessage : kOpenMessage, 0, 0);
    }
    CloseHandle(mutex);
    return 0;
  }
  if (quitOnly) {
    CloseHandle(mutex);
    return 0;
  }

  g_taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
  WNDCLASSW windowClass{};
  windowClass.lpfnWndProc = windowProcedure;
  windowClass.hInstance = instance;
  windowClass.lpszClassName = kWindowClass;
  windowClass.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
  if (!RegisterClassW(&windowClass)) {
    CloseHandle(mutex);
    return 1;
  }

  g_window = CreateWindowExW(0, kWindowClass, kWindowTitle, 0, 0, 0, 0, 0, nullptr,
                             nullptr, instance, nullptr);
  if (!g_window) {
    CloseHandle(mutex);
    return 1;
  }
  installTrayIcon();
  if (!startServer()) {
    MessageBoxW(nullptr, L"无法启动 Lymage 服务，安装文件可能不完整。", kWindowTitle,
                MB_OK | MB_ICONERROR);
    DestroyWindow(g_window);
    CloseHandle(mutex);
    return 1;
  }

  MSG message{};
  while (GetMessageW(&message, nullptr, 0, 0) > 0) {
    TranslateMessage(&message);
    DispatchMessageW(&message);
  }
  CloseHandle(mutex);
  return static_cast<int>(message.wParam);
}
