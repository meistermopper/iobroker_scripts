/* eslint-env es2022 */
/**
 * Name:   Reinigungsmodus-Steuerung
 * Zweck:  Deaktiviert/Aktiviert BWM-Automatiken kaskadiert
 */

const BWM_DATENPUNKTE = [
  { id: "0_userdata.0.Licht.Bad_oben.BWM", delay: 0 },
  { id: "0_userdata.0.Licht.Bad_unten.BWM", delay: 1000 },
];

const ID_REINIGUNGSMODUS = "0_userdata.0.Licht.Reinigungsmodus";

async function init() {
  try {
    await createStateAsync(ID_REINIGUNGSMODUS, false, false, {
      name: "Reinigungsmodus (BWM deaktivieren)",
      type: "boolean",
      role: "switch",
      read: true,
      write: true,
      def: false,
    });

    on({ id: ID_REINIGUNGSMODUS, change: "ne" }, (obj) => {
      const aktiv = obj.state.val; // true oder false

      // Wir setzen alle BWMs auf das Gegenteil des Reinigungsmodus
      // Reinigungsmodus AN (true) -> BWM AUS (false)
      // Reinigungsmodus AUS (false) -> BWM AN (true)
      const bwmStatus = !aktiv;

      BWM_DATENPUNKTE.forEach((bwm) => {
        if (bwm.delay === 0) {
          setState(bwm.id, bwmStatus);
        } else {
          setStateDelayed(bwm.id, bwmStatus, bwm.delay, false);
        }
      });

      const logMsg = `Reinigungsmodus wurde ${aktiv ? "aktiviert" : "deaktiviert"}`;
      console.log(logMsg);
    });
  } catch (err) {
    console.error(`[Reinigungsmodus] Initialization failed: ${err}`);
  }
}

init();
