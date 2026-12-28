import { describe, expect, it } from "vitest";
import { isPatientState, notAsReported } from "@/lib/domain/patient-state";
import { date, form } from "../fixtures/form";

const alive = [
  form(),
  form({ outcome: "RECOVERED" }),
  form({ outcome: "NOT_RECOVERED" }),
  form({ outcome: "UNKNOWN" }),
  form({ outcome: "" }),
];
/** Any of the three says that the patient died. */
const dead = [
  form({ outcome: "FATAL", seriousAnswer: "YES", seriousnessCriteria: ["DEATH"] }),
  form({ outcome: "UNKNOWN", seriousAnswer: "YES", seriousnessCriteria: ["DEATH"] }),
  form({ outcome: "", deathDate: date("2026-10-22") }),
];

describe("what the reporter says about the patient when sending the report", () => {
  it("fits a report that says the same", () => {
    for (const report of alive) expect(notAsReported(report, "ALIVE")).toBeNull();
    for (const report of dead) expect(notAsReported(report, "DIED")).toBeNull();
  });
  it("does not fit a report that says the opposite, and tells how to correct it", () => {
    for (const report of alive) expect(notAsReported(report, "DIED")).toMatch(/does not say that the patient died/);
    for (const report of dead) expect(notAsReported(report, "ALIVE")).toMatch(/says that the patient died/);
    expect(notAsReported(form(), "DIED")).toMatch(/“Recovering”/);
  });
  it("lets nobody send a death that they do not know of, and does not hold up any other report", () => {
    for (const report of dead) expect(notAsReported(report, "UNKNOWN")).toMatch(/says that the patient died/);
    for (const report of alive) expect(notAsReported(report, "UNKNOWN")).toBeNull();
  });
  it("tells whoever does not know it what to change in the form, and only what says so", () => {
    const [fatal, ticked, dated] = dead.map((report) => notAsReported(report, "UNKNOWN")!);
    expect(fatal).toMatch(/set the outcome to “Unknown” and untick “Death”/);
    expect(ticked).toMatch(/untick “Death”/);
    expect(ticked).not.toMatch(/outcome/);
    expect(dated).toMatch(/untick “Death”/);
    // The chat has no words for it: a death that was recorded stays when somebody only does not know.
    for (const text of [fatal, ticked, dated]) expect(text).not.toMatch(/alive|chat/);
  });
  it("names both steps in the form to whoever knows that the patient is alive", () => {
    expect(notAsReported(dead[0], "ALIVE")).toMatch(/change the outcome and untick “Death” in the form/);
    expect(notAsReported(dead[1], "ALIVE")).not.toMatch(/change the outcome/);
  });
  it("can be sent by whoever does not know it once that is done", () => {
    expect(notAsReported(form({ outcome: "UNKNOWN", seriousnessCriteria: [] }), "UNKNOWN")).toBeNull();
  });
  it("is one of three answers", () => {
    expect(["ALIVE", "DIED", "UNKNOWN"].every(isPatientState)).toBe(true);
    for (const other of [undefined, null, "", "alive", true, "FATAL", "toString"])
      expect(isPatientState(other)).toBe(false);
  });
});
