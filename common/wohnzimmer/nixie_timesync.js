/* eslint-env es2022 */
/**
 * Name:   Nixie Clock Periodic NTP Time Sync & WiFi Keepalive
 * Purpose:
 * Triggers the living-room Nixie clock's built-in NTP sync endpoint
 * (`http://10.40.1.81/uptm?t=1`) on a regular schedule to prevent clock drift
 * and test whether periodic HTTP traffic keeps the ESP WiFi stack awake.
 */

// --- CONFIGURATION ---
const CONFIG = {
  // Nixie clock HTTP time-sync endpoint (discovered via Web GUI network trace)
  syncUrl: "http://10.40.1.81/uptm?t=1",

  // Cron schedule: every 15 minutes to determine the optimal WiFi keepalive interval
  cronSchedule: "*/15 * * * *",

  // HTTP request timeout in milliseconds
  timeoutMs: 5000,

  // Verbose diagnostic logging (every attempt, latency, and immediate failure warnings)
  debugLog: true,
};

let consecutiveFailures = 0;
let totalSuccesses = 0;
let lastSuccessTime = null;
let startupTimer = null;
let syncSchedule = null;

// --- LOGIC ---

/**
 * Formats a Date object as HH:MM:SS for concise diagnostic log entries.
 *
 * @param {Date|null} date - Date to format.
 * @returns {string} Formatted time string or "never".
 */
function formatTime(date) {
  if (!date) return "never";
  return date.toTimeString().slice(0, 8);
}

/**
 * Sends a single HTTP GET request to the Nixie clock sync endpoint
 * with verbose latency, failure, and recovery logging.
 */
function triggerNixieSync() {
  const startedAt = Date.now();
  try {
    if (CONFIG.debugLog) {
      console.log(`[Nixie-TimeSync] Sending sync request to ${CONFIG.syncUrl}...`);
    }

    httpGet(CONFIG.syncUrl, { timeout: CONFIG.timeoutMs }, (err, response) => {
      const elapsedMs = Date.now() - startedAt;

      if (err) {
        consecutiveFailures += 1;
        console.warn(
          `[Nixie-TimeSync] OFFLINE / Sync failed (#${consecutiveFailures} in a row, ${elapsedMs} ms, last OK: ${formatTime(lastSuccessTime)}): ${err}`,
        );
        return;
      }

      const statusCode = response ? response.statusCode : 0;
      if (statusCode >= 200 && statusCode < 300) {
        totalSuccesses += 1;
        lastSuccessTime = new Date();

        if (consecutiveFailures > 0) {
          console.log(
            `[Nixie-TimeSync] RECOVERED after ${consecutiveFailures} failed attempt(s) (HTTP ${statusCode}, ${elapsedMs} ms, total OK: ${totalSuccesses}).`,
          );
          consecutiveFailures = 0;
        } else if (CONFIG.debugLog) {
          console.log(
            `[Nixie-TimeSync] OK (HTTP ${statusCode}, ${elapsedMs} ms, total OK: ${totalSuccesses}).`,
          );
        }
      } else {
        consecutiveFailures += 1;
        console.warn(
          `[Nixie-TimeSync] Unexpected HTTP status ${statusCode} (#${consecutiveFailures} in a row, ${elapsedMs} ms, last OK: ${formatTime(lastSuccessTime)}).`,
        );
      }
    });
  } catch (err) {
    console.error(`[Nixie-TimeSync] Unexpected error triggering sync: ${err}`);
  }
}

/**
 * Initializes the periodic cron schedule and runs one immediate sync check on startup.
 */
function init() {
  syncSchedule = schedule(CONFIG.cronSchedule, () => {
    triggerNixieSync();
  });

  // Trigger an initial sync 2 seconds after script start for immediate log feedback
  startupTimer = setTimeout(() => {
    startupTimer = null;
    triggerNixieSync();
  }, 2000);

  console.log(
    `[Nixie-TimeSync] Started. Polling ${CONFIG.syncUrl} with schedule "${CONFIG.cronSchedule}".`,
  );
}

onStop((callback) => {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (syncSchedule) {
    clearSchedule(syncSchedule);
    syncSchedule = null;
  }
  console.log("[Nixie-TimeSync] Stopped and cleaned up.");
  callback();
}, 1000);

init();
