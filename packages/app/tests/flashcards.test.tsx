/**
 * The Flashcards widget (#76): summary and in-place review at every span,
 * keyboard ownership, two widgets over one deck, open-in-note, and colours.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { useState } from "react";
import type { CardQueue, CardReviewRequest, CardReviewResult, CardStats, ScheduledCard } from "@ascend/shared";
import { FlashcardsWidget, type CardsClient } from "../src/flashcards/FlashcardsWidget";
import { cardOrigin, formatInterval, formatRetention, withEntrySource } from "../src/flashcards/model";
import { entryKey, widgetsFor, type LayoutEntry, type Span } from "../src/layout";
import { canAdd, catalogueWidget } from "../src/settings/widgetCatalogue";

afterEach(cleanup);

function card(front: string, extra: Partial<ScheduledCard> = {}): ScheduledCard {
  return {
    path: "Studying/Anatomy/Upper limb.md",
    line: 7,
    side: "fwd",
    front,
    back: `${front} answer`,
    text: `${front} :: ${front} answer`,
    blockId: undefined,
    headings: ["Nerves", "Axillary"],
    state: "review",
    due: undefined,
    intervals: { again: 1, hard: 360, good: 5760, easy: 86400 },
    ...extra,
  };
}

/**
 * A fake Service: one deck of Cards, counts derived from what is left, and
 * every review recorded. `sources` maps a source to the Cards it holds.
 */
function fakeClient(decks: Record<string, string[]>) {
  const reviewed = new Set<string>();
  const remaining = (source: string | undefined) =>
    (decks[source ?? ""] ?? []).filter((front) => !reviewed.has(front));
  const review = mock(async (request: CardReviewRequest): Promise<CardReviewResult> => {
    reviewed.add(request.text?.split(" :: ")[0] ?? "");
    return { path: request.path, side: request.side, grade: request.grade, blockId: "a1b2c3", stamped: false, logPath: "", reviewedAt: "", card: undefined };
  });
  const stats = mock(async (_realm: string, source: string | undefined): Promise<CardStats> => ({
    due: remaining(source).length,
    new: 0,
    tomorrow: 3,
    reviews: 4,
    retention: 0.75,
  }));
  const queue = mock(async (_realm: string, source: string | undefined): Promise<CardQueue> => ({
    cards: remaining(source).map((front) => card(front)),
    newRemaining: 0,
  }));
  const client: CardsClient = { stats, queue, review };
  return { client, review, stats, queue };
}

function renderOne(span: Span, source: string | undefined, client: CardsClient, extra: Partial<Parameters<typeof FlashcardsWidget>[0]> = {}) {
  return render(
    <FlashcardsWidget
      realm="Studying"
      source={source}
      span={span}
      revision={0}
      onReviewed={() => undefined}
      onOpenCard={() => undefined}
      client={client}
      {...extra}
    />,
  );
}

const focusRoot = (name = "Flashcards") => screen.getAllByRole("group", { name })[0] as HTMLElement;

describe("the summary", () => {
  for (const span of ["full", "half", "third"] as const) {
    for (const source of [undefined, "Studying/Anatomy/"]) {
      test(`${span} span, ${source ? "with" : "without"} a source`, async () => {
        const { client, stats } = fakeClient({ "": ["a", "b"], "Studying/Anatomy/": ["a"] });
        renderOne(span, source, client);
        await waitFor(() => expect(screen.getByText(source ? "1" : "2")).toBeTruthy());
        expect(stats).toHaveBeenCalledWith("Studying", source);
        expect(screen.getByText("75%")).toBeTruthy();
        expect(screen.getByText("Tomorrow")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Review" })).toBeTruthy();
        expect(document.querySelector(`.flashcards[data-span="${span}"]`)).toBeTruthy();
      });
    }
  }

  test("retention reads a dash when nothing has been reviewed", () => {
    expect(formatRetention(undefined)).toBe("—");
    expect(formatRetention(0.904)).toBe("90%");
  });

  test("an empty queue says nothing is due", async () => {
    const { client } = fakeClient({ "": [] });
    renderOne("full", undefined, client);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    expect(await screen.findByText("Nothing is due.")).toBeTruthy();
  });
});

describe("a widget is on the page like any other", () => {
  test("the catalogue offers Flashcards, any number of times, with a title", () => {
    const entry = catalogueWidget("flashcards");
    expect(entry).toMatchObject({ tier: "specialised", single: false, options: ["title"] });
    expect(canAdd(entry!, [{ id: "flashcards" }])).toBe(true);
  });

  test("two entries of one id become two instances with their own source", () => {
    const widgets = widgetsFor({
      path: "Studying",
      name: "Studying",
      config: {
        widgets: [
          { id: "flashcards", span: "third", source: "Studying/Anatomy/" },
          { id: "flashcards", key: "all", title: "Everything", span: "half" },
        ],
      },
    });
    expect(widgets.map((widget) => [widget.key, widget.span, widget.source, widget.title])).toEqual([
      ["flashcards", "third", "Studying/Anatomy/", undefined],
      ["all", "half", undefined, "Everything"],
    ]);
  });
});

describe("review", () => {
  test("Review shows the front; Space reveals the back; 1 to 4 grade and advance", async () => {
    const { client, review } = fakeClient({ "": ["a", "b"] });
    renderOne("full", undefined, client);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    expect(await screen.findByText("a")).toBeTruthy();
    expect(screen.queryByText("a answer")).toBeNull();

    fireEvent.keyDown(focusRoot(), { key: "3" }); // a grade before the reveal does nothing
    expect(review).not.toHaveBeenCalled();
    fireEvent.keyDown(focusRoot(), { key: " " });
    expect(screen.getByText("a answer")).toBeTruthy();

    fireEvent.keyDown(focusRoot(), { key: "3" });
    await waitFor(() => expect(review).toHaveBeenCalledTimes(1));
    expect(review.mock.calls[0]?.[0]).toMatchObject({ grade: "good", side: "fwd", line: 7, text: "a :: a answer" });
    expect(await screen.findByText("b")).toBeTruthy();
    expect(screen.queryByText("b answer")).toBeNull();
  });

  test("a Card with a block id is sent by it, and finishing the queue returns to the summary", async () => {
    const { client, review, queue } = fakeClient({ "": ["a"] });
    queue.mockImplementation(async () => ({ cards: [card("a", { blockId: "a1b2c3" })], newRemaining: 0 }));
    renderOne("half", undefined, client);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByRole("button", { name: /Show answer/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Easy/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Review" })).toBeTruthy());
    expect(review.mock.calls[0]?.[0]).toMatchObject({ grade: "easy", blockId: "a1b2c3" });
    expect(screen.getByText("Reviewed 1 just now.")).toBeTruthy();
  });

  test("Esc returns to the summary and lets go of focus", async () => {
    const { client } = fakeClient({ "": ["a"] });
    renderOne("full", undefined, client);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    await screen.findByText("a");
    const root = focusRoot();
    expect(document.activeElement).toBe(root);
    fireEvent.keyDown(root, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Review" })).toBeTruthy();
    expect(document.activeElement).not.toBe(root);
  });

  test("the source line opens the note at the Card's line", async () => {
    const { client } = fakeClient({ "": ["a"] });
    const onOpenCard = mock((_path: string, _line: number) => undefined);
    renderOne("full", undefined, client, { onOpenCard });
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByRole("button", { name: "from: Upper limb › Axillary" }));
    expect(onOpenCard).toHaveBeenCalledWith("Studying/Anatomy/Upper limb.md", 7);
    expect(cardOrigin({ path: "Core/x.md", headings: [] })).toBe("x");
  });
});

describe("spans", () => {
  async function reveal(span: Span) {
    const { client } = fakeClient({ "": ["a"] });
    renderOne(span, undefined, client);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByRole("button", { name: /Show answer/ }));
    return within(screen.getByRole("group", { name: "Grade" }));
  }

  test("full shows each grade with its interval and the source line", async () => {
    const grades = await reveal("full");
    expect(grades.getByRole("button", { name: "Good, 4d" }).textContent).toContain("4d");
    expect(grades.getByRole("button", { name: "Again, 1m" }).textContent).toContain("1m");
    expect(screen.getByText("from: Upper limb › Axillary")).toBeTruthy();
  });

  test("half keeps the intervals to the hover title", async () => {
    const grades = await reveal("half");
    const good = grades.getByRole("button", { name: "Good, 4d" });
    expect(good.textContent).not.toContain("4d");
    expect(good.getAttribute("title")).toContain("4d");
    expect(screen.getByText("from: Upper limb › Axillary")).toBeTruthy();
  });

  test("third labels the grades 1 2 3 4 and shrinks the source line to an icon", async () => {
    const grades = await reveal("third");
    expect(grades.getAllByRole("button").map((button) => button.textContent)).toEqual(["1", "2", "3", "4"]);
    expect(screen.queryByText(/^from:/)).toBeNull();
    expect(screen.getByRole("button", { name: "Open Upper limb › Axillary" })).toBeTruthy();
  });

  test("the Card area has a fixed height and scrolls inside it", () => {
    const css = readFileSync(path.join(import.meta.dir, "..", "src", "styles.css"), "utf8");
    expect(css).toMatch(/\.flashcards-card\s*\{[^}]*height:\s*11rem;[^}]*overflow-y:\s*auto/);
  });

  test("intervals read in the largest sensible unit", () => {
    expect(["0", 1, 90, 1440, 5760, 90000, 600000].map((value) => formatInterval(Number(value)))).toEqual([
      "<1m",
      "1m",
      "2h",
      "1d",
      "4d",
      "2mo",
      "1.1y",
    ]);
  });
});

describe("keyboard ownership", () => {
  test("keys typed in the editor, or in another widget, never grade a Card", async () => {
    const { client, review } = fakeClient({ "": ["a", "b"] });
    render(
      <>
        <textarea aria-label="editor" />
        <FlashcardsWidget realm="Studying" source={undefined} span="full" revision={0} onReviewed={() => undefined} onOpenCard={() => undefined} client={client} />
        <FlashcardsWidget realm="Studying" source={undefined} span="half" revision={0} onReviewed={() => undefined} onOpenCard={() => undefined} client={client} />
      </>,
    );
    const [first, second] = screen.getAllByRole("group", { name: "Flashcards" }) as [HTMLElement, HTMLElement];
    const [startFirst] = await screen.findAllByRole("button", { name: "Review" });
    fireEvent.click(startFirst!);
    await within(first).findByText("a");
    fireEvent.keyDown(first, { key: " " });
    expect(within(first).getByText("a answer")).toBeTruthy();

    // The editor has focus and the digit goes there: the Card is not graded.
    const editor = screen.getByLabelText("editor");
    editor.focus();
    fireEvent.keyDown(editor, { key: "3" });
    fireEvent.keyDown(editor, { key: " " });
    // Another Flashcards widget is a different focus owner.
    fireEvent.keyDown(second, { key: "3" });
    fireEvent.keyDown(second, { key: " " });
    expect(review).not.toHaveBeenCalled();
    expect(within(second).queryByText("a")).toBeNull();

    fireEvent.keyDown(first, { key: "3" });
    await waitFor(() => expect(review).toHaveBeenCalledTimes(1));
  });

  test("no handler hangs off the window", () => {
    const source = readFileSync(path.join(import.meta.dir, "..", "src", "flashcards", "FlashcardsWidget.tsx"), "utf8");
    expect(source).not.toMatch(/(window|document)\.addEventListener/);
  });
});

describe("two widgets over one deck", () => {
  function Page({ client }: { client: CardsClient }) {
    const [revision, setRevision] = useState(0);
    return (
      <>
        {[undefined, "Studying/Anatomy/"].map((source) => (
          <section key={source ?? "all"} aria-label={source ?? "all"}>
            <FlashcardsWidget
              realm="Studying"
              source={source}
              span="half"
              revision={revision}
              onReviewed={() => setRevision((count) => count + 1)}
              onOpenCard={() => undefined}
              client={client}
            />
          </section>
        ))}
      </>
    );
  }

  test("they show the same due state, and reviewing in one updates the other", async () => {
    const { client } = fakeClient({ "": ["a", "b"], "Studying/Anatomy/": ["a", "b"] });
    render(<Page client={client} />);
    const all = screen.getByRole("region", { name: "all" });
    const anatomy = screen.getByRole("region", { name: "Studying/Anatomy/" });
    await waitFor(() => {
      expect(within(all).getByText("2")).toBeTruthy();
      expect(within(anatomy).getByText("2")).toBeTruthy();
    });

    fireEvent.click(within(all).getByRole("button", { name: "Review" }));
    fireEvent.click(await within(all).findByRole("button", { name: /Show answer/ }));
    fireEvent.click(within(all).getByRole("button", { name: /^Good/ }));

    await waitFor(() => expect(within(anatomy).getByText("1")).toBeTruthy());
    // The widget that graded is still mid-review; leaving shows the same count.
    fireEvent.keyDown(within(all).getByRole("group", { name: "Flashcards" }), { key: "Escape" });
    await waitFor(() => expect(within(all).getByText("1")).toBeTruthy());
  });
});

describe("colour", () => {
  test("the widget's styles set no literal colour, only color-mix over the Realm's tokens", () => {
    const css = readFileSync(path.join(import.meta.dir, "..", "src", "styles.css"), "utf8");
    const start = css.indexOf("/* Flashcards widget (#76)");
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start);
    expect(block).toContain("color-mix(");
    // Only declaration values count: property names such as `white-space` hold colour words.
    const values = [...block.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/:\s*([^;{}]+)/g)]
      .map((match) => match[1])
      .join("\n");
    expect(values).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(red|green|blue|orange|yellow|white|black)\b/);
  });
});

describe("the source picker", () => {
  const FILES = [
    "Core/Inbox.md",
    "Studying/.realm.md",
    "Studying/a.md",
    "Studying/Anatomy/Arm.md",
    "Studying/Anatomy/Leg.md",
  ];
  const FOLDERS = ["Studying/Anatomy/", "Studying/Empty/", "Core/Elsewhere/"];

  /** Instances over one layout, saved through the same helper the page uses. */
  function Page({
    client,
    save,
    folders = async () => FOLDERS,
    initial,
    span = "full",
  }: {
    client: CardsClient;
    save: (entries: LayoutEntry[]) => Promise<void>;
    folders?: (realm: string) => Promise<string[]>;
    initial: LayoutEntry[];
    span?: Span;
  }) {
    const [entries, setEntries] = useState(initial);
    return (
      <>
        {entries.map((entry) => {
          const key = entryKey(entry);
          return (
            <section key={key} aria-label={key}>
              <FlashcardsWidget
                realm="Studying"
                source={typeof entry.source === "string" ? entry.source : undefined}
                span={span}
                revision={0}
                onReviewed={() => undefined}
                onOpenCard={() => undefined}
                client={client}
                sourcePicker={{
                  files: FILES,
                  loadFolders: folders,
                  onChange: async (next) => {
                    const written = withEntrySource(entries, key, next);
                    if (!written) throw new Error("gone");
                    await save(written);
                    setEntries(written);
                  },
                }}
              />
            </section>
          );
        })}
      </>
    );
  }

  const picker = (key: string) =>
    within(screen.getByRole("region", { name: key })).getByLabelText("Source") as HTMLSelectElement;
  const TWO: LayoutEntry[] = [
    { id: "flashcards", span: "half", custom: true },
    { id: "flashcards", key: "flashcards-2", span: "half", source: "Studying/a.md" },
  ];

  test("lists Whole Realm, the Realm's folders (empty ones too) and its notes, nothing else", async () => {
    const { client } = fakeClient({ "": [] });
    render(<Page client={client} save={async () => undefined} initial={TWO} />);
    const select = picker("flashcards");
    await waitFor(() => expect([...select.options].map((o) => o.value)).toContain("Studying/Empty/"));
    expect([...select.options].map((o) => o.value)).toEqual([
      "",
      "Studying/Anatomy/",
      "Studying/Anatomy/Arm.md",
      "Studying/Anatomy/Leg.md",
      "Studying/Empty/",
      "Studying/a.md",
    ]);
    expect(select.options[0]?.textContent).toBe("Whole Realm");
  });

  test("choosing writes that instance's entry by key, and Whole Realm removes the key", async () => {
    const { client, stats } = fakeClient({ "": ["a"], "Studying/Anatomy/": ["b"] });
    const save = mock(async (_entries: LayoutEntry[]) => undefined);
    render(<Page client={client} save={save} initial={TWO} />);
    await waitFor(() => expect(picker("flashcards").options.length).toBeGreaterThan(2));

    fireEvent.change(picker("flashcards"), { target: { value: "Studying/Anatomy/" } });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0]).toEqual([
      { id: "flashcards", span: "half", custom: true, source: "Studying/Anatomy/" },
      TWO[1]!,
    ]);
    // The widget now reads the new source: stats are fetched again for it.
    await waitFor(() => expect(stats).toHaveBeenCalledWith("Studying", "Studying/Anatomy/"));

    fireEvent.change(picker("flashcards-2"), { target: { value: "" } });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    const second = save.mock.calls[1]?.[0] ?? [];
    expect(second[1]).toEqual({ id: "flashcards", key: "flashcards-2", span: "half" });
    expect("source" in (second[1] ?? {})).toBe(false);
    expect(second[0]).toMatchObject({ source: "Studying/Anatomy/" });
  });

  test("a refused save shows an alert and keeps the previous source", async () => {
    const { client } = fakeClient({ "": [] });
    const save = mock(async (_entries: LayoutEntry[]) => {
      throw new Error("The Service refused the Layout");
    });
    render(<Page client={client} save={save} initial={TWO} />);
    await waitFor(() => expect(picker("flashcards-2").options.length).toBeGreaterThan(2));
    fireEvent.change(picker("flashcards-2"), { target: { value: "Studying/Anatomy/" } });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The Service refused the Layout");
    expect(picker("flashcards-2").value).toBe("Studying/a.md");
  });

  test("a saved source that is not listed stays visible, called missing only once folders are known", async () => {
    const { client } = fakeClient({ "": [] });
    const initial: LayoutEntry[] = [{ id: "flashcards", source: "Studying/Gone/" }];
    // Folders never arrive: not called missing.
    const { unmount } = render(
      <Page client={client} save={async () => undefined} initial={initial} folders={() => new Promise<string[]>(() => undefined)} />,
    );
    expect(picker("flashcards").value).toBe("Studying/Gone/");
    expect(picker("flashcards").textContent).not.toContain("missing");
    unmount();

    render(<Page client={client} save={async () => undefined} initial={initial} />);
    await waitFor(() => expect(picker("flashcards").textContent).toContain("Studying/Gone/ (missing)"));
    expect(picker("flashcards").value).toBe("Studying/Gone/");
  });

  test("at third span it is still there, labelled Source", async () => {
    const { client } = fakeClient({ "": [] });
    render(<Page client={client} save={async () => undefined} initial={[{ id: "flashcards" }]} span="third" />);
    expect(picker("flashcards")).toBeTruthy();
  });

  test("it appears only in the summary, not during a review", async () => {
    const { client } = fakeClient({ "": ["a"] });
    render(<Page client={client} save={async () => undefined} initial={[{ id: "flashcards" }]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    await screen.findByText("a");
    expect(screen.queryByLabelText("Source")).toBeNull();
  });

  test("withEntrySource leaves other entries alone and ignores an unknown key", () => {
    expect(withEntrySource(TWO, "nope", "x")).toBeUndefined();
    expect(withEntrySource(TWO, "flashcards", "")).toEqual([{ id: "flashcards", span: "half", custom: true }, TWO[1]!]);
  });
});
