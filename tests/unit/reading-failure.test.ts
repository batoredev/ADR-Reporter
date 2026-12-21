import { afterEach, describe, expect, it, vi } from "vitest";
import { chatExtractionSchema } from "@/lib/domain/chat-extraction";
import { AiError, AiUnavailableError, failureKind, generateWithFallback, type AiProvider } from "@/server/ai/provider";
import { createOllamaProvider } from "@/server/ai/ollama";
import { createTwoStepProvider } from "@/server/ai/two-step";

const photo = { bytes: new Uint8Array([0xff, 0xd8, 0xff]), mimeType: "image/jpeg" as const };
const read = (providers: AiProvider[], totalTimeoutMs?: number) =>
  generateWithFallback(
    { task: "extract-document", system: "", prompt: "Read", document: photo, schema: chatExtractionSchema },
    { providers, totalTimeoutMs },
  ).then(
    () => null,
    (error) => failureKind(error),
  );
/** A reading service that answers every request the same way. */
const service = (status: number, reply: object = {}) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(reply), { status }));
const oneStep = (status: number, reply?: object) =>
  createOllamaProvider({ baseUrl: "http://reader.test", model: "m", fetchImpl: service(status, reply) });
const failing = (message: string): AiProvider => ({
  name: message,
  model: "m",
  tier: "free",
  canRead: () => true,
  generate: async () => {
    throw new AiError(message);
  },
});

describe("why a reading failed decides whether to try again", () => {
  afterEach(() => vi.restoreAllMocks());

  it("an almost empty transcription means the photo itself cannot be read", async () => {
    const reader = createTwoStepProvider({
      baseUrl: "http://reader.test",
      visionModel: "v",
      textModel: "t",
      fetchImpl: service(200, { message: { content: "Rx" }, done: true }),
    });
    expect(await read([reader])).toBe("UNREADABLE");
  });

  it("two readings that disagree mean the photo itself cannot be read", async () => {
    const answers = [
      "Tab Augmentin 625 Duo one tablet twice daily for five days after food",
      "Zinc oxide cream apply to the hands every night before sleeping please",
    ];
    const reader = createTwoStepProvider({
      baseUrl: "http://reader.test",
      visionModel: "v",
      textModel: "t",
      fetchImpl: vi.fn<typeof fetch>(
        async () => new Response(JSON.stringify({ message: { content: answers.shift() ?? "" }, done: true })),
      ),
    });
    expect(await read([reader])).toBe("UNREADABLE");
  });

  it("a photo that one service found unreadable is not asked again because another was busy", async () => {
    expect(await read([failing("The document could not be read reliably."), oneStep(503)])).toBe("UNREADABLE");
  });

  // 429 can be a limit per minute, which passes.
  it.each([429, 500, 502, 503])("a busy service (%i) is worth several tries", async (status) => {
    expect(await read([oneStep(status)])).toBe("TEMPORARY");
  });

  it.each([400, 401, 402, 403, 404, 413, 415, 422])("a refusal (%i) is not", async (status) => {
    expect(await read([oneStep(status)])).toBe("UNAVAILABLE");
  });

  it("a server that cannot be reached is worth several tries", async () => {
    const down = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    expect(await read([createOllamaProvider({ baseUrl: "http://reader.test", model: "m", fetchImpl: down })])).toBe(
      "TEMPORARY",
    );
  });

  it("one service that may recover is enough to try again", async () => {
    expect(await read([oneStep(401), oneStep(503)])).toBe("TEMPORARY");
  });

  it("running out of time is told apart, because the next try takes as long", async () => {
    const stuck: AiProvider = { ...failing("stuck"), generate: () => new Promise(() => undefined) };
    expect(await read([stuck], 20)).toBe("STUCK");
  });

  it.each(["", "no JSON", "{}"])(
    "so is an unusable reply (%j), because the next one is mostly the same",
    async (content) => {
      expect(await read([oneStep(200, { message: { content }, done: true })])).toBe("STUCK");
    },
  );

  it("nothing set up, and errors that are not about reading", async () => {
    expect(await read([])).toBe("UNAVAILABLE");
    expect(failureKind(new AiUnavailableError("None can read this kind of file.", []))).toBe("UNAVAILABLE");
    expect(failureKind(new Error("connection reset"))).toBe("TEMPORARY");
  });
});
