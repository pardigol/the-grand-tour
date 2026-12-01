// Grafikstufen: Je nach Gerät (Controller/Tastatur = Computer, iPad = Touch) startet das Spiel mit der
// passenden Stufe. Läuft es trotzdem ruckelig, schaltet es von selbst eine Stufe herunter.
// Zum Ausprobieren: ?qualitaet=hoch, ?qualitaet=mittel oder ?qualitaet=niedrig an die Adresse hängen.

export const STUFEN = {
  hoch: { name: 'hoch', pixel: 2, schatten: 2048, bloom: true, msaa: 4 },
  mittel: { name: 'mittel', pixel: 1.5, schatten: 2048, bloom: true, msaa: 4 },
  niedrig: { name: 'niedrig', pixel: 1, schatten: 1024, bloom: false, msaa: 2 },
};
const REIHE = ['hoch', 'mittel', 'niedrig'];

// Welche Stufe passt zur gewählten Steuerung?
export function stufeFuer(steuerung) {
  const wunsch = new URLSearchParams(location.search).get('qualitaet');
  if (STUFEN[wunsch]) return wunsch;
  return steuerung === 'touch' ? 'mittel' : 'hoch';
}

// alle Sonnenlichter mit Schatten (Strecke, Stadt, Park) – die Welten tragen sich hier ein
const sonnen = new Set();
let name = 'mittel';

function schatten(licht) {
  const n = STUFEN[name].schatten;
  if (licht.shadow.mapSize.x === n) return;
  licht.shadow.mapSize.set(n, n);
  if (licht.shadow.map) {
    licht.shadow.map.dispose();
    licht.shadow.map = null;
  }
}

export function sonneRegistrieren(licht) {
  sonnen.add(licht);
  schatten(licht);
}

export function createQuality({ renderer, composer, rt, bloom, onChange }) {
  let fest = !!STUFEN[new URLSearchParams(location.search).get('qualitaet')];

  function anwenden() {
    const s = STUFEN[name];
    const pr = Math.min(window.devicePixelRatio || 1, s.pixel);
    renderer.setPixelRatio(pr);
    composer.setPixelRatio(pr);
    bloom.enabled = s.bloom;
    for (const t of [composer.renderTarget1, composer.renderTarget2]) {
      if (t.samples !== s.msaa) {
        t.samples = s.msaa;
        t.dispose();
      }
    }
    sonnen.forEach(schatten);
    onChange?.(s);
  }

  // Frame-Zeit beobachten: dauert es lange, eine Stufe niedriger (nie automatisch wieder hoch)
  let summe = 0;
  let anzahl = 0;
  let ruhe = 3; // die ersten Sekunden nach dem Start oder Szenenwechsel zählen nicht
  function beobachten(echt) {
    if (fest || name === 'niedrig' || document.visibilityState !== 'visible') return;
    if (echt > 0.25) return;
    if (ruhe > 0) {
      ruhe -= echt;
      return;
    }
    summe += echt;
    anzahl++;
    if (summe >= 4) {
      const fps = anzahl / summe;
      summe = 0;
      anzahl = 0;
      if (fps < 38) {
        name = REIHE[REIHE.indexOf(name) + 1];
        ruhe = 3;
        anwenden();
      }
    }
  }

  return {
    get name() {
      return name;
    },
    get stufe() {
      return STUFEN[name];
    },
    fuerSteuerung(steuerung) {
      name = stufeFuer(steuerung);
      summe = 0;
      anzahl = 0;
      ruhe = 3;
      anwenden();
    },
    beobachten,
    pause() {
      ruhe = 3;
      summe = 0;
      anzahl = 0;
    },
  };
}
