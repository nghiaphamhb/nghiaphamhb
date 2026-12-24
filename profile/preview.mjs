// Local preview: README.md in light and dark at the width GitHub gives a profile README.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const root = new URL('../', import.meta.url);
const port = Number(process.env.PORT) || 4173;

const page = (readme) => {
  const only = (mode) => readme.replace(new RegExp(`<source media="\\(prefers-color-scheme: ${mode === 'dark' ? 'light' : 'dark'}\\)"[^>]*>`, 'g'), '')
    .replace(/media="\(prefers-color-scheme: \w+\)"/g, 'media="all"');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>README preview</title>
<style>
body{margin:0;display:flex;flex-wrap:wrap;font:16px/1.5 -apple-system,"Segoe UI",sans-serif}
section{flex:1 0 910px;padding:32px 0}
article{width:846px;margin:auto}
h1{font-size:16px}p{margin:0 0 16px}img{max-width:100%;box-sizing:content-box}
.light{background:#fff;color:#1f2328}.dark{background:#0d1117;color:#f0f6fc}
</style>
<section class="light"><article><h1>Light</h1>${only('light')}</article></section>
<section class="dark"><article><h1>Dark</h1>${only('dark')}</article></section></html>`;
};

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  try {
    if (pathname === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(page(await readFile(new URL('README.md', root), 'utf8')));
    }
    const card = pathname.match(/^\/profile\/cards\/([\w-]+\.svg)$/);
    if (card) {
      const svg = await readFile(new URL(`profile/cards/${card[1]}`, root));
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('Cache-Control', 'no-store');
      return res.end(svg);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(err);
  }
  res.statusCode = 404;
  res.end('Not found');
}).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`));
