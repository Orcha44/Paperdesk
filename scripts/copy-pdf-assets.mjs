import { cp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
for (const directory of ['cmaps', 'standard_fonts', 'wasm']) {
  const target = path.join(root, 'public', 'pdfjs', directory);
  await mkdir(target, { recursive: true });
  await cp(path.join(root, 'node_modules', 'pdfjs-dist', directory), target, { recursive: true });
}
