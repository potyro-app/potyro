# Wine Cellar

Scan a bottle's label and the bottle is filed: the wine, its year, its grapes, where it is from.
Beside what the label says, the app keeps what only you know: how many bottles are left, where they
lie, when to open them, and what you thought of the last one.

## How it is used

- **Cellar**: the bottles you have, under their colour. Search by wine, producer, grape, region or
  year; filter by country, grape or organic. **Scan a bottle** takes a photo of the front label and,
  when there is one, the back, and files the bottle. A wine you already have is asked about before
  it is filed twice: most of the time it is one more of the same.
- **A bottle's page**: **Drank one** takes a bottle off the count and asks how it was (one to five
  stars, a note). **Add a bottle** when another comes in. Editing it shows the same form as adding,
  with **Scan label** at its head: it fills empty fields and never replaces what you typed without asking.
- **Open next**: bottles in or past their drinking window, the soonest to end first. Give a bottle a
  "Drink from" or "Drink until" year and it shows here when its time comes; in January of its last
  year the app reminds you.
- **Drunk**: every tasting, by month.

Reading a label sends the photos to an AI service, after asking. Nothing else leaves the device.
Without AI the photo is still kept and the fields are filled in by hand.

## Files

| File | What it holds |
|---|---|
| `wine-cellar.app.ts` | The app: the bottle and the tasting, the pages, the actions, the reminder, the migration. |
| `scan.ts` | The scan: the photos, the one AI reading, what is said when it fails, the same-wine question. |
| `label.ts` | What a reading means: one spelling per country, grapes as a list, the year out of the name, capitals taken down. Also `upgrade`, the 1.0.0 → 2.0.0 migration. Pure. |
| `cellar.ts` | The cellar's own sense: how many are left, where a bottle is in its window, when to remind. Pure. |
| `sample.ts` | The made-up cellar a demo link opens on, with labels drawn as small SVGs. |
| `test/` | The pure parts, and the app's flows against a scripted `ctx`. The screen is `e2e/wine-cellar-trusted.spec.ts`. |

## From version 1

The first version kept one line of text for the grapes, the year inside the name, the label's text
as a description, and did not count bottles. Opening a cellar kept by it runs the migration: the
grapes become a list, the year gets its own field (from the name, or from the label's text when a
harvest word or nothing but the year stands there, never the year the house was founded), the
country takes one spelling, the description becomes the notes, and each bottle counts as one.
