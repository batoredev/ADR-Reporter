/** Kept with a page that was not read: what is wrong and what to do next, as the reporter sees it under the file. */
export const PAGE_MESSAGES = {
  UNREADABLE: "Not clear enough to read. Take a closer photo in good light, or type the details.",
  NOT_OPENED: "This PDF could not be opened. Add clear photos of its pages, or type the details.",
  FAILED: "This page could not be read. Retry it, or type the details.",
  UNAVAILABLE: "Photos cannot be read at the moment. Type the details instead.",
  RETRYING: "Not read yet. Trying again.",
  SKIPPED: "Skipped by you.",
} as const;

type Reason = "UNREADABLE" | "NOT_OPENED" | "FAILED" | "UNAVAILABLE";

const numbers = (pages: number[]) =>
  pages.length < 2 ? String(pages[0]) : `${pages.slice(0, -1).join(", ")} and ${pages.at(-1)}`;

/** What the conversation says about the pages of a document that could not be read. */
export function unreadPagesMessage(
  doc: { name: string; pageCount: number; photo: boolean },
  failed: { pageNumber: number; errorMessage: string | null }[],
): string {
  const groups = new Map<Reason, number[]>();
  for (const { pageNumber, errorMessage } of [...failed].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const reason =
      (["UNREADABLE", "NOT_OPENED", "UNAVAILABLE"] as const).find((r) => PAGE_MESSAGES[r] === errorMessage) ?? "FAILED";
    groups.set(reason, [...(groups.get(reason) ?? []), pageNumber]);
  }
  return [...groups]
    .map(([reason, pages]) => {
      const whole = pages.length === doc.pageCount;
      const several = !whole && pages.length > 1;
      const some = `${several ? "ages" : "age"} ${numbers(pages)} of ${doc.name}`;
      const subject = whole ? doc.name : `P${some}`;
      const details = `type ${several ? "their" : "its"} details here`;
      const clearer = doc.photo
        ? "Take a closer photo in good light"
        : whole && doc.pageCount > 1
          ? "Add clear photos of its pages"
          : several
            ? "Add clear photos of them"
            : "Add a clear photo of it";
      switch (reason) {
        case "UNREADABLE":
          return `${subject} ${several ? "are" : "is"} not clear enough to read. ${clearer}, or ${details}.`;
        case "NOT_OPENED":
          return `${subject} could not be opened. ${clearer}, or ${details}.`;
        case "UNAVAILABLE":
          return `Photos cannot be read at the moment. Type the details of ${whole ? doc.name : `p${some}`} here instead.`;
        case "FAILED":
          return `${subject} could not be read. Retry ${several ? "them" : "it"} under Files, or ${details}.`;
      }
    })
    .join(" ");
}
