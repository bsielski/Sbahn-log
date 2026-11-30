// Symulacja kilku uruchomień na sztucznych tablicach DB (bez sieci).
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

// Pozycja tablicy w formacie FPTF (tak jak zwraca db-vendo-client)
function item({ tripId, line = 'S 2', dir, time, delay = null, cancelled = false, arrival = false }) {
  const planned = at(time);
  return {
    tripId, line: { name: line, product: 'suburban' },
    [arrival ? 'provenance' : 'direction']: dir,
    plannedWhen: iso(planned),
    when: cancelled ? null : iso(planned + (delay ?? 0) * 60000),
    delay: cancelled || delay == null ? null : delay * 60,
    cancelled: cancelled || undefined,
    remarks: cancelled ? [{ type: 'warning', summary: 'Fahrt fällt aus' }] : [],
  };
}

// Stan świata zależny od chwili obserwacji (nowStr)
function boards(now) {
  const n = at(now);
  const MSdep = [], GRarr = [], GRdep = [], MSarr = [];
  // T1 07:02 MS→Grub, punktualny
  MSdep.push(item({ tripId: 'T1', dir: 'Petershausen', time: '07:02', delay: 0 }));
  GRarr.push(item({ tripId: 'T1', dir: 'Erding', time: '07:08', delay: 0, arrival: true }));
  // T2 07:22: przed odjazdem +7, po odjeździe "wygładzony" do 0; inny tripId na Grub (heurystyka)
  const t2 = n < at('07:40') ? 7 : 0;
  MSdep.push(item({ tripId: 'T2', dir: 'Petershausen', time: '07:22', delay: t2 }));
  GRarr.push(item({ tripId: 'X2', dir: 'Erding', time: '07:28', delay: t2, arrival: true }));
  // T3 07:42: odwołany przed odjazdem, po fakcie widnieje jako normalny
  const t3c = n < at('08:00');
  MSdep.push(item({ tripId: 'T3', dir: 'Petershausen', time: '07:42', delay: t3c ? null : 0, cancelled: t3c }));
  GRarr.push(item({ tripId: 'T3', dir: 'Erding', time: '07:48', delay: t3c ? null : 0, cancelled: t3c, arrival: true }));
  // T4 08:02: znika z tablicy o 07:58 (cicha "kasacja"), wraca później jako punktualny
  if (now !== '07:58') {
    MSdep.push(item({ tripId: 'T4', dir: 'Petershausen', time: '08:02', delay: 2 }));
    GRarr.push(item({ tripId: 'T4', dir: 'Erding', time: '08:08', delay: 2, arrival: true }));
  }
  // T5: kierunek Erding — Grub 07:15 → Markt Schwaben 07:21 (+4), nie może trafić do MS→Grub
  GRdep.push(item({ tripId: 'T5', dir: 'Erding', time: '07:15', delay: 4 }));
  MSarr.push(item({ tripId: 'T5', dir: 'Petershausen', time: '07:21', delay: 4, arrival: true }));
  MSdep.push(item({ tripId: 'T5', dir: 'Erding', time: '07:22', delay: 4 }));
  // westbound z Grub do Monachium — nie może trafić do Grub→MS
  GRdep.push(item({ tripId: 'T2', dir: 'Petershausen', time: '07:28', delay: t2 }));

  const ws = n - config.lookBackMinutes * 60000, we = ws + 3600000;
  const inWin = (x) => { const p = new Date(x.plannedWhen).getTime(); return p >= ws && p < we; };
  const N = (l) => l.filter(inWin).map(normalize);
  return { b: { MS: { dep: N(MSdep), arr: N(MSarr) }, GR: { dep: N(GRdep), arr: N(GRarr) } }, n, ws, we };
}

test('symulacja dnia', () => {
  let records = new Map();
  for (const now of ['06:55', '07:05', '07:15', '07:25', '07:35', '07:45', '07:55', '07:58', '08:05', '08:15', '08:25']) {
    const { b, n, ws, we } = boards(now);
    processRun(records, config, b, n, ws, we);
    // zapis/odczyt CSV w każdym kroku, jak w prawdziwym workflow
    records = new Map(parseCSV(toCSV([...records.values()])).map((r) => [r.klucz, r]));
  }
  const get = (route, hhmm) => [...records.values()].find((r) => r.kierunek === route && r.odj_plan === iso(at(hhmm)));

  const t1 = get('MS-GR', '07:02');
  assert.equal(t1.odj_opozn_min, '0'); assert.equal(t1.prz_plan, iso(at('07:08')));

  const t2 = get('MS-GR', '07:22');
  assert.equal(t2.odj_opozn_min, '7', 'zachowane opóźnienie sprzed odjazdu');
  assert.equal(t2.prz_opozn_min, '7');
  assert.ok(Number(t2.zmiany_po_fakcie) > 0, 'wykryta zmiana po fakcie');

  const t3 = get('MS-GR', '07:42');
  assert.equal(t3.odj_odwolany, '1', 'odwołanie zachowane');
  assert.ok(Number(t3.zmiany_po_fakcie) > 0);

  const t4 = get('MS-GR', '08:02');
  assert.equal(t4.znikal_z_tablicy, '1');

  const msgr = [...records.values()].filter((r) => r.kierunek === 'MS-GR');
  assert.equal(msgr.length, 4, 'pociąg do Erding nie trafił do MS→Grub: ' + msgr.map((r) => r.cel + r.odj_plan));
  const grms = [...records.values()].filter((r) => r.kierunek === 'GR-MS');
  assert.equal(grms.length, 1);
  assert.equal(grms[0].odj_opozn_min, '4'); assert.equal(grms[0].prz_plan, iso(at('07:21')));

  // raport
  const dir = mkdtempSync(`${tmpdir()}/sbahn-`) + '/';
  mkdirSync(`${dir}data`); copyFileSync(`${root}config.json`, `${dir}config.json`);
  writeFileSync(`${dir}data/2026-12.csv`, toCSV([...records.values()]));
  execFileSync('node', [`${root}src/report.js`], { env: { ...process.env, SBAHN_ROOT: dir, NOW_MS: String(at('09:00')) } });
  const md = readFileSync(`${dir}RAPORT.md`, 'utf8');
  console.log(md);
  assert.match(md, /Markt Schwaben → Grub \| 4 \| 1 \(25%\) \| 1 \(25%\)/);
});
