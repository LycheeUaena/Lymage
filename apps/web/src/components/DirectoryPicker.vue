<template>
  <div v-if="open" class="overlay" @click.self="$emit('close')">
    <section
      class="picker"
      role="dialog"
      aria-modal="true"
      aria-label="选择本机磁盘或 CloudDrive 挂载文件夹"
    >
      <div class="picker-head">
        <div>
          <h2>选择媒体文件夹</h2>
          <p>本机磁盘或 CloudDrive 挂载目录</p>
        </div>
        <button class="close-button" type="button" title="关闭" aria-label="关闭" @click="$emit('close')">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div v-if="currentPath" class="picker-breadcrumbs" aria-label="当前路径">
        <button v-for="crumb in crumbs" :key="crumb.path" @click="load(crumb.path)">
          {{ crumb.label }}
        </button>
      </div>
      <div v-if="currentPath" class="picker-navigation">
        <button
          class="parent-button"
          type="button"
          title="返回上一层"
          aria-label="返回上一层"
          @click="parentPath ? load(parentPath) : load()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
          &#x4E0A;&#x4E00;&#x5C42;
        </button>
      </div>
      <p v-if="loading" class="picker-state muted">正在读取文件夹…</p>
      <p v-else-if="error" class="error">{{ error }}</p>
      <div v-else class="directory-list">
        <button v-for="item in items" :key="item.path" type="button" @click="load(item.path)">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 7.5v10A2.5 2.5 0 0 0 5.5 20h13a2.5 2.5 0 0 0 2.5-2.5v-8A2.5 2.5 0 0 0 18.5 7H12l-2-2H5.5A2.5 2.5 0 0 0 3 7.5Z" />
          </svg>
          <span>{{ item.name }}</span>
          <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
      </div>
      <p v-if="!loading && !error && items.length === 0" class="empty">没有子文件夹</p>
      <div class="actions footer">
        <button @click="$emit('close')">取消</button>
        <button class="primary" :disabled="!currentPath" @click="confirm">选择此文件夹</button>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { apiRequest } from '../api.js';
import { directoryBreadcrumbs } from './component-state.js';

interface Entry {
  name: string;
  path: string;
}
const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; select: [path: string] }>();
const items = ref<Entry[]>([]);
const currentPath = ref('');
const parentPath = ref<string | null>(null);
const loading = ref(false);
const error = ref('');
const crumbs = computed(() => (currentPath.value ? directoryBreadcrumbs(currentPath.value) : []));

async function load(path?: string): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    if (!path) {
      const result = await apiRequest<{ items: Entry[] }>('/system/directories/roots');
      items.value = result.items;
      currentPath.value = '';
      parentPath.value = null;
    } else {
      const result = await apiRequest<{
        currentPath: string;
        parentPath: string | null;
        items: Entry[];
      }>(`/system/directories?path=${encodeURIComponent(path)}`);
      items.value = result.items;
      currentPath.value = result.currentPath;
      parentPath.value = result.parentPath;
    }
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason);
  } finally {
    loading.value = false;
  }
}

function confirm(): void {
  if (currentPath.value) emit('select', currentPath.value);
}
watch(
  () => props.open,
  (value) => {
    if (value) void load();
  },
);
</script>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: grid;
  place-items: center;
  padding: 18px;
  background: rgb(0 0 0 / 68%);
  backdrop-filter: blur(7px);
}
.picker {
  width: min(680px, 100%);
  max-height: min(80vh, 720px);
  overflow: auto;
  padding: 22px;
  border: 1px solid var(--line);
  border-radius: 8px;
  color: var(--text);
  background: var(--surface);
  box-shadow: var(--shadow);
}
.picker-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--line);
}
.picker-head h2 {
  margin: 0;
  font-size: 18px;
}
.picker-head p {
  margin: 5px 0 0;
  color: var(--muted);
  font-size: 12px;
}
.close-button {
  width: 36px;
  min-height: 36px;
  padding: 0;
}
.close-button svg,
.parent-button svg,
.directory-list svg {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.8;
}
.picker-breadcrumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin: 17px 0 10px;
}
.picker-breadcrumbs button {
  min-height: 30px;
  padding: 0 9px;
  border-color: transparent;
  color: var(--accent-strong);
  background: transparent;
}
.picker-breadcrumbs button:hover {
  background: var(--accent-soft);
}
.picker-navigation {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 12px 0 4px;
}
.picker-navigation button {
  min-height: 34px;
  padding-inline: 10px;
  border-color: color-mix(in srgb, var(--accent) 22%, var(--line));
  color: var(--accent-strong);
  background: var(--accent-soft);
}
.picker-navigation button:hover {
  border-color: color-mix(in srgb, var(--accent) 44%, var(--line));
  background: color-mix(in srgb, var(--accent-soft) 78%, var(--surface-hover));
}
.picker-state {
  min-height: 180px;
  display: grid;
  place-items: center;
}
.directory-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 8px;
  margin-top: 14px;
}
.directory-list button {
  min-width: 0;
  min-height: 52px;
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) 16px;
  justify-content: start;
  padding: 0 12px;
  text-align: left;
}
.directory-list button > svg:first-child {
  color: var(--accent-strong);
}
.directory-list button span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.directory-list .chevron {
  width: 14px;
  color: var(--faint);
}
.footer {
  justify-content: flex-end;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}

@media (max-width: 560px) {
  .overlay {
    padding: 10px;
  }
  .picker {
    max-height: 88vh;
    padding: 17px;
  }
  .directory-list {
    grid-template-columns: 1fr;
  }
  .footer button {
    flex: 1;
  }
}
</style>
