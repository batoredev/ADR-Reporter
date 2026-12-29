import { describe, expect, it } from "vitest";
import {
  needsEvidenceCheck,
  chatState,
  entityKey,
  putFact,
  pendingGroups,
  nextQuestion,
  openQuestions,
  askedWhileReading,
  deferQuestion,
  isUnknownAnswer,
  suspectNotKnown,
  cuedOption,
  historyFlagsIn,
  noneAnswer,
  normalizeChatValue,
  quoteFound,
  displayValue,
  equivalentValues,
  roleStated,
  setNote,
  splitSentences,
  type ChatFact,
  frontName,
  onlyContents,
} from "@/lib/domain/report-chat";
import { form } from "../fixtures/form";

const fact = (overrides: Partial<ChatFact> = {}): ChatFact => ({
  id: "one",
  entity: "case",
  entityKey: "case",
  entityName: "",
  field: "weightKg",
  value: "58",
  quote: "58 kg",
  approximate: false,
  uncertain: false,
  ...overrides,
});
const profile = { name: "Demo", email: "demo@example.test", phone: null, occupation: "Pharmacist" };
describe("chat field safety and question planning", () => {
  it("flags unsupported quantities, dates and paraphrases instead of preselecting them", () => {
    expect(needsEvidenceCheck("ageValue", "99", "34 years")).toBe(true);
    expect(needsEvidenceCheck("reactionTerms", "Anaphylaxis", "rash")).toBe(true);
    expect(needsEvidenceCheck("reactionStartDate", "2026-10-14", "14 October 2026")).toBe(false);
    // Day first, as written in India: 10/12/2026 is 10 December; reading it as 12 October is flagged.
    expect(needsEvidenceCheck("reactionStartDate", "2026-10-12", "10/12/2026")).toBe(true);
    expect(needsEvidenceCheck("reactionStartDate", "2026-12-10", "10/12/2026")).toBe(false);
    expect(needsEvidenceCheck("startDate", "2026-11-10", "on 10/11/26")).toBe(false);
    expect(needsEvidenceCheck("gender", "FEMALE", "F")).toBe(false);
  });
  it("rejects protected and prototype properties", () => {
    for (const field of ["status", "approvedAt", "reporterId", "institutionId", "__proto__", "constructor"])
      expect(() => putFact(form(), chatState({}), fact({ field }), "APPROVED")).toThrow();
  });
  it("keeps conflicting document values separate", () => {
    const groups = pendingGroups([fact(), fact({ id: "two", value: "64", quote: "64 kg" })], chatState({}), form());
    expect(groups).toHaveLength(1);
    expect(groups[0].conflict).toBe(true);
    expect(groups[0].facts).toHaveLength(2);
  });
  it("requires a human medicine role and reuses a newly identified row when its name is edited", () => {
    const values = form({ suspectedMedicines: [] }),
      state = chatState({});
    const name = fact({
      entity: "medicine",
      entityKey: entityKey("medicine", "Amox"),
      entityName: "Amox",
      field: "name",
      value: "Amox",
    });
    expect(() => putFact(structuredClone(values), state, name, name.value)).toThrow(/Choose how/);
    state.roles[name.entityKey] = "SUSPECTED";
    putFact(values, state, name, "Amoxicillin 500 mg");
    putFact(values, state, { ...name, field: "dose" }, "1 capsule");
    expect(values.suspectedMedicines).toHaveLength(1);
    expect(values.suspectedMedicines[0]).toMatchObject({ name: "Amoxicillin 500 mg", dose: "1 capsule" });
  });
  it("rejects invalid dates and unsupported enum/flag values", () => {
    for (const [field, value] of [
      ["reactionStartDate", "2026-02-30"],
      ["gender", "AUTO"],
      ["seriousnessCriteria", '["APPROVED"]'],
    ])
      expect(() => putFact(form(), chatState({}), fact({ field }), value)).toThrow();
  });
  it("asks only missing applicable details and records unavailable answers without inventing mandatory values", () => {
    const values = form({ reactionTerms: "", weightKg: "58", gender: "FEMALE" }),
      state = chatState({});
    const question = nextQuestion(values, state, [], profile)!;
    expect(question.field).toBe("reactionTerms");
    deferQuestion(values, state, question);
    expect(values.reactionTerms).toBe("");
    expect(values.unknownFields).not.toContain("reactionTerms");
    expect(nextQuestion(values, state, [], profile)?.field).not.toBe("reactionTerms");
    expect(nextQuestion(values, state, [], profile)?.field).not.toBe("weightKg");
  });
  it("asks which medicine is suspected once, with the medicines found as buttons, and never asks a role per medicine", () => {
    const med = fact({
      entity: "medicine",
      entityKey: entityKey("medicine", "Cetirizine"),
      entityName: "Cetirizine",
      field: "name",
      value: "Cetirizine",
    });
    const question = nextQuestion(form({ suspectedMedicines: [] }), chatState({}), [med], profile)!;
    expect(question.kind).toBe("suspect");
    expect(question.options).toEqual({ Cetirizine: "Yes, Cetirizine" });
    // With a suspected medicine already known, a newly found one is placed without a question.
    const next = nextQuestion(form(), chatState({}), [med], profile);
    expect(next?.kind).not.toBe("role");
    expect(next?.kind).not.toBe("suspect");
  });
  it("asks the few remaining questions grouped: at most one per topic, optional ones last or never", () => {
    const values = form({ outcome: "RECOVERED", gender: "FEMALE" });
    const state = chatState({});
    const asked: string[] = [];
    for (let i = 0; i < 30; i++) {
      const q = nextQuestion(values, state, [], profile);
      if (!q) break;
      asked.push(q.field);
      deferQuestion(values, state, q);
    }
    // Before: dose, route, frequency, stop date, indication, action taken, description, treatment, history,
    // weight and pack details were asked one by one (11 questions). Now 5, two of them optional.
    expect(asked).toEqual(["actionTaken", "details", "treatmentHistory", "reactionStopDate", "optionalDetails"]);
    const skipping = chatState({ skipOptional: true });
    const fresh = form({ outcome: "RECOVERED" });
    for (let i = 0; i < 30; i++) {
      const q = nextQuestion(fresh, skipping, [], profile);
      if (!q) break;
      expect(q.optional).toBeFalsy();
      deferQuestion(fresh, skipping, q);
    }
  });
  it("asks the patient's details together and reads a typed patient line", () => {
    const values = form({ patientInitials: "", ageValue: "", ageUnit: "", gender: "" });
    const q = nextQuestion(values, chatState({}), [], profile)!;
    expect(q.field).toBe("patient");
    expect(q.fields).toEqual(["patientInitials", "ageValue", "gender", "weightKg"]);
    expect(q.required).toBe(true);
  });
  it("never asks a deferred question again and marks it unknown where the form allows", () => {
    const values = form();
    const state = chatState({});
    let q = nextQuestion(values, state, [], profile);
    while (q && q.field !== "details") {
      deferQuestion(values, state, q);
      q = nextQuestion(values, state, [], profile);
    }
    deferQuestion(values, state, q!);
    expect(values.suspectedMedicines[0].unknownFields).toEqual(expect.arrayContaining(["dose", "route", "frequency"]));
    expect(nextQuestion(values, state, [], profile)?.field).not.toBe("details");
  });
});

describe("understanding answers", () => {
  it("recognises every common way of saying 'I don't know'", () => {
    for (const text of [
      "not sure",
      "Not sure.",
      "don't know",
      "dont know",
      "dont know which one",
      "not sure which of them",
      "don't know which medicine caused it",
      "I don't know",
      "no idea",
      "n/a",
      "NA",
      "unknown",
      "can't remember",
      "not recorded",
      "skip",
      "?",
    ])
      expect(isUnknownAnswer(text), text).toBe(true);
    for (const text of [
      "Cipla",
      "none",
      "500 mg",
      "not sure, maybe amoxicillin",
      "unknown tablet",
      "she is not sure what happened next because she was asleep",
    ])
      expect(isUnknownAnswer(text), text).toBe(false);
  });
  it("understands that nobody knows which medicine caused the reaction", () => {
    for (const text of [
      "not known",
      "I don't know which",
      "we do not know which one it was",
      "Not sure which of them.",
      "can't say which medicine caused it",
      "no idea which of the two",
      "not known which drug caused the reaction",
      "not clear",
      "hard to say which one",
      "could be any of them",
      "it could be either",
      "any of these",
      "either one",
      "one of them",
    ])
      expect(suspectNotKnown(text), text).toBe(true);
    for (const text of [
      "amoxicillin",
      "either amoxicillin or paracetamol",
      "not sure, maybe amoxicillin",
      "one of the antibiotics",
      "the antibiotic",
      "both",
      "all of them",
      "none of these",
      "not paracetamol",
    ])
      expect(suspectNotKnown(text), text).toBe(false);
  });
  it("keeps 'none' as a real answer only where it means something", () => {
    expect(noneAnswer("medicalHistory", "none")).toBe("None");
    expect(noneAnswer("medicalHistory", "NKDA")).toBe("No known allergies");
    expect(noneAnswer("reactionManagement", "no treatment")).toBe("No treatment given");
    expect(noneAnswer("manufacturer", "none")).toBeNull();
    // Each half of "treatment, and history" is answered only by words about it.
    expect(noneAnswer("medicalHistory", "no treatment")).toBeNull();
    expect(noneAnswer("reactionManagement", "no known allergies")).toBeNull();
    expect(noneAnswer("reactionManagement", "no history")).toBeNull();
  });
  it("puts answers into the form's own codes and standard wording", () => {
    expect(normalizeChatValue("gender", "Female")).toBe("FEMALE");
    expect(normalizeChatValue("gender", "woman")).toBe("FEMALE");
    expect(normalizeChatValue("outcome", "Recovered")).toBe("RECOVERED");
    expect(normalizeChatValue("seriousAnswer", "yes")).toBe("YES");
    expect(normalizeChatValue("ongoing", "still taking")).toBe("true");
    expect(normalizeChatValue("route", "by mouth")).toBe("Oral");
    expect(normalizeChatValue("seriousnessCriteria", "Hospitalisation (initial or prolonged)")).toBe(
      '["HOSPITALISATION"]',
    );
    expect(normalizeChatValue("ageUnit", "yrs")).toBe("YEARS");
  });
  it("finds a quote regardless of case, spacing and quotation marks", () => {
    expect(quoteFound("She took “Amoxicillin”  500 mg", "amoxicillin 500 mg")).toBe(true);
    expect(quoteFound("She took amoxicillin", "paracetamol")).toBe(false);
  });
  it("does not flag clear gender words as unclear", () => {
    expect(needsEvidenceCheck("gender", "FEMALE", "45 year old woman")).toBe(false);
    expect(needsEvidenceCheck("gender", "MALE", "Mr. A.K.")).toBe(false);
  });
  it("shows labels, not codes", () => {
    expect(displayValue("gender", "FEMALE")).toBe("Female");
    expect(displayValue("seriousnessCriteria", '["HOSPITALISATION"]')).toMatch(/Hospitalisation/);
    expect(displayValue("ongoing", "true")).toBe("Yes");
    expect(displayValue("reactionStartDate", "2026-10-12")).toBe("12 October 2026");
  });
  it("puts a treatment medicine in the concomitant list marked as given for the reaction", () => {
    const values = form(),
      state = chatState({});
    const name = fact({
      entity: "medicine",
      entityKey: entityKey("medicine", "Cetirizine"),
      entityName: "Cetirizine",
      field: "name",
      value: "Cetirizine",
    });
    state.roles[name.entityKey] = "TREATMENT";
    putFact(values, state, name, "Cetirizine");
    expect(values.concomitantProducts).toEqual([
      expect.objectContaining({ name: "Cetirizine", usedToTreatReaction: true }),
    ]);
  });
  it("matches an existing medicine written differently instead of adding it twice", () => {
    const values = form({ suspectedMedicines: [{ ...form().suspectedMedicines[0], name: "Amoxicillin", id: "row1" }] }),
      state = chatState({});
    const dose = fact({
      entity: "medicine",
      entityKey: entityKey("medicine", "Cap. Amoxycillin 500mg"),
      entityName: "Cap. Amoxycillin 500mg",
      field: "dose",
      value: "1 capsule",
    });
    putFact(values, state, dose, "1 capsule");
    putFact(values, state, { ...dose, field: "name", value: "Cap. Amoxycillin 500mg" }, "Cap. Amoxycillin 500mg");
    expect(values.suspectedMedicines).toHaveLength(1);
    expect(values.suspectedMedicines[0]).toMatchObject({ name: "Cap. Amoxycillin 500mg", dose: "1 capsule" });
  });
});

describe("checks added after the reporter's live tests (1 November 2026)", () => {
  it("does not let the AI decide a role the reporter's words do not state", () => {
    const message =
      "She was taking Amoxycillin 500mg caps three times a day and Dolo 650 for fever. She also used Fluticasone nasal spray and Inj. Ceftriaxone 1 g. She had Ampicillin last year.";
    expect(roleStated("CONCOMITANT", message, "Amoxycillin")).toBe(false);
    expect(roleStated("CONCOMITANT", message, "Dolo 650")).toBe(false);
    expect(roleStated("CONCOMITANT", message, "Ampicillin")).toBe(false);
    expect(roleStated("CONCOMITANT", message, "Fluticasone nasal spray")).toBe(true);
    expect(roleStated("CONCOMITANT", message, "Inj. Ceftriaxone")).toBe(true);
    expect(roleStated("SUSPECTED", "Amoxicillin was stopped on 13 Oct after the rash.", "amoxicillin")).toBe(true);
    expect(roleStated("SUSPECTED", "She was taking amoxicillin.", "amoxicillin")).toBe(false);
    expect(roleStated("TREATMENT", "anything", "cetirizine")).toBe(true);
  });

  it("does not end a sentence at 'Inj.', 'Tab.' or initials", () => {
    expect(splitSentences("She also used Inj. Ceftriaxone 1 g. Patient R.K. was 34. Tab. Dolo given.")).toEqual([
      "She also used Inj. Ceftriaxone 1 g.",
      "Patient R.K. was 34.",
      "Tab. Dolo given.",
    ]);
  });

  it("treats the same value in other words as agreeing", () => {
    expect(equivalentValues("frequency", "TID", "three times a day")).toBe(true);
    expect(equivalentValues("frequency", "1-0-0 A/F", "once a day")).toBe(true);
    expect(equivalentValues("frequency", "1-0-0 A/F", "OD after food")).toBe(true);
    expect(equivalentValues("frequency", "1-0-0 A/F", "OD before food")).toBe(false);
    expect(equivalentValues("frequency", "1-0-0 A/F", "1-0-1 A/F")).toBe(false);
    expect(equivalentValues("dose", "1 cap", "1 capsule")).toBe(true);
    expect(equivalentValues("dose", "500mg", "500 mg")).toBe(true);
    expect(equivalentValues("route", "orally", "Oral")).toBe(true);
    expect(equivalentValues("indication", "for fever", "fever")).toBe(true);
    expect(equivalentValues("indication", "Dx: Acute sinusitis", "acute sinusitis")).toBe(true);
    expect(equivalentValues("indication", "fever", "sinusitis")).toBe(false);
    expect(equivalentValues("dose", "1 cap", "500 mg")).toBe(false);
    expect(equivalentValues("outcome", "RECOVERED", "recovered")).toBe(false);
  });

  it("checks a frequency against its words, and also what it says of food", () => {
    expect(needsEvidenceCheck("frequency", "TDS after food", "three times a day after food")).toBe(false);
    expect(needsEvidenceCheck("frequency", "TDS after food", "three times a day before food")).toBe(true);
    expect(needsEvidenceCheck("frequency", "TDS after food", "three times a day")).toBe(true);
  });

  it("checks yes/no readings and pack readings against their words", () => {
    expect(needsEvidenceCheck("usedToTreatReaction", "true", "given cetirizine tablets for it")).toBe(false);
    expect(needsEvidenceCheck("usedToTreatReaction", "true", "she was taking cetirizine")).toBe(true);
    expect(needsEvidenceCheck("ongoing", "true", "also uses fluticasone nasal spray daily")).toBe(false);
    expect(needsEvidenceCheck("route", "Nasal", "flutifer nassal spary")).toBe(false);
    expect(needsEvidenceCheck("name", "Flutifer nasal spray", "flutifer nassal spary")).toBe(false);
    expect(needsEvidenceCheck("batchLot", "G/25/536", "Mfg. Lic. No.: G/25/536")).toBe(true);
    expect(needsEvidenceCheck("batchLot", "HND0361A", "Batch No.: HND0361A")).toBe(false);
    expect(needsEvidenceCheck("expiryDate", "2027-10", "Mfg. Date: 10/2027")).toBe(true);
    expect(needsEvidenceCheck("expiryDate", "2027-10", "Expiry Date: 10/2027")).toBe(false);
  });

  it("does not ask for a second look at answers that were understood correctly", () => {
    // From the live test: these were correct but were flagged "Check it is right".
    expect(needsEvidenceCheck("reactionTerms", "nose bleeding, headache", "nose bleeding and headache")).toBe(false);
    expect(needsEvidenceCheck("reactionTerms", "sneezing, nose irritation", "sneezing and nose irritation")).toBe(
      false,
    );
    expect(needsEvidenceCheck("actionTaken", "DRUG_WITHDRAWN", "flutifer was stopped")).toBe(false);
    expect(needsEvidenceCheck("actionTaken", "DRUG_WITHDRAWN", "stopped the spray")).toBe(false);
    expect(needsEvidenceCheck("outcome", "RECOVERED", "He recovered on 28 Oct 2026")).toBe(false);
    expect(needsEvidenceCheck("seriousAnswer", "NO", "Not serious")).toBe(false);
    expect(needsEvidenceCheck("rechallenge", "NOT_REINTRODUCED", "it was not given again")).toBe(false);
    expect(needsEvidenceCheck("historyFlags", '["ALLERGY"]', "allergic to sulfa drugs")).toBe(false);
    // ...but still flags readings the words do not support.
    expect(needsEvidenceCheck("reactionTerms", "Anaphylaxis", "rash")).toBe(true);
    expect(needsEvidenceCheck("actionTaken", "DOSE_REDUCED", "flutifer was stopped")).toBe(true);
    expect(needsEvidenceCheck("outcome", "RECOVERED", "not yet recovered")).toBe(true);
    expect(needsEvidenceCheck("seriousAnswer", "YES", "not serious")).toBe(true);
    expect(needsEvidenceCheck("seriousAnswer", "NO", "nose bleeding")).toBe(true);
    expect(needsEvidenceCheck("historyFlags", '["ALLERGY"]', "no known allergies")).toBe(true);
    expect(needsEvidenceCheck("historyFlags", '["HEPATIC_DYSFUNCTION"]', "no liver problems")).toBe(true);
    expect(needsEvidenceCheck("seriousnessCriteria", '["LIFE_THREATENING"]', "not life-threatening")).toBe(true);
  });

  it("never asks about other medicines' details: they are optional on the form", () => {
    const values = form({
      reactionDescription: "Rash",
      reactionManagement: "Stopped",
      medicalHistory: "None",
      concomitantProducts: [{ ...form().suspectedMedicines[0], name: "Salbutamol inhaler" } as never],
    });
    const state = chatState({});
    for (let q = nextQuestion(values, state, []); q; q = nextQuestion(values, state, [])) {
      expect(q.entityName).not.toBe("Salbutamol inhaler");
      deferQuestion(values, state, q);
    }
  });

  it("replaces a note in place so re-applying never reorders the saved state", () => {
    const state = chatState({});
    const note = (key: string, message: string) => ({ key, kind: "MERGED" as const, label: key, value: "", message });
    setNote(state, note("a", "1"));
    setNote(state, note("b", "1"));
    setNote(state, note("a", "2"));
    expect(state.notes.map((n) => `${n.key}${n.message}`)).toEqual(["a2", "b1"]);
  });
});

describe("fewer, clearer questions (25 November 2026)", () => {
  it("never shows example text in a question", () => {
    const values = form({
      patientInitials: "",
      ageValue: "",
      gender: "",
      reactionTerms: "",
      reactionStartDate: { value: "", approx: false },
      suspectedMedicines: [],
    });
    const state = chatState({});
    const seen: string[] = [];
    for (let q = nextQuestion(values, state, []); q && seen.length < 30; q = nextQuestion(values, state, [])) {
      seen.push(q.text);
      expect(q.text).not.toMatch(/for example|e\.g\.|example:/i);
      deferQuestion(values, state, q);
    }
    expect(seen.length).toBeGreaterThan(2);
  });

  it("does not ask the parts of a combined question again after 'not known'", () => {
    const values = form({ reactionTerms: "", reactionStartDate: { value: "", approx: false } });
    const state = chatState({});
    const first = nextQuestion(values, state, []);
    expect(first?.field).toBe("reaction");
    deferQuestion(values, state, first!);
    const next = nextQuestion(values, state, []);
    expect(["reactionTerms", "reactionStartDate"]).not.toContain(next?.field);
  });

  it("asks which medicine is suspected only when there is a real choice", () => {
    // A medicine recorded as suspected because it was the only one, then a second one turns up.
    const values = form();
    const only = values.suspectedMedicines[0];
    const key = entityKey("medicine", only.name);
    const state = chatState({
      inferredSuspect: key,
      entities: { [key]: { rowId: only.id, list: "suspectedMedicines" } },
    });
    expect(nextQuestion(values, state, [])?.kind).not.toBe("suspect");
    const found = fact({
      id: "doc",
      entity: "medicine",
      entityKey: entityKey("medicine", "Cetirizine 10 mg tablet"),
      entityName: "Cetirizine 10 mg tablet",
      field: "name",
      value: "Cetirizine 10 mg tablet",
    });
    const q = nextQuestion(values, state, [found]);
    expect(q?.kind).toBe("suspect");
    expect(Object.keys(q!.options!)).toEqual([only.name, "Cetirizine 10 mg tablet"]);
  });

  it("states what the prescription says when asking a medicine's missing details", () => {
    const values = form();
    const m = values.suspectedMedicines[0];
    Object.assign(m, {
      startDate: { value: "", approx: false },
      stopDate: { value: "", approx: false },
      ongoing: false,
    });
    const state = chatState({ skipOptional: true });
    const hints = [{ key: entityKey("medicine", m.name), name: m.name, prescribed: "2026-10-22", duration: "2 weeks" }];
    let q = nextQuestion(values, state, [], profile, hints);
    while (q && q.field !== "details") {
      deferQuestion(values, state, q);
      q = nextQuestion(values, state, [], profile, hints);
    }
    expect(q?.text).toBe(
      "Amoxicillin (prescribed 22 October 2026 for 2 weeks): dose, route, how often, start date, stop date and what it was for?",
    );
  });
});

describe("faster reports (19 December 2026)", () => {
  const blank = { value: "", approx: false };

  it("asks only what a photo cannot tell while photos are being read", () => {
    const values = form({
      patientInitials: "",
      ageValue: "",
      gender: "",
      reactionTerms: "",
      reactionStartDate: blank,
      outcome: "",
      seriousAnswer: "",
      suspectedMedicines: [],
    });
    const open = openQuestions(values, chatState({}), []);
    // The patient line and the medicine are usually on the prescription, so they wait for it.
    expect(open[0].field).toBe("patient");
    expect(open.filter(askedWhileReading).map((q) => q.field)).toEqual(["reaction", "outcome", "seriousness"]);
  });

  it("asks what was done before the details, and no stop date when the medicine was continued", () => {
    const values = form({ outcome: "RECOVERED", gender: "FEMALE" });
    Object.assign(values.suspectedMedicines[0], { stopDate: blank, ongoing: false, actionTaken: "" });
    expect(nextQuestion(values, chatState({}), [])?.field).toBe("actionTaken");
    const details = (action: string) => {
      Object.assign(values.suspectedMedicines[0], { actionTaken: action });
      return openQuestions(values, chatState({}), []).find((q) => q.field === "details")?.fields;
    };
    expect(details("DRUG_WITHDRAWN")).toContain("stopDate");
    for (const continued of ["DOSE_NOT_CHANGED", "DOSE_REDUCED", "DOSE_INCREASED"])
      expect(details(continued)).not.toContain("stopDate");
  });

  it("offers the dates the report points to as buttons, and only when they fit", () => {
    const values = form({ reactionStartDate: { value: "2026-10-24", approx: false } });
    const m = values.suspectedMedicines[0];
    Object.assign(m, { startDate: blank, stopDate: blank, ongoing: false, actionTaken: "DRUG_WITHDRAWN" });
    const quick = (prescribed: string) =>
      openQuestions(values, chatState({}), [], profile, [
        { key: entityKey("medicine", m.name), name: m.name, prescribed },
      ])
        .find((q) => q.field === "details")
        ?.quick?.map((x) => x.text);
    expect(quick("2026-10-22")).toEqual(["started on 22/10/2026", "stopped on 24/10/2026"]);
    // Prescribed after the reaction began: it cannot have been started that day because of this prescription.
    expect(quick("2026-10-25")).toEqual(["stopped on 24/10/2026"]);
    // A month alone, or an approximate day, is not offered as an exact date.
    values.reactionStartDate = { value: "2026-10-24", approx: true };
    expect(quick("2026-10")).toBeUndefined();
  });

  it("asks only for the pack details that are missing", () => {
    const values = form({ outcome: "RECOVERING", reactionOngoing: true });
    Object.assign(values.suspectedMedicines[0], { manufacturer: "Cipla Ltd.", batchLot: "", expiryDate: blank });
    const q = openQuestions(values, chatState({}), []).find((x) => x.field === "optionalDetails")!;
    expect(q.text).toContain("batch number and expiry date?");
    expect(q.text).not.toContain("manufacturer");
  });
});

describe("short answers to a listed-option question", () => {
  it("takes the one option the words say, and nothing when negated or unclear", () => {
    expect(cuedOption("outcome", "not recovered yet")).toBe("NOT_RECOVERED");
    expect(cuedOption("outcome", "better now")).toBe("RECOVERING");
    expect(cuedOption("outcome", "recovering, still has swelling")).toBeNull();
    expect(cuedOption("rechallenge", "Not given again")).toBe("NOT_REINTRODUCED");
    expect(cuedOption("rechallenge", "it did not come back")).toBe("NO");
    expect(cuedOption("actionTaken", "We stopped it")).toBe("DRUG_WITHDRAWN");
    expect(cuedOption("actionTaken", "not stopped")).toBeNull();
    expect(cuedOption("actionTaken", "dose reduced to 5 mg")).toBe("DOSE_REDUCED");
    expect(cuedOption("reactionTerms", "rash")).toBeNull();
  });
  it.each([
    ["outcome", "fully resolved", "RECOVERED"],
    ["outcome", "patient is fine now", "RECOVERED"],
    ["outcome", "she is recovering well", "RECOVERING"],
    ["outcome", "no improvement", "NOT_RECOVERED"],
    ["outcome", "still the same", "NOT_RECOVERED"],
    ["actionTaken", "it was stopped by the doctor", "DRUG_WITHDRAWN"],
    ["actionTaken", "the drug was stopped immediately", "DRUG_WITHDRAWN"],
    ["actionTaken", "continued at the same dose", "DOSE_NOT_CHANGED"],
    ["rechallenge", "yes, the rash came back", "YES"],
    ["rechallenge", "no, it was not given again", "NOT_REINTRODUCED"],
    ["rechallenge", "never came back", "NO"],
  ])("%s: '%s' is %s", (field, text, option) => expect(cuedOption(field, text)).toBe(option));
  // Audit of 20 December 2026: each of these was stored as the option its one known word names.
  it.each([
    ["outcome", "not fully recovered"],
    ["outcome", "not fine now"],
    ["outcome", "almost recovered"],
    ["outcome", "cleared partly"],
    ["outcome", "was fine now has rash"],
    ["outcome", "recovered?"],
    ["outcome", "hardly any improvement"],
    ["outcome", "still admitted"],
    ["outcome", "died yesterday"],
    ["actionTaken", "advised to stop"],
    ["actionTaken", "will stop tomorrow"],
    ["actionTaken", "patient refused to stop"],
    ["actionTaken", "could not be stopped"],
    ["actionTaken", "stopped and restarted"],
    ["actionTaken", "itching stopped"],
    ["rechallenge", "patient came back to the clinic"],
    ["rechallenge", "returned to hospital"],
    ["rechallenge", "rash came back without the medicine"],
  ])("%s: '%s' is read in full", (field, text) => expect(cuedOption(field, text)).toBeNull());
  it("knows the medicine the question is about by its name", () => {
    expect(cuedOption("actionTaken", "stopped Flutifer", "Flutifer nasal spray")).toBe("DRUG_WITHDRAWN");
    expect(cuedOption("actionTaken", "stopped Avil", "Flutifer nasal spray")).toBeNull();
  });
  it("marks 'recovered' for checking when the words say not fully", () => {
    expect(needsEvidenceCheck("outcome", "RECOVERED", "not fully recovered")).toBe(true);
    expect(needsEvidenceCheck("outcome", "RECOVERED", "almost recovered")).toBe(true);
    expect(needsEvidenceCheck("outcome", "RECOVERED", "recovered completely")).toBe(false);
    expect(needsEvidenceCheck("rechallenge", "YES", "it never came back")).toBe(true);
  });
});

describe("found in the second conversation test", () => {
  it("reads 'not restarted' as not reintroduced, and ticks the history the text states", () => {
    expect(cuedOption("rechallenge", "not restarted")).toBe("NOT_REINTRODUCED");
    expect(cuedOption("rechallenge", "never resumed")).toBe("NOT_REINTRODUCED");
    expect(historyFlagsIn("She is 10 weeks pregnant.")).toEqual(["PREGNANCY"]);
    expect(historyFlagsIn("CKD on dialysis")).toEqual(["RENAL_DYSFUNCTION"]);
    expect(historyFlagsIn("No allergies, known case of liver cirrhosis")).toEqual(["HEPATIC_DYSFUNCTION"]);
    expect(historyFlagsIn("allergic to sulfa drugs")).toEqual(["ALLERGY"]);
    expect(historyFlagsIn("No known allergies. Occasional alcohol.")).toEqual([]);
  });
});

describe("a name that only says what is in the medicine", () => {
  it.each([
    ["Paracetamol Tablets IP 500 mg", true],
    ["Paracetamol Tablets (Paracetamol 500 mg)", true],
    ["Crocin 500", false],
    ["Crocin 500 (Paracetamol 500 mg)", false],
    // A brand that is not on the app's list.
    ["Zorvix 10 mg tablets (Amitriptyline 10 mg)", false],
    ["Zorvix 10 mg tablets", false],
  ])("%s: %s", (name, only) => expect(onlyContents(name)).toBe(only));

  it("is replaced by the brand on the front, and a name with the brand stays as it is", () => {
    const state = chatState({});
    const record = (brand?: string) => ({ ...(brand ? { brand } : {}), spellings: [], packs: [] });
    state.medicines = { a: record("Zorvix 40") as never, b: record() as never, c: record("Telmisartan IP") as never };
    expect(frontName(state, "a", "Telmisartan Tablets IP 40 mg")).toBe("Zorvix 40");
    for (const name of ["Zorvix 40 (Telmisartan 40 mg)", "Zorvix Telmisartan 40 mg"])
      expect(frontName(state, "a", name)).toBe(name);
    for (const key of ["b", "c", "unknown"])
      expect(frontName(state, key, "Telmisartan Tablets IP 40 mg")).toBe("Telmisartan Tablets IP 40 mg");
  });
});
