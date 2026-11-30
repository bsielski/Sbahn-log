# Rejestrator S2: Markt Schwaben ⇄ Grub

Co 10 minut GitHub Actions pobiera tablice odjazdów i przyjazdów DB dla stacji
Markt Schwaben i Grub (Oberbay), łączy je w kursy w obu kierunkach i zapisuje,
co było widać **przed odjazdem**: planową godzinę, prognozę/rzeczywisty czas,
opóźnienie i odwołanie.

**Wyniki:** [RAPORT.md](RAPORT.md) (odświeżany przy każdym uruchomieniu)
**Surowe dane:** `data/RRRR-MM.csv` (jeden plik na miesiąc, da się otworzyć w Excelu)

## Jak to chroni przed „poprawianiem przeszłości”

- Dla każdego kursu zapisujemy stan z ostatniej obserwacji przed odjazdem
  (do 10 min po rzeczywistym odjeździe). Późniejsze dane go **nie nadpisują**.
- Jeśli po fakcie DB pokazuje coś innego (np. odwołany kurs nagle „jechał
  planowo”), kurs dostaje znacznik `zmiany_po_fakcie`.
- Jeśli kurs zniknął z tablicy przed odjazdem (bez oznaczenia jako odwołany),
  dostaje znacznik `znikal_z_tablicy`.

## Kolumny w CSV

| Kolumna | Znaczenie |
|---|---|
| `kierunek` | `MS-GR` = Markt Schwaben → Grub, `GR-MS` = Grub → Markt Schwaben |
| `odj_plan` / `odj_rzecz` | planowy / rzeczywisty (prognozowany) odjazd ze stacji początkowej |
| `odj_opozn_min` | opóźnienie odjazdu w minutach (puste = brak danych na żywo) |
| `odj_odwolany` | 1 = kurs odwołany na stacji początkowej |
| `prz_*` | to samo dla przyjazdu na stację docelową (`prz_odwolany=1` przy jeździe odwołanej tylko na części trasy) |
| `odwolany_kiedykolwiek` | 1 = choć raz widniał jako odwołany |
| `max_opozn_min` | największe zaobserwowane opóźnienie |
| `zmiany_po_fakcie` | ile razy dane po odjeździe różniły się od zapisanych |
| `znikal_z_tablicy` | ile razy kurs zniknął z tablicy przed odjazdem |
| `uwagi` | komunikaty DB (np. „Fahrt fällt aus”, przyczyny) |
| `*_obs`, `pierwsza_obs`, `ostatnia_obs`, `liczba_obs` | kiedy i ile razy kurs był obserwowany (UTC) |

## Ustawienia

- **Częstotliwość i godziny:** `.github/workflows/collect.yml`, linia `cron`
  (czas UTC). Domyślnie co 10 minut, ok. 4:00–24:00.
- **Stacje i kierunki:** `config.json`.
- **Ręczne uruchomienie:** zakładka *Actions* → *Zbieranie danych S-Bahn* → *Run workflow*.

## Uwagi

- Dane pochodzą z API aplikacji DB Navigator / bahn.de (biblioteka
  [db-vendo-client](https://github.com/public-transport/db-vendo-client)).
  To nieoficjalny dostęp; przy kilku zapytaniach na 10 minut do użytku
  prywatnego. Jeśli DB zacznie blokować zapytania z GitHuba, skrypt sam
  próbuje innych wariantów API, a błędy zapisuje w `data/bledy.log`.
- GitHub uruchamia zaplanowane zadania z opóźnieniem (czasem 10–20 min) —
  dlatego każde zapytanie obejmuje 40 minut wstecz i 20 do przodu.
- W repozytorium publicznym minuty GitHub Actions są darmowe bez limitu. W
  prywatnym limit to 2000 min/miesiąc — wtedy zmień `cron` np. na
  `*/20 3-19 * * 1-5` (co 20 min, tylko dni robocze).
- Testy logiki (bez sieci): `npm test`.
