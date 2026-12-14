/* eslint-env es2022 */
const ID_VENTILATORLICHT = "0_userdata.0.Licht.Wohnzimmer.Ventilatorlicht";

async function init() {
  try {
    await createStateAsync(ID_VENTILATORLICHT, false, false, {
      name: "Wohnzimmer Ventilatorlicht",
      type: "boolean",
      role: "switch.light",
      read: true,
      write: true,
      def: false,
    });

    on({ id: ID_VENTILATORLICHT, change: "ne" }, async (obj) => {
      // Wir erzwingen ein true/false.
      // Falls der Wert null/undefined ist, wird er automatisch zu 'false'.
      const targetState = !!(obj.state ? obj.state.val : false);

      setState("tuya.0.bfc93beea92189ab17oopt.9", targetState);

      // Kleiner Debug-Log (optional)
      console.log(`Ventilatorlicht synchronisiert: ${targetState}`);
    });
  } catch (err) {
    console.error(`[Ventilatorlicht] Initialization failed: ${err}`);
  }
}

init();
