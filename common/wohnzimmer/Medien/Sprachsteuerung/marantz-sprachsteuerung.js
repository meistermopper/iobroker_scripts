/* eslint-env es2022 */
/**
 * Name:   Local Voice Control for Marantz CINEMA 60 (Volume Step & Mute)
 * Purpose:
 * Creates three `iot.0`-friendly `role: "switch"` states under
 * `0_userdata.0.Sprachsteuerung.Marantz` (`Lauter`, `Leiser`, `Stumm`) for
 * Google Assistant. Using momentary switches (`Outlet / OnOff`) combined with
 * Google Home Automations decouples AVR volume control from the Google Mini's
 * own volume and avoids `level.volume` auto-detection issues in `iot.0`.
 */

// --- CONFIGURATION ---
const CONFIG = {
  // Denon/Marantz v2.0 target states
  avrVolumeId: "denon.0.main.volume",
  avrMaxVolumeId: "denon.0.main.maxVolume",
  avrMuteId: "denon.0.main.mute",

  // Userdata folder for Google Assistant / iot.0 switch states
  userdataPrefix: "0_userdata.0.Sprachsteuerung.Marantz",

  // Volume delta per voice trigger (Marantz scale: 0..98 in 0.5 steps)
  volumeStep: 4,

  // Fallback upper volume limit if denon.0.main.maxVolume is unavailable
  fallbackMaxVolume: 70,

  // Debounce window (ms) against duplicate voice triggers
  debounceMs: 800,

  // Auto-reset delay (ms) for momentary buttons (Lauter / Leiser) so iot.0/Google Home finishes its EXECUTE ack
  buttonResetDelayMs: 1500,

  // Verbose info logging (false in production; errors and warnings remain active)
  debugLog: false,
};

const VOL_UP_ID = `${CONFIG.userdataPrefix}.Lauter`;
const VOL_DOWN_ID = `${CONFIG.userdataPrefix}.Leiser`;
const MUTE_ID = `${CONFIG.userdataPrefix}.Stumm`;

const lastCommandTimestamps = new Map();
const activeResetTimers = new Map();

// --- LOGIC ---

/**
 * Logs debug information when debugLog is enabled.
 *
 * @param {string} message - Log message to emit.
 */
function logDebug(message) {
  if (CONFIG.debugLog) {
    console.log(`[Marantz-Sprache] ${message}`);
  }
}

/**
 * Checks whether a command for the given state ID is within the debounce window.
 *
 * @param {string} stateId - Triggered userdata state ID.
 * @returns {boolean} True if debounced (blocked), false if allowed.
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
 * Reads the dynamic maximum volume ceiling from `denon.0.main.maxVolume`
 * (falling back to `CONFIG.fallbackMaxVolume`).
 *
 * @returns {number} Effective maximum volume allowed.
 */
function getMaxVolumeCeiling() {
  if (existsState(CONFIG.avrMaxVolumeId)) {
    const val = Number(getState(CONFIG.avrMaxVolumeId)?.val);
    if (!Number.isNaN(val) && val > 0 && val <= 98) {
      return val;
    }
  }
  return CONFIG.fallbackMaxVolume;
}

/**
 * Schedules a momentary switch reset back to `false` (`ack: true`).
 *
 * @param {string} stateId - Momentary switch state ID.
 */
function scheduleButtonReset(stateId) {
  if (activeResetTimers.has(stateId)) {
    clearTimeout(activeResetTimers.get(stateId));
  }
  const timer = setTimeout(() => {
    activeResetTimers.delete(stateId);
    if (existsState(stateId)) {
      setState(stateId, false, true);
    }
  }, CONFIG.buttonResetDelayMs);
  activeResetTimers.set(stateId, timer);
}

/**
 * Adjusts `denon.0.main.volume` by `delta`, respecting `[0, maxVolume]`.
 *
 * @param {number} delta - Positive or negative step value.
 * @param {string} triggerId - Momentary switch state ID that triggered this action.
 */
function adjustVolume(delta, triggerId) {
  if (!existsState(CONFIG.avrVolumeId)) {
    console.error(`[Marantz-Sprache] Target state not found: ${CONFIG.avrVolumeId}`);
    scheduleButtonReset(triggerId);
    return;
  }

  const currentVol = Number(getState(CONFIG.avrVolumeId)?.val);
  if (Number.isNaN(currentVol)) {
    console.warn(`[Marantz-Sprache] Current volume is not a valid number (${CONFIG.avrVolumeId}).`);
    scheduleButtonReset(triggerId);
    return;
  }

  const maxCeiling = getMaxVolumeCeiling();
  const targetVol = Math.min(maxCeiling, Math.max(0, Math.round((currentVol + delta) * 2) / 2));

  logDebug(
    `Adjusting volume: ${currentVol} -> ${targetVol} (delta: ${delta > 0 ? "+" : ""}${delta}, ceiling: ${maxCeiling})`,
  );

  if (targetVol !== currentVol) {
    setState(CONFIG.avrVolumeId, targetVol, false);
  }
  scheduleButtonReset(triggerId);
}

/**
 * Synchronizes `0_userdata.0.Sprachsteuerung.Marantz.Stumm` from `denon.0.main.mute` (`ack: true`).
 */
function syncMuteFromAvr() {
  if (!existsState(CONFIG.avrMuteId) || !existsState(MUTE_ID)) return;

  const avrMuted = Boolean(getState(CONFIG.avrMuteId)?.val);
  const currentUserState = getState(MUTE_ID);
  const currentVal = currentUserState ? Boolean(currentUserState.val) : null;
  const currentAck = currentUserState ? Boolean(currentUserState.ack) : false;

  if (currentVal !== avrMuted || !currentAck) {
    logDebug(`Sync -> ${MUTE_ID} = ${avrMuted} (ack: true)`);
    setState(MUTE_ID, avrMuted, true);
  }
}

/**
 * Registers event listeners for `Lauter`, `Leiser`, and bidirectional `Stumm`.
 */
function registerListeners() {
  // Momentary button: Volume Up (+CONFIG.volumeStep)
  on({ id: VOL_UP_ID, ack: false, val: true }, () => {
    try {
      // Immediately acknowledge true so iot.0 / Google Home receives confirmation and does not retry
      setState(VOL_UP_ID, true, true);
      if (isDebounced(VOL_UP_ID)) {
        scheduleButtonReset(VOL_UP_ID);
        return;
      }
      adjustVolume(CONFIG.volumeStep, VOL_UP_ID);
    } catch (err) {
      console.error(`[Marantz-Sprache] Error in volume-up handler: ${err}`);
    }
  });

  // Momentary button: Volume Down (-CONFIG.volumeStep)
  on({ id: VOL_DOWN_ID, ack: false, val: true }, () => {
    try {
      // Immediately acknowledge true so iot.0 / Google Home receives confirmation and does not retry
      setState(VOL_DOWN_ID, true, true);
      if (isDebounced(VOL_DOWN_ID)) {
        scheduleButtonReset(VOL_DOWN_ID);
        return;
      }
      adjustVolume(-CONFIG.volumeStep, VOL_DOWN_ID);
    } catch (err) {
      console.error(`[Marantz-Sprache] Error in volume-down handler: ${err}`);
    }
  });

  // Bidirectional switch: Mute (iot.0 -> Marantz)
  on({ id: MUTE_ID, ack: false, change: "any" }, (obj) => {
    try {
      if (isDebounced(MUTE_ID)) {
        syncMuteFromAvr();
        return;
      }
      if (!existsState(CONFIG.avrMuteId)) {
        console.error(`[Marantz-Sprache] Target state not found: ${CONFIG.avrMuteId}`);
        return;
      }

      const desiredMute = Boolean(obj.state.val);
      logDebug(`Voice command: Mute -> ${desiredMute ? "ON" : "OFF"}`);
      setState(CONFIG.avrMuteId, desiredMute, false);
      setState(MUTE_ID, desiredMute, true);
    } catch (err) {
      console.error(`[Marantz-Sprache] Error in mute handler: ${err}`);
    }
  });

  // Status feedback: Marantz Mute -> 0_userdata.0
  if (existsState(CONFIG.avrMuteId)) {
    on({ id: CONFIG.avrMuteId, ack: true, change: "ne" }, () => {
      try {
        syncMuteFromAvr();
      } catch (err) {
        console.error(`[Marantz-Sprache] Error syncing mute from AVR: ${err}`);
      }
    });
  } else {
    console.warn(`[Marantz-Sprache] State not found: ${CONFIG.avrMuteId}`);
  }

  console.log("[Marantz-Sprache] Event listeners registered.");
}

/**
 * Creates all three userdata switch states, syncs initial mute state, and arms listeners.
 */
async function init() {
  try {
    console.log("[Marantz-Sprache] Starting initialization...");

    await createStateAsync(VOL_UP_ID, false, false, {
      name: "Sprachsteuerung Marantz: Lauter",
      desc: `Taster für Google Assistant (iot.0): erhöht Marantz-Lautstärke um +${CONFIG.volumeStep}`,
      type: "boolean",
      role: "switch",
      read: true,
      write: true,
      def: false,
    });

    await createStateAsync(VOL_DOWN_ID, false, false, {
      name: "Sprachsteuerung Marantz: Leiser",
      desc: `Taster für Google Assistant (iot.0): senkt Marantz-Lautstärke um -${CONFIG.volumeStep}`,
      type: "boolean",
      role: "switch",
      read: true,
      write: true,
      def: false,
    });

    await createStateAsync(MUTE_ID, false, false, {
      name: "Sprachsteuerung Marantz: Stumm",
      desc: "Schalter für Google Assistant (iot.0) zum Stummschalten des Marantz",
      type: "boolean",
      role: "switch",
      read: true,
      write: true,
      def: false,
    });

    syncMuteFromAvr();
    registerListeners();

    console.log("[Marantz-Sprache] Initialization complete. Ready for voice commands!");
  } catch (err) {
    console.error(`[Marantz-Sprache] Critical initialization error: ${err}`);
  }
}

onStop((callback) => {
  for (const timer of activeResetTimers.values()) {
    clearTimeout(timer);
  }
  activeResetTimers.clear();
  console.log("[Marantz-Sprache] Script stopped, timers cleared.");
  callback();
}, 1000);

init();
