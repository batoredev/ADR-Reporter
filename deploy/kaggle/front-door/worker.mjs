// The reader's front door: one address that never changes (a free workers.dev address on your Cloudflare account),
// for Supabase to keep. The Kaggle notebook gets a new temporary trycloudflare.com address at every start and tells
// the front door about it (PUT /_register with the access key); every other request is passed on to that address
// as it is. The notebook's own gateway still checks the access key on every request.

const ADDRESS = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/;
const KEY = "reader-address";
/** Headers that belong to this hop, not to the notebook. */
const HOP = new Set(["host", "connection", "content-length", "x-forwarded-for", "x-forwarded-proto", "x-real-ip"]);

/** Compares in time that does not depend on where the first difference is. */
function same(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

async function register(request, env) {
  if (request.method !== "PUT") return new Response(null, { status: 405 });
  // Trimmed: a key piped in from PowerShell arrives with a line break.
  const key = (env.MODEL_SERVER_TOKEN ?? "").trim();
  if (key.length < 32 || !same(request.headers.get("authorization") ?? "", `Bearer ${key}`))
    return new Response(null, { status: 401 });
  const address = (await request.text()).trim();
  if (!ADDRESS.test(address)) return new Response("Only a trycloudflare.com address is taken.", { status: 400 });
  await env.READER.put(KEY, address);
  return new Response(null, { status: 204 });
}

async function pass(request, env) {
  const address = await env.READER.get(KEY);
  if (!address || !ADDRESS.test(address)) return new Response("The reader is not running.", { status: 503 });
  const url = new URL(request.url);
  const headers = new Headers();
  for (const [name, value] of request.headers) if (!HOP.has(name) && !name.startsWith("cf-")) headers.set(name, value);
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
  let answer;
  try {
    answer = await fetch(address + url.pathname + url.search, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
    });
  } catch {
    return new Response("The reader did not answer.", { status: 502 });
  }
  return new Response(answer.body, { status: answer.status, headers: answer.headers });
}

const frontDoor = {
  async fetch(request, env) {
    return new URL(request.url).pathname === "/_register" ? register(request, env) : pass(request, env);
  },
};

export default frontDoor;
