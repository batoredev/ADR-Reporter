// Does the finished report match the photos, and was every question worth asking? Uploads each case's photos together
// through the app's own code (reading, joining the photos, filling the form), answers the assistant as the reporter
// would, then scores the form and the questions. Photos stay outside the repository. A case can also hold photos that are
// added halfway: "photosAfter" gives them by the question after whose answer they are sent.
//   DATABASE_URL=postgresql://...@127.0.0.1:... AI_REPLY_CACHE=test-results/model-replies \
//     npm run ai:evaluate-report -- --dir="C:/path/to/photos" [--file=cases.json] [--only=id]
// Results are saved under test-results/report/. Needs a local database (never the hosted one) with the demo accounts.
import "dotenv/config";
import "./cached-models";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

type Case = {
  id: string;
  photos: string[];
  photosAfter?: Record<string, string[]>;
  answers: Record<string, string>;
  allowed: string[];
  expect: Record<string, string>;
};
const OUT = "test-results/report";
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

function localDatabase(url: string | undefined) {
  try {
    return !!url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}
function valueAt(values: unknown, at: string): string {
  let v: unknown = values;
  for (const part of at.split(".")) {
    if (Array.isArray(v) && part === "length") return String(v.length);
    v = v && typeof v === "object" ? (v as Record<string, unknown>)[part] : undefined;
  }
  if (Array.isArray(v)) return v.join(",");
  return v === undefined || v === null ? "" : String(v);
}
const matches = (actual: string, want: string) => {
  const pattern = /^\/(.*)\/$/.exec(want);
  return pattern ? new RegExp(pattern[1], "i").test(actual) : actual === want;
};

async function main() {
  if (!localDatabase(process.env.DATABASE_URL)) {
    console.error("Set DATABASE_URL to a database on this computer (127.0.0.1 or localhost). Never the hosted one.");
    process.exit(1);
  }
  const dir = arg("dir") ?? process.env.ADR_SAMPLES_DIR;
  if (!dir) throw new Error("Give the photo folder with --dir=... or ADR_SAMPLES_DIR.");
  // Loaded only after the check, so the database client never connects elsewhere.
  const { db } = await import("../src/server/db");
  const { createDraft } = await import("../src/server/workflow/cases");
  const { processChatJob, uploadChatBatch } = await import("../src/server/workflow/chat-documents");
  const { getReportChat, sendReportChatMessage } = await import("../src/server/workflow/report-chat");

  const list = arg("file") ?? "samples/report-benchmark.json";
  const cases = (JSON.parse(readFileSync(list, "utf8")) as { cases: Case[] }).cases.filter(
    (c) => !arg("only") || c.id === arg("only"),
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
  const total = { right: 0, fields: 0, questions: 0, typed: 0, needless: 0, certain: 0 };

  for (const c of cases) {
    const started = Date.now();
    const { id } = await createDraft(user);
    let read = 0;
    const send = async (names: string[]) => {
      const from = Date.now();
      const files = names.map((name) => {
        const type = /\.png$/i.test(name) ? "image/png" : "image/jpeg";
        return new File([new Uint8Array(readFileSync(path.join(dir, name)))], path.basename(name), { type });
      });
      if (files.length) await uploadChatBatch(user, id, randomUUID(), files);
      for (let i = 0; i < files.length; i++) await processChatJob(id, user);
      read += Math.round((Date.now() - from) / 1000);
      return getReportChat(user, id);
    };
    let view = await send(c.photos);
    const later = new Map(Object.entries(c.photosAfter ?? {}));
    const afterReading = view.values;
    const turns: { key: string; question: string; options?: string[]; answer: string; reply: string }[] = [];
    const needless: string[] = [];
    for (let turn = 0; turn < 25 && (view.question || later.size); turn++) {
      const q = view.question;
      // The question after which they were to be sent was never asked: they are sent before the report is finished.
      if (!q) {
        const left = [...later.values()].flat();
        later.clear();
        view = await send(left);
        continue;
      }
      const name = q.entityName.toLowerCase();
      const repeats = turns.filter((t) => t.key === q.key).length;
      const scripted =
        Object.entries(c.answers).find(([k]) => {
          const [f, medicine] = k.split(":");
          return f === q.field && medicine && name.includes(medicine.toLowerCase());
        })?.[1] ?? c.answers[q.field];
      // A choice of medicines is answered with the button that names the one meant.
      const button =
        q.kind === "suspect" && scripted
          ? Object.keys(q.options ?? {}).find((o) => o.toLowerCase().includes(scripted.toLowerCase()))
          : undefined;
      const answer = repeats >= 2 ? "skip" : (button ?? scripted ?? "not known");
      if (!c.allowed.includes(q.field) || repeats)
        needless.push(`${q.key}${repeats ? " (asked again)" : ""}: ${q.text}`);
      view = await sendReportChatMessage(user, id, {
        requestId: randomUUID(),
        revision: view.revision,
        lockVersion: view.lockVersion,
        content: answer,
        questionKey: q.key,
      });
      const reply = view.messages.filter((m) => m.role !== "USER").at(-1)?.content ?? "";
      turns.push({ key: q.key, question: q.text, options: q.options && Object.keys(q.options), answer, reply });
      const added = later.get(q.field);
      if (added) {
        later.delete(q.field);
        view = await send(added);
      }
    }
    // Wrong and not marked for a look at the final confirmation: the worst kind of error.
    const attention = view.summary.attention;
    const misses = Object.entries(c.expect).flatMap(([at, want]) => {
      const actual = valueAt(view.values, at);
      if (matches(actual, want)) return [];
      const field = at
        .replace(/\.value$/, "")
        .split(".")
        .at(-1)!;
      const flagged = attention.some((n) => n.key.split(".").at(-1) === field);
      return [{ at, actual, want, flagged }];
    });
    const fields = Object.keys(c.expect).length;
    const typed = turns.filter((t) => !t.options).length;
    const certain = misses.filter((m) => m.actual && !m.flagged).length;
    total.right += fields - misses.length;
    total.fields += fields;
    total.questions += turns.length;
    total.typed += typed;
    total.needless += needless.length;
    total.certain += certain;
    writeFileSync(
      `${OUT}/${c.id}.json`,
      JSON.stringify(
        { misses, needless, turns, attention, info: view.summary.info, afterReading, values: view.values },
        null,
        1,
      ),
    );
    console.log(
      `${misses.length || needless.length ? "FAIL" : "PASS"} ${c.id}: ${fields - misses.length}/${fields} fields, ` +
        `${turns.length} questions (${typed} typed), photos ${read}s, answers ${Math.round((Date.now() - started) / 1000) - read}s`,
    );
    for (const j of view.jobs.filter((x) => x.status !== "SUCCEEDED")) console.log(`    photo ${j.status}: ${j.error}`);
    for (const m of misses)
      console.log(
        `    ${m.at}: got "${m.actual}", want ${m.want}${m.actual ? (m.flagged ? " (flagged)" : " (SHOWN AS CERTAIN)") : ""}`,
      );
    for (const n of needless) console.log(`    needless question ${n}`);
    if (process.argv.includes("--show")) {
      for (const t of turns) console.log(`    Q ${t.question}\n      A ${t.answer}\n      R ${t.reply}`);
      for (const n of attention) console.log(`    CHECK ${n.label}: ${n.message}`);
    }
  }
  console.log(
    `== fields right ${total.right}/${total.fields}, wrong shown as certain ${total.certain}, ` +
      `${total.questions} questions (${total.typed} typed), needless ${total.needless}, in ${cases.length} reports`,
  );
  await db.$disconnect();
}

void main();
