// Reference names for recognising medicines as reporters and prescriptions write
// them. A reading one slip away from a listed name ("Crosin", "Cefixim",
// "Paracetamal") is that medicine; two listed names are never merged, which keeps
// look-alike drugs (ampicillin/amoxicillin, prednisone/prednisolone) apart.
// A starting list for Indian hospital practice, not a complete formulary:
// anything not listed is still matched against the other names in the report.

/** Generic (INN) names, lower case. Look-alike partners are listed deliberately. */
export const GENERIC_NAMES = // Antibiotics and anti-infectives
  (
    "amoxicillin ampicillin cloxacillin flucloxacillin dicloxacillin penicillin benzathine piperacillin tazobactam " +
    "clavulanate sulbactam cefalexin cefadroxil cefazolin cefuroxime cefaclor cefixime cefpodoxime cefdinir cefotaxime " +
    "ceftriaxone ceftazidime cefoperazone cefepime ceftaroline cefoxitin imipenem meropenem ertapenem doripenem aztreonam " +
    "azithromycin clarithromycin erythromycin roxithromycin clindamycin lincomycin doxycycline minocycline tetracycline " +
    "tigecycline ciprofloxacin ofloxacin levofloxacin moxifloxacin norfloxacin gatifloxacin prulifloxacin nalidixic " +
    "gentamicin amikacin tobramycin streptomycin netilmicin vancomycin teicoplanin linezolid daptomycin colistin " +
    "polymyxin metronidazole tinidazole ornidazole secnidazole nitrofurantoin fosfomycin sulfamethoxazole trimethoprim " +
    "cotrimoxazole chloramphenicol rifampicin rifabutin rifapentine isoniazid pyrazinamide ethambutol bedaquiline " +
    "delamanid pretomanid cycloserine ethionamide clofazimine dapsone fluconazole itraconazole voriconazole " +
    "posaconazole ketoconazole clotrimazole miconazole terbinafine griseofulvin nystatin amphotericin caspofungin " +
    "micafungin acyclovir valacyclovir famciclovir ganciclovir valganciclovir oseltamivir remdesivir favipiravir " +
    "tenofovir lamivudine zidovudine abacavir efavirenz nevirapine dolutegravir raltegravir lopinavir ritonavir " +
    "atazanavir darunavir sofosbuvir daclatasvir velpatasvir entecavir chloroquine hydroxychloroquine artesunate " +
    "artemether lumefantrine primaquine quinine mefloquine albendazole mebendazole ivermectin praziquantel " +
    "pyrantel diethylcarbamazine permethrin " +
    // Analgesics, anti-inflammatories, antipyretics
    "paracetamol ibuprofen diclofenac aceclofenac naproxen ketorolac mefenamic indomethacin piroxicam meloxicam " +
    "etoricoxib celecoxib nimesulide aspirin tramadol tapentadol morphine fentanyl pethidine buprenorphine codeine " +
    "dicyclomine drotaverine hyoscine metamizole " +
    // Antihistamines and allergy
    "cetirizine levocetirizine fexofenadine loratadine desloratadine pheniramine chlorpheniramine hydroxyzine " +
    "promethazine diphenhydramine bilastine rupatadine ebastine montelukast ketotifen oxymetazoline xylometazoline " +
    // Gastrointestinal
    "pantoprazole omeprazole esomeprazole rabeprazole lansoprazole ranitidine famotidine domperidone metoclopramide " +
    "ondansetron granisetron itopride sucralfate lactulose bisacodyl loperamide racecadotril mesalamine sulfasalazine " +
    "ursodeoxycholic simethicone " +
    // Cardiovascular
    "amlodipine nifedipine cilnidipine felodipine diltiazem verapamil atenolol metoprolol bisoprolol carvedilol " +
    "propranolol nebivolol labetalol losartan telmisartan olmesartan valsartan irbesartan candesartan enalapril " +
    "ramipril lisinopril captopril perindopril hydrochlorothiazide chlorthalidone indapamide furosemide torsemide " +
    "spironolactone eplerenone clonidine methyldopa hydralazine prazosin atorvastatin rosuvastatin simvastatin " +
    "fenofibrate ezetimibe clopidogrel prasugrel ticagrelor warfarin acenocoumarol heparin enoxaparin dabigatran " +
    "apixaban rivaroxaban digoxin amiodarone nitroglycerin isosorbide ivabradine ranolazine sacubitril trimetazidine " +
    "dopamine dobutamine noradrenaline adrenaline atropine " +
    // Diabetes and endocrine
    "metformin glimepiride gliclazide glipizide glibenclamide pioglitazone sitagliptin vildagliptin teneligliptin " +
    "linagliptin saxagliptin dapagliflozin empagliflozin canagliflozin voglibose acarbose insulin glargine detemir " +
    "degludec aspart lispro levothyroxine carbimazole methimazole propylthiouracil " +
    // Steroids
    "prednisolone prednisone methylprednisolone dexamethasone betamethasone hydrocortisone deflazacort budesonide " +
    "fluticasone beclomethasone mometasone triamcinolone clobetasol " +
    // Respiratory
    "salbutamol levosalbutamol terbutaline formoterol salmeterol tiotropium ipratropium theophylline etofylline " +
    "doxofylline acebrophylline ambroxol bromhexine guaifenesin dextromethorphan " +
    // Neurology and psychiatry
    "phenytoin carbamazepine oxcarbazepine valproate levetiracetam lamotrigine topiramate phenobarbital clobazam " +
    "clonazepam lorazepam diazepam alprazolam midazolam gabapentin pregabalin amitriptyline nortriptyline " +
    "imipramine sertraline fluoxetine escitalopram citalopram paroxetine venlafaxine duloxetine mirtazapine " +
    "trazodone bupropion haloperidol olanzapine risperidone quetiapine aripiprazole clozapine lithium donepezil " +
    "levodopa carbidopa pramipexole ropinirole trihexyphenidyl betahistine cinnarizine flunarizine zolpidem " +
    // Others
    "allopurinol febuxostat colchicine methotrexate leflunomide azathioprine mycophenolate tacrolimus cyclosporine " +
    "cyclophosphamide cisplatin carboplatin oxaliplatin paclitaxel docetaxel doxorubicin fluorouracil capecitabine " +
    "imatinib tamoxifen letrozole iron ferrous folic cyanocobalamin methylcobalamin pyridoxine thiamine calcium " +
    "cholecalciferol zinc potassium sodium magnesium tranexamic vitamin oxytocin misoprostol mifepristone " +
    "progesterone estradiol sildenafil tamsulosin finasteride alendronate iohexol iodixanol ketamine propofol " +
    "lidocaine bupivacaine succinylcholine vecuronium rocuronium neostigmine naloxone " +
    // Further ingredients of Indian products, by the same groups
    "sparfloxacin gemifloxacin nadifloxacin balofloxacin lomefloxacin pefloxacin besifloxacin levonadifloxacin " +
    "cefpirome ceftizoxime cefprozil cefditoren cefetamet cilastatin ticarcillin carbenicillin sultamicillin " +
    "sisomicin kanamycin framycetin neomycin capreomycin prothionamide spiramycin oxytetracycline lymecycline " +
    "demeclocycline rifaximin nitazoxanide furazolidone diloxanide satranidazole nimorazole anidulafungin natamycin " +
    "sertaconazole eberconazole luliconazole bifonazole fenticonazole oxiconazole econazole tioconazole amorolfine " +
    "butenafine tolnaftate ciclopirox flucytosine stavudine didanosine indinavir nelfinavir saquinavir ribavirin " +
    "adefovir telbivudine ledipasvir molnupiravir sulfadiazine sulfadoxine sulfacetamide pyrimethamine proguanil " +
    "amodiaquine piperaquine arterolane mepacrine levamisole niclosamide piperazine fusidic retapamulin ozenoxacin " +
    "bacitracin lindane crotamiton interferon peginterferon " +
    "thiocolchicoside chlorzoxazone diacerein lornoxicam etodolac ketoprofen dexketoprofen dexibuprofen flurbiprofen " +
    "flupirtine nabumetone oxyphenbutazone rofecoxib valdecoxib parecoxib zaltoprofen nefopam dextropropoxyphene " +
    "pentazocine nalbuphine butorphanol tolperisone eperisone tizanidine baclofen metaxalone methocarbamol " +
    "carisoprodol cyclobenzaprine glucosamine chondroitin chymotrypsin bromelain camylofin mebeverine flavoxate " +
    "fenoverine valethamate fenpiverinium phenazopyridine sumatriptan rizatriptan zolmitriptan naratriptan eletriptan " +
    "almotriptan ergotamine phenazone mephenesin benzydamine " +
    "pseudoephedrine phenylpropanolamine triprolidine dexchlorpheniramine clemastine buclizine azelastine olopatadine " +
    "epinastine bepotastine alcaftadine mizolastine astemizole terfenadine dimethindene omalizumab mepolizumab " +
    "naphazoline tetrahydrozoline " +
    "levosulpiride magaldrate cinitapride mosapride prucalopride tegaserod cisapride acotiamide ilaprazole " +
    "dexlansoprazole dexrabeprazole lafutidine cimetidine roxatidine rebamipide troxipide pancreatin silymarin lactitol " +
    "ispaghula docusate diphenoxylate aprepitant fosaprepitant palonosetron ramosetron dimenhydrinate meclizine " +
    "balsalazide obeticholic octreotide terlipressin somatostatin otilonium lubiprostone orlistat cetilistat " +
    "cholestyramine glycopyrrolate hyoscyamine ademetionine " +
    "benidipine azelnidipine efonidipine lercanidipine lacidipine nitrendipine nimodipine azilsartan eprosartan " +
    "fimasartan quinapril benazepril fosinopril imidapril moxonidine doxazosin terazosin alfuzosin esmolol sotalol " +
    "betaxolol celiprolol triamterene amiloride metolazone acetazolamide tolvaptan conivaptan milrinone levosimendan " +
    "vasopressin desmopressin adenosine flecainide disopyramide mexiletine dronedarone cilostazol dipyridamole " +
    "ticlopidine pentoxifylline tirofiban eptifibatide abciximab streptokinase urokinase alteplase reteplase " +
    "dalteparin nadroparin fondaparinux bivalirudin lovastatin pitavastatin pravastatin fluvastatin gemfibrozil " +
    "bezafibrate bosentan ambrisentan macitentan riociguat vericiguat midodrine mephentermine ephedrine isoprenaline " +
    "ethamsylate carbazochrome papaverine isoxsuprine ritodrine reserpine phenoxybenzamine aliskiren protamine " +
    "repaglinide nateglinide miglitol rosiglitazone chlorpropamide tolbutamide remogliflozin alogliptin evogliptin " +
    "liraglutide dulaglutide semaglutide exenatide lixisenatide glulisine teriparatide calcitonin calcitriol " +
    "alfacalcidol cinacalcet sevelamer cabergoline bromocriptine clomiphene enclomiphene anastrozole exemestane " +
    "norethisterone hydroxyprogesterone medroxyprogesterone allylestrenol desogestrel drospirenone cyproterone " +
    "dienogest gestodene norgestrel ulipristal centchroman raloxifene tibolone megestrol danazol stanozolol " +
    "testosterone somatropin triptorelin leuprolide goserelin buserelin degarelix cetrorelix ganirelix carbetocin " +
    "dinoprostone carboprost ergometrine methylergometrine atosiban estriol " +
    "fludrocortisone halobetasol fluocinolone desonide clobetasone halometasone desoximetasone difluprednate " +
    "loteprednol fluorometholone ciclesonide " +
    "bambuterol indacaterol vilanterol arformoterol tulobuterol roflumilast carbocisteine erdosteine " +
    "levocloperastine levodropropizine noscapine pholcodine benzonatate pirfenidone nintedanib aminophylline " +
    "piracetam citicoline etizolam flupenthixol trifluoperazine melitracen chlorpromazine amisulpride sulpiride " +
    "dosulepin clomipramine doxepin trimipramine fluvoxamine desvenlafaxine milnacipran vortioxetine vilazodone " +
    "dapoxetine reboxetine tianeptine agomelatine moclobemide lacosamide brivaracetam zonisamide perampanel vigabatrin " +
    "tiagabine primidone eslicarbazepine fosphenytoin nitrazepam oxazepam flurazepam zaleplon zopiclone eszopiclone " +
    "melatonin modafinil armodafinil atomoxetine methylphenidate memantine rivastigmine galantamine procyclidine " +
    "amantadine selegiline rasagiline safinamide entacapone apomorphine tetrabenazine thioridazine fluphenazine " +
    "pimozide penfluridol zuclopenthixol loxapine ziprasidone lurasidone paliperidone iloperidone asenapine " +
    "blonanserin cariprazine zotepine buspirone disulfiram acamprosate naltrexone edaravone vinpocetine nicergoline " +
    "pyritinol pyridostigmine thiopental etomidate isoflurane sevoflurane atracurium cisatracurium pancuronium " +
    "prilocaine ropivacaine tetracaine benzocaine proparacaine dexmedetomidine sugammadex pralidoxime mannitol " +
    "gemcitabine temozolomide bortezomib lenalidomide thalidomide pomalidomide carfilzomib irinotecan topotecan " +
    "etoposide epirubicin daunorubicin idarubicin mitoxantrone mitomycin bleomycin dactinomycin vincristine " +
    "vinblastine vinorelbine eribulin cabazitaxel pemetrexed cytarabine azacitidine decitabine fludarabine " +
    "bendamustine ifosfamide melphalan chlorambucil busulfan thiotepa carmustine lomustine dacarbazine procarbazine " +
    "hydroxyurea asparaginase pegaspargase mercaptopurine tegafur bicalutamide enzalutamide abiraterone flutamide " +
    "fulvestrant erlotinib afatinib osimertinib lapatinib sorafenib sunitinib pazopanib lenvatinib regorafenib " +
    "cabozantinib axitinib dasatinib nilotinib bosutinib ibrutinib ruxolitinib crizotinib lorlatinib palbociclib " +
    "abemaciclib olaparib rucaparib everolimus temsirolimus sirolimus trastuzumab rituximab bevacizumab cetuximab " +
    "ramucirumab nivolumab pembrolizumab atezolizumab durvalumab daratumumab denosumab adalimumab infliximab " +
    "etanercept itolizumab tofacitinib baricitinib apremilast teriflunomide fingolimod filgrastim pegfilgrastim " +
    "erythropoietin darbepoetin romiplostim eltrombopag mesna amifostine leucovorin rasburicase plerixafor " +
    "deferasirox deferiprone penicillamine " +
    "isotretinoin acitretin adapalene tazarotene minoxidil calcipotriol pimecrolimus methoxsalen trioxsalen " +
    "niacinamide azelaic chlorhexidine cetrimide calamine timolol brimonidine dorzolamide brinzolamide latanoprost " +
    "travoprost bimatoprost tafluprost pilocarpine tropicamide cyclopentolate homatropine nepafenac bromfenac " +
    "ranibizumab fluorescein iopamidol iopromide " +
    "solifenacin darifenacin tolterodine oxybutynin trospium mirabegron naftopidil vardenafil avanafil bethanechol " +
    "topiroxostat probenecid hyaluronidase aprotinin pamidronate zoledronic ibandronic risedronate benfotiamine " +
    "riboflavin hydroxocobalamin immunoglobulin"
  )
    .split(/\s+/)
    .filter(Boolean);

/** Names of the same thing written as two or more words, hyphenated here. */
export const PHRASES: Record<string, string> = {
  "vitamin-a": "retinol",
  "vitamin-b1": "thiamine",
  "vitamin-b6": "pyridoxine",
  "vitamin-b9": "folic",
  "vitamin-b12": "cyanocobalamin",
  "vitamin-b-complex": "vitamin b complex",
  "vitamin-c": "ascorbic",
  "vitamin-d": "cholecalciferol",
  "vitamin-d3": "cholecalciferol",
  "vitamin-e": "tocopherol",
  "vitamin-k": "phytomenadione",
  "vitamin-k1": "phytomenadione",
  "acetyl-salicylic": "aspirin",
  "amphotericin-b": "amphotericin",
  "polymyxin-b": "polymyxin",
  "cyclosporin-a": "cyclosporine",
  "cyclosporine-a": "cyclosporine",
  "ethinyl-estradiol": "ethinylestradiol",
  "calcium-citrate-malate": "calcium citrate malate",
  "soda-bicarb": "sodium bicarbonate",
  "sodium-bicarb": "sodium bicarbonate",
  "mgso-4": "magnesium sulfate",
  "nahco-3": "sodium bicarbonate",
};

/**
 * Brands by what they contain. First the brands of Schedule H2 of the Drugs Rules (G.S.R. 823(E), 17 November 2022):
 * the 300 packs sold most in India, which must also carry a QR code. Then other brands hospitals use every day. A
 * name with a variant ("telma-am") is a product of its own. Vitamin mixtures, antacids and vaccines stand for
 * themselves ("becosules").
 */
const BRANDS_BY_INGREDIENT: Record<string, string> = {
  // Schedule H2
  tocilizumab: "actemra",
  insulin: "actrapid mixtard",
  "beclomethasone+levosalbutamol": "aerocort",
  "empagliflozin+linagliptin": "ajaduo glyxambi",
  amphotericin: "ambisome",
  amikacin: "amicin omnikacin",
  "amlodipine+atenolol": "amlokind-at stamlo-beta",
  "chlorpheniramine+dextromethorphan+phenylephrine": "ascoril-d asthakind-dx tusq-dx",
  "ambroxol+guaifenesin+levosalbutamol": "ascoril-ls",
  "bromhexine+guaifenesin+terbutaline": "ascoril-plus",
  promethazine: "avomine phenergan",
  ticagrelor: "axcer brilinta",
  "povidone iodine": "betadine",
  "betamethasone+clioquinol": "betnovate-c",
  "betamethasone+neomycin": "betnovate-n",
  betamethasone: "betnovate",
  cholecalciferol: "calcirol uprise-d3",
  itraconazole: "candiforce",
  cefuroxime: "cefakind ceftum zocef supacef",
  cefpodoxime: "cepodem gudcef monocef-o",
  "chymotrypsin+trypsin": "chymoral",
  "sacubitril+valsartan": "cidmus vymada",
  cilnidipine: "cilacar",
  remdesivir: "cipremi remdac",
  clarithromycin: "claribid",
  enoxaparin: "clexane exhep lmwx lonopin",
  "chlorpheniramine+codeine": "codistar phensedyl",
  bisoprolol: "concor",
  "chlorpheniramine+dextromethorphan": "corex-dx",
  "cyproheptadine+tricholine": "cypon",
  cyproheptadine: "practin",
  clindamycin: "dalacin dalacin-c clindac",
  nandrolone: "deca-durabolin",
  deflazacort: "defcort",
  "coal tar+dithranol+salicylic": "derobin",
  piroxicam: "dolonex",
  "doxylamine+pyridoxine": "doxinate",
  "doxycycline+lactobacillus": "doxt-sl",
  bisacodyl: "dulcoflex",
  dydrogesterone: "dydroboon",
  diclofenac: "dynapar-aq",
  "aspirin+atorvastatin": "ecosprin-av",
  "aspirin+atorvastatin+clopidogrel": "ecosprin-gold",
  tenecteplase: "elaxim",
  apixaban: "eliquis",
  favipiravir: "fabiflu",
  faropenem: "faronem",
  dapagliflozin: "forxiga",
  "gabapentin+nortriptyline": "gabapin-nt",
  gabapentin: "gabapin",
  vildagliptin: "galvus jalra",
  "metformin+vildagliptin": "galvus-met jalra-m",
  gefitinib: "geftinat",
  "glimepiride+metformin": "gemer gluconorm-g glyciphage-g glycomet-gp zoryl-m amaryl-m",
  glimepiride: "zoryl",
  empagliflozin: "gibtulio jardiance",
  metformin: "gluconorm glyciphage okamet",
  glipizide: "glynase",
  "glipizide+metformin": "glynase-mf",
  "cefpodoxime+clavulanate": "gudcef-cv",
  hydroxychloroquine: "hcqs",
  "metformin+sitagliptin": "istamet janumet",
  sitagliptin: "januvia",
  ivabradine: "ivabrad",
  ivermectin: "ivermectol",
  paracetamol: "kabimol sumo-l",
  triamcinolone: "kenacort",
  ketorolac: "ketorol",
  glargine: "lantus",
  aspart: "novorapid",
  degludec: "tresiba",
  "aspart+degludec": "ryzodeg",
  levetiracetam: "levera",
  "chlordiazepoxide+clidinium": "librax",
  ascorbic: "limcee",
  saroglitazar: "lipaglyn",
  losartan: "losar losacar repace",
  "hydrochlorothiazide+losartan": "losar-h",
  "cefoperazone+sulbactam": "magnex",
  sildenafil: "manforce",
  "chlorpheniramine+phenylephrine": "maxtra",
  tadalafil: "megalis",
  meropenem: "mero meromac meronem meroza",
  "mifepristone+misoprostol": "mifegest-kit",
  mifepristone: "mifegest",
  prazosin: "minipress",
  "ceftriaxone+sulbactam": "monocef-sb",
  "ceftriaxone+tazobactam": "montaz",
  ceftriaxone: "xone oframax",
  "levocetirizine+montelukast": "montair-lc monticope telekast-l",
  montelukast: "telekast",
  "amoxicillin+clavulanate": "mox-cv",
  acetylcysteine: "mucinac",
  nebivolol: "nebicard",
  "acetylcysteine+taurine": "nefrosave",
  esomeprazole: "nexpro sompraz",
  "domperidone+esomeprazole": "nexpro-rd sompraz-d",
  nicorandil: "nikoran",
  nimesulide: "nise",
  "nimesulide+paracetamol": "sumo",
  nitroglycerin: "nitrocontin gtn-sorbitrate",
  "domperidone+omeprazole": "omez-d",
  linagliptin: "ondero trajenta",
  "linagliptin+metformin": "ondero-met trajenta-duo",
  "ferric carboxymaltose": "orofer-fcm",
  "ferrous ascorbate+folic": "orofer-xt",
  oxymetazoline: "otrivin-oxy",
  "ethinylestradiol+levonorgestrel": "ovral-l",
  "clobetasol+miconazole+neomycin": "panderm-plus lobate-gm",
  pantoprazole: "pantin pantodac",
  "domperidone+pantoprazole": "pan-dsr pantocid-d pantocid-dsr pantodac-dsr pantop-d",
  "piperacillin+tazobactam": "pipzo tazomac tazact piptaz",
  rabeprazole: "rablet veloz cyra",
  "domperidone+rabeprazole": "rablet-d razo-d veloz-d cyra-d",
  carboxymethylcellulose: "refresh-tears",
  rosuvastatin: "rosuvas",
  "caffeine+paracetamol+propyphenazone": "saridon",
  "calcium carbonate+cholecalciferol": "shelcal",
  silodosin: "silodal",
  "dutasteride+silodosin": "silodal-d",
  tamsulosin: "urimax",
  "dutasteride+tamsulosin": "urimax-d",
  "chlorpheniramine+paracetamol+phenylephrine": "sinarest",
  "hydroquinone+mometasone+tretinoin": "skinlite",
  "dicyclomine+paracetamol+tramadol": "spasmo-proxyvon",
  "dolutegravir+emtricitabine+tenofovir": "spegra",
  prochlorperazine: "stemetil",
  sucralfate: "sucrafil",
  "oxetacaine+sucralfate": "sucrafil-o",
  mupirocin: "t-bact",
  teicoplanin: "targocid",
  telmisartan: "telmikind",
  "amlodipine+telmisartan": "telma-am telmikind-am",
  "hydrochlorothiazide+telmisartan": "telma-h telmikind-h",
  "benzyl nicotinate+heparin": "thrombophob",
  ursodeoxycholic: "udiliv ursocol",
  "sofosbuvir+velpatasvir": "velpanat",
  betahistine: "vertin",
  voriconazole: "vorier",
  "avibactam+ceftazidime": "zavicefta",
  "aceclofenac+paracetamol+serratiopeptidase": "zerodol-sp",
  "bacillus clausii": "enterogermina",
  // Other brands in daily hospital use
  norfloxacin: "norflox",
  "norfloxacin+tinidazole": "norflox-tz",
  "ciprofloxacin+tinidazole": "ciplox-tz",
  "ofloxacin+ornidazole": "oflox-oz zanocin-oz",
  cefalexin: "sporidex",
  cefixime: "mahacef cefspan",
  cefotaxime: "omnatax",
  allopurinol: "zyloric",
  aceclofenac: "hifenac",
  "ibuprofen+paracetamol": "flexon",
  carbamazepine: "tegrital mazetol",
  valproate: "encorate",
  lamotrigine: "lamitor",
  clobazam: "frisium",
  clonazepam: "lonazep",
  lorazepam: "ativan",
  diazepam: "calmpose",
  alprazolam: "alprax",
  escitalopram: "nexito",
  olanzapine: "oleanz",
  risperidone: "sizodon",
  amitriptyline: "tryptomer",
  propranolol: "ciplar inderal",
  metoprolol: "betaloc metolar",
  ramipril: "cardace",
  olmesartan: "olmezest",
  atorvastatin: "atorva storvas",
  clopidogrel: "deplatt clopitab",
  acenocoumarol: "acitrom",
  digoxin: "lanoxin",
  "isosorbide dinitrate": "sorbitrate",
  "isosorbide mononitrate": "monotrate",
  torsemide: "dytor",
  "furosemide+spironolactone": "lasilactone",
  gliclazide: "glizid diamicron",
  glibenclamide: "daonil",
  carbimazole: "neomercazole",
  methylprednisolone: "medrol solumedrol",
  hydrocortisone: "efcorlin",
  azathioprine: "imuran",
  methotrexate: "folitrax",
  hydroxyzine: "atarax",
  loperamide: "eldoper",
  racecadotril: "redotil",
  "dicyclomine+paracetamol": "cyclopam",
  hyoscine: "buscopan",
  drotaverine: "drotin",
  "isoniazid+rifampicin": "r-cinex",
  chloroquine: "lariago",
  artesunate: "falcigo",
  "potassium chloride": "potklor",
  "zinc acetate": "zinconia",
};
/** Mixtures and vaccines known by their brand alone. */
const ITSELF =
  "becosules neurobion supradyn bevon cobadex dexorange gelusil mucaine cremaffin electral unienzyme karvol ketosteril " +
  "meganeuron rejunex caldikind hexaxim infanrix menactra prevenar synflorix varilrix";

/**
 * Brand names in common Indian use, mapped to their ingredients ("+" for combinations).
 * Only well-established brands are listed; an unlisted brand is matched by spelling alone.
 */
export const BRAND_NAMES: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(BRANDS_BY_INGREDIENT).flatMap(([key, brands]) => brands.split(" ").map((b) => [b, key])),
  ),
  ...Object.fromEntries(ITSELF.split(" ").map((b) => [b, b])),
  crocin: "paracetamol",
  dolo: "paracetamol",
  calpol: "paracetamol",
  pacimol: "paracetamol",
  combiflam: "ibuprofen+paracetamol",
  brufen: "ibuprofen",
  voveran: "diclofenac",
  zerodol: "aceclofenac",
  "zerodol-p": "aceclofenac+paracetamol",
  meftal: "mefenamic",
  "meftal-spas": "dicyclomine+mefenamic",
  "meftal-p": "mefenamic",
  ibugesic: "ibuprofen",
  "ibugesic-plus": "ibuprofen+paracetamol",
  nasivion: "oxymetazoline",
  otrivin: "xylometazoline",
  zyrtec: "cetirizine",
  ultracet: "paracetamol+tramadol",
  avil: "pheniramine",
  cetzine: "cetirizine",
  okacet: "cetirizine",
  alerid: "cetirizine",
  levocet: "levocetirizine",
  xyzal: "levocetirizine",
  allegra: "fexofenadine",
  montair: "montelukast",
  "montek-lc": "levocetirizine+montelukast",
  pan: "pantoprazole",
  pantop: "pantoprazole",
  pantocid: "pantoprazole",
  "pan-d": "domperidone+pantoprazole",
  omez: "omeprazole",
  razo: "rabeprazole",
  rantac: "ranitidine",
  aciloc: "ranitidine",
  zinetac: "ranitidine",
  emeset: "ondansetron",
  ondem: "ondansetron",
  vomikind: "ondansetron",
  domstal: "domperidone",
  perinorm: "metoclopramide",
  augmentin: "amoxicillin+clavulanate",
  clavam: "amoxicillin+clavulanate",
  moxclav: "amoxicillin+clavulanate",
  mox: "amoxicillin",
  novamox: "amoxicillin",
  moxikind: "amoxicillin",
  "moxikind-cv": "amoxicillin+clavulanate",
  azee: "azithromycin",
  azithral: "azithromycin",
  zifi: "cefixime",
  "taxim-o": "cefixime",
  taxim: "cefotaxime",
  monocef: "ceftriaxone",
  cifran: "ciprofloxacin",
  ciplox: "ciprofloxacin",
  oflox: "ofloxacin",
  zanocin: "ofloxacin",
  levoflox: "levofloxacin",
  metrogyl: "metronidazole",
  flagyl: "metronidazole",
  septran: "sulfamethoxazole+trimethoprim",
  bactrim: "sulfamethoxazole+trimethoprim",
  forcan: "fluconazole",
  zentel: "albendazole",
  glycomet: "metformin",
  amaryl: "glimepiride",
  ecosprin: "aspirin",
  disprin: "aspirin",
  clopilet: "clopidogrel",
  telma: "telmisartan",
  amlokind: "amlodipine",
  amlong: "amlodipine",
  stamlo: "amlodipine",
  thyronorm: "levothyroxine",
  eltroxin: "levothyroxine",
  asthalin: "salbutamol",
  levolin: "levosalbutamol",
  flutifer: "fluticasone",
  budecort: "budesonide",
  foracort: "budesonide+formoterol",
  seroflo: "fluticasone+salmeterol",
  duolin: "ipratropium+levosalbutamol",
  deriphyllin: "etofylline+theophylline",
  wysolone: "prednisolone",
  omnacortil: "prednisolone",
  dexona: "dexamethasone",
  betnesol: "betamethasone",
  lasix: "furosemide",
  aldactone: "spironolactone",
  eptoin: "phenytoin",
  dilantin: "phenytoin",
  tegretol: "carbamazepine",
  valparin: "valproate",
  levipil: "levetiracetam",
  keppra: "levetiracetam",
};

/** Short forms doctors write for a generic ("Azithro", "PCM"). Matched exactly, never by spelling. */
export const ABBREVIATIONS: Record<string, string> = {
  azithro: "azithromycin",
  amox: "amoxicillin",
  cipro: "ciprofloxacin",
  levoflox: "levofloxacin",
  metro: "metronidazole",
  pcm: "paracetamol",
  ctz: "cetirizine",
  hcq: "hydroxychloroquine",
  inh: "isoniazid",
  mtx: "methotrexate",
  cotrimox: "sulfamethoxazole+trimethoprim",
  augmentin: "amoxicillin+clavulanate",
  "amox-clav": "amoxicillin+clavulanate",
  amoxyclav: "amoxicillin+clavulanate",
  amoxiclav: "amoxicillin+clavulanate",
  hydrocort: "hydrocortisone",
  doxy: "doxycycline",
  "pip-taz": "piperacillin+tazobactam",
  "pip-tazo": "piperacillin+tazobactam",
  magsulf: "magnesium sulfate",
  kcl: "potassium chloride",
  ntg: "nitroglycerin",
  gtn: "nitroglycerin",
  mmf: "mycophenolate",
  cbz: "carbamazepine",
  "5-fu": "fluorouracil",
  tt: "tetanus toxoid",
  asv: "anti snake venom",
  ors: "oral rehydration salts",
  // Fixed regimens, written as one medicine.
  att: "antitubercular treatment",
  hrze: "ethambutol+isoniazid+pyrazinamide+rifampicin",
  tld: "dolutegravir+lamivudine+tenofovir",
  tle: "efavirenz+lamivudine+tenofovir",
};
