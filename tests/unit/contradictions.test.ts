import { describe, expect, it } from "vitest";
import { openContradictions, type Claim } from "@/lib/domain/contradictions";
import { pressedLabel } from "@/lib/domain/chat-answers";
import type { CaseFormValues } from "@/lib/domain/case-form";
import { date, form } from "../fixtures/form";

type Part = Partial<
  Pick<CaseFormValues, "outcome" | "seriousAnswer" | "seriousnessCriteria" | "deathDate" | "unknownFields">
>;
const report = (part: Part) => form({ outcome: "", seriousAnswer: "", seriousnessCriteria: [], ...part });
const claim = (field: string, value: string, quote = "as written", id = `${field}:${value}`): Claim => ({
  id,
  field,
  value,
  quote,
  source: "summary.jpg, page 1",
});
const open = (part: Part, claims: Claim[] = [], settledClaims: string[] = []) =>
  openContradictions(report(part), { claims, settledClaims });
const DIED = claim("outcome", "FATAL", "patient expired on 14/11/2026");

describe("statements that cannot both be true", () => {
  it.each<[string, Part, Claim[], string, string, "report" | "document"]>([
    [
      "not serious with a reason",
      { seriousAnswer: "NO", seriousnessCriteria: ["HOSPITALISATION"] },
      [],
      "seriousCheck",
      "seriousAnswer",
      "report",
    ],
    ["not serious and fatal", { seriousAnswer: "NO", outcome: "FATAL" }, [], "died", "seriousAnswer", "report"],
    [
      "death with another outcome",
      { seriousnessCriteria: ["DEATH"], outcome: "RECOVERING" },
      [],
      "died",
      "outcome",
      "report",
    ],
    [
      "a date of death with another outcome",
      { deathDate: date("2026-11-14"), outcome: "RECOVERED" },
      [],
      "died",
      "outcome",
      "report",
    ],
    [
      "fatal, serious for another reason only",
      { outcome: "FATAL", seriousAnswer: "YES", seriousnessCriteria: ["HOSPITALISATION"] },
      [],
      "died",
      "seriousnessCriteria",
      "report",
    ],
    [
      "death with an unknown outcome",
      { seriousnessCriteria: ["DEATH"], outcome: "UNKNOWN" },
      [],
      "died",
      "outcome",
      "report",
    ],
    [
      "a date of death with an unknown outcome",
      { deathDate: date("2026-11-14"), outcome: "UNKNOWN" },
      [],
      "died",
      "outcome",
      "report",
    ],
    ["a document says died, the report recovered", { outcome: "RECOVERED" }, [DIED], "died", "outcome", "document"],
    ["a document says died, the outcome is unknown", { outcome: "UNKNOWN" }, [DIED], "died", "outcome", "document"],
    [
      "a document gives a date of death",
      { outcome: "RECOVERING", deathDate: date("2026-11-14") },
      [claim("deathDate", "2026-11-14")],
      "died",
      "outcome",
      "document",
    ],
    [
      "a document says recovered, the report fatal",
      { outcome: "FATAL", seriousAnswer: "YES", seriousnessCriteria: ["DEATH"] },
      [claim("outcome", "RECOVERED")],
      "died",
      "outcome",
      "document",
    ],
    [
      "a document says serious, the report not",
      { seriousAnswer: "NO" },
      [claim("seriousAnswer", "YES")],
      "seriousCheck",
      "seriousAnswer",
      "document",
    ],
    [
      "a document gives a reason, the report says not serious",
      { seriousAnswer: "NO" },
      [claim("seriousnessCriteria", '["HOSPITALISATION"]')],
      "seriousCheck",
      "seriousAnswer",
      "document",
    ],
    [
      "a document says not serious, the report gives a reason",
      { seriousAnswer: "YES", seriousnessCriteria: ["DISABILITY"] },
      [claim("seriousAnswer", "NO")],
      "seriousCheck",
      "seriousAnswer",
      "document",
    ],
  ])("%s", (_, part, claims, topic, path, from) =>
    expect(open(part, claims)).toEqual([{ topic, path, from, message: expect.stringMatching(/^.+, but .+\.$/) }]),
  );
  it("asks about what the reporter typed last, before what a paper says", () => {
    const typed = (n: number, quote: string) => ({ ...claim("outcome", "FATAL", quote, `message:${n}`) });
    const asked = (claims: Claim[]) => open({}, claims)[0]?.message;
    expect(asked([DIED, typed(1, "maybe he died"), typed(2, "she collapsed and died")])).toContain(
      "she collapsed and died",
    );
    expect(asked([DIED])).not.toContain("collapsed");
  });

  it.each<[string, Part, Claim[]]>([
    ["an empty report", {}, []],
    ["an outcome that is not known, and no word about death", { outcome: "UNKNOWN", seriousAnswer: "NO" }, []],
    [
      "an outcome that is not known, of a serious reaction",
      { outcome: "UNKNOWN", seriousnessCriteria: ["DISABILITY"] },
      [],
    ],
    ["fatal, and the seriousness not asked yet", { outcome: "FATAL" }, []],
    [
      "a death told in full",
      { outcome: "FATAL", seriousAnswer: "YES", seriousnessCriteria: ["DEATH"], deathDate: date("2026-11-14") },
      [DIED],
    ],
    [
      "a death, and how the patient was before it",
      { outcome: "FATAL", seriousAnswer: "YES", seriousnessCriteria: ["DEATH"] },
      [claim("outcome", "RECOVERING")],
    ],
    ["recovering, later recovered", { outcome: "RECOVERED" }, [claim("outcome", "RECOVERING")]],
    [
      "serious for two reasons",
      { seriousAnswer: "YES", seriousnessCriteria: ["LIFE_THREATENING"] },
      [claim("seriousnessCriteria", '["HOSPITALISATION"]')],
    ],
    [
      "not serious, as the document says",
      { seriousAnswer: "NO", outcome: "RECOVERED" },
      [claim("seriousAnswer", "NO")],
    ],
  ])("nothing to settle: %s", (_, part, claims) => expect(open(part, claims)).toEqual([]));

  // Nobody can find out whether the patient died: the report waits until the hospital decides.
  it.each<[string, Part, Claim[]]>([
    ["death as a reason", { seriousAnswer: "YES", seriousnessCriteria: ["DEATH"] }, []],
    ["a date of death", { deathDate: date("2026-11-14") }, []],
    ["a document that says it", {}, [DIED]],
  ])("an outcome that is not known leaves %s open", (_, part, claims) =>
    expect(open({ outcome: "UNKNOWN", ...part }, claims).map((c) => c.topic)).toEqual(["died"]),
  );

  it("quotes the document and the report", () =>
    expect(open({ outcome: "RECOVERED" }, [DIED])[0].message).toBe(
      "summary.jpg, page 1 says “patient expired on 14/11/2026”, but the report says “Recovered”.",
    ));
  it("asks nothing again once settled, unless another document says it too", () => {
    expect(open({ outcome: "RECOVERED" }, [DIED], [DIED.id])).toEqual([]);
    const other = claim("outcome", "FATAL", "declared dead", "another");
    expect(open({ outcome: "RECOVERED" }, [DIED, other], [DIED.id])[0].message).toContain("declared dead");
  });
  it("works for a report without a conversation", () => {
    expect(openContradictions(report({ outcome: "RECOVERED" }), null)).toEqual([]);
    expect(openContradictions(report({ outcome: "FATAL", seriousAnswer: "NO" }), null)).toHaveLength(1);
  });
});

describe("the button of a contradiction", () => {
  it("shows the words of the button, not its code", () => {
    expect(pressedLabel("died", "YES")).toBe("Yes, the patient died");
    expect(pressedLabel("seriousCheck", "NOT_SERIOUS")).toBe("Not serious");
  });
});
