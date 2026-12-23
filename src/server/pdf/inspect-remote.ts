import { createHash } from "node:crypto";
import { parseCount, type Inspection } from "./inspection-result";
import { MAX_PDF_BYTES } from "./inspection-limits.mjs";

/** Supabase Edge uses only the institution's explicitly configured inspection service. */
export async function inspectUpload(bytes: Uint8Array): Promise<Inspection> {
  const endpoint = new URL(process.env.PDF_INSPECTOR_URL ?? "");
  const token = process.env.PDF_INSPECTOR_TOKEN ?? "";
  if (
    endpoint.protocol !== "https:" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    endpoint.pathname !== "/inspect" ||
    token.length < 32 ||
    !bytes.length ||
    bytes.length > MAX_PDF_BYTES
  )
    throw new Error("Invalid inspection settings");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/pdf" },
    body: new Uint8Array(bytes),
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (response.status !== 204 || response.headers.get("X-PDF-SHA256") !== digest) {
    await response.body?.cancel();
    throw new Error("PDF inspection failed");
  }
  return parseCount(response.headers.get("X-PDF-Result"));
}
