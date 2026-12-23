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
const HARMONY_ACTIVITIES_PREFIX = "harmony.0.Harmony_Wozi.activities";
const HARMONY_ONLINE_MUSIC_LEVEL = `${HARMONY_ACTIVITIES_PREFIX}.Online_Music`;
const HARMONY_OTHER_ACTIVITIES = [
  "SAT_TV",
  "Bluray",
  "Chromecast_Video",
  "Chromecast_Musik",
  "Plattenspieler",
];
const HARMONY_ONLINE_MUSIC_SWITCH = "0_userdata.0.Sprachsteuerung.Harmony.Online_Music";

// Spam & duplicate trigger protection
const ENABLE_NOTIFY = true; // Set to false to disable Telegram/Gotify notifications for radio switches
const TRIGGER_COOLDOWN_MS = 3000; // Ignore duplicate triggers for the same station within 3s (sliding window)
const NOTIFY_COOLDOWN_MS = 60000; // Suppress duplicate notifications for the same station within 60s
const SPEECH_RESET_DELAY_MS = 1500; // Delay before resetting momentary switch so iot.0/Google Home finishes its EXECUTE ack

const speechResetTimers = new Map();
let lastTriggeredStation = null;
let lastTriggeredAt = 0;
let lastNotifiedStation = null;
let lastNotifiedAt = 0;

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

/**
 * Checks whether Harmony `Online_Music` is currently starting (1) or running (2).
 *
 * @returns {boolean} True if Online_Music is active.
 */
function isOnlineMusicActive() {
  if (!existsState(HARMONY_ONLINE_MUSIC_LEVEL)) return false;
  const level = Number(getState(HARMONY_ONLINE_MUSIC_LEVEL)?.val);
  return level === 1 || level === 2;
}

/**
 * Registers the central station trigger listener on `ID_SENDER_TRIGGER` as well as
 * reset listeners for `ID_RADIO_STATUS`.
 */
function registerSenderListener() {
  // Reset radio_status when Marantz powers off
  if (existsState(ID_DENON_POWER)) {
    on({ id: ID_DENON_POWER, change: "ne" }, (obj) => {
      if (!obj.state?.val) {
        setState(ID_RADIO_STATUS, false, true);
      }
    });
  }

  // Reset radio_status when Online_Music stops
  if (existsState(HARMONY_ONLINE_MUSIC_LEVEL)) {
    on({ id: HARMONY_ONLINE_MUSIC_LEVEL, change: "ne" }, (obj) => {
      if (Number(obj.state?.val) === 0) {
        setState(ID_RADIO_STATUS, false, true);
      }
    });
  }

  // Reset radio_status when switching to any other Harmony activity
  for (const act of HARMONY_OTHER_ACTIVITIES) {
    const levelId = `${HARMONY_ACTIVITIES_PREFIX}.${act}`;
    if (!existsState(levelId)) continue;
    on({ id: levelId, change: "ne" }, (obj) => {
      const level = Number(obj.state?.val);
      if (level === 1 || level === 2) {
        setState(ID_RADIO_STATUS, false, true);
      }
    });
  }
  on({ id: ID_SENDER_TRIGGER, change: "any", ack: false }, async (obj) => {
    const senderKey = obj.state.val;
    const config = RADIO_CONFIG[senderKey];

    if (!config) return; // Falls der Sender nicht in der Liste ist, nichts tun

    const now = Date.now();
    const source = obj.state.from || "unknown";

    // Ignore rapid duplicate triggers for the same station (sliding window prevents bursts from slipping through)
    if (senderKey === lastTriggeredStation && now - lastTriggeredAt < TRIGGER_COOLDOWN_MS) {
      lastTriggeredAt = now;
      console.warn(
        `[Radio] Ignored duplicate trigger for "${config.name}" within ${TRIGGER_COOLDOWN_MS}ms (from: ${source}).`,
      );
      return;
    }
    lastTriggeredStation = senderKey;
    lastTriggeredAt = now;

    // Acknowledge the trigger state so external adapters do not retry
    setState(ID_SENDER_TRIGGER, senderKey, true);

    const denonAn = getState(ID_DENON_POWER)?.val;
    let volume = config.vol;
    let delay = 0;

    // --- FALLUNTERSCHEIDUNG ---

    if (!denonAn) {
      // FALL: Denon ist AUS (Kaltstart) -> über Harmony Online_Music starten (TV bleibt aus, Marantz + Harmony synchron)
      if (existsState(HARMONY_ONLINE_MUSIC_SWITCH)) {
        setState(HARMONY_ONLINE_MUSIC_SWITCH, true, false);
      } else {
        setState(ID_DENON_POWER, true);
      }
      delay = 8000; // 8 Sekunden warten, bis Denon bereit ist
      if (config.volCold) volume = config.volCold; // Spezialfall Jazzgroove (Vol 15)
      console.log(`[Radio] Denon Kaltstart über Online_Music für ${config.name} (from: ${source})`);
    } else if (!isOnlineMusicActive() && existsState(HARMONY_ONLINE_MUSIC_SWITCH)) {
      // FALL: Denon läuft, aber Harmony steht nicht auf Online_Music (z. B. SAT_TV / Bluray / Chromecast_Video)
      // -> auf Online_Music wechseln, damit TV ausgeht und Marantz auf HEOS/Stereo bleibt
      setState(HARMONY_ONLINE_MUSIC_SWITCH, true, false);
      delay = 3000;
      console.log(
        `[Radio] Wechsle Harmony auf Online_Music (TV aus) und schalte auf ${config.name} (from: ${source})`,
      );
    } else {
      // FALL: Denon ist bereits AN und Online_Music aktiv -> sofort umschalten
      delay = 0;
      console.log(`[Radio] Denon bereits an, schalte um auf ${config.name} (from: ${source})`);
    }

    // --- AUSFÜHRUNG ---

    // HEOS Befehl senden (Lautstärke & Preset); clearRunning = true verhindert Überschreiben bei schnellem Wechsel
    const heosCmd = `set_volume&level=${volume}|play_preset&preset=${config.preset}`;
    setStateDelayed(ID_HEOS_COMMAND, heosCmd, delay, true);

    // Status-Datenpunkt setzen (mit 1 Sek. Puffer)
    setStateDelayed(ID_RADIO_STATUS, true, true, 1000, true);

    // Benachrichtigungen (mit Cooldown gegen Spam)
    if (ENABLE_NOTIFY) {
      if (senderKey !== lastNotifiedStation || now - lastNotifiedAt >= NOTIFY_COOLDOWN_MS) {
        lastNotifiedStation = senderKey;
        lastNotifiedAt = now;
        const notifyMsg = `+++ Radio im Wohnzimmer läuft (${config.name}) +++`;
        sendGlobalNotify(notifyMsg, "Radio", 1);
      } else {
        console.log(
          `[Radio] Suppressed duplicate notification for "${config.name}" (cooldown active).`,
        );
      }
    }
  });
}

// --- INITIALIZATION & VOICE CONTROL TRIGGERS ---

/**
 * Ensures all required `0_userdata.0` states (`sender`, `radio_status`, and
 * all Google Assistant momentary switches under `0_userdata.0.Sprachsteuerung.Radio.*`)
 * exist before arming event listeners.
 */
async function initRadio() {
  try {
    await createStateAsync(ID_SENDER_TRIGGER, "", false, {
      name: "HEOS Wohnzimmer Sender-Trigger",
      desc: "Aktiver/gewünschter HEOS-Radiosender (Key aus RADIO_CONFIG)",
      type: "string",
      role: "text",
      read: true,
      write: true,
      def: "",
    });

    await createStateAsync(ID_RADIO_STATUS, false, false, {
      name: "HEOS Wohnzimmer Radio Status",
      desc: "Zeigt an, ob HEOS-Radio im Wohnzimmer aktiv gestartet wurde",
      type: "boolean",
      role: "switch",
      read: true,
      write: true,
      def: false,
    });

    registerSenderListener();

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

      on({ id: speechStateId, ack: false, val: true }, (obj) => {
        try {
          const source = obj.state?.from || "unknown";
          console.log(
            `[Radio] Voice command received: starting ${config.name} (${stationKey}, preset ${config.preset}) (from: ${source}).`,
          );

          // Immediately acknowledge true so iot.0 / Google Home receives confirmation and does not retry
          setState(speechStateId, true, true);
          setState(ID_SENDER_TRIGGER, stationKey, false);

          if (speechResetTimers.has(speechStateId)) {
            clearTimeout(speechResetTimers.get(speechStateId));
          }
          const timer = setTimeout(() => {
            speechResetTimers.delete(speechStateId);
            if (existsState(speechStateId)) {
              setState(speechStateId, false, true);
            }
          }, SPEECH_RESET_DELAY_MS);
          speechResetTimers.set(speechStateId, timer);
        } catch (err) {
          console.error(`[Radio] Error in voice trigger for "${stationKey}": ${err}`);
        }
      });
    }

    console.log(
      `[Radio] Initialized base states and voice triggers for ${Object.keys(RADIO_CONFIG).length} HEOS stations.`,
    );
  } catch (err) {
    console.error(`[Radio] Failed to initialize radio states and voice triggers: ${err}`);
  }
}

onStop((callback) => {
  for (const timer of speechResetTimers.values()) {
    clearTimeout(timer);
  }
  speechResetTimers.clear();
  callback();
}, 1000);

initRadio();
