import { describe, expect, test } from "bun:test";
import { panelThemeVars, parsePanelContext, sameTheme } from "../src/panel-theme.js";

const realm = { path: "Coding", name: "Coding", wash: "#1d4475", accent: "#3b82f6", font: "mono" };

describe("panelThemeVars", () => {
  test("no Realm leaves the neutral palette alone", () => {
    expect(panelThemeVars(null)).toEqual({});
    expect(panelThemeVars(undefined)).toEqual({});
  });

  test("a dark Realm sets the wash, light ink, the accent and the font", () => {
    const vars = panelThemeVars(realm);
    expect(vars["--bg"]).toBe("#1d4475");
    expect(vars["--ink"]).toBe("#ecebe7");
    expect(vars["--accent"]).toBe("#3b82f6");
    expect(vars["--font"]).toContain("Consolas");
    expect(vars["--ink-dim"]).toContain("color-mix");
  });

  test("a light wash gets dark ink and a pale accent gets dark text on it", () => {
    const vars = panelThemeVars({ ...realm, wash: "#f5f1e8", accent: "#f4f4f5" });
    expect(vars["--ink"]).toBe("#1c1b19");
    expect(vars["--on-accent"]).toBe("#111111");
  });

  test("a token the Realm lacks is left out", () => {
    const vars = panelThemeVars({ ...realm, wash: null, font: null });
    expect(Object.keys(vars).sort()).toEqual(["--accent", "--on-accent"]);
  });

  test("an unknown font name is ignored", () => {
    expect(panelThemeVars({ ...realm, font: "comic" })["--font"]).toBeUndefined();
  });
});

describe("parsePanelContext", () => {
  test("reads none, a Realm, and rejects junk", () => {
    expect(parsePanelContext({ realm: null })).toBeNull();
    expect(parsePanelContext({ realm })).toEqual(realm);
    expect(parsePanelContext({ realm: { path: "X", name: "X", wash: "", accent: 3 } })).toEqual({
      path: "X",
      name: "X",
      wash: null,
      accent: null,
      font: null,
    });
    expect(parsePanelContext({})).toBeUndefined();
    expect(parsePanelContext("no")).toBeUndefined();
  });
});

describe("sameTheme", () => {
  test("compares what is drawn, not the Realm's name", () => {
    expect(sameTheme(realm, { ...realm, name: "Other" })).toBe(true);
    expect(sameTheme(realm, { ...realm, accent: "#ff0000" })).toBe(false);
    expect(sameTheme(realm, null)).toBe(false);
    expect(sameTheme(null, undefined)).toBe(true);
  });
});
