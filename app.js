// app.js — Santuario. Vanilla JS, sin dependencias.
// Lee data.json (lo genera la GitHub Action cada ~5 min) y, en modo administrador,
// edita data/accounts.json en el repo a través de la API de GitHub.

// Si la página no está en usuario.github.io/repo (por ej. con dominio propio),
// escribí acá el repo a mano: 'usuario/repo'.
const CONFIG = { repo: '' };

// Fotos de campeones: por ahora se usa un marcador con las iniciales.
// Cuando tengan las fotos, poné esto en true (o cargá las imágenes en img/champions/).
const USE_CHAMPION_PHOTOS = false;

const ACCOUNTS_PATH = 'data/accounts.json';
const REFRESH_MS = 60_000;
const LIVE_MAX_DATA_AGE = 20 * 60_000; // datos de hace más de 20 min: no se muestra "en vivo"
const LIVE_MAX_GAME = 75 * 60_000;     // ninguna partida de SoloQ dura más de ~75 min
const TOKEN_KEY = 'santuario_gh_token';

const TIER_ORDER = ['UNRANKED', 'IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const RANK_VALUE = { IV: 0, III: 1, II: 2, I: 3 };
const APEX = ['MASTER', 'GRANDMASTER', 'CHALLENGER'];
const PLATFORM_LABELS = { na1: 'Norteamérica', br1: 'Brasil', la1: 'LAN', la2: 'LAS', euw1: 'Europa Oeste', eun1: 'Europa Este (NIE)', tr1: 'Turquía', ru: 'Rusia', kr: 'Corea', jp1: 'Japón', oc1: 'Oceanía', ph2: 'Filipinas', sg2: 'Singapur', th2: 'Tailandia', tw2: 'Taiwán', vn2: 'Vietnam' };

const state = {
  data: null,
  token: safeStorage('get', TOKEN_KEY),
  repo: CONFIG.repo || inferRepo(),
  accounts: null,
  accountsSha: null,
  open: new Set(), // filas desplegadas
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

function champThumb(champ) {
  if (!champ) return '<span class="champ is-empty" aria-hidden="true">–</span>';
  if (USE_CHAMPION_PHOTOS && champ.iconUrl) return `<img class="champ" src="${escapeHTML(champ.iconUrl)}" alt="" width="40" height="40" />`;
  return `<span class="champ" aria-hidden="true">${escapeHTML(initials(champ.name))}</span>`;
}

// ---------- modales (como en el diseño original) ----------
function openModal(id) {
  $(id).classList.remove('hidden');
  $(id).querySelector('input')?.focus();
}
function closeModal(id) {
  $(id).classList.add('hidden');
  if (id === 'loginModal') { $('loginForm').reset(); $('loginError').classList.add('hidden'); }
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
async function loadAccounts() {
  try {
    const r = await fetch('data.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status === 404 ? 'sin-datos' : `HTTP ${r.status}`);
    state.data = await r.json();
  } catch (e) {
    if (!state.data) state.data = { generatedAt: null, players: [], errors: [], notice: e.message === 'sin-datos' ? 'Todavía no corrió la primera actualización.' : 'No se pudo leer data.json.' };
  }
  render();
}

// ---------- render ----------
function rankSuffix(p) {
  if (!p.tier || APEX.includes(p.tier)) return '';
  return ` ${p.rank}`;
}

function liveLabel(live) {
  return `${live.champion?.name || 'un campeón'} en ${live.queueLabel}`;
}

function detailItem(champ, label, value, sub, extraClass = '') {
  return `<div class="detail-item ${extraClass}">
      ${champThumb(champ)}
      <div>
        <div class="detail-label">${label}</div>
        <div class="detail-value">${value}</div>
        ${sub ? `<div class="detail-sub">${sub}</div>` : ''}
      </div>
    </div>`;
}

function detailsHTML(p) {
  const items = [];
  if (p.live) {
    items.push(detailItem(p.live.champion, 'Jugando ahora',
      escapeHTML(p.live.champion?.name || 'Campeón desconocido'),
      `${escapeHTML(p.live.queueLabel)}, <span class="timer" data-start="${p.live.startedAt}">${clock(p.live.startedAt)}</span>`, 'is-live'));
  }
  const solo = state.data?.logros?.soloTop?.[keyOf(p)];
  items.push(solo
    ? detailItem({ name: solo.champion }, 'Más jugado en SoloQ', escapeHTML(solo.champion), `${plural(solo.games, 'partida', 'partidas')} en el challenge`)
    : detailItem(null, 'Más jugado en SoloQ', 'Sin partidas todavía', 'Cuenta desde el inicio del challenge'));
  items.push(p.topChampion
    ? detailItem(p.topChampion, 'Más maestría', escapeHTML(p.topChampion.name), `${Number(p.topChampion.points).toLocaleString('es-AR')} puntos, nivel ${p.topChampion.level}`)
    : detailItem(null, 'Más maestría', 'Sin datos todavía', ''));
  return `<div class="detail ${p.live ? 'is-three' : 'is-two'}" role="row">${items.join('')}</div>`;
}

function rowHTML(p, position, isAdmin) {
  const label = `${p.gameName}#${p.tagLine}`;
  const key = keyOf(p);
  const open = state.open.has(key);
  const platformLabel = PLATFORM_LABELS[p.platform] || p.platformLabel || p.platform;
  const total = (p.wins || 0) + (p.losses || 0);
  const wr = total ? Math.round((p.wins / total) * 1000) / 10 : 0;
  const sub = [platformLabel, p.level ? `nivel ${p.level}` : '', p.queueType === 'flex' ? 'ranked Flex' : '', p.stale ? 'sin actualizar' : ''].filter(Boolean).join(', ');
  return `
    <div class="row ${position <= 3 ? `is-p${position}` : ''} ${p.live ? 'is-live' : ''}" role="row" tabindex="0"
         data-key="${escapeHTML(key)}" aria-expanded="${open}" aria-label="Puesto ${position}, ${escapeHTML(label)}. Ver detalle">
      <span class="pos" role="cell">${position}</span>
      <div class="player" role="cell">
        <img class="avatar" src="${escapeHTML(p.profileIconUrl)}" alt="" width="42" height="42" loading="lazy" />
        <div class="player-text">
          <div class="name-line">
            <span class="name">${escapeHTML(p.gameName)}<span class="tag">#${escapeHTML(p.tagLine)}</span></span>
            ${p.live ? `<span class="live-pill" title="${escapeHTML(liveLabel(p.live))}"><span class="dot" aria-hidden="true"></span>En vivo</span>` : ''}
          </div>
          <div class="sub">${escapeHTML(sub)}</div>
        </div>
      </div>
      <div class="elo" role="cell">
        <img class="emblem" src="img/ranks/${(p.tier || 'unranked').toLowerCase()}.png" alt="" width="34" height="34" onerror="this.style.visibility='hidden'" />
        <div class="elo-text">
          <div class="tier">${escapeHTML(p.tierLabel)}${rankSuffix(p)}</div>
          <div class="lp">${p.tier ? `${p.lp} LP` : 'sin partidas ranked'}</div>
        </div>
      </div>
      <div class="wr" role="cell">
        <span class="wr-num ${wr >= 52 ? 'is-good' : ''}">${total ? `${fmt(wr)}%` : '–'}</span>
        <span class="bar-track"><span class="bar-fill" style="width:${wr}%"></span></span>
      </div>
      <div class="vd" role="cell"><span class="w">${p.wins}</span> <span class="l">/ ${p.losses}</span></div>
      <span class="chev" aria-hidden="true">▾</span>
      ${isAdmin ? `<button class="remove" type="button" title="Quitar a ${escapeHTML(label)}" aria-label="Quitar a ${escapeHTML(label)}" data-remove="${escapeHTML(key)}" data-label="${escapeHTML(label)}">✕</button>` : ''}
    </div>
    ${open ? detailsHTML(p) : ''}`;
}

function render() {
  const d = state.data;
  if (!d) return;
  // "En vivo" solo si el dato es reciente: si la página no se actualizó hace rato, o la
  // partida lleva demasiado tiempo, se asume que ya terminó.
  const dataAge = d.generatedAt ? Date.now() - Date.parse(d.generatedAt) : Infinity;
  const liveOk = (live) => live && dataAge < LIVE_MAX_DATA_AGE && (!live.startedAt || Date.now() - live.startedAt < LIVE_MAX_GAME);
  const players = [...(d.players || [])]
    .map((p) => (p.live && !liveOk(p.live) ? { ...p, live: null } : p))
    .sort((a, b) => eloScore(b) - eloScore(a));
  const grid = $('accountsGrid');
  const isAdmin = !!state.token;

  document.querySelector('.board').classList.toggle('is-admin', isAdmin);
  $('emptyState').classList.toggle('hidden', players.length > 0 || !d.generatedAt);
  grid.innerHTML = players.map((p, i) => rowHTML(p, i + 1, isAdmin)).join('');

  grid.querySelectorAll('.row').forEach((row) => {
    const toggle = () => {
      const k = row.dataset.key;
      state.open.has(k) ? state.open.delete(k) : state.open.add(k);
      render();
      grid.querySelector(`.row[data-key="${CSS.escape(k)}"]`)?.focus();
    };
    row.addEventListener('click', (e) => { if (!e.target.closest('.remove')) toggle(); });
    row.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); toggle(); }
    });
  });
  grid.querySelectorAll('[data-remove]').forEach((btn) => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); removeAccount(btn.dataset.remove, btn.dataset.label); });
  });

  renderCountdown();
  renderLiveStrip(players);
  renderLogros(d.logros);
  renderAdminPanel();
  renderUpdated();
}

function renderLiveStrip(players) {
  const live = players.filter((p) => p.live);
  const el = $('liveStrip');
  el.classList.toggle('hidden', live.length === 0);
  el.innerHTML = live.map((p) => `
    <span class="live-item"><span class="dot" aria-hidden="true"></span><b>${escapeHTML(p.gameName)}</b>
      <span>${escapeHTML(liveLabel(p.live))}, <span class="timer" data-start="${p.live.startedAt}">${clock(p.live.startedAt)}</span></span>
    </span>`).join('');
}

// ---------- cuenta regresiva hasta el inicio de la temporada ----------
function seasonStartMs() {
  const inicio = state.data?.logros?.inicio;
  if (!inicio) return null;
  return String(inicio).includes('T') ? Date.parse(inicio) : Date.parse(`${inicio}T00:00:00-03:00`);
}

function renderCountdown() {
  const el = $('countdown');
  const start = seasonStartMs();
  const left = start ? start - Date.now() : 0;
  if (!start || left <= 0) { el.classList.add('hidden'); return; } // arrancó: desaparece
  el.classList.remove('hidden');
  const s = Math.floor(left / 1000);
  const parts = { d: Math.floor(s / 86400), h: Math.floor(s / 3600) % 24, m: Math.floor(s / 60) % 60, s: s % 60 };
  for (const [unit, value] of Object.entries(parts)) {
    const b = el.querySelector(`[data-unit="${unit}"]`);
    const text = String(value).padStart(2, '0');
    if (b.textContent !== text) b.textContent = text;
  }
  el.querySelector('[data-unit="d"]').nextElementSibling.textContent = parts.d === 1 ? 'día' : 'días';
}
setInterval(renderCountdown, 1000);

function renderUpdated() {
  const d = state.data;
  $('updated').textContent = d?.generatedAt ? `Actualizado ${ago(d.generatedAt)}.` : '';
}

function renderAdminPanel() {
  const panel = $('adminPanel');
  if (!state.token) { panel.classList.add('hidden'); panel.innerHTML = ''; return; }
  const d = state.data || {};
  const published = new Set((d.players || []).map(keyOf));
  const errored = new Set((d.errors || []).map(keyOf));
  const items = [];
  if (d.notice) items.push(`<div class="notice is-error"><span><strong>Atención:</strong> ${escapeHTML(d.notice)}</span></div>`);
  for (const e of d.errors || []) {
    items.push(`<div class="notice is-error"><span><strong>${escapeHTML(e.gameName)}#${escapeHTML(e.tagLine)}:</strong> ${escapeHTML(e.message)}</span>
      <button class="btn btn-ghost" type="button" data-remove="${escapeHTML(keyOf(e))}" data-label="${escapeHTML(e.gameName + '#' + e.tagLine)}">Quitar</button></div>`);
  }
  for (const a of state.accounts || []) {
    const k = keyOf(a);
    if (!published.has(k) && !errored.has(k)) {
      items.push(`<div class="notice"><span>Procesando <b>${escapeHTML(a.gameName)}#${escapeHTML(a.tagLine)}</b>. Aparece en el listado con la próxima actualización.</span></div>`);
    }
  }
  panel.innerHTML = items.join('');
  panel.classList.toggle('hidden', items.length === 0);
  panel.querySelectorAll('[data-remove]').forEach((btn) => btn.addEventListener('click', () => removeAccount(btn.dataset.remove, btn.dataset.label)));
}

// ---------- logros ----------
const TIER_NAMES = { DIAMOND: 'Diamante', MASTER: 'Maestro', GRANDMASTER: 'Gran Maestro', CHALLENGER: 'Retador' };
const TIER_LOGRO = { DIAMOND: 'Diamante en bruto', MASTER: 'Maestro del santuario', GRANDMASTER: 'Gran sacerdote', CHALLENGER: 'Tocó el cielo violeta' };

function fecha(iso, withYear = false) {
  return new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'America/Argentina/Buenos_Aires' });
}

function names(list) {
  const n = list.map((p) => escapeHTML(p.gameName));
  return n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} y ${n[n.length - 1]}`;
}

const fmt = (n, d = 1) => Number(n).toLocaleString('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d });

function logroCard({ icon, name, label, value, detail, empty }) {
  return `
    <div class="logro ${empty ? 'is-empty' : ''}">
      <div class="logro-icon" aria-hidden="true">${icon || ''}</div>
      <div class="logro-what">
        <div class="logro-name">${name}</div>
        <div class="logro-label">${label}</div>
      </div>
      <div class="logro-who">
        <div class="logro-holder">${value}</div>
        ${detail ? `<div class="logro-detail">${detail}</div>` : ''}
      </div>
    </div>`;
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

function ddVersion() {
  const d = state.data || {};
  if (d.ddragonVersion) return d.ddragonVersion;
  const m = (d.players || []).map((p) => p.profileIconUrl).find(Boolean)?.match(/cdn\/([^/]+)\//);
  return m ? m[1] : '15.1.1';
}
const ico = (key) => `<img class="logro-art" src="https://ddragon.leagueoflegends.com/cdn/${ddVersion()}/img/${LOGRO_ICONS[key]}" alt="" width="40" height="40" loading="lazy" />`;

const dur = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

function renderLogros(l) {
  const section = $('logros');
  if (!l) { section.classList.add('hidden'); return; }
  section.classList.remove('hidden');

  const nadie = (name, label, icon, detail = '') => logroCard({ icon, name, label, value: 'Nadie todavía', detail, empty: true });
  // Logro "quién tiene más": { value, players }
  const top = (x, name, label, icon, detail) => (x
    ? logroCard({ icon, name, label, value: names(x.players), detail: detail(x.value) })
    : nadie(name, label, icon));
  // Récord de una partida: { gameName, champion, value, at }
  const record = (x, name, label, icon, detail) => (x
    ? logroCard({ icon, name, label, value: escapeHTML(x.gameName), detail: detail(x) })
    : nadie(name, label, icon));
  const avg = (x, name, label, icon, detail) => (x
    ? logroCard({ icon, name, label, value: `${escapeHTML(x.gameName)} <span class="logro-num">${fmt(x.value)}</span>`, detail: detail(x) })
    : nadie(name, label, icon, `Hace falta jugar ${l.minPartidasKda} partidas`));

  const escalada = [];
  for (const tier of ['DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER']) {
    const f = l.firsts?.[tier];
    const icon = `<img class="logro-emblem" src="img/ranks/${tier.toLowerCase()}.png" alt="" width="40" height="40" />`;
    escalada.push(f
      ? logroCard({ icon, name: TIER_LOGRO[tier], label: `Primero en ${TIER_NAMES[tier]}`, value: escapeHTML(f.gameName), detail: `El ${fecha(f.at)}` })
      : nadie(TIER_LOGRO[tier], `Primero en ${TIER_NAMES[tier]}`, icon));
  }
  escalada.push(top(l.escudoValor, 'Escudo de valor', 'Más partidas con Aegis of Valor', ico('escudoValor'), (v) => `Le tocó Aegis ${plural(v, 'vez', 'veces')}`));
  escalada.push(top(l.dobleONada, 'Doble o nada', 'Más victorias con Aegis (LP doble)', ico('dobleONada'), (v) => plural(v, 'victoria con LP doble', 'victorias con LP doble')));
  escalada.push(top(l.enLlamas, 'En llamas', 'Racha de victorias más larga', ico('enLlamas'), (v) => plural(v, 'victoria seguida', 'victorias seguidas')));
  escalada.push(top(l.mufa, 'Mufa', 'Racha de derrotas más larga', ico('mufa'), (v) => plural(v, 'derrota seguida', 'derrotas seguidas')));

  const fp = l.firstPenta;
  const hazanas = [
    fp ? logroCard({ icon: ico('pentagrama'), name: 'Pentagrama', label: 'Primera pentakill', value: escapeHTML(fp.gameName), detail: `Con ${escapeHTML(fp.champion)}, el ${fecha(fp.at)}` })
       : nadie('Pentagrama', 'Primera pentakill', ico('pentagrama')),
    top(l.masPentas, 'Coleccionista de pentas', 'Más pentakills', ico('masPentas'), (v) => plural(v, 'pentakill', 'pentakills')),
    record(l.imparable, 'Imparable', 'Racha de kills más larga', ico('imparable'), (x) => `${x.value} kills seguidas sin morir con ${escapeHTML(x.champion)}`),
    record(l.picadora, 'Picadora de carne', 'Más daño en una partida', ico('picadora'), (x) => `${Number(x.value).toLocaleString('es-AR')} de daño con ${escapeHTML(x.champion)}`),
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
    uc ? logroCard({ icon: ico('unCampeon'), name: 'Casado con su main', label: 'Más partidas con un campeón', value: escapeHTML(uc.gameName), detail: `${plural(uc.games, 'partida', 'partidas')} con ${escapeHTML(uc.champion)}` })
       : nadie('Casado con su main', 'Más partidas con un campeón', ico('unCampeon')),
    top(l.coleccionista, 'Coleccionista', 'Más campeones distintos', ico('coleccionista'), (v) => plural(v, 'campeón distinto', 'campeones distintos')),
    mar ? logroCard({ icon: ico('maraton'), name: 'Maratón', label: 'Partida más larga', value: names(mar.players), detail: `${dur(mar.seconds)} minutos, ${mar.win ? 'victoria' : 'derrota'}, el ${fecha(mar.at)}` })
        : nadie('Maratón', 'Partida más larga', ico('maraton')),
    spd ? logroCard({ icon: ico('speedrun'), name: 'Speedrun', label: 'Victoria más rápida', value: names(spd.players), detail: `${dur(spd.seconds)} minutos, el ${fecha(spd.at)}` })
        : nadie('Speedrun', 'Victoria más rápida', ico('speedrun')),
  ];

  const kdaCard = (k, name, label, g) => (k
    ? logroCard({ icon: ico(g), name, label, value: `${escapeHTML(k.gameName)} <span class="logro-num">${fmt(k.kda, 2)}</span>`, detail: `${fmt(k.avg.k)} / ${fmt(k.avg.d)} / ${fmt(k.avg.a)} de promedio en ${k.games} partidas` })
    : nadie(name, label, ico(g), `Hace falta jugar ${l.minPartidasKda} partidas`));
  const rendimiento = [
    top(l.masMvps, 'El carry de la casa', 'Más MVPs', ico('mvp'), (v) => `${plural(v, 'partida', 'partidas')} como MVP`),
    kdaCard(l.mejorKda, 'Intocable', 'Mejor KDA', 'mejorKda'),
    kdaCard(l.peorKda, 'Inter', 'Peor KDA', 'peorKda'),
    avg(l.granjero, 'Granjero del año', 'Más súbditos por minuto', ico('granjero'), (x) => `De promedio en ${x.games} partidas`),
    avg(l.ojoHalcon, 'Ojo de halcón', 'Mejor puntaje de visión', ico('ojoHalcon'), (x) => `De promedio en ${x.games} partidas`),
  ];

  const group = (title, cards) => `<section class="logro-group"><h3>${title}</h3>${cards.join('')}</section>`;
  $('logrosGrid').innerHTML =
    group('La escalada', escalada) +
    group('Hazañas', hazanas) +
    group('Constancia', constancia) +
    group('Rendimiento', rendimiento);
  $('logrosNota').textContent = `MVP: el de mejor KDA del equipo ganador (Riot no da este dato, lo calculamos nosotros). KDA: (kills + asistencias) / muertes. KDA, súbditos y visión piden un mínimo de ${l.minPartidasKda} partidas. Aegis: partidas en las que te tocó autofill (Riot no avisa los Aegis que da en tu rol principal). No cuentan los remakes.`;
}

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
    btn.disabled = false; btn.textContent = 'Agregar a la página';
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
setInterval(loadAccounts, REFRESH_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadAccounts(); });
