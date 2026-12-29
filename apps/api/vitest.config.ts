import { configDefaults, defineConfig } from "vitest/config";

// API test files share one test database, so they run one after another. Their setup and teardown
// start and stop real servers (agent runtimes, Chromium), which can take a while on a CI machine.
// .data holds files AI tasks made here, their own tests among them.
export default defineConfig({ test: { exclude: [...configDefaults.exclude, ".data/**"], fileParallelism: false, hookTimeout: 60_000 } });
