import { describe, expect, test } from "bun:test";
import { splitImageLines } from "../src/panels/TriagePanel";

// Issue #112: a captured image is shown as a picture in Triage. The split is
// where http(s) is enforced, so that is what is tested.

describe("splitImageLines", () => {
  test("pulls an image line out and keeps the text around it", () => {
    expect(splitImageLines("![A cat](https://cdn.test/c.png)\nFrom [Cats](https://cats.test/)")).toEqual([
      { kind: "image", alt: "A cat", src: "https://cdn.test/c.png" },
      { kind: "text", text: "From [Cats](https://cats.test/)" },
    ]);
  });

  test("an image with no alt text still renders", () => {
    expect(splitImageLines("![](http://x.test/p.jpg)")).toEqual([
      { kind: "image", alt: "", src: "http://x.test/p.jpg" },
    ]);
  });

  test("unescapes brackets in the alt text", () => {
    expect(splitImageLines("![a \\[b\\]](https://x.test/p.png)")).toEqual([
      { kind: "image", alt: "a [b]", src: "https://x.test/p.png" },
    ]);
  });

  test("only http(s) addresses become pictures", () => {
    for (const src of ["javascript:alert(1)", "data:image/png;base64,AAAA", "file:///c:/x.png", "../a.png"]) {
      expect(splitImageLines(`![x](${src})`)).toEqual([{ kind: "text", text: `![x](${src})` }]);
    }
  });

  test("ordinary text is left whole", () => {
    expect(splitImageLines("> a quote\n> From somewhere")).toEqual([
      { kind: "text", text: "> a quote\n> From somewhere" },
    ]);
  });
});
