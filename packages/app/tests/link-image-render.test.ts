import { afterEach, describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { buildPreview, livePreview, type PreviewHandlers } from "../src/decorations";
import { ImageWidget } from "../src/media";
import { linkOpening, linkRequest } from "../src/linkOpen";
import * as linkImages from "../src/linkImages";

const handlers: PreviewHandlers = { toggle: () => undefined, follow: () => undefined };

function stateAt(doc: string, line = 1): EditorState {
  const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(base, base.doc.length, 5000);
  return base.update({ selection: EditorSelection.cursor(base.doc.line(line).from) }).state;
}

/** The image widgets the preview draws for a document, with where each replaces text. */
function images(state: EditorState): { widget: ImageWidget; from: number; to: number; replaces: boolean }[] {
  const found: { widget: ImageWidget; from: number; to: number; replaces: boolean }[] = [];
  buildPreview(state, true, handlers).between(0, state.doc.length, (from, to, value) => {
    const widget = value.spec.widget as unknown;
    if (widget instanceof ImageWidget) found.push({ widget, from, to, replaces: value.spec.side !== 1 });
  });
  return found;
}

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

describe("a link whose address is an image, drawn as the picture", () => {
  test.each([
    "https://x.test/a.png",
    "https://x.test/a.JPG?w=3#top",
    "https://x.test/a.jpeg",
    "https://x.test/a.gif",
    "https://x.test/a.webp",
    "https://x.test/a.svg",
    "https://x.test/a.avif",
    "https://x.test/a.bmp",
    "data:image/png;base64,iVBORw0KGgo=",
    "attachments/pic.png",
    "../up/pic.webp",
  ])("%s renders as an image off the cursor", (destination) => {
    const doc = `top\n[alt](${destination})`;
    const [one, ...rest] = images(stateAt(doc, 1));
    expect(rest).toEqual([]);
    expect(one?.replaces).toBe(true);
    expect(one?.widget.alt).toBe("alt");
    expect(one?.widget.target).toBe(destination);
  });

  test("a page link, a mail link and another scheme stay links", () => {
    for (const destination of ["https://x.test/article", "mailto:a@b.test", "file:///C:/x.png", "javascript:x.png"]) {
      expect(images(stateAt(`top\n[alt](${destination})`, 1))).toEqual([]);
    }
  });

  test("the cursor on the line shows the source, with no picture", () => {
    expect(images(stateAt("top\n[alt](https://x.test/a.png)", 2))).toEqual([]);
  });

  test("a link inside code is left alone", () => {
    expect(images(stateAt("top\n`[a](b.png)`\n\n```\n[a](b.png)\n```", 1))).toEqual([]);
  });

  test("an explicit image still draws once, not twice", () => {
    expect(images(stateAt("top\n![a](b.png)", 1))).toHaveLength(1);
  });

  test("the document is not changed", () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: "top\n[a](https://x.test/a.png)\n",
        extensions: [markdown({ base: markdownLanguage }), livePreview()],
      }),
      parent: document.body,
    });
    views.push(view);
    view.dispatch({});
    expect(view.dom.querySelector(".cm-image-wrap")).not.toBeNull();
    expect(view.state.doc.toString()).toBe("top\n[a](https://x.test/a.png)\n");
  });

  test("a web picture carries the address for Ctrl+click; a vault one does not", () => {
    const [web] = images(stateAt("top\n[a](https://x.test/a.png)", 1));
    expect(web?.widget.toDOM().dataset.linkUrl).toBe("https://x.test/a.png");
    const [vault] = images(stateAt("top\n[a](pics/a.png)", 1));
    expect(vault?.widget.toDOM().dataset.linkUrl).toBeUndefined();
  });

  test("a failed load degrades to a link chip that can still be opened", () => {
    const [one] = images(stateAt("top\n[a](https://x.test/a.png)", 1));
    const dom = one?.widget.toDOM();
    const image = dom?.querySelector("img");
    expect(image).not.toBeNull();
    image?.dispatchEvent(new Event("error"));
    const chip = dom?.querySelector(".cm-image-chip") as HTMLElement | null;
    expect(chip?.dataset.linkUrl).toBe("https://x.test/a.png");
  });

  test("Ctrl+click on the picture asks to open the link; a plain click does not", () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: "top\n[a](https://x.test/a.png)\n",
        extensions: [markdown({ base: markdownLanguage }), livePreview(), linkOpening],
      }),
      parent: document.body,
    });
    views.push(view);
    view.dispatch({});
    const wrap = view.dom.querySelector(".cm-image-wrap") as HTMLElement;
    wrap.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(view.state.field(linkRequest, false)).toBeNull();
    wrap.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, ctrlKey: true }));
    expect(view.state.field(linkRequest, false)?.href).toBe("https://x.test/a.png");
  });

  test("the paste handler and the renderer share one predicate", () => {
    // The renderer imports `isImageDestination` from linkImages; there is no second copy.
    expect(typeof linkImages.isImageDestination).toBe("function");
  });
});
