// Build the unpacked extension into dist/ (or the evaluation script into dist-eval/).
import { build, context } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));

if (args.has('--evaluate') || args.has('--mock-server')) {
  const name = args.has('--evaluate') ? 'evaluate' : 'mock-panopto-server';
  await build({
    entryPoints: [join(root, `scripts/${name}.ts`)],
    outfile: join(root, `dist-eval/${name}.js`),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'warning',
  });
  process.exit(0);
}

const out = join(root, 'dist');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'icons'), { recursive: true });

const common = { bundle: true, target: 'chrome116', logLevel: 'info', legalComments: 'none', sourcemap: false, minify: false };
const entries = [
  { in: 'src/background/index.ts', out: 'background.js', format: 'esm' },
  { in: 'src/content/index.ts', out: 'content.js', format: 'iife' },
  { in: 'src/popup/popup.ts', out: 'popup.js', format: 'esm' },
  { in: 'src/viewer/viewer.ts', out: 'viewer.js', format: 'esm' },
];

function copyStatic() {
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (manifest.version !== pkg.version) throw new Error(`manifest.json version ${manifest.version} != package.json ${pkg.version}`);
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const f of ['src/popup/popup.html', 'src/popup/popup.css', 'src/viewer/viewer.html', 'src/viewer/viewer.css', 'src/shared/ui.css']) {
    cpSync(join(root, f), join(out, f.split('/').pop()));
  }
  cpSync(join(root, 'assets/icons'), join(out, 'icons'), { recursive: true });
  cpSync(join(root, 'LICENSE'), join(out, 'LICENSE'));
}

if (args.has('--watch')) {
  for (const e of entries) {
    const ctx = await context({ ...common, entryPoints: [join(root, e.in)], outfile: join(out, e.out), format: e.format });
    await ctx.watch();
  }
  copyStatic();
  console.log('Watching for changes (static files are copied once; rerun to refresh them)...');
} else {
  await Promise.all(entries.map((e) => build({ ...common, entryPoints: [join(root, e.in)], outfile: join(out, e.out), format: e.format })));
  copyStatic();
  console.log(`Built extension into ${out}`);
}
