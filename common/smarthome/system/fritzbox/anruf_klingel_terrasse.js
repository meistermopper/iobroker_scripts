/* eslint-env es2022 */
/**
 * Name:   Terrace Doorbell & Call Monitor (Calls, Haustür & Snapshot Archive)
 * Purpose:
 * Announces incoming calls or front-door rings on the terrace (Google Mini via sayit.1),
 * blinks living-room Hue lights on doorbell events, captures a JPEG snapshot from the
 * Alphatech IP video doorbell with 30-day local archive rotation, and sends notifications
 * via Telegram (including photo) and Gotify (priority 5 for doorbell).
 */

const fs = require("node:fs");
const http = require("node:http");

// --- KONFIGURATION ---
// Datenpunkt des TR-064 Callmonitors: true bei eingehendem Anruf
const ID_RINGING = "tr-064.0.callmonitor.ringing";

// Datenpunkt für den aufgelösten Anrufernamen aus dem FRITZ!Box Telefonbuch
const ID_CALLER_NAME = "tr-064.0.callmonitor.inbound.callerName";

// Datenpunkt für die Rufnummer des Anrufers
const ID_CALLER_NUMBER = "tr-064.0.callmonitor.inbound.caller";

// Name und Rufnummer der Türsprechanlage in der FRITZ!Box
const DOORBELL_NAME = "Videoklingel";
const DOORBELL_NUMBER = "621";

// SayIt Datenpunkt für die Sprachausgabe auf dem Terrassen-Google-Speaker (Terrassen Google Mini)
const ID_SAYIT_TEXT = "sayit.1.tts.text";

// SayIt Datenpunkt zur Steuerung der Lautstärke
const ID_SAYIT_VOLUME = "sayit.1.tts.volume";

// Datenpunkte für die Steuerung der Hue-Lampen (Blinken bei Klingel)
const ID_LAMP_EI_COMMAND = "hue.0.Ei.command";
const ID_LAMP_KOMMODE_COMMAND = "hue.0.Kommode.command";

// IP-Video-Türklingel Snapshot-Konfiguration (Alphatech)
const DOORBELL_SNAPSHOT_URL = "http://192.168.178.160/video.jpg";
const SNAPSHOT_VIS_ADAPTER = "vis.0";
const SNAPSHOT_VIS_SUBDIR = "projektx/klingel";
const SNAPSHOT_FS_DIR = `/opt/iobroker/iobroker-data/files/${SNAPSHOT_VIS_ADAPTER}/${SNAPSHOT_VIS_SUBDIR}`;
const SNAPSHOT_LATEST_FILE = "latest.jpg";
const SNAPSHOT_TEMP_PATH = "/tmp/klingel_snapshot.jpg"; // Writable temp path for telegram.0 photo send
const SNAPSHOT_DELAY_MS = 500; // Delay before fetching JPEG after doorbell detection
const SNAPSHOT_HTTP_TIMEOUT_MS = 5000; // HTTP GET timeout in ms
const SNAPSHOT_RETENTION_DAYS = 30; // Delete archived snapshots older than 30 days
const TELEGRAM_INSTANCE = "telegram.0";

// --- LOGIK ---

// Globale Variablen für Timer & Concurrency-Schutz
let blinkTimeouts = [];
let ringingTimeout = null;
let snapshotTimeout = null;
let isCapturingSnapshot = false;

/**
 * Stoppt alle laufenden Timeouts des optischen Klingel-Signals.
 */
function clearBlinkTimeouts() {
  for (const t of blinkTimeouts) {
    clearTimeout(t);
  }
  blinkTimeouts = [];
}

/**
 * Steuert die Lampen "Ei" und "Kommode", damit diese mehrmals blinken.
 * Das Ei leuchtet dabei in grellem Blau. Anschließend werden die alten
 * Zustände beider Lampen wiederhergestellt.
 */
function triggerVisualAlert() {
  clearBlinkTimeouts();

  // Aktuelle Zustände sichern (on, level, ct, xy)
  const oldEi = {
    on: getState("hue.0.Ei.on")?.val,
    level: getState("hue.0.Ei.level")?.val,
    ct: getState("hue.0.Ei.ct")?.val,
    xy: getState("hue.0.Ei.xy")?.val,
  };

  const oldKommode = {
    on: existsState("hue.0.Kommode.on") ? getState("hue.0.Kommode.on")?.val : undefined,
    level: existsState("hue.0.Kommode.level") ? getState("hue.0.Kommode.level")?.val : undefined,
    ct: existsState("hue.0.Kommode.ct") ? getState("hue.0.Kommode.ct")?.val : undefined,
    xy: existsState("hue.0.Kommode.xy") ? getState("hue.0.Kommode.xy")?.val : undefined,
  };

  // CIE xy-Koordinaten für reines, grelles Blau
  const blueColor = [0.15, 0.05];

  // Definition der Blink-Befehle (transitiontime: 0 für schnellen Wechsel)
  const blinkOnEi = JSON.stringify({ on: true, level: 100, xy: blueColor, transitiontime: 0 });
  const blinkOffEi = JSON.stringify({ on: false, transitiontime: 0 });

  const blinkOnKommode = JSON.stringify({ on: true, level: 100, transitiontime: 0 });
  const blinkOffKommode = JSON.stringify({ on: false, transitiontime: 0 });

  // Ablauf: 3x blinken (An -> Aus -> An -> Aus -> An -> Aus)
  const steps = [
    { t: 0, ei: blinkOnEi, kommode: blinkOnKommode },
    { t: 800, ei: blinkOffEi, kommode: blinkOffKommode },
    { t: 1600, ei: blinkOnEi, kommode: blinkOnKommode },
    { t: 2400, ei: blinkOffEi, kommode: blinkOffKommode },
    { t: 3200, ei: blinkOnEi, kommode: blinkOnKommode },
    { t: 4000, ei: blinkOffEi, kommode: blinkOffKommode },
  ];

  for (const step of steps) {
    const timeoutId = setTimeout(() => {
      setState(ID_LAMP_EI_COMMAND, step.ei);
      setState(ID_LAMP_KOMMODE_COMMAND, step.kommode);
    }, step.t);
    blinkTimeouts.push(timeoutId);
  }

  // Nach dem letzten Aus (bei 4800ms) den gesicherten Zustand wiederherstellen.
  // Damit die Hue-Bridge die alten Werte (Farbe/Helligkeit) sicher übernimmt,
  // setzen wir diese zuerst bei eingeschalteter Lampe (on: true) und schalten
  // sie 300ms später aus, falls sie vor dem Klingeln aus war.
  const restoreTimeoutId = setTimeout(() => {
    // Restore Ei (zuerst einschalten, um Werte zu schreiben)
    const restoreEi = { on: true, transitiontime: 10 };
    if (oldEi.level !== null && oldEi.level !== undefined) restoreEi.level = oldEi.level;
    if (oldEi.ct !== null && oldEi.ct !== undefined) restoreEi.ct = oldEi.ct;
    if (oldEi.xy !== null && oldEi.xy !== undefined) {
      restoreEi.xy = typeof oldEi.xy === "string" ? oldEi.xy.split(",").map(Number) : oldEi.xy;
    }
    setState(ID_LAMP_EI_COMMAND, JSON.stringify(restoreEi));

    // Restore Kommode (zuerst einschalten, um Werte zu schreiben)
    const restoreKommode = { on: true, transitiontime: 10 };
    if (oldKommode.level !== null && oldKommode.level !== undefined) {
      restoreKommode.level = oldKommode.level;
    }
    if (oldKommode.ct !== null && oldKommode.ct !== undefined) restoreKommode.ct = oldKommode.ct;
    if (oldKommode.xy !== null && oldKommode.xy !== undefined) {
      restoreKommode.xy =
        typeof oldKommode.xy === "string" ? oldKommode.xy.split(",").map(Number) : oldKommode.xy;
    }
    setState(ID_LAMP_KOMMODE_COMMAND, JSON.stringify(restoreKommode));

    // Falls die Lampen vorher aus waren, schalten wir sie nach 300ms aus
    if (!oldEi.on) {
      const offTimeoutEi = setTimeout(() => {
        setState(ID_LAMP_EI_COMMAND, JSON.stringify({ on: false, transitiontime: 10 }));
      }, 300);
      blinkTimeouts.push(offTimeoutEi);
    }

    if (!oldKommode.on) {
      const offTimeoutKommode = setTimeout(() => {
        setState(ID_LAMP_KOMMODE_COMMAND, JSON.stringify({ on: false, transitiontime: 10 }));
      }, 300);
      blinkTimeouts.push(offTimeoutKommode);
    }
  }, 4800);

  blinkTimeouts.push(restoreTimeoutId);
}

/**
 * Fetches a binary Buffer from the given HTTP URL with timeout and status validation.
 * @param {string} url Target HTTP URL
 * @param {number} timeoutMs Request timeout in milliseconds
 * @returns {Promise<Buffer>} Downloaded binary payload
 */
function fetchSnapshotBuffer(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Unexpected HTTP status ${res.statusCode}`));
        return;
      }

      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    });

    req.on("timeout", () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
  });
}

/**
 * Promise wrapper around ioBroker's native writeFile() (required for writing into iobroker-data/files).
 * @param {string} adapter Target adapter namespace (e.g. "vis.0")
 * @param {string} filePath Relative path inside adapter file storage
 * @param {Buffer} data Binary file content
 * @returns {Promise<void>}
 */
function writeVisFileAsync(adapter, filePath, data) {
  return new Promise((resolve, reject) => {
    writeFile(adapter, filePath, data, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/**
 * Promise wrapper around ioBroker's native delFile() for removing archived snapshots.
 * @param {string} adapter Target adapter namespace (e.g. "vis.0")
 * @param {string} filePath Relative path inside adapter file storage
 * @returns {Promise<void>}
 */
function delVisFileAsync(adapter, filePath) {
  return new Promise((resolve, reject) => {
    delFile(adapter, filePath, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/**
 * Removes archived doorbell snapshots (`klingel_*.jpg`) older than SNAPSHOT_RETENTION_DAYS
 * using ioBroker's native delFile() API.
 */
async function cleanupOldSnapshots() {
  try {
    const entries = await fs.promises.readdir(SNAPSHOT_FS_DIR);
    const cutoffMs = Date.now() - SNAPSHOT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    let deletedCount = 0;

    for (const entry of entries) {
      // ioBroker's sandboxed fs.readdir may return Dirent/metadata objects instead of plain strings
      const fileName = typeof entry === "string" ? entry : entry?.file || entry?.name || "";
      const match = /^klingel_(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})\.jpg$/.exec(fileName);
      if (!match) continue;

      const fileTimeMs = new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
        Number(match[6]),
      ).getTime();

      if (fileTimeMs < cutoffMs) {
        try {
          await delVisFileAsync(SNAPSHOT_VIS_ADAPTER, `${SNAPSHOT_VIS_SUBDIR}/${fileName}`);
          deletedCount++;
        } catch (fileErr) {
          console.warn(`[Terrassen-Klingel] Failed to remove ${fileName}: ${fileErr.message}`);
        }
      }
    }

    if (deletedCount > 0) {
      console.log(
        `[Terrassen-Klingel] Deleted ${deletedCount} doorbell snapshot(s) older than ${SNAPSHOT_RETENTION_DAYS} days.`,
      );
    }
  } catch (err) {
    console.warn(`[Terrassen-Klingel] Snapshot rotation error: ${err.message}`);
  }
}

/**
 * Captures a JPEG snapshot from the Alphatech doorbell, archives it with a timestamp
 * via ioBroker's writeFile(), updates `latest.jpg` for VIS, sends the photo via Telegram,
 * and rotates old files.
 */
async function captureAndSendDoorbellSnapshot() {
  if (isCapturingSnapshot) {
    console.log("[Terrassen-Klingel] Snapshot capture already in progress, skipping duplicate.");
    return;
  }
  isCapturingSnapshot = true;

  try {
    const imageBuffer = await fetchSnapshotBuffer(DOORBELL_SNAPSHOT_URL, SNAPSHOT_HTTP_TIMEOUT_MS);

    // Verify JPEG magic bytes (FF D8) to avoid saving HTML error pages
    if (imageBuffer.length < 2 || imageBuffer[0] !== 0xff || imageBuffer[1] !== 0xd8) {
      throw new Error(`Invalid JPEG payload received (${imageBuffer.length} bytes)`);
    }

    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const fileStamp =
      `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_` +
      `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
    const displayTime =
      `${pad(now.getDate())}.${pad(now.getMonth() + 1)}.${now.getFullYear()} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    const visArchiveRelPath = `${SNAPSHOT_VIS_SUBDIR}/klingel_${fileStamp}.jpg`;
    const visLatestRelPath = `${SNAPSHOT_VIS_SUBDIR}/${SNAPSHOT_LATEST_FILE}`;

    // Save archived snapshot and latest.jpg into vis.0 storage via ioBroker native writeFile()
    await writeVisFileAsync(SNAPSHOT_VIS_ADAPTER, visArchiveRelPath, imageBuffer);
    await writeVisFileAsync(SNAPSHOT_VIS_ADAPTER, visLatestRelPath, imageBuffer);

    // Write temp copy to /tmp for telegram.0 file attachment
    await fs.promises.writeFile(SNAPSHOT_TEMP_PATH, imageBuffer);

    console.log(
      `[Terrassen-Klingel] Doorbell snapshot saved (${imageBuffer.length} bytes): ${SNAPSHOT_VIS_ADAPTER}/${visArchiveRelPath}`,
    );

    // Send captured photo via Telegram adapter
    sendTo(TELEGRAM_INSTANCE, "send", {
      text: SNAPSHOT_TEMP_PATH,
      caption: `🚪 Es klingelt an der Haustür (${displayTime})`,
    });

    await cleanupOldSnapshots();
  } catch (err) {
    console.error(`[Terrassen-Klingel] Doorbell snapshot failed: ${err.message}`);
  } finally {
    isCapturingSnapshot = false;
  }
}

// Trigger reagiert nur, wenn das Telefon anfängt zu klingeln (ringing wechselt auf true)
on({ id: ID_RINGING, val: true }, () => {
  if (ringingTimeout) clearTimeout(ringingTimeout);

  // 1 Sekunde Verzögerung (Timeout), damit der TR-064 Adapter die Anruferdaten
  // aus der FRITZ!Box auslesen und die Datenpunkte befüllen kann, bevor wir sie abfragen.
  ringingTimeout = setTimeout(() => {
    ringingTimeout = null;
    // Aktuelle Werte des eingegangenen Anrufs abfragen
    const callerName = getState(ID_CALLER_NAME)?.val;
    const callerNumber = getState(ID_CALLER_NUMBER)?.val;

    // Rufnummer säubern und in String konvertieren, falls vorhanden
    const formattedNumber = callerNumber ? String(callerNumber).trim() : "";

    // Prüfung, ob es sich um die Türsprechanlage handelt (Name matches or number is 621 / **621)
    const isDoorbell =
      (callerName && String(callerName).trim() === DOORBELL_NAME) ||
      formattedNumber === DOORBELL_NUMBER ||
      formattedNumber === `**${DOORBELL_NUMBER}`;

    let speakText = "";
    let notifyText = "";
    let category = "Telefon";
    let notifyPriority = 2;

    if (isDoorbell) {
      // Wenn es an der Haustür klingelt
      speakText = "Es klingelt an der Haustür.";
      notifyText = "Es klingelt an der Haustür!";
      category = "Haustür";
      notifyPriority = 5; // Higher Gotify priority for audible alert
      triggerVisualAlert();

      // Schedule snapshot capture after configured delay
      if (snapshotTimeout) clearTimeout(snapshotTimeout);
      snapshotTimeout = setTimeout(() => {
        snapshotTimeout = null;
        captureAndSendDoorbellSnapshot();
      }, SNAPSHOT_DELAY_MS);
    } else {
      // Standard-Sprachausgabe für normale Anrufe (falls der Anrufer unbekannt ist)
      speakText = "Das Telefon klingelt";
      let isKnown = false;
      let who = "unbekannt";

      // Prüfung, ob ein gültiger Name im Telefonbuch der FRITZ!Box existiert:
      // Der Name darf nicht leer, "unknown", "Unbekannt" oder identisch mit der Rufnummer sein.
      if (
        callerName &&
        String(callerName).trim() !== "" &&
        String(callerName).trim() !== "unknown" &&
        String(callerName).trim() !== "Unbekannt" &&
        String(callerName).trim() !== formattedNumber
      ) {
        // Wenn ein Name gefunden wurde, diesen als Identität hinterlegen
        who = String(callerName).trim();
        isKnown = true; // Flag setzen, dass der Anrufer im Telefonbuch existiert
      } else if (formattedNumber) {
        // Falls kein Name existiert, aber eine Nummer übertragen wurde
        who = `Nummer ${formattedNumber}`;
      }

      // Wenn der Anrufer im Telefonbuch bekannt ist, passen wir den Ansagetext an
      if (isKnown) {
        speakText = `${who} ruft an.`;
      }
      notifyText = `Anruf von ${who}`;
    }

    // 1. Sprachausgabe auf der Terrasse via SayIt auslösen
    if (existsState(ID_SAYIT_TEXT)) {
      // Lautstärke vor der Ansage auf 50% anheben
      if (existsState(ID_SAYIT_VOLUME)) {
        setState(ID_SAYIT_VOLUME, 50);
      }

      // Ansage ausgeben
      setState(ID_SAYIT_TEXT, speakText);

      // Lautstärke nach 7 Sekunden (ausreichend Zeit für den Sprechtext) wieder auf 40% herabsetzen
      if (existsState(ID_SAYIT_VOLUME)) {
        setStateDelayed(ID_SAYIT_VOLUME, 40, 7000, false);
      }
    } else {
      console.warn(`[Terrassen-Klingel] SayIt-Datenpunkt ${ID_SAYIT_TEXT} existiert nicht.`);
    }

    // 2. Text-Benachrichtigungen an Telegram und Gotify via globale Funktion senden
    sendGlobalNotify(notifyText, category, notifyPriority);
  }, 1000);
});

// Clean up all active timers on script stop or restart
onStop((callback) => {
  clearBlinkTimeouts();
  if (ringingTimeout) clearTimeout(ringingTimeout);
  if (snapshotTimeout) clearTimeout(snapshotTimeout);
  callback();
});
