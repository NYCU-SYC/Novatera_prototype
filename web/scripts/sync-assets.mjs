// Copies the MediaPipe WebAssembly runtime out of node_modules so the station
// can load it from its own origin. A station must work with the network down,
// so nothing it needs to run may come from a CDN.
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const from = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm')
const to = join(root, 'public', 'mediapipe')
mkdirSync(to, { recursive: true })
for (const name of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) {
  cpSync(join(from, name), join(to, name))
}

const models = join(root, 'public', 'models')
mkdirSync(models, { recursive: true })
const have = existsSync(models) ? readdirSync(models).filter((f) => f.endsWith('.task')) : []
if (have.length === 0) {
  console.warn('[novatera] No pose model in web/public/models. Run scripts/fetch-models.sh from the repo root; until then the station reports "model not installed".')
}
