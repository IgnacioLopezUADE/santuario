// scripts/actualizar.mjs
// Lo corre la GitHub Action cada pocos minutos. Lee data/accounts.json, consulta la API
// oficial de Riot (con la key guardada como secret) y escribe data.json, que es lo
// único que lee la página. La key nunca llega al navegador.
//
// Riot permite pocas consultas por minuto (100 cada 2 con una key personal), así que en cada
// corrida se pide solo lo que cambia: el elo y si está en partida. El nombre, el ícono, el nivel
// y la maestría se renuevan una vez por hora, y la lista de partidas cuando alguien jugó (ver
// logros.mjs). Qué se pidió y cuándo se anota en "control", dentro del propio data.json.
//
// Uso:  RIOT_API_KEY=RGAPI-... node scripts/actualizar.mjs _site/data.json

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { updateLogros, inicioMs, summarize, emptyState } from './logros.mjs';
import { updateHistorial, summarizeHistorial, textoHistorial, anotarLp } from './historial.mjs';

const OUT = process.argv[2] || 'data.json';
const RIOT_API_KEY = process.env.RIOT_API_KEY || '';
const PAGES_URL = (process.env.PAGES_URL || '').replace(/\/$/, '');

const PLATFORM_TO_REGION = {
  na1: 'americas', br1: 'americas', la1: 'americas', la2: 'americas',
  euw1: 'europe', eun1: 'europe', tr1: 'europe', ru: 'europe',
  kr: 'asia', jp1: 'asia',
  oc1: 'sea', ph2: 'sea', sg2: 'sea', th2: 'sea', tw2: 'sea', vn2: 'sea',
};

const PLATFORM_LABELS = {
  na1: 'NA', br1: 'BR', la1: 'LAN', la2: 'LAS',
  euw1: 'EUW', eun1: 'EUNE', tr1: 'TR', ru: 'RU',
  kr: 'KR', jp1: 'JP', oc1: 'OCE',
  ph2: 'PH', sg2: 'SG', th2: 'TH', tw2: 'TW', vn2: 'VN',
};

const TIER_LABELS = {
  IRON: 'Hierro', BRONZE: 'Bronce', SILVER: 'Plata', GOLD: 'Oro',
  PLATINUM: 'Platino', EMERALD: 'Esmeralda', DIAMOND: 'Diamante',
  MASTER: 'Maestro', GRANDMASTER: 'Gran Maestro', CHALLENGER: 'Retador',
};

const QUEUE_LABELS = {
  0: 'personalizada', 400: 'normal', 420: 'Solo/Duo', 430: 'normal', 440: 'Flex',
  450: 'ARAM', 480: 'Swiftplay', 490: 'partida rápida', 700: 'Clash', 720: 'Clash ARAM',
  830: 'coop vs IA', 840: 'coop vs IA', 850: 'coop vs IA', 870: 'coop vs IA', 880: 'coop vs IA', 890: 'coop vs IA',
  900: 'URF', 1020: 'Uno para todos', 1300: 'Nexus Blitz', 1700: 'Arena', 1710: 'Arena', 1900: 'URF',
};

// ---------- HTTP ----------
class RiotError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Si se pasa el límite de consultas se espera lo que pide Riot, hasta 2 minutos y medio en total
// por corrida: más que eso haría vencer el trabajo entero (5 min) y no se publicaría nada.
let esperaRestante = 150;

// Una key personal permite 100 consultas cada 2 minutos. Se cuentan las de esta corrida y las de la
// anterior (si fue recién), y con lo que queda se leen partidas; las demás esperan a la próxima.
// Ninguna corrida lee partidas pasadas las 60, para dejarle lugar a la siguiente.
const CUPO = 95;
const CUPO_CORRIDA = 60;
let pedidos = 0;

export async function riot(url, { fetchImpl = fetch, retries = 2 } = {}) {
  pedidos += 1;
  const r = await fetchImpl(url, { headers: { 'X-Riot-Token': RIOT_API_KEY } });
  if (r.status === 429 && retries > 0) {
    const wait = Number(r.headers?.get?.('retry-after')) || 5;
    if (wait > esperaRestante) throw new RiotError(429, 'Se llegó al límite de consultas de Riot; se retoma en la próxima actualización.');
    esperaRestante -= wait;
    console.log(`  429 de Riot, espero ${wait}s…`);
    await sleep(wait * 1000);
    return riot(url, { fetchImpl, retries: retries - 1 });
  }
  if (r.status === 401 || r.status === 403) throw new RiotError(403, 'La API key de Riot es inválida o venció.');
  if (r.status === 404) throw new RiotError(404, 'No encontrado.');
  if (!r.ok) throw new RiotError(r.status, `Riot respondió ${r.status}.`);
  return r.json();
}

// ---------- Data Dragon (íconos de perfil y campeones) ----------
export async function loadDdragon(fetchImpl = fetch) {
  let version = '15.1.1';
  const champions = {};
  try {
    const versions = await (await fetchImpl('https://ddragon.leagueoflegends.com/api/versions.json')).json();
    if (Array.isArray(versions) && versions[0]) version = versions[0];
    const champ = await (await fetchImpl(`https://ddragon.leagueoflegends.com/cdn/${version}/data/es_AR/champion.json`)).json();
    for (const c of Object.values(champ.data || {})) {
      champions[c.key] = {
        name: c.name,
        iconUrl: `https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${c.image?.full || c.id + '.png'}`,
      };
    }
  } catch (e) {
    console.warn('No pude leer Data Dragon:', e.message);
  }
  return { version, champions };
}

// ---------- Una cuenta ----------
// antes: lo último que se supo de la cuenta. Con soloVivo se toman de ahí los datos que casi no
// cambian; sin soloVivo se piden de nuevo y "antes" queda para lo que Riot no responda.
export async function lookup(acc, dd, fetchImpl = fetch, { antes = null, soloVivo = false } = {}) {
  const platform = acc.platform;
  const region = PLATFORM_TO_REGION[platform];
  if (!region) throw new RiotError(400, `Servidor desconocido: ${platform}`);
  const opts = { fetchImpl };

  const account = soloVivo ? antes : await riot(
    `https://${region}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(acc.gameName)}/${encodeURIComponent(acc.tagLine)}`,
    opts,
  );
  const puuid = account.puuid;
  const summoner = soloVivo ? null : await riot(`https://${platform}.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/${puuid}`, opts);

  let entries = [];
  try {
    entries = await riot(`https://${platform}.api.riotgames.com/lol/league/v4/entries/by-puuid/${puuid}`, opts);
  } catch (e) {
    // Si falla, no es que no tenga elo: se avisa para mostrar (y no pisar) lo último conocido.
    if (e.status !== 404) throw e;
  }

  const solo = entries.find((e) => e.queueType === 'RANKED_SOLO_5x5');
  const flex = entries.find((e) => e.queueType === 'RANKED_FLEX_SR');
  const ranked = solo || flex || null;
  const wins = ranked?.wins ?? 0;
  const losses = ranked?.losses ?? 0;
  const total = wins + losses;

  // Partida en curso (Spectator-V5). 404 = no está jugando.
  let live = null;
  try {
    const game = await riot(`https://${platform}.api.riotgames.com/lol/spectator/v5/active-games/by-summoner/${puuid}`, opts);
    const me = (game.participants || []).find((p) => p.puuid === puuid);
    const champ = me ? dd.champions[String(me.championId)] : null;
    live = {
      startedAt: game.gameStartTime || 0, // 0 = todavía en pantalla de carga
      queueId: game.gameQueueConfigId ?? null,
      queueLabel: QUEUE_LABELS[game.gameQueueConfigId] || 'partida',
      equipo: game.gameId && me?.teamId ? `${platform}-${game.gameId}-${me.teamId}` : null, // igual en dos cuentas = mismo equipo
      champion: champ ? { name: champ.name, iconUrl: champ.iconUrl } : null,
    };
  } catch (e) {
    if (e.status !== 404) {
      console.warn(`  sin dato de partida para ${acc.gameName}: ${e.message}`);
      // No se sabe: queda lo último, pero una sola corrida (si no, quedaría "en partida" para siempre).
      live = antes?.live && !antes.live.sinConfirmar ? { ...antes.live, sinConfirmar: true } : null;
    }
  }

  // Campeón más jugado: el de más puntos de maestría (Champion-Mastery-V4).
  let topChampion = antes?.topChampion || null;
  let completo = true;
  if (!soloVivo) try {
    const [top] = await riot(`https://${platform}.api.riotgames.com/lol/champion-mastery/v4/champion-masteries/by-puuid/${puuid}/top?count=1`, opts);
    if (top) {
      const champ = dd.champions[String(top.championId)];
      topChampion = {
        name: champ?.name || `Campeón ${top.championId}`,
        iconUrl: champ?.iconUrl || null,
        points: top.championPoints,
        level: top.championLevel,
      };
    }
  } catch (e) {
    console.warn(`  sin maestría para ${acc.gameName}: ${e.message}`);
    completo = false; // se vuelve a pedir en la próxima corrida
  }

  const player = {
    puuid,
    gameName: account.gameName,
    tagLine: account.tagLine,
    platform,
    platformLabel: PLATFORM_LABELS[platform] || platform,
    profileIconUrl: soloVivo ? antes.profileIconUrl : `https://ddragon.leagueoflegends.com/cdn/${dd.version}/img/profileicon/${summoner.profileIconId}.png`,
    level: soloVivo ? antes.level : summoner.summonerLevel,
    queueType: ranked ? (ranked === solo ? 'solo' : 'flex') : null,
    tier: ranked?.tier ?? null,
    tierLabel: ranked ? (TIER_LABELS[ranked.tier] || ranked.tier) : 'Sin clasificar',
    rank: ranked?.rank ?? null,
    lp: ranked?.leaguePoints ?? 0,
    wins,
    losses,
    winrate: total > 0 ? Math.round((wins / total) * 1000) / 10 : 0,
    topChampion,
    live,
  };
  Object.defineProperty(player, 'completo', { value: completo, enumerable: false });
  return player;
}

const keyOf = (a) => `${a.gameName}#${a.tagLine}@${a.platform}`.toLowerCase();

async function loadPrevious(fetchImpl = fetch) {
  if (!PAGES_URL) return null;
  // GitHub Pages puede servir data.json con hasta 10 minutos de atraso; la copia del minuto, no.
  for (const file of [`vivo/${Math.floor(Date.now() / 60_000)}.json`, 'data.json']) {
    try {
      const r = await fetchImpl(`${PAGES_URL}/${file}`);
      if (r.ok) return await r.json();
    } catch { /* se prueba el siguiente */ }
  }
  return null;
}

// Cuentas a las que les toca renovar los datos que casi no cambian: las que no los tienen y,
// de las que los tienen hace más de una hora, las tres más atrasadas (para no pedir todo junto).
const RENOVAR_MS = 60 * 60_000;
function aRenovar(accounts, prevByKey, control, now) {
  const fijo = (a) => (prevByKey.get(keyOf(a))?.puuid && control.cuentas[keyOf(a)]?.fijo) || 0;
  const vencidas = accounts.filter((a) => fijo(a) && now - fijo(a) >= RENOVAR_MS).sort((a, b) => fijo(a) - fijo(b)).slice(0, 3);
  return new Set([...accounts.filter((a) => !fijo(a)), ...vencidas].map(keyOf));
}

// ---------- Main ----------
export async function run({ accounts, fetchImpl = fetch, previous = undefined } = {}) {
  const prev = previous === undefined ? await loadPrevious(fetchImpl) : previous;
  const prevByKey = new Map((prev?.players || []).map((p) => [keyOf(p), p]));
  const dd = await loadDdragon(fetchImpl);
  const antesDeEsta = pedidos;
  const recien = Date.now() - Date.parse(prev?.generatedAt) < 3 * 60_000 ? prev?.control?.pedidos || 0 : 0;

  const players = [];
  const errors = [];
  let notice = null;
  // Copia: lo que no se llegue a consultar conserva la marca anterior y se retoma después.
  const control = structuredClone({ barrido: 0, cuentas: {}, ...prev?.control });
  const renovar = aRenovar(accounts, prevByKey, control, Date.now());

  if (!RIOT_API_KEY) notice = 'Falta el secret RIOT_API_KEY en el repositorio.';

  for (const acc of accounts) {
    const label = `${acc.gameName}#${acc.tagLine}`;
    if (notice) {
      const old = prevByKey.get(keyOf(acc));
      if (old) players.push({ ...old, live: null, stale: true });
      continue;
    }
    try {
      console.log(`→ ${label} (${acc.platform})`);
      const antes = prevByKey.get(keyOf(acc)) || null;
      const soloVivo = !renovar.has(keyOf(acc));
      const p = await lookup(acc, dd, fetchImpl, { antes, soloVivo }).catch((e) => {
        // 400: el puuid guardado es de otra key (cada key tiene los suyos). Se pide todo de nuevo.
        if (!soloVivo || e.status !== 400) throw e;
        return lookup(acc, dd, fetchImpl, { antes });
      });
      players.push(p);
      const marca = (control.cuentas[keyOf(p)] ||= {});
      if (p.completo && (!soloVivo || p.puuid !== antes.puuid)) marca.fijo = Date.now();
    } catch (e) {
      const old = prevByKey.get(keyOf(acc));
      if (e.status === 403) notice = e.message;
      if (e.status === 404) {
        errors.push({ gameName: acc.gameName, tagLine: acc.tagLine, platform: acc.platform, message: `Ese Riot ID no existe en ${PLATFORM_LABELS[acc.platform] || acc.platform}. Revisá el nombre, el tag y el servidor.` });
      } else if (old) {
        // Falla temporal: mostramos lo último que sabíamos.
        players.push({ ...old, live: null, stale: true });
      } else {
        errors.push({ gameName: acc.gameName, tagLine: acc.tagLine, platform: acc.platform, message: e.message });
      }
    }
    await sleep(150);
  }

  const vigentes = new Set(players.map(keyOf));
  for (const key of Object.keys(control.cuentas)) if (!vigentes.has(key)) delete control.cuentas[key];
  const data = { generatedAt: new Date().toISOString(), ddragonVersion: dd.version, notice, players, errors, control };
  Object.defineProperty(data, 'champions', { value: dd.champions, enumerable: false });
  Object.defineProperty(data, 'usadas', { value: () => pedidos - antesDeEsta, enumerable: false });
  Object.defineProperty(data, 'cupo', { value: () => Math.min(CUPO_CORRIDA, CUPO - recien) - data.usadas(), enumerable: false });
  return data;
}

// Historial de elo (data/historial.json). Si el archivo existe pero no se puede leer, no se
// toca: empezar uno nuevo encima borraría lo que ya se anotó.
export async function actualizarHistorial(data, inicio, path = 'data/historial.json') {
  let before = null;
  let beforeText = '';
  try {
    beforeText = await readFile(path, 'utf8');
    before = JSON.parse(beforeText);
  } catch (e) {
    if (e.code !== 'ENOENT') { console.warn('No pude leer el historial, lo dejo como está:', e.message); return null; }
  }
  const now = Date.parse(data.generatedAt);
  const state = data.notice ? before : updateHistorial(before, data.players, now);
  if (!state) return null;
  const next = textoHistorial(state);
  if (!data.notice && next !== beforeText.replace(/\r\n/g, '\n')) await writeFile(path, next);
  anotarLp(state, data.logros?.ultimas);
  return inicio ? summarizeHistorial(state, data.players, { inicio, now }) : null;
}

async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return fallback; }
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const accounts = JSON.parse(await readFile('data/accounts.json', 'utf8'));
  const data = await run({ accounts });

  // Logros: el estado vive en data/logros.json (la Action lo sube al repo si cambió)
  const raw = await readJson('data/challenge.json', {});
  // Si llegó la fecha de "reinicio" (inicio de la temporada), los logros arrancan de cero ese día.
  const reinicio = raw.reinicio && Date.now() >= inicioMs(raw.reinicio);
  const config = { ...raw, inicio: reinicio ? raw.reinicio : raw.inicio };
  if (reinicio) console.log(`Logros: temporada nueva desde ${raw.reinicio}.`);
  // Para la sección "Reglas" de la página (lo que no esté cargado no se muestra).
  data.challenge = { fin: raw.fin || null, premio: raw.premio || null, reglas: raw.reglas || null };
  const before = await readJson('data/logros.json', null);
  // Se guarda el texto original: updateLogros modifica el estado en el lugar.
  const beforeText = before ? JSON.stringify(before, null, 1) + '\n' : '';
  if (!data.notice) {
    try {
      const { state, summary } = await updateLogros({
        state: before, config, players: data.players, champions: data.champions,
        riot: (url) => riot(url), control: data.control, cupo: data.cupo,
      });
      data.logros = summary;
      const next = JSON.stringify(state, null, 1) + '\n';
      if (next !== beforeText) await writeFile('data/logros.json', next);
    } catch (e) {
      console.warn('No pude actualizar los logros:', e.message);
    }
  }
  // Sin Riot (key vencida, caída) quedan los logros guardados. Si justo cambió la fecha de inicio,
  // esos ya no valen: arrancan vacíos, para que la página muestre igual que el challenge empezó.
  if (!data.logros && (before || config.inicio)) {
    const base = before && (!config.inicio || before.inicio === config.inicio) ? before : emptyState(config.inicio);
    data.logros = summarize(base, Date.now() >= inicioMs(base.inicio));
  }

  try {
    const carrera = await actualizarHistorial(data, config.inicio);
    if (carrera) data.carrera = carrera;
  } catch (e) {
    console.warn('No pude actualizar el historial:', e.message);
  }

  data.control.pedidos = data.usadas();
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(data));
  const enPartida = data.players.filter((p) => p.live).length;
  console.log(`✓ ${data.players.length} cuentas, ${enPartida} en partida, ${data.errors.length} con error, ${data.control.pedidos} consultas a Riot.${data.notice ? ' Aviso: ' + data.notice : ''}`);
}
