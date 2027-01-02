/* eslint-env es2022 */
/**
 * Name:   Spotify Auto-Start for Marantz AVR (via Harmony Chromecast_Musik)
 * Purpose:
 * Watches `chromecast.0.CC-Wozi` (`status.playing`, `player.state`, and
 * `status.displayName`). Whenever Spotify playback starts on the living-room
 * Chromecast (e.g. via "Hey Google, play <song/album>"), this script
 * automatically starts the Harmony activity `Chromecast_Musik` (turning on the
 * Marantz CINEMA 60 and selecting the Chromecast input, while keeping the TV off).
 *
 * Safety guards:
 * - Only reacts to configured audio apps (default: Spotify) so video streaming
 *   apps (Netflix, YouTube, etc.) are never disrupted.
 * - Skips switching if `Chromecast_Musik` or `Chromecast_Video` is already
 *   running (avoids turning off the TV when Spotify is started during video mode).
 */

// --- CONFIGURATION ---
const CONFIG = {
  // Base path of the living-room Chromecast / Google TV Streamer in chromecast.0
  chromecastPrefix: "chromecast.0.CC-Wozi",

  // Harmony userdata switch managed by harmony-sprachsteuerung.js (includes busy-retry)
  targetHarmonySwitchId: "0_userdata.0.Sprachsteuerung.Harmony.Chromecast_Musik",

  // Harmony activity level states checked before triggering (1 = starting, 2 = running)
  harmonyMusicLevelId: "harmony.0.Harmony_Wozi.activities.Chromecast_Musik",
  harmonyVideoLevelId: "harmony.0.Harmony_Wozi.activities.Chromecast_Video",

  // App names (case-insensitive substring match against status.displayName) that
  // should automatically start the Marantz audio activity
  audioApps: ["spotify"],

  // Cooldown (ms) between auto-start triggers to avoid duplicate launches on track skips
  cooldownMs: 15000,

  // Confirmation delay (ms) after a start event to filter out brief Spotify Connect
  // session handovers (e.g. when playback moves to PC/phone while CC-Wozi tears down)
  confirmDelayMs: 1500,

  // Verbose logging (set to false once tested)
  debugLog: false,
};

const CC_PLAYING_ID = `${CONFIG.chromecastPrefix}.status.playing`;
const CC_PLAYER_STATE_ID = `${CONFIG.chromecastPrefix}.player.state`;
const CC_DISPLAY_NAME_ID = `${CONFIG.chromecastPrefix}.status.displayName`;

let lastTriggerTs = 0;
let pendingStartTimer = null;

// --- LOGIC ---

/**
 * Logs debug information when debugLog is enabled.
 *
 * @param {string} message - Message to write to the ioBroker log.
 */
function logDebug(message) {
  if (CONFIG.debugLog) {
    console.log(`[Spotify-AutoStart] ${message}`);
  }
}

/**
 * Checks whether a Harmony activity level state indicates starting (1) or running (2).
 *
 * @param {string} levelStateId - Full ID of the Harmony activity level state.
 * @returns {boolean} True if starting or running.
 */
function isHarmonyActivityActive(levelStateId) {
  if (!existsState(levelStateId)) return false;
  const val = Number(getState(levelStateId)?.val);
  return val === 1 || val === 2;
}

/**
 * Checks whether the given Chromecast displayName matches one of the configured audio apps.
 *
 * @param {string} displayName - Current `status.displayName` value.
 * @returns {boolean} True if it matches an audio app (e.g. Spotify).
 */
function isConfiguredAudioApp(displayName) {
  if (!displayName) return false;
  const lower = String(displayName).toLowerCase();
  return CONFIG.audioApps.some((app) => lower.includes(app.toLowerCase()));
}

/**
 * Checks whether a raw `player.state` value represents active playback.
 * Handles both numeric enum (`1`) and string (`"playing"`) representations.
 *
 * @param {unknown} rawVal - Raw value of `player.state`.
 * @returns {boolean} True if actively playing.
 */
function isPlayerStatePlaying(rawVal) {
  return Number(rawVal) === 1 || String(rawVal).toLowerCase() === "playing";
}

/**
 * Checks whether the Chromecast is strictly playing right now.
 * Requires `status.playing === true` AND (when `player.state` exists) an active
 * `player.state` to avoid false positives during session teardown/handover.
 *
 * @returns {boolean} True if actively playing.
 */
function isActivelyPlaying() {
  const statusPlaying = Boolean(getState(CC_PLAYING_ID)?.val);
  if (!statusPlaying) return false;

  if (existsState(CC_PLAYER_STATE_ID)) {
    const rawPlayerState = getState(CC_PLAYER_STATE_ID)?.val;
    return isPlayerStatePlaying(rawPlayerState);
  }
  return true;
}

/**
 * Cancels any pending start confirmation timer.
 */
function cancelPendingStart() {
  if (pendingStartTimer !== null) {
    clearTimeout(pendingStartTimer);
    pendingStartTimer = null;
  }
}

/**
 * Schedules a delayed auto-start evaluation so brief session-teardown glitches
 * (e.g. Spotify Connect moving to PC) settle before triggering Harmony.
 *
 * @param {string} triggerReason - Short description of the state change that triggered this check.
 */
function scheduleAutoStartEvaluation(triggerReason) {
  cancelPendingStart();
  pendingStartTimer = setTimeout(() => {
    pendingStartTimer = null;
    evaluateAutoStart(triggerReason);
  }, CONFIG.confirmDelayMs);
}

/**
 * Evaluates current Chromecast state and starts `Chromecast_Musik` if Spotify is strictly
 * playing and neither `Chromecast_Musik` nor `Chromecast_Video` is active yet.
 *
 * @param {string} triggerReason - Description of the originating state transition.
 */
function evaluateAutoStart(triggerReason) {
  try {
    if (!existsState(CC_PLAYING_ID) || !existsState(CC_DISPLAY_NAME_ID)) {
      return;
    }

    const displayName = String(getState(CC_DISPLAY_NAME_ID)?.val || "");
    if (!isActivelyPlaying() || !isConfiguredAudioApp(displayName)) {
      logDebug(
        `Ignored transient state (${triggerReason}): playing=${getState(CC_PLAYING_ID)?.val}, playerState=${existsState(CC_PLAYER_STATE_ID) ? getState(CC_PLAYER_STATE_ID)?.val : "n/a"}, app="${displayName}".`,
      );
      return;
    }

    // Do nothing if Marantz is already on the Chromecast input (music or video)
    if (isHarmonyActivityActive(CONFIG.harmonyMusicLevelId)) {
      logDebug(`Spotify playing ("${displayName}"), but Chromecast_Musik is already active.`);
      return;
    }
    if (isHarmonyActivityActive(CONFIG.harmonyVideoLevelId)) {
      logDebug(
        `Spotify playing ("${displayName}"), but Chromecast_Video is already active (keeping TV on).`,
      );
      return;
    }

    const now = Date.now();
    if (now - lastTriggerTs < CONFIG.cooldownMs) {
      logDebug(`Auto-start suppressed by cooldown (${now - lastTriggerTs} ms since last trigger).`);
      return;
    }
    lastTriggerTs = now;

    if (!existsState(CONFIG.targetHarmonySwitchId)) {
      console.error(`[Spotify-AutoStart] Target switch not found: ${CONFIG.targetHarmonySwitchId}`);
      return;
    }

    const playerStateVal = existsState(CC_PLAYER_STATE_ID)
      ? getState(CC_PLAYER_STATE_ID)?.val
      : "n/a";
    console.log(
      `[Spotify-AutoStart] "${displayName}" playback confirmed on ${CONFIG.chromecastPrefix} (trigger: ${triggerReason}, playing: ${getState(CC_PLAYING_ID)?.val}, player.state: ${playerStateVal}) -> starting Harmony Chromecast_Musik.`,
    );
    // ack: false triggers harmony-sprachsteuerung.js (with hub-busy retry & debounce)
    setState(CONFIG.targetHarmonySwitchId, true, false);
  } catch (err) {
    console.error(`[Spotify-AutoStart] Error during auto-start evaluation: ${err}`);
  }
}

/**
 * Validates required states on startup and registers Chromecast status listeners.
 */
function init() {
  if (!existsState(CC_PLAYING_ID)) {
    console.warn(`[Spotify-AutoStart] State not found: ${CC_PLAYING_ID}`);
  }
  if (!existsState(CC_PLAYER_STATE_ID)) {
    console.warn(`[Spotify-AutoStart] State not found: ${CC_PLAYER_STATE_ID}`);
  }
  if (!existsState(CC_DISPLAY_NAME_ID)) {
    console.warn(`[Spotify-AutoStart] State not found: ${CC_DISPLAY_NAME_ID}`);
  }

  // Only schedule evaluation on positive start transitions; cancel immediately on stop/pause
  on({ id: CC_PLAYING_ID, change: "ne" }, (obj) => {
    if (obj.state?.val) {
      scheduleAutoStartEvaluation("status.playing=true");
    } else {
      cancelPendingStart();
    }
  });

  on({ id: CC_PLAYER_STATE_ID, change: "ne" }, (obj) => {
    if (isPlayerStatePlaying(obj.state?.val)) {
      scheduleAutoStartEvaluation(`player.state=${obj.state?.val}`);
    } else {
      cancelPendingStart();
    }
  });

  on({ id: CC_DISPLAY_NAME_ID, change: "ne" }, (obj) => {
    if (isConfiguredAudioApp(obj.state?.val)) {
      scheduleAutoStartEvaluation(`displayName=${obj.state?.val}`);
    } else {
      cancelPendingStart();
    }
  });

  console.log(
    `[Spotify-AutoStart] Ready. Watching ${CONFIG.chromecastPrefix} for [${CONFIG.audioApps.join(", ")}].`,
  );
}

onStop((callback) => {
  cancelPendingStart();
  callback();
}, 1000);

init();
