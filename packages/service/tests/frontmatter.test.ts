import { describe, expect, test } from "bun:test";
import { parseFrontmatter, readTags, replaceFrontmatterEntry } from "../src/frontmatter.js";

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
      '---\nid: 3f1c0b64\ncount: 42\nratio: 1.5\ntasks: false\nempty: ~\nquoted: "a: b"\n---\n\n# Note\n',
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

describe("lists in every shape YAML writes them", () => {
  // Each shape is followed by more keys: a list that ends the parse early
  // loses them, and `tasks: false` or `widgets:` silently stop applying.
  const SHAPES: Record<string, string> = {
    block: "---\ntags:\n  - a\n  - b\nid: 1\ntasks: false\n---\nBody\n",
    compact: "---\ntags:\n- a\n- b\nid: 1\ntasks: false\n---\nBody\n",
    flow: "---\ntags: [a, b]\nid: 1\ntasks: false\n---\nBody\n",
  };

  for (const [shape, note] of Object.entries(SHAPES)) {
    test(`reads a ${shape} list and every key after it`, () => {
      expect(parseFrontmatter(note).frontmatter).toEqual({ tags: ["a", "b"], id: 1, tasks: false });
    });

    test(`rewrites a ${shape} list whole, keeping the keys after it`, () => {
      const next = replaceFrontmatterEntry(note, "tags", ["c"]);
      expect(next).toBe("---\ntags:\n  - c\nid: 1\ntasks: false\n---\nBody\n");
      expect(parseFrontmatter(next).frontmatter).toEqual({ tags: ["c"], id: 1, tasks: false });
    });

    test(`round-trips a ${shape} list without changing what it reads as`, () => {
      const { frontmatter } = parseFrontmatter(note);
      const next = replaceFrontmatterEntry(note, "tags", frontmatter.tags);
      expect(parseFrontmatter(next).frontmatter).toEqual(frontmatter);
      expect(replaceFrontmatterEntry(next, "tags", frontmatter.tags)).toBe(next);
    });
  }

  test("reads a compact list nested in a map and in a list of maps", () => {
    const { frontmatter } = parseFrontmatter(
      "---\nview:\n  fonts:\n  - mono\n  accent: red\npresets:\n- name: Deep\n  blocklist:\n  - x.com\n  hard: true\n- name: Light\nafter: 1\n---\n",
    );
    expect(frontmatter).toEqual({
      view: { fonts: ["mono"], accent: "red" },
      presets: [{ name: "Deep", blocklist: ["x.com"], hard: true }, { name: "Light" }],
      after: 1,
    });
  });

  test("rewrites a compact list of maps without leaving its old items behind", () => {
    const note = "---\npresets:\n- name: Deep\n  hard: true\n- name: Light\ndefault-preset: Deep\n---\n";
    const next = replaceFrontmatterEntry(note, "presets", [{ name: "Only" }]);
    expect(next).toBe("---\npresets:\n  - name: Only\ndefault-preset: Deep\n---\n");
  });

  test("reads quoted flow items that hold commas", () => {
    const { frontmatter } = parseFrontmatter(`---\ntags: ["a, b", 'c', d]\nnext: 1\n---\n`);
    expect(frontmatter).toEqual({ tags: ["a, b", "c", "d"], next: 1 });
  });
});

describe("replaceFrontmatterEntry leaves everything else byte for byte", () => {
  // Shaped like a `.realm.md`, which the Service rewrites one key at a time:
  // a BOM, a comment, a compact list of maps, a blank line and a flow list.
  const REALM = [
    "﻿---",
    "realm: Coding",
    "# the view is set by the theme picker",
    "view:",
    '  background: "#0f1115"   # dark',
    "widgets:",
    "- id: notes",
    "  open: true",
    "- id: garden",
    "  open: false",
    "",
    "presets: [Deep, 'Light, slow']",
    "---",
    "",
    "# Coding",
    "",
    "Body text.",
    "",
  ];

  for (const eol of ["\n", "\r\n"]) {
    const label = eol === "\n" ? "LF" : "CRLF";
    const note = REALM.join(eol);

    test(`rewrites one key of a ${label} note with a BOM and touches nothing else`, () => {
      const next = replaceFrontmatterEntry(note, "widgets", [{ id: "tasks", open: true }]);
      const expected = [
        ...REALM.slice(0, 5),
        "widgets:",
        "  - id: tasks",
        "    open: true",
        ...REALM.slice(10),
      ].join(eol);
      expect(next).toBe(expected);
      expect(parseFrontmatter(next).frontmatter.presets).toEqual(["Deep", "Light, slow"]);
    });

    test(`adds a missing key at the end of a ${label} block`, () => {
      const next = replaceFrontmatterEntry(note, "tags", ["x"]);
      expect(next).toBe([...REALM.slice(0, 12), "tags:", "  - x", ...REALM.slice(12)].join(eol));
    });

    test(`writing a ${label} note's own value back gives the same bytes`, () => {
      expect(replaceFrontmatterEntry(note, "realm", "Coding")).toBe(note);
    });
  }

  test("removes a key when given undefined, and leaves a note without the key alone", () => {
    expect(replaceFrontmatterEntry("---\nid: 1\ntags:\n- a\n---\nBody", "tags", undefined)).toBe(
      "---\nid: 1\n---\nBody",
    );
    expect(replaceFrontmatterEntry("---\nid: 1\n---\nBody", "tags", undefined)).toBe("---\nid: 1\n---\nBody");
    expect(replaceFrontmatterEntry("Body", "tags", undefined)).toBe("Body");
  });

  test("drops a block that its last key left empty, so the note reads as if it never had one", () => {
    expect(replaceFrontmatterEntry("---\ntags: [a]\n---\n# Day\n", "tags", undefined)).toBe("# Day\n");
    expect(replaceFrontmatterEntry("---\r\ntags: [a]\r\n---\r\n# Day\r\n", "tags", undefined)).toBe(
      "# Day\r\n",
    );
  });

  test("gives a note without frontmatter a block in its own line endings", () => {
    expect(replaceFrontmatterEntry("# Day\n", "tags", ["a"])).toBe("---\ntags:\n  - a\n---\n\n# Day\n");
    expect(replaceFrontmatterEntry("﻿# Day\r\n", "tags", ["a"])).toBe(
      "﻿---\r\ntags:\r\n  - a\r\n---\r\n\r\n# Day\r\n",
    );
  });
});

describe("readTags", () => {
  test("reads a list, or a string split at commas and spaces, dropping # and repeats", () => {
    expect(readTags({ tags: ["#a", "b", "a", 2] })).toEqual(["a", "b", "2"]);
    expect(readTags({ tags: "a, #b c" })).toEqual(["a", "b", "c"]);
    expect(readTags({ tags: null })).toEqual([]);
    expect(readTags({})).toEqual([]);
  });
});

describe("flow list items with an apostrophe inside", () => {
  test("only a quote at the start of an item opens a quoted item", () => {
    expect(parseFrontmatter("---\ntags: [don't, todo]\n---\n").frontmatter.tags).toEqual(["don't", "todo"]);
    expect(parseFrontmatter("---\nsites: [o'reilly.com, x.com]\n---\n").frontmatter.sites).toEqual([
      "o'reilly.com",
      "x.com",
    ]);
    expect(parseFrontmatter("---\ntags: [ 'a, b', c]\n---\n").frontmatter.tags).toEqual(["a, b", "c"]);
  });
});

describe("readTags whatever the key's case", () => {
  test("reads a `Tags:` key as Obsidian does", () => {
    expect(readTags({ Tags: ["a", "#b"] })).toEqual(["a", "b"]);
    expect(readTags({ TAGS: "x y" })).toEqual(["x", "y"]);
  });
});

describe("a comment at column zero inside a block", () => {
  // The parser skips comments, so a comment between two list items is part
  // of the list. Taking it for the next key once replaced only the items
  // above it and left the ones below behind, after the new block.
  test("belongs to the key when more of the key follows it", () => {
    const note = [
      "---",
      "widgets:",
      "  - id: a",
      "# the second one",
      "  - id: b",
      "# trailing, before the next key",
      "tags: [x]",
      "---",
      "Body",
      "",
    ].join("\n");
    expect(parseFrontmatter(note).frontmatter.widgets).toEqual([{ id: "a" }, { id: "b" }]);
    expect(replaceFrontmatterEntry(note, "widgets", [{ id: "c" }])).toBe(
      ["---", "widgets:", "  - id: c", "# trailing, before the next key", "tags: [x]", "---", "Body", ""].join(
        "\n",
      ),
    );
  });

  test("in a compact list too, with CRLF", () => {
    const note = ["---", "widgets:", "- id: a", "# b next", "- id: b", "realm: X", "---", ""].join("\r\n");
    expect(replaceFrontmatterEntry(note, "widgets", [])).toBe(
      ["---", "widgets: []", "realm: X", "---", ""].join("\r\n"),
    );
  });
});
