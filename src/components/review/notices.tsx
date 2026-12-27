"use client";

import Link from "next/link";
import { ActionButton } from "@/components/actions/action-button";
import { actions } from "@/lib/api/actions";
import { useApi } from "@/lib/api/use-api";
import { NOTICE_LABELS } from "@/lib/domain/review-hold";
import { pages } from "@/lib/routes";
import { formatDateTime } from "@/lib/format";
import type { unreadNotices } from "@/server/workflow/review-followup";

export function ReviewNotices() {
  const { data, error, reload } = useApi<Awaited<ReturnType<typeof unreadNotices>>>("/notices");
  if (error && !data)
    return (
      <p role="alert">
        Could not load report updates.{" "}
        <button type="button" className="underline" onClick={reload}>
          Try again
        </button>
      </p>
    );
  if (!data?.items.length) return null;
  return (
    <section aria-label="Report updates" className="space-y-2 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Unread report updates</h2>
      <ul className="divide-y text-sm">
        {data.items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
            <div>
              <Link
                className="font-medium underline"
                href={item.reviewer ? pages.reviewCase(item.caseId) : pages.caseView(item.caseId)}
              >
                {NOTICE_LABELS[item.kind]}
              </Link>
              <p className="text-xs text-muted-foreground">{formatDateTime(item.createdAt)}</p>
            </div>
            <ActionButton variant="outline" size="sm" action={() => actions.markNoticeRead(item.caseId, item.id)}>
              Mark read
            </ActionButton>
          </li>
        ))}
      </ul>
      {data.more && <p className="text-xs">Mark updates read to see older notifications.</p>}
    </section>
  );
}
