<template>
  <div class="manage-page">
    <div class="page-head">
      <div>
        <h1>媒体库管理</h1>
        <p class="muted">管理媒体源与扫描状态，源文件始终保留在本地。</p>
      </div>
    </div>

    <section class="panel global-settings">
      <div>
        <h2>智能套图封面</h2>
        <p class="muted">
          按图片顺序查找第一张完整人脸，并生成更自然的 16:10 文件夹封面。识别完全在本机进行。
        </p>
      </div>
      <label class="switch-setting">
        <input
          v-model="smartFolderCoversEnabled"
          type="checkbox"
          :disabled="savingSmartCovers"
          @change="updateSmartCoverSetting"
        />
        <span>{{ smartFolderCoversEnabled ? '已开启' : '已关闭' }}</span>
      </label>
      <p
        v-if="smartCoverMessage"
        :class="smartCoverError ? 'error setting-message' : 'saved setting-message'"
        role="status"
      >
        {{ smartCoverMessage }}
      </p>
      <div
        v-if="smartFolderCoversEnabled && smartCoverProgress.totalFolders > 0"
        class="smart-cover-progress"
        role="status"
        aria-live="polite"
      >
        <div class="scan-state-head">
          <span>{{ smartCoverProgressLabel }}</span>
          <strong>{{ smartCoverProgressPercent }}%</strong>
        </div>
        <div class="progress-track">
          <span :style="{ width: `${smartCoverProgressPercent}%` }" />
        </div>
        <div class="smart-cover-metrics" aria-label="智能封面扫描统计">
          <span>新识别 <strong>{{ smartCoverProgress.analyzedImages }}</strong></span>
          <span>缓存复用 <strong>{{ smartCoverProgress.reusedAnalyses }}</strong></span>
          <span>子级继承 <strong>{{ smartCoverProgress.inheritedFolders }}</strong></span>
          <span>未变化跳过 <strong>{{ smartCoverProgress.skippedFolders }}</strong></span>
        </div>
      </div>
    </section>

    <section v-if="authManagement.localAccess" class="panel update-settings">
      <div class="update-copy">
        <h2>应用更新</h2>
        <p class="muted">当前版本 {{ updates.currentVersion }}。更新包会先在本机校验签名与完整性，再重启应用完成替换。</p>
        <p v-if="updates.latestVersion" class="update-version">
          {{ updates.state === 'idle' ? '已是最新版本' : `发现版本 ${updates.latestVersion}` }}
        </p>
        <p v-if="updates.notes" class="update-notes">{{ updates.notes }}</p>
        <p v-if="updateMessage" :class="updateError ? 'error setting-message' : 'saved setting-message'" role="status">
          {{ updateMessage }}
        </p>
      </div>
      <div class="actions update-actions">
        <button :disabled="updateBusy || updates.state === 'unsupported'" @click="checkForUpdates">
          {{ updateBusy && updates.state === 'checking' ? '正在检查…' : '检查更新' }}
        </button>
        <button
          v-if="updates.state === 'available'"
          class="primary"
          :disabled="updateBusy"
          @click="downloadUpdate"
        >
          {{ updateBusy ? '正在下载…' : '下载更新' }}
        </button>
        <button
          v-else-if="updates.state === 'ready'"
          class="primary"
          :disabled="updateBusy"
          @click="applyUpdate"
        >
          立即更新并重启
        </button>
      </div>
    </section>

    <section v-if="authManagement.localAccess" class="panel access-settings">
      <div>
        <h2>局域网访问账号</h2>
        <p class="muted">
          同一局域网内的其他设备必须使用此账号登录。本机访问无需登录；修改账号后，其他设备现有会话会立即失效。
        </p>
      </div>
      <form class="credential-form" @submit.prevent="saveCredentials">
        <label class="field">
          <span>用户名</span>
          <input v-model.trim="credentialUsername" maxlength="64" autocomplete="username" required />
        </label>
        <label class="field">
          <span>新密码</span>
          <input v-model="credentialPassword" type="password" minlength="8" maxlength="200" autocomplete="new-password" required />
        </label>
        <label class="field">
          <span>确认新密码</span>
          <input v-model="credentialConfirmation" type="password" minlength="8" maxlength="200" autocomplete="new-password" required />
        </label>
        <div class="credential-actions">
          <span :class="credentialError ? 'error' : 'saved'" role="status">{{ credentialMessage }}</span>
          <button class="primary" :disabled="savingCredentials">
            {{ savingCredentials ? '正在保存…' : authManagement.configured ? '更新登录账号' : '设置登录账号' }}
          </button>
        </div>
      </form>
    </section>

    <section class="panel add-library">
      <h2>添加媒体库</h2>
      <form class="create" @submit.prevent="createLibrary">
        <label class="field"
          ><span>名称</span><input v-model.trim="name" required placeholder="例如：摄影套图"
        /></label>
        <label class="field path-field"
          ><span>文件夹</span><input v-model.trim="root" required placeholder="请选择文件夹"
        /></label>
        <label class="checkbox">
          <input v-model="scanVideos" type="checkbox" />
          <span>扫描视频</span>
        </label>
        <div class="actions form-actions">
          <button type="button" @click="pickerOpen = true">选择文件夹</button>
          <button class="primary" :disabled="saving">
            {{ saving ? '正在添加…' : '添加媒体库' }}
          </button>
        </div>
      </form>
      <p v-if="error" class="error">{{ error }}</p>
    </section>

    <section class="libraries-section">
      <div class="section-heading row">
        <div class="heading-line">
          <h2>已连接媒体库</h2>
          <span>{{ libraries.length }} 个</span>
        </div>
        <button :disabled="savingSettings.size > 0" @click="loadLibraries">刷新</button>
      </div>
      <p v-if="loading" class="muted">正在加载…</p>
      <p v-else-if="libraries.length === 0" class="empty">尚未添加媒体库</p>
      <div class="library-list">
        <article v-for="library in libraries" :key="library.id" class="library">
          <div class="library-cover">
            <img
              v-if="library.coverMediaId"
              :src="libraryCoverUrl(library)"
              alt=""
              loading="lazy"
            />
            <div v-else class="library-cover-placeholder">媒体库</div>
          </div>
          <div class="library-summary">
            <h3>{{ library.name }}</h3>
            <p v-for="path in library.roots" :key="path" class="path">{{ path }}</p>
            <p class="status-line">
              <span :class="['status-dot', { active: isLibraryScanning(library.id) }]" />
              <span>{{ isLibraryScanning(library.id) ? '扫描中' : '已连接' }}</span>
            </p>
            <label class="checkbox setting">
              <input
                :checked="library.scanVideos"
                type="checkbox"
                :disabled="savingSettings.has(library.id)"
                @change="updateScanVideos(library, $event)"
              />
              <span>{{ library.scanVideos ? '扫描图片和视频' : '仅扫描图片' }}</span>
            </label>
            <p
              v-if="settingMessages[library.id]"
              :class="
                settingErrors.has(library.id) ? 'error setting-message' : 'saved setting-message'
              "
              role="status"
            >
              {{ settingMessages[library.id] }}
            </p>
          </div>
          <div v-if="isLibraryScanning(library.id)" class="scan-state">
            <div class="scan-state-head">
              <span>{{ libraryScanProgress(library.id) }}</span>
              <strong>{{ libraryScanPercent(library.id) }}%</strong>
            </div>
            <div class="progress-track">
              <span :style="{ width: `${libraryScanPercent(library.id)}%` }" />
            </div>
          </div>
          <div v-else class="library-stats">
            <span
              ><strong>{{ library.imageCount ?? 0 }}</strong> 张图片</span
            >
            <span
              ><strong>{{ library.videoCount ?? 0 }}</strong> 个视频</span
            >
          </div>
          <div class="actions row-actions">
            <RouterLink class="button" :to="`/browse/${library.id}`">浏览</RouterLink>
            <button :disabled="isLibraryScanning(library.id)" @click="scan(library.id)">
              {{ isLibraryScanning(library.id) ? '扫描中…' : '开始扫描' }}
            </button>
            <button class="danger" @click="removeLibrary(library)">移除配置</button>
          </div>
        </article>
      </div>
    </section>

    <DirectoryPicker :open="pickerOpen" @close="pickerOpen = false" @select="selectPath" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { apiRequest } from '../api.js';
import {
  createPollingCoordinator,
  updateItemById,
  videoPatch,
} from '../components/component-state.js';
import DirectoryPicker from '../components/DirectoryPicker.vue';
interface Library {
  id: number;
  name: string;
  roots: string[];
  scanVideos: boolean;
  coverMediaId?: number | null;
  coverMediaType?: 'image' | 'video' | null;
  imageCount?: number;
  videoCount?: number;
}
interface ScanJob {
  id: number;
  libraryId: number;
  status: 'queued' | 'running' | 'completed' | 'failed';
  totalFiles: number;
  scannedFiles: number;
  imageFiles: number;
  videoFiles: number;
  errorCount: number;
}
function libraryCoverUrl(library: Library): string {
  return library.coverMediaType === 'image'
    ? `/api/v1/libraries/${library.id}/cover?width=960&height=600`
    : `/api/v1/media/${library.coverMediaId}/thumbnail?width=960`;
}
interface SmartCoverProgress {
  status: 'idle' | 'running';
  processedFolders: number;
  totalFolders: number;
  currentLibraryId: number | null;
  analyzedImages: number;
  reusedAnalyses: number;
  inheritedFolders: number;
  skippedFolders: number;
}
interface AuthStatus {
  localAccess: boolean;
  requiresLogin: boolean;
  authenticated: boolean;
  configured: boolean;
  username: string | null;
}interface UpdateStatus {
  currentVersion: string;
  state: 'unsupported' | 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'applying' | 'error';
  latestVersion: string | null;
  notes: string | null;
  publishedAt: string | null;
  downloadSize: number | null;
  error: string | null;
}
const libraries = ref<Library[]>([]);
const scans = ref<ScanJob[]>([]);
const name = ref('');
const root = ref('');
const scanVideos = ref(false);
const error = ref('');
const loading = ref(false);
const saving = ref(false);
const scanning = ref<number | null>(null);
const savingSettings = ref(new Set<number>());
const settingErrors = ref(new Set<number>());
const settingMessages = ref<Record<number, string>>({});
const pickerOpen = ref(false);
const smartFolderCoversEnabled = ref(false);
const savingSmartCovers = ref(false);
const smartCoverMessage = ref('');
const smartCoverError = ref(false);
const smartCoverProgress = ref<SmartCoverProgress>({
  status: 'idle',
  processedFolders: 0,
  totalFolders: 0,
  currentLibraryId: null,
  analyzedImages: 0,
  reusedAnalyses: 0,
  inheritedFolders: 0,
  skippedFolders: 0,
});
const authManagement = ref<AuthStatus>({
  localAccess: false,
  requiresLogin: false,
  authenticated: true,
  configured: false,
  username: null,
});
const credentialUsername = ref('');
const credentialPassword = ref('');
const credentialConfirmation = ref('');
const savingCredentials = ref(false);
const credentialMessage = ref('');
const credentialError = ref(false);const updates = ref<UpdateStatus>({
  currentVersion: 'unknown',
  state: 'idle',
  latestVersion: null,
  notes: null,
  publishedAt: null,
  downloadSize: null,
  error: null,
});
const updateBusy = ref(false);
const updateMessage = ref('');
const updateError = ref(false);
let libraryRequestGeneration = 0;
const scanPolling = createPollingCoordinator({
  intervalMs: 800,
  maxPolls: 4500,
  maxConsecutiveErrors: 3,
});
const smartCoverPolling = createPollingCoordinator({
  intervalMs: 600,
  maxPolls: 7200,
  maxConsecutiveErrors: 3,
});
async function loadLibraries(): Promise<void> {
  const generation = ++libraryRequestGeneration;
  loading.value = true;
  try {
    const [result, browseResult] = await Promise.all([
      apiRequest<{ items: Library[] }>('/libraries'),
      apiRequest<{ items: Library[] }>('/browse/libraries'),
    ]);
    const summaries = new Map(browseResult.items.map((item) => [item.id, item]));
    if (generation === libraryRequestGeneration) {
      libraries.value = result.items.map((item) => ({ ...item, ...summaries.get(item.id) }));
    }
  } catch (reason) {
    if (generation === libraryRequestGeneration) error.value = message(reason);
  } finally {
    if (generation === libraryRequestGeneration) loading.value = false;
  }
}
async function loadScans(): Promise<void> {
  try {
    scans.value = await apiRequest<ScanJob[]>('/scan-jobs');
  } catch (reason) {
    error.value = message(reason);
  }
}
async function loadSettings(): Promise<void> {
  try {
    const settings = await apiRequest<{ smartFolderCoversEnabled: boolean }>('/settings');
    smartFolderCoversEnabled.value = settings.smartFolderCoversEnabled;
  } catch (reason) {
    smartCoverError.value = true;
    smartCoverMessage.value = message(reason);
  }
}
async function loadAuthManagement(): Promise<void> {
  try {
    authManagement.value = await apiRequest<AuthStatus>('/auth/status');
    credentialUsername.value = authManagement.value.username ?? '';
  } catch (reason) {
    credentialError.value = true;
    credentialMessage.value = message(reason);
  }
}

async function loadUpdateStatus(): Promise<void> {
  try {
    updates.value = await apiRequest<UpdateStatus>('/updates');
    updateError.value = updates.value.state === 'error' || updates.value.state === 'unsupported';
    updateMessage.value = updates.value.error ?? '';
  } catch (reason) {
    updateError.value = true;
    updateMessage.value = message(reason);
  }
}

async function checkForUpdates(): Promise<void> {
  updateBusy.value = true;
  updateMessage.value = '';
  updateError.value = false;
  try {
    updates.value = await apiRequest<UpdateStatus>('/updates/check', { method: 'POST' });
    updateError.value = updates.value.state === 'error' || updates.value.state === 'unsupported';
    updateMessage.value = updates.value.error ?? (updates.value.state === 'idle' ? '当前已是最新版本' : '发现新版本');
  } catch (reason) {
    updateError.value = true;
    updateMessage.value = message(reason);
  } finally {
    updateBusy.value = false;
  }
}

async function downloadUpdate(): Promise<void> {
  updateBusy.value = true;
  updateMessage.value = '';
  updateError.value = false;
  try {
    updates.value = await apiRequest<UpdateStatus>('/updates/download', { method: 'POST' });
    updateError.value = updates.value.state === 'error';
    updateMessage.value = updates.value.error ?? '更新已下载并验证，可以重启安装';
  } catch (reason) {
    updateError.value = true;
    updateMessage.value = message(reason);
  } finally {
    updateBusy.value = false;
  }
}

async function applyUpdate(): Promise<void> {
  if (!window.confirm('应用将关闭、完成更新并重新启动。是否继续？')) return;
  updateBusy.value = true;
  updateMessage.value = '正在准备更新…';
  updateError.value = false;
  try {
    updates.value = await apiRequest<UpdateStatus>('/updates/apply', { method: 'POST' });
    updateMessage.value = '应用正在重启并安装更新…';
  } catch (reason) {
    updateBusy.value = false;
    updateError.value = true;
    updateMessage.value = message(reason);
  }
}

async function saveCredentials(): Promise<void> {
  credentialMessage.value = '';
  credentialError.value = false;
  if (credentialPassword.value !== credentialConfirmation.value) {
    credentialError.value = true;
    credentialMessage.value = '两次输入的密码不一致';
    return;
  }
  savingCredentials.value = true;
  try {
    authManagement.value = await apiRequest<AuthStatus>('/auth/credentials', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: credentialUsername.value,
        password: credentialPassword.value,
      }),
    });
    credentialPassword.value = '';
    credentialConfirmation.value = '';
    credentialMessage.value = '局域网登录账号已保存，原有远程会话已退出';
  } catch (reason) {
    credentialError.value = true;
    credentialMessage.value = message(reason);
  } finally {
    savingCredentials.value = false;
  }
}
async function loadSmartCoverProgress(): Promise<void> {
  try {
    smartCoverProgress.value = await apiRequest<SmartCoverProgress>(
      '/settings/smart-cover-progress',
    );
    if (smartCoverProgress.value.status === 'running') void monitorSmartCoverProgress();
  } catch (reason) {
    smartCoverError.value = true;
    smartCoverMessage.value = message(reason);
  }
}
async function monitorSmartCoverProgress(): Promise<void> {
  if (smartCoverProgress.value.status !== 'running') return;
  const outcome = await smartCoverPolling.poll(
    (signal) => apiRequest<SmartCoverProgress>('/settings/smart-cover-progress', { signal }),
    (progress) => progress.status !== 'running',
    (progress) => {
      smartCoverProgress.value = progress;
    },
  );
  if (outcome === 'exhausted') {
    smartCoverError.value = true;
    smartCoverMessage.value = '智能封面进度查询已停止，请刷新页面查看最新状态。';
  }
}
const smartCoverProgressPercent = computed(() => {
  if (smartCoverProgress.value.totalFolders <= 0) return 0;
  return Math.min(
    100,
    Math.round(
      (smartCoverProgress.value.processedFolders / smartCoverProgress.value.totalFolders) * 100,
    ),
  );
});
const smartCoverProgressLabel = computed(() => {
  const progress = smartCoverProgress.value;
  if (progress.status === 'idle') {
    return `智能封面已完成 ${String(progress.processedFolders)}/${String(progress.totalFolders)} 个文件夹`;
  }
  const libraryName = libraries.value.find((item) => item.id === progress.currentLibraryId)?.name;
  return `正在生成智能封面 ${String(progress.processedFolders)}/${String(progress.totalFolders)} 个文件夹${libraryName ? ` · ${libraryName}` : ''}`;
});
async function updateSmartCoverSetting(): Promise<void> {
  const next = smartFolderCoversEnabled.value;
  savingSmartCovers.value = true;
  smartCoverMessage.value = '';
  smartCoverError.value = false;
  try {
    const settings = await apiRequest<{ smartFolderCoversEnabled: boolean }>('/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ smartFolderCoversEnabled: next }),
    });
    smartFolderCoversEnabled.value = settings.smartFolderCoversEnabled;
    smartCoverMessage.value = next
      ? '设置已保存，正在后台生成智能封面。'
      : '设置已保存，已恢复原有封面规则。';
    await loadSmartCoverProgress();
  } catch (reason) {
    smartFolderCoversEnabled.value = !next;
    smartCoverError.value = true;
    smartCoverMessage.value = message(reason);
  } finally {
    savingSmartCovers.value = false;
  }
}
function hasActiveScans(jobs: ScanJob[] = scans.value): boolean {
  return jobs.some((job) => job.status === 'queued' || job.status === 'running');
}
function isLibraryScanning(libraryId: number): boolean {
  return (
    scanning.value === libraryId ||
    scans.value.some(
      (job) => job.libraryId === libraryId && (job.status === 'queued' || job.status === 'running'),
    )
  );
}
function activeScan(libraryId: number): ScanJob | null {
  return (
    scans.value.find(
      (job) => job.libraryId === libraryId && (job.status === 'queued' || job.status === 'running'),
    ) ?? null
  );
}
function scanProgress(job: ScanJob): string {
  const active = job.status === 'queued' || job.status === 'running';
  if (active && job.scannedFiles === 0) {
    return job.totalFiles > 0
      ? `已发现 ${String(job.totalFiles)} 个媒体文件，正在继续读取…`
      : '正在读取媒体库目录…';
  }
  return `已扫描 ${String(job.scannedFiles)}/${String(job.totalFiles)} 个媒体文件`;
}
function libraryScanProgress(libraryId: number): string {
  const job = activeScan(libraryId);
  return job ? scanProgress(job) : '正在启动扫描…';
}
function libraryScanPercent(libraryId: number): number {
  const job = activeScan(libraryId);
  if (!job || job.totalFiles <= 0) return 0;
  return Math.min(100, Math.round((job.scannedFiles / job.totalFiles) * 100));
}
async function monitorActiveScans(): Promise<void> {
  if (!hasActiveScans()) return;
  const outcome = await scanPolling.poll(
    (signal) => apiRequest<ScanJob[]>('/scan-jobs', { signal }),
    (jobs) => !hasActiveScans(jobs),
    (jobs) => {
      scans.value = jobs;
    },
  );
  if (outcome === 'completed') {
    await loadLibraries();
    return;
  }
  if (outcome === 'exhausted') {
    window.alert('扫描状态查询已停止，请稍后刷新媒体库管理页。');
  }
}
async function createLibrary(): Promise<void> {
  saving.value = true;
  error.value = '';
  try {
    await apiRequest('/libraries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: name.value,
        type: 'album',
        roots: [root.value],
        scanVideos: scanVideos.value,
      }),
    });
    name.value = '';
    root.value = '';
    scanVideos.value = false;
    await loadLibraries();
  } catch (reason) {
    error.value = message(reason);
  } finally {
    saving.value = false;
  }
}
async function removeLibrary(library: Library): Promise<void> {
  if (!window.confirm(`移除“${library.name}”的配置吗？源文件不会被删除。`)) return;
  try {
    await apiRequest(`/libraries/${library.id}`, { method: 'DELETE' });
    await loadLibraries();
  } catch (reason) {
    window.alert(message(reason));
  }
}
async function updateScanVideos(library: Library, event: Event): Promise<void> {
  if (savingSettings.value.has(library.id)) return;
  const input = event.currentTarget as HTMLInputElement;
  const libraryId = library.id;
  const previous = library.scanVideos;
  const next = input.checked;
  libraryRequestGeneration++;
  loading.value = false;
  libraries.value = updateItemById(libraries.value, libraryId, (current) => ({
    ...current,
    scanVideos: next,
  }));
  savingSettings.value = new Set(savingSettings.value).add(libraryId);
  settingErrors.value = new Set(
    [...settingErrors.value].filter((savedLibraryId) => savedLibraryId !== libraryId),
  );
  settingMessages.value = { ...settingMessages.value, [libraryId]: '' };
  try {
    const updated = await apiRequest<Library>(`/libraries/${libraryId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(videoPatch(next)),
    });
    libraries.value = updateItemById(libraries.value, libraryId, (current) => ({
      ...current,
      scanVideos: updated.scanVideos ?? next,
    }));
    settingMessages.value = {
      ...settingMessages.value,
      [libraryId]: '设置已保存，重新扫描后生效',
    };
  } catch (reason) {
    libraries.value = updateItemById(libraries.value, libraryId, (current) => ({
      ...current,
      scanVideos: previous,
    }));
    settingErrors.value = new Set(settingErrors.value).add(libraryId);
    settingMessages.value = { ...settingMessages.value, [libraryId]: message(reason) };
  } finally {
    savingSettings.value = new Set(
      [...savingSettings.value].filter((savedLibraryId) => savedLibraryId !== libraryId),
    );
  }
}
async function scan(id: number): Promise<void> {
  if (isLibraryScanning(id)) {
    await monitorActiveScans();
    return;
  }
  scanning.value = id;
  try {
    const created = await apiRequest<ScanJob>('/scan-jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ libraryId: id }),
    });
    scans.value = [...scans.value.filter((job) => job.id !== created.id), created].sort(
      (left, right) => left.id - right.id,
    );
    await monitorActiveScans();
  } catch (reason) {
    window.alert(message(reason));
  } finally {
    scanning.value = null;
  }
}
function selectPath(path: string): void {
  root.value = path;
  pickerOpen.value = false;
}
function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
onMounted(() => {
  void Promise.all([
    loadLibraries(),
    loadScans(),
    loadSettings(),
    loadSmartCoverProgress(),
    loadAuthManagement(),
    loadUpdateStatus(),

  ]).then(() => monitorActiveScans());
});
onUnmounted(() => {
  scanPolling.dispose();
  smartCoverPolling.dispose();
});
</script>
<style scoped>
.manage-page {
  width: 100%;
  max-width: 1400px;
  margin-inline: auto;
}

.page-head {
  margin-bottom: 25px;
}

.page-head p {
  margin: 7px 0 0;
}

.update-settings {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 18px;
  padding: 20px;
}

.update-copy {
  min-width: 0;
}

.update-copy h2,
.update-copy p {
  margin: 0;
}

.update-copy p + p {
  margin-top: 7px;
}

.update-version {
  color: var(--text);
  font-weight: 700;
}

.update-notes {
  max-width: 760px;
  color: var(--muted);
  white-space: pre-line;
}

.update-actions {
  flex: none;
}
.add-library {
  padding: 20px;
  background: var(--surface);
}
.global-settings {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px 24px;
  margin-bottom: 18px;
  padding: 20px;
}
.access-settings {
  display: grid;
  gap: 18px;
  margin-bottom: 18px;
  padding: 20px;
}
.access-settings h2,
.access-settings p {
  margin: 0;
}
.access-settings p {
  margin-top: 6px;
}
.credential-form {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.credential-actions {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 16px;
}
.global-settings h2,
.global-settings p {
  margin: 0;
}
.global-settings p {
  margin-top: 6px;
}
.global-settings .setting-message {
  grid-column: 1 / -1;
  margin: 0;
}
.smart-cover-progress {
  grid-column: 1 / -1;
  display: grid;
  gap: 8px;
  padding-top: 4px;
}
.smart-cover-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 7px 16px;
  color: var(--muted);
  font-size: 12px;
}
.smart-cover-metrics strong {
  margin-left: 3px;
  color: var(--text);
  font-weight: 700;
}
.switch-setting {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  font-weight: 700;
}
.switch-setting input {
  width: 38px;
  height: 20px;
  accent-color: var(--accent);
}

.add-library h2 {
  margin-bottom: 16px;
}

.create {
  display: grid;
  grid-template-columns: minmax(160px, 0.6fr) minmax(260px, 1.4fr) auto auto;
  align-items: end;
  gap: 12px;
}

.path-field input {
  width: 100%;
}

.form-actions {
  flex-wrap: nowrap;
}

.libraries-section,
.scans-section {
  margin-top: 32px;
}

.section-heading {
  margin-bottom: 13px;
}

.section-heading h2 {
  margin: 0;
}

.heading-line {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.heading-line span {
  color: var(--muted);
  font-size: 12px;
}

.library-list {
  border-top: 1px solid var(--line);
}

.library {
  display: grid;
  grid-template-columns: 152px minmax(240px, 1.2fr) minmax(220px, 0.8fr) auto;
  align-items: center;
  gap: 20px;
  min-height: 132px;
  padding: 18px 0;
  border-bottom: 1px solid var(--line);
}

.library-cover {
  width: 152px;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  border-radius: 7px;
  background: var(--surface-2);
}

.library-cover img,
.library-cover-placeholder {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.library-cover-placeholder {
  display: grid;
  place-items: center;
  color: var(--muted);
  font-size: 12px;
}

.library-summary {
  min-width: 0;
}

.library h3 {
  margin: 0 0 5px;
}

.path {
  margin: 3px 0;
  color: var(--muted);
  font:
    12px ui-monospace,
    monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 10px 0 0;
  color: var(--muted);
  font-size: 12px;
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--success);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--success) 16%, transparent);
}

.status-dot.active {
  background: var(--accent);
  box-shadow:
    0 0 0 3px var(--accent-soft),
    0 0 12px var(--accent);
}

.library-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  color: var(--muted);
  font-size: 12px;
}

.library-stats strong {
  margin-right: 4px;
  color: var(--text);
  font-size: 15px;
}

.scan-state {
  display: grid;
  gap: 9px;
}

.scan-state-head {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  color: var(--muted);
  font-size: 12px;
}

.scan-state-head strong {
  color: var(--text);
  font-weight: 700;
}

.progress-track {
  height: 6px;
  overflow: hidden;
  border-radius: 99px;
  background: var(--surface-2);
}

.progress-track span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  box-shadow: 0 0 12px var(--accent-soft);
  transition: width 240ms ease;
}

.row-actions {
  justify-content: flex-end;
}

.checkbox {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.checkbox input {
  width: 16px;
  height: 16px;
  accent-color: var(--accent);
}

.setting {
  margin-top: 8px;
  color: var(--muted);
  font-size: 12px;
}
.setting-message {
  margin: 6px 0 0;
  font-size: 13px;
}
.saved {
  color: var(--success);
}

@media (max-width: 1000px) {
  .create {
    grid-template-columns: 1fr 1fr;
  }

  .form-actions {
    justify-content: flex-end;
  }

  .library {
    grid-template-columns: 124px minmax(0, 1fr);
  }

  .library-cover {
    width: 124px;
  }

  .library-stats,
  .scan-state,
  .library .row-actions {
    grid-column: 2;
  }
}

@media (max-width: 780px) {
  .global-settings {
    grid-template-columns: 1fr;
  }
  .update-settings {
    align-items: stretch;
    flex-direction: column;
  }

  .update-actions {
    justify-content: flex-start;
  }

  .credential-form {
    grid-template-columns: 1fr;
  }
  .credential-actions {
    align-items: stretch;
    flex-direction: column;
  }
  .create {
    grid-template-columns: 1fr;
  }

  .form-actions {
    justify-content: flex-start;
  }

  .library {
    grid-template-columns: 104px minmax(0, 1fr);
    gap: 13px;
  }

  .library-cover {
    width: 104px;
  }

  .library-stats,
  .scan-state,
  .library .row-actions {
    grid-column: 1 / -1;
    justify-content: flex-start;
  }
}
</style>
