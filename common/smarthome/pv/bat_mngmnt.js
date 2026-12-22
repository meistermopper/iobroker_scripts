/* eslint-env es2022 */
/**
 * Name:   PV Battery Protection & Winter Balancing Master
 * Purpose:
 *   1. Protects the LFP battery during winter (Oct-Mar) by raising ESS Minimum SoC
 *      at golden hour when the battery did not charge sufficiently (< 84%).
 *   2. Performs an automated 21-day winter cell-balancing cycle: raises MinSoC to 100%,
 *      holds the battery at >= 99% for 2 hours so the BMS can balance cells & recalibrate SoC,
 *      and restores MinSoC back to the winter target (40% Oct-Feb, 30% Mar).
 *   3. Recognizes an already-running manual 100% charge on startup and seamlessly finishes
 *      the 2-hour balancing hold + MinSoC restore.
 */

// --- KONFIGURATION & KONSTANTEN ---
const IDS = {
  batSoc: "modbus.0.inputRegisters.100.843_Battery_State_of_Charge_(System)",
  minSocWrite: "modbus.0.holdingRegisters.100.2901_ESS_Minimum_SoC_(unless_grid_fails)",
  minSocRead: "modbus.0.inputRegisters.100.2901_ESS_Minimum_SoC_(unless_grid_fails)",
  // Userdata states (auto-created on startup)
  lastBalancingAt: "0_userdata.0.Energie.PV.Batterie.lastBalancingAt",
  balancingActive: "0_userdata.0.Energie.PV.Batterie.balancingActive",
};

const CONFIG = {
  // Interval between forced 100% balancing cycles in winter (21 days)
  balancingIntervalDays: 21,
  // Hold duration at >= 99% SoC for cell balancing & BMS calibration (2 hours)
  balancingHoldMs: 2 * 60 * 60 * 1000,
  // Safety abort timeout if 100% cannot be reached (18 hours)
  balancingMaxDurationMs: 18 * 60 * 60 * 1000,
  // Cron check for scheduled winter balancing (daily at 09:00 AM)
  balancingCheckCron: "0 9 * * *",
};

let messageSent = false;
let balancingHoldTimer = null;
let balancingSafetyTimer = null;

// --- HILFSFUNKTIONEN ---

/**
 * Checks whether we are currently in the winter half-year (October through February).
 * @returns {boolean}
 */
function isWinter() {
  const month = new Date().getMonth() + 1; // 1-12
  return month >= 10 || month <= 2;
}

/**
 * Returns the seasonal winter/transition MinSoC target (40% Oct-Feb, 30% Mar, 20% otherwise).
 * @returns {number}
 */
function getSeasonalMinSoc() {
  const month = new Date().getMonth() + 1;
  if (month >= 10 || month <= 2) return 40;
  if (month === 3) return 30;
  return 20;
}

/**
 * Zentrale Benachrichtigungsfunktion (Telegram, Gotify, SayIt)
 * @param {string} msg - Die Nachricht
 * @param {boolean} [speak=false] - Soll der Text gesprochen werden?
 * @param {number} [prio=5] - Priorität für Gotify
 */
function notify(msg, speak = false, prio = 5) {
  const isDaytime = compareTime("08:00", "20:00", "between");
  sendGlobalNotify(msg, "PV", prio, speak && isDaytime ? 50 : null);
}

/**
 * Clears active balancing hold and safety timers.
 */
function clearBalancingTimers() {
  if (balancingHoldTimer) {
    clearTimeout(balancingHoldTimer);
    balancingHoldTimer = null;
  }
  if (balancingSafetyTimer) {
    clearTimeout(balancingSafetyTimer);
    balancingSafetyTimer = null;
  }
}

/**
 * Finishes a balancing hold: records timestamp, clears active flag, and restores seasonal MinSoC.
 * @param {boolean} wasScheduledCycle - True if MinSoC was forced to 100% for balancing.
 */
function completeBalancing(wasScheduledCycle) {
  clearBalancingTimers();
  setState(IDS.lastBalancingAt, Date.now(), true);
  setState(IDS.balancingActive, false, true);

  if (wasScheduledCycle) {
    const restoreSoc = getSeasonalMinSoc();
    setState(IDS.minSocWrite, restoreSoc);
    notify(
      `✅ Zell-Balancing (2 h @ 100 %) abgeschlossen. MinSoC wurde wieder auf ${restoreSoc} % gesetzt.`,
      false,
      1,
    );
  } else {
    console.log("[Batterie] Natürliches 2h-Balancing bei >= 99% SoC registriert.");
    notify("✅ Natürliches Zell-Balancing (2 h @ >= 99 %) abgeschlossen.", false, 1);
  }
}

/**
 * Starts the 2-hour hold timer once the battery reaches >= 99% SoC.
 */
function startBalancingHoldTimer() {
  if (balancingHoldTimer) return;

  const isScheduled = Boolean(getState(IDS.balancingActive)?.val);
  const currentSoc = Number(getState(IDS.batSoc)?.val ?? 0);
  console.log(
    `[Batterie] SoC >= 99% erreicht (${currentSoc}%) -> starte 2h-Balancing-Haltezeit (geplant: ${isScheduled}).`,
  );
  if (isScheduled) {
    notify(`🔋 Speicher bei ${currentSoc} %: 2-stündiges Zell-Balancing gestartet.`, false, 1);
  }

  balancingHoldTimer = setTimeout(() => {
    balancingHoldTimer = null;
    const currentSoc = Number(getState(IDS.batSoc)?.val ?? 0);
    if (currentSoc >= 99) {
      completeBalancing(Boolean(getState(IDS.balancingActive)?.val));
    } else {
      console.warn(
        `[Batterie] SoC fiel während Haltezeit auf ${currentSoc}% -> warte auf erneutes Erreichen von 99%.`,
      );
    }
  }, CONFIG.balancingHoldMs);
}

/**
 * Arms the 18h safety timeout so MinSoC never stays stuck at 100% indefinitely.
 */
function armBalancingSafetyTimer() {
  if (balancingSafetyTimer) {
    clearTimeout(balancingSafetyTimer);
  }
  balancingSafetyTimer = setTimeout(() => {
    balancingSafetyTimer = null;
    if (!getState(IDS.balancingActive)?.val) return;

    clearBalancingTimers();
    setState(IDS.balancingActive, false, true);
    const restoreSoc = getSeasonalMinSoc();
    setState(IDS.minSocWrite, restoreSoc);
    notify(
      `⚠️ Winter-Balancing nach 18 h ohne 100 % abgebrochen (aktuell ${getState(IDS.batSoc)?.val} %). MinSoC wieder auf ${restoreSoc} % gesetzt.`,
      false,
      5,
    );
  }, CONFIG.balancingMaxDurationMs);
}

/**
 * Starts a scheduled 100% winter balancing cycle.
 */
function startWinterBalancing() {
  if (getState(IDS.balancingActive)?.val) return;

  clearBalancingTimers();
  setState(IDS.balancingActive, true, true);
  setState(IDS.minSocWrite, 100);
  armBalancingSafetyTimer();

  const currentSoc = Number(getState(IDS.batSoc)?.val ?? 0);
  notify(
    `🔋 21-Tage Winter-Balancing gestartet (aktuell ${currentSoc} %): Lade auf 100 % und halte 2 h zum Zellausgleich.`,
    false,
    1,
  );

  if (currentSoc >= 99) {
    startBalancingHoldTimer();
  }
}

// --- LOGIK: SCHONUNG (Golden Hour) ---

schedule({ astro: "goldenHour", shift: 0 }, async () => {
  // Don't interfere while a 100% balancing cycle is actively running
  if (getState(IDS.balancingActive)?.val) return;

  // Abbrechen, wenn bereits eine "Voll"-Meldung heute kam
  if (messageSent) return;

  const soc = getState(IDS.batSoc)?.val;
  const minSoc = getState(IDS.minSocRead)?.val;
  const month = new Date().getMonth() + 1;

  // Kriterium: Akku wurde nicht voll (< 84%)
  if (soc < 84) {
    // Winter-Logik (Oktober - Februar): MinSoC auf 40% anheben, falls er niedriger ist.
    if ((month >= 10 || month <= 2) && minSoc < 40) {
      setState(IDS.minSocWrite, 40);
      notify(
        `Schonung des Speichers im Winter: 🔋 Min SoC wurde auf 40 % festgelegt, weil der Speicher nicht vollgeladen wurde.\n\n Akkustand: ${soc} %.`,
        false,
        1,
      );
    }
    // Übergangs-Logik (März): MinSoC auf 30% anheben, falls er niedriger ist.
    else if (month === 3 && minSoc < 30) {
      setState(IDS.minSocWrite, 30);
      notify(
        `Schonung des Speichers im Übergang: 🔋 Min SoC wurde auf 30 % festgelegt, weil der Speicher nicht vollgeladen wurde.\n\n Akkustand: ${soc} %.`,
        false,
        1,
      );
    }
  }
});

// --- LOGIK: 21-TAGE WINTER-BALANCING CHECK (Täglich 09:00 Uhr) ---
schedule(CONFIG.balancingCheckCron, () => {
  if (!isWinter()) return;
  if (getState(IDS.balancingActive)?.val) return;

  const lastAt = Number(getState(IDS.lastBalancingAt)?.val || 0);
  const daysSince = lastAt > 0 ? (Date.now() - lastAt) / (1000 * 60 * 60 * 24) : Infinity;

  if (daysSince >= CONFIG.balancingIntervalDays) {
    startWinterBalancing();
  }
});

// --- LOGIK: RESET (Mitternacht) ---
schedule("59 0 * * *", async () => {
  messageSent = false;
});

// --- INITIALISIERUNG & EVENT-LISTENER ---
async function init() {
  try {
    await createStateAsync(IDS.lastBalancingAt, 0, false, {
      name: "Letztes Batterie-Balancing (Timestamp)",
      type: "number",
      role: "value.time",
      read: true,
      write: true,
      def: 0,
    });

    await createStateAsync(IDS.balancingActive, false, false, {
      name: "Winter-Balancing aktiv (100% Ladung/Haltezeit)",
      type: "boolean",
      role: "indicator.working",
      read: true,
      write: true,
      def: false,
    });

    // Adopt an already-running manual 100% charge (MinSoC >= 95%) on startup
    const currentMinSoc = Number(getState(IDS.minSocRead)?.val ?? 0);
    const currentSoc = Number(getState(IDS.batSoc)?.val ?? 0);
    if (isWinter() && currentMinSoc >= 95 && !getState(IDS.balancingActive)?.val) {
      setState(IDS.balancingActive, true, true);
      armBalancingSafetyTimer();
      console.log(
        `[Batterie] Laufende 100%-Ladung erkannt (SoC ${currentSoc}%, MinSoC ${currentMinSoc}%) -> übernehme 2h-Balancing & anschließenden Reset auf ${getSeasonalMinSoc()}%.`,
      );
      notify(
        `🔋 Laufende 100-%-Ladung erkannt (${currentSoc} %): Übernehme 2h-Balancing & anschließenden Reset auf ${getSeasonalMinSoc()} %.`,
        false,
        1,
      );
      if (currentSoc >= 99) {
        startBalancingHoldTimer();
      }
    } else if (getState(IDS.balancingActive)?.val) {
      armBalancingSafetyTimer();
      if (currentSoc >= 99) {
        startBalancingHoldTimer();
      }
    }

    on({ id: IDS.batSoc, change: "ne" }, async (obj) => {
      const soc = Number(obj.state?.val ?? 0);
      const oldSoc = obj.oldState ? Number(obj.oldState.val ?? 0) : 0;

      // Start 2h balancing hold whenever SoC reaches >= 99% (scheduled or natural solar charge)
      if (soc >= 99) {
        startBalancingHoldTimer();
      } else if (soc < 98 && balancingHoldTimer) {
        clearTimeout(balancingHoldTimer);
        balancingHoldTimer = null;
      }

      // Speicher ist voll
      if (soc === 100 && oldSoc < 100 && !messageSent) {
        notify("👌 Der Stromspeicher ist voll", true, 1);
        messageSent = true;

        // --- SONDERLOGIK WINTER ---
        // Skip reducing MinSoC immediately while a 2h balancing hold is active
        if (!getState(IDS.balancingActive)?.val) {
          const minSoc = getState(IDS.minSocRead)?.val;
          if (minSoc > 20 && isWinter() && minSoc !== 30) {
            setState(IDS.minSocWrite, 30);
            notify(
              "Winterhalbjahr: 🔋Min SoC wurde auf 30% festgelegt (Auslöser: Batterie voll).",
              false,
              1,
            );
          }
        }
      }
    });
  } catch (err) {
    console.error(`[Batterie] Initialization failed: ${err}`);
  }
}

onStop((callback) => {
  clearBalancingTimers();
  callback();
}, 1000);

init();
