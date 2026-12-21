import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

/** This folder is the whole app: nothing above it (it may sit inside another repository) is part of the build. */
const root = dirname(fileURLToPath(import.meta.url));

const config: NextConfig = {
  // One self-contained server folder (`.next/standalone`) for the Docker image.
  output: "standalone",
  outputFileTracingRoot: root,
  turbopack: { root },
  // Your courses and keys are never part of a build, whatever a trace finds.
  outputFileTracingExcludes: { "**": ["./data/**/*", "./tests/**/*"] },
  poweredByHeader: false,
  // unpdf (pdf.js) reads web pages that are PDFs on the server; it loads its own worker code and isn't bundled.
  serverExternalPackages: ["unpdf"],
};

export default config;
