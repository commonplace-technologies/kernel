// Kernel chat: a conversation with Claude that builds a model through the
// kernel's MCP tools (src/kernel-mcp), run in a worker on the page, with
// the testbed's view beside it. The person's own Anthropic API key stays
// in their browser; requests go from the page to api.anthropic.com.
//
//   npm run chat:kernel        # dev server
//   npm run build:kernel-chat  # static files in dist-kernel-chat/
import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  root: path.resolve(__dirname, 'examples/kernel/chat'),
  base: './',
  publicDir: false,
  worker: { format: 'es' },
  resolve: {
    alias: [
      { find: /^@commonplace-technologies\/kernel$/, replacement: path.resolve(__dirname, 'src/kernel/index.ts') },
      { find: /^@commonplace-technologies\/kernel-step$/, replacement: path.resolve(__dirname, 'src/kernel-step/index.ts') },
      { find: /^@commonplace-technologies\/kernel-ifc$/, replacement: path.resolve(__dirname, 'src/kernel-ifc/index.ts') },
    ],
  },
  build: {
    outDir: path.resolve(__dirname, 'dist-kernel-chat'),
    emptyOutDir: true,
    target: 'es2022',
  },
  server: { port: 3312 },
  preview: { port: 3313 },
});
