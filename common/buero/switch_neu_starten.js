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
const SAFETY_RESEND_DELAY_MS = 5000;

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
 * Turns the Tuya plug back ON and sends one quiet safety follow-up ON after 5s
 * if Tuya has not emitted `ack: true` yet (prevents false ERROR spam while still
 * protecting against dropped Tuya commands).
 */
function powerOnWithSafetyFollowUp() {
  try {
    console.log(`[KVM-Switch] Powering ON "${ID_SWITCH}"...`);
    setState(ID_SWITCH, true, false);

    verifyTimer = setTimeout(() => {
      verifyTimer = null;
      const currentState = getState(ID_SWITCH);
      const isConfirmedOn = Boolean(currentState && currentState.val === true && currentState.ack);

      if (!isConfirmedOn) {
        console.log(
          `[KVM-Switch] No immediate ack from Tuya (val=${currentState?.val}, ack=${currentState?.ack}) -> sending one safety ON follow-up.`,
        );
        setState(ID_SWITCH, true, false);
      }

      switchWasTurnedOff = false;
      isRestarting = false;
      if (existsState(ID_TRIGGER)) {
        setState(ID_TRIGGER, false, true);
      }
      console.log("[KVM-Switch] Restart sequence completed.");
    }, SAFETY_RESEND_DELAY_MS);
  } catch (err) {
    console.error(`[KVM-Switch] Error restoring switch power: ${err}`);
    isRestarting = false;
  }
}

async function init() {
  try {
    await createStateAsync(ID_TRIGGER, false, false, {
      name: "Büro KVM-Switch Neustart",
      type: "boolean",
      role: "button",
      read: true,
      write: true,
      def: false,
    });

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
          powerOnWithSafetyFollowUp();
        }, RESET_PAUSE_MS);
      } catch (err) {
        console.error(`[KVM-Switch] Error starting power-cycle: ${err}`);
        isRestarting = false;
      }
    });
  } catch (err) {
    console.error(`[KVM-Switch] Initialization failed: ${err}`);
  }
}

init();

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
