/**
 * Settings → Realms as collapsible Realm rows holding each Realm's Layout
 * (ADR-0035, #78): the accordion, the catalogue, every Layout edit saving
 * at once, and a refused save landing in the dialog's error line.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import type { Realm } from "@ascend/shared";
import { RealmSettings } from "../src/settings/RealmSettings";
import { readLayout, type LayoutEntry } from "../src/layout";
import { addWidget, uniqueKey, WIDGET_CATALOGUE, type CatalogueWidget } from "../src/settings/widgetCatalogue";

afterEach(cleanup);

/** A widget with options, standing in for Flashcards until #76 registers it. */
const FLASHCARDS: CatalogueWidget = {
  id: "flashcards",
  name: "Flashcards",
  tier: "specialised",
  single: false,
  options: ["title", "source"],
};
const CATALOGUE = [...WIDGET_CATALOGUE, FLASHCARDS];

const STUDYING: Realm = {
  path: "Studying",
  name: "Studying",
  config: {
    view: { background: "#000000", accent: "#ffffff" },
    widgets: [
      { id: "notes", span: "full" },
      { id: "task-pool", span: "half", open: false },
      { id: "flashcards", span: "half" },
    ],
  },
};
const REALMS: Realm[] = [{ path: "Core", name: "Core", config: {} }, STUDYING];
const FILES = ["Core/Inbox.md", "Studying/.realm.md", "Studying/a.md", "Studying/Anatomy/Arm.md"];

type SaveLayout = (realm: string, widgets: LayoutEntry[]) => Promise<void>;

type Props = Parameters<typeof RealmSettings>[0];

/**
 * Holds the Realm list the way App does: a save that resolves puts the
 * written widgets into the Realm, so the editor shows what the Service wrote.
 */
function Harness(props: Props) {
  const [realms, setRealms] = useState(props.realms);
  const onSaveLayout = async (realm: string, widgets: LayoutEntry[]) => {
    await props.onSaveLayout(realm, widgets);
    setRealms((current) =>
      current.map((item) => (item.path === realm ? { ...item, config: { ...item.config, widgets } } : item)),
    );
  };
  // Rename and Delete reload the Realm list in App; here they edit it directly.
  const onRename = async (realm: string, name: string) => {
    const to = await props.onRename(realm, name);
    setRealms((current) => current.map((item) => (item.path === realm ? { ...item, path: name, name } : item)));
    return to;
  };
  const onDelete = async (realm: string) => {
    await props.onDelete(realm);
    setRealms((current) => current.filter((item) => item.path !== realm));
  };
  return (
    <RealmSettings {...props} realms={realms} onSaveLayout={onSaveLayout} onRename={onRename} onDelete={onDelete} />
  );
}

function renderSettings(overrides: Partial<Props> = {}) {
  const props = {
    realms: REALMS,
    files: FILES,
    selectedRealm: "Studying",
    onRename: mock(async (_realm: string, _name: string) => undefined),
    onDelete: mock(async (_realm: string) => undefined),
    onSaveLayout: mock<SaveLayout>(async () => undefined),
    loadFolders: mock(async (_realm: string) => ["Studying/Anatomy/", "Studying/Empty/"]),
    catalogue: CATALOGUE,
    onShowFocus: mock(() => undefined),
    onClose: mock(() => undefined),
    trash: { list: async () => [], restore: async () => ({ ok: true, message: "" }), empty: async () => ({ purged: 0, failed: 0 }) },
    onRestored: mock(async () => undefined),
    ...overrides,
  };
  render(<Harness {...props} />);
  return props;
}

/** The widgets the last save sent. */
function lastSaved(save: ReturnType<typeof mock<SaveLayout>>): LayoutEntry[] {
  const call = save.mock.calls.at(-1);
  if (!call) throw new Error("nothing was saved");
  return call[1];
}

function header(name: string): HTMLElement {
  return screen.getByRole("button", { name: new RegExp(`^${name} \\(`) });
}

function layoutOf(name: string): HTMLElement {
  return screen.getByRole("region", { name: `Layout of ${name}` });
}

describe("the accordion", () => {
  test("opening Settings expands the Realm in front, and only that one", () => {
    renderSettings();
    expect(header("Studying").getAttribute("aria-expanded")).toBe("true");
    expect(header("Core").getAttribute("aria-expanded")).toBe("false");
    expect(layoutOf("Studying")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Layout of Core" })).toBeNull();
  });

  test("expanding another Realm collapses the first; expanding it again collapses it", () => {
    renderSettings();
    fireEvent.click(header("Core"));
    expect(header("Core").getAttribute("aria-expanded")).toBe("true");
    expect(header("Studying").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "Layout of Studying" })).toBeNull();
    fireEvent.click(header("Core"));
    expect(header("Core").getAttribute("aria-expanded")).toBe("false");
  });

  test("Rename and Delete keep their inline forms and do not toggle the row", async () => {
    const props = renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Rename Studying" }));
    expect(layoutOf("Studying")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("New name for Studying"), { target: { value: "Reading" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(props.onRename).toHaveBeenCalledWith("Studying", "Reading"));
  });

  test("Delete keeps its inline confirmation with a row expanded", async () => {
    const props = renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Delete Studying" }));
    expect(layoutOf("Studying")).toBeTruthy();
    expect(screen.getByText(/its 3 notes to the/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete Realm" }));
    await waitFor(() => expect(props.onDelete).toHaveBeenCalledWith("Studying"));
    // The deleted Realm's row is gone, and no Layout is left open for it.
    await waitFor(() => expect(screen.queryByRole("region", { name: /^Layout of/ })).toBeNull());
  });

  test("the expanded row follows its Realm across a rename", async () => {
    renderSettings({ onRename: mock(async (_realm: string, name: string) => name) });
    fireEvent.click(screen.getByRole("button", { name: "Rename Studying" }));
    fireEvent.change(screen.getByLabelText("New name for Studying"), { target: { value: "Reading" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(header("Reading").getAttribute("aria-expanded")).toBe("true"));
    expect(layoutOf("Reading")).toBeTruthy();
  });
});

describe("Layout edits save at once", () => {
  test("span, default open, remove and keyboard reorder each write the whole list", async () => {
    const props = renderSettings();
    const layout = layoutOf("Studying");

    fireEvent.change(within(layout).getByLabelText("Span of Notes"), { target: { value: "third" } });
    await waitFor(() => expect(lastSaved(props.onSaveLayout)[0]).toMatchObject({ id: "notes", span: "third" }));

    fireEvent.click(within(layout).getByLabelText("Task Pool open by default"));
    await waitFor(() => expect(lastSaved(props.onSaveLayout)[1]).toMatchObject({ id: "task-pool", open: true }));

    fireEvent.keyDown(within(layout).getByRole("button", { name: /^Move Notes/ }), { key: "ArrowDown" });
    await waitFor(() =>
      expect(lastSaved(props.onSaveLayout).map((entry) => entry.id)).toEqual(["task-pool", "notes", "flashcards"]),
    );

    fireEvent.click(within(layout).getByRole("button", { name: "Remove Notes" }));
    await waitFor(() =>
      expect(lastSaved(props.onSaveLayout).map((entry) => entry.id)).toEqual(["task-pool", "flashcards"]),
    );
    expect(props.onSaveLayout.mock.calls.every(([realm]) => realm === "Studying")).toBe(true);
  });

  test("the grid preview shows each widget at its span", () => {
    renderSettings();
    const preview = within(layoutOf("Studying")).getByRole("img", { name: /Grid preview/ });
    const cells = preview.querySelectorAll("[data-span]");
    expect([...cells].map((cell) => cell.getAttribute("data-span"))).toEqual(["full", "half", "half"]);
  });
});

describe("the catalogue", () => {
  test("groups widgets by tier and greys out a single-instance widget already in the Layout", async () => {
    const props = renderSettings();
    const layout = layoutOf("Studying");
    fireEvent.click(within(layout).getByRole("button", { name: "Add widget" }));
    const universal = within(layout).getByRole("group", { name: "Universal" });
    expect(within(layout).getByRole("group", { name: "Specialised" })).toBeTruthy();
    expect(within(layout).getByRole("group", { name: "Generic" })).toBeTruthy();

    const notes = within(universal).getByRole("button", { name: /^Notes/ }) as HTMLButtonElement;
    expect(notes.disabled).toBe(true);
    fireEvent.click(notes);
    expect(props.onSaveLayout).not.toHaveBeenCalled();

    fireEvent.click(within(universal).getByRole("button", { name: /^Projects/ }));
    await waitFor(() => expect(lastSaved(props.onSaveLayout).at(-1)).toEqual({ id: "projects", span: "full" }));
  });

  test("a second Flashcards gets its own key, and its source picker offers only this Realm", async () => {
    const props = renderSettings();
    const layout = layoutOf("Studying");
    fireEvent.click(within(layout).getByRole("button", { name: "Add widget" }));
    fireEvent.click(within(layout).getByRole("button", { name: /^Flashcards/ }));
    await waitFor(() =>
      expect(lastSaved(props.onSaveLayout).at(-1)).toEqual({ id: "flashcards", key: "flashcards-2", span: "full" }),
    );

    // A new instance with options opens them, so its source can be chosen.
    const options = await within(layout).findByRole("group", { name: "Options for Flashcards (flashcards-2)" });
    const source = within(options).getByLabelText("Source") as HTMLSelectElement;
    await waitFor(() => expect([...source.options].map((option) => option.value)).toContain("Studying/Empty/"));
    const offered = [...source.options].map((option) => option.value);
    expect(offered[0]).toBe("");
    expect(source.options[0]?.textContent).toBe("Whole Realm");
    expect(offered).toContain("Studying/Anatomy/");
    expect(offered).toContain("Studying/Anatomy/Arm.md");
    expect(offered.some((value) => value.startsWith("Core/"))).toBe(false);
    expect(offered).not.toContain("Studying/.realm.md");

    fireEvent.change(source, { target: { value: "Studying/Anatomy/" } });
    await waitFor(() =>
      expect(lastSaved(props.onSaveLayout).at(-1)).toEqual({
        id: "flashcards",
        key: "flashcards-2",
        span: "full",
        source: "Studying/Anatomy/",
      }),
    );
  });

  test("uniqueKey and addWidget never reuse a key", () => {
    const entries: LayoutEntry[] = [{ id: "flashcards" }, { id: "flashcards", key: "flashcards-2" }];
    expect(uniqueKey("flashcards", entries)).toBe("flashcards-3");
    expect(uniqueKey("notes", entries)).toBe("notes");
    expect(addWidget([{ id: "notes" }], WIDGET_CATALOGUE[0] as CatalogueWidget)).toBeUndefined();
  });

  test("readLayout keeps unknown options, starts from the default, and names what it skips", () => {
    expect(readLayout({ path: "X", name: "X", config: {} })).toEqual({
      entries: [{ id: "notes" }, { id: "task-pool" }],
      problems: [],
    });
    const read = readLayout({ path: "X", name: "X", config: { widgets: [{ id: "chart", colour: "red" }, { id: "chart" }] } });
    expect(read.entries).toEqual([{ id: "chart", colour: "red" }]);
    expect(read.problems).toEqual(['Widget 2 (chart) shares the key "chart" with an earlier widget']);
  });
});

describe("a failed save", () => {
  test("shows the Service's reason in the dialog's error line and puts the Layout back", async () => {
    renderSettings({
      onSaveLayout: mock<SaveLayout>(async () => {
        throw new Error('Widget 1 (notes): "wide" is not a span');
      }),
    });
    const layout = layoutOf("Studying");
    fireEvent.click(within(layout).getByRole("button", { name: "Remove Notes" }));
    // Inside the expanded Layout, beside the rows, not out of view at the top.
    expect((await within(layout).findByRole("alert")).textContent).toContain("is not a span");
    await waitFor(() => expect(within(layout).getByRole("button", { name: "Remove Notes" })).toBeTruthy());
  });

  test("drops the edits queued behind it, so the refused change never reaches the disk", async () => {
    let refuse: (error: Error) => void = () => undefined;
    const onSaveLayout = mock<SaveLayout>(async () => undefined);
    onSaveLayout.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          refuse = reject;
        }),
    );
    renderSettings({ onSaveLayout });
    const layout = layoutOf("Studying");
    fireEvent.click(within(layout).getByRole("button", { name: "Remove Notes" }));
    fireEvent.change(within(layout).getByLabelText("Span of Task Pool"), { target: { value: "third" } });
    // The queue starts the first save on a later tick; refuse it once it is in flight.
    await waitFor(() => expect(onSaveLayout).toHaveBeenCalledTimes(1));
    refuse(new Error("permission denied"));
    expect((await within(layout).findByRole("alert")).textContent).toContain("permission denied");
    await waitFor(() => expect(within(layout).getByRole("button", { name: "Remove Notes" })).toBeTruthy());
    // Every save after the refused one still holds Notes.
    for (const [, widgets] of onSaveLayout.mock.calls.slice(1)) {
      expect(widgets.some((entry) => entry.id === "notes")).toBe(true);
    }
  });
});

describe("a Layout the editor cannot write back", () => {
  test("names each hand-written entry it would lose and offers no edits", () => {
    const props = renderSettings({
      realms: [{ ...STUDYING, config: { widgets: [{ id: "notes" }, "junk", { id: "notes", span: "half" }] } }],
    });
    const layout = layoutOf("Studying");
    expect(within(layout).getByText(/Widget 2 is not a map of options/)).toBeTruthy();
    expect(within(layout).getByText(/Widget 3 \(notes\) shares the key "notes"/)).toBeTruthy();
    expect(within(layout).queryByRole("button", { name: "Remove Notes" })).toBeNull();
    expect(within(layout).queryByRole("button", { name: "Add widget" })).toBeNull();
    expect(props.onSaveLayout).not.toHaveBeenCalled();
  });
});

describe("the source picker before its folders arrive", () => {
  const withSource = (source: string): Realm[] => [
    { ...STUDYING, config: { widgets: [{ id: "flashcards", source }] } },
  ];

  async function sourceSelect(): Promise<HTMLSelectElement> {
    const layout = layoutOf("Studying");
    fireEvent.click(within(layout).getByRole("button", { name: "Options for Flashcards" }));
    const options = await within(layout).findByRole("group", { name: "Options for Flashcards" });
    return within(options).getByLabelText("Source") as HTMLSelectElement;
  }

  test("calls an empty-folder source nothing while loading, nor when loading fails", async () => {
    renderSettings({ realms: withSource("Studying/Empty/"), loadFolders: mock(() => new Promise<string[]>(() => undefined)) });
    let select = await sourceSelect();
    expect(select.value).toBe("Studying/Empty/");
    expect(select.textContent).not.toContain("missing");
    cleanup();

    renderSettings({ realms: withSource("Studying/Empty/"), loadFolders: mock(async () => Promise.reject(new Error("offline"))) });
    select = await sourceSelect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(select.value).toBe("Studying/Empty/");
    expect(select.textContent).not.toContain("missing");
  });

  test("marks a source missing once the folders are known and it is not among them", async () => {
    renderSettings({ realms: withSource("Studying/Gone/") });
    const select = await sourceSelect();
    await waitFor(() => expect(select.textContent).toContain("Studying/Gone/ (missing)"));
  });
});

describe("focus", () => {
  test("after a remove it moves to the handle now in that place, and after an add to the new row", async () => {
    renderSettings();
    const layout = layoutOf("Studying");
    fireEvent.click(within(layout).getByRole("button", { name: "Remove Notes" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(within(layout).getByRole("button", { name: /^Move Task Pool/ })),
    );

    fireEvent.click(within(layout).getByRole("button", { name: "Add widget" }));
    fireEvent.click(within(layout).getByRole("button", { name: /^Projects/ }));
    await waitFor(() =>
      expect(document.activeElement).toBe(within(layout).getByRole("button", { name: /^Move Projects/ })),
    );
  });
});
