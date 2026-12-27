import "server-only";
import type { z } from "zod";
import { startOf } from "@/lib/domain/long-text";

export type DocumentMimeType = "image/png" | "image/jpeg" | "application/pdf";

/** Which job a request is for. Recorded with each run; the test provider answers by task. */
export type AiTask = "extract-document" | "narrative" | "consistency" | "guided" | "chat";

export interface GenerateRequest<T> {
  task: AiTask;
  /** Standing instructions (the rules the model must follow). */
  system: string;
  /** What to do with this particular input. */
  prompt: string;
  /** An uploaded document to read, if any. */
  document?: { bytes: Uint8Array; mimeType: DocumentMimeType };
  /** The reply must be JSON matching this schema; anything else is rejected. */
  schema: z.ZodType<T>;
  maxOutputTokens?: number;
  /** Task-specific semantic checks; throwing rejects a reply and tries the next provider. */
  validateOutput?: (output: T) => void;
  /** Aborts the attempt; the router moves on to the next provider. */
  signal?: AbortSignal;
}

export interface GenerateResult<T> {
  output: T;
  /** Provider metadata kept with the run (ids, token usage). Never the API key. */
  meta: Record<string, unknown>;
}

export interface AiProvider {
  /** Provider name, e.g. "gemini". Recorded with every run. */
  name: string;
  /** Model identifier. Recorded with every run. */
  model: string;
  /** Free tier or paid, shown to the user so the cost is never a surprise. */
  tier: "free" | "paid" | "test";
  canRead(mimeType: DocumentMimeType): boolean;
  generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>>;
}

/** A failure the reporter may see (service busy, key rejected, unreadable reply). The router tries the next provider. */
export class AiError extends Error {}

/** A reply without what the database cannot store: null characters, and halves of a character made of two. */
export function storable<T>(value: T): T {
  if (typeof value === "string") return value.replace(/\0|\p{Surrogate}/gu, "") as T;
  if (Array.isArray(value)) return value.map(storable) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, storable(item)])) as T;
  return value;
}

/**
 * Checks a reply against the schema. A detail longer than its field is shortened and marked as unclear: one long name
 * on a label must not cost everything else that was read on the page.
 */
export function parseFitting<T>(schema: z.ZodType<T>, json: unknown): z.ZodSafeParseResult<T> {
  const parsed = schema.safeParse(json);
  if (parsed.success) return parsed;
  const fitted = structuredClone(json);
  for (const issue of parsed.error.issues) {
    const field = issue.path.at(-1);
    const reading = issue.path
      .slice(0, -1)
      .reduce<unknown>((at, key) => (at as Record<PropertyKey, unknown>)[key], fitted) as Record<PropertyKey, unknown>;
    const long = field !== undefined && issue.code === "too_big" ? reading[field] : undefined;
    // Only a detail read from a document, which says for itself whether it is clear.
    if (typeof long !== "string" || !("uncertain" in reading) || !("sourceText" in reading)) return parsed;
    reading[field!] = startOf(long, Number((issue as { maximum: number | bigint }).maximum) - 1);
    if (field === "value") reading.uncertain = true;
  }
  return schema.safeParse(fitted);
}

/** Parses a JSON reply and checks it against the schema; a reply that does not fit is never used. */
export function parseReply<T>(schema: z.ZodType<T>, text: string | null | undefined, provider: string): T {
  if (!text) throw new AiError(`${provider} returned an empty reply.`);
  let json: unknown;
  try {
    json = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new AiError(`${provider} replied with text that is not JSON.`);
  }
  const parsed = parseFitting(schema, json);
  if (!parsed.success) throw new AiError(`${provider} replied in the wrong format.`);
  return parsed.data;
}
