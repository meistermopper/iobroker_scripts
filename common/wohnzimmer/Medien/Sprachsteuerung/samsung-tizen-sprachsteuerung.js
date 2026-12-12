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
 *      - Schalter auf "true"  (ack: false) -> schaltet den TV diskret über
 *        "samsung_tizen.0.control.KEY_POWERON" ein.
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
  // Datenpunkt im samsung_tizen-Adapter für den aktuellen Ein/Aus-Status (nur lesend)
  tvPowerStateId: "samsung_tizen.0.powerOn",

  // Diskrete Steuer-Tasten zum Ein- bzw. Ausschalten des Samsung TVs
  tvPowerOnKeyId: "samsung_tizen.0.control.KEY_POWERON",
  tvPowerOffKeyId: "samsung_tizen.0.control.KEY_POWEROFF",

  // Ziel-Ordner für die Sprachsteuerungs-Schalter unter 0_userdata.0
  userdataPrefix: "0_userdata.0.Sprachsteuerung.Samsung",

  // Name des Hauptschalters für Ein/Aus unter userdataPrefix
  powerUserdataName: "Power",

  // Entprellzeit in Millisekunden: Ignoriert doppelte Sprachbefehle innerhalb
  // kurzer Zeit, damit der TV nicht mehrfach getriggert wird.
  debounceMs: 3000,

  // Nachlaufzeit in Millisekunden nach dem Ausführen eines Tasters (z. B. Mute),
  // bevor der 0_userdata.0-Schalter wieder auf false (ack: true) zurückspringt.
  buttonResetDelayMs: 1000,

  // Ausführliche Log-Ausgaben im ioBroker-Log (zum Testen true, später gerne false)
  debugLog: true,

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
 * Synchronisiert den Power-Schalter unter 0_userdata.0 anhand des aktuellen
 * Zustands von "samsung_tizen.0.powerOn".
 * Schreibt immer mit ack = true, damit keine Endlosschleife entsteht.
 */
function syncPowerFromTv() {
  if (!existsState(CONFIG.tvPowerStateId)) {
    console.warn(`[Samsung-Sprache] TV-Status-State nicht gefunden: ${CONFIG.tvPowerStateId}`);
    return;
  }
  if (!existsState(POWER_USERDATA_ID)) {
    console.warn(`[Samsung-Sprache] Userdata-State nicht gefunden: ${POWER_USERDATA_ID}`);
    return;
  }

  const tvState = getState(CONFIG.tvPowerStateId);
  const tvIsOn = tvState ? Boolean(tvState.val) : false;

  const currentUserState = getState(POWER_USERDATA_ID);
  const currentVal = currentUserState ? Boolean(currentUserState.val) : null;
  const currentAck = currentUserState ? Boolean(currentUserState.ack) : false;

  // Nur aktualisieren, wenn sich der Wert unterscheidet oder noch nicht bestätigt war
  if (currentVal !== tvIsOn || !currentAck) {
    logDebug(`Sync -> ${POWER_USERDATA_ID} = ${tvIsOn} (ack: true)`);
    setState(POWER_USERDATA_ID, tvIsOn, true);
  }
}

/**
 * Sends a discrete power-on or power-off command via KEY_POWERON / KEY_POWEROFF.
 * Because both keys are discrete (non-toggling), we always send the command
 * regardless of `samsung_tizen.0.powerOn` (which can lag or stay true in standby)
 * and immediately acknowledge the userdata switch for Google Assistant (iot.0).
 *
 * @param {boolean} turnOn - true to turn on (KEY_POWERON), false to turn off (KEY_POWEROFF).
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
  // Acknowledge userdata switch immediately so Google Home reflects the new state
  setState(POWER_USERDATA_ID, turnOn, true);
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
        return;
      }

      const desiredState = Boolean(obj.state.val);
      logDebug(`Sprachbefehl empfangen: Samsung TV -> ${desiredState ? "AN" : "AUS"}`);
      executeTvPowerCommand(desiredState);
    } catch (err) {
      console.error(`[Samsung-Sprache] Fehler im Power-Sprachbefehl-Handler: ${err}`);
    }
  });

  // ------------------------------------------------------------------------
  // Richtung B: Status-Rückmeldung vom Samsung TV -> 0_userdata.0
  // ------------------------------------------------------------------------
  if (existsState(CONFIG.tvPowerStateId)) {
    on({ id: CONFIG.tvPowerStateId, ack: true, change: "ne" }, () => {
      try {
        syncPowerFromTv();
      } catch (err) {
        console.error(`[Samsung-Sprache] Fehler beim Sync vom Samsung TV: ${err}`);
      }
    });
  } else {
    console.warn(
      `[Samsung-Sprache] Warnung: "${CONFIG.tvPowerStateId}" existiert nicht. Status-Rückmeldung nicht aktiv.`,
    );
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

    // Aktuellen TV-Zustand direkt übernehmen (ack: true)
    syncPowerFromTv();

    // Event-Listener aktivieren
    registerListeners();

    console.log("[Samsung-Sprache] Initialisierung abgeschlossen. Bereit für Sprachbefehle!");
  } catch (err) {
    console.error(`[Samsung-Sprache] Kritischer Fehler bei der Initialisierung: ${err}`);
  }
}

// Beim Stoppen oder Neustarten des Skripts alle offenen Timer sauber aufräumen
onStop((callback) => {
  for (const timer of activeResetTimers.values()) {
    clearTimeout(timer);
  }
  activeResetTimers.clear();
  console.log("[Samsung-Sprache] Skript gestoppt, Timer aufgeräumt.");
  callback();
}, 1000);

// Skript starten
init();
