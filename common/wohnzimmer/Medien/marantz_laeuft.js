/* eslint-env es2022 */
// --- KONFIGURATION ---
const ID_ZONE_MAIN = "denon.0.main.power";
const ID_ZONE_2 = "denon.0.zone2.power";
const ID_RESULT = "0_userdata.0.heos.Wohnzimmer.Marantz_läuft";

// --- LOGIK ---
async function init() {
  try {
    await createStateAsync(ID_RESULT, false, false, {
      name: "Marantz Wohnzimmer läuft",
      type: "boolean",
      role: "indicator.working",
      read: true,
      write: false,
      def: false,
    });

    on({ id: [ID_ZONE_MAIN, ID_ZONE_2], change: "ne" }, () => {
      const mainAn = getState(ID_ZONE_MAIN)?.val;
      const zone2An = getState(ID_ZONE_2)?.val;

      // Wenn Main ODER Zone 2 an ist, setze den Status auf true
      const laeuft = Boolean(mainAn || zone2An);

      setState(ID_RESULT, laeuft, true); // true am Ende steht für 'ack' (bestätigt)

      //console.log(`[Marantz-Check] Status aktualisiert: ${laeuft ? 'Läuft' : 'Aus'}`);
    });
  } catch (err) {
    console.error(`[Marantz-Check] Initialization failed: ${err}`);
  }
}

init();
