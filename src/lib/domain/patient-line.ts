// The patient as hospital staff type them in one line: "R.K., 34/F", "Mrs S.K. 45 yrs 52 kg", "SK 3/12 M",
// "RK DOB 12/03/1990 F". Read by fixed rules, never by the AI. Each detail is taken out of the line in turn; a letter
// or digit left over means the line also says something else, and it goes to the full reading. A full name is turned
// into initials and never kept.
import { parseIndianDate } from "./clinical-dates";
import { findMedicineMentions, NOT_NAMES } from "./medicines";

export interface PatientLine {
  initials?: string;
  age?: string;
  ageUnit?: "YEARS" | "MONTHS" | "WEEKS" | "DAYS";
  gender?: "MALE" | "FEMALE" | "OTHER";
  weightKg?: string;
  /** An ISO partial date, when a date of birth is written. */
  dateOfBirth?: string;
}
type Age = Pick<PatientLine, "age" | "ageUnit">;
/**
 * From this age on a number alone is in years. Below it, it can also be in months (or weeks, or days), and the dose of a
 * child depends on it: the unit is asked when nobody wrote it.
 */
export const YEARS_FROM_AGE = 18;
type Gender = NonNullable<PatientLine["gender"]>;

const setOf = (list: string) => new Set(list.split(" "));
/** Who the patient is to the reporter or to someone else: never a name, and it gives the gender. */
const HER = "wife mother daughter sister aunt aunty grandmother granddaughter niece";
const HIS = "husband father son brother uncle grandfather grandson nephew";
const RELATIVES = `self ${HER} ${HIS}`;
const A_RELATIVE = `(?:${RELATIVES.replace(/ /g, "|")})`;
const rx = (source: string) => new RegExp(source, "i");
const withDots = (letters: string) => `${letters.toUpperCase().split("").join(".")}.`;

const SEP = "[\\s,;:/()|-]*";
const GENDER_WORDS = "males?|man|gentleman|boy|m|females?|fem|woman|girl|lady|f";
const GENDER = `(?:${GENDER_WORDS})(?![a-z])`;
const YEARS = "(?:years?|yrs?|y\\s?\\/\\s?o|y\\.\\s?o\\.?|yo|y)(?![a-z])\\.?";
const MONTHS = "(?:months?|mths?|mnths?|mons?|mos?)(?![a-z])\\.?";
const WEEKS = "(?:weeks?|wks?|w)(?![a-z])\\.?";
const DAYS = "(?:days?|d)(?![a-z])\\.?";

const FEMALE = /^(?:f|fem|females?|woman|girl|lady|mrs|ms|miss|smt|kum|kumari)$/i;
const genderOf = (word: string): Gender =>
  /^(?:trans|transgender|other)$/i.test(word) ? "OTHER" : FEMALE.test(word) ? "FEMALE" : "MALE";
const GENDER_WRITTEN = rx(`(?<![a-z.'])${GENDER}(?![.'])`);
/** Two spaced letters that stand alone ("M K") are initials, not a gender. */
const TWO_INITIALS = /(?<![a-z.'/]|[a-z]\s)[a-z]\s[a-z](?!\s[a-z](?![a-z])|[a-z.'/])/gi;
const hasGender = (text: string) => GENDER_WRITTEN.test(text.replace(TWO_INITIALS, "|||"));

// ---------------------------------------------------------------------------
// Full names. The report keeps initials only, so a name typed at the start of a message ("Ravi Kumar 34 M", "Mrs
// Lakshmi Devi") becomes initials. A symptom or a medicine taken for a name would be lost, so a word counts as a name
// only before an age or gender, or after a title, and never when it is a known symptom, medicine or common word.

/** Words written where a name could be, besides the common words in NOT_NAMES. */
const NOT_A_NAME = setOf(
  // The patient, and how people write about one.
  "patient pt adult child children kid infant newborn neonate twin baby boy girl man woman male female males females " +
    "lady gentleman elderly old young person people case cases name names initials age aged sex gender weight unknown " +
    "unidentified anonymous same new known not yes none nil okay hello dear sir madam doctor nurse sister staff ward bed " +
    "hospital emergency casualty outpatient inpatient admitted discharged referred seen visited consulted reported " +
    "report reports complains complaint complaints complained presenting presented presents developed develops develop " +
    "noticed notice observed experienced suffered suffers came come comes brought attended diagnosed operated married " +
    "unmarried widow pregnant pregnancy primigravida multigravida lactating postpartum antenatal postnatal farmer " +
    "teacher student housewife driver labourer laborer worker engineer retired hindu muslim christian sikh suspected " +
    "suspect possible probable query roughly maybe perhaps exactly completed health check checkup is are am has had will " +
    "can did got get gets went go goes said says told felt feels feel became become ate drank period periods menses mr " +
    "mrs ms miss dr smt shri sri master kum born date birth year month week day " +
    "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fourty fifty " +
    "sixty seventy eighty ninety hundred " +
    // How bad, where, and what it looked like.
    "severe mild moderate acute chronic sudden suddenly slight minor major serious nervous fatal intense bad worse " +
    "better recovered resolved improved continuous intermittent persistent recurrent multiple generalised generalized " +
    "localised localized bilateral left right upper whole entire small large big red dry wet hot swollen tender loose " +
    "watery bloody dark pale yellow blue black white green skin face facial eye eyes ear ears nose nasal mouth lip lips " +
    "tongue throat neck head scalp hair hand hands arm arms leg legs foot feet finger fingers toe toes nail nails chest " +
    "breast back spine abdomen abdominal stomach belly body limb limbs joint joints knee knees hip elbow shoulder wrist " +
    "ankle heart liver kidney renal hepatic lung lungs brain muscle muscles bone bones tooth teeth gum gums vein veins " +
    "genital groin thigh palm palms sole soles trunk cheek cheeks eyelid eyelids " +
    // Symptoms and illnesses.
    "rashes itch itches hives wheal wheals weal oedema edema angioedema urticaria blister blisters bulla bullae vesicles " +
    "papules macules patches lesion lesions ulcer ulcers sore sores boil boils acne erythema eczema purpura petechiae " +
    "pruritus bruise bruises bleed bleeds haemorrhage hemorrhage epistaxis melaena melena malena chills rigor rigors " +
    "fits fit seizure seizures tremor tremors spasm spasms cramps cramp ache pains fatigue lethargy malaise discomfort " +
    "dizzy giddy vertigo faint syncope collapse coma shock unconscious drowsy delirium anxiety insomnia nightmares " +
    "nausea vomit vomits vomited emesis diarrhoae diarhoea diarhea dysentery motion motions stool stools gas heartburn " +
    "dyspepsia anorexia anuria appetite jaundice icterus hiccup hiccups breath dyspnoea dyspnea wheeze wheezes asthma " +
    "anaphylaxis anemia sepsis abscess cancer tumour tumor stroke palsy gout thirst impotence miscarriage alopecia " +
    "hairfall vision tinnitus taste metallic gain loss injury fall fracture burn burns accident overdose adverse event " +
    "events side effect effects syndrome epilepsy thyroid hypothyroid hyperthyroid typhoid malaria dengue covid corona " +
    "viral bacterial fungal leprosy failure alcohol alcoholic smoker tobacco obese migraine pneumonia copd angina " +
    "cardiac surgery delivery caesarean cesarean allergies reactions " +
    "bukhar khujli dard ulti chakkar dast khansi kamzori saans " +
    // Treatment.
    "tab tabs tablet tablets cap caps capsule capsules inj injection injections syp syr syrup drops cream ointment gel " +
    "lotion inhaler spray saline fluid fluids drip oxygen vaccine vaccines dose course therapy treatment " +
    // Time and small words.
    "january february march april may june july august september october november december sunday monday tuesday " +
    "wednesday thursday friday saturday today yesterday tomorrow noon time hour minute minutes ago early late later soon " +
    "always sometimes often weekly monthly for during within between past without or but if as at by in on of to almost " +
    "already any all no not a an he she his her him it we you who my our " +
    RELATIVES,
);
/** "Vomiting", "redness", "conjunctivitis", "palpitations", "hypertensive". */
const MEDICAL_ENDING =
  /(?:ing|ness|itis|osis|asis|algia|[a-z]{2}emia|[a-z]{3}uria|rrh?o?ea|pathy|plegia|pnoe?a|tion|sion|ache|[a-z]{4}oma|[cds]ity|lysis|penia|phagia|edema|cardia|caria|ism|[tg]ic|[st]ive|ful|less)s?$/;
/** Names of three letters. Any other three letters are read as initials. */
const SHORT_NAMES = setOf(
  "raj ram rao das dev jai jay anu uma ali sen pal lal sai avi isa eva ria tia mia sam tom ben amy ann joy lee leo max " +
    "ray rob ron roy ted tim zoe nur bal dan abu ana ila ina ira jyo lia noa ved vir viv yas zia aju aji anj ash abi ani " +
    "jia kia pia sia",
);

const TITLES = "mr|mrs|ms|miss|smt|shri|sri|shree|master|mstr|kum|kumari";
/** What can stand before the name: "Patient", "Name:", "B/O", "Mrs". */
const NAME_LEAD = rx(
  `^\\s*(?:(?:my|our|his|her|the)\\s+)?(?:${A_RELATIVE}\\s+(?!of\\b))?` +
    `((?:patient|pt)\\b\\.?(?:'s)?\\s*[:-]?\\s*)?(name\\b\\s*(?:is\\b|[:=-])?\\s*)?` +
    `(?:(?:b\\s?\\/\\s?o|baby of|baby)\\b\\.?\\s*)?((?:${TITLES})\\b\\.?\\s*)?`,
);
/** "S/O", "D/O", "W/O" or "wife of" before a parent's or husband's name. Small-letter "w/o" is "without". */
const RELATION =
  /(?<![A-Za-z/])(?:[SsDd]\s?\/\s?[Oo]|[Ww]\s?\/\s?[Oo](?=[.\s]*[A-Z|])|(?:[Ww]ife|[Hh]usband|[Ss]on|[Dd]aughter|[Mm]other|[Ff]ather|WIFE|HUSBAND|SON|DAUGHTER|MOTHER|FATHER)\s+(?:of|OF)(?![A-Za-z]))\.?\s*(?:(?:Mr|MR|Mrs|MRS|Shri|SHRI|Sri|SRI|Smt|SMT|Late|LATE|late)\b\.?\s*)*/;
/** An age with a gender, a gender, or a label such as "Age:", straight after a name or initials. */
const PATIENT_NEXT = rx(
  `^${SEP}(?:(?:aged?|sex|gender|dob|d\\.o\\.b|born)(?![a-z])|(?:\\d{1,3}(?:\\.\\d{1,2})?\\s?½?${SEP}` +
    `(?:${YEARS}|${MONTHS}|${WEEKS}|${DAYS}|m(?![a-z]))?(?:${SEP}old)?${SEP})?${GENDER})`,
);
const YEARS_NEXT = rx(`^${SEP}\\d{1,3}\\s*-?\\s*${YEARS}`);
const ONLY_NUMBER = /^[\s,-]*\d{1,3}[\s.]*$/;
const AGE_AND_END = rx(`^${SEP}\\d{1,3}(?:\\s*-?\\s*${YEARS})?(?:\\s*old)?[\\s.]*$`);

/** What a message can be about besides the patient. */
export interface MedicineContext {
  /** The question asks for the name of a medicine. */
  wanted?: boolean;
  /** The medicines in the report and on its photos. */
  known?: string[];
}
/** Words that a brand adds to its name before a letter: "Zorvix Forte M". */
const BRAND_WORDS = "plus|forte|gold|trio|duo|total|active?|ultra|advance|retard|[xsecm]r|xl|la|ds";
const BRAND_WORD = rx(`^(?:${BRAND_WORDS})$`);
const LETTER_AFTER_NAME = rx(`^\\s*[a-z]{3,}(?:[\\s-]+(?:${BRAND_WORDS}))*[\\s-]+[mf](?![a-z.'])`);
/**
 * "500 mg", "0.2/500", "40/12.5", "850" after the letter. "3/12" is three months, "2500 g" the weight of a newborn, "45"
 * an age and 1958 a year of birth.
 */
const STRENGTH_NEXT = rx(
  "^[\\s(-]*(?:\\d+(?:\\.\\d+)?(?:\\s*\\/\\s*\\d+(?:\\.\\d+)?)*\\s*(?:mg|mcg|ml|iu|%)(?![a-z])|" +
    "\\d+(?:\\.\\d+)?\\s*\\/\\s*(?!(?:7|12|52)(?![\\d.]))\\d+(?:\\.\\d+)?(?!\\.?\\d|\\s*[/-]\\s*\\d|\\s*kg)|" +
    "(?:1[2-9]\\d|[2-9]\\d\\d|1[0-8]\\d\\d)(?!\\d|\\s*[/.-]\\s*\\d|\\s*(?:g|gms?|grams?|kgs?)(?![a-z])))",
);
const AGE_NEXT = rx(
  `^(?:${SEP}\\d{1,3}\\s*-?\\s*(?:${YEARS}|old(?![a-z]))|\\s*[,;:/()|]\\s*\\d{1,3}(?![\\d./])|` +
    "[\\d\\s/.,-]*(?:(?:19|20)\\d\\d(?!\\d)|\\d\\s*kgs?(?![a-z])))",
);
const AGE_AND_GENDER = rx(`^${SEP}\\d{1,3}${SEP}(?:${YEARS})?${SEP}${GENDER}`);

/** The word that names a medicine: "zorvix" of "Tab. Zorvix 10". */
const nameWord = (name: string) =>
  name
    .toLowerCase()
    .match(/[a-z]{3,}/g)
    ?.find((w) => !NOT_A_NAME.has(w));
/**
 * True when the number after these words is a strength and no age: a medicine is asked for, or one of the words is a
 * medicine of the report or what a brand adds to its name ("Zorvix Forte 40").
 */
const isStrengthOf = ({ words }: Name, { wanted, known = [] }: MedicineContext) =>
  wanted ||
  words.some((w, i) => (i > 0 && BRAND_WORD.test(w)) || known.some((name) => nameWord(name) === w.toLowerCase()));

/**
 * True when a message starts with a medicine that has the letter of a gender in its name: "Zorvix M 0.2/500". "Ravi M"
 * is a patient, unless the question asks for a medicine.
 */
function medicineFirst(text: string, { wanted = false, known = [] }: MedicineContext): boolean {
  const first = text.match(/^\s*([a-z]{3,})/i);
  const word = first?.[1].toLowerCase() ?? "";
  if (!first || NOT_A_NAME.has(word)) return false;
  if (!AGE_AND_GENDER.test(text.slice(first[0].length)) && known.some((name) => nameWord(name) === word)) return true;
  const letter = text.match(LETTER_AFTER_NAME);
  if (!letter) return false;
  const after = text.slice(letter[0].length);
  return STRENGTH_NEXT.test(after) || (wanted && !AGE_NEXT.test(after));
}

interface Name {
  start: number;
  end: number;
  initials: string;
  words: string[];
}

/** The words of a full name from a position on: "Ravi Kumar" of "Ravi Kumar 34 M". Null when they are not one. */
function nameAt(text: string, start: number, titled: boolean): Name | null {
  let found = [...text.slice(start).matchAll(/((?![A-Za-z]\/)[A-Za-z]+(?:'[A-Za-z]{2,})?)(?![A-Za-z])\.?\s*/gy)];
  const upTo = (stop: (word: string) => boolean) => {
    const at = found.findIndex((m) => stop(m[1]));
    if (at >= 0) found = found.slice(0, at);
  };
  upTo((word) => {
    const w = word.toLowerCase();
    return w.length > 1 && (NOT_A_NAME.has(w) || NOT_NAMES.has(w) || MEDICAL_ENDING.test(w));
  });
  if (titled) {
    // "Mr Ravi ate fish": after a title the name ends at the first small-letter word.
    if (/^[A-Z]/.test(found[0]?.[1] ?? "")) upTo((word) => /^[a-z]/.test(word));
    found = found.slice(0, 4);
  }
  // "Ravi Kumar M 34": a last M or F is the gender.
  if (found.length > 1 && /^[mf]$/i.test(found[found.length - 1][1])) found.pop();
  if (!found.length || found.length > 4) return null;
  const words = found.map((m) => m[1]);
  const isFull = (w: string) => (w.length > 3 ? /[aeiouy]/i.test(w) : SHORT_NAMES.has(w.toLowerCase()));
  if (!words.some(isFull) || (words.length === 1 && /^[A-Z]{3}$/.test(words[0]))) return null;
  const last = found[found.length - 1];
  const end = start + last.index + last[1].length;
  if (findMedicineMentions(text.slice(start, end)).length) return null;
  // "RK Sharma" is R.K.S.
  const letters = words.flatMap((w) => (/^[B-DF-HJ-NP-TV-Z]{2}$/.test(w) && w !== "MD" ? [...w] : [w[0]]));
  return {
    start,
    end: text[end] === "." ? end + 1 : end,
    initials: withDots(letters.slice(0, 3).join("")),
    words,
  };
}

/**
 * The patient's full name at the start of a text, and the parent's or husband's after "S/O". `asked`: the text
 * answers the question about the patient, so "Ravi, 34 yrs" is a name and not a medicine taken for 34 years.
 */
function namesIn(text: string, asked: boolean, medicines: MedicineContext): { patient?: Name; relation?: Name } {
  const isFollowed = (after: string) => PATIENT_NEXT.test(after) || YEARS_NEXT.test(after);
  const [lead, patientWord, nameWord, title] = text.match(NAME_LEAD)!;
  const titled = Boolean(title || (patientWord && nameWord));
  const name = medicineFirst(text, medicines) ? null : nameAt(text, lead.length, titled);
  let patient: Name | undefined;
  if (name) {
    const after = text.slice(name.end);
    const several = name.words.length > 1;
    const capitals = name.words.every((w) => /^[A-Z]/.test(w));
    const isStrength = !asked && ONLY_NUMBER.test(after) && isStrengthOf(name, medicines);
    if (
      titled ||
      PATIENT_NEXT.test(after) ||
      (after.match(RELATION)?.index ?? 99) <= 2 ||
      ((asked || several) && AGE_AND_END.test(after) && !isStrength) ||
      ((asked || (several && capitals)) && YEARS_NEXT.test(after)) ||
      (nameWord && !after.trim()) ||
      (patientWord && several && capitals)
    )
      patient = name;
  }
  // "s/o" is also "suggestive of": a relation stands beside the patient's name, or before the age.
  const of = text.match(RELATION);
  const relation = of && nameAt(text, of.index! + of[0].length, true);
  const isRelation = relation && ((patient && of.index! - patient.end <= 2) || isFollowed(text.slice(relation.end)));
  return { ...(patient ? { patient } : {}), ...(isRelation ? { relation } : {}) };
}

/**
 * The text with the patient's full name replaced by initials wherever it is used. `asked` as in namesIn. Anything
 * that is not clearly a name is left as it is, and so is a medicine ("Zorvix M").
 */
export function hidePatientName(text: string, asked = false, medicines: MedicineContext = {}): string {
  const { patient, relation } = namesIn(text, asked, medicines);
  let out = text;
  for (const name of [relation, patient]) {
    if (!name) continue;
    const again = (words: string) => new RegExp(`(?<![A-Za-z])${words}(?![A-Za-z])\\.?`, "gi");
    let later = out.slice(name.end).replace(again(name.words.join("\\.?\\s+")), name.initials);
    for (const word of name.words) if (word.length > 2) later = later.replace(again(word), withDots(word[0]));
    out = out.slice(0, name.start) + name.initials + later;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The line itself.

/** Labels, units and titles: never initials. */
const NOT_INITIALS = setOf(
  "age sex wt ht kg kgs gm gms mg mcg ml iu yr yrs mo mos mon mth wk wks day old pt pts mr mrs ms dr reg bed dob yob man " +
    "boy son kum smt na nil",
);
/** Short English words: initials only in capitals and where initials are expected. */
const SMALL_WORDS = setOf(
  "am an as at be by do go he hi if in is it me my no of ok on or so to up us we all and any are ate bad big but can did " +
    "due eat far few for gas get got had has her him his hot how ill its lab leg let lip low may new nor not now off one " +
    "our out own per pus put ran raw red run sad say see set she sir six ten the too top try two use via was wet who why " +
    "yes yet you arm ear eye gum hip jaw toe rib fit cut dry fat",
);
/** Short clinical forms ("BP", "DM", "HTN"). Those of two letters are initials only where initials are expected. */
const CLINICAL = setOf(
  "ac af bd bp bt ca cc cm co cp cr ct cv cx dm dx ef fb fh fx gi gu hb hr hs hx ia id im iv ix lb lt mi mm nb ng nm nr " +
    "ob od op os pa pc ph po pr ps pv px qd ra rf rh rr rs rt rx sc sl sq sr st sx tb tx tt vs xr abd abg acs afb aki alt " +
    "aml anc arf art asd ast asv att avn bcg bid bmt bpd bph cad cap cbc ccf ccu chf ckd cld cll cml cns crf crp csf ctz " +
    "cva cvs cxr dic dih dka dlc dpt dvt ecg eeg ekg emg ent esr fbs gcs gdm gel gib gtc hbv hcc hcq hcv hdl hie hiv hrt " +
    "hsv htn ibd ibs icu ida ihd ild inh inj inr iud ivf kft ldl lft lmp loc lvf mdi mdr mmr mox mri mtx neb nhl opv osa " +
    "pad pan pcm pda pem pet pft pid pih pnc ppi prn psa ptb pud pvd qds qid rbc rbs rcc rft rhd rta sjs sle sob sos ssi " +
    "sti svt syp syr tab tds tft thr tia tid tka tlc tsh ugi usg uti vap vsd wbc xdr cabg copd gerd hrct lscs nkda pcod " +
    "pcos ptca",
);
const BABY = /(?<![a-z])(?:baby|infant|newborn|neonate|b\s?\/\s?o)(?![a-z])/i;
const FILLER = new RegExp(
  "(?<![a-z])(?:patient(?:'s)?|pts?|the|a|an|is|was|with|and|of|old|aged?|sex|gender|name|initials?|baby|infant|newborn|" +
    `neonate|child|kid|adult|elderly|my|our|his|her|${A_RELATIVE})(?![a-z'])`,
  "gi",
);
/** Words at the end of the patient's part that belong to what follows: "RK 34 M| with rash", "SK 6 yrs| mother noticed". */
const JOINING = rx(`(?:[\\s,;]+(?:with|is|was|and|a|an|the|of|my|our|his|her|${A_RELATIVE}))+$`);
/** "Wife RK 34", "my father, 70" at the start of a line, and "S/O RK", "wife of RK" anywhere in it. */
const PATIENT_IS = rx(`^\\s*(?:(?:my|our|his|her|the|patient's)\\s+)?(${A_RELATIVE})(?![a-z'])`);

/** A line being read. What is taken out is overwritten in place, so a position in it is also one in the text. */
class Line {
  readonly text: string;
  /** What follows in a longer message of which this is the start. */
  readonly next: string;
  readonly whole: boolean;
  rest: string;
  constructor(text: string, next?: string) {
    this.text = text.replace(/[‘’`]/g, "'").replace(/[–—]/g, "-").replace(/\s/g, " ");
    this.next = next ?? "";
    this.whole = next === undefined;
    this.rest = this.text;
  }
  blank(from: number, to: number, fill = "|") {
    this.rest = this.rest.slice(0, from) + fill.repeat(to - from) + this.rest.slice(to);
  }
  /** Takes the first match out, if it is accepted. A label is replaced by spaces, a detail by bars. */
  take(pattern: RegExp, accept: (m: RegExpMatchArray) => boolean = () => true, fill = "|") {
    const m = this.rest.match(pattern);
    if (!m || !accept(m)) return null;
    this.blank(m.index!, m.index! + m[0].length, fill);
    return m;
  }
  after(m: RegExpMatchArray) {
    return this.rest.slice(m.index! + m[0].length) + this.next;
  }
  isLabelled(m: RegExpMatchArray) {
    return /(?:initials?|name)\s*(?:is\s|[:=-])?\s*$/i.test(this.rest.slice(0, m.index));
  }
  /** Where initials are expected: at the start, straight before the age or gender. */
  isExpected(m: RegExpMatchArray) {
    const after = this.text.slice(m.index! + m[0].length) + this.next;
    return this.isFirst(m) && (PATIENT_NEXT.test(after) || YEARS_NEXT.test(after));
  }
  isFirst(m: RegExpMatchArray) {
    return !/[\p{L}\p{N}|]/u.test(this.rest.slice(0, m.index).replace(FILLER, ""));
  }
  /** In a longer message initials come first or before a comma: "34 M RT leg swelling" is not a patient called R.T. */
  isPlaced(m: RegExpMatchArray) {
    const after = this.after(m);
    return (
      this.whole || /^\s*(?:[,;:)|]|$)/.test(after) || this.isExpected(m) || (this.isFirst(m) && /^\s*\d/.test(after))
    );
  }
}

const NUMBER_WORDS = "one two three four five six seven eight nine ten eleven twelve".split(" ");
/** A number in digits (first group) or words (second group). */
const NUM = `(?:(?<![\\d.])(\\d{1,3}(?:\\.\\d{1,2})?\\s?½?|½)|(?<![a-z])(${NUMBER_WORDS.join("|")}))\\s*-?\\s*`;
const numberOf = (m: RegExpMatchArray) =>
  m[2]
    ? NUMBER_WORDS.indexOf(m[2].toLowerCase()) + 1
    : Number(m[1].replace("½", "").trim()) + (m[1].includes("½") ? 0.5 : 0);
/** A number with nothing to say what it is: not part of a date, a range, a decimal or a reading such as 140/90. */
const BARE = "(?<!\\d|\\d\\s?[./-]\\s?)(\\d{1,3})(?!\\d|\\s?[./-]\\s?\\d|\\s?%)";
const AND = "\\s*(?:,|and|&)?\\s*";
const OLD = "(?:[\\s-]*old(?![a-z]))?";
const AGES = {
  twelfths: /(?<![\d/.-])(\d{1,2})\s?\/\s?(12|52)(?!\s?[/.-]?\s?\d)/,
  yearsAndMonths: rx(
    `${NUM}${YEARS}${AND}(\\d{1,2})\\s*-?\\s*(?:${MONTHS}|m(?![a-z]))(?:${AND}\\d{1,2}\\s*${DAYS})?${OLD}`,
  ),
  years: rx(`${NUM}${YEARS}${OLD}`),
  months: rx(`${NUM}${MONTHS}(?:${AND}\\d{1,2}\\s*${DAYS})?${OLD}`),
  m: /(?<![\w.])(\d{1,3})\s?([mM])(?![A-Za-z.'])/,
  weeks: rx(`${NUM}${WEEKS}${OLD}`),
  days: rx(`${NUM}${DAYS}${OLD}`),
  beforeGender: rx(`${BARE}(?=[\\s,/.|-]*${GENDER}(?!\\.[a-z]))`),
  afterGender: rx(`(?<=(?<![a-z.'])${GENDER}[\\s,/.|-]*)${BARE}`),
  alone: rx(BARE),
};
/** What can follow an age in a longer message. "3 days fever" is how long something lasted. */
const AGE_ENDS = rx(`^\\s*(?:[,;:.)/|-]|$|old(?![a-z])|${GENDER})`);

/** Whole years, or months for a child under five whose age is not in whole years. */
function ageIn(years: number, months = 0): Age | null {
  const total = (years < 5 ? years : Math.floor(years)) * 12 + months;
  if (!Number.isInteger(total) || total < 1 || years > 120) return null;
  return total < 60 && total % 12
    ? { age: String(total), ageUnit: "MONTHS" }
    : { age: String(Math.floor(total / 12)), ageUnit: "YEARS" };
}

/** Takes the age out of the line. `end` is where it ended; an age that could be months or years comes back empty. */
function takeAge(line: Line): { age: Age; end: number } | null {
  const attempt = (pattern: RegExp, value: (m: RegExpMatchArray) => Age | null, anywhere = false) => {
    const m = line.take(pattern, (m) => {
      const after = line.after(m);
      // "45 D K M" is a 45-year-old D.K.; "3 D F" is a three-day-old girl.
      if (/\s[A-Z]$/.test(m[0]) && /^\s[A-EG-LN-Z](?![A-Za-z])/.test(after)) return false;
      return Boolean(value(m)) && (anywhere || line.whole || BABY.test(line.text) || AGE_ENDS.test(after));
    });
    return m && { age: value(m)!, end: m.index! + m[0].length };
  };
  const count = (ageUnit: "MONTHS" | "WEEKS" | "DAYS", most: number) => (m: RegExpMatchArray) => {
    const n = numberOf(m);
    if (!Number.isInteger(n) || n < 1 || n > most) return null;
    return ageUnit === "MONTHS" && n >= 60 ? ageIn(0, n) : { age: String(n), ageUnit };
  };
  /** A number without a unit is in years for an adult; for a child the unit is asked. */
  const bare = (m: RegExpMatchArray): Age | null => {
    const n = Number(m[1]);
    return n < 1 || n > 120 ? null : { age: String(n), ...(n >= YEARS_FROM_AGE ? { ageUnit: "YEARS" } : {}) };
  };
  /** "6m F" is six months, "45 M" a man of 45. "6 m" alone could be either. */
  const letterM = () => {
    const m = line.rest.match(AGES.m);
    if (!m || !bare(m)) return null;
    const n = Number(m[1]);
    const after = line.rest.slice(m.index! + m[0].length);
    if (hasGender(`${line.rest.slice(0, m.index)}|${after}`) && n <= (/^\s?\/\s?[mf](?![a-z])/i.test(after) ? 23 : 36))
      return attempt(AGES.m, () => ({ age: m[1], ageUnit: "MONTHS" }));
    const isGender = m[2] === "M" || n >= 24;
    const end = m.index! + (isGender ? m[1].length : m[0].length);
    line.blank(m.index!, end);
    return { age: isGender ? bare(m)! : {}, end };
  };
  return (
    attempt(AGES.twelfths, (m) => (Number(m[1]) ? { age: m[1], ageUnit: m[2] === "12" ? "MONTHS" : "WEEKS" } : null)) ??
    attempt(AGES.yearsAndMonths, (m) => ageIn(numberOf(m), Number(m[3]))) ??
    attempt(AGES.years, (m) => ageIn(numberOf(m)), true) ??
    attempt(AGES.months, count("MONTHS", 216)) ??
    letterM() ??
    attempt(AGES.weeks, count("WEEKS", 104)) ??
    attempt(AGES.days, count("DAYS", 365)) ??
    attempt(AGES.beforeGender, bare) ??
    attempt(AGES.afterGender, bare) ??
    attempt(AGES.alone, bare)
  );
}

/** "R.K.", but not "34 y.o." or "3 d. F". */
const DOTTED =
  /(?<![A-Za-z.'/])(?!(?<=\d\s?)(?:[ymwd]\.\s?[mf](?![a-z.])|y\.\s?o(?![a-z])))([A-Za-z](?:\s?\.\s?[A-Za-z]){1,3})(?![A-Za-z'])(\.?)/i;
const SPACED = /(?<![A-Za-z.'/])([A-Za-z])\s([A-Za-z])(?:\s([A-Za-z]))?(?![A-Za-z.'/])/;
const TOGETHER = /(?<![A-Za-z.'])([A-Za-z]{2,3})(?![A-Za-z']|\.[A-Za-z])\.?/g;
const ONE_LETTER = /(?<![A-Za-z.'/])([A-Za-z])(?![A-Za-z'/]|\.[A-Za-z])\.?/;

/** Takes dotted initials out of the line. */
function takeDotted(line: Line, genders: Set<Gender>): string | null {
  const m = line.take(DOTTED, (m) => {
    const letters = m[1].replace(/[^a-z]/gi, "").toLowerCase();
    if (!CLINICAL.has(letters) || line.isLabelled(m)) return true;
    const isAlone = line.whole && line.isFirst(m) && !/[\p{L}\p{N}]/u.test(line.after(m));
    return letters.length === 2 && (isAlone || line.isExpected(m));
  });
  if (!m) return null;
  const letters = m[1].replace(/[^a-z]/gi, "");
  // "R.K. M 45": a last M or F without a dot is the gender, unless the gender is written elsewhere.
  if (letters.length < 3 || m[2] || !/\s[mf]$/i.test(m[1]) || hasGender(line.rest)) return letters;
  genders.add(genderOf(letters.slice(-1)));
  return letters.slice(0, -1);
}

/** Takes initials without dots: "RK", "rk", "R K", or one letter before the age ("S 34 F"). */
function takeLetters(line: Line, genders: Set<Gender>, isPatient: boolean): { letters?: string; unsure?: boolean } {
  const spaced = line.take(SPACED, (m) => !/^[mf]\s[mf]$/i.test(m[0]) && line.isPlaced(m));
  if (spaced) {
    const letters = spaced.slice(1).join("");
    if (letters.length < 3 || hasGender(line.rest)) return { letters };
    // "R K M 45": the last letter is the gender, unless the gender is written elsewhere.
    if (/[mf]$/i.test(letters)) {
      genders.add(genderOf(letters.slice(-1)));
      return { letters: letters.slice(0, -1) };
    }
    // "M R K 34" is a man called R.K., or M.R.K.
    return /^[mf]/i.test(letters) ? { unsure: true } : { letters };
  }
  for (const m of line.rest.matchAll(TOGETHER)) {
    const word = m[1].toLowerCase();
    const capitals = m[1] === m[1].toUpperCase();
    if (NOT_INITIALS.has(word) || !line.isPlaced(m)) continue;
    const isInitials = line.isLabelled(m)
      ? capitals || !SMALL_WORDS.has(word)
      : SMALL_WORDS.has(word)
        ? capitals && line.isExpected(m)
        : CLINICAL.has(word)
          ? word.length === 2 && line.isExpected(m)
          : // Three small letters with a vowel can be a word.
            capitals || word.length === 2 || !/[aeiou]/.test(word) || line.isExpected(m);
    if (!isInitials) continue;
    line.blank(m.index, m.index + m[0].length);
    return { letters: word };
  }
  const single = line.take(ONE_LETTER, (m) => {
    if (!isPatient || !line.isFirst(m) || /[mf]/i.test(m[1])) return false;
    // "A 34 year old man" names nobody.
    return !/[ai]/i.test(m[1]) || m[0].includes(".") || /^\s*,/.test(line.after(m));
  });
  return single ? { letters: single[1] } : {};
}

const UNKNOWN =
  /(?<![a-z])(?:age|dob|gender|sex|weight|wt)\s*[:=-]?\s*(?:is\s)?(?:not\s(?:known|available|recorded|given)|unknown|n\/?a)(?![a-z])/i;
const HOSPITAL_NUMBER =
  /(?<![a-z])(?:(?:opd|ipd|uhid|mrn|mrd|reg(?:n|istration|d)?|bed|ward|room|token)\.?\s*(?:no|number|id)?\.?\s*[:#-]?\s*(?=[a-z/-]*\d)[a-z0-9/-]+|(?:ip|op|cr|mr|id|file|case|hospital)\.?\s*(?:(?:no|number|id)\.?\s*[:#-]?\s*(?=[a-z/-]*\d)[a-z0-9/-]+|[:#-]?\s*\d{4,}))(?![a-z0-9])/i;
const RELATIVE = new RegExp(
  `${RELATION.source}(?:\\|+|[A-Za-z](?:\\s?\\.\\s?[A-Za-z])+\\.?|[A-Z]{1,3}\\.?)(?![A-Za-z])`,
);
const FULL_DATE =
  "\\d{1,2}\\s?[/.-]\\s?\\d{1,2}\\s?[/.-]\\s?(?:\\d{4}|\\d{2})|\\d{4}[/.-]\\d{1,2}[/.-]\\d{1,2}|" +
  "\\d{1,2}(?:st|nd|rd|th)?[\\s/.-]*(?:of\\s)?[a-z]{3,9}[\\s/.,'-]*(?:\\d{4}|\\d{2})|" +
  "[a-z]{3,9}\\s\\d{1,2}(?:st|nd|rd|th)?[\\s,]+\\d{4}";
const BORN = rx(
  "(?<![a-z])(?:d\\.?\\s?o\\.?\\s?b\\.?|date of birth|birth\\s?date|born(?:\\s(?:on|in))?|y\\.?o\\.?b\\.?|year of birth)" +
    `\\s*[:=-]?\\s*(${FULL_DATE}|\\d{4})(?![\\w/])`,
);
const BIRTH_DATE = rx(`(?<![\\w/.-])(${FULL_DATE}|(?:19|20)\\d{2})(?![\\w/-])`);
const WEIGHT_LABEL = "(?<![a-z])(?:body\\s)?(?:wt|weight|weighs?|weighing)(?![a-z])\\.?(?:\\s*is)?\\s*[:=-]?\\s*";
const KILOS = rx(
  `(?:${WEIGHT_LABEL})?(?<![\\d.])(\\d{1,3}(?:\\.\\d{1,2})?)\\s*(?:kgs?|kilos?|kilograms?)(?![a-z])\\.?`,
);
const LABELLED_WEIGHT = rx(
  `${WEIGHT_LABEL}(\\d{1,3}(?:\\.\\d{1,2})?)(?!\\d|\\.\\d|\\s?-\\s?\\d|\\s*(?:g|gms?|grams?|lbs?)(?![a-z]))`,
);
const GRAMS = rx(`(?:${WEIGHT_LABEL})?(?<![\\d.])(\\d{2,3}0)\\s*(?:g|gms?|grams?)(?![a-z])\\.?`);
/** "B/O Mrs S.K.": the title is the mother's. */
const BABY_OF = /(?<![a-z])(?:b\s?\/\s?o|baby\s+of)(?![a-z])\.?\s*(?:(?:mrs|ms|miss|smt)(?![a-z])\.?)?/i;
const TITLE = rx(`(?<![a-z.'])(${TITLES})(?![a-z'])\\.?`);
const A_GENDER = rx(`(?<![a-z.'])(${GENDER_WORDS}|transgender|trans|other)(?![a-z'])\\.?`);
const LAST_NUMBER = /(?<=[\s,;|])(?<!\d\s?[/.-]\s?)(\d{1,3}(?:\.\d{1,2})?)[\s.]*$/;

/** The weights, in kg, that a bare number after the age can be. */
function plausibleWeight({ age, ageUnit, dateOfBirth }: PatientLine, today: Date): [number, number] {
  const years = dateOfBirth
    ? today.getFullYear() - Number(dateOfBirth.slice(0, 4))
    : ageUnit === "YEARS"
      ? Number(age)
      : 0;
  // A child of whom the unit of the age is not known yet: months or years.
  if (!years && age && !ageUnit) return [2, 100];
  return years >= 15 ? [25, 200] : years ? [5, 100] : ageUnit === "MONTHS" ? [2, 20] : [0.5, 8];
}

/**
 * Reads the line. `next` is the rest of a longer message when only its start is read: what could be a dose or how
 * long something lasted is then not taken. `clear` is true when nothing is left over and nothing contradicts.
 */
function read(text: string, today: Date, next?: string, known?: string[]): { details: PatientLine; clear: boolean } {
  if (medicineFirst(text + (next ?? ""), { known })) return { details: {}, clear: false };
  const line = new Line(text, next);
  const details: PatientLine = {};
  const genders = new Set<Gender>();
  let clear = true;

  const { patient, relation } = namesIn(line.text, true, {});
  for (const name of [patient, relation]) if (name) line.blank(name.start, name.end);
  line.take(UNKNOWN, undefined, " ");
  while (line.take(HOSPITAL_NUMBER, undefined, " "));
  const whose = line.take(RELATIVE, undefined, " ")?.[0].toLowerCase() ?? "";

  const born = line.take(BORN);
  if (born) {
    const date = parseIndianDate(born[1], today);
    // "12/03/30" is 1930: nobody is born in the future.
    const isFuture = date && date > today.toISOString().slice(0, 10);
    if (date) details.dateOfBirth = isFuture ? `${Number(date.slice(0, 4)) - 100}${date.slice(4)}` : date;
    else clear = false;
  }
  const kilos = line.take(KILOS) ?? line.take(LABELLED_WEIGHT);
  const grams = !kilos && (BABY.test(text) || /\b(?:days?|weeks?)\b/i.test(text)) ? line.take(GRAMS) : null;
  if (kilos || grams) {
    const weight = kilos ? Number(kilos[1]) : Number(grams![1]) / 1000;
    if (weight >= 0.3 && weight <= 300) details.weightKg = String(weight);
    else clear = false;
  }
  line.take(BABY_OF, undefined, " ");

  let letters = patient ? null : takeDotted(line, genders);
  const title = line.take(TITLE, undefined, " ");
  const age = takeAge(line);
  if (age) {
    Object.assign(details, age.age);
    // "34 F R K": the letter straight after the age is the gender, unless the gender is written elsewhere.
    const beside = line.rest.slice(age.end).match(/^([\s,/.-]*)([mf])(?![a-z.'])/i);
    const at = age.end + (beside?.[1].length ?? 0);
    if (beside && !hasGender(`${line.rest.slice(0, at)}|${line.rest.slice(at + 1)}`)) {
      line.blank(at, at + 1);
      genders.add(genderOf(beside[2]));
    }
  } else if (!born && line.whole) {
    // "RK 12/03/1990 F": a date at least a year ago, where the age would be.
    const yearAgo = `${today.getFullYear() - 1}${today.toISOString().slice(4, 10)}`;
    const birthDate = (m: RegExpMatchArray) => {
      const date = parseIndianDate(m[1], today);
      return date && date >= "1900" && date <= yearAgo.slice(0, date.length) ? date : undefined;
    };
    const m = line.take(BIRTH_DATE, (m) => Boolean(birthDate(m)));
    if (m) details.dateOfBirth = birthDate(m);
  }
  if (!patient && !letters) {
    const isPatient = Boolean(age || details.dateOfBirth || genders.size || hasGender(line.rest));
    const found = takeLetters(line, genders, isPatient);
    letters = found.letters ?? null;
    if (found.unsure) clear = false;
  }
  // "MR 45 M": with no other initials, M.R. are the initials.
  if (title && !patient && !letters && /^(?:MR|MS|SRI)$/.test(title[0])) letters = title[1];
  else if (title) genders.add(genderOf(title[1]));
  const initials = patient?.initials ?? (letters && withDots(letters));
  if (initials) details.initials = initials;

  for (let m = line.take(A_GENDER); m; m = line.take(A_GENDER)) genders.add(genderOf(m[1]));
  // "Wife RK 34", "AK S/O RK 12": who the patient is tells the gender that is not written.
  if (!genders.size && (initials || details.age || details.dateOfBirth)) {
    const is = whose.match(/^[a-z]+/)?.[0] ?? text.match(PATIENT_IS)?.[1].toLowerCase() ?? "";
    if (is && `w d ${HER}`.split(" ").includes(is)) genders.add("FEMALE");
    if (is && `s ${HIS}`.split(" ").includes(is)) genders.add("MALE");
  }
  if (genders.size === 1) [details.gender] = genders;
  else if (genders.size) clear = false;

  line.rest = line.rest.replace(FILLER, (word) => " ".repeat(word.length));
  // "SK, 34, F, 60": a last bare number is the weight, when it fits the age.
  if (line.whole && !details.weightKg && (details.age || details.dateOfBirth)) {
    const [least, most] = plausibleWeight(details, today);
    const last = line.take(LAST_NUMBER, (m) => Number(m[1]) >= least && Number(m[1]) <= most);
    if (last) details.weightKg = String(Number(last[1]));
  }
  return { details, clear: clear && !/[\p{L}\p{N}]/u.test(line.rest) };
}

/** The patient as typed in one line. Only what is clearly there is returned; a full name comes back as initials. */
export function parsePatientLine(text: string, today = new Date(), known: string[] = []): PatientLine {
  return read(text, today, undefined, known).details;
}

/**
 * True when a short line holds only patient details, so the fixed reader above loses nothing.
 * "A.K. 24 M, nose bleed after flutifer" returns false.
 */
export function onlyPatientWords(text: string, known: string[] = []): boolean {
  return read(text, new Date(), undefined, known).clear;
}

/**
 * The patient's details at the start of a longer message, and where the rest begins: "A.K. 24 M, nose bleed after
 * Flutifer" gives A.K., 24 years, male, and the position of "nose".
 */
export function patientLead(
  text: string,
  today = new Date(),
  known: string[] = [],
): { details: PatientLine; end: number } {
  let best: { details: PatientLine; end: number } = { details: {}, end: 0 };
  // Every start is tried: "2 yrs 6" makes no sense, "2 yrs 6 months" does.
  for (const word of [...text.matchAll(/[^\s,;]+/g)].slice(0, 30)) {
    const end = word.index + word[0].length;
    const { details, clear } = read(text.slice(0, end), today, text.slice(end), known);
    if (clear && Object.keys(details).length) best = { details, end };
  }
  if (!best.end) return best;
  // A joining word belongs to what follows: "with rash".
  const lead = text.slice(0, best.end).replace(JOINING, "");
  return { details: best.details, end: lead.length + text.slice(lead.length).match(/^[\s,;:.-]*/)![0].length };
}
