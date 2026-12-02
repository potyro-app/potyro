// The app's shape, and every path through the scan, "Drank one" and the sample cellar, against a
// scripted ctx: a label read, a back label too, the camera closed, no AI, an AI that fails, a label
// that cannot be read, the same wine scanned twice.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkReferences, checkWords, isPotyroApp, type Ctx, type Resolved } from "potyro";
import app from "../wine-cellar.app.js";
import { INSTRUCTIONS, LABEL, type LabelAnswer } from "../label.js";
import { labelSvg, sampleBottles } from "../sample.js";

const dir = new URL("../", import.meta.url);
const source = readdirSync(dir)
  .filter((f) => f.endsWith(".ts") && f !== "vitest.config.ts")
  .map((f) => readFileSync(new URL(f, dir), "utf8"))
  .join("\n");

const NOW = new Date(2026, 11, 2, 10, 0);

const MORGON: LabelAnswer = { readable: true, name: "MORGON 2023", producer: "Domaine des Trois Pierres", colour: "red", grapes: ["Gamay"], region: "Beaujolais", country: "FRANCE", alcohol: 13, organic: true };

interface Script {
  answer?: LabelAnswer | Error;
  sheets?: unknown[];
  ai?: boolean;
  camera?: "ok" | "closed";
  rows?: Array<Record<string, unknown>>;
}

function fakeCtx(s: Script = {}) {
  const sheets = [...(s.sheets ?? [])];
  const log = {
    asked: [] as Array<Record<string, unknown>>,
    sheets: [] as Array<{ title: string; items: Array<{ id: unknown; label: string; detail?: string }> }>,
    created: [] as Array<{ entity: string; data: Record<string, unknown> }>,
    patched: [] as Array<{ id: string; data: Record<string, unknown> }>,
    added: [] as Array<{ id: string; field: string; delta: number }>,
    toasts: [] as string[],
    progress: [] as string[],
    navigated: [] as Array<{ page: string; params?: Record<string, string> }>,
    media: [] as Blob[],
    captured: [] as unknown[],
  };
  const photo = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" });
  const ctx = {
    now: () => NOW,
    caps: {
      ...(s.ai === false
        ? {}
        : {
            ai: {
              extract: async (req: Record<string, unknown>) => {
                log.asked.push(req);
                if (s.answer instanceof Error) throw s.answer;
                return s.answer ?? MORGON;
              },
            },
          }),
      camera: {
        capture: async (o: unknown) => {
          log.captured.push(o);
          if (s.camera === "closed") throw new Error("User cancelled photos app");
          return photo;
        },
      },
    },
    query: async () => (s.rows ?? []) as Resolved[],
    media: { put: async (b: Blob) => (log.media.push(b), { key: `m${log.media.length}`, mime: b.type }), url: async () => "" },
    ui: {
      sheet: async (o: { title: string; items: Array<{ id: unknown; label: string; detail?: string }> }) => {
        log.sheets.push({ title: o.title, items: o.items.map((i) => ({ id: i.id, label: i.label, ...(i.detail ? { detail: i.detail } : {}) })) });
        return sheets.length ? sheets.shift() : null;
      },
      toast: (m: string) => void log.toasts.push(m),
      progress: (m: string) => (log.progress.push(m), { update: () => {}, done: () => void log.progress.push("done") }),
    },
    create: async (entity: string, data: Record<string, unknown>) => {
      log.created.push({ entity, data });
      return { id: `r${log.created.length}`, ...data } as Resolved;
    },
    patch: async (_e: string, id: string, data: Record<string, unknown>) => (log.patched.push({ id, data }), { id, ...data }) as Resolved,
    increment: async (_e: string, id: string, field: string, delta: number) => (log.added.push({ id, field, delta }), { id }) as Resolved,
    navigate: (page: string, params?: Record<string, string>) => void log.navigated.push({ page, params }),
  } as unknown as Ctx;
  return { ctx, log, photo };
}

const cellar = app.pages.find((p) => p.id === "cellar")!;
const scanBottle = cellar.actions![0]!.run;
const fill = app.entities.bottle!.fill![0]!.run;
const action = (key: string) => {
  const a = app.entities.bottle!.actions![key]!;
  return typeof a === "function" ? a : a.run;
};
const bottle = (b: Record<string, unknown> = {}): Resolved => ({ id: "b1", createdAt: "", updatedAt: "", name: "Morgon", vintage: 2023, bottles: 2, ...b });
const draft = bottle({ id: "", name: "", bottles: 1, vintage: undefined });

describe("Wine Cellar — the app", () => {
  it("is a valid app that reaches the camera and the AI only through ctx", () => {
    expect(isPotyroApp(app)).toBe(true);
    expect(checkReferences(app)).toEqual([]);
    expect(checkWords(app)).toEqual([]);
    expect(app.permissions).toEqual({ camera: true, ai: true, notifications: true });
    expect(source).not.toMatch(/fetch\(|openrouter|navigator\.|document\.|window\./i);
  });

  it("uses only built-in views, so it works for a friend who runs it sealed", () => {
    for (const p of app.pages) expect(p.view.type, p.id).not.toBe("custom");
  });

  it("groups its lists by a field or a computed key, which a sealed copy reads off the row", () => {
    expect((cellar.view as { group?: unknown }).group).toBe("colour");
    expect((app.pages.find((p) => p.id === "next")!.view as { group?: unknown }).group).toBe("when");
  });

  it("opens on the cellar: bottles first, scanning one tap away, adding by hand beside it", () => {
    expect(app.pages[0]!.id).toBe("cellar");
    expect(cellar.actions!.map((a) => a.label)).toEqual(["Scan a bottle"]);
    expect(app.quickActions![0]).toMatchObject({ label: "Add by hand", entity: "bottle", prefill: { bottles: 1 } });
  });

  it("upgrades a cellar kept by the first version", () => {
    expect(app.version).toBe("2.1.0");
    expect(app.migrations!.map((m) => [m.from, m.to])).toEqual([["1.0.0", "2.0.0"], ["2.0.0", "2.1.0"]]);
    const step = app.migrations![0]!.steps[0] as unknown as { transform: (r: Record<string, unknown>) => Record<string, unknown> };
    expect(step.transform({ id: "x", createdAt: "", updatedAt: "", name: "XINOMAVRO", grape: "XINOMAVRO", country: "Greece", description: "2019" })).toMatchObject({ name: "Xinomavro", grapes: ["Xinomavro"], vintage: 2019, bottles: 1 });
  });
});

describe("the cellar page", () => {
  const view = cellar.view as unknown as { filter: (b: Resolved, ctx: Ctx) => boolean; sort: (a: Resolved, b: Resolved) => number };
  const shown = (b: Resolved, params: Record<string, unknown> = {}) => view.filter(b, { params } as unknown as Ctx);

  it("shows what is left, and finished bottles only when asked", () => {
    expect(shown(bottle())).toBe(true);
    expect(shown(bottle({ bottles: 0 }))).toBe(false);
    expect(shown(bottle({ bottles: 0 }), { all: true })).toBe(true);
  });

  it("finds a bottle by its wine, maker, place, year or any of its grapes", () => {
    const b = bottle({ producer: "Cave du Vieux Moulin", region: "Vallée du Rhône", country: "France", grapes: ["Grenache", "Syrah"] });
    for (const q of ["morgon", "MOULIN", "rhône", "france", "2023", "syrah"]) expect(shown(b, { q }), q).toBe(true);
    expect(shown(b, { q: "riesling" })).toBe(false);
  });

  it("filters by country, by grape (one of a blend is enough) and by organic", () => {
    const b = bottle({ country: "France", grapes: ["Grenache", "Syrah"], organic: false });
    expect(shown(b, { country: ["France", "Italy"] })).toBe(true);
    expect(shown(b, { country: ["Italy"] })).toBe(false);
    expect(shown(b, { grape: ["Syrah"] })).toBe(true);
    expect(shown(b, { grape: "Gamay" })).toBe(false);
    expect(shown(b, { organic: true })).toBe(false);
  });

  it("adds up the bottles and what is ready to open", () => {
    const rows = [bottle({ bottles: 3, drinkUntil: 2026 }), bottle({ bottles: 1, drinkFrom: 2030 }), bottle({ bottles: 0 })];
    const { ctx } = fakeCtx();
    expect(cellar.summary!.map((s) => s.value!(rows, ctx))).toEqual([4, 1]);
  });

  it("says in words when to drink a bottle, with its window when it has one", () => {
    const drinkText = (b: Resolved) => (app.entities.bottle!.computed!.drink as { value: (b: Resolved, ctx: Ctx) => unknown }).value(b, fakeCtx().ctx);
    expect(drinkText(bottle())).toBe("Any time");
    expect(drinkText(bottle({ drinkFrom: 2024, drinkUntil: 2030 }))).toBe("Ready to drink · 2024–2030");
    expect(drinkText(bottle({ drinkFrom: 2029 }))).toBe("Too young · from 2029");
    expect(drinkText(bottle({ drinkUntil: 2026 }))).toBe("Last year of its window · until 2026");
  });

  it("has one “Drank one” on a bottle's page, the big one", () => {
    const page = app.pages.find((p) => p.id === "bottle")!.view as { primaryAction: unknown; actions: unknown[] };
    expect(page.primaryAction).toBe("drink");
    expect(page.actions).toEqual(["scan", "another"]);
  });
});

describe("a bottle's last rating", () => {
  const liked = (app.entities.bottle!.computed!.liked as { value: (b: Resolved, ctx: Ctx) => Promise<unknown> }).value;
  it("is read from its tastings, the latest that was rated, and is stored nowhere on the bottle", async () => {
    const rows = [
      { id: "t1", bottle: "b1", when: "2026-01-02", rating: 2 },
      { id: "t2", bottle: { id: "b1" }, when: "2026-03-02", rating: 5 },
      { id: "t3", bottle: "b1", when: "2026-04-02" },
      { id: "t4", bottle: "other", when: "2026-05-02", rating: 1 },
    ];
    expect(await liked(bottle(), fakeCtx({ rows }).ctx)).toBe("★★★★★");
    expect(await liked(bottle(), fakeCtx({ rows: [] }).ctx)).toBeNull();
    expect(Object.keys(app.entities.bottle!.fields)).not.toContain("rating");
    expect(Object.keys(app.entities.bottle!.fields)).toContain("organic");
  });
});

describe("the colour field", () => {
  it("is written out in the app's text, where the Data page can read it, and matches what a label may answer", async () => {
    const { COLOURS } = await import("../label.js");
    const colour = app.entities.bottle!.fields.colour as { options: string[]; labels: Record<string, string> };
    expect(colour.options).toEqual([...COLOURS]);
    expect(Object.keys(colour.labels)).toEqual([...COLOURS]);
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(new URL("../wine-cellar.app.ts", import.meta.url), "utf8")).toMatch(/colour: \{ type: "enum", options: \["red",/);
  });
});

describe("Scan label, on a bottle that is already kept", () => {
  const scan = (app.entities.bottle!.actions!.scan as { run: (b: Resolved, ctx: Ctx) => Promise<void> }).run;

  it("keeps the back label beside the front, and fills only what is still empty", async () => {
    const kept = bottle({ name: "Morgon Vieilles Vignes", vintage: 2023, photoFront: { key: "f", mime: "image/jpeg" } });
    const { ctx, log } = fakeCtx({ sheets: ["back"], rows: [kept] });
    await scan(kept, ctx);
    expect(log.patched).toHaveLength(1);
    const patch = log.patched[0]!.data as Record<string, unknown>;
    expect(patch.photoBack).toEqual({ key: "m1", mime: "image/jpeg" });
    expect("photoFront" in patch).toBe(false);
    expect("name" in patch).toBe(false);
    expect("vintage" in patch).toBe(false);
    expect(patch.grapes).toEqual(["Gamay"]);
    expect(log.toasts[0]).toMatch(/^Back label kept, \d+ fields filled in$/);
  });

  it("replaces the front photo when the person scans the front again", async () => {
    const kept = bottle({ photoFront: { key: "old", mime: "image/jpeg" } });
    const { ctx, log } = fakeCtx({ sheets: ["front"], rows: [kept] });
    await scan(kept, ctx);
    expect((log.patched[0]!.data as Record<string, unknown>).photoFront).toEqual({ key: "m1", mime: "image/jpeg" });
  });

  it("keeps the photo even when nothing could be read, and changes nothing when the person backs out", async () => {
    const kept = bottle();
    const unread = fakeCtx({ sheets: ["back"], answer: { readable: false }, rows: [kept] });
    await scan(kept, unread.ctx);
    expect(unread.log.patched[0]!.data).toEqual({ photoBack: { key: "m1", mime: "image/jpeg" } });
    const closed = fakeCtx({ sheets: [], rows: [kept] });
    await scan(kept, closed.ctx);
    expect(closed.log.patched).toEqual([]);
  });
});

describe("Scan label, in the form", () => {
  it("reads the front label and returns the bottle's fields with the photo", async () => {
    const { ctx, log } = fakeCtx({ sheets: ["front"] });
    expect(await fill(draft, ctx)).toEqual({ name: "Morgon", producer: "Domaine des Trois Pierres", vintage: 2023, colour: "red", grapes: ["Gamay"], region: "Beaujolais", country: "France", alcohol: 13, organic: true, photoFront: { key: "m1", mime: "image/jpeg" } });
    expect(log.asked).toHaveLength(1);
    expect(log.asked[0]).toMatchObject({ instructions: INSTRUCTIONS, schema: LABEL });
    expect(log.progress).toEqual(["Reading the label…", "done"]);
    expect(log.created).toEqual([]);
  });

  it("keeps a photo of the back as the back, and reads it the same way", async () => {
    const { ctx, log, photo } = fakeCtx({ sheets: ["back"] });
    const values = (await fill(draft, ctx)) as Record<string, unknown>;
    expect(values.photoBack).toEqual({ key: "m1", mime: "image/jpeg" });
    expect(values.photoFront).toBeUndefined();
    expect(values.name).toBe("Morgon");
    expect(log.asked[0]!.image).toBe(photo);
    expect(log.sheets[0]).toEqual({ title: "Which side is this photo?", items: [{ id: "front", label: "Front label", detail: "The picture shown for the bottle" }, { id: "back", label: "Back label", detail: "It often has the grapes and the strength" }] });
  });

  it("does nothing when the person backs out: of the first question, or of the camera", async () => {
    const closed = fakeCtx({ sheets: [] });
    expect(await fill(draft, closed.ctx)).toBeNull();
    const cancelled = fakeCtx({ sheets: ["front"], camera: "closed" });
    expect(await fill(draft, cancelled.ctx)).toBeNull();
    for (const { log } of [closed, cancelled]) expect([log.asked, log.media, log.toasts]).toEqual([[], [], []]);
  });

  it("keeps the photo and says why when there is no AI, the AI fails, or the label cannot be read", async () => {
    const cases: Array<[Script, RegExp]> = [
      [{ ai: false }, /AI isn't available here/],
      [{ answer: new Error("You're offline") }, /^You're offline\. The photo is kept/],
      [{ answer: { readable: false } }, /Nothing could be read/],
      [{ answer: { readable: true, grapes: [] } }, /Nothing could be read/],
    ];
    for (const [script, said] of cases) {
      const { ctx, log } = fakeCtx({ ...script, sheets: ["front"] });
      expect(await fill(draft, ctx)).toEqual({ photoFront: { key: "m1", mime: "image/jpeg" } });
      expect(log.toasts).toHaveLength(1);
      expect(log.toasts[0]).toMatch(said);
    }
  });
});

describe("Scan a bottle, on the cellar page", () => {
  it("keeps the bottle, one of it, and opens it", async () => {
    const { ctx, log } = fakeCtx({ sheets: ["front"] });
    await scanBottle(ctx);
    expect(log.created).toHaveLength(1);
    expect(log.created[0]).toMatchObject({ entity: "bottle", data: { name: "Morgon", vintage: 2023, country: "France", bottles: 1, photoFront: { key: "m1" } } });
    expect(log.navigated).toEqual([{ page: "bottle", params: { bottleId: "r1" } }]);
  });

  it("keeps a bottle whose label could not be read, under a name the person will change", async () => {
    const { ctx, log } = fakeCtx({ sheets: ["front"], answer: { readable: false } });
    await scanBottle(ctx);
    expect(log.created[0]!.data).toEqual({ name: "Unnamed bottle", bottles: 1, photoFront: { key: "m1", mime: "image/jpeg" } });
  });

  it("asks before filing the same wine twice, and adds one to it when that is what it is", async () => {
    const twin = bottle({ id: "old", producer: "DOMAINE DES TROIS PIERRES" });
    const { ctx, log } = fakeCtx({ sheets: ["front", "more"], rows: [twin] });
    await scanBottle(ctx);
    expect(log.sheets[1]).toEqual({ title: "Morgon 2023 is already in your cellar", items: [{ id: "more", label: "Add one to it", detail: "You have 2 bottles" }, { id: "new", label: "Keep it as a separate bottle" }] });
    expect(log.added).toEqual([{ id: "old", field: "bottles", delta: 1 }]);
    expect(log.created).toEqual([]);
    expect(log.toasts).toEqual(["Morgon 2023: 3 bottles now"]);
    expect(log.navigated).toEqual([{ page: "bottle", params: { bottleId: "old" } }]);
  });

  it("files it apart when the person says so, and nothing at all when they close the question", async () => {
    const twin = bottle({ id: "old", producer: "Domaine des Trois Pierres" });
    const apart = fakeCtx({ sheets: ["front", "new"], rows: [twin] });
    await scanBottle(apart.ctx);
    expect(apart.log.created).toHaveLength(1);
    const closed = fakeCtx({ sheets: ["front"], rows: [twin] });
    await scanBottle(closed.ctx);
    expect([closed.log.created, closed.log.added, closed.log.navigated]).toEqual([[], [], []]);
  });
});

describe("Drank one", () => {
  it("takes a bottle off the count and keeps the tasting, with the wine's name as it was", async () => {
    const { ctx, log } = fakeCtx();
    await action("drink")(bottle(), ctx, { rating: "4", note: "  Roses and tar.  " });
    expect(log.created).toEqual([{ entity: "tasting", data: { bottle: "b1", wine: "Morgon 2023", when: NOW, rating: 4, note: "Roses and tar." } }]);
    expect(log.added).toEqual([{ id: "b1", field: "bottles", delta: -1 }]);
    expect(log.patched).toEqual([]);
    expect(log.toasts).toEqual(["Morgon 2023: 1 bottle left"]);
  });

  it("says when it was the last, and keeps a tasting with no rating or note as just the day", async () => {
    const { ctx, log } = fakeCtx();
    const when = new Date(2026, 10, 20);
    await action("drink")(bottle({ bottles: 1 }), ctx, { when });
    expect(log.created[0]!.data).toEqual({ bottle: "b1", wine: "Morgon 2023", when });
    expect(log.patched).toEqual([]);
    expect(log.toasts).toEqual(["That was the last Morgon 2023"]);
  });

  it("never counts below none: a tasting of a bottle already finished is still kept", async () => {
    const { ctx, log } = fakeCtx();
    await action("drink")(bottle({ bottles: 0 }), ctx, {});
    expect(log.created).toHaveLength(1);
    expect(log.added).toEqual([]);
  });

  it("adds a bottle when another comes in", async () => {
    const { ctx, log } = fakeCtx();
    await action("another")(bottle(), ctx);
    expect(log.added).toEqual([{ id: "b1", field: "bottles", delta: 1 }]);
    expect(log.toasts).toEqual(["Morgon 2023: 3 bottles now"]);
  });
});

describe("the sample cellar a demo link opens on", () => {
  it("makes a cellar with something on every page, from pictures of a few hundred bytes", async () => {
    const { ctx, log } = fakeCtx();
    await app.demo!(ctx);
    const bottles = log.created.filter((c) => c.entity === "bottle").map((c) => c.data);
    const tastings = log.created.filter((c) => c.entity === "tasting").map((c) => c.data);
    expect(bottles).toHaveLength(8);
    expect(tastings).toHaveLength(2);
    expect(bottles.every((b) => (b.photoFront as { mime: string }).mime === "image/svg+xml")).toBe(true);
    expect(Math.max(...log.media.map((m) => m.size))).toBeLessThan(1500);
    const next = app.pages.find((p) => p.id === "next")!.view as { filter: (b: Resolved, ctx: Ctx) => boolean };
    expect(bottles.filter((b) => next.filter(b as Resolved, ctx)).length).toBeGreaterThanOrEqual(3);
    expect(bottles.some((b) => b.bottles === 0)).toBe(true);
    expect(new Set(bottles.map((b) => b.colour)).size).toBeGreaterThanOrEqual(4);
  });

  it("counts its years from today, so it never goes stale", () => {
    const years = (now: Date) => sampleBottles(now).map((b) => [b.vintage, b.drinkUntil]);
    const [a, b] = [years(new Date(2026, 5, 1)), years(new Date(2030, 5, 1))];
    expect(b).toEqual(a.map(([v, u]) => [(v as number) + 4, u === undefined ? undefined : (u as number) + 4]));
  });

  it("says SAMPLE on every label, and draws a name with an ampersand safely", () => {
    const svg = labelSvg({ name: "Rouge & Noir <1>", producer: "Maison", year: 2024, region: "Loire", colour: "red" });
    expect(svg).toContain("SAMPLE");
    expect(svg).toContain("Rouge &amp; Noir &lt;1>");
    expect(svg).not.toMatch(/<script|href=/);
  });
});
