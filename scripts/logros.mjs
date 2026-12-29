// scripts/logros.mjs
// Logros del challenge. Se calculan con la API de Riot y se guardan en data/logros.json,
// que la GitHub Action sube al repo cada vez que cambia (así no se pierde la historia).
//
// Cuentan solo partidas de Solo/Duo (cola 420) jugadas desde "inicio" (data/challenge.json),
// sin remakes (menos de 5 minutos).
// - Primero en Diamante / Maestro / Gran Maestro / Retador: el primero que SUBE a ese tier
//   (o más arriba) después del inicio. Queda para siempre aunque después baje. Si Riot reinicia
//   los elos con el challenge ya empezado, todos vuelven a tener que subir.
// - Aegis of Valor: Riot no lo informa directo, pero cada partida dice si al jugador le tocó
//   autofill (selectedRolePreferences = "<rol>.AUTOFILL...."), que es cuando se activa el Aegis.
//   Desde el parche 26.15, una victoria con Aegis da LP doble. En la temporada 2027 no se activa
//   de Maestro para arriba, así que a esas cuentas no se les anota.
// - MVP: la API de Riot no lo da. Es MVP quien tiene el mejor KDA del equipo ganador
//   (desempate: más kills, después más daño a campeones).
// - Kill más tempranera: se lee la línea de tiempo de la partida (Match-V5 timeline),
//   solo en partidas donde alguien del challenge hizo la first blood.
// - Dúos (están prohibidos en el challenge): Riot no dice quién entró a la cola con quién, así
//   que se anota cada partida en la que dos cuentas del challenge estuvieron en el mismo equipo,
//   y también las veces que se enfrentaron. Dos que no son dúo caen en contra más o menos tan
//   seguido como juntos; dos que sí lo son, siempre juntos.
// - Además de los logros, de cada partida se guarda lo que muestran "Últimas partidas" (las más
//   nuevas de todos), el detalle de cada cuenta (campeones y roles) y "Cara a cara".
// - Si hay fecha de "fin", lo que se juegue después de ese día no cuenta.

export const TIER_ORDER = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
export const RANK_VALUE = { IV: 0, III: 1, II: 2, I: 3 };
export const APEX = ['MASTER', 'GRANDMASTER', 'CHALLENGER'];
export const FIRST_TIERS = ['DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const SOLO_QUEUE = 420;
const MIN_GAMES = 5;               // mínimo de partidas para promedios (KDA, CS/min, visión)
const MAX_MATCHES_PER_RUN = 40;    // para no pasarnos del límite de la API
const MIN_MATCHES_PER_RUN = 4;     // aunque no quede cupo: así siempre se avanza
const MAX_PROCESSED = 4000;
const BUSCAR_MS = 20 * 60_000;     // después de una partida se la sigue buscando este rato
const BARRIDO_MS = 60 * 60_000;    // y cada hora se revisan todas las cuentas, por las dudas
const MAX_ULTIMAS = 30;            // partidas que se guardan para "Últimas partidas"
const ROLES = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY']; // a veces Riot lo manda vacío
const STATE_VERSION = 6;           // 6: dúos, roles y últimas partidas (al subirlo se vuelven a leer)

const PLATFORM_TO_REGION = {
  na1: 'americas', br1: 'americas', la1: 'americas', la2: 'americas',
  euw1: 'europe', eun1: 'europe', tr1: 'europe', ru: 'europe',
  kr: 'asia', jp1: 'asia',
  oc1: 'sea', ph2: 'sea', sg2: 'sea', th2: 'sea', tw2: 'sea', vn2: 'sea',
};

export const keyOf = (a) => `${a.gameName}#${a.tagLine}@${a.platform}`.toLowerCase();
const tierIndex = (t) => TIER_ORDER.indexOf(t);
export const eloScore = (p) => tierIndex(p.tier) * 1_000_000 + (APEX.includes(p.tier) ? 0 : (RANK_VALUE[p.rank] ?? 0) * 10_000) + (p.lp || 0);
const kdaOf = (k, d, a) => (k + a) / Math.max(1, d);
const round2 = (n) => Math.round(n * 100) / 100;

// "2027-01-07" -> medianoche en Argentina; también acepta fecha y hora ("2026-12-02T01:55:00-03:00")
export function inicioMs(inicio) {
  return String(inicio).includes('T') ? Date.parse(inicio) : Date.parse(`${inicio}T00:00:00-03:00`);
}

// Fin del challenge: el último día cuenta entero. null si no hay fecha (o está mal escrita).
export function finMs(fin) {
  const ms = fin ? inicioMs(fin) + 86_400_000 : NaN;
  return Number.isFinite(ms) ? ms : null;
}

export function emptyState(inicio) {
  return {
    version: STATE_VERSION, inicio, empezado: false, partidas: 0,
    firsts: {}, baseTier: {}, firstPenta: null, records: {}, stats: {}, duos: {}, ultimas: [], processed: [],
  };
}

function newStats(player) {
  return {
    gameName: player.gameName, tagLine: player.tagLine,
    games: 0, wins: 0, kills: 0, deaths: 0, assists: 0, pentas: 0, mvps: 0,
    firstBloods: 0, soloKills: 0, cs: 0, minutes: 0, vision: 0, aegis: 0, aegisWins: 0, turrets: 0,
    champs: {}, champWins: {}, roles: {}, // roles: { MIDDLE: [partidas, victorias] }
    results: [], // results: [finDePartidaMs, 1 = victoria | 0 = derrota]
  };
}

// ¿Supera al récord actual? Si empata, se lo queda el que lo hizo antes (y no el que se leyó antes).
const esRecord = (valor, at, actual, medir) => !actual || valor > medir(actual) || (valor === medir(actual) && at < actual.at);

// Cuándo pedir la lista de partidas de una cuenta. Pedirla de más no molesta (cada partida se cuenta
// una sola vez); el riesgo es no pedirla. Por eso se pide si cambió su cantidad de partidas de
// Solo/Duo, durante un rato después (Riot puede tardar en publicar la partida), si quedó algo sin
// leer, si no tiene elo de Solo/Duo (no hay cantidad para comparar) y, además, una vez por hora.
const jugadasDe = (p) => (p.queueType === 'solo' ? (p.wins || 0) + (p.losses || 0) : null);
function hayQueListar(p, control, now) {
  if (!control || now - (control.barrido || 0) >= BARRIDO_MS) return true;
  const marca = control.cuentas[keyOf(p)];
  const jugadas = jugadasDe(p);
  return jugadas == null || marca?.jugadas !== jugadas || now < (marca.buscar || 0);
}

// control: qué se consultó en las corridas anteriores (se actualiza acá mismo). Sin él se pide todo.
// cupo: cuántas consultas más se pueden hacer ahora (cada partida usa 1 o 2).
export async function updateLogros({ state, config, players, riot, champions = {}, now = Date.now(), log = console.log, control = null, cupo = () => Infinity }) {
  const inicio = config?.inicio;
  if (!inicio) return { state, summary: null };
  if (control && (state?.inicio !== inicio || (state.version || 1) < STATE_VERSION)) control.barrido = 0; // de cero: se listan todas
  if (!state || state.inicio !== inicio) {
    log(`Logros: arrancan de cero desde ${inicio}.`);
    state = emptyState(inicio);
  }
  if ((state.version || 1) < STATE_VERSION) {
    log('Logros: formato nuevo, vuelvo a leer las partidas.');
    state = { ...emptyState(inicio), empezado: state.empezado, firsts: state.firsts || {}, baseTier: state.baseTier || {} };
  }
  const start = inicioMs(inicio);
  const fin = finMs(config.fin);
  if (now < start) return { state, summary: summarize(state, false) };

  const nowIso = new Date(now).toISOString();
  const active = players.filter((p) => !p.stale && p.puuid);

  // 1) Primeros en llegar a cada tier (solo Solo/Duo). Cuenta solo si la cuenta SUBIÓ a ese
  //    tier después del inicio: se guarda el tier que tenía la primera vez que se la vio.
  state.baseTier ||= {};
  for (const p of active) {
    const k = keyOf(p);
    const tier = p.queueType === 'solo' && p.tier ? tierIndex(p.tier) : -1;
    // Quedarse sin elo, o dos tiers por debajo de donde arrancó, se toma como un reinicio de temporada.
    if (!(k in state.baseTier) || tier <= state.baseTier[k] - 2) state.baseTier[k] = tier;
  }
  for (const tier of FIRST_TIERS) {
    if (state.firsts[tier] || (fin && now >= fin)) continue;
    const reached = active.filter((p) => p.queueType === 'solo' && p.tier
      && tierIndex(p.tier) >= tierIndex(tier) && state.baseTier[keyOf(p)] < tierIndex(tier));
    if (!reached.length) continue;
    const best = reached.sort((a, b) => eloScore(b) - eloScore(a))[0];
    state.firsts[tier] = { key: keyOf(best), gameName: best.gameName, tagLine: best.tagLine, at: nowIso };
    log(`Logros: ${best.gameName} es el primero en ${tier}.`);
  }
  state.empezado = true;

  // 2) Partidas nuevas de Solo/Duo. Se reconocen también las cuentas "sin actualizar": cada
  //    partida se lee una sola vez, y si faltara una no se le sumaría (ni se vería el dúo).
  const byPuuid = new Map(players.filter((p) => p.puuid).map((p) => [p.puuid, p]));
  const processed = new Set(state.processed);
  const pending = new Map(); // matchId -> region
  const listadas = new Map(); // cuenta -> sus partidas, según Riot
  const barrer = control && now - (control.barrido || 0) >= BARRIDO_MS;
  for (const p of active) {
    const region = PLATFORM_TO_REGION[p.platform];
    if (!region || !hayQueListar(p, control, now)) continue;
    try {
      const ids = await riot(`https://${region}.api.riotgames.com/lol/match/v5/matches/by-puuid/${p.puuid}/ids?queue=${SOLO_QUEUE}&startTime=${Math.floor(start / 1000)}${fin ? `&endTime=${Math.floor(fin / 1000)}` : ''}&count=100`);
      listadas.set(p, ids || []);
      for (const id of ids || []) if (!processed.has(id)) pending.set(id, region);
    } catch (e) {
      log(`Logros: no pude listar partidas de ${p.gameName}: ${e.message}`);
    }
  }

  let done = 0;
  for (const [id, region] of pending) {
    if (done >= MAX_MATCHES_PER_RUN || (done >= MIN_MATCHES_PER_RUN && cupo() < 2)) { log('Logros: quedan partidas para la próxima actualización.'); break; }
    let match;
    try {
      match = await riot(`https://${region}.api.riotgames.com/lol/match/v5/matches/${id}`);
    } catch (e) {
      log(`Logros: no pude leer ${id}: ${e.message}`);
      if (e.status === 404) processed.add(id);
      if (e.status === 429) break; // sin cupo: el resto queda para la próxima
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
          if (esRecord(-seconds, fb.at, state.records.fbRapida, (x) => -x.seconds)) {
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

  if (control) {
    // A quien le tocaba y no se pudo (falló la lista o la cuenta entera), se le borra la marca:
    // así se le pide apenas responda, sin esperar a la próxima revisión.
    for (const p of players) {
      const marca = control.cuentas[keyOf(p)];
      if (marca && !listadas.has(p) && (barrer || active.includes(p) && hayQueListar(p, control, now))) delete marca.jugadas;
    }
    for (const [p, ids] of listadas) {
      const marca = (control.cuentas[keyOf(p)] ||= {});
      const jugadas = jugadasDe(p);
      const falta = ids.some((id) => !processed.has(id)); // no entró en esta corrida o no se pudo leer
      if (falta || marca.jugadas !== jugadas) marca.buscar = now + BUSCAR_MS;
      marca.jugadas = jugadas;
    }
    if (barrer) control.barrido = now;
  }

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

  anotarDuos(state, match, tracked, { byPuuid, champOf, at });

  // MVP de la partida: mejor KDA del equipo ganador
  const mvp = parts.filter((x) => x.win).sort((a, b) =>
    kdaOf(b.kills, b.deaths, b.assists) - kdaOf(a.kills, a.deaths, a.assists)
    || b.kills - a.kills
    || (b.totalDamageDealtToChampions || 0) - (a.totalDamageDealtToChampions || 0))[0];

  // Récords de partida
  const r = state.records;
  if (esRecord(duration, at, r.maraton, (x) => x.seconds)) {
    r.maraton = { players: tracked.map(who), seconds: duration, win: tracked.some((x) => x.win), at };
  }
  const winners = tracked.filter((x) => x.win);
  if (winners.length && esRecord(-duration, at, r.speedrun, (x) => -x.seconds)) {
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
    const sinAegis = player.queueType === 'solo' && APEX.includes(player.tier);
    const aegis = !sinAegis && String(x.selectedRolePreferences || '').split('.')[1] === 'AUTOFILL';
    if (aegis) {
      s.aegis = (s.aegis || 0) + 1;
      if (x.win) s.aegisWins = (s.aegisWins || 0) + 1;
    }
    const champ = champOf(x);
    s.champs[champ] = (s.champs[champ] || 0) + 1;
    if (x.win) s.champWins[champ] = (s.champWins[champ] || 0) + 1;
    const rol = ROLES.includes(x.teamPosition) ? x.teamPosition : null;
    if (rol) {
      const cuenta = (s.roles[rol] ||= [0, 0]);
      cuenta[0] += 1;
      cuenta[1] += x.win ? 1 : 0;
    }
    (state.ultimas ||= []).push({
      key, at, champion: champ, rol, k: x.kills || 0, d: x.deaths || 0, a: x.assists || 0,
      win: !!x.win, segundos: duration,
      // Lo especial de esa partida: solo se anota lo que pasó.
      ...(mvp?.puuid === x.puuid ? { mvp: true } : {}),
      ...(aegis ? { aegis: true } : {}),
      ...(x.pentaKills > 0 ? { penta: x.pentaKills } : {}),
      ...(x.quadraKills > 0 ? { quadra: x.quadraKills } : {}),
      ...(x.firstBloodKill ? { fb: true } : {}),
    });
    s.results.push([endMs, x.win ? 1 : 0]);

    if ((x.pentaKills || 0) > 0 && (!state.firstPenta || endMs < Date.parse(state.firstPenta.at))) {
      state.firstPenta = { gameName: player.gameName, tagLine: player.tagLine, champion: champ, at };
    }
    const spree = x.largestKillingSpree || 0;
    if (spree > 0 && esRecord(spree, at, r.imparable, (y) => y.value)) {
      r.imparable = { ...who(x), champion: champ, value: spree, at };
    }
    const dmg = x.totalDamageDealtToChampions || 0;
    if (dmg > 0 && esRecord(dmg, at, r.picadora, (y) => y.value)) {
      r.picadora = { ...who(x), champion: champ, value: dmg, at };
    }
    if (x.firstBloodKill) fb = { player, participantId: x.participantId, champion: champ, at };
  }
  // Las partidas no llegan en orden (se leen cuenta por cuenta): se ordenan antes de recortar.
  state.ultimas = state.ultimas.sort((x, y) => Date.parse(y.at) - Date.parse(x.at) || (x.key < y.key ? -1 : 1)).slice(0, MAX_ULTIMAS);
  return fb;
}

// Cada par de cuentas del challenge en la misma partida: juntas o en contra.
function anotarDuos(state, match, tracked, { byPuuid, champOf, at }) {
  state.duos ||= {};
  for (let i = 0; i < tracked.length; i++) {
    for (let j = i + 1; j < tracked.length; j++) {
      const [x, y] = [tracked[i], tracked[j]].sort((a, b) => (keyOf(byPuuid.get(a.puuid)) < keyOf(byPuuid.get(b.puuid)) ? -1 : 1));
      const quien = (p) => ({ key: keyOf(p), gameName: p.gameName });
      const a = quien(byPuuid.get(x.puuid));
      const b = quien(byPuuid.get(y.puuid));
      const par = (state.duos[`${a.key}|${b.key}`] ||= { cuentas: [a, b], enContra: 0, juntos: [] });
      par.cuentas = [a, b];
      if (x.teamId == null || x.teamId !== y.teamId) { par.enContra += 1; continue; }
      par.juntos.push({ id: match.metadata?.matchId || null, at, win: !!x.win, campeones: [champOf(x), champOf(y)] });
    }
  }
}

// Lo que se publica de cada par que jugó en el mismo equipo. "duo": al menos dos partidas más
// juntos que en contra. "posible": menos que eso, puede ser casualidad.
function resumenDuos(duos) {
  return Object.values(duos || {})
    .filter((d) => d.juntos.length)
    .map((d) => {
      const juntos = [...d.juntos].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      return {
        cuentas: d.cuentas, nivel: juntos.length - d.enContra >= 2 ? 'duo' : 'posible',
        veces: juntos.length, ganadas: juntos.filter((p) => p.win).length, enContra: d.enContra,
        partidas: juntos.slice(0, 10),
      };
    })
    .sort((a, b) => (a.nivel !== b.nivel ? (a.nivel === 'duo' ? -1 : 1)
      : b.veces - a.veces || Date.parse(b.partidas[0]?.at) - Date.parse(a.partidas[0]?.at) || 0));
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
  // Orden fijo: que un empate no dependa de qué partida se leyó primero.
  const cuentas = Object.entries(state.stats || {}).sort(([a], [b]) => (a < b ? -1 : 1));
  const stats = cuentas.map(([, s]) => s);
  // Más jugados primero; si empatan, el de más victorias y después por nombre.
  const masJugados = (s) => Object.entries(s.champs || {})
    .map(([champion, games]) => ({ champion, games, wins: s.champWins?.[champion] || 0 }))
    .sort((x, y) => y.games - x.games || y.wins - x.wins || (x.champion < y.champion ? -1 : 1));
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
    const [top] = masJugados(s);
    if (top && (!unCampeon || top.games > unCampeon.games)) unCampeon = { ...who(s), champion: top.champion, games: top.games };
  }

  const st = stats.map((s) => ({ ...who(s), ...streaks(s.results || []) }));
  const clean = (o) => (o ? { ...o, key: undefined } : null);
  const r = state.records || {};

  // Campeón más jugado en SoloQ de cada cuenta (para el desplegable de la tabla)
  const soloTop = {};
  for (const [key, s] of cuentas) {
    const [best] = masJugados(s);
    if (best) soloTop[key] = { champion: best.champion, games: best.games };
  }

  // Resumen de cada cuenta en el challenge (para la tabla): partidas, últimas 5, racha actual,
  // KDA, sus campeones más jugados y en qué roles. racha > 0 = victorias seguidas, < 0 = derrotas seguidas.
  const jugadores = {};
  for (const [key, s] of cuentas) {
    if (!s.games) continue;
    const res = [...(s.results || [])].sort((x, y) => x[0] - y[0]).map((x) => x[1]);
    let racha = 0;
    for (let i = res.length - 1; i >= 0 && res[i] === res[res.length - 1]; i--) racha += 1;
    jugadores[key] = {
      partidas: s.games,
      victorias: s.wins,
      forma: res.slice(-5),
      racha: res.length && !res[res.length - 1] ? -racha : racha,
      kda: round2(kdaOf(s.kills, s.deaths, s.assists)),
      campeones: masJugados(s).slice(0, 5),
      roles: Object.entries(s.roles || {}).map(([rol, [games, wins]]) => ({ rol, games, wins }))
        .sort((x, y) => y.games - x.games || y.wins - x.wins || (x.rol < y.rol ? -1 : 1)),
      mvps: s.mvps || 0,
      soloKills: s.soloKills || 0,
      csMin: round2(s.cs / Math.max(1, s.minutes)),
    };
  }

  return {
    inicio: state.inicio,
    empezado,
    jugadores,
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
    duos: resumenDuos(state.duos),
    ultimas: (state.ultimas || []).map((p) => ({ ...p })),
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
