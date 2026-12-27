/**
 * Words for a death that the rule in clear-statement.ts does not know: simple English ("patient expire yesterday"), what
 * is only done after one ("body handed over to relatives"), and other languages of India, in English letters and in their
 * own. They never record anything. They only raise "Did the patient die?", so a word too many costs one press of a
 * button, and a word missing here could leave a death out of the report.
 */

const PERSON = String.raw`(?:patient|pt|child|baby|infant|boy|girl|man|woman|lady|he|she)`;
/** "... and was revived": it came back, and the sentence ends there. Not "revived, but then", "not revived". */
const AND_REVIVED = String.raw`(?!(?:(?!\b(?:not|no|never)\b)[^.]){0,120}\b(?:revived|rosc|came\s+back|brought\s+back|resuscitated|restarted|returned|recovered)\b(?:(?!\b(?:but|again|then|later|not|no|till|until|gone)\b)[^.]){0,60}[.!]?\s*$)`;
const NOT_ABLE = String.raw`(?:can\s?not|can'?t|couldn'?t|didn'?t|not\s+able\s+to|unable\s+to|failed\s+to|never)`;
const A_MEDICINE = String.raw`(?:medicines?|medications?|tablets?|injections?|drugs?|capsules?|syrup|drip|infusion|vaccin\w+|taking|doses?|reactions?|allergy|treatment)`;
const KIN = String.raw`(?:his|her)\s+(?:father|mother|dad|mom|mum|husband|wife|brother|sister|uncle|aunt|grand\w+)`;
const DIED = String.raw`(?:died|expired|dead|passed\s+away)`;
/** What a living patient has or does no more: "no more in pain", "no more on oxygen", "no more vomiting". */
const NO_MORE_OF_IT = String.raw`(?:(?:in|on|under|with)\s+)?(?:(?:any|much|severe|the|that|iv|high[\s-]?flow)\s+)?(?:pain|distress|danger|discomfort|shock|need|isolation|oxygen|o2|ventilat(?:or|ion)|(?:\w+\s+)?support|steroids?|insulin|medicines?|medications?|treatment|drugs?|tablets?|antibiotics?|drip|dialysis|inotropes?|fluids?|fever|rash(?:es)?|itch(?:es|y)?|swelling|swollen|symptoms?|complaints?|cough|nausea(?:ted)?|breathless(?:ness)?|drowsy|dizzy|dizziness|febrile|feverish|unconscious|unwell|sick|ill|weak|weakness|tired|restless|irritable|confused|hypotensive|tachycardic|critical|serious|unstable|dependent|pale|icteric|cyanosed|allergic|symptomatic|admitted|hospitali[sz]ed|intubated|ventilated|sedated|interested|willing|able|allergic|a|an|than|has|have|had|takes?|needs?|feels?|wants?|uses?|eats?|gets?|complains?|requires?|episodes?|issues?|problems?|attacks?|doses?|reactions?|questions?|visits?|bleeds?|(?!follow|dur|morn|even|accord)\w+ing)\b`;
const ENGLISH = [
  // "Patient expire yesterday", "patient got expire". Not "will the patient die", "he may die", "patient expired drug".
  String.raw`(?<!\b(?:will|would|can|could|may|might|should|does|do|did|if)\s+(?:(?:the|this|our|a)\s+)?)\b${PERSON}\.?\s+(?:(?:is|was|has|had|been|got|get|then|later|also|suddenly|already)\s+){0,3}(?:die|expir(?:e|es|ing))\b(?!\s+(?:tablets?|medicines?|drugs?|injections?|strips?|syrup)\b)`,
  String.raw`\b(?:patient|pt)(?:'?s)?\s+expiry\b|\bexpiry\s+of\s+(?:(?:the|this|our)\s+)?(?:patient|pt|child|baby)\b`,
  String.raw`(?<!\b(?:foreign|whole)\s)\bbody\s+(?:of\s+(?:(?:the|this|our)\s+)?${PERSON}\s+)?(?:(?:is|was|has\s+been|had\s+been)\s+)?(?:handed|given|released|sent|received|collected|claimed|taken|packed)\s+(?:over\s+)?(?:(?:to|by|home|and)\b|for\s+(?:p\.?m\b|post|autopsy|burial|crem|funeral|last))|\bbody\s+(?:(?:is|was)\s+)?(?:shifted|kept|moved|preserved)\b(?!\s+(?:warm|dry|clean|cool|covered)\b)`,
  String.raw`\b(?:took|taken|collected|received|claimed)\s+(?:(?:the|his|her)\s+)?body(?=\s*(?:$|[.,;!]|(?:home|away|back|from|to|by|and|for|yesterday|today)\b))|\btook\s+(?:the|his|her)\s+body\b(?!\s+(?:temp|weight|scan|bath|wash)\w*)`,
  // "He is no more this morning", "no more on this earth": whatever follows, unless it is listed.
  String.raw`\b${PERSON}\.?(?:'s|\s+(?:is|was))?\s+(?:now\s+)?no\s+more\b(?!\s+${NO_MORE_OF_IT})`,
  String.raw`\b${PERSON}\s+no\s+more(?=\s*(?:$|[.,;!]|(?:sir|madam|now|as\s+of|since|from|with\s+us|among\w*\s+us|in\s+(?:this|our))\b|(?:at|on|by)\s+\d))|\b(?:patient|pt|case)\s+lost(?=\s*(?:$|[.,;!]|(?:in|at|on|after|during|despite)\b))|\bwe\s+(?:have\s+)?lost\s+(?:him|her)\b(?!\s+to\s+follow)|\blosing\s+(?:him|her|(?:the|this|our)\s+(?:patient|pt|child|baby))\b(?!\s+(?:to\s+follow|\w+))`,
  String.raw`\blast\s+rites\b|\bburial\b|\bburied\b(?!\s+(?:in|under)\s+(?:work|paper\w*)\b)|\bcondolences?\b|\bbereave\w*|\b(?:final|last|death|performed(?:\s+the)?)\s+rituals?\b|\b(?:became|become|left)\s+(?:a\s+)?widow\w*|\b(?:left|departed)\s+(?:from\s+)?(?:this|the)\s+(?:world|life)\b|\b${PERSON}\s+(?:(?:has|had)\s+)?departed(?=\s*(?:$|[.,;!]))|\blaid\s+to\s+rest\b|\beternal\s+(?:rest|sleep|peace)\b|\blifeless\b|(?<!\b(?:previous|past|prior|earlier|history\s+of|one)\s+)\bstill[\s-]?b(?:orn|irth)\b(?!\s+(?:in|during|with|at)\s+(?:(?:the|her|a|an)\s+)?(?:previous|past|prior|last|first|second|earlier|\d{4})\b)`,
  String.raw`\b(?:committed|completed|patient|pt)\s+suicide\b(?!\s+(?:attempt|risk|thought|idea)\w*)|\bkilled\s+(?:(?:the|this|our)\s+(?:patient|child|baby|man|woman)|himself|herself|(?:him|her)(?!\s+(?!(?:in|on|at|by|within|after|yesterday|today)\b)\w))\b|\bno\s+signs?\s+of\s+life\b`,
  // "Not survived", "cant save him", "not able to revive". Not "cannot save the form".
  String.raw`\b(?:not|${NOT_ABLE})\s+surviv(?:e|ed|ing)\b|\b${NOT_ABLE}\s+(?:revive|resuscitate|save\s+(?:him|her|them|(?:(?:the|this|our|his|her)\s+)?(?:patient|pt|child|baby|life)))\b|\b${PERSON}\s+(?:can\s?not|can'?t|couldn'?t)\s+be\s+(?:saved|revived)\b`,
  String.raw`\bcpr\b.{0,80}\b(?:no|not|nil|without|didn'?t|never)\s+(?:any\s+)?(?:respon\w*|reviv\w*|pulse|rosc|improv\w*|recover\w*|success\w*|work\w*|help\w*|c[oa]me\s+back|use)\b|\bno\s+rosc\b|\bflat[\s-]?lin(?:e|ed|ing)\b|\bstraight\s+line\s+(?:in|on)\s+(?:the\s+)?(?:ecg|monitor)\b|\basystole\b${AND_REVIVED}`,
  String.raw`(?<!\b(?:in|of|with|difficult\w*|trouble|fast|heavy|noisy|rapid|racing|pounding|irregular|abnormal|labou?red|mouth)\s+)\b(?:heart(?:\s?beat)?|breathing|pulse|respiration)\s+(?:(?:has|had|was|suddenly|also|completely)\s+){0,2}(?:stop|stopped|ceased)\b(?!\s+(?:rac|pound|flutter|hurt|pain|ach)\w*)${AND_REVIVED}|\bstopped\s+breathing\b(?!\s+(?:fast|hard|heav|quick|rapid|loud|through|normal|proper|so)\w*)${AND_REVIVED}|\bnot\s+breathing\b(?!\s+(?:well|proper|normal|easi|right|fast|comfort|good|diffic|prob|trouble|issue)\w*)${AND_REVIVED}|\bno\s+(?:pulse|heart\s?beat|breathing|respiration)(?=\s*(?:$|[.,;!]|(?:no|or|and|is|was|felt|found|palpable|present|seen|there|now|at|on|for|since|after|when|recorded)\b))${AND_REVIVED}|\bpulseless\b${AND_REVIVED}|(?<!\b(?:pedal|pedis|dorsalis|radial|peripheral|distal|femoral|tibial|popliteal|brachial|left|right|leg|arm|foot|limb)\s+)\bpulse\s+(?:(?:is|was)\s+)?(?:not\s+(?:palpable|felt|there|present)|absent|nil)\b${AND_REVIVED}`,
  String.raw`\bno\s+(?:use|effect|response|benefit)\s+(?:of|to|from|after|with|on)\s+(?:the\s+)?cpr\b|\bheart\s+rate\s+(?:\w+\s+){0,2}(?:zero|nil|0)\b(?!\s*[./]?\d)|\b(?:monitor|ecg)\b.{0,30}\bstraight\s+line\b`,
  // "Did not live through the night", "no longer living", "lost his battle", "all efforts were in vain".
  String.raw`\b(?:not|never|${NOT_ABLE})\s+(?:live|last|make\s+it|pull|come)\s+(?:through|beyond|past|the\s+(?:night|day)|till|until|long|to\s+see)\b|\bno\s+longer\s+(?:living|breathing|around|there)\b(?!\s+(?:with|at|near|alone|in\s+(?!this))\b)|\b(?:lost|losing)\s+(?:the|his|her|their|a)\s+(?:\w+\s+){0,2}(?:battle|fight|struggle)\b|\band\s+passed(?=\s*(?:$|[.,;!]))`,
  String.raw`\b(?:efforts?|attempts?|measures|resuscitation)\s+(?:\w+\s+){0,3}(?:in\s+vain|futile|fail(?:ed|ure)?|unsuccessful|not\s+successful|(?:of\s+)?no\s+(?:use|avail))\b|\blife\s+support\s+(?:(?:was|is)\s+)?(?:withdrawn|removed|stopped|switched\s+off|turned\s+off)\b|\bno\s+cardiac\s+activity\b|\bmet\s+(?:with\s+)?(?:his|her|an?|the)\s+(?:\w+\s+)?end\b|\bsuccumb\w*\b`,
  // "Never woke up", "could not be brought back", "took her life", "not in this world". Not "did not wake up till ten".
  String.raw`\bnever\s+(?:woke|got|wakes?)\s+up\b|\b(?:not|didn'?t)\s+(?:wake|woke|woken)\s+up(?=\s*(?:$|[.,;!]|(?:again|any\s?more|after)\b))|\b(?:not|${NOT_ABLE})\s+(?:be\s+)?(?:brought|bring)\s+(?:(?:him|her|(?:the\s+)?(?:patient|pt|child|baby))\s+)?back(?=\s*(?:$|[.,;!]|(?:to\s+life|alive)\b))`,
  String.raw`\b(?:took|taken|takes|claimed|cost|gave\s+up)\s+(?:(?:his|her|their|the\s+patient'?s?)\s+)?(?:own\s+)?life\b(?!\s+(?:insurance|sav|style|support|jacket)\w*)|\bnot?\s+(?:longer\s+)?in\s+(?:this|the)\s+world\b|\baway\s+from\s+us\b|\blost\s+the\s+(?:baby|child|patient)\b(?!'|\s+(?:to\s+follow|files?|records?|cards?|notes?|numbers?|details?|slips?|papers?|strips?|prescriptions?|weight)\b)|(?<!\b(?:fit|result|results)\s)\bdeclared\s+(?:at|on)\s+\d|\b(?:doctors?|dr|we|they)\s+(?:(?:have|has|had)\s+)?(?:gave|given)\s+up(?=\s*(?:$|[.,;!]|(?:on\s+(?:him|her)|hope)\b))|\b${PERSON}\s+(?:is|was)\s+finished(?=\s*(?:$|[.,;!]))`,
  // "He is gone". Not "the itching is gone", "patient has gone home".
  String.raw`\b${PERSON}\s+(?:(?:is|was|has|had|collapsed|suddenly|and|already|now)\s+){0,4}(?:gone(?=\s*(?:$|[.,;!]|(?:from\s+us|for\s?ever|sir|madam|now)\b))|dying\b(?!\s+(?:to|of\s+(?:thirst|hunger|itch\w*|boredom|laugh\w*))\b)|sank\b|sunk\b|sinking\b(?!\s+feeling))|\bpatients?\s+dying\b`,
  String.raw`(?<!\b(?:shelf|half|battery|quality\s+of)[\s-])\blife\s+(?:(?:is|was|has|had)\s+)?(?:gone|went|left|ended|over|lost)\b(?!\s+(?:back|on|well|normal)\b)|(?<!\bquality\s+of\s)\bli(?:fe|ves)\s+(?:is|was|were|has\s+been|had\s+been)\s+lost\b|\b(?:lost|loss\s+of)\s+(?:(?:a|one|the|human)\s+)?li(?:fe|ves)\b|\bperish(?:ed)?\b`,
  String.raw`\b(?:last|final)\s+breath\b|\bbreath\w*\s+(?:(?:his|her|their)\s+)?last\b|\b(?:eyes|sleep|slept|left|lost)\b.{0,15}\bfor\s?ever\b|\bpupils?\s+(?:(?:are|were|both|is)\s+)*fixed\b|\b${PERSON}\s+(?:\w+\s+)?slipped\s+away\b|\b(?:god|allah|jesus|lord)\s+(?:has\s+)?(?:took|taken|called)\s+(?:him|her)\b|\b(?:is|was|went|gone|returned)\s+(?:to|with)\s+god\b|\b(?:in|to|reached)\s+(?:the\s+)?heaven\b`,
  String.raw`\b${PERSON}\s+(?:(?:has|had)\s+)?(?:left|leaves?)\s+us\b|\b${PERSON}\s+(?:(?:is|was)\s+)?not\s+living\b(?!\s+(?:with|in|at|near|here|alone|together)\b)`,
  // "Gone case", "collapsed and no life", "cold and stiff", "inquest done", "pt exp at 3pm", and "died" spelt wrongly.
  String.raw`\bgone\s+case\b|\bend\s+of\s+life\b|\b(?:arrest\w*|collapsed)\b.{0,40}\bno\s+(?:recovery|life)\b|\b(?:has|had|have|is|was|found|with)\s+no\s+life(?=\s*(?:$|[.,;!]|(?:in|left|now|at|when)\b))|\b(?:cold|unresponsive|stiff)\s*(?:,|and|&)\s*(?:cold|stiff|blue|not\s+moving)\b|\brigor\s+mortis\b|\bashes\b|\bcremat\w*|\binquest\b`,
  String.raw`\b(?:patient|pt)\.?\s+exp\b\.?(?=\s*(?:$|[.,;!]|(?:at|on|in|by|today|yesterday|sir|due)\b|\d))|\b(?:${PERSON}\.?\s+(?:(?:is|was|has|had|got)\s+)?|^\s*)(?:ded|daed|deid|dide|deided|dyed|exprd|expird|expried|exipred|expierd|exparied)\b|^\s*expires?\s+(?:in|at|on|by|this|last)\s+(?:the\s+)?(?:early\s+)?(?:morning|afternoon|evening|night|noon|midnight)\b`,
  // "Killed my husband", "lost my father because of this drug", "PM done". Not "killed the pain", "at 9 pm".
  String.raw`\b(?:kill(?:ed|s)?\s+(?:my|our|his|her|their)|lost\s+(?:my|our))\s+(?:father|mother|dad|mom|mum|husband|wife|brother|sister|uncle|aunt|grand\w+|son|daughter|child|baby|kid|friend|patient)\b|\bthe\s+end\s+came\b|(?<!\d\s?)\bp\.?m\.?\s+(?:(?:is|was)\s+)?(?:done|planned|report|advised|awaited|pending|refused)\b`,
  // "DOA" is the date of admission on many papers here: only as a word of its own, or of the patient, and with no date.
  String.raw`^\s*doa\s*[.!]*$|\b(?:was|is|came|brought|declared|received|found|as|patient|pt|he|she)\s+doa\b(?!\s*(?:[:=/-]|on\b|is\b|and\s+dod\b|\d))`,
  // "His father died after the injection": the father can be the patient.
  String.raw`\b${KIN}\s+(?:(?!\bbefore\b)\w+\s+){0,3}?${DIED}\b(?:(?!\bbefore\b)[^.]){0,60}\b(?:after|from|due\s+to|because\s+of|by|with|following)\s+(?:\w+\s+){0,3}?${A_MEDICINE}\b|\b(?:after|from|due\s+to|because\s+of|following)\s+(?:\w+\s+){0,3}?${A_MEDICINE}\b[^.]{0,40}\b${KIN}\s+(?:\w+\s+){0,3}?${DIED}\b`,
  // "I lost him at 3 am", "the family lost her that night". Not "she lost her appetite", "lost him to follow up".
  String.raw`(?<!\b${PERSON}\s+(?:(?:has|had|then|also|suddenly|later)\s+){0,2})\blost\s+(?:him|her)(?=\s*(?:$|[.,;!]|\d|(?:at|in|on|that|this|last|after|during|despite|within|before|yesterday|today|tonight|due|because|from|for\s?ever|even|when|while|as|by|around|early|late|soon|suddenly|and|but|too|the\s+(?:same|next))\b))`,
  String.raw`\b(?:lost|losing)\s+(?:the|this|that|our|my|one|their|his|her)\s+(?:\w+\s+){0,2}(?:patient|pt|child|baby|son|daughter|girl|boy|man|woman|lady|infant|newborn|kid|person|gentleman|twin)\b(?!'|\s+(?:to\s+follow|files?|records?|cards?|notes?|numbers?|details?|slips?|papers?|strips?|prescriptions?|weight)\b)`,
  // "Cost him his life", "gone to the other side", "her remains were handed over", "pronounced him at 03:15".
  String.raw`\bcost(?:s|ed)?\s+(?:(?:him|her|them|(?:(?:the|this|our)\s+)?${PERSON})\s+)?(?:(?:his|her|their|the)\s+)?(?:own\s+)?li(?:fe|ves)\b|\b(?:ended|end)\s+(?:his|her|their)\s+(?:own\s+)?life\b|\bfatally\b`,
  String.raw`\b${PERSON}\s+(?:(?:has|had|have|is|was)\s+)?(?:passed|crossed|gone|went)\s+(?:over|beyond)(?=\s*(?:$|[.,;!]|(?:to\s+the\s+other|at|on|in|yesterday|today|last|this|peacefully|after|during)\b))|\b${PERSON}\s+(?:(?:has|had|have|is|was)\s+)?(?:gone|went|passed|crossed|left|moved\s+on)\s+(?:on\s+|over\s+|away\s+)?(?:to|for)\s+(?:(?:the|an)\s?other\s+(?:side|world)|(?:a|the)\s+better\s+(?:place|world))\b(?!\s+of\b)|\b(?:took|taken|snatched)\s+(?:him|her)\s+(?:away\s+)?from\s+us\b`,
  String.raw`\bmortal\s+remains\b|\b(?:handed|released|collected|received|sent|gave|given|took|taken|cremated|buried)\s+(?:over\s+)?(?:his|her|their|the)\s+remains\b|\b(?:his|her|their|the\s+${PERSON}'s)\s+remains\s+(?:were|was|are|have|had|handed|sent|given|released|taken)\b|\bembalm\w*`,
  String.raw`\b${PERSON}\s+(?:(?:was|is|got|has\s+been|had\s+been)\s+)killed\b|\b(?:proved|proven|turned|was|is|became|ended)\s+(?:(?:out|up|to\s+be|(?!potential|possib)\w+ly)\s+){0,2}(?:lethal|deadly)\b(?!\s+(?:doses?|if|when)\b)`,
  String.raw`\bpronounced\s+(?:him|her|(?:(?:the|this|our)\s+)?${PERSON}|at\s+\d+|on\s+\d+)\b(?!\s+(?:fit|stable|healthy|well|cured|fine|out|recovered|normal)\b)|\b(?:releas|hand|send|receiv|collect)\w*\s+(?:over\s+)?(?:(?:the|his|her)\s+)?(?:dead\s+)?body\b(?!\s+(?:temp|weight|scan|bath|wash|fluid|ache|part|sample)\w*)`,
  String.raw`\bbody\s+(?:(?:is|was|has\s+been|had\s+been)\s+)(?:released|handed|claimed|embalmed|cremated|buried)\b|\btod\b\s*[:\-]?\s*\d|^\s*killed\s+by\b|\b(?:his|her|the)\s+(?:end\s+came|heart\s+(?:\w+\s+)?gave\s+(?:up|out|way))\b|\b(?:he|she|patient|pt)\s+(?:was|is)\s+(?:already\s+)?gone\s+(?:before|by|when|within)\b|\bwife\s+is\s+(?:now\s+)?a\s+widow\b`,
  // "The baby was lost", "the patient is late now", "he lived only two hours", "her soul departed".
  String.raw`\b${PERSON}\s+(?:was|were|has\s+been|had\s+been)\s+(?:(?:both|also|sadly)\s+)?lost\b(?!\s+(?:to\s+follow|in|weight)\b)|\b${PERSON}\s+is\s+(?:now\s+)?late(?=\s*(?:$|[.,;!]|now\b))|\blate\s+(?:patient|mr|mrs|ms|shri|smt)\b|\bheavenly\b|\bom\s+shanti\b|\b(?:is|in)\s+mourning\b|\bdear\s+departed\b|\bsoul\s+(?:has\s+)?(?:departed|left)\b|\b${PERSON}\s+departed\b(?!\s+(?:for|home|from|to)\b)|\bwith\s+the\s+lord\b|\bnothing\s+could\s+(?:save|revive)\b`,
  String.raw`\b(?:lived|survived)\s+(?:(?:only|just|barely|hardly)\s+)?(?:for\s+)?(?:(?:only|just|another|about)\s+)?(?:a\s+few|\d+|one|two|three|four|five|six|half\s+an?|an?)\s+(?:more\s+)?(?:hours?|hrs?|days?|minutes?|mins?)\b|\balive\s+(?:only\s+)?(?:until|till|for)\b|\bnot\s+live\b(?!\s+(?:with|in|at|near|alone|here|there|far|vaccine)\b)|\bcpr\s+(?:was\s+|had\s+been\s+)?(?:stopped|ended|terminated|abandoned|called\s+off)\b|\b(?:could|can|did)\s+not\s+(?:revive|resuscitate)\b|\b(?:gave|given|give)\s+(?:the|his|her)\s+(?:dead\s+)?body\s+(?:back\s+)?to\b|^\s*gone\s+at\s+\d|\bexp\.?\s+(?:on|at)\b.*\b(?:am|icu|ward|hospital|night|morning)\b`,
  String.raw`\bnever\s+(?:regained\s+consciousness|came\s+home)\b|\bventilator\s+(?:was\s+|is\s+|has\s+been\s+)?switched\s+off\b|\b(?:off|stop\w*|withdr\w+|remov\w+)\s+(?:the\s+)?life\s+support\b|\b(?:agreed|decided|asked|consent\w*)\s+to\s+(?:stop|withdraw|remove|switch\s+off)\s+(?:the\s+)?(?:ventilator|(?:life\s+)?support|treatment)\b|\bcpr\b.{0,20}\bin\s+vain\b|\b(?:monitor|ecg|line|trace)\s+(?:went|was|is|showed)\s+(?:a\s+)?flat\b|\biud\s+at\s+\d+\s*(?:weeks|wks)\b|\bsurvived\b[^.;]{0,30}\bbut\b[^.;]{0,30}\bnot\b|\b(?:came|arrived|reached|brought)\s+too\s+late\b`,
  String.raw`\b(?:his|her|their|(?:the\s+)?patient's)\s+passing\b(?!\s+(?:out|urine|stools?|motion|wind|gas|of|blood)\b)|\bgave\s+up\s+the\s+fight\b|\bcpr\b.{0,40}\bdeclared\b|\bresus\s+(?:was\s+)?(?:unsuccessful|failed|not\s+successful)\b|\b(?:almighty|god)\s+(?:has\s+)?called\b|\b(?:he|she|patient|pt)\s+(?:finally\s+|at\s+last\s+)?gave\s+up(?=\s*(?:$|[.,;!]))|\bcoma\b[^.;]{0,40}\bnever\b|\b(?:patient|pt)\s+expd\b|\b(?:family|children|kids|sons?|daughters?|relatives)\s+(?:have\s+|has\s+|had\s+)?lost\s+(?:their|his|her)\s+(?:\w+\s+)?(?:father|mother|dad|mom|mum|husband|wife|brother|sister|son|daughter|child|baby|grand\w+|only)\b|\b(?:we|i|have|has)\s+lost\s+a\s+(?:patient|pt|child|baby)\b|\bbody\s+is\s+(?:(?:still\s+)?with\s+(?:the\s+)?(?:police|family|relatives|hospital)|at\s+(?:the\s+)?(?:hospital|home))\b`,
  // "The patient did die, however."
  String.raw`(?<!\b(?:how|why|when|where|if|whether|strips?|tab(?:let)?s?|medicines?|drugs?|syrup|batch|pack|box|injections?|bottle|it)\s+)\b(?:did|does)\s+(?:(?:indeed|actually|really|then|later|finally|eventually|sadly|unfortunately|in\s+fact)\s+)?(?:die|expire|pass\s+away|succumb)\b`,
];

/** Hindi for "father", "wife". Not a son or daughter: the parent may be the one who reports. */
const RELATIVE_HI = String.raw`(?:pita|papa|baap|maa|mata|mummy|ammi|abbu|pati|patni|biwi|bhai|beha?n|bahan|dada|dadi|nana|nani|chacha|saas|sasur)`;
/** Hindi and Urdu "went", "became": "mar gaya", "mar gyi", "expire ho gya". */
const WENT = String.raw`(?:g[ae]?y[aeiou]\w{0,2}|gai|gae|chu[ck]k?\w+)`;
const BECAME = String.raw`\s*(?:ho|hu[aie]|hui|hog[ae]?y\w+|hogai)\b`;
const PATIENT_HI = String.raw`(?:patient|pt|pes?ha?nt|mar[ie]e?[zj]|rogi|rugna|dardi|baccha|bachcha)`;
const PERSON_HI = String.raw`(?:${PATIENT_HI}|woh?|vo|ve|unhone|he|she)`;
const EXPIRE = String.raw`(?:e?xpir[ey]?d?|expaa?ir\w*|expier\w*)`;
const NOT_HI = String.raw`nah[ie]e?n?`;
/** "Saans ruk gayi thi, CPR ke baad wapas aa gayi": it came back, and the sentence ends there. */
const AND_BACK = String.raw`(?!(?:(?!\bnah)[^.]){0,100}\b(?:[wv]aa?pas|phir\s+se|fir\s+se|dobara)\s+(?:aa?|chal|shuru|start|la?u?o?t|normal)(?:(?!\b(?:nah\w*|band|ruk|tham|phir|fir|lekin|par|magar|but|mar)\b)[^.]){0,40}[.!]?\s*$)`;
const IN_ENGLISH_LETTERS = [
  // Hindi, Urdu, Punjabi, Gujarati, Bengali, Marathi. "Mrityunjay" is a name, "Mrit Sanjeevani" a medicine.
  String.raw`\bmr[iu]th?(?:y?uh?|yuvu|ak?|ha|i)?\b(?!\s*san[jg])|\bm[iu]rth?yuh?\b|\bmr[iu]th?[ay]?\s?(?:deh|shar[ie]+r)\w*`,
  String.raw`\b(?:maut|mauth)\b|\bmou?t${BECAME}`,
  String.raw`\bmar+[aei]?\s*${WENT}\b|\bmar[ae]\s+g[ae](?:l\w+|ch?h?\w+)\b|\bmari\s*ga?l[ae]\b|\bmore\s+ge(?:che\w*|lo|len)\b`,
  // "Mara hua mila", "patient mara". Not worms that were found dead.
  String.raw`\bmar[aei]\s+(?:hu\w+|mil[aei]|pa(?:ya|ye|yi|da|di))\b(?!\s+(?:keed|kid[ae]|machh|chuh|skin|insect)\w*)|\b${PATIENT_HI}\s+mar[aei]\b|\bmurda\w*\b`,
  String.raw`\b${EXPIRE}${BECAME}|\bdeath${BECAME}`,
  String.raw`\bdeha?a?nt\w*|\bdeha+[bv]a?saa?n\b|\bnidhan\w*|\bavsaa?n\b|\bs[wv]arg\w*\s?[wv]aa?s\w*|\bswarg\s+(?:sidh|chal|ga)\w+|\b(?:par|dev)\s?lok\b`,
  String.raw`\bgu[zj]a?ri?\s+${WENT}\b|\bchal\s+[bv]as[aei]\b|\bdam\s+to[dr]\w*|\bint[aei]?[qk]h?aa?l\b|\bwafaa?t\b|\bf(?:au|ou|o)t${BECAME}`,
  String.raw`\bjaa?n\s+(?:chali|nikal|${WENT})|\b(?:zinda|jinda|jeevit|jivit)\s+nah\w+|\bduniya\s+(?:me\w*\s+nah\w+|se\s+(?:chal|ja|ga|[wv]ida)\w*|(?:ko\s+)?chh?o[dr]\w*)`,
  String.raw`\b${PERSON_HI}\s+(?:ab\s+)?${NOT_HI}\s+rah[aei]\b`,
  String.raw`\b${NOT_HI}\s+ba[ct]?ch?h?(?:[aei]|\s+(?:pa|sa[ck])\w*)\b|\bba[ct]?ch?h?a?(?:y[aei])?\s+${NOT_HI}\s+(?:ja\s+)?(?:pa|sa[ck])\w*|\bsurviv\w*\s+(?:kar\s+)?nah\w*`,
  String.raw`\b${PATIENT_HI}\s+(?:off|poo?r[aei]|pur[aei]|thand[aei])(?:${BECAME}|\s+pa[dr]\b)|\b${PERSON_HI}\s+(?:(?:bhi|ab|to|phir)\s+)?khat\w+${BECAME}`,
  String.raw`\b(?:${PATIENT_HI}|te|ti|to|tyan?che?)\s+va+ra?l[aei]t?\b|\bdev\s?aa?dn?y\w*|\b(?:${PATIENT_HI})\s+gel[aei]\b`,
  // The breath or the heart stopped.
  String.raw`\b(?:saa?n?s\w{0,4}|s[hw]+aa?s|dha?dkan\w*|heart(?:\s?beat)?|dil|na[bv][zj]|na[dr]i|pulse)\s+(?:(?:bhi|hi|ekdam|ekdum|achanak|poori|puri|bilkul)\s+){0,2}(?:bandh?|ruk|tham|fail)(?:${BECAME}|\s*${WENT}\b)${AND_BACK}|\bshwas\s+(?:thamb|bondh)\w+`,
  // The body, and what is done with it. "Lash" alone is of the eye.
  String.raw`\blaash\w*|\blash\s+(?:ko|ghar|parivar|mil|le|bhej|de|saunp|aay)\w*|\bsha[vb]a?\b|\bma[iy]+y?at\b|\bjana+[zj]a\b|\bkaf[ae]?n\b|\bdafa?n\w*|\bsha?mshaa?n\w*|\bkabr\w*`,
  String.raw`\banti[mn]\s+(?:sans?ka+r\w*|samsk\w*|vidhi|yatr\w*|kri[yi]\w*|darshan\w*|saa?ns\w*|s[hw]+aa?s)|\bdaa?h\s+sans?k\w+|\banth?y\w*\s?(?:sans?k|samsk|kri|vidhi|esti|eshti)\w*|\ba+kh[ia]?ri\s+saa?ns\w*`,
  String.raw`(?<!\b(?:foreign|whole|puri|poori|pure|sari)\s)\bbody\s+(?:(?:ko|ghar\w*|pari?[vw]aa?r\w*|pari?jan\w*|rish?te\w*|family|relatives?|waa?lon|unke|uske|unko)\s+){0,4}(?:bhej|bhij|de\s+d|di\b|diya|sau?a?np|so[mn]p|le\s+(?:ga|ja)|mil[aei]?\b)\w*`,
  // "Bhagwan ko pyare ho gaye", "patient upar chala gaya". Not "BP upar chala gaya".
  String.raw`\b(?:bhagwaa?n|allah|khuda|ishwar|prabhu|rabb?|upar\s?wale)\s+(?:ko\s+p[iy]+[ay]*r\w+|ke\s+(?:paa?s|ghar|charan\w*)\s+(?:chal|ga|ja|pahu)\w*|ne\s+(?:bula|utha)\w*)|\b${PERSON_HI}\s+(?:(?:bhi|ab|to|phir)\s+)?u+p+ar\s+(?:chal\w*\s+g|ga[iey]|pahu)\w*|\bh[au]m\w*\s+bee?ch\b[^.]{0,12}\bnah\w*|\bcpr\b.{0,80}\b(?:(?:fa[iy]?a?da|asar|response|kaam)\s+nah\w*|nah\w*\s+(?:aa|ay|bach|laut|uth)\w*)|\bhamesha\s+ke\s+liye\s+(?:chal|so|chh?o[dr])\w*|\b(?:chal\w*|so|chh?o[dr]\w*)\s+g\w+\s+hamesha\b|\b(?:${PATIENT_HI}|unhe\w*|un|us|use)\s+(?:ko\s+)?(?:hum\w*\s+(?:ne\s+)?)?kho\s+(?:di|ba)\w+|\b${PATIENT_HI}\s+ab\s+${NOT_HI}\s+(?:hai|hain|he)(?=\s*(?:$|[.,;!]))`,
  String.raw`\bpraa?n\w*\s+(?:nikal|chh?u?oo?t|tyag|ud|pakh|chal|ga[iey]|gay|gel|har)\w*`,
  // "Chala gaya duniya se", "mummy nahi rahi", "patient ki mout", "off ho gaya patient", and what is done days later.
  String.raw`\b(?:chal\w*|ga[iey]\w*|[wv]ida)\s+(?:\w+\s+){0,2}duniya\s+se\b|\baa?n?kh\w*\s+(?:ba+nd|moo?nd)\b.{0,25}\bhamesha\b|\bhamesha\b.{0,25}\baa?n?kh\w*\s+(?:ba+nd|moo?nd)\b|\b(?:off|khat\w+)${BECAME}\s+(?:${WENT}\s+)?${PATIENT_HI}\b|\b${PATIENT_HI}\s+khat\w+(?=\s*(?:$|[.,;!]))|\b${RELATIVE_HI}(?:\s?ji)?\s+(?:ab\s+)?${NOT_HI}\s+rah[aei]\b|\bk[ia]\s+mou?t\b|\bdeth\b`,
  // "Injection ne maar diya", but not "nurse ne injection maar diya", which only says that it was given.
  String.raw`\b(?:injection|dawaa?i?|davaa?i?|goli|tablet|medicine|drug|reaction|isi?|usi?)\s+ne\s+(?:(?:use|usko|unko|unhe|patient|mar[ie]e?[zj]|ko|hi)\s+){0,3}maa?r\s+(?:di|da+l)\w*|\bjaa?n\s+(?:le\s*l\w+|ga[nw]+a\w*|se\s+ha+th|de\s+d\w+)|\bda+m\s+nikal\w*|\bsaa?n?s\w*\s+(?:chh?o[dr]\s+(?:di|ga)\w*|t(?:u|oo)t\s*g\w+)|\b(?:wo|woh|vo|ve)\s+(?:ab\s+)?${NOT_HI}\s+(?:hai|hain|he)\s+(?:ham\w*|is\s+duniya)\b`,
  String.raw`\b${EXPIRE}\s+aa?[dg]\w+|\bdeath\s+aa?[dg]\w+|\bsath?t?h?o+[dg]\w+|\b(?:appa|amma|ajja|ajji|patient|rogi|avaru|avanu|avalu|magu)\s+hogi?\s?bi[td]\w+|\b(?:aai|baba|vadil|aaji|ajoba)\s+gel[aei]\b|\b(?:to|ti|te)\s+gel[aei]t?(?=\s*(?:$|[.,;!]))`,
  String.raw`\bchita\s+(?:jal|ko|par|pe)\w*|\bt[ei]r[ae]?h?[vw][ie]+n?\b|\ba+sthi(?:yan|yaa?n)?\s+(?:visarj|[bv]isar|chun|pravah)\w*|\bshok\s?sabha\b|\bshraa?ddh?a?\b`,
  // Kannada and Tulu.
  String.raw`\bsath?t?h?u\s*ho[dg]\w+|\bsatt(?:h?idd?\w+|h?a?r?u|al?u|anu|a\s+ho\w+)\b|\bth?(?:ee|i)r[iu]?\s?(?:ko[nl]?n?d|ho[dg])\w+|\bsaa?vu\b|\bsaavi\w+|\bsaa?v(?:u\s?|an|ann)app\w+|\b(?:jeeva|prana)\s+(?:ho[dgy]\w+|bit\w+)|\busiru\s+(?:nint|hoy|hog|nill)\w*|\b(?:avaru|avanu|avalu|rogi|patient)\s+inn?illa\b|\bbaduk\w*il+a\b|\bbody\s?(?:na|nu|annu|yannu)?\s+mane\s?\w*\s+(?:kal|kott)\w+|\bulis\w*\s*(?:aa?ga|sadhya)\w*il+a\b`,
  String.raw`\bmaran\s+(?:paa?v|zh?al|jhal)\w*|\bmarana(?:m\w*|\s?hon\w+|pp?\w+|v\w+)?\b`,
  // Malayalam, Tamil, Telugu. "Irandu" is two, "Sethu" a name.
  String.raw`\bmari[ct]+hu\w*|\ban[dt]h?ari[ct]+hu\w*|\b[ie]ran(?:th|dh)(?:[ai]\w+|ut\w+|u(?:\s+(?:vit|po)\w+|(?=\s*(?:$|[.,;!]))))|\bset+h?u\s*po\w+|\bset+hut+\w+|\bkaa?lam\s?aa?n\w+|\buyir\s?ila\w+`,
  String.raw`\bch?hani\s?po\w+|\bchachi\s?po\w+|\bmarani[mn]?ch\w+|\bkannu\s?moo?s\w+`,
  String.raw`\bs[hw]+aa?sam\s+(?:nila|ninn)\w*|\bjeevan\s+(?:poy|nasht)\w*|\bmoo?ch+u\s+(?:nin|adang)\w*|\buyir\s*(?:poch|poy|poi|pirin)\w+|\bthavari(?:t+\w+|\s*vit+\w+)|\bkaa?lam\s*(?:che[iy]th?|ches)\w+|\boo?piri\s+aag\w+|\bgunde\s+aag\w+|\braksha?p+et\w*il+a\b|\brakshik\w*\s+\w*il+a\b|\buda[ln]\w*\s.{0,30}\boppada\w*|\bpraa?na(?:m|a?lu)\s+(?:poy|kolpo|vid|vadil)\w+|\bb(?:r)?ath?a?ka?ledu\b`,
];

/**
 * What is certainly no death of this patient, taken out before the search: the fear of it, "hunger has died", "the
 * medicine has expired" at the beginning of a sentence, "nobody died" as all that is said. Not "dawai se expire ho
 * gaya", which says that the medicine was the cause; "pehle se" is "already".
 */
const HARMLESS = new RegExp(
  [
    String.raw`\b(?:maut|mauth|mr[iu]th?y?uh?|marana?|saa?vina)\s*(?:k[aei]|chi|cha|r)?\s*(?:dar+|khau?f|kha?tra|bha?ya?m?|bhee?ti|bhoy|bayam)\b`,
    String.raw`\bmrit(?:h)?yu(?:r|chi)\s+(?:bhoy|bhiti)\b`,
    String.raw`\b(?:bh(?:oo?|u)kh?|pyaa?s|nee?nd|battery|phone|kee?d[aeo]\w*|machh?ar|chuh[ae])\s+mar[ie]?\s*${WENT}\b`,
    String.raw`^\s*(?:(?:patient|pt|mar[ie]e?[zj]|us|un)\s*k[iae]\s+)?(?:(?:the|yeh?|woh?|yah|purani|wali)\s+){0,2}(?:dawaa?i?|davaa?i?|dawaiyan|(?:ou|au|o)shadh\w*|maa?tre\w*|gulige\w*|marunnu|marundhu|mandu\w*|goli(?:yan)?|medicines?|drugs?|tab(?:let)?s?|cap(?:sule)?s?|strips?|syrup|injections?|batch|pack(?:et)?|box|bottle)\s+(?:(?:to|bhi|already|pehle(?:\s+(?:se|hi))?|hi)\s+){0,3}${EXPIRE}\s*(?:ho|hu|aa?[dg])(?!.*\b${PATIENT_HI}\s*[.!]*\s*$)`,
    String.raw`^\s*(?:(?:${PATIENT_HI}|kisi|us|un)\s*k[iaeo]\s+)?(?:maut|mr[iu]th?yu?|death)\s+${NOT_HI}\s+hu[iae]\s*(?:hai|thi|tha)?\s*[.!]*$`,
  ].join("|"),
  "g",
);
/**
 * "Patient ke pita ki maut", "patient ke pati guzar gaye": the relative stands right before the word. Not "uske pita",
 * "his father": he may be the patient, when a relative or a neighbour tells it.
 */
const HIS_RELATIVE = new RegExp(
  String.raw`\b${PATIENT_HI}\s+k[ei]\s+${RELATIVE_HI}\s?(?:ji)?\s+(?:k[ia]\s+(?:maut|mr[iu]th?yu?|deha?a?nt|nidhan|death|int[aei]?[qk]h?aa?l)\b|(?:mar|gu[zj]a?r|chal\s+bas[aei])\b)`,
  "g",
);
const RELATIVES = new RegExp(String.raw`\b${RELATIVE_HI}(?:ji)?\b`, "g");
/** "His brother told us": then the dead may be the patient. */
const TOLD = /\b(?:bata\w*|bol[aei]\w*|kah[aei]\w*|kehn\w*|suna\w*|inform\w*|told|said|says)\b/;
/** "Injection ke baad expire ho gaya": it happened after it, or because of it, so it is not the date on the pack. */
const AFTER_IT =
  /(?<!\bpehle\s)\bse\b|\b(?:baa?d|after|lete|lagte|khate|lene|khane|lagane|dene|raat|subah|shaam|baje)\b/;

/** In the letters of each language, with the beginnings that stand for all endings. */
const PATIENT_OWN = "(?:मरीज|मरीज़|रोगी|पेशेंट|पेशन्ट|रुग्ण)";
/** "सांस रुक गई थी, सीपीआर के बाद वापस आ गई": the same as AND_BACK. */
const AND_BACK_OWN =
  "(?!(?:(?!नहीं)[^.।]){0,100}(?:वापस|फिर\\s*से|दोबारा)\\s*(?:आ|चल|शुरू|लौट)(?:(?!नहीं|बंद|रुक|थम|फिर|लेकिन|पर\\s|मगर|मर)[^.।]){0,40}[.।!]?\\s*$)";
const IN_OWN_LETTERS = [
  // Devanagari (Hindi, Marathi, Konkani). Not the name Mrityunjay, nor Mrit Sanjeevani, a medicine.
  "मृत्यु(?!ं|न्ज|ञ्ज)|मृत्यू|मृत(?!्यु|्यू|\\s*सं|\\s*सञ्|\\s*सन्)|मौत|मर\\s*(?:गय|गई|गए|गया|चुक)|निधन|देहांत|देहान्त|देहावसान|स्वर्गवास|अवसान|गु(?:ज|ज़)र\\s*(?:ग|चु)|चल\\s*बस|दम\\s*तोड|दम\\s*तोड़|इंतकाल|इंतक़ाल|वफात|वफ़ात|जान\\s*(?:चली|गई)|(?:एक्सपायर|डेथ|डेड|ऑफ)\\s*(?:हो|हु)|(?:मरीज|मरीज़|रोगी|पेशेंट|वह|वो|वे)\\s*(?:अब\\s*)?नहीं\\s*रह|नहीं\\s*(?:रहे|बचा|बची|बचे)|वारल|दगावल",
  "मर[ाेी]\\s*हु|मुर्दा|लाश|शव(?!ासन|ास\\s*न)|मय्यत|मैयत|मयत|जनाज|कफन|कफ़न|दफन|दफ़न|श्मशान|(?:अंतिम|अन्तिम|आखिरी|आख़िरी)\\s*(?:संस्कार|क्रिया|यात्रा|दर्शन|विधि|सांस|साँस|श्वास)|दाह\\s*संस्कार|अंत्य\\s*(?:सं|वि|क्रि|या)|अंत्येष्टि|पोस्ट\\s*मार्टम|परलोक|देवाज्ञा|जान\\s*(?:ले\\s*ल|गंवा|गँवा|गवा|निकल)|दम\\s*निकल|(?:दवा|दवाई|इंजेक्शन|गोली)\\s*ने\\s*(?:उसे\\s*|उसको\\s*|उन्हें\\s*)?मार|(?:सांस|साँस)\\s*(?:छोड\\s*दी|छोड़\\s*दी|टूट\\s*ग)|(?:आई|बाबा|वडील)\\s*गेल|चिता\\s*(?:जल|को|पर)|तेरहवी|तेरहवीं|अस्थि\\s*(?:विस|चु)|शोक\\s*सभा",
  `(?:सांस|साँस|सांसें|साँसें|श्वास|धड़कन|धड़कन|धडकन|दिल|हार्ट|नब्ज|नब्ज़|हृदय)\\s*(?:भी\\s*)?(?:(?:बंद|बन्द|फेल|फ़ेल)\\s*(?:हो|हु|पड)|(?:रुक|थम)\\s*(?:ग|चु)|थांब)${AND_BACK_OWN}`,
  `(?:बॉडी|बाडी)\\s*(?:(?:को|घर|परिजन\\S*|परिवार|घरवाल\\S*|रिश्तेदार\\S*)\\s*){0,4}(?:भेज|दे\\s*द|सौंप|सौप|ले\\s*ग)|(?:${PATIENT_OWN}|वह|वो)\\s*(?:खत्म|ख़त्म|ठंडा|पूरा|पूरी|पूरे)\\s*(?:हो|पड)|${PATIENT_OWN}\\s*(?:मरा|मरी|मरे|गेला|गेली|गेले)(?![\\p{L}\\p{M}])`,
  "(?:भगवान|अल्लाह|ईश्वर|ऊपर\\s*वाले)\\s*(?:को\\s*प्या|के\\s*पास\\s*(?:चल|ग)|ने\\s*(?:बुला|उठा))|(?:मरीज|मरीज़|रोगी|पेशेंट|वह|वो)\\s*(?:ऊपर|उपर)\\s*चल|प्राण\\s*(?:निकल|छूट|छुट|त्याग|चल|गए|गये|गेल|पखे|सोड)|हमारे\\s*बीच\\s*(?:अब\\s*)?नहीं|(?:जीवित|जिंदा|ज़िंदा|जिन्दा)\\s*नहीं|दुनिया\\s*(?:छोड|छोड़|से\\s*(?:चल|जा|ग|विदा)|में\\s*नहीं)|बचाया\\s*नहीं|बचा\\s*नहीं\\s*(?:पा|सक)",
  "মৃত|মারা\\s*(?:গ|যা)|মরে\\s*গ|প্ৰয়াত|প্রয়াত|মৰি|ঢুকা|লাশ|শবদ|দেহাবসান|পরলোক|প্রাণ\\s*(?:গে|হার)|শেষ\\s*(?:নিঃশ্বাস|নিশ্বাস|কৃত্য)|(?:রোগী|উনি|তিনি)\\s*আর\\s*নেই|শ্বাস\\s*বন্ধ\\s*হয়ে\\s*গ|সৎকার", // Bengali, Assamese
  "મૃત(?!સં)|મોત|મરી\\s*ગ|અવસાન|ગુજરી\\s*ગ|નિધન|લાશ|શબ(?!્દ)|અંતિમ\\s*(?:સં|વિધિ|ક્રિ)|દેહાંત|સ્વર્ગવાસ|દેવલોક|શ્વાસ\\s*બંધ\\s*થ|પ્રાણ\\s*(?:છૂ|ગ|નીક)", // Gujarati
  "ਮੌਤ|ਮਰ\\s*ਗ|ਮ੍ਰਿਤ|ਦੇਹਾਂਤ|ਗੁਜ਼ਰ\\s*ਗ|ਗੁਜਰ\\s*ਗ|ਲਾਸ਼|(?:ਅੰਤਿਮ|ਅੰਤਮ)\\s*ਸੰਸ|ਸਸਕਾਰ|ਚਲਾਣ|ਚੱਲ\\s*ਵਸ|ਜਾਨ\\s*(?:ਚਲੀ|ਨਿਕਲ)|ਚਲ\\s*ਵਸ|ਸਾਹ\\s*(?:ਬੰਦ|ਰੁਕ)\\s*(?:ਹੋ\\s*)?ਗ", // Punjabi
  "ମୃତ|ମରି\\s*ଗ|ପରଲୋକ|ଦେହାନ୍ତ|ଶବ(?!୍ଦ)|ପ୍ରାଣ\\s*(?:ହରା|ଗଲା|ଚାଲି)|ଅନ୍ତିମ\\s*ସଂ|ଶ୍ୱାସ\\s*ବନ୍ଦ\\s*ହୋ", // Odia
  "ಮರಣ|ಮೃತ(?!ಸಂ|್ಯುಂ)|ಸಾವು|ಸಾವ(?:ನ್ನ|ಿ)|ಸತ್ತ|ನಿಧನ|ತೀರಿ\\s*(?:ಕೊಂಡ|ಹೋ)|ತೀರಿಕೊಂಡ|ಎಕ್ಸ್ಪೈರ್|ಡೆತ್|ಶವ(?!ರ್)|ಹೆಣ(?!್ಣ)|ಅಂತ್ಯ\\s*(?:ಸಂ|ಕ್ರಿ)|ಉಸಿರು\\s*(?:ನಿಂತ|ಹೋ)|ಕೊನೆಯುಸಿರ|(?:ಪ್ರಾಣ|ಜೀವ)\\s*(?:ಹೋಯಿ|ಹೋಗಿದೆ|ಬಿಟ್ಟ)|ದೇಹವನ್ನು\\s.{0,30}(?:ಕೊಟ್ಟ|ಹಸ್ತಾಂತ|ಒಪ್ಪಿ)|ದೇವರ\\s*ಪಾದ|ಹೃದಯ\\s*ನಿಂತ|(?:ರೋಗಿ|ಅವರು|ಅವನು|ಅವಳು)\\s*ಇನ್ನಿಲ್ಲ|ಬದುಕ(?:ಲಿಲ್ಲ|ಿ\\s*ಉಳಿಯಲಿಲ್ಲ)", // Kannada
  "മരിച്ച|മരണ|മരിക്ക|അന്തരിച്ച|മൃത(?!സ)|എക്സ്പയർ|ശവ(?!ർമ|ര്മ)|അന്ത്യ|ശ്വാസം\\s*നില|ഹൃദയം\\s*നില|(?:ജീവ|പ്രാണ)(?:ൻ|ന്)\\s*(?:പോയ|നഷ്ട|വെടി)|കാലം\\s*ചെയ്ത|രക്ഷപ്പെട്ടില്ല|രക്ഷിക്കാ(?:നായില്ല|(?:ൻ|ന്)\\s*(?:കഴിഞ്ഞില്ല|പറ്റിയില്ല|സാധിച്ചില്ല))", // Malayalam
  "இறந்த|இறப்ப|மரண|செத்து|காலமான|உயிரிழ|எக்ஸ்பயர்|சடலம்|பிணம்|இறுதி(?:ச்)?\\s*(?:சடங்|ஊர்வல)|மூச்சு\\s*(?:நின்|அடங்)|உயிர்\\s*(?:போன|போய்|போச்|பிரிந்)|தவறி\\s*விட்ட|தவறிட்ட|இதயம்\\s*நின்|உடல\\S*\\s.{0,30}ஒப்பட|காப்பாற்ற\\s*முடிய(?:வில்லை|ல)", // Tamil
  "చనిపో|చచ్చిపో|మరణ|మృత(?!సం|్యుం)|కన్నుమూ|నిధన|ఎక్స్పైర్|డెత్|శవ(?!ర్)|అంత్యక్రి|(?:ఊపిరి|గుండె)\\s*ఆగి|ప్రాణ(?:ం|ాలు)\\s*(?:పోయ|కోల్పో|విడి|వదిల)|కాలం\\s*చేస|స్వర్గస్థ|కాపాడలేక|(?:బతక|బ్రతక)లేదు", // Telugu
  "موت|مر\\s*گ|انتقال|وفات|فوت|جاں\\s*بحق|لاش|میت|جنازہ|تدفین|دفن|کفن|دم\\s*توڑ|چل\\s*بس|گزر\\s*گ|سانس\\s*(?:بند\\s*ہو|رک)\\s*گ|جان\\s*(?:چلی|نکل)|خالق\\s*حقیقی", // Urdu
];

/** The same exceptions: the fear of it, a medicine right before "expired", hunger, "his father's death", "did not die". */
const HARMLESS_OWN = [
  "(?:मौत|मृत्यु|मृत्यू)\\s*(?:का|की|के|ची|च्या)\\s*(?:डर|भय|खतर|ख़तर|खौफ|ख़ौफ|भीती|धोका)",
  "(?:भूख|प्यास|नींद)\\s*मर\\s*(?:गय|गई)",
  "(?:दवा|दवाई|दवाइयां|गोली|गोलियां|औषध)\\s*(?:एक्सपायर)",
  `${PATIENT_OWN}\\s*(?:के|की)\\s+(?:पिता|पापा|माँ|मां|माता|पति|पत्नी|भाई|बहन|दादा|दादी|नाना|नानी)\\s*(?:जी)?\\s+(?:की|का)\\s+(?:मौत|मृत्यु|निधन|देहांत|देहान्त)`,
  "^\\s*(?:(?:मरीज|मरीज़|रोगी|किसी|उस|उन)\\s*(?:की|के)\\s+)?(?:मौत|मृत्यु)\\s+नहीं\\s+हुई\\s*(?:है|थी)?\\s*[.।!]*$",
  "মৃত্যু(?:র)?\\s*(?:ভয়|ঝুঁকি)|(?:મોત|મૃત્યુ)નો\\s*(?:ડર|ભય)|ਮੌਤ\\s*ਦਾ\\s*(?:ਡਰ|ਖ਼ਤਰਾ|ਖਤਰਾ)|ମୃତ୍ୟୁ\\s*ଭୟ|موت\\s*کا\\s*(?:ڈر|خوف|خطرہ)",
  "(?:ಸಾವಿನ|ಮರಣ)\\s*ಭಯ|മരണ\\s*ഭയ|மரண\\s*பய|మరణ\\s*భయ",
  "(?:ಔಷಧಿ|ಔಷಧ|ಮಾತ್ರೆ)\\s*ಎಕ್ಸ್ಪೈರ್|(?:മരുന്ന്|ഗുളിക)\\s*എക്സ്പയർ|(?:மருந்து|மாத்திரை)\\s*எக்ஸ்பயர்|(?:మందు|మందులు|మాత్ర)\\s*ఎక్స్పైర్",
];

const LATIN = new RegExp([...ENGLISH, ...IN_ENGLISH_LETTERS].join("|"));
const EXPIRED_HI = new RegExp(String.raw`\b${EXPIRE}(?:${BECAME}|\s+aa?[dg]\w+)`, "g");
const A_PATIENT = new RegExp(String.raw`\b${PATIENT_HI}\b`);
const inOwn = (patterns: string[], flags: string) =>
  new RegExp(`(?<![\\p{L}\\p{M}])(?:${patterns.join("|").normalize("NFC")})`, flags);
const OWN = inOwn(IN_OWN_LETTERS, "u");
const NOT_OWN = inOwn(HARMLESS_OWN, "gu");

/** Whether a sentence, in small letters, has such a word. `aboutPack`: it answers a question about the print on a pack. */
export function otherWordsForDeath(sentence: string, aboutPack = false): boolean {
  // Without the invisible joiners that some keyboards put between the letters.
  const own = sentence.normalize("NFC").replace(/[\u200b-\u200d]/g, "");
  if (OWN.test(own.replace(NOT_OWN, " "))) return true;
  let rest = sentence.replace(HARMLESS, " ");
  if (aboutPack && !A_PATIENT.test(sentence) && !AFTER_IT.test(sentence)) rest = rest.replace(EXPIRED_HI, " ");
  if (!TOLD.test(sentence) && new Set(sentence.match(RELATIVES)).size === 1) rest = rest.replace(HIS_RELATIVE, " ");
  return LATIN.test(rest);
}
