/* eslint-env es2022 */
// =============================================================================
// MUSIK-LICHTSTEUERUNG v2.0 (OPTIMIERT: OHNE AUDIO-UNTERBRECHUNG)
// =============================================================================

// --- 1. DEFINITIONEN ---
const ID_ILLU = "alias.0.draussen.licht.CURRENT_ILLUMINATION";
const ID_FERNSEHLICHT = "alias.0.wohnzimmer.licht.fernsehlicht.POWER";
const ID_GALAXIE = "alias.0.wohnzimmer.licht.Galaxie.POWER";
const ID_QUADER = "alias.0.wohnzimmer.licht.quader.on";
const ID_SPIRALE = "alias.0.wohnzimmer.licht.stehlampe.power";

const LUX_ON_THRESHOLD = 300;
const LUX_OFF_THRESHOLD = 500;
const LUX_COOLDOWN_MS = 10 * 60 * 1000; // 10 min cooldown against cloud-induced Lux toggling
const ENABLE_NOTIFY = true;

// Harmony Aktivitäten (Musik-Gruppe)
const HARMONY_MUSIK = [
  "harmony.0.Harmony_Wozi.activities.Online_Music",
  "harmony.0.Harmony_Wozi.activities.Plattenspieler",
  "harmony.0.Harmony_Wozi.activities.Chromecast_Musik",
];

let autoModusMusik = false; // Merker für Automatik-Schaltung
let lastLuxSwitchAt = 0;

// --- 2. HILFSFUNKTIONEN ---

function istNachtZeit() {
  return compareTime(getAstroDate("sunrise"), getAstroDate("goldenHour"), "not between");
}

function istDunkelMusik() {
  const lux = getState(ID_ILLU)?.val || 0;
  return istNachtZeit() || lux <= LUX_ON_THRESHOLD;
}

function musikAktiv() {
  return HARMONY_MUSIK.some((id) => getState(id)?.val === 2);
}

// --- 3. HAUPTLOGIK ---

on({ id: [...HARMONY_MUSIK, ID_ILLU], change: "ne" }, async (obj) => {
  const lux = getState(ID_ILLU)?.val || 0;
  const amHoeren = musikAktiv();
  const quaderAn = getState(ID_QUADER)?.val;
  const istLuxAenderung = obj.id === ID_ILLU;
  const now = Date.now();

  // Respect cooldown for pure Lux-driven switches (Harmony start/stop always reacts immediately)
  if (istLuxAenderung && now - lastLuxSwitchAt < LUX_COOLDOWN_MS) {
    return;
  }

  // FALL A: MUSIK-MODUS STARTEN
  if (amHoeren && istDunkelMusik() && !quaderAn) {
    autoModusMusik = true;
    if (istLuxAenderung) lastLuxSwitchAt = now;

    setState(ID_FERNSEHLICHT, false); // TV Licht aus
    setStateDelayed(ID_GALAXIE, true, 1000, true);
    setStateDelayed(ID_QUADER, true, 2000, true);

    if (ENABLE_NOTIFY) {
      sendTo("telegram", "send", { text: "+++ 🎵 Musikmodus aktiviert +++" });
    }
  }

  // FALL B: AUSSCHALTEN DURCH AKTIVITÄTS-ENDE
  else if (!amHoeren && quaderAn && !istLuxAenderung) {
    autoModusMusik = false;

    setState(ID_GALAXIE, false);
    setStateDelayed(ID_QUADER, false, 1000, true);
    setStateDelayed(ID_SPIRALE, false, 2000, true);
  }

  // FALL C: ZU HELL WÄHREND MUSIK (only during daytime, never after goldenHour!)
  else if (!istNachtZeit() && lux > LUX_OFF_THRESHOLD && quaderAn && amHoeren && autoModusMusik) {
    autoModusMusik = false;
    lastLuxSwitchAt = now;

    setState(ID_GALAXIE, false);
    setStateDelayed(ID_QUADER, false, 1000, true);

    if (ENABLE_NOTIFY) {
      sendTo("telegram", "send", {
        text: "+++ ☀️ Musiklicht aus (hell genug) +++",
      });
    }
  }
});
