import { afterAll, describe, it, expect } from "vitest";
import { nowAsLocalInput } from "@/lib/format";
import { openHold } from "@/lib/domain/review-hold";
import { db } from "@/server/db";
import { createDraft, saveDraft, submitCase } from "@/server/workflow/cases";
import { getCaseDetails } from "@/server/workflow/case-details";
import { getReviewQueue } from "@/server/workflow/queue";
import { approveCase, claimCase, reassignCase, releaseCase, returnCase } from "@/server/workflow/review";
import { reviewFollowup, unreadNotices, markNoticeRead } from "@/server/workflow/review-followup";
import { listSubmissionWork } from "@/server/workflow/submissions";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

describe.skipIf(!hasTestDb)("review follow-up and history", () => {
  afterAll(() => db.$disconnect());
  it("keeps one owner and the original request through a seven-reviewer handoff", async () => {
    const reporter = await userFor("pharmacist@demo.test");
    const reviewers = await Promise.all(
      [
        "hod",
        "chief.pharmacist",
        "amc.coordinator",
        "pharmacologist",
        "senior.pharmacist",
        "consultant",
        "pv.officer",
      ].map((name) => userFor(name + "@demo.test")),
    );
    const [owner, second, next] = reviewers;
    const { id } = await createDraft(reporter);
    const saved = await saveDraft(reporter, id, 0, form());
    await submitCase(reporter, id, { lockVersion: saved.lockVersion, declaration: true });
    await claimCase(owner, id);
    await reviewFollowup(owner, id, 1, {
      action: "HOLD",
      reason: "Verify documentation",
      due: nowAsLocalInput(new Date(Date.now() + 86400000)),
      requestedId: second.id,
    });
    const holdId = openHold((await getCaseDetails(owner, id)).timeline, 1)!.id;
    await expect(reassignCase(owner, id, second.id, "Shift change")).rejects.toMatchObject({ code: "CONFLICT" });
    await reassignCase(owner, id, next.id, "Shift change");
    for (const reviewer of reviewers) {
      const d = await getCaseDetails(reviewer, id);
      expect(d.c.assigneeId).toBe(next.id);
      expect(d.access.decide).toBe(reviewer.id === next.id);
      expect(openHold(d.timeline, 1)?.id).toBe(holdId);
    }
    const close = { action: "CLOSE", holdId, reason: "Verified supporting documents" };
    await expect(reviewFollowup(owner, id, 1, close)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await reviewFollowup(second, id, 1, { action: "OPINION", holdId, reason: "Checked the original record" });
    expect(
      (await unreadNotices(next)).items
        .filter((i) => i.caseId === id)
        .map((i) => i.kind)
        .sort(),
    ).toEqual(["ASSIGNED", "RESPONDED"]);
    await reviewFollowup(next, id, 1, close);
  }, 30000);
  it("enforces assignment, privacy, deadlines, version and a single independent response", async () => {
    const owner = await userFor("hod@demo.test");
    const second = await userFor("pharmacologist@demo.test");
    const reporter = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(reporter);
    const saved = await saveDraft(reporter, id, 0, form());
    await submitCase(reporter, id, { lockVersion: saved.lockVersion, declaration: true });
    await claimCase(owner, id);
    const due = nowAsLocalInput(new Date(Date.now() + 86400000));
    const hold = { action: "HOLD", due, requestedId: second.id, reason: "Private review request" };
    await expect(reviewFollowup(second, id, 1, hold)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(reviewFollowup(owner, id, 2, hold)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(reviewFollowup(owner, id, 1, { ...hold, due: "2025-02-31T01:01" })).rejects.toThrow(/future/);
    await expect(reviewFollowup(owner, id, 1, { ...hold, requestedId: owner.id })).rejects.toThrow(/different/);
    const race = await Promise.allSettled([1, 2].map(() => reviewFollowup(owner, id, 1, hold)));
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const details = await getCaseDetails(owner, id);
    const active = openHold(details.timeline, 1)!;
    expect(active.requestedId).toBe(second.id);
    expect(openHold(details.timeline, 2)).toBeNull();
    expect((await getReviewQueue(owner, "mine", { q: details.c.caseNumber })).cases[0].holdDue).toBe(active.due);
    await expect(approveCase(owner, id, 1)).rejects.toThrow(/hold/);
    await expect(returnCase(owner, id, "Correction needed", 1)).rejects.toThrow(/hold/);
    await expect(releaseCase(owner, id, "Release to another reviewer")).rejects.toThrow(/hold/);
    const inbox = await unreadNotices(second);
    const notice = inbox.items.find((x) => x.caseId === id)!;
    expect(notice.kind).toBe("OPINION");
    expect(JSON.stringify(notice)).not.toContain(hold.reason);
    await expect(markNoticeRead(owner, id, notice.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await Promise.all([1, 2].map(() => markNoticeRead(second, id, notice.id)));
    expect((await unreadNotices(second)).items.some((x) => x.id === notice.id)).toBe(false);
    expect(await db.auditLog.count({ where: { caseId: id, action: "REVIEW_NOTICE_READ" } })).toBe(1);
    const reply = { action: "OPINION", holdId: active.id, reason: "Private opinion for reviewer" };
    await expect(reviewFollowup(owner, id, 1, reply)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const replies = await Promise.allSettled([1, 2].map(() => reviewFollowup(second, id, 1, reply)));
    expect(replies.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(openHold((await getCaseDetails(owner, id)).timeline, 1)?.opinion).toBe(reply.reason);
    expect(
      (await getCaseDetails(reporter, id)).timeline.some((e) =>
        /REVIEW_HELD|REVIEW_NOTICE|SECOND_OPINION/.test(e.action),
      ),
    ).toBe(false);
    const close = { action: "CLOSE", holdId: active.id, reason: "Evidence reviewed" };
    await expect(reviewFollowup(second, id, 1, close)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await reviewFollowup(owner, id, 1, close);
    await reviewFollowup(owner, id, 1, { ...hold, requestedId: "" });
    await expect(reviewFollowup(owner, id, 1, close)).rejects.toMatchObject({ code: "CONFLICT" });
    const next = openHold((await getCaseDetails(owner, id)).timeline, 1)!;
    await reviewFollowup(owner, id, 1, { ...close, holdId: next.id });
    await returnCase(owner, id, "Correction needed", 1);
    expect((await unreadNotices(reporter)).items.find((x) => x.caseId === id)?.kind).toBe("RETURNED");
  }, 30000);
  it("reaches acknowledged reports past 30 even at tied timestamps", async () => {
    const user = await userFor("amc.coordinator@demo.test");
    const reporter = await userFor("pharmacist@demo.test");
    const data = Array.from({ length: 65 }, () => ({
      id: crypto.randomUUID(),
      caseNumber: "QA-" + crypto.randomUUID(),
      reporterId: reporter.id,
      institutionId: user.institutionId,
      status: "ACKNOWLEDGED" as const,
      updatedAt: new Date("2098-01-01"),
    }));
    const ids = data.map((c) => c.id);
    await db.adrCase.createMany({ data });
    try {
      const first = await listSubmissionWork(user);
      const second = await listSubmissionWork(user, first.nextAfter);
      const third = await listSubmissionWork(user, second.nextAfter);
      const seen = [first, second, third].flatMap((p) => p.acknowledged.map((c) => c.id)).slice(0, 65);
      expect(seen.sort()).toEqual(ids.sort());
      await expect(listSubmissionWork(reporter, ids[0])).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(listSubmissionWork(user, "unknown")).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      await db.adrCase.deleteMany({ where: { id: { in: ids } } });
    }
  });
});
