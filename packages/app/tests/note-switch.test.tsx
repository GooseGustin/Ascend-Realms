import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { EditorView } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { toggleTaskLine, type TaskToggle } from "../src/decorations";
import type { Note } from "@ascend/shared";
import { NotesWidget } from "../src/widgets";

afterEach(cleanup);

const NOTES: Record<string, string> = {
  "Core/A.md": "# Alpha\n\nThe first note.\n",
  "Core/B.md": "# Beta\n\nThe second note, which must stay itself.\n",
};

function note(path: string): Note {
  return {
    path,
    id: undefined,
    title: path,
    content: NOTES[path] ?? "",
    realm: "Core",
    updated_at: "2026-11-29T00:00:00Z",
  };
}

/**
 * Stands in for `App`: one draft, swapped wholesale when another note opens,
 * and every `onChange` recorded against the note open at the time — which is
 * what the autosave would write it to.
 */
function Harness({
  saves,
  expose,
}: {
  saves: Array<{ path: string; content: string }>;
  expose: (api: { open: (path: string) => void; reload: (content: string) => void }) => void;
}) {
  const [path, setPath] = useState("Core/A.md");
  const [draft, setDraft] = useState(NOTES["Core/A.md"] ?? "");
  expose({
    open: (next) => {
      setPath(next);
      setDraft(NOTES[next] ?? "");
    },
    reload: (content) => setDraft(content),
  });
  return (
    <NotesWidget
      selectedPath={path}
      note={note(path)}
      draft={draft}
      saveState="saved"
      view="raw"
      pinned={false}
      onChange={(content) => {
        saves.push({ path, content });
        setDraft(content);
      }}
      onAction={() => undefined}
      onFollow={() => undefined}
      highlightLine={undefined}
      onView={() => undefined}
      onPin={() => undefined}
      emptyAction={() => undefined}
    />
  );
}

function editorIn(container: HTMLElement): EditorView {
  const dom = container.querySelector<HTMLElement>(".cm-editor");
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error("no editor mounted");
  return view;
}

function mount() {
  const saves: Array<{ path: string; content: string }> = [];
  let api: { open: (path: string) => void; reload: (content: string) => void } | undefined;
  const { container } = render(<Harness saves={saves} expose={(next) => (api = next)} />);
  if (!api) throw new Error("harness did not expose its controls");
  const controls = api;
  return { container, saves, controls: () => api ?? controls };
}

describe("switching notes", () => {
  test("undo after opening another note does not bring back the previous note", () => {
    const { container, saves, controls } = mount();
    // A user edit in A, so A's editor has history of its own to undo.
    act(() => {
      const view = editorIn(container);
      view.dispatch({ changes: { from: view.state.doc.length, insert: "typed in A\n" } });
    });
    saves.length = 0;

    act(() => controls().open("Core/B.md"));
    act(() => {
      undo(editorIn(container));
    });

    expect(editorIn(container).state.doc.toString()).toBe(NOTES["Core/B.md"] ?? "");
    // Nothing at all is written to B: neither A's text nor anything else.
    expect(saves.filter((save) => save.path === "Core/B.md")).toEqual([]);
  });

  test("a reload of the open note is not undoable and keeps the cursor", () => {
    const { container, saves, controls } = mount();
    const original = NOTES["Core/A.md"] ?? "";
    const cursor = original.indexOf("first");
    act(() => editorIn(container).dispatch({ selection: { anchor: cursor } }));

    // The Service rewrote the heading — a cascade, a rescan — and the draft follows.
    const reloaded = original.replace("# Alpha", "# Alpha, revised");
    act(() => controls().reload(reloaded));

    const view = editorIn(container);
    expect(view.state.doc.toString()).toBe(reloaded);
    expect(view.state.selection.main.head).toBe(cursor + ", revised".length);

    act(() => {
      undo(editorIn(container));
    });
    expect(editorIn(container).state.doc.toString()).toBe(reloaded);
    expect(saves).toEqual([]);
  });
});

describe("ticking a box in the editor", () => {
  test("is not undoable, so Ctrl+Z cannot write the old box back past the cascade", () => {
    const before = "# Tasks\n\n- [ ] first task\n";
    const after = "# Tasks\n\n- [x] first task\n";
    const view = new EditorView({ state: EditorState.create({ doc: before, extensions: [history()] }) });
    const toggles: TaskToggle[] = [];
    toggleTaskLine(view, 3, (change) => toggles.push(change));
    expect(view.state.doc.toString()).toBe(after);
    expect(toggles).toEqual([{ content: after, line: 3, done: true }]);

    undo(view);
    expect(view.state.doc.toString()).toBe(after);
    view.destroy();
  });
});
