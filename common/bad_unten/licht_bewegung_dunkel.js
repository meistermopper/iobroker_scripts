/* eslint-env es2022 */
/**
 * Name:   Lighting Control Downstairs Bathroom (Motion, Door & Time of Day)
 * Purpose:
 * Controls mirror light (Hue) and ceiling spots (Sonoff) in the downstairs bathroom
 * based on motion, door contact, illuminance, astro twilight, time of day, and weekday.
 *
 * Behavior:
 * 1. MOTION SENSOR (BWM):
 *    - Turns on the time-/weekday-dependent light scene only on a fresh motion edge
 *      (false -> true) when dark (lux <= 15), enabled, and outside the 5s door lockout.
 *    - While the light is already on, any motion update resets the pre-warning (25 min)
 *      and auto-off (30 min) timers.
 *
 * 2. DOOR CONTACT (WASP-IN-A-BOX):
 *    - Opening the door while the light is ON switches all lights off immediately and
 *      activates a 5s BWM lockout to block residual motion triggers.
 *    - Opening the door while the light is OFF (after 1s reed-switch debounce) turns
 *      the light on immediately when enabled and either dark (lux <= 15), outside
 *      daylight (night +/- 30 min twilight), or within the 150s Aqara PIR blind-time window.
 *    - Closing the door while the light is ON upgrades the active auto-off timer from
 *      the short open-door timeout (5 min) to the long closed-door timeout (30 min).
 *
 * 3. PRE-WARNING & AUTO-OFF:
 *    - Door CLOSED: pre-warning after 25 min (dims mirror light to 10% for 5s), off after 30 min.
 *    - Door OPEN: pre-warning after 4 min, off after 5 min (handles forgotten open doors).
 */

// --- 1. KONFIGURATION: DATENPUNKTE & VARIABLEN ---

// IDs der Sensoren und Aktoren
const ID_BWM = "alias.0.bad_unten.bwm.occupancy"; // Bewegungsmelder (true/false)
const ID_TUER = "alias.0.bad_unten.tuer.opened"; // Türsensor (true/false)
const ID_LUX = "alias.0.bad_unten.bwm.illuminance_raw"; // Helligkeitssensor (numerischer Wert)
const ID_BWM_ENABLE = "0_userdata.0.Licht.Bad_unten.BWM"; // Schalter, um diese Automatik global zu (de-)aktivieren

// IDs der Leuchtmittel (Hue & Sonoff)
const HUE_ON = "alias.0.bad_unten.licht.spiegel.on"; // An/Aus-Status der Spiegelleuchte
const HUE_LEVEL = "alias.0.bad_unten.licht.spiegel.level"; // Helligkeitslevel (Prozent)
const HUE_BRI = "alias.0.bad_unten.licht.spiegel.bri"; // Helligkeit (absoluter Wert 0-254)
const HUE_CT = "alias.0.bad_unten.licht.spiegel.ct"; // Farbtemperatur (Kelvin)
const SONOFF_PWR = "alias.0.bad_unten.licht.spots.POWER"; // An/Aus-Status der Decken-Spots

// Lockout duration (ms) after door-triggered switch-off to prevent immediate BWM re-trigger
const TUER_SPERRZEIT_MS = 5000;
// Debounce window (ms) against reed-switch bounce right after door-triggered switch-off
const TUER_ENTPRELL_MS = 1000;
// Window (ms) covering Aqara PIR blind time (120s) + buffer where lux may still be stale
const AQARA_BLINDZEIT_MS = 150000;
// Wasp-in-a-Box timeouts: short while door is open, long while door is closed
const TIMER_TUER_AUF_VORWARNUNG_MS = 4 * 60 * 1000; // 4 minutes
const TIMER_TUER_AUF_AUS_MS = 5 * 60 * 1000; // 5 minutes
const TIMER_TUER_ZU_VORWARNUNG_MS = 25 * 60 * 1000; // 25 minutes
const TIMER_TUER_ZU_AUS_MS = 30 * 60 * 1000; // 30 minutes

// Globale Variablen zur Verwaltung der Timer
let timeoutAusschalten = null; // Speichert den Timer für die endgültige Abschaltung
let timeoutVorwarnung = null; // Speichert den Timer für die Dimm-Vorwarnung
let timeoutVorwarnungReset = null; // Stores the 5s restore timer after pre-warning dimming
let timeoutGedenkpause = null; // Speichert einen kurzen Timer, um Sensor-"Flackern" zu entprellen
let sperreBis = 0; // Timestamp until which BWM turn-on is locked after door-triggered off
let letztesTuerAus = 0; // Timestamp of last door-triggered switch-off

// --- 2. FUNKTIONEN ---

/**
 * Hilfsfunktion, die prüft, ob heute ein Arbeitstag (Montag-Freitag) ist.
 * @returns {boolean} True, wenn Mo-Fr, sonst false.
 */
function istArbeitstag() {
  const d = new Date().getDay(); // Gibt den Wochentag als Zahl (0=So, 1=Mo, ..., 6=Sa)
  return d >= 1 && d <= 5;
}

/**
 * Checks whether it is dark outside (night or within 30 minutes of sunrise/sunset).
 * Used as a fallback for the door trigger when Aqara's illuminance value is stale.
 * @returns {boolean} True during night/twilight, otherwise false.
 */
function istDraussenDunkel() {
  if (!isAstroDay()) return true;
  const jetzt = Date.now();
  const sunrise = getAstroDate("sunrise");
  const sunset = getAstroDate("sunset");
  const bufferMs = 30 * 60 * 1000;
  if (sunrise && jetzt < sunrise.getTime() + bufferMs) return true;
  if (sunset && jetzt > sunset.getTime() - bufferMs) return true;
  return false;
}

/**
 * Starts or resets pre-warning and auto-off timers based on current door state.
 * Uses short timeouts (4/5 min) while the door is open and long timeouts (25/30 min) when closed.
 */
function starteAusschaltTimer() {
  const tuerOffen = Boolean(getState(ID_TUER)?.val);
  const vorwarnungMs = tuerOffen ? TIMER_TUER_AUF_VORWARNUNG_MS : TIMER_TUER_ZU_VORWARNUNG_MS;
  const ausMs = tuerOffen ? TIMER_TUER_AUF_AUS_MS : TIMER_TUER_ZU_AUS_MS;

  if (timeoutAusschalten) clearTimeout(timeoutAusschalten);
  if (timeoutVorwarnung) clearTimeout(timeoutVorwarnung);
  if (timeoutVorwarnungReset) clearTimeout(timeoutVorwarnungReset);

  // Pre-warning: dim mirror light briefly to 10% for 5s
  timeoutVorwarnung = setTimeout(() => {
    if (getState(HUE_ON)?.val) {
      const alterBri = getState(HUE_BRI)?.val;
      setState(HUE_BRI, 10);
      //console.log("[Bad Unten] Vorwarnung: Dimme auf 10%");

      timeoutVorwarnungReset = setTimeout(() => {
        timeoutVorwarnungReset = null;
        if (timeoutAusschalten) setState(HUE_BRI, alterBri);
      }, 5000);
    }
  }, vorwarnungMs);

  // Definitive switch-off
  timeoutAusschalten = setTimeout(() => {
    lichtAus();
  }, ausMs);
}

async function lichtAn() {
  if (Date.now() < sperreBis) return;

  const _jetzt = new Date();
  let bri = 30;
  let ct = 2700;
  let sonoffAn = false;

  // Zeitsteuerung Logik (wie gehabt)
  if (istArbeitstag() && compareTime("06:00", "10:00", "between")) {
    bri = 100;
    ct = 6494;
    sonoffAn = true;
  } else if (!istArbeitstag() && compareTime("08:00", "10:00", "between")) {
    bri = 100;
    ct = 6494;
    sonoffAn = true;
  } else if (compareTime("10:00", "21:00", "between")) {
    sonoffAn = true;
    bri = 0;
  }

  // Aktuelle Werte setzen
  if (bri > 0) {
    setState(HUE_LEVEL, 31);
    setStateDelayed(HUE_BRI, bri, 50, false);
    setStateDelayed(HUE_CT, ct, 50, false);
  }
  if (sonoffAn) setState(SONOFF_PWR, true);

  starteAusschaltTimer();
}

function lichtAus() {
  setState(HUE_ON, false);
  setState(SONOFF_PWR, false);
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
  //console.log("[Bad Unten] Licht komplett aus");
}

// --- Trigger ---

async function initStates() {
  try {
    await createStateAsync(ID_BWM_ENABLE, true, false, {
      name: "Bad unten Bewegungsmelder Automatik",
      type: "boolean",
      role: "switch",
      read: true,
      write: true,
      def: true,
    });
  } catch (err) {
    console.error(`[Bad Unten Licht] Initialization failed: ${err}`);
  }
}

initStates();

on({ id: ID_BWM, change: "any" }, (obj) => {
  if (timeoutGedenkpause) clearTimeout(timeoutGedenkpause);

  if (!obj.state) return;

  const neueBewegung = !obj.oldState?.val;

  timeoutGedenkpause = setTimeout(() => {
    timeoutGedenkpause = null;
    if (Date.now() < sperreBis) return;

    const occupancy = !!obj.state.val;
    const istDunkel = getState(ID_LUX)?.val <= 15;
    const bwmAktiv = getState(ID_BWM_ENABLE)?.val;
    const lichtIstAn = Boolean(getState(HUE_ON)?.val || getState(SONOFF_PWR)?.val);

    // Only turn light on for a fresh motion edge (false -> true); allow any update to extend timers while already on
    if (occupancy && istDunkel && bwmAktiv && (lichtIstAn || neueBewegung)) {
      lichtAn();
    }
  }, 50); // Der 50ms Hardware-Delay
});

on({ id: ID_TUER, change: "ne" }, (obj) => {
  const lichtWarAn = Boolean(getState(HUE_ON)?.val || getState(SONOFF_PWR)?.val);

  // Door closed while light is on -> upgrade short open-door timer to long closed-door timer
  if (!obj.state?.val) {
    if (lichtWarAn || timeoutAusschalten) {
      starteAusschaltTimer();
    }
    return;
  }

  if (lichtWarAn) {
    // Activate timestamp-based lockout before switching off to block residual BWM triggers
    const jetzt = Date.now();
    sperreBis = jetzt + TUER_SPERRZEIT_MS;
    letztesTuerAus = jetzt;
    lichtAus();
  } else {
    // Door opened while light is off -> entering the bathroom
    const seitTuerAus = Date.now() - letztesTuerAus;
    if (seitTuerAus < TUER_ENTPRELL_MS) return;

    const bwmAktiv = Boolean(getState(ID_BWM_ENABLE)?.val);
    const istDunkel = getState(ID_LUX)?.val <= 15;
    const inAqaraBlindzeit = letztesTuerAus > 0 && seitTuerAus <= AQARA_BLINDZEIT_MS;

    // Turn light on immediately if dark, during night/twilight, or within Aqara PIR blind time
    if (bwmAktiv && (istDunkel || inAqaraBlindzeit || istDraussenDunkel())) {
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
