/**
 * Wiki-link parsing and rewriting utilities.
 * Pure functions — no filesystem access.
 */

import type { TrashEntry } from "@ascend/shared";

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

/**
 * Resolve a wiki link target to a note path using the same logic as the indexer.
 * Returns the resolved note path or undefined if not found.
 */
export function resolveWikiTarget(rawTarget: string, notePaths: string[]): string | undefined {
  const target = rawTarget.trim().toLowerCase().replace(/\.md$/, '');
  
  for (const notePath of notePaths) {
    const normalizedPath = notePath.toLowerCase().replace(/\.md$/, '');
    if (normalizedPath === target) return notePath;
  }
  
  const baseName = target.split('/').pop() || target;
  const candidates = notePaths.filter(p => {
    const base = p.toLowerCase().replace(/\.md$/, '').split('/').pop();
    return base === baseName;
  });
  
  if (candidates.length === 1) return candidates[0];
  
  return undefined;
}
/**
 * Rewrite wiki links in content that point to `fromPath` to point to `toPath`.
 * Preserves #fragment, #^block, and |alias suffixes.
 * Keeps basename form if unambiguous, otherwise uses path form.
 * Preserves original line endings.
 */
export function rewriteLinks(
  content: string,
  options: {
    from: string;
    to: string;
    notePaths: string[];
  }
): string {
  const { from, to, notePaths } = options;
  const fromNormalized = from.toLowerCase().replace(/\.md$/, '');
  const toNormalized = to.toLowerCase().replace(/\.md$/, '');
  const toBaseName = to.split('/').pop()?.replace(/\.md$/, '') || '';
  
  const toBaseCandidates = notePaths.filter(p => {
    const base = p.toLowerCase().replace(/\.md$/, '').split('/').pop();
    return base === toBaseName;
  });
  const useBasename = toBaseCandidates.length === 1;
  
  const lines = content.split(/\r?\n/);
  const lineEnding = content.includes('\r\n') ? '\r\n' : '\n';
  let modified = false;
  const newLines = lines.map(line => {
    const links = parseWikiLinks(line);
    if (links.length === 0) return line;
    
    let newLine = line;
    let offset = 0;
    
    for (const link of links) {
      const resolved = resolveWikiTarget(link.target, notePaths);
      if (!resolved || resolved.toLowerCase().replace(/\.md$/, '') !== fromNormalized) {
        continue;
      }
      
      let newTarget: string;
      if (useBasename) {
        newTarget = toBaseName;
      } else {
        newTarget = to.replace(/\.md$/, '');
      }
      
      let newLink = `[[${newTarget}`;
      if (link.fragment) newLink += `#${link.fragment}`;
      if (link.alias) newLink += `|${link.alias}`;
      newLink += ']]';
      
      const adjustedStart = link.start - offset;
      const adjustedEnd = link.end - offset;
      newLine = newLine.slice(0, adjustedStart) + newLink + newLine.slice(adjustedEnd);
      offset += link.fullMatch.length - newLink.length;
      modified = true;
    }
    
    return newLine;
  });
  
  if (!modified) return content;
  return newLines.join(lineEnding) + (content.endsWith(lineEnding) ? lineEnding : '');
}

/**
 * Rewrite links across multiple files for a folder move.
 * Returns array of { path, count } for files that were modified.
 */
export function rewriteLinksForMove(
  files: Map<string, string>,
  fromPath: string,
  toPath: string
): Array<{ path: string; count: number }> {
  const notePaths = Array.from(files.keys());
  const results: Array<{ path: string; count: number }> = [];
  
  for (const [path, content] of files) {
    const newContent = rewriteLinks(content, {
      from: fromPath,
      to: toPath,
      notePaths,
    });
    
    if (newContent !== content) {
      files.set(path, newContent);
      const oldLinks = parseWikiLinks(content).filter(l => 
        resolveWikiTarget(l.target, notePaths)?.toLowerCase().replace(/\.md$/, '') === fromPath.toLowerCase().replace(/\.md$/, '')
      );
      results.push({ path, count: oldLinks.length });
    }
  }
  
  return results;
}
