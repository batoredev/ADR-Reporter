import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, it, afterEach, vi } from "vitest";
import { inspectUpload } from "@/server/pdf/inspect-remote";
import { createInspectionService } from "@/server/pdf/inspection-service";
import { MAX_PDF_BYTES, MAX_PDF_PAGES } from "@/server/pdf/inspection-limits.mjs";
import { UPLOAD_LIMITS } from "@/lib/domain/report-chat";
import { parseCount } from "@/server/pdf/inspection-result";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("keeps the upload limits and rejects absent or malformed inspection replies", () => {
  expect(MAX_PDF_BYTES).toBe(UPLOAD_LIMITS.fileBytes);
  expect(MAX_PDF_PAGES).toBe(UPLOAD_LIMITS.pagesPerPdf);
  for (const result of [null, "", "-1", "1.5", "1e1", "01", "22", "NaN", "true"])
    expect(() => parseCount(result)).toThrow();
  expect(parseCount("21")).toBe(21);
  expect(() => createInspectionService("")).toThrow();
});

it("sends only to a configured HTTPS inspector and checks the digest before trusting its result", async () => {
  const bytes = new Uint8Array([37, 80, 68, 70, 45]);
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  vi.stubEnv("PDF_INSPECTOR_TOKEN", randomUUID());
  for (const url of [
    "",
    "http://test.invalid/inspect",
    "https://test.invalid/other",
    "https://test.invalid/inspect?debug=true",
  ]) {
    vi.stubEnv("PDF_INSPECTOR_URL", url);
    await expect(inspectUpload(bytes)).rejects.toThrow();
  }
  expect(send).not.toHaveBeenCalled();
  vi.stubEnv("PDF_INSPECTOR_URL", "https://test.invalid/inspect");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const reply = (hash: string) =>
    new Response(null, { status: 204, headers: { "X-PDF-Result": "2", "X-PDF-SHA256": hash } });
  send.mockResolvedValueOnce(reply("other")).mockResolvedValueOnce(reply(digest));
  await expect(inspectUpload(bytes)).rejects.toThrow();
  expect(await inspectUpload(bytes)).toBe(2);
  expect(send.mock.calls[1][1]).toMatchObject({ method: "POST", body: bytes, redirect: "error" });
});

it("inspects the real blank template in fresh processes through a private local service", async () => {
  const token = randomUUID();
  const service = createInspectionService(token);
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  try {
    const addr = service.address();
    if (!addr || typeof addr === "string") throw Error("No port");
    const url = "http://127.0.0.1:" + addr.port + "/inspect";
    const pdf = new Uint8Array(await readFile("docs/reference/ADRRF_2.pdf"));
    const post = (body: Uint8Array, secret: string = token) =>
      fetch(url, {
        method: "POST",
        headers: { Authorization: "Bearer " + secret, "Content-Type": "application/pdf" },
        body: new Uint8Array(body),
      });
    const refused = await Promise.all(Array.from({ length: 8 }, () => post(pdf, "wrong")));
    for (const response of refused) {
      expect(response.status).toBe(401);
      expect(response.headers.has("X-PDF-Result")).toBe(false);
      expect(await response.text()).toBe("");
    }
    expect((await post(new Uint8Array([1, 2, 3]))).status).toBe(415);
    const malformed = await post(new TextEncoder().encode("%PDF-broken"));
    expect(malformed.headers.get("X-PDF-Result")).toBe("null");
    for (const response of await Promise.all([post(pdf), post(pdf), post(pdf)])) {
      expect(response.status).toBe(204);
      expect(response.headers.get("X-PDF-Result")).toBe("2");
      expect(response.headers.get("X-PDF-SHA256")).toBe(createHash("sha256").update(pdf).digest("hex"));
      expect(await response.text()).toBe("");
    }
  } finally {
    service.close();
    await once(service, "close");
  }
}, 30000);
