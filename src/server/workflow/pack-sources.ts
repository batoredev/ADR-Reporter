import type { Prisma } from "@/generated/prisma/client";
import type { CaseFormValues } from "@/lib/domain/case-form";
import { detailPath, detailsOfOtherPacks, type DetailSources, type OtherPackDetails } from "@/lib/domain/pack-details";
import type { ChatState } from "@/lib/domain/report-chat";
import type { db } from "@/server/db";

type Client = Pick<Prisma.TransactionClient | typeof db, "fieldProvenance">;

/** A value that was typed in the form has no source: it is the reporter's. */
export const detailSources = (filled: { fieldPath: string; documentId: string | null }[]): DetailSources =>
  new Map(filled.map((p) => [p.fieldPath, p.documentId]));

/** Whether the photos show more than one pack: with one alone, no detail can be another pack's. */
export const severalPacks = (state: Pick<ChatState, "medicines" | "unplaced">) =>
  [...Object.values(state.medicines).map((m) => m.packs), ...Object.values(state.unplaced ?? {})].flat().length > 1;

/**
 * What the app filled in from the pack of another product than the medicine is called now, or from another box of it
 * than the one that was typed. A batch number, an expiry date or a maker from a photo stays only with the medicine
 * whose pack that photo shows.
 */
export async function filledFromOtherPacks(
  client: Client,
  caseId: string,
  values: Pick<CaseFormValues, "suspectedMedicines" | "concomitantProducts">,
  state: ChatState,
): Promise<OtherPackDetails[]> {
  if (!severalPacks(state)) return [];
  const filled = await client.fieldProvenance.findMany({
    where: { caseId, fieldPath: { startsWith: "suspectedMedicines." } },
    select: { fieldPath: true, documentId: true },
  });
  const sources = detailSources(filled);
  return detailsOfOtherPacks(values.suspectedMedicines, state, sources, [
    ...values.suspectedMedicines,
    ...values.concomitantProducts,
  ]).flatMap((m) => {
    if (m.kept) return [];
    const fields = m.fields.filter((f) => sources.has(detailPath(m.row, f)));
    return fields.length ? [{ ...m, fields }] : [];
  });
}
