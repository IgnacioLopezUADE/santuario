// scripts/actualizar.mjs
// Lo corre la GitHub Action cada ~5 minutos. Lee data/accounts.json, consulta la API
// oficial de Riot (con la key guardada como secret) y escribe data.json, que es lo
// único que lee la página. La key nunca llega al navegador.
//
// Uso:  RIOT_API_KEY=RGAPI-... node scripts/actualizar.mjs _site/data.json

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { updateLogros, inicioMs } from './logros.mjs';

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

export async function riot(url, { fetchImpl = fetch, retries = 2 } = {}) {
  const r = await fetchImpl(url, { headers: { 'X-Riot-Token': RIOT_API_KEY } });
  if (r.status === 429 && retries > 0) {
    const wait = Number(r.headers?.get?.('retry-after') || 5);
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
export async function lookup(acc, dd, fetchImpl = fetch) {
  const platform = acc.platform;
  const region = PLATFORM_TO_REGION[platform];
  if (!region) throw new RiotError(400, `Servidor desconocido: ${platform}`);
  const opts = { fetchImpl };

  const account = await riot(
    `https://${region}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(acc.gameName)}/${encodeURIComponent(acc.tagLine)}`,
    opts,
  );
  const puuid = account.puuid;
  const summoner = await riot(`https://${platform}.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/${puuid}`, opts);

  let entries = [];
  try {
    entries = await riot(`https://${platform}.api.riotgames.com/lol/league/v4/entries/by-puuid/${puuid}`, opts);
  } catch (e) {
    if (e.status === 403) throw e;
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
      champion: champ ? { name: champ.name, iconUrl: champ.iconUrl } : null,
    };
  } catch (e) {
    if (e.status !== 404) console.warn(`  sin dato de partida para ${acc.gameName}: ${e.message}`);
  }

  // Campeón más jugado: el de más puntos de maestría (Champion-Mastery-V4).
  let topChampion = null;
  try {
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
  }

  return {
    puuid,
    gameName: account.gameName,
    tagLine: account.tagLine,
    platform,
    platformLabel: PLATFORM_LABELS[platform] || platform,
    profileIconUrl: `https://ddragon.leagueoflegends.com/cdn/${dd.version}/img/profileicon/${summoner.profileIconId}.png`,
    level: summoner.summonerLevel,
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
}

const keyOf = (a) => `${a.gameName}#${a.tagLine}@${a.platform}`.toLowerCase();

async function loadPrevious(fetchImpl = fetch) {
  if (!PAGES_URL) return null;
  try {
    const r = await fetchImpl(`${PAGES_URL}/data.json?t=${Date.now()}`);
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

// ---------- Main ----------
export async function run({ accounts, fetchImpl = fetch, previous = undefined } = {}) {
  const prev = previous === undefined ? await loadPrevious(fetchImpl) : previous;
  const prevByKey = new Map((prev?.players || []).map((p) => [keyOf(p), p]));
  const dd = await loadDdragon(fetchImpl);

  const players = [];
  const errors = [];
  let notice = null;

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
      players.push(await lookup(acc, dd, fetchImpl));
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

  const data = { generatedAt: new Date().toISOString(), ddragonVersion: dd.version, notice, players, errors };
  Object.defineProperty(data, 'champions', { value: dd.champions, enumerable: false });
  return data;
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
  const before = await readJson('data/logros.json', null);
  // Se guarda el texto original: updateLogros modifica el estado en el lugar.
  const beforeText = before ? JSON.stringify(before, null, 1) + '\n' : '';
  if (!data.notice) {
    try {
      const { state, summary } = await updateLogros({
        state: before, config, players: data.players, champions: data.champions,
        riot: (url) => riot(url),
      });
      data.logros = summary;
      const next = JSON.stringify(state, null, 1) + '\n';
      if (next !== beforeText) await writeFile('data/logros.json', next);
    } catch (e) {
      console.warn('No pude actualizar los logros:', e.message);
    }
  }
  if (!data.logros && before) {
    const { summarize } = await import('./logros.mjs');
    data.logros = summarize(before, Date.now() >= inicioMs(before.inicio));
  }

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(data));
  const enPartida = data.players.filter((p) => p.live).length;
  console.log(`✓ ${data.players.length} cuentas, ${enPartida} en partida, ${data.errors.length} con error.${data.notice ? ' Aviso: ' + data.notice : ''}`);
}
