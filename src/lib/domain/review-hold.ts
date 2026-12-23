export type Hold = {
  versionNo: number;
  reason: string;
  due: string;
  requestedId: string | null;
  requestedName: string | null;
};

type Event = { id: string; action: string; details: unknown };

// A release or opinion must name the exact hold, even if two events share a timestamp.
export function openHold(events: Event[], versionNo: number) {
  const closed = new Set(
    events.filter((e) => e.action === "REVIEW_HOLD_CLOSED").map((e) => (e.details as { holdId: string }).holdId),
  );
  const active = events.find(
    (e) => e.action === "REVIEW_HELD" && (e.details as Hold).versionNo === versionNo && !closed.has(e.id),
  );
  if (!active) return null;
  const reply = events.find(
    (e) => e.action === "SECOND_OPINION_RECORDED" && (e.details as { holdId: string }).holdId === active.id,
  );
  return {
    id: active.id,
    ...(active.details as Hold),
    opinion: reply ? (reply.details as { reason: string }).reason : null,
  };
}

export const NOTICE_LABELS = {
  ASSIGNED: "A report was assigned to you",
  REASSIGNED: "A report was transferred to another reviewer",
  OPINION: "A second opinion was requested",
  RESPONDED: "A second opinion is ready",
  APPROVED: "Your report was approved",
  RETURNED: "Your report was returned for correction",
  COMMENT: "There is a new comment on your report",
  REPLY: "A reporter replied to a review",
} as const;
export type NoticeKind = keyof typeof NOTICE_LABELS;
