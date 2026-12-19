import { describe, expect, test } from "bun:test";
import { titleFor } from "../src/indexer.js";

const title = (content: string): string => titleFor(content, "Notes/Tags Test.md");

describe("titleFor", () => {
  test("skips a comment in the frontmatter", () => {
    expect(title("---\n# keep this comment\ntags: [a]\n---\n\n# Real\n")).toBe("Real");
  });
  test("skips # lines in fenced code, any fence length and character", () => {
    expect(title("```sh\n# comment\n```\n# After\n")).toBe("After");
    expect(title("~~~~\n# no\n~~~\n# still code\n~~~~\n# Yes\n")).toBe("Yes");
  });
  test("handles CRLF and a BOM", () => {
    expect(title("﻿---\r\n# c\r\n---\r\n# Win\r\n")).toBe("Win");
  });
  test("falls back to the file name", () => {
    expect(title("no heading\n## Two\n")).toBe("Tags Test");
    expect(title("")).toBe("Tags Test");
  });
  test("strips closing hashes but keeps C#", () => {
    expect(title("# Title ##\n")).toBe("Title");
    expect(title("# Learning C#\n")).toBe("Learning C#");
  });
  test("#tag and ## do not count; 3 spaces of indent do, 4 do not", () => {
    expect(title("#tag\n## Two\n    # code\n   # Three\n")).toBe("Three");
  });
  test("an empty H1 is skipped", () => {
    expect(title("#\n# Next\n")).toBe("Next");
  });
});
