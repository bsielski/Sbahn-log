// Jedno uruchomienie: pobiera tablice odjazdów MVG dla obu stacji, łączy je
// w kursy w obu kierunkach i dopisuje/aktualizuje data/RRRR-MM.csv.
// Przyjazd na stację docelową = odjazd tego samego pociągu (ten sam numer)
// z tej stacji; S-Bahn stoi na stacji zwykle < 1 min.
import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { normalize, processRun, parseCSV, toCSV, localDate } from './lib.js';

const root = process.env.SBAHN_ROOT || new URL('..', import.meta.url).pathname;
const config = JSON.parse(await readFile(`${root}config.json`, 'utf8'));
const MIN = 60 * 1000;
const API = 'https://www.mvg.de/api/bgw-pt/v3/departures';

async function fetchDepartures(st) {
  const url = `${API}?globalId=${encodeURIComponent(st.id)}&limit=40&transportTypes=${config.transportTypes}`;
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error('nieoczekiwana odpowiedź');
      return data.map((x) => normalize(x, st.name)).filter(Boolean);
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
  throw new Error(`${st.name}: ${lastErr.message}`);
}

const nowMs = Date.now();
let boards;
try {
  boards = {};
  for (const [code, st] of Object.entries(config.stations)) {
    const dep = await fetchDepartures(st);
    boards[code] = { dep, arr: dep };
  }
} catch (e) {
  await mkdir(`${root}data`, { recursive: true });
  await appendFile(`${root}data/bledy.log`, `${new Date(nowMs).toISOString()} ${e.message}\n`);
  console.error(e.message);
  process.exit(1);
}

// Okno do wykrywania kursów, które zniknęły z tablicy przed odjazdem
const windowStart = nowMs - 5 * MIN;
const windowEnd = nowMs + config.missingWindowMinutes * MIN;

const allPlanned = Object.values(boards).flatMap((b) => b.dep.map((o) => o.planned));
const months = [...new Set([nowMs, ...allPlanned].map((x) => localDate(x).slice(0, 7)))];
const records = new Map();
for (const m of months) {
  const path = `${root}data/${m}.csv`;
  if (existsSync(path)) for (const r of parseCSV(await readFile(path, 'utf8'))) records.set(r.klucz, r);
}

const count = processRun(records, config, boards, nowMs, windowStart, windowEnd);

await mkdir(`${root}data`, { recursive: true });
const byMonth = new Map();
for (const r of records.values()) {
  const m = r.data.slice(0, 7);
  if (!byMonth.has(m)) byMonth.set(m, []);
  byMonth.get(m).push(r);
}
for (const [m, rows] of byMonth) {
  rows.sort((a, b) => (a.odj_plan < b.odj_plan ? -1 : a.odj_plan > b.odj_plan ? 1 : a.kierunek.localeCompare(b.kierunek)));
  await writeFile(`${root}data/${m}.csv`, toCSV(rows));
}
console.log(`OK: ${count} kursów na tablicach, ${records.size} rekordów w ${[...byMonth.keys()].join(', ')}`);
