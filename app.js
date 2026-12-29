// app.js — Santuario. Vanilla JS, sin dependencias.
// Lee data.json (lo genera la GitHub Action cada pocos minutos) y, en modo administrador,
// edita data/accounts.json en el repo a través de la API de GitHub.

// Si la página no está en usuario.github.io/repo (por ej. con dominio propio),
// escribí acá el repo a mano: 'usuario/repo'.
const CONFIG = { repo: '' };

// Fotos de campeones: salen de Data Dragon. Si una no carga, quedan las iniciales.
// Para mostrar siempre las iniciales, poné esto en false.
const USE_CHAMPION_PHOTOS = true;
// Las ilustraciones usan una skin al azar de cada campeón, sorteada al abrir la página.
// Para mostrar siempre el aspecto base, poné esto en false.
const USE_SKINS = true;

const ACCOUNTS_PATH = 'data/accounts.json';
const CHALLENGE_PATH = 'data/challenge.json';
const REFRESH_MS = 30_000;
const LIVE_MAX_DATA_AGE = 20 * 60_000; // datos de hace más de 20 min: no se muestra "en vivo"
const LIVE_MAX_GAME = 75 * 60_000;     // ninguna partida de SoloQ dura más de ~75 min
const TOKEN_KEY = 'santuario_gh_token';

// Vista de demostración: con ?demo al final de la dirección se muestran datos inventados
// (data/demo.json) para ver cómo queda la página con la temporada en curso.
const DEMO = new URLSearchParams(location.search).has('demo');
const DATA_URL = DEMO ? 'data/demo.json' : 'data.json';

const TIER_ORDER = ['UNRANKED', 'IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const RANK_VALUE = { IV: 0, III: 1, II: 2, I: 3 };
const APEX = ['MASTER', 'GRANDMASTER', 'CHALLENGER'];
const PLATFORM_LABELS = { na1: 'Norteamérica', br1: 'Brasil', la1: 'LAN', la2: 'LAS', euw1: 'Europa Oeste', eun1: 'Europa Este (NIE)', tr1: 'Turquía', ru: 'Rusia', kr: 'Corea', jp1: 'Japón', oc1: 'Oceanía', ph2: 'Filipinas', sg2: 'Singapur', th2: 'Tailandia', tw2: 'Taiwán', vn2: 'Vietnam' };

const state = {
  data: null,
  token: DEMO ? null : safeStorage('get', TOKEN_KEY), // en la demo no hay modo administrador
  repo: CONFIG.repo || inferRepo(),
  accounts: null,
  accountsSha: null,
  open: new Set(), // filas desplegadas
  inicioNuevo: null, // se inició a mano recién y la página publicada todavía no lo sabe
};

const $ = (id) => document.getElementById(id);

// ---------- utilidades ----------
function safeStorage(op, key, value) {
  try {
    if (op === 'get') return localStorage.getItem(key);
    if (op === 'set') localStorage.setItem(key, value);
    if (op === 'del') localStorage.removeItem(key);
  } catch { /* modo privado */ }
  return null;
}

function inferRepo() {
  const host = location.hostname;
  if (!host.endsWith('.github.io')) return '';
  const owner = host.replace('.github.io', '');
  const first = location.pathname.split('/').filter(Boolean)[0];
  return first ? `${owner}/${first}` : `${owner}/${host}`;
}

function escapeHTML(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const keyOf = (a) => `${a.gameName}#${a.tagLine}@${a.platform}`.toLowerCase();

function eloScore(acc) {
  const tierIndex = TIER_ORDER.indexOf(acc.tier || 'UNRANKED');
  const rankValue = APEX.includes(acc.tier) ? 0 : (RANK_VALUE[acc.rank] ?? 0);
  return tierIndex * 1_000_000 + rankValue * 10_000 + (acc.lp || 0);
}

function showToast(message, type = '') {
  const toast = $('toast');
  toast.textContent = message;
  toast.className = `toast ${type}`;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.add('hidden'), 3600);
}

function ago(iso) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'hace instantes';
  const m = Math.round(s / 60);
  if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60);
  return h < 24 ? `hace ${h} h` : `hace ${Math.round(h / 24)} d`;
}

function clock(startedAt) {
  if (!startedAt) return 'cargando';
  const s = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function initials(name) {
  const parts = String(name || '').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)).toUpperCase();
}

// Las iniciales quedan debajo de la foto: si la foto no carga, se ven igual.
function champThumb(champ) {
  if (!champ) return '<span class="champ is-empty" aria-hidden="true">–</span>';
  const foto = USE_CHAMPION_PHOTOS && champ.iconUrl ? `<img src="${escapeHTML(champ.iconUrl)}" alt="" loading="lazy" onerror="this.remove()" />` : '';
  return `<span class="champ" aria-hidden="true">${escapeHTML(initials(champ.name))}${foto}</span>`;
}

// ---------- modales (como en el diseño original) ----------
function openModal(id) {
  $(id).classList.remove('hidden');
  ($(id).querySelector('input') || $(id).querySelector('button')).focus();
}
function closeModal(id) {
  $(id).classList.add('hidden');
  if (id === 'loginModal') { $('loginForm').reset(); $('loginError').classList.add('hidden'); }
  if (id === 'startModal') $('startError').classList.add('hidden');
  if (id === 'addModal') { $('searchForm').reset(); $('searchError').classList.add('hidden'); }
}
document.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', () => closeModal(btn.dataset.close)));
document.querySelectorAll('.modal-overlay').forEach((overlay) => {
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(overlay.id); });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.querySelectorAll('.modal-overlay:not(.hidden)').forEach((m) => closeModal(m.id));
});

// ---------- barra superior ----------
function renderTopbar() {
  const el = $('topbarActions');
  if (DEMO) {
    el.innerHTML = `<a class="btn btn-ghost" href="./">Salir de la demostración</a>`;
    return;
  }
  if (state.token) {
    el.innerHTML = `
      <span class="admin-tag">Modo administrador</span>
      <button class="btn btn-primary" id="openAddBtn" type="button">Agregar cuenta</button>
      <button class="btn btn-ghost" id="logoutBtn" type="button">Salir</button>`;
    $('openAddBtn').addEventListener('click', () => openModal('addModal'));
    $('logoutBtn').addEventListener('click', logout);
  } else {
    el.innerHTML = `<button class="btn btn-ghost" id="loginBtn2" type="button">Modo administrador</button>`;
    $('loginBtn2').addEventListener('click', () => openModal('loginModal'));
  }
}

// ---------- datos ----------
// La demo guarda fechas fijas: se corren todas juntas para que parezca recién actualizada.
let demoDelta = null;
function demoAlDia(data) {
  demoDelta ??= Date.now() - 2 * 60_000 - Date.parse(data.generatedAt);
  const mover = (v, k) => {
    if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v)) return new Date(Date.parse(v) + demoDelta).toISOString();
    if (k === 'startedAt' && typeof v === 'number' && v > 0) return v + demoDelta;
    if (Array.isArray(v)) return v.map((x) => mover(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([kk, x]) => [kk, mover(x, kk)]));
    return v;
  };
  return { ...mover(data), generatedAt: new Date(Date.now() - 2 * 60_000).toISOString() };
}

// GitHub Pages puede servir data.json con hasta 10 minutos de atraso. La publicación deja también
// una copia por minuto (vivo/<minuto>.json): como esa dirección es nueva, llega al día. Si no
// está (la cadena de actualizaciones se cortó), se usa data.json y se vuelve a probar más tarde.
let sinCopiasHasta = 0;
async function pedirDatos() {
  if (!DEMO && Date.now() >= sinCopiasHasta) {
    const r = await fetch(`vivo/${Math.floor(Date.now() / 60_000)}.json`, { cache: 'no-cache' }).catch(() => null);
    if (r?.ok) return r;
    sinCopiasHasta = Date.now() + 3 * 60_000;
  }
  return fetch(DATA_URL, { cache: 'no-cache' });
}

async function loadAccounts() {
  try {
    const r = await pedirDatos();
    if (!r.ok) throw new Error(r.status === 404 ? 'sin-datos' : `HTTP ${r.status}`);
    const data = await r.json();
    // Nunca se vuelve para atrás: si llegó una copia más vieja que la que está a la vista, se ignora.
    if (!DEMO && Date.parse(data.generatedAt) < Date.parse(state.data?.generatedAt)) { render(); return; }
    state.data = DEMO ? demoAlDia(data) : data;
    if (state.inicioNuevo) {
      if (data.logros?.inicio === state.inicioNuevo) state.inicioNuevo = null;
      else data.logros = { ...data.logros, inicio: state.inicioNuevo };
    }
  } catch (e) {
    if (!state.data) state.data = { generatedAt: null, players: [], errors: [], notice: e.message === 'sin-datos' ? 'Todavía no corrió la primera actualización.' : 'No se pudo leer data.json.' };
  }
  render();
}

// ---------- formato ----------
const fmt = (n, d = 1) => Number(n).toLocaleString('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d });
const num = (n) => Number(n).toLocaleString('es-AR');
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const dur = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

function fecha(iso, { year = false, weekday = false } = {}) {
  return new Date(iso).toLocaleDateString('es-AR', {
    day: 'numeric', month: 'long',
    ...(year ? { year: 'numeric' } : {}), ...(weekday ? { weekday: 'long' } : {}),
    timeZone: 'America/Argentina/Buenos_Aires',
  });
}

function names(list) {
  const n = list.map((p) => escapeHTML(p.gameName));
  return n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} y ${n[n.length - 1]}`;
}

// ---------- temporada ----------
function seasonStartMs() {
  const inicio = state.data?.logros?.inicio;
  if (!inicio) return null;
  return String(inicio).includes('T') ? Date.parse(inicio) : Date.parse(`${inicio}T00:00:00-03:00`);
}

// Fin del challenge (el último día cuenta entero); null si todavía no hay fecha.
function challengeFinMs() {
  const fin = state.data?.challenge?.fin;
  const ms = fin ? Date.parse(String(fin).includes('T') ? fin : `${fin}T00:00:00-03:00`) + 86_400_000 : NaN;
  return Number.isFinite(ms) ? ms : null;
}

// 'previa' hasta que arranca la temporada; después 'temporada'.
function fase() {
  const start = seasonStartMs();
  return start && Date.now() < start ? 'previa' : 'temporada';
}

// ---------- fotos de campeones ----------
// Los logros traen solo el nombre del campeón: la foto se busca en Data Dragon una vez.
function ddVersion() {
  const d = state.data || {};
  if (d.ddragonVersion) return d.ddragonVersion;
  const m = (d.players || []).map((p) => p.profileIconUrl).find(Boolean)?.match(/cdn\/([^/]+)\//);
  return m ? m[1] : '15.1.1';
}

const champIcons = new Map(); // nombre -> url
let champIconsAsked = false;
let champIconsListos = false; // ya respondió Data Dragon (bien o mal)
async function loadChampIcons() {
  if (!USE_CHAMPION_PHOTOS || champIconsAsked) return;
  champIconsAsked = true;
  try {
    const v = ddVersion();
    const r = await fetch(`https://ddragon.leagueoflegends.com/cdn/${v}/data/es_AR/champion.json`);
    const json = await r.json();
    for (const c of Object.values(json.data || {})) {
      champIcons.set(c.name, `https://ddragon.leagueoflegends.com/cdn/${v}/img/champion/${c.image?.full || `${c.id}.png`}`);
    }
  } catch { /* sin fotos: quedan las iniciales */ }
  champIconsListos = true;
  render();
}
// Skins de cada campeón: Data Dragon las lista en un archivo por campeón, que se pide una vez.
const champSkins = new Map();  // id del campeón -> números de skin (null mientras se pide)
const skinSorteada = new Map(); // "cuenta|campeón" -> skin que le tocó al abrir la página
let skinsTimer = null;
function skinsOf(id) {
  if (champSkins.has(id)) return champSkins.get(id);
  champSkins.set(id, null);
  fetch(`https://ddragon.leagueoflegends.com/cdn/${ddVersion()}/data/es_AR/champion/${id}.json`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error('sin skins'))))
    // los chromas (variantes de color, con parentSkin) no tienen ilustración propia: se dejan afuera
    .then((json) => champSkins.set(id, (json.data?.[id]?.skins || []).filter((x) => x.num > 0 && x.parentSkin === undefined).map((x) => x.num)))
    .catch(() => champSkins.set(id, [])) // sin lista: queda el aspecto base
    .then(() => { clearTimeout(skinsTimer); skinsTimer = setTimeout(render, 60); });
  return null;
}

// Ilustración de un campeón (el recorte centrado de Data Dragon), a partir de la dirección de su ícono.
// quien: a quién representa; cada cuenta conserva la skin que le tocó mientras la página esté abierta,
// y dos cuentas con el mismo campeón reciben skins distintas si hay para repartir.
function artUrl(champ, quien = '') {
  const id = USE_CHAMPION_PHOTOS && champ?.iconUrl?.match(/champion\/([^/.]+)\.png/)?.[1];
  if (!id) return null;
  const url = (n) => `https://ddragon.leagueoflegends.com/cdn/img/champion/centered/${id}_${n}.jpg`;
  if (!USE_SKINS) return { src: url(0) };
  const skins = skinsOf(id);
  if (!skins) return null; // todavía no llegó la lista de skins
  if (!skins.length) return { src: url(0) };
  const clave = `${quien}|${id}`;
  if (!skinSorteada.has(clave)) {
    const usadas = new Set([...skinSorteada].filter(([k]) => k.endsWith(`|${id}`)).map(([, n]) => n));
    const libres = skins.filter((n) => !usadas.has(n));
    const bolsa = libres.length ? libres : skins;
    skinSorteada.set(clave, bolsa[Math.floor(Math.random() * bolsa.length)]);
  }
  return { src: url(skinSorteada.get(clave)), base: url(0) };
}
function artImg(champ, cls, quien) {
  const art = artUrl(champ, quien);
  if (!art) return '';
  // si la skin no carga se prueba el aspecto base; si tampoco, la imagen se quita
  const alFallar = art.base ? `this.onerror=()=>this.remove();this.src='${art.base}'` : 'this.remove()';
  return `<img class="${cls}" src="${art.src}" alt="" loading="lazy" decoding="async" data-arte onload="arteLista(this)" onerror="${alFallar}" />`;
}

// Las ilustraciones aparecen de a poco cuando terminan de cargar. Las que ya se vieron van
// directo, para que no parpadeen al volver a dibujar.
const artesVistas = new Set();
function arteLista(img) {
  artesVistas.add(img.src);
  img.classList.add('is-lista');
}
function armar(html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  t.content.querySelectorAll('img[data-arte]').forEach((img) => { if (artesVistas.has(img.src)) img.classList.add('is-lista'); });
  return t.content;
}
// Dibuja una lista cambiando solo los elementos que son distintos de la vez anterior.
const dibujado = new Map();
function pintarLista(el, piezas) {
  const antes = dibujado.get(el);
  dibujado.set(el, piezas);
  if (!antes || antes.length !== piezas.length || el.children.length !== piezas.length) { el.replaceChildren(armar(piezas.join(''))); return; }
  piezas.forEach((html, i) => { if (html !== antes[i]) el.children[i].replaceWith(armar(html.trim())); });
}
// El campeón que representa a una cuenta: el que juega ahora, el que más jugó en el
// challenge o, si todavía no hay partidas, el de más maestría.
function champDe(p, j) {
  if (p.live?.champion?.iconUrl) return p.live.champion;
  const jugado = j?.campeones?.[0]?.champion;
  if (jugado && USE_CHAMPION_PHOTOS) {
    const c = champByName(jugado);
    if (c.iconUrl) return c;
    if (!champIconsListos) return null; // todavía se está buscando su foto
  }
  return p.topChampion || null;
}
function champByName(name) {
  if (!champIcons.has(name)) loadChampIcons(); // solo se pide cuando hace falta
  return { name, iconUrl: champIcons.get(name) || null };
}

// ---------- tabla ----------
function rankSuffix(p) {
  if (!p.tier || APEX.includes(p.tier)) return '';
  return ` ${p.rank}`;
}

// LP "corridos" para medir la distancia entre dos cuentas: cada división son 100 LP y
// cada tier, 400. De Maestro para arriba no hay divisiones: cuentan los LP sobre Maestro.
function ladderLp(p) {
  if (!p.tier || p.queueType !== 'solo') return null;
  if (APEX.includes(p.tier)) return 2800 + (p.lp || 0);
  return (TIER_ORDER.indexOf(p.tier) - 1) * 400 + (RANK_VALUE[p.rank] ?? 0) * 100 + (p.lp || 0);
}

// Puestos que ganó (+) o perdió (−) cada cuenta en las últimas 24 horas. Solo cuentan
// las que tienen elo de Solo/Duo, que es lo que guarda el historial.
function movimientos(players) {
  const antes = state.data?.carrera?.hace24 || {};
  const solo = players.filter((p) => ladderLp(p) != null);
  return new Map(solo.map((p, i) => [keyOf(p), antes[keyOf(p)] ? antes[keyOf(p)][0] - (i + 1) : 0]));
}
const mueveTexto = (n) => `${n > 0 ? 'subió' : 'bajó'} ${plural(Math.abs(n), 'puesto', 'puestos')} en 24 horas`;

function gapHTML(p, position, leaderLp) {
  const lp = ladderLp(p);
  if (lp == null || leaderLp == null) return '<span class="gap is-nada">–</span>';
  if (position === 1) return '<span class="gap is-lider">Líder</span>';
  const g = leaderLp - lp;
  return g <= 0 ? '<span class="gap">Igualado</span>' : `<span class="gap">−${num(g)} LP</span>`;
}

function rachaTexto(j) {
  const r = j?.racha || 0;
  if (Math.abs(r) < 3) return '';
  return `${Math.abs(r)} ${r > 0 ? 'ganadas' : 'perdidas'} al hilo`;
}

function formaHTML(j) {
  if (!j?.forma?.length) return '<span class="forma is-nada">–</span>';
  const racha = rachaTexto(j);
  return `<span class="forma">${j.forma.map((w) => `<i class="${w ? 'v' : 'd'}"></i>`).join('')}</span>
    ${racha ? `<span class="racha ${j.racha > 0 ? 'is-buena' : 'is-mala'}">${racha}</span>` : ''}`;
}

function liveLabel(live) {
  return `${live.champion?.name || 'un campeón'} en ${live.queueLabel}`;
}

function detailItem(thumb, label, value, sub, extraClass = '') {
  return `<div class="dato ${extraClass}">
      ${thumb}
      <div>
        <div class="dato-rotulo">${label}</div>
        <div class="dato-valor">${value}</div>
        ${sub ? `<div class="dato-sub">${sub}</div>` : ''}
      </div>
    </div>`;
}

function detailsHTML(p, j, isNew) {
  const items = [];
  if (p.live) {
    items.push(detailItem(champThumb(p.live.champion), 'Jugando ahora',
      escapeHTML(p.live.champion?.name || 'Campeón desconocido'),
      `${escapeHTML(p.live.queueLabel)}, <span class="timer" data-start="${p.live.startedAt}">${clock(p.live.startedAt)}</span>`, 'is-live'));
  }
  if (!j) items.push(detailItem(champThumb(null), 'En el challenge', 'Sin partidas todavía', 'Cuenta desde el inicio del challenge'));
  else {
    const wr = j.partidas ? Math.round((j.victorias / j.partidas) * 100) : 0;
    const racha = rachaTexto(j);
    items.push(detailItem(`<span class="champ is-kda" aria-hidden="true">${fmt(j.kda, 1)}</span>`, 'En el challenge',
      `${plural(j.partidas, 'partida', 'partidas')}, ${wr}% ganadas`, `KDA de ${fmt(j.kda, 2)}${racha ? `. ${racha}` : ''}`));
  }
  items.push(p.topChampion
    ? detailItem(champThumb(p.topChampion), 'Más maestría', escapeHTML(p.topChampion.name), `${num(p.topChampion.points)} puntos, nivel ${p.topChampion.level}`)
    : detailItem(champThumb(null), 'Más maestría', 'Sin datos todavía', ''));
  const listas = [
    detalleLista('Campeones', (j?.campeones || []).map((c) => ({ ...c, nombre: c.champion, foto: champThumb(champByName(c.champion)) }))),
    detalleLista('Roles', (j?.roles || []).map((r) => ({ ...r, nombre: ROL_NOMBRES[r.rol] || r.rol }))),
  ].filter(Boolean);
  return `<div class="detalle ${isNew ? 'is-nuevo' : ''}">${items.join('')}${listas.length ? `<div class="detalle-listas">${listas.join('')}</div>` : ''}</div>`;
}

// Cuánto jugó y cuánto ganó con cada campeón o en cada rol. La marca de la barra es el 50%.
const ROL_NOMBRES = { TOP: 'Top', JUNGLE: 'Jungla', MIDDLE: 'Mid', BOTTOM: 'ADC', UTILITY: 'Support' };
function detalleLista(titulo, filas) {
  if (!filas.length) return '';
  return `<section class="detalle-lista"><h3>${titulo}</h3><ul>${filas.map((f) => {
    const wr = f.wins == null ? null : Math.round((f.wins / f.games) * 100);
    return `<li class="${f.foto ? 'con-foto' : ''}">${f.foto || ''}<span>${escapeHTML(f.nombre)}</span><span class="cuantas">${plural(f.games, 'partida', 'partidas')}</span>${wr == null ? '' : `<span class="wr-barra"><i class="${wr >= 50 ? 'is-arriba' : ''}" style="width:${wr}%"></i></span><b>${wr}%</b>`}</li>`;
  }).join('')}</ul></section>`;
}

function rowHTML(p, { position, isAdmin, leaderLp, mueve = 0, duo = '' }) {
  const label = `${p.gameName}#${p.tagLine}`;
  const key = keyOf(p);
  const open = state.open.has(key);
  const j = state.data?.logros?.jugadores?.[key];
  const platformLabel = PLATFORM_LABELS[p.platform] || p.platformLabel || p.platform;
  const total = (p.wins || 0) + (p.losses || 0);
  const wr = total ? Math.round((p.wins / total) * 1000) / 10 : 0;
  // Los avisos van primero y en un elemento propio: en pantallas chicas es lo único que queda de esta línea.
  const avisos = [duo, p.queueType === 'flex' ? 'ranked Flex' : '', p.stale ? 'sin actualizar' : ''].filter(Boolean).join(', ');
  const rol = j?.roles?.[0] ? ROL_NOMBRES[j.roles[0].rol] || j.roles[0].rol : ''; // el que más jugó en el challenge
  const resto = [platformLabel, p.level ? `nivel ${p.level}` : ''].filter(Boolean).join(', ');
  const elo = p.tier ? `${p.tierLabel}${rankSuffix(p)}, ${p.lp} LP` : 'sin clasificar';
  const aria = `${position ? `Puesto ${position}` : 'Sin puesto'}, ${label}, ${elo}${total ? `, ${fmt(wr)}% de victorias, ${p.wins} ganadas y ${p.losses} perdidas` : ''}${rol ? `, juega más de ${rol}` : ''}${avisos ? `, ${avisos}` : ''}${mueve ? `, ${mueveTexto(mueve)}` : ''}${p.live ? `, en partida con ${liveLabel(p.live)}` : ''}. Ver detalle`;
  return `
    <li class="jugador ${position && position <= 3 ? `is-p${position}` : ''} ${p.live ? 'is-live' : ''} ${p.tier ? '' : 'is-sin-elo'}" data-key="${escapeHTML(key)}">
      <button class="fila" type="button" aria-expanded="${open}" aria-label="${escapeHTML(aria)}">
        ${artImg(champDe(p, j), 'fila-arte', key)}
        <span class="c-pos">${position || '–'}${mueve ? `<span class="mov ${mueve > 0 ? 'is-sube' : 'is-baja'}" title="${escapeHTML(mueveTexto(mueve))}">${Math.abs(mueve)}</span>` : ''}</span>
        <span class="c-quien">
          <img class="avatar" src="${escapeHTML(p.profileIconUrl)}" alt="" width="44" height="44" loading="lazy" />
          <span class="quien">
            <span class="nombre-linea">
              <span class="nombre">${escapeHTML(p.gameName)}<span class="tag">#${escapeHTML(p.tagLine)}</span></span>
              ${p.live ? `<span class="en-vivo" title="${escapeHTML(liveLabel(p.live))}"><span class="dot" aria-hidden="true"></span><span class="en-vivo-texto">En vivo</span></span>` : ''}
            </span>
            <span class="sub">${rol ? `<span class="sub-rol" title="Rol más jugado">${escapeHTML(rol)}</span>` : ''}${avisos ? `${rol ? ', ' : ''}<span class="sub-aviso">${escapeHTML(avisos)}</span>` : ''}<span class="sub-resto">${(rol || avisos) && resto ? ', ' : ''}${escapeHTML(resto)}</span></span>
          </span>
        </span>
        <span class="c-elo">
          ${p.tier
            ? `<img class="emblema" src="img/ranks/${p.tier.toLowerCase()}.png" alt="" width="40" height="40" onerror="this.style.visibility='hidden'" />`
            : '<span class="emblema is-vacio"></span>'}
          <span class="elo">
            <span class="tier">${escapeHTML(p.tierLabel)}${rankSuffix(p)}</span>
            <span class="lp">${p.tier ? `${num(p.lp)} LP` : 'sin partidas ranked'}</span>
          </span>
        </span>
        <span class="cifras">
        <span class="c-gap">${gapHTML(p, position, leaderLp)}</span>
        <span class="c-forma">${formaHTML(j)}</span>
        <span class="c-wr">
          <span class="wr-num">${total ? `${fmt(wr)}%` : '–'}</span>
          <span class="wr-barra ${total ? '' : 'is-nada'}"><i class="${wr >= 50 ? 'is-arriba' : ''}" style="width:${wr}%"></i></span>
        </span>
        <span class="c-vd">${total ? `<b>${p.wins}</b><span> / ${p.losses}</span>` : '<span>–</span>'}</span>
        </span>
        <span class="chev" aria-hidden="true"></span>
      </button>
      ${isAdmin ? `<button class="quitar" type="button" title="Quitar a ${escapeHTML(label)}" aria-label="Quitar a ${escapeHTML(label)}" data-remove="${escapeHTML(key)}" data-label="${escapeHTML(label)}">✕</button>` : ''}
      ${open ? detailsHTML(p, j, state.justOpened === key) : ''}
    </li>`;
}

function render() {
  const d = state.data;
  if (!d) return;
  document.body.dataset.fase = fase();

  // "En vivo" solo si el dato es reciente: si la página no se actualizó hace rato, o la
  // partida lleva demasiado tiempo, se asume que ya terminó.
  const dataAge = d.generatedAt ? Date.now() - Date.parse(d.generatedAt) : Infinity;
  const liveOk = (live) => live && dataAge < LIVE_MAX_DATA_AGE && (!live.startedAt || Date.now() - live.startedAt < LIVE_MAX_GAME);
  const players = [...(d.players || [])]
    .map((p) => (p.live && !liveOk(p.live) ? { ...p, live: null } : p))
    .sort((a, b) => eloScore(b) - eloScore(a) || a.gameName.localeCompare(b.gameName, 'es'));
  const isAdmin = !!state.token;
  const leaderLp = players.length ? ladderLp(players[0]) : null;
  const mueve = movimientos(players);
  const duos = duosDe(players);
  const conForma = players.some((p) => d.logros?.jugadores?.[keyOf(p)]);

  const board = $('board');
  board.classList.toggle('is-admin', isAdmin);
  board.classList.toggle('sin-forma', !conForma);
  board.classList.toggle('is-vacia', players.length === 0);
  $('emptyState').classList.toggle('hidden', players.length > 0 || !d.generatedAt);
  // Sin elo no hay puesto: van al final, sin número.
  pintarLista($('accountsGrid'), players.map((p, i) => rowHTML(p, { position: p.tier ? i + 1 : 0, isAdmin, leaderLp, mueve: mueve.get(keyOf(p)), duo: duoTexto(duos, keyOf(p)) })));

  renderCountdown();
  renderLiveStrip(players, dataAge >= LIVE_MAX_DATA_AGE, duos);
  renderPartidas(players);
  renderLogros(d.logros);
  renderCarrera(players);
  renderCara(players);
  renderReglas();
  renderDuos(duos);
  renderAdminPanel();
  renderUpdated();
}

// Una sola escucha para toda la tabla: abrir o cerrar una fila, o quitar una cuenta.
$('accountsGrid').addEventListener('click', (e) => {
  const remove = e.target.closest('[data-remove]');
  if (remove) { removeAccount(remove.dataset.remove, remove.dataset.label); return; }
  const fila = e.target.closest('.fila');
  if (!fila) return;
  const k = fila.closest('.jugador').dataset.key;
  state.open.has(k) ? state.open.delete(k) : state.open.add(k);
  state.justOpened = state.open.has(k) ? k : null;
  render();
  state.justOpened = null;
  $('accountsGrid').querySelector(`.jugador[data-key="${CSS.escape(k)}"] .fila`)?.focus();
});

// ---------- últimas partidas ----------
const PARTIDAS_A_LA_VISTA = 6;
let partidasTodas = false;
function renderPartidas(players) {
  const cuentas = new Map(players.map((p) => [keyOf(p), p]));
  const lista = fase() === 'temporada' ? (state.data?.logros?.ultimas || []).filter((p) => cuentas.has(p.key)) : [];
  $('partidas').classList.toggle('hidden', !lista.length);
  pintarLista($('partidasLista'), (partidasTodas ? lista : lista.slice(0, PARTIDAS_A_LA_VISTA)).map((p) => partidaHTML(p, cuentas.get(p.key))));
  const mas = $('partidasMas');
  mas.classList.toggle('hidden', lista.length <= PARTIDAS_A_LA_VISTA);
  mas.textContent = partidasTodas ? 'Ver menos' : `Ver las últimas ${lista.length}`;
  mas.setAttribute('aria-expanded', String(partidasTodas));
}
$('partidasMas').addEventListener('click', () => {
  partidasTodas = !partidasTodas;
  render();
  if (!partidasTodas) $('partidas').scrollIntoView({ block: 'nearest' });
});

// Lo especial de una partida, con el mismo ícono que su logro.
function especiales(p) {
  const veces = (n, que) => (n > 1 ? `${que} x${n}` : que);
  return [
    p.penta && ['pentagrama', veces(p.penta, 'Pentakill'), 'is-penta'],
    p.quadra && ['masPentas', veces(p.quadra, 'Quadrakill')],
    p.aegis && ['escudoValor', 'Aegis de Valor', 'is-aegis', 'Le tocó autofill, así que tuvo Aegis de Valor: si gana, los LP valen doble'],
    p.mvp && ['mvp', 'MVP', '', 'El mejor KDA del equipo ganador'],
    p.fb && ['primeraSangre', 'First blood'],
    p.d === 0 && ['imparable', 'Sin muertes'],
  ].filter(Boolean).map(([icono, texto, clase = '', titulo = texto]) =>
    `<span class="especial ${clase}" title="${titulo}">${ico(icono)}<span>${texto}</span></span>`).join('');
}

function partidaHTML(p, cuenta) {
  const kda = (p.k + p.a) / Math.max(1, p.d);
  const hace = Date.now() - Date.parse(p.at) < DIA ? ago(p.at) : `el ${fecha(p.at)}`;
  const lp = p.lp == null ? '' : `${p.lp > 0 ? '+' : p.lp < 0 ? '−' : ''}${Math.abs(p.lp)} LP`;
  return `
    <li class="partida ${p.win ? 'is-ganada' : 'is-perdida'}">
      ${artImg(champByName(p.champion), 'partida-arte', p.key)}
      <img class="partida-foto" src="${escapeHTML(cuenta.profileIconUrl)}" alt="" width="40" height="40" loading="lazy" onerror="this.style.visibility='hidden'" />
      <span class="partida-quien"><b>${escapeHTML(cuenta.gameName)}</b><span>${hace}</span></span>
      <span class="partida-champ"><b>${escapeHTML(p.champion)}</b><span>${ROL_NOMBRES[p.rol] || ''}</span></span>
      <span class="partida-extras">${especiales(p)}</span>
      <span class="partida-kda"><b>${p.k} / ${p.d} / ${p.a}</b><span>KDA ${fmt(kda)}</span></span>
      <span class="partida-dur">${dur(p.segundos)}</span>
      <span class="partida-res"><b>${p.win ? 'Ganada' : 'Perdida'}</b>${lp ? `<span>${lp}</span>` : ''}</span>
    </li>`;
}

// ---------- dúos (prohibidos en el challenge) ----------
// Junta lo que ya se jugó (lo arma el script) con lo que se está jugando ahora: dos cuentas
// en la misma partida de SoloQ y en el mismo equipo. Antes del inicio no hay nada que avisar.
const POSIBLE_DUO_DIAS = 3;
function duosDe(players) {
  if (fase() !== 'temporada') return [];
  const actuales = new Map(players.map((p) => [keyOf(p), p]));
  const pares = new Map();
  for (const d of state.data?.logros?.duos || []) {
    const cuentas = d.cuentas.map((c) => actuales.get(c.key));
    // Una coincidencia suelta se avisa unos días y después se va; un dúo queda toda la temporada.
    const reciente = d.veces > d.enContra && Date.now() - Date.parse(d.partidas[0]?.at) < POSIBLE_DUO_DIAS * DIA;
    if (cuentas.every(Boolean) && (d.nivel === 'duo' || reciente)) pares.set(d.cuentas.map((c) => c.key).join('|'), { ...d, cuentas, ahora: false });
  }
  const enSolo = players.filter((p) => p.live?.queueId === 420 && p.live.equipo);
  enSolo.forEach((a, i) => enSolo.slice(i + 1).forEach((b) => {
    if (a.live.equipo !== b.live.equipo) return;
    const cuentas = [a, b].sort((x, y) => (keyOf(x) < keyOf(y) ? -1 : 1));
    const id = cuentas.map(keyOf).join('|');
    pares.set(id, { nivel: 'posible', veces: 0, ganadas: 0, enContra: 0, partidas: [], ...pares.get(id), cuentas, ahora: true });
  }));
  return [...pares].map(([id, d]) => ({ id, ...d }))
    .sort((a, b) => b.ahora - a.ahora || (b.nivel === 'duo') - (a.nivel === 'duo') || b.veces - a.veces);
}

// Para la fila de la tabla: solo cuando ya no parece casualidad.
function duoTexto(duos, key) {
  const con = duos.filter((d) => d.nivel === 'duo' && d.cuentas.some((c) => keyOf(c) === key))
    .map((d) => d.cuentas.find((c) => keyOf(c) !== key).gameName);
  return con.length ? `dúo con ${con.join(' y ')}` : '';
}

let duosHTML = '';
function renderDuos(duos) {
  const el = $('duos');
  $('duosSeccion').classList.toggle('hidden', !duos.length);
  const html = duos.map((d) => {
    const [a, b] = d.cuentas;
    const frases = [];
    if (d.ahora) frases.push('Están jugando ahora en el mismo equipo.');
    if (d.veces) {
      const como = d.veces === 1 ? (d.ganadas ? 'ganada' : 'perdida') : plural(d.ganadas, 'ganada', 'ganadas');
      frases.push(`${plural(d.veces, 'partida', 'partidas')} de SoloQ en el mismo equipo, ${como}${d.enContra ? `, y ${d.enContra} en contra` : ''}.`);
    }
    const cabeza = `
      <span class="duo-fotos" aria-hidden="true">${[a, b].map((p) => `<img src="${escapeHTML(p.profileIconUrl)}" alt="" width="40" height="40" onerror="this.style.visibility='hidden'" />`).join('')}</span>
      <span class="duo-que"><b>${d.nivel === 'duo' ? 'Dúo' : 'Posible dúo'}: ${escapeHTML(a.gameName)} y ${escapeHTML(b.gameName)}</b><span>${frases.join(' ')}</span></span>`;
    const clase = `duo ${d.nivel === 'duo' ? 'is-duo' : ''} ${d.ahora ? 'is-ahora' : ''}`;
    if (!d.partidas.length) return `<div class="${clase}"><div class="duo-cabeza">${cabeza}</div></div>`;
    return `<details class="${clase}" data-duo="${escapeHTML(d.id)}">
      <summary class="duo-cabeza">${cabeza}<span class="chev" aria-hidden="true"></span></summary>
      <ul>${d.partidas.map((p) => `
        <li><span>${cuando(Date.parse(p.at), true)}</span><span class="duo-champs">${champThumb(champByName(p.campeones[0]))}${champThumb(champByName(p.campeones[1]))}<span>${p.campeones.map(escapeHTML).join(' y ')}</span></span><span class="${p.win ? 'is-gano' : ''}">${p.win ? 'Ganada' : 'Perdida'}</span></li>`).join('')}
      </ul>${d.veces > d.partidas.length ? `<p>Se muestran las últimas ${d.partidas.length}.</p>` : ''}
    </details>`;
  }).join('');
  if (html === duosHTML) return; // sin cambios no se toca, para no cerrar lo que se está leyendo
  duosHTML = html;
  const abiertos = [...el.querySelectorAll('details[open]')].map((x) => x.dataset.duo);
  el.innerHTML = html;
  el.querySelectorAll('details').forEach((x) => { x.open = abiertos.includes(x.dataset.duo); });
}

// ---------- quién está en partida ----------
function renderLiveStrip(players, datosViejos, duos = []) {
  const live = players.filter((p) => p.live);
  const el = $('liveStrip');
  const enTemporada = fase() === 'temporada';
  el.classList.toggle('hidden', live.length === 0 && !enTemporada);
  const l = state.data?.logros;
  const start = seasonStartMs();
  const fin = challengeFinMs();
  const diaDe = (ms) => Math.floor((ms - ART) / DIA) - Math.floor((start - ART) / DIA) + 1; // días de calendario
  const dia = fin && Date.now() >= fin ? `El challenge terminó el ${fecha(fin - 1)}`
    : `Día ${diaDe(Date.now())}${fin ? ` de ${diaDe(fin - 1)}` : ''} del challenge`;
  const resumen = enTemporada && start
    ? `<p class="vivo-resumen">${dia}${l?.partidas ? `, ${plural(l.partidas, 'partida jugada', 'partidas jugadas')}` : ''}.</p>`
    : '';
  el.replaceChildren(armar(live.length
    ? `<p class="vivo-rotulo"><span class="dot" aria-hidden="true"></span>En partida ahora</p>
       <ul>${live.map((p) => `
         <li>
           ${artImg(p.live.champion, 'vivo-arte', keyOf(p))}
           ${champThumb(p.live.champion)}
           <span class="vivo-quien"><b>${escapeHTML(p.gameName)}</b><span>${escapeHTML(liveLabel(p.live))}</span></span>
           <span class="timer" data-start="${p.live.startedAt}">${clock(p.live.startedAt)}</span>
         </li>`).join('')}</ul>${duos.filter((d) => d.ahora).map((d) => `<p class="vivo-duo">${escapeHTML(d.cuentas[0].gameName)} y ${escapeHTML(d.cuentas[1].gameName)} están en el mismo equipo.</p>`).join('')}${resumen}`
    : datosViejos
      // Sin datos recientes no se sabe quién juega: se dice eso, no que no juega nadie.
      ? `<p class="vivo-rotulo is-nadie">Sin datos recientes</p>
         <p class="vivo-resumen">${state.data?.generatedAt ? `La última actualización fue ${ago(state.data.generatedAt)}. ` : ''}No se sabe quién está en partida.</p>`
      : `<p class="vivo-rotulo is-nadie">Nadie en partida ahora</p>${resumen}`));
}

// ---------- cuenta regresiva hasta el inicio de la temporada ----------
function renderCountdown() {
  const el = $('countdown');
  const start = seasonStartMs();
  const left = start ? start - Date.now() : 0;
  if (!start || left <= 0) { // arrancó: desaparece
    if (!el.classList.contains('hidden')) { el.classList.add('hidden'); if (state.data) render(); }
    return;
  }
  el.classList.remove('hidden');
  const s = Math.floor(left / 1000);
  const parts = { d: Math.floor(s / 86400), h: Math.floor(s / 3600) % 24, m: Math.floor(s / 60) % 60, s: s % 60 };
  for (const [unit, value] of Object.entries(parts)) {
    const b = el.querySelector(`[data-unit="${unit}"]`);
    const text = String(value).padStart(2, '0');
    if (b.textContent !== text) b.textContent = text;
  }
  el.querySelector('[data-unit="d"]').nextElementSibling.textContent = parts.d === 1 ? 'día' : 'días';
  const when = fecha(start, { weekday: true }).replace(',', '');
  const hora = new Date(start).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Argentina/Buenos_Aires' });
  $('countdownDate').textContent = `${when[0].toUpperCase()}${when.slice(1)} a las ${hora}, hora de Argentina`;
}
setInterval(renderCountdown, 1000);

function renderUpdated() {
  const d = state.data;
  const el = $('updated');
  if (DEMO) { el.textContent = 'Demostración: todos los datos son inventados.'; el.classList.add('is-vieja'); return; }
  el.textContent = d?.generatedAt ? `Actualizado ${ago(d.generatedAt)}.` : (d?.notice || '');
  el.classList.toggle('is-vieja', !!d?.generatedAt && Date.now() - Date.parse(d.generatedAt) > LIVE_MAX_DATA_AGE);
}

function renderAdminPanel() {
  const panel = $('adminPanel');
  if (!state.token) { panel.classList.add('hidden'); panel.innerHTML = ''; return; }
  const d = state.data || {};
  const published = new Set((d.players || []).map(keyOf));
  const errored = new Set((d.errors || []).map(keyOf));
  const items = [];
  if (d.notice) items.push(`<div class="aviso is-error"><span><strong>Atención:</strong> ${escapeHTML(d.notice)}</span></div>`);
  const start = seasonStartMs();
  if (start && fase() === 'previa') {
    items.push(`<div class="aviso"><span>El challenge arranca solo el <b>${fecha(start)}</b>.</span>
      <button class="btn btn-primary" type="button" data-iniciar>Iniciarlo ahora</button></div>`);
  } else if (state.inicioNuevo) {
    items.push('<div class="aviso"><span><b>El challenge ya arrancó.</b> El resto lo ve con la próxima actualización, en uno o dos minutos.</span></div>');
  }
  for (const e of d.errors || []) {
    items.push(`<div class="aviso is-error"><span><strong>${escapeHTML(e.gameName)}#${escapeHTML(e.tagLine)}:</strong> ${escapeHTML(e.message)}</span>
      <button class="btn btn-ghost" type="button" data-remove="${escapeHTML(keyOf(e))}" data-label="${escapeHTML(e.gameName + '#' + e.tagLine)}">Quitar</button></div>`);
  }
  for (const a of state.accounts || []) {
    const k = keyOf(a);
    if (!published.has(k) && !errored.has(k)) {
      items.push(`<div class="aviso"><span>Procesando <b>${escapeHTML(a.gameName)}#${escapeHTML(a.tagLine)}</b>. Aparece en la tabla con la próxima actualización.</span></div>`);
    }
  }
  panel.innerHTML = items.join('');
  panel.classList.toggle('hidden', items.length === 0);
  panel.querySelector('[data-iniciar]')?.addEventListener('click', () => openModal('startModal'));
  panel.querySelectorAll('[data-remove]').forEach((btn) => btn.addEventListener('click', () => removeAccount(btn.dataset.remove, btn.dataset.label)));
}

// ---------- logros ----------
const TIER_NAMES = { DIAMOND: 'Diamante', MASTER: 'Maestro', GRANDMASTER: 'Gran Maestro', CHALLENGER: 'Retador' };
const TIER_LOGRO = { DIAMOND: 'Diamante en bruto', MASTER: 'Maestro del santuario', GRANDMASTER: 'Gran sacerdote', CHALLENGER: 'Tocó el cielo violeta' };

// Antes de que arranque la temporada se muestra solo qué hay en juego, sin repetir "Nadie todavía".
// Fondo de un logro: la skin de quien lo tiene (o de hasta tres, si está empatado). Es la misma
// que lleva en la tabla y se repite en todos sus logros, para reconocerlo de un vistazo.
function arteLogro(duenios) {
  const imgs = duenios.slice(0, 3).map((p) => {
    const key = keyOf(p);
    return artImg(champDe(p, state.data?.logros?.jugadores?.[key]), '', key);
  }).filter(Boolean);
  return imgs.length ? `<span class="logro-arte" aria-hidden="true">${imgs.join('')}</span>` : '';
}

const logrosPor = new Map(); // cuenta -> cuántos logros tiene (se usa en el cara a cara)
// quien: nombres de quienes tienen el logro (se muestran sus fotos de perfil y sus skins).
function logroCard({ icon, name, label, value, detail, empty, quien = [] }) {
  const previa = fase() === 'previa';
  const duenios = quien.map((n) => (state.data?.players || []).find((p) => p.gameName === n)).filter(Boolean);
  duenios.forEach((p) => logrosPor.set(keyOf(p), (logrosPor.get(keyOf(p)) || 0) + 1));
  const fotos = duenios.slice(0, 3)
    .map((p) => p.profileIconUrl)
    .filter(Boolean)
    .map((url) => `<img src="${escapeHTML(url)}" alt="" width="26" height="26" loading="lazy" onerror="this.remove()" />`)
    .join('');
  return `
    <li class="logro ${empty ? 'is-empty' : ''}">
      ${arteLogro(duenios)}
      <span class="logro-icono" aria-hidden="true">${icon || ''}</span>
      <span class="logro-que">
        <b>${name}</b>
        <span>${label}</span>
      </span>
      ${previa && empty ? '' : `<span class="logro-quien">
        <b>${fotos ? `<span class="logro-caras" aria-hidden="true">${fotos}</span>` : ''}<span>${value}</span></b>
        ${detail ? `<span>${detail}</span>` : ''}
      </span>`}
    </li>`;
}

// Imagen de cada logro: assets oficiales del juego servidos por Data Dragon
const LOGRO_ICONS = {
  escudoValor: 'item/3105.png',               // Égida de la Legión
  dobleONada: 'item/3400.png',                // Tu parte (monedas)
  enLlamas: 'spell/SummonerDot.png',          // Ignición
  mufa: 'spell/SummonerExhaust.png',          // Extenuación
  pentagrama: 'profileicon/666.png',          // Pentakill (la banda)
  masPentas: 'profileicon/2098.png',          // Pentakill II
  imparable: 'spell/UFSlash.png',             // Fuerza Imparable (Malphite)
  picadora: 'item/3031.png',                  // Filo del Infinito
  primeraSangre: 'item/3072.png',             // La Sanguinaria
  fbRapida: 'spell/SummonerFlash.png',        // Destello
  loboSolitario: 'champion/Warwick.png',      // Warwick
  demoledor: 'item/3748.png',                 // Hidra Titánica
  masPartidas: 'item/3157.png',               // Reloj de Arena de Zhonya
  unCampeon: 'item/1056.png',                 // Sortija de Doran
  coleccionista: 'item/6676.png',             // El Coleccionista
  maraton: 'item/3117.png',                   // Botas de Movilidad
  speedrun: 'spell/SummonerHaste.png',        // Fantasma
  mvp: 'item/3041.png',                       // Robaalmas de Mejai
  mejorKda: 'profileicon/3800.png',           // K/DA dorado
  peorKda: 'item/3009.png',                   // Botas de Rapidez (para correr al enemigo)
  granjero: 'item/1083.png',                  // Sacrificar
  ojoHalcon: 'item/3363.png',                 // Alteración de Visión Lejana
};

const ico = (key) => `<img src="https://ddragon.leagueoflegends.com/cdn/${ddVersion()}/img/${LOGRO_ICONS[key]}" alt="" width="40" height="40" loading="lazy" onerror="this.remove()" />`;

function renderLogros(l) {
  const section = $('logros');
  if (!l) { section.classList.add('hidden'); return; }
  section.classList.remove('hidden');
  logrosPor.clear();

  const nadie = (name, label, icon, detail = '') => logroCard({ icon, name, label, value: 'Nadie todavía', detail, empty: true });
  // Logro "quién tiene más": { value, players }
  const top = (x, name, label, icon, detail) => (x
    ? logroCard({ icon, name, label, value: names(x.players), detail: detail(x.value), quien: x.players.map((p) => p.gameName) })
    : nadie(name, label, icon));
  // Récord de una partida: { gameName, champion, value, at }
  const record = (x, name, label, icon, detail) => (x
    ? logroCard({ icon, name, label, value: escapeHTML(x.gameName), detail: detail(x), quien: [x.gameName] })
    : nadie(name, label, icon));
  const avg = (x, name, label, icon, detail) => (x
    ? logroCard({ icon, name, label, value: `${escapeHTML(x.gameName)} <span class="logro-num">${fmt(x.value)}</span>`, detail: detail(x), quien: [x.gameName] })
    : nadie(name, label, icon, `Hace falta jugar ${l.minPartidasKda} partidas`));

  const escalada = [];
  for (const tier of ['DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER']) {
    const f = l.firsts?.[tier];
    const icon = `<img class="is-emblema" src="img/ranks/${tier.toLowerCase()}.png" alt="" width="40" height="40" />`;
    escalada.push(f
      ? logroCard({ icon, name: TIER_LOGRO[tier], label: `Primero en ${TIER_NAMES[tier]}`, value: escapeHTML(f.gameName), detail: `El ${fecha(f.at)}`, quien: [f.gameName] })
      : nadie(TIER_LOGRO[tier], `Primero en ${TIER_NAMES[tier]}`, icon));
  }
  escalada.push(top(l.escudoValor, 'Escudo de valor', 'Más partidas con Aegis of Valor', ico('escudoValor'), (v) => `Le tocó Aegis ${plural(v, 'vez', 'veces')}`));
  escalada.push(top(l.dobleONada, 'Doble o nada', 'Más victorias con Aegis (LP doble)', ico('dobleONada'), (v) => plural(v, 'victoria con LP doble', 'victorias con LP doble')));
  escalada.push(top(l.enLlamas, 'En llamas', 'Racha de victorias más larga', ico('enLlamas'), (v) => plural(v, 'victoria seguida', 'victorias seguidas')));
  escalada.push(top(l.mufa, 'Mufa', 'Racha de derrotas más larga', ico('mufa'), (v) => plural(v, 'derrota seguida', 'derrotas seguidas')));

  const fp = l.firstPenta;
  const hazanas = [
    fp ? logroCard({ icon: ico('pentagrama'), name: 'Pentagrama', label: 'Primera pentakill', value: escapeHTML(fp.gameName), detail: `Con ${escapeHTML(fp.champion)}, el ${fecha(fp.at)}`, quien: [fp.gameName] })
       : nadie('Pentagrama', 'Primera pentakill', ico('pentagrama')),
    top(l.masPentas, 'Coleccionista de pentas', 'Más pentakills', ico('masPentas'), (v) => plural(v, 'pentakill', 'pentakills')),
    record(l.imparable, 'Imparable', 'Racha de kills más larga', ico('imparable'), (x) => `${x.value} kills seguidas sin morir con ${escapeHTML(x.champion)}`),
    record(l.picadora, 'Picadora de carne', 'Más daño en una partida', ico('picadora'), (x) => `${num(x.value)} de daño con ${escapeHTML(x.champion)}`),
    top(l.primeraSangre, 'Primera sangre', 'Más first bloods', ico('primeraSangre'), (v) => plural(v, 'first blood', 'first bloods')),
    record(l.fbRapida, 'Kill más tempranera', 'First blood más rápida', ico('fbRapida'), (x) => `En el minuto ${dur(x.seconds)} con ${escapeHTML(x.champion)}`),
    top(l.loboSolitario, 'Lobo solitario', 'Más solo kills', ico('loboSolitario'), (v) => plural(v, 'solo kill', 'solo kills')),
    top(l.demoledor, 'Demoledor', 'Más torres destruidas', ico('demoledor'), (v) => plural(v, 'torre destruida', 'torres destruidas')),
  ];

  const uc = l.unCampeon;
  const mar = l.maraton;
  const spd = l.speedrun;
  const constancia = [
    top(l.masPartidas, 'No toca pasto', 'Más partidas jugadas', ico('masPartidas'), (v) => plural(v, 'partida', 'partidas')),
    uc ? logroCard({ icon: ico('unCampeon'), name: 'Casado con su main', label: 'Más partidas con un campeón', value: escapeHTML(uc.gameName), detail: `${plural(uc.games, 'partida', 'partidas')} con ${escapeHTML(uc.champion)}`, quien: [uc.gameName] })
       : nadie('Casado con su main', 'Más partidas con un campeón', ico('unCampeon')),
    top(l.coleccionista, 'Coleccionista', 'Más campeones distintos', ico('coleccionista'), (v) => plural(v, 'campeón distinto', 'campeones distintos')),
    mar ? logroCard({ icon: ico('maraton'), name: 'Maratón', label: 'Partida más larga', value: names(mar.players), detail: `${dur(mar.seconds)} minutos, ${mar.win ? 'victoria' : 'derrota'}, el ${fecha(mar.at)}`, quien: mar.players.map((p) => p.gameName) })
        : nadie('Maratón', 'Partida más larga', ico('maraton')),
    spd ? logroCard({ icon: ico('speedrun'), name: 'Speedrun', label: 'Victoria más rápida', value: names(spd.players), detail: `${dur(spd.seconds)} minutos, el ${fecha(spd.at)}`, quien: spd.players.map((p) => p.gameName) })
        : nadie('Speedrun', 'Victoria más rápida', ico('speedrun')),
  ];

  const kdaCard = (k, name, label, g) => (k
    ? logroCard({ icon: ico(g), name, label, value: `${escapeHTML(k.gameName)} <span class="logro-num">${fmt(k.kda, 2)}</span>`, detail: `${fmt(k.avg.k)} / ${fmt(k.avg.d)} / ${fmt(k.avg.a)} de promedio en ${k.games} partidas`, quien: [k.gameName] })
    : nadie(name, label, ico(g), `Hace falta jugar ${l.minPartidasKda} partidas`));
  const rendimiento = [
    top(l.masMvps, 'El carry de la casa', 'Más MVPs', ico('mvp'), (v) => `${plural(v, 'partida', 'partidas')} como MVP`),
    kdaCard(l.mejorKda, 'Intocable', 'Mejor KDA', 'mejorKda'),
    kdaCard(l.peorKda, 'Inter', 'Peor KDA', 'peorKda'),
    avg(l.granjero, 'Granjero del año', 'Más súbditos por minuto', ico('granjero'), (x) => `De promedio en ${x.games} partidas`),
    avg(l.ojoHalcon, 'Ojo de halcón', 'Mejor puntaje de visión', ico('ojoHalcon'), (x) => `De promedio en ${x.games} partidas`),
  ];

  const total = escalada.length + hazanas.length + constancia.length + rendimiento.length;
  const start = seasonStartMs();
  $('logrosIntro').textContent = fase() === 'previa'
    ? `${total} logros en juego. Empiezan a contar el ${fecha(start)}.`
    : `${plural(l.partidas || 0, 'partida de SoloQ contada', 'partidas de SoloQ contadas')}${start ? ` desde el ${fecha(start)}` : ''}.`;

  const group = (title, cards) => `<section class="logro-grupo"><h3>${title}</h3><ul>${cards.join('')}</ul></section>`;
  pintarLista($('logrosGrid'), [
    group('La escalada', escalada),
    group('Hazañas', hazanas),
    group('Constancia', constancia),
    group('Rendimiento', rendimiento),
  ]);
  $('logrosNota').textContent = `MVP: el de mejor KDA del equipo ganador (Riot no da este dato, lo calculamos nosotros). KDA: (kills + asistencias) / muertes. KDA, súbditos y visión piden un mínimo de ${l.minPartidasKda} partidas. Aegis: partidas en las que te tocó autofill (Riot no avisa los Aegis que da en tu rol principal); de Maestro para arriba no hay. No cuentan los remakes.`;
}

// ---------- cara a cara ----------
// Compara dos cuentas. Mientras no se elija a nadie, son las dos primeras de la tabla.
const cara = { a: '', b: '', visto: null, opciones: '' };
// Cada fila: rótulo, valor, cómo se escribe y, al final, true si es un dato que no da punto.
const CARA_FILAS = [
  ['Rol más jugado', (p, j) => j?.roles?.[0], (v) => `${escapeHTML(ROL_NOMBRES[v.rol] || v.rol)}, ${plural(v.games, 'partida', 'partidas')}`, true],
  ['Elo', (p) => ladderLp(p), (v, p) => `${escapeHTML(p.tierLabel)}${rankSuffix(p)}, ${num(p.lp)} LP`],
  ['Victorias', (p, j) => (j?.partidas ? Math.round((j.victorias / j.partidas) * 100) : null), (v) => `${v}%`],
  ['KDA', (p, j) => j?.kda, (v) => fmt(v, 2)],
  ['Veces MVP', (p, j) => j?.mvps, num],
  ['Solo kills', (p, j) => j?.soloKills, num],
  ['Súbditos por minuto', (p, j) => (j?.csMin == null ? null : Math.round(j.csMin * 10) / 10), (v) => fmt(v)],
  ['Logros', (p, j) => (j ? logrosPor.get(keyOf(p)) || 0 : null), num],
  ['Partidas jugadas', (p, j) => j?.partidas, num, true], // jugar más no es ir ganando
];
function renderCara(players) {
  const visible = fase() === 'temporada' && players.length >= 2;
  $('cara').classList.toggle('hidden', !visible);
  if (!visible) return;
  const cuentas = new Map(players.map((p) => [keyOf(p), p]));
  const claves = [...cuentas.keys()];
  if (!cuentas.has(cara.a)) cara.a = '';
  if (!cuentas.has(cara.b)) cara.b = '';
  const a = cara.a || claves.find((k) => k !== cara.b);
  const b = cara.b || claves.find((k) => k !== a);
  cara.visto = { a, b };

  // Las listas se rehacen solo si cambiaron las cuentas, para no cerrarlas mientras se elige.
  const opciones = [...players].sort((x, y) => x.gameName.localeCompare(y.gameName, 'es'))
    .map((p) => `<option value="${escapeHTML(keyOf(p))}">${escapeHTML(p.gameName)}</option>`).join('');
  const lados = [['caraA', a], ['caraB', b]];
  for (const [id, key] of lados) {
    const select = $(id).querySelector('select');
    if (opciones !== cara.opciones) select.innerHTML = opciones;
    if (select.value !== key) select.value = key;
    const j = state.data?.logros?.jugadores?.[key];
    pintarLista($(id).querySelector('.cara-fondo'), [artImg(champDe(cuentas.get(key), j), '', key)].filter(Boolean));
  }
  cara.opciones = opciones;

  const [pa, pb] = [cuentas.get(a), cuentas.get(b)];
  const [ja, jb] = [a, b].map((k) => state.data?.logros?.jugadores?.[k]);
  const van = [0, 0];
  const filas = CARA_FILAS.map(([rotulo, valor, texto, neutra]) => {
    const [va, vb] = [valor(pa, ja) ?? null, valor(pb, jb) ?? null];
    const gana = neutra || va == null || vb == null || va === vb ? -1 : va > vb ? 0 : 1;
    if (gana >= 0) van[gana] += 1;
    const celda = (v, p, i) => `<td class="${gana === i ? 'is-gana' : ''}">${v == null ? '–' : texto(v, p)}</td>`;
    return `<tr>${celda(va, pa, 0)}<th scope="row">${rotulo}</th>${celda(vb, pb, 1)}</tr>`;
  });
  const [na, nb] = [escapeHTML(pa.gameName), escapeHTML(pb.gameName)];
  pintarLista($('caraTabla'), [
    `<caption class="solo-lector">${na} contra ${nb}</caption>`,
    `<thead class="solo-lector"><tr><th scope="col">${na}</th><td></td><th scope="col">${nb}</th></tr></thead>`,
    `<tbody>${filas.join('')}</tbody>`,
  ]);

  // En cuántas estadísticas va mejor cada uno.
  pintarLista($('caraMedio'), [`<b>${van[0]} a ${van[1]}</b>`, '<span>en estadísticas</span>']);
}
for (const [id, este, otro] of [['caraA', 'a', 'b'], ['caraB', 'b', 'a']]) {
  $(id).querySelector('select').addEventListener('change', (e) => {
    const antes = cara.visto;
    cara[este] = e.target.value;
    cara[otro] = antes[otro] === e.target.value ? antes[este] : antes[otro]; // si se repite, se intercambian
    render();
  });
}

// ---------- reglas ----------
// Las fechas salen de data/challenge.json; el premio y las reglas propias, también, si se cargan.
function renderReglas() {
  const start = seasonStartMs();
  $('reglas').classList.toggle('hidden', !start);
  if (!start) return;
  const { premio, reglas } = state.data?.challenge || {};
  const fin = challengeFinMs();
  const items = [
    ['Cuándo', fin ? `Del ${fecha(start, { year: true })} al ${fecha(fin - 1, { year: true })}, inclusive.` : `Desde el ${fecha(start, { year: true })}.`],
    ['Qué cuenta', 'Las partidas de Solo/Duo desde ese día. Flex, normales y remakes no suman.'],
    ['Puestos', 'Va primero quien tiene más elo: liga, división y LP.'],
    ['Dúo', 'No está permitido. Si dos cuentas caen en el mismo equipo, la página lo avisa.'],
    ...(premio ? [['Premio', premio]] : []),
    ...(reglas && typeof reglas === 'object' ? Object.entries(reglas) : []),
  ];
  pintarLista($('reglasLista'), items.map(([que, texto]) => `<div><dt>${escapeHTML(que)}</dt><dd>${escapeHTML(texto)}</dd></div>`));
}

// ---------- la carrera ----------
// Una línea por cuenta con su elo desde el inicio. Son muchas para darle un color a cada una:
// van todas en gris menos la del líder, y la que se señala se enciende.
const TIER_NOMBRES = ['Hierro', 'Bronce', 'Plata', 'Oro', 'Platino', 'Esmeralda', 'Diamante', 'Maestro', 'Gran Maestro', 'Retador'];
const DIVISIONES = ['IV', 'III', 'II', 'I'];
const DIA = 86_400_000;
const ART = 3 * 3_600_000; // la medianoche de Argentina son las 03:00 UTC
const carrera = { firma: '', fijada: '', vista: false, players: null };

function eloDe(lp, tier) {
  const nombre = TIER_NOMBRES[tier];
  if (tier >= 7) return `${nombre} ${num(lp - 2800)} LP`;
  const resto = lp - tier * 400;
  const div = Math.min(3, Math.floor(resto / 100));
  return `${nombre} ${DIVISIONES[div]}, ${resto - div * 100} LP`;
}

function cuando(ms, conHora) {
  const dia = fecha(ms);
  if (!conHora) return dia;
  return `${dia}, ${new Date(ms).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Argentina/Buenos_Aires' })}`;
}
const diaCorto = (ms) => new Date(ms).toLocaleDateString('es-AR', { day: 'numeric', month: 'numeric', timeZone: 'America/Argentina/Buenos_Aires' });

function renderCarrera(players) {
  carrera.players = players;
  const c = state.data?.carrera;
  const plot = $('carreraPlot');
  const visible = !!c && fase() === 'temporada';
  $('carrera').classList.toggle('hidden', !visible);
  if (!visible) { carrera.firma = ''; return; }

  // Se dibuja de nuevo solo si cambió algo: así no se pierde lo que se está señalando.
  const ancho = plot.clientWidth;
  const firma = [c.desde, c.hasta, ancho, Object.keys(c.series || {}).join(), ...players.map((p) => `${keyOf(p)} ${p.profileIconUrl}`)].join('|');
  if (firma === carrera.firma) return;
  carrera.firma = firma;

  const desde = Date.parse(c.desde);
  const hasta = Date.parse(c.hasta);
  const momentos = [];
  for (let ms = desde; ms < hasta; ms += c.pasoMin * 60_000) momentos.push(ms);
  momentos.push(hasta);

  const series = players
    .filter((p) => ladderLp(p) != null && c.series?.[keyOf(p)])
    .map((p, i) => ({ key: keyOf(p), nombre: p.gameName, foto: p.profileIconUrl, lider: i === 0, ...c.series[keyOf(p)] }));
  const valores = series.flatMap((s) => s.lp.filter((v) => v != null));
  $('carrera').querySelector('.carrera-numeros').classList.toggle('hidden', !valores.length);
  if (!valores.length) {
    $('carreraNota').textContent = '';
    plot.style.height = '';
    plot.innerHTML = '<p class="vacio">La carrera se empieza a dibujar cuando alguien consigue su primer elo de la temporada.</p>';
    return;
  }

  renderCarreraNota(c, players);
  renderCarreraTabla(series);
  dibujarCarrera(plot, { series, momentos, ancho, valores });
}

function renderCarreraNota(c, players) {
  const de = (key) => players.find((p) => keyOf(p) === key);
  const lider = c.lider && de(c.lider.key);
  const subidas = players
    .filter((p) => c.hace24?.[keyOf(p)] && ladderLp(p) != null)
    .map((p) => ({ p, lp: ladderLp(p) - c.hace24[keyOf(p)][1] }))
    .sort((a, b) => b.lp - a.lp);
  const frases = [];
  if (lider) frases.push(`${lider.gameName} va primero desde el ${fecha(c.lider.desde)}.`);
  if (subidas[0]?.lp > 0) frases.push(`Quien más subió en 24 horas: ${subidas[0].p.gameName}, +${num(subidas[0].lp)}\u00a0LP.`);
  $('carreraNota').textContent = frases.join(' ');
}

function renderCarreraTabla(series) {
  const filas = series.map((s) => {
    const fin = s.lp.length - 1;
    if (s.lp[fin] == null) return '';
    const dif = s.lp[fin] - s.primero[0];
    const elo = ([lp, tier]) => escapeHTML(eloDe(lp, tier));
    return `<tr><th scope="row">${escapeHTML(s.nombre)}</th><td>${elo(s.primero)}</td><td>${elo(s.mejor)}</td><td>${elo([s.lp[fin], Number(s.tier[fin])])}</td><td>${dif > 0 ? '+' : dif < 0 ? '−' : ''}${num(Math.abs(dif))} LP</td></tr>`;
  }).join('');
  $('carreraTabla').innerHTML = `<table><thead><tr><th scope="col">Jugador</th><th scope="col">Primer elo</th><th scope="col">Mejor momento</th><th scope="col">Ahora</th><th scope="col">Cambio</th></tr></thead><tbody>${filas}</tbody></table>`;
}

function dibujarCarrera(plot, { series, momentos, ancho, valores }) {
  const chico = ancho < 640;
  const sep = chico ? 27 : 30; // alto que ocupa cada nombre al final de su línea
  const m = { t: 16, r: chico ? 42 : 178, b: 32, l: chico ? 36 : 118 };
  const alto = Math.max(chico ? 380 : 460, series.length * sep + m.t + m.b);
  const x0 = m.l;
  const x1 = ancho - m.r;
  const y0 = m.t;
  const y1 = alto - m.b;
  const desde = momentos[0];
  const hasta = momentos[momentos.length - 1];
  const min = Math.min(...valores);
  const max = Math.max(...valores);
  const aire = Math.max(40, (max - min) * 0.05);
  const x = (ms) => x0 + ((ms - desde) / Math.max(1, hasta - desde)) * (x1 - x0);
  const y = (lp) => y1 - ((lp - (min - aire)) / (max - min + 2 * aire)) * (y1 - y0);
  const px = (n) => Math.round(n * 10) / 10;

  // Fondo: una franja por tier, con su emblema donde empieza. De Maestro para arriba, LP.
  let fondo = '';
  let rotulos = '';
  for (let t = 0; t <= 7; t++) {
    const abajo = Math.min(y1, y(t * 400));
    const arriba = t === 7 ? y0 : Math.max(y0, y((t + 1) * 400));
    if (abajo - arriba < 1) continue;
    if (t % 2) fondo += `<rect class="franja" x="${x0}" y="${px(arriba)}" width="${px(x1 - x0)}" height="${px(abajo - arriba)}" />`;
    if (y(t * 400) <= y1) fondo += `<line class="piso" x1="${x0}" x2="${px(x1)}" y1="${px(abajo)}" y2="${px(abajo)}" />`;
    if (abajo - arriba >= 32) {
      rotulos += `<span class="carrera-tier" style="top:${px(abajo)}px"><img src="img/ranks/${TIER_ORDER[t + 1].toLowerCase()}.png" alt="${chico ? TIER_NOMBRES[t] : ''}" width="30" height="30" />${chico ? '' : TIER_NOMBRES[t]}</span>`;
    }
  }
  const pasoLp = [100, 200, 250, 500, 1000].find((p) => y(0) - y(p) >= 46) || 2000;
  for (let lp = pasoLp; 2800 + lp <= max + aire; lp += pasoLp) {
    const yy = y(2800 + lp);
    if (yy < y0 + 4 || yy > y1) continue;
    fondo += `<line class="grilla" x1="${x0}" x2="${px(x1)}" y1="${px(yy)}" y2="${px(yy)}" />`;
    if (y(2800) - yy >= 42 || y(2800) > y1) rotulos += `<span class="carrera-lp" style="top:${px(yy)}px;width:${m.l - 8}px">${num(lp)}${chico ? '' : ' LP'}</span>`;
  }

  // Eje de abajo: días, o horas si recién empieza.
  const corto = hasta - desde < 2 * DIA;
  const pasosX = corto ? [3, 6, 12].map((h) => h * 3_600_000) : [1, 2, 3, 5, 7, 14, 30].map((d) => d * DIA);
  const pasoX = pasosX.find((p) => (p / Math.max(1, hasta - desde)) * (x1 - x0) >= (chico ? 46 : 62)) || pasosX[pasosX.length - 1];
  const primerDia = Math.ceil((desde - ART) / DIA) * DIA + ART;
  for (let ms = corto ? desde : primerDia; ms <= hasta; ms += pasoX) {
    const medianoche = (ms - ART) % DIA === 0;
    const texto = corto && !medianoche ? cuando(ms, true).split(', ')[1] : diaCorto(ms);
    rotulos += `<span class="carrera-dia" style="left:${px(x(ms))}px;top:${y1 + 9}px">${texto}</span>`;
  }

  // Líneas: se cortan donde la cuenta no tenía elo. El líder va último para quedar encima.
  const trazo = (s) => {
    let d = '';
    let suelto = false;
    s.lp.forEach((v, i) => {
      if (v == null) { suelto = false; return; }
      d += `${suelto ? 'L' : 'M'}${px(x(momentos[i]))} ${px(y(v))}`;
      if (!suelto && s.lp[i + 1] == null) d += 'h0'; // un solo punto: queda como un puntito
      suelto = true;
    });
    return d;
  };
  const lineas = [...series].reverse()
    .map((s) => `<path class="linea ${s.lider ? 'is-lider' : ''}" data-key="${escapeHTML(s.key)}" d="${trazo(s)}" />`).join('');

  // Nombres al final de cada línea, separados para que no se pisen.
  const fines = series
    .filter((s) => s.lp[s.lp.length - 1] != null)
    .map((s) => ({ s, y: y(s.lp[s.lp.length - 1]) }))
    .sort((a, b) => a.y - b.y);
  fines.forEach((f, i) => { f.top = Math.max(f.y, i ? fines[i - 1].top + sep : y0 + sep / 2 - 6); });
  for (let i = fines.length - 1, tope = alto - sep / 2; i >= 0; i--, tope -= sep) fines[i].top = Math.min(fines[i].top, i === fines.length - 1 ? tope : fines[i + 1].top - sep);
  const uniones = fines.map((f) => `<path class="union" data-key="${escapeHTML(f.s.key)}" d="M${px(x1)} ${px(f.y)}L${px(x1 + 12)} ${px(f.top)}" />`).join('');
  const nombres = fines.map((f) => `
    <button type="button" class="carrera-fin ${f.s.lider ? 'is-lider' : ''}" data-key="${escapeHTML(f.s.key)}" aria-pressed="${carrera.fijada === f.s.key}" aria-label="Resaltar a ${escapeHTML(f.s.nombre)}" style="left:${px(x1 + 12)}px;top:${px(f.top)}px">
      <img src="${escapeHTML(f.s.foto)}" alt="" width="24" height="24" onerror="this.style.visibility='hidden'" />${chico ? '' : `<span>${escapeHTML(f.s.nombre)}</span>`}
    </button>`).join('');

  const caja = `width="${ancho}" height="${alto}" viewBox="0 0 ${ancho} ${alto}" aria-hidden="true"`;
  plot.style.height = `${alto}px`;
  plot.classList.toggle('por-entrar', !carrera.vista);
  plot.innerHTML = `
    <svg class="carrera-fondo" ${caja}>${fondo}</svg>
    ${rotulos}
    <svg class="carrera-trazos" ${caja}>${uniones}${lineas}</svg>
    <div class="carrera-guia hidden" style="top:${y0}px;height:${y1 - y0}px"></div>
    <div class="carrera-lienzo" tabindex="0" role="slider" aria-label="Recorrer la carrera en el tiempo" aria-valuemin="0" aria-valuemax="${momentos.length - 1}"
      style="left:${x0}px;top:${y0}px;width:${px(x1 - x0)}px;height:${y1 - y0}px"></div>
    ${nombres}
    <div class="carrera-globo hidden"></div>`;
  conectarCarrera(plot, { series, momentos, x, y, x0, x1, y0, alto, ancho, chico });
}

function conectarCarrera(plot, { series, momentos, x, y, x0, x1, y0, alto, ancho, chico }) {
  const lienzo = plot.querySelector('.carrera-lienzo');
  const guia = plot.querySelector('.carrera-guia');
  const globo = plot.querySelector('.carrera-globo');
  const conHora = momentos.length > 1 && momentos[1] - momentos[0] < DIA;
  let actual = momentos.length - 1;

  const resaltar = (key) => {
    plot.classList.toggle('hay-foco', !!key);
    plot.querySelectorAll('[data-key]').forEach((el) => el.classList.toggle('is-foco', el.dataset.key === key));
    const linea = key && [...plot.querySelectorAll('.linea')].find((el) => el.dataset.key === key);
    if (linea && linea.nextElementSibling) linea.parentNode.append(linea); // la señalada, encima de todas
  };
  const enMomento = (i) => series.filter((s) => s.lp[i] != null).sort((a, b) => b.lp[i] - a.lp[i]);

  const mostrar = (i, key) => {
    actual = i;
    const orden = enMomento(i);
    const titulo = i === momentos.length - 1 ? 'Ahora' : cuando(momentos[i], conHora);
    guia.style.left = `${x(momentos[i])}px`;
    guia.classList.remove('hidden');
    globo.innerHTML = `<p>${escapeHTML(titulo)}</p>${orden.length
      ? `<ol>${orden.map((s) => `<li class="${s.key === key ? 'is-foco' : ''} ${s.lider ? 'is-lider' : ''}"><b>${escapeHTML(eloDe(s.lp[i], Number(s.tier[i])))}</b><span>${escapeHTML(s.nombre)}</span></li>`).join('')}</ol>`
      : '<span>Nadie tenía elo todavía.</span>'}`;
    globo.classList.remove('hidden');
    if (chico) { // en el celular va debajo, para no tapar las líneas
      globo.style.left = '0';
      globo.style.width = '100%';
      globo.style.top = `${alto + 4}px`;
    } else {
      // al costado de la guía donde haya lugar, sin salirse del gráfico
      const g = x(momentos[i]);
      const w = globo.offsetWidth;
      const izq = g + 14 + w <= ancho && g < (x0 + x1) / 2 ? g + 14 : g - 14 - w;
      globo.style.left = `${Math.max(0, Math.min(ancho - w, izq))}px`;
      globo.style.top = `${Math.max(0, Math.min(y0 + 4, alto - globo.offsetHeight))}px`;
    }
    lienzo.setAttribute('aria-valuenow', i);
    lienzo.setAttribute('aria-valuetext', `${titulo}. ${orden.map((s, n) => `${n + 1}, ${s.nombre}, ${eloDe(s.lp[i], Number(s.tier[i]))}`).join('. ')}`);
    resaltar(key || carrera.fijada);
  };
  const ocultar = () => {
    guia.classList.add('hidden');
    globo.classList.add('hidden');
    resaltar(carrera.fijada);
  };

  const apuntar = (e) => {
    const r = plot.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    const i = momentos.reduce((a, ms, k) => (Math.abs(x(ms) - mx) < Math.abs(x(momentos[a]) - mx) ? k : a), 0);
    const cerca = enMomento(i).map((s) => ({ s, d: Math.abs(y(s.lp[i]) - my) })).sort((a, b) => a.d - b.d)[0];
    mostrar(i, cerca && cerca.d < 36 ? cerca.s.key : '');
  };
  lienzo.addEventListener('pointermove', apuntar);
  lienzo.addEventListener('pointerdown', apuntar);
  lienzo.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') ocultar(); });
  lienzo.addEventListener('focus', () => { if (lienzo.matches(':focus-visible')) mostrar(actual); });
  lienzo.addEventListener('blur', ocultar);
  lienzo.addEventListener('keydown', (e) => {
    const fin = momentos.length - 1;
    const a = { ArrowLeft: actual - 1, ArrowDown: actual - 1, ArrowRight: actual + 1, ArrowUp: actual + 1, Home: 0, End: fin }[e.key];
    if (e.key === 'Escape') return ocultar();
    if (a == null) return;
    e.preventDefault();
    mostrar(Math.max(0, Math.min(fin, a)));
  });
  // Al señalar un nombre se enciende su línea; al tocarlo queda fija.
  plot.querySelectorAll('.carrera-fin').forEach((b) => {
    b.addEventListener('pointerenter', () => resaltar(b.dataset.key));
    b.addEventListener('pointerleave', () => resaltar(carrera.fijada));
    b.addEventListener('focus', () => resaltar(b.dataset.key));
    b.addEventListener('blur', () => resaltar(carrera.fijada));
    b.addEventListener('click', () => {
      carrera.fijada = carrera.fijada === b.dataset.key ? '' : b.dataset.key;
      plot.querySelectorAll('.carrera-fin').forEach((o) => o.setAttribute('aria-pressed', String(o.dataset.key === carrera.fijada)));
      resaltar(carrera.fijada);
    });
  });
  lienzo.setAttribute('aria-valuenow', actual);
  lienzo.setAttribute('aria-valuetext', 'Ahora');
  resaltar(series.some((s) => s.key === carrera.fijada) ? carrera.fijada : '');
}

// Tocar fuera del gráfico cierra el globo en el celular.
document.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' && !e.target.closest('#carreraPlot')) document.activeElement?.closest?.('#carreraPlot') && document.activeElement.blur();
});
// La primera vez que se llega al gráfico, las líneas se dibujan de izquierda a derecha.
if ('IntersectionObserver' in window) {
  new IntersectionObserver((entradas, ob) => {
    if (!entradas.some((e) => e.isIntersecting)) return;
    carrera.vista = true;
    $('carreraPlot').classList.remove('por-entrar');
    ob.disconnect();
  }, { threshold: 0.3 }).observe($('carreraPlot'));
} else { carrera.vista = true; }
if ('ResizeObserver' in window) new ResizeObserver(() => { if (carrera.players) renderCarrera(carrera.players); }).observe($('carreraPlot'));

// cronómetros en vivo
setInterval(() => {
  document.querySelectorAll('.timer[data-start]').forEach((t) => { t.textContent = clock(Number(t.dataset.start)); });
}, 1000);
setInterval(renderUpdated, 30_000);

// ---------- GitHub API (modo administrador) ----------
async function gh(path, options = {}) {
  const r = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${state.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(
      r.status === 401 ? 'El token de GitHub es inválido o venció.'
      : r.status === 403 || r.status === 404 ? 'El token no tiene permiso de escritura sobre este repositorio.'
      : r.status === 409 ? 'conflicto'
      : body.message || `GitHub respondió ${r.status}.`);
    err.status = r.status;
    throw err;
  }
  return body;
}

const b64encode = (str) => btoa(String.fromCharCode(...new TextEncoder().encode(str)));
const b64decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, '')), (c) => c.charCodeAt(0)));

async function fetchStoredAccounts() {
  const file = await gh(`/repos/${state.repo}/contents/${ACCOUNTS_PATH}?ref=main`);
  state.accountsSha = file.sha;
  state.accounts = JSON.parse(b64decode(file.content) || '[]');
  return state.accounts;
}

async function updateAccounts(mutate, message, retry = true) {
  const current = await fetchStoredAccounts();
  const next = mutate(current.map((a) => ({ gameName: a.gameName, tagLine: a.tagLine, platform: a.platform })));
  try {
    await gh(`/repos/${state.repo}/contents/${ACCOUNTS_PATH}`, {
      method: 'PUT',
      body: JSON.stringify({ message, content: b64encode(JSON.stringify(next, null, 2) + '\n'), sha: state.accountsSha, branch: 'main' }),
    });
  } catch (e) {
    if (e.status === 409 && retry) return updateAccounts(mutate, message, false);
    throw e;
  }
  state.accounts = next;
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = $('loginError');
  const btn = $('loginBtn');
  errorEl.classList.add('hidden');
  if (!state.repo) {
    errorEl.textContent = 'No se pudo detectar el repositorio. Escribilo en CONFIG.repo dentro de app.js.';
    errorEl.classList.remove('hidden');
    return;
  }
  state.token = $('tokenInput').value.trim();
  btn.disabled = true;
  try {
    await fetchStoredAccounts();
    const repo = await gh(`/repos/${state.repo}`);
    if (repo.permissions && !repo.permissions.push) throw new Error('El token no tiene permiso de escritura sobre este repositorio.');
    safeStorage('set', TOKEN_KEY, state.token);
    closeModal('loginModal');
    renderTopbar();
    render();
    showToast('Sesión de administrador iniciada.', 'success');
  } catch (ex) {
    state.token = null;
    errorEl.textContent = ex.message;
    errorEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});

function logout() {
  state.token = null;
  state.accounts = null;
  safeStorage('del', TOKEN_KEY);
  renderTopbar();
  render();
  showToast('Sesión cerrada.');
}

$('searchForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = $('searchError');
  errorEl.classList.add('hidden');
  const raw = $('riotIdInput').value.trim();
  const platform = $('platformSelect').value;
  const i = raw.lastIndexOf('#');
  const gameName = raw.slice(0, i).trim();
  const tagLine = raw.slice(i + 1).trim();
  if (i < 1 || !gameName || !tagLine) {
    errorEl.textContent = 'Escribí el Riot ID completo en formato Nombre#TAG.';
    errorEl.classList.remove('hidden');
    return;
  }
  const acc = { gameName, tagLine, platform };
  const btn = $('searchBtn');
  btn.disabled = true; btn.textContent = 'Agregando...';
  try {
    let dup = false;
    await updateAccounts((list) => {
      dup = list.some((a) => keyOf(a) === keyOf(acc));
      return dup ? list : [...list, acc];
    }, `Agregar ${gameName}#${tagLine} (${platform})`);
    if (dup) throw new Error('Esa cuenta ya está agregada.');
    closeModal('addModal');
    renderAdminPanel();
    showToast(`${gameName}#${tagLine} agregado. Aparece en uno o dos minutos.`, 'success');
    pollSoon();
  } catch (ex) {
    errorEl.textContent = ex.message;
    errorEl.classList.remove('hidden');
  } finally {
    btn.disabled = false; btn.textContent = 'Agregar cuenta';
  }
});

async function removeAccount(key, label) {
  if (!confirm(`¿Quitar a ${label} de la página?`)) return;
  try {
    await updateAccounts((list) => list.filter((a) => keyOf(a) !== key), `Quitar ${label}`);
    state.data.players = (state.data.players || []).filter((p) => keyOf(p) !== key);
    state.data.errors = (state.data.errors || []).filter((p) => keyOf(p) !== key);
    render();
    showToast(`${label} eliminado.`);
  } catch (ex) {
    showToast(ex.message, 'error');
  }
}

// Inicio manual: guarda este momento como "inicio" en data/challenge.json, sin tocar lo demás.
async function iniciarChallenge(retry = true) {
  const file = await gh(`/repos/${state.repo}/contents/${CHALLENGE_PATH}?ref=main`);
  const config = JSON.parse(b64decode(file.content));
  const actual = String(config.inicio || '');
  const ms = Date.parse(actual.includes('T') ? actual : `${actual}T00:00:00-03:00`);
  // Si ya había empezado (otro administrador, o una pestaña vieja), pisarlo borraría los logros.
  if (ms <= Date.now()) throw new Error('El challenge ya empezó. Recargá la página para verlo.');
  const inicio = `${new Date(Date.now() - ART).toISOString().slice(0, 19)}-03:00`; // hora de Argentina
  try {
    await gh(`/repos/${state.repo}/contents/${CHALLENGE_PATH}`, {
      method: 'PUT',
      body: JSON.stringify({ message: 'Iniciar el challenge', content: b64encode(JSON.stringify({ ...config, inicio }, null, 2) + '\n'), sha: file.sha, branch: 'main' }),
    });
  } catch (e) {
    if (e.status === 409 && retry) return iniciarChallenge(false);
    throw e.status === 409 ? new Error('Alguien más está guardando cambios. Probá de nuevo en un momento.') : e;
  }
  return inicio;
}

$('startForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('startBtn');
  $('startError').classList.add('hidden');
  btn.disabled = true; btn.textContent = 'Iniciando...';
  try {
    state.inicioNuevo = await iniciarChallenge();
    state.data.logros = { ...state.data.logros, inicio: state.inicioNuevo };
    closeModal('startModal');
    render();
    showToast('¡Arrancó el challenge!', 'success');
    pollSoon();
  } catch (ex) {
    $('startError').textContent = ex.message;
    $('startError').classList.remove('hidden');
  } finally {
    btn.disabled = false; btn.textContent = 'Iniciar ahora';
  }
});

let fastPoll = null;
function pollSoon() {
  clearInterval(fastPoll);
  let n = 0;
  fastPoll = setInterval(() => { loadAccounts(); if (++n >= 12) clearInterval(fastPoll); }, 15_000);
}

// ---------- inicio ----------
renderTopbar();
loadAccounts();
if (state.token && state.repo) fetchStoredAccounts().then(renderAdminPanel).catch(() => {});
setInterval(() => { if (!document.hidden) loadAccounts(); }, REFRESH_MS); // al volver a la pestaña se pide de nuevo
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadAccounts(); });
