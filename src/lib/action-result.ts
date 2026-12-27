/**
 * The outcome of an action the user started: data, or a refusal they should see. `unanswered`: no answer came, so the
 * action may or may not have been done.
 */
export type ActionResult<T = null> = { ok: true; data: T } | { ok: false; error: string; unanswered?: true };
