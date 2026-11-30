/* eslint-env es2022 */
/**
 * =============================================================================
 * LICHTSTEUERUNG BAD OBEN v1.9.2
 * =============================================================================
 * ÄNDERUNG: Sicherheits-Ausschaltung auf 60 Minuten erhöht.
 * ÄNDERUNG: Vorwarn-Flackern auf 55 Minuten verschoben.
 * INFO: Alle Logs sind auskommentiert für einen sauberen ioBroker-Alltag.
 * =============================================================================
 */

// --- 1. KONFIGURATION ---
const ID_BWM = "alias.0.bad_oben.bwm.occupancy";
const ID_TUER = "alias.0.bad_oben.tuer.opened";
const ID_LUX = "alias.0.bad_oben.bwm.illuminance_raw";
const ID_BWM_ENABLE = "0_userdata.0.Licht.Bad_oben.BWM";
const ID_LICHT = "alias.0.bad_oben.licht.POWER";
// Lockout duration (ms) after door-triggered switch-off to prevent immediate BWM re-trigger
const TUER_SPERRZEIT_MS = 5000;
// Debounce window (ms) against reed-switch bounce right after door-triggered switch-off
const TUER_ENTPRELL_MS = 1000;
// Window (ms) covering Aqara PIR blind time (120s) + buffer where lux may still be stale
const AQARA_BLINDZEIT_MS = 150000;

let timeoutAusschalten = null;
let timeoutVorwarnung = null;
let timeoutVorwarnungReset = null;
let timeoutGedenkpause = null;
let sperreBis = 0;
let letztesTuerAus = 0;

// --- 2. FUNKTIONEN ---

function lichtAn() {
  if (Date.now() < sperreBis) return;

  if (getState(ID_LICHT)?.val === false) {
    setState(ID_LICHT, true);
    // console.log("[Bad Oben] Licht AN (BWM-Trigger)");
  }

  // Bestehende Timer bei jeder neuen Bewegung zurücksetzen
  if (timeoutAusschalten) clearTimeout(timeoutAusschalten);
  if (timeoutVorwarnung) clearTimeout(timeoutVorwarnung);
  if (timeoutVorwarnungReset) clearTimeout(timeoutVorwarnungReset);

  // VORWARNUNG: Nach 55 Minuten (3.300.000 ms) kurzes Flackern
  timeoutVorwarnung = setTimeout(() => {
    if (getState(ID_LICHT)?.val) {
      setState(ID_LICHT, false);
      timeoutVorwarnungReset = setTimeout(() => {
        timeoutVorwarnungReset = null;
        if (timeoutAusschalten) setState(ID_LICHT, true);
      }, 500);
    }
  }, 3300000);

  // DEFINITIVES AUS: Nach 60 Minuten (3.600.000 ms)
  timeoutAusschalten = setTimeout(() => {
    lichtAus();
  }, 3600000);
}

function lichtAus() {
  setState(ID_LICHT, false);
  if (timeoutGedenkpause) {
    clearTimeout(timeoutGedenkpause);
    timeoutGedenkpause = null;
  }
  if (timeoutAusschalten) {
    clearTimeout(timeoutAusschalten);
    timeoutAusschalten = null;
  }
  if (timeoutVorwarnung) {
    clearTimeout(timeoutVorwarnung);
    timeoutVorwarnung = null;
  }
  if (timeoutVorwarnungReset) {
    clearTimeout(timeoutVorwarnungReset);
    timeoutVorwarnungReset = null;
  }
  // console.log("[Bad Oben] Licht AUS");
}

// --- 3. TRIGGER ---

on({ id: ID_BWM, change: "any" }, (obj) => {
  if (timeoutGedenkpause) clearTimeout(timeoutGedenkpause);

  if (!obj.state) return; // Sicherheitscheck

  const neueBewegung = !obj.oldState?.val;

  timeoutGedenkpause = setTimeout(() => {
    timeoutGedenkpause = null;
    if (Date.now() < sperreBis) return;

    const occupancy = !!obj.state.val;
    const lux = getState(ID_LUX)?.val;
    const istDunkel = lux <= 15;
    const bwmAktiv = getState(ID_BWM_ENABLE)?.val;
    const lichtIstAn = Boolean(getState(ID_LICHT)?.val);

    // Only turn light on for a fresh motion edge (false -> true); allow any update to extend timers while already on
    if (occupancy && istDunkel && bwmAktiv && (lichtIstAn || neueBewegung)) {
      lichtAn();
    }
  }, 50);
});

on({ id: ID_TUER, change: "ne" }, (obj) => {
  if (!obj.state?.val) return; // Nur reagieren, wenn Tür offen (true)

  const lichtWarAn = Boolean(getState(ID_LICHT)?.val);

  if (lichtWarAn) {
    // Activate timestamp-based lockout before switching off to block residual BWM triggers
    const jetzt = Date.now();
    sperreBis = jetzt + TUER_SPERRZEIT_MS;
    letztesTuerAus = jetzt;
    lichtAus();
    // console.log("[Bad Oben] Verlassen erkannt: Licht AUS & Sperre aktiv.");
  } else {
    // Door opened while light is off -> entering the bathroom
    const seitTuerAus = Date.now() - letztesTuerAus;
    if (seitTuerAus < TUER_ENTPRELL_MS) return;

    const bwmAktiv = Boolean(getState(ID_BWM_ENABLE)?.val);
    const istDunkel = getState(ID_LUX)?.val <= 15;
    const inAqaraBlindzeit = letztesTuerAus > 0 && seitTuerAus <= AQARA_BLINDZEIT_MS;

    // Turn light on immediately if dark, or bypass stale lux during Aqara PIR blind time
    if (bwmAktiv && (istDunkel || inAqaraBlindzeit)) {
      sperreBis = 0;
      lichtAn();
    }
  }
});

// Clean up all active timers when the script is stopped or restarted
onStop((callback) => {
  if (timeoutGedenkpause) clearTimeout(timeoutGedenkpause);
  if (timeoutAusschalten) clearTimeout(timeoutAusschalten);
  if (timeoutVorwarnung) clearTimeout(timeoutVorwarnung);
  if (timeoutVorwarnungReset) clearTimeout(timeoutVorwarnungReset);
  callback();
});
