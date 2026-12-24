// VAJRA AI — Pure Authentic Kerala Malayalam TTS Phonetic Formatter (v14)
// Keeps on-screen chat bubbles clean with English brand names, while converting spoken TTS text
// into 100% Malayalam script so Gemini TTS (Sulafat) ALWAYS speaks with an authentic Kerala Malayalam
// accent and NEVER slips into an English-accented voice!

const SHOP_WORDS_ML = [
  // Multi-word phrases first
  [/\bGOLD\s*MEDAL\b/gi, "ഗോൾഡ് മെഡൽ"],
  [/\bV[\s-]*GUARD\b/gi, "വി ഗാർഡ്"],
  [/\bGREAT\s*WHITE\b/gi, "ഗ്രേറ്റ് വൈറ്റ്"],
  [/\bCEILING\s*FAN\b|\bC\/FAN\b|\bC\/F\b/gi, "സീലിംഗ് ഫാൻ"],
  [/\bEXHAUST\s*FAN\b/gi, "എക്സ്ഹോസ്റ്റ് ഫാൻ"],
  [/\bWALL\s*FAN\b/gi, "വാൾ ഫാൻ"],
  [/\bPEDESTAL\s*FAN\b/gi, "പെഡസ്റ്റൽ ഫാൻ"],
  [/\bTABLE\s*FAN\b/gi, "ടേബിൾ ഫാൻ"],
  [/\bTUBE\s*LIGHT\b/gi, "ട്യൂബ് ലൈറ്റ്"],
  [/\bWARM\s*WHITE\b/gi, "വാം വൈറ്റ്"],
  [/\bCOOL\s*DAY\s*LIGHT\b|\bCOOL\s*WHITE\b/gi, "കൂൾ വൈറ്റ്"],
  [/\bNATURAL\s*WHITE\b/gi, "നാച്ചുറൽ വൈറ്റ്"],
  [/\bOUT\s+OF\s+STOCK\b/gi, "സ്റ്റോക്കിൽ ഇല്ല"],
  [/\bIN\s+STOCK\b/gi, "സ്റ്റോക്കിൽ ഉണ്ട്"],
  [/\bLOW\s+STOCK\b/gi, "കുറഞ്ഞ സ്റ്റോക്ക്"],
  [/\bPENDING\s+PO\b/gi, "പെൻഡിംഗ് പി.ഒ"],
  [/\bSALES\s+RETURN\b/gi, "സെയിൽസ് റിട്ടേൺ"],
  [/\bPURCHASE\s+RETURN\b/gi, "പർച്ചേസ് റിട്ടേൺ"],
  [/\bSALES\s+ORDER\b/gi, "സെയിൽസ് ഓർഡർ"],
  [/\bPURCHASE\s+ORDER\b/gi, "പർച്ചേസ് ഓർഡർ"],
  [/\bCREDIT\s+BALANCE\b/gi, "ക്രെഡിറ്റ് ബാലൻസ്"],
  [/\bVAJRA\s+LIGHTS\b/gi, "വജ്ര ലൈറ്റ്സ്"],

  // Popular Electrical / Plumbing / Interlock Brands
  [/\bGOLDMEDAL\b/gi, "ഗോൾഡ് മെഡൽ"],
  [/\bFINOLEX\b/gi, "ഫിനോലെക്സ്"],
  [/\bPOLYCAB\b/gi, "പോളികാബ്"],
  [/\bLEGRAND\b/gi, "ലെഗ്രാൻഡ്"],
  [/\bHAVELLS\b/gi, "ഹാവെൽസ്"],
  [/\bLUKER\b/gi, "ലൂക്കർ"],
  [/\bPHILIPS\b/gi, "ഫിലിപ്സ്"],
  [/\bSYSKA\b/gi, "സിസ്ക"],
  [/\bCROMPTON\b/gi, "ക്രോംപ്ടൺ"],
  [/\bORIENT\b/gi, "ഓറിയന്റ്"],
  [/\bUSHA\b/gi, "ഉഷ"],
  [/\bBAJAJ\b/gi, "ബജാജ്"],
  [/\bANCHOR\b/gi, "ആങ്കർ"],
  [/\bPANASONIC\b/gi, "പാനസോണിക്"],
  [/\bWIPRO\b/gi, "വിപ്രോ"],
  [/\bSCHNEIDER\b/gi, "ഷ്നൈഡർ"],
  [/\bSIEMENS\b/gi, "സീമെൻസ്"],
  [/\bATOMBERG\b/gi, "ആറ്റംബർഗ്"],
  [/\bJAQUAR\b/gi, "ജാഗ്വാർ"],
  [/\bHINDWARE\b/gi, "ഹിന്ദ്വെയർ"],
  [/\bPARRYWARE\b/gi, "പാരിവെയർ"],
  [/\bCERA\b/gi, "സെറ"],
  [/\bASTRAL\b/gi, "ആസ്ട്രൽ"],
  [/\bASHIRVAD\b/gi, "ആശിർവാദ്"],
  [/\bSUPREME\b/gi, "സുപ്രീം"],
  [/\bPRINCE\b/gi, "പ്രിൻസ്"],
  [/\bKUNDAN\b/gi, "കുന്ദൻ"],
  [/\bCONA\b/gi, "കോണ"],
  [/\bHYBEC\b/gi, "ഹൈബെക്ക്"],
  [/\bHALONIX\b/gi, "ഹാലോണിക്സ്"],
  [/\bSURYA\b/gi, "സൂര്യ"],
  [/\bEVEREADY\b/gi, "എവറെഡി"],
  [/\bRR\s*KABEL\b/gi, "ആർ.ആർ കേബിൾ"],
  [/\bKEI\b/gi, "കെ.ഇ.ഐ"],
  [/\bABB\b/gi, "എ.ബി.ബി"],
  [/\bCRI\b/gi, "സി.ആർ.ഐ"],
  [/\bGM\b/gi, "ജി.എം"],
  [/\bVAJRA\b/gi, "വജ്ര"],

  // Abbreviations & Technical Terms
  [/\bBLDC\b/gi, "ബി.എൽ.ഡി.സി"],
  [/\bRCCB\b/gi, "ആർ.സി.സി.ബി"],
  [/\bELCB\b/gi, "ഇ.എൽ.സി.ബി"],
  [/\bCPVC\b/gi, "സി.പി.വി.സി"],
  [/\bUPVC\b/gi, "യു.പി.വി.സി"],
  [/\bCGST\b/gi, "സി.ജി.എസ്.ടി"],
  [/\bSGST\b/gi, "എസ്.ജി.എസ്.ടി"],
  [/\bIGST\b/gi, "ഐ.ജി.എസ്.ടി"],
  [/\bLED\b/gi, "എൽ.ഇ.ഡി"],
  [/\bMCB\b/gi, "എം.സി.ബി"],
  [/\bPVC\b/gi, "പി.വി.സി"],
  [/\bSWR\b/gi, "എസ്.ഡബ്ല്യു.ആർ"],
  [/\bGST\b/gi, "ജി.എസ്.ടി"],
  [/\bHSN\b/gi, "എച്ച്.എസ്.എൻ"],
  [/\bCRM\b/gi, "സി.ആർ.എം"],
  [/\bMRP\b/gi, "എം.ആർ.പി"],
  [/\bUPI\b/gi, "യു.പി.ഐ"],
  [/\bB2B\b/gi, "ബി ടു ബി"],
  [/\bB2C\b/gi, "ബി ടു സി"],
  [/\bPO\b/g, "പി.ഒ"],
  [/\bDB\b/g, "ഡി.ബി"],
  [/\bAC\b/g, "എ.സി"],
  [/\bDC\b/g, "ഡി.സി"],

  // Shop Product & Billing Vocabulary
  [/\bBULBS?\b/gi, "ബൾബ്"],
  [/\bBATTENS?\b/gi, "ബാറ്റൺ"],
  [/\bTUBES?\b/gi, "ട്യൂബ്"],
  [/\bLIGHTS?\b/gi, "ലൈറ്റ്"],
  [/\bLAMPS?\b/gi, "ലാമ്പ്"],
  [/\bPANELS?\b/gi, "പാനൽ"],
  [/\bDOWNLIGHTS?\b/gi, "ഡൗൺലൈറ്റ്"],
  [/\bSPOTLIGHTS?\b|\bSPOT\b/gi, "സ്പോട്ട്"],
  [/\bFLOOD\b/gi, "ഫ്ലഡ്"],
  [/\bSTRIPS?\b/gi, "സ്ട്രിപ്പ്"],
  [/\bPROFILES?\b/gi, "പ്രൊഫൈൽ"],
  [/\bFANS?\b/gi, "ഫാൻ"],
  [/\bCEILING\b/gi, "സീലിംഗ്"],
  [/\bEXHAUST\b/gi, "എക്സ്ഹോസ്റ്റ്"],
  [/\bSWITCHES?\b/gi, "സ്വിച്ച്"],
  [/\bSOCKETS?\b/gi, "സോക്കറ്റ്"],
  [/\bPLUGS?\b/gi, "പ്ലഗ്"],
  [/\bREGULATORS?\b/gi, "റെഗുലേറ്റർ"],
  [/\bPLATES?\b/gi, "പ്ലേറ്റ്"],
  [/\bFRAMES?\b/gi, "ഫ്രെയിം"],
  [/\bBOXES?\b|\bBOX\b/gi, "ബോക്സ്"],
  [/\bHOLDERS?\b/gi, "ഹോൾഡർ"],
  [/\bBELLS?\b/gi, "ബെൽ"],
  [/\bWIRES?\b/gi, "വയർ"],
  [/\bCABLES?\b/gi, "കേബിൾ"],
  [/\bCOILS?\b/gi, "കോയിൽ"],
  [/\bPIPES?\b/gi, "പൈപ്പ്"],
  [/\bELBOWS?\b/gi, "എൽബോ"],
  [/\bBENDS?\b/gi, "ബെൻഡ്"],
  [/\bTAPS?\b/gi, "ടാപ്പ്"],
  [/\bMIXERS?\b/gi, "മിക്സർ"],
  [/\bSHOWERS?\b/gi, "ഷവർ"],
  [/\bMOTORS?\b/gi, "മോട്ടോർ"],
  [/\bPUMPS?\b/gi, "പമ്പ്"],
  [/\bMODULAR\b/gi, "മോഡുലാർ"],
  [/\bSURFACE\b/gi, "സർഫസ്"],
  [/\bCONCEALED\b/gi, "കൺസീൽഡ്"],
  [/\bWATERPROOF\b/gi, "വാട്ടർപ്രൂഫ്"],
  [/\bOUTDOOR\b/gi, "ഔട്ട്ഡോർ"],
  [/\bINDOOR\b/gi, "ഇൻഡോർ"],
  [/\bROUND\b/gi, "റൗണ്ട്"],
  [/\bSQUARE\b/gi, "സ്ക്വയർ"],
  [/\bSLIM\b/gi, "സ്ലിം"],
  [/\bMINI\b/gi, "മിനി"],
  [/\bHEAVY\b/gi, "ഹെവി"],
  [/\bPOWER\b/gi, "പവർ"],
  [/\bMETAL\b/gi, "മെറ്റൽ"],
  [/\bGLASS\b/gi, "ഗ്ലാസ്"],
  [/\bCRYSTAL\b/gi, "ക്രിസ്റ്റൽ"],
  [/\bCHANDELIER\b/gi, "ഷാൻഡിലിയർ"],
  [/\bHANGING\b/gi, "ഹാംഗിംഗ്"],
  [/\bPENDANT\b/gi, "പെൻഡന്റ്"],
  [/\bGATE\b/gi, "ഗേറ്റ്"],
  [/\bWALL\b/gi, "വാൾ"],
  [/\bGARDEN\b/gi, "ഗാർഡൻ"],
  [/\bCLOCK\b/gi, "ക്ലോക്ക്"],
  [/\bPLANT\b/gi, "പ്ലാന്റ്"],
  [/\bINTERLOCK\b/gi, "ഇന്റർലോക്ക്"],
  [/\bELECTRICAL\b/gi, "ഇലക്ട്രിക്കൽ"],
  [/\bPLUMBING\b/gi, "പ്ലംബിംഗ്"],

  // Colors
  [/\bWARM\b/gi, "വാം"],
  [/\bWHITE\b/gi, "വൈറ്റ്"],
  [/\bCOOL\b/gi, "കൂൾ"],
  [/\bDAYLIGHT\b/gi, "ഡേലൈറ്റ്"],
  [/\bBLACK\b/gi, "ബ്ലാക്ക്"],
  [/\bBROWN\b/gi, "ബ്രൗൺ"],
  [/\bGREY\b|\bGRAY\b/gi, "ഗ്രേ"],
  [/\bGOLD\b/gi, "ഗോൾഡ്"],
  [/\bGOLDEN\b/gi, "ഗോൾഡൻ"],
  [/\bSILVER\b/gi, "സിൽവർ"],
  [/\bCOPPER\b/gi, "കോപ്പർ"],
  [/\bCHROME\b/gi, "ക്രോം"],
  [/\bBRONZE\b/gi, "ബ്രോൺസ്"],
  [/\bIVORY\b/gi, "ഐവറി"],
  [/\bRED\b/gi, "റെഡ്"],
  [/\bBLUE\b/gi, "ബ്ലൂ"],
  [/\bGREEN\b/gi, "ഗ്രീൻ"],
  [/\bYELLOW\b/gi, "യെല്ലോ"],
  [/\bPINK\b/gi, "പിങ്ക്"],
  [/\bWOOD\b|\bWOODEN\b/gi, "വുഡ്"],

  // Business / Billing Words
  [/\bPRICE\s*1\b/gi, "പ്രൈസ് വൺ"],
  [/\bPRICE\s*2\b/gi, "പ്രൈസ് ടൂ"],
  [/\bPRICE\s*3\b/gi, "പ്രൈസ് ത്രീ"],
  [/\bPRICES?\b/gi, "പ്രൈസ്"],
  [/\bSTOCKS?\b/gi, "സ്റ്റോക്ക്"],
  [/\bBALANCES?\b/gi, "ബാലൻസ്"],
  [/\bCREDITS?\b/gi, "ക്രെഡിറ്റ്"],
  [/\bCASH\b/gi, "ക്യാഷ്"],
  [/\bADVANCES?\b/gi, "അഡ്വാൻസ്"],
  [/\bDISCOUNTS?\b/gi, "ഡിസ്കൗണ്ട്"],
  [/\bLANDING\b/gi, "ലാൻഡിംഗ്"],
  [/\bPURCHASES?\b/gi, "പർച്ചേസ്"],
  [/\bSALES\b/gi, "സെയിൽസ്"],
  [/\bRETURNS?\b/gi, "റിട്ടേൺ"],
  [/\bQUOTATIONS?\b/gi, "കൊട്ടേഷൻ"],
  [/\bORDERS?\b/gi, "ഓർഡർ"],
  [/\bBILLS?\b/gi, "ബിൽ"],
  [/\bINVOICES?\b/gi, "ഇൻവോയ്സ്"],
  [/\bRECEIPTS?\b/gi, "രസീത്"],
  [/\bPAYMENTS?\b/gi, "പെയ്മെന്റ്"],
  [/\bTOTAL\b/gi, "ടോട്ടൽ"],
  [/\bPROFIT\b/gi, "പ്രോഫിറ്റ്"],
  [/\bPENDING\b/gi, "പെൻഡിംഗ്"],
  [/\bOPEN\b/gi, "ഓപ്പൺ"],
  [/\bCLOSED\b/gi, "ക്ലോസ്ഡ്"],
  [/\bSOLVED\b/gi, "സോൾവ്ഡ്"],
  [/\bACTIVE\b/gi, "ആക്ടീവ്"],
  [/\bHIGH\b/gi, "ഹൈ"],
  [/\bMEDIUM\b/gi, "മീഡിയം"],
  [/\bLOW\b/gi, "ലോ"],
  [/\bCUSTOMERS?\b/gi, "കസ്റ്റമർ"],
  [/\bSUPPLIERS?\b/gi, "സപ്ലയർ"],
  [/\bCOMPLAINTS?\b/gi, "കംപ്ലെയിന്റ്"],
  [/\bFOLLOW[\s-]*UPS?\b/gi, "ഫോളോഅപ്പ്"],
  [/\bNOTES?\b/gi, "നോട്ട്"],
  [/\bCODES?\b/gi, "കോഡ്"],
  [/\bITEMS?\b/gi, "ഐറ്റം"],
  [/\bPACKING\b/gi, "പാക്കിംഗ്"],
  [/\bDASHBOARD\b/gi, "ഡാഷ്ബോർഡ്"],
  [/\bREPORT\b/gi, "റിപ്പോർട്ട്"],
  [/\bTAXABLE\b/gi, "ടാക്സബിൾ"],
  [/\bINPUT\b/gi, "ഇൻപുട്ട്"],
  [/\bOUTPUT\b/gi, "ഔട്ട്പുട്ട്"],
  [/\bNET\b/gi, "നെറ്റ്"],
  [/\bPAYABLE\b/gi, "പേയബിൾ"],
  [/\bPLUS\b/gi, "പ്ലസ്"],
  [/\bONLY\b/gi, "മാത്രം"]
];

// Clean phonetic transliteration for any remaining unknown English proper names/model words
// (e.g. "REVISHANKER" -> "രവിശങ്കർ", "GOPUKUMAR" -> "ഗോപുകുമാർ", "BINU" -> "ബിനു")
// Ensures TTS input NEVER begins with ASCII English text that could trigger English-accented Malayalam!
const VOWEL_INDEP = { aa: "ആ", ee: "ഈ", oo: "ഊ", ai: "ഐ", au: "ഔ", a: "അ", e: "എ", i: "ഇ", o: "ഒ", u: "ഉ" };
const VOWEL_SIGN = { aa: "ാ", ee: "ീ", oo: "ൂ", ai: "ൈ", au: "ൗ", a: "", e: "െ", i: "ി", o: "ൊ", u: "ു" };
const CONS_MAP = {
  sh: "ഷ", ch: "ച", th: "ത", dh: "ധ", kh: "ഖ", gh: "ഘ", ph: "ഫ", bh: "ഭ", jh: "ഝ", ng: "ങ", nj: "ഞ",
  k: "ക", c: "ക", q: "ക", g: "ഗ", j: "ജ", t: "ട", d: "ഡ", n: "ന", p: "പ", f: "ഫ", b: "ബ",
  m: "മ", y: "യ", r: "ര", l: "ല", v: "വ", w: "വ", s: "സ", z: "സ", h: "ഹ", x: "ക്സ"
};
const LETTER_NAMES_ML = {
  a: "എ", b: "ബി", c: "സി", d: "ഡി", e: "ഇ", f: "എഫ്", g: "ജി", h: "എച്ച്", i: "ഐ", j: "ജെ",
  k: "കെ", l: "എൽ", m: "എം", n: "എൻ", o: "ഒ", p: "പി", q: "ക്യൂ", r: "ആർ", s: "എസ്", t: "ടി",
  u: "യു", v: "വി", w: "ഡബ്ല്യു", x: "എക്സ്", y: "വൈ", z: "സെഡ്"
};

function transliterateWordToMalayalam(word) {
  const w = word.toLowerCase();
  if (!w) return "";
  // Short uppercase codes/acronyms without vowels (e.g. "YF", "DL", "KL") -> spell out cleanly
  if (w.length <= 3 && !/[aeiou]/.test(w)) {
    return w.split("").map((ch) => LETTER_NAMES_ML[ch] || ch).join(" ");
  }
  let out = "";
  let i = 0;
  while (i < w.length) {
    const two = w.slice(i, i + 2);
    const one = w[i];

    // Check independent vowel at start or after vowel
    if (VOWEL_INDEP[two]) {
      out += VOWEL_INDEP[two];
      i += 2;
      continue;
    }
    if (VOWEL_INDEP[one]) {
      out += VOWEL_INDEP[one];
      i += 1;
      continue;
    }

    // Consonant
    let cons = CONS_MAP[two];
    let step = 2;
    if (!cons) {
      cons = CONS_MAP[one];
      step = 1;
    }
    if (!cons) {
      i += 1;
      continue;
    }
    i += step;

    // Following vowel?
    const vTwo = w.slice(i, i + 2);
    const vOne = w[i];
    if (VOWEL_SIGN[vTwo] !== undefined && vTwo.length === 2) {
      out += cons + VOWEL_SIGN[vTwo];
      i += 2;
    } else if (vOne && VOWEL_SIGN[vOne] !== undefined) {
      out += cons + VOWEL_SIGN[vOne];
      i += 1;
    } else {
      // Chillu endings or virama
      if (cons === "ര") out += "ർ";
      else if (cons === "ന") out += "ൻ";
      else if (cons === "ല") out += "ൽ";
      else out += cons + "്";
    }
  }
  return out || word;
}

export function stripForSpeech(text, langMode = "ml-en") {
  let s = String(text || "")
    .replace(/\*\*/g, "")
    .replace(/[`#*_~]/g, "")
    .replace(/₹\s*([0-9,]+)\.00\b/g, "$1 രൂപ")
    .replace(/₹\s*([0-9,]+)\.(\d{1,2})\b/g, (_, rs, ps) => Number(ps) === 0 ? `${rs} രൂപ` : `${rs} രൂപ ${Number(ps)} പൈസ`)
    .replace(/₹\s*([0-9,]+)/g, "$1 രൂപ")
    .replace(/(\d+(?:\.\d+)?)\s*%/g, "$1 ശതമാനം")
    .replace(/\b(\d+(?:\.\d+)?)\s*KW\b/gi, "$1 കിലോവാട്ട്")
    .replace(/\b(\d+(?:\.\d+)?)\s*W\b/gi, "$1 വാട്ട്")
    .replace(/\b(\d+(?:\.\d+)?)\s*SQ\.?\s*MM\b/gi, "$1 സ്ക്വയർ എം.എം")
    .replace(/\b(\d+(?:\.\d+)?)\s*MM\b/gi, "$1 എം.എം")
    .replace(/\b(\d+(?:\.\d+)?)\s*CM\b/gi, "$1 സെന്റിമീറ്റർ")
    .replace(/\b(\d+(?:\.\d+)?)\s*MTR\b|\b(\d+(?:\.\d+)?)\s*METERS?\b/gi, (_, a, b) => `${a || b} മീറ്റർ`)
    .replace(/\b(\d+(?:\.\d+)?)\s*FT\b/gi, "$1 അടി")
    .replace(/\b(\d+(?:\.\d+)?)\s*INCH(?:ES)?\b/gi, "$1 ഇഞ്ച്")
    .replace(/\b(\d+(?:\.\d+)?)\s*AMP?S?\b|\b(\d+(?:\.\d+)?)\s*A\b/gi, (_, a, b) => `${a || b} ആമ്പിയർ`)
    .replace(/\b(\d+(?:\.\d+)?)\s*V\b/gi, "$1 വോൾട്ട്")
    .replace(/\b(\d+(?:\.\d+)?)\s*K\b/gi, "$1 കെ")
    .replace(/\b(\d+(?:\.\d+)?)\s*M\b/gi, "$1 മോഡ്യൂൾ")
    .replace(/\b(\d+)\s*WAY\b/gi, "$1 വേ")
    .replace(/\b(\d+)\s*POLE\b/gi, "$1 പോൾ")
    .replace(/\bNOS\b|\bPCS\b/gi, "എണ്ണം")
    .replace(/-([\u0D00-\u0D7F]+)/g, " $1")
    .replace(/\n+/g, ". ");

  // If user chose pure English language setting, don't force Malayalam script
  if (langMode === "en") {
    return s.replace(/\s+/g, " ").trim();
  }

  // Convert shop brands & terms into pure Malayalam script
  for (const [regex, ml] of SHOP_WORDS_ML) {
    s = s.replace(regex, ml);
  }

  // Transliterate any remaining Latin words (customer names, obscure model names, codes)
  // so 100% of the spoken string is Malayalam script -> ZERO English accent in Gemini TTS!
  s = s.replace(/\b([A-Za-z]{2,})\b/g, (_, w) => transliterateWordToMalayalam(w));
  s = s.replace(/\b([A-Za-z])\b/g, (_, ch) => LETTER_NAMES_ML[ch.toLowerCase()] || ch);

  return s.replace(/\s+/g, " ").trim();
}
