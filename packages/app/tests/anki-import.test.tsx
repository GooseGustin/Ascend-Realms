import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AnkiImportReport, Realm } from "@ascend/shared";
import { ApiError } from "../src/api";
import { AnkiImport } from "../src/settings/AnkiImport";
import { RealmSettings } from "../src/settings/RealmSettings";

afterEach(cleanup);

const REALMS: Realm[] = [
  { path: "Core", name: "Core", config: {} },
  { path: "Coding", name: "Coding", config: {} },
  { path: "Studying", name: "Studying", config: {} },
];

const REPORT: AnkiImportReport = {
  format: "apkg",
  realm: "Studying",
  decks: [{ path: "Studying/Decks/Medicine/Anatomy.md", notes: 3 }],
  notes: 3,
  cards: 4,
  existing: 1,
  otherNoteTypes: [{ name: "Basic (optional reversed card)", count: 1 }],
  skippedNotes: [{ name: "Cloze: cloze without a deletion", count: 2 }],
  media: 2,
  mediaReused: 1,
  mediaSkipped: 0,
  reviews: 12,
  reviewsExisting: 0,
  reviewsSkipped: [{ name: "manual or rescheduled", count: 5 }],
};

const deck = () => new File([new Uint8Array([80, 75, 3, 4])], "Medicine.apkg");

function chooseFile(file: File) {
  fireEvent.change(screen.getByLabelText("Anki file"), { target: { files: [file] } });
}

describe("AnkiImport", () => {
  test("defaults to the Realm in front, never offers Core, and waits for a file", () => {
    render(<AnkiImport realms={REALMS} selectedRealm="Studying" client={{ importAnki: mock(async () => REPORT) }} />);
    const select = screen.getByLabelText("Realm") as HTMLSelectElement;
    expect(select.value).toBe("Studying");
    expect([...select.options].map((option) => option.value)).toEqual(["Coding", "Studying"]);
    expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("falls back to the first Realm when the one in front is Core", () => {
    render(<AnkiImport realms={REALMS} selectedRealm="Core" client={{ importAnki: mock(async () => REPORT) }} />);
    expect((screen.getByLabelText("Realm") as HTMLSelectElement).value).toBe("Coding");
  });

  test("sends the chosen file and Realm, then shows the report", async () => {
    const importAnki = mock(async (_realm: string, _file: File) => REPORT);
    const onImported = mock(() => undefined);
    render(<AnkiImport realms={REALMS} selectedRealm="Studying" client={{ importAnki }} onImported={onImported} />);
    fireEvent.change(screen.getByLabelText("Realm"), { target: { value: "Coding" } });
    const file = deck();
    chooseFile(file);
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    await waitFor(() => expect(screen.getByRole("region", { name: "Import report" })).toBeTruthy());
    expect(importAnki).toHaveBeenCalledWith("Coding", file);
    expect(onImported).toHaveBeenCalledTimes(1);
    const report = screen.getByRole("region", { name: "Import report" });
    expect(report.textContent).toContain("Imported 3 notes (4 Cards) into Studying; 1 already there.");
    expect(report.textContent).toContain("Studying/Decks/Medicine/Anatomy.md: 3 lines");
    expect(report.textContent).toContain("2 new, 1 already stored");
    expect(report.textContent).toContain("12 imported");
    expect(report.textContent).toContain("Basic (optional reversed card): 1");
    expect(report.textContent).toContain("Cloze: cloze without a deletion: 2");
    expect(report.textContent).toContain("manual or rescheduled: 5");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("shows the Service's refusal inline as an alert and keeps the form", async () => {
    const message =
      'This deck was exported in Anki\'s newer format. In Anki choose Export, tick "Support older Anki versions", and export again.';
    const importAnki = mock(async () => {
      throw new ApiError(400, message);
    });
    render(<AnkiImport realms={REALMS} selectedRealm="Studying" client={{ importAnki }} />);
    chooseFile(deck());
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(message);
    expect(screen.queryByRole("region", { name: "Import report" })).toBeNull();
    expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("disables the form while importing and says so", async () => {
    let finish: (report: AnkiImportReport) => void = () => undefined;
    const importAnki = mock(() => new Promise<AnkiImportReport>((resolve) => (finish = resolve)));
    render(<AnkiImport realms={REALMS} selectedRealm="Studying" client={{ importAnki }} />);
    chooseFile(deck());
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    expect((await screen.findByRole("status")).textContent).toContain("Importing");
    expect((screen.getByLabelText("Realm") as HTMLSelectElement).disabled).toBe(true);
    finish(REPORT);
    await screen.findByRole("region", { name: "Import report" });
  });

  test("Import another returns to an empty form", async () => {
    render(<AnkiImport realms={REALMS} selectedRealm="Studying" client={{ importAnki: mock(async () => REPORT) }} />);
    chooseFile(deck());
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import another" }));
    expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Settings → Import", () => {
  test("is a tab of Settings and opens the import page", () => {
    render(
      <RealmSettings
        realms={REALMS}
        files={[]}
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
        anki={{ importAnki: mock(async () => REPORT) }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(screen.getByLabelText("Anki file")).toBeTruthy();
    expect((screen.getByLabelText("Realm") as HTMLSelectElement).value).toBe("Studying");
  });
});
