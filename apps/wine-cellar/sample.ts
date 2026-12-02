// The cellar a demo link opens on (docs/04 §Demo): a few made-up bottles and two tastings, so the
// first screen shows a cellar, not an empty page. The wines and their makers are invented; the
// regions and grapes are real, so the filters have something true to show. Each label is drawn here
// as a small SVG, a few hundred bytes, in place of a photo, and the years count back from today, so
// the "Open next" page always has something on it.

import type { Ctx } from "potyro";
import type { Colour } from "./label.js";

interface Sample {
  name: string;
  producer: string;
  /** Years before this one. */
  age: number;
  colour: Colour;
  grapes: string[];
  region: string;
  country: string;
  alcohol: number;
  bio?: boolean;
  bottles: number;
  /** The window, in years from now: [from, until]. */
  window?: [number, number];
  price?: number;
  shop?: string;
  place?: string;
  tasted?: { rating: number; note: string; daysAgo: number };
}

const SAMPLES: Sample[] = [
  { name: "Morgon", producer: "Domaine des Trois Pierres", age: 3, colour: "red", grapes: ["Gamay"], region: "Beaujolais", country: "France", alcohol: 13, bio: true, bottles: 3, window: [-1, 2], price: 1800, shop: "The corner wine shop", place: "Rack, top row" },
  { name: "Langhe Nebbiolo", producer: "Cascina Rovere", age: 4, colour: "red", grapes: ["Nebbiolo"], region: "Langhe", country: "Italy", alcohol: 14, bottles: 2, window: [0, 4], price: 2200, place: "Rack, top row", tasted: { rating: 4, note: "Roses and tar, still a little firm. Better with food.", daysAgo: 20 } },
  { name: "Naoussa", producer: "Ktima Aetos", age: 6, colour: "red", grapes: ["Xinomavro"], region: "Naoussa", country: "Greece", alcohol: 13.5, bottles: 1, window: [-3, 0], price: 1950, place: "Rack, bottom row" },
  { name: "Côtes-du-Rhône", producer: "Cave du Vieux Moulin", age: 2, colour: "red", grapes: ["Grenache", "Syrah", "Carignan"], region: "Vallée du Rhône", country: "France", alcohol: 14.5, bio: true, bottles: 6, price: 950, shop: "Saturday market", place: "Box under the stairs" },
  { name: "Soave Classico", producer: "Corte Biancospino", age: 1, colour: "white", grapes: ["Garganega"], region: "Soave", country: "Italy", alcohol: 12.5, bottles: 2, window: [-1, 1], price: 1300, place: "Fridge door" },
  { name: "Riesling Kabinett", producer: "Weingut Sonnenhang", age: 5, colour: "white", grapes: ["Riesling"], region: "Mosel", country: "Germany", alcohol: 8.5, bottles: 1, window: [2, 12], price: 1600, place: "Rack, bottom row" },
  { name: "Rosé de Provence", producer: "Mas de la Garrigue", age: 2, colour: "rose", grapes: ["Grenache", "Cinsault", "Syrah"], region: "Provence", country: "France", alcohol: 12.5, bio: true, bottles: 1, window: [-2, -1], price: 1200, place: "Fridge door" },
  { name: "Crémant Brut", producer: "Maison Hirondelle", age: 3, colour: "sparkling", grapes: ["Chardonnay", "Pinot Noir"], region: "Bourgogne", country: "France", alcohol: 12, bottles: 0, price: 1500, tasted: { rating: 5, note: "Opened for the birthday. Fine bubbles, green apple, gone in an hour.", daysAgo: 6 } },
];

const INK: Record<Colour, string> = { red: "#6b1f33", white: "#8a7a2e", rose: "#b5586a", orange: "#b06a2a", sparkling: "#5b6f7a", sweet: "#a07a1c", fortified: "#4a2a1a" };

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** A label for a made-up wine: paper, a rule, the name, the year, the maker. */
export function labelSvg(s: { name: string; producer: string; year: number; region: string; colour: Colour }): string {
  const ink = INK[s.colour];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800">`,
    `<rect width="600" height="800" fill="#f4eee1"/>`,
    `<rect x="24" y="24" width="552" height="752" fill="none" stroke="${ink}" stroke-width="3"/>`,
    `<circle cx="300" cy="210" r="64" fill="none" stroke="${ink}" stroke-width="3"/>`,
    `<path d="M300 162v96M262 210h76" stroke="${ink}" stroke-width="3"/>`,
    `<g font-family="Georgia,serif" text-anchor="middle" fill="${ink}">`,
    `<text x="300" y="390" font-size="54">${esc(s.name)}</text>`,
    `<text x="300" y="470" font-size="72" font-weight="bold">${s.year}</text>`,
    `<text x="300" y="560" font-size="26" letter-spacing="4">${esc(s.region.toUpperCase())}</text>`,
    `<text x="300" y="700" font-size="28" font-style="italic">${esc(s.producer)}</text>`,
    `<text x="300" y="80" font-size="20" letter-spacing="6" opacity="0.6">SAMPLE</text>`,
    `</g></svg>`,
  ].join("");
}

/** The sample cellar, as the values each bottle is created with (without its picture). */
export function sampleBottles(now: Date): Array<Record<string, unknown> & { sample: Sample; year: number }> {
  const thisYear = now.getFullYear();
  return SAMPLES.map((s) => ({
    sample: s,
    year: thisYear - s.age,
    name: s.name,
    producer: s.producer,
    vintage: thisYear - s.age,
    colour: s.colour,
    grapes: s.grapes,
    region: s.region,
    country: s.country,
    alcohol: s.alcohol,
    bio: s.bio === true,
    bottles: s.bottles,
    ...(s.window ? { drinkFrom: thisYear + s.window[0], drinkUntil: thisYear + s.window[1] } : {}),
    ...(s.price ? { price: s.price } : {}),
    ...(s.shop ? { shop: s.shop } : {}),
    ...(s.place ? { place: s.place } : {}),
    ...(s.tasted ? { rating: s.tasted.rating } : {}),
  }));
}

const DAY = 24 * 60 * 60 * 1000;

export async function demo(ctx: Ctx): Promise<void> {
  const now = ctx.now();
  for (const { sample, year, ...values } of sampleBottles(now)) {
    const photoFront = await ctx.media.put(new Blob([labelSvg({ ...sample, year })], { type: "image/svg+xml" }));
    const bottle = await ctx.create("bottle", { ...values, photoFront });
    if (sample.tasted) {
      await ctx.create("tasting", {
        bottle: bottle.id,
        wine: `${sample.name} ${year}`,
        when: new Date(now.getTime() - sample.tasted.daysAgo * DAY),
        rating: sample.tasted.rating,
        note: sample.tasted.note,
      });
    }
  }
}
