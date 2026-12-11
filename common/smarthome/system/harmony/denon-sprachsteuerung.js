/* eslint-env es2022 */
/**
 * Name:   Local Voice Control for Denon/Marantz AVR (Volume & Mute)
 * Purpose:
 * Creates safe Google Assistant (iot.0) states under `0_userdata.0.Sprachsteuerung.Denon`
 * (`Volume` and `Mute`) with bidirectional synchronization to `denon.0` (v2.0 schema)
 * and a hard maximum volume cap to prevent accidental full-blast voice commands.
 */

// --- 1. KONFIGURATION ---
const CONFIG = {
  // Denon/Marantz v2.0 target states
  denonVolumeId: "denon.0.main.volume",
  denonMuteId: "denon.0.main.mute",

  // Userdata folder for Google Assistant / iot.0 interface states
  userdataPrefix: "0_userdata.0.Sprachsteuerung.Denon",

  // Safety cap: maximum volume allowed via voice commands (0 - 98 on Denon/Marantz)
  maxVolume: 55,

  // Debounce window (ms) against duplicate voice triggers
  debounceMs: 1000,

  // Verbose info logging (set to false once tested)
  debugLog: true,
};

const VOLUME_USERDATA_ID = `${CONFIG.userdataPrefix}.Volume`;
const MUTE_USERDATA_ID = `${CONFIG.userdataPrefix}.Mute`;

const lastCommandTimestamps = new Map();

// --- 2. HILFSFUNKTIONEN ---

/**
 * Logs debug information when debugLog is enabled.
 * @param {string} message Log message
 */
function logDebug(message) {
  if (CONFIG.debugLog) {
    console.log(`[Denon-Sprache] ${message}`);
  }
}

/**
 * Checks debounce window for a given state ID and records the timestamp if allowed.
 * @param {string} stateId Target state ID
 * @returns {boolean} True if debounced (blocked), false if allowed
 */
function isDebounced(stateId) {
  const now = Date.now();
  const lastTs = lastCommandTimestamps.get(stateId) || 0;
  if (now - lastTs < CONFIG.debounceMs) {
    logDebug(`Command for "${stateId}" debounced (${now - lastTs} ms since last command).`);
    return true;
  }
  lastCommandTimestamps.set(stateId, now);
  return false;
}

/**
 * Synchronizes 0_userdata.0 Volume from denon.0.main.volume with ack = true.
 */
function syncVolumeFromDenon() {
  if (!existsState(CONFIG.denonVolumeId) || !existsState(VOLUME_USERDATA_ID)) return;

  const denonVal = Number(getState(CONFIG.denonVolumeId)?.val);
  if (Number.isNaN(denonVal)) return;

  const currentUserState = getState(VOLUME_USERDATA_ID);
  const currentVal = currentUserState ? Number(currentUserState.val) : null;
  const currentAck = currentUserState ? Boolean(currentUserState.ack) : false;

  if (currentVal !== denonVal || !currentAck) {
    logDebug(`Sync -> ${VOLUME_USERDATA_ID} = ${denonVal} (ack: true)`);
    setState(VOLUME_USERDATA_ID, denonVal, true);
  }
}

/**
 * Synchronizes 0_userdata.0 Mute from denon.0.main.mute with ack = true.
 */
function syncMuteFromDenon() {
  if (!existsState(CONFIG.denonMuteId) || !existsState(MUTE_USERDATA_ID)) return;

  const denonMuted = Boolean(getState(CONFIG.denonMuteId)?.val);
  const currentUserState = getState(MUTE_USERDATA_ID);
  const currentVal = currentUserState ? Boolean(currentUserState.val) : null;
  const currentAck = currentUserState ? Boolean(currentUserState.ack) : false;

  if (currentVal !== denonMuted || !currentAck) {
    logDebug(`Sync -> ${MUTE_USERDATA_ID} = ${denonMuted} (ack: true)`);
    setState(MUTE_USERDATA_ID, denonMuted, true);
  }
}

// --- 3. LOGIK & EVENT-LISTENER ---

/**
 * Registers bidirectional listeners for Volume (with max safety cap) and Mute.
 */
function registerListeners() {
  // Direction A1: Voice command (iot.0 -> Denon Volume with safety cap)
  on({ id: VOLUME_USERDATA_ID, ack: false, change: "any" }, (obj) => {
    try {
      if (isDebounced(VOLUME_USERDATA_ID)) return;
      if (!existsState(CONFIG.denonVolumeId)) {
        console.error(`[Denon-Sprache] Target state not found: ${CONFIG.denonVolumeId}`);
        return;
      }

      const requested = Number(obj.state.val);
      if (Number.isNaN(requested)) return;

      // Clamp requested volume to [0, CONFIG.maxVolume] to protect speakers
      const safeVol = Math.min(CONFIG.maxVolume, Math.max(0, Math.round(requested)));
      if (safeVol !== requested) {
        console.warn(
          `[Denon-Sprache] Requested volume ${requested} clamped to safety limit ${safeVol}.`,
        );
      }

      const currentDenonVol = Number(getState(CONFIG.denonVolumeId)?.val);
      if (currentDenonVol === safeVol) {
        setState(VOLUME_USERDATA_ID, safeVol, true);
        return;
      }

      logDebug(`Setting Denon volume -> ${CONFIG.denonVolumeId} = ${safeVol}`);
      setState(CONFIG.denonVolumeId, safeVol, false);
    } catch (err) {
      console.error(`[Denon-Sprache] Volume command handler error: ${err}`);
    }
  });

  // Direction B1: Status feedback (Denon Volume -> 0_userdata.0)
  if (existsState(CONFIG.denonVolumeId)) {
    on({ id: CONFIG.denonVolumeId, ack: true, change: "ne" }, () => {
      try {
        syncVolumeFromDenon();
      } catch (err) {
        console.error(`[Denon-Sprache] Volume sync error: ${err}`);
      }
    });
  } else {
    console.warn(
      `[Denon-Sprache] State "${CONFIG.denonVolumeId}" not found; volume sync inactive.`,
    );
  }

  // Direction A2: Voice command (iot.0 -> Denon Mute)
  on({ id: MUTE_USERDATA_ID, ack: false, change: "any" }, (obj) => {
    try {
      if (isDebounced(MUTE_USERDATA_ID)) return;
      if (!existsState(CONFIG.denonMuteId)) {
        console.error(`[Denon-Sprache] Target state not found: ${CONFIG.denonMuteId}`);
        return;
      }

      const desiredMute = Boolean(obj.state.val);
      const currentMute = Boolean(getState(CONFIG.denonMuteId)?.val);
      if (currentMute === desiredMute) {
        setState(MUTE_USERDATA_ID, desiredMute, true);
        return;
      }

      logDebug(`Setting Denon mute -> ${CONFIG.denonMuteId} = ${desiredMute}`);
      setState(CONFIG.denonMuteId, desiredMute, false);
    } catch (err) {
      console.error(`[Denon-Sprache] Mute command handler error: ${err}`);
    }
  });

  // Direction B2: Status feedback (Denon Mute -> 0_userdata.0)
  if (existsState(CONFIG.denonMuteId)) {
    on({ id: CONFIG.denonMuteId, ack: true, change: "ne" }, () => {
      try {
        syncMuteFromDenon();
      } catch (err) {
        console.error(`[Denon-Sprache] Mute sync error: ${err}`);
      }
    });
  } else {
    console.warn(`[Denon-Sprache] State "${CONFIG.denonMuteId}" not found; mute sync inactive.`);
  }

  console.log("[Denon-Sprache] Event listeners registered.");
}

// --- 4. INITIALISIERUNG ---

async function init() {
  try {
    console.log("[Denon-Sprache] Starting initialization...");

    await createStateAsync(VOLUME_USERDATA_ID, 25, false, {
      name: "Sprachsteuerung Denon: Lautstärke",
      desc: `Lautstärke für Google Assistant (iot.0), gedeckelt auf max. ${CONFIG.maxVolume}`,
      type: "number",
      role: "level.volume",
      unit: "%",
      min: 0,
      max: CONFIG.maxVolume,
      read: true,
      write: true,
      def: 25,
    });

    await createStateAsync(MUTE_USERDATA_ID, false, false, {
      name: "Sprachsteuerung Denon: Stumm",
      desc: "Stummschaltung für Google Assistant (iot.0)",
      type: "boolean",
      role: "media.mute",
      read: true,
      write: true,
      def: false,
    });

    syncVolumeFromDenon();
    syncMuteFromDenon();
    registerListeners();

    console.log("[Denon-Sprache] Initialization complete. Ready for voice commands!");
  } catch (err) {
    console.error(`[Denon-Sprache] Critical initialization error: ${err}`);
  }
}

onStop((callback) => {
  lastCommandTimestamps.clear();
  console.log("[Denon-Sprache] Script stopped.");
  callback();
});

init();
