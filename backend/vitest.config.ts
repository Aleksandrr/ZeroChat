import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    // `src/**` covers unit + integration (fastify.inject) suites;
    // `tests/**` covers system / acceptance / smoke suites that spawn a
    // real server process. Each suite owns its own database (see
    // tests/helpers/server.ts) and port, set up in per-file beforeAll.
    include: ['src/**/__tests__/**/*.test.ts', 'tests/**/*.test.ts'],
    // Run all test files sequentially — the spawned-server suites reuse
    // fixed ports (3100-3102) and a global `pkill -f src/server[.]ts`
    // cleanup, so concurrent files would kill each other's servers.
    // Vitest 4 rework notes:
    //   - `poolOptions.forks.singleFork` was promoted to top-level
    //     `singleFork`, but in 4.x the config key that actually
    //     disables file parallelism is `fileParallelism: false`.
    //   - `isolate: true` gives every test file a fresh fork: its own
    //     module registry (so `vi.mock` in unit tests reliably replaces
    //     the Prisma client), its own process.env (so a file that points
    //     DATABASE_URL at its own DB cannot leak that into later files),
    //     and no frozen singletons. The previous `isolate: false` (a
    //     leftover from the PGlite era of a shared in-process store)
    //     caused cross-file contamination: auth.test.ts's vi.mock
    //     sometimes did not apply ("Username already exists" against a
    //     real DB) and integration-suite users leaked into other DBs.
    pool: 'forks',
    isolate: true,
    fileParallelism: false,
    // System/acceptance suites spawn real servers — give them time.
    testTimeout: 30000,
    hookTimeout: 60000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
    },
  },
});
