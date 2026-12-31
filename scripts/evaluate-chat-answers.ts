// Does the report assistant understand typed answers? Holds whole conversations with the real assistant
// (sendReportChatMessage, the chat model and every rule after it) using the fictional reporters in
// samples/chat-answers-benchmark.json, then scores the filled-in form. It also counts questions the reporter was not
// expecting (usually something already answered) and questions asked again because an answer was not understood.
// Needs a local database (never the hosted one) with the demo accounts:
//   DATABASE_URL=postgresql://adr:...@127.0.0.1:54330/adr_test npm run ai:evaluate-chat-answers [-- --only=id]
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

type Case = {
  id: string;
  answers: Record<string, string>;
  /** The clearer answer of a reporter who is asked the same question a second time. */
  answersOnRepeat?: Record<string, string>;
  expect: Record<string, string>;
};
const OUT = "test-results/chat-answers";

function localDatabase(url: string | undefined) {
  try {
    return !!url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** The value at a path such as "suspectedMedicines.0.startDate.value"; lists are joined with commas. */
function valueAt(values: unknown, path: string): string {
  let v: unknown = values;
  for (const part of path.split(".")) {
    if (Array.isArray(v) && part === "length") return String(v.length);
    v = v && typeof v === "object" ? (v as Record<string, unknown>)[part] : undefined;
  }
  if (Array.isArray(v)) return v.join(",");
  return v === undefined || v === null ? "" : String(v);
}

function matches(actual: string, want: string, today: string) {
  const pattern = /^\/(.*)\/$/.exec(want);
  if (pattern) return new RegExp(pattern[1], "i").test(actual);
  const relative = /^today-(\d+)$/.exec(want);
  if (relative) {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - Number(relative[1]));
    return actual === d.toISOString().slice(0, 10);
  }
  return actual === want;
}

async function main() {
  if (!localDatabase(process.env.DATABASE_URL)) {
    console.error("Set DATABASE_URL to a database on this computer (127.0.0.1 or localhost). Never the hosted one.");
    process.exit(1);
  }
  // Loaded only after the check, so the database client never connects elsewhere.
  const { db } = await import("../src/server/db");
  const { createDraft } = await import("../src/server/workflow/cases");
  const { getReportChat, sendReportChatMessage } = await import("../src/server/workflow/report-chat");
  const { todayInAppZone } = await import("../src/lib/format");

  const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
  const file = process.argv.find((a) => a.startsWith("--file="))?.slice(7) ?? "samples/chat-answers-benchmark.json";
  const cases = (JSON.parse(readFileSync(file, "utf8")) as { cases: Case[] }).cases.filter(
    (c) => !only || c.id === only,
  );
  const u = await db.user.findUniqueOrThrow({
    where: { email: "pharmacist@demo.test" },
    include: { institution: true },
  });
  const user = {
    id: u.id,
    name: u.name,
    email: u.email,
    designation: u.designation,
    roles: u.roles,
    isUrgentContact: u.isUrgentContact,
    canReassign: u.canReassign,
    institutionId: u.institutionId,
    institutionName: u.institution.name,
    department: u.institution.department,
  };
  mkdirSync(OUT, { recursive: true });

  const total = { right: 0, fields: 0, unexpected: 0, again: 0, turns: 0, seconds: 0 };

  for (const c of cases) {
    const started = Date.now();
    const { id } = await createDraft(user);
    let view = await getReportChat(user, id);
    const turns: { question: string; key: string; answer: string; reply: string }[] = [];
    const unexpected: string[] = [];
    let again = 0;
    for (let turn = 0; turn < 30 && view.question; turn++) {
      const q = view.question;
      const field = q.kind === "role" ? "role" : q.field;
      const name = q.entityName.toLowerCase();
      const answerIn = (answers: Record<string, string>) =>
        Object.entries(answers).find(([k]) => {
          const [f, medicine] = k.split(":");
          return f === field && medicine && name.includes(medicine.toLowerCase());
        })?.[1] ?? answers[field];
      const repeats = turns.filter((t) => t.key === q.key).length;
      const scripted = (repeats ? answerIn(c.answersOnRepeat ?? {}) : undefined) ?? answerIn(c.answers);
      if (repeats) again++;
      // An answer not understood twice is given up on, as a reporter would.
      const answer = repeats >= 2 ? "skip" : (scripted ?? "not known");
      if (scripted === undefined && !repeats) unexpected.push(`${q.key}: ${q.text}`);
      view = await sendReportChatMessage(user, id, {
        requestId: randomUUID(),
        revision: view.revision,
        lockVersion: view.lockVersion,
        content: answer,
        questionKey: q.key,
      });
      const reply = view.messages.filter((m) => m.role !== "USER").at(-1)?.content ?? "";
      turns.push({ question: q.text, key: q.key, answer, reply });
    }
    // Taken when the conversation ends: a run that crosses midnight scores "today" as the app saw it.
    const today = todayInAppZone();
    const misses: string[] = [];
    for (const [path, want] of Object.entries(c.expect)) {
      const actual = valueAt(view.values, path);
      if (!matches(actual, want, today)) misses.push(`${path}: got "${actual}", want ${want}`);
    }
    const fields = Object.keys(c.expect).length;
    const seconds = Math.round((Date.now() - started) / 1000);
    Object.assign(total, {
      right: total.right + fields - misses.length,
      fields: total.fields + fields,
      unexpected: total.unexpected + unexpected.length,
      again: total.again + again,
      turns: total.turns + turns.length,
      seconds: total.seconds + seconds,
    });
    writeFileSync(`${OUT}/${c.id}.json`, JSON.stringify({ turns, misses, unexpected, values: view.values }, null, 1));
    console.log(
      `${misses.length ? "FAIL" : "PASS"} ${c.id}: ${fields - misses.length}/${fields}, ${turns.length} questions` +
        `${unexpected.length ? `, ${unexpected.length} unexpected` : ""}${again ? `, ${again} asked again` : ""}` +
        `${view.question ? ", still asking" : ""} (${seconds}s)`,
    );
    for (const m of misses) console.log(`    ${m}`);
    for (const q of unexpected) console.log(`    unexpected question ${q}`);
  }
  console.log(
    `== fields right ${total.right}/${total.fields}, unexpected questions ${total.unexpected}, asked again ` +
      `${total.again}, ${total.turns} questions in ${cases.length} conversations, ` +
      `${Math.round(total.seconds / Math.max(1, total.turns))}s per answer`,
  );
  await db.$disconnect();
}

void main();
