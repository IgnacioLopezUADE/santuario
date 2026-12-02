// app.js — Santuario. Vanilla JS, sin dependencias.
// Lee data.json (lo genera la GitHub Action cada ~5 min) y, en modo administrador,
// edita data/accounts.json en el repo a través de la API de GitHub.

// Si la página no está en usuario.github.io/repo (por ej. con dominio propio),
// escribí acá el repo a mano: 'usuario/repo'.
const CONFIG = { repo: '' };

const ACCOUNTS_PATH = 'data/accounts.json';
const REFRESH_MS = 60_000;
const TOKEN_KEY = 'santuario_gh_token';

const TIER_ORDER = ['UNRANKED', 'IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const RANK_VALUE = { IV: 0, III: 1, II: 2, I: 3 };
const APEX = ['MASTER', 'GRANDMASTER', 'CHALLENGER'];
const PLATFORM_LABELS = { na1: 'NA', br1: 'BR', la1: 'LAN', la2: 'LAS', euw1: 'EUW', eun1: 'EUNE', tr1: 'TR', ru: 'RU', kr: 'KR', jp1: 'JP', oc1: 'OCE', ph2: 'PH', sg2: 'SG', th2: 'TH', tw2: 'TW', vn2: 'VN' };

const state = {
  data: null,
  token: safeStorage('get', TOKEN_KEY),
  repo: CONFIG.repo || inferRepo(),
  accounts: null, // contenido de data/accounts.json (solo admin)
  accountsSha: null,
};

const $ = (id) => document.getElementById(id);

// ---------- utilidades ----------
function safeStorage(op, key, value) {
  try {
    if (op === 'get') return localStorage.getItem(key);
    if (op === 'set') localStorage.setItem(key, value);
    if (op === 'del') localStorage.removeItem(key);
  } catch { /* modo privado, etc. */ }
  return null;
}

function inferRepo() {
  const host = location.hostname;
  if (!host.endsWith('.github.io')) return '';
  const owner = host.replace('.github.io', '');
  const first = location.pathname.split('/').filter(Boolean)[0];
  return first ? `${owner}/${first}` : `${owner}/${host}`;
}

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const keyOf = (a) => `${a.gameName}#${a.tagLine}@${a.platform}`.toLowerCase();

function eloScore(p) {
  const t = TIER_ORDER.indexOf(p.tier || 'UNRANKED');
  return t * 1_000_000 + (APEX.includes(p.tier) ? 0 : (RANK_VALUE[p.rank] ?? 0) * 10_000) + (p.lp || 0);
}

function toast(msg, type = '') {
  const t = $('toast');
  t.textContent = msg;
  t.className = `toast ${type === 'error' ? 'is-error' : ''}`;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('hidden'), 4200);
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
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

// ---------- datos ----------
async function loadData() {
  try {
    // no-cache: el navegador revalida con el servidor y trae la versión nueva si cambió
    const r = await fetch('data.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status === 404 ? 'sin-datos' : `HTTP ${r.status}`);
    state.data = await r.json();
  } catch (e) {
    if (!state.data) state.data = { generatedAt: null, players: [], errors: [], notice: e.message === 'sin-datos' ? 'Todavía no corrió la primera actualización.' : 'No se pudo leer data.json.' };
  }
  render();
}

// ---------- render ----------
function render() {
  const d = state.data;
  if (!d) return;
  const players = [...(d.players || [])].sort((a, b) => eloScore(b) - eloScore(a));
  renderAltar(players);
  renderBoard(players);
  renderAdminPanel();
  renderUpdated();
}

function renderUpdated() {
  const d = state.data;
  $('updated').textContent = d?.generatedAt ? `Actualizado ${ago(d.generatedAt)}` : '';
}

function liveText(live) {
  const champ = live.champion ? esc(live.champion.name) : 'Jugando';
  return `${champ} en ${esc(live.queueLabel)}`;
}

function renderAltar(players) {
  const live = players.filter((p) => p.live);
  const altar = $('altar');
  altar.classList.toggle('is-lit', live.length > 0);
  $('altarTitle').textContent =
    live.length === 0 ? 'Nadie está jugando ahora'
    : live.length === 1 ? `${live[0].gameName} está jugando`
    : `${live.length} jugando ahora`;
  $('altarSub').textContent = live.length
    ? 'La llama se enciende cuando alguien entra en partida.'
    : players.length ? 'Cuando alguien entre en partida, aparece acá.' : '';

  $('liveList').innerHTML = live.map((p) => `
    <li class="live-item">
      <img src="${esc(p.live.champion?.iconUrl || p.profileIconUrl)}" alt="" width="44" height="44" />
      <div>
        <span class="li-name">${esc(p.gameName)}</span>
        <span class="li-meta">${liveText(p.live)}, <span class="timer" data-start="${p.live.startedAt}">${clock(p.live.startedAt)}</span></span>
      </div>
    </li>`).join('');
}

function emblemHTML(p) {
  const tier = (p.tier || 'unranked').toLowerCase();
  return `<span class="emblem"><img src="img/ranks/${tier}.png" alt="" width="40" height="40" data-emblem /></span>`;
}

function rowHTML(p, i, isAdmin) {
  const tierCls = p.tier ? `tier-${p.tier.toLowerCase()}` : '';
  const division = p.tier && !APEX.includes(p.tier) ? ` ${p.rank}` : '';
  const total = (p.wins || 0) + (p.losses || 0);
  const wrCls = !total ? '' : p.winrate >= 52 ? 'is-good' : p.winrate < 48 ? 'is-bad' : '';
  const label = `${p.gameName}#${p.tagLine}`;

  let sub = `<span>${esc(p.platformLabel || PLATFORM_LABELS[p.platform] || p.platform)}</span>`;
  if (p.queueType === 'flex') sub += `<span>ranked Flex</span>`;
  if (p.live) {
    sub = `<span class="live-tag"><span class="live-dot" aria-hidden="true"></span>${p.live.champion ? `<img src="${esc(p.live.champion.iconUrl)}" alt="" width="20" height="20" />` : ''}${liveText(p.live)}, <span class="timer" data-start="${p.live.startedAt}">${clock(p.live.startedAt)}</span></span>`;
  } else if (p.stale) {
    sub += `<span class="stale-tag">sin actualizar</span>`;
  }

  return `
  <li class="row ${tierCls} ${p.live ? 'is-live' : ''}">
    <span class="pos" aria-label="Puesto ${i + 1}">${i + 1}</span>
    <span class="avatar">
      <img src="${esc(p.profileIconUrl)}" alt="" width="52" height="52" loading="lazy" />
      ${p.level ? `<span class="lvl" title="Nivel">${p.level}</span>` : ''}
    </span>
    <div class="who">
      <span class="name" title="${esc(label)}">${esc(p.gameName)}<span class="tag">#${esc(p.tagLine)}</span></span>
      <div class="who-sub">${sub}</div>
    </div>
    <div class="elo">
      ${emblemHTML(p)}
      <div>
        <span class="tier-name">${esc(p.tierLabel)}${division}</span>
        ${p.tier ? `<span class="lp">${p.lp} LP</span>` : '<span class="lp">sin partidas ranked</span>'}
      </div>
    </div>
    <div class="record">
      <span class="wr ${wrCls}">${total ? `${Math.round(p.winrate)}<small>%</small>` : '–'}</span>
      <div class="bar ${total ? '' : 'is-empty'}" role="img" aria-label="${p.wins} victorias y ${p.losses} derrotas">${total ? `<i style="width:${(p.wins / total) * 100}%"></i>` : ''}</div>
      <div class="wl"><b>${p.wins}</b> V &nbsp; <b>${p.losses}</b> D</div>
    </div>
    ${isAdmin ? `<button class="remove" type="button" title="Quitar a ${esc(label)}" aria-label="Quitar a ${esc(label)}" data-remove="${esc(keyOf(p))}" data-label="${esc(label)}">✕</button>` : ''}
  </li>`;
}

function renderBoard(players) {
  const board = $('board');
  const isAdmin = !!state.token;
  board.classList.toggle('is-admin', isAdmin);
  $('emptyState').classList.toggle('hidden', players.length > 0 || !state.data.generatedAt);
  board.innerHTML = players.map((p, i) => rowHTML(p, i, isAdmin)).join('');

  // Si todavía no bajaste los íconos de elo, mostramos una gema del color del tier.
  board.querySelectorAll('img[data-emblem]').forEach((img) => {
    img.addEventListener('error', () => { img.replaceWith(Object.assign(document.createElement('span'), { className: 'gem' })); }, { once: true });
  });
  board.querySelectorAll('[data-remove]').forEach((btn) => {
    btn.addEventListener('click', () => removeAccount(btn.dataset.remove, btn.dataset.label));
  });
}

function renderAdminPanel() {
  const panel = $('adminPanel');
  if (!state.token) { panel.classList.add('hidden'); panel.innerHTML = ''; return; }
  const d = state.data || {};
  const published = new Set((d.players || []).map(keyOf));
  const errored = new Set((d.errors || []).map(keyOf));
  const items = [];

  if (d.notice) items.push(`<div class="notice is-error"><span><strong>Atención:</strong> ${esc(d.notice)}</span></div>`);

  for (const e of d.errors || []) {
    items.push(`<div class="notice is-error"><span><strong>${esc(e.gameName)}#${esc(e.tagLine)}:</strong> ${esc(e.message)}</span>
      <button class="btn btn-ghost" type="button" data-remove="${esc(keyOf(e))}" data-label="${esc(e.gameName + '#' + e.tagLine)}">Quitar</button></div>`);
  }
  for (const a of state.accounts || []) {
    const k = keyOf(a);
    if (!published.has(k) && !errored.has(k)) {
      items.push(`<div class="notice"><span>Procesando <b>${esc(a.gameName)}#${esc(a.tagLine)}</b>. Aparece en la tabla con la próxima actualización.</span></div>`);
    }
  }
  panel.innerHTML = items.join('');
  panel.classList.toggle('hidden', items.length === 0);
  panel.querySelectorAll('[data-remove]').forEach((btn) => {
    btn.addEventListener('click', () => removeAccount(btn.dataset.remove, btn.dataset.label));
  });
}

function renderTopbar() {
  const el = $('topbarActions');
  if (state.token) {
    el.innerHTML = `
      <span class="admin-badge">Modo administrador</span>
      <button class="btn btn-primary" id="openAddBtn" type="button">Agregar cuenta</button>
      <button class="btn btn-ghost" id="logoutBtn" type="button">Salir</button>`;
    $('openAddBtn').addEventListener('click', () => $('addModal').showModal());
    $('logoutBtn').addEventListener('click', logout);
  } else {
    el.innerHTML = `<button class="btn btn-ghost" id="loginOpen" type="button">Modo administrador</button>`;
    $('loginOpen').addEventListener('click', () => $('loginModal').showModal());
  }
}

// cronómetros en vivo + "actualizado hace…"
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

async function fetchAccounts() {
  const file = await gh(`/repos/${state.repo}/contents/${ACCOUNTS_PATH}?ref=main&t=${Date.now()}`);
  state.accountsSha = file.sha;
  state.accounts = JSON.parse(b64decode(file.content) || '[]');
  return state.accounts;
}

// Lee, modifica y guarda accounts.json. Si alguien guardó en el medio, reintenta una vez.
async function updateAccounts(mutate, message, retry = true) {
  const current = await fetchAccounts();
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
  const err = $('loginError');
  const btn = $('loginBtn');
  err.classList.add('hidden');
  if (!state.repo) {
    err.textContent = 'No pude detectar el repositorio. Escribilo en CONFIG.repo dentro de app.js.';
    err.classList.remove('hidden');
    return;
  }
  state.token = $('tokenInput').value.trim();
  btn.disabled = true;
  try {
    await fetchAccounts(); // valida que el token pueda leer el archivo
    const repo = await gh(`/repos/${state.repo}`);
    if (repo.permissions && !repo.permissions.push) throw new Error('El token no tiene permiso de escritura sobre este repositorio.');
    safeStorage('set', TOKEN_KEY, state.token);
    $('loginModal').close();
    $('loginForm').reset();
    renderTopbar();
    render();
    toast('Modo administrador activado.');
  } catch (ex) {
    state.token = null;
    err.textContent = ex.message;
    err.classList.remove('hidden');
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
  toast('Saliste del modo administrador.');
}

$('addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('addError');
  const btn = $('addBtn');
  err.classList.add('hidden');

  const raw = $('riotIdInput').value.trim();
  const platform = $('platformSelect').value;
  const i = raw.lastIndexOf('#');
  const gameName = raw.slice(0, i).trim();
  const tagLine = raw.slice(i + 1).trim();
  if (i < 1 || !gameName || !tagLine) {
    err.textContent = 'Escribí el Riot ID completo, con el formato Nombre#TAG.';
    err.classList.remove('hidden');
    return;
  }
  const acc = { gameName, tagLine, platform };

  btn.disabled = true;
  btn.textContent = 'Agregando…';
  try {
    let dup = false;
    await updateAccounts((list) => {
      dup = list.some((a) => keyOf(a) === keyOf(acc));
      return dup ? list : [...list, acc];
    }, `Agregar ${gameName}#${tagLine} (${platform})`);
    if (dup) throw new Error('Esa cuenta ya está en la tabla.');
    $('addModal').close();
    $('addForm').reset();
    renderAdminPanel();
    toast(`Agregaste a ${gameName}#${tagLine}. Aparece en uno o dos minutos.`);
    pollSoon();
  } catch (ex) {
    err.textContent = ex.message;
    err.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Agregar cuenta';
  }
});

async function removeAccount(key, label) {
  if (!confirm(`¿Quitar a ${label} de la tabla?`)) return;
  try {
    await updateAccounts((list) => list.filter((a) => keyOf(a) !== key), `Quitar ${label}`);
    // la sacamos ya de la vista; data.json se actualiza en la próxima corrida
    state.data.players = (state.data.players || []).filter((p) => keyOf(p) !== key);
    state.data.errors = (state.data.errors || []).filter((p) => keyOf(p) !== key);
    render();
    toast(`Quitaste a ${label}.`);
  } catch (ex) {
    toast(ex.message, 'error');
  }
}

// Después de agregar, revisamos data.json más seguido por unos minutos.
let fastPoll = null;
function pollSoon() {
  clearInterval(fastPoll);
  let n = 0;
  fastPoll = setInterval(() => { loadData(); if (++n >= 12) clearInterval(fastPoll); }, 15_000);
}

document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => $(b.dataset.close).close()));
document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));
$('addModal').addEventListener('close', () => $('addError').classList.add('hidden'));
$('loginModal').addEventListener('close', () => $('loginError').classList.add('hidden'));

// ---------- inicio ----------
renderTopbar();
loadData();
if (state.token && state.repo) fetchAccounts().then(renderAdminPanel).catch(() => {});
setInterval(loadData, REFRESH_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadData(); });
