// Turns design/tokens.json (the single source of the design system's values) into design/tokens.css:
// one CSS custom property per token, and one `font` shorthand per text style (--type-<name>).
// usage: node scripts/tokens-css.mjs   (also run by the design system's own check)
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const t = JSON.parse(readFileSync(join(root, 'design/tokens.json'), 'utf8'));
const first = t.color.themes[0].id;
const val = (v) => (typeof v === 'string' ? v : v[first]);
const lines = [];
const group = (title, list) => { lines.push(`  /* ${title} */`); for (const x of list) lines.push(`  --${x.name}: ${val(x.value)};`); };

group('colour', t.color.tokens);
lines.push('  /* type families */');
for (const [k, v] of Object.entries(t.type.families)) lines.push(`  --font-${k}: ${v};`);
lines.push('  /* text styles: use as font: var(--type-body); letter-spacing: var(--type-body-ls) */');
for (const g of t.type.groups) for (const s of g.styles) {
  const fam = `var(--font-${s.family || g.family})`;
  lines.push(`  --type-${s.name}: ${s.fontWeight} ${s.fontSize}/${s.lineHeight} ${fam};`);
  lines.push(`  --type-${s.name}-ls: ${s.letterSpacing || 'normal'};`);
}
for (const fam of ['spacing', 'radius', 'shadow', 'size', 'zIndex']) if (t[fam]) group(fam, t[fam].tokens);

const css = `/* Hilbase design system tokens: generated from design/tokens.json by scripts/tokens-css.mjs. Do not edit by hand. */\n:root {\n${lines.join('\n')}\n}\n`;
writeFileSync(join(root, 'design/tokens.css'), css);
console.log(`design/tokens.css: ${lines.filter((l) => l.startsWith('  --')).length} properties`);
