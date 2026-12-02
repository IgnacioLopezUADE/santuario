// scripts/inspeccionar.mjs — herramienta de diagnóstico: baja la última partida de Solo/Duo de
// cada cuenta (las 3 primeras) y muestra los campos que mencionan aegis / valor / autofill / lp.
import { readFile } from 'node:fs/promises';
const KEY = process.env.RIOT_API_KEY;
const riot = async (u) => { const r = await fetch(u, { headers: { 'X-Riot-Token': KEY } }); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };
const accounts = JSON.parse(await readFile('data/accounts.json', 'utf8'));
const re = /aegis|valor|autofill|fill|lp|protect|double|bonus/i;
function walk(o, path, out) {
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) {
    const p = path ? `${path}.${k}` : k;
    if (re.test(k)) out.add(`${p.replace(/participants\.\d+/, 'participants[]')} = ${JSON.stringify(v)?.slice(0, 80)}`);
    walk(v, p, out);
  }
}
for (const a of accounts) {
  const acc = await riot(`https://americas.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(a.gameName)}/${encodeURIComponent(a.tagLine)}`);
  const [id] = await riot(`https://americas.api.riotgames.com/lol/match/v5/matches/by-puuid/${acc.puuid}/ids?queue=420&count=1`);
  if (!id) continue;
  if (process.env.SOLO_ROLES) {
    const ids = await riot(`https://americas.api.riotgames.com/lol/match/v5/matches/by-puuid/${acc.puuid}/ids?queue=420&count=5`);
    for (const mid of ids) {
      const mm = await riot(`https://americas.api.riotgames.com/lol/match/v5/matches/${mid}`);
      const me = mm.info.participants.find((p) => p.puuid === acc.puuid);
      console.log(`${a.gameName} ${mid} v${mm.info.gameVersion.split('.').slice(0,2).join('.')} jugó=${me.teamPosition} asignada=${JSON.stringify(me.positionAssignedByMatchmaking)} elegidas=${JSON.stringify(me.selectedRolePreferences)} gano=${me.win}`);
    }
    continue;
  }
  const m = await riot(`https://americas.api.riotgames.com/lol/match/v5/matches/${id}`);
  const out = new Set(); walk(m, '', out);
  console.log(`=== ${a.gameName} ${id} (gameVersion ${m.info.gameVersion})`);
  for (const l of [...out].slice(0, 60)) console.log('  ' + l);
  const me = m.info.participants.find((p) => p.puuid === acc.puuid);
  console.log('  claves del participante:', Object.keys(me).length, Object.keys(me).filter((k) => !/Kills|Damage|Taken|Healed|item|spell|Casts|Pings|perks|challenges|missions/i.test(k)).join(', '));
}
