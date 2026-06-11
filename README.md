# Bolão Palpites — Copa 2026

Automação que entra no [bolão](https://bolaocopa.fabricainfo.com/dashboard), lê todos os
jogos, calcula um placar **estatístico** para cada um (modelo Elo + Poisson) e salva o palpite.

## Como funciona

- **Navegador:** Playwright + Chromium com **perfil persistente** (`profile/`). A sessão
  fica salva; o login é automático usando `credentials.json` (e cai pra login manual se precisar).
- **Modelo (`model.js`):**
  1. Cada seleção tem um rating **Elo** (`ratings.js`, base eloratings.net jun/2026).
  2. A diferença de Elo vira gols esperados (λ) por um **Poisson multiplicativo**.
  3. O palpite é a **combinação de placar mais provável** (moda da distribuição conjunta).
  4. Calcula também P(vitória/empate/derrota) e placares alternativos.
- **Scraper (`run.js`):** lê os 72 jogos (12 grupos), preenche os inputs e clica em
  *Salvar/Atualizar palpite*. Por padrão **só preenche os jogos vazios** e não mexe nos que já têm palpite.

## Uso

```bash
npm install
npx playwright install chromium      # 1ª vez

node run.js                 # preenche e SALVA os jogos vazios (janela visível)
node run.js --dry-run       # só analisa e mostra, NÃO salva
node run.js --headless      # sem janela
node run.js --update        # TAMBÉM sobrescreve os jogos que já têm palpite
node run.js --limit 3       # processa só os 3 primeiros (teste)
```

Saídas: **`analise.md`** (tabela legível) e **`analise.json`** (dados completos) — análise por jogo.

## Arquivos

| Arquivo | Papel |
|---|---|
| `run.js` | Scraper principal (login, ler, calcular, preencher, salvar, relatório) |
| `model.js` | Modelo estatístico Elo + Poisson |
| `ratings.js` | Tabela de Elo das seleções + aliases de nomes |
| `dump.js` | Login manual 1x + captura do HTML (debug) |
| `probe.js` | Diagnóstico do DOM (lista cards/botões) |
| `credentials.json` | `{ "email", "password" }` — **não versionar** |

## Ajustar os palpites

Edite o `elo` das seleções em `ratings.js`, ou os parâmetros em `model.js`
(`AVG_GOALS`, `BETA`, `HOST_BONUS`). Rode `node run.js --dry-run` pra ver o efeito antes de salvar.
