// Jedno uruchomienie: pobiera tablice odjazdów/przyjazdów dla obu stacji,
// łączy w kursy w obu kierunkach i dopisuje/aktualizuje data/RRRR-MM.csv.
import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createClient } from 'db-vendo-client';
import {
  normalize, processRun, parseCSV, toCSV, localDate,
} from './lib.js';

const root = process.env.SBAHN_ROOT || new URL('..', import.meta.url).pathname;
const config = JSON.parse(await readFile(`${root}config.json`, 'utf8'));
const MIN = 60 * 1000;
const userAgent = process.env.GITHUB_REPOSITORY ? `${config.userAgent} (github.com/${process.env.GITHUB_REPOSITORY})` : config.userAgent;

async function loadProfile(name) {
  const mod = await import(`db-vendo-client/p/${name}/index.js`);
  return mod.profile;
}

// Próbuje kolejnych profili API, jeśli któryś odmawia (np. blokada IP).
async function fetchBoards(whenDate) {
  const errors = [];
  for (const name of config.profiles) {
    try {
      const client = createClient(await loadProfile(name), userAgent);
      const opt = { when: whenDate, duration: 60, remarks: true };
      const out = {};
      for (const [code, st] of Object.entries(config.stations)) {
        const { departures } = await client.departures(st.id, opt);
        const { arrivals } = await client.arrivals(st.id, opt);
        out[code] = {
          dep: departures.map(normalize).filter(Boolean),
          arr: arrivals.map(normalize).filter(Boolean),
        };
      }
      return { profile: name, boards: out };
    } catch (e) {
      errors.push(`${name}: ${e.message}`);
    }
  }
  throw new Error(`Wszystkie profile API zawiodły:\n${errors.join('\n')}`);
}

async function loadMonth(month) {
  const path = `${root}data/${month}.csv`;
  if (!existsSync(path)) return [];
  return parseCSV(await readFile(path, 'utf8'));
}

const nowMs = Date.now();
const windowStart = nowMs - config.lookBackMinutes * MIN;
const windowEnd = windowStart + 60 * MIN;

let result;
try {
  result = await fetchBoards(new Date(windowStart));
} catch (e) {
  await mkdir(`${root}data`, { recursive: true });
  await appendFile(`${root}data/bledy.log`, `${new Date(nowMs).toISOString()} ${e.message.replace(/\n/g, ' / ')}\n`);
  console.error(e.message);
  process.exit(1);
}

// Wczytaj miesiące, których dotyczy okno (na przełomie miesiąca — dwa)
const months = [...new Set([localDate(windowStart), localDate(windowEnd)].map((d) => d.slice(0, 7)))];
const records = new Map();
for (const m of months) for (const r of await loadMonth(m)) records.set(r.klucz, r);

const count = processRun(records, config, result.boards, nowMs, windowStart, windowEnd);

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
console.log(`OK (${result.profile}): ${count} kursów w oknie, zapisano ${records.size} rekordów w ${[...byMonth.keys()].join(', ')}`);
