// Symulacja kilku uruchomień na sztucznych tablicach MVG (bez sieci).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { normalize, processRun, toCSV, parseCSV } from '../src/lib.js';

const root = new URL('..', import.meta.url).pathname;
const config = JSON.parse(readFileSync(`${root}config.json`, 'utf8'));
const D = '2026-12-01';
const at = (hhmm) => new Date(`${D}T${hhmm}:00+01:00`).getTime();
const iso = (ms) => new Date(ms).toISOString();

// Pozycja tablicy w formacie API MVG
function item({ trip, dest, time, delay = null, cancelled = false, endsAt = null }) {
  const planned = at(time);
  const infos = endsAt ? [{ message: `Fährt nur bis ${endsAt}`, type: 'EARLY_TERMINATION', network: 'unknown' }] : [];
  return {
    plannedDepartureTime: planned,
    realtime: delay != null && !cancelled,
    ...(delay != null && !cancelled ? { delayInMinutes: delay } : {}),
    realtimeDepartureTime: planned + (delay ?? 0) * 60000,
    transportType: 'SBAHN', label: 'S2', destination: dest, cancelled,
    messages: cancelled && !endsAt ? ['Fahrt fällt aus'] : [], infos, tripCode: trip,
  };
}

// Stan tablic zależny od chwili obserwacji
function boards(now) {
  const n = at(now);
  const MS = [], GR = [];
  // T1 07:02 MS→Grub: w MS brak danych na żywo (start), w Grub +2
  MS.push(item({ trip: 1, dest: 'Moosach', time: '07:02' }));
  GR.push(item({ trip: 1, dest: 'Moosach', time: '07:08', delay: 2 }));
  // T2 07:22: przed odjazdem +7, po odjeździe "wygładzony" do 0
  const t2 = n < at('07:31') ? 7 : 0;
  MS.push(item({ trip: 2, dest: 'Moosach', time: '07:22', delay: t2 }));
  GR.push(item({ trip: 2, dest: 'Moosach', time: '07:28', delay: t2 }));
  // T3 07:42: odwołany przed odjazdem, po fakcie widnieje jako normalny
  const t3c = n < at('07:50');
  MS.push(item({ trip: 3, dest: 'Moosach', time: '07:42', delay: t3c ? null : 0, cancelled: t3c }));
  GR.push(item({ trip: 3, dest: 'Moosach', time: '07:48', delay: t3c ? null : 0, cancelled: t3c }));
  // T4 08:02: znika z tablicy o 07:58, wraca później
  if (now !== '07:58') {
    MS.push(item({ trip: 4, dest: 'Moosach', time: '08:02', delay: 2 }));
    GR.push(item({ trip: 4, dest: 'Moosach', time: '08:08', delay: 2 }));
  }
  // T7 08:22: prognoza +6, potem przed odjazdem poprawia się do +3 (pociąg nadrobił) — to NIE fałszowanie
  const t7 = n < at('08:10') ? 6 : 3;
  MS.push(item({ trip: 7, dest: 'Moosach', time: '08:22', delay: t7 }));
  GR.push(item({ trip: 7, dest: 'Moosach', time: '08:28', delay: t7 }));
  // T8 08:42: +5, a po odjeździe tablica mówi "planowo" — wstecz, odrzucić
  const t8 = n < at('08:50') ? 5 : 0;
  MS.push(item({ trip: 8, dest: 'Moosach', time: '08:42', delay: t8 }));
  GR.push(item({ trip: 8, dest: 'Moosach', time: '08:48', delay: t8 }));
  // T5 Grub 07:15 → MS 07:22 kierunek Erding, +4
  GR.push(item({ trip: 5, dest: 'Erding', time: '07:15', delay: 4 }));
  MS.push(item({ trip: 5, dest: 'Erding', time: '07:22', delay: 4 }));
  // T6 Grub 07:35 → kończy bieg w Markt Schwaben (dalej odwołany) — to NIE jest odwołanie na trasie Grub→MS
  GR.push(item({ trip: 6, dest: 'Erding', time: '07:35', delay: 1 }));
  MS.push(item({ trip: 6, dest: 'Erding', time: '07:42', cancelled: true, endsAt: 'Markt Schwaben' }));

  // MVG pokazuje odjazdy od ok. "teraz - 10 min"
  const vis = (x) => x.plannedDepartureTime + (x.delayInMinutes ?? 0) * 60000 >= n - 10 * 60000;
  const N = (l, name) => l.filter(vis).map((x) => normalize(x, name));
  const ms = N(MS, 'Markt Schwaben'), gr = N(GR, 'Grub');
  return { b: { MS: { dep: ms, arr: ms }, GR: { dep: gr, arr: gr } }, n };
}

test('symulacja dnia', () => {
  let records = new Map();
  for (const now of ['06:55', '07:05', '07:15', '07:25', '07:35', '07:45', '07:55', '07:58', '08:05', '08:15', '08:25', '08:35', '08:45', '08:53', '08:57']) {
    const { b, n } = boards(now);
    processRun(records, config, b, n, n - 5 * 60000, n + 45 * 60000);
    records = new Map(parseCSV(toCSV([...records.values()])).map((r) => [r.klucz, r]));
  }
  const get = (route, hhmm) => [...records.values()].find((r) => r.kierunek === route && r.odj_plan === iso(at(hhmm)));

  const t1 = get('MS-GR', '07:02');
  assert.equal(t1.odj_opozn_min, ''); assert.equal(t1.prz_opozn_min, '2');

  const t2 = get('MS-GR', '07:22');
  assert.equal(t2.odj_opozn_min, '7', 'zachowane opóźnienie sprzed odjazdu');
  assert.ok(Number(t2.zmiany_po_fakcie) > 0, 'wykryta zmiana po fakcie');

  const t3 = get('MS-GR', '07:42');
  assert.equal(t3.odj_odwolany, '1', 'odwołanie zachowane');
  assert.ok(Number(t3.zmiany_po_fakcie) > 0);

  assert.equal(get('MS-GR', '08:02').znikal_z_tablicy, '1');

  const t7 = get('MS-GR', '08:22');
  assert.equal(t7.odj_opozn_min, '3', 'poprawa prognozy przed odjazdem przyjęta');
  assert.equal(t7.zmiany_po_fakcie, '0'); assert.equal(t7.max_opozn_min, '6');
  const t8 = get('MS-GR', '08:42');
  assert.equal(t8.odj_opozn_min, '5'); assert.equal(t8.prz_opozn_min, '5', 'cofnięcie godziny po fakcie odrzucone');
  assert.ok(Number(t8.zmiany_po_fakcie) > 0);

  const msgr = [...records.values()].filter((r) => r.kierunek === 'MS-GR');
  assert.equal(msgr.length, 6, 'pociągi do Erding nie trafiły do MS→Grub');

  const t5 = get('GR-MS', '07:15');
  assert.equal(t5.odj_opozn_min, '4'); assert.equal(t5.prz_plan, iso(at('07:22')));
  const t6 = get('GR-MS', '07:35');
  assert.equal(t6.odj_odwolany, '0'); assert.equal(t6.prz_odwolany, '0', 'koniec biegu w MS to nie odwołanie');
  assert.equal([...records.values()].filter((r) => r.kierunek === 'GR-MS').length, 2);

  const dir = mkdtempSync(`${tmpdir()}/sbahn-`) + '/';
  mkdirSync(`${dir}data`); copyFileSync(`${root}config.json`, `${dir}config.json`);
  writeFileSync(`${dir}data/2026-12.csv`, toCSV([...records.values()]));
  execFileSync('node', [`${root}src/report.js`], { env: { ...process.env, SBAHN_ROOT: dir, NOW_MS: String(at('09:10')) } });
  const md = readFileSync(`${dir}RAPORT.md`, 'utf8');
  console.log(md);
  assert.match(md, /Markt Schwaben → Grub \| 6 \| 1 \(17%\) \| 2 \(33%\)/);
  assert.match(md, /Grub → Markt Schwaben \| 2 \| 0 \(0%\)/);
});
