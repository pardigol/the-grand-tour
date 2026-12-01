// 5. TESTSTRECKE – selbst fahren! (Platzhalter für das spätere Spiel)
import * as THREE from 'three';
import { modeName } from './mode.js';
import { CONFIG } from '../config.js';
import { updateCharacter, loadCharacters } from '../storage.js';
import { waehleWetter } from '../wetter.js';
import { el, esc, btn, formatTime } from './common.js';
import { WHEEL_R } from '../bike.js';
import { groupsetById } from '../brands.js';
import { clamp, damp } from '../noise.js';
import { Minimap } from '../minimap.js';
import { Rivals, RIVALS } from '../rivals.js';

const MASS = 78;
const G = 9.81;
const GEAR = 3.6; // Radumdrehungen pro Kurbelumdrehung
const CHECKPOINTS = [0.25, 0.5, 0.75];
const RACE_LAPS = CONFIG.raceLaps;

// Kamera-Ansichten: yaw = Winkel um den Fahrer (0 = hinten), pitch = Höhe, dist = Abstand
const VIEWS = [
  { name: 'Hinten', yaw: 0, pitch: 0.32, dist: 4.4 },
  { name: 'Seite', yaw: Math.PI / 2, pitch: 0.12, dist: 4.6 },
  { name: 'Von oben', yaw: 0, pitch: 1.3, dist: 12 },
  { name: 'Von vorne', yaw: Math.PI, pitch: 0.16, dist: 4.2 },
];

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const dampAngle = (a, b, rate, dt) => a + wrapAngle(b - a) * (1 - Math.exp(-rate * dt));

export function createRideScene(app) {
  let root;
  let char;
  const st = {};
  const ground = {};
  const tmp = {};
  let pauseIndex = 0;
  let minimap;
  let rivals;
  // Online-Rennen gegen einen Freund
  let online = false;
  let onlineRivals = null;
  let restarting = false;
  let sendT = 0;
  const rivalsByWorld = new Map(); // eigene Gegner je Welt (Landstraße / Wald)
  let resultIndex = 0;
  const cam = { view: 0, yawOff: 0, pitchOff: 0, idle: 0, yaw: 0, pitch: 0.32, dist: 4.4, heading: 0 };
  let confetti = null; // buntes Konfetti im Ziel

  const CONFETTI_COLORS = ['#ff4d6d', '#ffd23f', '#3bceac', '#4daaff', '#ff9f1c', '#c77dff'];

  // Konfetti-Platzen im Ziel: bunte Punkte fliegen nach oben und fallen dann herab
  function spawnConfetti(x, y, z) {
    const n = 160;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const vel = new Float32Array(n * 3);
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      pos[i * 3] = x;
      pos[i * 3 + 1] = y + 1.4;
      pos[i * 3 + 2] = z;
      const a = Math.random() * Math.PI * 2;
      const speed = 1.5 + Math.random() * 2.5;
      vel[i * 3] = Math.cos(a) * speed;
      vel[i * 3 + 1] = 3 + Math.random() * 3;
      vel[i * 3 + 2] = Math.sin(a) * speed;
      c.set(CONFETTI_COLORS[i % CONFETTI_COLORS.length]);
      c.toArray(col, i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({ size: 0.12, vertexColors: true, transparent: true, depthWrite: false });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    app.world.scene.add(points);
    confetti = { points, vel, age: 0 };
  }

  function clearConfetti() {
    if (!confetti) return;
    app.world.scene.remove(confetti.points);
    confetti.points.geometry.dispose();
    confetti.points.material.dispose();
    confetti = null;
  }

  function updateConfetti(dt) {
    if (!confetti) return;
    confetti.age += dt;
    const p = confetti.points.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      confetti.vel[i * 3 + 1] -= 2.5 * dt;
      p.setXYZ(i, p.getX(i) + confetti.vel[i * 3] * dt, p.getY(i) + confetti.vel[i * 3 + 1] * dt, p.getZ(i) + confetti.vel[i * 3 + 2] * dt);
    }
    p.needsUpdate = true;
    confetti.points.material.opacity = Math.max(0, 1 - confetti.age / 3);
    if (confetti.age > 3.2) clearConfetti();
  }

  // Kamera kreist um den Fahrer: rechter Stick dreht, Klick auf den Stick wechselt die Ansicht
  function updateCamera(dt, snap = false) {
    const inp = app.input;
    const v = VIEWS[cam.view];
    if (inp.lookX || inp.lookY) {
      cam.idle = 0;
      cam.yawOff += inp.lookX * 2.6 * dt;
      cam.pitchOff -= inp.lookY * 1.5 * dt;
    } else {
      cam.idle += dt;
      // Nach kurzer Pause schwenkt die Kamera zurück in die gewählte Ansicht
      if (cam.idle > 1.5) {
        cam.yawOff = damp(cam.yawOff, 0, 2, dt);
        cam.pitchOff = damp(cam.pitchOff, 0, 2, dt);
      }
    }
    cam.yawOff = wrapAngle(cam.yawOff);
    const pitch = clamp(v.pitch + cam.pitchOff, 0.04, 1.45);
    cam.pitchOff = pitch - v.pitch;
    if (snap) {
      cam.yaw = v.yaw + cam.yawOff;
      cam.pitch = pitch;
      cam.dist = v.dist;
      cam.heading = st.heading;
    } else {
      cam.yaw = dampAngle(cam.yaw, v.yaw + cam.yawOff, 6, dt);
      cam.pitch = damp(cam.pitch, pitch, 6, dt);
      cam.dist = damp(cam.dist, v.dist, 4, dt);
      cam.heading = dampAngle(cam.heading, st.heading, 5, dt);
    }

    const c = app.camera;
    const ang = cam.heading + Math.PI + cam.yaw;
    const flat = Math.cos(cam.pitch) * cam.dist;
    c.position.set(
      st.x + Math.sin(ang) * flat,
      st.h + 0.9 + Math.sin(cam.pitch) * cam.dist,
      st.z + Math.cos(ang) * flat,
    );
    const ground = app.world.terrainHeight(c.position.x, c.position.z) + 0.6;
    if (c.position.y < ground) c.position.y = ground;
    // Von hinten etwas nach vorne schauen, sonst direkt auf den Fahrer
    const ahead = 2.5 * Math.max(0, Math.cos(cam.yaw)) * (1 - cam.pitch / 1.5);
    c.lookAt(st.x + Math.sin(st.heading) * ahead, st.h + 0.9, st.z + Math.cos(st.heading) * ahead);
    // Beim Sprint wird das Bild etwas weiter – fühlt sich schneller an
    const fov = 58 + Math.min(st.speed, 20) * 0.9 + (st.sprint === 'active' ? 7 : 0);
    c.fov = snap ? fov : damp(c.fov, fov, 3, dt);
    c.updateProjectionMatrix();

    if (inp.pressed('view')) {
      cam.view = (cam.view + 1) % VIEWS.length;
      cam.yawOff = 0;
      cam.pitchOff = 0;
      app.audio.nav();
      const t = $('.view-toast');
      t.textContent = `Kamera: ${VIEWS[cam.view].name}`;
      t.classList.remove('show');
      void t.offsetWidth;
      t.classList.add('show');
    }
  }

  function $(s) {
    return root.querySelector(s);
  }

  function setPaused(p) {
    st.paused = p;
    pauseIndex = 0;
    $('.pause').classList.toggle('show', p);
    renderPause();
    app.audio.setWind(0);
    if (p) app.audio.back();
    else app.audio.select();
  }

  function renderPause() {
    // nur die Einträge des Pause-Menüs (das Ergebnis-Fenster nutzt dieselben Bausteine)
    root.querySelectorAll('.pause-item:not(.result-item)').forEach((e, i) => e.classList.toggle('selected', i === pauseIndex));
  }

  // Zurückgelegte Meter ab der Startlinie (vor dem Start negativ)
  function playerProgress() {
    const L = app.world.length;
    return st.lap === 0 ? st.lastS - L : (st.lap - 1) * L + st.lastS;
  }

  function currentPlace() {
    if (st.place) return st.place;
    const me = playerProgress();
    let ahead = 0;
    for (const r of rivals.list) if (r.finished != null || rivals.progress(r) > me) ahead++;
    return ahead + 1;
  }

  // Nachrichten vom Online-Gegner
  function onNet(msg) {
    if (!root || !online) return;
    const r = onlineRivals?.list[0];
    if (msg.t === 's' && r) {
      r.net = { ...msg, at: performance.now() };
    } else if (msg.t === 'bereit') {
      st.partnerBereit = true;
    } else if (msg.t === 'start') {
      // Der andere hat „Nochmal fahren“ gewählt
      restarting = true;
      app.go('ride', { character: char, online: true });
    } else if (msg.t === 'closed' || msg.t === 'error') {
      banner('Verbindung getrennt', 'Dein Gegner ist nicht mehr da');
      app.audio.error();
      online = false;
      onlineRivals?.hide();
      app.online.close();
    }
  }

  // Pokal für Platz 1–3 (allein: für eine neue Bestzeit) und die drei besten Rennzeiten merken
  function pokaleVergeben() {
    if (online || st.finishTime == null) return null;
    const fresh = loadCharacters().find((c) => c.id === char.id) || char;
    const art = app.mode || 'road'; // Bestzeiten getrennt für Rennrad, Cycle Cross und Zeitfahren
    const alle = fresh.besteZeiten && !Array.isArray(fresh.besteZeiten) ? fresh.besteZeiten : {};
    const alt = Array.isArray(alle[art]) ? alle[art] : [];
    const neueBestzeit = alt.length > 0 && st.finishTime < alt[0];
    const zeiten = [...alt, st.finishTime].sort((a, b) => a - b).slice(0, 3);
    let pokal = null;
    if (rivals.list.length) pokal = st.place === 1 ? 'gold' : st.place === 2 ? 'silber' : st.place === 3 ? 'bronze' : null;
    else if (neueBestzeit) pokal = 'gold';
    const pokale = { gold: 0, silber: 0, bronze: 0, ...(fresh.pokale || {}) };
    if (pokal) pokale[pokal]++;
    char = { ...fresh, besteZeiten: { ...alle, [art]: zeiten }, pokale };
    updateCharacter(char);
    return { pokal, zeiten, neueBestzeit };
  }

  function showResult() {
    const L = app.world.length;
    const rows = [
      { name: char.name, number: char.number, color: char.jersey, me: true, t: st.finishTime, p: playerProgress() },
      ...rivals.list.map((r) => ({ name: r.name, number: r.number, color: r.jersey, t: r.finished, p: rivals.progress(r) })),
    ];
    rows.sort((a, b) => (a.t != null && b.t != null ? a.t - b.t : a.t != null ? -1 : b.t != null ? 1 : b.p - a.p));
    $('.result-list').innerHTML = rows
      .map(
        (r, i) => `<div class="result-row ${r.me ? 'me' : ''}">
          <b>${i + 1}.</b><i style="background:${r.color}"></i><span class="mini-plate"><span>${r.number}</span></span>
          <span class="result-name">${esc(r.name)}</span>
          <span class="result-time">${r.t != null ? formatTime(r.t) : `noch ${Math.max(1, Math.ceil((RACE_LAPS * L - r.p) / 1000 * 10) / 10)} km`}</span>
        </div>`,
      )
      .join('');
    $('.result-title').textContent = !rivals.list.length
      ? `Ziel! ${formatTime(st.finishTime)}`
      : st.place === 1
        ? 'Sieg! Du bist Erster!'
        : `Ziel! Du bist ${st.place}.`;
    const b = pokaleVergeben();
    const NAMEN = { gold: '🏆 Gold-Pokal!', silber: '🥈 Silber-Pokal!', bronze: '🥉 Bronze-Pokal!' };
    $('.result-extra').innerHTML = b
      ? `${b.pokal ? `<div class="pokal pokal-${b.pokal}">${NAMEN[b.pokal]}</div>` : ''}
         <div class="bestzeiten"><span>Deine besten Rennzeiten</span>${b.zeiten
           .map((z, i) => `<b class="${z === st.finishTime ? 'jetzt' : ''}">${i + 1}. ${formatTime(z)}</b>`)
           .join('')}</div>`
      : '';
    resultIndex = 0;
    renderResult();
    $('.result').classList.add('show');
    st.showResult = true;
  }

  function renderResult() {
    root.querySelectorAll('.result-item').forEach((e, i) => e.classList.toggle('selected', i === resultIndex));
  }

  // Sturz: kurz liegen bleiben, danach an der Stelle resumeS/resumeLat weiterfahren
  function crash(title, hint, resumeS = null, resumeLat = 0) {
    st.crash = 1.8;
    st.speed = 0;
    st.air = false;
    st.cruise = false;
    st.resumeS = resumeS;
    st.resumeLat = resumeLat;
    root.querySelector('.cruise-badge')?.classList.remove('on');
    banner(title, hint);
    app.audio.error();
    app.audio.noiseBurst(0.25, { vol: 0.5, freq: 180, type: 'lowpass' });
    app.input.rumble(1, 450);
  }

  function banner(text, sub = '') {
    const b = $('.banner');
    b.innerHTML = `<div>${text}</div>${sub ? `<small>${sub}</small>` : ''}`;
    b.classList.remove('show');
    void b.offsetWidth;
    b.classList.add('show');
  }

  return {
    enter({ character, online: wantOnline }) {
      char = character;
      online = !!wantOnline && app.online.connected && !!app.online.remote;
      const wasRestart = restarting;
      restarting = false;
      root = el(`
        <div class="screen ride-screen">
          <div class="hud-top">
            <div class="hud-box hud-place"><label>Platz</label><b class="place">–</b></div>
            <div class="hud-box"><label>Runde</label><b class="lap">–</b></div>
            <div class="hud-box hud-zeit"><label>Zeit</label><b class="time">0:00.0</b></div>
            <div class="hud-box"><label>Bestzeit</label><b class="best">${formatTime(char.bestLap)}</b></div>
          </div>
          <div class="hud-map">
            <div class="hud-rider">
              <div class="mini-plate"><span>${char.number}</span></div>
              <div><div class="rider-name">${esc(char.name)}</div><div class="rider-sub">Teststrecke · ${modeName(app.mode)}</div></div>
            </div>
            <canvas class="minimap"></canvas>
          </div>
          <div class="view-toast"></div>
          <div class="draft-badge">
            <span class="draft-icon">≋</span>
            <div class="draft-text"><b>Windschatten</b><small class="draft-name"></small></div>
            <div class="draft-meter"><i></i></div>
          </div>
          <div class="cruise-badge">${btn('B')} Dauertreten an</div>
          <div class="sprint-bar ready">
            <div class="sprint-fill"></div>
            <i class="sprint-mark" style="left:${CONFIG.sprint.abLadung * 100}%"></i>
            <div class="sprint-label"><span class="sprint-text">SPRINT</span><span class="sprint-info"></span></div>
          </div>
          <div class="speedo">
            <svg viewBox="0 0 200 200">
              <circle class="speedo-bg" cx="100" cy="100" r="80" pathLength="100"/>
              <circle class="speedo-fill" cx="100" cy="100" r="80" pathLength="100"/>
            </svg>
            <div class="speedo-val"><b>0</b><span>km/h</span></div>
          </div>
          <button class="touch-pause" data-act="pause" aria-label="Pause">❚❚</button>
          <div class="controls-help touch-help">
            <div><b>◀ ▶</b> Links oder rechts halten: lenken</div>
            <div><b>▲</b> Nach oben wischen: losfahren</div>
            <div><b>▲▲</b> Nochmal nach oben: Sprint</div>
            <div><b>▼</b> Nach unten wischen: bremsen</div>
            <div><b>◀▶</b> Beide Seiten halten: landen nach Drops</div>
          </div>
          <div class="controls-help keys-help">
            <div><b>W</b> / <b>↑</b> Treten</div>
            <div><b>T</b> Dauertreten an/aus</div>
            <div><b>S</b> / <b>↓</b> Bremsen</div>
            <div><b>Leertaste</b> Sprint</div>
            <div><b>A</b> <b>D</b> / <b>← →</b> Lenken</div>
            <div><b>Q</b>+<b>E</b> Landen nach Drops</div>
            <div><b>C</b> Ansicht wechseln · <b>K</b> Klingel</div>
            <div><b>Esc</b> Pause</div>
          </div>
          <div class="controls-help pad-help">
            <div>${btn('A')} Treten</div>
            <div>${btn('B')} Dauertreten an/aus</div>
            <div>${btn('Y')} Bremsen</div>
            <div>${btn('X')} Sprint</div>
            <div>${btn('LB')}+${btn('RB')} Landen nach Drops</div>
            <div>${btn('LT')}${btn('RT')} Lenken</div>
            <div><span class="btn btn-stick">L</span> leicht lenken</div>
            <div><span class="btn btn-stick">R</span> Kamera drehen</div>
            <div><span class="btn btn-stick">R</span>drücken: Ansicht wechseln</div>
            <div><span class="btn btn-opt">☰</span> Pause</div>
          </div>
          <div class="banner"></div>
          <div class="drop-hint"></div>
          <div class="countdown"></div>
          <div class="result">
            <div class="pause-box result-box">
              <h2 class="result-title"></h2>
              <div class="result-list"></div>
              <div class="result-extra"></div>
              <div class="pause-item result-item">Nochmal fahren</div>
              <div class="pause-item result-item">Zurück zum Hauptmenü</div>
            </div>
          </div>
          <div class="pause">
            <div class="pause-box">
              <h2>Pause</h2>
              <div class="pause-item">Weiterfahren</div>
              <div class="pause-item">Zurück zum Hauptmenü</div>
            </div>
          </div>
        </div>`);
      app.ui.append(root);
      setTimeout(() => root?.querySelectorAll('.controls-help').forEach((h) => h.classList.add('fade')), 12000);
      // iPad: Pause- und Ergebnis-Einträge antippen
      root.querySelectorAll('.pause-item:not(.result-item)').forEach((e, i) =>
        e.addEventListener('click', () => {
          pauseIndex = i;
          renderPause();
          app.input.inject('confirm');
        }),
      );
      root.querySelectorAll('.result-item').forEach((e, i) =>
        e.addEventListener('click', () => {
          resultIndex = i;
          renderResult();
          app.input.inject('confirm');
        }),
      );
      minimap = new Minimap(app.world, $('.minimap'));

      app.bike.setPlate(char.number, char.name);
      app.bike.applyLook(char);
      app.bike.setTires(app.mode);

      // auf dem schmalen Waldweg weiter in der Mitte starten
      // Online: der Gast startet daneben, damit niemand im anderen steht
      const baseLat = app.world.cx ? 0.7 : 1.5;
      const otherLat = baseLat - (app.world.cx ? 1.3 : 2.2);
      const guest = online && app.online.role === 'guest';
      const p = app.world.poseAt(app.world.length - 14, guest ? otherLat : baseLat, tmp);
      Object.assign(st, {
        x: p.x,
        z: p.z,
        heading: p.heading,
        speed: 0,
        lean: 0,
        steerVis: 0,
        pitch: 0,
        h: p.h,
        lastS: p.s,
        lap: 0,
        lapStart: 0,
        cps: new Set(),
        time: 0,
        paused: false,
        shake: 0,
        air: false, // in der Luft nach einem Drop
        vy: 0,
        bothHeld: -9,
        crash: 0, // Sekunden, die man nach einem Sturz noch liegt
        cruise: false,
        sprint: 'ready', // 'ready' | 'active' | 'charging'
        sprintT: 0,
        // Online: erst warten, bis beide Geräte bereit sind – dann startet der Countdown auf beiden gleichzeitig
        phase: online ? 'warten' : 'countdown',
        countdown: 3,
        partnerBereit: false,
        bereitSenden: 0,
        bereitNachlauf: 0,
        lastCount: 4,
        raceTime: 0,
        place: 0,
        finishTime: null,
        showResult: false,
      });
      // Gegner je Modus: Beim Cycle Cross und beim Zeitfahren fährt man allein gegen die Uhr
      const rivalKey = app.mode;
      if (!rivalsByWorld.has(rivalKey)) {
        // Beim Cycle Cross fährt man allein gegen die Uhr (keine Gegner)
        rivalsByWorld.set(rivalKey, new Rivals(app, app.mode === 'road' ? RIVALS : []));
      }
      rivals = rivalsByWorld.get(rivalKey);
      app.wetter.setze(waehleWetter());
      if (online) {
        // Statt Computer-Gegnern fährt der Freund mit (Position kommt übers Netz)
        onlineRivals?.dispose();
        const rc = app.online.remote.char;
        onlineRivals = new Rivals(app, [{ ...rc, remote: true, power: 0, lane: guest ? baseLat : otherLat }]);
        rivals = onlineRivals;
        app.online.listen(onNet);
        sendT = 0;
        if (!wasRestart) setTimeout(() => root && banner(`Online gegen ${rc.name}`, 'Viel Glück!'), 300);
      }
      app.rivals = rivals; // zum Ausprobieren in der Konsole
      app.rideState = st;
      // Ohne Gegner gibt es keinen Platz anzuzeigen
      $('.hud-place').style.display = rivals.list.length ? '' : 'none';
      app.bike.setTires(app.mode);
      rivals.reset(p.s);
      this.placeBike();
      cam.view = 0;
      cam.yawOff = cam.pitchOff = 0;
      updateCamera(0, true);
      app.fx.uFade.value = 1;
      app.audio.setMusicLevel(0.45);
    },

    placeBike() {
      const b = app.bike.root;
      b.position.set(st.x, st.h, st.z);
      b.rotation.set(-st.pitch, st.heading, st.lean);
      app.focus.set(st.x, st.h, st.z);
    },

    update(dt) {
      const inp = app.input;
      app.fx.uFade.value = damp(app.fx.uFade.value, 0, 3, dt);
      app.fx.uBlur.value = damp(app.fx.uBlur.value, 0, 5, dt);
      updateConfetti(dt);

      // Touch-Lenkung nur, solange wirklich gefahren wird (sonst sind Menüs antippbar)
      inp.touchRide = !st.paused && !st.showResult;
      if (st.paused) {
        if (inp.pressed('up') || inp.pressed('down')) {
          pauseIndex = 1 - pauseIndex;
          renderPause();
          app.audio.nav();
        } else if (inp.pressed('back') || inp.pressed('start')) setPaused(false);
        else if (inp.pressed('confirm')) {
          if (pauseIndex === 0) setPaused(false);
          else {
            app.audio.select();
            app.go('menu', { selectId: char.id });
          }
        }
        app.bike.update(0, 0, 0, st.steerVis);
        updateCamera(dt);
        return;
      }
      if (st.showResult) {
        if (inp.pressed('up') || inp.pressed('down')) {
          resultIndex = 1 - resultIndex;
          renderResult();
          app.audio.nav();
        } else if (inp.pressed('confirm')) {
          app.audio.select();
          if (resultIndex === 0) {
            // Online: beide fahren gleichzeitig noch einmal
            if (online) {
              app.online.send({ t: 'start' });
              restarting = true;
            }
            app.go('ride', { character: char, online });
          } else app.go('menu', { selectId: char.id });
          return;
        }
      } else if (inp.pressed('pause') || inp.pressed('start')) {
        setPaused(true);
        return;
      }

      // Online: auf den anderen warten (alle halbe Sekunde „bereit“ schicken)
      if (st.phase === 'warten') {
        st.bereitSenden -= dt;
        if (st.bereitSenden <= 0) {
          st.bereitSenden = 0.5;
          app.online.send({ t: 'bereit' });
        }
        const cd = $('.countdown');
        if (cd.dataset.warten !== '1') {
          cd.dataset.warten = '1';
          cd.textContent = 'Warte …';
          cd.classList.remove('go');
          cd.classList.add('show');
        }
        if (st.partnerBereit) {
          // beide bereit: jetzt gemeinsam los (noch kurz weiter „bereit“ senden, falls eine Nachricht verloren ging)
          app.online.send({ t: 'bereit' });
          st.bereitNachlauf = 2;
          delete cd.dataset.warten;
          st.phase = 'countdown';
        }
      } else if (st.phase === 'countdown') {
        if (st.bereitNachlauf > 0) {
          st.bereitNachlauf -= dt;
          st.bereitSenden -= dt;
          if (st.bereitSenden <= 0) {
            st.bereitSenden = 0.4;
            app.online.send({ t: 'bereit' });
          }
        }
        st.countdown -= dt;
        const n = Math.ceil(st.countdown);
        if (n !== st.lastCount) {
          st.lastCount = n;
          const cd = $('.countdown');
          cd.textContent = n > 0 ? n : 'LOS!';
          cd.classList.toggle('go', n <= 0);
          cd.classList.remove('show');
          void cd.offsetWidth;
          cd.classList.add('show');
          if (n > 0) app.audio.tone(520, 0.25, { type: 'square', vol: 0.08 });
          else {
            app.audio.tone(1040, 0.6, { type: 'square', vol: 0.09 });
            app.input.rumble(0.6, 250);
          }
        }
        if (n <= 0) st.phase = 'race';
      } else {
        st.raceTime += dt;
      }
      // Taste K: Fahrradklingel – Kling-Kling!
      if (inp.pressed('klingel')) app.audio.klingel();
      // ○ / B: Dauertreten ein- und ausschalten
      if (inp.pressed('cruise')) {
        st.cruise = !st.cruise;
        $('.cruise-badge').classList.toggle('on', st.cruise);
        if (st.cruise) app.audio.select();
        else app.audio.back();
        app.input.rumble(0.25, 60);
      }

      st.time += dt;
      const w = app.world;
      // Nach einem Sturz liegt man kurz, dann geht es aus dem Stand weiter
      const crashed = st.crash > 0;
      const steer = crashed ? 0 : inp.steer;
      if (inp.l1 && inp.r1) st.bothHeld = st.time;
      // Sprint: □ / X startet ihn, wenn der Balken voll ist
      const sp = CONFIG.sprint;
      const sprintKey = inp.pressed('x') || inp.pressed('sprint');
      // Nochmal □ während des Sprints: abbrechen. Der Balken lädt ab dem Stand weiter, wo abgebrochen wurde.
      if (sprintKey && st.sprint === 'active') {
        st.sprint = 'charging';
        st.sprintT = (st.sprintT / sp.dauer) * sp.aufladen;
        app.audio.back();
      } else if (
        sprintKey &&
        st.phase === 'race' &&
        (st.sprint === 'ready' || (st.sprint === 'charging' && st.sprintT / sp.aufladen >= sp.abLadung))
      ) {
        // Nicht ganz voll geladen: Sprint dauert nur so lange, wie der Balken voll ist
        const charge = st.sprint === 'ready' ? 1 : st.sprintT / sp.aufladen;
        st.sprint = 'active';
        st.sprintT = sp.dauer * charge;
        app.audio.whoosh(1.2);
        app.audio.select();
        app.input.rumble(0.7, 300);
        banner('Sprint!');
      }
      if (st.sprint === 'active') {
        st.sprintT -= dt;
        if (st.sprintT <= 0) {
          st.sprint = 'charging';
          st.sprintT = 0;
        }
      } else if (st.sprint === 'charging') {
        // Im Windschatten lädt der Sprint-Balken bis zu 1,5-mal so schnell (st.draft = 0…1)
        st.sprintT += dt * (1 + (sp.windschattenBonus - 1) * (st.draft || 0));
        if (st.sprintT >= sp.aufladen) {
          st.sprint = 'ready';
          app.audio.nav();
        }
      }
      const sprinting = st.sprint === 'active';
      // beim Sprint aus dem Sattel gehen (Wiegetritt)
      app.bike.stand = sprinting && st.phase !== 'finished' ? 1 : 0;

      // Beim Bremsen wird nicht getreten, Dauertreten und Sprint laufen danach weiter
      let throttle = inp.brake > 0.1 ? 0 : st.cruise || sprinting ? 1 : inp.throttle;
      let brake = inp.brake;
      if (st.phase === 'countdown' || st.phase === 'warten' || crashed) throttle = 0;
      // Nach dem Ziel rollt man langsam aus
      if (st.phase === 'finished') {
        throttle = 0;
        brake = st.speed > 4 ? 0.25 : 0;
      }

      // Untergrund und Steigung
      w.groundAt(st.x, st.z, ground);
      const fx = Math.sin(st.heading);
      const fz = Math.cos(st.heading);
      const hF = w.groundAt(st.x + fx * 0.6, st.z + fz * 0.6, tmp).h;
      const hB = w.groundAt(st.x - fx * 0.6, st.z - fz * 0.6, tmp).h;
      const pitch = Math.atan2(hF - hB, 1.2);
      st.pitch = damp(st.pitch, pitch, 12, dt);

      // Kräfte: Treten, Luftwiderstand, Rollwiderstand, Hangabtrieb, Bremse
      const v = st.speed;
      // Rollwiderstand je Untergrund: CX-Stollen rollen im Gelände viel besser, auf Asphalt etwas schlechter
      const R = CONFIG.rollen[app.mode === 'cx' ? 'cx' : 'rennrad'];
      const roll = ground.surface === 'road' ? R.asphalt : ground.surface === 'gravel' ? R.schotter : R.wiese;
      const boost = sprinting ? CONFIG.sprint.kraft : 1;
      // Bessere Schaltung = etwas mehr Schwung (105 ist die Mitte)
      const schaltKraft = groupsetById(char?.groupset).kraft || 1;
      const drive = Math.min((CONFIG.riderPower * schaltKraft * boost) / Math.max(v, 2.5), 340 * boost) * throttle;
      // Windschatten: dicht hinter einem Gegner bis zu 40 % weniger Luftwiderstand
      const dr = rivals.draftFor(st.x, st.z);
      st.draft = damp(st.draft || 0, dr.strength, 5, dt);
      if (dr.rival) st.draftName = dr.rival.name;
      // Zeitfahren: flache Aero-Haltung, weniger Luftwiderstand
      const aero = app.mode === 'tt' ? CONFIG.zeitfahren.luftwiderstand : 1;
      const drag = 0.5 * 1.2 * 0.36 * aero * v * v * (1 - CONFIG.windschatten * st.draft);
      const brakeF = brake * 650;
      // In der Luft gibt es weder Rollwiderstand noch Hangabtrieb
      const slope = st.air ? 0 : Math.sin(st.pitch);
      let a = (drive - drag - (st.air ? 0 : roll * MASS * G) - MASS * G * slope) / MASS;
      a -= v > 0.01 ? brakeF / MASS : 0;
      st.speed = Math.max(0, v + a * dt);
      if (st.speed < 0.05 && throttle < 0.05 && Math.sin(st.pitch) > 0.02) st.speed = 0;

      // Lenken: langsam = wendig, schnell = ruhig
      const turn = Math.min(1.5, st.speed * 0.9 + 0.15) * (1 - 0.55 * clamp(st.speed / 16, 0, 1));
      st.heading -= steer * turn * dt;
      st.x += Math.sin(st.heading) * st.speed * dt;
      st.z += Math.cos(st.heading) * st.speed * dt;

      // Nicht durch die anderen Fahrer hindurchfahren
      for (const r of rivals.list) {
        const dx = st.x - r.x;
        const dz = st.z - r.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.9 && d > 0.001) {
          st.x = r.x + (dx / d) * 0.9;
          st.z = r.z + (dz / d) * 0.9;
          st.speed *= 0.98;
        }
      }

      // Dorf: Häuser sind fest – man rutscht an der Wand entlang statt hindurchzufahren
      if (w.solid) {
        for (const b of w.solid) {
          const dx = st.x - b.x;
          const dz = st.z - b.z;
          const d = Math.hypot(dx, dz);
          const rr = b.r + 0.5;
          if (d < rr && d > 0.001) {
            st.x = b.x + (dx / d) * rr;
            st.z = b.z + (dz / d) * rr;
            st.speed *= 0.9;
          }
        }
      }
      // Weltgrenze
      const r = Math.hypot(st.x, st.z);
      if (r > 830) {
        st.x *= 830 / r;
        st.z *= 830 / r;
        st.speed *= 0.9;
      }
      // Boden und Drops: an einer Drop-Kante hebt man ab und fällt mit Schwerkraft nach unten
      const gh = w.groundAt(st.x, st.z, ground).h;
      const nrD = w.nearest(st.x, st.z);
      if (!st.air && w.drops.length && nrD.found && nrD.dist < w.rhArr[nrD.i] + 1.2 && st.speed > 1.5) {
        for (const d of w.drops) {
          // Absprung kurz vor der Kante (der Weg fällt ab einem Messpunkt vor d.s ab)
          const lip = d.s - w.ds - 0.2;
          if (st.lastS < lip && nrD.s >= lip && nrD.s < d.s + 3) {
            st.air = true;
            // Absprung: kräftig nach oben, je schneller desto höher
            st.vy = 2.2 + st.speed * 0.12;
            st.pitch = 0.32; // Vorderrad hoch beim Absprung
            app.audio.whoosh(0.9);
            app.input.rumble(0.3, 80);
          }
        }
      }
      if (st.air) {
        st.vy -= G * dt;
        st.h += st.vy * dt;
        if (st.h <= gh) {
          st.h = gh;
          st.air = false;
          // Sauber gelandet, wenn L1 und R1 gerade (oder eben noch) gleichzeitig gehalten werden
          if (st.time - st.bothHeld < 0.3) {
            banner('Sauber gelandet!');
            app.audio.select();
            app.input.rumble(0.5, 120);
            st.speed *= 0.92;
          } else {
            crash('Sturz!', `Beim Landen ${btn('LB')} + ${btn('RB')} gleichzeitig halten`);
          }
        }
      } else st.h = gh;
      // Felsbrocken: wer dagegen fährt, stürzt (in der Luft fliegt man drüber)
      if (!st.air && !crashed && w.rocks) {
        for (const rk of w.rocks) {
          if (Math.hypot(st.x - rk.x, st.z - rk.z) < rk.r + 0.3) {
            // danach hinter dem Stein auf der freien Seite weiter
            const free = -Math.sign(rk.lat) * Math.min(0.6, w.rhArr[rk.i] * 0.5);
            crash('Autsch, ein Felsbrocken!', 'Fahr um die Steine herum', rk.s + rk.r + 1.5, free);
            break;
          }
        }
      }
      if (crashed) {
        st.crash -= dt;
        st.speed = 0;
        if (st.crash <= 0) {
          // wieder aufrichten, mitten auf dem Weg (bzw. hinter dem Felsen)
          const p = w.poseAt(st.resumeS ?? (nrD.found ? nrD.s : st.lastS), st.resumeS != null ? st.resumeLat : 0, tmp);
          st.resumeS = null;
          st.x = p.x;
          st.z = p.z;
          st.heading = p.heading;
          st.h = w.groundAt(st.x, st.z, ground).h;
        }
      }

      // Wackeln im Gras
      // Kamera wackelt je nach Untergrund: Gras am stärksten, Kopfsteinpflaster im Dorf und Schotter sanft
      const rau = ground.surface === 'grass' ? 1 : app.world.kind === 'tt' && ground.surface === 'road' ? 0.45 : ground.surface === 'gravel' ? 0.5 : 0;
      if (ground.surface === 'grass' && st.speed > 1) st.h += Math.sin(st.time * 30) * 0.01 * Math.min(1, st.speed / 6);
      st.shake = rau && st.speed > 1 ? (rau === 1 ? 1 : rau * Math.min(1, st.speed / 8)) : 0;

      // beim Sturz kippt das Rad zur Seite, in der Luft geht die Nase etwas runter
      // In die Kurve legen wie ein echter Radfahrer (nur fürs Aussehen – Lenken und Tempo bleiben gleich):
      // je schneller und enger die Kurve, desto schräger
      const kurvenLage = clamp(Math.atan((st.speed * steer * turn) / 9.81) * 0.85, -0.6, 0.6);
      st.lean = damp(st.lean, crashed ? 1.35 : kurvenLage, crashed ? 10 : 6, dt);
      // Sprung: Nase hoch beim Absprung, runter vor der Landung (folgt der Flugbahn)
      if (st.air) st.pitch = damp(st.pitch, Math.atan2(st.vy, Math.max(st.speed, 3)) * 1.1, 5, dt);
      st.steerVis = damp(st.steerVis, steer * (1 - clamp(st.speed / 14, 0, 0.85) * 0.25), 10, dt); // auch bei Tempo gut sichtbar: das Vorderrad dreht sich beim Lenken mit

      // Pedalieren oder Freilauf
      let crankRate = 0;
      if (throttle > 0.05) {
        crankRate = Math.max(st.speed / WHEEL_R / GEAR, 3 * throttle);
        app.audio.freewheel(dt, 0);
      } else {
        app.audio.freewheel(dt, Math.min(55, (st.speed / (2 * Math.PI * WHEEL_R)) * 24));
      }
      this.placeBike();
      app.bike.update(dt, st.speed, crankRate, st.steerVis);
      // Online: eigene Position etwa 15-mal pro Sekunde an den Gegner schicken
      if (online) {
        sendT -= dt;
        if (sendT <= 0) {
          sendT = 1 / 15;
          app.online.send({
            t: 's',
            x: st.x,
            z: st.z,
            h: st.h,
            heading: st.heading,
            pitch: st.pitch,
            lean: st.lean,
            speed: st.speed,
            crank: crankRate,
            steer: st.steerVis,
            p: playerProgress(),
            f: st.finishTime,
          });
        }
      }

      const kmh = st.speed * 3.6;
      app.speedHint = st.speed;
      // Im Windschatten ist es auch leiser
      app.audio.setWind(clamp(st.speed / 15, 0, 1) * (1 - 0.5 * st.draft));
      rivals.showDraft(dr.rival, dr.strength, dt);
      const badge = $('.draft-badge');
      badge.classList.toggle('on', st.draft > 0.08);
      if (st.draft > 0.08) {
        $('.draft-name').textContent = `hinter ${st.draftName} · −${Math.round(CONFIG.windschatten * st.draft * 100)} % Wind`;
        $('.draft-meter i').style.width = `${Math.round(st.draft * 100)}%`;
      }
      // Keine Speedlines auf der Strecke
      app.fx.uLines.value = 0;
      updateCamera(dt);
      if (st.shake) {
        app.camera.position.y += (Math.random() - 0.5) * 0.02 * st.shake;
      }

      // Runden zählen
      const nr = w.nearest(st.x, st.z);
      if (nr.found && nr.dist < 25) {
        const s = nr.s;
        const L = w.length;
        for (const c of CHECKPOINTS) {
          if (s > c * L && s < c * L + 40) st.cps.add(c);
        }
        if (st.lastS > L - 60 && s < 60) {
          if (st.lap === 0) {
            st.lap = 1;
            st.lapStart = st.time;
            st.cps.clear();
            banner(`Runde 1 von ${RACE_LAPS}`, 'Die Zeit läuft!');
            app.audio.lap();
          } else if (st.cps.size === CHECKPOINTS.length) {
            st.lastS = s;
            const lapTime = st.time - st.lapStart;
            const best = char.bestLap == null || lapTime < char.bestLap;
            if (best) {
              const fresh = loadCharacters().find((c) => c.id === char.id) || char;
              char = { ...fresh, bestLap: lapTime };
              updateCharacter(char);
              $('.best').textContent = formatTime(lapTime);
            }
            st.lap++;
            st.lapStart = st.time;
            st.cps.clear();
            if (st.lap > RACE_LAPS && st.phase === 'race') {
              // Im Ziel!
              st.place = currentPlace();
              st.finishTime = st.raceTime;
              st.phase = 'finished';
              st.cruise = false;
              $('.cruise-badge').classList.remove('on');
              banner(!rivals.list.length ? 'Ziel!' : st.place === 1 ? 'Sieg!' : `Platz ${st.place}`, formatTime(st.finishTime));
              app.audio.success();
              app.input.rumble(0.8, 400);
              spawnConfetti(st.x, st.h, st.z);
              // Zeitfahren: Stoppuhr oben tickert im Ziel
              if (app.mode === 'tt') $('.hud-zeit').classList.add('stoppuhr');
              setTimeout(() => root && st.phase === 'finished' && showResult(), 2200);
            } else {
              const last = st.lap === RACE_LAPS && st.phase === 'race';
              banner(best ? 'Neue Bestzeit!' : last ? 'Letzte Runde!' : `Runde ${st.lap} von ${RACE_LAPS}`, formatTime(lapTime));
              app.audio.lap();
              app.input.rumble(0.5, 200);
            }
          }
        }
        st.lastS = s;
      }

      // Anzeige
      $('.speedo-val b').textContent = Math.round(kmh);
      // Hinweis kurz vor jedem Drop und während des Flugs
      let hint = '';
      if (st.air) hint = `Jetzt ${btn('LB')} + ${btn('RB')}!`;
      else if (w.drops.length && nrD.found && !crashed) {
        for (const d of w.drops) {
          const ahead = d.s - nrD.s;
          if (ahead > 0 && ahead < 30) hint = `Drop in ${Math.ceil(ahead)} m – ${btn('LB')} + ${btn('RB')} zum Landen`;
        }
      }
      if (hint !== st.hintShown) {
        st.hintShown = hint;
        const hEl = $('.drop-hint');
        hEl.innerHTML = hint;
        hEl.classList.toggle('show', !!hint);
        hEl.classList.toggle('now', st.air);
      }
      // Sprint-Balken unten in der Mitte
      const bar = $('.sprint-bar');
      const fill = st.sprint === 'active' ? st.sprintT / sp.dauer : st.sprint === 'charging' ? st.sprintT / sp.aufladen : 1;
      $('.sprint-fill').style.width = `${(fill * 100).toFixed(1)}%`;
      const usable = st.sprint === 'charging' && fill >= sp.abLadung;
      bar.className = `sprint-bar ${st.sprint}${usable ? ' usable' : ''}`;
      // Tastatur: beim Sprint die Leertaste zeigen, sonst den Controller-Knopf
      const sprintBtn = app.control === 'keys' ? '<span class="btn key-space">Leertaste</span>' : btn('X');
      const info =
        st.sprint === 'active'
          ? `${Math.ceil(st.sprintT)} s`
          : usable
            ? `${Math.round(fill * sp.dauer)} s ${sprintBtn}`
            : st.sprint === 'charging'
              ? 'lädt …'
              : `bereit ${sprintBtn}`;
      if (info !== st.sprintInfo) {
        st.sprintInfo = info;
        $('.sprint-info').innerHTML = info;
      }
      $('.speedo-fill').style.strokeDasharray = `${clamp(kmh / 70, 0, 1) * 75} 100`;
      // Gegner fahren lassen
      rivals.update(
        dt,
        st.phase !== 'countdown' && st.phase !== 'warten',
        { progress: playerProgress(), lateral: nr.found ? nr.lateral : 99 },
        RACE_LAPS * w.length,
        st.raceTime,
      );

      $('.place').textContent = st.phase === 'countdown' || st.phase === 'warten' ? '–' : `${currentPlace()}/${rivals.list.length + 1}`;
      $('.lap').textContent = st.lap ? `${Math.min(st.lap, RACE_LAPS)}/${RACE_LAPS}` : '–';
      $('.time').textContent = st.phase === 'finished' ? formatTime(st.finishTime) : formatTime(st.raceTime);
      minimap.draw(st.x, st.z, st.heading, st.lap && st.phase !== 'finished' ? st.lastS : null, rivals.list);
    },

    exit() {
      app.wetter.entfernen();
      app.input.touchRide = false;
      app.bike.stand = 0;
      clearConfetti();
      rivals.hide();
      // Rennen verlassen (nicht neu starten): Verbindung beenden, Gegner entfernen
      if (online && !restarting) {
        app.online.close();
        app.online.listen(null);
        onlineRivals?.dispose();
        onlineRivals = null;
      }
      root.remove();
      root = null;
      app.audio.setWind(0);
      app.audio.freewheel(0, 0);
      app.fx.uLines.value = 0;
      const nr = app.world.nearest(st.x, st.z);
      app.npc.s = nr.found ? nr.s : 0;
    },
  };
}
