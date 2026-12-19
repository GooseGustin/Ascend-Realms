import { useMemo } from "react";
import { renderMathHtml, splitMath } from "./math";

/**
 * A Card's front or back: plain text with its `$inline$` and `$$display$$`
 * math (and `\ce{…}` chemistry inside it) drawn by KaTeX.
 *
 * Only KaTeX's own output is ever inserted as HTML. The prose around the math
 * is handed to React as text, which escapes it, so a Card can hold `<script>`
 * or `&amp;` and show it literally. TeX that does not parse shows as KaTeX's
 * error text instead of throwing.
 */
export function CardText({ text }: { text: string }) {
  const pieces = useMemo(() => splitMath(text), [text]);
  return (
    <>
      {pieces.map((piece, index) =>
        piece.math ? (
          <span
            key={index}
            className={piece.display ? "cm-math cm-math-display" : "cm-math"}
            // KaTeX's output for TeX it parsed itself; see the comment above.
            dangerouslySetInnerHTML={{ __html: renderMathHtml(piece.tex, piece.display) }}
          />
        ) : (
          <span key={index}>{piece.text}</span>
        ),
      )}
    </>
  );
}
