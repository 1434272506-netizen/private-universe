import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const suites = [
  'check-content',
  'review-overall-design',
  'review-stories',
  'review-love-tree',
  'review-ribbon-transition',
  'review-content-editor',
  'review-original-photos',
  'review-photo-paging',
  'review-drafts',
  'review-garden-audio',
  'review-surprises',
  'review-ceremony',
  'review-falling-foliage',
  'review-meadow-enrichment',
  'review-creek-fluidity',
  'review-waterfall-liveliness',
  'review-musical-ripples',
  'review-stargazing-anniversary',
  'review-galaxy-warp',
  'review-aurora-and-beams',
  'review-estate-features',
  'review-playful-garden',
  'review-romantic-finale',
];
let server;
const failures = [];
try {
  let url = process.env.PREVIEW_URL || process.env.REVIEW_URL;
  if (!url) {
    server = await createServer({
      root, mode: 'offline', logLevel: 'error',
      define: {'import.meta.env.VITE_OPENING_PASSPHRASE': JSON.stringify('')},
      server: {host: '127.0.0.1', port: 0, strictPort: true, hmr: false, watch: null}
    });
    await server.listen();
    url = server.resolvedUrls.local[0];
  }
  const env = {PREVIEW_URL: url, REVIEW_URL: url, ...process.env};
  for (const suite of suites) {
    console.log(`\nRunning ${suite}`);
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [`scripts/${suite}.mjs`], {cwd: root, env, stdio: 'inherit'});
      child.once('error', reject);
      child.once('exit', code => resolve(code ?? 1));
    });
    if (code !== 0) failures.push(suite);
  }
} finally {
  await server?.close();
}
if (failures.length) {
  console.error('Failed suites:', failures.join(', '));
  process.exitCode = 1;
} else {
  console.log(`Passed all ${suites.length} suites.`);
}
