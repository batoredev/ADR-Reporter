/**
 * "Did the patient die?" and "Which is right: serious or not?" decide whether a report may be approved. A typed answer
 * settles them only when all of it is a clear statement about this patient: "Maybe he died", "Her father died", "The
 * medicine expired" and "OK" do not. What is not understood here costs one press of a button; what is misunderstood
 * could approve a wrong report.
 */

import { otherWordsForDeath } from "./other-words-for-death";

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
const DATE = [
  String.raw`\d{1,2}(?:st|nd|rd|th)?(?:\s+of)?[\s/.-]+(?:\d{1,2}|${MONTH})(?:[\s/.-]+\d{2,4})?`,
  String.raw`${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?(?:\s+\d{4})?`,
  String.raw`${MONTH}\s+\d{4}`,
  String.raw`yesterday|today|tonight|(?:the\s+)?(?:same|next)\s+day`,
  String.raw`(?:last|this)\s+(?:night|morning|afternoon|evening|week|month|(?:sun|mon|tues|wednes|thurs|fri|satur)day)`,
  String.raw`(?:\d{1,3}|an?|one|two|three|four|five|six|seven|few|a\s+few)\s+(?:hours?|hrs?|days?|weeks?|months?)\s+(?:ago|back|later|after)`,
].join("|");
const PLACE = String.raw`(?:in|at)\s+(?:the\s+|our\s+)?(?:hospital|icu|ward|home|casualty|emergency)`;
const TIME = String.raw`at\s+\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|hrs|hours|h)?`;
/** What follows a statement without changing it: when, where, and of what. */
const WHEN = String.raw`(?:\s+(?:(?:on|by|around)\s+)?(?:${DATE})|\s+${TIME}|\s+${PLACE})`;
const CAUSE = String.raw`(?:\s+(?:due\s+to|because\s+of|of|from)(?:\s+(?!(?:not|no|un\w+|maybe|or|if|but|the)\b)[a-z-]+){1,4})`;
/** What somebody can die of. "Diagnosis" and "dialysis" only end like an illness. */
const ILLNESS = String.raw`(?:illness|diseases?|disorder|infections?|infarct\w*|anaphyl\w*|shock|sepsis|septic\w*|arrest|failure|attack|stroke|cva|mi|covid(?:-?19)?|aids|cancer|malignan\w*|tumou?rs?|\w*pneumonia|malaria|dengue|typhoid|fever|asthma|copd|bleed(?:ing)?|ha?emorrhage|embolism|thrombosis|injur(?:y|ies)|trauma|accident|burns|poisoning|overdose|toxicity|reactions?|rash(?:es)?|allergy|syndrome|dress|sjs|necrolysis|seizures?|epilepsy|arrhythmia|fibrillation|tachycardia|bradycardia|hypotension|hypoxia|o?edema|dehydration|diarrh?o?ea|jaundice|dysfunction|complications?|suicide|drowning|bite|asphyxia|asystole|distress|old\s+age|encephalopathy|cardiomyopathy|(?!diagnosis|prognosis|dialysis|analysis|diploma)\w{3,}(?:itis|a?emia|osis|oma|plegia|lysis))`;
/** "From our care", "from follow-up": the patient left, and did not die. Only of an illness does one pass away. */
const LEFT_US = new RegExp(
  [
    String.raw`\b(?:died|expired|passed\s+away)\s+from\s+(?:(?:our|this|the|his|her|their|my|your|us|here|there)\b|(?:(?!(?:in|at|on|after|during)\b)\w+\s+){0,4}(?:care|services?|hospital|ward|unit|icu|department|clinic|cent(?:re|er)|facility|programmes?|programs?|team|home|house|side)\b)`,
    String.raw`\b(?:expired|passed\s+away)\s+from\s+(?!(?:[\w-]+\s+){0,3}${ILLNESS}\b)`,
    String.raw`\bpassed\s+away\b.*(?:\b(?:transfer\w*|refer\w*|shift\w*|discharge\w*|relocat\w*)\b|(?<!\b(?:due|way|prior|owing|according)\s)\bto\s+(?:an?|the|his|her|their|another|other|some)\b)`,
  ].join("|"),
);
const PATIENT = String.raw`(?:(?:(?:the|this|our)\s+)?(?:patient|pt|child|boy|girl|man|woman|lady)|he|she)`;

const whole = (pattern: string) => new RegExp(`^(?:${pattern})$`);
const YES = whole("y|yes|yeah|yep|yup|haan");
const NO = whole(String.raw`n|no|nope|nah|nahi|not\s+at\s+all`);
const DEAD = whole(
  [
    String.raw`(?:${PATIENT}\s+)?(?:(?:is|has|had)\s+)?(?:died|expired|passed\s+away)${WHEN}*${CAUSE}?${WHEN}*`,
    String.raw`${PATIENT}\s+(?:is|was)\s+no\s+more`,
    String.raw`(?:${PATIENT}\s+is\s+)?(?:dead|deceased|not\s+alive|no\s+longer\s+alive)(?:\s+now)?`,
    String.raw`(?:${PATIENT}\s+)?(?:was\s+)?(?:declared|brought|confirmed)\s+dead${WHEN}*`,
    String.raw`(?:${PATIENT}\s+)?(?:did\s+not|could\s+not)\s+survive`,
    String.raw`(?:the\s+)?death\s+(?:(?:is|was)\s+)?confirmed`,
    String.raw`(?:(?:the\s+)?outcome\s+(?:is|was)\s+)?fatal`,
  ].join("|"),
);
const HOW = String.raw`(?:(?:still|now|also|much|very\s+much|doing|getting|slowly|fully|completely|quite)\s+)*`;
const NOW = String.raw`(?:\s+(?:now|today|at\s+present|currently|again|${PLACE}))*`;
const SURVIVED = String.raw`(?:survived|(?:(?:fully|completely)\s+)?recovered(?:\s+(?:fully|completely|well))?)`;
const ALIVE = whole(
  [
    // Not "did not die of sepsis" or "did not die on the 14th": then the patient may have died another way.
    String.raw`(?:${PATIENT}\s+)?(?:did\s+not|has\s+not|never)\s+(?:die|died|expire|expired|pass\s+away|passed\s+away)(?:\s+yet)?`,
    String.raw`(?:${PATIENT}\s+is\s+)?not\s+(?:dead|deceased)`,
    String.raw`(?:${PATIENT}\s+is\s+)?${HOW}(?:alive|living|recovering|improving|stable)${NOW}`,
    String.raw`${PATIENT}\s+is\s+${HOW}(?:fine|ok|okay|well|better|healthy|recovered|cured)${NOW}`,
    String.raw`(?:fine|ok|okay|well|better)\s+now`,
    String.raw`(?:${PATIENT}\s+)?(?:has\s+)?${SURVIVED}`,
  ].join("|"),
);
/** Alive then: "discharged alive yesterday" does not say that the patient still is. It only goes with a "no". */
const ALIVE_THEN = whole(
  [
    String.raw`(?:${PATIENT}\s+)?(?:has\s+)?${SURVIVED}${WHEN}+`,
    String.raw`(?:${PATIENT}\s+(?:was|is|got)\s+)?discharged\s+alive${WHEN}*`,
  ].join("|"),
);
/** Only after "alive" or the like: "alive and well". */
const DOING_WELL = whole(
  String.raw`${HOW}(?:well|fine|ok|okay|better|healthy|recovering|improving|recovered|stable|at\s+home)${NOW}`,
);
/** "The summary is wrong, she is alive." */
const PAPER_WRONG = whole(
  String.raw`(?:the|that|this)\s+(?:discharge\s+)?(?:summary|document|paper|report|photo|letter)\s+(?:is|was)\s+(?:wrong|incorrect|a\s+mistake)`,
);

const THING = String.raw`(?:it|this|that|(?:the\s+)?(?:reaction|event|case|condition))`;
const VERY = String.raw`(?:(?:very|quite|really|definitely|clearly|only|just|a)\s+)*`;
const SERIOUS = whole(
  [
    String.raw`(?:(?:${THING}|${PATIENT})\s+(?:is|was|became)\s+)?${VERY}(?:serious|life[\s-]+threatening)(?:\s+(?:reaction|event|one))?`,
    String.raw`(?:${PATIENT}\s+)?(?:(?:was|is|got|had\s+to\s+be)\s+)?(?:admitted|hospitali[sz]ed)(?:\s+(?:to|in|at)\s+(?:the\s+)?(?:hospital|icu|ward))?(?:\s+for\s+\d{1,3}\s+days?)?${WHEN}*`,
    String.raw`(?:${PATIENT}\s+)?(?:needed|required)\s+(?:hospitali[sz]ation|(?:hospital\s+|icu\s+)?admission)`,
    String.raw`(?:${PATIENT}\s+(?:was|is)\s+)?in\s+(?:the\s+)?icu`,
  ].join("|"),
);
const NOT_SERIOUS = whole(
  [
    String.raw`(?:(?:${THING}|${PATIENT})\s+(?:is|was)\s+)?(?:not|never)\s+(?:(?:very|that|so|really|at\s+all|an?)\s+)*serious(?:\s+at\s+all)?(?:\s+(?:reaction|event|one))?`,
    String.raw`(?:${THING}\s+(?:is|was)\s+)?${VERY}(?:non[\s-]?serious|mild|minor)(?:\s+(?:reaction|event|one))?`,
  ].join("|"),
);

/** The parts of an answer, in plain small letters: "No, he's alive and well." is "no", "he is alive" and "well". */
const partsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/\b(did|has|is|was|could)\s?n'?t\b/g, "$1 not")
    .replace(/\b(he|she|it|that|patient)'s\b/g, "$1 is")
    .replace(/,\s*(\d{4})\b/g, " $1")
    .replace(/\b(?:unfortunately|sadly|actually|already|please|thanks|thank\s+you)\b/g, " ")
    .replace(/(^|[\s,])(?:sir|madam|ma'am|doctor)(?=\s*(?:[,.!]|$))/g, "$1")
    .split(/[,;:!.](?=\s|$)|\n+|\s+(?:and|&|-+)\s+/)
    .map((part) => part.trim().replace(/\s+/g, " "))
    .filter(Boolean);

/** The one thing that all parts say; null when a part says something else, the opposite, or nothing known. */
function agreed(parts: (string | null | undefined)[]): string | null {
  const said = new Set(parts.filter((part) => part !== undefined));
  return said.size === 1 ? [...said][0]! : null;
}

function died(text: string): string | null {
  const statements = partsOf(text)
    .map((part, i) => {
      if (YES.test(part)) return "YES";
      if (NO.test(part)) return "NO";
      // "Yes he died" without a comma.
      const [lead, ...words] = part.split(" ");
      const rest = words.join(" ");
      const statement = (said: string) =>
        HEDGE.test(said) || LEFT_US.test(said)
          ? null
          : DEAD.test(said)
            ? "YES"
            : ALIVE.test(said)
              ? "NO"
              : ALIVE_THEN.test(said) || (i > 0 && DOING_WELL.test(said))
                ? "THEN"
                : null;
      if (YES.test(lead)) return statement(rest) === "YES" ? "YES" : null;
      const all = statement(part);
      if (all) return all;
      if (NO.test(lead)) return ["NO", "THEN"].includes(statement(rest) ?? "") ? "NO" : null;
      return PAPER_WRONG.test(part) ? undefined : null;
    })
    .flatMap((said, _, all) => (said === "THEN" && all.includes("NO") ? [] : [said]));
  const said = agreed(statements);
  return said === "THEN" ? null : said;
}

function serious(text: string): string | null {
  const parts = partsOf(text);
  const [lead, ...words] = (parts[0] ?? "").split(" ");
  const answered = YES.test(lead) ? "YES" : NO.test(lead) ? "NO" : null;
  const rest = answered ? [words.join(" "), ...parts.slice(1)].filter(Boolean) : parts;
  const said = agreed(
    rest.map((part) =>
      NOT_SERIOUS.test(part)
        ? "NOT_SERIOUS"
        : SERIOUS.test(part)
          ? "SERIOUS"
          : PAPER_WRONG.test(part)
            ? undefined
            : null,
    ),
  );
  // "Yes" and "no" alone do not tell which of the two is right, and "no, serious" may mean either.
  return answered === "NO" && said === "SERIOUS" ? null : said;
}

/**
 * Which statement the answer to "Did the patient die?" or "Which is right: serious or not?" says is right: one of the
 * question's options, or null when it does not say so beyond doubt.
 */
export function rightStatement(field: string, content: string): string | null {
  const text = content.trim();
  if (text.includes("?")) return null;
  if (field === "died") {
    const words = plain(text);
    return FORM_MARK.test(words) || MADE_UP.test(words) || neverFilled(words) ? null : died(text);
  }
  if (field !== "seriousCheck") return null;
  return text === "NOT_SERIOUS" ? text : serious(text);
}

/** All of the answer: "No information, but the patient expired on 22/10" says more. */
const ONE_CLAUSE = /^(?:(?!\bbut\b)[^,.;!?])*[.!]*$/i;
const NOBODY_KNOWS =
  /^(?:(?:(?:i|we)\s+)?(?:(?:do|did|can|could)\s*(?:not|n'?t)|cannot)\s+(?:know|tell|say|confirm|find\s+out)|(?:nobody|no\s?one)\s+(?:knows|can\s+(?:tell|say))|no\s+(?:idea|clue|information|info|confirmation|update|news|records?|details?)|(?:(?:i|we)\s+(?:am|are)\s+)?(?:not\s+(?:sure|known|confirmed|certain|clear)|unsure|uncertain|unknown))\b/i;
/** The answer says that this cannot be told: "I do not know if he died". Not asked again at once; it stays open. */
export const cannotTell = (content: string) =>
  ONE_CLAUSE.test(content.trim()) && NOBODY_KNOWS.test(content.trim().replace(/[‘’`´]/g, "'"));

// ---------------------------------------------------------------------------
// A death in a longer text: an answer to another question, a description, the words of a document. It is beyond doubt
// only when one whole clause says so in a form listed here, and nothing around it takes that back. Whatever else
// names a death is in doubt, and is asked about: one press of a button, and no report can get a death nobody told.

const DEATH_WORD =
  /\b(?:died|dies|dead|deaths?|deceased|expired|pass(?:ed|es)\s+away|demised?|succumbed|fatal(?:ity)?|(?:is|was)\s+no\s+more(?=\s*(?:$|[.,;!?]|now\b))|not\s+(?:be\s+)?(?:survive|saved|revived|resuscitated))\b/g;
/** Other ways to tell of it. They only raise the question. ("DOA" is the date of admission on many papers here.) */
const IN_OTHER_WORDS =
  /\b(?:(?:did|could)\s+not\s+make\s+it|(?:we|have|had)\s+lost\s+(?:the|this|our)\s+(?:patient|pt|child|baby)|lost\s+(?:his|her|their|the)\s+life|breathed\s+(?:his|her)\s+last|heavenly\s+abode|rest\s+in\s+peace|(?:resuscitation|cpr)\s+(?:has\s+|was\s+)?(?:failed|unsuccessful|not\s+successful)|(?:patient|pt)\s+exp(?=\s*(?:$|[.,;]))|(?:no\s+longer|not)\s+(?:alive|with\s+us)|(?:not|unable\s+to|failed\s+to)\s+(?:save|revive|resuscitate)\s+(?:him|her|(?:(?:the|this|our)\s+)?(?:patient|pt|child|baby|life)|(?:his|her)\s+life)|(?<!\b(?:been|was|were|is|be)\s+)passed\s+on(?!\s+(?:the|an?|this|that|it|its|his|her|their|my|our|to|all|some|information|info|messages?|details?|reports?|news)\b)|(?:patient|pt|child|baby|man|woman|he|she)\s+(?:(?:has|had|was|since|also|then|later|suddenly|sadly|peacefully)\s+){0,3}passed(?=\s*(?:$|[.,;!]|(?:on|at)\s+\d|in\s+(?:the\s+)?(?:hospital|icu|ward|sleep|night|morning)|(?:yesterday|today|last|this|peacefully|early|during|due|after|within)\b))|(?:is|was)\s+no\s+more\s+(?:not\s+)?(?:due|because|after|since|following|despite|yesterday|today|and|(?:on|at)\s+\d{1,2})|rip|mortality|mortuary|morgue|post[\s-]?mortem|autopsy|funeral|cremat\w+|expried|expird|exipred|exprired|expierd|expred)\b/;
/** "Did not die of the rash": then of something else, perhaps. */
const DID_NOT_DIE = /\b(?:did|do|does|has|have|had)\s+not\s+(?:die[ds]?|expired?|pass(?:ed)?\s+away)\b/;
/** "Died down", "dead skin", "risk of death", "a potentially fatal reaction": no death is told. */
const NO_DEATH = [
  /\bdied (?:down|out)\b(?=\s*(?:$|[.,;!]|(?:and|after|by|now|on|within|in (?:\d{1,2}|two|three|four|five|a few) (?:hours?|days?|weeks?))\b))/,
  /\bdead (?:skin|tissue|cells?|tooth|teeth|nerve|space|tired)\b/,
  /\bdead feeling\b/,
  /\b(?:feeling|sense|fear|sensation) of (?:impending|imminent) death\b/,
  /\b(?:dead|deceased) donors?\b/,
  /\bfatal if swallowed\b/,
  /\b(?:risk|fear|afraid|scared|danger|threat|chances?|possibility) of (?:(?:a|the|his|her|sudden|early|cardiac|maternal|fetal) )?(?:deaths?|demise|fatal(?:ity)?)\b/,
  /\b(?:near|nearly|almost|half)[ -](?:died|dead|death|expired|fatal)\b/,
  /(?<!\b(?:outcome|result|status)\b.*)\b(?:(?:potentially|sometimes|(?:can|could|may|might) be) (?:a )?fatal|possibly fatal (?:reaction|event|side effect))\b/,
];
/** "Not dead", "non-fatal", "no death": and nothing after it but this. "No death certificate", "no died" ask. */
const DENIED = /\b(?:not|never|nobody|no\s?one|none)\s+(?:(?:a|yet|been|have|be)\s+)*$/;
const NONE_OF_IT = /\b(?:no|without(?:\s+any)?)\s+(?:(?:such|other|sudden|reported)\s+)?$/;
const AND_NO_MORE =
  /^\s*(?:$|[.)]|(?:yet|so\s+far|till|until|now|today|or|and|reactions?|events?|outcomes?|cases?|(?:(?:has|have|was|were)\s+)?(?:been\s+)?(?:reported|recorded|seen|noted|observed|occurred|happened))\b)/;
const SAYS_NO = /^\s*[:=-]\s*(?:no|nil|none|0|zero|not\s+applicable|n\/?a)\s*[.)]?\s*$/;
/** Not "did not die of the rash, but of sepsis". */
const NOT_DIED = new RegExp(
  String.raw`${DID_NOT_DIE.source}(?=\s*(?:$|[.,;!)]|(?:yet|so\s+far|but|and|or|he|she|the|is|(?:till|until)\s+now)\b))`,
);

const PATIENT_NOUN = String.raw`(?:patient|pt|child|baby|infant|newborn|neonate|boy|girl|man|woman|lady|male|female)`;
const AGED = String.raw`(?:(?:\d{1,3}(?!\d)|years?|yrs?|y/?o|months?|days?|old|elderly|young|known|diabetic|hypertensive|pregnant|adult|male|female)[\s/-]*)`;
/** "The patient", "a 60 year old man with diabetes". Not "a patient", "one patient", "the other patient". */
const NAMED = String.raw`(?:(?:(?:the|this|our)\s+)?${AGED}{0,8}${PATIENT_NOUN}|an?\s+${AGED}{1,8}${PATIENT_NOUN})(?:\s+(?:with|having|aged|known)\s+(?:(?!\b(?:who|whose|that|which|when|because|after)\b)[^'?]){1,80}?)?`;
const COUNT = String.raw`(?:\d{1,3}|an?|a\s+few|few|one|two|three|four|five|six|seven|ten)`;
/** What may stand before the statement: "sadly", "on 22/10", "two days later", "within an hour", "remarks:". */
const LEAD = String.raw`(?:(?:yes|and|but|so|then|later|finally|eventually|unfortunately|sadly|also|suddenly|subsequently|(?:on|at|by|around)\s+(?:${DATE})|${DATE}|${TIME}|(?:after|within)\s+(?:about\s+)?${COUNT}\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?)|despite\s+(?:\w+\s+){0,3}\w+|(?:remarks?|notes?|history|narrative|description|course(?:\s+in\s+hospital)?|comments?|(?:the\s+)?(?:ward|hospital|icu|doctor|nurse)\s+(?:called|phoned|confirmed))\s*:)\s+){0,3}`;
const ALSO = String.raw`(?:(?:has|had|was|is|also|then|later|suddenly|finally|eventually|already|unfortunately|sadly|subsequently|soon)\s+){0,4}`;
/** What may follow: nothing, or when, where, how and of what. Not "expired tablets", "died for two minutes". */
const THEN = String.raw`(?:\s*$|\s*[:-]?\s*(?:(?:${DATE})|\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|hrs|hours|h))\b|\s+(?:now|on|in\s+(?:[\w-]+\s+){0,3}?(?:hospital|[np]?icu|ccu|ward|casualty|emergency|ambulance|clinic|home|house|room|unit|theatre|ot|sleep|night|morning|afternoon|evening|hours?|days?|minutes?|\d{4}|${MONTH})|at|of|from|due|after|before|during|because|with|while|when|following|by|despite|within|over|around|about|early|late|later|suddenly|peacefully|shortly|soon|immediately|today|yesterday|tonight|last|this|same|next|the\s+(?:next|same|following|very)|${COUNT}\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?)|here|as\s+a\s+result|secondary|${MONTH}|(?:sun|mon|tues|wednes|thurs|fri|satur)day)\b)`;
const ONLY_WHEN = String.raw`(?:${WHEN}|${CAUSE}|\s+now){0,3}\s*$`;
const DIED = String.raw`(?:(?:(?:died|expired|passed\s+away|succumbed(?:\s+to\s+(?:\w+\s+){0,3}?\w+)?|(?:did|could)\s+not\s+(?:survive|be\s+(?:saved|revived|resuscitated))|(?:found|declared|brought|confirmed|pronounced)\s+dead)${THEN})|(?:dead|deceased|no\s+more)${ONLY_WHEN})`;
const NAMED_DIED = new RegExp(String.raw`^${LEAD}${NAMED}\s+${ALSO}${DIED}`);
const PRONOUN_DIED = new RegExp(String.raw`^${LEAD}(?:he|she)\s+${ALSO}${DIED}`);
const JUST_DIED = new RegExp(String.raw`^${LEAD}${ALSO}${DIED}`);
/** What was given before it: "death following an injection". */
const GIVEN = String.raw`(?:dose|doses|injections?|infusion|tablets?|capsules?|syrup|medicines?|medication|drugs?|antibiotics?|vaccin\w*|transfusion|treatment|surgery|operation)`;
const AT_A_TIME = String.raw`(?:about\s+)?(?:arrival|(?:the\s+)?(?:first|second|third|fourth|fifth|\d{1,2}(?:st|nd|rd|th))\s+day|day\s+\d{1,2}|${COUNT}\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?)|${DATE}|\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|hrs|hours|h)?)`;
/** The lines of a record, and "death" as a word: "Outcome: fatal", "Date of death: 22/10/2026", "death due to shock". */
const RECORDED = whole(
  [
    String.raw`(?:final\s+)?(?:outcome|condition|status|result|discharge\s+status)(?:\s+(?:at|on|of)\s+(?:the\s+)?(?:discharge|reaction|event|patient))?\s*(?:[:=-]|is|was)?\s*(?:fatal|death|died|dead|expired|deceased)(?:${WHEN}|${CAUSE}){0,3}`,
    String.raw`(?:serious(?:ness)?(?:\s+(?:criteria|criterion|reason))?|reason(?:\s+for\s+seriousness)?)\s*[:=-]\s*(?:death|fatal)`,
    String.raw`(?:date|day|time|date\s+(?:and|&)\s+time)\s+of\s+(?:the\s+)?death\s*(?:[:=-]|is|was)?\s*(?:on\s+)?(?!00?[/.-])(?:${DATE}|\d{1,2}[:.]\d{2})(?:\s+${TIME})?`,
    String.raw`(?:sudden\s+|the\s+)?death(?:\s+(?:of\s+(?:the\s+)?patient|(?:is\s+|was\s+)?(?:declared|confirmed)|occurred|happened))?(?:\s+(?:due\s+to|because\s+of|from|following|after|within|on|at)\s+${AT_A_TIME}(?:\s+(?:of|after|from)\s+(?:an?\s+|the\s+)?${GIVEN})?(?:${WHEN})*|${WHEN})?`,
    String.raw`death\s*[:=-]\s*yes`,
    String.raw`(?:(?:the\s+|this\s+)?(?:reaction|event|it|which|this|shock|sepsis|anaphylaxis)\s+)?(?:(?:resulted|resulting|ended)\s+in|led\s+to|leading\s+to|causing)\s+(?:the\s+)?(?:(?:patient's|his|her)\s+)?death(?:${WHEN}|${CAUSE}){0,3}`,
    String.raw`(?:(?:the\s+|this\s+)?(?:reaction|event|it|which)\s+(?:was|proved|became)\s+)?fatal(?:\s+(?:outcome|reaction|event|anaphylaxis))?`,
  ].join("|"),
);
/** "Cause of death: septic shock", "death due to anaphylaxis": what stands there has to be a cause, and nothing else. */
const CAUSE_LINE =
  /^(?:cause\s+of\s+(?:the\s+)?death\s*(?:[:=-]|is|was)|(?:sudden\s+|the\s+)?death(?:\s+(?:of\s+(?:the\s+)?patient|occurred|happened))?\s+(?:due\s+to|because\s+of|from|following|after|within|on|at))\s*(.+)$/;
const NO_NAME = whole(
  String.raw`illness|diseases?|disorders?|syndrome|conditions?|complications?|reactions?|infections?`,
);
const NAMED_ILLNESS = whole(ILLNESS);
const WAS_GIVEN = whole(GIVEN);
const AN_ORGAN = whole(
  String.raw`heart|liver|kidney|lungs?|brain|cardi\w+|renal|hepat\w+|pulmonary|respiratory|coronary|cerebr\w+|valv\w+|neuro\w*|drug|allergic|adverse|chest|blood|urinary|viral|bacterial|fungal|stevens?|johnson|epidermal|exfoliative`,
);
const WITH_IT = whole(
  String.raw`an?|the|and|with|of|probabl[ey]|possibl[ey]|suspected|presumed|likely|to|due|secondary|following|after|from|in|by|post|as|related|induced|associated|leading|resulting|acute|chronic|severe|massive|sudden|extensive|fulminant|refractory|prolonged|uncontrolled|advanced|metastatic|end|stage|terminal|bilateral|left|right|multi\w*|organs?|systems?|toxic|septic|intra\w+|sub\w+|myocardial|ventricular|atrial|artery|vascular|gastro\w*|gi|upper|lower|tract|bone|marrow|skin|lymph\w*|anaphyla\w*|hypersensitivity|hypovol\w*|ha?emorrhagic|neurogenic|obstructive|ischa?emic|aspiration|community|hospital|acquired|deep|vein|venous|status|epilepticus|asthmaticus|diabetic|keto\w*|lactic|road|traffic|snake|iv|im|first|second|third|single|\w{3,}(?:cillin|mycin|micin|floxacin|xime|xone|zolid|azole|penem|cycline|pril|sartan|statin|olol|dipine|gliptin|gliflozin|formin|azepam|tidine|prazole|parin|triptan|setron|vir|mab|nib|amol|profen|fenac)`,
);
/** Every word of it is known: "enter disease here", "select illness", "disease" and "shock (Y/N)" are no cause. */
function namesCause(clause: string): boolean {
  const value = CAUSE_LINE.exec(clause)?.[1].replace(new RegExp(`(?:${WHEN})+$`), "");
  const words = value?.split(/[\s,&+-]+/).filter(Boolean) ?? [];
  // "Death following an injection", but not "cause of death: the medicine".
  const after = /\b(?:following|after|within)\b/.test(clause) && !clause.startsWith("cause");
  const named = words.some(
    (word) => (NAMED_ILLNESS.test(word) && !NO_NAME.test(word)) || (after && WAS_GIVEN.test(word)),
  );
  const part = words.some((word) => AN_ORGAN.test(word)) && words.some((word) => NO_NAME.test(word));
  return (
    (named || part || /\bold\s+age\b/.test(value ?? "")) &&
    words.every((word) =>
      [NAMED_ILLNESS, WAS_GIVEN, NO_NAME, AN_ORGAN, WITH_IT, /^(?:old|age)$/].some((known) => known.test(word)),
    )
  );
}
/** The day has to be one that exists and has been: not 99/99/9999, 31/02/2025, 30 Feb or a day of next year. */
const NUMBERED_DAY = /(?<![\d/.-])(\d{1,4})\s?([/.-])\s?(\d{1,2})\s?\2\s?(\d{4}|\d{2})(?![\d/-])/g;
const SHORT_DAY = /(?:\b(?:on|by|around|death|date)|[:=])\s*(\d{1,2})\s?[/-]\s?(\d{1,2})(?!\s?[\d/.-])/g;
const NAMED_DAYS = [
  new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?[\s/.-]+(${MONTH})\b(?:[\s/.,-]+(\d{4})\b)?`, "g"),
  new RegExp(String.raw`\b(${MONTH})\s+(\d{1,2})(?:st|nd|rd|th)?\b(?![:.]\d)(?:[\s,]+(\d{4})\b)?`, "g"),
];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const AT_NO_TIME = /(?:\b(?:at|on|death|to)|[:=-])\s*(?:(?:2[5-9]|[3-9]\d)[:.]\d{2}|\d{1,2}[:.][6-9]\d)\b/;
/** "Died on give date": after "on" stands a day, or what happened that day. */
const ON_NO_DAY = new RegExp(
  String.raw`\b(?:died|expired|passed\s+away|death|dead)\s+on\s+(?!(?:${DATE})|\d|the\b|an?\b|his\b|her\b|arriv|admi|reach|table|ventilat|oxygen|dialysis|way\b|same\b|next\b|day\b|(?:\w+\s+)?(?:sun|mon|tues|wednes|thurs|fri|satur)day)`,
);
/** "Died of N/A", "died due to disease", "died of abc": nobody has said of what, and perhaps not that. */
const OF_NOTHING =
  /\b(?:of|from|due\s+to|because\s+of)\s+(?:(?![a-z\s])|(?:the\s+|an?\s+)?(?:illness|diseases?|disorders?|syndrome|conditions?|cause|reason|n\s?\/?\s?a|nil|none|abc\w*|test\w*|refer\w*)\s*(?:$|[.,;]))/;
const exists = (day: number, month: number, year?: number) => {
  // Without a year the 29th of February may be right.
  const date = new Date(Date.UTC(year ?? 2024, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false;
  return year === undefined || (year >= 2000 && date.getTime() <= Date.now() + 24 * 60 * 60 * 1000);
};
const wholeYear = (year: string) => Number(year) + (year.length === 2 ? 2000 : 0);
function noSuchDay(text: string): boolean {
  if (AT_NO_TIME.test(text) || /\d+(?:[/.-]\d+){3}/.test(text)) return true;
  for (const [, a, , b, c] of text.matchAll(NUMBERED_DAY)) {
    const [first, second, year] =
      a.length > 2 ? [Number(c), Number(b), Number(a)] : [Number(a), Number(b), wholeYear(c)];
    if (!exists(first, second, year) && !exists(second, first, year)) return true;
  }
  for (const [, a, b] of text.matchAll(SHORT_DAY))
    if (!exists(Number(a), Number(b)) && !exists(Number(b), Number(a))) return true;
  return NAMED_DAYS.some((pattern, order) =>
    [...text.matchAll(pattern)].some(([, a, b, year]) => {
      const [day, month] = order ? [b, a] : [a, b];
      return !exists(Number(day), MONTHS.indexOf(month.slice(0, 3)) + 1, year ? Number(year) : undefined);
    }),
  );
}
/**
 * The marks of a form, where "fatal" or "death" may only be printed: a box to tick, "(Y/N)", "select", "if any". One of
 * them anywhere, and nothing in the text is certain.
 */
const FORM_MARK = new RegExp(
  [
    String.raw`[[\]\u25a0-\u25ff\u2610-\u2612\u2705\u2713-\u2718\u274c\u274e\u2b1c\u2b1b\uf0a8\uf06f]|\(\s*[xo]?\s*\)|\([^)]*[a-z]\s*/\s*[a-z][^)]*\)`,
    String.raw`[|*]|[a-z\d)]\s+/\s+[a-z]|\bor\s+(?:not|others?)\b|/\s*others?\b|\by\s*(?:/|or)\s*n\b|\byes\s*(?:/|or|\||,)?\s*no\b|\btrue\s*(?:/|or)\s*false\b`,
    String.raw`\b(?:tick|circle|encircle|strike|select|specify|choose|pick|enter|insert|indicate|describe|provide|fill|write|mention|click|tap)\b|\b(?:give|name|add|list|put|state|attach|see|refer(?:\s+to)?|confirm|ask|record|your|which|any|one|other)\s+(?:the\s+)?(?:diseases?|illness|cause|date|day|time|reason|diagnosis|name|reaction|infection|condition|disorder|details?|\w+\s+(?:or|and/or)\s+other|\w+/\w+)\b|\b(?:here|below|above)\s*(?:$|[.)\]])|\bdelete\s+as\b|\bwhichever\b|\bapplicable\b|\boptional\b|\bif\s+(?:any|so|yes|known|fatal|died|dead)\b|\bdrop-?\s?down\b|\bcheck\s?box\b|\btype\s+(?!(?:[1-4]|i{1,3}|iv|one|two|a|b)\b)`,
  ].join("|"),
);
/** A line that nobody has filled in: "died on ____", "cause of death: pending", "expired on dd/mm/yyyy", "died of". */
const UNFILLED = new RegExp(
  [
    String.raw`_{2,}|\.{3,}|…|[-–—*#]{2,}|[<>{}]|(?:^|\s)[_*#?.]+(?=\s|$)`,
    String.raw`\b(?:blank|unfilled|pending|awaited|to\s+be\s+\w+|tb[acd]|x{2,}|d{1,2}[\s/.-]+m{1,3}|0{1,2}[/.-]0{1,2}|fill(?:ed)?\s+(?:in|up|this|it|here|later)|left\s+empty|(?:enter|write|type|specify|mention)\s+(?:here|it|the|a|date|day|time|cause|name))\b`,
    String.raw`\b(?:on|at|of|from|due|to|because|by|in|during|with|around|about|the)\s*(?:(?:the\s+)?(?:date|day|time|cause|reason|place|name)\s*)?[:=-]?\s*$`,
  ].join("|"),
);
const neverFilled = (text: string) =>
  UNFILLED.test(text) || ON_NO_DAY.test(text) || OF_NOTHING.test(text) || noSuchDay(text);
/** The words are about themselves, or made up: "just an example", "test entry", "the text below", "how to write it". */
const MADE_UP = new RegExp(
  [
    String.raw`\b(?:examples?|e\.g|for\s+instance|hypothe\w+|imagin\w+|pretend\w*|let\s+(?:us|me)\s+(?:say|assume|suppose)|let's\s+(?:say|assume|suppose)|scenarios?|templates?|placeholders?|dummy|mock|demo|fiction\w*|fictitious|fake|jok(?:e|es|ing)|kidding|rehears\w*|quiz|role[\s-]?play|stor(?:y|ies)|novel|movie|textbook|newspaper|article|internet|google|website|youtube|whatsapp|chatgpt|lesson|lecture|made[\s-]up|not\s+(?:a\s+)?real|random|nonsense|gibberish|lorem|copy|copied|pasted?|quot(?:e|ed|ing|ation)|true\s+or\s+false|yes\s+or\s+no)\b`,
    String.raw`^\s*test(?:ing)?\s*(?:[.:,!-]|$)|\btest(?:ing)?\s+(?:entry|message|case|data|text|report|only|purposes?|run|reply|answer|sentence|record)\b|\b(?:just|only|am|is|a)\s+(?:a\s+)?test(?:ing)?\s*(?:[.,;!]|$)`,
    String.raw`(?<!\b(?:blood|urine|stool|serum|plasma|csf|sputum|tissue|swab|nasal|throat|drug|free|physician'?s?)\s)\b(?:samples?|specimens?)\b|\b(?:is|just|only)\s+(?:a\s+)?(?:practice|training)\b|\b(?:statements?|sentences?|wordings?|phrases?|paragraphs?|formats?|captions?|headings?|fields?|columns?|drafts?|illustrat\w*|tutorials?)\b|\bhere(?:\s+is|'s|\s+are)\b|\bfor\s+(?:practice|training|teaching|discussion|demonstration)\b`,
    String.raw`\b(?:the|these|this|that|those|following|above|below|next|previous|first|last|second)\s+(?:text|lines?|sentences?|words?|statements?|messages?|answers?|repl(?:y|ies)|paragraphs?|phrases?)\b|\bthe\s+following\s+(?:is|are)\b`,
    String.raw`\b(?:how|what|where)\s+(?:to|do|does|should|would|happens?)\b|\bwant\s+to\s+(?:know|see|check|test|try)\b|\bi\s+(?:am\s+)?(?:read|tried|trying|typing|wonder\w*)\b|\b(?:question|option|answer)\s*(?:[a-e]|\d+)?\s*[:.)-]`,
    String.raw`\bdo\s+not\s+(?:record|write|enter|save|store|add|put|submit|include|report|use|note|believe|trust)\b|\b(?:previous|earlier)\s+(?:case|patient)\b`,
  ].join("|"),
);
const NEWBORN = /\b(?:baby|infant|newborn|neonate)\b/;
const AGED_BABY =
  /\b\d{1,3}\s*(?:hours?|days?|weeks?|months?|years?|yrs?)[\s/-]{1,3}(?:old\s+)?(?:(?:male|female|pre-?term|term)\s+)?(?:baby|infant|newborn|neonate)\b/;
/** One of a list, "rash, shock, death", may be what can happen and not what did. */
const ONE_WORD = /^(?:sudden\s+|the\s+)?(?:death|fatal)$/;

const HEDGE =
  /\?|\b(?:maybe|perhaps|possib\w*|probab\w*|presum\w*|likely|unlikely|might|may\s+(?:have|be|not|die|died|expire|expired|pass)|could\s+have|would|if|whether|unless|think|thinks|thought|believe[sd]?|guess|suppose[d]?|assum\w*|suspect\w*|hear|heard|hearsay|rumou?r\w*|apparently|reportedly|allegedly|supposedly|seems?|seemed|appears?|appeared|unsure|uncertain|unclear|unknown|unconfirmed|unverified|doubt\w*|please|kindly|check|verify|as\s+per|according\s+to|on\s+paper|by\s+mistake|in\s+(?:\w+\s+){0,3}(?:report|form|summary|paper|document|records?|file|system)|not\s+(?:sure|known|confirmed|certain|clear|verified|recorded|reported)|(?:do|did|can|could)\s*not\s+(?:know|tell|say|confirm)|cannot|no\s+(?:idea|information|info|confirmation|proof|record|evidence|report|sign|news)|nobody\s+knows)\b/;
/** "Maybe, he died", "he died, not confirmed": the doubt stands beside the statement. */
const DOUBT_BESIDE =
  /\?|\b(?:maybe|perhaps|possibly|probably|unsure|unconfirmed|unverified|(?:not|yet\s+to\s+be)\s+(?:sure|confirmed|certain|verified|known(?!\s+(?!(?:if|whether|yet|to\s+us)\b)\w))|(?:i|we)\s+(?:think|believe|guess|heard|suppose)|(?:do|did|can)\s*not\s+(?:know|tell|say|confirm)|cannot\s+(?:tell|say|confirm)|no\s+(?:idea|confirmation|proof))\b/;
/** "Died, cause not known": of what, not whether. */
const ANOTHER_DOUBT = new RegExp(`${DEATH_WORD.source}|\\b(?:cause|reason|diagnosis|date|time|when|why)\\b`);
/** Somebody else tells it, or it is asked for: "the report says", "tell me when", "wish". */
const FRAMED =
  /\b(?:say|says|said|saying|tells?|told|inform(?:s|ed)?|report(?:s|ed|edly)?|mention\w*|writes?|written|wrote|states?|stated|shows?|claims?|claimed|ask|asks|asked|let\s+(?:me|us)|find\s+out|wait\w*|wish|hope\w*|afraid|fear\w*|expect\w*|options?|as\s+per|according|if|whether|unless|in\s+case|once|until|till|side\s+effects?)\b/;
/** Said, and taken back in the same message. */
const TAKEN_BACK =
  /\b(?:sorry|correction|typo|ignore|disregard|cancel|scratch\s+that|i\s+mean|wrong(?!\s+(?:medicine|medication|drug|dose|tablet|injection|route|strength|blood))|incorrect|not\s+(?:true|correct|right)|untrue|false|mistake\w*|(?<!(?:medication|dosing|dose|prescription)\s)error|(?:different|another|other)\s+(?:patient|person|case|report|name|chat|one)|not\s+(?:this|the|our|that|the\s+same)\s+(?:patient|person|case|one))\b/;
/** Words for a life, unless they are denied: "did not improve", "no recovery". */
const ALIVE_AGAIN =
  /(?<!\b(?:not|never|no|without)\s+(?:be\s+|been\s+|yet\s+|any\s+|\w+\s+)?)\b(?:alive|living|surviv\w*|recover\w*|reviv\w*|resuscitated|improv\w*|stable|better|came\s+back|come\s+back|rosc|about\s+to\s+die|die|dying)\b/;
/** "Suspected sepsis and expired": the sepsis is suspected, not the death. */
const THE_CAUSE =
  /\b(?:due|because|of|from|secondary|following|caused|cause|with)\b(?!.*\b(?:heard|think|believe|guess|told|say|said)\b).*$/;

const RELATIVE = String.raw`(?:mother|father|mom|mum|dad|parents?|brother|sister|sibling|twin|son|daughter|husband|wife|spouse|aunt|uncle|cousin|nephew|niece|grand\w+|in-?law)`;
const HIS = String.raw`(?:his|her|their|my|the\s+${PATIENT_NOUN}'?s|${PATIENT_NOUN}'?s|whose)`;
/** Clearly another person. "The mother died" alone may be the patient. */
const SOMEONE_ELSE = new RegExp(
  String.raw`\b(?:${HIS}\s+(?:\w+\s+){0,2}${RELATIVE}|neighbou?rs?|friends?|room\s?mates?|colleagues?|dog|cat|(?:an)?other\s+(?:patient|person|man|woman|child|case)s?|(?:many|some|several|few)\s+(?:patients|people|persons)|next\s+bed|family\s+history|deaths?\s+in\s+(?:the\s+|his\s+|her\s+)?family)\b`,
);
const MAYBE_ELSE = new RegExp(String.raw`\b(?:${RELATIVE}|(?:her|his|their)\s+(?:baby|child|infant|newborn))\b`);
const THINGS = String.raw`(?:medicines?|medications?|drugs?|tab(?:let|s)?s?|cap(?:sule|s)?s?|strips?|syrups?|bottles?|vials?|injections?|pack(?:et|age|ing)?s?|box(?:es)?|batch(?:es)?|lots?|stocks?|products?|ointments?|creams?|(?:eye\s+|ear\s+)?drops|inhalers?|licen[cs]es?|prescriptions?|samples?|kits?|insurance|consent)`;
const ANY_THING = new RegExp(String.raw`\b${THINGS}\b`);
const ANY_PATIENT = new RegExp(String.raw`\b(?:${PATIENT_NOUN}|he|she)\b`);
/** What is told of a patient, an illness or a treatment. Only this may stand before the statement in one message. */
const OF_THE_CASE = new RegExp(
  [
    String.raw`\b(?:${PATIENT_NOUN}s?|he|she|his|her|him|sir|madam|doctors?|dr|nurses?|relatives?|family|attend[ae]nts?|wife|husband|mother|father|son|daughter|ward|n?icu|ccu|hospital\w*|casualty|emergency|clinic|home|bed)\b`,
    String.raw`\b(?:${ILLNESS}|${GIVEN}|${THINGS})\b|(?:${DATE})|\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu|units?|tabs?|caps?|x|days?|hours?|hrs?|minutes?|mins?|weeks?|months?|years?|yrs?|am|pm|bpm|mmhg|%)\b`,
    String.raw`\b(?:itch\w*|swell\w*|swollen|hives|urticaria|blister\w*|peel\w*|redness|vomit\w*|nause\w*|pains?|ach(?:e|es|ing)|headache|cough\w*|cold|breath\w*|dyspn\w*|wheez\w*|convuls\w*|fits|collaps\w*|unconscious\w*|faint\w*|drows\w*|dizz\w*|giddi\w*|weakness|sweating|palpitations?|gasp\w*|cyanos\w*|coma\w*|confus\w*|delirium|chest|throat|voice|tongue|face|lips?|eyes?|skin|heart|kidneys?|liver|lungs?|bp|pulse|spo2|ecg|cpr|hb|creatinine|platelets?|allerg\w*|symptoms?|illness|diabet\w*|hypertens\w*|pregnan\w*|critical\w*|serious\w*|severe\w*|condition|deteriorat\w*|worse\w*|outcome|diagnos\w*|cause|complain\w*|sudden\w*|monitor|ambulance|cpr|efforts?|conscious\w*|sle(?:ep|pt)|woke|blood|urine|anuria|oliguria|dialysis)\b`,
    String.raw`\b(?:took|taken|given|gave|got|started|began|stopped|admitted|shifted|referred|treated|develop\w*|became|felt|fell|had|tried|respond\w*|respons\w*|recover\w*|improv\w*|resuscitat\w*|intubat\w*|ventilat\w*|oxygen|adrenaline|epinephrine|steroids?|hydrocortisone|saline|fluids|(?:\w{3,}(?:cillin|mycin|micin|floxacin|xime|xone|zolid|azole|penem|cycline|pril|sartan|statin|olol|dipine|gliptin|gliflozin|formin|azepam|tidine|prazole|parin|triptan|setron|vir|mab|nib|amol|profen|fenac)))\b`,
    String.raw`^(?:yes|no|ok(?:ay)?|good\s+(?:morning|afternoon|evening)|(?:no\s+)?(?:past\s+)?history|unfortunately|sadly|finally|eventually|later|then|also|so|hello|hi|regards|thanks|thank\s+you|(?:medication|dosing|dose)?\s*error|death\s+(?:summary|note)|remarks?|notes?|summary|narrative|course|(?:the\s+)?details)$`,
  ].join("|"),
);
/** The month stamped on a pack: a death has a day. */
const EXPIRY = new RegExp(
  String.raw`\bexpired\s*(?:(?:on|in|since|by|:|-)\s*)?(?:0?[1-9]|1[0-2]|${MONTH})[\s/.-]*(?:\d{4}|1[3-9]|[2-9]\d)(?!\s*(?:am|pm|hrs?|h)\b)\s*(?:$|[^\d\s/.-]|\s(?!\d))`,
);

// Somebody or something else, for certain. What is passed over here is neither recorded nor asked about, so it is held
// to the same rule as a death: only these forms, each from the first word of its clause. "Expired after taking
// tablets", "patient on this medicine expired", "found dead by her husband", "my father died" ask.
/** A word that may be a medicine's name or kind: not a verb, a number, a person or a small word. */
const NAME_WORD = String.raw`(?!(?:after|before|due|to|with|without|on|in|at|by|from|of|for|as|because|since|while|when|during|despite|following|within|and|or|but|post|same|next|last|this|that|these|those|the|his|her|their|my|he|she|it|they|who|whose|which|was|were|is|are|be|been|had|has|have|did|not|no|one|two|three|four|five|six|seven|ten|few|given|gave|took|take|taken|ate|drank|got|put|went|felt|became|then|later|soon|also|wrong|\w+ed|\w+ing|\w*day|${PATIENT_NOUN}s?)\b)[a-z][a-z-]*`;
const HIS_OR_THE = String.raw`(?:the|this|that|these|those|his|her|their|our|both|all|(?:the\s+)?${PATIENT_NOUN}'s)`;
const IS_OR_HAS = String.raw`(?:\s+(?:is|was|were|are|has|had|have|been|already|also|long|since))`;
const HE_TOOK = String.raw`\s+(?:(?:that|which)\s+)?(?:(?:he|she|they|(?:the\s+)?${PATIENT_NOUN})\s+(?:(?:has|had)\s+)?(?:took|taken|used|got|bought|received)|(?:(?:was|were)\s+)?(?:given|used|taken|dispensed|supplied|sold|bought))`;
/** "The medicine", "the strip had already", "paracetamol tablets were", "the tablets he took had". */
const THING_THAT = new RegExp(
  String.raw`^\s*(?:(?:yes|no|because|although|though|that)\s+)?(?:${HIS_OR_THE}\s+(?:(?:other|old|same|first|second|remaining)\s+)?(?:${NAME_WORD}\s+){0,2}${THINGS}(?:${HE_TOOK}${IS_OR_HAS}|${IS_OR_HAS})?${IS_OR_HAS}{0,3}|(?:${NAME_WORD}\s+)?${THINGS}${IS_OR_HAS}{1,3})\s*$`,
);
const AGO = String.raw`(?:long|(?:\d{1,3}|an?|one|two|three|four|five|six|few|a\s+few|some)\s+(?:weeks?|months?|years?|time))\s+(?:ago|back)`;
const EXPIRY_AFTER = String.raw`(?:(?:on|in|since|by|:|-)\s*)?(?:0?[1-9]|1[0-2]|${MONTH})[\s/.-]*(?:\d{4}|\d{2})`;
/** What may follow the expiry of a thing. */
const THEN_OF_A_THING = new RegExp(
  String.raw`^\s*(?:$|[.)]|(?:and|before|when|already|now)\b|${AGO}|last\s+(?:week|month|year)\b|(?:on\s+)?(?:${DATE})\s*$|${EXPIRY_AFTER}\s*$)`,
);
/** "Took expired tablets", "some expired eye drops", "patient has expired tablets". */
const THING_NEXT = String.raw`^\s+(?:${NAME_WORD}\s+){0,2}${THINGS}\b`;
const AN_EXPIRED = /(?:^|\s)(?:the|an|some|any|these|those|this|of|with|to|from|his|her|their)\s+$/;
const NO_EXPIRED = /(?:^|\s)no\s+$/;
const USED_EXPIRED =
  /\b(?:took|taken|takes?|taking|uses?|used|using|gave|given|giving|got|bought|swallowed|applied|injected|received|dispensed|sold|supplied|prescribed|consumed|drank|ate)\s+$/;
const A_THING_NEXT = new RegExp(THING_NEXT);
const A_THING_ONLY = new RegExp(
  String.raw`${THING_NEXT}(?!\s+(?:is|was|were|are|has|had|have|been|not|stopped|stop|withheld|withdrawn|discontinued|given|started|changed|shifted)\b)`,
);
const NONE_WERE = new RegExp(String.raw`${THING_NEXT}(?!\s+(?:stopped|stop|withheld|withdrawn|discontinued)\b)`);
/** "Expired medicine was taken by mistake": all of the sentence. Not "expired, injection was given before". */
const EXPIRED_FIRST = new RegExp(
  String.raw`${THING_NEXT}\s+(?:was|were|got|had\s+been|has\s+been|have\s+been)\s+(?:taken|given|used|consumed|administered|dispensed|supplied|sold|swallowed|applied)(?:\s+(?:by\s+(?:mistake|accident|error|him|her|(?:the\s+)?${PATIENT_NOUN})|accidentally|to\s+(?:him|her|(?:the\s+)?${PATIENT_NOUN})))?\s*$`,
);
const HAS_EXPIRED = /\b(?:has|had|have)\s+$/;
const TO_HAVE = new RegExp(String.raw`^\s+${THINGS}\s*(?:$|(?:at\s+home|with\s+(?:him|her))\s*$)`);
/** To the question about the print on a pack: "Expired", "it has already". */
const PACK_SAYS = new RegExp(
  String.raw`^\s*(?:(?:yes|no|it|they|this|that|the|${THINGS}|is|was|were|are|has|had|have|been|already|all|both)\s+){0,5}$`,
);
const PACK_SAYS_WHEN = new RegExp(
  String.raw`^\s*(?:$|[.)]|${AGO}|last\s+(?:month|year)\b|already\b|(?:on\s+)?\d[\d\s/.-]*$|${EXPIRY_AFTER}\s*$)`,
);
const BATCH = String.raw`(?:batch|lot|b\.?\s?no)\.?(?:\s{1,3}(?:no|number))?\.?\s{0,3}[:#-]?\s{0,3}[a-z0-9/-]{0,20}\d[a-z0-9/-]{0,20}`;
const PACK_LINE = new RegExp(String.raw`^\s*${BATCH}\s*(?:[,;]\s*)?$`);

const OLDER = String.raw`(?:mother|father|mom|mum|dad|brother|sister|sibling|husband|wife|spouse|aunt|uncle|cousin|nephew|niece|grand(?:father|mother|pa|ma|parents?)|in-?law)`;
const HIS_OLDER = String.raw`(?:his|her|(?:the\s+)?${PATIENT_NOUN}'s|whose)\s+(?:(?:elder|younger|own|late|twin|maternal|paternal)\s+){0,2}${OLDER}`;
const PERSON_IS = String.raw`(?:\s+(?:has|had|have|was|were|is|are|also|already|recently|both|been|suddenly))*\s*$`;
/** "Her father", "another patient", "the patient in the next bed". Not "my father", "her son": they may be the patient. */
const PERSON_WHO = new RegExp(
  String.raw`^\s*${LEAD}(?:(?:(?:the\s+)?${PATIENT_NOUN}\s+)?${HIS_OLDER}|(?:(?:one|the|some|many|several|few|two|three)\s+)?(?:an)?other\s+(?:patient|person|man|woman|child|case)s?|(?:many|some|several|few)\s+(?:patients|people|persons)|(?:(?:his|her|the|a|their)\s+)?(?:neighbou?r|friend|room\s?mate|colleague)s?|(?:his|her|the|their|a)\s+(?:dog|cat)|the\s+${PATIENT_NOUN}\s+(?:in|on|at)\s+the\s+(?:next|other|adjacent)\s+bed)${PERSON_IS}`,
);
const FAMILY_HISTORY =
  /^\s*(?:(?:the\s+)?(?:patient|he|she)\s+(?:has|had)\s+)?(?:(?:a|no|strong|positive)\s+){0,2}family\s+history\b/;
const RELATIVE_WHO = new RegExp(
  String.raw`(?:^\s*|[:,;]\s*|\band\s+)(?:family\s+history\s*[:-]?\s*)?(?:(?:his|her)\s+)?${OLDER}${PERSON_IS}`,
);
const HISTORY_OF = /\bfamily\s+history\s+(?:of|for)\s+(?:\w+\s+){0,3}$/;
const THEIR_DEATH = new RegExp(String.raw`\b${HIS_OLDER}'s\s+(?:(?:sudden|recent)\s+)?$`);
const DEATH_OF_THEM = new RegExp(String.raw`^\s+(?:of\s+${HIS_OLDER}|in\s+(?:the|his|her)\s+family)\b`);
const ANY_RELATIVE = new RegExp(
  String.raw`\b(?:${RELATIVE}|relatives?|attend[ae]nts?|bystanders?|family\s+members?)\b`,
  "g",
);
/** Somebody tells it, or a second relative is named: then "her husband" may be the patient. */
const TOLD_BY =
  /\b(?:says?|said|saying|tells?|told|inform\w*|report\w*|mention\w*|states?|stated|call(?:s|ed)|phoned|wrote|writes|as\s+per|according)\b/;

/** "Yes" answers the question that was asked, and that was seldom whether the patient died. */
const SAID_IN_WORDS = new RegExp(
  `${DEATH_WORD.source}|\\b(?:die|expire|pass\\s+away|alive|living|survived|recover\\w*|improving|stable|fine|ok|okay|well|better|healthy|cured)\\b`,
);
/** "Developed rash and died", "CPR given, death declared": left out is the patient. Not "Cat ate it and died". */
const OF_THE_PATIENT = new RegExp(
  String.raw`^${LEAD}(?:${NAMED}\b|(?:he|she|had|has|was|got|became|went|took|taken|felt|fell|given|put|did|could|not|no|severe|sudden|acute|cardiac|cpr|bp|pulse|spo2|rash|fever|shock|vomiting|breathless\w*|seizures?|gasping|hypotension|anaphyla\w*|suspected|\w+ed)\b|(?:after|on|within|during|following)\s+(?:\w+\s+){1,5}?(?:${NAMED}|he|she)\b)`,
);
/** After the statement only what goes with it: when and of what, its cause, what the patient had been taking. */
const GOES_WITH_IT = new RegExp(
  String.raw`^(?:(?:yes|thanks|thank\s+you|sir|madam|unfortunately|sadly)$|(?:on|at|in|of|due|because|after|within|during|despite|before|from|following|secondary)\b|(?:the\s+|unknown\s+)?(?:cause|reason|post[\s-]?mortem|autopsy|body|no\s+(?:post[\s-]?mortem|autopsy))\b|(?:${DATE}|${TIME})$|(?:${NAMED}|he|she)\s+(?:took|had\s+taken|was\s+taking|had\s+been\s+taking|was\s+on|was\s+given|was\s+prescribed|received)\b|(?:the\s+)?(?:rash|reaction|fever|symptoms?|swelling|event)\s+(?:began|started|appeared|developed|occurred)\b|(?:(?:this|it)\s+(?:is|was)\s+)?confirmed\b|reported\s+by\b)`,
);
/** "Due to sepsis and renal failure": the second half of a cause. Not "sepsis - to be confirmed". */
const moreOfTheCause = (clause: string) => clause.split(" ").length <= 4 && namesCause(`death due to ${clause}`);

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/\b(did|do|has|is|was|could|can|would)\s?n'?t\b/g, "$1 not")
    .replace(/\b(he|she)'s\b/g, "$1 is");
const sentencesOf = (text: string) =>
  text
    .trim()
    .split(/(?<=[!;?]|\.(?!\d))\s+|\n+/)
    .filter((sentence) => sentence.trim());
/** The clauses of a sentence, and whether "and" or "then" joins each to the one before. */
const clausesOf = (sentence: string) =>
  sentence
    .replace(/,\s*(\d{4})\b/g, " $1")
    .replace(/[()[\]"]|\b(?:sir|madam|ma'am)\b/g, " ")
    .split(/([,;](?=\s|$)|\s+(?:and|but|then)\s+|\s+[-–—]+\s+)/)
    .flatMap((clause, i, all) =>
      i % 2
        ? []
        : [
            {
              clause: clause
                .trim()
                .replace(/[.!\s]+$/, "")
                .replace(/\s+/g, " "),
              joined: /and|then/.test(all[i - 1] ?? ""),
            },
          ],
    )
    .filter(({ clause }) => clause);

/** One clause that says no more than a death is short. */
const LONGEST = 200;
/** The sentence that says beyond doubt that this patient died, or null. */
function certainly(content: string, asked: AskedOf): string | null {
  const text = plain(content);
  if (TAKEN_BACK.test(text) || MADE_UP.test(text) || FORM_MARK.test(text)) return null;
  // "Her father had an infarction. He died.": it is told of "he", and that may be the father.
  const others = SOMEONE_ELSE.test(text) || MAYBE_ELSE.test(text);
  const parts = sentencesOf(content).flatMap((sentence, index, all) => {
    const clauses = clausesOf(plain(sentence));
    return clauses.map(({ clause, joined }) => ({
      clause,
      joined,
      alone: clauses.length === 1,
      sentence,
      open: /\?\s*$/.test(sentence.trim()) || FRAMED.test(plain(sentence).replace(/\b(?:un)?reported\s+by\b.*$/, "")),
      told: OF_THE_PATIENT.test(clauses[0].clause) || JUST_DIED.test(clauses[0].clause),
      thing: ANY_THING.test(plain(sentence)) || (index > 0 && ANY_THING.test(plain(all[index - 1]))),
    }));
  });
  const says = ({ clause, joined, alone, sentence, open, told, thing }: (typeof parts)[number]) => {
    if (open || clause.length > LONGEST || HEDGE.test(clause.replace(THE_CAUSE, ""))) return false;
    if (neverFilled(clause)) return false;
    if (SOMEONE_ELSE.test(clause) || MAYBE_ELSE.test(clause) || LEFT_US.test(clause)) return false;
    // The patient may be the mother: "the baby died". "A 2 month old baby" is the patient.
    if (NEWBORN.test(clause) && !AGED_BABY.test(clause)) return false;
    if (NAMED_DIED.test(clause)) return !EXPIRY.test(clause);
    if (others) return false;
    if (PRONOUN_DIED.test(clause)) return !EXPIRY.test(clause);
    const expired = /\bexpired\b/.test(clause);
    if (expired && (asked || EXPIRY.test(clause) || (thing && !(joined && ANY_PATIENT.test(plain(sentence))))))
      return false;
    if (asked && !ANY_PATIENT.test(text)) return false;
    if (RECORDED.test(clause) || namesCause(clause)) return alone || !ONE_WORD.test(clause);
    return told && JUST_DIED.test(clause);
  };
  const at = parts.findIndex(says);
  if (at < 0) return null;
  const quiet = parts.every((part, index) => {
    if (index === at || says(part) || /^death\s+(?:summary|certificate|note)$/.test(part.clause)) return true;
    const { clause } = part;
    if (ALIVE_AGAIN.test(clause)) return false;
    if (index > at)
      return (
        GOES_WITH_IT.test(clause) || (index === at + 1 && THE_CAUSE.test(parts[at].clause) && moreOfTheCause(clause))
      );
    // "The medicine expired in March and the patient died."
    if (clause.match(DEATH_WORD)) return clause.includes("expired") && ANY_THING.test(clause);
    return OF_THE_CASE.test(clause);
  });
  return quiet ? parts[at].sentence : null;
}

export type DeathSaid = "YES" | "DOUBT" | "OTHER" | "NO";
/** What the answered question was about. Only to one about the print on a pack is "expired" surely its expiry. */
export type AskedOf = "medicine" | "pack" | null;
/**
 * Whether a text says that this patient died: beyond doubt, in doubt ("maybe he died", "the mother died"), or only of
 * someone or something else ("her father died", "the medicine expired"); or that the patient did not. Null when it
 * tells nothing of it. Only what is certain is "NO", "OTHER" or null, for nobody is asked about it then.
 */
export function deathIn(content: string, asked: AskedOf = null): DeathSaid | null {
  const text = plain(content);
  const said = new Set<DeathSaid>();
  for (const sentence of sentencesOf(text)) {
    const inWords = SAID_IN_WORDS.test(sentence) && !EXPIRY.test(sentence);
    if (inWords && died(sentence) === "NO" && (!asked || ANY_PATIENT.test(sentence))) {
      said.add("NO");
      continue;
    }
    const noDeath = NO_DEATH.flatMap((phrase) =>
      [...sentence.matchAll(new RegExp(phrase, "g"))].map((m) => [m.index, m.index + m[0].length]),
    );
    for (const match of sentence.matchAll(DEATH_WORD)) {
      const word = match[0];
      const end = match.index + word.length;
      const from = Math.max(...[",", ";", " but "].map((s) => sentence.lastIndexOf(s, match.index - 1) + 1));
      const until = Math.min(
        ...[",", ";", " but "].map((s) => (sentence.indexOf(s, end) + 1 || sentence.length + 1) - 1),
      );
      const before = sentence.slice(from, match.index);
      const after = sentence.slice(end, until).replace(/[.!]\s*$/, "");
      if (noDeath.some(([a, b]) => a <= match.index && end <= b)) continue;
      if (SAYS_NO.test(after) || denied(before, word, after)) said.add("NO");
      else said.add(ofAnother({ text, sentence, at: match.index, before, word, after, asked }) ? "OTHER" : "DOUBT");
    }
    if (NOT_DIED.test(sentence)) said.add("NO");
    else if (DID_NOT_DIE.test(sentence)) said.add("DOUBT");
    if (IN_OTHER_WORDS.test(sentence)) said.add("DOUBT");
  }
  if (said.has("DOUBT") && !said.has("NO") && !doubtBeside(text) && certainly(content, asked)) return "YES";
  // Looked at only now, so that these words ask, and never make a statement certain.
  if (sentencesOf(text.replace(/\bpt\.\s+/g, "pt ")).some((s) => otherWordsForDeath(s, asked === "pack")))
    return "DOUBT";
  return (["DOUBT", "OTHER", "NO"] as const).find((s) => said.has(s)) ?? null;
}
const doubtBeside = (text: string) =>
  text
    .split(/[,;.!](?:\s|$)|\n+|\s+(?:but|and)\s+/)
    .some((part) => part.trim().split(/\s+/).length <= 5 && DOUBT_BESIDE.test(part) && !ANOTHER_DOUBT.test(part));
/** "Not dead", "no death reported", "non-fatal". */
const denied = (before: string, word: string, after: string) =>
  !word.startsWith("not") &&
  (/\bnon[\s-]$/.test(before) ||
    (AND_NO_MORE.test(after) &&
      (DENIED.test(before) || (/^(?:death|demise|fatal)/.test(word) && NONE_OF_IT.test(before)))));
interface Told {
  text: string;
  sentence: string;
  at: number;
  before: string;
  word: string;
  after: string;
  asked: AskedOf;
}
/** "Her father died", "expired tablets", "the strip has expired": for certain not this patient. */
function ofAnother({ text, sentence, at, before, word, after, asked }: Told): boolean {
  if (word === "expired") {
    if (AN_EXPIRED.test(before) && A_THING_NEXT.test(after)) return true;
    if (NO_EXPIRED.test(before) && NONE_WERE.test(after)) return true;
    if (USED_EXPIRED.test(before) && A_THING_ONLY.test(after)) return true;
    if (HAS_EXPIRED.test(before) && TO_HAVE.test(after)) return true;
    if (THEN_OF_A_THING.test(after) && THING_THAT.test(before)) return true;
    if (!sentence.slice(0, at).trim() && EXPIRED_FIRST.test(sentence.slice(at + word.length).replace(/[.!]\s*$/, "")))
      return true;
    const dated = EXPIRY.test(`expired${after}`);
    // "Batch AB123, expired."
    if ((dated || (!after.trim() && !ANY_PATIENT.test(text))) && PACK_LINE.test(sentence.slice(0, at))) return true;
    if (asked === "pack" && !ANY_PATIENT.test(text) && PACK_SAYS_WHEN.test(after) && PACK_SAYS.test(before))
      return dated || /^[^,.;!\n]*[.!]?\s*$/.test(text) || PACK_LINE.test(sentence.slice(0, at));
  }
  if (FAMILY_HISTORY.test(sentence) && (RELATIVE_WHO.test(before) || HISTORY_OF.test(before))) return true;
  if (TOLD_BY.test(text) || new Set(text.match(ANY_RELATIVE)).size > 1) return false;
  if (PERSON_WHO.test(before)) return true;
  return /^(?:deaths?|demise)$/.test(word) && (THEIR_DEATH.test(before) || DEATH_OF_THEM.test(after));
}

const DAY_OF_DEATH = new RegExp(
  String.raw`\b(?:died|expired|passed\s+away|dead|death)(?:\s+${PLACE}|\s+${TIME})*\s*[:=-]?\s*(?:(?:on|by|around)\s+)?\b(${DATE})(?![\d/])`,
  "i",
);
/** The sentence that tells of this patient's death in so many words, and the day as it is written there. */
export function deathTold(content: string, asked: AskedOf = null): { quote: string; day: string | null } | null {
  if (deathIn(content, asked) !== "YES") return null;
  const quote = certainly(content, asked);
  return quote ? { quote: quote.trim(), day: DAY_OF_DEATH.exec(quote)?.[1] ?? null } : null;
}

/** A sentence in which the reporter says beyond doubt that the patient is alive, or did not die. */
export const saysAlive = (content: string) =>
  content.split(/(?<=[.;!])\s+|\n+/).some((sentence) => rightStatement("died", sentence) === "NO");

/** Whether a value read from a text tells of a death. */
export const tellsDeath = (field: string, value: string) =>
  field === "deathDate" ||
  (field === "outcome" && value === "FATAL") ||
  (field === "seriousnessCriteria" && value.includes("DEATH"));

/** Words that make a reaction serious without a death. */
const OTHERWISE_SERIOUS =
  /\b(?:serious|hospital\w*|admi(?:t|ss)\w*|icu|life[\s-]*threat\w*|disab\w*|congenital|birth\s+defect)\b/i;
/** The sentence that is not clear, as it is quoted beside the report. */
const inShort = (content: string) => {
  const parts = content.trim().split(/(?<=[.;!?])\s+|\n+/);
  const part = parts.find((p) => deathIn(p) === "DOUBT") ?? content.trim();
  return part.length > 160 ? `${part.slice(0, 157).trim()}…` : part;
};

export interface UnclearStatement {
  field: "outcome";
  value: string;
  quote: string;
}
interface Read {
  entity: string;
  field: string;
  value: string;
  sourceText: string;
}
/**
 * What was read from a typed answer, without a death that the answer does not tell beyond doubt, whoever read it so.
 * `unclear` is what it left open about this patient: it changes nothing in the report, and opens "Did the patient die?".
 */
export function heldToDeathSaid<T extends Read>(
  updates: T[],
  content: string,
  report: { outcome: string; seriousnessCriteria: readonly string[] },
  asked: string | undefined,
  askedOf: AskedOf = null,
): { updates: T[]; unclear: UnclearStatement | null } {
  const said = deathIn(content, askedOf);
  const fatal = report.outcome === "FATAL";
  const dead = fatal || report.seriousnessCriteria.includes("DEATH");
  // "Did the patient die?" is answered by a clear statement or not at all.
  const deciding = asked === "died";
  const believed = !deciding && (said === "YES" || (dead && said !== "OTHER" && said !== "NO"));
  let told = false;
  let revived: T | undefined;
  const kept = updates.flatMap((u): T[] => {
    if (u.entity !== "case") return [u];
    if (u.field === "outcome" && u.value !== "FATAL") {
      if ((!fatal && !deciding) || saysAlive(content)) return [u];
      revived = u;
      return [];
    }
    // The date itself, to the question about it.
    if (believed || (u.field === "deathDate" && asked === "deathDate" && !said)) return [u];
    if (u.field === "seriousAnswer" && u.value === "YES" && said && !OTHERWISE_SERIOUS.test(content)) return [];
    if (!tellsDeath(u.field, u.value)) return [u];
    told = true;
    const others = u.field === "seriousnessCriteria" ? withoutDeath(u.value) : null;
    return others ? [{ ...u, value: others }] : [];
  });
  const quote = inShort(content);
  if (deciding) return { updates: kept, unclear: null };
  if (!dead && (said === "DOUBT" || (told && !said)))
    return {
      updates: kept,
      unclear: { field: "outcome", value: "FATAL", quote },
    };
  return {
    updates: kept,
    unclear: revived ? { field: "outcome", value: revived.value, quote } : null,
  };
}
/** The other reasons it was serious, or null when death was the only one. */
export function withoutDeath(criteria: string): string | null {
  try {
    const items: unknown = JSON.parse(criteria);
    const others = Array.isArray(items) ? items.filter((c) => c !== "DEATH") : [];
    return others.length ? JSON.stringify(others) : null;
  } catch {
    return null;
  }
}
