/* eslint-env es2022 */
/**
 * Name:   Christmas Mode Manager
 * Purpose:
 * Automatically enables/disables Christmas lighting scripts based on date:
 * starts after Dec 7 and ends after Jan 6.
 */

// --- KONFIGURATION ---
const ID_MODUS = "0_userdata.0.Zeiten.Weihnachten";
const SCRIPTS_TO_TOGGLE = [
  "javascript.0.scriptEnabled.common.draussen.Weihnachtsbaum_Terrasse",
  "javascript.0.scriptEnabled.common.wohnzimmer.beleuchtung.baum_Zeitschalt",
];

// --- LOGIK ---

/**
 * Enables or disables all configured Christmas scripts with existence checks.
 * @param {boolean} enable True to enable, false to disable
 */
function toggleChristmasScripts(enable) {
  SCRIPTS_TO_TOGGLE.forEach((scriptId) => {
    if (existsState(scriptId)) {
      setState(scriptId, enable);
    } else {
      console.warn(`[Weihnachtszeit] Script state not found: ${scriptId}`);
    }
  });
}

async function init() {
  try {
    await createStateAsync(ID_MODUS, false, false, {
      name: "Weihnachtsmodus aktiv",
      type: "boolean",
      role: "indicator.state",
      read: true,
      write: true,
      def: false,
    });

    schedule("1 0 * * *", () => {
      const jetzt = new Date();
      const tag = jetzt.getDate();
      const monat = jetzt.getMonth() + 1; // 1 = Januar, 12 = Dezember
      const datumString = `${tag}.${monat}.${jetzt.getFullYear()}`;

      const istAktiv = Boolean(getState(ID_MODUS)?.val);

      // --- LOGIK: START (Dezember, nach dem 7.12.) ---
      if (monat === 12 && tag > 7 && !istAktiv) {
        setState(ID_MODUS, true);
        toggleChristmasScripts(true);

        const msg = `🎄 Der Weihnachtsmodus wurde gestartet (${datumString}).`;
        sendGlobalNotify(msg, "Weihnachtszeit", 1);
        console.log(`[Weihnachtszeit] ${msg}`);
      }

      // --- LOGIK: ENDE (Januar, nach dem 6.1. / Heilige Drei Könige) ---
      else if (monat === 1 && tag > 6 && istAktiv) {
        setState(ID_MODUS, false);
        toggleChristmasScripts(false);

        const msg = `🎄 Der Weihnachtsmodus wurde beendet (${datumString}).`;
        sendGlobalNotify(msg, "Weihnachtszeit", 1);
        console.log(`[Weihnachtszeit] ${msg}`);
      }
    });
  } catch (err) {
    console.error(`[Weihnachtszeit] Initialization failed: ${err}`);
  }
}

init();
