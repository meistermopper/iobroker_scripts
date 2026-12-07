/* eslint-env es2022 */
/**
 * Name:    Geschirrspüler-Überwachung
 * Purpose: Monitors dishwasher start (via miele-unbound) and program completion,
 *          calculating energy consumption, runtime, and sending notifications.
 */

// --- 1. KONFIGURATION (DATENPUNKTE & GERÄTEDATEN) ---
const DEVICE_ID = "000106831213";

const IDS = {
  // Miele Unbound (Lokale Status-Erkennung)
  status: `miele-unbound.0.${DEVICE_ID}.state.status`,
  estimatedEndTime: `miele-unbound.0.${DEVICE_ID}.state.estimatedEndTimeText`,

  // Energie- und Zählerdaten
  energyTotal: "alias.0.kueche.geschirr.ENERGY_Total",
  energyToday: "alias.0.kueche.geschirr.ENERGY_Today",
  energyStartSaved: "0_userdata.0.Haushalt.spuelen_energie_start",
  zeitStartSaved: "0_userdata.0.Haushalt.spuelen_zeit_start",
  wasserStartSaved: "0_userdata.0.Haushalt.spuelen_wasser_start",
  dauerSaved: "0_userdata.0.Haushalt.spuelen_dauer",
  ecoEnergy: `miele-unbound.0.${DEVICE_ID}.eco.energy`,
  ecoWater: `miele-unbound.0.${DEVICE_ID}.eco.water`,
  totalWater: `miele-unbound.0.${DEVICE_ID}.eco.totalWater`,
  dosContainersJson: `miele-unbound.0.${DEVICE_ID}.eco.dosContainersJson`,
  strompreis: "0_userdata.0.Energie.Strompreise.akt_Preis",

  // Visualisierung & Status
  isSpuelenAktiv: "0_userdata.0.Haushalt.spuelen",
  programmRaw: "alias.0.kueche.geschirr.Programmbezeichnung_raw",
  programm: "alias.0.kueche.geschirr.Programmbezeichnung",
  lastCareRunSaved: "0_userdata.0.Haushalt.spuelen_pflege_zuletzt",
};

// Parameter für Benachrichtigungen & Zeiten
const DAY_START = "08:00";
const DAY_END = "20:00";
const START_NOTIFY_DELAY_MS = 10000; // 10 Sekunden Verzögerung vor Abruf der Endzeit
const POWERDISK_WARN_PERCENT = 5; // Warnung zum Austausch der PowerDisk ab <= 5% Füllstand
const CARE_PROGRAM_IDS = [2, 27, 214]; // Program IDs for Maschinenpflege / Gerätepflege
const CARE_REMINDER_CRON = "0 9 7 * *"; // Monthly on the 7th at 09:00 (matching Google Calendar)
const CARE_RECENT_WINDOW_MS = 25 * 24 * 60 * 60 * 1000; // Skip reminder if care ran within 25 days

// Programm-Mapping (Rohwert -> Klartext)
const PROGRAMME = {
  0: "Aus",
  1: "Intensiv",
  2: "Maschinenpflege",
  3: "Eco",
  5: "SolarSpar",
  6: "Automatic",
  7: "Automatic",
  9: "Solarspar",
  10: "Schonen",
  11: "Extra leise",
  12: "Hygiene",
  13: "QuickPowerWash",
  14: "Pasta/Paella",
  17: "Große Teile",
  19: "Gläser warm",
  22: "Eco",
  26: "Intensiv",
  27: "Maschinenpflege",
  28: "Eco",
  30: "Normal",
  31: "Automatic",
  32: "Automatic",
  34: "Solarspar",
  35: "Schonen",
  36: "Extra leise",
  37: "Hygiene",
  38: "QuickPowerWash",
  42: "Große Teile",
  44: "PowerWash",
  200: "ECO",
  201: "Auto",
  202: "Automatic",
  203: "ComfortWash",
  204: "PowerWash",
  205: "Intensiv 75°C",
  206: "Hygiene 75°C",
  207: "ExtraLeise 50°C",
  208: "SolarSpar",
  209: "ComfortWash 55°C",
  210: "Fein 45°C",
  211: "Ohne Oberkorb 65°C",
  212: "Pasta / Paella",
  213: "Gläser",
  214: "Gerätepflege",
  215: "Salz spülen",
};

// --- 2. INITIALISIERUNG & ZUSTANDSVARIABLEN ---
async function initGeschirrSystem() {
  if (!existsState(IDS.isSpuelenAktiv)) {
    await createStateAsync(IDS.isSpuelenAktiv, false, {
      type: "boolean",
      name: "Geschirrspüler läuft (VIS)",
      role: "indicator.working",
    });
  }
  if (!existsState(IDS.energyStartSaved)) {
    await createStateAsync(IDS.energyStartSaved, 0, {
      type: "number",
      name: "Geschirrspüler Start-Zählerstand",
      unit: "kWh",
      role: "value",
    });
  }
  if (!existsState(IDS.zeitStartSaved)) {
    await createStateAsync(IDS.zeitStartSaved, 0, {
      type: "number",
      name: "Geschirrspüler Startzeit",
      role: "value",
    });
  }
  if (!existsState(IDS.wasserStartSaved)) {
    await createStateAsync(IDS.wasserStartSaved, 0, {
      type: "number",
      name: "Geschirrspüler Start-Wasserzähler",
      unit: "l",
      role: "value",
    });
  }
  if (!existsState(IDS.dauerSaved)) {
    await createStateAsync(IDS.dauerSaved, 0, {
      type: "number",
      name: "Geschirrspüler Spüldauer",
      unit: "min",
      role: "value",
    });
  }
  if (!existsState(IDS.lastCareRunSaved)) {
    await createStateAsync(IDS.lastCareRunSaved, 0, {
      type: "number",
      name: "Geschirrspüler letzte Gerätepflege (Timestamp)",
      role: "value.time",
    });
  }
}
initGeschirrSystem();

let strompreisProKWh = existsState(IDS.strompreis) ? getState(IDS.strompreis)?.val || 0 : 0;
let startZeit = existsState(IDS.zeitStartSaved) ? getState(IDS.zeitStartSaved)?.val || null : null;
let energieStart = existsState(IDS.energyStartSaved)
  ? getState(IDS.energyStartSaved)?.val || null
  : null;
let wasserStart = existsState(IDS.wasserStartSaved)
  ? getState(IDS.wasserStartSaved)?.val || null
  : null;
let startNotifyTimer = null;

/**
 * Parses the AutoDos / PowerDisk container JSON from miele-unbound.
 * Example payload: [{"groesseMl":400,"dosierungMl":65,"fuellstandProzent":28}]
 * @returns {{ groesseMl: number | null, dosierungMl: number | null, fuellstandProzent: number | null } | null}
 */
function getPowerDiskInfo() {
  if (!existsState(IDS.dosContainersJson)) return null;
  const raw = getState(IDS.dosContainersJson)?.val;
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed[0] && typeof parsed[0] === "object") {
      const container = parsed[0];
      return {
        groesseMl: typeof container.groesseMl === "number" ? container.groesseMl : null,
        dosierungMl: typeof container.dosierungMl === "number" ? container.dosierungMl : null,
        fuellstandProzent:
          typeof container.fuellstandProzent === "number" ? container.fuellstandProzent : null,
      };
    }
  } catch (e) {
    console.warn(`[Geschirrspüler] Failed to parse dosContainersJson: ${e.message}`);
  }
  return null;
}

// --- 3. EVENT-LISTENER & LOGIK ---

// Preis-Update bei Änderung des Strompreises
on({ id: IDS.strompreis, change: "ne" }, (obj) => {
  strompreisProKWh = obj.state.val;
});

// Programm-Dekodierung (Dynamisch)
on({ id: IDS.programmRaw, change: "any" }, (obj) => {
  const name = PROGRAMME[obj.state.val] || `Unbekannt (${obj.state.val})`;
  setState(IDS.programm, name, true);
});

// Hauptlogik Spülen (Start bei Status 5 "In Betrieb", Ende bei Status 7 "Programm beendet" / 1 "Aus" / 2 "Standby" / 9 "Abgebrochen")
on({ id: IDS.status, change: "ne" }, (obj) => {
  const status = Number(obj.state.val);
  const isSpuelenAktiv = !!getState(IDS.isSpuelenAktiv)?.val;

  // --- START (Status 5 = "In Betrieb") ---
  if (status === 5 && !isSpuelenAktiv) {
    startZeit = Date.now();
    // Zählerstand, Wasserzähler und Startzeit beim Start erfassen und persistent sichern
    const currentEnergy = getState(IDS.energyTotal)?.val;
    energieStart = typeof currentEnergy === "number" ? currentEnergy : 0;
    const currentWater = existsState(IDS.totalWater) ? getState(IDS.totalWater)?.val : null;
    wasserStart = typeof currentWater === "number" ? currentWater : 0;

    setState(IDS.zeitStartSaved, startZeit, true);
    setState(IDS.energyStartSaved, energieStart, true);
    setState(IDS.wasserStartSaved, wasserStart, true);
    setState(IDS.isSpuelenAktiv, true, true);

    if (startNotifyTimer) clearTimeout(startNotifyTimer);
    startNotifyTimer = setTimeout(() => {
      startNotifyTimer = null;
      const endTime = getState(IDS.estimatedEndTime)?.val;
      const vorhersage = `Der Geschirrspüler spült und ist voraussichtlich um ${endTime} fertig.`;

      const isDaytime = compareTime(DAY_START, DAY_END, "between");
      sendGlobalNotify(vorhersage, "Haushalt", 1, isDaytime ? 50 : null);
    }, START_NOTIFY_DELAY_MS);
  }

  // --- ENDE (Status 7 = "Programm beendet", 1 = "Aus", 2 = "Standby", 9 = "Abgebrochen") ---
  else if ([1, 2, 7, 9].includes(status) && isSpuelenAktiv) {
    if (startNotifyTimer) {
      clearTimeout(startNotifyTimer);
      startNotifyTimer = null;
    }

    // Dauer berechnen: Fallback auf persistenten Zeit-Start oder .lc Zeitstempel des Datenpunkts
    const spuelState = getState(IDS.isSpuelenAktiv);
    const savedZeit = getState(IDS.zeitStartSaved)?.val;
    const startTs =
      startZeit ||
      (typeof savedZeit === "number" && savedZeit > 0 ? savedZeit : null) ||
      spuelState?.lc ||
      Date.now();
    const spueldauerMin = Math.max(0, Math.round((Date.now() - startTs) / 60000));
    setState(IDS.dauerSaved, spueldauerMin, true);

    // Verbrauch berechnen: Fallback auf persistenten Start-Zählerstand oder Miele Unbound Eco-Feedback
    const currentTotal = getState(IDS.energyTotal)?.val;
    const savedStart = getState(IDS.energyStartSaved)?.val;
    const effectiveStart =
      energieStart !== null
        ? energieStart
        : typeof savedStart === "number" && savedStart > 0
          ? savedStart
          : null;

    let energieKwh = 0;
    if (
      typeof currentTotal === "number" &&
      typeof effectiveStart === "number" &&
      currentTotal >= effectiveStart
    ) {
      energieKwh = currentTotal - effectiveStart;
    } else {
      // Fallback: Direkter Zyklus-Verbrauch aus Miele-Unbound EcoFeedback
      const ecoVal = getState(IDS.ecoEnergy)?.val;
      energieKwh = typeof ecoVal === "number" ? ecoVal : 0;
    }

    const euro = (energieKwh * strompreisProKWh).toFixed(2);

    // Wasserverbrauch berechnen: Fallback auf persistenten Start-Wasserzähler oder Miele Unbound Eco-Feedback
    const currentTotalWater = existsState(IDS.totalWater) ? getState(IDS.totalWater)?.val : null;
    const savedStartWater = existsState(IDS.wasserStartSaved)
      ? getState(IDS.wasserStartSaved)?.val
      : null;
    const effectiveStartWater =
      wasserStart !== null
        ? wasserStart
        : typeof savedStartWater === "number" && savedStartWater > 0
          ? savedStartWater
          : null;

    let wasserL = null;
    if (
      typeof currentTotalWater === "number" &&
      typeof effectiveStartWater === "number" &&
      currentTotalWater >= effectiveStartWater
    ) {
      wasserL = currentTotalWater - effectiveStartWater;
    } else {
      const ecoWaterVal = existsState(IDS.ecoWater) ? getState(IDS.ecoWater)?.val : null;
      if (typeof ecoWaterVal === "number") {
        wasserL = ecoWaterVal;
      }
    }

    const dauerStd = Math.floor(spueldauerMin / 60);
    const dauerMin = (spueldauerMin % 60).toString().padStart(2, "0");

    // Energie & Kosten für den heutigen Tag
    const energieHeute = getState(IDS.energyToday)?.val || 0;
    const euroHeute = (energieHeute * strompreisProKWh).toFixed(2);

    const programmRawVal = Number(getState(IDS.programmRaw)?.val);
    const programm = getState(IDS.programm)?.val || "Unbekannt";
    // Record timestamp when a maintenance/care cycle finishes so monthly reminders can skip if recent
    if (
      CARE_PROGRAM_IDS.includes(programmRawVal) ||
      programm === "Maschinenpflege" ||
      programm === "Gerätepflege"
    ) {
      setState(IDS.lastCareRunSaved, Date.now(), true);
    }

    setState(IDS.isSpuelenAktiv, false, true);
    startZeit = null;
    energieStart = null;
    wasserStart = null;
    setState(IDS.zeitStartSaved, 0, true);
    setState(IDS.energyStartSaved, 0, true);
    setState(IDS.wasserStartSaved, 0, true);

    const wasserZeile = typeof wasserL === "number" ? `Wasser: ${wasserL} l\n` : "";

    // Evaluate PowerDisk fill level with two-stage warning (<= 5% low buffer, <= 0% empty)
    const powerDisk = getPowerDiskInfo();
    const powerDiskPct =
      powerDisk !== null && typeof powerDisk.fuellstandProzent === "number"
        ? powerDisk.fuellstandProzent
        : null;
    const isPowerDiskEmpty = powerDiskPct !== null && powerDiskPct <= 0;
    const isPowerDiskLow =
      powerDiskPct !== null && powerDiskPct > 0 && powerDiskPct <= POWERDISK_WARN_PERCENT;

    let powerDiskZeile = "";
    if (isPowerDiskEmpty || isPowerDiskLow) {
      const details = [];
      if (powerDisk.dosierungMl !== null) details.push(`Dosierung: ${powerDisk.dosierungMl} ml`);
      if (powerDisk.groesseMl !== null) details.push(`Größe: ${powerDisk.groesseMl} ml`);
      const detailSuffix = details.length > 0 ? `, ${details.join(", ")}` : "";
      powerDiskZeile = isPowerDiskEmpty
        ? `\n🚨 PowerDisk leer (${powerDiskPct}%${detailSuffix}): Die Powerdisk muss ersetzt werden.\n`
        : `\n⚠️ PowerDisk fast leer (${powerDiskPct}%${detailSuffix}): Ersetze die Powerdisk, wenn die nächste Ladung sehr verschmutzt ist!\n`;
    }

    const meldetext =
      `<pre>💦 Der Geschirrspüler kann ausgeräumt werden.\n\n` +
      `Programm: ${programm}\n` +
      `Dauer: ${dauerStd}:${dauerMin} Std.\n` +
      `Verbrauch: ${energieKwh.toFixed(2)} kWh (${euro} €)\n` +
      wasserZeile +
      `Heute gesamt: ${energieHeute.toFixed(2)} kWh (${euroHeute} €)\n` +
      `Preis/kWh: ${strompreisProKWh.toFixed(3)} €` +
      powerDiskZeile +
      `</pre>`;

    let voiceText = "Der Geschirrspüler kann ausgeräumt werden.";
    if (isPowerDiskEmpty) {
      voiceText = "Der Geschirrspüler kann ausgeräumt werden. Die Powerdisk muss ersetzt werden.";
    } else if (isPowerDiskLow) {
      voiceText =
        "Der Geschirrspüler kann ausgeräumt werden. Ersetze die Powerdisk, wenn die nächste Ladung sehr verschmutzt ist!";
    }

    const isDaytime = compareTime(DAY_START, DAY_END, "between");
    sendGlobalNotify(meldetext, "Haushalt", 1, isDaytime ? 50 : null, voiceText);
  }
});

// Monthly care reminder via Telegram, Gotify & TTS (every 7th at 09:00, skipped if care ran within last 25 days)
schedule(CARE_REMINDER_CRON, () => {
  const lastCareRun = existsState(IDS.lastCareRunSaved)
    ? Number(getState(IDS.lastCareRunSaved)?.val) || 0
    : 0;
  if (lastCareRun > 0 && Date.now() - lastCareRun < CARE_RECENT_WINDOW_MS) {
    console.log(
      "[Geschirrspüler] Skipping monthly care reminder: care program already ran within the last 25 days.",
    );
    return;
  }
  sendGlobalNotify(
    "🧼 Erinnerung: Der Geschirrspüler benötigt wieder das Pflegeprogramm (Maschinenpflege / Gerätepflege).",
    "Haushalt",
    1,
    50,
    "Erinnerung: Der Geschirrspüler benötigt wieder das Pflegeprogramm.",
  );
});

// --- 4. LIFECYCLE CLEANUP ---
onStop((callback) => {
  if (startNotifyTimer) clearTimeout(startNotifyTimer);
  callback();
});
