// Tworzy RAPORT.md z zapisanych danych (ostatnie 7 / 30 dni, dzień po dniu, lista problemów).
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { parseCSV, localDate, localTime } from './lib.js';

const root = process.env.SBAHN_ROOT || new URL('..', import.meta.url).pathname;
const config = JSON.parse(await readFile(`${root}config.json`, 'utf8'));
const nowMs = Number(process.env.NOW_MS) || Date.now();
const DAY = 86400000;

const files = existsSync(`${root}data`) ? (await readdir(`${root}data`)).filter((f) => /^\d{4}-\d{2}\.csv$/.test(f)).sort().slice(-3) : [];
let rows = [];
for (const f of files) rows.push(...parseCSV(await readFile(`${root}data/${f}`, 'utf8')));
// tylko kursy, które już powinny były odjechać
rows = rows.filter((r) => r.odj_plan && new Date(r.odj_plan).getTime() < nowMs - 5 * 60000);

export function status(r) {
  if (r.odj_odwolany === '1') return 'odwołany';
  if (r.prz_odwolany === '1') return 'częściowo odwołany';
  if (delayOf(r) == null) return 'brak danych';
  return 'jechał';
}
// opóźnienie odjazdu; gdy brak danych na żywo na stacji początkowej
// (częste, gdy pociąg tam startuje) — opóźnienie na stacji docelowej
function delayOf(r) {
  if (r.odj_opozn_min !== '') return Number(r.odj_opozn_min);
  if (r.prz_opozn_min !== '') return Number(r.prz_opozn_min);
  return null;
}

function stats(list) {
  const s = { n: list.length, cancelled: 0, d5: 0, d10: 0, nodata: 0, sum: 0, known: 0, late: 0 };
  for (const r of list) {
    const st = status(r);
    if (st.includes('odwołany')) s.cancelled++;
    else if (st === 'brak danych') s.nodata++;
    else {
      const d = delayOf(r) ?? 0;
      s.known++; s.sum += Math.max(d, 0);
      if (d >= 5) s.d5++;
      if (d >= 10) s.d10++;
    }
    if (Number(r.zmiany_po_fakcie) > 0) s.late++;
  }
  return s;
}
const pct = (a, n) => (n ? `${a} (${Math.round((100 * a) / n)}%)` : '0');
const label = Object.fromEntries(config.routes.map((r) => [r.key, r.label]));

const since = (days) => rows.filter((r) => new Date(r.odj_plan).getTime() >= nowMs - days * DAY);

let md = `# Punktualność S2: Markt Schwaben ⇄ Grub\n\n`;
md += `Aktualizacja: ${localDate(nowMs)} ${localTime(new Date(nowMs).toISOString())} (czas lokalny). `;
md += `Liczone są kursy, które już powinny były odjechać. „Opóźnienie” = opóźnienie odjazdu ze stacji początkowej (gdy MVG go nie podaje — opóźnienie na stacji docelowej).\n\n`;

for (const [days, title] of [[7, 'Ostatnie 7 dni'], [30, 'Ostatnie 30 dni']]) {
  md += `## ${title}\n\n| Kierunek | Kursy | Odwołane | Opóźn. ≥5 min | Opóźn. ≥10 min | Śr. opóźn. | Brak danych | Zmiany po fakcie |\n|---|---|---|---|---|---|---|---|\n`;
  for (const route of config.routes) {
    const s = stats(since(days).filter((r) => r.kierunek === route.key));
    md += `| ${route.label} | ${s.n} | ${pct(s.cancelled, s.n)} | ${pct(s.d5, s.n)} | ${pct(s.d10, s.n)} | ${s.known ? (s.sum / s.known).toFixed(1) : '–'} min | ${s.nodata} | ${s.late} |\n`;
  }
  md += '\n';
}

md += `## Dzień po dniu (14 dni)\n\n| Data | Kierunek | Kursy | Odwołane | ≥5 min | ≥10 min |\n|---|---|---|---|---|---|\n`;
const days = [...new Set(since(14).map((r) => r.data))].sort().reverse();
for (const d of days) {
  for (const route of config.routes) {
    const s = stats(rows.filter((r) => r.data === d && r.kierunek === route.key));
    if (s.n) md += `| ${d} | ${route.label} | ${s.n} | ${s.cancelled} | ${s.d5} | ${s.d10} |\n`;
  }
}

md += `\n## Problemy z ostatnich 7 dni (odwołania i opóźnienia ≥5 min)\n\n| Data | Kierunek | Linia | Plan | Rzeczywiście | Opóźn. | Status | Uwagi |\n|---|---|---|---|---|---|---|---|\n`;
const problems = since(7)
  .filter((r) => status(r).includes('odwołany') || (delayOf(r) ?? 0) >= 5)
  .sort((a, b) => (a.odj_plan < b.odj_plan ? 1 : -1));
for (const r of problems) {
  const st = status(r) + (Number(r.zmiany_po_fakcie) > 0 ? ' ⚠︎ zmieniony po fakcie' : '') + (Number(r.znikal_z_tablicy) > 0 ? ' ⚠︎ znikał z tablicy' : '');
  const notes = (r.uwagi || '').replace(/\|/g, '/').slice(0, 120);
  md += `| ${r.data} | ${label[r.kierunek] || r.kierunek} | ${r.linia} | ${localTime(r.odj_plan)} | ${status(r).includes('odwołany') ? '—' : (r.odj_rzecz ? localTime(r.odj_rzecz) : '–')} | ${delayOf(r) ?? '–'} min | ${st} | ${notes} |\n`;
}
if (!problems.length) md += `| – | – | – | – | – | – | brak | |\n`;

md += `\n„Zmiany po fakcie” = kursy, dla których dane DB pokazane już po odjeździe różniły się od tego, co było widać tuż przed odjazdem (zapisujemy wersję sprzed odjazdu). Pełne dane: katalog \`data/\`.\n`;

await writeFile(`${root}RAPORT.md`, md);
console.log(`RAPORT.md: ${rows.length} kursów`);

// --- tablica.json: kursy z ostatnich 12 h i następnych 3 h (dla strony z rozkładem) ---
{
  const H = 3600000;
  const all = [];
  for (const f of files) all.push(...parseCSV(await readFile(`${root}data/${f}`, 'utf8')));
  const pick = all
    .filter((r) => { const p = new Date(r.odj_plan).getTime(); return p >= nowMs - 12.5 * H && p <= nowMs + 3.5 * H; })
    .map((r) => ({
      k: r.klucz, route: r.kierunek, line: r.linia, dest: r.cel, trip: r.trip_id,
      depPlan: r.odj_plan, depAct: r.odj_rzecz || null,
      depDelay: r.odj_opozn_min === '' ? null : Number(r.odj_opozn_min),
      depCanc: r.odj_odwolany === '1', depRt: r.odj_na_zywo === '1',
      arrPlan: r.prz_plan || null, arrAct: r.prz_rzecz || null,
      arrDelay: r.prz_opozn_min === '' ? null : Number(r.prz_opozn_min),
      arrCanc: r.prz_odwolany === '1',
      cancEver: r.odwolany_kiedykolwiek === '1',
      lateChanges: Number(r.zmiany_po_fakcie || 0), missing: Number(r.znikal_z_tablicy || 0),
      notes: r.uwagi || '', lastObs: r.ostatnia_obs,
    }))
    .sort((a, b) => (a.depPlan < b.depPlan ? -1 : 1));
  await writeFile(`${root}tablica.json`, JSON.stringify({ generatedAt: new Date(nowMs).toISOString(), trips: pick }));
  console.log(`tablica.json: ${pick.length} kursów`);
}
