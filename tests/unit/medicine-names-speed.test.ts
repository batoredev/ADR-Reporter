import { expect, it } from "vitest";
import { strengthOf } from "@/lib/domain/medicines";

it("looks for a strength in a very long run of digits without keeping the server busy", () => {
  const started = performance.now();
  expect(strengthOf(`Dolo ${"1".repeat(40_000)}x`)).toBeNull();
  expect(performance.now() - started).toBeLessThan(500);
});
