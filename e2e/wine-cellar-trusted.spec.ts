import { readFileSync } from "node:fs";
import { test, expect, type Page } from "./console-guard";
import { packApp } from "./library-demos";

// apps/wine-cellar, packed as its build packs it and added from this device as a SHARED app, so it
// runs sealed in the browser realm the way a friend's copy does: it asks before the camera and before
// the AI, and every screen is a built-in view. A label goes in; the bottle comes out filed, its
// capitals taken down, its year out of its name and its country in one spelling; "Drank one" takes it
// off the count and keeps the tasting.
//
// OpenRouter is a mocked route: no real model is called, nothing is spent.

const PHOTO = readFileSync(new URL("./fixtures/garden-flower.png", import.meta.url));
const OPENROUTER = "https://openrouter.ai/api/v1/chat/completions";
const RELAY_404 = "the free AI relay is not deployed in this test: its /ai/health and /ai/complete answer 404, as on a site without it";

test.use({ locale: "en-GB", viewport: { width: 420, height: 860 } });

async function addShared(page: Page, zip: Buffer): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "Add an app" }).click();
  const dialog = page.getByRole("dialog", { name: "Add an app" });
  const chooser = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: /From this device/ }).click();
  await (await chooser).setFiles({ name: "wine-cellar.potyro-app.zip", mimeType: "application/zip", buffer: zip });
  await expect(dialog.getByRole("region", { name: /About / })).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole("button", { name: "Add app" }).click();
  await expect(page.locator(".k-app")).toHaveAttribute("data-provenance", "untrusted", { timeout: 60_000 });
}

const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name });

test("a shared copy scans a label: camera and AI asked first, the bottle filed clean, and drinking it kept as a tasting", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/Failed to load resource: .*404/, RELAY_404);
  // What a model reads off a label as printed: capitals, the year in the name, the country its own way.
  const label = { readable: true, name: "MORGON 2023", producer: "DOMAINE DES TROIS PIERRES", vintage: null, colour: "red", grapes: ["GAMAY"], region: "BEAUJOLAIS", country: "FRANCE", alcohol: 13, organic: true };
  const sent: Array<Record<string, unknown>> = [];
  await page.addInitScript(() => {
    try {
      sessionStorage.setItem("potyro:engine-config", JSON.stringify({ engine: "openrouter", openrouterKey: "sk-or-test-key" }));
    } catch {
      // the realm's frame has no storage, and needs none of this
    }
  });
  await page.route("**/ai/health", (route) => route.fulfill({ status: 404, contentType: "text/html", body: "<!doctype html><title>Not found</title>" }));
  await page.route("**/ai/complete", (route) => route.fulfill({ status: 404, contentType: "text/html", body: "<!doctype html><title>Not found</title>" }));
  await page.route(OPENROUTER, async (route) => {
    sent.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(label) } }], usage: { cost: 0.0003 } }) });
  });

  await addShared(page, packApp("wine-cellar", "wine-cellar.app.ts"));
  const main = page.getByRole("main");
  await expect(main.getByText(/^Scan a bottle's label and it is filed here/)).toBeVisible({ timeout: 30_000 });

  // Scan a bottle → which side → the photo. Sealed: the camera is asked for first.
  await page.getByRole("button", { name: /Scan a bottle/ }).click();
  await page.getByRole("menu", { name: "Which side is this photo?" }).getByRole("menuitem", { name: /^Front label/ }).click();
  const camera = page.locator(".k-dialog", { hasText: "to use the camera?" });
  await expect(camera).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await camera.getByRole("button", { name: "Confirm" }).click();
  await (await chooser).setFiles({ name: "label.png", mimeType: "image/png", buffer: PHOTO });

  // Then the AI, named, before anything is sent.
  const consent = page.locator(".k-dialog", { hasText: "wants to send a photo to an AI service" });
  await expect(consent).toBeVisible({ timeout: 20_000 });
  expect(sent).toEqual([]);
  await consent.getByRole("button", { name: "Allow" }).click();

  // The bottle's page opens: the wine as a person would write it.
  try {
    await expect(page.locator(".k-field", { hasText: "Producer" })).toHaveText("ProducerDomaine des Trois Pierres", { timeout: 30_000 });
  } catch (e) {
    await page.screenshot({ path: test.info().outputPath("wine-after-scan.png"), fullPage: true }).catch(() => {});
    test.info().attachments.push({ name: "body", contentType: "text/plain", body: Buffer.from(await page.locator("body").innerText().catch(() => "-")) });
    throw e;
  }
  await expect(page.locator(".k-field", { hasText: "Region" })).toHaveText("RegionBeaujolais");
  await expect(page.locator(".k-field", { hasText: "Country" })).toHaveText("CountryFrance");
  await expect(page.locator(".k-field", { hasText: "Grapes" })).toContainText("Gamay");
  expect(sent).toHaveLength(1);
  const user = (sent[0]!.messages as Array<{ content: unknown }>)[1]!.content as Array<{ type: string; text?: string }>;
  expect(user.map((p) => p.type)).toEqual(["text", "image_url"]);

  // The cellar: under its colour, named with its year.
  await tab(page, "Cellar").click();
  await expect(main.locator(".k-primary")).toHaveText(["Morgon 2023"]);
  await expect(main.getByText("Red", { exact: true })).toBeVisible();
  await expect(main.getByText("Domaine des Trois Pierres · Beaujolais · France")).toBeVisible();

  // Drank one: a rating and a note, the bottle off the count, the tasting kept.
  await main.locator(".k-list-row", { hasText: "Morgon 2023" }).click();

  // The other side, from the bottle's own page: kept as the back, beside the front.
  await page.getByRole("button", { name: "Scan label" }).click();
  await page.getByRole("menu", { name: "Which side is this photo?" }).getByRole("menuitem", { name: /^Back label/ }).click();
  const back = page.waitForEvent("filechooser");
  await camera.getByRole("button", { name: "Confirm" }).click();
  await (await back).setFiles({ name: "back.png", mimeType: "image/png", buffer: PHOTO });
  await expect(page.getByText(/^Back label kept/)).toBeVisible({ timeout: 20_000 });
  expect(sent).toHaveLength(2);
  await expect(page.locator(".k-field", { hasText: "Back label" }).locator("img")).toBeVisible();

  await expect(page.locator(".k-field", { hasText: "Drink" }).last()).toHaveText("DrinkAny time");
  await page.getByRole("button", { name: "Drank one" }).click();
  const form = page.getByRole("dialog", { name: "Drank one" });
  await expect(form).toBeVisible();
  await form.getByText("4 ★", { exact: true }).click();
  await form.getByRole("textbox", { name: "Tasting note" }).fill("Cherries, light, gone too fast.");
  await form.getByRole("button", { name: "Drank one" }).click();
  await expect(page.getByText("That was the last Morgon 2023")).toBeVisible({ timeout: 20_000 });

  await tab(page, "Drunk").click();
  await expect(main.locator(".k-primary")).toHaveText(["Morgon 2023"]);
  await expect(main.getByText(/★★★★☆\s+Cherries, light, gone too fast\./)).toBeVisible();

  // Finished: gone from the cellar unless asked for.
  await tab(page, "Cellar").click();
  await expect(main.locator(".k-primary")).toHaveCount(0);
});
