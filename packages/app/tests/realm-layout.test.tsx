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
import {
  addWidget,
  layoutEntries,
  uniqueKey,
  WIDGET_CATALOGUE,
  type CatalogueWidget,
  type LayoutEntry,
} from "../src/settings/widgetCatalogue";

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
  return <RealmSettings {...props} realms={realms} onSaveLayout={onSaveLayout} />;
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

    fireEvent.click(screen.getByRole("button", { name: "Delete Studying" }));
    expect(screen.getByText(/its 3 notes to the/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete Realm" }));
    await waitFor(() => expect(props.onDelete).toHaveBeenCalledWith("Studying"));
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

  test("layoutEntries keeps unknown options and starts a Realm with no widgets block from the default", () => {
    expect(layoutEntries({ path: "X", name: "X", config: {} }).map((entry) => entry.id)).toEqual(["notes", "task-pool"]);
    expect(
      layoutEntries({ path: "X", name: "X", config: { widgets: [{ id: "chart", colour: "red" }, { id: "chart" }] } }),
    ).toEqual([{ id: "chart", colour: "red" }]);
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
    expect((await screen.findByRole("alert")).textContent).toContain("is not a span");
    await waitFor(() => expect(within(layout).getByRole("button", { name: "Remove Notes" })).toBeTruthy());
  });
});
