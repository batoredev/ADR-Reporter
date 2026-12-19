// The API on Node.js for local development and tests: `npm run dev:api`.
import "dotenv/config";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { handleApiRequest } from "./handler";

const port = Number(process.env.API_PORT ?? 8000);

async function answer(req: IncomingMessage, res: ServerResponse) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) value.forEach((v) => headers.append(name, v));
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const request = new Request(`http://localhost:${port}${req.url}`, {
    method: req.method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream) : undefined,
    // Required by Node.js for streamed request bodies.
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
  const response = await handleApiRequest(request);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

createServer((req, res) => {
  // A request that cannot be handled (e.g. the TRACE method) must not stop the server for everyone.
  answer(req, res).catch((error) => {
    console.error(error);
    if (!res.headersSent) res.writeHead(400);
    res.end();
  });
}).listen(port, () => console.log(`ADR Reporter API on http://localhost:${port}/api`));
