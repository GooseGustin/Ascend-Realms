/**
 * A widget's `span` places it on the Realm page's six-column grid: `full`
 * takes all six columns, `half` three and `third` two, so half and third
 * widgets sit side by side. Below the page's breakpoint the stylesheet puts
 * every widget across all six columns, which a test without layout cannot see.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { spanColumns, spanOf, Widget } from "../src/layout";

afterEach(cleanup);

describe("widget span", () => {
  test("maps each span to its share of the six columns", () => {
    expect(spanColumns("full")).toBe(6);
    expect(spanColumns("half")).toBe(3);
    expect(spanColumns("third")).toBe(2);
  });

  test("reads anything that is not a span as full", () => {
    expect(spanOf("half")).toBe("half");
    expect(spanOf("wide")).toBe("full");
    expect(spanOf(undefined)).toBe("full");
    expect(spanOf(3)).toBe("full");
  });

  test("a widget carries its span and its column count for the grid", () => {
    const { container } = render(
      <Widget title="Notes" span="half" open onToggle={() => undefined}>
        body
      </Widget>,
    );
    const section = container.querySelector("section.widget") as HTMLElement;
    expect(section.getAttribute("data-span")).toBe("half");
    expect(section.style.getPropertyValue("--widget-columns")).toBe("3");
  });
});
