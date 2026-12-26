import { describe, expect, it, vi } from "vitest";
import { readerReadiness } from "@/server/ai/readiness";

const env = {
  AI_PROVIDER: "ollama",
  OLLAMA_BASE_URL: "https://models.test/",
  OLLAMA_API_KEY: "k".repeat(64),
  OLLAMA_MODEL: "qwen3-vl:2b-instruct",
  OLLAMA_TEXT_MODEL: "adr-structurer:v2",
  OLLAMA_CHAT_MODEL: "qwen3:4b",
  PACK_DETECTOR_URL: "https://models.test/detector",
};
const tags = { models: [{ name: "qwen3-vl:2b-instruct" }, { name: "adr-structurer:v2" }, { name: "qwen3:4b" }] };
/** A fake model server: the reader's model list and the helper's health answer. */
function server(reader: number | "down", helper: number | "down" = 200, list: object = tags) {
  return vi.fn<typeof fetch>(async (url) => {
    const isHelper = String(url).includes("/detector/");
    const status = isHelper ? helper : reader;
    if (status === "down") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(isHelper ? { ok: status === 200 } : list), { status });
  });
}

describe("readerReadiness", () => {
  it("is ok when the reader has every model and the helper answers, and sends the access key to both", async () => {
    const fetchImpl = server(200);
    expect(await readerReadiness(env, fetchImpl)).toEqual({ ok: true, reader: "ok", helper: "ok" });
    expect(fetchImpl.mock.calls.map(([url]) => String(url)).sort()).toEqual([
      "https://models.test/api/tags",
      "https://models.test/detector/health",
    ]);
    for (const [, init] of fetchImpl.mock.calls)
      expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${env.OLLAMA_API_KEY}`);
  });

  it("says unauthorised when the key is refused", async () => {
    expect(await readerReadiness(env, server(401))).toMatchObject({ ok: false, reader: "unauthorised" });
    expect(await readerReadiness(env, server(403))).toMatchObject({ ok: false, reader: "unauthorised" });
  });

  it("says unreachable when the server does not answer or fails", async () => {
    expect(await readerReadiness(env, server("down", "down"))).toEqual({
      ok: false,
      reader: "unreachable",
      helper: "down",
    });
    expect(await readerReadiness(env, server(502))).toMatchObject({ ok: false, reader: "unreachable" });
  });

  it("says model-missing when a configured model is not on the server", async () => {
    const fetchImpl = server(200, 200, { models: [{ name: "qwen3:4b" }] });
    expect(await readerReadiness(env, fetchImpl)).toMatchObject({ ok: false, reader: "model-missing" });
  });

  it("fails when the helper is down, and leaves it out when no helper is set", async () => {
    expect(await readerReadiness(env, server(200, "down"))).toEqual({ ok: false, reader: "ok", helper: "down" });
    expect(await readerReadiness(env, server(200, 500))).toMatchObject({ ok: false, helper: "down" });
    const { PACK_DETECTOR_URL: _, ...noHelper } = env;
    expect(await readerReadiness(noHelper, server(200))).toEqual({ ok: true, reader: "ok", helper: "off" });
  });

  it("is off, without asking anyone, when no self-hosted reader is configured", async () => {
    const fetchImpl = server(200);
    expect(await readerReadiness({ AI_PROVIDER: "none" }, fetchImpl)).toEqual({
      ok: false,
      reader: "off",
      helper: "off",
    });
    expect(await readerReadiness({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "x" }, fetchImpl)).toMatchObject({
      reader: "off",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never shows the address, the key or the model names", async () => {
    const shown = JSON.stringify(await readerReadiness(env, server(401)));
    expect(shown).not.toContain("models.test");
    expect(shown).not.toContain("kkkk");
    expect(shown).not.toContain("qwen");
  });
});

describe("GET /health/reader", () => {
  it("answers 503 while no reader is ready, and /health stays as it was for the site", async () => {
    const { handleApiRequest } = await import("@/server/api/handler");
    vi.stubEnv("AI_PROVIDER", "none");
    try {
      const reader = await handleApiRequest(new Request("http://localhost/api/health/reader"));
      expect(reader.status).toBe(503);
      expect(await reader.json()).toEqual({ ok: false, reader: "off", helper: "off" });
      const health = await handleApiRequest(new Request("http://localhost/api/health"));
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true, features: { reportChat: true } });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
