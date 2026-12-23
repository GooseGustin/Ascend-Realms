import { describe, expect, test } from "bun:test";
import { toSpeechSegments } from "../src/speech/speechText";

const said = (source: string, range?: { from?: number; to?: number }) =>
  toSpeechSegments(source, range).map((segment) => segment.text);

describe("Markdown to speech", () => {
  test("drops heading, list, quote and task markers", () => {
    expect(said("# Title\n\n- one\n- [ ] two\n1. three\n> quoted")).toEqual(["Title", "one", "two", "three", "quoted"]);
  });

  test("drops emphasis, highlight and strike marks", () => {
    expect(said("a **bold** and *it* and ==marked== and ~~gone~~ word.")).toEqual([
      "a bold and it and marked and gone word.",
    ]);
  });

  test("keeps underscores inside words", () => {
    expect(said("use snake_case and _emphasis_ here")).toEqual(["use snake_case and emphasis here"]);
  });

  test("speaks a link as its text only", () => {
    expect(said("See [the docs](https://example.com/x) now.")).toEqual(["See the docs now."]);
    expect(said("See [[Other note|that note]] and [[Plain#^abc123]].")).toEqual(["See that note and Plain."]);
  });

  test("skips bare URLs, images, footnote markers and HTML tags", () => {
    expect(said("Visit https://example.com/a?b=1, then go.")).toEqual(["Visit, then go."]);
    expect(said("Look ![alt](pic.png) here[^1] <b>now</b>.")).toEqual(["Look here now."]);
  });

  test("skips fenced code, front matter, math and block ids", () => {
    const source = "---\ntags: [x]\n---\nBefore.\n\n```ts\nconst a = 1;\n```\n\nAfter $x^2$ it. ^abc123\n";
    expect(said(source)).toEqual(["Before.", "After it."]);
  });

  test("speaks inline code and cloze text without their marks", () => {
    expect(said("Run `bun test` and {{c1::the answer::hint}}.")).toEqual(["Run bun test and the answer."]);
  });

  test("skips rules and table separator rows, reading cells with a pause", () => {
    expect(said("Intro.\n\n---\n\n| a | b |\n| --- | --- |\n| c | d |")).toEqual(["Intro.", "a, b", "c, d"]);
  });

  test("splits sentences, and joins a paragraph wrapped over lines", () => {
    expect(said("First one. Second\ncontinues here! Third?")).toEqual(["First one.", "Second continues here!", "Third?"]);
    expect(said("Pi is 3.14 roughly.")).toEqual(["Pi is 3.14 roughly."]);
  });

  test("segments carry the source span they came from", () => {
    const source = "# Head\n\nSome **bold** text.";
    const [head, body] = toSpeechSegments(source);
    expect(source.slice(head?.from, head?.to)).toBe("Head");
    expect(source.slice(body?.from, body?.to)).toBe("Some **bold** text.");
  });

  test("a range reads only inside it", () => {
    const source = "One. Two. Three.\n\nFour.";
    expect(said(source, { from: source.indexOf("Two") })).toEqual(["Two.", "Three.", "Four."]);
    expect(said(source, { from: source.indexOf("Two"), to: source.indexOf("Three") })).toEqual(["Two."]);
  });

  test("a range inside a code block says nothing", () => {
    const source = "```\ncode here\n```\n";
    expect(said(source, { from: 5 })).toEqual([]);
  });

  test("an empty note says nothing", () => {
    expect(said("")).toEqual([]);
    expect(said("---\n\n")).toEqual([]);
  });
});
