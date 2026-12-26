import {resolve} from 'node:path';
import {defineConfig} from 'vite';

// 3つの画面（組立・延線・張替）。延線と張替はリポジトリの assets/stages/ のステージJSONを読むので、1つ上も配信できるようにする。
export default defineConfig({
  server: {fs: {allow: ['..']}},
  build: {rollupOptions: {input: {main: resolve(import.meta.dirname, 'index.html'), stringing: resolve(import.meta.dirname, 'stringing.html'),
    rewiring: resolve(import.meta.dirname, 'rewiring.html'),
    crew: resolve(import.meta.dirname, 'crew.html')}}}
});
