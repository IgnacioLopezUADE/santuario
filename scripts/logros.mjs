// scripts/logros.mjs
// Logros del challenge. Se calculan con la API de Riot y se guardan en data/logros.json,
// que la GitHub Action sube al repo cada vez que cambia (así no se pierde la historia).
//
// Cuentan solo partidas de Solo/Duo (cola 420) jugadas desde "inicio" (data/challenge.json),
// sin remakes (menos de 5 minutos).
// - Primero en Diamante / Maestro / Gran Maestro / Retador: el primero que SUBE a ese tier
//   (o más arriba) después del inicio. Queda para siempre aunque después baje.
// - Aegis of Valor: Riot no lo informa directo, pero cada partida dice si al jugador le tocó
//   autofill (selectedRolePreferences = "<rol>.AUTOFILL...."), que es cuando se activa el Aegis.
//   Desde el parche 26.15, una victoria con Aegis da LP doble.
// - MVP: la API de Riot no lo da. Es MVP quien tiene el mejor KDA del equipo ganador
//   (desempate: más kills, después más daño a campeones).
// - Kill más tempranera: se lee la línea de tiempo de la partida (Match-V5 timeline),
//   solo en partidas donde alguien del challenge hizo la first blood.

const TIER_ORDER = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const RANK_VALUE = { IV: 0, III: 1, II: 2, I: 3 };
const APEX = ['MASTER', 'GRANDMASTER', 'CHALLENGER'];
export const FIRST_TIERS = ['DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const SOLO_QUEUE = 420;
const MIN_GAMES = 5;               // mínimo de partidas para promedios (KDA, CS/min, visión)
const MAX_MATCHES_PER_RUN = 40;    // para no pasarnos del límite de la API
const MAX_PROCESSED = 4000;
const STATE_VERSION = 5;           // 5: torres destruidas (Demoledor)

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

// "2027-01-07" -> medianoche en Argentina; también acepta fecha y hora ("2026-12-02T01:55:00-03:00")
export function inicioMs(inicio) {
  return String(inicio).includes('T') ? Date.parse(inicio) : Date.parse(`${inicio}T00:00:00-03:00`);
}

export function emptyState(inicio) {
  return {
    version: STATE_VERSION, inicio, empezado: false, partidas: 0,
    firsts: {}, baseTier: {}, firstPenta: null, records: {}, stats: {}, processed: [],
  };
}

function newStats(player) {
  return {
    gameName: player.gameName, tagLine: player.tagLine,
    games: 0, wins: 0, kills: 0, deaths: 0, assists: 0, pentas: 0, mvps: 0,
    firstBloods: 0, soloKills: 0, cs: 0, minutes: 0, vision: 0, aegis: 0, aegisWins: 0, turrets: 0,
    champs: {}, results: [], // results: [finDePartidaMs, 1 = victoria | 0 = derrota]
  };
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
    state = { ...emptyState(inicio), empezado: state.empezado, firsts: state.firsts || {}, baseTier: state.baseTier || {} };
  }
  const start = inicioMs(inicio);
  if (now < start) return { state, summary: summarize(state, false) };

  const nowIso = new Date(now).toISOString();
  const active = players.filter((p) => !p.stale && p.puuid);

  // 1) Primeros en llegar a cada tier (solo Solo/Duo). Cuenta solo si la cuenta SUBIÓ a ese
  //    tier después del inicio: se guarda el tier que tenía la primera vez que se la vio.
  state.baseTier ||= {};
  for (const p of active) {
    const k = keyOf(p);
    if (!(k in state.baseTier)) state.baseTier[k] = p.queueType === 'solo' && p.tier ? tierIndex(p.tier) : -1;
  }
  for (const tier of FIRST_TIERS) {
    if (state.firsts[tier]) continue;
    const reached = active.filter((p) => p.queueType === 'solo' && p.tier
      && tierIndex(p.tier) >= tierIndex(tier) && state.baseTier[keyOf(p)] < tierIndex(tier));
    if (!reached.length) continue;
    const best = reached.sort((a, b) => eloScore(b) - eloScore(a))[0];
    state.firsts[tier] = { key: keyOf(best), gameName: best.gameName, tagLine: best.tagLine, at: nowIso };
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
    const fb = applyMatch(state, match, byPuuid, champions);

    // Kill más tempranera: hace falta la línea de tiempo de la partida
    if (fb) {
      try {
        const tl = await riot(`https://${region}.api.riotgames.com/lol/match/v5/matches/${id}/timeline`);
        const kill = (tl?.info?.frames || []).flatMap((f) => f.events || []).find((e) => e.type === 'CHAMPION_KILL');
        if (kill && kill.killerId === fb.participantId) {
          const seconds = Math.round(kill.timestamp / 1000);
          if (!state.records.fbRapida || seconds < state.records.fbRapida.seconds) {
            state.records.fbRapida = { gameName: fb.player.gameName, tagLine: fb.player.tagLine, champion: fb.champion, seconds, at: fb.at };
          }
        }
      } catch (e) {
        // La partida ya se sumó: no se reintenta para no contarla dos veces.
        log(`Logros: no pude leer la línea de tiempo de ${id}: ${e.message}`);
      }
      done++;
    }
    processed.add(id);
  }
  state.processed = [...processed].slice(-MAX_PROCESSED);

  return { state, summary: summarize(state, true) };
}

// Suma una partida a los logros. Devuelve datos de la first blood si la hizo alguien del challenge.
export function applyMatch(state, match, byPuuid, champions = {}) {
  const info = match?.info;
  if (!info || info.queueId !== SOLO_QUEUE || (info.gameDuration ?? 0) < 300) return null;
  const parts = info.participants || [];
  const tracked = parts.filter((x) => byPuuid.has(x.puuid));
  if (!tracked.length) return null;
  state.partidas = (state.partidas || 0) + 1;
  state.records ||= {};
  const duration = info.gameDuration; // segundos
  const minutes = duration / 60;
  const endMs = info.gameEndTimestamp || (info.gameStartTimestamp || 0) + duration * 1000;
  const at = new Date(endMs).toISOString();
  const champOf = (x) => champions[String(x.championId)]?.name || x.championName || 'Desconocido';
  const who = (x) => ({ gameName: byPuuid.get(x.puuid).gameName, tagLine: byPuuid.get(x.puuid).tagLine });

  // MVP de la partida: mejor KDA del equipo ganador
  const mvp = parts.filter((x) => x.win).sort((a, b) =>
    kdaOf(b.kills, b.deaths, b.assists) - kdaOf(a.kills, a.deaths, a.assists)
    || b.kills - a.kills
    || (b.totalDamageDealtToChampions || 0) - (a.totalDamageDealtToChampions || 0))[0];

  // Récords de partida
  const r = state.records;
  if (!r.maraton || duration > r.maraton.seconds) {
    r.maraton = { players: tracked.map(who), seconds: duration, win: tracked.some((x) => x.win), at };
  }
  const winners = tracked.filter((x) => x.win);
  if (winners.length && (!r.speedrun || duration < r.speedrun.seconds)) {
    r.speedrun = { players: winners.map(who), seconds: duration, at };
  }

  let fb = null;
  for (const x of tracked) {
    const player = byPuuid.get(x.puuid);
    const key = keyOf(player);
    const s = (state.stats[key] ||= newStats(player));
    s.gameName = player.gameName;
    s.tagLine = player.tagLine;
    s.games += 1;
    s.wins += x.win ? 1 : 0;
    s.kills += x.kills || 0;
    s.deaths += x.deaths || 0;
    s.assists += x.assists || 0;
    s.pentas += x.pentaKills || 0;
    s.firstBloods += x.firstBloodKill ? 1 : 0;
    s.turrets = (s.turrets || 0) + (x.turretTakedowns || 0);
    s.soloKills += x.challenges?.soloKills || 0;
    s.cs += (x.totalMinionsKilled || 0) + (x.neutralMinionsKilled || 0);
    s.minutes += minutes;
    s.vision += x.visionScore || 0;
    if (mvp && mvp.puuid === x.puuid) s.mvps += 1;
    if (String(x.selectedRolePreferences || '').split('.')[1] === 'AUTOFILL') {
      s.aegis = (s.aegis || 0) + 1;
      if (x.win) s.aegisWins = (s.aegisWins || 0) + 1;
    }
    const champ = champOf(x);
    s.champs[champ] = (s.champs[champ] || 0) + 1;
    s.results.push([endMs, x.win ? 1 : 0]);

    if ((x.pentaKills || 0) > 0 && (!state.firstPenta || endMs < Date.parse(state.firstPenta.at))) {
      state.firstPenta = { gameName: player.gameName, tagLine: player.tagLine, champion: champ, at };
    }
    const spree = x.largestKillingSpree || 0;
    if (spree > 0 && (!r.imparable || spree > r.imparable.value)) {
      r.imparable = { ...who(x), champion: champ, value: spree, at };
    }
    const dmg = x.totalDamageDealtToChampions || 0;
    if (dmg > 0 && (!r.picadora || dmg > r.picadora.value)) {
      r.picadora = { ...who(x), champion: champ, value: dmg, at };
    }
    if (x.firstBloodKill) fb = { player, participantId: x.participantId, champion: champ, at };
  }
  return fb;
}

function streaks(results) {
  let win = 0; let loss = 0; let cw = 0; let cl = 0;
  for (const [, w] of [...results].sort((a, b) => a[0] - b[0])) {
    if (w) { cw += 1; cl = 0; } else { cl += 1; cw = 0; }
    win = Math.max(win, cw);
    loss = Math.max(loss, cl);
  }
  return { win, loss };
}

// Lo que se publica en data.json para la página.
export function summarize(state, empezado) {
  const stats = Object.values(state.stats || {});
  const who = (s) => ({ gameName: s.gameName, tagLine: s.tagLine });
  const maxOf = (rows, get) => {
    const top = Math.max(0, ...rows.map(get));
    if (top === 0) return null;
    return { value: top, players: rows.filter((s) => get(s) === top).map(who) };
  };
  const maxBy = (field) => maxOf(stats, (s) => s[field] || 0);
  const minGames = stats.filter((s) => s.games >= MIN_GAMES);

  const withKda = minGames
    .map((s) => ({
      ...who(s),
      kda: round2(kdaOf(s.kills, s.deaths, s.assists)),
      games: s.games,
      avg: { k: round2(s.kills / s.games), d: round2(s.deaths / s.games), a: round2(s.assists / s.games) },
    }))
    .sort((a, b) => b.kda - a.kda);

  const bestAvg = (get) => {
    const rows = minGames.map((s) => ({ ...who(s), value: round2(get(s)), games: s.games })).sort((a, b) => b.value - a.value);
    return rows[0]?.value > 0 ? rows[0] : null;
  };

  let unCampeon = null;
  for (const s of stats) {
    for (const [champion, games] of Object.entries(s.champs || {})) {
      if (!unCampeon || games > unCampeon.games) unCampeon = { ...who(s), champion, games };
    }
  }

  const st = stats.map((s) => ({ ...who(s), ...streaks(s.results || []) }));
  const clean = (o) => (o ? { ...o, key: undefined } : null);
  const r = state.records || {};

  // Campeón más jugado en SoloQ de cada cuenta (para el desplegable de la tabla)
  const soloTop = {};
  for (const [key, st2] of Object.entries(state.stats || {})) {
    const best = Object.entries(st2.champs || {}).sort((x, y) => y[1] - x[1])[0];
    if (best) soloTop[key] = { champion: best[0], games: best[1] };
  }

  return {
    inicio: state.inicio,
    empezado,
    firsts: Object.fromEntries(FIRST_TIERS.map((t) => [t, clean(state.firsts?.[t])])),
    escudoValor: maxBy('aegis'),
    dobleONada: maxBy('aegisWins'),
    enLlamas: maxOf(st, (s) => s.win),
    mufa: maxOf(st, (s) => s.loss),
    firstPenta: clean(state.firstPenta),
    masPentas: maxBy('pentas'),
    imparable: r.imparable || null,
    picadora: r.picadora || null,
    primeraSangre: maxBy('firstBloods'),
    fbRapida: r.fbRapida || null,
    loboSolitario: maxBy('soloKills'),
    demoledor: maxBy('turrets'),
    masPartidas: maxBy('games'),
    unCampeon,
    coleccionista: maxOf(stats, (s) => Object.keys(s.champs || {}).length),
    maraton: r.maraton || null,
    speedrun: r.speedrun || null,
    masMvps: maxBy('mvps'),
    mejorKda: withKda[0] || null,
    peorKda: withKda.length > 1 ? withKda[withKda.length - 1] : null,
    granjero: bestAvg((s) => s.cs / Math.max(1, s.minutes)),
    ojoHalcon: bestAvg((s) => s.vision / s.games),
    soloTop,
    partidas: state.partidas || 0,
    minPartidasKda: MIN_GAMES,
  };
}
