"use client";

import { useRef, useState } from "react";
import { todayInAppZone } from "@/lib/format";
import type { CaseSnapshot } from "@/lib/domain/snapshot";
import { compareWithCatalogue, loadPinnedCatalogue, type Catalogue } from "@/lib/domain/product-reference";

const pin = process.env.NEXT_PUBLIC_PHARMACY_CATALOGUE_SHA256?.trim();

/** Keep the pharmacy export in memory for this report only. Never send report fields to a lookup service. */
export function CatalogueCheck({ snapshot }: { snapshot: CaseSnapshot }) {
  const [catalogue, setCatalogue] = useState<Catalogue>();
  const [status, setStatus] = useState("");
  const request = useRef(0);
  if (!pin) return null;
  const entries = [
    ...snapshot.suspectedMedicines.map((row) => ({ row, role: "Suspected" })),
    ...snapshot.concomitantProducts.map((row) => ({ row, role: "Other" })),
  ];
  if (!entries.length) return null;
  async function select(file?: File) {
    const generation = ++request.current;
    setCatalogue(undefined);
    setStatus(file ? "Checking the pharmacy file…" : "");
    if (!file || !pin) return;
    try {
      const result = await loadPinnedCatalogue(file, pin, todayInAppZone());
      if (request.current !== generation) return;
      setCatalogue(result);
      setStatus(`${result.source} · ${result.version} · valid through ${result.validThrough}`);
    } catch {
      if (request.current === generation)
        setStatus("Cannot use this file. Check the version, expiry and format with the pharmacy.");
    }
  }
  return (
    <details className="rounded-lg border px-4 py-3 text-sm">
      <summary className="cursor-pointer font-medium">Compare with the pharmacy catalogue</summary>
      <div className="mt-3 space-y-3">
        <p>
          Choose the pharmacy JSON file on this device. Compare each result with the original label and prescription.
          This check never changes a report or completes a checklist item.
        </p>
        <input
          className="block w-full min-w-0 rounded-md border p-2 file:mr-3 file:font-medium"
          aria-label="Pharmacy catalogue"
          type="file"
          accept=".json,application/json"
          onChange={(e) => void select(e.currentTarget.files?.[0])}
        />
        <p role="status" className="break-words text-muted-foreground">
          {status}
        </p>
        {catalogue && (
          <ol className="divide-y">
            {entries.map(({ row, role }, index) => {
              const { candidates, issues } = compareWithCatalogue(catalogue, row);
              return (
                <li key={row.id} className="space-y-1 py-3 [overflow-wrap:anywhere]">
                  <p className="font-medium">
                    {index + 1}. {role} · {row.name || "Name unavailable"}
                  </p>
                  <p>
                    {issues.length
                      ? issues.join(" · ")
                      : "Label and listed details agree. Check the form and original evidence."}
                  </p>
                  {candidates.slice(0, 5).map((p) => (
                    <p key={p.code} className="text-muted-foreground">
                      {p.code} · {p.label} · {p.form} · {p.route} · {p.manufacturer} ·{" "}
                      {p.ingredients.map(([name, strength]) => name + " " + strength).join(" + ")}
                    </p>
                  ))}
                  {candidates.length > 5 && (
                    <p>Showing 5 of {candidates.length} candidates. Check the complete pharmacy record.</p>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </details>
  );
}
