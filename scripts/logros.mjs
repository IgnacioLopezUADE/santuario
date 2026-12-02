// scripts/logros.mjs
// Logros del challenge. Se calculan con la API de Riot y se guardan en data/logros.json,
// que la GitHub Action sube al repo cada vez que cambia (así no se pierde la historia).
//
// - Primero en Diamante / Maestro / Gran Maestro / Retador (Solo/Duo): se registra en la
//   primera actualización en la que alguien aparece en ese tier o más arriba.
// - Pentakills, MVPs y KDA: salen de las partidas de Solo/Duo (Match-V5) jugadas desde el
//   inicio del challenge. Se ignoran los remakes (menos de 5 minutos).
// - MVP: la API de Riot no lo da. Acá es MVP quien tiene el mejor KDA del equipo ganador
//   (desempate: más kills, después más daño a campeones).

const TIER_ORDER = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const RANK_VALUE = { IV: 0, III: 1, II: 2, I: 3 };
const APEX = ['MASTER', 'GRANDMASTER', 'CHALLENGER'];
export const FIRST_TIERS = ['DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const SOLO_QUEUE = 420;
const MIN_GAMES_KDA = 5;
const MAX_MATCHES_PER_RUN = 40;   // para no pasarnos del límite de la API
const MAX_PROCESSED = 4000;
const STATE_VERSION = 2; // 2: partidas por campeón

const PLATFORM_TO_REGION = {
  na1: 'americas', br1: 'americas', la1: 'americas', la2: 'americas',
  euw1: 'europe', eun1: 'europe', tr1: 'europe', ru: 'europe',
  kr: 'asia', jp1: 'asia',
  oc1: 'sea', ph2: 'sea', sg2: 'sea', th2: 'sea', tw2: 'sea', vn2: 'sea',
};

const keyOf = (a) => `${a.gameName}#${a.tagLine}@${a.platform}`.toLowerCase();
const tierIndex = (t) => TIER_ORDER.indexOf(t);
const eloScore = (p) => tierIndex(p.tier) * 1_000_000 + (APEX.includes(p.tier) ? 0 : (RANK_VALUE[p.rank] ?? 0) * 10_000) + (p.lp || 0);
const kdaOf = (k, d, a) => (k + a) / Math.max(1, d);
const round2 = (n) => Math.round(n * 100) / 100;

// "2027-01-07" -> medianoche en Argentina
export function inicioMs(inicio) {
  return Date.parse(`${inicio}T00:00:00-03:00`);
}

export function emptyState(inicio) {
  return { version: STATE_VERSION, inicio, empezado: false, partidas: 0, firsts: {}, firstPenta: null, stats: {}, processed: [] };
}

export async function updateLogros({ state, config, players, riot, champions = {}, now = Date.now(), log = console.log }) {
  const inicio = config?.inicio;
  if (!inicio) return { state, summary: null };
  if (!state || state.inicio !== inicio) {
    log(`Logros: arrancan de cero desde ${inicio}.`);
    state = emptyState(inicio);
  }
  if ((state.version || 1) < STATE_VERSION) {
    log('Logros: formato nuevo, vuelvo a leer las partidas.');
    state = { ...emptyState(inicio), empezado: state.empezado, firsts: state.firsts || {} };
  }
  const start = inicioMs(inicio);
  if (now < start) return { state, summary: summarize(state, false) };

  const nowIso = new Date(now).toISOString();
  const firstRun = !state.empezado;
  const active = players.filter((p) => !p.stale && p.puuid);

  // 1) Primeros en llegar a cada tier (solo Solo/Duo)
  for (const tier of FIRST_TIERS) {
    if (state.firsts[tier]) continue;
    const reached = active.filter((p) => p.queueType === 'solo' && p.tier && tierIndex(p.tier) >= tierIndex(tier));
    if (!reached.length) continue;
    const best = reached.sort((a, b) => eloScore(b) - eloScore(a))[0];
    state.firsts[tier] = { key: keyOf(best), gameName: best.gameName, tagLine: best.tagLine, at: nowIso, alInicio: firstRun };
    log(`Logros: ${best.gameName} es el primero en ${tier}.`);
  }
  state.empezado = true;

  // 2) Partidas nuevas de Solo/Duo
  const byPuuid = new Map(active.map((p) => [p.puuid, p]));
  const processed = new Set(state.processed);
  const pending = new Map(); // matchId -> region
  for (const p of active) {
    const region = PLATFORM_TO_REGION[p.platform];
    if (!region) continue;
    try {
      const ids = await riot(`https://${region}.api.riotgames.com/lol/match/v5/matches/by-puuid/${p.puuid}/ids?queue=${SOLO_QUEUE}&startTime=${Math.floor(start / 1000)}&count=100`);
      for (const id of ids || []) if (!processed.has(id)) pending.set(id, region);
    } catch (e) {
      log(`Logros: no pude listar partidas de ${p.gameName}: ${e.message}`);
    }
  }

  let done = 0;
  for (const [id, region] of pending) {
    if (done >= MAX_MATCHES_PER_RUN) { log(`Logros: quedan ${pending.size - done} partidas para la próxima actualización.`); break; }
    let match;
    try {
      match = await riot(`https://${region}.api.riotgames.com/lol/match/v5/matches/${id}`);
    } catch (e) {
      log(`Logros: no pude leer ${id}: ${e.message}`);
      if (e.status === 404) processed.add(id);
      continue;
    }
    done++;
    processed.add(id);
    applyMatch(state, match, byPuuid, champions);
  }
  state.processed = [...processed].slice(-MAX_PROCESSED);

  return { state, summary: summarize(state, true) };
}

export function applyMatch(state, match, byPuuid, champions = {}) {
  const info = match?.info;
  if (!info || info.queueId !== SOLO_QUEUE || (info.gameDuration ?? 0) < 300) return;
  const parts = info.participants || [];
  if (!parts.some((x) => byPuuid.has(x.puuid))) return;
  state.partidas = (state.partidas || 0) + 1;
  const endMs = info.gameEndTimestamp || (info.gameStartTimestamp || 0) + (info.gameDuration || 0) * 1000;

  // MVP de la partida: mejor KDA del equipo ganador
  const winners = parts.filter((x) => x.win);
  const mvp = winners.sort((a, b) =>
    kdaOf(b.kills, b.deaths, b.assists) - kdaOf(a.kills, a.deaths, a.assists)
    || b.kills - a.kills
    || (b.totalDamageDealtToChampions || 0) - (a.totalDamageDealtToChampions || 0))[0];

  for (const x of parts) {
    const player = byPuuid.get(x.puuid);
    if (!player) continue;
    const key = keyOf(player);
    const s = (state.stats[key] ||= { gameName: player.gameName, tagLine: player.tagLine, games: 0, wins: 0, kills: 0, deaths: 0, assists: 0, pentas: 0, mvps: 0 });
    s.gameName = player.gameName;
    s.tagLine = player.tagLine;
    s.games += 1;
    s.wins += x.win ? 1 : 0;
    s.kills += x.kills || 0;
    s.deaths += x.deaths || 0;
    s.assists += x.assists || 0;
    s.pentas += x.pentaKills || 0;
    if (mvp && mvp.puuid === x.puuid) s.mvps += 1;
    const champName = champions[String(x.championId)]?.name || x.championName || 'Desconocido';
    s.champs ||= {};
    s.champs[champName] = (s.champs[champName] || 0) + 1;

    if ((x.pentaKills || 0) > 0 && (!state.firstPenta || endMs < Date.parse(state.firstPenta.at))) {
      state.firstPenta = {
        key, gameName: player.gameName, tagLine: player.tagLine,
        champion: champions[String(x.championId)]?.name || x.championName || 'un campeón',
        at: new Date(endMs).toISOString(),
      };
    }
  }
}

// Lo que se publica en data.json para la página.
export function summarize(state, empezado) {
  const stats = Object.values(state.stats || {});
  const who = (s) => ({ gameName: s.gameName, tagLine: s.tagLine });
  const maxBy = (field) => {
    const top = Math.max(0, ...stats.map((s) => s[field]));
    if (top === 0) return null;
    return { value: top, players: stats.filter((s) => s[field] === top).map(who) };
  };
  const withKda = stats
    .filter((s) => s.games >= MIN_GAMES_KDA)
    .map((s) => ({
      ...who(s),
      kda: round2(kdaOf(s.kills, s.deaths, s.assists)),
      games: s.games,
      avg: { k: round2(s.kills / s.games), d: round2(s.deaths / s.games), a: round2(s.assists / s.games) },
    }))
    .sort((a, b) => b.kda - a.kda);

  let unCampeon = null;
  for (const s of stats) {
    for (const [champion, games] of Object.entries(s.champs || {})) {
      if (!unCampeon || games > unCampeon.games) unCampeon = { ...who(s), champion, games };
    }
  }

  return {
    inicio: state.inicio,
    empezado,
    firsts: Object.fromEntries(FIRST_TIERS.map((t) => [t, state.firsts?.[t] ? { ...state.firsts[t], key: undefined } : null])),
    firstPenta: state.firstPenta ? { ...state.firstPenta, key: undefined } : null,
    masPentas: maxBy('pentas'),
    masMvps: maxBy('mvps'),
    masPartidas: maxBy('games'),
    unCampeon,
    mejorKda: withKda[0] || null,
    peorKda: withKda.length > 1 ? withKda[withKda.length - 1] : null,
    partidas: state.partidas || 0,
    minPartidasKda: MIN_GAMES_KDA,
  };
}
