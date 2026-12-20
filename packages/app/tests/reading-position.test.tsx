import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { NoteEditor } from "../src/NoteEditor";
import {
  MAX_POSITIONS,
  capturePosition,
  clampPosition,
  prunePositions,
  startRestore,
  withPosition,
  type FrameClock,
  type PositionView,
} from "../src/notes/readingPosition";

afterEach(cleanup);

/** A view with no layout: a scroller, a document length and a selection. */
function fakeView(length: number, scrollTop = 0, anchor = 0, head = 0) {
  const dispatched: Array<{ anchor: number; head: number }> = [];
  const view: PositionView = {
    scrollDOM: { scrollTop },
    state: { doc: { length }, selection: { main: { anchor, head } } },
    dispatch: (spec) => {
      dispatched.push(spec.selection);
      view.state.selection.main = { ...spec.selection };
    },
  };
  return { view, dispatched };
}

/** A frame clock a test steps by hand. */
function manualClock() {
  const queue = new Map<number, () => void>();
  let id = 0;
  const clock: FrameClock = {
    request: (callback) => {
      id += 1;
      queue.set(id, callback);
      return id;
    },
    cancel: (handle) => void queue.delete(handle),
  };
  return {
    clock,
    pending: () => queue.size,
    step() {
      const [first] = [...queue.entries()];
      if (!first) return;
      queue.delete(first[0]);
      first[1]();
    },
  };
}

describe("capturePosition and clampPosition", () => {
  test("captures the scroll offset and the selection", () => {
    const { view } = fakeView(500, 320, 10, 42);
    expect(capturePosition(view)).toEqual({ scrollTop: 320, anchor: 10, head: 42 });
  });

  test("clamps a selection past the end of a note that got shorter", () => {
    expect(clampPosition({ scrollTop: 90, anchor: 400, head: 999 }, 120)).toEqual({
      scrollTop: 90,
      anchor: 120,
      head: 120,
    });
    expect(clampPosition({ scrollTop: -5, anchor: -3, head: 2.7 }, 120)).toEqual({ scrollTop: 0, anchor: 0, head: 2 });
  });
});

describe("startRestore", () => {
  test("applies the position at once, then again on the next two frames, as heights settle", () => {
    const { view, dispatched } = fakeView(500);
    const frames = manualClock();
    const restore = startRestore(view, { scrollTop: 800, anchor: 30, head: 35 }, frames.clock, () => false);

    expect(view.scrollDOM.scrollTop).toBe(800);
    expect(dispatched).toEqual([{ anchor: 30, head: 35 }]);
    expect(restore.done).toBe(false);

    // A late measure shortened the scroller; the next frame puts it back.
    view.scrollDOM.scrollTop = 120;
    frames.step();
    expect(view.scrollDOM.scrollTop).toBe(800);
    view.scrollDOM.scrollTop = 300;
    frames.step();
    expect(view.scrollDOM.scrollTop).toBe(800);
    expect(restore.done).toBe(true);
    expect(frames.pending()).toBe(0);
    // The selection was already right, so it was not dispatched again.
    expect(dispatched).toHaveLength(1);
  });

  test("clamps the anchor when the file changed on disk and is now shorter", () => {
    const { view, dispatched } = fakeView(50);
    startRestore(view, { scrollTop: 10, anchor: 400, head: 400 }, manualClock().clock, () => false);
    expect(dispatched).toEqual([{ anchor: 50, head: 50 }]);
  });

  test("does not fight a reader who has already moved", () => {
    const { view } = fakeView(500);
    const frames = manualClock();
    let moved = false;
    const restore = startRestore(view, { scrollTop: 800, anchor: 1, head: 1 }, frames.clock, () => moved);
    moved = true;
    view.scrollDOM.scrollTop = 25; // the reader's own scroll
    frames.step();
    expect(view.scrollDOM.scrollTop).toBe(25);
    expect(restore.done).toBe(true);
    expect(frames.pending()).toBe(0);
  });

  test("cancel stops the pending passes", () => {
    const { view } = fakeView(500);
    const frames = manualClock();
    const restore = startRestore(view, { scrollTop: 800, anchor: 0, head: 0 }, frames.clock, () => false);
    restore.cancel();
    view.scrollDOM.scrollTop = 0;
    expect(frames.pending()).toBe(0);
    expect(restore.done).toBe(true);
    expect(view.scrollDOM.scrollTop).toBe(0);
  });
});

describe("the positions map", () => {
  const at = (scrollTop: number) => ({ scrollTop, anchor: 0, head: 0 });

  test("withPosition makes the note the newest entry and keeps the others", () => {
    const next = withPosition({ "R/a.md": at(1), "R/b.md": at(2) }, "R/a.md", at(9));
    expect(Object.keys(next)).toEqual(["R/b.md", "R/a.md"]);
    expect(next["R/a.md"]).toEqual(at(9));
  });

  test("withPosition keeps only the newest MAX_POSITIONS", () => {
    let positions: Record<string, ReturnType<typeof at>> = {};
    for (let i = 0; i < MAX_POSITIONS + 3; i += 1) positions = withPosition(positions, `R/${i}.md`, at(i));
    expect(Object.keys(positions)).toHaveLength(MAX_POSITIONS);
    expect(positions["R/0.md"]).toBeUndefined();
    expect(positions[`R/${MAX_POSITIONS + 2}.md`]).toBeDefined();
  });

  test("prunePositions drops notes that are gone, and keeps the object when nothing is", () => {
    const positions = { "R/a.md": at(1), "R/gone.md": at(2) };
    expect(prunePositions(positions, ["R/a.md"])).toEqual({ "R/a.md": at(1) });
    const same = { "R/a.md": at(1) };
    expect(prunePositions(same, ["R/a.md", "R/b.md"])).toBe(same);
  });
});

describe("NoteEditor reading position", () => {
  const BODY = "one\ntwo\nthree\nfour\n";

  function viewOf(container: HTMLElement): EditorView {
    const dom = container.querySelector<HTMLElement>(".cm-editor");
    const view = dom ? EditorView.findFromDOM(dom) : null;
    if (!view) throw new Error("no editor");
    return view;
  }

  test("restores the saved selection when the editor is built, clamped to the document", () => {
    const { container } = render(
      <NoteEditor content={BODY} onChange={() => undefined} restore={{ scrollTop: 0, anchor: 4, head: 999 }} />,
    );
    const { anchor, head } = viewOf(container).state.selection.main;
    expect(anchor).toBe(4);
    expect(head).toBe(BODY.length);
  });

  test("reports where the reader was when the editor is torn down", () => {
    const onPosition = mock((_position: unknown, _why: string) => undefined);
    const { container, unmount } = render(
      <NoteEditor content={BODY} onChange={() => undefined} restore={{ scrollTop: 0, anchor: 8, head: 8 }} onPosition={onPosition} />,
    );
    viewOf(container).dispatch({ selection: { anchor: 14 } });
    unmount();
    expect(onPosition).toHaveBeenCalled();
    const [position, why] = onPosition.mock.calls.at(-1) ?? [];
    expect(why).toBe("leave");
    expect(position).toMatchObject({ anchor: expect.any(Number) });
  });

  test("a note with nothing saved and no movement reports nothing", () => {
    const onPosition = mock((_position: unknown, _why: string) => undefined);
    const { unmount } = render(<NoteEditor content={BODY} onChange={() => undefined} onPosition={onPosition} />);
    unmount();
    expect(onPosition).not.toHaveBeenCalled();
  });

  test("an explicit open-at-line wins: the remembered selection is not applied", () => {
    const { container } = render(
      <NoteEditor
        content={BODY}
        onChange={() => undefined}
        highlightLine={3}
        restore={{ scrollTop: 0, anchor: 8, head: 8 }}
      />,
    );
    expect(viewOf(container).state.selection.main.anchor).toBe(0);
  });

  test("a hidden page reports the position at once", () => {
    const onPosition = mock((_position: unknown, _why: string) => undefined);
    render(
      <NoteEditor content={BODY} onChange={() => undefined} restore={{ scrollTop: 0, anchor: 4, head: 4 }} onPosition={onPosition} />,
    );
    window.dispatchEvent(new Event("pagehide"));
    expect(onPosition.mock.calls.at(-1)?.[1]).toBe("hide");
  });
});
