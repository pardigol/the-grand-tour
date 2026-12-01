// Wetter für die Rennen: klar, Regen oder Nebel. Regen und Nebel machen das Licht grauer,
// den Dunst dichter und lassen es regnen (mit Rauschen im Ton). Nach dem Rennen wird alles zurückgestellt.
import * as THREE from 'three';
import { CONFIG } from './config.js';

export const WETTER = ['klar', 'regen', 'nebel'];

// Welches Wetter gibt es diesmal? Reihenfolge: Adresse (?wetter=regen), dann config.js, sonst Zufall
export function waehleWetter() {
  const wunsch = new URLSearchParams(location.search).get('wetter') || CONFIG.wetter || 'zufall';
  if (WETTER.includes(wunsch)) return wunsch;
  const r = Math.random();
  return r < 0.6 ? 'klar' : r < 0.85 ? 'regen' : 'nebel';
}

const REGEN_VS = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCam;
  uniform vec3 uBox;
  uniform float uLen;
  attribute vec3 aStart;
  attribute float aEnde;
  varying float vA;
  void main() {
    vec3 p = aStart * uBox;
    vec3 w = vec3(
      mod(p.x - uCam.x, uBox.x) - uBox.x * 0.5,
      mod(p.y - uTime * 26.0 - uCam.y, uBox.y) - uBox.y * 0.5,
      mod(p.z - uCam.z, uBox.z) - uBox.z * 0.5
    );
    w += uCam;
    w.y += aEnde * uLen;
    w.x += aEnde * uLen * 0.10;
    vA = (1.0 - aEnde * 0.7) * 0.5;
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  }
`;
const REGEN_FS = /* glsl */ `
  varying float vA;
  void main() { gl_FragColor = vec4(0.78, 0.84, 0.92, vA); }
`;

function regenNetz(anzahl) {
  const g = new THREE.BufferGeometry();
  const start = new Float32Array(anzahl * 2 * 3);
  const ende = new Float32Array(anzahl * 2);
  for (let i = 0; i < anzahl; i++) {
    const x = Math.random();
    const y = Math.random();
    const z = Math.random();
    for (let k = 0; k < 2; k++) {
      start.set([x, y, z], (i * 2 + k) * 3);
      ende[i * 2 + k] = k;
    }
  }
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(anzahl * 2 * 3), 3));
  g.setAttribute('aStart', new THREE.BufferAttribute(start, 3));
  g.setAttribute('aEnde', new THREE.BufferAttribute(ende, 1));
  const m = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uBox: { value: new THREE.Vector3(44, 26, 44) }, uLen: { value: 0.7 } },
    vertexShader: REGEN_VS,
    fragmentShader: REGEN_FS,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  const lines = new THREE.LineSegments(g, m);
  lines.frustumCulled = false;
  lines.renderOrder = 10;
  return lines;
}

export function createWetter(app) {
  let aktiv = null; // { welt, art, orig, regen }
  let zeit = 0;

  function lichter(scene) {
    const hemi = [];
    scene.traverse((o) => o.isHemisphereLight && hemi.push(o));
    return hemi;
  }

  function zurueck() {
    if (!aktiv) return;
    const { welt, orig, regen } = aktiv;
    const sc = welt.scene;
    if (regen) {
      sc.remove(regen);
      regen.geometry.dispose();
      regen.material.dispose();
    }
    if (sc.fog) {
      sc.fog.color.copy(orig.fogColor);
      sc.fog.density = orig.fogDichte;
    }
    if (welt.sun) welt.sun.intensity = orig.sonne;
    lichter(sc).forEach((h, i) => (h.intensity = orig.hemi[i] ?? h.intensity));
    sc.environmentIntensity = orig.umgebung;
    if (welt.sky) {
      const u = welt.sky.material.uniforms;
      u.turbidity.value = orig.turbidity;
      u.rayleigh.value = orig.rayleigh;
    }
    app.audio.setRain?.(0);
    aktiv = null;
  }

  function setze(art, welt = app.world) {
    zurueck();
    if (art === 'klar' || !welt?.scene) return;
    const sc = welt.scene;
    const u = welt.sky?.material.uniforms;
    aktiv = {
      welt,
      art,
      regen: null,
      orig: {
        fogColor: sc.fog ? sc.fog.color.clone() : new THREE.Color(),
        fogDichte: sc.fog ? sc.fog.density : 0,
        sonne: welt.sun ? welt.sun.intensity : 0,
        hemi: lichter(sc).map((h) => h.intensity),
        umgebung: sc.environmentIntensity ?? 1,
        turbidity: u ? u.turbidity.value : 0,
        rayleigh: u ? u.rayleigh.value : 0,
      },
    };
    const regen = art === 'regen';
    if (sc.fog) {
      sc.fog.color.set(regen ? '#7d858c' : '#c3c9cc');
      sc.fog.density = regen ? Math.max(sc.fog.density * 2.2, 0.0045) : 0.0115;
    }
    if (welt.sun) welt.sun.intensity *= regen ? 0.35 : 0.5;
    lichter(sc).forEach((h) => (h.intensity *= regen ? 0.85 : 0.9));
    sc.environmentIntensity = aktiv.orig.umgebung * (regen ? 0.6 : 0.75);
    if (u) {
      u.turbidity.value = regen ? 20 : 12;
      u.rayleigh.value = regen ? 0.6 : 1.2;
    }
    if (regen) {
      const n = app.quality?.name === 'niedrig' ? 1500 : app.quality?.name === 'mittel' ? 2800 : 4500;
      aktiv.regen = regenNetz(n);
      sc.add(aktiv.regen);
      app.audio.setRain?.(1);
    }
  }

  return {
    setze,
    entfernen: zurueck,
    get art() {
      return aktiv?.art ?? 'klar';
    },
    update(dt, camera) {
      zeit += dt;
      if (!aktiv?.regen) return;
      const u = aktiv.regen.material.uniforms;
      u.uTime.value = zeit;
      u.uCam.value.copy(camera.position);
      u.uLen.value = 0.45 + Math.min(1, (app.speedHint ?? 0) / 20) * 0.5;
    },
  };
}
