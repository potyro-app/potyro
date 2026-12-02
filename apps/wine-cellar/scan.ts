// Scan label: a photo of ONE side of a bottle in, the fields a bottle takes out. The person says
// which side the photo is, front or back, and it is kept as that side: a bottle has two labels and
// they are scanned one at a time, the second whenever the person likes, from the bottle's own page.
// One function for the three places it is asked from (the cellar's "Scan a bottle", the form's and
// the bottle page's "Scan label"), so they can never read a label differently.
//
// What leaves the device is the photo and the instructions; no record does (docs/23). The photo is
// kept whatever the reading says: a picture the person took is theirs even when it cannot be read.

import type { Ctx, MediaRef } from "potyro";
import { left, sameWine, title } from "./cellar.js";
import { fromLabel, INSTRUCTIONS, LABEL, type BottleValues, type LabelAnswer } from "./label.js";

export type Side = "front" | "back";
const FIELD = { front: "photoFront", back: "photoBack" } as const;

/** One photo, or null when the person closed the camera or the picker. */
async function takePhoto(ctx: Ctx): Promise<Blob | null> {
  if (ctx.caps.camera) {
    try {
      return await ctx.caps.camera.capture();
    } catch (e) {
      // Closing the camera is an answer, "not now", not a failure to report.
      if (/cancel/i.test(e instanceof Error ? e.message : String(e))) return null;
      throw e;
    }
  }
  // No camera here (a desktop without one, or it was refused): the file picker.
  const [file] = await ctx.files.import({ folder: "labels", accept: "image/*" });
  if (!file) return null;
  const bytes = await ctx.files.bytes(file);
  await ctx.files.remove(file);
  return bytes ? new Blob([bytes as BlobPart], { type: file.mime }) : null;
}

export type Scanned = BottleValues & { photoFront?: MediaRef; photoBack?: MediaRef };

/**
 * The whole scan: which side, the photo, the reading. Null when the person backed out before taking
 * a photo. A reading that fails still returns the photo, and says why.
 */
export async function scanLabel(ctx: Ctx): Promise<Scanned | null> {
  const side = await ctx.ui.sheet<Side>({
    title: "Which side is this photo?",
    items: [
      { id: "front", label: "Front label", detail: "The picture shown for the bottle", icon: "wine" },
      { id: "back", label: "Back label", detail: "It often has the grapes and the strength", icon: "scan-text" },
    ],
  });
  if (!side) return null;
  const photo = await takePhoto(ctx);
  if (!photo) return null;
  const kept: Scanned = { [FIELD[side]]: await ctx.media.put(photo) };

  const ai = ctx.caps.ai;
  if (!ai) {
    ctx.ui.toast("AI isn't available here, so the label can't be read. The photo is kept: fill in the rest by hand.");
    return kept;
  }
  const bar = ctx.ui.progress("Reading the label…");
  let read: LabelAnswer;
  try {
    read = await ai.extract({ image: photo, instructions: INSTRUCTIONS, schema: LABEL });
  } catch (e) {
    // The AI's own words for what went wrong: offline, no allowance left, turned off, too slow.
    ctx.ui.toast(`${e instanceof Error && e.message ? e.message.replace(/\.$/, "") : "The label couldn't be read"}. The photo is kept: fill in the rest by hand.`);
    return kept;
  } finally {
    bar.done();
  }
  const values = fromLabel(read, ctx.now().getFullYear());
  if (!read.readable || !Object.keys(values).length) {
    ctx.ui.toast("Nothing could be read from this label. The photo is kept: fill in the rest by hand, or scan again closer and with more light.");
    return kept;
  }
  return { ...values, ...kept };
}

const empty = (v: unknown): boolean => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/**
 * The bottle page's button: scan one more side of a bottle that is already kept. The photo takes its
 * side; what was read goes only into fields that are still empty, so the second label adds the
 * grapes and never rewrites the name the person corrected.
 */
export async function scanMore(bottle: Record<string, unknown> & { id: string }, ctx: Ctx): Promise<void> {
  const scanned = await scanLabel(ctx);
  if (!scanned) return;
  const { photoFront, photoBack, ...read } = scanned;
  const added = Object.fromEntries(Object.entries(read).filter(([key]) => empty(bottle[key])));
  await ctx.patch("bottle", bottle.id, { ...added, ...(photoFront ? { photoFront } : {}), ...(photoBack ? { photoBack } : {}) });
  const n = Object.keys(added).length;
  if (Object.keys(read).length) ctx.ui.toast(n ? `${photoBack ? "Back" : "Front"} label kept, ${n === 1 ? "1 field" : `${n} fields`} filled in` : `${photoBack ? "Back" : "Front"} label kept`);
}

/**
 * The cellar page's button: scan one side, then keep the bottle and open it; the other side is
 * scanned from there. When the same wine is already in
 * the cellar, ask before making a second entry for it: most of the time it is one more of the same.
 */
export async function scanBottle(ctx: Ctx): Promise<void> {
  const scanned = await scanLabel(ctx);
  if (!scanned) return;
  const twin = scanned.name ? (await ctx.query("bottle")).find((b) => sameWine(b, scanned)) : undefined;
  if (twin) {
    const n = left(twin);
    const what = await ctx.ui.sheet<"more" | "new">({
      title: `${title(twin)} is already in your cellar`,
      items: [
        { id: "more", label: "Add one to it", detail: n === 1 ? "You have 1 bottle" : `You have ${n} bottles`, icon: "plus" },
        { id: "new", label: "Keep it as a separate bottle", icon: "wine" },
      ],
    });
    if (!what) return;
    if (what === "more") {
      await ctx.increment("bottle", twin.id, "bottles", 1);
      ctx.ui.toast(`${title(twin)}: ${n + 1} bottles now`);
      return ctx.navigate("bottle", { bottleId: twin.id });
    }
  }
  const bottle = await ctx.create("bottle", { ...scanned, name: scanned.name ?? "Unnamed bottle", bottles: 1 });
  ctx.navigate("bottle", { bottleId: bottle.id });
}
