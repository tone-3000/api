// Copies the preview engine's AudioWorklet + WASM into public/engine so they are
// served from a stable URL (see ENGINE_ASSETS in src/preview.ts). Runs before dev/build.
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'node_modules', 'neural-amp-modeler-wasm', 'dist');
const outDir = join(root, 'public', 'engine');

mkdirSync(outDir, { recursive: true });
for (const file of ['nam-worklet.js', 'nam-engine.wasm']) {
  cpSync(join(srcDir, file), join(outDir, file));
}
