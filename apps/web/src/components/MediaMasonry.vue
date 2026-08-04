<template>
  <section v-if="mediaSurfaceVisible()" class="media-section">
    <div class="media-heading">
      <h3>当前文件夹的媒体</h3>
      <button type="button" @click="toggleSelectionMode">
        {{ selecting ? '取消选择' : '多选' }}
      </button>
    </div>
    <div v-if="selecting" class="selection-toolbar">
      <span>已选择 {{ selectedIds.size }} 项</span>
      <button type="button" @click="selectAllLoaded">全选已加载</button>
      <button type="button" @click="clearSelection">取消全选</button>
      <button
        class="danger"
        type="button"
        :disabled="batchDeleting || selectedIds.size === 0"
        @click="removeSelected"
      >
        {{ batchDeleting ? '正在删除…' : '删除所选' }}
      </button>
    </div>
    <div ref="masonryElement" class="masonry">
      <div v-for="(row, rowIndex) in layoutRows" :key="rowIndex" class="justified-row">
        <figure
          v-for="entry in row"
          :key="entry.media.id"
          :class="{ selected: selectedIds.has(entry.media.id) }"
          :style="{ width: `${entry.width}px` }"
        >
          <label v-if="selecting" class="selection-check">
            <input
              type="checkbox"
              :checked="selectedIds.has(entry.media.id)"
              @change="toggleSelected(entry.media.id)"
            />
            <span class="sr-only">选择 {{ entry.media.filename }}</span>
          </label>
          <button
            class="preview-trigger"
            type="button"
            :style="{ height: `${entry.height}px` }"
            @click="handleCardClick(entry.media.id, $event)"
          >
            <span v-if="brokenThumbnails.has(entry.media.id)" class="media-placeholder">
              {{ entry.media.mediaType === 'video' ? '视频预览暂不可用' : '预览图加载失败' }}
            </span>
            <span
              v-else
              class="thumbnail-wrap"
              :class="{ loaded: loadedThumbnails.has(entry.media.id) }"
            >
              <span class="thumbnail-skeleton" aria-hidden="true" />
              <img
                :src="`/api/v1/media/${entry.media.id}/thumbnail?width=720`"
                :alt="entry.media.filename"
                :loading="entry.loadIndex < 6 ? 'eager' : 'lazy'"
                :fetchpriority="entry.loadIndex < 3 ? 'high' : 'auto'"
                decoding="async"
                @load="handleThumbnailLoad(entry.media, $event)"
                @error="markThumbnailBroken(entry.media.id)"
              />
              <span v-if="entry.media.mediaType === 'video'" class="video-badge">
                <span aria-hidden="true">▶</span>
                {{ formatDuration(entry.media.durationMs) }}
              </span>
            </span>
          </button>
          <figcaption>{{ entry.media.filename }}</figcaption>
        </figure>
      </div>
    </div>
    <div v-if="loading && !started" class="initial-media-skeleton" aria-label="正在加载媒体">
      <span v-for="index in 6" :key="index" aria-hidden="true" />
    </div>
    <p v-if="loading" class="muted">正在加载媒体…</p>
    <p v-else-if="error" class="error">{{ error }} <button @click="loadNext">重试</button></p>
    <p v-else-if="started && state.nextCursor === null" class="muted">已经到底了</p>
    <p v-else-if="started && state.items.length === 0 && props.source === 'favorites'" class="empty">还没有收藏的照片</p>
    <div ref="sentinel" class="sentinel" />
  </section>

  <Teleport to="body">
    <div
      v-if="selectedMedia"
      ref="viewerElement"
      :class="[
        'viewer',
        {
          'is-fullscreen': isFullscreen,
          'is-entering': viewerEntryActive,
          'entry-settled': viewerEntrySettled,
        },
      ]"
      role="dialog"
      aria-modal="true"
      :aria-label="`媒体预览：${selectedMedia.filename}`"
      tabindex="-1"
    >
      <img
        v-if="viewerEntryActive && selectedMedia.mediaType === 'image'"
        class="viewer-entry-image"
        :src="viewerPreviewUrl"
        :style="viewerEntryStyle"
        alt=""
        aria-hidden="true"
        draggable="false"
      />
      <div class="viewer-tools">
        <button v-if="selectedMedia.mediaType === 'image'" :class="['viewer-favorite', { 'is-favorite': selectedMedia.isFavorite }]" type="button" :title="selectedMedia.isFavorite ? '取消收藏' : '收藏'" :aria-label="selectedMedia.isFavorite ? `取消收藏 ${selectedMedia.filename}` : `收藏 ${selectedMedia.filename}`" :aria-pressed="selectedMedia.isFavorite" :disabled="favoriteChangingIds.has(selectedMedia.id)" @click="toggleFavorite(selectedMedia)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 4.9a5.5 5.5 0 0 0-7.8 0L12 6l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.3a5.5 5.5 0 0 0 0-7.8Z" /></svg></button>
        <button
          type="button"
          :title="isFullscreen ? '退出全屏' : '全屏'"
          :aria-label="isFullscreen ? '退出全屏' : '全屏'"
          @click="toggleFullscreen"
        >
          ⛶
        </button>
        <button
          class="viewer-delete"
          type="button"
          title="删除"
          aria-label="删除"
          :disabled="deleting || !selectedMedia.canTrash"
          @click="remove(selectedMedia)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7l1-3h4l1 3" />
          </svg>
        </button>
        <div ref="viewerMoreElement" class="viewer-more">
          <button
            class="viewer-more-trigger"
            type="button"
            title="更多操作"
            aria-label="更多操作"
            aria-haspopup="menu"
            :aria-expanded="moreMenuOpen"
            @click="moreMenuOpen = !moreMenuOpen"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="5" r="1.5" />
              <circle cx="12" cy="12" r="1.5" />
              <circle cx="12" cy="19" r="1.5" />
            </svg>
          </button>
          <div v-if="moreMenuOpen" class="viewer-more-menu" role="menu">
            <button
              type="button"
              role="menuitem"
              :disabled="!canRevealMedia"
              @click="revealSelected"
            >
              打开所在文件夹
            </button>
          </div>
        </div>
      </div>
      <div v-if="isFullscreen" class="fullscreen-header">
        <button type="button" title="返回" aria-label="退出全屏" @click="toggleFullscreen">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
        </button>
        <div class="fullscreen-actions">
          <button
            v-if="selectedMedia.mediaType === 'image'"
            type="button"
            title="复制图片"
            aria-label="复制图片"
            :disabled="copying"
            @click="copySelectedImage"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="8" y="8" width="11" height="11" rx="2" />
              <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
            </svg>
          </button>
          <button
            class="fullscreen-delete"
            type="button"
            title="删除"
            aria-label="删除"
            :disabled="deleting || !selectedMedia.canTrash"
            @click="remove(selectedMedia)"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7l1-3h4l1 3" />
            </svg>
          </button>
        </div>
      </div>
      <button
        ref="closeButton"
        class="viewer-close"
        type="button"
        title="返回"
        aria-label="返回"
        @click="closeViewer"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m15 18-6-6 6-6" />
        </svg>
      </button>
      <button
        class="viewer-nav viewer-previous"
        type="button"
        aria-label="上一个"
        :disabled="!canPrevious"
        @click="showAdjacent('previous')"
      >
        ‹
      </button>
      <div class="viewer-content">
        <div class="viewer-media-area">
          <img
            v-if="selectedMedia.mediaType === 'image'"
            class="viewer-preview"
            :src="viewerPreviewUrl || `/api/v1/media/${selectedMedia.id}/thumbnail?width=720`"
            alt=""
            aria-hidden="true"
            draggable="false"
          />
          <p
            v-if="viewerLoading && selectedMedia.mediaType === 'video'"
            class="viewer-message"
          >
            正在加载原始媒体…
          </p>
          <p v-if="viewerError" class="viewer-message error">原始媒体加载失败</p>
          <img
            v-for="media in retainedViewerImages"
            :key="media.id"
            :class="[
              'viewer-original',
              {
                active: media.id === selectedMedia.id && !viewerError,
                loaded: readyOriginalIds.has(media.id),
                'fade-in': fadingOriginalIds.has(media.id),
              },
            ]"
            :data-media-id="media.id"
            :src="`/api/v1/media/${media.id}/original`"
            :alt="media.id === selectedMedia.id ? media.filename : ''"
            :aria-hidden="media.id !== selectedMedia.id"
            :style="media.id === selectedMedia.id ? imageTransformStyle : undefined"
            draggable="false"
            @wheel.prevent="handleImageWheel"
            @pointerdown="beginImageDrag"
            @pointermove="moveImageDrag"
            @pointerup="endImageDrag"
            @pointercancel="endImageDrag"
            @load="handleViewerImageLoad(media.id)"
            @error="handleViewerImageError(media.id)"
          />
          <video
            v-if="selectedMedia.mediaType === 'video'"
            v-show="!viewerError"
            :key="selectedMedia.id"
            ref="videoElement"
            :src="`/api/v1/media/${selectedMedia.id}/original`"
            :poster="`/api/v1/media/${selectedMedia.id}/thumbnail?width=720`"
            controls
            autoplay
            playsinline
            @loadeddata="handleViewerMediaReady"
            @error="handleViewerError"
          />
        </div>
        <footer class="viewer-footer">
          <span>{{ selectedMedia.filename }}</span>
          <small v-if="!selectedMedia.canTrash" class="viewer-trash-note">
            {{ selectedMedia.trashUnavailableReason }}
          </small>
        </footer>
      </div>
      <button
        class="viewer-nav viewer-next"
        type="button"
        aria-label="下一个"
        :disabled="!canNext"
        @click="showAdjacent('next')"
      >
        ›
      </button>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { apiRequest } from '../api.js';
import { justifiedRows } from './justified-layout.js';
import {
  panViewer,
  resetViewerTransform,
  zoomViewerAt,
  type ViewerTransform,
} from './viewer-transform.js';
import {
  adjacentIndex,
  appendPage,
  beginPage,
  createPaginationState,
  createRetryCoordinator,
  failPage,
  formatDuration,
  indexAfterRemoval,
  mediaCleanupMode,
  mediaSurfaceVisible,
  nextFocusIndex,
  resetPagination,
  singleFlight,
  updateItemById,
  viewerNavigationIsCurrent,
} from './component-state.js';

interface MediaItem {
  id: number;
  filename: string;
  mediaType: 'image' | 'video';
  durationMs: number | null;
  isFavorite: boolean;
  canTrash: boolean;
  trashUnavailableReason: string | null;
  width: number | null;
  height: number | null;
}

interface ViewerRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const props = withDefaults(
  defineProps<{ folderId: number; source?: 'folder' | 'favorites' }>(),
  { source: 'folder' },
);
const emit = defineEmits<{ changed: [] }>();
const state = reactive(createPaginationState<MediaItem>((item) => item.id));
const loading = ref(false);
const error = ref('');
const started = ref(false);
const sentinel = ref<HTMLElement | null>(null);
const masonryElement = ref<HTMLElement | null>(null);
const masonryWidth = ref(0);
const videoElement = ref<HTMLVideoElement | null>(null);
const viewerElement = ref<HTMLElement | null>(null);
const closeButton = ref<HTMLButtonElement | null>(null);
const viewerMoreElement = ref<HTMLElement | null>(null);
const brokenThumbnails = ref(new Set<number>());
const loadedThumbnails = ref(new Set<number>());
const selectedMediaId = ref<number | null>(null);
const viewerLoading = ref(false);
const viewerError = ref(false);
const viewerPreviewUrl = ref('');
const viewerEntryActive = ref(false);
const viewerEntrySettled = ref(false);
const viewerEntryOrigin = ref<ViewerRect | null>(null);
const viewerEntryTarget = ref<ViewerRect | null>(null);
const prefetchedOriginalIds = ref(new Set<number>());
const readyOriginalIds = ref(new Set<number>());
const fadingOriginalIds = ref(new Set<number>());
const retainedViewerImageIds = ref<number[]>([]);
const deleting = ref(false);
const copying = ref(false);
const favoriteChangingIds = ref(new Set<number>());
const moreMenuOpen = ref(false);
const selecting = ref(false);
const batchDeleting = ref(false);
const selectedIds = ref(new Set<number>());
const canRevealMedia = ref(false);
const isFullscreen = ref(false);
const imageTransform = ref<ViewerTransform>(resetViewerTransform());
let controller: AbortController | null = null;
let observer: IntersectionObserver | null = null;
let layoutObserver: ResizeObserver | null = null;
let mounted = false;
let previouslyFocused: HTMLElement | null = null;
let previousBodyOverflow: string | null = null;
let dragPoint: { x: number; y: number } | null = null;
let viewerEntryFrame: number | null = null;
let viewerEntryTimer: number | null = null;
const originalPrefetchInFlight = new Map<number, HTMLImageElement>();
let originalPrefetchQueue: number[] = [];
const ORIGINAL_PREFETCH_CONCURRENCY = 2;
const metadataRetry = createRetryCoordinator<
  number,
  { folderId: number; generation: number; mediaId: number },
  MediaItem
>({ maxAttempts: 2, retryDelayMs: 750 });

const selectedIndex = computed(() =>
  selectedMediaId.value === null
    ? -1
    : state.items.findIndex((media) => media.id === selectedMediaId.value),
);
const selectedMedia = computed(() =>
  selectedIndex.value >= 0 ? state.items[selectedIndex.value] : null,
);
const retainedViewerImages = computed(() =>
  retainedViewerImageIds.value.flatMap((id) => {
    const media = state.items.find((item) => item.id === id);
    return media?.mediaType === 'image' ? [media] : [];
  }),
);
const layoutRows = computed(() => {
  const rows = justifiedRows(
    state.items.map((media) => ({
      aspectRatio:
        media.width && media.height && media.width > 0 && media.height > 0
          ? media.width / media.height
          : 4 / 3,
    })),
    masonryWidth.value || 960,
    {
      targetHeight: 440,
      gap: 12,
      singleColumn: masonryWidth.value > 0 && masonryWidth.value <= 680,
    },
  );
  let itemIndex = 0;
  return rows.map((row) =>
    row.items.map((layout) => {
      const loadIndex = itemIndex;
      const media = state.items[itemIndex++]!;
      return { media, width: layout.width, height: layout.height, loadIndex };
    }),
  );
});
const canPrevious = computed(() => selectedIndex.value > 0);
const canNext = computed(
  () =>
    selectedIndex.value >= 0 &&
    (selectedIndex.value < state.items.length - 1 || state.nextCursor !== null),
);
const imageTransformStyle = computed(() => {
  const transformed =
    imageTransform.value.scale !== 1 || imageTransform.value.x !== 0 || imageTransform.value.y !== 0;
  return {
    transform: transformed
      ? `translate(${String(imageTransform.value.x)}px, ${String(imageTransform.value.y)}px) scale(${String(imageTransform.value.scale)})`
      : 'none',
    cursor: imageTransform.value.scale > 1 ? (dragPoint ? 'grabbing' : 'grab') : 'default',
  };
});
const viewerEntryStyle = computed(() => {
  const rect = viewerEntrySettled.value ? viewerEntryTarget.value : viewerEntryOrigin.value;
  if (!rect) return {};
  return {
    left: `${String(rect.left)}px`,
    top: `${String(rect.top)}px`,
    width: `${String(rect.width)}px`,
    height: `${String(rect.height)}px`,
  };
});

function handleImageWheel(event: WheelEvent): void {
  const image = activeViewerImage();
  if (!image) return;
  const rect = image.getBoundingClientRect();
  imageTransform.value = zoomViewerAt(imageTransform.value, event.deltaY < 0 ? 1.18 : 1 / 1.18, {
    x: event.clientX - (rect.left + rect.width / 2),
    y: event.clientY - (rect.top + rect.height / 2),
  });
}

function beginImageDrag(event: PointerEvent): void {
  if (imageTransform.value.scale <= 1 || event.button !== 0) return;
  dragPoint = { x: event.clientX, y: event.clientY };
  activeViewerImage()?.setPointerCapture(event.pointerId);
}

function moveImageDrag(event: PointerEvent): void {
  if (!dragPoint) return;
  imageTransform.value = panViewer(imageTransform.value, {
    x: event.clientX - dragPoint.x,
    y: event.clientY - dragPoint.y,
  });
  dragPoint = { x: event.clientX, y: event.clientY };
}

function endImageDrag(event: PointerEvent): void {
  dragPoint = null;
  const image = activeViewerImage();
  if (image?.hasPointerCapture(event.pointerId)) {
    image.releasePointerCapture(event.pointerId);
  }
}

function activeViewerImage(): HTMLImageElement | null {
  const id = selectedMediaId.value;
  if (id === null) return null;
  return (
    viewerElement.value?.querySelector<HTMLImageElement>(
      `.viewer-original[data-media-id="${String(id)}"]`,
    ) ?? null
  );
}

async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await viewerElement.value?.requestFullscreen?.();
  } catch {
    /* The existing viewport overlay remains usable. */
  }
}

async function revealSelected(): Promise<void> {
  moreMenuOpen.value = false;
  if (!selectedMedia.value || !canRevealMedia.value) return;
  try {
    await apiRequest(`/media/${selectedMedia.value.id}/reveal`, { method: 'POST' });
  } catch (reason) {
    window.alert(reason instanceof Error ? reason.message : String(reason));
  }
}

async function copySelectedImage(): Promise<void> {
  const media = selectedMedia.value;
  if (!media || media.mediaType !== 'image' || !navigator.clipboard?.write) return;
  copying.value = true;
  try {
    const response = await fetch(`/api/v1/media/${media.id}/original`);
    if (!response.ok) throw new Error('图片读取失败');
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('图片复制不可用');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const png = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (value) => (value ? resolve(value) : reject(new Error('图片转换失败'))),
        'image/png',
      );
    });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } catch {
    window.alert('当前环境不支持复制图片');
  } finally {
    copying.value = false;
  }
}

const loadNext = singleFlight(async (): Promise<void> => {
  const cursor = started.value ? state.nextCursor : null;
  if (started.value && cursor === null) return;
  const token = beginPage(state, cursor);
  if (!token) return;
  loading.value = true;
  error.value = '';
  controller = new AbortController();
  try {
    const query = new URLSearchParams({ limit: '40' });
    if (cursor) query.set('cursor', cursor);
    if (props.source === 'favorites' && props.folderId > 0) {
      query.set('folderId', String(props.folderId));
    }
    const page = await apiRequest<{ items: MediaItem[]; nextCursor: string | null }>(
      `${props.source === 'favorites' ? '/favorites' : `/folders/${props.folderId}/media`}?${query.toString()}`,
      { signal: controller.signal },
    );
    if (appendPage(state, token, page.items, page.nextCursor)) {
      started.value = true;
      if (selectedIndex.value >= 0 && !viewerLoading.value) {
        queueOriginalPrefetches(selectedIndex.value);
      }
    }
  } catch (reason) {
    if ((reason as Error).name !== 'AbortError') {
      failPage(state, token);
      error.value = reason instanceof Error ? reason.message : String(reason);
    }
  } finally {
    loading.value = false;
  }
});

function markThumbnailBroken(id: number): void {
  brokenThumbnails.value = new Set([...brokenThumbnails.value, id]);
}

function handleThumbnailLoad(media: MediaItem, event: Event): void {
  loadedThumbnails.value = new Set([...loadedThumbnails.value, media.id]);
  const image = event.target instanceof HTMLImageElement ? event.target : null;
  if (image && image.naturalWidth > 0 && image.naturalHeight > 0) {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (media.width !== width || media.height !== height) {
      state.items = updateItemById(state.items, media.id, (item) => ({ ...item, width, height }));
    }
  }
  if (media.mediaType !== 'video' || media.durationMs !== null) return;
  const context = {
    folderId: props.folderId,
    generation: state.generation,
    mediaId: media.id,
  };
  metadataRetry.run(
    media.id,
    context,
    () => apiRequest<MediaItem>(`/media/${media.id}`),
    (captured) =>
      mounted &&
      captured.folderId === props.folderId &&
      captured.generation === state.generation &&
      state.items.some((item) => item.id === captured.mediaId),
    (refreshed) => {
      state.items = updateItemById(state.items, media.id, (item) => ({
        ...item,
        ...refreshed,
      }));
    },
  );
}

function cleanUpVideo(action: 'adjacent' | 'delete' | 'close' | 'unmount'): void {
  const video = videoElement.value;
  if (!video) return;
  video.pause();
  if (mediaCleanupMode(action) === 'release') {
    video.removeAttribute('src');
    video.load();
  }
}

function containedViewerRect(media: MediaItem, origin: ViewerRect): ViewerRect {
  const sideWidth = window.innerWidth <= 720 ? 36 : 52;
  const availableWidth = Math.max(1, window.innerWidth - sideWidth * 2);
  const availableHeight = Math.max(1, window.innerHeight - 42);
  const mediaWidth = media.width && media.width > 0 ? media.width : origin.width;
  const mediaHeight = media.height && media.height > 0 ? media.height : origin.height;
  const scale = Math.min(availableWidth / mediaWidth, availableHeight / mediaHeight);
  const width = mediaWidth * scale;
  const height = mediaHeight * scale;
  return {
    left: sideWidth + (availableWidth - width) / 2,
    top: (availableHeight - height) / 2,
    width,
    height,
  };
}

function cancelViewerEntry(): void {
  if (viewerEntryFrame !== null) window.cancelAnimationFrame(viewerEntryFrame);
  if (viewerEntryTimer !== null) window.clearTimeout(viewerEntryTimer);
  viewerEntryFrame = null;
  viewerEntryTimer = null;
  viewerEntryActive.value = false;
  viewerEntrySettled.value = false;
  viewerEntryOrigin.value = null;
  viewerEntryTarget.value = null;
}

function openViewer(id: number, trigger?: HTMLElement): void {
  const media = state.items.find((item) => item.id === id);
  const thumbnail = trigger?.querySelector<HTMLImageElement>('.thumbnail-wrap img') ?? null;
  viewerPreviewUrl.value =
    thumbnail?.currentSrc || thumbnail?.src || `/api/v1/media/${String(id)}/thumbnail?width=720`;
  cancelViewerEntry();
  if (
    media?.mediaType === 'image' &&
    thumbnail &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    const rect = thumbnail.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      viewerEntryOrigin.value = {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };
      viewerEntryTarget.value = containedViewerRect(media, viewerEntryOrigin.value);
      viewerEntryActive.value = true;
    }
  }
  selectedMediaId.value = id;
  if (viewerEntryActive.value) {
    void nextTick(() => {
      if (!viewerEntryActive.value) return;
      viewerEntryFrame = window.requestAnimationFrame(() => {
        if (!viewerEntryActive.value) return;
        viewerEntrySettled.value = true;
        viewerEntryFrame = null;
        viewerEntryTimer = window.setTimeout(() => {
          viewerEntryActive.value = false;
          viewerEntrySettled.value = false;
          viewerEntryTimer = null;
        }, 540);
      });
    });
  }
}

function handleCardClick(id: number, event: MouseEvent): void {
  if (selecting.value) toggleSelected(id);
  else openViewer(id, event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined);
}

function toggleSelected(id: number): void {
  const next = new Set(selectedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectedIds.value = next;
}

function toggleSelectionMode(): void {
  selecting.value = !selecting.value;
  if (!selecting.value) selectedIds.value = new Set();
}

function selectAllLoaded(): void {
  selectedIds.value = new Set(state.items.map(({ id }) => id));
}

function clearSelection(): void {
  selectedIds.value = new Set();
}

async function removeSelected(): Promise<void> {
  const ids = [...selectedIds.value];
  if (
    ids.length === 0 ||
    !window.confirm(
      `确定删除选中的 ${String(ids.length)} 个媒体吗？本地文件会移入系统回收站，CloudDrive 文件由网盘侧回收站处理。`,
    )
  )
    return;
  batchDeleting.value = true;
  try {
    const result = await apiRequest<{
      succeeded: number[];
      failed: { id: number; code: string; message: string }[];
    }>('/media/batch-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    const succeeded = new Set(result.succeeded);
    state.items = state.items.filter((media) => !succeeded.has(media.id));
    selectedIds.value = new Set(result.failed.map(({ id }) => id));
    if (result.failed.length === 0) selecting.value = false;
    emit('changed');
    window.alert(
      result.failed.length === 0
        ? `已删除 ${String(result.succeeded.length)} 个媒体`
        : `成功删除 ${String(result.succeeded.length)} 个，${String(result.failed.length)} 个失败`,
    );
  } catch (reason) {
    window.alert(reason instanceof Error ? reason.message : String(reason));
  } finally {
    batchDeleting.value = false;
  }
}

function closeViewer(): void {
  cancelViewerEntry();
  moreMenuOpen.value = false;
  if (document.fullscreenElement) void document.exitFullscreen();
  cleanUpVideo('close');
  selectedMediaId.value = null;
  retainedViewerImageIds.value = [];
  readyOriginalIds.value = new Set();
  fadingOriginalIds.value = new Set();
}

function syncFullscreen(): void {
  isFullscreen.value = document.fullscreenElement === viewerElement.value;
}

async function showAdjacent(direction: 'previous' | 'next'): Promise<void> {
  moreMenuOpen.value = false;
  if (selectedIndex.value < 0) return;
  const adjacent = adjacentIndex(selectedIndex.value, state.items.length, direction);
  if (adjacent !== null) {
    cleanUpVideo('adjacent');
    selectedMediaId.value = state.items[adjacent]?.id ?? null;
    return;
  }
  if (direction === 'next' && state.nextCursor !== null) {
    cleanUpVideo('adjacent');
    const navigation = {
      folderId: props.folderId,
      selectedMediaId: selectedMediaId.value,
      generation: state.generation,
    };
    const previousLength = state.items.length;
    await loadNext();
    if (
      !viewerNavigationIsCurrent(navigation, {
        folderId: props.folderId,
        selectedMediaId: selectedMediaId.value,
        generation: state.generation,
      })
    ) {
      return;
    }
    selectedMediaId.value = state.items[previousLength]?.id ?? selectedMediaId.value;
  }
}

function handleViewerError(): void {
  viewerLoading.value = false;
  viewerError.value = true;
}

function handleViewerImageError(id: number): void {
  if (selectedMediaId.value === id) handleViewerError();
}

function handleViewerImageLoad(id: number): void {
  readyOriginalIds.value = new Set([...readyOriginalIds.value, id]);
  prefetchedOriginalIds.value = new Set([...prefetchedOriginalIds.value, id]);
  if (selectedMediaId.value === id) handleViewerMediaReady();
  window.setTimeout(() => {
    fadingOriginalIds.value = new Set(
      [...fadingOriginalIds.value].filter((fadingId) => fadingId !== id),
    );
  }, 280);
}

function handleViewerMediaReady(): void {
  viewerLoading.value = false;
  if (selectedIndex.value >= 0) queueOriginalPrefetches(selectedIndex.value);
}

function queueOriginalPrefetches(centerIndex: number): void {
  const orderedIds: number[] = [];
  for (let distance = 1; distance < state.items.length; distance++) {
    const next = state.items[centerIndex + distance];
    const previous = state.items[centerIndex - distance];
    if (next?.mediaType === 'image') orderedIds.push(next.id);
    if (previous?.mediaType === 'image') orderedIds.push(previous.id);
  }
  originalPrefetchQueue = orderedIds.filter(
    (id) =>
      !prefetchedOriginalIds.value.has(id) &&
      !originalPrefetchInFlight.has(id) &&
      id !== selectedMediaId.value,
  );
  pumpOriginalPrefetchQueue();
}

function pumpOriginalPrefetchQueue(): void {
  while (
    originalPrefetchInFlight.size < ORIGINAL_PREFETCH_CONCURRENCY &&
    originalPrefetchQueue.length > 0
  ) {
    const id = originalPrefetchQueue.shift();
    if (id === undefined) return;
    const preload = new Image();
    preload.decoding = 'async';
    preload.fetchPriority = 'low';
    originalPrefetchInFlight.set(id, preload);

    const complete = (succeeded: boolean): void => {
      if (originalPrefetchInFlight.get(id) !== preload) return;
      originalPrefetchInFlight.delete(id);
      if (succeeded) {
        prefetchedOriginalIds.value = new Set([...prefetchedOriginalIds.value, id]);
      }
      pumpOriginalPrefetchQueue();
    };
    preload.onload = () => {
      void preload
        .decode()
        .catch(() => undefined)
        .then(() => complete(true));
    };
    preload.onerror = () => complete(false);
    preload.src = `/api/v1/media/${String(id)}/original`;
  }
}

function stopOriginalPrefetches(): void {
  originalPrefetchQueue = [];
  for (const preload of originalPrefetchInFlight.values()) {
    preload.onload = null;
    preload.onerror = null;
    preload.src = '';
  }
  originalPrefetchInFlight.clear();
  prefetchedOriginalIds.value = new Set();
}

async function toggleFavorite(media: MediaItem): Promise<void> {
  if (media.mediaType !== 'image' || favoriteChangingIds.value.has(media.id)) return;
  const next = !media.isFavorite;
  favoriteChangingIds.value = new Set([...favoriteChangingIds.value, media.id]);
  try {
    const updated = await apiRequest<MediaItem>(`/media/${media.id}/favorite`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isFavorite: next }),
    });
    state.items = updateItemById(state.items, media.id, () => updated);
    emit('changed');
    if (props.source === 'favorites' && !updated.isFavorite) {
      closeViewer();
      state.items = state.items.filter((item) => item.id !== media.id);
    }
  } catch (reason) {
    window.alert(reason instanceof Error ? reason.message : String(reason));
  } finally {
    favoriteChangingIds.value = new Set([...favoriteChangingIds.value].filter((id) => id !== media.id));
  }
}
async function remove(media: MediaItem): Promise<void> {
  if (!media.canTrash) return;
  if (
    !window.confirm(
      `确定删除“${media.filename}”吗？本地文件会移入系统回收站，CloudDrive 文件由网盘侧回收站处理。`,
    )
  )
    return;
  const removedIndex = state.items.findIndex((item) => item.id === media.id);
  if (removedIndex < 0) return;
  cleanUpVideo('delete');
  deleting.value = true;
  try {
    await apiRequest(`/media/${media.id}`, { method: 'DELETE' });
    const replacementIndex = indexAfterRemoval(removedIndex, state.items.length);
    state.items.splice(removedIndex, 1);
    selectedMediaId.value =
      replacementIndex === null ? null : (state.items[replacementIndex]?.id ?? null);
    emit('changed');
  } catch (reason) {
    window.alert(reason instanceof Error ? reason.message : String(reason));
  } finally {
    deleting.value = false;
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (!selectedMedia.value) return;
  if (event.key === 'Tab') {
    const focusable = Array.from(
      viewerElement.value?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), video[controls], [href], [tabindex]:not([tabindex="-1"])',
      ) ?? [],
    );
    if (focusable.length === 0) {
      event.preventDefault();
      viewerElement.value?.focus();
      return;
    }
    const current = focusable.indexOf(document.activeElement as HTMLElement);
    const target =
      current < 0
        ? event.shiftKey
          ? focusable.length - 1
          : 0
        : nextFocusIndex(current, focusable.length, event.shiftKey);
    event.preventDefault();
    focusable[target]?.focus();
  } else if (event.key === 'Escape' && moreMenuOpen.value) moreMenuOpen.value = false;
  else if (event.key === 'Escape') closeViewer();
  else if (event.key === 'ArrowLeft') void showAdjacent('previous');
  else if (event.key === 'ArrowRight') void showAdjacent('next');
}

function handleViewerPointerDown(event: PointerEvent): void {
  if (
    moreMenuOpen.value &&
    event.target instanceof Node &&
    !viewerMoreElement.value?.contains(event.target)
  ) {
    moreMenuOpen.value = false;
  }
}

function restart(): void {
  controller?.abort();
  stopOriginalPrefetches();
  resetPagination(state);
  started.value = false;
  error.value = '';
  brokenThumbnails.value = new Set();
  loadedThumbnails.value = new Set();
  selecting.value = false;
  selectedIds.value = new Set();
  metadataRetry.cancelAll();
  closeViewer();
  void loadNext().finally(() => {
    if (!started.value && !state.loading) void loadNext();
  });
}

watch(selectedMediaId, (id, previousId) => {
  if (id !== null && previousId !== null) cancelViewerEntry();
  imageTransform.value = resetViewerTransform();
  dragPoint = null;
  const media = id === null ? null : state.items.find((item) => item.id === id);
  if (media?.mediaType === 'image') {
    const retained = retainedViewerImageIds.value.filter(
      (retainedId) => retainedId !== media.id,
    );
    retained.push(media.id);
    retainedViewerImageIds.value = retained.slice(-5);
    if (readyOriginalIds.value.has(media.id)) {
      fadingOriginalIds.value = new Set(
        [...fadingOriginalIds.value].filter((fadingId) => fadingId !== media.id),
      );
    } else {
      fadingOriginalIds.value = new Set([...fadingOriginalIds.value, media.id]);
    }
  }
  // Revisited images keep their decoded DOM node and can be shown immediately.
  viewerLoading.value = id !== null && !readyOriginalIds.value.has(id);
  viewerError.value = false;
  if (id !== null && (previousId !== null || !viewerPreviewUrl.value)) {
    viewerPreviewUrl.value = `/api/v1/media/${String(id)}/thumbnail?width=720`;
  }
  if (id !== null && previousId === null) {
    previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    void nextTick(() => closeButton.value?.focus());
  } else if (id === null && previousId !== null) {
    if (previousBodyOverflow !== null) document.body.style.overflow = previousBodyOverflow;
    previousBodyOverflow = null;
    const focusTarget = previouslyFocused;
    previouslyFocused = null;
    void nextTick(() => focusTarget?.focus());
  }
});
watch(() => [props.folderId, props.source], restart);
onMounted(() => {
  mounted = true;
  observer = new IntersectionObserver(
    (entries) => {
      if (entries[0]?.isIntersecting) void loadNext();
    },
    { rootMargin: '600px' },
  );
  if (sentinel.value) observer.observe(sentinel.value);
  layoutObserver = new ResizeObserver((entries) => {
    const width = entries[0]?.contentRect.width;
    if (width) masonryWidth.value = width;
  });
  if (masonryElement.value) layoutObserver.observe(masonryElement.value);
  window.addEventListener('keydown', handleKeydown);
  document.addEventListener('pointerdown', handleViewerPointerDown);
  document.addEventListener('fullscreenchange', syncFullscreen);
  void apiRequest<{ canRevealMedia: boolean }>('/system/capabilities')
    .then((value) => {
      canRevealMedia.value = value.canRevealMedia;
    })
    .catch(() => {
      canRevealMedia.value = false;
    });
  restart();
});
onBeforeUnmount(() => {
  cancelViewerEntry();
  mounted = false;
  stopOriginalPrefetches();
  metadataRetry.dispose();
  cleanUpVideo('unmount');
  controller?.abort();
  observer?.disconnect();
  layoutObserver?.disconnect();
  window.removeEventListener('keydown', handleKeydown);
  document.removeEventListener('pointerdown', handleViewerPointerDown);
  document.removeEventListener('fullscreenchange', syncFullscreen);
  if (document.fullscreenElement) void document.exitFullscreen();
  if (previousBodyOverflow !== null) document.body.style.overflow = previousBodyOverflow;
});
</script>

<style scoped>
.media-section {
  margin-top: 30px;
}
.media-heading,
.selection-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
}
.media-heading {
  justify-content: space-between;
  margin-bottom: 13px;
}
.media-heading h3 {
  margin: 0;
  font-size: 17px;
}
.selection-toolbar {
  flex-wrap: wrap;
  margin: 0 0 14px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 7px;
  color: var(--muted);
  background: var(--surface);
}
.masonry {
  display: grid;
  gap: 10px;
}
.initial-media-skeleton {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.initial-media-skeleton span,
.thumbnail-skeleton {
  background: linear-gradient(
    105deg,
    var(--surface-2) 30%,
    color-mix(in srgb, var(--surface-hover) 74%, var(--accent-soft)) 48%,
    var(--surface-2) 66%
  );
  background-size: 220% 100%;
  animation: thumbnail-shimmer 1.35s ease-in-out infinite;
}
.initial-media-skeleton span {
  min-height: 230px;
  border-radius: 5px;
}
.justified-row {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
figure {
  flex: none;
  position: relative;
  margin: 0;
  overflow: hidden;
  border-radius: 5px;
  background: var(--surface);
}
figure.selected {
  outline: 3px solid var(--accent);
  outline-offset: -3px;
}
.selection-check {
  position: absolute;
  z-index: 2;
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  margin: 8px;
  border-radius: 5px;
  background: rgb(10 10 11 / 78%);
  backdrop-filter: blur(8px);
}
.selection-check input {
  width: 18px;
  height: 18px;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
}
.preview-trigger {
  width: 100%;
  min-height: 130px;
  display: block;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  background: var(--surface-2);
}
.thumbnail-wrap {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
.thumbnail-skeleton {
  position: absolute;
  inset: 0;
  transition: opacity 240ms ease;
}
.thumbnail-wrap img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: var(--surface-2);
  opacity: 0;
  transition:
    opacity 280ms ease,
    transform 220ms ease,
    filter 220ms ease;
}
.thumbnail-wrap.loaded .thumbnail-skeleton {
  opacity: 0;
}
.thumbnail-wrap.loaded img {
  opacity: 1;
}
figure:hover .thumbnail-wrap img {
  transform: scale(1.018);
  filter: brightness(0.82);
}
.media-placeholder {
  min-height: 160px;
  display: grid;
  place-items: center;
  color: var(--muted);
}
.video-badge {
  position: absolute;
  right: 8px;
  bottom: 8px;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 3px 7px;
  border-radius: 4px;
  color: white;
  background: rgb(0 0 0 / 75%);
  font-size: 12px;
}
figcaption {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  overflow: hidden;
  padding: 54px 13px 12px;
  color: white;
  background: linear-gradient(to bottom, transparent, rgb(5 7 10 / 84%));
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transition: opacity 160ms ease;
}
figure:hover figcaption,
figure:focus-within figcaption {
  opacity: 1;
}
.sentinel {
  height: 1px;
}
.viewer {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) 52px;
  align-items: center;
  padding: 0 4px;
  overflow: hidden;
  background: rgb(0 0 0 / 97%);
}
.viewer.is-entering {
  background: rgb(0 0 0 / 0%);
  transition: background 520ms cubic-bezier(0.22, 1, 0.36, 1);
}
.viewer.is-entering.entry-settled {
  background: rgb(0 0 0 / 97%);
}
.viewer-entry-image {
  position: fixed;
  z-index: 110;
  display: block;
  object-fit: cover;
  border-radius: 8px;
  pointer-events: none;
  transition:
    left 520ms cubic-bezier(0.22, 1, 0.36, 1),
    top 520ms cubic-bezier(0.22, 1, 0.36, 1),
    width 520ms cubic-bezier(0.22, 1, 0.36, 1),
    height 520ms cubic-bezier(0.22, 1, 0.36, 1),
    border-radius 420ms cubic-bezier(0.22, 1, 0.36, 1),
    box-shadow 520ms ease;
  box-shadow: 0 16px 50px rgb(0 0 0 / 20%);
}
.viewer.entry-settled .viewer-entry-image {
  border-radius: 0;
  box-shadow: 0 0 0 rgb(0 0 0 / 0%);
}
.viewer.is-entering :is(.viewer-content, .viewer-close, .viewer-nav, .viewer-tools) {
  opacity: 0;
}
.viewer.is-entering.entry-settled .viewer-content {
  opacity: 1;
  transition: opacity 120ms ease 360ms;
}
:is(.viewer-content, .viewer-close, .viewer-nav, .viewer-tools) {
  transition: opacity 180ms ease;
}
.viewer-content {
  min-width: 0;
  width: 100%;
  max-width: none;
  height: 100dvh;
  max-height: none;
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  justify-self: center;
}
.viewer-media-area {
  position: relative;
  min-height: 0;
  display: grid;
  place-items: center;
  overflow: hidden;
}
.viewer-media-area img,
.viewer-media-area video {
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: calc(100dvh - 42px);
  object-fit: contain;
}
.viewer-media-area img {
  transform-origin: center;
  touch-action: none;
  user-select: none;
}
.viewer-media-area .viewer-preview {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 1;
  pointer-events: none;
}
.viewer-media-area .viewer-original {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 1;
  opacity: 0;
  pointer-events: none;
  transition: none;
}
.viewer-media-area .viewer-original.fade-in {
  transition: opacity 260ms ease;
}
.viewer-media-area .viewer-original.active.loaded {
  opacity: 1;
  pointer-events: auto;
}
.viewer-message {
  position: absolute;
  z-index: 2;
  padding: 7px 11px;
  border-radius: 6px;
  color: white;
  background: rgb(0 0 0 / 48%);
  backdrop-filter: blur(8px);
}
.viewer-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 38px;
  padding: 3px 8px 5px;
  color: white;
}
.viewer-footer > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.viewer-trash-note {
  flex: none;
  max-width: 360px;
  color: #d3d9df;
  text-align: right;
}
@keyframes thumbnail-shimmer {
  from {
    background-position: 100% 0;
  }
  to {
    background-position: -100% 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .initial-media-skeleton span,
  .thumbnail-skeleton {
    animation: none;
  }
  .thumbnail-wrap img,
  .viewer-media-area .viewer-original,
  .viewer-entry-image,
  .viewer {
    transition: none;
  }
  :is(.viewer-content, .viewer-close, .viewer-nav, .viewer-tools) {
    transition: none;
  }
}
@media (max-width: 680px) {
  .initial-media-skeleton {
    grid-template-columns: 1fr;
  }
  .initial-media-skeleton span {
    min-height: 260px;
  }
}
.viewer-close,
.viewer-nav {
  border: 0;
  color: white;
  background: transparent;
}
.viewer-tools .viewer-favorite {
  width: 40px;
  min-height: 40px;
  padding: 0;
  color: #ff8793;
}
.viewer-tools .viewer-favorite:hover:not(:disabled),
.viewer-tools .viewer-favorite.is-favorite {
  color: #ff5266;
  background: rgb(40 12 18 / 82%);
}
.viewer-tools .viewer-favorite svg {
  width: 19px;
  height: 19px;
  fill: transparent;
  stroke: currentColor;
  stroke-width: 1.8;
}
.viewer-tools .viewer-favorite.is-favorite svg {
  fill: currentColor;
}
.viewer-tools {
  position: absolute;
  top: 18px;
  left: 66px;
  z-index: 5;
  display: flex;
  gap: 8px;
  pointer-events: auto;
}
.viewer-tools button {
  color: white;
  border-color: rgb(255 255 255 / 20%);
  background: rgb(5 8 11 / 62%);
  backdrop-filter: blur(10px);
}
.viewer-tools > button:first-child,
.viewer-tools > .viewer-delete,
.viewer-more-trigger {
  width: 40px;
  min-height: 40px;
  padding: 0;
}
.viewer-tools button svg {
  width: 19px;
  height: 19px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.8;
}
.viewer-tools .viewer-delete {
  color: #ff8b96;
}
.viewer-more {
  position: relative;
}
.viewer-more-menu {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  min-width: 190px;
  padding: 6px;
  border: 1px solid rgb(255 255 255 / 16%);
  border-radius: 10px;
  background: rgb(16 18 21 / 94%);
  box-shadow: 0 14px 38px rgb(0 0 0 / 38%);
  backdrop-filter: blur(18px);
}
.viewer-more-menu button {
  width: 100%;
  min-height: 36px;
  justify-content: flex-start;
  padding: 7px 10px;
  white-space: nowrap;
  border-color: transparent;
  background: transparent;
}
.viewer-more-menu button:hover:not(:disabled) {
  background: rgb(255 255 255 / 9%);
}
.fullscreen-header {
  position: absolute;
  top: 18px;
  right: 18px;
  left: 18px;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  pointer-events: none;
}
.fullscreen-header button {
  width: 40px;
  min-height: 40px;
  padding: 0;
  color: white;
  border-color: rgb(255 255 255 / 18%);
  background: rgb(5 5 6 / 68%);
  backdrop-filter: blur(10px);
  pointer-events: auto;
}
.fullscreen-header svg {
  width: 19px;
  height: 19px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.8;
}
.fullscreen-actions {
  display: flex;
  gap: 8px;
}
.fullscreen-header .fullscreen-delete {
  color: #ff8b96;
}
.viewer-close {
  position: absolute;
  top: 18px;
  left: 18px;
  z-index: 2;
  width: 38px;
  min-height: 38px;
  padding: 0;
  border: 1px solid rgb(255 255 255 / 20%);
  border-radius: 7px;
  background: rgb(5 8 11 / 62%);
  backdrop-filter: blur(10px);
}
.viewer-close svg {
  width: 19px;
  height: 19px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.8;
}
.viewer-nav {
  min-height: 52px;
  padding: 0 8px;
  font-size: 42px;
}
.viewer-nav:disabled {
  opacity: 0.2;
}
.viewer.is-fullscreen {
  grid-template-columns: 52px minmax(0, 1fr) 52px;
  padding: 0;
  overflow: hidden;
  background: #000;
}
.viewer.is-fullscreen .viewer-tools,
.viewer.is-fullscreen .viewer-close,
.viewer.is-fullscreen .viewer-footer {
  display: none;
}
.viewer.is-fullscreen .viewer-content {
  width: 100%;
  max-width: none;
  height: 100dvh;
  max-height: none;
  grid-template-rows: minmax(0, 1fr);
}
.viewer.is-fullscreen .viewer-media-area {
  width: 100%;
  height: 100%;
  overflow: hidden;
}
.viewer.is-fullscreen .viewer-media-area img,
.viewer.is-fullscreen .viewer-media-area video {
  max-width: 100%;
  max-height: 100dvh;
}
@media (max-width: 720px) {
  .justified-row {
    width: 100%;
  }
  .justified-row figure {
    width: 100% !important;
  }
  .viewer {
    grid-template-columns: 36px minmax(0, 1fr) 36px;
    padding-inline: 0;
  }
  .viewer.is-fullscreen {
    grid-template-columns: 36px minmax(0, 1fr) 36px;
  }
  .viewer-nav {
    font-size: 40px;
  }
  .viewer-footer {
    align-items: center;
    flex-direction: row;
    padding-inline: 4px;
  }

}
@media (max-height: 520px) {
  .viewer {
    align-items: start;
    padding-block: 18px;
  }
  .viewer-content {
    max-height: none;
  }
  .viewer-media-area img,
  .viewer-media-area video {
    max-height: max(120px, calc(100dvh - 150px));
  }
}
</style>
