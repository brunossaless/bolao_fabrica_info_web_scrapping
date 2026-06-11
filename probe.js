// probe.js — diagnóstico: lista TODOS os cards com input (texto + nº de inputs + botões)
import { chromium } from 'playwright';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROFILE = join(__dirname, 'profile');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ctx = await chromium.launchPersistentContext(PROFILE, { headless: true, viewport: { width: 1440, height: 900 } });
const page = ctx.pages()[0] || (await ctx.newPage());
await page.goto('https://bolaocopa.fabricainfo.com/dashboard', { waitUntil: 'domcontentloaded' });
await sleep(3000);
for (let i = 0; i < 30; i++) { await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await sleep(300); }
await page.evaluate(() => window.scrollTo(0, 0));

const info = await page.evaluate(() => {
  const cards = [...document.querySelectorAll('div.rounded-xl.bg-card')].filter((c) => c.querySelectorAll('input').length > 0);
  return cards.map((c, i) => {
    const btns = [...c.querySelectorAll('button')].map((b) => (b.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    return {
      i,
      nInputs: c.querySelectorAll('input').length,
      btns,
      text: (c.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 90),
    };
  });
});
console.log('TOTAL cards com input:', info.length);
for (const c of info) console.log(`[${c.i}] in=${c.nInputs} btns=${JSON.stringify(c.btns)} | ${c.text}`);

// Também: quantos botões "Salvar palpite" e quantos cards de jogo (com "×")
const counts = await page.evaluate(() => {
  const all = [...document.querySelectorAll('div.rounded-xl.bg-card')];
  const withX = all.filter((c) => /×/.test(c.innerText || ''));
  return { totalCards: all.length, withX: withX.length };
});
console.log('cards totais:', counts.totalCards, '| cards com "×":', counts.withX);

await ctx.close();
