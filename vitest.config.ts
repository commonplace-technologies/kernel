// The kernel repository's test run (`npm test`).
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { DurationSequencer } from './config/vitestSequencer';

// The kernel's self-checks (packages/kernel/src/core/hostEnvironment.ts `KERNEL_SELF_CHECKS`):
// shadow copies, replay checks, rethrown errors, and the postcondition gate
// off by default. Only this suite turns them on; an application's own tests
// get the kernel it ships. `CPT_KERNEL_SELF_CHECK=0 npx vitest run …` runs a
// file against the shipped behavior; the nightly shipped-settings workflow
// runs the whole suite so (.github/workflows/shipped-settings.yml). Set here, in the parent, so every
// worker inherits it before any module loads.
process.env.CPT_KERNEL_SELF_CHECK ??= '1';

// V8 in Node 24 and later has an intermittent Maglev on-stack-replacement
// miscompile that can make objects returned from a hot loop share their
// double fields (https://github.com/nodejs/node/issues/66457). The fix is
// in V8 15.2, which Node 24 and 26 will not take. The workers of Node 24
// and later run without Maglev OSR, unless KERNEL_MAGLEV_OSR=1: the
// nightly where-users-run workflow runs the suite as a user's program
// runs, with the optimizer on.
const nodeMajor = Number(process.versions.node.split('.')[0]);
const maglevOsrOff = nodeMajor >= 24 && process.env.KERNEL_MAGLEV_OSR !== '1';

export default defineConfig({
    resolve: {
        alias: [
            { find: '@', replacement: path.resolve(__dirname, './packages/kernel/src') },
            // The two package names, for the examples, which import them by name.
            { find: /^@commonplace-technologies\/kernel$/, replacement: path.resolve(__dirname, './packages/kernel/src/kernel/index.ts') },
            { find: /^@commonplace-technologies\/kernel\/core$/, replacement: path.resolve(__dirname, './packages/kernel/src/kernel/core.ts') },
            { find: /^@commonplace-technologies\/kernel\/math$/, replacement: path.resolve(__dirname, './packages/kernel/src/kernel/math.ts') },
            { find: /^@commonplace-technologies\/kernel\/fabrication$/, replacement: path.resolve(__dirname, './packages/kernel/src/kernel/fabrication.ts') },
            { find: /^@commonplace-technologies\/kernel\/(?:internal|step-support)$/, replacement: path.resolve(__dirname, './packages/kernel/src/kernel/internal.ts') },
            { find: /^@commonplace-technologies\/kernel-step$/, replacement: path.resolve(__dirname, './packages/kernel-step/src/index.ts') },
            { find: /^@commonplace-technologies\/kernel-stl$/, replacement: path.resolve(__dirname, './packages/kernel-stl/src/index.ts') },
            { find: /^@commonplace-technologies\/kernel-cityjson$/, replacement: path.resolve(__dirname, './packages/kernel-cityjson/src/index.ts') },
            { find: /^@commonplace-technologies\/kernel-3mf$/, replacement: path.resolve(__dirname, './packages/kernel-3mf/src/index.ts') },
            { find: /^@commonplace-technologies\/kernel-obj$/, replacement: path.resolve(__dirname, './packages/kernel-obj/src/index.ts') },
            { find: /^@commonplace-technologies\/kernel-ifc$/, replacement: path.resolve(__dirname, './packages/kernel-ifc/src/index.ts') },
            { find: /^@commonplace-technologies\/kernel-3dm$/, replacement: path.resolve(__dirname, './packages/kernel-3dm/src/index.ts') },
        ],
    },
    test: {
        environment: 'node',
        globals: true,
        include: ['packages/*/src/**/*.test.ts', 'tests/**/*.test.ts'],
        // 30 s for a test with no limit of its own, here and on CI alike:
        // a hosted runner is several times slower than a laptop, and many
        // geometry tests take longer than vitest's 5 s default.
        testTimeout: 30_000,
        // CI shards split by recorded run time, longest files first
        // (config/vitestSequencer.ts).
        sequence: { sequencer: DurationSequencer },
        execArgv: maglevOsrOff ? ['--no-maglev-osr'] : [],
        // Each setup file loads a part of the kernel every test expects
        // loaded, in a fresh module graph per test file.
        setupFiles: [
            'tests/test-setup/radialRing.ts',
            'tests/test-setup/pinchedLoops.ts',
            'tests/test-setup/coincidentFaces.ts',
            'tests/test-setup/toleranceRule.ts',
            'tests/test-setup/editLane.ts',
            'tests/test-setup/checkpointShadow.ts',
            'tests/test-setup/curvedSurfaceBuilders.ts',
            'tests/test-setup/arrangementFill.ts',
            // Plan 080 P0: `scripts/arrangement/engine-tally.mjs`.
            ...(process.env.ENGINE_TALLY_OUT ? ['tests/test-setup/engineTally.ts'] : []),
            ...(process.env.KERNEL_LIBM_NOISE ? ['tests/test-setup/libmNoise.ts'] : []),
        ],
    },
});
