/* eslint-env es2022 */
// =============================================================================
// RADIO-STEUERUNG v2.0 (HEOS & DENON)
// =============================================================================

// --- KONFIGURATION ---
const ID_SENDER_TRIGGER = "0_userdata.0.heos.Wohnzimmer.sender";
const SPEECH_PREFIX = "0_userdata.0.Sprachsteuerung.Radio";
const ID_DENON_POWER = "denon.0.main.power";
const ID_HEOS_COMMAND = "heos.0.players.217493250.command";
const ID_RADIO_STATUS = "0_userdata.0.heos.Wohnzimmer.radio_status";

const speechResetTimers = new Map();

// Zentrale Sender-Liste (Hier kannst du einfach neue Sender hinzufügen)
const RADIO_CONFIG = {
  hr1: { preset: 4, vol: 25, name: "HR 1" },
  jazzgroove: { preset: 1, vol: 25, volCold: 15, name: "The Jazz Groove" },
  jazzradio: { preset: 2, vol: 25, name: "Jazz Radio" },
  smoothjazz: { preset: 3, vol: 25, name: "Smoothjazz" },
  hrinfo: { preset: 5, vol: 25, name: "hr info" },
  swissjazz: { preset: 6, vol: 25, name: "Swiss Jazz" },
  mdrkultur: { preset: 7, vol: 25, name: "MDR Kultur" },
  ffh: { preset: 9, vol: 25, name: "FFH" },
  jazzhits: { preset: 11, vol: 25, name: "1000 Jazz Hits" },
};

// --- LOGIK ---

on({ id: ID_SENDER_TRIGGER, change: "any" }, async (obj) => {
  const senderKey = obj.state.val;
  const config = RADIO_CONFIG[senderKey];

  if (!config) return; // Falls der Sender nicht in der Liste ist, nichts tun

  const denonAn = getState(ID_DENON_POWER)?.val;
  let volume = config.vol;
  let delay = 0;

  // --- FALLUNTERSCHEIDUNG ---

  if (!denonAn) {
    // FALL: Denon ist AUS (Kaltstart)
    setState(ID_DENON_POWER, true);
    delay = 8000; // 8 Sekunden warten, bis Denon bereit ist
    if (config.volCold) volume = config.volCold; // Spezialfall Jazzgroove (Vol 15)
    console.log(`[Radio] Denon Kaltstart für ${config.name}`);
  } else {
    // FALL: Denon ist bereits AN
    // Hinweis: hr1 schaltet sofort, andere haben im Original teils 8s delay.
    // Wir vereinheitlichen das hier: Wenn an, dann sofort (0s).
    delay = 0;
    console.log(`[Radio] Denon bereits an, schalte um auf ${config.name}`);
  }

  // --- AUSFÜHRUNG ---

  // HEOS Befehl senden (Lautstärke & Preset)
  const heosCmd = `set_volume&level=${volume}|play_preset&preset=${config.preset}`;
  setStateDelayed(ID_HEOS_COMMAND, heosCmd, delay, false);

  // Status-Datenpunkt setzen (mit 1 Sek. Puffer)
  setStateDelayed(ID_RADIO_STATUS, true, 1000, false);

  // Benachrichtigungen
  const notifyMsg = `+++ Radio im Wohnzimmer läuft (${config.name}) +++`;
  sendGlobalNotify(notifyMsg, "Radio", 1);
});

// --- VOICE CONTROL TRIGGERS (ALL CONFIGURED HEOS STATIONS) ---

/**
 * Creates a Google Assistant (iot.0) momentary switch state under
 * `0_userdata.0.Sprachsteuerung.Radio.<key>` for every station in `RADIO_CONFIG`
 * and forwards `true` commands to `ID_SENDER_TRIGGER`.
 */
async function initSpeechTriggers() {
  try {
    for (const [stationKey, config] of Object.entries(RADIO_CONFIG)) {
      const speechStateId = `${SPEECH_PREFIX}.${stationKey}`;

      await createStateAsync(speechStateId, false, false, {
        name: `Sprachsteuerung Radio: ${config.name}`,
        desc: `Taster für Google Assistant (iot.0) zum Starten von ${config.name} (HEOS Preset ${config.preset})`,
        type: "boolean",
        role: "switch",
        read: true,
        write: true,
        def: false,
      });

      on({ id: speechStateId, ack: false, val: true }, () => {
        try {
          console.log(
            `[Radio] Voice command received: starting ${config.name} (${stationKey}, preset ${config.preset}).`,
          );
          setState(ID_SENDER_TRIGGER, stationKey, false);

          if (speechResetTimers.has(speechStateId)) {
            clearTimeout(speechResetTimers.get(speechStateId));
          }
          const timer = setTimeout(() => {
            speechResetTimers.delete(speechStateId);
            if (existsState(speechStateId)) {
              setState(speechStateId, false, true);
            }
          }, 500);
          speechResetTimers.set(speechStateId, timer);
        } catch (err) {
          console.error(`[Radio] Error in voice trigger for "${stationKey}": ${err}`);
        }
      });
    }

    console.log(
      `[Radio] Voice triggers initialized for ${Object.keys(RADIO_CONFIG).length} HEOS stations.`,
    );
  } catch (err) {
    console.error(`[Radio] Failed to initialize station voice triggers: ${err}`);
  }
}

onStop((callback) => {
  for (const timer of speechResetTimers.values()) {
    clearTimeout(timer);
  }
  speechResetTimers.clear();
  callback();
}, 1000);

initSpeechTriggers();
