<template>
  <div v-if="authLoading" class="auth-screen" aria-live="polite">
    <div class="login-card"><p>正在连接 Lymage…</p></div>
  </div>
  <div v-else-if="auth.requiresLogin && !auth.authenticated" class="auth-screen">
    <form class="login-card" @submit.prevent="login">
      <div>
        <h1>登录 <span class="wordmark wordmark-inline">Lymage</span></h1>
        <p v-if="auth.configured">此设备需要验证后才能访问私人影像库。</p>
        <p v-else>服务端尚未配置局域网账号，请先在运行 Lymage 的电脑上完成设置。</p>
      </div>
      <label class="login-field">
        <span>用户名</span>
        <input v-model.trim="loginUsername" autocomplete="username" :disabled="!auth.configured" required />
      </label>
      <label class="login-field">
        <span>密码</span>
        <input v-model="loginPassword" type="password" autocomplete="current-password" :disabled="!auth.configured" required />
      </label>
      <p v-if="loginError" class="login-error" role="alert">{{ loginError }}</p>
      <button class="login-submit" :disabled="!auth.configured || loggingIn">
        {{ loggingIn ? '正在登录…' : '登录' }}
      </button>
    </form>
  </div>
  <div v-else :class="['app-shell', { 'sidebar-collapsed': sidebarVisuallyCollapsed }]">
    <aside
      :class="['app-sidebar', { open: mobileNavOpen, collapsed: sidebarVisuallyCollapsed }]"
      aria-label="主导航"
    >
      <div class="sidebar-header">
        <RouterLink
          v-if="!sidebarVisuallyCollapsed"
          class="sidebar-brand"
          to="/browse"
          @click="mobileNavOpen = false"
        >
          <strong class="wordmark">Lymage</strong>
        </RouterLink>
      </div>

      <p v-if="!sidebarVisuallyCollapsed" class="nav-label">浏览</p>
      <nav class="nav-list">
        <RouterLink class="nav-item" to="/favorites" @click="mobileNavOpen = false">
          <span class="nav-icon" aria-hidden="true">♥</span>
          <span v-if="!sidebarVisuallyCollapsed">收藏</span>
        </RouterLink>
        <RouterLink class="nav-item" to="/browse" @click="mobileNavOpen = false">
          <span class="nav-icon">▦</span><span v-if="!sidebarVisuallyCollapsed">图库</span>
          <small v-if="!sidebarVisuallyCollapsed" class="nav-hint">总览</small>
        </RouterLink>
      </nav>

      <template v-if="folderRoute">
        <div v-if="!sidebarVisuallyCollapsed" class="sidebar-divider" />
        <p v-if="!sidebarVisuallyCollapsed" class="nav-label folder-label">同级文件夹</p>
        <nav v-if="!sidebarVisuallyCollapsed" class="folder-list">
          <RouterLink
            v-for="item in folderSiblings"
            :key="item.id"
            class="folder-item"
            :class="{ selected: item.id === selectedFolderId }"
            :to="`/browse/${item.libraryId}/folder/${item.id}`"
            @click="mobileNavOpen = false"
          >
            <span>{{ item.name }}</span><small>{{ item.mediaCount }}</small>
          </RouterLink>
        </nav>
      </template>

      <div class="sidebar-footer">
        <button v-if="auth.requiresLogin" class="nav-item sidebar-logout" type="button" @click="logout">
          <span class="nav-icon">↪</span><span v-if="!sidebarVisuallyCollapsed">退出登录</span>
        </button>
        <div class="sidebar-footer-row">
          <RouterLink class="nav-item" to="/manage" @click="mobileNavOpen = false">
            <span class="nav-icon">⚙</span
            ><span v-if="!sidebarVisuallyCollapsed">媒体库管理</span>
          </RouterLink>
          <button
            class="sidebar-toggle"
            type="button"
            :aria-label="sidebarToggleLabel"
            :title="sidebarToggleLabel"
            @click="toggleSidebar"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="4" y="5" width="16" height="14" rx="3" />
              <path d="M9.25 5v14" />
            </svg>
          </button>
        </div>
      </div>
    </aside>

    <div class="app-content">
      <header class="app-topbar">
        <button
          class="icon-button mobile-menu"
          type="button"
          aria-label="打开菜单"
          title="打开菜单"
          @click="mobileNavOpen = !mobileNavOpen"
        >
          ☰
        </button>
        <div class="topbar-spacer" />
        <form
          class="folder-search"
          role="search"
          @submit.prevent="openFirstSearchResult"
          @focusin="handleSearchFocus"
          @focusout="handleSearchBlur"
        >
          <svg class="search-icon" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4 4" />
          </svg>
          <input
            v-model="searchQuery"
            type="search"
            placeholder="搜索套图文件夹"
            aria-label="搜索套图文件夹"
            autocomplete="off"
            :aria-expanded="searchOpen"
            aria-controls="folder-search-results"
            @keydown.esc="closeSearch"
          />
          <div
            v-if="searchOpen"
            id="folder-search-results"
            class="search-results"
            role="listbox"
          >
            <p v-if="searchLoading" class="search-state">正在搜索…</p>
            <p v-else-if="searchError" class="search-state error">{{ searchError }}</p>
            <template v-else-if="searchResults.length">
              <RouterLink
                v-for="item in searchResults"
                :key="item.id"
                class="search-result"
                role="option"
                :to="`/browse/${item.libraryId}/folder/${item.id}`"
                @click="clearSearch"
              >
                <span>{{ item.name }}</span>
                <small>{{ item.mediaCount }} 个媒体</small>
              </RouterLink>
            </template>
            <p v-else-if="searchHasRun" class="search-state">没有找到匹配的套图文件夹</p>
          </div>
        </form>
        <button
          class="icon-button"
          type="button"
          :aria-label="theme === 'dark' ? '切换到白色主题' : '切换到黑色主题'"
          :title="theme === 'dark' ? '切换到白色主题' : '切换到黑色主题'"
          @click="toggleTheme"
        >
          {{ theme === 'dark' ? '☼' : '☾' }}
        </button>
      </header>
      <main class="app-main"><RouterView /></main>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router';
import { apiRequest } from './api.js';

type Theme = 'dark' | 'light';

const THEME_STORAGE_KEY = 'albumvault.theme';
const SIDEBAR_STORAGE_KEY = 'albumvault.sidebar.collapsed';
const MOBILE_BREAKPOINT = '(max-width: 780px)';
const route = useRoute();
const router = useRouter();
const mobileMediaQuery = window.matchMedia(MOBILE_BREAKPOINT);
const mobileNavOpen = ref(false);
const isMobileViewport = ref(mobileMediaQuery.matches);
const theme = ref<Theme>(readTheme());
const sidebarCollapsed = ref(readSidebarPreference());
const sidebarVisuallyCollapsed = computed(
  () => sidebarCollapsed.value && !isMobileViewport.value,
);
const sidebarToggleLabel = computed(() =>
  isMobileViewport.value
    ? '关闭菜单'
    : sidebarVisuallyCollapsed.value
      ? '展开侧栏'
      : '收起侧栏',
);
const folderSiblings = ref<SidebarFolder[]>([]);
const searchQuery = ref('');
const searchResults = ref<SearchFolder[]>([]);
const searchLoading = ref(false);
const searchHasRun = ref(false);
const searchError = ref('');
const searchFocused = ref(false);
const searchOpen = computed(() => searchFocused.value && searchQuery.value.trim().length > 0);
const folderRoute = computed(() => Boolean(route.params.folderId));
const selectedFolderId = computed(() => Number(route.params.folderId));
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searchController: AbortController | undefined;
let searchGeneration = 0;

interface SidebarFolder {
  id: number;
  libraryId: number;
  name: string;
  mediaCount: number;
}

interface SearchFolder {
  id: number;
  libraryId: number;
  name: string;
  mediaCount: number;
}

interface AuthStatus {
  localAccess: boolean;
  requiresLogin: boolean;
  authenticated: boolean;
  configured: boolean;
  username: string | null;
}

const auth = ref<AuthStatus>({
  localAccess: false,
  requiresLogin: true,
  authenticated: false,
  configured: false,
  username: null,
});
const authLoading = ref(true);
const loginUsername = ref('');
const loginPassword = ref('');
const loginError = ref('');
const loggingIn = ref(false);

async function loadAuthStatus(): Promise<void> {
  try {
    auth.value = await apiRequest<AuthStatus>('/auth/status');
    if (auth.value.username) loginUsername.value = auth.value.username;
  } catch (reason) {
    loginError.value = reason instanceof Error ? reason.message : String(reason);
  } finally {
    authLoading.value = false;
  }
}

async function login(): Promise<void> {
  loggingIn.value = true;
  loginError.value = '';
  try {
    auth.value = await apiRequest<AuthStatus>('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: loginUsername.value, password: loginPassword.value }),
    });
    loginPassword.value = '';
  } catch (reason) {
    loginError.value = reason instanceof Error ? reason.message : String(reason);
  } finally {
    loggingIn.value = false;
  }
}

async function logout(): Promise<void> {
  await apiRequest('/auth/logout', { method: 'POST' });
  auth.value = await apiRequest<AuthStatus>('/auth/status');
  mobileNavOpen.value = false;
}

function handleAuthRequired(): void {
  if (auth.value.requiresLogin) auth.value = { ...auth.value, authenticated: false };
}

function readTheme(): Theme {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function applyTheme(value: Theme): void {
  document.documentElement.dataset.theme = value;
}

function toggleTheme(): void {
  theme.value = theme.value === 'dark' ? 'light' : 'dark';
  applyTheme(theme.value);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme.value);
  } catch {
    /* The selected theme remains active for this session. */
  }
}

function readSidebarPreference(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function toggleSidebar(): void {
  if (isMobileViewport.value) {
    mobileNavOpen.value = false;
    return;
  }
  sidebarCollapsed.value = !sidebarCollapsed.value;
  try {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(sidebarCollapsed.value));
  } catch {
    /* The preference remains active for this page session. */
  }
}

function handleViewportChange(event: MediaQueryListEvent): void {
  isMobileViewport.value = event.matches;
  mobileNavOpen.value = false;
}

async function loadFolderSiblings(folderId: string | undefined): Promise<void> {
  if (!folderId) {
    folderSiblings.value = [];
    return;
  }
  try {
    const result = await apiRequest<{ items: SidebarFolder[] }>(`/folders/${folderId}/siblings`);
    if (String(route.params.folderId ?? '') === folderId) folderSiblings.value = result.items;
  } catch {
    folderSiblings.value = [];
  }
}

function resetSearchResults(): void {
  searchController?.abort();
  searchController = undefined;
  searchGeneration++;
  searchResults.value = [];
  searchLoading.value = false;
  searchHasRun.value = false;
  searchError.value = '';
}

async function runSearch(query: string): Promise<void> {
  const generation = ++searchGeneration;
  searchController?.abort();
  const controller = new AbortController();
  searchController = controller;
  searchLoading.value = true;
  searchError.value = '';
  try {
    const result = await apiRequest<{ items: SearchFolder[] }>(
      `/folders/search?query=${encodeURIComponent(query)}&limit=10`,
      { signal: controller.signal },
    );
    if (generation === searchGeneration) {
      searchResults.value = result.items;
      searchHasRun.value = true;
    }
  } catch (reason) {
    if (generation === searchGeneration && (reason as Error).name !== 'AbortError') {
      searchResults.value = [];
      searchHasRun.value = true;
      searchError.value = '搜索失败，请稍后重试';
    }
  } finally {
    if (generation === searchGeneration) searchLoading.value = false;
  }
}

function handleSearchFocus(): void {
  searchFocused.value = true;
}

function handleSearchBlur(event: FocusEvent): void {
  const form = event.currentTarget as HTMLElement;
  if (!form.contains(event.relatedTarget as Node | null)) searchFocused.value = false;
}

function closeSearch(): void {
  searchFocused.value = false;
}

function clearSearch(): void {
  searchQuery.value = '';
  searchFocused.value = false;
}

async function openFirstSearchResult(): Promise<void> {
  const first = searchResults.value[0];
  if (!first) return;
  clearSearch();
  await router.push(`/browse/${first.libraryId}/folder/${first.id}`);
}

watch(searchQuery, (value) => {
  if (searchTimer) clearTimeout(searchTimer);
  searchController?.abort();
  searchGeneration++;
  const query = value.trim();
  if (!query) {
    resetSearchResults();
    return;
  }
  searchLoading.value = true;
  searchHasRun.value = false;
  searchError.value = '';
  searchTimer = setTimeout(() => {
    void runSearch(query);
  }, 250);
});

watch(
  () => route.params.folderId,
  (folderId) => {
    void loadFolderSiblings(folderId ? String(folderId) : undefined);
  },
  { immediate: true },
);

onMounted(() => {
  applyTheme(theme.value);
  mobileMediaQuery.addEventListener('change', handleViewportChange);
  window.addEventListener('albumvault-auth-required', handleAuthRequired);
  void loadAuthStatus();
});

onBeforeUnmount(() => {
  mobileMediaQuery.removeEventListener('change', handleViewportChange);
  window.removeEventListener('albumvault-auth-required', handleAuthRequired);
  if (searchTimer) clearTimeout(searchTimer);
  searchController?.abort();
});
</script>

<style>
.auth-screen {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 24px;
  background:
    radial-gradient(circle at 50% 10%, var(--accent-soft), transparent 38%),
    var(--bg);
}

.login-card {
  width: min(100%, 420px);
  display: grid;
  gap: 20px;
  padding: 32px;
  border: 1px solid var(--line);
  border-radius: 24px;
  background: var(--surface);
  box-shadow: var(--shadow);
}

.login-card h1,
.login-card p {
  margin: 0;
}

.login-card p {
  margin-top: 8px;
  color: var(--muted);
  line-height: 1.6;
}

.login-field {
  display: grid;
  gap: 8px;
  font-weight: 700;
}

.login-field input {
  min-width: 0;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  color: var(--text);
  background: var(--surface-2);
  font: inherit;
}

.login-field input:focus {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.login-submit {
  min-height: 44px;
  border: 0;
  border-radius: 12px;
  color: #201425;
  background: var(--accent);
  font: inherit;
  font-weight: 800;
  cursor: pointer;
}

.login-submit:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.login-error {
  color: var(--danger) !important;
}

.sidebar-logout {
  width: 100%;
  border: 0;
  color: var(--muted);
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

:root {
  color-scheme: dark;
  --bg: #09090a;
  --rail: #111113;
  --rail-soft: #18181b;
  --surface: #171719;
  --surface-2: #1d1d20;
  --surface-hover: #242429;
  --text: #f6f4f7;
  --muted: #9f9aa3;
  --faint: #6c6870;
  --line: #2b2a2e;
  --accent: #d694ff;
  --accent-strong: #e7b8ff;
  --accent-soft: rgb(214 148 255 / 16%);
  --success: #63d5a3;
  --warning: #ffd86a;
  --danger: #ff7b88;
  --shadow: 0 18px 46px rgb(0 0 0 / 24%);
  --sidebar-width: clamp(260px, 15vw, 370px);
  color: var(--text);
  background: var(--bg);
  font-family: 'Segoe UI Variable', 'Noto Sans SC', 'Microsoft YaHei UI', sans-serif;
  font-synthesis: none;
}

:root[data-theme='light'] {
  color-scheme: light;
  --bg: #faf8fc;
  --rail: #ffffff;
  --rail-soft: #f6eef9;
  --surface: #ffffff;
  --surface-2: #f5ecf9;
  --surface-hover: #f0e3f6;
  --text: #211c24;
  --muted: #706977;
  --faint: #99919f;
  --line: #e5dce8;
  --accent: #d477ff;
  --accent-strong: #913eb9;
  --accent-soft: rgb(212 119 255 / 16%);
  --success: #2d9a70;
  --warning: #b27a09;
  --danger: #c94b5a;
  --shadow: 0 14px 36px rgb(25 37 48 / 10%);
}

* {
  box-sizing: border-box;
}

html,
body,
#app {
  min-height: 100%;
  margin: 0;
}

body {
  overflow-x: hidden;
  color: var(--text);
  background: var(--bg);
  font-size: 14px;
  letter-spacing: 0;
}

button,
input {
  color: inherit;
  font: inherit;
  letter-spacing: 0;
}

button,
.button {
  min-height: 38px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 0 13px;
  border: 1px solid var(--line);
  border-radius: 7px;
  color: inherit;
  background: var(--surface);
  cursor: pointer;
  text-decoration: none;
}

button:hover,
.button:hover {
  background: var(--surface-hover);
}

button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.primary {
  color: #160b1c;
  border-color: transparent;
  background: var(--accent);
  font-weight: 700;
}

.primary:hover {
  background: var(--accent-strong);
}

.danger {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 34%, var(--line));
}

.app-shell {
  min-height: 100vh;
  display: grid;
  grid-template-columns: var(--sidebar-width) minmax(0, 1fr);
}

.app-shell.sidebar-collapsed {
  grid-template-columns: 54px minmax(0, 1fr);
}

.app-sidebar {
  position: sticky;
  top: 0;
  z-index: 30;
  height: 100vh;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 14px;
  border-right: 1px solid var(--line);
  background: var(--rail);
}

.sidebar-header {
  min-width: 0;
  margin-bottom: 16px;
}

.sidebar-brand {
  min-width: 0;
  min-height: 44px;
  display: flex;
  align-items: center;
  padding: 4px 8px;
  color: inherit;
  text-decoration: none;
}

.sidebar-brand .wordmark {
  font-size: 27px !important;
}

.sidebar-toggle {
  flex: none;
  width: 34px;
  min-height: 34px;
  padding: 0;
  border-color: transparent;
  border-radius: 10px;
  color: var(--muted);
  background: transparent;
}

.sidebar-toggle:hover {
  color: var(--text);
  background: var(--rail-soft);
}

.sidebar-toggle svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.5;
}

.app-sidebar.collapsed {
  padding-inline: 9px;
}

.app-sidebar.collapsed .sidebar-header {
  display: none;
}

.app-sidebar.collapsed .nav-item {
  grid-template-columns: 1fr;
  padding: 0;
  justify-items: center;
}

.brand {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 3px 8px 24px;
  color: inherit;
  text-decoration: none;
}

.brand-copy {
  display: grid;
  gap: 2px;
}

.brand-copy strong {
  font-size: 15px;
  font-weight: 720;
}

.wordmark {
  display: inline-block;
  color: var(--text);
  font-family: 'Palatino Linotype', 'Book Antiqua', Georgia, serif;
  font-size: 22px !important;
  font-style: italic;
  font-weight: 700 !important;
  letter-spacing: -0.055em;
  line-height: 1;
  transform: skewX(-4deg);
}

.wordmark-inline {
  margin-left: 3px;
  font-size: 34px !important;
  vertical-align: -2px;
}

.brand-copy small,
.nav-label {
  color: var(--muted);
  font-size: 11px;
}

.nav-label {
  margin: 10px 10px 7px;
  font-weight: 650;
}

.nav-list {
  display: grid;
  gap: 3px;
}

.folder-list {
  display: grid;
  gap: 3px;
  min-width: 0;
  max-height: calc(100vh - 160px);
  overflow-y: auto;
  padding-right: 2px;
}

.sidebar-divider {
  height: 1px;
  margin: 18px 0 10px;
  background: var(--line);
}

.folder-label {
  margin-top: 0;
}

.folder-item {
  min-width: 0;
  min-height: 40px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  border-radius: 7px;
  color: var(--muted);
  text-decoration: none;
}

.folder-item span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.folder-item small {
  color: var(--faint);
  font-size: 11px;
}

.folder-item:hover,
.folder-item.selected {
  color: var(--text);
  background: var(--accent-soft);
}

.nav-item {
  position: relative;
  min-width: 0;
  min-height: 40px;
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 0 10px;
  border-radius: 7px;
  color: var(--muted);
  text-decoration: none;
}

.nav-item:hover {
  color: var(--text);
  background: var(--rail-soft);
}

.nav-item.router-link-active {
  color: var(--text);
  background: var(--accent-soft);
}

.nav-item.router-link-active::before {
  position: absolute;
  top: 9px;
  bottom: 9px;
  left: -14px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--accent);
  content: '';
}

:root[data-theme='dark'] .nav-item.router-link-active::before {
  box-shadow: 0 0 13px rgb(214 148 255 / 32%);
}

.nav-icon {
  color: var(--accent-strong);
  font-size: 17px;
  text-align: center;
}

.nav-item small {
  color: var(--faint);
  font-size: 11px;
}

.nav-item .nav-hint {
  padding: 2px 6px;
  border: 1px solid color-mix(in srgb, var(--accent) 16%, var(--line));
  border-radius: 999px;
  color: color-mix(in srgb, var(--accent) 70%, var(--muted));
  background: color-mix(in srgb, var(--accent-soft) 48%, transparent);
  font-size: 10px;
  letter-spacing: 0.04em;
}

.sidebar-footer {
  margin-top: auto;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.sidebar-footer-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.sidebar-footer-row .nav-item {
  flex: 1;
}

.app-sidebar.collapsed .sidebar-footer-row {
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.app-sidebar.collapsed .sidebar-footer-row .nav-item {
  flex: none;
  width: 34px;
  min-height: 34px;
  border-radius: 10px;
}

.app-sidebar.collapsed .sidebar-footer-row .nav-item.router-link-active {
  background: var(--rail-soft);
}

.app-sidebar.collapsed .sidebar-footer-row .nav-item.router-link-active::before {
  display: none;
}

.app-content {
  min-width: 0;
}

.app-topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  height: 68px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 20px;
  border-bottom: 1px solid var(--line);
  background: color-mix(in srgb, var(--bg) 91%, transparent);
  backdrop-filter: blur(18px);
}

.topbar-spacer {
  flex: 1;
}

.folder-search {
  position: relative;
  width: clamp(220px, 28vw, 380px);
  min-width: 0;
}

.folder-search input {
  width: 100%;
  height: 38px;
  padding: 0 34px 0 36px;
  border: 1px solid var(--line);
  border-radius: 7px;
  color: var(--text);
  background: var(--surface);
  outline: 0;
}

.folder-search input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.folder-search input::placeholder {
  color: var(--faint);
}

.folder-search input::-webkit-search-cancel-button {
  cursor: pointer;
}

.search-icon {
  position: absolute;
  top: 10px;
  left: 11px;
  z-index: 1;
  width: 18px;
  height: 18px;
  fill: none;
  stroke: var(--muted);
  stroke-linecap: round;
  stroke-width: 1.8;
  pointer-events: none;
}

.search-results {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 50;
  width: min(440px, calc(100vw - 24px));
  max-height: min(480px, calc(100vh - 90px));
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
  box-shadow: var(--shadow);
}

.search-result {
  min-width: 0;
  min-height: 48px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 7px 10px;
  border-radius: 6px;
  color: inherit;
  text-decoration: none;
}

.search-result:hover,
.search-result:focus-visible {
  background: var(--accent-soft);
  outline: 0;
}

.search-result span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-result small,
.search-state {
  color: var(--muted);
  font-size: 12px;
}

.search-state {
  margin: 0;
  padding: 16px 10px;
  text-align: center;
}

.icon-button {
  width: 38px;
  padding: 0;
}

.mobile-menu {
  display: none;
}

.app-main {
  width: 100%;
  min-height: calc(100vh - 68px);
  padding: 26px 20px 44px;
}

h1,
h2,
h3,
p {
  margin-top: 0;
}

h1 {
  margin-bottom: 0;
  font-size: 28px;
  line-height: 1.2;
  font-weight: 720;
}

h2 {
  font-size: 17px;
  font-weight: 690;
}

h3 {
  font-size: 15px;
  font-weight: 680;
}

.panel {
  margin-bottom: 20px;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface);
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.muted {
  color: var(--muted);
}

.error {
  color: var(--danger);
}

.empty {
  padding: 28px 0;
  color: var(--muted);
  text-align: center;
}

.field {
  display: grid;
  gap: 6px;
}

.field input {
  min-width: 240px;
  min-height: 40px;
  padding: 0 11px;
  border: 1px solid var(--line);
  border-radius: 7px;
  color: var(--text);
  background: var(--surface-2);
  outline: 0;
}

.field input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.breadcrumbs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 18px;
}

.breadcrumbs a {
  color: var(--accent-strong);
  text-decoration: none;
}

@media (max-width: 780px) {
  .app-shell {
    grid-template-columns: 1fr;
  }

  .app-shell.sidebar-collapsed {
    grid-template-columns: 1fr;
  }

  .app-sidebar {
    position: fixed;
    width: min(var(--sidebar-width), calc(100vw - 24px));
    transform: translateX(-100%);
    transition: transform 180ms ease;
    box-shadow: var(--shadow);
  }

  .app-sidebar.collapsed {
    width: 54px;
  }

  .app-sidebar.open {
    transform: translateX(0);
  }

  .mobile-menu {
    display: inline-flex;
  }

  .app-topbar {
    padding-inline: 12px;
  }

  .topbar-spacer {
    display: none;
  }

  .folder-search {
    width: auto;
    flex: 1;
  }

  .app-main {
    padding: 20px 12px 30px;
  }

  .row {
    align-items: flex-start;
  }
}
</style>
