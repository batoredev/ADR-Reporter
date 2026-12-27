import "server-only";

/**
 * Whether the self-hosted reading server answers, for an uptime monitor and the cutover checks
 * (GET /health/reader). It never shows the server's address, its access key or the model names.
 *
 * - reader: "ok" (answers and has every configured model), "unauthorised" (the access key was refused),
 *   "model-missing" (answers without one of the models), "unreachable" (no answer in time), or "off" (no
 *   self-hosted reader is configured).
 * - helper: "ok", "down", or "off" when PACK_DETECTOR_URL is not set (photos are then read without it).
 */
export type ReaderState = "ok" | "unauthorised" | "model-missing" | "unreachable" | "off";
export type HelperState = "ok" | "down" | "off";
export interface Readiness {
  ok: boolean;
  reader: ReaderState;
  helper: HelperState;
}

type Env = Record<string, string | undefined>;
const TIMEOUT_MS = 3_000;
const names = (value?: string) =>
  (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
/** Ollama lists "qwen3:4b" as "qwen3:4b" and a name without a tag as "name:latest". */
const tagged = (name: string) => (name.includes(":") ? name : `${name}:latest`);

async function get(fetchImpl: typeof fetch, url: string, apiKey?: string) {
  try {
    return await fetchImpl(url, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return null;
  }
}

export async function readerReadiness(env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<Readiness> {
  const setting = (env.AI_PROVIDER ?? "").trim().toLowerCase();
  const baseUrl = env.OLLAMA_BASE_URL?.trim().replace(/\/+$/, "");
  const usesOllama = setting === "auto" || names(setting).includes("ollama");
  if (!usesOllama || !baseUrl) return { ok: false, reader: "off", helper: "off" };
  const apiKey = env.OLLAMA_API_KEY?.trim() || undefined;
  const detectorUrl = env.PACK_DETECTOR_URL?.trim().replace(/\/+$/, "");

  const [tags, health] = await Promise.all([
    get(fetchImpl, `${baseUrl}/api/tags`, apiKey),
    detectorUrl ? get(fetchImpl, `${detectorUrl}/health`, apiKey) : Promise.resolve(null),
  ]);

  let reader: ReaderState;
  if (!tags) reader = "unreachable";
  else if (tags.status === 401 || tags.status === 403) reader = "unauthorised";
  else if (!tags.ok) reader = "unreachable";
  else {
    const body = (await tags.json().catch(() => ({}))) as { models?: { name?: string; model?: string }[] };
    const present = new Set((body.models ?? []).flatMap((m) => [m.name, m.model]).filter(Boolean) as string[]);
    const wanted = [...names(env.OLLAMA_MODEL), ...names(env.OLLAMA_TEXT_MODEL), ...names(env.OLLAMA_CHAT_MODEL)];
    reader = wanted.every((name) => present.has(tagged(name)) || present.has(name)) ? "ok" : "model-missing";
  }

  let helper: HelperState = "off";
  if (detectorUrl) {
    const answer = health?.ok ? ((await health.json().catch(() => ({}))) as { ok?: boolean }) : null;
    helper = answer?.ok === true ? "ok" : "down";
  }
  return { ok: reader === "ok" && helper !== "down", reader, helper };
}
