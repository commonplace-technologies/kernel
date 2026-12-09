// Sheet Parts (examples/kernel/sheet-parts/): a static page that turns a
// triangle mesh into flat parts cut from sheet. It shares the testbed's
// view and the vendored house style.
//
//   npm run sheet-parts          # dev server
//   npm run build:sheet-parts    # static files in dist-sheet-parts/
import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
    root: path.resolve(__dirname, 'examples/kernel/sheet-parts'),
    base: './',
    publicDir: false,
    build: { outDir: path.resolve(__dirname, 'dist-sheet-parts'), emptyOutDir: true, target: 'es2022' },
    server: { port: 3320 },
    preview: { port: 3321 },
});
