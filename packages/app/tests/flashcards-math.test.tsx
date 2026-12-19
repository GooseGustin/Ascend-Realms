/**
 * Math, chemistry and footnote-definition Cards in the Flashcards widget:
 * KaTeX draws `$…$` in a Card's front and back, `\ce{…}` works through
 * mhchem, everything else is escaped, and a footnote Card opens its note at
 * the marker line rather than the definition at the end.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CardQueue, CardStats, ScheduledCard } from "@ascend/shared";
import { CardText } from "../src/cardText";
import { FlashcardsWidget, type CardsClient } from "../src/flashcards/FlashcardsWidget";
import { renderMathHtml, splitMath } from "../src/math";

afterEach(cleanup);

function card(front: string, back: string, extra: Partial<ScheduledCard> = {}): ScheduledCard {
  return {
    path: "Studying/Chem.md",
    line: 40,
    side: "fwd",
    front,
    back,
    text: `${front} :: ${back}`,
    blockId: undefined,
    headings: ["Reactions"],
    state: "review",
    due: undefined,
    intervals: { again: 1, hard: 360, good: 5760, easy: 86400 },
    ...extra,
  };
}

function reviewing(cards: ScheduledCard[], onOpenCard = mock((_path: string, _line: number) => undefined)) {
  const client: CardsClient = {
    stats: async (): Promise<CardStats> => ({ due: cards.length, new: 0, tomorrow: 0, reviews: 0, retention: undefined }),
    queue: async (): Promise<CardQueue> => ({ cards, newRemaining: 0 }),
    review: async (request) => ({
      path: request.path,
      side: request.side,
      grade: request.grade,
      blockId: "a1b2c3",
      stamped: false,
      logPath: "",
      reviewedAt: "",
      card: undefined,
    }),
  };
  render(
    <FlashcardsWidget
      realm="Studying"
      source={undefined}
      span="full"
      revision={0}
      onReviewed={() => undefined}
      onOpenCard={onOpenCard}
      client={client}
    />,
  );
  return onOpenCard;
}

describe("math in a Card", () => {
  test("the front and back draw inline and display math with KaTeX, leaving no raw dollars", async () => {
    reviewing([card("What is $x^2$?", "$$\\int_0^1 x\\,dx = \\frac{1}{2}$$")]);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    const front = await screen.findByText((_, element) => element?.className === "flashcards-face flashcards-front");
    expect(front.querySelector(".katex")).not.toBeNull();
    expect(front.textContent).not.toContain("$");
    expect(front.textContent).toContain("What is ");
    fireEvent.click(screen.getByRole("button", { name: /Show answer/ }));
    const back = document.querySelector(".flashcards-back");
    expect(back?.querySelector(".katex-display, .katex")).not.toBeNull();
    expect(back?.textContent).not.toContain("$");
  });

  test("everything outside the math is escaped, never inserted as HTML", () => {
    const { container } = render(<CardText text={'<img src=x onerror="alert(1)"> and $a<b$ &amp;'} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)"> and ');
    expect(container.textContent).toContain("&amp;");
    expect(container.querySelector(".katex")).not.toBeNull();
  });

  test("bad TeX shows KaTeX's error text instead of throwing, and code is not math", () => {
    expect(() => render(<CardText text={"$\\badcommand{$"} />)).not.toThrow();
    expect(document.querySelector(".katex-error")).not.toBeNull();
    cleanup();
    const { container } = render(<CardText text={"cost `$5 and $6` here"} />);
    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toBe("cost `$5 and $6` here");
  });

  test("splitMath finds inline and display math and leaves prose alone", () => {
    expect(splitMath("a $x$ b $$y$$ c")).toEqual([
      { math: false, text: "a " },
      { math: true, tex: "x", display: false },
      { math: false, text: " b " },
      { math: true, tex: "y", display: true },
      { math: false, text: " c" },
    ]);
    expect(splitMath("price $5 only")).toEqual([{ math: false, text: "price $5 only" }]);
  });
});

describe("chemistry through mhchem", () => {
  test("\\ce{H2O} renders as a formula, not as an unknown macro", () => {
    const html = renderMathHtml("\\ce{H2O}", false);
    expect(html).toContain("katex");
    expect(html).not.toContain("katex-error");
    // The subscript 2 is set as a real subscript.
    expect(html).toContain("vlist");
  });

  test("a reaction arrow renders, and is drawn in a Card", () => {
    const html = renderMathHtml("\\ce{2H2 + O2 -> 2H2O}", false);
    expect(html).not.toContain("katex-error");
    const { container } = render(<CardText text={"Burning hydrogen: $\\ce{2H2 + O2 -> 2H2O}$"} />);
    expect(container.querySelector(".katex")).not.toBeNull();
    expect(container.querySelector(".katex-error")).toBeNull();
  });
});

describe("opening a footnote Card", () => {
  test("opens the note at the marker line, falling back to the definition line", async () => {
    const onOpen = reviewing([card("q", "a", { line: 90, refLine: 12, headings: ["Reactions", "Water"] })]);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByRole("button", { name: "from: Chem › Water" }));
    expect(onOpen).toHaveBeenCalledWith("Studying/Chem.md", 12);
  });

  test("an ordinary Card still opens its own line", async () => {
    const onOpen = reviewing([card("q", "a", { line: 40 })]);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByRole("button", { name: "from: Chem › Reactions" }));
    expect(onOpen).toHaveBeenCalledWith("Studying/Chem.md", 40);
  });
});
