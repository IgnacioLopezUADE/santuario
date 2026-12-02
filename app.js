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
  if (!champ) return '<span class="champ-ph is-empty" aria-hidden="true">–</span>';
  if (USE_CHAMPION_PHOTOS && champ.iconUrl) return `<img class="champ-ph" src="${escapeHTML(champ.iconUrl)}" alt="" width="44" height="44" />`;
  return `<span class="champ-ph" aria-hidden="true">${escapeHTML(initials(champ.name))}</span>`;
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

// ---------- topbar ----------
function renderTopbar() {
  const el = $('topbarActions');
  if (state.token) {
    el.innerHTML = `
      <span class="pill-badge">Modo administrador</span>
      <button class="btn-primary" id="openAddBtn" type="button">Agregar cuenta</button>
      <button class="btn-ghost" id="logoutBtn" type="button">Cerrar sesión</button>`;
    $('openAddBtn').addEventListener('click', () => openModal('addModal'));
    $('logoutBtn').addEventListener('click', logout);
  } else {
    el.innerHTML = `<button class="btn-ghost" id="loginBtn2" type="button">Acceso administrador</button>`;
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
function tierClass(tier) {
  return tier ? `tier-${tier.toLowerCase()}` : 'tier-unranked';
}

function rankSuffix(p) {
  if (!p.tier || APEX.includes(p.tier)) return '';
  return ` ${p.rank}`;
}

function liveLabel(live) {
  const champ = live.champion?.name || 'un campeón';
  return `${champ} en ${live.queueLabel}`;
}

function detailsHTML(p) {
  const live = p.live
    ? `<div class="detail-box is-live">
         ${champThumb(p.live.champion)}
         <div>
           <div class="detail-label">Jugando ahora</div>
           <div class="detail-value">${escapeHTML(p.live.champion?.name || 'Campeón desconocido')}</div>
           <div class="detail-sub">${escapeHTML(p.live.queueLabel)}, <span class="timer" data-start="${p.live.startedAt}">${clock(p.live.startedAt)}</span></div>
         </div>
       </div>`
    : '';
  const top = p.topChampion
    ? `<div class="detail-box">
         ${champThumb(p.topChampion)}
         <div>
           <div class="detail-label">Campeón más jugado</div>
           <div class="detail-value">${escapeHTML(p.topChampion.name)}</div>
           <div class="detail-sub">${Number(p.topChampion.points).toLocaleString('es-AR')} puntos de maestría, nivel ${p.topChampion.level}</div>
         </div>
       </div>`
    : `<div class="detail-box">
         ${champThumb(null)}
         <div>
           <div class="detail-label">Campeón más jugado</div>
           <div class="detail-value">Sin datos todavía</div>
           <div class="detail-sub">Aparece con la próxima actualización</div>
         </div>
       </div>`;
  return `<div class="card-details ${p.live ? '' : 'is-single'}">${live}${top}</div>`;
}

function accountCardHTML(p, { removable = true, position = null } = {}) {
  const label = `${p.gameName}#${p.tagLine}`;
  const key = keyOf(p);
  const open = state.open.has(key);
  const podiumClass = position === 1 ? 'is-rank-1' : position === 2 ? 'is-rank-2' : position === 3 ? 'is-rank-3' : '';
  const platformLabel = PLATFORM_LABELS[p.platform] || p.platformLabel || p.platform;
  const tierIcon = `img/ranks/${(p.tier || 'unranked').toLowerCase()}.png`;
  return `
    <article class="account-card ${tierClass(p.tier)} ${p.live ? 'is-live' : ''}" data-key="${escapeHTML(key)}"
             role="button" tabindex="0" aria-expanded="${open}" aria-label="${escapeHTML(label)}, ver detalle">
      ${position !== null ? `<div class="rank-position ${podiumClass}">#${position}</div>` : ''}
      <div class="card-top">
        <div class="hex-icon-frame">
          <img src="${escapeHTML(p.profileIconUrl)}" alt="" loading="lazy" />
        </div>
        <div class="card-identity">
          <div class="card-name-row">
            <div class="card-name">${escapeHTML(p.gameName)} <span class="tag">#${escapeHTML(p.tagLine)}</span></div>
            ${p.live ? `<span class="live-pill" title="${escapeHTML(liveLabel(p.live))}"><span class="live-dot" aria-hidden="true"></span>En vivo</span>` : ''}
          </div>
          <div class="card-meta">
            <span>${escapeHTML(platformLabel)}</span>${p.level ? `<span>· Nivel ${p.level}</span>` : ''}${p.stale ? '<span>· sin actualizar</span>' : ''}
          </div>
        </div>
      </div>

      <div class="tier-row">
        <div class="tier-main">
          <img class="tier-icon" src="${tierIcon}" alt="" onerror="this.style.visibility='hidden'" />
          <span class="tier-label">${escapeHTML(p.tierLabel)}${rankSuffix(p)}</span>
        </div>
        ${p.tier ? `<span class="lp-value">${p.lp} LP${p.queueType === 'flex' ? ' · Flex' : ''}</span>` : ''}
      </div>

      <div class="stats-row">
        <div class="stat-box stat-wr">
          <div class="stat-value">${p.winrate}%</div>
          <div class="stat-label">WR</div>
        </div>
        <div class="stat-box stat-win">
          <div class="stat-value">${p.wins}</div>
          <div class="stat-label">Victorias</div>
        </div>
        <div class="stat-box stat-loss">
          <div class="stat-value">${p.losses}</div>
          <div class="stat-label">Derrotas</div>
        </div>
      </div>

      ${removable ? `<button class="card-remove" type="button" title="Quitar cuenta" aria-label="Quitar a ${escapeHTML(label)}" data-remove="${escapeHTML(key)}" data-label="${escapeHTML(label)}">✕</button>` : ''}
      <span class="card-chevron" aria-hidden="true">▾</span>
      ${open ? detailsHTML(p) : ''}
    </article>`;
}

function render() {
  const d = state.data;
  if (!d) return;
  const players = [...(d.players || [])].sort((a, b) => eloScore(b) - eloScore(a));
  const grid = $('accountsGrid');

  $('emptyState').classList.toggle('hidden', players.length > 0 || !d.generatedAt);
  grid.innerHTML = players.map((p, i) => accountCardHTML(p, { removable: !!state.token, position: i + 1 })).join('');

  grid.querySelectorAll('.account-card').forEach((card) => {
    const toggle = (e) => {
      if (e.target.closest('.card-remove, .card-details')) return;
      const k = card.dataset.key;
      state.open.has(k) ? state.open.delete(k) : state.open.add(k);
      render();
      grid.querySelector(`.account-card[data-key="${CSS.escape(k)}"]`)?.focus();
    };
    card.addEventListener('click', toggle);
    card.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); toggle(e); }
    });
  });
  grid.querySelectorAll('[data-remove]').forEach((btn) => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); removeAccount(btn.dataset.remove, btn.dataset.label); });
  });

  renderLiveStrip(players);
  renderLogros(d.logros);
  renderAdminPanel();
  renderUpdated();
}

function renderLiveStrip(players) {
  const live = players.filter((p) => p.live);
  const el = $('liveStrip');
  el.classList.toggle('hidden', live.length === 0);
  el.innerHTML = live.length
    ? `<strong><span class="live-dot" aria-hidden="true"></span>En partida ahora</strong>
       ${live.map((p) => `<span class="who-live">${escapeHTML(p.gameName)} <span>con ${escapeHTML(liveLabel(p.live))}, <span class="timer" data-start="${p.live.startedAt}">${clock(p.live.startedAt)}</span></span></span>`).join('')}`
    : '';
}

function renderUpdated() {
  const d = state.data;
  $('updated').textContent = d?.generatedAt ? `Actualizado ${ago(d.generatedAt)}. Tocá una cuenta para ver qué está jugando y su campeón más jugado.` : '';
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
      <button class="btn-ghost" type="button" data-remove="${escapeHTML(keyOf(e))}" data-label="${escapeHTML(e.gameName + '#' + e.tagLine)}">Quitar</button></div>`);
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
    <article class="logro ${empty ? 'is-empty' : ''}">
      <div class="logro-icon" aria-hidden="true">${icon}</div>
      <div class="logro-body">
        <div class="logro-name">${name}</div>
        <div class="logro-label">${label}</div>
        <div class="logro-value">${value}</div>
        ${detail ? `<div class="logro-detail">${detail}</div>` : ''}
      </div>
    </article>`;
}

const dur = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

function renderLogros(l) {
  const section = $('logros');
  if (!l) { section.classList.add('hidden'); return; }
  section.classList.remove('hidden');
  $('logrosIntro').textContent = l.empezado
    ? `Desde el ${fecha(l.inicio + 'T12:00:00-03:00', true)}, en partidas de Solo/Duo.`
    : `El challenge arranca el ${fecha(l.inicio + 'T12:00:00-03:00', true)}. Desde ese día se empiezan a contar los logros.`;

  const glyph = (g) => `<span class="logro-glyph">${g}</span>`;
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
    const icon = `<img src="img/ranks/${tier.toLowerCase()}.png" alt="" width="40" height="40" />`;
    escalada.push(f
      ? logroCard({ icon, name: TIER_LOGRO[tier], label: `Primero en ${TIER_NAMES[tier]}`, value: escapeHTML(f.gameName), detail: f.alInicio ? 'Ya estaba al empezar el challenge' : `El ${fecha(f.at)}` })
      : nadie(TIER_LOGRO[tier], `Primero en ${TIER_NAMES[tier]}`, icon));
  }
  const esc = l.escalador;
  escalada.push(esc
    ? logroCard({ icon: glyph('↑'), name: 'Escalador', label: 'Más LP ganados', value: `${escapeHTML(esc.gameName)} <span class="logro-num">+${esc.value}</span>`, detail: `De ${escapeHTML(esc.from)} a ${escapeHTML(esc.to)}` })
    : nadie('Escalador', 'Más LP ganados', glyph('↑')));
  escalada.push(top(l.enLlamas, 'En llamas', 'Racha de victorias más larga', glyph('▲'), (v) => plural(v, 'victoria seguida', 'victorias seguidas')));
  escalada.push(top(l.mufa, 'Mufa', 'Racha de derrotas más larga', glyph('▼'), (v) => plural(v, 'derrota seguida', 'derrotas seguidas')));

  const fp = l.firstPenta;
  const hazanas = [
    fp ? logroCard({ icon: glyph('5'), name: 'Pentagrama', label: 'Primera pentakill', value: escapeHTML(fp.gameName), detail: `Con ${escapeHTML(fp.champion)}, el ${fecha(fp.at)}` })
       : nadie('Pentagrama', 'Primera pentakill', glyph('5')),
    top(l.masPentas, 'Coleccionista de pentas', 'Más pentakills', glyph('⚔'), (v) => plural(v, 'pentakill', 'pentakills')),
    record(l.imparable, 'Imparable', 'Racha de kills más larga', glyph('»'), (x) => `${x.value} kills seguidas sin morir con ${escapeHTML(x.champion)}`),
    record(l.picadora, 'Picadora de carne', 'Más daño en una partida', glyph('✷'), (x) => `${Number(x.value).toLocaleString('es-AR')} de daño con ${escapeHTML(x.champion)}`),
    top(l.primeraSangre, 'Primera sangre', 'Más first bloods', glyph('1'), (v) => plural(v, 'first blood', 'first bloods')),
    record(l.fbRapida, 'Kill más tempranera', 'First blood más rápida', glyph('⏱'), (x) => `En el minuto ${dur(x.seconds)} con ${escapeHTML(x.champion)}`),
    top(l.loboSolitario, 'Lobo solitario', 'Más solo kills', glyph('◆'), (v) => plural(v, 'solo kill', 'solo kills')),
  ];

  const uc = l.unCampeon;
  const mar = l.maraton;
  const spd = l.speedrun;
  const constancia = [
    top(l.masPartidas, 'No toca pasto', 'Más partidas jugadas', glyph('#'), (v) => plural(v, 'partida', 'partidas')),
    uc ? logroCard({ icon: glyph(escapeHTML(initials(uc.champion))), name: 'Casado con su main', label: 'Más partidas con un campeón', value: escapeHTML(uc.gameName), detail: `${plural(uc.games, 'partida', 'partidas')} con ${escapeHTML(uc.champion)}` })
       : nadie('Casado con su main', 'Más partidas con un campeón', glyph('?')),
    top(l.coleccionista, 'Coleccionista', 'Más campeones distintos', glyph('❖'), (v) => plural(v, 'campeón distinto', 'campeones distintos')),
    mar ? logroCard({ icon: glyph('∞'), name: 'Maratón', label: 'Partida más larga', value: names(mar.players), detail: `${dur(mar.seconds)} minutos, ${mar.win ? 'victoria' : 'derrota'}, el ${fecha(mar.at)}` })
        : nadie('Maratón', 'Partida más larga', glyph('∞')),
    spd ? logroCard({ icon: glyph('⚡'), name: 'Speedrun', label: 'Victoria más rápida', value: names(spd.players), detail: `${dur(spd.seconds)} minutos, el ${fecha(spd.at)}` })
        : nadie('Speedrun', 'Victoria más rápida', glyph('⚡')),
  ];

  const kdaCard = (k, name, label, g) => (k
    ? logroCard({ icon: glyph(g), name, label, value: `${escapeHTML(k.gameName)} <span class="logro-num">${fmt(k.kda, 2)}</span>`, detail: `${fmt(k.avg.k)} / ${fmt(k.avg.d)} / ${fmt(k.avg.a)} de promedio en ${k.games} partidas` })
    : nadie(name, label, glyph(g), `Hace falta jugar ${l.minPartidasKda} partidas`));
  const rendimiento = [
    top(l.masMvps, 'El carry de la casa', 'Más MVPs', glyph('★'), (v) => `${plural(v, 'partida', 'partidas')} como MVP`),
    kdaCard(l.mejorKda, 'Intocable', 'Mejor KDA', '▲'),
    kdaCard(l.peorKda, 'Donador oficial de oro', 'Peor KDA', '▼'),
    avg(l.granjero, 'Granjero del año', 'Más súbditos por minuto', glyph('⚘'), (x) => `De promedio en ${x.games} partidas`),
    avg(l.ojoHalcon, 'Ojo de halcón', 'Mejor puntaje de visión', glyph('◉'), (x) => `De promedio en ${x.games} partidas`),
  ];

  const group = (title, cards) => `<h3 class="logros-group">${title}</h3><div class="logros-grid">${cards.join('')}</div>`;
  $('logrosGrid').innerHTML =
    group('La escalada', escalada) +
    group('Hazañas', hazanas) +
    group('Constancia', constancia) +
    group('Rendimiento', rendimiento);
  $('logrosNota').textContent = `MVP: el de mejor KDA del equipo ganador (Riot no da este dato, lo calculamos nosotros). KDA: (kills + asistencias) / muertes. KDA, súbditos y visión piden un mínimo de ${l.minPartidasKda} partidas. Escalador: LP ganados desde que la cuenta aparece rankeada en el challenge, cada división vale 100 LP. No cuentan los remakes.`;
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
