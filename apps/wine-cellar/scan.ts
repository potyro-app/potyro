// Scan label: one or two photos of a bottle in, the fields a bottle takes out. One function for both
// places it is asked from, the form's "Scan label" button and the cellar page's "Scan a bottle", so
// the two can never read a label differently.
//
// The front and the back go to the AI in ONE call: a back label carries what a front leaves out (the
// grapes, the strength), and one call is half the cost of two. What leaves the device is the photos
// and the instructions; no record does (docs/23). The photos are kept whatever the reading says: a
// picture the person took is theirs even when it cannot be read.

import type { Ctx, MediaRef } from "potyro";
import { left, sameWine, title } from "./cellar.js";
import { fromLabel, INSTRUCTIONS, LABEL, type BottleValues, type LabelAnswer } from "./label.js";

type Source = "camera" | "library";

/** One photo, or null when the person closed the camera or the picker. */
async function takePhoto(ctx: Ctx, from: Source): Promise<Blob | null> {
  if (ctx.caps.camera) {
    try {
      return await ctx.caps.camera.capture({ source: from });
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

export type Scanned = BottleValues & { photoFront: MediaRef; photoBack?: MediaRef };

/**
 * The whole scan: front photo, the back when there is one, the reading. Null when the person backed
 * out before taking a photo. A reading that fails still returns the photos, and says why.
 */
export async function scanLabel(ctx: Ctx): Promise<Scanned | null> {
  const from = await ctx.ui.sheet<Source>({
    title: "The front label",
    items: [
      { id: "camera", label: "Take a photo", detail: "Close, with light on the label", icon: "camera" },
      { id: "library", label: "Choose a photo", icon: "images" },
    ],
  });
  if (!from) return null;
  const front = await takePhoto(ctx, from);
  if (!front) return null;

  const more = await ctx.ui.sheet<"back" | "read">({
    title: "Is there a back label?",
    items: [
      { id: "back", label: "Photograph the back too", detail: "It often has the grapes and the strength", icon: "camera" },
      { id: "read", label: "No, read this one", icon: "scan-text" },
    ],
  });
  const back = more === "back" ? await takePhoto(ctx, from) : null;

  const photos: Scanned = { photoFront: await ctx.media.put(front), ...(back ? { photoBack: await ctx.media.put(back) } : {}) };

  const ai = ctx.caps.ai;
  if (!ai) {
    ctx.ui.toast("AI isn't available here, so the label can't be read. The photo is kept: fill in the rest by hand.");
    return photos;
  }
  const bar = ctx.ui.progress("Reading the label…");
  let read: LabelAnswer;
  try {
    read = await ai.extract({ image: back ? [front, back] : front, instructions: INSTRUCTIONS, schema: LABEL });
  } catch (e) {
    // The AI's own words for what went wrong: offline, no allowance left, turned off, too slow.
    ctx.ui.toast(`${e instanceof Error && e.message ? e.message : "The label couldn't be read"}. The photo is kept: fill in the rest by hand.`);
    return photos;
  } finally {
    bar.done();
  }
  const values = fromLabel(read, ctx.now().getFullYear());
  if (!read.readable || !Object.keys(values).length) {
    ctx.ui.toast("Nothing could be read from this label. The photo is kept: fill in the rest by hand, or scan again closer and with more light.");
    return photos;
  }
  return { ...values, ...photos };
}

/**
 * The cellar page's button: scan, then keep the bottle and open it. When the same wine is already in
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
