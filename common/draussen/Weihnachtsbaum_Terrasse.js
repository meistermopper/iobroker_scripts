/* eslint-env es2022 */
/**
 * Name:   Weihnachtsbaum Terrasse
 * Zweck:  Schaltet die Terrassen-Steckdose (`sonoff.0.Terrassendose.POWER1`) für den
 *         Außen-Weihnachtsbaum zeit- und sonnenstandsabhängig – aber nur, solange
 *         der Innen-Weihnachtsbaum (`sonoff.0.Weihnachtsbaum.alive`) NICHT online ist.
 */

// --- KONFIGURATION ---
const ID_BAUM_DRINNEN_ALIVE = "sonoff.0.Weihnachtsbaum.alive";
const ID_TERRASSE_POWER = "sonoff.0.Terrassendose.POWER1";

// --- LOGIK ---

/**
 * Logs a message and sends a global notification ("Draußen").
 *
 * @param {string} msg - Message to log and send.
 */
function notifyThomas(msg) {
  console.log(`Thomas: ${msg}`);
  sendGlobalNotify(msg, "Draußen", 1);
}

/**
 * Returns true only when the indoor Christmas tree socket is offline (`alive !== true`),
 * meaning the tree is standing outside on the terrace and not indoors.
 *
 * @returns {boolean} True if terrace socket control should be active.
 */
function isTreeOutside() {
  return getState(ID_BAUM_DRINNEN_ALIVE)?.val !== true;
}

// 1. Einschalten zur Goldenen Stunde + 30 Min
schedule({ astro: "goldenHour", shift: 30 }, () => {
  try {
    if (isTreeOutside()) {
      setState(ID_TERRASSE_POWER, true, false);
      notifyThomas("+++ 🎄 Terrasse: Goldene Stunde (+30 Min.), Weihnachtsbaum eingeschaltet +++");
    }
  } catch (err) {
    console.error(`[Weihnachtsbaum-Terrasse] Error in goldenHour schedule: ${err}`);
  }
});

// 2. Nachtruhe (Ausschalten um 23:00 Uhr)
schedule("0 23 * * *", () => {
  try {
    if (isTreeOutside()) {
      setState(ID_TERRASSE_POWER, false, false);
      console.log("Weihnachtsbaum Terrasse: Nachtruhe.");
    }
  } catch (err) {
    console.error(`[Weihnachtsbaum-Terrasse] Error in 23:00 schedule: ${err}`);
  }
});

// 3. Morgens an (60 Min vor Sonnenaufgang)
schedule({ astro: "sunrise", shift: -60 }, () => {
  try {
    if (isTreeOutside()) {
      setState(ID_TERRASSE_POWER, true, false);
      notifyThomas("+++ 🎄 Terrasse: 60 Min vor Sonnenaufgang, Weihnachtsbaum eingeschaltet +++");
    }
  } catch (err) {
    console.error(`[Weihnachtsbaum-Terrasse] Error in sunrise schedule: ${err}`);
  }
});

// 4. Tagsüber aus (09:00 Uhr)
schedule("0 9 * * *", () => {
  try {
    if (isTreeOutside()) {
      setState(ID_TERRASSE_POWER, false, false);
      notifyThomas("+++ 🎄 Terrasse: Weihnachtsbaum wurde ausgeschaltet +++");
    }
  } catch (err) {
    console.error(`[Weihnachtsbaum-Terrasse] Error in 09:00 schedule: ${err}`);
  }
});
