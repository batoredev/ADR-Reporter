// Keeps every local model reply on disk, so a change to the rules after the models is scored again in seconds instead
// of minutes per photo. Import it first in a scoring script and set AI_REPLY_CACHE to a folder:
//   AI_REPLY_CACHE=test-results/model-replies npm run ai:evaluate-chat -- --dir=...
// The same request (model, prompt, photo and options) gets the saved reply; anything new goes to the model and is
// saved. AI_REPLY_CACHE_ONLY=1 refuses new requests, for a replay that must not start a model. A chat request holds
// the day's date, so chat answers are asked again on another day; photo readings are not. The replies hold the
// photos' text as read, so the folder must stay outside git (test-results is ignored).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const folder = process.env.AI_REPLY_CACHE?.trim();
const CACHED = /\/(?:api\/chat|date-crops|read-text|reading-copy)$/;

if (folder) {
  mkdirSync(folder, { recursive: true });
  const send = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = init?.body;
    const { pathname, search } = URL.canParse(url) ? new URL(url) : { pathname: "", search: "" };
    if (!CACHED.test(pathname) || !(typeof body === "string" || body instanceof Uint8Array)) return send(input, init);
    const key = createHash("sha256")
      .update(pathname + search)
      .update(body)
      .digest("hex")
      .slice(0, 32);
    const file = path.join(folder, `${key}.txt`);
    if (existsSync(file)) return new Response(readFileSync(file));
    if (process.env.AI_REPLY_CACHE_ONLY === "1") throw new Error("No saved reply for this request.");
    const response = await send(input, init);
    if (!response.ok) return response;
    const reply = await response.text();
    // A reply cut off or stopped by an error is not kept: the next run asks again.
    const complete = url.endsWith("/api/chat") ? /"done"\s*:\s*true/.test(reply) && !/"error"\s*:/.test(reply) : true;
    if (complete) writeFileSync(file, reply);
    return new Response(reply);
  };
}
