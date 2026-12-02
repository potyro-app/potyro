import { describe, expect, it } from "vitest";
import type { Resolved } from "potyro";
import { byWindow, drinkNow, inCellar, left, origin, remindAt, sameWine, stars, state, title, windowText } from "../cellar.js";

const NOW = new Date(2026, 11, 2, 10, 0);
const bottle = (b: Record<string, unknown> = {}): Resolved => ({ id: "b", createdAt: "", updatedAt: "", name: "Morgon", bottles: 1, ...b });

describe("how many are left", () => {
  it("counts whole bottles, and none for anything else", () => {
    expect(left(bottle({ bottles: 3 }))).toBe(3);
    expect(left(bottle({ bottles: 0 }))).toBe(0);
    expect(left(bottle({ bottles: -2 }))).toBe(0);
    expect(left(bottle({ bottles: undefined }))).toBe(0);
    expect(inCellar(bottle({ bottles: 1 }))).toBe(true);
    expect(inCellar(bottle({ bottles: 0 }))).toBe(false);
  });
});

describe("the drinking window", () => {
  it("says where a bottle is in it, this year", () => {
    expect(state(bottle(), NOW)).toBe("open");
    expect(state(bottle({ drinkFrom: 2028 }), NOW)).toBe("wait");
    expect(state(bottle({ drinkFrom: 2024, drinkUntil: 2030 }), NOW)).toBe("ready");
    expect(state(bottle({ drinkFrom: 2026 }), NOW)).toBe("ready");
    expect(state(bottle({ drinkFrom: 2022, drinkUntil: 2026 }), NOW)).toBe("last");
    expect(state(bottle({ drinkUntil: 2025 }), NOW)).toBe("past");
  });

  it("puts on “Open next” what has a bottle left and whose time is now or was", () => {
    expect(drinkNow(bottle({ drinkUntil: 2026 }), NOW)).toBe(true);
    expect(drinkNow(bottle({ drinkUntil: 2025 }), NOW)).toBe(true);
    expect(drinkNow(bottle({ drinkFrom: 2020 }), NOW)).toBe(true);
    expect(drinkNow(bottle({ drinkFrom: 2028 }), NOW)).toBe(false);
    expect(drinkNow(bottle(), NOW)).toBe(false);
    expect(drinkNow(bottle({ drinkUntil: 2026, bottles: 0 }), NOW)).toBe(false);
  });

  it("orders by the end of the window, soonest first, then by name", () => {
    const rows = [bottle({ name: "C", drinkFrom: 2020 }), bottle({ name: "B", drinkUntil: 2027 }), bottle({ name: "A", drinkUntil: 2027 }), bottle({ name: "D", drinkUntil: 2025 })];
    expect(rows.sort(byWindow).map((r) => r.name)).toEqual(["D", "A", "B", "C"]);
  });

  it("is written as a person would", () => {
    expect(windowText(bottle({ drinkFrom: 2026, drinkUntil: 2030 }))).toBe("2026–2030");
    expect(windowText(bottle({ drinkFrom: 2026, drinkUntil: 2026 }))).toBe("2026");
    expect(windowText(bottle({ drinkFrom: 2026 }))).toBe("from 2026");
    expect(windowText(bottle({ drinkUntil: 2030 }))).toBe("until 2030");
    expect(windowText(bottle())).toBeNull();
  });

  it("reminds on a January evening of the last year, while a bottle is left and that evening is ahead", () => {
    expect(remindAt(bottle({ drinkUntil: 2027 }), NOW)).toEqual(new Date(2027, 0, 15, 18, 0, 0));
    expect(remindAt(bottle({ drinkUntil: 2026 }), NOW)).toBeNull();
    expect(remindAt(bottle({ drinkUntil: 2027, bottles: 0 }), NOW)).toBeNull();
    expect(remindAt(bottle({ drinkFrom: 2027 }), NOW)).toBeNull();
  });
});

describe("a bottle's words", () => {
  it("is called by its name and year", () => {
    expect(title(bottle({ vintage: 2023 }))).toBe("Morgon 2023");
    expect(title(bottle())).toBe("Morgon");
  });

  it("says who made it and where it is from, without gaps", () => {
    expect(origin(bottle({ producer: "Cascina Rovere", region: "Langhe", country: "Italy" }))).toBe("Cascina Rovere · Langhe · Italy");
    expect(origin(bottle({ producer: "", region: " ", country: "Italy" }))).toBe("Italy");
    expect(origin(bottle())).toBe("");
  });

  it("knows the same wine however it was typed, and never an unnamed one", () => {
    expect(sameWine(bottle({ vintage: 2023, producer: "Somebody" }), { name: " morgon ", vintage: 2023, producer: "SOMEBODY" })).toBe(true);
    expect(sameWine(bottle({ vintage: 2023 }), { name: "Morgon", vintage: 2022 })).toBe(false);
    expect(sameWine(bottle({ name: "" }), { name: "" })).toBe(false);
  });

  it("shows a rating as stars", () => {
    expect(stars(4)).toBe("★★★★☆");
    expect(stars(5)).toBe("★★★★★");
    expect(stars(0)).toBe("");
    expect(stars(undefined)).toBe("");
  });
});
