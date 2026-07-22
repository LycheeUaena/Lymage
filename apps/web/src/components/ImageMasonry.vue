<template>
  <MediaMasonry :folder-id="folderId" @changed="$emit('changed')" />
</template>

<script setup lang="ts">
import MediaMasonry from './MediaMasonry.vue';

defineProps<{ folderId: number }>();
defineEmits<{ changed: [] }>();
</script>
