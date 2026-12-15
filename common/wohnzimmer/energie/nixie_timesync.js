/* eslint-env es2022 */
/**
 * Name:   Nixie Clock Scheduled Power-Cycle & NTP Time Sync
 * Purpose:
 * Because the living-room Nixie clock firmware shuts down its WiFi/web server
 * 60 minutes after boot, this script runs once per night (03:30) to power-cycle
 * the Tuya smart plug (`alias.0.wohnzimmer.energie.nixie_plug.1`), verifies that
 * the Tuya plug actually confirmed `true` (ack: true) with automatic retries,
 * waits ~45s for the ESP to boot and join WiFi, and then triggers the clock's
 * built-in NTP sync endpoint (`http://10.40.1.81/uptm?t=1`).
 */

// --- CONFIGURATION ---
const CONFIG = {
  // Smart plug controlling the Nixie clock power (true = ON, false = OFF)
  plugStateId: "alias.0.wohnzimmer.energie.nixie_plug.1",

  // Nixie clock HTTP time-sync endpoint (discovered via Web GUI network trace)
  syncUrl: "http://10.40.1.81/uptm?t=1",

  // Cron schedule: daily at 03:30 AM (unnoticed reset, zero visible drift)
  cronSchedule: "30 3 * * *",

  // Duration (ms) to keep the plug turned OFF (10s gives Tuya & PSU caps clean settle time)
  powerOffDurationMs: 10000,

  // Tuya plugs occasionally drop rapid commands without immediate ack -> send one quiet safety ON after 5s
  plugSafetyFollowUpMs: 5000,

  // Delay (ms) after confirmed plug ON to let the Nixie ESP boot & join WiFi (~45-50s observed)
  bootWaitMs: 45000,

  // HTTP request timeout (ms) per sync attempt
  timeoutMs: 5000,

  // Maximum number of HTTP sync attempts after boot before giving up
  maxSyncRetries: 4,

  // Wait time (ms) between failed HTTP sync retries
  retryDelayMs: 10000,

  // Set to true temporarily to trigger a full power-cycle + sync 2s after script start
  runOnStartup: false,

  // Set to true for verbose intermediate step logging (false = only final success or errors)
  debugLog: false,
};

let isSyncRunning = false;
let plugWasTurnedOff = false;
let startupTimer = null;
let powerOnTimer = null;
let plugVerifyTimer = null;
let bootTimer = null;
let retryTimer = null;
let syncSchedule = null;

// --- LOGIC ---

/**
 * Logs verbose intermediate steps only when `CONFIG.debugLog` is enabled.
 *
 * @param {string} message - Step message to log.
 */
function logDebug(message) {
  if (CONFIG.debugLog) {
    console.log(`[Nixie-TimeSync] ${message}`);
  }
}

/**
 * Clears all active sequence timers.
 */
function clearSequenceTimers() {
  if (powerOnTimer) {
    clearTimeout(powerOnTimer);
    powerOnTimer = null;
  }
  if (plugVerifyTimer) {
    clearTimeout(plugVerifyTimer);
    plugVerifyTimer = null;
  }
  if (bootTimer) {
    clearTimeout(bootTimer);
    bootTimer = null;
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

/**
 * Sends the HTTP GET NTP-sync request to the Nixie clock with bounded retries.
 *
 * @param {number} attempt - Current 1-based attempt number.
 */
function attemptHttpSync(attempt) {
  const startedAt = Date.now();
  try {
    logDebug(
      `Sending sync request (attempt ${attempt}/${CONFIG.maxSyncRetries}) to ${CONFIG.syncUrl}...`,
    );

    httpGet(CONFIG.syncUrl, { timeout: CONFIG.timeoutMs }, (err, response) => {
      const elapsedMs = Date.now() - startedAt;
      const statusCode = response ? response.statusCode : 0;

      if (!err && statusCode >= 200 && statusCode < 300) {
        console.log(
          `[Nixie-TimeSync] Sync successful on attempt ${attempt}/${CONFIG.maxSyncRetries} (HTTP ${statusCode}, ${elapsedMs} ms).`,
        );
        isSyncRunning = false;
        return;
      }

      const reason = err ? String(err) : `HTTP ${statusCode}`;
      if (attempt < CONFIG.maxSyncRetries) {
        console.warn(
          `[Nixie-TimeSync] Attempt ${attempt}/${CONFIG.maxSyncRetries} failed (${reason}, ${elapsedMs} ms). Retrying in ${CONFIG.retryDelayMs / 1000}s...`,
        );
        retryTimer = setTimeout(() => {
          retryTimer = null;
          attemptHttpSync(attempt + 1);
        }, CONFIG.retryDelayMs);
      } else {
        console.error(
          `[Nixie-TimeSync] Sync failed after ${CONFIG.maxSyncRetries} attempts (last error: ${reason}).`,
        );
        isSyncRunning = false;
      }
    });
  } catch (err) {
    console.error(`[Nixie-TimeSync] Unexpected error during HTTP sync: ${err}`);
    isSyncRunning = false;
  }
}

/**
 * Turns the Tuya plug back ON, sends one quiet safety follow-up ON after 5s if Tuya
 * has not emitted `ack: true` yet, and then waits for the Nixie ESP to boot.
 */
function powerOnAndBoot() {
  try {
    logDebug(`Powering ON "${CONFIG.plugStateId}"...`);
    setState(CONFIG.plugStateId, true, false);

    plugVerifyTimer = setTimeout(() => {
      plugVerifyTimer = null;
      const currentState = getState(CONFIG.plugStateId);
      const isConfirmedOn = Boolean(currentState && currentState.val === true && currentState.ack);

      if (!isConfirmedOn) {
        logDebug(
          `No immediate ack from Tuya (val=${currentState?.val}, ack=${currentState?.ack}) -> sending one safety ON follow-up.`,
        );
        setState(CONFIG.plugStateId, true, false);
      } else {
        logDebug("Plug confirmed ON (ack: true).");
      }

      plugWasTurnedOff = false;
      logDebug(`Waiting ${CONFIG.bootWaitMs / 1000}s for ESP WiFi boot...`);
      bootTimer = setTimeout(() => {
        bootTimer = null;
        attemptHttpSync(1);
      }, CONFIG.bootWaitMs);
    }, CONFIG.plugSafetyFollowUpMs);
  } catch (err) {
    console.error(`[Nixie-TimeSync] Error restoring plug power: ${err}`);
    isSyncRunning = false;
  }
}

/**
 * Executes the full power-cycle + Tuya ON verification + boot wait + HTTP NTP sync sequence.
 */
function runNixieSyncSequence() {
  try {
    if (isSyncRunning) {
      console.warn("[Nixie-TimeSync] Sync sequence already running, skipping duplicate trigger.");
      return;
    }

    if (!existsState(CONFIG.plugStateId)) {
      console.error(`[Nixie-TimeSync] Smart plug state not found: ${CONFIG.plugStateId}`);
      return;
    }

    isSyncRunning = true;
    clearSequenceTimers();

    logDebug(
      `Starting nightly sync: powering OFF "${CONFIG.plugStateId}" for ${CONFIG.powerOffDurationMs / 1000}s...`,
    );
    plugWasTurnedOff = true;
    setState(CONFIG.plugStateId, false, false);

    powerOnTimer = setTimeout(() => {
      powerOnTimer = null;
      powerOnAndBoot();
    }, CONFIG.powerOffDurationMs);
  } catch (err) {
    console.error(`[Nixie-TimeSync] Error starting sync sequence: ${err}`);
    isSyncRunning = false;
  }
}

/**
 * Registers the nightly cron schedule (and optional startup test trigger).
 */
function init() {
  syncSchedule = schedule(CONFIG.cronSchedule, () => {
    runNixieSyncSequence();
  });

  if (CONFIG.runOnStartup) {
    startupTimer = setTimeout(() => {
      startupTimer = null;
      runNixieSyncSequence();
    }, 2000);
  }

  console.log(
    `[Nixie-TimeSync] Ready. Scheduled power-cycle + NTP sync at "${CONFIG.cronSchedule}" via "${CONFIG.plugStateId}".`,
  );
}

onStop((callback) => {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  clearSequenceTimers();
  if (syncSchedule) {
    clearSchedule(syncSchedule);
    syncSchedule = null;
  }

  // Safety fail-safe: if script stops while plug was turned off, never leave the clock unpowered
  if (plugWasTurnedOff && existsState(CONFIG.plugStateId)) {
    console.warn("[Nixie-TimeSync] Script stopped during power-off window -> restoring plug ON.");
    setState(CONFIG.plugStateId, true, false);
    plugWasTurnedOff = false;
  }

  isSyncRunning = false;
  console.log("[Nixie-TimeSync] Stopped and cleaned up.");
  callback();
}, 1000);

init();
