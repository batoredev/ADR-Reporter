import "server-only";
import { ALLOW_PAID_AI } from "./config";
import { createAnthropicProvider } from "./anthropic";
import { createFixtureProvider } from "./fixture";
import { createGeminiProvider } from "./gemini";
import { createOllamaProvider, OLLAMA_CLOUD_URL } from "./ollama";
import { createTwoStepProvider } from "./two-step";
import { AiError, parseFitting, storable, type AiProvider, type DocumentMimeType, type GenerateRequest } from "./types";

export { AiError, type AiProvider, type AiTask, type DocumentMimeType } from "./types";

export const DEFAULT_GEMINI_MODELS = ["gemini-3.8-flash", "gemini-3.5-flash-lite"];
export const DEFAULT_OLLAMA_MODEL = "gemma4:31b";
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";

export interface AiStatus {
  available: boolean;
  /** First provider tried (kept for older screens). */
  provider: string;
  model: string | null;
  /** Every provider and model, in the order they are tried. */
  chain: { provider: string; model: string; tier: AiProvider["tier"] }[];
  paidEnabled: boolean;
  reason?: string;
}

type Env = Record<string, string | undefined>;

const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * The providers to try, in order, from the environment (.env locally,
 * Edge Function secrets in Supabase):
 *
 *   AI_PROVIDER       none | fixture | a comma list such as "gemini,ollama,anthropic"
 *                     (default: disabled, auto only uses an explicitly configured Ollama endpoint)
 *   GEMINI_API_KEY    enables Gemini; GEMINI_MODEL is a comma list tried in turn
 *   OLLAMA_API_KEY    enables Ollama Cloud; OLLAMA_BASE_URL points at another Ollama server instead;
 *                     OLLAMA_NUM_CTX optionally sets the context window (for a local model on a small GPU);
 *                     OLLAMA_TEXT_MODEL makes documents read in two steps: OLLAMA_MODEL transcribes, it structures
 *   ANTHROPIC_API_KEY enables Claude; ANTHROPIC_MODEL (default claude-sonnet-5-5), AI_EFFORT optional
 *
 * A provider without its key is skipped, never an error.
 */
export function configuredProviders(env: Env = process.env): AiProvider[] {
  const setting = (env.AI_PROVIDER ?? "").trim().toLowerCase();
  if (!setting || setting === "none") return [];
  if (setting === "fixture") return [createFixtureProvider()];
  const order = setting === "auto" ? (env.OLLAMA_BASE_URL?.trim() ? ["ollama"] : []) : list(setting);
  const providers: AiProvider[] = [];
  for (const name of [...new Set(order)]) {
    if (name === "gemini") {
      const apiKey = env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();
      if (!apiKey) continue;
      const models = list(env.GEMINI_MODEL).length ? list(env.GEMINI_MODEL) : DEFAULT_GEMINI_MODELS;
      for (const model of models) providers.push(createGeminiProvider({ apiKey, model }));
    } else if (name === "ollama") {
      const apiKey = env.OLLAMA_API_KEY?.trim();
      const baseUrl = env.OLLAMA_BASE_URL?.trim() || (apiKey ? OLLAMA_CLOUD_URL : "");
      if (!baseUrl) continue;
      const models = list(env.OLLAMA_MODEL).length ? list(env.OLLAMA_MODEL) : [DEFAULT_OLLAMA_MODEL];
      // A smaller context lets a local model fit in a small GPU (a 65k default on a 4 GB card mostly runs on CPU).
      const numCtx = Number(env.OLLAMA_NUM_CTX) > 0 ? Math.floor(Number(env.OLLAMA_NUM_CTX)) : undefined;
      // A local vision model with OLLAMA_TEXT_MODEL reads documents in two steps (transcribe, then structure).
      const textModel = env.OLLAMA_TEXT_MODEL?.trim();
      for (const model of models)
        providers.push(
          textModel
            ? createTwoStepProvider({
                baseUrl,
                visionModel: model,
                textModel,
                numCtx,
                keepForLearning: env.LEARN_FROM_REPORTS?.trim().toLowerCase() === "on",
                doubleRead: env.OLLAMA_DOUBLE_READ?.trim().toLowerCase() !== "off",
                agreementLow: env.OLLAMA_AGREEMENT_LOW?.trim() ? Number(env.OLLAMA_AGREEMENT_LOW) : undefined,
                readingPixels:
                  Number(env.OLLAMA_READING_PIXELS) > 0 ? Math.floor(Number(env.OLLAMA_READING_PIXELS)) : undefined,
                detectorUrl: env.PACK_DETECTOR_URL?.trim() || undefined,
                chatModel: env.OLLAMA_CHAT_MODEL?.trim() || undefined,
                apiKey,
              })
            : createOllamaProvider({ baseUrl, apiKey, model, numCtx }),
        );
    } else if (name === "anthropic" && ALLOW_PAID_AI) {
      const apiKey = env.ANTHROPIC_API_KEY?.trim() || env.AI_API_KEY?.trim();
      if (!apiKey) continue;
      const model = env.ANTHROPIC_MODEL?.trim() || env.AI_MODEL?.trim() || DEFAULT_ANTHROPIC_MODEL;
      providers.push(createAnthropicProvider({ apiKey, model, effort: env.AI_EFFORT?.trim() || undefined }));
    }
  }
  return providers.sort((a, b) => Number(a.tier === "paid") - Number(b.tier === "paid"));
}

export function aiStatus(env: Env = process.env): AiStatus {
  const providers = configuredProviders(env);
  const chain = providers.map((p) => ({ provider: p.name, model: p.model, tier: p.tier }));
  if (providers.length)
    return {
      available: true,
      provider: providers[0].name,
      model: providers[0].model,
      chain,
      paidEnabled: ALLOW_PAID_AI,
    };
  const setting = (env.AI_PROVIDER ?? "").trim().toLowerCase();
  return {
    available: false,
    provider: setting || "none",
    model: null,
    chain,
    paidEnabled: ALLOW_PAID_AI,
    reason:
      !setting || setting === "none"
        ? "AI is switched off (AI_PROVIDER=none)."
        : "No enabled AI service is configured. Ask the administrator to connect Ollama or Gemini.",
  };
}

export interface AiAttempt {
  provider: string;
  model: string;
  error: string;
}

export interface AiOutcome<T> {
  output: T;
  provider: string;
  model: string;
  meta: Record<string, unknown>;
  /** Providers that were tried first and failed, with why. */
  attempts: AiAttempt[];
}

/** Thrown when no provider could do the job; carries every attempt for the record. */
export class AiUnavailableError extends AiError {
  constructor(
    message: string,
    readonly attempts: AiAttempt[],
  ) {
    super(message);
  }
}

const SKIPPED_RECENTLY = "Skipped: refused recently.";

/**
 * Why a document was not read, which decides whether another try can help:
 * - UNREADABLE: the photo itself. Another try ends the same way; a better photo helps.
 * - UNAVAILABLE: nothing is set up, or the service refuses (key, payment, file). Only the administrator can help.
 * - STUCK: it ran out of time or gave an unusable reply. One more try, because it mostly ends the same way.
 * - TEMPORARY: busy, restarting or out of reach. Worth several tries.
 */
export type ReadingFailure = "UNREADABLE" | "UNAVAILABLE" | "STUCK" | "TEMPORARY";
const FAILURE_RULES: [RegExp, ReadingFailure][] = [
  [/could not be read reliably/i, "UNREADABLE"],
  [/could not reach|busy|quota|usage limit|\((?:408|429|5\d\d)\)/i, "TEMPORARY"],
  [
    /\(4\d\d\)|rejected the API key|not allowed|was not found|is not available|no credit|declined|disabled/i,
    "UNAVAILABLE",
  ],
];
/** A service that saw the photo decides; otherwise the service most likely to recover does. */
const FAILURE_ORDER: ReadingFailure[] = ["UNREADABLE", "TEMPORARY", "STUCK", "UNAVAILABLE"];

export function failureKind(error: unknown): ReadingFailure {
  // Not about the reading service (the database was away for a moment).
  if (!(error instanceof AiUnavailableError)) return "TEMPORARY";
  const kinds = error.attempts
    .filter((a) => a.error !== SKIPPED_RECENTLY)
    .map((a) => FAILURE_RULES.find(([pattern]) => pattern.test(a.error))?.[1] ?? "STUCK");
  return FAILURE_ORDER.find((kind) => kinds.includes(kind)) ?? "UNAVAILABLE";
}

const ATTEMPT_TIMEOUT_MS: Record<string, number> = { gemini: 45_000, ollama: 60_000, anthropic: 100_000 };

/**
 * Services that refused recently are skipped for a while instead of being asked
 * again for every page: 10 minutes after a payment, quota or key refusal,
 * 30 seconds after "busy" or a timeout. When every service is cooling down,
 * all are tried anyway.
 */
const cooldowns = new Map<string, number>();
const COOLDOWN_RULES: [RegExp, number][] = [
  [/\b402\b|payment|quota|usage allowance|rejected the API key/i, 10 * 60_000],
  [/busy|too long|high demand|\b5\d\d\b/i, 30_000],
];
export function resetProviderCooldowns() {
  cooldowns.clear();
}

/** The Edge Function stops a request at 150 s, so a reading there must end by 140 s. */
const EDGE_LIMIT_MS = 140_000;
/** On the Node server (a laptop or a GPU host) a slow, more accurate local model may take longer. */
const SERVER_LIMIT_MS = 30 * 60_000;

/**
 * How long one AI run may take: AI_TOTAL_TIMEOUT_MS (default 140 s), never more
 * than the Edge Function allows when running there.
 */
export function readingBudgetMs(asked?: number): number {
  const wanted = asked ?? (Number(process.env.AI_TOTAL_TIMEOUT_MS) || EDGE_LIMIT_MS);
  const onEdge = typeof (globalThis as { Deno?: unknown }).Deno !== "undefined";
  return Math.max(1, Math.min(wanted, onEdge ? EDGE_LIMIT_MS : SERVER_LIMIT_MS));
}

/**
 * Runs a request on the first provider that can do it: free ones first, then
 * paid. A busy, over-quota or failing provider hands over to the next one. The
 * whole run stays inside readingBudgetMs().
 */
export async function generateWithFallback<T>(
  request: GenerateRequest<T>,
  options: { providers?: AiProvider[]; totalTimeoutMs?: number; cooldowns?: boolean } = {},
): Promise<AiOutcome<T>> {
  const providers = (options.providers ?? configuredProviders())
    .filter((p) => p.tier !== "paid" || ALLOW_PAID_AI)
    .sort((a, b) => Number(a.tier === "paid") - Number(b.tier === "paid"));
  if (!providers.length) throw new AiUnavailableError("AI is not configured. Enter the details manually.", []);
  const mime: DocumentMimeType | undefined = request.document?.mimeType;
  const usable = mime ? providers.filter((p) => p.canRead(mime)) : providers;
  if (!usable.length)
    throw new AiUnavailableError("None of the configured AI services can read this kind of file. Try a photo.", []);

  const deadline = Date.now() + readingBudgetMs(options.totalTimeoutMs);
  const attempts: AiAttempt[] = [];
  // Cooldowns apply to the configured services only (tests pass their own).
  const tracked = options.cooldowns ?? !options.providers;
  const cooling = (p: AiProvider) => tracked && (cooldowns.get(`${p.name}:${p.model}`) ?? 0) > Date.now();
  const ready = usable.filter((p) => !cooling(p));
  for (const p of usable.filter(cooling)) attempts.push({ provider: p.name, model: p.model, error: SKIPPED_RECENTLY });
  const order = ready.length ? ready : usable;
  for (const [index, provider] of order.entries()) {
    if (request.signal?.aborted) throw new AiUnavailableError("AI request cancelled.", attempts);
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      attempts.push({ provider: provider.name, model: provider.model, error: "Skipped: out of time." });
      continue;
    }
    const controller = new AbortController();
    // Reserve time for every remaining provider, including the last fallback.
    // OLLAMA_TIMEOUT_MS gives a slow local model (the two-step reader on a laptop GPU) longer, within the total.
    const ollamaLimit = Number(process.env.OLLAMA_TIMEOUT_MS) > 0 ? Number(process.env.OLLAMA_TIMEOUT_MS) : undefined;
    const limit = (provider.name === "ollama" ? ollamaLimit : undefined) ?? ATTEMPT_TIMEOUT_MS[provider.name] ?? 60_000;
    const timeout = Math.min(limit, remaining / (order.length - index));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => controller.abort();
    request.signal?.addEventListener("abort", cancel, { once: true });
    let rejectAbort: (() => void) | undefined;
    const interrupted = new Promise<never>((_, reject) => {
      rejectAbort = () =>
        reject(new AiError(request.signal?.aborted ? "AI request cancelled." : "Service took too long to answer."));
      controller.signal.addEventListener("abort", rejectAbort, { once: true });
      timer = setTimeout(cancel, timeout);
    });
    try {
      const result = await Promise.race([provider.generate({ ...request, signal: controller.signal }), interrupted]);
      // Validate again at the boundary, including injected/test providers.
      const output = parseFitting(request.schema, storable(result.output));
      if (!output.success) throw new AiError("Service returned an invalid response.");
      request.validateOutput?.(output.data);
      return {
        output: output.data,
        provider: provider.name,
        model: provider.model,
        meta: storable(result.meta),
        attempts,
      };
    } catch (error) {
      if (request.signal?.aborted) throw new AiUnavailableError("AI request cancelled.", attempts);
      const message = error instanceof AiError ? error.message : "Unexpected error.";
      attempts.push({ provider: provider.name, model: provider.model, error: message });
      const pause = COOLDOWN_RULES.find(([pattern]) => pattern.test(message))?.[1];
      if (tracked && pause) cooldowns.set(`${provider.name}:${provider.model}`, Date.now() + pause);
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", cancel);
      if (rejectAbort) controller.signal.removeEventListener("abort", rejectAbort);
    }
  }
  const last = attempts.at(-1)?.error ?? "No AI service answered.";
  throw new AiUnavailableError(
    attempts.length > 1 ? `No AI service could do this right now. Last reply: ${last} Try again later.` : last,
    attempts,
  );
}
