import { createApp, type Component } from 'vue';
import App from './App.vue';
import { router } from './router.js';

createApp(App as Component)
  .use(router)
  .mount('#app');
