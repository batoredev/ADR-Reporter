import { narrativeEvidence } from "@/lib/domain/narrative-evidence";

export function NarrativeEvidence({ text, notes, report }: { text: string; notes: string; report: string }) {
  const { comparisons, limited } = narrativeEvidence(text, notes, report);
  const review = comparisons.filter((c) => !c.repeated || c.flags.length);
  if (!comparisons.length) return null;
  return (
    <div className="space-y-2 rounded border bg-background p-3 text-sm [overflow-wrap:anywhere]">
      <p className="font-medium">Check each statement against the source</p>
      <p>Related lines share wording only. Check all original notes for omissions and contradictions.</p>
      {limited && <p role="alert">Only part of this text was compared. Review the full source and description.</p>}
      {review.length > 0 && (
        <p className="font-medium text-warning">
          {review.length} {review.length === 1 ? "statement needs" : "statements need"} a closer look.
        </p>
      )}
      <details>
        <summary>Compare statements and source lines</summary>
        <ol className="list-decimal space-y-2 pl-5 pt-2">
          {comparisons.map((c, i) => (
            <li key={i} className="space-y-1 border-t pt-2">
              <p>{c.statement}</p>
              <p className="text-muted-foreground">
                {c.source
                  ? (c.repeated ? "Same wording" : "Related wording") + " · " + c.source
                  : "No related line found"}
              </p>
              {c.excerpt && <blockquote className="border-l-2 pl-2">{c.excerpt}</blockquote>}
              {c.flags.length > 0 && <p className="font-medium text-warning">{c.flags.join(" · ")}</p>}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}
