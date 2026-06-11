// dump.js — Etapa 1: abre o Chromium (perfil persistente), espera você logar UMA vez,
// rola a página pra carregar todos os grupos e salva o HTML real do dashboard
// para eu acertar os seletores do scraper final.
import { chromium } from 'playwright';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { writeFileSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROFILE = join(__dirname, 'profile');
const URL = 'https://bolaocopa.fabricainfo.com/dashboard';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log('▶ Abrindo Chromium com perfil persistente em:', PROFILE);
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: false,
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  console.log('▶ Navegando para o dashboard…');
  try {
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  } catch (e) {
    console.log('  (aviso na navegação inicial, seguindo mesmo assim):', e.message);
  }

  console.log('\n==================================================================');
  console.log('  >>> FAÇA O LOGIN NA JANELA DO CHROMIUM QUE ABRIU <<<');
  console.log('  Vou checar a cada 10s e seguir sozinho quando os jogos aparecerem.');
  console.log('==================================================================\n');

  // Polling manual com diagnóstico (até 10 min). Detecta a tela logada por
  // texto "Salvar palpite" OU presença de inputs de placar.
  const deadline = Date.now() + 10 * 60 * 1000;
  let loggedIn = false;
  while (Date.now() < deadline) {
    let url = '(?)', probe = { txt: false, inputs: 0, len: 0 };
    try {
      url = page.url();
      probe = await page.evaluate(() => ({
        txt: /Salvar palpite/i.test(document.body?.innerText || ''),
        inputs: document.querySelectorAll('input').length,
        len: (document.body?.innerText || '').length,
      }));
    } catch (e) {
      probe.err = e.message;
    }
    const left = Math.round((deadline - Date.now()) / 1000);
    console.log(`  [${left}s restantes] url=${url} | salvarPalpite=${probe.txt} | inputs=${probe.inputs} | textoLen=${probe.len}${probe.err ? ' | err=' + probe.err : ''}`);
    if (probe.txt || probe.inputs >= 2) { loggedIn = true; break; }
    await sleep(10000);
  }

  if (!loggedIn) {
    console.error('✖ Não detectei a tela de palpites. Faça login na janela e rode `npm run dump` de novo.');
    await ctx.close();
    process.exit(1);
  }

  console.log('✔ Logado / dashboard carregado. Rolando para carregar todos os grupos…');

  // Rola até o fim repetidamente até parar de crescer (lazy-load / grupos).
  let lastH = 0, lastBtns = 0, stable = 0;
  for (let i = 0; i < 40 && stable < 3; i++) {
    const { h, btns } = await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
      return {
        h: document.body.scrollHeight,
        btns: document.querySelectorAll('button, [role="button"]').length,
      };
    });
    if (h === lastH && btns === lastBtns) stable++;
    else stable = 0;
    lastH = h; lastBtns = btns;
    await sleep(700);
  }
  await page.evaluate(() => window.scrollTo(0, 0));

  // Salva HTML e screenshot
  const html = await page.content();
  writeFileSync(join(__dirname, 'dashboard.html'), html);
  await page.screenshot({ path: join(__dirname, 'dashboard.png'), fullPage: true });

  // Dump estrutural heurístico: localizar inputs numéricos e seus rótulos próximos.
  const probe = await page.evaluate(() => {
    const out = { totalInputs: 0, numberInputs: 0, saveButtons: 0, sample: [] };
    const inputs = [...document.querySelectorAll('input')];
    out.totalInputs = inputs.length;
    out.numberInputs = inputs.filter(
      (i) => i.type === 'number' || i.inputMode === 'numeric' || i.getAttribute('role') === 'spinbutton'
    ).length;
    out.saveButtons = [...document.querySelectorAll('button, [role="button"]')].filter((b) =>
      /Salvar palpite/i.test(b.textContent || '')
    ).length;
    // pega uns 3 cartões: sobe na árvore a partir de um botão "Salvar palpite"
    const btns = [...document.querySelectorAll('button, [role="button"]')].filter((b) =>
      /Salvar palpite/i.test(b.textContent || '')
    );
    for (const b of btns.slice(0, 3)) {
      let card = b;
      for (let up = 0; up < 6; up++) {
        if (card.parentElement && card.parentElement.querySelectorAll('input').length >= 2) {
          card = card.parentElement;
          break;
        }
        card = card.parentElement || card;
      }
      out.sample.push({
        cardTag: card.tagName,
        cardClass: card.className,
        text: (card.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 160),
        inputsInside: card.querySelectorAll('input').length,
      });
    }
    return out;
  });

  console.log('\n--- SONDAGEM DO DOM ---');
  console.log(JSON.stringify(probe, null, 2));
  console.log('\n✔ Salvos: dashboard.html  e  dashboard.png');
  console.log('▶ Sessão salva no perfil. Pode fechar — o scraper final reusa esse login.');

  await sleep(1500);
  await ctx.close();
}

main().catch((e) => {
  console.error('Erro:', e);
  process.exit(1);
});
