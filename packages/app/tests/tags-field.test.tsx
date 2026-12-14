import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { parseTagInput, splitNote, TagsField, withTags } from "../src/notes/Properties";

afterEach(cleanup);

describe("parseTagInput", () => {
  test("splits on commas and spaces, strips #, and drops repeats", () => {
    expect(parseTagInput("#work, study  #work,,ideas")).toEqual(["work", "study", "ideas"]);
    expect(parseTagInput("   ")).toEqual([]);
  });
});

describe("withTags", () => {
  test("replaces the tags line and leaves every other line alone", () => {
    const note = "---\nid: 1\ntags: [a]\ncreated: 2026-12-01\n---\nBody\n";
    expect(withTags(note, ["a", "b"])).toBe(
      '---\nid: 1\ntags: ["a", "b"]\ncreated: 2026-12-01\n---\nBody\n',
    );
  });

  test("replaces a YAML list form whole", () => {
    const note = "---\ntags:\n  - a\n  - b\nstatus: draft\n---\nBody";
    expect(withTags(note, ["c"])).toBe('---\ntags: ["c"]\nstatus: draft\n---\nBody');
  });

  test("adds a tags line to frontmatter that has none", () => {
    expect(withTags("---\nid: 1\n---\nBody", ["x"])).toBe('---\nid: 1\ntags: ["x"]\n---\nBody');
  });

  test("gives a note without frontmatter a block holding only the tags", () => {
    expect(withTags("# 2026-12-14\n", ["daily"])).toBe('---\ntags: ["daily"]\n---\n# 2026-12-14\n');
  });

  test("clearing the tags removes the line, and the block when nothing else is in it", () => {
    expect(withTags('---\nid: 1\ntags: ["a"]\n---\nBody', [])).toBe("---\nid: 1\n---\nBody");
    expect(withTags('---\ntags: ["a"]\n---\nBody', [])).toBe("Body");
    expect(withTags("Body", [])).toBe("Body");
  });

  test("keeps CRLF line endings", () => {
    expect(withTags("---\r\nid: 1\r\n---\r\nBody", ["x"])).toBe(
      '---\r\nid: 1\r\ntags: ["x"]\r\n---\r\nBody',
    );
  });
});

describe("TagsField", () => {
  test("shows the note's tags, and writes the note once, when it loses focus", () => {
    const writes: string[] = [];
    const { getByLabelText } = render(
      <TagsField content={'---\ntags: ["a"]\n---\nBody'} onChange={(next) => writes.push(next)} />,
    );
    const input = getByLabelText("Tags") as HTMLInputElement;
    expect(input.value).toBe("#a");

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "#a, b" } });
    expect(writes).toEqual([]);
    fireEvent.blur(input);

    expect(writes).toEqual(['---\ntags: ["a", "b"]\n---\nBody']);
  });

  test("does not write the note when the tags did not change", () => {
    const writes: string[] = [];
    const { getByLabelText } = render(
      <TagsField content="Body" onChange={(next) => writes.push(next)} />,
    );
    const input = getByLabelText("Tags");
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(writes).toEqual([]);
  });
});

describe("splitNote", () => {
  test("cuts the block and the blank lines after it off the front, losslessly", () => {
    const note = '---\nid: 1\ntags: ["a"]\n---\n\n# Title\nBody';
    const split = splitNote(note);
    expect(split.body).toBe("# Title\nBody");
    expect(split.head + split.body).toBe(note);
    expect(split.headLines).toBe(5);
  });

  test("handles a BOM and CRLF line endings", () => {
    const note = "\uFEFF---\r\nid: 1\r\n---\r\nBody\r\n";
    const split = splitNote(note);
    expect(split.body).toBe("Body\r\n");
    expect(split.headLines).toBe(3);
  });

  test("leaves a note without frontmatter whole", () => {
    expect(splitNote("# Title\n---\nkey: v\n---\n")).toEqual({
      head: "",
      body: "# Title\n---\nkey: v\n---\n",
      headLines: 0,
    });
  });

  test("does not treat an unclosed leading --- as frontmatter", () => {
    expect(splitNote("---\nstatus: draft\nno closing line").head).toBe("");
  });
});
