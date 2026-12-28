// scripts/historial.mjs
// Historial de elo de cada cuenta (solo Solo/Duo). Vive en data/historial.json y la GitHub
// Action lo sube al repo cuando cambia. Con esto se dibuja "La carrera" y se sabe cuántos
// puestos subió o bajó cada uno en las últimas 24 horas.
//
// Riot no da el elo de días anteriores: lo que no se anota en el momento se pierde. Por eso
// acá solo se agregan puntos, nunca se borran; lo que no corresponde mostrar (la temporada
// anterior, cuentas que ya no están) se deja afuera recién al armar el resumen.

import { TIER_ORDER, RANK_VALUE, APEX, keyOf, eloScore, inicioMs } from './logros.mjs';

const DIA = 86_400_000;
const PASOS_MIN = [60, 180, 360, 720, 1440]; // separación entre puntos del gráfico, en minutos
const MAX_PUNTOS = 60;                       // hasta que haga falta uno por día

// Punto: [segundos, tier, división, LP, partidas jugadas]; sin elo: [segundos, null]
const igual = (a, b) => a.length === b.length && a.every((v, i) => i === 0 || v === b[i]);

// Todo en una sola escala: 400 LP por tier, 100 por división; de Maestro para arriba, corrido.
export function escalera([, tier, rank, lp]) {
  if (!tier) return null;
  return APEX.includes(tier) ? 2800 + lp : TIER_ORDER.indexOf(tier) * 400 + (RANK_VALUE[rank] ?? 0) * 100 + lp;
}

export function updateHistorial(state, players, now = Date.now()) {
  const next = state?.cuentas ? state : { version: 1, cuentas: {} };
  const t = Math.floor(now / 1000);
  for (const p of players) {
    if (p.stale || !p.puuid) continue; // dato viejo: no dice nada nuevo
    const conElo = p.queueType === 'solo' && p.tier;
    const key = keyOf(p);
    if (!next.cuentas[key] && !conElo) continue;
    const c = (next.cuentas[key] ||= { gameName: p.gameName, tagLine: p.tagLine, puntos: [] });
    c.gameName = p.gameName;
    c.tagLine = p.tagLine;
    const punto = conElo ? [t, p.tier, p.rank ?? null, p.lp || 0, (p.wins || 0) + (p.losses || 0)] : [t, null];
    const ultimo = c.puntos[c.puntos.length - 1];
    if (!ultimo || !igual(ultimo, punto)) c.puntos.push(punto);
  }
  return next;
}

// Un punto por renglón, para que en el repo cada cambio sea una línea nueva.
export function textoHistorial(state) {
  const cuentas = Object.entries(state.cuentas).map(([key, c]) =>
    `  ${JSON.stringify(key)}: {"gameName": ${JSON.stringify(c.gameName)}, "tagLine": ${JSON.stringify(c.tagLine)}, "puntos": [\n${
      c.puntos.map((p) => `   ${JSON.stringify(p)}`).join(',\n')}\n  ]}`);
  return `{\n "version": ${state.version || 1},\n "cuentas": {\n${cuentas.join(',\n')}\n }\n}\n`;
}

// Si la cuenta perdió el elo o tiene menos partidas que antes, Riot reinició la temporada:
// lo anterior no cuenta. (Quedarse sin elo un momento y volver con las mismas partidas no es
// un reinicio, es una falla de la API.)
function desdeReinicio(puntos) {
  let desde = 0;
  let partidas = 0;
  let sinElo = -1;
  puntos.forEach((p, i) => {
    if (!p[1]) { if (sinElo < 0) sinElo = i; return; }
    if (p[4] < partidas) desde = i;
    partidas = p[4];
    sinElo = -1;
  });
  return puntos.slice(sinElo >= 0 ? sinElo : desde);
}

// El último punto conocido en un momento dado (los puntos están en orden).
function valorEn(puntos, ms) {
  let v = null;
  for (const p of puntos) { if (p[0] * 1000 > ms) break; v = p; }
  return v && v[1] ? v : null;
}

const comoCuenta = ([, tier, rank, lp]) => ({ tier, rank, lp });

// Cuántos LP dejó cada una de las últimas partidas. Riot no lo dice: se sabe solo cuando entre
// dos anotaciones seguidas hubo una única partida. Si hubo más, o el número no cierra con el
// resultado (también se pierden LP por inactividad), no se pone nada. Para lo que se gana no hay
// tope: con Aegis es el doble, y al principio de la temporada 2027 las victorias dan mucho más.
const MAX_PIERDE = 45;
export function anotarLp(state, ultimas) {
  for (const key of new Set((ultimas || []).map((p) => p.key))) {
    const suyas = ultimas.filter((p) => p.key === key);
    const puntos = state?.cuentas?.[key]?.puntos || [];
    for (let i = 1; i < puntos.length; i++) {
      const [a, b] = [puntos[i - 1], puntos[i]];
      if (!a[1] || !b[1] || b[4] - a[4] !== 1) continue;
      const entre = suyas.filter((p) => Date.parse(p.at) > a[0] * 1000 && Date.parse(p.at) <= b[0] * 1000);
      if (entre.length !== 1) continue;
      const lp = escalera(b) - escalera(a);
      if (entre[0].win ? lp > 0 : lp <= 0 && lp >= -MAX_PIERDE) entre[0].lp = lp;
    }
  }
}

// Lo que se publica en data.json. null hasta que arranca el challenge.
export function summarizeHistorial(state, players, { inicio, now = Date.now() }) {
  const start = inicioMs(inicio);
  if (!state?.cuentas || !(now >= start)) return null;

  const cuentas = players
    .map((p) => ({ key: keyOf(p), gameName: p.gameName, puntos: desdeReinicio(state.cuentas[keyOf(p)]?.puntos || []) }))
    .filter((c) => c.puntos.length);
  const orden = (ms) => cuentas
    .map((c) => ({ ...c, v: valorEn(c.puntos, ms) }))
    .filter((c) => c.v)
    .sort((a, b) => eloScore(comoCuenta(b.v)) - eloScore(comoCuenta(a.v)) || a.gameName.localeCompare(b.gameName, 'es'));

  // Momentos del gráfico: parejos desde el inicio, y al final el dato de ahora.
  const pasoMin = PASOS_MIN.find((m) => (now - start) / (m * 60_000) <= MAX_PUNTOS) || PASOS_MIN[PASOS_MIN.length - 1];
  const momentos = [];
  for (let ms = start; ms < now; ms += pasoMin * 60_000) momentos.push(ms);
  momentos.push(now);

  const series = {};
  for (const c of cuentas) {
    const v = momentos.map((ms) => valorEn(c.puntos, ms));
    if (!v.some(Boolean)) continue;
    // El primer elo y el mejor salen de todos los puntos, no solo de los que entran en el gráfico.
    const jugados = [valorEn(c.puntos, start), ...c.puntos.filter((p) => p[1] && p[0] * 1000 > start && p[0] * 1000 <= now)].filter(Boolean);
    const dato = (p) => [escalera(p), TIER_ORDER.indexOf(p[1])];
    series[c.key] = {
      primero: dato(jugados[0]),
      mejor: dato(jugados.reduce((a, b) => (eloScore(comoCuenta(b)) > eloScore(comoCuenta(a)) ? b : a))),
      lp: v.map((x) => (x ? escalera(x) : null)),
      tier: v.map((x) => (x ? TIER_ORDER.indexOf(x[1]) : '-')).join(''), // un dígito por punto
    };
  }

  // Desde cuándo va primero quien va primero.
  let lider = null;
  const cambios = [...new Set([start, ...cuentas.flatMap((c) => c.puntos.map((p) => p[0] * 1000))])]
    .filter((ms) => ms >= start && ms <= now).sort((a, b) => a - b);
  for (const ms of cambios) {
    const [primero] = orden(ms);
    if (primero && primero.key !== lider?.key) lider = { key: primero.key, desde: new Date(ms).toISOString() };
  }

  // Puesto y LP de hace 24 horas: { cuenta: [puesto, LP en la escalera] }
  const hace24 = now - DIA >= start
    ? Object.fromEntries(orden(now - DIA).map((c, i) => [c.key, [i + 1, escalera(c.v)]]))
    : {};

  return { desde: new Date(start).toISOString(), hasta: new Date(now).toISOString(), pasoMin, series, lider, hace24 };
}
