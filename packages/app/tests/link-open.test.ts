import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { livePreview } from "../src/decorations";
import { askToOpenLink, displayTarget, linkOpening, linkRequest, openableHref, openInNewTab } from "../src/linkOpen";
import { imageElement, imageFallback } from "../src/media";

describe("openableHref", () => {
  test("lets http, https and mailto through", () => {
    expect(openableHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(openableHref("http://example.com")).toBe("http://example.com/");
    expect(openableHref("mailto:a@b.com")).toBe("mailto:a@b.com");
    expect(openableHref("<https://example.com/x>")).toBe("https://example.com/x");
  });

  test("never lets any other scheme, or a relative path, through", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<script>1</script>",
      "file:///etc/passwd",
      "vbscript:x",
      "ftp://example.com/x",
      "blob:https://example.com/x",
      "notes/other.md",
      "//example.com/x",
      "",
    ]) {
      expect(openableHref(bad)).toBeNull();
    }
  });

  test("names the host, or the address of a mail link", () => {
    expect(displayTarget("https://example.com:8080/x")).toBe("example.com:8080");
    expect(displayTarget("mailto:a@b.com")).toBe("a@b.com");
  });
});

/** Every anchor `openInNewTab` clicked, instead of navigating. */
let clicked: Array<{ href: string; target: string; rel: string }>;
const realClick = HTMLAnchorElement.prototype.click;

beforeEach(() => {
  clicked = [];
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    clicked.push({ href: this.href, target: this.target, rel: this.rel });
  };
});

const views: EditorView[] = [];
afterEach(() => {
  HTMLAnchorElement.prototype.click = realClick;
  for (const view of views.splice(0)) view.destroy();
  document.body.innerHTML = "";
});

function editor(doc: string): EditorView {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage }), livePreview(), linkOpening],
    }),
    parent: document.body,
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  views.push(view);
  return view;
}

function mouse(target: Element, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

const popover = () => document.querySelector<HTMLElement>(".cm-link-popover");
const button = (name: string) =>
  Array.from(popover()?.querySelectorAll("button") ?? []).find((item) => item.textContent === name) as HTMLElement;

describe("openInNewTab", () => {
  test("opens through an anchor with rel noopener noreferrer in a new tab", () => {
    expect(openInNewTab("https://example.com/x")).toBe(true);
    expect(clicked).toEqual([{ href: "https://example.com/x", target: "_blank", rel: "noopener noreferrer" }]);
  });

  test("opens nothing for an address that may not open", () => {
    expect(openInNewTab("javascript:alert(1)")).toBe(false);
    expect(clicked).toEqual([]);
  });
});

describe("a rendered link", () => {
  const DOC = "see [Example](https://example.com/page?q=1) now\n\nlast line";

  test("shows its text and an arrow, and hides the brackets and address", () => {
    const view = editor(DOC);
    const link = view.dom.querySelector<HTMLElement>(".cm-mdlink");
    expect(link?.textContent).toBe("Example");
    expect(link?.dataset.linkUrl).toBe("https://example.com/page?q=1");
    expect(view.dom.querySelector(".cm-link-arrow")?.getAttribute("aria-label")).toBe("Open link");
    expect(view.dom.textContent).not.toContain("](https");
  });

  test("a plain click on the text asks nothing and leaves the cursor to the editor", () => {
    const view = editor(DOC);
    mouse(view.dom.querySelector(".cm-mdlink") as Element);
    expect(popover()).toBeNull();
    expect(view.state.field(linkRequest)).toBeNull();
  });

  test("Ctrl+click on the text asks, naming the host and showing the full address", () => {
    const view = editor(DOC);
    const event = mouse(view.dom.querySelector(".cm-mdlink") as Element, { ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(popover()?.textContent).toContain("Open example.com in your browser?");
    expect(popover()?.querySelector("code")?.textContent).toBe("https://example.com/page?q=1");
    expect(popover()?.textContent).toContain("Ctrl+click");
    expect(clicked).toEqual([]);
  });

  test("Cmd+click asks too", () => {
    const view = editor(DOC);
    mouse(view.dom.querySelector(".cm-mdlink") as Element, { metaKey: true });
    expect(popover()).not.toBeNull();
  });

  test("a plain click on the arrow asks", () => {
    const view = editor(DOC);
    mouse(view.dom.querySelector(".cm-link-arrow") as Element);
    expect(popover()?.textContent).toContain("example.com");
  });

  test("Open goes to a new tab with noopener noreferrer, and closes the question", () => {
    const view = editor(DOC);
    mouse(view.dom.querySelector(".cm-mdlink") as Element, { ctrlKey: true });
    mouse(button("Open"));
    expect(clicked).toEqual([
      { href: "https://example.com/page?q=1", target: "_blank", rel: "noopener noreferrer" },
    ]);
    expect(view.state.field(linkRequest)).toBeNull();
  });

  test("Cancel closes the question and opens nothing", () => {
    const view = editor(DOC);
    mouse(view.dom.querySelector(".cm-mdlink") as Element, { ctrlKey: true });
    mouse(button("Cancel"));
    expect(view.state.field(linkRequest)).toBeNull();
    expect(clicked).toEqual([]);
  });

  test("Esc closes the question from inside the popover and from the editor", () => {
    const view = editor(DOC);
    mouse(view.dom.querySelector(".cm-mdlink") as Element, { ctrlKey: true });
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    popover()?.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(view.state.field(linkRequest)).toBeNull();

    mouse(view.dom.querySelector(".cm-mdlink") as Element, { ctrlKey: true });
    expect(view.state.field(linkRequest)).not.toBeNull();
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(view.state.field(linkRequest)).toBeNull();
    expect(clicked).toEqual([]);
  });

  test("editing the note closes the question", () => {
    const view = editor(DOC);
    mouse(view.dom.querySelector(".cm-mdlink") as Element, { ctrlKey: true });
    view.dispatch({ changes: { from: 0, insert: "x" } });
    expect(view.state.field(linkRequest)).toBeNull();
  });

  test("a mail link can be opened", () => {
    const view = editor("write [me](mailto:me@example.com)");
    mouse(view.dom.querySelector(".cm-mdlink") as Element, { ctrlKey: true });
    expect(popover()?.textContent).toContain("Open me@example.com in your browser?");
  });

  test("a javascript: link is drawn inert and nothing opens it", () => {
    const view = editor("bad [Click](javascript:alert(1)) link");
    const link = view.dom.querySelector<HTMLElement>(".cm-mdlink");
    expect(link?.classList.contains("cm-mdlink-inert")).toBe(true);
    expect(link?.dataset.linkUrl).toBeUndefined();
    expect(view.dom.querySelector(".cm-link-arrow")).toBeNull();
    mouse(link as Element, { ctrlKey: true });
    expect(popover()).toBeNull();
    expect(askToOpenLink(view, 0, "javascript:alert(1)")).toBe(false);
    expect(askToOpenLink(view, 0, "data:text/html,x")).toBe(false);
    expect(askToOpenLink(view, 0, "file:///x")).toBe(false);
    expect(popover()).toBeNull();
    expect(clicked).toEqual([]);
  });

  test("a link to a vault note is inert too", () => {
    const view = editor("go [there](notes/x.md)");
    expect(view.dom.querySelector(".cm-mdlink-inert")).not.toBeNull();
    expect(view.dom.querySelector(".cm-link-arrow")).toBeNull();
  });
});

describe("an image that fails to load", () => {
  test("becomes a link-styled chip with the alt text and the host", () => {
    const image = imageElement("https://example.com/p.png", "https://example.com/p.png", "A chart", undefined);
    const holder = document.createElement("span");
    holder.append(image);
    image.dispatchEvent(new Event("error"));

    const chip = holder.querySelector<HTMLElement>(".cm-image-chip");
    expect(holder.querySelector("img")).toBeNull();
    expect(chip?.getAttribute("role")).toBe("link");
    expect(chip?.querySelector(".cm-image-chip-label")?.textContent).toBe("A chart");
    expect(chip?.querySelector(".cm-image-chip-host")?.textContent).toBe("example.com");
    expect(chip?.dataset.linkUrl).toBe("https://example.com/p.png");
    expect(chip?.querySelector<HTMLElement>("[data-link-open]")?.dataset.linkOpen).toBe("https://example.com/p.png");
  });

  test("falls back to the file name when there is no alt text", () => {
    const chip = imageFallback("https://example.com/a/b/pic.png", "");
    expect(chip.querySelector(".cm-image-chip-label")?.textContent).toBe("pic.png");
  });

  test("a vault image that is missing is an inert chip that says so", () => {
    const chip = imageFallback("attachments/gone.png", "Gone");
    expect(chip.classList.contains("cm-image-chip-inert")).toBe(true);
    expect(chip.dataset.linkUrl).toBeUndefined();
    expect(chip.querySelector("[data-link-open]")).toBeNull();
    expect(chip.textContent).toContain("not found");
  });

  test("an address that may not open is never offered to open", () => {
    const chip = imageFallback("javascript:alert(1)", "x");
    expect(chip.dataset.linkUrl).toBeUndefined();
    expect(chip.querySelector("[data-link-open]")).toBeNull();
  });

  test("a wrongly marked page link is a chip that opens through the same question", () => {
    const view = editor("![the article](https://example.com/article)");
    const image = view.dom.querySelector("img.cm-image");
    expect(image).not.toBeNull();
    image?.dispatchEvent(new Event("error"));
    const chip = view.dom.querySelector(".cm-image-chip");
    expect(chip?.textContent).toContain("the article");
    mouse(chip as Element, { ctrlKey: true });
    expect(popover()?.textContent).toContain("Open example.com in your browser?");
  });
});
