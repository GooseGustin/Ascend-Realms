const fs = require('fs');

const content = fs.readFileSync('c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/app/src/panels/markdown.ts', 'utf8');

// The exact old inline function text as it appears in the file
const oldInline = 'function inline(text: string): string {\n' +
'  return text\n' +
'    .replace(/\\$([^$\\n]+)\\$/g, (_, math: string) => renderMath(math, false))\n' +
'    .replace(/`([^`]+)`/g, \'<code class="asc-code">$1</code>\')\n' +
'    .replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>")\n' +
'    .replace(/(^|[^*])\\*([^*])\\*/g, "$1<em>$2</em>")\n' +
'    .replace(/~~([^~]+)~~/g, "<del>$1</del>")\n' +
'    .replace(\n' +
'      /\\\\[\\[([^\\]]+)(?:\\|([^\\]]+))?\\]\\]/g,\n' +
'      (_, target: string, label?: string) => `<span class="asc-wikilink">${label ?? target}</span>`,\n' +
'    )\n' +
'    .replace(\n' +
'      /\\\\[([^\\]]+)\\]\\(([^)]+)\\)/g,\n' +
'      \'<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>\',\n' +
'    )\n' +
'    .replace(/(^|\\s)(#[A-Za-z][\\w/-]*)/g, \'$1<span class="asc-tag">$2</span>\');\n' +
'}';

const newInline = 'const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);\n\n' +
'function inline(text: string): string {\n' +
'  return text\n' +
'    .replace(/\\$([^$\\n]+)\\$/g, (_, math: string) => renderMath(math, false))\n' +
'    .replace(/`([^`]+)`/g, \'<code class="asc-code">$1</code>\')\n' +
'    .replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>")\n' +
'    .replace(/(^|[^*])\\*([^*])\\*/g, "$1<em>$2</em>")\n' +
'    .replace(/~~([^~]+)~~/g, "<del>$1</del>")\n' +
'    .replace(\n' +
'      /\\[\\[([^\\]]+)(?:\\|([^\\]]+))?\\]\\]/g,\n' +
'      (_, target: string, label?: string) => `<span class="asc-wikilink">${label ?? target}</span>`,' +
'    )\n' +
'    .replace(\n' +
'      /\\\\[([^\\]]+)\\]\\(([^)]+)\\)/g,\n' +
'      (_, text: string, href: string) => {\n' +
'        try {\n' +
'          const url = new URL(href, "http://dummy");\n' +
'          if (!SAFE_PROTOCOLS.has(url.protocol)) return text;\n' +
'        } catch {\n' +
'          return text;\n' +
'        }\n' +
'        return `<a href="${href}" target="_blank" rel="noreferrer noopener">${text}</a>`;\n' +
'      },\n' +
'    )\n' +
'    .replace(/(^|\\s)(#[A-Za-z][\\w/-]*)/g, \'$1<span class="asc-tag">$2</span>\');\n' +
'}';

if (content.includes(oldInline)) {
  const newContent = content.replace(oldInline, newInline);
  fs.writeFileSync('c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/app/src/panels/markdown.ts', newContent);
  console.log('Fixed!');
} else {
  console.log('Pattern not found');
  // Debug: show what we're looking for
  const idx = content.indexOf('function inline(text: string): string {');
  if (idx >= 0) {
    console.log('Found at:', idx);
    console.log('First 500 chars:', content.slice(idx, idx + 500));
  }
}