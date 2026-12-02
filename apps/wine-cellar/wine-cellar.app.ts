// Wine Cellar: scan a label and the bottle is filed, with how many are left, when to drink it and
// what you thought of it the last time.
//
// A bottle is the wine AND your bottles of it: what the label says (name, year, grapes, where it is
// from) beside what only you know (how many are left, where they lie, what they cost, when to open
// them). "Drank one" takes a bottle off the count and keeps a tasting: the day, a rating, a note.
//
// The reading is one `ctx.caps.ai.extract` (docs/23) of the front label and, when there is one, the
// back; what its answer means is the app's own (label.ts), the same every time. In the form the scan
// is a `fill`: it never replaces what the person typed without asking. A model reads; a person decides.
//
// Every screen is a built-in view, so a friend who opens a shared cellar runs all of it sealed.

import { defineApp, type Ctx, type Resolved } from "potyro";
import { byWindow, drinkNow, inCellar, left, origin, remindAt, stars, state, title, windowText } from "./cellar.js";
import { upgrade } from "./label.js";
import { demo } from "./sample.js";
import { scanBottle, scanLabel, scanMore } from "./scan.js";

const STATE_WORDS = { last: "Last year of its window", ready: "Ready to drink", past: "Past its window", wait: "Too young", open: "Any time" };
// Five short choices on one row of a phone: "1 ★" to "5 ★". The tasting shows them as ★★★★☆.
const RATINGS = ["1", "2", "3", "4", "5"];
const RATING_WORDS = Object.fromEntries(RATINGS.map((n) => [n, `${n} ★`]));

const bottlesText = (n: number): string => (n === 1 ? "1 bottle" : `${n} bottles`);

/** Drank one: a bottle off the count, and a tasting kept. */
async function drink(bottle: Resolved, ctx: Ctx, input?: unknown): Promise<void> {
  const said = (input ?? {}) as { rating?: string; note?: string; when?: Date };
  const rating = said.rating ? Number(said.rating) : undefined;
  await ctx.create("tasting", {
    bottle: bottle.id,
    wine: title(bottle),
    when: said.when ?? ctx.now(),
    ...(rating ? { rating } : {}),
    ...(said.note?.trim() ? { note: said.note.trim() } : {}),
  });
  const had = left(bottle);
  if (had > 0) await ctx.increment("bottle", bottle.id, "bottles", -1);
  ctx.ui.toast(had > 1 ? `${title(bottle)}: ${bottlesText(had - 1)} left` : `That was the last ${title(bottle)}`);
}

export default defineApp({
  id: "wine-cellar",
  name: "Wine Cellar",
  icon: "wine",
  version: "2.1.0",
  schemaVersion: 2,
  language: "en",
  theme: { accent: "#8c2f4b" },
  nav: "tabs",
  permissions: { camera: true, ai: true, notifications: true },
  demo,
  quickActions: [{ id: "add-bottle", label: "Add by hand", icon: "pencil", entity: "bottle", mode: "form", open: true, prefill: { bottles: 1 } }],
  entities: {
    bottle: {
      label: "Bottle",
      icon: "wine",
      displayField: "name",
      fields: {
        photoFront: { type: "media", accept: "image", label: "Front label" },
        photoBack: { type: "media", accept: "image", label: "Back label" },
        name: { type: "text", required: true, label: "Wine", placeholder: "Morgon" },
        vintage: { type: "number", integer: true, min: 1900, max: 2100, width: "half", label: "Year" },
        // Written out here, not taken from COLOURS: the shell's Data page reads a field from this text
        // without running the app, and can only edit one it can read whole. A test keeps the two the same.
        colour: { type: "enum", options: ["red", "white", "rose", "orange", "sparkling", "sweet", "fortified"], labels: { red: "Red", white: "White", rose: "Rosé", orange: "Orange", sparkling: "Sparkling", sweet: "Sweet", fortified: "Fortified" }, colors: { red: "red", white: "yellow", rose: "pink", orange: "orange", sparkling: "teal", sweet: "purple", fortified: "grey" }, control: "picker", width: "half", label: "Colour" },
        producer: { type: "text", suggest: true, label: "Producer" },
        grapes: { type: "tags", label: "Grapes" },
        region: { type: "text", suggest: true, width: "half", label: "Region" },
        country: { type: "text", suggest: true, width: "half", label: "Country" },
        alcohol: { type: "number", unit: "%", min: 0, max: 25, step: 0.1, width: "half", label: "Alcohol" },
        organic: { type: "boolean", default: false, width: "half", label: "Organic" },
        bottles: { type: "number", integer: true, min: 0, default: 1, width: "half", label: "Bottles left" },
        place: { type: "text", suggest: true, width: "half", label: "Where it is", placeholder: "Rack, top row" },
        drinkFrom: { type: "number", integer: true, min: 1900, max: 2200, width: "half", label: "Drink from", help: "A year. Leave empty when any time is fine." },
        drinkUntil: { type: "number", integer: true, min: 1900, max: 2200, width: "half", label: "Drink until" },
        price: { type: "money", min: 0, width: "half", label: "Price a bottle" },
        shop: { type: "text", suggest: true, width: "half", label: "Bought at" },
        notes: { type: "text", multiline: true, label: "Notes" },
      },
      groups: [
        { fields: ["name", "vintage", "colour", "producer"] },
        { title: "In the cellar", fields: ["bottles", "place", "drinkFrom", "drinkUntil"] },
        { title: "The wine", fields: ["grapes", "region", "country", "alcohol", "organic"] },
        { title: "Bought", fields: ["price", "shop"], collapsed: true },
        { title: "Labels", fields: ["photoFront", "photoBack"] },
        { title: "Notes", fields: ["notes"], collapsed: true },
      ],
      fill: [
        {
          label: "Scan label",
          icon: "camera",
          description: "Photograph the front or the back label and AI fills in the wine. The photo is sent to an AI service.",
          run: (_draft, ctx) => scanLabel(ctx),
        },
      ],
      computed: {
        title: { value: (b) => title(b), label: "Wine" },
        origin: { value: (b) => origin(b), label: "From" },
        left: { value: (b) => (left(b) > 1 ? bottlesText(left(b)) : left(b) === 0 ? "None left" : null), label: "Left" },
        // "Ready to drink · 2024–2030"; a bottle with no window says so in words, never as a dash.
        drink: { value: (b, ctx) => [STATE_WORDS[state(b, ctx.now())], windowText(b)].filter(Boolean).join(" · "), label: "Drink" },
        when: { value: (b, ctx) => state(b, ctx.now()), label: "When to drink", labels: STATE_WORDS },
        // The rating of the latest tasting, read from the tastings: it is kept once, where it was given.
        liked: {
          value: async (b, ctx) => {
            const mine = (await ctx.query("tasting")).filter((t) => (t.bottle as { id?: string } | string | undefined) === b.id || (t.bottle as { id?: string } | undefined)?.id === b.id);
            const rated = mine.filter((t) => typeof t.rating === "number").sort((x, y) => +new Date(String(y.when)) - +new Date(String(x.when)));
            return stars(rated[0]?.rating) || null;
          },
          label: "Last time",
        },
      },
      actions: {
        drink: {
          label: "Drank one",
          icon: "wine",
          description: "Take one bottle off the count and keep how it was: a rating and a note.",
          input: {
            rating: { type: "enum", options: RATINGS, labels: RATING_WORDS, control: "segmented", label: "How was it?" },
            note: { type: "text", multiline: true, label: "Tasting note", placeholder: "What it smelled and tasted of, who was there" },
            when: { type: "datetime", precision: "day", label: "When", help: "Leave it empty for today." },
          },
          run: drink,
        },
        scan: {
          label: "Scan label",
          icon: "camera",
          description: "Photograph the front or the back label of this bottle. The photo is kept as that side, and AI fills in what is still empty.",
          run: scanMore,
        },
        another: {
          label: "Add a bottle",
          icon: "plus",
          description: "One more bottle of this wine came into the cellar.",
          run: async (b, ctx) => {
            await ctx.increment("bottle", b.id, "bottles", 1);
            ctx.ui.toast(`${title(b)}: ${bottlesText(left(b) + 1)} now`);
          },
        },
      },
    },
    tasting: {
      label: "Tasting",
      icon: "notebook-pen",
      displayField: "what",
      fields: {
        bottle: { type: "relation", to: "bottle", label: "Bottle" },
        // The wine's name as it was that day: a tasting outlives the bottle it came from.
        wine: { type: "text", label: "Wine" },
        when: { type: "datetime", precision: "day", required: true, default: (ctx: Ctx) => ctx.now(), label: "When" },
        rating: { type: "number", integer: true, min: 1, max: 5, label: "Rating" },
        note: { type: "text", multiline: true, label: "Tasting note" },
      },
      computed: {
        stars: { value: (t) => stars(t.rating) || null, label: "Rating" },
        // A tasting added by hand from a bottle's page has the bottle but may have no name typed.
        what: { value: (t) => String(t.wine ?? "").trim() || "A tasting", label: "Wine" },
      },
    },
  },
  pages: [
    {
      id: "cellar",
      title: "Cellar",
      icon: "wine",
      summary: [
        { label: "Bottles", value: (rows) => rows.reduce((n, b) => n + left(b), 0) },
        { label: "Ready to open", value: (rows, ctx) => rows.filter((b) => drinkNow(b, ctx.now())).length },
      ],
      actions: [{ label: "Scan a bottle", icon: "camera", run: scanBottle }],
      view: {
        type: "list",
        entity: "bottle",
        money: false,
        display: { primary: "title", secondary: "origin", media: "photoFront", badges: ["left"] },
        group: "colour",
        filters: [
          { label: "Search", param: "q", type: "text", placeholder: "Wine, producer, grape, region…" },
          { label: "Country", param: "country", from: "country", multi: true },
          { label: "Grape", param: "grape", from: "grapes", multi: true },
          { label: "Organic", param: "organic", type: "boolean" },
          { label: "Finished too", param: "all", type: "boolean" },
        ],
        filter: (b, ctx) => {
          if (!ctx.params.all && !inCellar(b)) return false;
          const q = String(ctx.params.q ?? "").trim().toLocaleLowerCase();
          if (q && ![b.name, b.producer, b.region, b.country, b.vintage, ...(Array.isArray(b.grapes) ? b.grapes : [])].some((v) => String(v ?? "").toLocaleLowerCase().includes(q))) return false;
          const countries = [ctx.params.country ?? []].flat();
          if (countries.length && !countries.includes(b.country)) return false;
          const wanted = [ctx.params.grape ?? []].flat();
          if (wanted.length && !wanted.some((g) => (Array.isArray(b.grapes) ? b.grapes : []).includes(g))) return false;
          return !(ctx.params.organic && !b.organic);
        },
        sort: (a, b) => title(a).localeCompare(title(b)),
        emptyText: "Scan a bottle's label and it is filed here: the wine, its year, its grapes, where it is from. Or add one by hand.",
        onOpen: { page: "bottle", param: { bottleId: "id" } },
      },
    },
    {
      id: "next",
      title: "Open next",
      icon: "calendar-clock",
      view: {
        type: "list",
        entity: "bottle",
        money: false,
        filter: (b, ctx) => drinkNow(b, ctx.now()),
        sort: byWindow,
        group: "when",
        display: { primary: "title", secondary: (b) => [windowText(b), origin(b)].filter(Boolean).join(" · "), media: "photoFront", badges: ["left"] },
        emptyText: "Bottles whose time has come show here. Give a bottle a “Drink from” or “Drink until” year and it will find its way.",
        onOpen: { page: "bottle", param: { bottleId: "id" } },
      },
    },
    {
      id: "drunk",
      title: "Drunk",
      icon: "notebook-pen",
      view: {
        type: "timeline",
        entity: "tasting",
        date: "when",
        groupBy: "month",
        display: { primary: "what", secondary: (t) => [stars(t.rating), t.note].filter(Boolean).join("  ") },
        emptyText: "Tap “Drank one” on a bottle: the day, your rating and your note are kept here.",
        onOpen: { page: "tasting", param: { tastingId: "id" } },
      },
    },
    {
      id: "bottle",
      title: "Bottle",
      hidden: true,
      view: {
        type: "detail",
        entity: "bottle",
        param: "bottleId",
        media: "photoFront",
        cover: "banner",
        facts: ["colour", "vintage", "liked"],
        primaryAction: "drink",
        actions: ["scan", "another"],
        sections: [
          { title: "In the cellar", fields: ["bottles", "place", "drink"] },
          { title: "The wine", fields: ["producer", "grapes", "region", "country", "alcohol", "organic"] },
          { title: "Tastings", related: { entity: "tasting", via: "bottle", view: "timeline", date: "when", display: { primary: "stars", secondary: "note" }, onOpen: { page: "tasting", param: { tastingId: "id" } } } },
          { title: "Bought", fields: ["price", "shop"], collapsed: true },
          { title: "Labels", fields: ["photoFront", "photoBack"] },
          { title: "Notes", fields: ["notes"] },
        ],
      },
    },
    {
      id: "tasting",
      title: "Tasting",
      hidden: true,
      view: {
        type: "detail",
        entity: "tasting",
        param: "tastingId",
        facts: ["stars", "when"],
        actions: [{ label: "Open the bottle's page", navigate: { page: "bottle", param: { bottleId: "bottle" } } }],
        sections: [{ fields: ["note"] }],
      },
    },
  ],
  reminders: [
    {
      id: "window",
      entity: "bottle",
      when: (b, ctx) => remindAt(b, ctx.now()),
      title: (b) => `Last year for ${title(b)}`,
      body: (b) => `${left(b) === 1 ? "You have 1 bottle" : `You have ${left(b)} bottles`}, and its window ends this year.`,
    },
  ],
  // The first version kept one line of grapes, the year inside the name and the label's text as a
  // description, and did not count bottles. Its only entity was the bottle, so every record is one.
  //
  // 2.1.0 calls things by their names for whoever reads the data outside the app, on the Data page or
  // in an exported database: "organic", where the first version said "bio"; and a bottle no longer
  // carries a copy of its last tasting's rating.
  migrations: [
    { from: "1.0.0", to: "2.0.0", steps: [{ transform: (record) => upgrade(record, new Date().getFullYear()) }] },
    { from: "2.0.0", to: "2.1.0", steps: [{ op: "renameField", entity: "bottle", from: "bio", to: "organic" }, { op: "dropField", entity: "bottle", field: "rating" }] },
  ],
});
