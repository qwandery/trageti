import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      trageti: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      // Demos import the companion package by name; resolve it to source so
      // they run without a prior package build.
      'trageti-embed-openai-compatible': fileURLToPath(
        new URL('./packages/trageti-embed-openai-compatible/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    globals: false,
    // Agent tooling keeps git worktrees (full copies of the repository) under
    // .claude/. Their test files must not run as part of this checkout.
    // Workspace packages under packages/ run their own suites with their own
    // configuration and coverage thresholds (npm run packages:test).
    exclude: [...configDefaults.exclude, '.claude/**', 'packages/**'],
    pool: 'forks',
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: [
        'src/index.ts',
        'src/contracts/**', // type-only re-exports
        'src/defaults/index.ts', // barrel
        'src/domain/types.ts', // type-only
      ],
      // v0.3 thresholds (spec §coverage). Raised from v0.2 (90/90/75/90).
      thresholds: {
        lines: 95,
        functions: 95,
        branches: 85,
        statements: 95,
      },
    },
  },
});
