import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [tsconfigPaths({
    projects: [
      './tsconfig.vitest.json',
    ],
  })],
  // npm SDK packages reference sourcemaps that are not published (files
  // exclude *.map); do not attempt to load them during transform.
  server: {
    sourcemapIgnoreList: () => true,
  },
  test: {
    include: ['tests/**/*.spec.{ts,tsx}'],
    pool: 'forks',
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**'],
      exclude: ['**/*.d.ts'],
      // Track the measured coverage with about two points of slack
      // (measured: 91.38 statements / 82.6 branches / 92.56 functions /
      // 95.09 lines). Raise-only: never lower these.
      thresholds: {
        statements: 89,
        branches: 80,
        functions: 90,
        lines: 93,
      },
    },
  },
})
