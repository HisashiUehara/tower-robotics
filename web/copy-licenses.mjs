import {copyFile, mkdir} from 'node:fs/promises';
const out=new URL('./dist/licenses/',import.meta.url);
await mkdir(out,{recursive:true});
await copyFile(new URL('./node_modules/three/LICENSE',import.meta.url),new URL('three.txt',out));
await copyFile(new URL('../LICENSE',import.meta.url),new URL('tower-robotics.txt',out));
