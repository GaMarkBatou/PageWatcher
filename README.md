# Page Watcher Chrome extension

Manifest V3 Chrome extension, amely megadott szovegeket keres az aktualis oldalakon, automatikusan kinyeri a kapcsolodo kornyezetet, es Chrome ertesitest kuld. A v0.3.0-tol extra ServiceNow/SNOW kompatibilitasi reteget is tartalmaz a modern CSM/FSM Configurable Workspace oldalakhoz.

## Fobb funkciok

- Sidebaros kezelo felulet.
- Tobb keresett szoveg kezelese tablazatszeru listaban.
- Soronkenti aktiv/inaktiv kapcsolo.
- Soronkenti ellenorzesi idokoz: 5 mp, 10 mp, 20 mp, 30 mp, 1 perc, 2 perc, 3 perc, 5 perc, 10 perc, vagy csak oldalbetolteskor.
- Globalis checkbox: ha be van pipalva, minden tamogatott oldalon fut; ha nincs, csak az aktualis oldalon.
- Soronkenti ertesites kapcsolo.
- Feltoltheto rovid ertesitesi hang, plusz beepitett csipogasok es nema mod.
- Dinamikus DOM-valtozasok figyelese MutationObserverrel.
- Automatikus oldalfrissites: kikapcsolva, 30 mp, 1 perc, 2 perc, 3 perc, 5 perc, 10 perc, 30 perc.
- Ismetelt ertesitesek deduplikalasa.
- Content script minden frame-ben: all_frames, match_about_blank, match_origin_as_fallback.
- Automatikus kornyezet felismeres:
  - HTML table sorok
  - ARIA/grid sorok
  - listaelemek
  - card/div jellegu blokkok
  - form control ertekek
  - nyitott shadow DOM
- ServiceNow/SNOW kompatibilitasi reteg:
  - modern CSM/FSM Configurable Workspace utak: `/now/cwf/agent/...`
  - iframe-es es webkomponens/shadow DOM-os feluletek
  - `now-input`, `now-textarea`, `now-select`, `now-record-picker`, `sn-record-picker`
  - `role="textbox"`, `contenteditable`, Quill/CKEditor jellegu rich text mezok
  - deep shadow DOM kereses nyitott shadow rootokban
  - CSS selector + XPath + label/data attribútum fallback belso mezo-kereso helper
  - nativ value setteres, hibaturo beillesztesi helper input/change/beforeinput/keyup esemenyekkel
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
3. Hagyd uresen a Globalis pipat, ha csak az aktualis oldalon fusson. Ilyenkor a protokoll + domain + path alapjan egyezik, a `?query` parametereket es `#hash` reszt figyelmen kivul hagyja.
4. Pipald be a Globalis mezot, ha minden tamogatott oldalon fusson.
5. Hagyd bekapcsolva az ertesitest, ha Chrome ertesitest szeretnel.
6. A Beallitasok reszben feltolthetsz egy rovid hangot. A feltoltott hang `chrome.storage.local` alatt tarolodik.
7. A Kereses most gombbal kezzel is indithato vizsgalat.
8. Az automatikus oldalfrissitest az Oldalfigyeles reszben lehet bekapcsolni.

## Fontos korlatok

- `chrome://` es mas bongeszo-belso oldalakon a Chrome nem engedi a content script futtatasat.
- Cross-origin iframe-ek csak akkor vizsgalhatok, ha a content script kulon be tud injektalodni az adott frame-be.
- Closed shadow DOM nem olvashato.
- Virtualizalt tablazatoknal csak az aktualisan DOM-ban levo sorok kereshetok.
- File URL-ekhez Chrome-ban kulon engedelyezni kell az extension Allow access to file URLs opciojat.
- A feltoltott hang fajlmeret-limitje 1 MB.

## Fejlesztoi megjegyzes

Az extension nem kuld adatot kulso szerverre. A keresesi szabalyok `chrome.storage.sync` alatt, a talalati naplo es a feltoltott hang `chrome.storage.local` alatt tarolodik.

## v0.3.0

- ServiceNow/SNOW kompatibilitasi reteg kerult be a modern CSM/FSM Configurable Workspace feluletekhez is.
- A kereses mar jobban kezeli a webkomponens/shadow DOM alapu SNOW mezoket es kontenereket.
- Tamogatott mezotipusok: `now-input`, `now-textarea`, `now-select`, `now-record-picker`, `sn-record-picker`, `role="textbox"`, `contenteditable`, Quill/CKEditor jellegu rich text mezok.
- A MutationObserver mar a nyitott shadow rootokat is figyeli, nem csak a fo dokumentum DOM-jat.
- A kontextuskinyeres shadow DOM hataron at is probal tablat, grid sort, listat, cardot vagy SNOW mezot talalni.
- Bekerult egy belso, hibaturo mezo-beallitasi helper CSS selector, XPath, label es data attribútum fallbackkel. Hianyzo vagy nem elerheto mezo eseten nem dob hibat, hanem ures eredmennyel ter vissza.
- A SNOW reteg kiegeszito jellegu: a normal weboldalakon mukodo input/textarea/select/contenteditable kereses es kornyezetkinyeres valtozatlanul megmarad.

## v0.2.2

- A rendszer alapertelmezett hang opcio helyett feltoltheto rovid audio fajl kerult be.
- A keresesi tablazatbol kikerult az Utolso talalat oszlop.
- A Torles gomb helyett egy rovid X gomb van.
- A Hol keresse oszlop helyett Globalis checkbox van.
- Ha a Globalis nincs bepipalva, a szabaly csak az aktualis oldalon fut, query parameter es hash nelkul.

## v0.2.1

- Az Aktualis webhely mukodes Aktualis oldal mukodesre valtozott uj szabalyoknal.
- Az oldalhoz kotott szabaly most `origin + pathname` alapjan egyezik, vagyis a `?query` parametereket es a `#hash` reszt nem veszi figyelembe.
- Pelda: `https://example.com/orders?id=123#top` es `https://example.com/orders?id=456` ugyanannak a figyelt oldalnak szamit.
- A regi, 0.2.0-ban letrehozott webhely-szintu szabalyok kompatibilitasbol tovabbra is mukodnek domain alapon, de az uj szabalyok mar oldalhoz kotottek.

## v0.2.0

- Ellenorzesi idokozhoz bekerult: 2 perc, 3 perc, 10 perc.
- Ismetelt ertesites tiltasahoz bekerult: 2 perc, 3 perc.
- Uj keresesnel beallithato, hogy csak az aktualis oldalon vagy minden oldalon fusson.
- Az uj szabaly alapbol az aktualis oldalhoz kotodik, ha az oldal tamogatott.
- Bekerult az Ertesites hangja beallitas.
- Egyedi hangokhoz az extension offscreen dokumentumot hasznal, mert Manifest V3 service workerbol kozvetlenul nem erheto el a Web Audio API.
- Az automatikus oldalfrissites csak olyan top-level oldalon indul el, amelyhez van legalabb egy aktiv, arra az oldalra ervenyes kereses.
