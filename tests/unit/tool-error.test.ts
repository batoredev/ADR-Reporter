import { describe, expect, it } from "vitest";
import { toolError } from "@/lib/api/tool-error";

describe("messages shown to the reporter", () => {
  // Each of these holds the letters "ai" inside an ordinary word (again, details, wait, failed).
  it.each([
    "The upload could not be read. Select your files again.",
    "Your session has ended. Sign in again.",
    "Too many failed attempts. Wait 15 minutes, then try again.",
    "The conversation changed. Refresh and try again.",
    "The document could not be read reliably. Upload a clearer image or PDF, or enter details manually.",
  ])("keeps the advice: %s", (message) => {
    expect(toolError(message)).toBe(message);
  });

  it.each([
    "Ollama took too long to answer.",
    "AI is not configured. Enter the details manually.",
    "No AI service could do this right now. Last reply: Could not reach Ollama. Try again later.",
    "Gemini rejected the API key (GEMINI_API_KEY).",
    'The model "reader:8b" was not found.',
    "The provider replied in the wrong format.",
    "The reply does not match the schema.",
    "The account's quota is used up for now.",
  ])("never shows how the reading service is set up: %s", (message) => {
    expect(toolError(message)).toBe(
      "This step could not be completed. Try again shortly, or enter the details manually.",
    );
  });
});
