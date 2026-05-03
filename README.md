# Page Watcher Chrome extension

Manifest V3 Chrome extension, amely megadott szovegeket keres az aktualis oldalakon, automatikusan kinyeri a kapcsolodo kornyezetet, es Chrome ertesitest kuld.

## Fobb funkciok

- Sidebaros kezelo felulet.
- Tobb keresett szoveg kezelese tablazatszeru listaban.
- Soronkenti aktiv/inaktiv kapcsolo.
- Soronkenti ellenorzesi idokoz: 5 mp, 10 mp, 20 mp, 30 mp, 1 perc, 2 perc, 3 perc, 5 perc, 10 perc, vagy csak oldalbetolteskor.
- Soronkenti ertesites kapcsolo.
- Dinamikus DOM-valtozasok figyelese MutationObserverrel.
- Automatikus oldalfrissites: kikapcsolva, 30 mp, 1 perc, 5 perc, 10 perc, 30 perc.
- Ismetelt ertesitesek deduplikalasa.
- Content script minden frame-ben: all_frames, match_about_blank, match_origin_as_fallback.
- Automatikus kornyezet felismeres:
  - HTML table sorok
  - ARIA/grid sorok
  - listaelemek
  - card/div jellegu blokkok
  - form control ertekek
  - nyitott shadow DOM
- Talalati naplo az utolso 100 talalattal.

## Telepites fejlesztoi modban

1. Csomagold ki a ZIP-et egy mappaba.
2. Nyisd meg: `chrome://extensions/`.
3. Kapcsold be jobb fent a Developer mode / Fejlesztoi mod kapcsolot.
4. Kattints: Load unpacked / Kicsomagolt betoltese.
5. Valaszd ki a kicsomagolt extension mappat.
6. Kattints az extension ikonra; a side panel megnyilik.

## Hasznalat

1. Add meg a keresett szoveget.
2. Valaszd ki, milyen gyakran ellenorizze az oldalt.
3. Hagyd bekapcsolva az ertesitest, ha rendszerertesitest szeretnel.
4. A "Kereses most" gombbal kezzel is indithato vizsgalat.
5. A "Hol keresse" mezoben az uj szabaly alapbol az aktualis oldalhoz kotodik. A kereses ilyenkor a protokoll + domain + path alapjan fut, a ?query parametereket es #hash reszt figyelmen kivul hagyja.
6. Az automatikus oldalfrissitest az "Oldalfigyeles" reszben lehet bekapcsolni.

## Fontos korlatok

- `chrome://` es mas bongeszo-belso oldalakon a Chrome nem engedi a content script futtatasat.
- Cross-origin iframe-ek csak akkor vizsgalhatok, ha a content script kulon be tud injektalodni az adott frame-be.
- Closed shadow DOM nem olvashato.
- Virtualizalt tablazatoknal csak az aktualisan DOM-ban levo sorok kereshetok.
- File URL-ekhez Chrome-ban kulon engedelyezni kell az extension "Allow access to file URLs" opciojat.

## Fejlesztoi megjegyzes

Az extension nem kuld adatot kulso szerverre. A keresesi szabalyok `chrome.storage.sync` alatt, a talalati naplo `chrome.storage.local` alatt tarolodik.


## 0.2.1 valtozasok

- Az "Aktualis webhely" mukodes "Aktualis oldal" mukodesre valtozott uj szabalyoknal.
- Az oldalhoz kotott szabaly most `origin + pathname` alapjan egyezik, vagyis a `?query` parametereket es a `#hash` reszt nem veszi figyelembe.
- Pelda: `https://example.com/orders?id=123#top` es `https://example.com/orders?id=456` ugyanannak a figyelt oldalnak szamit.
- A regi, 0.2.0-ban letrehozott webhely-szintu szabalyok kompatibilitasbol tovabbra is mukodnek domain alapon, de az uj szabalyok mar oldalhoz kotottek.

## 0.2.0 valtozasok

- Ellenorzesi idokozhoz bekerult: 2 perc, 3 perc, 10 perc.
- Ismetelt ertesites tiltasahoz bekerult: 2 perc, 3 perc.
- Uj keresesnel beallithato, hogy csak az aktualis oldalon vagy minden oldalon fusson.
- Az uj szabaly alapbol az aktualis oldalhoz kotodik, ha az oldal tamogatott.
- Bekerult az Ertesites hangja beallitas: rendszer alapertelmezett, nema, rovid csipogas, dupla csipogas, figyelmezteto hang, hosszu csipogas.
- Egyedi hangokhoz az extension offscreen dokumentumot hasznal, mert Manifest V3 service workerbol kozvetlenul nem erheto el a Web Audio API.
- Az automatikus oldalfrissites csak olyan top-level oldalon indul el, amelyhez van legalabb egy aktiv, arra az oldalra ervenyes kereses.
