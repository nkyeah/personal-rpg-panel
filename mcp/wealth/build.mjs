import { mkdir } from 'node:fs/promises';
import esbuild from 'esbuild';

await mkdir('dist', { recursive: true });
await esbuild.build({
  entryPoints: ['src/index.ts', 'src/server.ts'],
  outdir: 'dist',
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'esm',
  target: 'node20',
});
