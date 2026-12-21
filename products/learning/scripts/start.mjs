// `npm start`: the built app (`npm run build` first), on this computer only, at http://localhost:3100.
// PORT and HOST change where it listens; LEARNING_DATA_DIR where your courses and keys are kept (default ./data).
import { cpSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const server = join(root, ".next", "standalone", "server.js");
if (!existsSync(server)) {
  console.error("Learning AI isn't built yet: run `npm run build` first.");
  process.exit(1);
}
// The standalone server serves its static files from beside it.
const staticDir = join(root, ".next", "standalone", ".next", "static");
if (!existsSync(staticDir)) cpSync(join(root, ".next", "static"), staticDir, { recursive: true });

const port = process.env.PORT ?? "3100";
const host = process.env.HOST ?? "127.0.0.1";
console.log(`Learning AI: http://localhost:${port}`);
const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", server], {
  stdio: "inherit",
  env: { ...process.env, PORT: port, HOSTNAME: host, LEARNING_DATA_DIR: process.env.LEARNING_DATA_DIR ?? join(root, "data") },
});
child.on("exit", (code) => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
