<template>
  <aside :class="['siblings', { collapsed }]">
    <button
      class="sidebar-toggle"
      type="button"
      :title="collapsed ? '展开文件夹菜单' : '收起文件夹菜单'"
      :aria-label="collapsed ? '展开文件夹菜单' : '收起文件夹菜单'"
      @click="$emit('toggle')"
    >
      {{ collapsed ? '›' : '‹' }}
    </button>
    <h3 v-if="!collapsed">同级文件夹</h3>
    <RouterLink
      v-if="!collapsed"
      v-for="item in items"
      :key="item.id"
      :class="{ selected: item.id === selectedId }"
      :to="`/browse/${item.libraryId}/folder/${item.id}`"
      :aria-current="item.id === selectedId ? 'page' : undefined"
    >
      {{ item.name }} <small>{{ item.mediaCount }}</small>
    </RouterLink>
  </aside>
</template>
<script setup lang="ts">
import { RouterLink } from 'vue-router';
interface Folder {
  id: number;
  libraryId: number;
  name: string;
  mediaCount: number;
}
defineProps<{ items: Folder[]; selectedId: number; collapsed: boolean }>();
defineEmits<{ toggle: [] }>();
</script>
<style scoped>
.siblings {
  min-width: 190px;
  display: grid;
  align-content: start;
  gap: 5px;
  position: sticky;
  top: 88px;
  max-height: calc(100vh - 108px);
  overflow-y: auto;
  padding-right: 8px;
  border-right: 1px solid var(--line);
}
.siblings.collapsed {
  min-width: 42px;
}
.sidebar-toggle {
  width: 36px;
  min-height: 36px;
  padding: 0;
  justify-self: end;
  font-size: 18px;
}
.siblings h3 {
  margin: 8px 10px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 650;
}
.siblings a {
  padding: 9px 10px;
  border-radius: 7px;
  color: var(--muted);
  text-decoration: none;
}
.siblings a:hover,
.siblings .selected {
  color: var(--text);
  background: var(--accent-soft);
}
small {
  float: right;
  color: var(--faint);
}
</style>
