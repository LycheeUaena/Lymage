<template>
  <section class="favorites-page">
    <div class="page-head">
      <div>
        <h1>收藏</h1>
        <p class="muted">按套图浏览收藏；整套收藏显示全部图片，零散收藏只显示选中的图片。</p>
      </div>
    </div>
    <p v-if="loading" class="state muted">正在加载收藏…</p>
    <p v-else-if="error" class="state error">{{ error }}</p>
    <p v-else-if="groups.length === 0" class="state muted">还没有收藏图片。</p>
    <section v-for="group in groups" v-else :key="group.folder.id" class="favorite-group">
      <header class="favorite-group-head">
        <div>
          <RouterLink :to="`/browse/${group.folder.libraryId}/folder/${group.folder.id}`">
            {{ group.folder.name }}
          </RouterLink>
          <p>{{ group.favoriteCount }} / {{ group.folder.directImageCount }} 张已收藏</p>
        </div>
        <button
          :class="{ active: group.allFavorited }"
          type="button"
          :disabled="changingFolderIds.has(group.folder.id)"
          @click="toggleGroup(group)"
        >
          {{ changingFolderIds.has(group.folder.id) ? '处理中…' : group.allFavorited ? '取消收藏整套' : '收藏整套' }}
        </button>
      </header>
      <MediaMasonry
        :folder-id="group.folder.id"
        source="favorites"
        @changed="load"
      />
    </section>
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { apiRequest } from '../api.js';
import MediaMasonry from '../components/MediaMasonry.vue';

interface MediaItem {
  id: number;
  albumId: number;
}

interface Folder {
  id: number;
  libraryId: number;
  name: string;
  directImageCount: number;
}

interface FavoriteGroup {
  folder: Folder;
  favoriteCount: number;
  allFavorited: boolean;
}

const groups = ref<FavoriteGroup[]>([]);
const loading = ref(true);
const error = ref('');
const changingFolderIds = ref(new Set<number>());
let generation = 0;

async function allFavorites(): Promise<MediaItem[]> {
  const items: MediaItem[] = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: '200' });
    if (cursor) query.set('cursor', cursor);
    const page: { items: MediaItem[]; nextCursor: string | null } = await apiRequest(
      `/favorites?${query.toString()}`,
    );
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

async function load(): Promise<void> {
  const request = ++generation;
  loading.value = groups.value.length === 0;
  error.value = '';
  try {
    const favorites = await allFavorites();
    const counts = new Map<number, number>();
    for (const item of favorites) counts.set(item.albumId, (counts.get(item.albumId) ?? 0) + 1);
    const loaded = await Promise.all(
      [...counts.entries()].map(async ([folderId, favoriteCount]) => {
        const folder = await apiRequest<Folder>(`/folders/${String(folderId)}`);
        return {
          folder,
          favoriteCount,
          allFavorited:
            folder.directImageCount > 0 && favoriteCount >= folder.directImageCount,
        };
      }),
    );
    if (request === generation) groups.value = loaded;
  } catch (reason) {
    if (request === generation) error.value = reason instanceof Error ? reason.message : String(reason);
  } finally {
    if (request === generation) loading.value = false;
  }
}

async function toggleGroup(group: FavoriteGroup): Promise<void> {
  if (changingFolderIds.value.has(group.folder.id)) return;
  changingFolderIds.value = new Set([...changingFolderIds.value, group.folder.id]);
  try {
    await apiRequest(`/folders/${String(group.folder.id)}/favorite`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isFavorite: !group.allFavorited }),
    });
    await load();
  } catch (reason) {
    window.alert(reason instanceof Error ? reason.message : String(reason));
  } finally {
    changingFolderIds.value = new Set(
      [...changingFolderIds.value].filter((id) => id !== group.folder.id),
    );
  }
}

onMounted(() => void load());
onBeforeUnmount(() => {
  generation++;
});
</script>

<style scoped>
.page-head { margin-bottom: 25px; }
.page-head h1, .page-head p { margin: 0; }
.page-head p { margin-top: 7px; }
.state { padding: 26px 0; }
.favorite-group { margin-top: 34px; }
.favorite-group-head { display: flex; align-items: center; justify-content: space-between; gap: 18px; margin-bottom: 14px; }
.favorite-group-head a { color: inherit; font-size: 22px; font-weight: 760; text-decoration: none; }
.favorite-group-head a:hover { color: var(--accent); }
.favorite-group-head p { margin: 5px 0 0; color: var(--muted); font-size: 13px; }
.favorite-group-head button { min-height: 38px; border-color: rgb(255 107 125 / 38%); color: #ff8793; background: rgb(45 18 24 / 62%); }
.favorite-group-head button.active { color: #ffd2d8; background: rgb(110 30 44 / 72%); }
.favorite-group-head button:disabled { opacity: .55; }
</style>
