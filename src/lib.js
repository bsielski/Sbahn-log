// Czysta logika (bez sieci): normalizacja tablic odjazdów, łączenie w kursy,
// scalanie obserwacji z zapisanymi danymi, CSV.

export const TZ = 'Europe/Berlin';
const MIN = 60 * 1000;

const fmtDate = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtTime = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });

export const localDate = (iso) => fmtDate.format(new Date(iso));
export const localTime = (iso) => (iso ? fmtTime.format(new Date(iso)) : '');
const t = (iso) => (iso ? new Date(iso).getTime() : NaN);

// Pozycja z tablicy odjazdów MVG -> prosta obserwacja.
// stationName: nazwa stacji, z której pochodzi tablica (do rozpoznania
// "Fährt nur bis <ta stacja>", czyli pociągu kończącego bieg właśnie tutaj).
export function normalize(x, stationName = '') {
  if (!x || !x.plannedDepartureTime) return null;
  const planned = new Date(x.plannedDepartureTime).toISOString();
  const cancelled = x.cancelled === true;
  const realtime = x.realtime === true;
  const msgs = [...(x.messages || []), ...(x.infos || []).map((i) => i.message)]
    .map((m) => String(m || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const endsHere = !!stationName && (x.infos || []).some(
    (i) => i.type === 'EARLY_TERMINATION' && String(i.message || '').includes(stationName),
  );
  return {
    tripId: x.tripCode != null ? String(x.tripCode) : '',
    line: x.label || '',
    product: x.transportType || '',
    direction: x.destination || '',
    planned,
    actual: cancelled ? null : realtime && x.realtimeDepartureTime ? new Date(x.realtimeDepartureTime).toISOString() : planned,
    delayMin: cancelled || !realtime ? null : Number(x.delayInMinutes ?? 0),
    cancelled,
    realtime: cancelled || realtime,
    endsHere,
    remarks: [...new Set(msgs)].join(' | ').slice(0, 300),
  };
}

// Łączy odjazdy ze stacji A z przyjazdami na stację B w kursy A→B.
export function pairTrips(deps, arrs, unmatchedRule) {
  const used = new Set();
  const trips = [];
  const gap = (d, a) => (t(a.planned) - t(d.planned)) / MIN;
  for (const d of deps) {
    // 1) ten sam tripId, przyjazd później niż odjazd
    let match = arrs.find((a, i) => !used.has(i) && a.tripId && a.tripId === d.tripId && gap(d, a) > 0 && gap(d, a) <= 30);
    const plausible = !unmatchedRule || matchesRule(d, unmatchedRule);
    // 2) heurystyka (tylko gdy kierunek pociągu pasuje): ta sama linia,
    //    przyjazd 2–20 min po odjeździe (najbliższy)
    if (!match && plausible) {
      let best = null;
      arrs.forEach((a, i) => {
        if (used.has(i) || a.line !== d.line || (a.direction !== d.direction && !a.endsHere)) return;
        const g = gap(d, a);
        if (g >= 2 && g <= 20 && (!best || g < best.g)) best = { a, g };
      });
      match = best?.a;
    }
    if (match) {
      used.add(arrs.indexOf(match));
      // Pociąg kończy bieg na stacji docelowej: jego "odjazd" stamtąd jest
      // odwołany, ale przyjazd się odbył — czas przyjazdu nieznany.
      const arr = match.endsHere
        ? { ...match, cancelled: false, realtime: false, delayMin: null, actual: null }
        : match;
      trips.push({ dep: d, arr });
    } else if (unmatchedRule && plausible) {
      trips.push({ dep: d, arr: null });
    }
  }
  return trips;
}

function matchesRule(d, rule) {
  if (rule.line && !new RegExp(rule.line).test(d.line)) return false;
  if (rule.direction && !new RegExp(rule.direction, 'i').test(d.direction)) return false;
  if (rule.directionNot && new RegExp(rule.directionNot, 'i').test(d.direction)) return false;
  return true;
}

export const COLUMNS = [
  'klucz', 'data', 'kierunek', 'linia', 'cel',
  'odj_plan', 'odj_rzecz', 'odj_opozn_min', 'odj_odwolany', 'odj_na_zywo', 'odj_obs',
  'prz_plan', 'prz_rzecz', 'prz_opozn_min', 'prz_odwolany', 'prz_na_zywo', 'prz_obs',
  'odwolany_kiedykolwiek', 'max_opozn_min', 'zmiany_po_fakcie', 'znikal_z_tablicy',
  'pierwsza_obs', 'ostatnia_obs', 'liczba_obs', 'uwagi', 'trip_id',
];

export const tripKey = (routeKey, dep) => `${localDate(dep.planned)}|${routeKey}|${localTime(dep.planned)}|${dep.line}`;

// Scala jedną stronę kursu (odjazd/przyjazd). Zasada: obserwacje zrobione
// dłużej niż freezeMin po (rzeczywistym) czasie zdarzenia NIE nadpisują tego,
// co zapisaliśmy wcześniej — bo to właśnie "po fakcie" aplikacje wygładzają dane.
function mergeSide(rec, p, obs, nowMs, freezeMin) {
  if (!obs) return;
  rec[`${p}_plan`] = obs.planned;
  const haveData = rec[`${p}_obs`] !== '' && rec[`${p}_obs`] != null;
  const prevMs = t(rec[`${p}_rzecz`] || rec[`${p}_plan`]);
  const obsMs = t(obs.actual || obs.planned);
  const eventMs = haveData ? Math.max(obsMs, prevMs) : obsMs;
  let late = nowMs > eventMs + freezeMin * MIN;
  if (haveData && !late) {
    // Zmiana wstecz: nowa obserwacja twierdzi, że pociąg odjechał wcześniej,
    // niż wynikało z poprzedniej, i ta "wcześniejsza" chwila już minęła.
    if (rec[`${p}_rzecz`] && obs.realtime && obs.actual && obsMs < prevMs - 2 * MIN && nowMs > obsMs + MIN) late = true;
    // Odwołany kurs "przywrócony" po planowej godzinie odjazdu.
    if (rec[`${p}_odwolany`] === '1' && !obs.cancelled && nowMs > t(obs.planned)) late = true;
  }

  if (late && haveData) {
    const prevCancelled = rec[`${p}_odwolany`] === '1';
    const prevDelay = rec[`${p}_opozn_min`] === '' ? null : Number(rec[`${p}_opozn_min`]);
    const differs =
      prevCancelled !== obs.cancelled ||
      (prevDelay != null && obs.delayMin != null && Math.abs(prevDelay - obs.delayMin) >= 3) ||
      (prevDelay != null && prevDelay >= 3 && obs.delayMin == null && !obs.cancelled);
    if (differs) rec._changedLate = true;
    return;
  }
  // nie zastępuj danych na żywo obserwacją bez danych na żywo
  if (!obs.realtime && rec[`${p}_na_zywo`] === '1') return;
  rec[`${p}_rzecz`] = obs.realtime && !obs.cancelled ? obs.actual : '';
  rec[`${p}_opozn_min`] = obs.delayMin == null ? '' : String(obs.delayMin);
  rec[`${p}_odwolany`] = obs.cancelled ? '1' : '0';
  rec[`${p}_na_zywo`] = obs.realtime ? '1' : '0';
  rec[`${p}_obs`] = new Date(nowMs).toISOString();
  if (obs.cancelled) rec.odwolany_kiedykolwiek = '1';
  if (obs.delayMin != null) rec.max_opozn_min = String(Math.max(Number(rec.max_opozn_min || 0), obs.delayMin));
}

export function emptyRecord() {
  return Object.fromEntries(COLUMNS.map((c) => [c, '']));
}

// records: Map klucz -> rekord (obiekt z kolumnami COLUMNS)
export function mergeTrips(records, routeKey, trips, nowMs, freezeMin) {
  const seen = new Set();
  for (const { dep, arr } of trips) {
    const key = tripKey(routeKey, dep);
    seen.add(key);
    let rec = records.get(key);
    if (!rec) {
      rec = emptyRecord();
      Object.assign(rec, {
        klucz: key, data: localDate(dep.planned), kierunek: routeKey, linia: dep.line,
        pierwsza_obs: new Date(nowMs).toISOString(), odwolany_kiedykolwiek: '0',
        max_opozn_min: '0', zmiany_po_fakcie: '0', znikal_z_tablicy: '0', liczba_obs: '0',
      });
      records.set(key, rec);
    }
    rec.cel = dep.direction || rec.cel;
    rec.trip_id = dep.tripId || rec.trip_id;
    mergeSide(rec, 'odj', dep, nowMs, freezeMin);
    mergeSide(rec, 'prz', arr, nowMs, freezeMin);
    if (rec._changedLate) {
      rec.zmiany_po_fakcie = String(Number(rec.zmiany_po_fakcie || 0) + 1);
      delete rec._changedLate;
    }
    const notes = [dep.remarks, arr?.remarks].filter(Boolean).join(' | ');
    if (notes) rec.uwagi = [...new Set([...(rec.uwagi ? rec.uwagi.split(' | ') : []), ...notes.split(' | ')])].join(' | ').slice(0, 500);
    rec.ostatnia_obs = new Date(nowMs).toISOString();
    rec.liczba_obs = String(Number(rec.liczba_obs || 0) + 1);
  }
  return seen;
}

// Kurs, który wcześniej był na tablicy, a teraz zniknął, choć powinien być
// w zapytanym oknie czasu i jeszcze nie odjechał -> "znikał z tablicy".
export function markMissing(records, routeKey, seen, windowStartMs, windowEndMs, nowMs) {
  for (const rec of records.values()) {
    if (rec.kierunek !== routeKey || seen.has(rec.klucz)) continue;
    const planned = t(rec.odj_plan);
    if (planned < windowStartMs + 5 * MIN || planned > windowEndMs - 5 * MIN) continue;
    const eventMs = t(rec.odj_rzecz || rec.odj_plan);
    if (nowMs > eventMs) continue; // już po odjeździe — brak na tablicy to nic dziwnego
    rec.znikal_z_tablicy = String(Number(rec.znikal_z_tablicy || 0) + 1);
  }
}

// Jedno uruchomienie: boards = { MS: {dep:[obs], arr:[obs]}, GR: {...} }
export function processRun(records, config, boards, nowMs, windowStartMs, windowEndMs) {
  let count = 0;
  for (const route of config.routes) {
    const trips = pairTrips(boards[route.from].dep, boards[route.to].arr, route.unmatched);
    count += trips.length;
    const seen = mergeTrips(records, route.key, trips, nowMs, config.freezeAfterMinutes);
    // Pociąg już zniknął z tablicy stacji początkowej (odjechał), ale jest
    // jeszcze na tablicy docelowej — uzupełnij/sprawdź samą stronę przyjazdu.
    const paired = new Set(trips.map((x) => x.arr?.tripId).filter(Boolean));
    for (const a of boards[route.to].arr) {
      if (!a.tripId || paired.has(a.tripId)) continue;
      const rec = [...records.values()].find((r) => r.kierunek === route.key && r.trip_id === a.tripId && r.prz_plan === a.planned);
      if (!rec) continue;
      const arr = a.endsHere ? { ...a, cancelled: false, realtime: false, delayMin: null, actual: null } : a;
      mergeSide(rec, 'prz', arr, nowMs, config.freezeAfterMinutes);
      if (rec._changedLate) {
        rec.zmiany_po_fakcie = String(Number(rec.zmiany_po_fakcie || 0) + 1);
        delete rec._changedLate;
      }
      rec.ostatnia_obs = new Date(nowMs).toISOString();
    }
    markMissing(records, route.key, seen, windowStartMs, windowEndMs, nowMs);
  }
  return count;
}

// --- CSV ---
const esc = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCSV(rows) {
  return [COLUMNS.join(','), ...rows.map((r) => COLUMNS.map((c) => esc(r[c])).join(','))].join('\n') + '\n';
}
export function parseCSV(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') q = false;
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header, ...data] = rows;
  if (!header) return [];
  return data.filter((r) => r.length > 1).map((r) => {
    const o = emptyRecord();
    header.forEach((h, i) => { o[h] = r[i] ?? ''; });
    return o;
  });
}
