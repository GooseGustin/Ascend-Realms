import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Realm } from "@ascend/shared";
import { ApiError } from "../src/api";
import { AnkiExport, type AnkiExportClient } from "../src/settings/AnkiExport";
import { RealmSettings } from "../src/settings/RealmSettings";

afterEach(cleanup);

const REALMS: Realm[] = [
  { path: "Core", name: "Core", config: {} },
  { path: "Coding", name: "Coding", config: {} },
  { path: "Studying", name: "Studying", config: {} },
];
const FILES = ["Core/Inbox.md", "Studying/Biology/Cells.md", "Studying/Languages/French.md", "Coding/Notes.md"];

function client(overrides: Partial<AnkiExportClient> = {}): AnkiExportClient {
  return {
    exportAnki: mock(async () => ({ blob: new Blob(["x"]), filename: "ascend-Studying.apkg", cards: 3 })),
    realmFolders: mock(async () => ({ folders: ["Studying/Biology/", "Studying/Languages/"] })),
    ...overrides,
  };
}

function view(extra: { client?: AnkiExportClient; save?: (blob: Blob, filename: string) => void } = {}) {
  const used = extra.client ?? client();
  render(<AnkiExport realms={REALMS} files={FILES} selectedRealm="Studying" client={used} save={extra.save ?? mock(() => undefined)} />);
  return used;
}

describe("AnkiExport", () => {
  test("defaults to the Realm in front, never offers Core, and exports the whole Realm", async () => {
    const save = mock(() => undefined);
    const used = view({ save });
    const realm = screen.getByLabelText("Realm") as HTMLSelectElement;
    expect(realm.value).toBe("Studying");
    expect([...realm.options].map((option) => option.value)).toEqual(["Coding", "Studying"]);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(used.exportAnki).toHaveBeenCalledWith("realm", "Studying", "apkg");
    expect(screen.getByRole("status").textContent).toBe("Exported 3 Cards to ascend-Studying.apkg.");
  });

  test("a note needs choosing, lists only that Realm's notes, and passes the format", async () => {
    const used = view();
    fireEvent.change(screen.getByLabelText("Export"), { target: { value: "note" } });
    const download = screen.getByRole("button", { name: "Download" }) as HTMLButtonElement;
    expect(download.disabled).toBe(true);
    const note = screen.getByLabelText("Note") as HTMLSelectElement;
    expect([...note.options].map((option) => option.value)).toEqual(["", "Studying/Biology/Cells.md", "Studying/Languages/French.md"]);
    fireEvent.change(note, { target: { value: "Studying/Biology/Cells.md" } });
    fireEvent.change(screen.getByLabelText("Format"), { target: { value: "csv" } });
    expect(download.disabled).toBe(false);
    fireEvent.click(download);
    await waitFor(() => expect(used.exportAnki).toHaveBeenCalledWith("note", "Studying/Biology/Cells.md", "csv"));
  });

  test("a folder is picked from the Realm's folders", async () => {
    const used = view();
    fireEvent.change(screen.getByLabelText("Export"), { target: { value: "folder" } });
    await waitFor(() => expect(used.realmFolders).toHaveBeenCalledWith("Studying"));
    await waitFor(() => expect((screen.getByLabelText("Folder") as HTMLSelectElement).options.length).toBe(3));
    fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "Studying/Languages/" } });
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(used.exportAnki).toHaveBeenCalledWith("folder", "Studying/Languages/", "apkg"));
  });

  test("an empty scope shows the Service's message inline and downloads nothing", async () => {
    const save = mock(() => undefined);
    view({
      save,
      client: client({ exportAnki: mock(async () => Promise.reject(new ApiError(404, "No Cards in that scope."))) }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No Cards in that scope.");
    expect(save).not.toHaveBeenCalled();
  });

  test("is a tab of Settings", () => {
    render(
      <RealmSettings
        realms={REALMS}
        files={FILES}
        selectedRealm="Studying"
        onRename={mock(async () => undefined)}
        onDelete={mock(async () => undefined)}
        onSaveLayout={mock(async () => undefined)}
        onShowFocus={mock(() => undefined)}
        onClose={mock(() => undefined)}
        trash={{
          list: mock(async () => []),
          restore: mock(async () => ({ ok: true, message: "" })),
          empty: mock(async () => ({ purged: 0, failed: 0 })),
        }}
        onRestored={mock(async () => undefined)}
        ankiExport={client()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
  });
});
