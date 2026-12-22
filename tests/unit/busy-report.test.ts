// Two people saving the same report at once: the one who has to wait too long is told what happened and what to do.
import { expect, it, vi } from "vitest";
import { Prisma } from "@/generated/prisma/client";

const thrown = vi.hoisted(() => ({ error: null as unknown }));
vi.mock("@/server/api/routes", () => ({
  routes: [
    {
      method: "POST",
      path: "/save",
      auth: false,
      handler: () => {
        throw thrown.error;
      },
    },
  ],
}));
const { handleApiRequest } = await import("@/server/api/handler");

const save = () => handleApiRequest(new Request("http://localhost/api/save", { method: "POST" }));
const busy = (code: string) =>
  new Prisma.PrismaClientKnownRequestError("Transaction already closed", { code, clientVersion: "7" });

it("tells the person to try again when another save of the same report kept theirs waiting too long", async () => {
  for (const code of ["P2028", "P2034"]) {
    thrown.error = busy(code);
    const response = await save();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Someone else is saving this report right now. Try again in a moment.",
      code: "CONFLICT",
    });
  }
});

it("keeps the general answer for every other server error", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const error of [busy("P2002"), new Error("boom")]) {
    thrown.error = error;
    const response = await save();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Something went wrong on the server. Please try again." });
  }
});
