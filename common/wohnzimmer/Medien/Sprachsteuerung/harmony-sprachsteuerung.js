/* eslint-env es2022 */
/**
 * ============================================================================
 * Lokale Sprachsteuerung für Logitech Harmony Hub (ioBroker JavaScript-Skript)
 * ============================================================================
 *
 * Zweck:
 *   Dieses Skript legt für jede konfigurierte Harmony-Aktivität einen eigenen
 *   Schalter-Datenpunkt unter "0_userdata.0.Sprachsteuerung.Harmony.<Aktion>"
 *   an. Diese Datenpunkte kannst du direkt im ioBroker "iot.0"-Adapter als
 *   Switch / Outlet für Google Assistant freigeben – komplett lokal ohne
 *   Logitech-Cloud.
 *
 * Funktionsweise (bidirektional):
 *   1. Sprachbefehl (Google / iot.0 -> Harmony):
 *      - Schalter auf "true"  (ack: false) -> startet die Harmony-Aktivität.
 *      - Schalter auf "false" (ack: false) -> beendet die Aktivität (PowerOff),
 *        sofern genau diese Aktivität gerade läuft.
 *   2. Status-Rückmeldung (Fernbedienung / VIS / Harmony -> 0_userdata.0):
 *      - Ändert sich der Status einer Aktivität am Harmony Hub, wird der
 *        passende 0_userdata.0-Schalter mit "ack: true" nachgezogen.
 *      - Durch "ack: true" entsteht keine Endlosschleife.
 *
 * Voraussetzungen in ioBroker:
 *   - Adapter "javascript" (Node.js)
 *   - Adapter "harmony.0" mit Hub-Name "Harmony_Wozi"
 *   - Adapter "iot.0" (für die Verknüpfung der erzeugten 0_userdata.0-States)
 */

// ============================================================================
// 1. KONFIGURATION
//    Hier kannst du Namen, Pfade und Zeitwerte bei Bedarf einfach anpassen.
// ============================================================================

const CONFIG = {
  // Pfad zu den Aktivitäten deines Harmony Hubs im Objektbaum
  harmonyActivitiesPrefix: "harmony.0.Harmony_Wozi.activities",

  // Ziel-Ordner für die Sprachsteuerungs-Schalter unter 0_userdata.0
  userdataPrefix: "0_userdata.0.Sprachsteuerung.Harmony",

  // Entprellzeit in Millisekunden: Verhindert, dass doppelt gesendete
  // Sprachbefehle innerhalb kurzer Zeit mehrfach an den Hub gehen.
  debounceMs: 2000,

  // Wenn der Harmony Hub gerade umschaltet (currentStatus 1 = startet oder
  // 3 = stoppt), wartet das Skript diese Zeit und versucht es erneut.
  hubBusyRetryMs: 3000,

  // Maximale Anzahl an Wiederholungsversuchen, falls der Hub beschäftigt ist
  // (5 Versuche x 3 Sekunden = maximal 15 Sekunden Wartezeit).
  maxHubBusyRetries: 5,

  // Ausführliche Log-Ausgaben im ioBroker-Log (zum Testen auf true lassen,
  // im stabilen Dauerbetrieb auf false)
  debugLog: false,

  // Delay (ms) after a Harmony activity reaches status 2 (running) before sending
  // any optional follow-up device commands (e.g. waking Google Media Player)
  onStartCommandDelayMs: 1000,

  // Liste aller Harmony-Aktivitäten, die per Sprache steuerbar sein sollen.
  // - harmonyName:     Exakter State-Name unter harmony.0.Harmony_Wozi.activities
  // - userdataName:    State-Name unter 0_userdata.0.Sprachsteuerung.Harmony
  // - displayName:     Lesbarer Name im ioBroker-Objektbaum
  // - onStartCommands: Optional list of Harmony button state IDs triggered once the activity is running
  activities: [
    { harmonyName: "Bluray", userdataName: "Bluray", displayName: "Bluray" },
    {
      harmonyName: "Chromecast_Musik",
      userdataName: "Chromecast_Musik",
      displayName: "Chromecast Musik",
    },
    {
      harmonyName: "Chromecast_Video",
      userdataName: "Chromecast_Video",
      displayName: "Chromecast Video",
      onStartCommands: ["harmony.0.Harmony_Wozi.Google-Media_Player.PowerOn"],
    },
    { harmonyName: "Online_Music", userdataName: "Online_Music", displayName: "Online Musik" },
    {
      harmonyName: "Plattenspieler",
      userdataName: "Plattenspieler",
      displayName: "Plattenspieler",
    },
    { harmonyName: "SAT_TV", userdataName: "SAT_TV", displayName: "SAT TV" },
  ],
};

// ============================================================================
// 2. INTERNE ZUSTANDSVERWALTUNG (Timer & Entprell-Zeitstempel)
// ============================================================================

// Merkt sich pro Aktivität den Zeitstempel des letzten Sprachbefehls
const lastCommandTimestamps = new Map();

// Merkt sich pro Aktivität einen eventuell laufenden Wiederholungs-Timer, falls der Hub
// gerade beschäftigt war. So kann ein neuer Befehl derselben Aktivität einen alten
// Wartevorgang sauber abbrechen, ohne andere Aktivitäten zu beeinflussen.
const pendingHubRetryTimers = new Map();

// Tracks delayed follow-up command timers per activity for clean onStop() teardown
const pendingStartCommandTimers = new Map();

// Vollständige IDs der zentralen Hub-Status-Datenpunkte
const HUB_CURRENT_STATUS_ID = `${CONFIG.harmonyActivitiesPrefix}.currentStatus`;
const HUB_CURRENT_ACTIVITY_ID = `${CONFIG.harmonyActivitiesPrefix}.currentActivity`;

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
    console.log(`[Harmony-Sprache] ${message}`);
  }
}

/**
 * Liefert alle relevanten Objekt-IDs für eine konfigurierte Aktivität zurück.
 *
 * @param {{ harmonyName: string, userdataName: string, displayName: string }} activity
 * @returns {{ userdataId: string, harmonyLevelId: string, harmonyControlId: string }}
 */
function getActivityIds(activity) {
  return {
    userdataId: `${CONFIG.userdataPrefix}.${activity.userdataName}`,
    harmonyLevelId: `${CONFIG.harmonyActivitiesPrefix}.${activity.harmonyName}`,
    harmonyControlId: `${CONFIG.harmonyActivitiesPrefix}.${activity.harmonyName}-control`,
  };
}

/**
 * Interpretiert den numerischen Harmony-Aktivitätsstatus (role: "level").
 * Im harmony-Adapter bedeuten die Werte:
 *   0 = stopped (aus)
 *   1 = starting (startet gerade)
 *   2 = running (läuft)
 *   3 = stopping (fährt gerade herunter)
 *
 * @param {number|string|null|undefined} levelValue - Aktueller Wert des Harmony-States.
 * @returns {boolean} true, wenn die Aktivität startet oder läuft; sonst false.
 */
function isActivityActive(levelValue) {
  const numericStatus = Number(levelValue);
  return numericStatus === 1 || numericStatus === 2;
}

/**
 * Prüft, ob der Harmony Hub gerade mitten in einem Umschaltvorgang steckt.
 * currentStatus: 1 = startet eine Aktion, 3 = beendet eine Aktion.
 *
 * @returns {boolean} true, wenn der Hub gerade beschäftigt ist.
 */
function isHubBusy() {
  if (!existsState(HUB_CURRENT_STATUS_ID)) {
    return false;
  }
  const statusState = getState(HUB_CURRENT_STATUS_ID);
  if (!statusState || statusState.val === null || statusState.val === undefined) {
    return false;
  }
  const numericStatus = Number(statusState.val);
  return numericStatus === 1 || numericStatus === 3;
}

/**
 * Bricht einen eventuell noch wartenden Wiederholungs-Timer ab.
 *
 * @param {string} [harmonyName] - Optionaler Aktivitätsname; ohne Angabe werden alle Timer gelöscht.
 */
function clearPendingRetryTimer(harmonyName) {
  if (harmonyName) {
    if (pendingHubRetryTimers.has(harmonyName)) {
      clearTimeout(pendingHubRetryTimers.get(harmonyName));
      pendingHubRetryTimers.delete(harmonyName);
    }
    return;
  }

  for (const timer of pendingHubRetryTimers.values()) {
    clearTimeout(timer);
  }
  pendingHubRetryTimers.clear();
}

/**
 * Synchronisiert den 0_userdata.0-Schalter einer einzelnen Aktivität anhand
 * des aktuellen Zustands im harmony.0-Adapter.
 * Schreibt immer mit ack = true, damit kein neuer Sprachbefehl ausgelöst wird.
 *
 * @param {{ harmonyName: string, userdataName: string, displayName: string }} activity
 */
function syncUserdataFromHarmony(activity) {
  const { userdataId, harmonyLevelId } = getActivityIds(activity);

  // Sicherheitscheck: Existieren beide States überhaupt?
  if (!existsState(harmonyLevelId)) {
    console.warn(`[Harmony-Sprache] Harmony-Status-State nicht gefunden: ${harmonyLevelId}`);
    return;
  }
  if (!existsState(userdataId)) {
    console.warn(`[Harmony-Sprache] Userdata-State nicht gefunden: ${userdataId}`);
    return;
  }

  const harmonyState = getState(harmonyLevelId);
  const shouldBeOn = harmonyState ? isActivityActive(harmonyState.val) : false;

  const currentUserState = getState(userdataId);
  const currentVal = currentUserState ? Boolean(currentUserState.val) : null;
  const currentAck = currentUserState ? Boolean(currentUserState.ack) : false;

  // Nur schreiben, wenn sich der Wert geändert hat oder der State noch
  // unbestätigt (ack: false) war. Das hält das System ruhig und sauber.
  if (currentVal !== shouldBeOn || !currentAck) {
    logDebug(
      `Sync -> ${userdataId} = ${shouldBeOn} (ack: true) [Harmony-Level: ${harmonyState ? harmonyState.val : "unbekannt"}]`,
    );
    setState(userdataId, shouldBeOn, true);
  }
}

/**
 * Führt einen Schaltbefehl (An oder Aus) auf dem Harmony Hub aus.
 * Beachtet dabei:
 *   - Existenzprüfung der Ziel-States (existsState)
 *   - Warten/Wiederholen, falls der Hub gerade noch umschaltet
 *   - Schutz beim Ausschalten: Schaltet nur aus, wenn diese Aktivität auch
 *     wirklich aktiv ist (verhindert versehentliches Abschalten anderer Aktionen).
 *
 * @param {{ harmonyName: string, userdataName: string, displayName: string }} activity
 * @param {boolean} turnOn - true zum Starten, false zum Beenden (PowerOff).
 * @param {number} [attempt=0] - Aktueller Wiederholungsversuch bei beschäftigtem Hub.
 */
function executeHarmonyCommand(activity, turnOn, attempt = 0) {
  const { userdataId, harmonyLevelId, harmonyControlId } = getActivityIds(activity);

  // Vor jedem Schreibvorgang prüfen, ob der Steuer-State im harmony-Adapter existiert
  if (!existsState(harmonyControlId)) {
    console.error(`[Harmony-Sprache] Fehler: Steuer-State existiert nicht: ${harmonyControlId}`);
    return;
  }

  // Falls der Hub gerade noch eine andere Aktion startet oder stoppt, kurz warten
  if (isHubBusy()) {
    if (attempt < CONFIG.maxHubBusyRetries) {
      logDebug(
        `Hub schaltet gerade um (currentStatus busy). Versuche "${activity.displayName}" (${turnOn ? "AN" : "AUS"}) in ${CONFIG.hubBusyRetryMs} ms erneut (Versuch ${attempt + 1}/${CONFIG.maxHubBusyRetries})...`,
      );
      clearPendingRetryTimer(activity.harmonyName);
      const retryTimer = setTimeout(() => {
        pendingHubRetryTimers.delete(activity.harmonyName);
        executeHarmonyCommand(activity, turnOn, attempt + 1);
      }, CONFIG.hubBusyRetryMs);
      pendingHubRetryTimers.set(activity.harmonyName, retryTimer);
    } else {
      console.warn(
        `[Harmony-Sprache] Abbruch: Hub war auch nach ${CONFIG.maxHubBusyRetries} Versuchen noch beschäftigt. Befehl für "${activity.displayName}" verworfen.`,
      );
      // Userdata-State wieder auf den tatsächlichen Hub-Zustand zurücksetzen
      syncUserdataFromHarmony(activity);
    }
    return;
  }

  // Aktuellen Status dieser Aktivität prüfen
  const harmonyLevelState = existsState(harmonyLevelId) ? getState(harmonyLevelId) : null;
  const currentlyActive = harmonyLevelState ? isActivityActive(harmonyLevelState.val) : false;

  if (turnOn) {
    // --- EINSCHALTEN ---
    if (currentlyActive) {
      // Aktivität läuft bereits -> nur noch sauber bestätigen (ack: true)
      logDebug(`"${activity.displayName}" läuft bereits. Bestätige Schalter mit ack: true.`);
      setState(userdataId, true, true);
      return;
    }

    logDebug(`Starte Harmony-Aktivität "${activity.displayName}" über ${harmonyControlId} = true`);
    // ack: false ist beim Senden eines Befehls an einen fremden Adapter Pflicht!
    setState(harmonyControlId, true, false);
  } else {
    // --- AUSSCHALTEN (PowerOff) ---
    if (!currentlyActive) {
      // Diese Aktivität lief gar nicht -> nichts am Hub ausschalten,
      // damit keine andere laufende Aktivität versehentlich beendet wird.
      const currentAct = existsState(HUB_CURRENT_ACTIVITY_ID)
        ? getState(HUB_CURRENT_ACTIVITY_ID)?.val
        : "unbekannt";
      logDebug(
        `"${activity.displayName}" war gar nicht aktiv (aktiv ist: "${currentAct}"). Kein PowerOff gesendet, bestätige Schalter mit false.`,
      );
      setState(userdataId, false, true);
      return;
    }

    logDebug(
      `Beende Harmony-Aktivität "${activity.displayName}" (PowerOff) über ${harmonyControlId} = false`,
    );
    // Im harmony-Adapter löst das Setzen von "<Aktion>-control" auf false ein PowerOff aus.
    setState(harmonyControlId, false, false);
  }
}

// ============================================================================
// 4. EVENT-LISTENER REGISTRIEREN (Bidirektionale Synchronisation)
// ============================================================================

/**
 * Registriert für jede konfigurierte Aktivität beide Überwachungsrichtungen:
 *   - Richtung A: Sprachbefehl / User-Eingabe auf 0_userdata.0 (ack: false)
 *   - Richtung B: Statusänderung vom Harmony Hub (harmony.0)
 */
function registerListeners() {
  for (const activity of CONFIG.activities) {
    const { userdataId, harmonyLevelId } = getActivityIds(activity);

    // --------------------------------------------------------------------
    // Richtung A: Sprachbefehl über iot.0 / Google Assistant (ack: false)
    // --------------------------------------------------------------------
    on({ id: userdataId, ack: false, change: "any" }, (obj) => {
      try {
        const now = Date.now();
        const lastTs = lastCommandTimestamps.get(userdataId) || 0;

        // Entprellung: Doppel-Trigger innerhalb der Sperrzeit ignorieren,
        // aber State trotzdem sauber bestätigen (ack: true), damit iot.0 nicht erneut sendet.
        if (now - lastTs < CONFIG.debounceMs) {
          logDebug(
            `Befehl für "${activity.displayName}" entprellt (${now - lastTs} ms seit letztem Befehl).`,
          );
          syncUserdataFromHarmony(activity);
          return;
        }
        lastCommandTimestamps.set(userdataId, now);

        // Laufenden Wartetimer eines älteren Befehls dieser Aktivität abbrechen, da der
        // neueste Sprachbefehl Vorrang hat.
        clearPendingRetryTimer(activity.harmonyName);

        const desiredState = Boolean(obj.state.val);
        logDebug(
          `Sprachbefehl empfangen: "${activity.displayName}" -> ${desiredState ? "AN" : "AUS"}`,
        );

        // Immediately acknowledge userdata switch so iot.0 / Google Home does not retry
        // while Harmony is busy or transitioning
        setState(userdataId, desiredState, true);

        executeHarmonyCommand(activity, desiredState, 0);
      } catch (err) {
        console.error(
          `[Harmony-Sprache] Fehler im Sprachbefehl-Handler für "${activity.displayName}": ${err}`,
        );
      }
    });

    // --------------------------------------------------------------------
    // Richtung B: Status-Rückmeldung vom Harmony Hub (Fernbedienung / VIS)
    // --------------------------------------------------------------------
    if (existsState(harmonyLevelId)) {
      on({ id: harmonyLevelId, change: "ne" }, (obj) => {
        try {
          syncUserdataFromHarmony(activity);

          // Optional follow-up device commands once the activity reaches status 2 (running)
          if (activity.onStartCommands?.length) {
            const level = Number(obj.state?.val);
            if (pendingStartCommandTimers.has(activity.harmonyName)) {
              clearTimeout(pendingStartCommandTimers.get(activity.harmonyName));
              pendingStartCommandTimers.delete(activity.harmonyName);
            }

            if (level === 2) {
              const timer = setTimeout(() => {
                pendingStartCommandTimers.delete(activity.harmonyName);
                if (Number(getState(harmonyLevelId)?.val) !== 2) return;

                for (const cmdId of activity.onStartCommands) {
                  if (existsState(cmdId)) {
                    logDebug(
                      `Activity "${activity.displayName}" running -> triggering ${cmdId} = 250`,
                    );
                    // ioBroker.harmony device button states expect a press duration in ms (number)
                    setState(cmdId, 250, false);
                  } else {
                    console.warn(`[Harmony-Sprache] Follow-up command state not found: ${cmdId}`);
                  }
                }
              }, CONFIG.onStartCommandDelayMs);
              pendingStartCommandTimers.set(activity.harmonyName, timer);
            }
          }
        } catch (err) {
          console.error(`[Harmony-Sprache] Fehler beim Sync von "${activity.displayName}": ${err}`);
        }
      });
    } else {
      console.warn(
        `[Harmony-Sprache] Warnung: Harmony-State "${harmonyLevelId}" existiert nicht. Status-Rückmeldung für "${activity.displayName}" nicht aktiv.`,
      );
    }
  }

  console.log(
    `[Harmony-Sprache] Event-Listener für ${CONFIG.activities.length} Aktivitäten erfolgreich registriert.`,
  );
}

// ============================================================================
// 5. INITIALISIERUNG & SAUBERES AUFRÄUMEN
// ============================================================================

/**
 * Legt beim Skriptstart alle benötigten Datenpunkte unter 0_userdata.0 an,
 * synchronisiert ihren Startzustand mit dem Harmony Hub und aktiviert danach
 * die Event-Listener.
 */
async function init() {
  try {
    console.log("[Harmony-Sprache] Starte Initialisierung...");

    for (const activity of CONFIG.activities) {
      const { userdataId } = getActivityIds(activity);

      // Datenpunkt anlegen, falls noch nicht vorhanden (forceCreation = false)
      await createStateAsync(userdataId, false, false, {
        name: `Sprachsteuerung Harmony: ${activity.displayName}`,
        desc: `Schalter für Google Assistant (iot.0) zum Starten/Beenden von ${activity.displayName}`,
        type: "boolean",
        role: "switch",
        read: true,
        write: true,
        def: false,
      });

      // Startzustand direkt vom Harmony Hub übernehmen (ack: true)
      syncUserdataFromHarmony(activity);
    }

    // Erst nach dem Anlegen und ersten Sync die Listener scharfschalten
    registerListeners();

    console.log("[Harmony-Sprache] Initialisierung abgeschlossen. Bereit für Sprachbefehle!");
  } catch (err) {
    console.error(`[Harmony-Sprache] Kritischer Fehler bei der Initialisierung: ${err}`);
  }
}

// Beim Stoppen oder Neustarten des Skripts offene Timer sauber aufräumen
onStop((callback) => {
  clearPendingRetryTimer();
  for (const timer of pendingStartCommandTimers.values()) {
    clearTimeout(timer);
  }
  pendingStartCommandTimers.clear();
  console.log("[Harmony-Sprache] Skript gestoppt, Timer aufgeräumt.");
  callback();
}, 1000);

// Skript starten
init();
