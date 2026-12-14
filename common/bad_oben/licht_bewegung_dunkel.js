/* eslint-env es2022 */
/**
 * Name:   Lighting Control Upstairs Bathroom (Motion & Door)
 * Purpose:
 * Controls the upstairs bathroom light based on motion, door contact, illuminance,
 * and astro twilight, including pre-warning flicker (55 min) and safety auto-off (60 min).
 *
 * Behavior:
 * 1. MOTION SENSOR (BWM):
 *    - Turns on the light only on a fresh motion edge (false -> true) when dark
 *      (lux <= 15), enabled, and outside the 5s door lockout.
 *    - While the light is already on, any motion update resets the pre-warning (55 min)
 *      and auto-off (60 min) timers.
 *
 * 2. DOOR CONTACT (WASP-IN-A-BOX):
 *    - Opening the door while the light is ON switches the light off immediately and
 *      activates a 5s BWM lockout to block residual motion triggers.
 *    - Opening the door while the light is OFF (after 1s reed-switch debounce) turns
 *      the light on immediately when enabled and either dark (lux <= 15), outside
 *      daylight (night +/- 30 min twilight), or within the 150s Aqara PIR blind-time window.
 *    - Closing the door while the light is ON upgrades the active auto-off timer from
 *      the short open-door timeout (5 min) to the long closed-door timeout (60 min).
 *
 * 3. PRE-WARNING & AUTO-OFF:
 *    - Door CLOSED: brief 500ms off/on flicker after 55 min, off after 60 min.
 *    - Door OPEN: brief 500ms off/on flicker after 4 min, off after 5 min (handles forgotten open doors).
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
// Wasp-in-a-Box timeouts: short while door is open, long while door is closed
const TIMER_TUER_AUF_VORWARNUNG_MS = 4 * 60 * 1000; // 4 minutes
const TIMER_TUER_AUF_AUS_MS = 5 * 60 * 1000; // 5 minutes
const TIMER_TUER_ZU_VORWARNUNG_MS = 55 * 60 * 1000; // 55 minutes
const TIMER_TUER_ZU_AUS_MS = 60 * 60 * 1000; // 60 minutes

let timeoutAusschalten = null;
let timeoutVorwarnung = null;
let timeoutVorwarnungReset = null;
let timeoutGedenkpause = null;
let sperreBis = 0;
let letztesTuerAus = 0;

// --- 2. FUNKTIONEN ---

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
 * Uses short timeouts (4/5 min) while the door is open and long timeouts (55/60 min) when closed.
 */
function starteAusschaltTimer() {
  const tuerOffen = Boolean(getState(ID_TUER)?.val);
  const vorwarnungMs = tuerOffen ? TIMER_TUER_AUF_VORWARNUNG_MS : TIMER_TUER_ZU_VORWARNUNG_MS;
  const ausMs = tuerOffen ? TIMER_TUER_AUF_AUS_MS : TIMER_TUER_ZU_AUS_MS;

  if (timeoutAusschalten) clearTimeout(timeoutAusschalten);
  if (timeoutVorwarnung) clearTimeout(timeoutVorwarnung);
  if (timeoutVorwarnungReset) clearTimeout(timeoutVorwarnungReset);

  // Pre-warning: brief 500ms flicker
  timeoutVorwarnung = setTimeout(() => {
    if (getState(ID_LICHT)?.val) {
      setState(ID_LICHT, false);
      timeoutVorwarnungReset = setTimeout(() => {
        timeoutVorwarnungReset = null;
        if (timeoutAusschalten) setState(ID_LICHT, true);
      }, 500);
    }
  }, vorwarnungMs);

  // Definitive switch-off
  timeoutAusschalten = setTimeout(() => {
    lichtAus();
  }, ausMs);
}

function lichtAn() {
  if (Date.now() < sperreBis) return;

  if (getState(ID_LICHT)?.val === false) {
    setState(ID_LICHT, true);
    // console.log("[Bad Oben] Licht AN (BWM-Trigger)");
  }

  starteAusschaltTimer();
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

async function initStates() {
  try {
    await createStateAsync(ID_BWM_ENABLE, true, false, {
      name: "Bad oben Bewegungsmelder Automatik",
      type: "boolean",
      role: "switch",
      read: true,
      write: true,
      def: true,
    });
  } catch (err) {
    console.error(`[Bad Oben Licht] Initialization failed: ${err}`);
  }
}

initStates();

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
  const lichtWarAn = Boolean(getState(ID_LICHT)?.val);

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
    // console.log("[Bad Oben] Verlassen erkannt: Licht AUS & Sperre aktiv.");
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
