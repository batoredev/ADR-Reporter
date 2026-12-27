// Several names for one illness or complaint, as doctors and patients write them: "T2DM", "sugar patient" and "Diabetes".
// Used only to compare what the AI made of some words with those words. Nothing is ever read from a short form here, for
// many of them mean two things.

/** Names of one thing. */
const SAME = [
  // Illnesses
  "t[12i]{1,2}\\s*dm|dm(?:\\s*(?:type)?\\s*[12i]{1,2})?|n?iddm|diabet\\w*(?:\\s+mellitus)?|(?:high|raised|has|have|having)\\s+(?:blood\\s+)?sugar|sugar\\s+(?:patient|problem|complaint|disease)|sugar(?=\\s+(?:since|for|tab\\w*|medic\\w*)|\\s*(?:,|&|and|\\/)\\s*(?:bp|pressure|thyroid|cholesterol)\\b)|^sugar$",
  "s?htn|hypertens\\w*|(?:high|raised|has|have|having)\\s+(?:bp|b\\.p\\.?|(?:blood\\s+)?pressure)|(?:bp|b\\.p\\.?|pressure)\\s+(?:patient|problem|complaint)|(?:bp|b\\.p\\.?|pressure)(?=\\s+(?:since|for|tab\\w*|medic\\w*)|\\s*(?:,|&|and|\\/)\\s*(?:sugar|thyroid|cholesterol)\\b)|^bp$",
  "ihd|cad|cahd|(?:isch(?:a)?emic|coronary)\\s+(?:heart|artery)\\s+disease",
  "mi|n?stemi|(?:myocardial|cardiac)\\s+infarct\\w*|heart\\s+attack",
  "cabg|(?:coronary|heart)\\s+(?:artery\\s+)?bypass(?:\\s+(?:graft\\w*|surgery))?|bypass\\s+surgery",
  "ptca|pci|(?:coronary\\s+)?(?:angioplasty|stent\\w*)",
  "chf|ccf|lvf|hfr?ef|hfpef|(?:congestive\\s+)?(?:heart|cardiac)\\s+failure",
  "af|a\\.?\\s*fib|atrial\\s+fib\\w*",
  "rhd|rheumatic\\s+heart(?:\\s+disease)?",
  "cva|stroke|cerebro\\s*vascular\\s+accident|paraly(?:sis|tic)\\s+(?:attack|stroke)|brain\\s+(?:attack|stroke)",
  "tb|e?ptb|tubercul\\w*|koch\\w*(?:['’]s)?",
  "epilep\\w*|(?:fits?|seizure|convuls\\w*)\\s+(?:disorder|disease|patient|problem)",
  "asthma\\w*|(?:br\\.?|b\\.?)\\s*asthma|ba",
  "copd|coad|chronic\\s+obstructive\\s+(?:pulmonary|airways?|lung)\\s+disease",
  "ckd|crf|esrd|chronic\\s+(?:kidney|renal)\\s+(?:disease|failure)|(?:kidney|renal)\\s+failure",
  "aki|arf|acute\\s+(?:kidney|renal)\\s+(?:injury|failure)",
  "d?cld|chronic\\s+liver\\s+disease|liver\\s+(?:disease|problem|failure)",
  "ra|rheumatoid(?:\\s+arthritis)?",
  "oa|osteo\\s*arthrit\\w*",
  "sle|lupus|systemic\\s+lupus(?:\\s+erythematosus)?",
  "hiv|pl?hiv|plha|rvd|retro\\s*viral\\s+(?:disease|positive)|aids",
  "gerd|gord|acid\\s+reflux|(?:gastro\\s*-?\\s*o?esophageal\\s+)?reflux(?:\\s+disease)?",
  "apd|acid\\s+peptic\\s+disease|acidity",
  "bph|(?:benign\\s+)?prostat\\w*\\s+(?:hyper\\w+|enlarge\\w+)|enlarged\\s+prostate",
  "dvt|deep\\s+vein\\s+thrombo\\w*",
  "pco[sd]|poly\\s*cystic\\s+ovar\\w*(?:\\s+(?:syndrome|disease))?",
  "uti|urinary\\s+(?:tract\\s+)?infection|urine\\s+infection",
  "urti|upper\\s+respiratory(?:\\s+tract)?\\s+infection",
  "lrti|lower\\s+respiratory(?:\\s+tract)?\\s+infection",
  "dlp|dyslipid\\w*|hyperlipid\\w*|(?:high|raised)\\s+(?:cholesterol|lipids?)|hypercholesterol\\w*",
  "ana?emi[ac]|ida|low\\s+(?:hb|ha?emoglobin)",
  // Complaints
  "sob|breathless\\w*|short(?:ness)?\\s+of\\s+breath|dyspno?ea|(?:difficulty|trouble|problem)\\s+(?:in\\s+|with\\s+)?breathing|breathing\\s+(?:difficulty|trouble|problem)",
  "urticari\\w*|hives|wheals|weals",
  "prurit\\w*|itch\\w*|khujli",
  "vomit\\w*|emesis|threw\\s+up|throwing\\s+up|ulti",
  "diarrho?ea\\w*|loose\\s+(?:motions?|stools?)",
  "dizz\\w*|giddi\\w*|light-?\\s*headed\\w*|chakkar",
  "fever\\w*|pyrexia\\w*|febrile|high\\s+temp\\w*|bukhar|jwaram",
  "swell\\w*|swollen|o?edema\\w*",
  "hypotens\\w*|low\\s+(?:bp|blood\\s+pressure)|(?:bp|blood\\s+pressure)\\s+(?:is\\s+|was\\s+)?low",
  "seizures?|fits?|convuls\\w*|gtcs",
  "loc|loss\\s+of\\s+consciousness|unconscious\\w*",
  "syncop\\w*|faint\\w*|passed\\s+out|black(?:ed)?\\s*-?\\s*out",
  "jaundice\\w*|icter\\w*",
  "loa|anorexia|(?:loss|lack)\\s+of\\s+appetite|no\\s+appetite",
  "constipat\\w*|no\\s+motions?|not\\s+pass(?:ed|ing)\\s+(?:stools?|motions?)",
  "drows\\w*|somnolen\\w*|sleepy|sleepiness",
  "sjs|stevens?\\s*-?\\s*johnson\\w*(?:\\s+syndrome)?",
];
/** A wider name, and the narrower ones that it is right for: cirrhosis is a liver disease, not the other way round. */
const WIDER: [wide: string, narrow: string][] = [
  ["(?:chronic\\s+)?liver\\s+disease|cld", "cirrho\\w*|d?cld"],
  ["heart\\s+disease|cardiac\\s+disease", "ihd|cad|rhd|mi|chf|ccf|heart\\s+attack|heart\\s+failure"],
  ["thyroid\\s+(?:disease|disorder|problem)", "h(?:ypo|yper)thyroid\\w*|thyroid"],
  ["(?:kidney|renal)\\s+disease", "ckd|crf|esrd|(?:kidney|renal)\\s+failure"],
];
const whole = (names: string) => new RegExp(`(?<![a-z\\d])(?:${names})(?![a-z\\d])`, "gi");
const NAMES = [...SAME.map((names) => [names, names]), ...WIDER].map(([a, b]) => ({ name: whole(a), said: whole(b) }));

/** Where a text says, in whatever words, what `name` says. */
export function saidInOtherWords(name: string, text: string): { start: number; end: number }[] {
  return NAMES.filter((n) => name.search(n.name) >= 0).flatMap((n) =>
    [...text.matchAll(n.said)].map((m) => ({ start: m.index, end: m.index + m[0].length })),
  );
}
const BESIDE_ILLNESS =
  /\b(?:nil|no|non|not|none|absent|negative|known|case|of|history|h\/o|k\/c\/o|since|for|patient|is|has|had|a|the|and|type|years?|yrs?|months?)\b|[^a-z]/gi;
/** Words that name an illness or a complaint and nothing else: "HTN: nil", "Non diabetic", "known case of T2DM". */
export function onlyIllness(text: string): boolean {
  const left = NAMES.reduce((rest, n) => rest.replace(n.name, " "), text);
  return left !== text && !left.replace(BESIDE_ILLNESS, "");
}
/** What is left of a name without the part that the list knows: "Type 2" of "Type 2 diabetes". */
export function besideKnownName(name: string, text: string): string | null {
  const known = NAMES.find((n) => name.search(n.name) >= 0 && text.search(n.said) >= 0);
  return known ? name.replace(known.name, " ") : null;
}
