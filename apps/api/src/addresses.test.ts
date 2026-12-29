/** Addresses that belong to one installation come from its settings, never from the code. */
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";
import { contextRequest } from "./services/model-context";

const base = { DATABASE_URL: "postgres://x/y", APP_SECRET: "s".repeat(40), APP_URL: "http://localhost:3000" };

describe("TRUSTED_ORIGINS", () => {
  it("is empty by default, takes a list, and refuses what isn't an address", () => {
    expect(loadConfig(base).trustedOrigins).toEqual([]);
    expect(loadConfig({ ...base, TRUSTED_ORIGINS: "http://10.0.0.5:3000/, https://ai.acme.com" }).trustedOrigins).toEqual(["http://10.0.0.5:3000", "https://ai.acme.com"]);
    expect(() => loadConfig({ ...base, TRUSTED_ORIGINS: "ai.acme.com" })).toThrow("TRUSTED_ORIGINS");
  });
});

describe("a model's context size", () => {
  const hosts = loadConfig({ ...base, OLLAMA_CONTEXT_HOSTS: "GPU-1, 10.0.0.9:4000" }).ollamaContextHosts;
  it("is sent to Ollama, wherever it runs", () => {
    expect(contextRequest({ type: "ollama", baseUrl: "http://any-host:11434" }, 65_536)).toEqual({ num_ctx: 65_536 });
  });
  it("is sent to the OpenAI-compatible servers the installation names, and no others", () => {
    expect(contextRequest({ type: "openai_compatible", baseUrl: "http://gpu-1:4000/v1" }, 65_536, hosts)).toEqual({ num_ctx: 65_536 });
    expect(contextRequest({ type: "openai_compatible", baseUrl: "http://10.0.0.9:4000/v1" }, 65_536, hosts)).toEqual({ num_ctx: 65_536 });
    expect(contextRequest({ type: "openai_compatible", baseUrl: "https://gpu-10.example.com/v1" }, 65_536, hosts)).toEqual({});
    expect(contextRequest({ type: "openai_compatible", baseUrl: null }, 65_536, hosts)).toEqual({});
  });
  it("isn't sent when the model has none", () => {
    expect(contextRequest({ type: "ollama" }, null)).toEqual({});
  });
});
