// Pulls the embedded example data (and optionally the code) out of a built page.
// Mostly useful for old published pages that saved edits into their own HTML;
// the current app keeps trees in IndexedDB, so use Export JSON there instead.
//   node scripts/pull.mjs path/to/index.html          -> updates data/example.json
//   node scripts/pull.mjs path/to/index.html --code   -> also updates src/main.js and src/styles.css
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [file, flag] = process.argv.slice(2);
if (!file) { console.error('Usage: node scripts/pull.mjs <page.html> [--code]'); process.exit(1); }
const html = readFileSync(file, 'utf8');
const pick = (re, label) => { const m = html.match(re); if (!m) throw new Error(`Could not find ${label} in ${file}`); return m[1]; };

const data = JSON.parse(pick(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/, 'the data block'));
writeFileSync(join(root, 'data/example.json'), JSON.stringify(data, null, 2) + '\n');
console.log(`data/example.json updated (${data.nodes.length} nodes)`);

if (flag === '--code') {
  writeFileSync(join(root, 'src/main.js'), pick(/<script id="main">([\s\S]*?)<\/script>/, 'the main script'));
  writeFileSync(join(root, 'src/styles.css'), pick(/<style id="css">([\s\S]*?)<\/style>/, 'the stylesheet'));
  console.log('src/main.js and src/styles.css updated');
}
