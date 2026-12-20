#!/usr/bin/env node
// The command: `commonplace-kernel-mcp <model.json> [--read-only]`.
import { main } from './main';

main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`commonplace-kernel-mcp: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
});
