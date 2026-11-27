import { copyFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const files = [
  ['node_modules/web-ifc/web-ifc.wasm', 'public/wasm/web-ifc.wasm'],
  ['node_modules/@mlightcad/mtext-renderer/dist/mtext-renderer-worker.js', 'public/cad/mtext-renderer-worker.js'],
  ['node_modules/@mlightcad/libredwg-converter/dist/libredwg-parser-worker.js', 'public/cad/libredwg-parser-worker.js'],
  ['node_modules/@mlightcad/libredwg-converter/dist/libredwg-web.wasm', 'public/cad/libredwg-web.wasm'],
];
for (const [source, destination] of files) {
  await mkdir(resolve(destination, '..'), { recursive: true });
  await copyFile(resolve(source), resolve(destination));
}
