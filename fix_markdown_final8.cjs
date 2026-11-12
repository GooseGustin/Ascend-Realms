const fs = require('fs');

const content = fs.readFileSync('c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/app/src/panels/markdown.ts', 'utf8');

// Use a regex that matches the inline function more flexibly
const inlineRegex = /function inline\(text: string\): string \{[\s\S]*?^\}/m;

const newInline = 'const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);\n\n' +
'function inline(text: string): string {\n' +
'  return text\n' +
'    .replace(/\\$([^$\\n]+)\\$/g, (_, math: string) => renderMath(math, false))\n' +
'    .replace(/`([^`]+)`/g, \'<code class="asc-code">$1</code>\')\n' +
'    .replace(/\\*\\*([^\\*]+)\\*\\*/g, "<strong>$1</strong>")\n' +
'    .replace(/(^|[^*])\\*([^*])\\*/g, "$1<em>$2</em>")\n' +
'    .replace(/~~([^~]+)~~/g, "<del>$1</del>")\n' +
'    .replace(\n' +
'      /\\\[\\[([^\\]]+)(?:\\|([^\\]]+))?\\]\\]/g,\n' +
'      (_, target: string, label?: string) => `<span class="asc-wikilink">${label ?? target}</span>`,\n' +
'    )\n' +
'    .replace(\n' +
'      /\\[([^\\]]+)\\]\\(([^)]+)\\)/g,\n' +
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

if (content.match(inlineRegex)) {
  const newContent = content.replace(/function inline\(text: string\): string \{[\s\S]*?^\}/m, newInline);
  fs.writeFileSync('c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/app/src/panels/markdown.ts', newContent);
  console.log('Fixed!');
} else {
  console.log('Pattern not found');
}