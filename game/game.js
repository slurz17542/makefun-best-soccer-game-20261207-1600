'use strict';
/* Floodlight Derby — an original 7v7 arcade soccer game.
   Pure canvas 2D, no libraries, no network. Neon Pitch FC (red, you)
   versus the Harbor Blues (blue, AI) under the floodlights. */

const cv = document.getElementById('pitch');
const ctx = cv.getContext('2d');
const W = 1280, H = 800;
// Pitch rectangle; goals sit on its left and right edges.
const P = { x: 86, y: 112, w: 1108, h: 608 };
P.r = P.x + P.w; P.b = P.y + P.h; P.cx = P.x + P.w / 2; P.cy = P.y + P.h / 2;
const GOAL_HALF = 74;               // half the goal mouth height
const params = new URLSearchParams(location.search);
const SHOT = params.get('shot');    // start | play | goal | end (deterministic stills)

// Small seeded RNG so screenshot scenes are identical every load.
let seed = (parseInt(params.get('seed') || '7', 10) || 7) >>> 0;
function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const lerp = (a, b, t) => a + (b - a) * t;
function fmtClock(s) {
  s = Math.max(0, Math.floor(s));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

// ------------------------------------------------------------------ teams
// Formation slots as fractions of the pitch, attacking left -> right for red.
const FORMATION = [
  { role: 'GK', fx: 0.035, fy: 0.50, num: 1 },
  { role: 'DF', fx: 0.20, fy: 0.26, num: 4 },
  { role: 'DF', fx: 0.20, fy: 0.74, num: 5 },
  { role: 'MF', fx: 0.40, fy: 0.30, num: 8 },
  { role: 'MF', fx: 0.40, fy: 0.70, num: 10 },
  { role: 'FW', fx: 0.62, fy: 0.34, num: 9 },
  { role: 'FW', fx: 0.62, fy: 0.66, num: 11 },
];
const TEAMS = [
  { name: 'NEON PITCH FC', short: 'NEO', dir: 1, shirt: '#e63946', dark: '#8f1622', trim: '#ffd166', shorts: '#20242e', skin: ['#f2c79b', '#c68642', '#8d5524', '#ffdbac'] },
  { name: 'HARBOR BLUES', short: 'HAR', dir: -1, shirt: '#2563eb', dark: '#123a8f', trim: '#a5f3fc', shorts: '#f1f5f9', skin: ['#ffdbac', '#e0ac69', '#a0663a', '#f2c79b'] },
];
const DIFFS = [
  { label: 'EASY', aiSpeed: 0.82, react: 0.55, shotErr: 46, press: 1 },
  { label: 'NORMAL', aiSpeed: 0.98, react: 0.8, shotErr: 28, press: 2 },
  { label: 'HARD', aiSpeed: 1.12, react: 1.0, shotErr: 14, press: 2 },
];

let state = 'menu';            // menu | play | goal | restart | pause | end
let diffIdx = 1, duration = 120;
let players = [], ball = null, controlled = null;
let score = [0, 0], clock = 0, lastScorer = 0;
let banner = '', bannerT = 0, commentary = 'The teams are out under the floodlights.';
let particles = [], trail = [], charge = -1, stamina = 1, shake = 0;
let restartKind = '', restartTeam = 0, aiThink = 0, kickCooldown = 0;
let frozen = false, elapsed = 0;
const keys = new Set();
const mouse = { x: P.cx + 220, y: P.cy, down: false };

function homePos(team, slot) {
  const fx = team === 0 ? slot.fx : 1 - slot.fx;
  return { x: P.x + fx * P.w, y: P.y + slot.fy * P.h };
}
function makePlayers() {
  players = [];
  for (let t = 0; t < 2; t++) {
    FORMATION.forEach((slot, i) => {
      const h = homePos(t, slot);
      players.push({
        team: t, idx: i, role: slot.role, num: slot.num,
        x: h.x, y: h.y, hx: h.x, hy: h.y, vx: 0, vy: 0,
        face: TEAMS[t].dir > 0 ? 0 : Math.PI, run: rnd() * 6.28,
        skin: TEAMS[t].skin[(i + t) % 4], tackleT: 0, stun: 0, dive: 0,
      });
    });
  }
}
function resetBall(x, y, owner) {
  ball = { x, y, vx: 0, vy: 0, r: 10, owner: owner || null, lastTouch: owner ? owner.team : 0, intended: null, spin: 0 };
  trail = [];
}
function kickoff(concededTeam) {
  makePlayers();
  const fw = players.find(p => p.team === concededTeam && p.num === 9);
  fw.x = P.cx - TEAMS[concededTeam].dir * 18; fw.y = P.cy;
  resetBall(P.cx, P.cy, fw);
  controlled = players.find(p => p.team === 0 && p.num === 10);
  if (concededTeam === 0) controlled = fw;
  stamina = 1; charge = -1;
}
function newMatch() {
  score = [0, 0]; clock = 0; particles = [];
  commentary = 'Kick off! Neon Pitch FC get the derby under way.';
  kickoff(0);
  state = 'play';
  whistle(1);
}

// ------------------------------------------------------------------ audio
let audio = null, muted = false;
function ensureAudio() {
  if (!audio && !SHOT) {
    try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { audio = null; }
  }
  if (audio && audio.state === 'suspended') audio.resume();
}
function tone(freq, dur, type, gain, slideTo) {
  if (!audio || muted) return;
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
  o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(gain || 0.08, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + dur);
}
function noise(dur, gain, freq) {
  if (!audio || muted) return;
  const n = Math.floor(audio.sampleRate * dur), buf = audio.createBuffer(1, n, audio.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const src = audio.createBufferSource(); src.buffer = buf;
  const f = audio.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq || 900;
  const g = audio.createGain(); g.gain.value = gain;
  src.connect(f).connect(g).connect(audio.destination); src.start();
}
const kickSound = power => { tone(120, 0.12, 'sine', 0.10 + power * 0.1, 45); noise(0.05, 0.05, 500); };
const whistle = n => { for (let i = 0; i < n; i++) setTimeout(() => tone(2350, 0.22, 'square', 0.035, 2100), i * 300); };
const cheer = () => { noise(1.4, 0.16, 1100); tone(523, 0.5, 'triangle', 0.06); setTimeout(() => tone(659, 0.6, 'triangle', 0.06), 140); setTimeout(() => tone(784, 0.8, 'triangle', 0.07), 300); };

// ------------------------------------------------------------------ actions
function burst(x, y, colors, n, speed) {
  for (let i = 0; i < n; i++) {
    const a = rnd() * 6.283, s = (0.3 + rnd() * 0.7) * (speed || 220);
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 60, life: 0.7 + rnd() * 0.9, t: 0, c: colors[i % colors.length], r: 2 + rnd() * 3.5 });
  }
}
function passBall(p, target) {
  const lead = 0.35;
  const tx = target.x + target.vx * lead, ty = target.y + target.vy * lead;
  const d = Math.hypot(tx - ball.x, ty - ball.y);
  const sp = clamp(d * 2.1, 300, 720);
  ball.vx = (tx - ball.x) / d * sp; ball.vy = (ty - ball.y) / d * sp;
  ball.owner = null; ball.intended = target; ball.lastTouch = p.team;
  kickCooldown = 0.22; kickSound(0.25);
  commentary = TEAMS[p.team].short + ' #' + p.num + ' slides it to #' + target.num + '.';
}
function shootBall(p, tx, ty, power) {
  const d = Math.max(1, Math.hypot(tx - ball.x, ty - ball.y));
  const sp = 520 + power * 620;
  ball.vx = (tx - ball.x) / d * sp; ball.vy = (ty - ball.y) / d * sp;
  ball.owner = null; ball.intended = null; ball.lastTouch = p.team;
  kickCooldown = 0.3; kickSound(power);
  commentary = '#' + p.num + ' lets fly for ' + TEAMS[p.team].short + '!';
}
function bestPassTarget(p, aimX, aimY) {
  let best = null, bestScore = -1e9;
  for (const q of players) {
    if (q.team !== p.team || q === p || q.role === 'GK') continue;
    const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || 1;
    let s = (dx * aimX + dy * aimY) / d * 260 - d * 0.25 + dx * TEAMS[p.team].dir * 0.35;
    if (s > bestScore) { bestScore = s; best = q; }
  }
  return best;
}
function switchPlayer() {
  let best = null, bd = 1e9;
  for (const p of players) {
    if (p.team !== 0 || p.role === 'GK' || p === controlled) continue;
    const d = dist(p, ball);
    if (d < bd) { bd = d; best = p; }
  }
  if (best) controlled = best;
}
function tryTackle(p) {
  if (p.tackleT > 0) return;
  p.tackleT = 0.85;
  p.vx += Math.cos(p.face) * 330; p.vy += Math.sin(p.face) * 330;
  burst(p.x, p.y + 14, ['#b7e4c7', '#ffffff'], 8, 120);
  noise(0.08, 0.05, 700);
  const owner = ball.owner;
  if (owner && owner.team !== p.team && dist(p, owner) < 46) {
    ball.owner = p; ball.lastTouch = p.team; ball.intended = null;
    owner.stun = 0.55;
    commentary = 'Crunching tackle! #' + p.num + ' wins it for ' + TEAMS[p.team].short + '.';
    if (p.team === 0) controlled = p;
    tone(180, 0.15, 'triangle', 0.08, 90);
  } else if (!owner && dist(p, ball) < 40) {
    ball.owner = p; ball.lastTouch = p.team;
    if (p.team === 0) controlled = p;
  }
}

// ------------------------------------------------------------------ update
function moveToward(p, tx, ty, speed, dt) {
  const dx = tx - p.x, dy = ty - p.y, d = Math.hypot(dx, dy);
  if (d < 4) { p.vx *= 0.8; p.vy *= 0.8; return; }
  const sp = Math.min(speed, d / Math.max(dt, 0.001));
  p.vx = lerp(p.vx, dx / d * sp, 0.22);
  p.vy = lerp(p.vy, dy / d * sp, 0.22);
  p.face = Math.atan2(dy, dx);
}
function goalScored(team) {
  score[team]++; lastScorer = team;
  state = 'goal'; bannerT = 2.6;
  banner = 'GOAL!';
  commentary = TEAMS[team].name + ' score! ' + score[0] + ' – ' + score[1] + '.';
  burst(ball.x, ball.y, ['#ffd166', '#ffffff', TEAMS[team].shirt, '#7CFC9A'], 90, 330);
  shake = 7; cheer(); whistle(1);
}
function outRestart(kind, team, x, y) {
  state = 'restart'; bannerT = 1.5; restartKind = kind; restartTeam = team;
  banner = kind === 'throw' ? 'THROW-IN' : kind === 'corner' ? 'CORNER' : 'GOAL KICK';
  commentary = banner.toLowerCase().replace(/^./, c => c.toUpperCase()) + ' to ' + TEAMS[team].name + '.';
  whistle(1);
  // Nearest outfield player of the awarded team takes it.
  let taker = null, bd = 1e9;
  for (const p of players) {
    if (p.team !== team || (kind !== 'goalkick' && p.role === 'GK')) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bd) { bd = d; taker = p; }
  }
  if (kind === 'goalkick') taker = players.find(p => p.team === team && p.role === 'GK');
  taker.x = clamp(x, P.x + 16, P.r - 16); taker.y = clamp(y, P.y + 16, P.b - 16);
  taker.vx = taker.vy = 0;
  taker.face = TEAMS[team].dir > 0 ? 0 : Math.PI;
  resetBall(taker.x + Math.cos(taker.face) * 20, taker.y, taker);
  if (team === 0 && taker.role !== 'GK') controlled = taker;
}
function updateBall(dt) {
  if (ball.owner) {
    const o = ball.owner;
    const ahead = o.role === 'GK' ? 24 : 21;
    ball.x = o.x + Math.cos(o.face) * ahead;
    ball.y = o.y + Math.sin(o.face) * ahead + 6;
    ball.vx = o.vx; ball.vy = o.vy;
    return;
  }
  ball.x += ball.vx * dt; ball.y += ball.vy * dt;
  const fr = Math.pow(0.32, dt);            // rolling friction
  ball.vx *= fr; ball.vy *= fr;
  ball.spin += Math.hypot(ball.vx, ball.vy) * dt * 0.05;
  trail.push({ x: ball.x, y: ball.y, t: 0 });
  if (trail.length > 16) trail.shift();
  // Posts bounce.
  for (const gx of [P.x, P.r]) for (const gy of [P.cy - GOAL_HALF, P.cy + GOAL_HALF]) {
    const d = Math.hypot(ball.x - gx, ball.y - gy);
    if (d < ball.r + 5 && d > 0.01) {
      const nx = (ball.x - gx) / d, ny = (ball.y - gy) / d;
      const dot = ball.vx * nx + ball.vy * ny;
      ball.vx -= 2 * dot * nx; ball.vy -= 2 * dot * ny;
      ball.vx *= 0.72; ball.vy *= 0.72;
      ball.x = gx + nx * (ball.r + 6); ball.y = gy + ny * (ball.r + 6);
      tone(880, 0.18, 'sine', 0.07, 620);
      commentary = 'Off the post! So close.';
    }
  }
  // Goals and goal-line outs.
  const inMouth = Math.abs(ball.y - P.cy) < GOAL_HALF - 4;
  if (ball.x < P.x - 26 && inMouth) return goalScored(1);
  if (ball.x > P.r + 26 && inMouth) return goalScored(0);
  if (ball.x < P.x - 8 && !inMouth) {
    return ball.lastTouch === 1
      ? outRestart('corner', 0, P.x + 18, ball.y < P.cy ? P.y + 18 : P.b - 18)
      : outRestart('goalkick', 0, P.x + 70, P.cy);
  }
  if (ball.x > P.r + 8 && !inMouth) {
    return ball.lastTouch === 0
      ? outRestart('corner', 1, P.r - 18, ball.y < P.cy ? P.y + 18 : P.b - 18)
      : outRestart('goalkick', 1, P.r - 70, P.cy);
  }
  if (ball.y < P.y - 6 || ball.y > P.b + 6) {
    const team = ball.lastTouch === 0 ? 1 : 0;
    return outRestart('throw', team, clamp(ball.x, P.x + 30, P.r - 30), ball.y < P.cy ? P.y + 14 : P.b - 14);
  }
  // Pickups: intended receiver first, then anyone close to a slow ball.
  if (kickCooldown <= 0) {
    const speed = Math.hypot(ball.vx, ball.vy);
    for (const p of players) {
      if (p.stun > 0) continue;
      const reach = p.role === 'GK' ? 34 : 24;
      if (dist(p, ball) < reach && (speed < 430 || p === ball.intended)) {
        if (p.role === 'GK' && speed > 300 && p.team !== ball.lastTouch) {
          // A save: parry it away instead of catching every rocket.
          ball.vx = TEAMS[p.team].dir * (260 + rnd() * 160);
          ball.vy = (ball.y < P.cy ? -1 : 1) * (180 + rnd() * 160);
          ball.lastTouch = p.team; p.dive = 0.5; kickCooldown = 0.35;
          burst(ball.x, ball.y, ['#ffffff', '#a5f3fc'], 16, 180);
          commentary = 'What a save by the ' + TEAMS[p.team].short + ' keeper!';
          noise(0.12, 0.09, 600);
          return;
        }
        ball.owner = p; ball.lastTouch = p.team; ball.intended = null;
        if (p.team === 0 && p.role !== 'GK') controlled = p;
        return;
      }
    }
  }
}
function aiPlayer(p, dt) {
  const diff = DIFFS[diffIdx];
  const myBall = ball.owner && ball.owner.team === p.team;
  const iHaveIt = ball.owner === p;
  const baseSpeed = (p.role === 'GK' ? 250 : 238) * (p.team === 1 ? diff.aiSpeed : 1);
  if (p.stun > 0) { p.vx *= 0.85; p.vy *= 0.85; return; }
  if (p.role === 'GK') {
    const gx = p.team === 0 ? P.x + 34 : P.r - 34;
    const threat = clamp((ball.x - P.cx) * TEAMS[p.team].dir / (P.w / 2), -1, 1);
    moveToward(p, gx + TEAMS[p.team].dir * (threat < -0.4 ? 26 : 6),
      P.cy + clamp((ball.y - P.cy) * 0.62, -GOAL_HALF + 16, GOAL_HALF - 16), baseSpeed, dt);
    if (iHaveIt && kickCooldown <= 0) {
      const mate = bestPassTarget(p, TEAMS[p.team].dir, (rnd() - 0.5));
      if (mate) passBall(p, mate);
    }
    return;
  }
  if (iHaveIt) {
    // Dribble toward goal, veering away from the nearest opponent.
    const gx = p.team === 0 ? P.r : P.x;
    let tx = gx, ty = P.cy + Math.sin(elapsed * 1.3 + p.idx) * 90;
    let nearest = null, nd = 1e9;
    for (const q of players) if (q.team !== p.team && q.role !== 'GK') {
      const d = dist(p, q); if (d < nd) { nd = d; nearest = q; }
    }
    if (nearest && nd < 130) ty += (p.y < nearest.y ? -120 : 120);
    moveToward(p, tx, clamp(ty, P.y + 40, P.b - 40), baseSpeed * 0.94, dt);
    const goalDist = Math.abs(gx - p.x);
    if (aiThink <= 0 && kickCooldown <= 0) {
      if (goalDist < 330 && rnd() < 0.75 * diff.react + 0.25) {
        shootBall(p, gx, P.cy + (rnd() * 2 - 1) * (GOAL_HALF - 18) + (rnd() * 2 - 1) * diff.shotErr, 0.55 + rnd() * 0.4);
      } else if (nearest && nd < 105 && rnd() < 0.8) {
        const mate = bestPassTarget(p, TEAMS[p.team].dir, (rnd() - 0.5) * 1.4);
        if (mate) passBall(p, mate);
      }
    }
    return;
  }
  // Off the ball: formation shifted toward the ball, plus jobs.
  const shiftX = (ball.x - P.cx) * 0.28, shiftY = (ball.y - P.cy) * 0.16;
  let tx = clamp(p.hx + shiftX, P.x + 24, P.r - 24);
  let ty = clamp(p.hy + shiftY, P.y + 24, P.b - 24);
  if (myBall && ball.owner !== p) {
    // Support run: stretch the pitch instead of bunching around the carrier.
    // Forwards sprint furthest ahead to threaten the back line, midfielders
    // and defenders push up less, and everyone drifts away from the carrier
    // sideways so the passing lane to them stays open rather than screened.
    const carrier = ball.owner;
    const stretch = p.role === 'FW' ? 118 : p.role === 'MF' ? 76 : 42;
    tx += TEAMS[p.team].dir * stretch;
    const sideGap = p.y - carrier.y;
    if (Math.abs(sideGap) < 150) ty += (sideGap >= 0 ? 1 : -1) * (150 - Math.abs(sideGap)) * 0.55;
    // If the carrier is already beyond us, hold a square option beside him
    // instead of running further into the same crowded channel.
    if ((p.x - carrier.x) * TEAMS[p.team].dir < -40) tx = carrier.x + TEAMS[p.team].dir * 30;
    tx = clamp(tx, P.x + 24, P.r - 24);
    ty = clamp(ty, P.y + 24, P.b - 24);
  } else if (ball.owner && ball.owner.team !== p.team) {
    // The closest one or two press the carrier; the rest hold shape.
    const mates = players.filter(q => q.team === p.team && q.role !== 'GK')
      .sort((a, b) => dist(a, ball) - dist(b, ball));
    const rank = mates.indexOf(p);
    const pressers = p.team === 1 ? diff.press : 1;
    if (rank < pressers) { tx = ball.owner.x; ty = ball.owner.y; }
    if (rank === 0 && dist(p, ball) < 44 && p.tackleT <= 0 && rnd() < diff.react) tryTackle(p);
  } else if (!ball.owner) {
    const mates = players.filter(q => q.team === p.team && q.role !== 'GK')
      .sort((a, b) => dist(a, ball) - dist(b, ball));
    if (mates[0] === p) { tx = ball.x; ty = ball.y; }
  }
  moveToward(p, tx, ty, baseSpeed * (dist(p, { x: tx, y: ty }) > 160 ? 1 : 0.72), dt);
}
function humanControl(dt) {
  const p = controlled;
  if (!p || p.stun > 0) return;
  let dx = 0, dy = 0;
  if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
  if (keys.has('d') || keys.has('arrowright')) dx += 1;
  if (keys.has('w') || keys.has('arrowup')) dy -= 1;
  if (keys.has('s') || keys.has('arrowdown')) dy += 1;
  const sprinting = (keys.has('shift')) && stamina > 0.02 && (dx || dy);
  stamina = clamp(stamina + (sprinting ? -dt * 0.45 : dt * 0.22), 0, 1);
  const speed = sprinting ? 352 : 252;
  if (dx || dy) {
    const d = Math.hypot(dx, dy);
    p.vx = lerp(p.vx, dx / d * speed, 0.35);
    p.vy = lerp(p.vy, dy / d * speed, 0.35);
    p.face = Math.atan2(dy, dx);
  } else { p.vx *= 0.78; p.vy *= 0.78; }
}
function update(dt) {
  elapsed += dt;
  for (const pt of particles) { pt.t += dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 260 * dt; }
  particles = particles.filter(pt => pt.t < pt.life);
  for (const t of trail) t.t += dt;
  trail = trail.filter(t => t.t < 0.28);
  shake = Math.max(0, shake - dt * 22);
  if (state === 'goal' || state === 'restart') {
    bannerT -= dt;
    if (bannerT <= 0) {
      if (state === 'goal') { kickoff(lastScorer === 0 ? 1 : 0); commentary = 'Back to the centre spot.'; }
      state = 'play';
    }
    return;
  }
  if (state !== 'play') return;
  clock += dt;
  kickCooldown = Math.max(0, kickCooldown - dt);
  aiThink -= dt; if (aiThink <= 0) aiThink = 0.45;
  if (charge >= 0) charge = Math.min(1, charge + dt * 1.5);
  humanControl(dt);
  for (const p of players) {
    p.tackleT = Math.max(0, p.tackleT - dt);
    p.stun = Math.max(0, p.stun - dt);
    p.dive = Math.max(0, p.dive - dt);
    if (p !== controlled) aiPlayer(p, dt);
    else if (ball.owner === p) { /* human dribbles */ }
    p.x = clamp(p.x + p.vx * dt, P.x - 18, P.r + 18);
    p.y = clamp(p.y + p.vy * dt, P.y - 14, P.b + 14);
    p.run += Math.hypot(p.vx, p.vy) * dt * 0.055;
  }
  updateBall(dt);
  if (clock >= duration && state === 'play') {
    state = 'end'; whistle(3); cheer();
    commentary = 'Full time at the Floodlight Derby.';
  }
}

// ------------------------------------------------------------------ drawing
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function text(str, x, y, size, color, align, weight) {
  ctx.font = (weight || 700) + ' ' + size + 'px Verdana, Geneva, sans-serif';
  ctx.textAlign = align || 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = color; ctx.fillText(str, x, y);
}
function drawStands() {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0b1d33'); g.addColorStop(0.5, '#102a24'); g.addColorStop(1, '#08160f');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // Crowd dots in the stands above and below the pitch.
  let s = 12345;
  const srnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const crowd = ['#f4a261', '#e9c46a', '#a8dadc', '#f1fa8c', '#e63946', '#90e0a8', '#ffffff'];
  for (let i = 0; i < 900; i++) {
    const top = i < 520;
    const x = srnd() * W, y = top ? 8 + srnd() * 88 : P.b + 14 + srnd() * 58;
    ctx.fillStyle = crowd[(srnd() * crowd.length) | 0];
    ctx.globalAlpha = 0.35 + srnd() * 0.55;
    ctx.beginPath(); ctx.arc(x, y, 2.4, 0, 6.283); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // Advertising boards.
  const boards = ['NEON PITCH FC', 'FLOODLIGHT DERBY', 'HARBOR BLUES', 'DERBY NIGHT'];
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 ? '#123a8f' : '#8f1622';
    ctx.fillRect(P.x + i * (P.w / 4), P.y - 26, P.w / 4 - 4, 20);
    text(boards[i], P.x + i * (P.w / 4) + P.w / 8, P.y - 15, 13, '#ffffff');
  }
}
function drawPitch() {
  // Mowing stripes.
  const stripes = 12, sw = P.w / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 ? '#1d7a3a' : '#229544';
    ctx.fillRect(P.x + i * sw, P.y, sw + 1, P.h);
  }
  const sheen = ctx.createRadialGradient(P.cx, P.cy, 120, P.cx, P.cy, 780);
  sheen.addColorStop(0, 'rgba(255,255,220,0.13)'); sheen.addColorStop(1, 'rgba(0,0,0,0.20)');
  ctx.fillStyle = sheen; ctx.fillRect(P.x, P.y, P.w, P.h);
  ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.lineWidth = 3;
  ctx.strokeRect(P.x, P.y, P.w, P.h);
  ctx.beginPath(); ctx.moveTo(P.cx, P.y); ctx.lineTo(P.cx, P.b); ctx.stroke();
  ctx.beginPath(); ctx.arc(P.cx, P.cy, 92, 0, 6.283); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(P.cx, P.cy, 5, 0, 6.283); ctx.fill();
  for (const side of [0, 1]) {
    const gx = side === 0 ? P.x : P.r, dir = side === 0 ? 1 : -1;
    ctx.strokeRect(Math.min(gx, gx + dir * 168), P.cy - 178, 168, 356);       // penalty box
    ctx.strokeRect(Math.min(gx, gx + dir * 64), P.cy - 92, 64, 184);          // six-yard box
    ctx.beginPath(); ctx.arc(gx + dir * 112, P.cy, 5, 0, 6.283); ctx.fill();  // penalty spot
    ctx.beginPath();                                                            // penalty arc
    ctx.arc(gx + dir * 112, P.cy, 74, dir > 0 ? -0.93 : Math.PI - 0.93, dir > 0 ? 0.93 : Math.PI + 0.93);
    ctx.stroke();
    drawGoal(gx, dir);
  }
  for (const [cx, cy, a0] of [[P.x, P.y, 0], [P.r, P.y, Math.PI / 2], [P.r, P.b, Math.PI], [P.x, P.b, -Math.PI / 2]]) {
    ctx.beginPath(); ctx.arc(cx, cy, 18, a0, a0 + Math.PI / 2); ctx.stroke();
  }
}
function drawGoal(gx, dir) {
  const depth = 34, x0 = dir > 0 ? gx - depth : gx;
  ctx.fillStyle = 'rgba(240,248,255,0.20)';
  ctx.fillRect(x0, P.cy - GOAL_HALF, depth, GOAL_HALF * 2);
  ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 1;
  for (let i = 1; i < 5; i++) {
    ctx.beginPath(); ctx.moveTo(x0 + depth * i / 5, P.cy - GOAL_HALF); ctx.lineTo(x0 + depth * i / 5, P.cy + GOAL_HALF); ctx.stroke();
  }
  for (let i = 1; i < 9; i++) {
    const y = P.cy - GOAL_HALF + GOAL_HALF * 2 * i / 9;
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x0 + depth, y); ctx.stroke();
  }
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 5;
  ctx.strokeRect(x0, P.cy - GOAL_HALF, depth, GOAL_HALF * 2);
  ctx.fillStyle = '#ffd166';
  for (const gy of [P.cy - GOAL_HALF, P.cy + GOAL_HALF]) { ctx.beginPath(); ctx.arc(gx, gy, 6, 0, 6.283); ctx.fill(); }
}
function drawPlayer(p) {
  const t = TEAMS[p.team];
  const speed = Math.hypot(p.vx, p.vy);
  const bob = Math.sin(p.run * 2) * Math.min(2.4, speed * 0.01);
  // Shadow.
  ctx.fillStyle = 'rgba(0,0,0,0.32)';
  ctx.beginPath(); ctx.ellipse(p.x + 4, p.y + 17, 15, 6, 0, 0, 6.283); ctx.fill();
  if (p === controlled && state !== 'menu') {
    ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.ellipse(p.x, p.y + 15, 21, 9, 0, 0, 6.283); ctx.stroke();
    ctx.fillStyle = '#ffd166';
    ctx.beginPath(); ctx.moveTo(p.x - 7, p.y - 34); ctx.lineTo(p.x + 7, p.y - 34); ctx.lineTo(p.x, p.y - 24); ctx.closePath(); ctx.fill();
  }
  ctx.save();
  ctx.translate(p.x, p.y + bob * 0.4);
  if (p.dive > 0) ctx.rotate((p.y < P.cy ? -1 : 1) * 0.7);
  const legSwing = Math.sin(p.run * 2) * Math.min(9, speed * 0.045);
  // Legs and boots.
  ctx.strokeStyle = p.skin; ctx.lineWidth = 5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(-4, 8); ctx.lineTo(-4 + legSwing * 0.6, 18); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(4, 8); ctx.lineTo(4 - legSwing * 0.6, 18); ctx.stroke();
  ctx.fillStyle = '#111827';
  ctx.beginPath(); ctx.ellipse(-4 + legSwing * 0.6, 19, 5, 3, 0, 0, 6.283); ctx.fill();
  ctx.beginPath(); ctx.ellipse(4 - legSwing * 0.6, 19, 5, 3, 0, 0, 6.283); ctx.fill();
  // Shorts, shirt with a sash, arms.
  ctx.fillStyle = t.shorts; rr(-9, 2, 18, 10, 3); ctx.fill();
  ctx.fillStyle = p.role === 'GK' ? '#facc15' : t.shirt;
  rr(-11, -13, 22, 18, 7); ctx.fill();
  ctx.save(); rr(-11, -13, 22, 18, 7); ctx.clip();
  ctx.fillStyle = p.role === 'GK' ? '#111827' : t.trim;
  ctx.save(); ctx.rotate(-0.5); ctx.fillRect(-16, -4, 32, 5); ctx.restore();
  ctx.restore();
  ctx.strokeStyle = p.role === 'GK' ? '#facc15' : t.dark; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(-11, -9); ctx.lineTo(-16, 1 + legSwing * 0.4); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(11, -9); ctx.lineTo(16, 1 - legSwing * 0.4); ctx.stroke();
  // Head, hair, number.
  ctx.fillStyle = p.skin; ctx.beginPath(); ctx.arc(0, -20, 8, 0, 6.283); ctx.fill();
  ctx.fillStyle = '#1f2937'; ctx.beginPath(); ctx.arc(0, -23, 8, Math.PI, 6.283); ctx.fill();
  text(String(p.num), 0, -4, 11, '#ffffff');
  ctx.restore();
  if (p.stun > 0) text('★', p.x + 12, p.y - 30, 15, '#ffd166');
}
function drawBall() {
  for (const t of trail) {
    ctx.globalAlpha = 0.22 * (1 - t.t / 0.28);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(t.x, t.y, 7, 0, 6.283); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(ball.x + 3, ball.y + 8, 10, 4.5, 0, 0, 6.283); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(ball.x, ball.y, ball.r, 0, 6.283); ctx.fill();
  ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.fillStyle = '#111827';
  for (let i = 0; i < 5; i++) {
    const a = ball.spin + i * 1.257;
    ctx.beginPath(); ctx.arc(ball.x + Math.cos(a) * 5.6, ball.y + Math.sin(a) * 5.6, 2.6, 0, 6.283); ctx.fill();
  }
  ctx.beginPath(); ctx.arc(ball.x, ball.y, 3, 0, 6.283); ctx.fill();
}
function drawHud() {
  // Scoreboard.
  const bw = 520, bx = (W - bw) / 2;
  ctx.fillStyle = 'rgba(4,18,28,0.88)'; rr(bx, 14, bw, 58, 12); ctx.fill();
  ctx.strokeStyle = 'rgba(255,209,102,0.7)'; ctx.lineWidth = 2; rr(bx, 14, bw, 58, 12); ctx.stroke();
  ctx.fillStyle = TEAMS[0].shirt; rr(bx + 12, 24, 16, 38, 4); ctx.fill();
  ctx.fillStyle = TEAMS[1].shirt; rr(bx + bw - 28, 24, 16, 38, 4); ctx.fill();
  text('NEO', bx + 66, 43, 24, '#ffffff');
  text('HAR', bx + bw - 66, 43, 24, '#ffffff');
  text(score[0] + ' – ' + score[1], W / 2, 38, 32, '#ffd166');
  text(fmtClock(clock) + ' / ' + fmtClock(duration), W / 2, 62, 14, '#a5f3fc');
  // Stamina + charge, bottom left; commentary ticker beside them.
  ctx.fillStyle = 'rgba(4,18,28,0.78)'; rr(18, H - 52, 330, 40, 9); ctx.fill();
  text('SPRINT', 62, H - 32, 12, '#9fd8b4');
  ctx.fillStyle = '#1f2937'; rr(104, H - 39, 150, 14, 6); ctx.fill();
  ctx.fillStyle = stamina > 0.25 ? '#4ade80' : '#f87171';
  if (stamina > 0.01) { rr(104, H - 39, 150 * stamina, 14, 6); ctx.fill(); }
  if (charge >= 0) {
    ctx.fillStyle = '#1f2937'; rr(262, H - 39, 72, 14, 6); ctx.fill();
    ctx.fillStyle = charge > 0.8 ? '#ef4444' : '#ffd166';
    rr(262, H - 39, 72 * charge, 14, 6); ctx.fill();
  } else text(muted ? 'MUTED' : DIFFS[diffIdx].label, 298, H - 32, 12, '#a5f3fc');
  ctx.fillStyle = 'rgba(4,18,28,0.78)'; rr(360, H - 52, 560, 40, 9); ctx.fill();
  text('🎙 ' + commentary, 640, H - 32, 15, '#e7f9ee');
  drawMinimap();
}
function drawMinimap() {
  const mw = 196, mh = 108, mx = W - mw - 18, my = H - mh - 14;
  ctx.fillStyle = 'rgba(6,40,24,0.85)'; rr(mx, my, mw, mh, 8); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.65)'; ctx.lineWidth = 1.5; rr(mx, my, mw, mh, 8); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(mx + mw / 2, my + 4); ctx.lineTo(mx + mw / 2, my + mh - 4); ctx.stroke();
  ctx.beginPath(); ctx.arc(mx + mw / 2, my + mh / 2, 16, 0, 6.283); ctx.stroke();
  const px = x => mx + (x - P.x) / P.w * mw, py = y => my + (y - P.y) / P.h * mh;
  for (const p of players) {
    ctx.fillStyle = p === controlled ? '#ffd166' : TEAMS[p.team].shirt;
    ctx.beginPath(); ctx.arc(px(p.x), py(p.y), p === controlled ? 4 : 3, 0, 6.283); ctx.fill();
  }
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(px(ball.x), py(ball.y), 3.4, 0, 6.283); ctx.fill();
}
function panel(w, h) {
  const x = (W - w) / 2, y = (H - h) / 2;
  ctx.fillStyle = 'rgba(3,16,24,0.90)'; rr(x, y, w, h, 20); ctx.fill();
  ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 3; rr(x, y, w, h, 20); ctx.stroke();
  return { x, y };
}
function button(x, y, w, h, label, active, hot) {
  ctx.fillStyle = active ? '#e63946' : hot ? '#1d4ed8' : 'rgba(255,255,255,0.10)';
  rr(x, y, w, h, 12); ctx.fill();
  ctx.strokeStyle = active ? '#ffd166' : 'rgba(255,255,255,0.45)'; ctx.lineWidth = 2; rr(x, y, w, h, 12); ctx.stroke();
  text(label, x + w / 2, y + h / 2 + 1, 19, '#ffffff');
  return { x, y, w, h };
}
let menuButtons = [];
function drawMenu() {
  ctx.fillStyle = 'rgba(2,10,8,0.42)'; ctx.fillRect(0, 0, W, H);
  const { x, y } = panel(760, 560);
  text('⚽ FLOODLIGHT DERBY', W / 2, y + 58, 52, '#ffd166');
  text('NEON PITCH FC  vs  HARBOR BLUES', W / 2, y + 104, 21, '#a5f3fc');
  text('7v7 under the lights — dribble, pass, tackle and bury the winner.', W / 2, y + 136, 16, '#d9f7e3', 'center', 400);
  menuButtons = [];
  text('DIFFICULTY', W / 2, y + 178, 14, '#9fd8b4');
  DIFFS.forEach((d, i) => {
    menuButtons.push({ ...button(W / 2 - 252 + i * 176, y + 196, 160, 48, d.label, diffIdx === i), act: 'diff' + i });
  });
  text('MATCH LENGTH', W / 2, y + 272, 14, '#9fd8b4');
  [60, 120, 180].forEach((s, i) => {
    menuButtons.push({ ...button(W / 2 - 252 + i * 176, y + 290, 160, 48, (s / 60) + ' MIN', duration === s), act: 'dur' + s });
  });
  menuButtons.push({ ...button(W / 2 - 170, y + 362, 340, 64, '▶  KICK OFF', true), act: 'start' });
  text('WASD / arrows move · Shift sprint · Space pass or tackle', W / 2, y + 462, 16, '#ffffff', 'center', 400);
  text('Hold K / mouse: charge a shot at the cursor · L/Q switch · P pause · M mute', W / 2, y + 490, 16, '#ffffff', 'center', 400);
  text('Enter also kicks off. You are the red team, attacking right →', W / 2, y + 522, 15, '#ffd166', 'center', 400);
}
function drawBanner() {
  if (state !== 'goal' && state !== 'restart') return;
  const big = state === 'goal';
  ctx.fillStyle = big ? 'rgba(143,22,34,0.82)' : 'rgba(4,18,28,0.82)';
  const w = big ? 640 : 440, h = big ? 150 : 92;
  rr((W - w) / 2, 250, w, h, 20); ctx.fill();
  ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 4; rr((W - w) / 2, 250, w, h, 20); ctx.stroke();
  text(big ? '⚽ GOAL! ⚽' : banner, W / 2, 250 + h / 2 - (big ? 24 : 0), big ? 74 : 42, '#ffffff');
  if (big) text(TEAMS[lastScorer].name + '   ' + score[0] + ' – ' + score[1], W / 2, 250 + h / 2 + 42, 26, '#ffd166');
}
function drawEnd() {
  ctx.fillStyle = 'rgba(2,10,8,0.45)'; ctx.fillRect(0, 0, W, H);
  const { y } = panel(720, 470);
  const won = score[0] > score[1], drew = score[0] === score[1];
  text('FULL TIME', W / 2, y + 56, 30, '#a5f3fc');
  text(won ? '🏆 DERBY CHAMPIONS!' : drew ? '🤝 HONOURS EVEN' : 'HARBOR BLUES TAKE IT', W / 2, y + 112, 42, '#ffd166');
  text('NEON PITCH FC', W / 2 - 190, y + 190, 19, '#fda4af');
  text('HARBOR BLUES', W / 2 + 190, y + 190, 19, '#93c5fd');
  text(score[0] + ' – ' + score[1], W / 2, y + 248, 84, '#ffffff');
  text(won ? 'The red half of the city sings into the night.' :
       drew ? 'Nothing could split them under the floodlights.' :
              'The Blues sail home with the bragging rights.', W / 2, y + 312, 17, '#d9f7e3', 'center', 400);
  menuButtons = [{ ...button(W / 2 - 170, y + 344, 340, 62, '↻  PLAY AGAIN', true), act: 'start' }];
  text('or press Enter for a rematch', W / 2, y + 434, 15, '#9fd8b4', 'center', 400);
}
function drawPassHint() {
  // While you carry the ball, preview who Space/J would pass to: the same
  // aim maths pressAction uses (cursor, overridden by held movement keys),
  // drawn as a dotted lane to that teammate with a pulsing ring under him.
  if (state !== 'play' || !controlled || ball.owner !== controlled) return;
  let ax = mouse.x - controlled.x, ay = mouse.y - controlled.y;
  if (keys.has('a') || keys.has('arrowleft')) ax = -1;
  if (keys.has('d') || keys.has('arrowright')) ax = 1;
  if (keys.has('w') || keys.has('arrowup')) ay = -1;
  if (keys.has('s') || keys.has('arrowdown')) ay = 1;
  const len = Math.hypot(ax, ay) || 1;
  const mate = bestPassTarget(controlled, ax / len, ay / len);
  if (!mate) return;
  const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6);
  // Dotted lane from the ball to the receiver, stopping short of his feet.
  const dx = mate.x - ball.x, dy = mate.y - ball.y;
  const d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
  ctx.strokeStyle = 'rgba(124,252,154,' + (0.45 + pulse * 0.35).toFixed(3) + ')';
  ctx.lineWidth = 3; ctx.setLineDash([3, 9]); ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(ball.x + ux * 16, ball.y + uy * 16);
  ctx.lineTo(mate.x - ux * 26, mate.y - uy * 26 + 10);
  ctx.stroke();
  ctx.setLineDash([]);
  // Arrowhead pointing into the receiver.
  const hx = mate.x - ux * 22, hy = mate.y - uy * 22 + 10;
  ctx.fillStyle = '#7cfc9a';
  ctx.beginPath();
  ctx.moveTo(hx + ux * 9, hy + uy * 9);
  ctx.lineTo(hx - uy * 6, hy + ux * 6);
  ctx.lineTo(hx + uy * 6, hy - ux * 6);
  ctx.closePath(); ctx.fill();
  // Pulsing ring at his feet plus a small label so the target reads at a glance.
  ctx.strokeStyle = '#7cfc9a'; ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(mate.x, mate.y + 15, 20 + pulse * 5, 9 + pulse * 2.5, 0, 0, 6.283);
  ctx.stroke();
  const label = 'PASS #' + mate.num;
  ctx.fillStyle = 'rgba(4,32,18,0.85)';
  rr(mate.x - 38, mate.y - 58, 76, 22, 8); ctx.fill();
  ctx.strokeStyle = 'rgba(124,252,154,0.8)'; ctx.lineWidth = 1.5;
  rr(mate.x - 38, mate.y - 58, 76, 22, 8); ctx.stroke();
  text(label, mate.x, mate.y - 46, 13, '#b9ffd0');
}
function drawAim() {
  if (state !== 'play' || !ball.owner || ball.owner.team !== 0) return;
  drawPassHint();
  ctx.strokeStyle = 'rgba(255,209,102,0.55)'; ctx.lineWidth = 2; ctx.setLineDash([7, 8]);
  ctx.beginPath(); ctx.moveTo(ball.x, ball.y); ctx.lineTo(mouse.x, mouse.y); ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = '#ffd166';
  ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 11, 0, 6.283); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(mouse.x - 16, mouse.y); ctx.lineTo(mouse.x - 5, mouse.y);
  ctx.moveTo(mouse.x + 5, mouse.y); ctx.lineTo(mouse.x + 16, mouse.y);
  ctx.moveTo(mouse.x, mouse.y - 16); ctx.lineTo(mouse.x, mouse.y - 5);
  ctx.moveTo(mouse.x, mouse.y + 5); ctx.lineTo(mouse.x, mouse.y + 16);
  ctx.stroke();
}
function render() {
  ctx.save();
  if (shake > 0) ctx.translate((rnd() - 0.5) * shake, (rnd() - 0.5) * shake);
  drawStands();
  drawPitch();
  drawAim();
  const sorted = [...players].sort((a, b) => a.y - b.y);
  for (const p of sorted) drawPlayer(p);
  drawBall();
  for (const pt of particles) {
    ctx.globalAlpha = clamp(1 - pt.t / pt.life, 0, 1);
    ctx.fillStyle = pt.c;
    ctx.fillRect(pt.x - pt.r / 2, pt.y - pt.r / 2, pt.r, pt.r * 0.62);
  }
  ctx.globalAlpha = 1;
  // Floodlight vignette.
  const v = ctx.createRadialGradient(P.cx, P.cy, 420, P.cx, P.cy, 900);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.34)');
  ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
  ctx.restore();
  drawHud();
  drawBanner();
  if (state === 'menu') drawMenu();
  if (state === 'end') drawEnd();
  if (state === 'pause') {
    ctx.fillStyle = 'rgba(2,10,8,0.55)'; ctx.fillRect(0, 0, W, H);
    const { y } = panel(460, 240);
    text('⏸ PAUSED', W / 2, y + 70, 44, '#ffd166');
    text('P / Esc to resume · M ' + (muted ? 'unmute' : 'mute'), W / 2, y + 140, 18, '#ffffff', 'center', 400);
    text('NEO ' + score[0] + ' – ' + score[1] + ' HAR · ' + fmtClock(clock), W / 2, y + 182, 18, '#a5f3fc');
  }
}

// ------------------------------------------------------------------ input
function canvasPos(e) {
  const r = cv.getBoundingClientRect();
  return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
}
function pressAction() {
  if (state !== 'play' || !controlled) return;
  if (ball.owner === controlled) {
    let ax = mouse.x - controlled.x, ay = mouse.y - controlled.y;
    if (keys.has('a')) ax = -1; if (keys.has('d')) ax = 1;
    if (keys.has('w')) ay = -1; if (keys.has('s')) ay = 1;
    const d = Math.hypot(ax, ay) || 1;
    const mate = bestPassTarget(controlled, ax / d, ay / d);
    if (mate) passBall(controlled, mate);
  } else {
    controlled.face = Math.atan2(ball.y - controlled.y, ball.x - controlled.x);
    tryTackle(controlled);
  }
}
function beginCharge() {
  if (state === 'play' && ball.owner === controlled && charge < 0) charge = 0.12;
}
function releaseShot() {
  if (charge < 0) return;
  const power = charge; charge = -1;
  if (state === 'play' && ball.owner === controlled) {
    shootBall(controlled, mouse.x, mouse.y, power);
  }
}
window.addEventListener('keydown', e => {
  ensureAudio();
  const k = e.key.toLowerCase();
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
  if (e.repeat) return;
  keys.add(k === ' ' ? 'space' : k);
  if (k === 'm') { muted = !muted; return; }
  if ((state === 'menu' || state === 'end') && (k === 'enter' || k === ' ')) { newMatch(); return; }
  if (k === 'p' || k === 'escape') {
    if (state === 'play') state = 'pause';
    else if (state === 'pause') state = 'play';
    return;
  }
  if (state !== 'play') return;
  if (k === ' ' || k === 'j') pressAction();
  if (k === 'k') beginCharge();
  if (k === 'l' || k === 'q') switchPlayer();
});
window.addEventListener('keyup', e => {
  const k = e.key.toLowerCase();
  keys.delete(k === ' ' ? 'space' : k);
  if (k === 'k') releaseShot();
});
cv.addEventListener('mousemove', e => { const p = canvasPos(e); mouse.x = p.x; mouse.y = p.y; });
cv.addEventListener('mousedown', e => {
  ensureAudio();
  const p = canvasPos(e); mouse.x = p.x; mouse.y = p.y; mouse.down = true;
  if (state === 'menu' || state === 'end') {
    for (const b of menuButtons) {
      if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) {
        if (b.act === 'start') newMatch();
        else if (b.act.startsWith('diff')) diffIdx = +b.act.slice(4);
        else if (b.act.startsWith('dur')) duration = +b.act.slice(3);
        tone(660, 0.08, 'triangle', 0.06);
        return;
      }
    }
    return;
  }
  beginCharge();
});
window.addEventListener('mouseup', () => { if (mouse.down) { mouse.down = false; releaseShot(); } });
cv.addEventListener('touchstart', e => {
  ensureAudio();
  const t = e.touches[0], p = canvasPos(t); mouse.x = p.x; mouse.y = p.y;
  if (state === 'menu' || state === 'end') newMatch(); else beginCharge();
  e.preventDefault();
}, { passive: false });
cv.addEventListener('touchend', e => { releaseShot(); e.preventDefault(); }, { passive: false });

// ------------------------------------------------------------------ scenes
function arrange(list) {
  // list: [team, num, x, y, faceDeg]
  makePlayers();
  for (const [team, num, x, y, deg] of list) {
    const p = players.find(q => q.team === team && q.num === num);
    p.x = x; p.y = y; p.face = deg * Math.PI / 180; p.run = num * 1.7;
    p.vx = Math.cos(p.face) * 90; p.vy = Math.sin(p.face) * 40;
  }
}
function shotScene(name) {
  frozen = true;
  duration = 120;
  if (name === 'start') {
    score = [0, 0]; clock = 0; kickoff(0); state = 'menu';
    commentary = 'Derby night — pick your difficulty and kick off.';
    return;
  }
  // A lively mid-match spread shared by play / goal / end stills.
  arrange([
    [0, 1, 128, 416, 0], [0, 4, 330, 250, -15], [0, 5, 310, 590, 20],
    [0, 8, 540, 300, -10], [0, 10, 640, 500, -25], [0, 9, 820, 360, 5], [0, 11, 760, 590, -30],
    [1, 1, 1152, 404, 180], [1, 4, 950, 260, 195], [1, 5, 970, 580, 165],
    [1, 8, 740, 220, 180], [1, 10, 700, 640, 200], [1, 9, 470, 430, 175], [1, 11, 560, 610, 190],
  ]);
  controlled = players.find(p => p.team === 0 && p.num === 9);
  stamina = 0.72;
  if (name === 'play') {
    score = [2, 1]; clock = 83; state = 'play';
    resetBall(controlled.x + 24, controlled.y + 8, controlled);
    mouse.x = 1160; mouse.y = 380;
    commentary = 'Neon Pitch break forward — #9 drives at the Blues defence!';
  } else if (name === 'goal') {
    score = [3, 1]; clock = 96; state = 'goal'; lastScorer = 0; banner = 'GOAL!';
    resetBall(P.r + 16, P.cy - 26, null);
    ball.spin = 2.2;
    commentary = 'NEON PITCH FC score! 3 – 1.';
    burst(P.r - 30, P.cy - 20, ['#ffd166', '#ffffff', '#e63946', '#7CFC9A'], 110, 340);
    for (const pt of particles) { pt.t = pt.life * 0.35; pt.x += pt.vx * 0.35; pt.y += pt.vy * 0.35; }
  } else if (name === 'end') {
    score = [3, 2]; clock = 120; state = 'end';
    resetBall(P.cx, P.cy, null);
    commentary = 'Full time at the Floodlight Derby.';
    burst(P.cx, 300, ['#ffd166', '#ffffff', '#e63946', '#a5f3fc'], 80, 300);
    for (const pt of particles) { pt.t = pt.life * 0.4; pt.x += pt.vx * 0.4; pt.y += pt.vy * 0.4; }
  }
}

kickoff(0);
if (SHOT) shotScene(SHOT);
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.033, (now - last) / 1000);
  last = now;
  if (!frozen) update(dt);
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
