import { describe, expect, test } from "bun:test";
import { findCards, findClozeSpans, nextClozeNumber, parseCardLine } from "@ascend/shared";

describe("parseCardLine: question and answer", () => {
  test("`front :: back` is one Card, front to back", () => {
    expect(parseCardLine("Capital of France :: Paris")).toEqual({
      blockId: undefined,
      cards: [{ side: "fwd", front: "Capital of France", back: "Paris" }],
    });
  });

  test("`front ::: back` is two Cards, one each way", () => {
    expect(parseCardLine("hund ::: dog").cards).toEqual([
      { side: "fwd", front: "hund", back: "dog" },
      { side: "rev", front: "dog", back: "hund" },
    ]);
  });

  test("a list marker, a checkbox and a quote marker are not part of the front", () => {
    expect(parseCardLine("- Mitochondria :: powerhouse").cards[0]?.front).toBe("Mitochondria");
    expect(parseCardLine("  1. one :: uno").cards[0]?.front).toBe("one");
    expect(parseCardLine("- [ ] term :: definition").cards[0]?.front).toBe("term");
    expect(parseCardLine("> quoted :: answer").cards[0]?.front).toBe("quoted");
  });

  test("only the first separator splits; the rest stays in the back", () => {
    expect(parseCardLine("a :: b :: c").cards).toEqual([{ side: "fwd", front: "a", back: "b :: c" }]);
  });

  test("an empty side makes no Card", () => {
    expect(parseCardLine("Nothing after :: ").cards).toEqual([]);
    expect(parseCardLine(":: nothing before").cards).toEqual([]);
  });

  test("the separator must stand between whitespace, so `std::vector` and `a::b` are prose", () => {
    expect(parseCardLine("Use std::vector for this").cards).toEqual([]);
    expect(parseCardLine("front::back").cards).toEqual([]);
    expect(parseCardLine("a :::: b").cards).toEqual([]);
  });

  test("a URL containing `::` is never a Card", () => {
    expect(parseCardLine("See http://[::1]:8080/status for the probe").cards).toEqual([]);
    expect(parseCardLine("https://example.com/a::b").cards).toEqual([]);
    expect(parseCardLine("[docs](https://example.com/Foo::Bar)").cards).toEqual([]);
  });

  test("a URL may still sit on either side of a real separator", () => {
    expect(parseCardLine("Bun docs :: https://bun.sh/docs::api").cards).toEqual([
      { side: "fwd", front: "Bun docs", back: "https://bun.sh/docs::api" },
    ]);
  });

  test("`::` inside inline code is not a separator", () => {
    expect(parseCardLine("Write `a :: b` to make a Card").cards).toEqual([]);
    expect(parseCardLine("Use ``x :: y`` here").cards).toEqual([]);
  });

  test("inline code is kept in a Card's text", () => {
    expect(parseCardLine("`Array.prototype.at` :: indexes from the end").cards).toEqual([
      { side: "fwd", front: "`Array.prototype.at`", back: "indexes from the end" },
    ]);
  });

  test("a trailing block id is the Card's identity, not its text", () => {
    expect(parseCardLine("front :: back ^a1b2c3")).toEqual({
      blockId: "a1b2c3",
      cards: [{ side: "fwd", front: "front", back: "back" }],
    });
  });

  test("a heading is never a Card", () => {
    expect(parseCardLine("## Terms :: and definitions").cards).toEqual([]);
  });
});

describe("parseCardLine: clozes", () => {
  test("one cloze makes one Card with the blank on the front", () => {
    expect(parseCardLine("The {{c1::axillary}} nerve wraps the humerus").cards).toEqual([
      {
        side: "c1",
        front: "The [...] nerve wraps the humerus",
        back: "The axillary nerve wraps the humerus",
      },
    ]);
  });

  test("several clozes on one line make one Card per distinct number", () => {
    const { cards } = parseCardLine("{{c1::Paris}} is in {{c2::France}}, on the {{c1::Seine}}");
    expect(cards).toEqual([
      { side: "c1", front: "[...] is in France, on the [...]", back: "Paris is in France, on the Seine" },
      { side: "c2", front: "Paris is in [...], on the Seine", back: "Paris is in France, on the Seine" },
    ]);
  });

  test("a hint shows in the blank", () => {
    expect(parseCardLine("{{c1::Ottawa::city}} is the capital").cards).toEqual([
      { side: "c1", front: "[city] is the capital", back: "Ottawa is the capital" },
    ]);
  });

  test("sides are ordered by number, not by first appearance", () => {
    const sides = parseCardLine("{{c10::j}} {{c2::b}} {{c1::a}}").cards.map((card) => card.side);
    expect(sides).toEqual(["c1", "c2", "c10"]);
  });

  test("a cloze line is not also a question and answer", () => {
    expect(parseCardLine("{{c1:: spaced }} :: back").cards.map((card) => card.side)).toEqual(["c1"]);
  });

  test("a cloze inside inline code is not a Card", () => {
    expect(parseCardLine("Anki writes `{{c1::answer}}`").cards).toEqual([]);
  });

  test("c0 is not a cloze number", () => {
    expect(parseCardLine("{{c0::zero}}").cards).toEqual([]);
  });

  test("`==text==` is a highlight, never a Card", () => {
    expect(parseCardLine("The ==axillary== nerve").cards).toEqual([]);
  });
});

describe("findCards", () => {
  test("line numbers are 1-based and count every line", () => {
    const found = findCards(["# Title", "", "front :: back"]);
    expect(found.map((card) => card.line)).toEqual([3]);
  });

  test("skips fenced code, with backticks or tildes", () => {
    const lines = ["```ts", "const a = b :: c", "```", "~~~", "x :: y", "~~~", "real :: card"];
    expect(findCards(lines).map((card) => card.front)).toEqual(["real"]);
  });

  test("a longer fence is not closed by a shorter one", () => {
    const lines = ["````", "```", "inside :: fence", "````", "outside :: fence"];
    expect(findCards(lines).map((card) => card.front)).toEqual(["outside"]);
  });

  test("an unclosed fence hides the rest of the note, as a renderer would", () => {
    expect(findCards(["```", "a :: b"])).toEqual([]);
  });

  test("skips a fence at any indent, such as one nested in a list item", () => {
    const lines = ["1. Step", "", "    ```hs", "    foo :: Int -> Int", "    ```", "", "real :: card"];
    expect(findCards(lines).map((card) => card.front)).toEqual(["real"]);
  });

  test("an indented fence closes only on the same character, at least as long", () => {
    const lines = ["- item", "      ````", "      ```", "      inside :: fence", "      ~~~~", "      ````", "outside :: fence"];
    expect(findCards(lines).map((card) => card.front)).toEqual(["outside"]);
  });

  test("a backtick run with a backtick after it is inline code, not a fence", () => {
    expect(findCards(["```a``` :: b", "c :: d"]).map((card) => card.front)).toEqual(["```a```", "c"]);
  });

  test("skips an indented code block, by spaces or by tab", () => {
    const lines = ["Prose.", "", "    foo :: Int -> Int", "", "    bar :: Int", "", "	baz :: Bool", "", "real :: card"];
    expect(findCards(lines).map((card) => card.front)).toEqual(["real"]);
  });

  test("an indented line continuing a paragraph is not code", () => {
    const lines = ["Prose", "    term :: definition"];
    expect(findCards(lines).map((card) => card.front)).toEqual(["term"]);
  });

  test("a nested list item is not code, however deep", () => {
    const lines = ["- Biology", "    - term :: definition", "        - deeper :: still a card", "", "    - after a blank :: card"];
    expect(findCards(lines).map((card) => card.front)).toEqual(["term", "deeper", "after a blank"]);
  });

  test("code indented past a list item's content is skipped", () => {
    const lines = ["- item", "", "      foo :: Int -> Int", "", "- next :: card"];
    expect(findCards(lines).map((card) => card.front)).toEqual(["next"]);
  });

  test("an indented line after a list has ended is code", () => {
    const lines = ["- item :: one", "", "Prose.", "", "    foo :: Int", "", "real :: card"];
    expect(findCards(lines).map((card) => card.front)).toEqual(["item", "real"]);
  });

  test("skips lines before `startIndex`, such as frontmatter", () => {
    const lines = ["---", "title: a :: b", "---", "c :: d"];
    expect(findCards(lines, 3).map((card) => card.front)).toEqual(["c"]);
  });

  test("records the trail of headings above each Card", () => {
    const lines = ["# Anatomy", "## Upper limb", "a :: b", "## Lower limb", "### Nerves", "c :: d", "# Other", "e :: f"];
    expect(findCards(lines).map((card) => card.headings)).toEqual([
      ["Anatomy", "Upper limb"],
      ["Anatomy", "Lower limb", "Nerves"],
      ["Other"],
    ]);
  });

  test("keeps the raw line text, which identifies a Card that has no block id", () => {
    const [card] = findCards(["- term :: definition  "]);
    expect(card?.text).toBe("- term :: definition  ");
    expect(card?.blockId).toBeUndefined();
  });
});

describe("nextClozeNumber", () => {
  test("is one past the highest number on the line", () => {
    expect(nextClozeNumber("no clozes")).toBe(1);
    expect(nextClozeNumber("{{c1::a}} and {{c3::b}}")).toBe(4);
  });

  test("ignores a cloze written inside inline code, which is not a cloze", () => {
    expect(nextClozeNumber("Type `{{c5::x}}` for {{c1::a}}")).toBe(2);
    expect(nextClozeNumber("Type `{{c5::x}}` to make one")).toBe(1);
  });
});

describe("findClozeSpans", () => {
  test("gives each cloze's offsets, answer and hint, skipping inline code", () => {
    const line = "The {{c1::axillary}} nerve, `{{c9::code}}`, {{c2::C5::root}}";
    expect(findClozeSpans(line)).toEqual([
      { number: 1, from: 4, to: 20, answer: "axillary", hint: undefined },
      { number: 2, from: 44, to: 60, answer: "C5", hint: "root" },
    ]);
  });
});

describe("footnote-definition Cards (ADR-0034 amendment)", () => {
  test("`[^c1]: q :: a` is a Card whose front is the question, not the label", () => {
    expect(parseCardLine("[^c1]: Capital of France? :: Paris")).toEqual({
      blockId: undefined,
      footnoteId: "c1",
      cards: [{ side: "fwd", front: "Capital of France?", back: "Paris" }],
    });
  });

  test("`:::` is reversible, and a trailing block id is the identity, not text", () => {
    const line = parseCardLine("[^c2]: hund ::: dog ^abc123");
    expect(line.blockId).toBe("abc123");
    expect(line.cards).toEqual([
      { side: "fwd", front: "hund", back: "dog" },
      { side: "rev", front: "dog", back: "hund" },
    ]);
  });

  test("a plain footnote and a numeric id without `::` are not Cards", () => {
    expect(parseCardLine("[^1]: just a note").cards).toEqual([]);
    expect(parseCardLine("[^c1]: see std::vector").cards).toEqual([]);
  });

  test("findCards reports the marker line and the headings above the marker", () => {
    const lines = [
      "# Anatomy",
      "## Heart",
      "The heart pumps blood.[^c1]",
      "## Lungs",
      "Nothing here.",
      "",
      "---",
      "",
      "[^1]: an ordinary footnote",
      "[^c1]: What pumps blood? :: The heart ^abc123",
    ];
    const cards = findCards(lines);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      line: 10,
      refLine: 3,
      blockId: "abc123",
      headings: ["Anatomy", "Heart"],
      front: "What pumps blood?",
    });
  });

  test("a marker inside inline code or a fence is not the passage", () => {
    const lines = ["# A", "`[^c1]` is syntax", "```", "[^c1]", "```", "# B", "real[^c1]", "", "[^c1]: q :: a"];
    expect(findCards(lines)[0]).toMatchObject({ refLine: 7, headings: ["B"] });
  });

  test("a definition with no marker still works, with no refLine", () => {
    const card = findCards(["# H", "[^c9]: q :: a"])[0];
    expect(card?.refLine).toBeUndefined();
    expect(card?.headings).toEqual(["H"]);
  });

  test("the old sibling forms keep working", () => {
    const cards = findCards(["# H", "Paris is the capital", "Capital? :: Paris", "a {{c1::b}}", "x ::: y"]);
    expect(cards.map((card) => card.side)).toEqual(["fwd", "c1", "fwd", "rev"]);
    expect(cards.every((card) => card.refLine === undefined)).toBe(true);
  });
});
