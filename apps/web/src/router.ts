import { createRouter, createWebHistory } from 'vue-router';
import { legacyRootTarget } from './components/component-state.js';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', redirect: '/browse' },
    { path: '/manage', component: () => import('./pages/ManagePage.vue') },
    { path: '/favorites', component: () => import('./pages/FavoritesPage.vue') },
    { path: '/browse', component: () => import('./pages/BrowsePage.vue') },
    { path: '/browse/:libraryId', component: () => import('./pages/BrowsePage.vue') },
    {
      path: '/browse/:libraryId/root/:rootId',
      redirect: (to) => legacyRootTarget(to.params.libraryId),
    },
    {
      path: '/browse/:libraryId/folder/:folderId',
      component: () => import('./pages/BrowsePage.vue'),
    },
  ],
});
