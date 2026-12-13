/* eslint-env es2022 */
/**
 * Name:   Office KVM-Switch Power-Cycle (Tuya Plug Safe)
 * Purpose:
 * Restarts the office KVM switch via `alias.0.buero.schalter.1` when
 * `0_userdata.0.Energie.Switch.Neustart` is triggered. Uses a 10-second
 * power-off pause and `ack: true` verification with retries so slow or
 * briefly busy Tuya plugs never stay stuck in the OFF state.
 */

// --- CONFIGURATION ---
const ID_TRIGGER = "0_userdata.0.Energie.Switch.Neustart";
const ID_SWITCH = "alias.0.buero.schalter.1";

// 10s pause gives Tuya's local TCP connection and the KVM PSU clean settle time
const RESET_PAUSE_MS = 10000;
const VERIFY_DELAY_MS = 5000;
const MAX_ON_RETRIES = 4;

let isRestarting = false;
let switchWasTurnedOff = false;
let neustartTimer = null;
let verifyTimer = null;

// --- LOGIC ---

/**
 * Clears all active restart and verification timers.
 */
function clearAllTimers() {
  if (neustartTimer) {
    clearTimeout(neustartTimer);
    neustartTimer = null;
  }
  if (verifyTimer) {
    clearTimeout(verifyTimer);
    verifyTimer = null;
  }
}

/**
 * Turns the Tuya plug back ON and verifies via `ack: true` that it actually
 * switched on, retrying up to `MAX_ON_RETRIES` times if Tuya swallowed the command.
 *
 * @param {number} attempt - Current 1-based attempt number.
 */
function ensureSwitchOn(attempt) {
  try {
    console.log(
      `[KVM-Switch] Powering ON "${ID_SWITCH}" (attempt ${attempt}/${MAX_ON_RETRIES})...`,
    );
    setState(ID_SWITCH, true, false);

    verifyTimer = setTimeout(() => {
      verifyTimer = null;
      const currentState = getState(ID_SWITCH);
      const isConfirmedOn = Boolean(currentState && currentState.val === true && currentState.ack);

      if (isConfirmedOn) {
        switchWasTurnedOff = false;
        isRestarting = false;
        if (existsState(ID_TRIGGER)) {
          setState(ID_TRIGGER, false, true);
        }
        console.log(
          `[KVM-Switch] Successfully restarted (confirmed ON on attempt ${attempt}/${MAX_ON_RETRIES}).`,
        );
        return;
      }

      if (attempt < MAX_ON_RETRIES) {
        console.warn(
          `[KVM-Switch] Plug did not confirm ON yet (val=${currentState?.val}, ack=${currentState?.ack}). Retrying ON...`,
        );
        ensureSwitchOn(attempt + 1);
      } else {
        console.error(
          `[KVM-Switch] Plug failed to confirm ON after ${MAX_ON_RETRIES} attempts (last val=${currentState?.val}, ack=${currentState?.ack}).`,
        );
        switchWasTurnedOff = false;
        isRestarting = false;
        if (existsState(ID_TRIGGER)) {
          setState(ID_TRIGGER, false, true);
        }
      }
    }, VERIFY_DELAY_MS);
  } catch (err) {
    console.error(`[KVM-Switch] Error restoring switch power: ${err}`);
    isRestarting = false;
  }
}

on({ id: ID_TRIGGER, change: "gt" }, () => {
  try {
    if (isRestarting) {
      console.warn("[KVM-Switch] Restart already in progress, ignoring duplicate trigger.");
      return;
    }

    if (!existsState(ID_SWITCH)) {
      console.error(`[KVM-Switch] Target switch state not found: ${ID_SWITCH}`);
      if (existsState(ID_TRIGGER)) {
        setState(ID_TRIGGER, false, true);
      }
      return;
    }

    isRestarting = true;
    clearAllTimers();

    console.log(
      `[KVM-Switch] Restart triggered: powering OFF "${ID_SWITCH}" for ${RESET_PAUSE_MS / 1000}s...`,
    );
    switchWasTurnedOff = true;
    setState(ID_SWITCH, false, false);

    neustartTimer = setTimeout(() => {
      neustartTimer = null;
      ensureSwitchOn(1);
    }, RESET_PAUSE_MS);
  } catch (err) {
    console.error(`[KVM-Switch] Error starting power-cycle: ${err}`);
    isRestarting = false;
  }
});

onStop((callback) => {
  clearAllTimers();

  // Safety fail-safe: if script stops while switch was turned off, never leave KVM unpowered
  if (switchWasTurnedOff && existsState(ID_SWITCH)) {
    console.warn("[KVM-Switch] Script stopped during power-off window -> restoring switch ON.");
    setState(ID_SWITCH, true, false);
    switchWasTurnedOff = false;
  }

  isRestarting = false;
  callback();
}, 1000);
