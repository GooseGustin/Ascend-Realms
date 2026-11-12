const fs = require('fs');

const content = fs.readFileSync('c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/app/src/panels/markdown.ts', 'utf8');

const oldInline = `function inline(text: string): string {
  return text
    .replace(/\\$([^$\\n]+)\\$/g, (_, math: string) => renderMath(math, false))
    .replace(/\`([^\`]+)\`/g, '<code class="asc-code">$1</code>')
    .replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\\*([^*])\\*/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(
      /\\[\\[([^\\]]+)(?:\\|([^\\]]+))?\\]\\]/g,
      (_, target: string, label?: string) => \`<span class="asc-wikilink">${label ?? target}</span>\`,
    )
    .replace(
      /\\[([^\\]]+)\\]\\(([^)]+)\\)/g,
      '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>',
    )
    .replace(/(^|\\s)(#[A-Za-z][\\w/-]*)/g, '$1<span class="asc-tag">$2</span>');
}`;

const newInline = `const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function inline(text: string): string {
  return text
    .replace(/\\$([^$\\n]+)\\$/g, (_, math: string) => renderMath(math, false))
    .replace(/\`([^\`]+)\`/g, '<code class="asc-code">$1</code>')
    .replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\\*([^*]+)\\*/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(
      /\\[\\[([^\\]]+)(?:\\|([^\\]]+))?\\]\\]/g,
      (_, target: string, label?: string) => \`<span class="asc-wikilink">${label ?? target}</span>\`,
    )
    .replace(
      /\\[([^\\]]+)\\]\\(([^)]+)\\)/g,
      (_, text: string, href: string) => {
        try {
          const url = new URL(href, "http://dummy");
          if (!SAFE_PROTOCOLS.has(url.protocol)) return text;
        } catch {
          return text;
        }
        return \`<a href="${href}" target="_blank" rel="noreferrer noopener">${text}</a>\`;
      },
    )
    .replace(/(^|\\s)(#[A-Za-z][\\w/-]*)/g, '$1<span class="asc-tag">$2</span>');
}`;

if (content.includes(oldInline)) {
  const newContent = content.replace(oldInline, newInline);
  fs.writeFileSync('c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/app/src/panels/markdown.ts', newContent);
  console.log('Fixed!');
} else {
  console.log('Pattern not found');
}