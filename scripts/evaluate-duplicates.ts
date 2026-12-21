// Is each medicine added once when its box is photographed many times? Uploads a typed prescription and several photos
// of each box, taken with different phones, through the app's own code, then counts the medicines in the report.
//   DATABASE_URL=postgresql://...@127.0.0.1:... AI_REPLY_CACHE=test-results/model-replies npm run ai:evaluate-duplicates
// The boxes are the Kaggle set described in samples/pack-names-benchmark.json. Needs a local database with the demo
// accounts, never the hosted one.
import "dotenv/config";
import "./cached-models";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const OUT = "test-results/report";
/** Photos of each box: the first of each of these phones. */
const PHONES = ["huawei cn", "iphone xs max", "samsung a50"];
/** Zantac and Zyrtec look alike on purpose. `prescribed`: how the prescription writes it, which the report must use. */
const BOXES: { folder: string; brand: string; prescribed?: string }[] = [
  { folder: "Zantac 20 tablets", brand: "Zantac", prescribed: "Tab Zantac 150 mg" },
  { folder: "Zyrtec 20 tablets", brand: "Zyrtec", prescribed: "Tab Zyrtec 10 mg" },
  { folder: "Daktarin 40 g gel oral", brand: "Daktarin" },
  { folder: "Janumet 56 tablets", brand: "Janumet" },
  { folder: "Paramol 20 tablets", brand: "Paramol" },
];

async function prescription(): Promise<File> {
  const lines = [
    "City Care Clinic",
    "Patient Name: A. Kumar    Age: 34 Years    Sex: M",
    "Date: 12/12/2026",
    "Diagnosis: Gastritis, allergic rhinitis",
    "Rx",
    "1. Tab Zantac 150 mg    1 tablet BD x 5 days",
    "2. Tab Zyrtec 10 mg    1 tablet OD x 5 days",
  ];
  const text = lines.map((l, i) => `<text x="70" y="${110 + i * 90}" xml:space="preserve">${l}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1300" height="800"><rect width="100%" height="100%" fill="white"/><g font-family="Arial" font-size="38">${text}</g></svg>`;
  const jpeg = await sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
  return new File([new Uint8Array(jpeg)], "prescription.jpg", { type: "image/jpeg" });
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
    console.error("Set DATABASE_URL to a database on this computer (127.0.0.1 or localhost). Never the hosted one.");
    process.exit(1);
  }
  // Loaded only after the check, so the database client never connects elsewhere.
  const { db } = await import("../src/server/db");
  const { createDraft } = await import("../src/server/workflow/cases");
  const { processChatJob, uploadChatBatch } = await import("../src/server/workflow/chat-documents");
  const { getReportChat, sendReportChatMessage } = await import("../src/server/workflow/report-chat");
  const root = (JSON.parse(readFileSync("samples/pack-names-benchmark.json", "utf8")) as { folder: string }).folder;

  const files: File[] = [await prescription()];
  // One phone after the other, so the photos of one box do not come in a row.
  for (const phone of PHONES)
    for (const box of BOXES) {
      const name = readdirSync(`${root}/${box.folder}`).find((f) => f.startsWith(phone));
      if (!name) throw new Error(`No ${phone} photo of ${box.folder}.`);
      const bytes = new Uint8Array(readFileSync(`${root}/${box.folder}/${name}`));
      files.push(new File([bytes], `${box.brand} ${name}`, { type: "image/jpeg" }));
    }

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
  const { id } = await createDraft(user);
  for (const file of files) {
    const started = Date.now();
    await uploadChatBatch(user, id, randomUUID(), [file]);
    await processChatJob(id, user);
    const said = (await getReportChat(user, id)).messages.filter((m) => m.role === "SYSTEM").at(-1)?.content;
    console.log(`${file.name} (${Math.round((Date.now() - started) / 1000)}s): ${said}`);
  }

  // The medicines are entered once the suspected one is chosen; every other question is left unanswered.
  let view = await getReportChat(user, id);
  const asked: string[] = [];
  for (let turn = 0; turn < 12 && view.question; turn++) {
    const q = view.question;
    asked.push(`${q.text}${q.options ? ` [${Object.values(q.options).join(" / ")}]` : ""}`);
    view = await sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content: q.kind === "suspect" ? Object.keys(q.options!)[0] : "not known",
      questionKey: q.key,
    });
  }
  const names = [...view.values.suspectedMedicines, ...view.values.concomitantProducts]
    .map((m) => m.name)
    .filter(Boolean);
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const problems = BOXES.flatMap((box) => {
    const here = names.filter((n) => plain(n).includes(plain(box.brand)));
    if (here.length !== 1) return [`${box.brand} is in the report ${here.length} times`];
    if (box.prescribed && !plain(here[0]).startsWith(plain(box.prescribed)))
      return [`${here[0]} is not spelled as prescribed (${box.prescribed})`];
    return [];
  });
  if (names.length !== BOXES.length) problems.push(`${names.length} medicines, want ${BOXES.length}`);
  for (const j of view.jobs.filter((x) => x.status !== "SUCCEEDED")) problems.push(`photo ${j.status}: ${j.error}`);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/duplicates.json`, JSON.stringify({ names, problems, asked, values: view.values }, null, 1));
  for (const p of problems) console.log(`    ${p}`);
  for (const name of names) console.log(`    medicine: ${name}`);
  for (const q of asked) console.log(`    asked: ${q}`);
  console.log(`== ${problems.length ? "FAIL" : "PASS"}: ${files.length} photos, ${names.length} medicines`);
  await db.$disconnect();
}

void main();
