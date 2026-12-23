# 🎙️ Sprachbefehle im Wohnzimmer (Google Assistant & ioBroker)

Übersicht aller lokalen Google-Assistant-Sprachbefehle (`iot.0` + Google Home Routinen) für Harmony Hub, Samsung Tizen TV, Marantz CINEMA 60, Google TV Streamer und HEOS-Radio.

> **Hinweis zu den Formulierungen:** Da alle Steuer-Datenpunkte im `iot.0`-Adapter als Schalter (`Outlet / OnOff`) eingebunden sind, funktionieren sie nativ mit **„Hey Google, schalte `<Name>` ein / aus“**. Für natürlichere Befehle wie *„Hey Google, spiel Jazz Hits“* oder *„Hey Google, Marantz leiser“* dienen Google-Home-Automationen (Routinen), die genau diese Schalter auslösen.

---

## 1. Harmony-Aktivitäten (Grundmodi)

Gesteuert über [harmony-sprachsteuerung.js](common/wohnzimmer/Medien/Sprachsteuerung/harmony-sprachsteuerung.js) und [samsung-tizen-sprachsteuerung.js](common/wohnzimmer/Medien/Sprachsteuerung/samsung-tizen-sprachsteuerung.js).

| Harmony-Aktivität | Sprachbefehl (Beispiel) | Datenpunkt (`0_userdata.0.Sprachsteuerung.Harmony.*`) | Was passiert beim **Einschalten**? | Was passiert beim **Ausschalten**? |
|---|---|---|---|---|
| **SAT TV** | *„Schalte SAT TV ein / aus“* | `SAT_TV` | Marantz + SAT-Receiver starten, richtiger HDMI-Eingang wird gewählt. Nach **7 s** schaltet ioBroker automatisch den **Samsung TV** (`KEY_POWER`) ein. | Harmony beendet alle Geräte. Nach **5,5 s** Entprellzeit schaltet ioBroker den **Samsung TV** (`KEY_POWEROFF`) aus. |
| **Bluray** | *„Schalte Bluray ein / aus“* | `Bluray` | Marantz + Pioneer Blu-ray-Player starten. Nach **7 s** schaltet ioBroker den **Samsung TV** (`KEY_POWER`) ein. | Harmony beendet alle Geräte. Nach **5,5 s** schaltet ioBroker den **Samsung TV** (`KEY_POWEROFF`) aus. |
| **Chromecast Video** | *„Schalte Chromecast Video ein / aus“* | `Chromecast_Video` | Marantz startet auf Streamer-HDMI. Sobald die Aktivität läuft (`Level 2`), weckt ioBroker nach **1 s** den Google TV Streamer per `Google-Media_Player.PowerOn` (`250 ms`). Nach **7 s** geht der **Samsung TV** (`KEY_POWER`) an. | Harmony sendet `Sleep` an den Streamer und schaltet den Marantz ab. Nach **5,5 s** schaltet ioBroker den **Samsung TV** (`KEY_POWEROFF`) aus. |
| **Online Musik** | *„Schalte Online Musik ein / aus“* | `Online_Music` | Marantz startet im Netzwerk-/HEOS-Modus. **Samsung TV bleibt aus.** | Harmony schaltet den Marantz ab. |
| **Chromecast Musik** | *„Schalte Chromecast Musik ein / aus“* *(oder automatisch bei Spotify-Start)* | `Chromecast_Musik` | Marantz startet auf dem Streamer-Eingang (reiner Audio-Betrieb). **Samsung TV bleibt aus.** | Harmony schaltet den Marantz ab. |
| **Plattenspieler** | *„Schalte Plattenspieler ein / aus“* | `Plattenspieler` | Marantz startet auf dem Phono-Eingang. **Samsung TV bleibt aus.** | Harmony schaltet den Marantz ab. |

> **Direkter Wechsel zwischen Video-Aktivitäten (z. B. `SAT TV` → `Chromecast Video`):**  
> Durch die **5,5-Sekunden-Ausschalt-Entprellung** erkennt `samsung-tizen-sprachsteuerung.js` den direkten Quellenwechsel und lässt den Samsung TV ohne Flackern eingeschaltet.

---

## 2. Aktivitätsübergreifende Befehle (funktionieren bei **jeder** laufenden Harmony-Aktivität)

Diese Befehle sind unabhängig davon, ob gerade `SAT_TV`, `Bluray`, `Chromecast_Video`, `Online_Music`, `Chromecast_Musik`, `Plattenspieler` oder HEOS-Radio läuft.

### 🔊 Marantz CINEMA 60 (Lautstärke & Stummschaltung)
Gesteuert über [marantz-sprachsteuerung.js](common/wohnzimmer/Medien/Sprachsteuerung/marantz-sprachsteuerung.js).

| Funktion | Sprachbefehl (Beispiel) | Datenpunkt (`0_userdata.0.Sprachsteuerung.Marantz.*`) | Was passiert genau? |
|---|---|---|---|
| **Lauter** | *„Schalte Marantz Lauter ein“* *(oder Routine: „Marantz lauter“)* | `Lauter` | Erhöht `denon.0.main.volume` um **+4** (maximal bis `denon.0.main.maxVolume`, Fallback `70`). Taster wird sofort quittiert und springt nach `1,5 s` automatisch auf `false` zurück. |
| **Leiser** | *„Schalte Marantz Leiser ein“* *(oder Routine: „Marantz leiser“)* | `Leiser` | Senkt `denon.0.main.volume` um **-4** (minimal `0`). Taster wird sofort quittiert und springt nach `1,5 s` automatisch auf `false` zurück. |
| **Stumm AN** | *„Schalte Marantz Stumm ein“* | `Stumm` | Setzt `denon.0.main.mute = true` (Ton sofort stumm, aktuelle Lautstärke bleibt im Marantz gespeichert). |
| **Stumm AUS** | *„Schalte Marantz Stumm aus“* | `Stumm` | Setzt `denon.0.main.mute = false` (Ton ist sofort wieder mit der **vorherigen Lautstärke** da). |

### 🖥️ Samsung TV separat (Manueller Override)
Gesteuert über [samsung-tizen-sprachsteuerung.js](common/wohnzimmer/Medien/Sprachsteuerung/samsung-tizen-sprachsteuerung.js).

| Funktion | Sprachbefehl (Beispiel) | Datenpunkt (`0_userdata.0.Sprachsteuerung.Samsung.*`) | Was passiert genau? |
|---|---|---|---|
| **Bildschirm AN** | *„Schalte Bildschirm ein“* | `Power` | Sendet sofort `KEY_POWER` an den Samsung TV (ohne 7 s Wartezeit) und bricht laufende Harmony-TV-Timer ab. |
| **Bildschirm AUS** | *„Schalte Bildschirm aus“* | `Power` | Sendet sofort `KEY_POWEROFF` an den Samsung TV (ohne 4 s Entprellzeit) und bricht laufende Harmony-TV-Timer ab. |

---

## 3. Direkte Medien- & Musik-Sprachbefehle

### 📻 HEOS Internet-Radio (Direktstart einzelner Sender)
Gesteuert über [radio_heos.js](common/wohnzimmer/Medien/radio_heos.js).

| Sender (`iot.0`-Name) | Sprachbefehl (Beispiel) | Datenpunkt (`0_userdata.0.Sprachsteuerung.Radio.*`) | HEOS Preset | Was passiert genau? |
|---|---|---|---|---|
| **HR 1** | *„Schalte HR 1 ein“* *(oder Routine: „Spiel HR 1“)* | `hr1` | Preset 4 | Marantz startet (bei Kaltstart **8 s** Wartezeit, sonst sofort), stellt Lautstärke `25` ein und spielt Preset 4. **Samsung TV bleibt aus.** |
| **hr info** | *„Schalte hr info ein“* | `hrinfo` | Preset 5 | Wie oben, Preset 5 (Vol `25`). |
| **Jazz Groove** | *„Schalte Jazz Groove ein“* | `jazzgroove` | Preset 1 | Wie oben, Preset 1 (Vol `15` bei Kaltstart, sonst `25`). |
| **Jazz Hits** *(1000 Jazz Hits)* | *„Schalte Jazz Hits ein“* | `jazzhits` | Preset 11 | Wie oben, Preset 11 (Vol `25`). |
| **Jazz Radio Berlin** | *„Schalte Jazz Radio Berlin ein“* | `jazzradio` | Preset 2 | Wie oben, Preset 2 (Vol `25`). |
| **Smoothjazz** | *„Schalte Smoothjazz ein“* | `smoothjazz` | Preset 3 | Wie oben, Preset 3 (Vol `25`). |
| **Swiss Jazz** *(optional in `iot.0`)* | *„Schalte Swiss Jazz ein“* | `swissjazz` | Preset 6 | Wie oben, Preset 6 (Vol `25`). |
| **MDR Kultur** *(optional in `iot.0`)* | *„Schalte MDR Kultur ein“* | `mdrkultur` | Preset 7 | Wie oben, Preset 7 (Vol `25`). |
| **FFH** *(optional in `iot.0`)* | *„Schalte FFH ein“* | `ffh` | Preset 9 | Wie oben, Preset 9 (Vol `25`). |

> **Spam- & Doppel-Trigger-Schutz:** Doppelte Trigger innerhalb von `3 s` (Sliding Window) werden ignoriert; Benachrichtigungen für denselben Sender haben `60 s` Cooldown. Alle Taster werden sofort mit `ack: true` quittiert und springen nach `1,5 s` automatisch auf `false` zurück.

### 🎵 Spotify Auto-Start (ohne eigenen `iot.0`-Schalter)
Gesteuert über [spotify_auto_start.js](common/wohnzimmer/Medien/Spotify_Wozi/spotify_auto_start.js).

| Auslöser | Sprachbefehl (Beispiel) | Überwachte Quelle | Was passiert genau? |
|---|---|---|---|
| **Spotify auf Wohnzimmer-Streamer** | *„Hey Google, spiel `<Musik/Playlist>` auf Spotify“* *(Standard-Musikgerät: `CC-Wozi`)* | `chromecast.0.CC-Wozi` | Sobald Spotify auf `CC-Wozi` zu spielen beginnt, startet ioBroker automatisch die Harmony-Aktivität **`Chromecast_Musik`** (Marantz geht an, **Samsung TV bleibt aus**). Läuft bereits **`Chromecast_Video`**, greift der Schutz und es wird **nicht** umgeschaltet. |

---

## 4. Kurze Entscheidungsmatrix: Was geht wann?

| Aktive Harmony-Aktivität | Samsung TV | Marantz Lauter / Leiser / Stumm | Bildschirm manuell | Direkt auf anderen HEOS-Sender wechseln | Direkt auf andere Harmony-Aktivität wechseln |
|---|:---:|:---:|:---:|:---:|:---:|
| **Aus (Standby)** | Aus | *(erst wenn Marantz an)* | ✅ Sofort An/Aus | ✅ Kaltstart (8 s) | ✅ Startet direkt (+7 s TV bei Video) |
| **SAT TV** | ✅ An | ✅ | ✅ | ✅ Schaltet auf `Online_Music` (TV geht nach 5,5 s aus) | ✅ Ohne TV-Flackern bei Video → Video |
| **Bluray** | ✅ An | ✅ | ✅ | ✅ Schaltet auf `Online_Music` (TV geht nach 5,5 s aus) | ✅ Ohne TV-Flackern bei Video → Video |
| **Chromecast Video** | ✅ An | ✅ | ✅ | ✅ Schaltet auf `Online_Music` (TV geht nach 5,5 s aus) | ✅ Ohne TV-Flackern bei Video → Video |
| **Online Musik** | Aus | ✅ | ✅ | ✅ Sofortiger Senderwechsel | ✅ Startet direkt (+7 s TV bei Video) |
| **Chromecast Musik** | Aus | ✅ | ✅ | ✅ Sofortiger Senderwechsel | ✅ Startet direkt (+7 s TV bei Video) |
| **Plattenspieler** | Aus | ✅ | ✅ | ✅ Sofortiger Senderwechsel | ✅ Startet direkt (+7 s TV bei Video) |
