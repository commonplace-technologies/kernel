// The kernel's lint rules. The same rules apply to these files in any
// repository that carries them; a host keeps its own eslint.config.js.
// vendor/ holds copies of another project's files, linted where they are made.
import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

import kernelBoundary from './eslint-rules/kernel-boundary.json' with { type: 'json' }

// Math.hypot of two or three numbers allocates on every call in V8, and its
// rounding is left to the engine: the kernel calls hypot2 / hypot3
// (packages/kernel/src/core/math/hypot.ts), V8's value to the bit, in every engine.
const hypotCall = (n) => ({
  selector: `CallExpression[callee.object.name="Math"][callee.property.name="hypot"][arguments.length=${n}]`,
  message: `Use hypot${n} from packages/kernel/src/core/math/hypot.ts: Math.hypot allocates on every call, and its rounding is the engine's.`,
})
const HYPOT = [hypotCall(2), hypotCall(3)]

export default defineConfig([globalIgnores(['dist', 'dist-*', 'examples/kernel/testbed/generated', 'vendor']), {
  files: ['**/*.{ts,tsx}'],
  extends: [
    js.configs.recommended,
    tseslint.configs.recommended,
  ],
  languageOptions: {
    ecmaVersion: 2020,
    globals: { ...globals.browser, ...globals.node },
  },
  rules: {
    '@typescript-eslint/no-explicit-any': 'warn',
    '@typescript-eslint/ban-ts-comment': 'warn',
    '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    'no-useless-escape': 'warn',
    'no-var': 'warn',
    'prefer-const': 'warn',
  },
}, {
  // The import boundary of the half-edge kernel (eslint-rules/kernel-boundary.json).
  files: ['packages/kernel/src/core/half-edge/**/*.ts'],
  ignores: ['**/*.test.ts', '**/*.testutil.ts', '**/*.bench.ts', '**/tests/**'],
  rules: {
    'no-restricted-imports': ['error', {
      patterns: [{
        group: kernelBoundary.forbiddenPackages,
        message: 'The kernel does not depend on three.js, UI frameworks or a store: its value types are its own (packages/kernel/src/core/math/linear).',
      }, {
        group: kernelBoundary.forbiddenAppDirs.map((d) => `**/${d}/**`),
        message: 'The kernel does not import a host app. Invert the dependency with a registry.',
      }],
    }],
  },
}, {
  files: ['packages/kernel/src/core/**/*.ts', 'packages/kernel-{step,ifc,fold,stl,dxf,civil}/src/**/*.ts', 'tests/core/**/*.ts'],
  ignores: ['**/*.test.ts', '**/*.testutil.ts', '**/*.bench.ts', '**/tests/**'],
  rules: {
    'no-restricted-syntax': ['error', ...HYPOT],
  },
}, {
  files: [
    'packages/kernel/src/core/arrangement/ArrangementFaceSync.ts',
    'packages/kernel/src/core/arrangement/ArrangementErase.ts',
    'packages/kernel/src/core/arrangement/ArrangementSync.ts',
    'packages/kernel/src/core/arrangement/ClusterAdoption.ts',
    'packages/kernel/src/core/arrangement/ClusterSync.ts',
    'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts',
    'packages/kernel/src/core/arrangement/LoopFill.ts',
    'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts',
  ],
  rules: {
    'no-restricted-syntax': ['error', {
      selector: 'Program > VariableDeclaration[kind="let"], Program > ExportNamedDeclaration > VariableDeclaration[kind="let"]',
      message: 'No module-scope state in the draw router; pass it in a DrawSession.',
    }, ...HYPOT],
  },
}])
