/* eslint-env es2022 */
/**
 * Name:   Sauna & Bath Radio/Light Session Master
 * Purpose:
 * Central control of HEOS music and sauna light for bathroom and sauna.
 * Reacts to manual inputs, the sauna master switch, and the Harvia Fenix cabin temperature.
 *
 * Behavior:
 * 1. Bath Auto-Start: Starts bathroom radio with a configurable delay when sauna mode activates.
 * 2. Sauna 60°C Trigger: Switches on sauna light and radio once cabin temperature reaches 60°C
 *    during an active session, and sends a push + TTS announcement with a random cheeky suffix.
 * 3. Volume & Presets: Sets individual start volumes and configurable HEOS favorite presets.
 * 4. Notifications: Uses the global notification utility (sendGlobalNotify).
 * 5. Cooldown Auto-Off: Turns off bath music after 15 min and sauna music + light after 25 min.
 */

// =============================================================================
// --- KONFIGURATION / STEUERUNGSVARIABLEN ---
// =============================================================================

// 1. Trigger-Datenpunkt (wird von sauna_guardian.js geschaltet)
const ID_SAUNA_AKTIV = "0_userdata.0.Haushalt.sauna_laeuft";

// 2. Audio-Einstellungen
const PREFERED_SENDER = "jazzhits"; // Standard-Sender für Automatik (Schlüssel aus saunaMap)
const VOL_SAUNA = 10; // Start-Lautstärke Sauna HEOS (0 - 100)
const _VOL_BAD = 15; // Referenz-Lautstärke Bad während Sauna (wird in bad_unten/radio.js gesteuert)

// 3. Einschaltverzögerungen & Temperaturschwelle (nach Aktivierung des Sauna-Modus)
const DELAY_BAD_START = 1 * 60 * 1000; // Einschaltverzögerung Radio Bad (z. B. 1 Minute)
const SAUNA_READY_TEMP = 60; // Cabin temperature threshold (°C) to start sauna light, radio & announcement
const VOICE_VOL_SAUNA_60 = 50; // TTS announcement volume (0 - 100) for the 60°C notification

// Random suffixes appended to the 60°C sauna notification & TTS announcement
const SAUNA_60_SUFFIXES = [
  "Ungeduldige können bereits jetzt einsteigen!",
  "Sensible Warmduscher können bereits jetzt einsteigen!",
  "Es kann losgehen!",
  "Der Holzwürfel kann gestürmt werden!",
  "Wer es nicht mehr aushält, kann los sprinten!",
  "Warum ist noch niemand in der Kiste?",
  "Das Holzhaus kann betreten werden!",
  "Lirum, Larum, es kann los gehen!",
  "Hardliner sollten noch brutal warten.",
  "Aktuell kann noch Softeis in der Sauna geschleckt werden.",
];

// 4. Nachlauf- und Ausschaltverzögerungen (nach Deaktivierung des Sauna-Modus)
const DELAY_BAD_OFF = 15 * 60 * 1000; // Nachlauf Bad-Musik: Ausschalten nach 15 Minuten
const DELAY_SAUNA_OFF = 25 * 60 * 1000; // Nachlauf Sauna (Musik & Licht): Ausschalten nach 25 Minuten

// 5. Temperatur-Standardwerte
const DEFAULT_TARGET_TEMP = 80; // Fallback-Zieltemperatur in °C bei fehlendem Adapterwert

// =============================================================================
// --- DATENPUNKTE & PRESETS ---
// =============================================================================

// Datenpunkt-Pfade
const IDS = {
  saunaPlayer: "alias.0.sauna.media.heos", // HEOS Gerät Sauna
  saunaSender: "0_userdata.0.heos.Sauna.sender", // Auswahl-Datenpunkt Sauna
  saunaStatus: "0_userdata.0.heos.Sauna.radio_status", // An/Aus Status Sauna
  saunaLight: "harvia-fenix.0.lightOn", // Sauna Licht (über harvia-fenix Adapter)
  badPlayer: "alias.0.bad_unten.media.heos", // HEOS Gerät Bad
  badSender: "0_userdata.0.heos.Bad.sender", // Auswahl-Datenpunkt Bad
  badStatus: "0_userdata.0.heos.Bad.radio_status", // An/Aus Status Bad

  // Harvia Fenix Adapter Benachrichtigungs- & Temperatur-Datenpunkte
  saunaTemp: "harvia-fenix.0.temp",
  sauna10MinNotified: "harvia-fenix.0.readyNotified10Min",
  saunaTargetReachedNotified: "harvia-fenix.0.targetReachedNotified",
  saunaTargetTemp: "harvia-fenix.0.targetTemp",
};

// Sender-Liste: Key -> HEOS Preset (muss in der HEOS App unter Favoriten gespeichert sein)
const saunaMap = {
  jazzgroove: { preset: 1, name: "The Jazz Groove" },
  jazzradio: { preset: 2, name: "Jazz Radio" },
  smoothjazz: { preset: 3, name: "Smoothjazz" },
  hr1: { preset: 4, name: "HR 1" },
  hrinfo: { preset: 5, name: "hr info" },
  swissjazz: { preset: 6, name: "Swiss Jazz" },
  mdrkultur: { preset: 7, name: "MDR Kultur" },
  jazzloft: { preset: 10, name: "Jazz Loft" },
  jazzhits: { preset: 11, name: "1000 Jazz Hits" },
};

// =============================================================================
// --- INITIALISIERUNG DER DATENPUNKTE ---
// =============================================================================

async function initStates() {
  try {
    await createStateAsync(ID_SAUNA_AKTIV, false, false, {
      name: "Sauna läuft",
      type: "boolean",
      role: "indicator.working",
      read: true,
      write: true,
      def: false,
    });
    await createStateAsync(IDS.saunaSender, "", false, {
      name: "HEOS Sauna Sender",
      type: "string",
      role: "text",
      read: true,
      write: true,
      def: "",
    });
    await createStateAsync(IDS.saunaStatus, false, false, {
      name: "HEOS Sauna Radio Status",
      type: "boolean",
      role: "switch",
      read: true,
      write: true,
      def: false,
    });
  } catch (err) {
    console.error(`[Sauna-Master] Initialization failed: ${err}`);
  }
}

initStates();

// =============================================================================
// --- TIMER-VERWALTUNG ---
// =============================================================================

let tAutoBad = null;
let tOffBad = null;
let tOffSauna = null;
// Tracks whether the 60°C trigger already fired in the current sauna session
let sauna60Triggered =
  Boolean(getState(ID_SAUNA_AKTIV)?.val) &&
  Number(getState(IDS.saunaTemp)?.val) >= SAUNA_READY_TEMP;

/**
 * Stoppt alle laufenden Einschalt- und Nachlauf-Timer
 */
function clearAutoTimers() {
  if (tAutoBad) {
    clearTimeout(tAutoBad);
    tAutoBad = null;
  }
  if (tOffBad) {
    clearTimeout(tOffBad);
    tOffBad = null;
  }
  if (tOffSauna) {
    clearTimeout(tOffSauna);
    tOffSauna = null;
  }
}

/**
 * Checks whether the sauna reached the 60°C threshold during an active session.
 * Fires once per session: switches on sauna light + radio and sends push + TTS announcement.
 * @param {number|string|null|undefined} rawTemp Current cabin temperature in °C
 */
function checkSauna60Trigger(rawTemp) {
  if (sauna60Triggered) return;
  if (!getState(ID_SAUNA_AKTIV)?.val) return;

  const temp = Number(rawTemp);
  if (Number.isNaN(temp) || temp < SAUNA_READY_TEMP) return;

  sauna60Triggered = true;

  // Switch on sauna light and start preferred HEOS station if not already playing
  setState(IDS.saunaLight, true);
  if (!getState(IDS.saunaStatus)?.val) {
    setState(IDS.saunaSender, PREFERED_SENDER);
  }

  const suffix = SAUNA_60_SUFFIXES[Math.floor(Math.random() * SAUNA_60_SUFFIXES.length)];
  const msg = `♨️ Die Sauna hat ${SAUNA_READY_TEMP} Grad Celsius erreicht! ${suffix}`;
  console.log(`[Sauna] ${msg}`);
  sendGlobalNotify(msg, "Sauna", 1, VOICE_VOL_SAUNA_60);
}

// --- LOGIK ---

/**
 * 1. AUTOMATIK-TRIGGER (Sauna Master-Schalter)
 */
on({ id: ID_SAUNA_AKTIV, change: "ne" }, (obj) => {
  const isStarting = !!obj.state.val;

  if (isStarting) {
    sendGlobalNotify("🧖 Sauna-Modus aktiv: Musik-Automatik gestartet.", "Radio Master", 1);
    clearAutoTimers();
    sauna60Triggered = false;

    // Bad verzögert einschalten
    tAutoBad = setTimeout(() => {
      setState(IDS.badSender, PREFERED_SENDER);
      tAutoBad = null;
    }, DELAY_BAD_START);

    // If sauna is already >= 60°C at session start, trigger light, radio & announcement immediately
    checkSauna60Trigger(getState(IDS.saunaTemp)?.val);
  } else {
    sendGlobalNotify(
      "⏹️ Sauna-Modus beendet: Musik im Bad schaltet in 15 Min. aus, Sauna (Musik & Licht) in 25 Min.",
      "Radio Master",
      1,
    );
    clearAutoTimers();
    sauna60Triggered = false;

    // Bad-Musik zeitverzögert nach 15 Minuten ausschalten
    tOffBad = setTimeout(() => {
      const wasPlaying = getState(IDS.badStatus)?.val;

      setState(IDS.badStatus, false);
      setState(IDS.badSender, "");
      tOffBad = null;

      if (wasPlaying) {
        sendGlobalNotify(
          "⏹️ Bad-Nachlauf beendet: Musik im Bad wurde nach 15 Minuten ausgeschaltet.",
          "Radio Master",
          1,
        );
      }
    }, DELAY_BAD_OFF);

    // Sauna-Musik und Licht zeitverzögert nach 25 Minuten ausschalten
    tOffSauna = setTimeout(() => {
      const wasPlaying = getState(IDS.saunaStatus)?.val;
      const lightWasOn = getState(IDS.saunaLight)?.val;

      setState(IDS.saunaStatus, false);
      setState(IDS.saunaSender, "");
      setState(IDS.saunaLight, false);
      tOffSauna = null;

      if (wasPlaying || lightWasOn) {
        sendGlobalNotify(
          "⏹️ Sauna-Nachlauf beendet: Musik und Licht in der Sauna wurden nach 25 Minuten ausgeschaltet.",
          "Radio Master",
          1,
        );
      }
    }, DELAY_SAUNA_OFF);
  }
});

/**
 * 2. MANUELLER STATUS-TRIGGER (Play/Stop)
 * Steuert die Hardware basierend auf dem Status-Datenpunkt.
 */
on({ id: IDS.saunaStatus, change: "ne" }, (obj) => {
  const isPlaying = !!obj.state.val;
  const saunaAktiv = getState(ID_SAUNA_AKTIV)?.val;

  setState(`${IDS.saunaPlayer}.state`, isPlaying ? "play" : "stop");
  setState(IDS.saunaLight, isPlaying); // Licht folgt dem Radio-Status

  // Benachrichtigung nur senden, wenn manuell ausgeschaltet wurde (Sauna läuft noch)
  if (!isPlaying && saunaAktiv) {
    sendGlobalNotify("+++ 📻 ⏹️ Radio in der Sauna wurde ausgeschaltet +++", "Radio Sauna", 1);
  }
});

/**
 * 3. SENDER-TRIGGER
 * Wird ausgelöst, wenn im Datenpunkt ein neuer Sendername gesetzt wird.
 */
on({ id: IDS.saunaSender, change: "any" }, (obj) => {
  if (!obj.state.val) return; // Leere Sender (Reset) ignorieren

  const senderKey = obj.state.val;
  const sender = saunaMap[senderKey];

  if (sender) {
    // HEOS Command Syntax: Lautstärke setzen UND Preset abspielen in einem String
    // Das Trennzeichen | erlaubt das Verketten von Befehlen.
    const cmd = `set_volume&level=${VOL_SAUNA}|play_preset&preset=${sender.preset}`;

    // Befehl an den HEOS Adapter senden
    setState(`${IDS.saunaPlayer}.command`, cmd);

    // Den Status-Datenpunkt zeitverzögert auf 'true' setzen (Synchronisation)
    setStateDelayed(IDS.saunaStatus, true, 1000, true);

    sendGlobalNotify(`+++ 📻 ▶️ Radio in der Sauna läuft (${sender.name}) +++`, "Radio Sauna", 1);
  } else {
    console.warn(`Sauna: Sender '${senderKey}' ist nicht in der saunaMap konfiguriert.`);
  }
});

/**
 * 4. SAUNA-BENACHRICHTIGUNGEN & 60°C-TRIGGER (harvia-fenix.0 Adapter)
 */

// 60°C Schwelle: Licht, Radio und Zufalls-Durchsage auslösen
on({ id: IDS.saunaTemp, change: "ne" }, (obj) => {
  checkSauna60Trigger(obj.state.val);
});

// 10-Minuten Vorwarnung
on({ id: IDS.sauna10MinNotified, change: "ne" }, (obj) => {
  if (obj.state.val) {
    const targetTemp = getState(IDS.saunaTargetTemp)?.val || DEFAULT_TARGET_TEMP;
    const msg = `🧖 Die Sauna erreicht in ca. 10 Minuten ihre Zieltemperatur (${targetTemp}°C).`;
    console.log(`[Sauna] ${msg}`);
    sendGlobalNotify(msg, "Sauna", 1);
  }
});

// Zieltemperatur erreicht
on({ id: IDS.saunaTargetReachedNotified, change: "ne" }, (obj) => {
  if (obj.state.val) {
    const targetTemp = getState(IDS.saunaTargetTemp)?.val || DEFAULT_TARGET_TEMP;
    const msg = `♨️ Die Sauna hat ihre Zieltemperatur von ${targetTemp}°C erreicht und ist bereit!`;
    console.log(`[Sauna] ${msg}`);
    sendGlobalNotify(msg, "Sauna", 1);
  }
});

/**
 * 5. LIFECYCLE CLEANUP
 * Ensures all timers are cleared when the script stops or restarts.
 */
onStop((callback) => {
  clearAutoTimers();
  callback();
});
