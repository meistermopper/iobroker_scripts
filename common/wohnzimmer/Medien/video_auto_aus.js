/* eslint-env es2022 */
/**
 * Name:   Nightly Auto-Off for Living Room Media (Harmony & Marantz)
 * Purpose:
 * Automatically powers off forgotten Harmony activities (and standalone Marantz
 * power) at night via `0_userdata.0.Sprachsteuerung.Harmony.*` so
 * `harmony-sprachsteuerung.js` and `samsung-tizen-sprachsteuerung.js` handle
 * clean shutdowns (including Samsung TV power-off).
 */

// --- KONFIGURATION ---
const HARMONY_LEVEL_PREFIX = "harmony.0.Harmony_Wozi.activities";
const HARMONY_SWITCH_PREFIX = "0_userdata.0.Sprachsteuerung.Harmony";
const ID_DENON_POWER = "denon.0.main.power";

const NIGHT_SHUTDOWN_ACTIVITIES = [
  "SAT_TV",
  "Bluray",
  "Chromecast_Video",
  "Online_Music",
  "Chromecast_Musik",
  "Plattenspieler",
];

// --- LOGIK ---

/**
 * Turns off a Harmony activity via its `0_userdata.0.Sprachsteuerung.Harmony.*` switch
 * if it is currently starting (1) or running (2).
 *
 * @param {string} activityName - Harmony activity name.
 * @returns {boolean} True if a shutdown was triggered.
 */
function turnOffActivityIfRunning(activityName) {
  const levelId = `${HARMONY_LEVEL_PREFIX}.${activityName}`;
  const switchId = `${HARMONY_SWITCH_PREFIX}.${activityName}`;
  if (!existsState(levelId) || !existsState(switchId)) return false;

  const level = Number(getState(levelId)?.val);
  if (level === 1 || level === 2) {
    setState(switchId, false, false);
    return true;
  }
  return false;
}

// --- ZEITPLÄNE ---

// Um Mitternacht: SAT-TV prüfen
schedule("0 0 * * *", () => {
  try {
    if (turnOffActivityIfRunning("SAT_TV")) {
      sendGlobalNotify(
        "+++📡 SAT activity wurde automatisch ausgeschaltet +++",
        "ioBroker Safety",
        5,
      );
    }
  } catch (err) {
    console.error(`[Media-AutoAus] Error in midnight SAT_TV check: ${err}`);
  }
});

// Um 03:01 Uhr: Alle noch laufenden Harmony-Aktivitäten sowie ggf. standalone Marantz abschalten
schedule("1 3 * * *", () => {
  try {
    const stoppedActivities = [];
    for (const activityName of NIGHT_SHUTDOWN_ACTIVITIES) {
      if (turnOffActivityIfRunning(activityName)) {
        stoppedActivities.push(activityName);
      }
    }

    if (stoppedActivities.length > 0) {
      sendGlobalNotify(
        `+++ ⚙️ Harmony Aktivitäten automatisch ausgeschaltet (${stoppedActivities.join(", ")}) +++`,
        "ioBroker Safety",
        1,
      );
    } else if (existsState(ID_DENON_POWER) && getState(ID_DENON_POWER)?.val) {
      setState(ID_DENON_POWER, false, false);
      sendGlobalNotify(
        "+++ ⚙️ Marantz wurde automatisch ausgeschaltet +++",
        "ioBroker Safety",
        1,
      );
    }
  } catch (err) {
    console.error(`[Media-AutoAus] Error in 03:01 media check: ${err}`);
  }
});
