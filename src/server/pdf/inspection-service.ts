import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { MAX_PDF_BYTES } from "./inspection-limits.mjs";
import { inspectUpload, inspectionCapacity } from "./inspect-upload";

/** Private HTTP upstream behind the institution's TLS terminator. No file or payload logging. */
export function createInspectionService(token: string) {
  if (token.trim() !== token || token.length < 32) throw new Error("Set a private PDF_INSPECTOR_TOKEN");
  const expected = Buffer.from("Bearer " + token);
  let active = 0;
  return createServer(
    { requestTimeout: 12000, headersTimeout: 5000, connectionsCheckingInterval: 1000 },
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Connection", "close");
      const declared = Number(req.headers["content-length"]);
      const end = (status: number) => {
        res.statusCode = status;
        // Closing a socket with an upload still in flight can turn an early
        // refusal into ECONNRESET. Drain only a known, bounded body without
        // retaining or parsing it. The server's request timeout still applies.
        if (status >= 400 && !req.readableEnded && !req.destroyed && declared > 0 && declared <= MAX_PDF_BYTES) {
          req.once("end", () => res.end());
          req.once("error", () => res.destroy());
          req.resume();
          return;
        }
        res.end();
      };
      if (req.method !== "POST" || req.url !== "/inspect") return end(404);
      const supplied = Buffer.from(req.headers.authorization ?? "");
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return end(401);
      if (req.headers["content-type"] !== "application/pdf" || req.headers["content-encoding"]) return end(415);
      if (declared > MAX_PDF_BYTES) return end(413);
      if (active >= inspectionCapacity) return end(503);
      active++;
      try {
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          length += chunk.length;
          if (length > MAX_PDF_BYTES) return end(413);
          chunks.push(chunk);
        }
        if (!length || !req.complete) return end(400);
        const bytes = Buffer.concat(chunks, length);
        if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return end(415);
        const result = await inspectUpload(bytes);
        res.setHeader("X-PDF-SHA256", createHash("sha256").update(bytes).digest("hex"));
        res.setHeader("X-PDF-Result", JSON.stringify(result));
        end(204);
      } catch {
        end(503);
      } finally {
        active--;
      }
    },
  );
}
