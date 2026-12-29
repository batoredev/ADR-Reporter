import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../deploy/kaggle/front-door/worker.mjs";

const KEY = "k".repeat(64);
const NOTEBOOK = "https://quiet-river-1234.trycloudflare.com";
type Kv = { get: (key: string) => Promise<string | null>; put: (key: string, value: string) => Promise<void> };
function kv(start?: string): Kv & { value?: string } {
  const store: Kv & { value?: string } = {
    value: start,
    get: async () => store.value ?? null,
    put: async (_k, v) => {
      store.value = v;
    },
  };
  return store;
}
const call = (env: object, path: string, init: RequestInit = {}) =>
  worker.fetch(new Request(`https://adr-reader.example.workers.dev${path}`, init), env) as Promise<Response>;
const register = (env: object, address: string, key = KEY, method = "PUT") =>
  call(env, "/_register", {
    method,
    body: method === "GET" ? undefined : address,
    headers: { authorization: `Bearer ${key}` },
  });

describe("the reader's front door", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("takes a new trycloudflare address only with the access key", async () => {
    const store = kv();
    const env = { MODEL_SERVER_TOKEN: KEY, READER: store };
    expect((await register(env, NOTEBOOK, "x".repeat(64))).status).toBe(401);
    expect((await register(env, NOTEBOOK, "")).status).toBe(401);
    expect((await register(env, NOTEBOOK, KEY, "GET")).status).toBe(405);
    expect((await register(env, "https://evil.example.com")).status).toBe(400);
    expect((await register(env, `${NOTEBOOK}/path`)).status).toBe(400);
    expect(store.value).toBeUndefined();
    expect((await register(env, `${NOTEBOOK}\n`)).status).toBe(204);
    expect(store.value).toBe(NOTEBOOK);
  });

  it("refuses every address while the front door has no key of its own", async () => {
    const store = kv();
    expect((await register({ MODEL_SERVER_TOKEN: "", READER: store }, NOTEBOOK, "")).status).toBe(401);
    expect(store.value).toBeUndefined();
  });

  it("answers 503 before the notebook has told it an address", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const answer = await call({ MODEL_SERVER_TOKEN: KEY, READER: kv() }, "/api/tags");
    expect(answer.status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("passes a request on unchanged, with its key, body and answer, but without this hop's headers", async () => {
    const upstream = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(null, { status: 204, headers: { "X-PDF-SHA256": "abc", "X-PDF-Result": "1" } }),
    );
    vi.stubGlobal("fetch", upstream);
    const answer = await call({ MODEL_SERVER_TOKEN: KEY, READER: kv(NOTEBOOK) }, "/inspect?x=1", {
      method: "POST",
      body: new Uint8Array([37, 80, 68, 70]),
      headers: {
        authorization: "Bearer pdf-key",
        "content-type": "application/pdf",
        "cf-connecting-ip": "1.2.3.4",
        "x-forwarded-for": "1.2.3.4",
      },
    });
    expect(answer.status).toBe(204);
    expect(answer.headers.get("X-PDF-SHA256")).toBe("abc");
    expect(answer.headers.get("X-PDF-Result")).toBe("1");
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe(`${NOTEBOOK}/inspect?x=1`);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(new Uint8Array(init.body as ArrayBuffer)).toEqual(new Uint8Array([37, 80, 68, 70]));
    const headers = init.headers as Headers;
    expect(headers.get("authorization")).toBe("Bearer pdf-key");
    expect(headers.get("content-type")).toBe("application/pdf");
    expect(headers.get("cf-connecting-ip")).toBeNull();
    expect(headers.get("x-forwarded-for")).toBeNull();
    expect(headers.get("host")).toBeNull();
  });

  it("streams a reader's reply as it comes, and says so when the notebook is gone", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"message":{"content":"a"}}\n', { status: 200 })),
    );
    const env = { MODEL_SERVER_TOKEN: KEY, READER: kv(NOTEBOOK) };
    const answer = await call(env, "/api/chat", { method: "POST", body: "{}" });
    expect(await answer.text()).toContain('"content":"a"');
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    expect((await call(env, "/api/tags")).status).toBe(502);
  });

  it("never passes requests on to a stored address that is not a trycloudflare one", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    expect((await call({ MODEL_SERVER_TOKEN: KEY, READER: kv("https://evil.example.com") }, "/api/tags")).status).toBe(
      503,
    );
    expect(upstream).not.toHaveBeenCalled();
  });
});
