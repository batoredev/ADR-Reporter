/**
 * Names of other Indian medicines that are written almost like a listed one: "Cefuxime" is cefuroxime, not cefixime;
 * "Olsar" is olmesartan, not Losar. Such a name stays as it was written: it is never corrected to the one it resembles
 * and never merged with it. The list says nothing about what these medicines contain.
 *
 * Found on 19 December 2026 by running the spelling rules over the names of 253,973 Indian products. Left out are
 * names that are far more often a common medicine misspelt ("corcin", "burfen", "cetirzin").
 */
export const SIMILAR_BRANDS = new Set(
  (
    "acelamine acetamide acitram actamide alorid alparazole alurid alvastatin amicon amipenam amloride amocin amopenem " +
    "arocort atypride aurocort avertin avol azelac bactrocin bactrum belustine betalic biomycin bitastine bromolin " +
    "canazole cefatum ceflexon cefotum cefproxil ceftam cefuxime celimine celostatin cepon cetzone cevaxime cinazole " +
    "cipon citopride citrom clamine doly kencort " +
    "clistin clobetasen colactin colimine crolimus cura cycloprox cyclosorin cypan danil danzol darmavir dilo " +
    "diolin dole dolin dolonix donazol dropenem dylo ekacet electril eloxicam epotin etorva etripine eugliptin " +
    "eurosartan evertin ezee felic fentinol feropenem flox floxon flxon forcin forfloxacin forpenem fronem glimizide " +
    "glosartan hofenac iconazol ilopride imez instatin iren isoxsprin itorva jovastatin kanomycin ketamide ketoril " +
    "kystatin lanopin lavifloxacin laxim lerid levalin levero levocat levoct levolina levoline levolon levolyn " +
    "levopil levora levrea linopin lintus livolin livstatin lumitor lusar maconazole magnix maspride meprocin " +
    "meprozole metrozole minicycline modzolam montas montiz montz nase nelomycin nero nirflox noscaphene oflic " +
    "olsar omero omicin omipenam onduro oribolin orimax ornistat ostriol ozee pacinol phenazine picozide ppzo " +
    "presartan propozol prosartan quinaprim ralbet raze razi razodone razy razzo retrozole riclofenac rizo rodotil " +
    "rolistat rozo serraline socef someprazole sonazole spacef spart sulgiride sulpride syra teliprolol termadol " +
    "tineptin tizolam topride tretonin trypsen tzact ultraket unipenem velpant verrous vibacetam vitopride vorior " +
    "xine xony zcef zecef zeocef zicef zifo zinac zinco zoecef zortec zulpride zycef zynocin"
  ).split(" "),
);
