# Rejestrator S2: Markt Schwaben ⇄ Grub

Co 5 minut GitHub Actions pobiera tablice odjazdów MVG dla stacji
Markt Schwaben i Grub, łączy je w kursy w obu kierunkach (po numerze pociągu) i zapisuje,
co było widać **przed odjazdem**: planową godzinę, prognozę/rzeczywisty czas,
opóźnienie i odwołanie.

**Rozkład na żywo + ostatnie 12 h:** https://bsielski.github.io/Sbahn-log/ (`#MS-GR` lub `#GR-MS` na końcu adresu wybiera kierunek)

**Wyniki:** [RAPORT.md](RAPORT.md) (odświeżany przy każdym uruchomieniu)
**Surowe dane:** `data/RRRR-MM.csv` (jeden plik na miesiąc, da się otworzyć w Excelu)

## Jak to chroni przed „poprawianiem przeszłości”

Co 5 minut zapisujemy kursy z odjazdem w oknie ±1 h od bieżącej chwili (`collectWindowMinutes` w `config.json`).
Każda nowa obserwacja kursu przechodzi przez te zasady:

1. **Późniejsza godzina odjazdu niż poprzednio** — zawsze przyjmowana.
2. **Odwołanie** — zawsze przyjmowane, „zakrywa” godzinę. Przywrócenie
   odwołanego kursu uznajemy tylko, gdy DB ogłosiło je przed planowym
   odjazdem (z danymi na żywo). Później = zmiana po fakcie.
3. **Wcześniejsza godzina niż poprzednio** — przyjmowana tylko wtedy, gdy
   jest fizycznie możliwa: nie wypada przed chwilą, w której sami
   widzieliśmy, że pociąg jeszcze czeka (kolumny `*_oczek`; dla stacji
   docelowej liczymy też rozkładowy czas jazdy). Tak bywa, gdy pociąg
   nadrobi opóźnienie przed odjazdem. Jeśli godzina cofa się przed tę
   chwilę (np. nagle „planowo” po wcześniejszym +7), to fałszowanie historii:
   obserwacja jest odrzucana, a kurs dostaje znacznik `zmiany_po_fakcie`.
4. Obserwacja bez danych na żywo nie zastępuje danych na żywo.
5. Kurs, który zniknął z tablicy przed odjazdem bez oznaczenia jako
   odwołany, dostaje znacznik `znikal_z_tablicy`.

## Kolumny w CSV

| Kolumna | Znaczenie |
|---|---|
| `kierunek` | `MS-GR` = Markt Schwaben → Grub, `GR-MS` = Grub → Markt Schwaben |
| `odj_plan` / `odj_rzecz` | planowy / rzeczywisty (prognozowany) odjazd ze stacji początkowej |
| `odj_opozn_min` | opóźnienie odjazdu w minutach (puste = brak danych na żywo) |
| `odj_odwolany` | 1 = kurs odwołany na stacji początkowej |
| `prz_*` | to samo na stacji docelowej (MVG podaje tylko odjazdy, więc to odjazd tego samego pociągu ze stacji docelowej ≈ przyjazd; `prz_odwolany=1` = pociąg nie dojechał). Pusty czas = pociąg tam kończy bieg |
| `odwolany_kiedykolwiek` | 1 = choć raz widniał jako odwołany |
| `max_opozn_min` | największe zaobserwowane opóźnienie |
| `odj_oczek` / `prz_oczek` | ostatnia chwila, w której tablica pokazywała pociąg jako jeszcze nieodjechany |
| `zmiany_po_fakcie` | ile razy dane po odjeździe różniły się od zapisanych |
| `znikal_z_tablicy` | ile razy kurs zniknął z tablicy przed odjazdem |
| `uwagi` | komunikaty DB (np. „Fahrt fällt aus”, przyczyny) |
| `*_obs`, `pierwsza_obs`, `ostatnia_obs`, `liczba_obs` | kiedy i ile razy kurs był obserwowany (UTC) |

## Ustawienia

- **Częstotliwość i godziny:** `.github/workflows/collect.yml`, linia `cron`
  (czas UTC). Domyślnie co 5 minut, ok. 4:00–24:00.
- **Stacje i kierunki:** `config.json`.
- **Strona:** źródło w `web/index.html`, opublikowana z gałęzi `gh-pages` (po zmianie skopiuj plik tam).
- **Ręczne uruchomienie:** zakładka *Actions* → *Zbieranie danych S-Bahn* → *Run workflow*.

## Uwagi

- Dane pochodzą z publicznego API tablic odjazdów MVG (to samo, co na mvg.de
  i w aplikacji MVG Fahrinfo), które dla S-Bahn bierze dane na żywo od DB.
  API DB blokuje zapytania z serwerów GitHuba, MVG — nie. Błędy pobierania
  trafiają do `data/bledy.log`.
- Gdy na stacji początkowej brak danych na żywo (zdarza się, gdy pociąg tam
  startuje), raport bierze opóźnienie ze stacji docelowej.
- GitHub uruchamia zaplanowane zadania z opóźnieniem (czasem 5–20 min), więc
  ostatnia obserwacja przed odjazdem bywa sprzed kilkunastu minut. Odwołanie
  ogłoszone w ostatniej chwili może więc umknąć.
- W repozytorium publicznym minuty GitHub Actions są darmowe bez limitu. W
  prywatnym limit to 2000 min/miesiąc — wtedy zmień `cron` np. na
  `*/20 3-19 * * 1-5` (co 20 min, tylko dni robocze).
- Testy logiki (bez sieci): `npm test`.
