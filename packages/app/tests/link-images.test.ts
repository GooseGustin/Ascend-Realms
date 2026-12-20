import { afterEach, describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import {
  findLinks,
  isImageDestination,
  markImageLinks,
  markLinksAsImages,
  markPastedImageLinks,
  plainCodeSpans,
  toggleLinkImage,
} from "../src/linkImages";
import { SHORTCUTS } from "../src/shortcuts";

const mark = (text: string) => markImageLinks(text);

describe("isImageDestination", () => {
  test("accepts the image extensions, in any case", () => {
    for (const ext of ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "PNG", "JpG"]) {
      expect(isImageDestination(`https://cdn.example.com/a/pic.${ext}`)).toBe(true);
    }
  });

  test("ignores a query string and a fragment", () => {
    expect(isImageDestination("https://x.test/pic.png?w=300&sig=abc")).toBe(true);
    expect(isImageDestination("https://x.test/pic.jpg#frag")).toBe(true);
    expect(isImageDestination("https://x.test/page?file=pic.png")).toBe(false);
  });

  test("accepts a data:image URI and nothing else with the data scheme", () => {
    expect(isImageDestination("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(isImageDestination("data:text/html;base64,PGgxPg==")).toBe(false);
  });

  test("accepts vault and relative paths that end in an image extension", () => {
    expect(isImageDestination("../attachments/diagram.webp")).toBe(true);
    expect(isImageDestination("images/my%20photo.jpeg")).toBe(true);
    expect(isImageDestination("<assets/my photo.png>")).toBe(true);
    expect(isImageDestination("notes/other.md")).toBe(false);
  });

  test("a link to a page stays a link, and other schemes are never images", () => {
    expect(isImageDestination("https://example.com/article")).toBe(false);
    expect(isImageDestination("https://example.com/")).toBe(false);
    expect(isImageDestination("javascript:alert(1)//x.png")).toBe(false);
    expect(isImageDestination("mailto:a@b.com")).toBe(false);
    expect(isImageDestination("file:///C:/x.png")).toBe(false);
    expect(isImageDestination("")).toBe(false);
  });
});

describe("markImageLinks", () => {
  test("adds the missing ! to an image link", () => {
    expect(mark("[chart](https://x.test/chart.png)")).toEqual({ text: "![chart](https://x.test/chart.png)", count: 1 });
  });

  test("leaves a link that already has its ! alone", () => {
    const text = "![chart](https://x.test/chart.png)";
    expect(mark(text)).toEqual({ text, count: 0 });
  });

  test("does not mistake the outer link of a linked image for an image", () => {
    const text = "[![alt](https://x.test/a.png)](https://x.test/page)";
    expect(mark(text)).toEqual({ text, count: 0 });
  });

  test("marks several links in mixed text and preserves every other byte", () => {
    const text = "Intro [a](https://x.test/a.png) then [docs](https://x.test/docs)\r\n- [b](./b.JPG?x=1) end\t ";
    const out = mark(text);
    expect(out.count).toBe(2);
    expect(out.text).toBe("Intro ![a](https://x.test/a.png) then [docs](https://x.test/docs)\r\n- ![b](./b.JPG?x=1) end\t ");
  });

  test("keeps a title and an angle-bracketed destination", () => {
    expect(mark('[a](https://x.test/a.png "A title")').text).toBe('![a](https://x.test/a.png "A title")');
    expect(mark("[a](<my pics/a b.png>)").text).toBe("![a](<my pics/a b.png>)");
  });

  test("marks a data URI and an attachment link", () => {
    expect(mark("[d](data:image/gif;base64,R0lGOD==)").count).toBe(1);
    expect(mark("see [[pic.png]] and [[note]] and [[chart.svg|300]]").text).toBe(
      "see ![[pic.png]] and [[note]] and ![[chart.svg|300]]",
    );
  });

  test("leaves a link to a page, a mail link and a script link as links", () => {
    const text = "[p](https://x.test/page) [m](mailto:a@b.c) [s](javascript:alert(1)) [r](notes/x.md)";
    expect(mark(text)).toEqual({ text, count: 0 });
  });

  test("leaves links inside inline code and fenced code alone", () => {
    const text = [
      "Use `[a](https://x.test/a.png)` literally, then [b](https://x.test/b.png).",
      "",
      "```md",
      "[c](https://x.test/c.png)",
      "```",
      "",
      "~~~",
      "[d](https://x.test/d.png)",
      "~~~",
      "[e](https://x.test/e.png)",
    ].join("\n");
    const out = mark(text);
    expect(out.count).toBe(2);
    expect(out.text).toContain("`[a](https://x.test/a.png)`");
    expect(out.text).toContain("![b](https://x.test/b.png)");
    expect(out.text).toContain("\n[c](https://x.test/c.png)\n");
    expect(out.text).toContain("\n[d](https://x.test/d.png)\n");
    expect(out.text).toContain("\n![e](https://x.test/e.png)");
  });

  test("an unclosed fence protects the rest of the paste", () => {
    const text = "```\n[a](https://x.test/a.png)";
    expect(mark(text)).toEqual({ text, count: 0 });
  });

  test("is idempotent", () => {
    const once = mark("[a](https://x.test/a.png) [[p.gif]] [t](https://x.test/t)").text;
    expect(mark(once)).toEqual({ text: once, count: 0 });
  });

  test("plainCodeSpans finds fences and inline spans, with longer backtick runs", () => {
    const text = "a `x` b ``y ` z`` c\n```\nfenced\n```\n";
    const spans = plainCodeSpans(text).map((span) => text.slice(span.from, span.to));
    expect(spans).toContain("`x`");
    expect(spans).toContain("``y ` z``");
    expect(spans.some((span) => span.startsWith("```\nfenced"))).toBe(true);
  });

  test("findLinks reports the label and whether the ! is there", () => {
    const [plain, image] = findLinks("[a](x.png) ![b](y.png)");
    expect(plain).toMatchObject({ image: false, destination: "x.png", labelFrom: 1, labelTo: 2 });
    expect(image).toMatchObject({ image: true, destination: "y.png" });
  });
});

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

function editor(doc: string, anchor = 0, head = anchor): EditorView {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [markdown({ base: markdownLanguage }), history(), markPastedImageLinks],
    }),
    parent: document.body,
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  views.push(view);
  return view;
}

/** Fires a paste at the editor and says whether anything took it over (default prevented). */
function paste(view: EditorView, text: string, files: unknown[] = []): boolean {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files, getData: (type: string) => (type === "text/plain" ? text : "") },
  });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("pasting into the editor", () => {
  test("marks image links in the pasted text, in one transaction with one undo step", () => {
    const view = editor("before\n", 7);
    expect(paste(view, "[a](https://x.test/a.png) and [p](https://x.test/page)")).toBe(true);
    expect(view.state.doc.toString()).toBe("before\n![a](https://x.test/a.png) and [p](https://x.test/page)");
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("before\n");
  });

  test("leaves a paste with nothing to mark to the editor", () => {
    // CodeMirror's own paste inserts it, verbatim; nothing here is marked.
    const view = editor("x");
    paste(view, "[p](https://x.test/page) and ![a](https://x.test/a.png)");
    expect(view.state.doc.toString()).toBe("[p](https://x.test/page) and ![a](https://x.test/a.png)x");
  });

  test("leaves a paste that carries files to the image handler", () => {
    const view = editor("x");
    paste(view, "[a](https://x.test/a.png)", [{ type: "image/png" }]);
    expect(view.state.doc.toString()).not.toContain("![a]");
  });

  test("leaves a paste into a fenced code block exactly as it is", () => {
    const view = editor("```\n\n```", 4);
    paste(view, "[a](https://x.test/a.png)");
    expect(view.state.doc.toString()).toBe("```\n[a](https://x.test/a.png)\n```");
  });

  test("replaces a selection with the marked text", () => {
    const view = editor("keep XXX keep", 5, 8);
    paste(view, "[a](x.png)");
    expect(view.state.doc.toString()).toBe("keep ![a](x.png) keep");
  });
});

describe("the commands", () => {
  const DOC = "[a](https://x.test/a.png)\n[p](https://x.test/page)\n[b](https://x.test/b.gif)\n`[c](c.png)`";

  test("mark links as images covers the whole note when nothing is selected", () => {
    const view = editor(DOC);
    expect(markLinksAsImages(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(
      "![a](https://x.test/a.png)\n[p](https://x.test/page)\n![b](https://x.test/b.gif)\n`[c](c.png)`",
    );
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(DOC);
  });

  test("mark links as images covers only the selection when there is one", () => {
    const view = editor(DOC, 0, 26);
    markLinksAsImages(view);
    expect(view.state.doc.toString().startsWith("![a](https://x.test/a.png)\n[p]")).toBe(true);
    expect(view.state.doc.toString()).toContain("\n[b](https://x.test/b.gif)");
  });

  test("says nothing to do with false, and changes nothing", () => {
    const view = editor("[p](https://x.test/page)");
    expect(markLinksAsImages(view)).toBe(false);
    expect(view.state.doc.toString()).toBe("[p](https://x.test/page)");
  });

  test("toggle forces a page link to an image and back", () => {
    const view = editor("see [p](https://x.test/page) now", 8);
    expect(toggleLinkImage(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("see ![p](https://x.test/page) now");
    expect(toggleLinkImage(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("see [p](https://x.test/page) now");
  });

  test("toggle does nothing when the cursor is not in a link", () => {
    const view = editor("plain [p](x) text", 1);
    expect(toggleLinkImage(view)).toBe(false);
  });

  test("the shortcuts are listed", () => {
    expect(SHORTCUTS.some((row) => row.keys === "Mod+Alt+I")).toBe(true);
    expect(SHORTCUTS.some((row) => row.keys === "Mod+Alt+Shift+I")).toBe(true);
  });
});
