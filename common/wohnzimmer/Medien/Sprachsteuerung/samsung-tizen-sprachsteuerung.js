/* eslint-env es2022 */
/**
 * ============================================================================
 * Lokale Sprachsteuerung für Samsung Tizen TV (ioBroker JavaScript-Skript)
 * ============================================================================
 *
 * Zweck:
 *   Dieses Skript legt unter "0_userdata.0.Sprachsteuerung.Samsung.Power" einen
 *   sauberen Schalter-Datenpunkt (boolean) für deinen Samsung-TV an. Diesen
 *   Datenpunkt kannst du direkt im ioBroker "iot.0"-Adapter als Switch / Outlet
 *   für Google Assistant freigeben – komplett lokal über deinen Tizen-Adapter.
 *
 * Funktionsweise (bidirektional):
 *   1. Sprachbefehl (Google / iot.0 -> Samsung TV):
 *      - Schalter auf "true"  (ack: false) -> schaltet den TV über
 *        "samsung_tizen.0.control.KEY_POWER" ein.
 *      - Schalter auf "false" (ack: false) -> schaltet den TV diskret über
 *        "samsung_tizen.0.control.KEY_POWEROFF" aus.
 *   2. Status-Rückmeldung (Fernbedienung / Harmony / VIS -> 0_userdata.0):
 *      - Ändert sich "samsung_tizen.0.powerOn" (z. B. durch die normale
 *        Fernbedienung oder den Harmony Hub), zieht das Skript den
 *        0_userdata.0-Schalter automatisch mit "ack: true" nach.
 *      - Durch "ack: true" entsteht keine Endlosschleife.
 *
 * Optional:
 *   Über "CONFIG.momentaryButtons" kannst du bei Bedarf zusätzlich einfache
 *   Taster-Funktionen (z. B. Stumm, Lauter, Leiser) als Sprach-Schalter
 *   aktivieren. Diese schalten sich nach dem Auslösen automatisch wieder auf
 *   "false" zurück.
 *
 * Voraussetzungen in ioBroker:
 *   - Adapter "javascript" (Node.js)
 *   - Adapter "samsung_tizen.0" mit funktionierendem State "powerOn"
 *   - Adapter "iot.0" (für die Verknüpfung der erzeugten 0_userdata.0-States)
 */

// ============================================================================
// 1. KONFIGURATION
//    Hier kannst du Pfade, Entprellzeiten und optionale Tasten anpassen.
// ============================================================================

const CONFIG = {
  // Steuer-Tasten zum Ein- bzw. Ausschalten des Samsung TVs
  tvPowerOnKeyId: "samsung_tizen.0.control.KEY_POWER",
  tvPowerOffKeyId: "samsung_tizen.0.control.KEY_POWEROFF",

  // Harmony Hub video activities that require the Samsung TV screen
  // (Audio-only activities like Online_Music / Chromecast_Musik / Plattenspieler stay screen-off)
  harmonyActivitiesPrefix: "harmony.0.Harmony_Wozi.activities",
  harmonyVideoActivities: ["SAT_TV", "Bluray", "Chromecast_Video"],

  // Delay (ms) before waking Samsung TV after a Harmony video activity starts
  // so HDMI 3 already carries a stable signal
  harmonyTvOnDelayMs: 7000,

  // Debounce (ms) before powering OFF the TV when a video activity ends
  // (prevents turning off the screen during direct Video -> Video transitions)
  harmonyTvOffDebounceMs: 4000,

  // Ziel-Ordner für die Sprachsteuerungs-Schalter unter 0_userdata.0
  userdataPrefix: "0_userdata.0.Sprachsteuerung.Samsung",

  // Name des Hauptschalters für Ein/Aus unter userdataPrefix
  powerUserdataName: "Power",

  // Entprellzeit in Millisekunden: Ignoriert doppelte Sprachbefehle innerhalb
  // kurzer Zeit, damit der TV nicht mehrfach getriggert wird.
  debounceMs: 3000,

  // Nachlaufzeit in Millisekunden nach dem Ausführen eines Tasters (z. B. Mute),
  // bevor der 0_userdata.0-Schalter wieder auf false (ack: true) zurückspringt.
  buttonResetDelayMs: 1500,

  // Ausführliche Log-Ausgaben im ioBroker-Log (zum Testen true, im Dauerbetrieb false)
  debugLog: false,

  // Optionale Taster-Befehle (standardmäßig leer, damit nichts Ungefragtes
  // angelegt wird). Bei Bedarf einfach die gewünschten Zeilen einkommentieren:
  momentaryButtons: [
    // { userdataName: 'Stumm',  displayName: 'TV Stumm',  targetId: 'samsung_tizen.0.control.KEY_MUTE' },
    // { userdataName: 'Lauter', displayName: 'TV Lauter', targetId: 'samsung_tizen.0.command.volup_x3' },
    // { userdataName: 'Leiser', displayName: 'TV Leiser', targetId: 'samsung_tizen.0.command.voldown_x3' },
  ],
};

// ============================================================================
// 2. INTERNE ZUSTANDSVERWALTUNG (Zeitstempel & Timer)
// ============================================================================

// Vollständige ID des Power-Schalters unter 0_userdata.0
const POWER_USERDATA_ID = `${CONFIG.userdataPrefix}.${CONFIG.powerUserdataName}`;

// Merkt sich pro Datenpunkt den Zeitstempel des letzten Sprachbefehls (Entprellung)
const lastCommandTimestamps = new Map();

// Merkt sich laufende Reset-Timer für optionale Taster, um sie bei onStop aufzuräumen
const activeResetTimers = new Map();

// Tracks expected screen state because KEY_POWER is a toggle and samsung_tizen.0.powerOn stays true in standby
let isTvExpectedOn = false;
let harmonyTvOnTimer = null;
let harmonyTvOffTimer = null;

// ============================================================================
// 3. HILFSFUNKTIONEN
// ============================================================================

/**
 * Schreibt eine Info-Meldung ins ioBroker-Log, wenn debugLog aktiviert ist.
 *
 * @param {string} message - Die auszugebende Nachricht.
 */
function logDebug(message) {
  if (CONFIG.debugLog) {
    console.log(`[Samsung-Sprache] ${message}`);
  }
}

/**
 * Prüft, ob ein Befehl für eine bestimmte ID wegen der Entprellzeit
 * ignoriert werden soll. Aktualisiert bei zulässigem Befehl den Zeitstempel.
 *
 * @param {string} stateId - Die betroffene Datenpunkt-ID.
 * @returns {boolean} true, wenn der Befehl entprellt (also blockiert) wurde.
 */
function isDebounced(stateId) {
  const now = Date.now();
  const lastTs = lastCommandTimestamps.get(stateId) || 0;

  if (now - lastTs < CONFIG.debounceMs) {
    logDebug(`Befehl für "${stateId}" entprellt (${now - lastTs} ms seit letztem Befehl).`);
    return true;
  }

  lastCommandTimestamps.set(stateId, now);
  return false;
}

/**
 * Sends a power-on (`KEY_POWER`) or power-off (`KEY_POWEROFF`) command to the Samsung TV.
 * We intentionally do not gate on `samsung_tizen.0.powerOn` because the TV keeps
 * `powerOn` stuck at `true` in network standby, and we immediately acknowledge the
 * userdata switch for Google Assistant (`iot.0`).
 *
 * @param {boolean} turnOn - true to turn on (KEY_POWER), false to turn off (KEY_POWEROFF).
 */
function executeTvPowerCommand(turnOn) {
  const targetKeyId = turnOn ? CONFIG.tvPowerOnKeyId : CONFIG.tvPowerOffKeyId;

  // Verify target adapter state exists before writing
  if (!existsState(targetKeyId)) {
    console.error(`[Samsung-Sprache] Error: Target state does not exist: ${targetKeyId}`);
    return;
  }

  logDebug(`Sende Power-Befehl an Samsung TV: ${targetKeyId} = true`);
  // ack: false is required so the samsung_tizen adapter executes the command
  setState(targetKeyId, true, false);
  // Track expected screen state & acknowledge userdata switch immediately for Google Home
  isTvExpectedOn = turnOn;
  setState(POWER_USERDATA_ID, turnOn, true);
}

/**
 * Checks whether any Harmony video activity (SAT_TV, Bluray, Chromecast_Video)
 * is currently starting (1) or running (2).
 *
 * @returns {boolean} True if at least one video activity is active.
 */
function isAnyVideoActivityActive() {
  for (const act of CONFIG.harmonyVideoActivities) {
    const id = `${CONFIG.harmonyActivitiesPrefix}.${act}`;
    if (!existsState(id)) continue;
    const level = Number(getState(id)?.val);
    if (level === 1 || level === 2) {
      return true;
    }
  }
  return false;
}

/**
 * Cancels any pending Harmony-triggered TV power-on or power-off timers.
 */
function clearHarmonyTvTimers() {
  if (harmonyTvOnTimer) {
    clearTimeout(harmonyTvOnTimer);
    harmonyTvOnTimer = null;
  }
  if (harmonyTvOffTimer) {
    clearTimeout(harmonyTvOffTimer);
    harmonyTvOffTimer = null;
  }
}

/**
 * Handles Harmony video activity state transitions:
 * - Off/Audio -> Video: waits 7s (for HDMI 3 signal) then sends KEY_POWER once.
 * - Video -> Video: keeps TV on without re-toggling KEY_POWER.
 * - Video -> Off/Audio: debounces 4s (to ignore Video -> Video handovers), then sends KEY_POWEROFF.
 */
function handleHarmonyVideoChange() {
  const videoActiveNow = isAnyVideoActivityActive();

  if (videoActiveNow) {
    // Cancel any pending power-off timer (e.g. direct SAT_TV -> Chromecast_Video handover)
    if (harmonyTvOffTimer) {
      clearTimeout(harmonyTvOffTimer);
      harmonyTvOffTimer = null;
      logDebug("Harmony video activity resumed -> cancelled pending TV power-off.");
    }

    // Only wake TV if it is not already expected to be on (protects KEY_POWER toggle!)
    if (!isTvExpectedOn && !harmonyTvOnTimer) {
      logDebug(
        `Harmony video activity started -> waiting ${CONFIG.harmonyTvOnDelayMs / 1000}s for HDMI 3 signal before sending KEY_POWER...`,
      );
      harmonyTvOnTimer = setTimeout(() => {
        harmonyTvOnTimer = null;
        if (isAnyVideoActivityActive() && !isTvExpectedOn) {
          executeTvPowerCommand(true);
        }
      }, CONFIG.harmonyTvOnDelayMs);
    }
    return;
  }

  // No video activity active anymore
  if (harmonyTvOnTimer) {
    clearTimeout(harmonyTvOnTimer);
    harmonyTvOnTimer = null;
    logDebug(
      `Harmony video activity stopped before ${CONFIG.harmonyTvOnDelayMs / 1000}s delay -> cancelled TV power-on.`,
    );
  }

  if (isTvExpectedOn && !harmonyTvOffTimer) {
    logDebug(
      `All Harmony video activities ended -> waiting ${CONFIG.harmonyTvOffDebounceMs / 1000}s before sending KEY_POWEROFF...`,
    );
    harmonyTvOffTimer = setTimeout(() => {
      harmonyTvOffTimer = null;
      if (!isAnyVideoActivityActive() && isTvExpectedOn) {
        executeTvPowerCommand(false);
      }
    }, CONFIG.harmonyTvOffDebounceMs);
  }
}

/**
 * Löst eine konfigurierte Taster-Taste am Samsung TV aus (z. B. KEY_MUTE)
 * und setzt den zugehörigen 0_userdata.0-Schalter nach kurzer Zeit wieder
 * auf false (ack: true) zurück.
 *
 * @param {{ userdataName: string, displayName: string, targetId: string }} button
 * @param {string} userdataId - Vollständige ID des 0_userdata.0-Schalters.
 */
function executeMomentaryButton(button, userdataId) {
  if (!existsState(button.targetId)) {
    console.error(`[Samsung-Sprache] Fehler: Ziel-Taste existiert nicht: ${button.targetId}`);
    setState(userdataId, false, true);
    return;
  }

  logDebug(`Löse Taste "${button.displayName}" aus -> ${button.targetId} = true`);
  // Immediately acknowledge true so iot.0 / Google Home does not retry before auto-reset
  setState(userdataId, true, true);
  setState(button.targetId, true, false);

  // Vorherigen Reset-Timer für diese Taste abbrechen, falls noch einer läuft
  if (activeResetTimers.has(userdataId)) {
    clearTimeout(activeResetTimers.get(userdataId));
  }

  // Schalter nach kurzer Verzögerung wieder auf false (ack: true) zurücksetzen
  const timer = setTimeout(() => {
    activeResetTimers.delete(userdataId);
    if (existsState(userdataId)) {
      setState(userdataId, false, true);
    }
  }, CONFIG.buttonResetDelayMs);

  activeResetTimers.set(userdataId, timer);
}

// ============================================================================
// 4. EVENT-LISTENER REGISTRIEREN (Bidirektionale Synchronisation)
// ============================================================================

/**
 * Registriert die Listener für den Power-Schalter (beide Richtungen) sowie
 * für alle eventuell aktivierten optionalen Taster.
 */
function registerListeners() {
  // ------------------------------------------------------------------------
  // Richtung A: Sprachbefehl über iot.0 / Google Assistant -> Samsung TV
  // ------------------------------------------------------------------------
  on({ id: POWER_USERDATA_ID, ack: false, change: "any" }, (obj) => {
    try {
      if (isDebounced(POWER_USERDATA_ID)) {
        // Confirm current expected state so iot.0 does not leave ack: false pending
        setState(POWER_USERDATA_ID, isTvExpectedOn, true);
        return;
      }

      const desiredState = Boolean(obj.state.val);
      logDebug(`Sprachbefehl empfangen: Samsung TV -> ${desiredState ? "AN" : "AUS"}`);
      clearHarmonyTvTimers();
      executeTvPowerCommand(desiredState);
    } catch (err) {
      console.error(`[Samsung-Sprache] Fehler im Power-Sprachbefehl-Handler: ${err}`);
    }
  });

  // ------------------------------------------------------------------------
  // Richtung B: Harmony Video-Aktivitäten -> verzögertes TV Ein/Aus (HDMI 3)
  // ------------------------------------------------------------------------
  for (const act of CONFIG.harmonyVideoActivities) {
    const activityLevelId = `${CONFIG.harmonyActivitiesPrefix}.${act}`;
    if (existsState(activityLevelId)) {
      on({ id: activityLevelId, change: "ne" }, () => {
        try {
          handleHarmonyVideoChange();
        } catch (err) {
          console.error(`[Samsung-Sprache] Error in Harmony video listener (${act}): ${err}`);
        }
      });
    } else {
      console.warn(`[Samsung-Sprache] Harmony video activity state not found: ${activityLevelId}`);
    }
  }

  // ------------------------------------------------------------------------
  // Optionale Taster-Befehle (z. B. Stumm, Lauter, Leiser)
  // ------------------------------------------------------------------------
  for (const button of CONFIG.momentaryButtons) {
    const userdataId = `${CONFIG.userdataPrefix}.${button.userdataName}`;

    on({ id: userdataId, ack: false, val: true }, () => {
      try {
        if (isDebounced(userdataId)) {
          setState(userdataId, false, true);
          return;
        }
        executeMomentaryButton(button, userdataId);
      } catch (err) {
        console.error(`[Samsung-Sprache] Fehler bei Taste "${button.displayName}": ${err}`);
      }
    });
  }

  console.log("[Samsung-Sprache] Event-Listener erfolgreich registriert.");
}

// ============================================================================
// 5. INITIALISIERUNG & SAUBERES AUFRÄUMEN
// ============================================================================

/**
 * Legt beim Skriptstart den Power-Datenpunkt (und ggf. optionale Taster)
 * unter 0_userdata.0 an, synchronisiert den Startzustand mit dem TV und
 * schaltet danach die Event-Listener scharf.
 */
async function init() {
  try {
    console.log("[Samsung-Sprache] Starte Initialisierung...");

    // Hauptschalter für Ein/Aus anlegen
    await createStateAsync(POWER_USERDATA_ID, false, false, {
      name: "Sprachsteuerung Samsung TV: Power",
      desc: "Schalter für Google Assistant (iot.0) zum Ein-/Ausschalten des Samsung TVs",
      type: "boolean",
      role: "switch",
      read: true,
      write: true,
      def: false,
    });

    // Optionale Taster anlegen (falls in CONFIG.momentaryButtons eingetragen)
    for (const button of CONFIG.momentaryButtons) {
      const userdataId = `${CONFIG.userdataPrefix}.${button.userdataName}`;
      await createStateAsync(userdataId, false, false, {
        name: `Sprachsteuerung Samsung TV: ${button.displayName}`,
        desc: `Taster für Google Assistant (iot.0) -> ${button.targetId}`,
        type: "boolean",
        role: "switch",
        read: true,
        write: true,
        def: false,
      });
    }

    // Initialize expected TV state from active Harmony video activities (since powerOn stays true in standby)
    isTvExpectedOn = isAnyVideoActivityActive();
    setState(POWER_USERDATA_ID, isTvExpectedOn, true);

    // Event-Listener aktivieren
    registerListeners();

    console.log("[Samsung-Sprache] Initialisierung abgeschlossen. Bereit für Sprachbefehle!");
  } catch (err) {
    console.error(`[Samsung-Sprache] Kritischer Fehler bei der Initialisierung: ${err}`);
  }
}

// Beim Stoppen oder Neustarten des Skripts alle offenen Timer sauber aufräumen
onStop((callback) => {
  clearHarmonyTvTimers();
  for (const timer of activeResetTimers.values()) {
    clearTimeout(timer);
  }
  activeResetTimers.clear();
  console.log("[Samsung-Sprache] Skript gestoppt, Timer aufgeräumt.");
  callback();
}, 1000);

// Skript starten
init();
