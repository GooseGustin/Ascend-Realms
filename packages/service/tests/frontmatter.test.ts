import { describe, expect, test } from "bun:test";
import { parseFrontmatter } from "../src/frontmatter.js";

describe("parseFrontmatter", () => {
  test("returns the whole content as body when there is no frontmatter", () => {
    const parsed = parseFrontmatter("# Just a note\n");
    expect(parsed.frontmatter).toEqual({});
    expect(parsed.body).toBe("# Just a note\n");
  });

  test("returns no frontmatter when the block is never closed", () => {
    const parsed = parseFrontmatter("---\nid: abc\n\n# Note\n");
    expect(parsed.frontmatter).toEqual({});
  });

  test("reads scalars with their types", () => {
    const { frontmatter } = parseFrontmatter(
      "---\nid: 3f1c0b64\ncount: 42\nratio: 1.5\ntasks: false\nempty: ~\nquoted: \"a: b\"\n---\n\n# Note\n",
    );
    expect(frontmatter).toEqual({
      id: "3f1c0b64",
      count: 42,
      ratio: 1.5,
      tasks: false,
      empty: null,
      quoted: "a: b",
    });
  });

  test("reads an inline array, empty or not", () => {
    const { frontmatter } = parseFrontmatter("---\ntags: [one, two]\npresets: []\n---\n");
    expect(frontmatter.tags).toEqual(["one", "two"]);
    expect(frontmatter.presets).toEqual([]);
  });

  test("keeps the body separate from the frontmatter", () => {
    const parsed = parseFrontmatter("---\nid: abc\n---\n\n# Heading\n\nBody text.\n");
    expect(parsed.body.trim()).toBe("# Heading\n\nBody text.");
  });
});

describe("the .realm.md schema", () => {
  const REALM = `---
realm: Coding
kind: realm
view:
  background: "#0f1115"
  accent: "#7aa2f7"
  typography: mono
widgets:
  - id: notes
    open: true
  - id: task-pool
    open: true
  - id: garden
    open: false
presets: []
default-preset: Deep
allowlist: []
---

# Coding

Free-form body. Nothing here is parsed.
`;

  test("reads the nested view map", () => {
    const { frontmatter } = parseFrontmatter(REALM);
    expect(frontmatter.view).toEqual({
      background: "#0f1115",
      accent: "#7aa2f7",
      typography: "mono",
    });
  });

  test("reads the widget list as ordered maps", () => {
    const { frontmatter } = parseFrontmatter(REALM);
    expect(frontmatter.widgets).toEqual([
      { id: "notes", open: true },
      { id: "task-pool", open: true },
      { id: "garden", open: false },
    ]);
  });

  test("reads the scalars alongside them", () => {
    const { frontmatter } = parseFrontmatter(REALM);
    expect(frontmatter.realm).toBe("Coding");
    expect(frontmatter.kind).toBe("realm");
    expect(frontmatter["default-preset"]).toBe("Deep");
    expect(frontmatter.presets).toEqual([]);
    expect(frontmatter.allowlist).toEqual([]);
  });
});

describe("the Core/Presets.md schema", () => {
  const PRESETS = `---
presets:
  - name: Deep
    allowlist: []
    blocklist:
      - facebook.com
      - reddit.com
    hard: [facebook.com]
    soft: [reddit.com]
    phrase: "I am choosing distraction over my goal"
    suggested-duration-minutes: 50
  - name: Research
    allowlist:
      - scholar.google.com
    blocklist: []
    phrase: "Back to the paper"
    suggested-duration-minutes: 25
---
`;

  test("reads every Preset with its lists", () => {
    const { frontmatter } = parseFrontmatter(PRESETS);
    const presets = frontmatter.presets as Record<string, unknown>[];

    expect(presets).toHaveLength(2);
    expect(presets[0]).toEqual({
      name: "Deep",
      allowlist: [],
      blocklist: ["facebook.com", "reddit.com"],
      hard: ["facebook.com"],
      soft: ["reddit.com"],
      phrase: "I am choosing distraction over my goal",
      "suggested-duration-minutes": 50,
    });
    expect(presets[1]?.allowlist).toEqual(["scholar.google.com"]);
    expect(presets[1]?.["suggested-duration-minutes"]).toBe(25);
  });
});
