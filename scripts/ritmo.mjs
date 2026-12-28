// scripts/ritmo.mjs
// Dice en cuántos minutos se vuelve a actualizar la página, según data/challenge.json:
//   "cadaMinutos": 5            (de 3 a 60; 0 = sin cadena, solo el horario de GitHub)
//   "cadaMinutosEnPartida": 2   (de 2 en adelante: mientras alguien juega o acaba de terminar)
//   "fin": "2027-04-30"         (opcional: pasada esa fecha la cadena se apaga sola)
// Hasta que arranca el challenge alcanza con cada 15 minutos.
// Sin la key de Riot no hay nada que actualizar, así que tampoco hay cadena.
//
// Uso: node scripts/ritmo.mjs _site/data.json   (los datos recién armados; si no están, no importa)
import { readFile } from 'node:fs/promises';
import { inicioMs, finMs } from './logros.mjs';

async function leer(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return {}; }
}
const config = await leer('data/challenge.json');
const data = await leer(process.argv[2] || '_site/data.json');
const ahora = Date.now();

const entero = (v, porDefecto) => { const n = Number(v ?? porDefecto); return Number.isFinite(n) ? Math.round(n) : porDefecto; };
let minutos = entero(config.cadaMinutos, 5);
const falta = config.inicio && ahora < inicioMs(config.inicio);
const fin = finMs(config.fin); // el día del fin todavía cuenta
if (minutos > 0) minutos = Math.min(60, Math.max(falta ? 15 : 3, minutos));

// Riot a veces deja colgada una partida que ya terminó: pasadas 2 horas no se tiene en cuenta.
const enPartida = (p) => p.live && !p.stale && (!p.live.startedAt || ahora - p.live.startedAt < 2 * 60 * 60_000);
// Alguien está en partida, o terminó hace un rato y puede estar entrando a otra.
const hayJuego = (data.players || []).some(enPartida)
  || Object.values(data.control?.cuentas || {}).some((c) => c.buscar > ahora);
if (minutos > 0 && !falta && hayJuego) minutos = Math.min(minutos, Math.max(2, entero(config.cadaMinutosEnPartida, 2)));
// Si la última corrida usó mucho del cupo de Riot (100 consultas cada 2 minutos), se deja pasar.
if (minutos > 0 && data.control?.pedidos > 65) minutos = Math.max(3, minutos);

if (minutos < 0 || (fin && ahora >= fin) || process.env.CON_KEY === 'false') minutos = 0;
console.log(`minutos=${minutos}`);
