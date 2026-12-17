import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { formatProperty, parseTagInput, rebaseDraft, splitNote, TagsField } from "../src/notes/Properties";

afterEach(cleanup);

describe("parseTagInput", () => {
  test("splits on commas and spaces, strips #, and drops repeats", () => {
    expect(parseTagInput("#work, study  #work,,ideas")).toEqual(["work", "study", "ideas"]);
    expect(parseTagInput("   ")).toEqual([]);
  });
});

// Tags arrive from the Service and leave as a list for it to write; the
// field never sees, parses or rewrites the note's frontmatter (#45).
describe("TagsField", () => {
  test("shows the note's tags, and commits once, when it loses focus", () => {
    const commits: string[][] = [];
    const { getByLabelText } = render(<TagsField tags={["a"]} onCommit={(next) => commits.push(next)} />);
    const input = getByLabelText("Tags") as HTMLInputElement;
    expect(input.value).toBe("#a");

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "#a, b" } });
    expect(commits).toEqual([]);
    fireEvent.blur(input);

    expect(commits).toEqual([["a", "b"]]);
  });

  test("adds a first tag to a note that has none", () => {
    const commits: string[][] = [];
    const { getByLabelText } = render(<TagsField tags={[]} onCommit={(next) => commits.push(next)} />);
    const input = getByLabelText("Tags") as HTMLInputElement;
    expect(input.value).toBe("");

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "first" } });
    fireEvent.blur(input);
    expect(commits).toEqual([["first"]]);
  });

  test("never commits a tag twice, however often it is typed", () => {
    const commits: string[][] = [];
    const { getByLabelText } = render(<TagsField tags={["a"]} onCommit={(next) => commits.push(next)} />);
    const input = getByLabelText("Tags");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "#a a new new #new" } });
    fireEvent.blur(input);
    expect(commits).toEqual([["a", "new"]]);
  });

  // Escape blurs the field, and the blur once committed the typed draft in
  // the same tick, before the revert reached state.
  test("Escape puts back the note's tags and writes nothing", () => {
    const commits: string[][] = [];
    const { getByLabelText } = render(<TagsField tags={["a"]} onCommit={(next) => commits.push(next)} />);
    const input = getByLabelText("Tags") as HTMLInputElement;
    input.focus();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "#a, typo" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);

    expect(commits).toEqual([]);
    expect(input.value).toBe("#a");

    // The next real edit still commits.
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "#a b" } });
    fireEvent.blur(input);
    expect(commits).toEqual([["a", "b"]]);
  });

  test("does not commit when the tags did not change", () => {
    const commits: string[][] = [];
    const { getByLabelText } = render(<TagsField tags={[]} onCommit={(next) => commits.push(next)} />);
    const input = getByLabelText("Tags");
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(commits).toEqual([]);
  });
});

describe("formatProperty", () => {
  test("formats a parsed value without reading any Markdown", () => {
    expect(formatProperty("draft")).toBe("draft");
    expect(formatProperty(3)).toBe("3");
    expect(formatProperty(null)).toBe("—");
    expect(formatProperty(["a", "b"])).toBe("a, b");
    expect(formatProperty({ accent: "red", size: 2 })).toBe("accent: red, size: 2");
  });
});


// A tag save answers with the note as the Service wrote it. Adopting that
// whole once dropped whatever was typed while the request was out.
describe("rebaseDraft", () => {
  test("keeps the body typed since and takes the frontmatter just written", () => {
    const written = "---\ntags:\n  - a\n---\nBody\n";
    expect(rebaseDraft("Body\ntyped meanwhile\n", written)).toBe("---\ntags:\n  - a\n---\nBody\ntyped meanwhile\n");
    expect(rebaseDraft("---\ntags: [old]\n---\nBody, edited\n", written)).toBe(
      "---\ntags:\n  - a\n---\nBody, edited\n",
    );
  });

  test("drops the block when the write removed it", () => {
    expect(rebaseDraft("---\ntags: [a]\n---\nBody, edited\n", "Body\n")).toBe("Body, edited\n");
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
