// Builds dist/index.html: one self-contained static file. data/example.json is
// embedded as the optional example tree; it is only added when the user asks.
// Usage: node scripts/build.mjs [--watch] [--serve] [--port 5173]
import { readFileSync, writeFileSync, mkdirSync, watch, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkData } from './check.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]) || Number(process.env.PORT) || 5173;

export function build() {
  const js = readFileSync(join(root, 'src/main.js'), 'utf8');
  // The design system comes first (design/README.md); src/styles.css only adds what the app alone needs.
  const system = ['design/tokens.css', 'design/trailnote.css'].map((f) => readFileSync(join(root, f), 'utf8')).join('\n');
  const css = system + '\n' + readFileSync(join(root, 'src/styles.css'), 'utf8');
  const data = JSON.parse(readFileSync(join(root, 'data/example.json'), 'utf8'));

  if (/<\/script/i.test(js)) throw new Error('src/main.js must not contain a literal "</script" (split it, as CLOSE_S does).');
  if (/<\/style/i.test(css)) throw new Error('src/styles.css and design/*.css must not contain "</style".');

  const head = '<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<title>Hilbase</title>\n' +
    // the icon is inline, so the app opened as a file still fetches nothing
    `<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%237b68ee'/%3E%3Cstop offset='1' stop-color='%235b47d6'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='32' height='32' rx='8' fill='url(%23g)'/%3E%3Cg fill='white'%3E%3Ccircle cx='9' cy='24' r='2.5' opacity='.6'/%3E%3Ccircle cx='14' cy='16' r='2.7' opacity='.8'/%3E%3Ccircle cx='22.5' cy='9.5' r='3.9'/%3E%3C/g%3E%3C/svg%3E">\n` +
    '<link rel="preconnect" href="https://fonts.googleapis.com">\n<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n' +
    '<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">\n';

  const problems = checkData(data);
  problems.forEach((p) => console.warn('  data warning:', p));

  const json = JSON.stringify(data, null, 1).replace(/</g, '\\u003c');
  const html = '<!doctype html>\n<html lang="en">\n<head>\n' + head +
    '<style id="css">' + css + '</style>\n</head>\n<body class="tn">\n<div id="app"></div>\n' +
    '<script type="application/json" id="data">' + json + '</script>\n' +
    '<script id="main">' + js + '</script>\n</body>\n</html>\n';

  mkdirSync(join(root, 'dist'), { recursive: true });
  writeFileSync(join(root, 'dist/index.html'), html);
  console.log(`Built dist/index.html (${(html.length / 1024).toFixed(1)} kB, example “${data.title}”: ${data.nodes.length} nodes, ${data.links.length} connections)`);
}

function safeBuild() { try { build(); } catch (e) { console.error('Build failed:', e.message); } }

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('build.mjs')) {
  safeBuild();
  if (args.includes('--watch')) {
    let t;
    for (const dir of ['src', 'data', 'design']) {
      watch(join(root, dir), () => { clearTimeout(t); t = setTimeout(safeBuild, 120); });
    }
    console.log('Watching src/, data/ and design/ for changes...');
  }
  if (args.includes('--serve')) {
    createServer((req, res) => {
      const file = join(root, 'dist/index.html');
      if (!existsSync(file)) { res.writeHead(500); res.end('Build first'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(readFileSync(file));
    }).listen(port, () => console.log(`Serving on http://localhost:${port}  (add #tree or #route to pick a view)`));
  }
}
