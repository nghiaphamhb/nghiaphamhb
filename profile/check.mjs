// Checks that every card is a valid, self-contained SVG and that README.md only points to cards that exist.
import { access, readFile, readdir } from 'node:fs/promises';
import { SaxesParser } from 'saxes';
import sharp from 'sharp';

const root = new URL('../', import.meta.url);
const cards = new URL('profile/cards/', root);
const files = (await readdir(cards)).filter((f) => f.endsWith('.svg'));

const results = await Promise.all(
  files.map(async (file) => {
    const problems = [];
    const svg = await readFile(new URL(file, cards), 'utf8');
    const parser = new SaxesParser({ xmlns: true });
    parser.on('error', (e) => problems.push(e.message));
    parser.write(svg).close();
    if (/<script|\son\w+=|<foreignObject|:hover/i.test(svg)) problems.push('contains script or hover');
    if (/(?:href|src)="|url\((?!data:|#)|@import/.test(svg)) problems.push('points to an outside file');
    if (!svg.includes('prefers-reduced-motion')) problems.push('no reduced motion rule');
    await sharp(Buffer.from(svg)).png().toBuffer().catch((e) => problems.push(e.message));
    return { file, problems, kb: Math.round(svg.length / 1024) };
  }),
);

const readme = await readFile(new URL('README.md', root), 'utf8');
for (const [, src] of readme.matchAll(/(?:src|srcset)="([^"]+)"/g)) {
  await access(new URL(src, root)).catch(() => results.push({ file: src, problems: ['missing, but used in README.md'], kb: 0 }));
}

for (const { file, problems, kb } of results) console.log(problems.length ? 'FAIL' : 'ok  ', file, `${kb} KB`, problems.join('; '));
const failed = results.filter((r) => r.problems.length).length;
console.log(`${files.length} cards checked, ${failed} with problems.`);
process.exitCode = failed || !files.length ? 1 : 0;
