// model.js — Modelo estatístico de previsão de placar.
//
// Método (resumo):
//  1. Cada seleção tem um rating Elo (força). A diferença de Elo é convertida
//     em probabilidade de vitória pela curva logística do Elo (base 10, /400).
//  2. Os gols esperados de cada lado (λ) saem de um modelo de Poisson
//     multiplicativo: o favorito tem λ acima da média e o azarão abaixo,
//     em função da diferença de Elo (parâmetro de sensibilidade BETA).
//  3. O placar do palpite é a combinação (i, j) de MAIOR probabilidade conjunta
//     assumindo dois Poisson independentes (a "moda" do placar exato).
//  4. Também calculamos P(vitória), P(empate), P(derrota) e os placares
//     alternativos mais prováveis, para a análise por jogo.

import { getRating, isHost } from './ratings.js';

// ---- Parâmetros calibrados (escala eloratings.net, futebol de seleções) ----
const AVG_GOALS = 1.35;   // gols médios por seleção por jogo (~2.7 no total)
const BETA = 0.62;        // sensibilidade dos gols à diferença de Elo
const HOST_BONUS = 40;    // bônus de Elo para seleção-sede (mando de campo)
const MAX_GOALS = 9;      // teto do grid de placares (0..9)
const LAMBDA_MIN = 0.18;  // piso de gols esperados (evita 0 absoluto)

function poissonPmf(k, lambda) {
  // P(X=k) = e^-λ · λ^k / k!
  let logp = -lambda + k * Math.log(lambda);
  for (let i = 2; i <= k; i++) logp -= Math.log(i);
  return Math.exp(logp);
}

// Probabilidade de vitória do mandante pela curva logística do Elo.
function eloWinProb(eloH, eloA) {
  return 1 / (1 + Math.pow(10, -(eloH - eloA) / 400));
}

/**
 * Prevê um jogo entre teamHome (esquerda) e teamAway (direita).
 * @returns análise estatística completa do confronto.
 */
export function predictMatch(teamHome, teamAway) {
  const rH = getRating(teamHome);
  const rA = getRating(teamAway);

  // Bônus de mando para seleção-sede (Copa nos EUA/México/Canadá).
  const eloH = rH.elo + (isHost(teamHome) ? HOST_BONUS : 0);
  const eloA = rA.elo + (isHost(teamAway) ? HOST_BONUS : 0);

  const diff = eloH - eloA;
  const winProbElo = eloWinProb(eloH, eloA); // prob. "pura" (sem empate)

  // Gols esperados (Poisson multiplicativo, simétrico na diferença de Elo).
  let lambdaH = AVG_GOALS * Math.exp((BETA * diff) / 400);
  let lambdaA = AVG_GOALS * Math.exp((-BETA * diff) / 400);
  lambdaH = Math.max(LAMBDA_MIN, lambdaH);
  lambdaA = Math.max(LAMBDA_MIN, lambdaA);

  // Distribuição conjunta sobre o grid 0..MAX_GOALS (Poisson independentes).
  const pmfH = [];
  const pmfA = [];
  for (let i = 0; i <= MAX_GOALS; i++) {
    pmfH.push(poissonPmf(i, lambdaH));
    pmfA.push(poissonPmf(i, lambdaA));
  }

  let best = { h: 0, a: 0, p: -1 };
  let pHome = 0, pDraw = 0, pAway = 0;
  const scoreList = [];
  for (let i = 0; i <= MAX_GOALS; i++) {
    for (let j = 0; j <= MAX_GOALS; j++) {
      const p = pmfH[i] * pmfA[j];
      scoreList.push({ h: i, a: j, p });
      if (p > best.p) best = { h: i, a: j, p };
      if (i > j) pHome += p;
      else if (i === j) pDraw += p;
      else pAway += p;
    }
  }

  scoreList.sort((x, y) => y.p - x.p);
  const topScores = scoreList.slice(0, 4).map((s) => ({
    placar: `${s.h}-${s.a}`,
    prob: +(s.p * 100).toFixed(1),
  }));

  return {
    home: { name: teamHome, elo: rH.elo, found: rH.found, fifa: rH.fifa, host: isHost(teamHome) },
    away: { name: teamAway, elo: rA.elo, found: rA.found, fifa: rA.fifa, host: isHost(teamAway) },
    diffElo: diff,
    expGoalsHome: +lambdaH.toFixed(2),
    expGoalsAway: +lambdaA.toFixed(2),
    probHome: +(pHome * 100).toFixed(1),
    probDraw: +(pDraw * 100).toFixed(1),
    probAway: +(pAway * 100).toFixed(1),
    winProbEloPura: +(winProbElo * 100).toFixed(1),
    score: { home: best.h, away: best.a }, // PALPITE (placar mais provável)
    placar: `${best.h}-${best.a}`,
    topScores,
  };
}

// Linha resumida pra log/relatório.
export function analysisLine(p) {
  const fav =
    p.probHome > p.probAway
      ? `${p.home.name} favorito (${p.probHome}%)`
      : p.probAway > p.probHome
      ? `${p.away.name} favorito (${p.probAway}%)`
      : `equilibrado`;
  const miss = [];
  if (!p.home.found) miss.push(p.home.name);
  if (!p.away.found) miss.push(p.away.name);
  const warn = miss.length ? `  ⚠ sem Elo: ${miss.join(', ')} (usado padrão)` : '';
  return (
    `${p.home.name} ${p.placar.replace('-', ' x ')} ${p.away.name}  ` +
    `[Elo ${p.home.elo} vs ${p.away.elo} | V/E/D ${p.probHome}/${p.probDraw}/${p.probAway}% | ` +
    `λ ${p.expGoalsHome} vs ${p.expGoalsAway} | ${fav}]${warn}`
  );
}
