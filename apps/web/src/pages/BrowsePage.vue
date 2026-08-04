<template>
  <p v-if="error" class="state-message error">{{ error }}</p>
  <p v-if="loading" class="state-message muted">正在加载…</p>

  <section v-if="mode === 'landing' && !loading" class="landing-view">
    <div class="page-head">
      <div>
        <h1>图库</h1>
        <p class="muted">选择一个媒体库继续浏览。</p>
      </div>
    </div>
    <p v-if="libraries.length === 0" class="empty">暂无可浏览的媒体库，请先在管理页添加并扫描。</p>
    <div class="library-grid">
      <RouterLink
        v-for="(library, index) in libraries"
        :key="library.id"
        class="library-card"
        :to="`/browse/${library.id}`"
      >
        <div class="library-cover">
          <span
            v-if="library.coverMediaId && !failedLibraryCovers.has(library.id)"
            class="library-cover-skeleton"
            :class="{ hidden: loadedLibraryCovers.has(library.id) }"
            aria-hidden="true"
          />
          <img
            v-if="library.coverMediaId && !failedLibraryCovers.has(library.id)"
            :class="{ loaded: loadedLibraryCovers.has(library.id) }"
            :src="libraryCoverUrl(library)"
            alt=""
            :loading="index < 3 ? 'eager' : 'lazy'"
            :fetchpriority="index === 0 ? 'high' : 'auto'"
            decoding="async"
            @load="loadedLibraryCovers.add(library.id)"
            @error="failedLibraryCovers.add(library.id)"
          />
          <div v-else class="library-placeholder">暂无封面</div>
          <span v-if="library.coverMediaType === 'video'" class="media-badge">视频</span>
        </div>
        <div class="library-copy">
          <div>
            <strong>{{ library.name }}</strong>
            <span>{{ library.imageCount }} 张图片 · {{ library.videoCount }} 个视频</span>
          </div>
          <span class="library-arrow" aria-hidden="true">→</span>
        </div>
      </RouterLink>
    </div>
  </section>

  <section
    v-if="mode !== 'landing' && !loading"
    :class="[
      'browser',
    ]"
  >
    <div class="content">
      <div class="browser-toolbar">
        <RouterLink
          v-if="backTarget"
          class="back-button button"
          :to="backTarget"
          :aria-label="backLabel"
          :title="backLabel"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
        </RouterLink>
        <div class="toolbar-context">
          <h1>{{ folder?.name ?? '套图文件夹' }}</h1>
          <div v-if="folder?.breadcrumb?.length" class="folder-breadcrumbs toolbar-breadcrumbs">
            <RouterLink to="/browse">图库</RouterLink>
            <template v-for="crumb in folder.breadcrumb" :key="crumb.id">
              <span>/</span>
              <RouterLink :to="`/browse/${folder.libraryId}/folder/${crumb.id}`">
                {{ crumb.name }}
              </RouterLink>
            </template>
          </div>
        </div>
      </div>
      <div v-if="folder" class="folder-heading row">
        <p class="muted">
          {{ folder.directImageCount }} 张直属图片 · {{ folder.directVideoCount }} 个直属视频 ·
          {{ folder.childFolderCount }} 个子文件夹
        </p>
        <div class="folder-actions">
          <button
            v-if="folder.directImageCount > 0 && favoriteStatus"
            class="folder-favorite"
            :class="{ active: favoriteStatus.allFavorited }"
            :disabled="favoriteChanging"
            @click="toggleFolderFavorite"
          >
            <span aria-hidden="true">{{ favoriteStatus.allFavorited ? '♥' : '♡' }}</span>
            {{ favoriteChanging ? '处理中…' : favoriteStatus.allFavorited ? '取消收藏整套' : '收藏整套' }}
          </button>
          <button
            v-if="folder.childFolderCount === 0 && folder.canTrash === true"
            class="danger"
            @click="removeFolder"
          >
            删除此文件夹
          </button>
        </div>
      </div>
      <div v-else class="folder-heading">
        <p class="muted">{{ children.length }} 个文件夹</p>
      </div>
      <section v-if="children.length" class="folder-section">
        <div v-if="folder" class="section-heading">
          <h2>子文件夹</h2>
          <span>{{ children.length }} 个</span>
        </div>
        <FolderCardGrid :folders="children" />
      </section>
      <p v-else-if="!folder || folder.directMediaCount === 0" class="empty">这个位置没有内容</p>
      <MediaMasonry
        v-if="folder && folder.directMediaCount > 0"
        :key="mediaReloadKey"
        :folder-id="folder.id"
        @changed="handleMediaChanged"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { apiRequest } from '../api.js';
import {
  browserMode,
  folderMediaSummary,
  folderReloadIsCurrent,
  routeLoadIsCurrent,
  singleChildFolderTarget,
} from '../components/component-state.js';
import FolderCardGrid from '../components/FolderCardGrid.vue';
import MediaMasonry from '../components/MediaMasonry.vue';
import { createBrowseViewCache } from '../browse-view-cache.js';
interface Library {
  id: number;
  name: string;
  imageCount: number;
  videoCount: number;
  mediaCount: number;
  coverMediaId: number | null;
  coverMediaType: 'image' | 'video' | null;
}
function libraryCoverUrl(library: Library): string {
  return library.coverMediaType === 'image'
    ? `/api/v1/libraries/${library.id}/cover?width=720&height=450`
    : `/api/v1/media/${library.coverMediaId}/thumbnail?width=720`;
}
interface Folder {
  id: number;
  libraryId: number;
  libraryRootId: number;
  parentId: number | null;
  name: string;
  directImageCount: number;
  directVideoCount: number;
  directMediaCount: number;
  imageCount: number;
  videoCount: number;
  mediaCount: number;
  childFolderCount: number;
  coverMediaId: number | null;
  coverMediaType: 'image' | 'video' | null;
  canTrash?: boolean;
  breadcrumb?: { id: number; name: string }[];
}
interface FolderFavoriteStatus {
  folderId: number;
  totalImages: number;
  favoriteImages: number;
  allFavorited: boolean;
}
interface BrowseViewSnapshot {
  libraries: Library[];
  folder: Folder | null;
  favoriteStatus: FolderFavoriteStatus | null;
  children: Folder[];
  siblings: { items: Folder[]; selectedId: number } | null;
}
const route = useRoute();
const router = useRouter();
const libraries = ref<Library[]>([]);
const failedLibraryCovers = reactive(new Set<number>());
const loadedLibraryCovers = reactive(new Set<number>());
const folder = ref<Folder | null>(null);
const favoriteStatus = ref<FolderFavoriteStatus | null>(null);
const favoriteChanging = ref(false);
const mediaReloadKey = ref(0);
const children = ref<Folder[]>([]);
const siblings = ref<{ items: Folder[]; selectedId: number } | null>(null);
const loading = ref(false);
const error = ref('');
let controller: AbortController | null = null;
let loadGeneration = 0;
const browseViewCache = createBrowseViewCache<BrowseViewSnapshot>();
const mode = computed(() => browserMode(route.params));
const backTarget = computed(() => {
  if (mode.value === 'library') return '/browse';
  if (!folder.value) return null;
  return folder.value.parentId
    ? `/browse/${folder.value.libraryId}/folder/${folder.value.parentId}?skipAutoEntry=1`
    : `/browse/${folder.value.libraryId}?skipAutoEntry=1`;
});
const backLabel = computed(() => (mode.value === 'library' ? '返回图库' : '返回上一级'));
async function request<T>(path: string, signal: AbortSignal): Promise<T> {
  return apiRequest<T>(path, { signal });
}
async function allFolders(path: string, signal: AbortSignal): Promise<Folder[]> {
  const result: Folder[] = [];
  let cursor: string | null = null;
  do {
    const suffix: string = cursor
      ? `?limit=200&cursor=${encodeURIComponent(cursor)}`
      : '?limit=200';
    const page: { items: Folder[]; nextCursor: string | null } = await request(
      `${path}${suffix}`,
      signal,
    );
    result.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return result;
}
async function load(): Promise<void> {
  const generation = ++loadGeneration;
  controller?.abort();
  const localController = new AbortController();
  controller = localController;
  const loadMode = mode.value;
  const libraryId = String(route.params.libraryId ?? '');
  const folderId = Number(route.params.folderId);
  const routeKey = route.fullPath;
  const skipAutoEntry = route.query.skipAutoEntry === '1';
  const cached = browseViewCache.read(routeKey);
  loading.value = cached === undefined;
  error.value = '';
  if (cached) {
    libraries.value = cached.libraries;
    folder.value = cached.folder;
    favoriteStatus.value = cached.favoriteStatus;
    children.value = cached.children;
    siblings.value = cached.siblings;
  } else {
    libraries.value = [];
    folder.value = null;
    favoriteStatus.value = null;
    children.value = [];
    siblings.value = null;
  }
  try {
    if (loadMode === 'landing') {
      const items = (
        await request<{ items: Library[] }>('/browse/libraries', localController.signal)
      ).items;
      if (routeLoadIsCurrent(generation, loadGeneration)) libraries.value = items;
    } else if (loadMode === 'library') {
      const items = await allFolders(`/libraries/${libraryId}/top-folders`, localController.signal);
      if (routeLoadIsCurrent(generation, loadGeneration)) {
        const targetFolderId = singleChildFolderTarget(items, null);
        if (!skipAutoEntry && targetFolderId !== null) {
          await router.replace(`/browse/${libraryId}/folder/${targetFolderId}`);
          return;
        }
        children.value = items;
      }
    } else {
      const [detail, siblingList, childList, loadedFavoriteStatus] = await Promise.all([
        request<Folder & { breadcrumb: { id: number; name: string }[] }>(
          `/folders/${folderId}`,
          localController.signal,
        ),
        request<{ items: Folder[]; selectedId: number }>(
          `/folders/${folderId}/siblings`,
          localController.signal,
        ),
        allFolders(`/folders/${folderId}/children`, localController.signal),
        request<FolderFavoriteStatus>(
          `/folders/${folderId}/favorite`,
          localController.signal,
        ),
      ]);
      if (routeLoadIsCurrent(generation, loadGeneration)) {
        const targetFolderId = singleChildFolderTarget(childList, detail.directMediaCount);
        if (!skipAutoEntry && targetFolderId !== null) {
          await router.replace(`/browse/${detail.libraryId}/folder/${targetFolderId}`);
          return;
        }
        folder.value = detail;
        favoriteStatus.value = loadedFavoriteStatus;
        siblings.value = siblingList;
        children.value = childList;
      }
    }
    if (routeLoadIsCurrent(generation, loadGeneration)) {
      browseViewCache.write(routeKey, {
        libraries: libraries.value,
        folder: folder.value,
        favoriteStatus: favoriteStatus.value,
        children: children.value,
        siblings: siblings.value,
      });
    }
  } catch (reason) {
    if (routeLoadIsCurrent(generation, loadGeneration) && (reason as Error).name !== 'AbortError') {
      error.value = message(reason);
    }
  } finally {
    if (routeLoadIsCurrent(generation, loadGeneration)) loading.value = false;
  }
}
async function reloadDetail(): Promise<void> {
  if (!folder.value) return;
  const requestedFolderId = folder.value.id;
  const startedGeneration = loadGeneration;
  try {
    const detail = await apiRequest<Folder & { breadcrumb: { id: number; name: string }[] }>(
      `/folders/${requestedFolderId}`,
    );
    if (
      folderReloadIsCurrent({
        startedGeneration,
        currentGeneration: loadGeneration,
        requestedFolderId,
        routeFolderId: Number(route.params.folderId),
        currentFolderId: folder.value?.id ?? null,
      })
    ) {
      folder.value = detail;
    }
  } catch {
    /* The next navigation refreshes it. */
  }
}
async function removeFolder(): Promise<void> {
  if (
    !folder.value ||
    folder.value.canTrash !== true ||
    !window.confirm(
      `确定删除“${folder.value.name}”及其中${folderMediaSummary(folder.value)}吗？本地文件会移入系统回收站，CloudDrive 文件由网盘侧回收站处理。`,
    )
  )
    return;
  if (!window.confirm('此操作会删除整个文件夹，请再次确认。')) return;
  const target = folder.value.parentId
    ? `/browse/${folder.value.libraryId}/folder/${folder.value.parentId}`
    : `/browse/${folder.value.libraryId}`;
  try {
    await apiRequest(`/albums/${folder.value.id}`, { method: 'DELETE' });
    browseViewCache.clear();
    await router.push(target);
  } catch (reason) {
    window.alert(message(reason));
  }
}
async function reloadFavoriteStatus(): Promise<void> {
  if (!folder.value) return;
  try {
    favoriteStatus.value = await apiRequest<FolderFavoriteStatus>(
      `/folders/${String(folder.value.id)}/favorite`,
    );
  } catch {
    /* The next navigation refreshes it. */
  }
}
async function toggleFolderFavorite(): Promise<void> {
  if (!folder.value || !favoriteStatus.value || favoriteChanging.value) return;
  favoriteChanging.value = true;
  try {
    favoriteStatus.value = await apiRequest<FolderFavoriteStatus>(
      `/folders/${String(folder.value.id)}/favorite`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isFavorite: !favoriteStatus.value.allFavorited }),
      },
    );
    browseViewCache.clear();
    mediaReloadKey.value++;
  } catch (reason) {
    window.alert(message(reason));
  } finally {
    favoriteChanging.value = false;
  }
}
async function handleMediaChanged(): Promise<void> {
  browseViewCache.clear();
  await Promise.all([reloadDetail(), reloadFavoriteStatus()]);
}
function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
watch(
  () => route.fullPath,
  () => {
    void load();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  loadGeneration++;
  controller?.abort();
});
</script>
<style scoped>
.state-message {
  margin: 0;
  padding: 18px 20px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface);
}

.page-head,
.folder-heading {
  margin-bottom: 25px;
}

.page-head p,
.folder-heading p {
  margin: 7px 0 0;
}
.folder-actions { display: flex; align-items: center; gap: 10px; }
.folder-favorite { display: inline-flex; align-items: center; gap: 7px; border-color: rgb(255 107 125 / 38%); color: #ff8793; background: rgb(45 18 24 / 62%); }
.folder-favorite span { font-size: 20px; line-height: 1; }
.folder-favorite.active { color: #ffd2d8; background: rgb(110 30 44 / 72%); }
.folder-favorite:disabled { opacity: .55; }

.browser {
  display: block;
}

.content {
  min-width: 0;
}

.back-button {
  width: 40px;
  min-height: 40px;
  padding: 0;
  border-color: transparent;
  border-radius: 50%;
  color: var(--muted);
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}

.back-button:hover {
  color: var(--text);
  background: var(--accent-soft);
}

.back-button svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 2;
}

.browser-toolbar {
  position: sticky;
  top: 68px;
  z-index: 12;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 62px;
  margin: -26px -20px 22px;
  padding: 10px 20px 12px;
  border-bottom: 1px solid var(--line);
  background: color-mix(in srgb, var(--bg) 94%, transparent);
  backdrop-filter: blur(16px);
}

.toolbar-context {
  min-width: 0;
  display: flex;
  flex: 1;
  align-items: center;
  gap: 18px;
  padding-left: 14px;
  border-left: 1px solid var(--line);
}

.toolbar-context h1 {
  min-width: 0;
  max-width: 42%;
  overflow: hidden;
  flex: none;
  font-size: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.home-button {
  display: grid;
  width: 38px;
  min-height: 38px;
  padding: 0;
  place-items: center;
  font-size: 18px;
}

.folder-breadcrumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-bottom: 8px;
  color: var(--muted);
  font-size: 12px;
}

.toolbar-breadcrumbs {
  min-width: 0;
  margin-bottom: 0;
  overflow: hidden;
  flex: 1;
  flex-wrap: nowrap;
  align-items: center;
  white-space: nowrap;
}

.toolbar-breadcrumbs a {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.toolbar-breadcrumbs span {
  flex: none;
}

.folder-breadcrumbs a {
  color: inherit;
  text-decoration: none;
}

.folder-breadcrumbs a:last-child {
  color: var(--text);
}

.folder-section {
  margin-top: 28px;
}

.section-heading {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 13px;
}

.section-heading h2 {
  margin: 0;
}

.section-heading span {
  color: var(--muted);
  font-size: 12px;
}

.library-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}

.library-card {
  overflow: hidden;
  display: block;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 7px;
  color: inherit;
  background: var(--surface);
  text-decoration: none;
  box-shadow: var(--shadow);
  transition: border-color 160ms ease, transform 160ms ease;
}

.library-card:hover {
  border-color: color-mix(in srgb, var(--accent) 56%, var(--line));
  transform: translateY(-2px);
}

.library-cover {
  position: relative;
  height: clamp(220px, 25vw, 390px);
  overflow: hidden;
}

.library-cover img,
.library-placeholder {
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: var(--surface-2);
}

.library-cover img {
  opacity: 0;
  transition: opacity 320ms ease;
}

.library-cover img.loaded {
  opacity: 1;
}

.library-cover-skeleton {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    105deg,
    var(--surface-2) 30%,
    color-mix(in srgb, var(--surface-hover) 74%, var(--accent-soft)) 48%,
    var(--surface-2) 66%
  );
  background-size: 220% 100%;
  animation: library-cover-shimmer 1.4s ease-in-out infinite;
  transition: opacity 260ms ease;
}

.library-cover-skeleton.hidden {
  opacity: 0;
}

.library-placeholder {
  display: grid;
  place-items: center;
  color: var(--muted);
}

.library-copy {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 15px 16px 17px;
}

.library-copy > div {
  min-width: 0;
  display: grid;
  gap: 5px;
}

.library-copy strong {
  font-size: 17px;
}

.library-copy span:not(.library-arrow) {
  color: var(--muted);
  font-size: 12px;
}

.library-arrow {
  flex: none;
  color: var(--accent-strong);
  font-size: 20px;
}

.media-badge {
  position: absolute;
  top: 10px;
  right: 10px;
  padding: 5px 8px;
  border-radius: 4px;
  color: white;
  background: rgb(0 0 0 / 65%);
  font-size: 11px;
  backdrop-filter: blur(8px);
}

@keyframes library-cover-shimmer {
  from {
    background-position: 100% 0;
  }
  to {
    background-position: -100% 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .library-cover-skeleton {
    animation: none;
  }

  .library-cover img {
    transition: none;
  }
}

@media (max-width: 1100px) {
  .library-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 780px) {
  .library-grid {
    grid-template-columns: 1fr;
  }

  .library-cover {
    height: 280px;
  }

  .folder-heading.row {
    flex-direction: column;
  }

  .browser-toolbar {
    margin: -20px -12px 18px;
    padding-inline: 12px;
  }

  .toolbar-context {
    gap: 10px;
  }

  .toolbar-context h1 {
    max-width: 46%;
    font-size: 15px;
  }
}
</style>
