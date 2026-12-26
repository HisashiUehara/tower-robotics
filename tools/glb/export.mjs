// 道具と作業員の .shape（Mulmo3DScript）を GLB に書き出す（決定42）。
// 使い方: cd tools/glb && npm install --legacy-peer-deps && npm run export
//   assets/shapescript/tools/*.shape        → assets/models/tools/*.glb（形だけ）
//   assets/shapescript/crew/worker.shape     → assets/models/crew/worker.glb（骨と肌つき）
//   assets/shapescript/crew/actions/*.shape  → assets/models/crew/actions/*.glb（骨の動きだけ、bare）
// 引数にファイル名の一部を渡すと、それだけ書き出す（例: npm run export -- climb）。
import {mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {shapeScriptToGlb} from '@gui-chat-plugin/shapescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = join(root, 'assets', 'shapescript'), out = join(root, 'assets', 'models');
const JOBS = [['tools', 'tools', false], ['crew', 'crew', true], [join('crew', 'actions'), join('crew', 'actions'), true]];
const only = process.argv.slice(2);

for (const [from, to, animation] of JOBS) {
  const dir = join(src, from);
  mkdirSync(join(out, to), {recursive: true});
  for (const file of readdirSync(dir).filter(f => f.endsWith('.shape')).sort()) {
    if (only.length && !only.some(o => file.includes(o))) continue;
    const script = readFileSync(join(dir, file), 'utf8');
    let clip = null;
    const glb = await shapeScriptToGlb(script, animation ? {animation: true, onClip: c => { clip = c; }} : {});
    const dest = join(out, to, `${basename(file, '.shape')}.glb`);
    writeFileSync(dest, glb);
    console.log(`${relative(root, dest)}  ${(glb.byteLength / 1024).toFixed(1)} KB${clip ? `  ${clip.duration?.toFixed?.(2)} s` : ''}`);
  }
}
