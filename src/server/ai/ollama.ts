import "server-only";
import { replyJsonSchema, toBase64 } from "./json-schema";
import { AiError, parseReply, type AiProvider } from "./types";

export const OLLAMA_CLOUD_URL = "https://ollama.com";

interface OllamaReply {
  message?: { content?: string };
  /** "stop" when complete, "length" when it hit num_predict. */
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

/**
 * Ollama's reply, asked for as a stream so the response starts with the first word: Node's fetch gives up when a
 * server sends nothing for 5 minutes, and a laptop can take longer than that to read a photo. Reads one plain JSON
 * reply too. `enough` is asked after each written line whether the rest is worth waiting for; when it is not, the
 * connection is closed, which also stops the model.
 */
export async function readOllamaReply(response: Response, enough?: (content: string) => boolean): Promise<OllamaReply> {
  const text = await (
    enough && response.ok && response.body ? readUntil(response.body, enough) : response.text()
  ).catch(() => "");
  try {
    return JSON.parse(text) as OllamaReply;
  } catch {
    // A stream: one JSON object per line.
  }
  const reply: OllamaReply = {};
  let content = "";
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let chunk: OllamaReply & { done?: boolean };
    try {
      chunk = JSON.parse(line) as OllamaReply & { done?: boolean };
    } catch {
      continue;
    }
    content += chunk.message?.content ?? "";
    if (chunk.error) reply.error = chunk.error;
    if (chunk.done) {
      reply.done_reason = chunk.done_reason;
      reply.prompt_eval_count = chunk.prompt_eval_count;
      reply.eval_count = chunk.eval_count;
    }
  }
  reply.message = { content };
  return reply;
}

async function readUntil(body: ReadableStream<Uint8Array>, enough: (content: string) => boolean): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let read = 0;
  let content = "";
  for (;;) {
    const { done, value } = await reader.read();
    text += done ? decoder.decode() : decoder.decode(value, { stream: true });
    if (done) return text;
    let lines = 0;
    for (let end = text.indexOf("\n", read); end >= 0; end = text.indexOf("\n", read)) {
      const line = text.slice(read, end);
      read = end + 1;
      try {
        const part = (JSON.parse(line) as OllamaReply).message?.content ?? "";
        content += part;
        if (part.includes("\n")) lines++;
      } catch {
        // Not a piece of the reply: readOllamaReply decides what it is.
      }
    }
    if (lines && enough(content)) {
      await reader.cancel().catch(() => undefined);
      return text;
    }
  }
}

/**
 * Ollama's /api/chat over plain fetch: Ollama Cloud (https://ollama.com, with
 * OLLAMA_API_KEY) or any Ollama server the Edge Function can reach. A
 * function in the cloud cannot reach Ollama on someone's own computer.
 *
 * Local servers use schema-constrained output. Cloud requests include the
 * schema in the prompt and are validated after generation because Ollama Cloud
 * does not support the format parameter. Invalid replies fall back safely.
 * Ollama reads images, not PDF files; the router skips it for PDFs.
 */
export function createOllamaProvider(config: {
  baseUrl: string;
  apiKey?: string;
  model: string;
  /** Context window in tokens; the server's default when unset. */
  numCtx?: number;
  fetchImpl?: typeof fetch;
}): AiProvider {
  const doFetch = config.fetchImpl ?? fetch;
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const cloud = new URL(baseUrl).hostname === "ollama.com" || /:.*cloud$/.test(config.model);
  return {
    name: "ollama",
    model: config.model,
    tier: "free",
    canRead: (mimeType) => mimeType === "image/png" || mimeType === "image/jpeg",
    async generate({ system, prompt, document, schema, maxOutputTokens, signal }) {
      const jsonSchema = replyJsonSchema(schema);
      const user: Record<string, unknown> = { role: "user", content: prompt };
      if (document) user.images = [toBase64(document.bytes)];
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}/api/chat`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: config.model,
            stream: true,
            think: false,
            // Cloud does not support constrained structured outputs. Supply the
            // schema in the prompt and validate locally; invalid JSON falls back.
            ...(!cloud ? { format: jsonSchema } : {}),
            options: {
              temperature: 0,
              num_predict: maxOutputTokens ?? 8192,
              ...(config.numCtx ? { num_ctx: config.numCtx } : {}),
            },
            messages: [
              {
                role: "system",
                content: `${system}\n\nReply with JSON only, matching this JSON Schema:\n${JSON.stringify(jsonSchema)}`,
              },
              user,
            ],
          }),
          signal,
        });
      } catch {
        throw new AiError(signal?.aborted ? "Ollama took too long to answer." : "Could not reach Ollama.");
      }
      const reply = await readOllamaReply(response);
      if (signal?.aborted) throw new AiError("Ollama took too long to answer.");
      if (!response.ok) {
        const status = response.status;
        if (status === 401 || status === 403) throw new AiError("Ollama rejected the API key (OLLAMA_API_KEY).");
        if (status === 429) throw new AiError("Ollama's usage limit is reached for now.");
        if (status === 404) throw new AiError(`The Ollama model "${config.model}" was not found.`);
        if (status === 402)
          throw new AiError("Ollama needs payment: the account's usage allowance for this model is used up (402).");
        throw new AiError(`Ollama returned an error (${status}).`);
      }
      if (reply.error) throw new AiError(`Ollama stopped with an error: ${reply.error.slice(0, 200)}`);
      if (reply.done_reason === "length") throw new AiError("Ollama's reply was cut off.");
      return {
        output: parseReply(schema, reply.message?.content, "Ollama"),
        meta: { promptTokens: reply.prompt_eval_count ?? null, outputTokens: reply.eval_count ?? null },
      };
    },
  };
}
