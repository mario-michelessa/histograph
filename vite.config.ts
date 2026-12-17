import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  publicDir: '.site-data',
  build: {outDir: 'docs'},
});
