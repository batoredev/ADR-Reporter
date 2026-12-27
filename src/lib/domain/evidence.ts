// What a quote really says about a value whose words it holds. "No fever" holds the word fever and says there was none;
// "stop if a rash appears" is no rash; "? drug rash" is a question. A value is left out only when its own quote denies it
// beyond doubt; whatever else casts doubt on it keeps the value and marks it for a look, for a lost reaction is worse
// than a look too many ("never had a rash before this tablet" tells of a rash). (narrative-evidence.ts is
// something else: it compares the sentences of a story written by the AI with the reporter's notes.)

import { besideKnownName, saidInOtherWords } from "./short-forms";

// ---------------------------------------------------------------------------
// Words

export const PLAIN = new Set(
  (
    "a an the and or of in on at to by with from for as is are was were be been being has have had it its this that he " +
    "she they his her their him them patient pt also"
  ).split(" "),
);
/** Words that say how much or in what form: alone they do not tell which part of a message a text is about. */
export const MEASURES = new Set("mg mcg ml g gm iu od bd tds qid hs tablet capsule injection syrup".split(" "));
const SAME_WORD: Record<string, string> = {
  gave: "given",
  give: "given",
  took: "taken",
  take: "taken",
  taking: "taken",
  tab: "tablet",
  tabs: "tablet",
  cap: "capsule",
  caps: "capsule",
  inj: "injection",
  syp: "syrup",
  im: "intramuscular",
  iv: "intravenous",
  sc: "subcutaneous",
};
interface Word {
  word: string;
  start: number;
  end: number;
}
const placedWords = (text: string): Word[] =>
  [...text.toLowerCase().matchAll(/[a-z]+|\d+(?:\.\d+)?/g)].map((m) => ({
    word: SAME_WORD[m[0]] ?? m[0],
    start: m.index,
    end: m.index + m[0].length,
  }));
export const wordsOf = (text: string) => placedWords(text).map((w) => w.word);
/** "Diabetic" and "diabetes", "stop" and "stopped", "Amox" and "amoxicillin"; never two different numbers. */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (/^\d/.test(a) || /^\d/.test(b)) return Number(a) === Number(b);
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let shared = 0;
  while (shared < short.length && short[shared] === long[shared]) shared++;
  return (shared === short.length && shared >= 4) || (shared >= 5 && shared / long.length >= 0.6);
}
const telling = (words: Word[]) => words.filter(({ word }) => !PLAIN.has(word) && !MEASURES.has(word));

// ---------------------------------------------------------------------------
// Denied, warned of, doubted

/** What a quote says of the words of a value: it states them, denies them, or neither beyond doubt. */
export type Said = "YES" | "DOUBT" | "NO";

/** "Didn't" and "can't" as two words, so that one set of rules reads both. */
const spelledOut = (text: string) =>
  text
    .replace(/\bcan['’]?t\b/gi, "can not")
    .replace(/\bwon['’]?t\b/gi, "will not")
    .replace(/n['’]t\b/gi, " not")
    .replace(/\b(did|does|do|was|is|has|had|have|were|are|could|would)nt\b/gi, "$1 not");

// "B. No. 12" and "No of episodes 4" are numbers; "no longer" and "not only" deny something else.
const NO =
  "(?:(?<!\\b(?:batch|lot|lic|reg|opd|ipd|bed|room|sr|s|b|ph|phone|mob|mrd|uhid|id|bill)\\.?\\s*)\\bno(?!\\.?\\s+(?:more|longer|of)\\b)|\\bnot(?!\\s+(?:only|just)\\b)|\\bnever|\\bwithout|\\bden(?:y|ies|ied|ying)|\\bnil|\\bneither|\\bnobody|\\bno\\s+one|\\bnor|\\babsence\\s+of|\\bfree\\s+(?:of|from)|\\bnegative\\s+for)\\b";
/** Words that may stand between "no" and what is denied: "no known history of", "did not have any". */
const BETWEEN =
  "(?:(?:any|known|such|a|an|the|h\\/o|hx|k\\/c\\/o|c\\/o|s\\/o|history|signs?|evidence|complaints?|complaining|episodes?|features?|trace|type|kind|sort|symptoms?|appearance|development|of|past|previous|significant|major|associated|obvious|visible|drug|food|skin|itchy|itching|red|body|allergic|having|have|had|has|been|be|being|on|is|was|were|get|got|develop|developed|experience|experienced|show|report|yet|really|actually|quite)\\s+)*";
/** "Non diabetic"; but "non itchy rash" tells of a rash. */
const NON_BEFORE = /\bnon[\s-]*$/i;
/** "Never had a rash before this tablet", "never got fits, first time after this medicine": there is one now. */
const NOW_FIRST = /\b(?:first\s+(?:time|episode|attack)|like\s+this|before\s+(?:this|the|taking|starting))\b/i;
/** "No blood in vomiting", "did not see the rash": the "no" is about the blood and the seeing. */
const OF_ANOTHER =
  /(?:\b(?:in|of)\s+(?:(?:the|his|her)\s+)?|\b(?:see|saw|notice|show|examine|mention|report|record|photograph|treat)\s+(?:the|his|her|this|that)\s+)$/i;
const DENIED_BEFORE = new RegExp(`${NO}\\s*(?:[:=–-]\\s*)?(${BETWEEN})$`, "i");
/** "No past history of rash" does not speak of the rash there is now; "no major rash" may leave a minor one. */
const OF_THE_PAST = /\b(?:h\/o|hx|k\/c\/o|history|past|previous|known|significant|major|such|yet)\b/i;
const IN_HISTORY = /\b(?:h\/o|hx|k\/c\/o|history|known)\b/i;
/** What stops a word from being one more item of "no fever, cough or": the "no" belongs to something else. */
const NOT_AN_ITEM =
  /\b(?:from|with|on|by|to|after|before|due|despite|now|has|had|have|was|is|were|are|did|got|relief|reliev\w*|improv\w*|chang\w*|respon\w*|better|doubt|treat\w*|medic\w*|tab\w*|drugs?|dose|new|other|start\w*|develop\w*|appear\w*|came|stop\w*|since|then|given|taken|taking|used|effect|benefit|orally|normal|today|yesterday|morning|evening|night|full|whole|all|again|only)\b|\d/i;
const LINK = /\s*(?:,\s*(?:or|nor|and)\b|[,/&;]|\b(?:or|nor|and)\b)\s*/i;
/** What is written after a word to say that it was not there. */
const NOT_THERE =
  "present|seen|noted|noticed|found|there|observed|reported|elicited|detected|appear(?:ed)?|occur(?:red)?|develop(?:ed)?|happen(?:ed)?";
const NOT_DONE = "given|done|used|taken|needed|required|started|administered|applicable";
const deniedAfter = (words: string) =>
  new RegExp(
    `^\\s*(?:[:=–-]+\\s*|\\(\\s*)?(?:(?:is|was|were|are|has|have|had|did|does|been|be|also)\\s+)*(?:absent\\b|nil\\b|none\\b|negative\\b(?!\\s+for)|[-–]\\s*ve\\b|ve\\b(?<=[-–]\\s*ve)|not\\s+(?:(?:yet|been|ever|at\\s+all)\\s+)*(?:${words})\\b|ruled\\s+out\\b|nahin?\\b(?!\\s+(?:ruk|ja|theek|thik|kam|band|gay|utar)\\w*)(?:\\s*(?:hai|tha|thi|hua|hui))?|ill(?:ai|a|e)\\b)\\)?|^\\s*\\(\\s*-\\s*\\)|^\\s*[:=–-]\\s*no?(?=\\s*(?:$|[,;.]))`,
    "i",
  );
const REACTION_AFTER = deniedAfter(NOT_THERE);
const ANYTHING_AFTER = deniedAfter(`${NOT_THERE}|${NOT_DONE}`);
/** "Fever -" beside "rash +"; alone the line may only be left open. */
const MINUS_AFTER = /^\s*[-–]\s*(?=$|[,;.])/;
const PLUS_AFTER = /^\s*\(?\s*(?:\+|positive\b)/i;
/** Words beside a denied one that change nothing: "there was no fever at all". */
const HARMLESS = new Set(
  (
    "there is was were are be been has had have did does do he she patient pt his her the a an any it at all present seen " +
    "noted found reported observed so far also yet symptoms complaints"
  ).split(" "),
);
/** Words that tell of another time: what was not there then may be there now. */
const ANOTHER_TIME =
  /\b(?:now|days?|initial\w*|first\w*|earlier|before|previous\w*|prior|since|until|till|today|yesterday|last|after\w*|then|when|while|despite|although|though|if|once|later|asked)\b|\d/i;
const TIME_FIRST =
  /^\s*(?:on(?!\s+exam)|at|before|after|initially|first|earlier|previously|until|till|day|with|prior|in\s+the\s+beginning|while|when|during)\b/i;
/** "… not there, appeared on day 3", "no rash, but it came after the second dose". */
const CAME_LATER =
  /^[\s,;.]*(?:(?:but|and|however|it|which|that|then|now|later|only|again|they|this)\s+)*(?:appear\w*|start\w*|develop\w*|came|come|began|begins?|occur\w*|notic\w*|broke|seen|present|after|when|until|till|next\s+day|(?:got|had|has|have)\s+(?:it|one|them|this|the\s+same))\b/i;

/** The clause of a text around a place, cut at full stops, semicolons and "but": what is denied in one is not in another. */
function clauseAround(text: string, start: number, end: number): { before: string; after: string } {
  const breaks = /[;\n]|(?<!\b(?:t|tab|cap|inj|syp|oint|h|c|s|no|dr))\.(?=\s|$)|,?\s+(?:but|except)\s/gi;
  const before = text.slice(0, start);
  const from = [...before.matchAll(breaks)].at(-1);
  const after = text.slice(end);
  const to = after.matchAll(breaks).next().value;
  return { before: from ? before.slice(from.index + from[0].length) : before, after: after.slice(0, to?.index) };
}
const harmless = (text: string, more?: RegExp) =>
  (text.toLowerCase().match(/[a-z]+|\d+|[^\s\w.()]/g) ?? []).every((w) => HARMLESS.has(w) || more?.test(w));
const untilLink = (text: string) => text.slice(0, text.search(LINK) < 0 ? undefined : text.search(LINK));
const parts = (text: string) => text.split(LINK);

type Kind = "REACTION" | "HISTORY" | "OTHER";
/** What a quote, spelled out, says of the words between two places, as far as denials go. */
function deniedAt(text: string, start: number, end: number, kind: Kind): Said {
  const { before, after } = clauseAround(text, start, end);
  if (PLUS_AFTER.test(after)) return "YES";
  if (NON_BEFORE.test(before)) return "NO";
  const more = kind === "OTHER" ? new RegExp(`^(?:${NOT_DONE})$`) : undefined;
  /** A plain denial, unless what stands around it speaks of another time or of something more. */
  const unless = (head: string, tail: string): Said => {
    const pieces = parts(head);
    const rest = text.slice(end + after.length - tail.length + untilLink(tail).length);
    return ANOTHER_TIME.test(pieces.at(-1)!) ||
      (pieces.length > 1 && TIME_FIRST.test(pieces.at(-2)!)) ||
      new RegExp(`${NO}[^,;/]*$`, "i").test(head) ||
      !harmless(untilLink(tail), more) ||
      CAME_LATER.test(rest)
      ? "DOUBT"
      : "NO";
  };

  const direct = DENIED_BEFORE.exec(before);
  if (direct) {
    // "Never had a rash like this" tells of a rash.
    if (kind === "REACTION" && (OF_THE_PAST.test(direct[1]) || /^never/i.test(direct[0])))
      return NOW_FIRST.test(after) ? "YES" : "DOUBT";
    const head = before.slice(0, direct.index);
    return unless(/^nor\b/i.test(direct[0]) ? head.replace(/\bneither\b/i, "") : head, after);
  }
  const behind = (kind === "OTHER" ? ANYTHING_AFTER : REACTION_AFTER).exec(after);
  if (behind) {
    const tail = after.slice(behind[0].length);
    return kind === "REACTION" && NOW_FIRST.test(tail) ? "YES" : unless(before, tail);
  }
  if (MINUS_AFTER.test(after)) return /\+/.test(text) ? "NO" : "DOUBT";

  // One more item of a list that starts with "no": "no fever, rash or vomiting".
  const last = [...before.matchAll(new RegExp(NO, "gi"))].at(-1);
  if (!last) return "YES";
  const list = before.slice(last.index + last[0].length);
  if (!/^\s/.test(list)) return "YES";
  const [between] = new RegExp(`^${BETWEEN}`, "i").exec(list.trimStart())!;
  const items = parts(list.trimStart().slice(between.length));
  const own = items.pop()!;
  if (!items.length) {
    // "No skin rash", "no severe rash"; but "no relief from rash" denies the relief.
    return own.trim().split(/\s+/).length <= 2 && !NOT_AN_ITEM.test(own) && !OF_ANOTHER.test(own) ? "DOUBT" : "YES";
  }
  const isItem = (item: string) => item.trim().split(/\s+/).length <= 4 && !NOT_AN_ITEM.test(item);
  if (![...items, own].every(isItem)) return "YES";
  const joined =
    /(?:\b(?:or|nor)\s+|\/\s*)[\w\s-]*$/i.test(before.slice(before.length - own.length - 6)) ||
    /^\s*(?:,\s*[\w-]+(?:\s+[\w-]+)?\s*){0,4},?\s*(?:\b(?:or|nor)\b|\/)/i.test(after) ||
    (kind === "HISTORY" && IN_HISTORY.test(between));
  if (joined) return unless(before.slice(0, last.index), after);
  // "Not opening eyes, very drowsy": only a "no", or a "did not have", reaches over a comma.
  if (
    /^not$/i.test(last[0]) &&
    !/\b(?:ha(?:ve|d|s|ving)|g[eo]t|any|develop\w*|experience\w*|show|report)\b/i.test(between)
  )
    return "YES";
  // "No fever, vomiting": both, or only the first? "No fever, vomiting since morning" is clear.
  return harmless(untilLink(after)) && !/\bpresent\b/i.test(untilLink(after)) ? "DOUBT" : "YES";
}

const COULD = "(?:may|might|can|could)\\s+(?:(?:also|sometimes|rarely|often|occasionally)\\s+)*";
/** Advice and warnings: "if a rash appears", "may cause a rash", "watch for rash". */
const WARNED_BEFORE = new RegExp(
  "(?:" +
    [
      "\\bif\\s+(?:(?:any|there|is|are|the|a|he|she|patient|pt|you|gets?|develops?|see|notices?|symptoms?|severe)\\s+)*",
      "\\b(?:in\\s+case\\s+of|watch(?:\\s+out)?\\s+for|look(?:\\s+out)?\\s+for|monitor(?:ed|ing)?\\s+for|observe\\s+for|risk\\s+of|prevent(?:s|ing|ion\\s+of)?|prophylaxis\\s+(?:of|for|against)|warned\\s+(?:of|about))\\s+(?:(?:any|a|the|severe|further)\\s+)*",
      `\\b${COULD}(?:cause|lead\\s+to|result\\s+in|produce|include)\\s+(?:(?:a|an|the|any|severe)\\s+)*`,
    ].join("|") +
    ")$",
  "i",
);
const WARNED_AFTER = new RegExp(`^\\s*${COULD}(?:occur|appear|happen|develop)\\b`, "i");
/** Said of the future or of what is only likely: doubtful, for "would get a rash every time" tells what happened. */
const WARNED_LIST = new RegExp(
  `\\b${COULD}(?:cause|lead\\s+to|result\\s+in|produce|include)\\s+(?:[\\w-]+[\\s,/]+){1,8}$|` +
    // The leaflet of the medicine; "Side effects: rash" alone may well be what the patient had.
    "\\b(?:common\\w*|rare\\w*|frequent\\w*|usual|known|possible|reported|other|serious)\\s+(?:side[\\s-]*effects?|adverse\\s+(?:effects?|reactions?|events?))\\b[^.;]*$|" +
    "\\b(?:side[\\s-]*effects?|adverse\\s+(?:effects?|reactions?|events?))\\s+(?:(?:of|with)\\s+[\\w\\s-]{2,40}?\\s+)?(?:include|are)\\b[^.;]*$",
  "i",
);
const FORESEEN_BEFORE =
  /(?:\b(?:may|might|will)\s+(?:(?:also|be|have|get|develop)\s+)+|\b(?:likely|expected)\s+to\s+(?:(?:be|have|get|develop|cause)\s+)*)$/i;
const AWAITED_BEFORE =
  /\b(?:when|once|until|till|unless)\s+(?:(?:he|she|patient|pt|it|is|has|fully|completely|symptoms?)\s+)*$/i;
/** Something did happen: "the tablet may cause rash, and he got one". */
const DID_HAPPEN =
  /\b(?:did|does|happened|same|got|had|has|developed|appeared|came|started|noticed|occurred|was|were|since|after|now|yes|complain\w*|c\/o)\b/i;
/** "Stop if a rash appears" is advice, "stopped when the rash appeared" is what was done. */
const ADVICE_AFTER = /^\s*(?:(?:the|this|tab\w*|medicine|drug|it|dose)\s+)*(?:if|in\s+case|unless)\b/i;
function warnedAt(text: string, start: number, end: number): Said {
  const { before, after } = clauseAround(text, start, end);
  if (WARNED_BEFORE.test(before) || WARNED_AFTER.test(after)) return DID_HAPPEN.test(text) ? "DOUBT" : "NO";
  return FORESEEN_BEFORE.test(before) || WARNED_LIST.test(before) ? "DOUBT" : "YES";
}

/** What was done, or not done at once: "not stopped until the third day", "did not recover before 14/11". */
const AT_LAST =
  /\b(?:until|till|before|earlier|previous\w*|initial\w*|at\s+first|first|later|then|again|immediate\w*|straight|at\s+once|same\s+day)\b/i;
/** What a quote says of the words for an option ("recovered", "admitted", "stopped") at one place. */
export function optionAt(quote: string, words: RegExp, advice = false): Said {
  const text = spelledOut(quote);
  const places: { end: number; said: Said }[] = [];
  for (const { index, 0: found } of text.matchAll(new RegExp(words.source, "gi"))) {
    const end = index + found.length;
    const before = places.at(-1);
    // "Not admitted to the hospital" says one thing with two of the words; "not serious" is the word for its option.
    const same =
      before &&
      before.said !== "YES" &&
      /^\s*(?:(?:to|in|into|at|by|the|a|an|any|our|this)\s+)*$/i.test(text.slice(before.end, index));
    places.push({
      end,
      said: /^(?:no|non|not|never|didn)\b/i.test(found) ? "YES" : same ? before.said : at(index, end),
    });
  }
  function at(start: number, end: number): Said {
    const { before, after } = clauseAround(text, start, end);
    if ((advice && ADVICE_AFTER.test(after)) || WARNED_BEFORE.test(before) || WARNED_AFTER.test(after)) return "NO";
    if (AWAITED_BEFORE.test(before) || FORESEEN_BEFORE.test(before)) return "DOUBT";
    const said = deniedAt(text, start, end, "OTHER");
    if (said === "YES") return "YES";
    const direct = DENIED_BEFORE.exec(before);
    const near = `${parts(direct ? before.slice(0, direct.index) : before).at(-1)} ${untilLink(after)}`;
    // "Not admitted to the hospital" is as plain as "not admitted"; "not stopped until day 3" is not.
    if (direct || ANYTHING_AFTER.test(after)) return AT_LAST.test(near) || CAME_LATER.test(after) ? "DOUBT" : "NO";
    return said;
  }
  return places.length ? together(places.map((p) => p.said)) : "YES";
}
/** Stated once is stated; denied everywhere is denied. */
const together = (places: Said[]): Said =>
  places.includes("YES") ? "YES" : places.every((p) => p === "NO") ? "NO" : "DOUBT";

const DOUBTED_BEFORE =
  /(?:\?+|\b(?:r\/o|rule\s+out|possib(?:le|ly)|probab(?:le|ly)|query|doubtful))\s*(?:[a-z]+\s+)?$/i;
const DOUBTED_AFTER = /^\s*\(?\?/;
const RELATIVES =
  "(?:mother|father|brother|sister|son|daughter|wife|husband|aunt|uncle|sibling|cousin|maternal|paternal|grand\\w+)";
const OF_FAMILY = new RegExp(
  `(?:\\bfamily(?:\\s+(?:h\\/o|hx|history|of|is|has))*|(?<!\\bmy\\s+)\\b${RELATIVES}(?:['’]s)?(?:\\s*[:-])?(?:\\s+(?:h\\/o|history|of|is|was|has|had|with|a|known))*)\\s*[:-]?\\s*$`,
  "i",
);
const LONG_AGO =
  /\b(?:past|previous|prior|old)\s+(?:h\/o|history|hx|episodes?)\b|\b(?:last\s+year|years?\s+(?:ago|back)|in\s+childhood)\b/i;

function doubtedAt(text: string, { start, end }: Word): boolean {
  const { before, after } = clauseAround(text, start, end);
  return DOUBTED_BEFORE.test(before) || DOUBTED_AFTER.test(after);
}

// ---------------------------------------------------------------------------
// Free text

const REACTION = new Set(["reactionTerms"]);
/** Free text that states what happened. What was given or is treated may also be advised ("Cetirizine if itching"). */
const HAPPENED = new Set(["reactionTerms", "reactionDescription"]);
export const STATED = new Set([
  ...HAPPENED,
  "reactionManagement",
  "medicalHistory",
  "additionalInformation",
  "indication",
]);

/** Words that say themselves that something is missing: "loss of appetite" is what "no appetite" tells. */
const A_LACK =
  /^(?:loss|lost|lack\w*|less|reduc\w*|decreas\w*|diminish\w*|poor|difficult\w*|unable|inability|disturb\w*|impair\w*|fail\w*|absen\w*|missing|stop\w*|withh\w*|withdr\w*|discontinu\w*|refus\w*|inadequate|low|un(?:conscious|well|responsive|steady|easy)\w*)$|less(?:ness)?$/;
const TROUBLE = /^(?:difficult\w*|problems?|troubles?|issues?)$/;
const alike = (a: string, b: string) => sameWord(a, b) || (TROUBLE.test(a) && TROUBLE.test(b));

/** What a quote says of one part of a value, whose words it may hold together or apart. */
function saidOf(field: string, value: string, part: { start: number; end: number }, quote: string): Said {
  const text = spelledOut(quote);
  const words = placedWords(text);
  const wanted = telling(placedWords(value)).filter((w) => w.start >= part.start && w.end <= part.end);
  const kind: Kind =
    REACTION.has(field) || field === "reactionDescription"
      ? "REACTION"
      : field === "medicalHistory"
        ? "HISTORY"
        : "OTHER";
  // "Difficulty in breathing" stands in "no difficulty in breathing" as one thing, and is denied as one.
  const runs: { start: number; end: number; has: Set<Word> }[] = [];
  let run: (typeof runs)[number] | null = null;
  for (const w of words) {
    const hit = wanted.filter((x) => alike(w.word, x.word));
    if (run && /[,;:/()\n+]/.test(text.slice(run.end, w.start))) run = null;
    if (hit.length) {
      if (!run) runs.push((run = { start: w.start, end: w.end, has: new Set() }));
      run.end = w.end;
      for (const x of hit) run.has.add(x);
    } else if (!PLAIN.has(w.word) && !MEASURES.has(w.word)) run = null;
  }
  // "No SOB" denies the breathlessness the AI made of it.
  const inOther = runs.length ? [] : saidInOtherWords(value.slice(part.start, part.end), text);
  for (const place of inOther) runs.push({ ...place, has: new Set(wanted) });
  const inValue = spelledOut(value);
  const of = (word: Word): Said | null => {
    const places = runs.filter((r) => r.has.has(word));
    if (!places.length) return null;
    // "Not diabetic" from "she is not diabetic" says what the quote says.
    if (inValue === value && deniedAt(value, word.start, word.end, kind) !== "YES") return "YES";
    return together(
      places.map(({ start, end }) => {
        const warned = HAPPENED.has(field) ? warnedAt(text, start, end) : "YES";
        return warned === "YES" ? deniedAt(text, start, end, kind) : warned;
      }),
    );
  };
  const said = wanted.flatMap((w) => of(w) ?? []);
  if (!said.length || said.every((s) => s === "YES")) return "YES";
  const lack = wanted.some(
    (w) =>
      A_LACK.test(w.word) &&
      !words.some((q) => A_LACK.test(q.word) && alike(q.word, w.word)) &&
      !(TROUBLE.test(w.word) && words.some((q) => TROUBLE.test(q.word))),
  );
  if (lack && !inOther.length) return "YES";
  return said.every((s) => s === "NO") ? "NO" : "DOUBT";
}
interface Part {
  text: string;
  start: number;
  end: number;
}
/** "Rash, fever and vomiting" as its three parts. */
function partsOf(value: string): Part[] {
  const found: Part[] = [];
  let from = 0;
  for (const m of [...value.matchAll(/\s*[,;]\s*(?:and\s+)?|\s+and\s+/gi), null]) {
    const end = m ? m.index : value.length;
    if (value.slice(from, end).trim()) found.push({ text: value.slice(from, end).trim(), start: from, end });
    if (m) from = m.index + m[0].length;
  }
  return found;
}
/** The value without the parts its quote denies ("Rash, fever" from "rash, no fever": "Rash"), or null if none is left. */
export function withoutDenied(field: string, value: string, quote: string): string | null {
  const all = partsOf(value);
  const kept = all.filter((part) => saidOf(field, value, part, quote) !== "NO");
  if (kept.length === all.length) return value;
  if (!kept.length) return null;
  // Only a list can lose a part; a sentence keeps its words and is marked for a look.
  return REACTION.has(field) || field === "medicalHistory" ? kept.map((p) => p.text).join(", ") : value;
}
/** Whether the quote casts doubt on a part of the value, without denying it beyond doubt. */
export const doubtfullyDenied = (field: string, value: string, quote: string) =>
  STATED.has(field) && partsOf(value).some((part) => saidOf(field, value, part, quote) !== "YES");

/** Whether a value left out for its quote was named there as a warning ("may cause drowsiness"), and not denied. */
export const onlyWarnedOf = (value: string, quote: string) =>
  partsOf(value).every(({ text: name }) => {
    const text = spelledOut(quote);
    const own = placedWords(text).filter((q) => telling(placedWords(name)).some((w) => alike(q.word, w.word)));
    const places = own.length ? own : saidInOtherWords(name, text);
    return places.length > 0 && places.some(({ start, end }) => warnedAt(text, start, end) !== "YES");
  });

const NAMING = /^(?:known|case|history|mellitus|disease|disorder|syndrome|problem|condition|type)$/;
/** Whether a quote says every part of a value, be it in other words: "T2DM, HTN" for "Diabetes, hypertension". */
export function sameInOtherWords(value: string, quote: string): boolean {
  const own = wordsOf(quote);
  const held = (text: string) =>
    telling(placedWords(text)).every(({ word }) => NAMING.test(word) || own.some((o) => sameWord(o, word)));
  const all = partsOf(value);
  return all.length > 0 && all.every(({ text }) => held(text) || held(besideKnownName(text, quote) ?? text));
}

/** Whether free text says more than its quote: a part is denied there, doubted, about a relative, or from long ago. */
export function overstated(field: string, value: string, quote: string): boolean {
  if (!STATED.has(field) && field !== "name") return false;
  if (partsOf(value).some((part) => saidOf(field, value, part, quote) !== "YES")) return true;
  const words = placedWords(quote);
  return telling(placedWords(value)).some((word) => {
    const places = words.filter((w) => sameWord(w.word, word.word));
    if (!places.length) return false;
    if (!doubtedAt(value, word) && places.every((place) => doubtedAt(quote, place))) return true;
    if (field === "name") return places.every(({ start }) => /\ballerg\w*\s+to\s+$/i.test(quote.slice(0, start)));
    if (field === "medicalHistory" && !new RegExp(`\\bfamily\\b|\\b${RELATIVES}\\b`, "i").test(value))
      return places.every(({ start, end }) => OF_FAMILY.test(clauseAround(quote, start, end).before));
    if (!REACTION.has(field)) return false;
    const year = Number(quote.match(/\bin\s+((?:19|20)\d\d)\b/i)?.[1] ?? Infinity);
    return LONG_AGO.test(quote) || year < new Date().getFullYear() - 1;
  });
}

// ---------------------------------------------------------------------------
// Dates and numbers that belong to something else

const OTHER_DATE =
  /\b(?:dated?|dt|review\w*|follow[\s-]?up|f\/u|next|visit\w*|discharg\w*|admit\w*|admission|doa|dod|mfg|mfd|exp|expiry|dob|birth|born|valid\w*|printed|collected|received|registered|bill\w*|appointment)\b/i;
const OWN_DATE: Record<string, RegExp> = {
  startDate: /\b(?:start\w*|since|from|beg[au]n|commenc\w*|given|gave|took|taken|taking|first|x)\b/i,
  reactionStartDate:
    /\b(?:start\w*|since|from|onset|beg[au]n|develop\w*|appear\w*|notic\w*|came|occur\w*|after|complain\w*|c\/o)\b/i,
  stopDate: /\b(?:stop\w*|till|until|to|up\s?to|discontinu\w*|withdr\w*|withheld|complet\w*|finish\w*|last)\b/i,
  reactionStopDate:
    /\b(?:resolv\w*|recover\w*|subsid\w*|disappear\w*|settl\w*|clear\w*|gone|stop\w*|till|until|to|up\s?to|normal|better|cured|healed)\b/i,
  deathDate: /\b(?:died|death|expired|passed\s+away|demise|dod)\b/i,
  dateOfBirth: /\b(?:dob|d\.o\.b|birth|born)\b/i,
};
/** "Review on 14/11/2026" as the date a medicine was stopped, or "Date: 12/11/2026" as the date it was started. */
export const dateOfSomethingElse = (field: string, quote: string) =>
  Boolean(OWN_DATE[field]) && OTHER_DATE.test(quote) && !OWN_DATE[field].test(quote);
/** "Rash not resolved on 14/11/2026" gives no date it resolved; "not resolved until 14/11/2026" may well. */
export const endSaid = (field: string, quote: string): Said =>
  field === "reactionStopDate" || field === "stopDate" ? optionAt(quote, OWN_DATE[field]) : "YES";

const OTHER_NUMBER = {
  before:
    /\b(?:bed|ward|room|op|opd|ip|ipd|reg|sr|bp|pulse|pr|hr|rr|temp|spo2|sugar|rbs|fbs|hb|pin|rs|no)\b[\s.:#=-]*(?:no\b[\s.:#=-]*)?$/i,
  after: /^\s*(?:\/\s*min|bpm|beats|mm\s*hg|mg|mcg|ml|cms?\b|°|%|hours?\b|hrs?\b|\/\s*\d{2,3}\b)/i,
};
const FOR_AGE = {
  before: /\b(?:wt|weight|ht|height)\b[\s.:=-]*$/i,
  after:
    /^\s*(?:kgs?\b|(?:days?|weeks?|months?)\s+(?:h\/o|ago|back|duration|history|fever|cough|cold|pain|rash|vomiting))/i,
};
const FOR_WEIGHT = {
  before: /\b(?:ht|height|age|aged)\b[\s.:=-]*$/i,
  after: /^\s*(?:y\b|yrs?\b|years?\b|yo\b|months?\b|days?\b|\/\s*[mf]\b)/i,
};
/** Whether an age or a weight is, wherever it stands in the quote, the number of something else: "Bed 34", "Ht 160 cm". */
export function numberOfSomethingElse(field: string, value: string, quote: string): boolean {
  const own = field === "ageValue" ? FOR_AGE : field === "weightKg" ? FOR_WEIGHT : null;
  if (!own) return false;
  const places = placedWords(quote).filter(({ word }) => /^\d/.test(word) && Number(word) === Number(value));
  return (
    places.length > 0 &&
    places.every(({ start, end }) => {
      const [before, after] = [quote.slice(0, start), quote.slice(end)];
      return [OTHER_NUMBER, own].some((other) => other.before.test(before) || other.after.test(after));
    })
  );
}

const OWN_NUMBER: Record<string, RegExp> = {
  ageValue: /\bage\b|(?<![a-z])(?:y|yo|yrs?|years?|months?|weeks?)(?![a-z])|\/\s*[mf]\b/i,
  weightKg: /(?<![a-z])(?:kgs?|wt|weight)(?![a-z])/i,
};
/**
 * Of several lines that hold a value, the one that speaks of this field: "rash since 12/11" and not "Date: 12/11",
 * "Wt 51 kg" and not "Age/Sex: 51/F".
 */
export function lineFor(field: string, value: string, lines: string[]): string | undefined {
  const own = OWN_DATE[field] ?? OWN_NUMBER[field];
  const others = lines.filter((l) => !dateOfSomethingElse(field, l) && !numberOfSomethingElse(field, value, l));
  return (own && others.find((l) => own.test(l))) ?? others[0] ?? lines[0];
}
