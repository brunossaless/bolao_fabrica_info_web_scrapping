// run.js — Scraper do Bolão Copa 2026.
// Faz auto-login (perfil persistente), lê todos os jogos, calcula o placar
// estatístico (Elo + Poisson) de cada um, preenche e salva o palpite,
// e gera um relatório de análise (analise.md / analise.json).
//
// Uso:
//   node run.js                 -> roda e SALVA todos os palpites (headed)
//   node run.js --dry-run       -> só analisa e mostra, NÃO salva (validação)
//   node run.js --headless      -> sem janela visível
//   node run.js --limit 3       -> processa apenas os 3 primeiros jogos (teste)
//   node run.js --force         -> sobrescreve palpites já preenchidos
import { chromium } from 'playwright';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { readFileSync, writeFileSync } from 'fs';
import { predictMatch, analysisLine } from './model.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROFILE = join(__dirname, 'profile');
const URL = 'https://bolaocopa.fabricainfo.com/dashboard';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const HEADLESS = args.includes('--headless');
// --update / --force: também sobrescreve os jogos que JÁ têm palpite ("Atualizar palpite")
const FORCE = args.includes('--force') || args.includes('--update');
const LIMIT = (() => {
  const i = args.indexOf('--limit');
  return i >= 0 ? parseInt(args[i + 1], 10) : Infinity;
})();

// Seletor dos cartões de jogo (classe estável do card, independente do botão).
const CARD_SEL = 'div.rounded-xl.bg-card';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadCreds() {
  try {
    return JSON.parse(readFileSync(join(__dirname, 'credentials.json'), 'utf-8'));
  } catch {
    return null;
  }
}

// É um card de jogo? (tem o separador "×" e um botão de palpite)
function isMatchCard(text) {
  return /×/.test(text || '') && /(salvar|atualizar) palpite/i.test(text || '');
}
// Esse jogo já tinha palpite salvo? (botão "Atualizar palpite")
function alreadyHasGuess(text) {
  return /atualizar palpite/i.test(text || '');
}

// Extrai os dois nomes de seleção do texto do card.
function parseTeams(raw) {
  let t = (raw || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/\d{1,2}\/\d{1,2}(\s*,?\s*\d{1,2}:\d{2})?/g, ' '); // data/hora
  t = t.replace(/salvar palpite|atualizar palpite|palpite salvo|\b(salvar|atualizar|palpite)\b/gi, ' '); // botão
  t = t.replace(/\s+/g, ' ').trim();
  const parts = t.split(/\s*[×✕]\s*/).map((s) => s.trim()).filter(Boolean); // separa no "×"
  return parts;
}

function parseDate(raw) {
  const m = (raw || '').match(/\d{1,2}\/\d{1,2}\s*,?\s*\d{1,2}:\d{2}/);
  return m ? m[0].replace(/\s*,?\s*/, ', ') : '';
}

async function ensureLoggedIn(page) {
  console.log('▶ Navegando para o dashboard…');
  try {
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  } catch (e) {
    console.log('  (aviso na navegação):', e.message);
  }
  await sleep(2500);

  // Já logado? (botões de palpite presentes — "Salvar" OU "Atualizar")
  const palpiteBtns = await page.getByText(/(salvar|atualizar) palpite/i).count().catch(() => 0);
  if (palpiteBtns > 0) {
    console.log(`✔ Já logado (sessão do perfil). ${palpiteBtns} botões de palpite detectados.`);
    return true;
  }

  // Precisa logar?
  const pwField = page.locator('input[type="password"]');
  let needLogin = (await pwField.count()) > 0 || /\/auth|\/login/i.test(page.url());
  if (!needLogin) {
    console.log('  Sem botões e sem campo de senha — aguardando render…');
    await sleep(3000);
    const again = await page.getByText(/(salvar|atualizar) palpite/i).count().catch(() => 0);
    if (again > 0) {
      console.log(`✔ Já logado. ${again} botões de palpite detectados.`);
      return true;
    }
    needLogin = (await pwField.count()) > 0 || /\/auth|\/login/i.test(page.url());
  }

  const creds = loadCreds();
  if (!creds) {
    console.error('✖ Sem credentials.json e não está logado. Crie o arquivo com {email,password} ou rode `npm run dump` e logue na mão.');
    return false;
  }

  console.log('▶ Fazendo login automático…');
  if ((await pwField.count()) === 0) {
    // talvez precise ir pra rota de auth
    await page.goto('https://bolaocopa.fabricainfo.com/auth', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await sleep(2000);
  }
  const email = page.locator('input[type="email"], input[name*="email" i], input[type="text"]').first();
  const pw = page.locator('input[type="password"]').first();
  await email.fill(creds.email);
  await pw.fill(creds.password);
  // botão de submit
  const submit = page
    .getByRole('button', { name: /entrar|login|acessar|sign in|conectar/i })
    .first();
  if ((await submit.count()) > 0) await submit.click().catch(() => {});
  else await pw.press('Enter');

  // espera o dashboard
  await page.waitForURL(/\/dashboard/i, { timeout: 30000 }).catch(() => {});
  await page.waitForFunction(() => /(salvar|atualizar) palpite/i.test(document.body?.innerText || ''), { timeout: 30000 }).catch(() => {});
  const ok = (await page.getByText(/(salvar|atualizar) palpite/i).count().catch(() => 0)) > 0;
  console.log(ok ? '✔ Login OK.' : '✖ Login não confirmado.');
  return ok;
}

async function scrollAll(page) {
  console.log('▶ Rolando para carregar todos os jogos…');
  let lastH = 0, stable = 0;
  for (let i = 0; i < 50 && stable < 3; i++) {
    const h = await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
      return document.body.scrollHeight;
    });
    if (h === lastH) stable++; else stable = 0;
    lastH = h;
    await sleep(500);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
}

async function main() {
  console.log(`\n=== Bolão Palpites ===  modo: ${DRY ? 'DRY-RUN (não salva)' : 'SALVAR'}${FORCE ? ' +force' : ''}${HEADLESS ? ' (headless)' : ''}\n`);
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: HEADLESS,
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  if (!(await ensureLoggedIn(page))) {
    await ctx.close();
    process.exit(1);
  }
  await scrollAll(page);

  // Cards que contêm inputs (jogos).
  const cards = page.locator(CARD_SEL).filter({ has: page.locator('input') });
  const total = await cards.count();
  console.log(`\n▶ ${total} cartões de jogo encontrados.\n`);

  const results = [];
  const n = Math.min(total, LIMIT);
  for (let i = 0; i < n; i++) {
    const card = cards.nth(i);
    const text = await card.innerText().catch(() => '');
    if (!isMatchCard(text)) continue; // não é card de jogo

    let teams = parseTeams(text);
    // fallback: alt das bandeiras
    if (teams.length !== 2) {
      const alts = await card.locator('img').evaluateAll((els) => els.map((e) => e.alt).filter(Boolean)).catch(() => []);
      if (alts.length >= 2) teams = [alts[0], alts[1]];
    }
    if (teams.length !== 2) {
      console.log(`  [${i}] ✖ não consegui ler os times. texto="${text.replace(/\n/g, ' ').slice(0, 80)}"`);
      continue;
    }
    const [home, away] = teams;
    const date = parseDate(text);

    const inputs = card.locator('input');
    const nIn = await inputs.count();
    const homeInput = inputs.nth(0);
    const awayInput = inputs.nth(1);
    const curHome = await homeInput.inputValue().catch(() => '');
    const curAway = await awayInput.inputValue().catch(() => '');
    const editable = await homeInput.isEditable().catch(() => false);
    const jaTinha = alreadyHasGuess(text) || curHome !== '' || curAway !== '';

    const pred = predictMatch(home, away);
    const rec = {
      idx: i, date, home, away, nInputs: nIn,
      atual: curHome || curAway ? `${curHome || '-'}-${curAway || '-'}` : '',
      homeElo: pred.home.elo, awayElo: pred.away.elo,
      homeFound: pred.home.found, awayFound: pred.away.found,
      diffElo: pred.diffElo,
      placar: pred.placar, score: pred.score,
      probHome: pred.probHome, probDraw: pred.probDraw, probAway: pred.probAway,
      expGoalsHome: pred.expGoalsHome, expGoalsAway: pred.expGoalsAway,
      topScores: pred.topScores,
      editavel: editable,
      acao: '',
    };

    console.log(`  [${i}] ${date}  ${analysisLine(pred)}`);

    if (!DRY) {
      if (!editable) {
        rec.acao = 'pulado (fechado/não editável)';
        console.log(`        ↳ ⏭  ${rec.acao}`);
      } else if (curHome === String(pred.score.home) && curAway === String(pred.score.away)) {
        rec.acao = 'já estava igual (sem salvar)';
        console.log(`        ↳ ✓ ${rec.acao}`);
      } else if (jaTinha && !FORCE) {
        rec.acao = `pulado (já tinha palpite ${curHome}-${curAway}; use --update p/ sobrescrever)`;
        console.log(`        ↳ ⏭  ${rec.acao}`);
      } else {
        try {
          await homeInput.fill(String(pred.score.home));
          await awayInput.fill(String(pred.score.away));
          // confere o que ficou no input
          const vh = await homeInput.inputValue();
          const va = await awayInput.inputValue();
          // clica o botão de palpite do próprio card (Salvar ou Atualizar)
          const btn = card.getByRole('button', { name: /(salvar|atualizar) palpite/i }).first();
          if ((await btn.count()) === 0) {
            await card.locator('button').first().click();
          } else {
            await btn.click();
          }
          await sleep(900);
          rec.acao = `${jaTinha ? 'atualizado' : 'salvo'} ${vh}-${va}`;
          console.log(`        ↳ 💾 ${rec.acao}`);
        } catch (e) {
          rec.acao = 'ERRO ao salvar: ' + e.message;
          console.log(`        ↳ ✖ ${rec.acao}`);
        }
      }
    }
    results.push(rec);
  }

  // Relatórios
  writeReports(results);

  const saved = results.filter((r) => /^(salvo|atualizado)/.test(r.acao)).length;
  const missing = results.filter((r) => !r.homeFound || !r.awayFound);
  console.log(`\n=== Resumo === ${results.length} jogos analisados, ${saved} salvos.`);
  if (missing.length) {
    const nomes = new Set();
    for (const r of missing) {
      if (!r.homeFound) nomes.add(r.home);
      if (!r.awayFound) nomes.add(r.away);
    }
    console.log(`⚠ Seleções sem Elo na tabela (usado padrão): ${[...nomes].join(', ')}`);
  }
  console.log('Relatórios: analise.md  e  analise.json');

  await sleep(1200);
  await ctx.close();
}

function writeReports(results) {
  writeFileSync(join(__dirname, 'analise.json'), JSON.stringify(results, null, 2));
  let md = `# Análise estatística — Bolão Copa 2026\n\n`;
  md += `Modelo: Elo (eloratings.net jun/2026) + Poisson. Placar = combinação de maior probabilidade.\n\n`;
  md += `| # | Data | Mandante | Elo | Palpite | Elo | Visitante | V% | E% | D% | λ casa | λ fora | Alternativas | No site | Ação |\n`;
  md += `|---|------|----------|-----|:-------:|-----|-----------|----|----|----|-------|-------|--------------|---------|------|\n`;
  for (const r of results) {
    const alts = (r.topScores || []).map((s) => `${s.placar}(${s.prob}%)`).join(' ');
    md += `| ${r.idx} | ${r.date} | ${r.home}${r.homeFound === false ? ' ⚠' : ''} | ${r.homeElo ?? ''} | **${r.placar}** | ${r.awayElo ?? ''} | ${r.away}${r.awayFound === false ? ' ⚠' : ''} | ${r.probHome} | ${r.probDraw} | ${r.probAway} | ${r.expGoalsHome} | ${r.expGoalsAway} | ${alts} | ${r.atual || '-'} | ${r.acao || '-'} |\n`;
  }
  writeFileSync(join(__dirname, 'analise.md'), md);
}

main().catch((e) => {
  console.error('Erro fatal:', e);
  process.exit(1);
});
