<template>
  <div class="folder-grid">
    <RouterLink
      v-for="(folder, index) in folders"
      :key="folder.id"
      class="folder-card"
      :to="`/browse/${folder.libraryId}/folder/${folder.id}`"
    >
      <div class="folder-cover">
        <span
          v-if="folder.coverMediaId && !failedCovers.has(folder.id)"
          class="cover-skeleton"
          :class="{ hidden: loadedCovers.has(folder.id) }"
          aria-hidden="true"
        />
        <img
          v-if="folder.coverMediaId && !failedCovers.has(folder.id)"
          :class="{ loaded: loadedCovers.has(folder.id) }"
          :src="coverUrl(folder)"
          alt=""
          :loading="index < 6 ? 'eager' : 'lazy'"
          :fetchpriority="index < 3 ? 'high' : 'auto'"
          decoding="async"
          @load="loadedCovers.add(folder.id)"
          @error="failedCovers.add(folder.id)"
        />
        <div v-else class="placeholder">文件夹</div>
        <span
          v-if="folder.coverMediaType === 'video'"
          class="video-badge"
          role="img"
          aria-label="视频封面"
          >▶</span
        >
      </div>
      <strong>{{ folder.name }}</strong>
      <span>直属 {{ folder.directMediaCount }} 个媒体 · 共 {{ folder.mediaCount }} 个</span>
      <span>
        {{ folder.imageCount }} 张图片 · {{ folder.videoCount }} 个视频 ·
        {{ folder.childFolderCount }} 个子文件夹
      </span>
    </RouterLink>
  </div>
</template>
<script setup lang="ts">
import { reactive } from 'vue';
import { RouterLink } from 'vue-router';
interface Folder {
  id: number;
  libraryId: number;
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
}
defineProps<{ folders: Folder[] }>();
const failedCovers = reactive(new Set<number>());
const loadedCovers = reactive(new Set<number>());
function coverUrl(folder: Folder): string {
  return folder.coverMediaType === 'image'
    ? `/api/v1/folders/${folder.id}/cover?width=480&height=300`
    : `/api/v1/media/${folder.coverMediaId}/thumbnail?width=480`;
}
</script>
<style scoped>
.folder-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
  gap: 16px;
}
.folder-card {
  overflow: hidden;
  display: grid;
  min-width: 0;
  align-content: start;
  gap: 5px;
  padding-bottom: 12px;
  border: 1px solid var(--line);
  border-radius: 7px;
  color: inherit;
  background: var(--surface);
  text-decoration: none;
  box-shadow: var(--shadow);
  transition: border-color 160ms ease, transform 160ms ease;
}
.folder-card:hover {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--line));
  transform: translateY(-2px);
}
.folder-cover {
  position: relative;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  height: 0;
  padding-bottom: 62.5%;
  overflow: hidden;
  background: var(--surface-2);
}
.folder-cover img,
.placeholder,
.cover-skeleton {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.folder-cover img {
  display: block;
  object-fit: cover;
  background: var(--surface-2);
  opacity: 0;
  transition: opacity 280ms ease, transform 200ms ease;
}
.folder-cover img.loaded {
  opacity: 1;
}
.cover-skeleton {
  background: linear-gradient(
    105deg,
    var(--surface-2) 30%,
    color-mix(in srgb, var(--surface-hover) 74%, var(--accent-soft)) 48%,
    var(--surface-2) 66%
  );
  background-size: 220% 100%;
  animation: cover-shimmer 1.35s ease-in-out infinite;
  transition: opacity 240ms ease;
}
.cover-skeleton.hidden {
  opacity: 0;
}
.folder-card:hover .folder-cover img {
  transform: scale(1.025);
}
.placeholder {
  display: grid;
  place-items: center;
  color: var(--muted);
}
.folder-card .video-badge {
  position: absolute;
  right: 8px;
  bottom: 8px;
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  margin: 0;
  border-radius: 50%;
  color: white;
  background: rgb(0 0 0 / 72%);
  font-size: 14px;
}
.folder-card strong,
.folder-card span {
  min-width: 0;
  margin-inline: 11px;
  overflow-wrap: anywhere;
}
.folder-card strong {
  margin-top: 5px;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.folder-card span {
  color: var(--muted);
  font-size: 11px;
  line-height: 1.45;
}
@media (max-width: 520px) {
  .folder-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@keyframes cover-shimmer {
  from {
    background-position: 100% 0;
  }
  to {
    background-position: -100% 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .cover-skeleton {
    animation: none;
  }
  .folder-cover img {
    transition: none;
  }
}
</style>
