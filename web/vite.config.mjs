import {resolve} from 'node:path';
import {defineConfig} from 'vite';

// 3つの画面（組立・延線・張替）。延線と張替はリポジトリの assets/stages/ のステージJSONを読むので、1つ上も配信できるようにする。
// 作業員の動き一覧（crew.html）は開発用なので公開ビルドには入れない（開発サーバーでは開ける）。TOWER_CREW=1 で入れる。
const page = name => resolve(import.meta.dirname, `${name}.html`);
export default defineConfig({
  server: {fs: {allow: ['..']}},
  build: {rollupOptions: {input: {main: page('index'), stringing: page('stringing'), rewiring: page('rewiring'),
    ...(process.env.TOWER_CREW ? {crew: page('crew')} : {})}}}
});
