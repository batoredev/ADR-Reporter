import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { MAX_PDF_BYTES } from "./inspection-limits.mjs";
import { parseCount, type Inspection } from "./inspection-result";

let active = 0;
const waiting = new Set<() => void>();
export const inspectionCapacity = 6;

async function reserve() {
  if (active < 2) {
    active++;
    return;
  }
  if (active + waiting.size >= inspectionCapacity) throw new Error("PDF inspection busy");
  await new Promise<void>((resolve, reject) => {
    const start = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      waiting.delete(start);
      reject(new Error("PDF inspection busy"));
    }, 3000);
    waiting.add(start);
  });
}

/** Bound concurrency and discard the parser, including its object caches, after every file. */
export async function inspectUpload(bytes: Uint8Array): Promise<Inspection> {
  if (!bytes.length || bytes.length > MAX_PDF_BYTES) throw new Error("PDF inspection unavailable");
  await reserve();
  try {
    return await new Promise<Inspection>((accept, reject) => {
      const child = spawn(
        process.execPath,
        ["--max-old-space-size=128", "--experimental-strip-types", resolve("src/server/pdf/inspect-worker.mts")],
        {
          env: {
            NODE_ENV: "production",
            ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}),
          },
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
          timeout: 8000,
          killSignal: "SIGKILL",
        },
      );
      let output = "";
      child.stdin.on("error", () => child.kill("SIGKILL"));
      child.stdout.on("data", (data: Buffer) => {
        if (output.length + data.length > 32) child.kill("SIGKILL");
        else output += data.toString("ascii");
      });
      child.on("error", reject);
      child.on("close", (code) => {
        try {
          if (code !== 0) throw new Error("PDF inspection stopped");
          accept(parseCount(output));
        } catch (error) {
          reject(error);
        }
      });
      child.stdin.end(bytes);
    });
  } finally {
    const next = waiting.values().next().value;
    if (next) {
      waiting.delete(next);
      next();
    } else active--;
  }
}
