// What a label says, made into what the cellar keeps. The model reads; this file decides what its
// answer means, the same way every time: a country is one word for one country ("ITALIA", "Italie"
// and "Italy" are one filter choice, not three), a grape is one entry in a list (so "Syrah" finds
// every blend with Syrah in it), a year is a number of its own and not part of the name, and words
// printed in capitals are not shouted back at the person. Pure: no ctx, no device.

export const COLOURS = ["red", "white", "rose", "orange", "sparkling", "sweet", "fortified"] as const;
export type Colour = (typeof COLOURS)[number];

/** What is asked of the reading: one bottle, from one or two photos of it. */
export const LABEL = {
  readable: "boolean",
  name: "text?",
  producer: "text?",
  vintage: "number?",
  colour: { oneOf: COLOURS, optional: true },
  grapes: ["text"],
  region: "text?",
  country: "text?",
  alcohol: "number?",
  organic: "boolean?",
} as const;

export interface LabelAnswer {
  readable: boolean;
  name?: string | null;
  producer?: string | null;
  vintage?: number | null;
  colour?: string | null;
  grapes?: readonly string[] | null;
  region?: string | null;
  country?: string | null;
  alcohol?: number | null;
  organic?: boolean | null;
}

export const INSTRUCTIONS = [
  "One or two photos of the same wine bottle: its front label, and perhaps its back label.",
  "Take only what is printed on the bottle; leave out what is not there. Do not guess from the name.",
  "readable: false when no wine label can be read (blurred, too dark, not a bottle).",
  "name: the wine's own name or its appellation, without the year and without the producer.",
  "producer: the estate, domaine, cantina or winemaker.",
  "vintage: the harvest year, four digits. Not a bottling date, not a lot number.",
  "colour: red, white, rose, orange, sparkling, sweet or fortified.",
  "grapes: each grape variety once, without percentages. Empty when none is printed.",
  "region: the appellation or region. country: its name in English.",
  "alcohol: percent by volume, as a number.",
  "organic: true only when the label says so or carries an organic certification mark.",
  "Write names in ordinary capitalisation even when the label prints them in capitals.",
].join("\n");

const SMALL = new Set(["de", "du", "des", "la", "le", "les", "di", "del", "della", "delle", "dei", "da", "do", "dos", "e", "et", "y", "en", "von", "of", "the", "and", "sur", "sous"]);

/** One word, or one part of a hyphenated one. `first`: it opens the text, so it takes a capital whatever it is. */
const capital = (word: string, first: boolean): string => {
  // d'Asti, l'Hérault: the name's capital is the letter after the apostrophe.
  const cut = /^([dl])['’](.+)$/i.exec(word);
  if (cut) return `${first ? cut[1]!.toUpperCase() : cut[1]!.toLowerCase()}'${capital(cut[2]!, true)}`;
  if (!first && SMALL.has(word.toLocaleLowerCase())) return word.toLocaleLowerCase();
  return word.charAt(0).toLocaleUpperCase() + word.slice(1).toLocaleLowerCase();
};

/**
 * Text as a person would write it: trimmed, single spaces, and capitals put right when the WHOLE
 * text is in capitals. "LANGHE" becomes "Langhe" and "CÔTES-DU-RHÔNE" "Côtes-du-Rhône";
 * "Crozes-Hermitage" and "le Puy" are left alone, because somebody chose them.
 */
export function tidy(value: unknown): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!text) return "";
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length < 2 || letters !== letters.toLocaleUpperCase() || letters === letters.toLocaleLowerCase()) return text;
  return text
    .split(" ")
    .map((word, i) =>
      word
        .split("-")
        .map((part, j) => capital(part, i === 0 && j === 0))
        .join("-"),
    )
    .join(" ");
}

const plain = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const COUNTRIES: Record<string, string> = {
  italia: "Italy", italie: "Italy", italien: "Italy", italy: "Italy",
  france: "France", francia: "France", frankreich: "France", franca: "France",
  espana: "Spain", espagne: "Spain", spanien: "Spain", spagna: "Spain", espanha: "Spain", spain: "Spain",
  portugal: "Portugal", portogallo: "Portugal",
  deutschland: "Germany", allemagne: "Germany", germania: "Germany", alemania: "Germany", germany: "Germany",
  osterreich: "Austria", autriche: "Austria", austria: "Austria",
  schweiz: "Switzerland", suisse: "Switzerland", svizzera: "Switzerland", switzerland: "Switzerland",
  hellas: "Greece", ellada: "Greece", grece: "Greece", grecia: "Greece", griechenland: "Greece", greece: "Greece",
  magyarorszag: "Hungary", hongrie: "Hungary", ungarn: "Hungary", hungary: "Hungary",
  brasil: "Brazil", bresil: "Brazil", brazil: "Brazil",
  argentina: "Argentina", argentine: "Argentina",
  chile: "Chile", chili: "Chile",
  usa: "United States", "u s a": "United States", "united states": "United States", "united states of america": "United States", "etats unis": "United States", "estados unidos": "United States",
  "south africa": "South Africa", "suid afrika": "South Africa", "afrique du sud": "South Africa",
  australia: "Australia", australie: "Australia",
  "new zealand": "New Zealand", "nouvelle zelande": "New Zealand",
  polska: "Poland", pologne: "Poland", poland: "Poland",
  slovenija: "Slovenia", slovenia: "Slovenia",
  hrvatska: "Croatia", croatia: "Croatia", croazia: "Croatia",
  sakartvelo: "Georgia", georgia: "Georgia", georgie: "Georgia",
  romania: "Romania", roumanie: "Romania",
  liban: "Lebanon", lebanon: "Lebanon",
  uruguay: "Uruguay",
  england: "England", "united kingdom": "United Kingdom",
};

/** One name per country, in English; a country this list does not know is kept as written, tidied. */
export function country(value: unknown): string {
  const text = tidy(value);
  if (!text) return "";
  return COUNTRIES[plain(text).replace(/^(product|produce|produit|prodotto|producto|produto|wine|vin|vino|vinho) (of|de|d|di|in) /, "")] ?? text;
}

/**
 * The grapes, one entry each: from a list, or from one line however it was punctuated
 * ("Grenache - Cinsault - Syrah", "60% Merlot, 40% Cabernet Franc", "Syrah / Viognier").
 */
export function grapes(value: unknown): string[] {
  const parts = (Array.isArray(value) ? value : [value]).flatMap((v) =>
    typeof v === "string" ? v.split(/\s*[,;/+&]\s*|\s+[-–—]\s+|\s+(?:and|et|e|y|und)\s+/i) : [],
  );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const name = tidy(part.replace(/\d+(?:[.,]\d+)?\s*%/g, "").replace(/^[\s.:-]+|[\s.:-]+$/g, ""));
    const key = plain(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

const WORDS_FOR: Array<[Colour, RegExp]> = [
  ["sparkling", /sparkling|spumante|frizzante|champagne|cremant|cava\b|sekt|mousseux|petillant|prosecco|espumante|brut\b/],
  ["fortified", /fortified|port\b|porto\b|sherry|jerez|madeira|marsala|vin doux naturel|liquoroso/],
  ["sweet", /sweet|dolce|doux|moelleux|liquoreux|passito|dessert|suss|dulce|doce|late harvest|vendanges tardives/],
  ["orange", /orange|amber|macerat|skin contact|ramato/],
  ["rose", /rose\b|rosato|rosado|rosee|blush/],
  ["white", /white|blanc|bianco|blanco|branco|weiss/],
  ["red", /red\b|rouge|rosso|tinto|rot\b|rotwein/],
];

/** The colour, from the model's word or from the label's own ("Rosso", "Blanc de blancs"). */
export function colour(value: unknown): Colour | "" {
  const text = plain(typeof value === "string" ? value : "");
  if (!text) return "";
  if ((COLOURS as readonly string[]).includes(text)) return text as Colour;
  return WORDS_FOR.find(([, words]) => words.test(text))?.[0] ?? "";
}

const FIRST_YEAR = 1900;
/** A year, with the few words before it: they say whether it is a harvest or the house's own age. */
const YEARS = /(?:^|[^\d])((?:19|20)\d{2})(?!\d)/g;
const FOUNDED = /(depuis|since|dal|desde|seit|fond[eé]e?s?( en)?|fondat[ao]( nel)?|founded( in)?|established( in)?|est\.?|anno|gegr[uü]ndet|casa fundada( en| em)?|dal lontano)\W*$/i;
const HARVEST = /(r[eé]colte|vendemmia|annata|mill[eé]sime|vintage|harvest|cosecha|a[nñ]ada|colheita|safra|jahrgang|vendange)\W*$/i;

/** The years written in a text that can be a harvest: not after "depuis" or "since", a harvest word's first. */
function yearsIn(text: string, fits: (n: number) => boolean): number[] {
  const named: number[] = [];
  const plain: number[] = [];
  for (const found of text.matchAll(YEARS)) {
    const year = Number(found[1]);
    const before = text.slice(Math.max(0, found.index + found[0].indexOf(found[1]!) - 24), found.index + found[0].indexOf(found[1]!));
    if (!fits(year) || FOUNDED.test(before)) continue;
    (HARVEST.test(before) ? named : plain).push(year);
  }
  return [...named, ...plain];
}

/**
 * A harvest year: a number that can be one, or the year written in one of `texts`, the first text
 * that has one. A label also prints the year the house was founded ("depuis 1909"): never that one.
 */
export function vintage(value: unknown, thisYear: number, ...texts: unknown[]): number | null {
  const fits = (n: number): boolean => Number.isInteger(n) && n >= FIRST_YEAR && n <= thisYear;
  if (typeof value === "number" && fits(value)) return value;
  for (const text of [value, ...texts]) {
    const found = typeof text === "string" ? yearsIn(text, fits) : [];
    if (found.length) return found[0]!;
  }
  return null;
}

/** A name without the year in it: "Morgon 2023" is the wine Morgon, of the year 2023. */
export function withoutYear(name: string, year: number | null): string {
  if (year === null) return name;
  const out = name.replace(new RegExp(`(^|[\\s,(-])${year}(?=$|[\\s,)-])`), "$1").replace(/\(\s*\)/g, "").replace(/\s+/g, " ").replace(/^[\s,-]+|[\s,-]+$/g, "");
  return out || name;
}

/**
 * A name off a label. A model also answers all in small letters ("domaine le trébuchet", "cabernet
 * sauvignon"), which no label prints: those get their capitals too. Only for what was READ, never
 * for what a person typed, who may have meant "le Puy".
 */
export function named(value: unknown): string {
  const text = tidy(value);
  const letters = text.replace(/[^\p{L}]/gu, "");
  return letters.length >= 2 && letters === letters.toLocaleLowerCase() && letters !== letters.toLocaleUpperCase() ? tidy(text.toLocaleUpperCase()) : text;
}

const percent = (value: unknown): number | null => (typeof value === "number" && value > 0 && value <= 25 ? Math.round(value * 10) / 10 : null);

/** A bottle's fields, by key. Only what was found is there: a field left out keeps what it has. */
export type BottleValues = Partial<{ name: string; producer: string; vintage: number; colour: Colour; grapes: string[]; region: string; country: string; alcohol: number; organic: boolean }>;

/** What a reading found, as the values a bottle takes. */
export function fromLabel(read: LabelAnswer, thisYear: number): BottleValues {
  const year = vintage(read.vintage, thisYear, read.name);
  const values: BottleValues = {};
  const name = withoutYear(named(read.name), year);
  if (name) values.name = name;
  const producer = named(read.producer);
  if (producer) values.producer = producer;
  if (year !== null) values.vintage = year;
  const tone = colour(read.colour);
  if (tone) values.colour = tone;
  const list = grapes(read.grapes ?? []).map(named);
  if (list.length) values.grapes = list;
  const region = named(read.region);
  if (region) values.region = region;
  const land = named(country(read.country));
  if (land) values.country = land;
  const strength = percent(read.alcohol);
  if (strength !== null) values.alcohol = strength;
  if (read.organic === true) values.organic = true;
  return values;
}

/**
 * A bottle kept by the first version of the app, as this one keeps it (the 1.0.0 → 2.0.0 migration).
 * Nothing the person had is thrown away: the one line of grapes becomes the list, the year leaves the
 * name for its own field, the label's text moves to the notes it always was, and each bottle counts
 * as one in the cellar.
 */
export function upgrade<T extends Record<string, unknown>>(old: T, thisYear: number): T {
  const { grape, description, ...rest } = old;
  const year = vintage(old.vintage, thisYear, old.name, description);
  const out: Record<string, unknown> = {
    ...rest,
    name: withoutYear(tidy(old.name), vintage(null, thisYear, old.name)) || old.name,
    producer: tidy(old.producer),
    region: tidy(old.region),
    country: country(old.country),
    grapes: Array.isArray(old.grapes) ? old.grapes : grapes(grape),
    bottles: typeof old.bottles === "number" ? old.bottles : 1,
  };
  if (year !== null) out.vintage = year;
  if (typeof description === "string" && description.trim() && !old.notes) out.notes = description.trim();
  return out as T;
}
