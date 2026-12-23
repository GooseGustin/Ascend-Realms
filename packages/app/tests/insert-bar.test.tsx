import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { InsertBar } from "../src/InsertBar";
import { linkUnderCursor } from "../src/linkImages";

afterEach(cleanup);

function makeView(doc: string, at: number): { current: EditorView } {
  const view = new EditorView({
    state: EditorState.create({ doc, selection: { anchor: at }, extensions: [markdown({ base: markdownLanguage })] }),
    parent: document.body,
  });
  return { current: view };
}

describe("InsertBar", () => {
  test("has no mark-images button, and the toggle comes after the table and image buttons", () => {
    render(<InsertBar viewRef={{ current: null }} inTable={false} canUpload={false} onLink={false} locked={false} />);
    expect(screen.queryByLabelText("Mark links as images")).toBeNull();
    const labels = screen.getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    expect(labels).toEqual(["Insert table", "Insert image", "Toggle image on link under cursor"]);
  });

  test("Read from here is offered when a reader is wired, even on a locked note", () => {
    let reads = 0;
    render(<InsertBar viewRef={{ current: null }} inTable={false} canUpload={false} onLink={false} locked canRead onRead={() => void (reads += 1)} />);
    const button = screen.getByLabelText("Read from here") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(reads).toBe(1);
  });

  test("the toggle is disabled off a link, with its tooltip saying why", () => {
    render(<InsertBar viewRef={{ current: null }} inTable={false} canUpload={false} onLink={false} locked={false} />);
    const button = screen.getByLabelText("Toggle image on link under cursor") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.title).toBe("Put the cursor on a link");
  });

  test("on a link the toggle is enabled and flips the ! in the document", () => {
    const ref = makeView("see [a](https://x.test/a) now", 7);
    render(<InsertBar viewRef={ref} inTable={false} canUpload={false} onLink locked={false} />);
    const button = screen.getByLabelText("Toggle image on link under cursor") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.title).toBe("Toggle image on link under cursor (Ctrl+Alt+Shift+I)");
    fireEvent.click(button);
    expect(ref.current.state.doc.toString()).toBe("see ![a](https://x.test/a) now");
    ref.current.destroy();
  });
});

describe("linkUnderCursor", () => {
  test("finds the link at the cursor and nothing elsewhere", () => {
    const state = (at: number) =>
      EditorState.create({ doc: "x [a](b.png) y", selection: { anchor: at }, extensions: [markdown({ base: markdownLanguage })] });
    expect(linkUnderCursor(state(5))?.destination).toBe("b.png");
    expect(linkUnderCursor(state(0))).toBeNull();
  });
});
