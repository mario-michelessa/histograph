import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    proxy: {
      '/dataset': 'http://127.0.0.1:4174',
      '/api': 'http://127.0.0.1:4174',
    },
  },
});
