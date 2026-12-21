/** Names of services and settings. "AI" only as a word of its own: "again", "details" and "wait" contain it too. */
const SERVICE_DETAILS =
  /Ollama|Gemini|Claude|Anthropic|\bproviders?\b|\bmodels?\b|API[_ -]?key|\bschema\b|\btokens?\b|\brate.limit|\bquota\b/i;

/** Keep service configuration and provider diagnostics out of product messages. */
export function toolError(message: string): string {
  if (/\bAI\b/.test(message) || SERVICE_DETAILS.test(message)) {
    return "This step could not be completed. Try again shortly, or enter the details manually.";
  }
  return message;
}
