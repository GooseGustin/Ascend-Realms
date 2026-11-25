/**
 * Wiki-link parsing and rewriting utilities.
 * Pure functions — no filesystem access.
 */

import { resolveWikiTarget } from "./indexer.js";

/**
 * Parsed wiki link from source text.
 */
export interface ParsedWikiLink {
  start: number;
  end: number;
  target: string;
  fragment: string | undefined;
  alias: string | undefined;
  fullMatch: string;
}

/**
 * Rewritten wiki link info.
 */
export interface RewrittenLink {
  from: string;
  to: string;
  count: number;
}

/**
 * Parse all wiki links in content, skipping code fences and inline code.
 * Returns array of { start, end, target, fragment, alias, fullMatch }.
 */
export function parseWikiLinks(content: string): ParsedWikiLink[] {
  const links: ParsedWikiLink[] = [];
  const lines = content.split(/\r?\n/);
  
  let inCodeFence = false;
  let codeFenceIndent = 0;
  let charOffset = 0;
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineStart = charOffset;
    charOffset += line.length + (i < lines.length - 1 ? 1 : 0);
    
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})/);
    if (fenceMatch && fenceMatch[1]) {
      if (!inCodeFence) {
        inCodeFence = true;
        codeFenceIndent = fenceMatch[1].length;
      } else if (fenceMatch[1].length <= codeFenceIndent) {
        inCodeFence = false;
      }
    }
    
    if (inCodeFence) continue;
    
    let searchPos = 0;
    while (true) {
      const linkMatch = line.slice(searchPos).match(/!?\[\[([^\]]+)\]\]/);
      if (!linkMatch) break;
      
      const matchStart = searchPos + linkMatch.index!;
      const matchEnd = matchStart + linkMatch[0].length;
      
      const beforeMatch = line.slice(0, matchStart);
      const backticksBefore = (beforeMatch.match(/`/g) || []).length;
      const afterMatch = line.slice(matchEnd);
      const backticksAfter = (afterMatch.match(/`/g) || []).length;
      
      if (backticksBefore % 2 === 0 && backticksAfter % 2 === 0) {
        const fullMatch = linkMatch[0];
        const inner = linkMatch[1]!;
        
        let target = inner;
        let fragment: string | undefined;
        let alias: string | undefined;
        
        const pipeIdx = inner.indexOf('|');
        if (pipeIdx >= 0) {
          target = inner.slice(0, pipeIdx);
          alias = inner.slice(pipeIdx + 1);
        }
        
        const hashIdx = target.indexOf('#');
        if (hashIdx >= 0) {
          fragment = target.slice(hashIdx + 1);
          target = target.slice(0, hashIdx);
        }
        
        links.push({
          start: lineStart + matchStart,
          end: lineStart + matchEnd,
          target,
          fragment,
          alias,
          fullMatch,
        });
      }
      
      searchPos = matchEnd;
    }
  }
  
  return links;
}

/** One path that a rename or move changed: a note, or one note beneath a moved folder. */
export interface PathMove {
  from: string;
  to: string;
}

const linkKey = (notePath: string): string => notePath.toLowerCase().replace(/\.md$/, "");

/**
 * Rewrites the `[[wiki links]]` in one note whose targets moved (ADR-0030).
 *
 * Targets are resolved against the vault as it was *before* the move, with
 * the indexer's own resolver, because that is what the link meant when it was
 * written; resolving against the vault afterwards finds nothing, since the old
 * path is gone, which is how this once rewrote no links at all. The new form
 * keeps the user's style: a path-qualified link stays path-qualified, and a
 * bare name stays bare while it is still unambiguous afterwards. `#fragment`,
 * `|alias` and a leading `!` survive; a link already right is left alone.
 */
export function rewriteMovedLinks(
  content: string,
  moves: PathMove[],
  before: string[],
  after: string[],
): { content: string; count: number } {
  const destinations = new Map(moves.map((move) => [linkKey(move.from), move.to]));
  const basenameCounts = new Map<string, number>();
  for (const notePath of after) {
    const base = linkKey(notePath).split("/").pop() ?? "";
    basenameCounts.set(base, (basenameCounts.get(base) ?? 0) + 1);
  }

  let count = 0;
  const lineEnding = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/).map((line) => {
    let rewritten = line;
    // Right to left, so each replacement leaves earlier offsets valid.
    for (const link of parseWikiLinks(line).reverse()) {
      const resolved = resolveWikiTarget(link.target, before);
      const destination = resolved === undefined ? undefined : destinations.get(linkKey(resolved));
      if (destination === undefined) continue;

      const fullPath = destination.replace(/\.md$/, "");
      const base = fullPath.split("/").pop() ?? fullPath;
      const keepBare = !link.target.includes("/") && basenameCounts.get(base.toLowerCase()) === 1;
      const target = keepBare ? base : fullPath;
      if (target === link.target.trim()) continue;

      const embed = link.fullMatch.startsWith("!") ? "!" : "";
      const replacement = `${embed}[[${target}${link.fragment !== undefined ? `#${link.fragment}` : ""}${link.alias !== undefined ? `|${link.alias}` : ""}]]`;
      rewritten = rewritten.slice(0, link.start) + replacement + rewritten.slice(link.end);
      count += 1;
    }
    return rewritten;
  });

  return count === 0 ? { content, count } : { content: lines.join(lineEnding), count };
}
