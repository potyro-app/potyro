// A label's reading into a bottle's fields. The cases are the mess a real cellar of sixteen bottles
// had after being scanned with no rules: one country spelt three ways, grapes punctuated three ways,
// the year inside the name, names in capitals.
import { describe, expect, it } from "vitest";
import { colour, country, fromLabel, grapes, tidy, upgrade, vintage, withoutYear } from "../label.js";

describe("tidy", () => {
  it("takes capitals down only when everything is in capitals", () => {
    expect(tidy("LANGHE")).toBe("Langhe");
    expect(tidy("XINOMAVRO")).toBe("Xinomavro");
    expect(tidy("VIGNETI DELLE DOLOMITI")).toBe("Vigneti delle Dolomiti");
    expect(tidy("CÔTES-DU-RHÔNE")).toBe("Côtes-du-Rhône");
    expect(tidy("L'HERAULT")).toBe("L'Herault");
    expect(tidy("MOSCATO D'ASTI")).toBe("Moscato d'Asti");
    expect(tidy("LE PUY")).toBe("Le Puy");
    expect(tidy("RUCHE'")).toBe("Ruche'");
  });

  it("leaves alone what somebody chose", () => {
    expect(tidy("Crozes-Hermitage")).toBe("Crozes-Hermitage");
    expect(tidy("le Puy")).toBe("le Puy");
    expect(tidy("CHEVAL en Tête")).toBe("CHEVAL en Tête");
    expect(tidy("12 Volts")).toBe("12 Volts");
  });

  it("trims and joins spaces, and makes nothing of nothing", () => {
    expect(tidy("  Pinot \n Nero ")).toBe("Pinot Nero");
    expect(tidy(undefined)).toBe("");
    expect(tidy(12)).toBe("");
  });
});

describe("country", () => {
  it("is one name per country, so the filter has one choice for it", () => {
    for (const written of ["Italy", "ITALIA", "ITALY", "Italie", "Prodotto in Italia", "Product of Italy"]) expect(country(written)).toBe("Italy");
    for (const written of ["France", "FRANCE", "Produit de France"]) expect(country(written)).toBe("France");
    expect(country("España")).toBe("Spain");
    expect(country("ΕΛΛΑΔΑ / HELLAS".split(" / ")[1])).toBe("Greece");
    expect(country("Deutschland")).toBe("Germany");
  });

  it("keeps a country it does not know, tidied", () => {
    expect(country("MOLDOVA")).toBe("Moldova");
    expect(country("")).toBe("");
  });
});

describe("grapes", () => {
  it("makes one list of however they were written", () => {
    expect(grapes("Grenache, Syrah, Carignan, Mourvèdre")).toEqual(["Grenache", "Syrah", "Carignan", "Mourvèdre"]);
    expect(grapes("Grenache - Cinsault - Syrah")).toEqual(["Grenache", "Cinsault", "Syrah"]);
    expect(grapes("60% Merlot, 40% Cabernet Franc")).toEqual(["Merlot", "Cabernet Franc"]);
    expect(grapes("Syrah / Viognier")).toEqual(["Syrah", "Viognier"]);
    expect(grapes("Chardonnay et Pinot Noir")).toEqual(["Chardonnay", "Pinot Noir"]);
  });

  it("keeps a grape with a hyphen or two words whole", () => {
    expect(grapes("Cabernet Sauvignon")).toEqual(["Cabernet Sauvignon"]);
    expect(grapes("Pinot Nero")).toEqual(["Pinot Nero"]);
    expect(grapes(["Gewürztraminer", "Sauvignon-Blanc"])).toEqual(["Gewürztraminer", "Sauvignon-Blanc"]);
  });

  it("writes each once, in ordinary capitals", () => {
    expect(grapes(["NEBBIOLO", "Nebbiolo", "nebbiolo"])).toEqual(["Nebbiolo"]);
    expect(grapes("TEROLDEGO")).toEqual(["Teroldego"]);
    expect(grapes("")).toEqual([]);
    expect(grapes(undefined)).toEqual([]);
  });
});

describe("colour", () => {
  it("takes the model's word or the label's own", () => {
    expect(colour("red")).toBe("red");
    expect(colour("Rosso")).toBe("red");
    expect(colour("Vin Rouge")).toBe("red");
    expect(colour("Blanc de Blancs")).toBe("white");
    expect(colour("Rosé")).toBe("rose");
    expect(colour("Rosato")).toBe("rose");
    expect(colour("Spumante Brut")).toBe("sparkling");
    expect(colour("Crémant")).toBe("sparkling");
    expect(colour("Passito")).toBe("sweet");
    expect(colour("Porto Tawny")).toBe("fortified");
    expect(colour("")).toBe("");
    expect(colour("purple")).toBe("");
  });
});

describe("vintage", () => {
  it("is a year that can be a harvest, as a number or found in the text", () => {
    expect(vintage(2021, 2026)).toBe(2021);
    expect(vintage(null, 2026, "Morgon 2023")).toBe(2023);
    expect(vintage(undefined, 2026, "OCRA", "RÉCOLTE 2021\nMis en bouteille au Domaine")).toBe(2021);
    expect(vintage("2019", 2026)).toBe(2019);
  });

  it("is not a year that has not happened, a lot number or a strength", () => {
    expect(vintage(2031, 2026)).toBeNull();
    expect(vintage(1492, 2026)).toBeNull();
    expect(vintage(null, 2026, "Lot L20931, 12.5%")).toBeNull();
    expect(vintage(null, 2026, "PARALLELE 45")).toBeNull();
  });

  it("is never the year the house was founded, which a label prints too", () => {
    expect(vintage(null, 2026, "Propriété Familiale depuis 1909. Appellation Crozes-Hermitage Contrôlée")).toBeNull();
    expect(vintage(null, 2026, "Vignerons en France depuis 1950. APPELLATION D'ORIGINE CONTROLÉE. RÉCOLTE : 2024. VIN BIOLOGIQUE")).toBe(2024);
    expect(vintage(null, 2026, "Dal 1878. Vendemmia 2020")).toBe(2020);
    expect(vintage(null, 2026, "Est. 1985, Stellenbosch")).toBeNull();
    expect(vintage(null, 2026, "Product of Italy. 2022. 750 ml")).toBe(2022);
  });

  it("believes the year a harvest word names before any other on the label", () => {
    expect(vintage(null, 2026, "Bottled 2023. Vintage 2021")).toBe(2021);
    expect(vintage(null, 2026, "Millésime 2019, mis en bouteille en 2021")).toBe(2019);
  });

  it("leaves the name", () => {
    expect(withoutYear("Morgon 2023", 2023)).toBe("Morgon");
    expect(withoutYear("2019 Barolo", 2019)).toBe("Barolo");
    expect(withoutYear("Cuvée (2020)", 2020)).toBe("Cuvée");
    expect(withoutYear("Morgon", null)).toBe("Morgon");
    expect(withoutYear("2020", 2020)).toBe("2020");
  });
});

describe("fromLabel", () => {
  it("makes a bottle's fields of a reading", () => {
    expect(
      fromLabel({ readable: true, name: "MORGON 2023", producer: "DOMAINE DES TROIS PIERRES", vintage: null, colour: "red", grapes: ["GAMAY"], region: "BEAUJOLAIS", country: "FRANCE", alcohol: 13, organic: true }, 2026),
    ).toEqual({ name: "Morgon", producer: "Domaine des Trois Pierres", vintage: 2023, colour: "red", grapes: ["Gamay"], region: "Beaujolais", country: "France", alcohol: 13, organic: true });
  });

  it("gives capitals to what a model answered all in small letters, which no label prints", () => {
    expect(fromLabel({ readable: true, name: "ocra", producer: "domaine le trébuchet", grapes: ["cabernet sauvignon", "merlot"], region: "côtes-du-rhône", country: "moldova" }, 2026)).toEqual({
      name: "Ocra",
      producer: "Domaine le Trébuchet",
      grapes: ["Cabernet Sauvignon", "Merlot"],
      region: "Côtes-du-Rhône",
      country: "Moldova",
    });
    expect(fromLabel({ readable: true, name: "le Puy", producer: "Château le Puy" }, 2026)).toEqual({ name: "le Puy", producer: "Château le Puy" });
  });

  it("leaves out what was not found, so a field keeps what it has", () => {
    expect(fromLabel({ readable: true, name: "Ocra", grapes: [], organic: false, alcohol: 0, country: " " }, 2026)).toEqual({ name: "Ocra" });
    expect(fromLabel({ readable: false }, 2026)).toEqual({});
  });

  it("does not believe a strength no wine has", () => {
    expect(fromLabel({ readable: true, alcohol: 75 }, 2026)).toEqual({});
    expect(fromLabel({ readable: true, alcohol: 12.94 }, 2026)).toEqual({ alcohol: 12.9 });
  });
});

describe("upgrade (a bottle from the first version)", () => {
  const old = { id: "b1", createdAt: "2026-11-14T23:08:44.933Z", updatedAt: "2026-11-14T23:08:44.933Z", name: "Morgon 2023", grape: "", region: "Beaujolais", country: "FRANCE", alcohol: 13, producer: "Somebody", bio: true, description: "Mis en bouteille au domaine", photoFront: { key: "k", mime: "image/jpeg" } };

  it("keeps everything and files it where it belongs", () => {
    expect(upgrade(old, 2026)).toEqual({
      id: "b1",
      createdAt: old.createdAt,
      updatedAt: old.updatedAt,
      name: "Morgon",
      vintage: 2023,
      grapes: [],
      region: "Beaujolais",
      country: "France",
      alcohol: 13,
      producer: "Somebody",
      bio: true,
      bottles: 1,
      notes: "Mis en bouteille au domaine",
      photoFront: { key: "k", mime: "image/jpeg" },
    });
  });

  it("makes the one line of grapes a list, and finds the year on the label when the name has none", () => {
    const out = upgrade({ ...old, name: "OCRA", grape: "Grenache - Cinsault - Syrah", country: "ITALIA", description: "RÉCOLTE 2021" }, 2026);
    expect(out).toMatchObject({ name: "Ocra", vintage: 2021, grapes: ["Grenache", "Cinsault", "Syrah"], country: "Italy" });
    expect(out).not.toHaveProperty("grape");
    expect(out).not.toHaveProperty("description");
  });

  it("changes nothing in a bottle that is already this version's", () => {
    const now = { id: "b2", createdAt: "x", updatedAt: "x", name: "Soave Classico", vintage: 2025, grapes: ["Garganega"], producer: "Corte Biancospino", region: "Soave", country: "Italy", bottles: 3, notes: "mine" };
    expect(upgrade(now, 2026)).toEqual(now);
  });
});
