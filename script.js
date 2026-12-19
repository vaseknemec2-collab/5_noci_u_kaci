// --- POSTUP PO NOCÍCH (ukládá se v prohlížeči) ---
const PROGRESS_KEY = 'noci_u_kaci_progress_v1';
const MAX_NIGHT = 3; // kolik nocí je zatím hotových
function loadSavedNight() {
  try {
    const n = parseInt(localStorage.getItem(PROGRESS_KEY), 10);
    return n >= 1 && n <= MAX_NIGHT ? n : 1;
  } catch (e) { return 1; }
}
function saveNight(n) {
  try { localStorage.setItem(PROGRESS_KEY, String(n)); } catch (e) {}
}
// Energie (baterie) se mezi nocemi NEDOBÍJÍ: do další noci se přenáší, co ti zbylo.
const ENERGY_KEY = 'noci_u_kaci_energy_v1';
const ENERGY_MIN_START = 25; // aby další noc nebyla beznadějná; dej 0 pro úplně tvrdou verzi
function loadStartEnergy(night) {
  try {
    const d = JSON.parse(localStorage.getItem(ENERGY_KEY) || 'null');
    if (d && d.night === night && typeof d.energy === 'number') {
      return Math.max(ENERGY_MIN_START, Math.min(100, d.energy));
    }
  } catch (e) {}
  return 100;
}
function saveStartEnergy(night, energy) {
  try { localStorage.setItem(ENERGY_KEY, JSON.stringify({ night, energy: Math.round(energy) })); } catch (e) {}
}

// Úvodní menu se přeskočí, když hráč už hraje (restart po smrti, další noc) nebo je v adrese testovací parametr.
const SKIP_MENU_KEY = 'noci_u_kaci_skip_menu';
function markSkipMenu() {
  try { sessionStorage.setItem(SKIP_MENU_KEY, '1'); } catch (e) {}
}
function shouldSkipMenu() {
  let skip = false;
  try {
    skip = sessionStorage.getItem(SKIP_MENU_KEY) === '1';
    sessionStorage.removeItem(SKIP_MENU_KEY);
  } catch (e) {}
  return skip || location.search.length > 1;
}

function goToNight(n) {
  markSkipMenu();
  saveNight(n);
  // když je v adrese ?night=..., přepíšeme ji, jinak by se hra vracela na původní noc
  if (new URLSearchParams(location.search).has('night')) location.search = '?night=' + n;
  else location.reload();
}

const gameState = {
  night: Math.min(MAX_NIGHT, Math.max(1, parseInt(new URLSearchParams(location.search).get('night'), 10) || loadSavedNight())), // ?night=2 pro testování
  startHour: 22,
  hour: 22,
  targetHour: 3, // Vyhráváš, když odbije 03:00
  energy: 100,
  hunger: 100,
  isEating: false, // drží hráč marshmallows?
  lampOn: false,
  isAtWindow: false,
  windowClosed: false,
  flashlightOn: false,
  windowState: 'empty', // 'empty' | 'forest_figure' | 'at_window'
  pendingWindowClose: false,
  isGameOver: false,
  isWin: false
};
gameState.energy = loadStartEnergy(gameState.night); // přenesená energie z minulé noci

const scene = document.getElementById('scene');
const cameraView = document.getElementById('camera-view');
const windowView = document.getElementById('window-view');
const windowDoorBtn = document.getElementById('window-door-btn');
const forestPlaceholder = document.getElementById('forest-placeholder');
const closeWindowBtn = document.getElementById('close-window-btn');
const clockLabel = document.getElementById('clock-label');
const nightLabel = document.getElementById('night-label');
const energyHud = document.getElementById('energy-hud');
const energyLabel = document.getElementById('energy-label');
const energyBar = document.getElementById('energy-bar');
const hungerHud = document.getElementById('hunger-hud');
const hungerLabel = document.getElementById('hunger-label');
const hungerBar = document.getElementById('hunger-bar');
const dialogueBox = document.getElementById('dialogue-box');
const darknessOverlay = document.getElementById('darkness-overlay');
const hotspots = document.querySelectorAll('.hotspot');
const manualModal = document.getElementById('manual-modal');
const manualCloseBtn = document.getElementById('manual-close-btn');

const endScreen = document.getElementById('end-screen');
const jumpscareVisual = document.getElementById('jumpscare-visual');
const jumpscareImg = document.getElementById('jumpscare-img');
const threatScare = document.getElementById('bed-scare');
const threatLayer = document.getElementById('bed-threat');
const threatGap = document.getElementById('bed-gap');
const JUMPSCARE_IMAGE_MS = 1500; // jak dlouho je jumpscare obrázek přes celou obrazovku
const endTitle = document.getElementById('end-title');
const endSubtitle = document.getElementById('end-subtitle');
const restartBtn = document.getElementById('restart-btn');

// Nápovědy se ukazují jen úplně poprvé (pamatuje si je prohlížeč)
const HINT_KEY = 'noci_u_kaci_hints_v1';
const seenHints = (() => {
  try { return JSON.parse(localStorage.getItem(HINT_KEY) || '{}'); } catch (e) { return {}; }
})();
function markHintSeen(id) {
  seenHints[id] = true;
  try { localStorage.setItem(HINT_KEY, JSON.stringify(seenHints)); } catch (e) {}
}

const HOUR_DURATION_MS = 60000; // 1 herní hodina = 60 sekund v realitě
const ESC_CLOSE_GRACE_MS = 5000;

let dialogueTimeout = null;
let breathingTimeout = null;
let dangerDeadlineTimeout = null;
let dangerDeadlineActive = false; // běží už odpočet smrti u okna?
let windowCycleTimeout = null;

// --- NASTAVENÍ OBTÍŽNOSTI PODLE HODINY ---
// Úprava obtížnosti podle noci (1 = základ). Nové noci přidej sem.
const NIGHT_MODS = {
  1: { chance: 1.0,  limit: 1.0,  cycle: 1.0 },
  2: { chance: 1.25, limit: 0.95, cycle: 1.0 },
  3: { chance: 1.5,  limit: 0.9,  cycle: 0.95, hunger: 1.2 }
};
const NIGHT_INTRO = {
  1: '22:00 – Rituál se nepovedl. Vydrž do 03:00. Pravidla najdeš v knize na stole.',
  2: 'Noc 2 – Máš hlad. Drž marshmallows na stole, dokud se nenajíš. A hlídej okno.',
  3: 'Noc 3 – Topení začalo klepat. Poslouchej a odpověz stejným počtem klepnutí.'
};

function getHourDifficulty() {
  const b = baseHourDifficulty();
  const m = NIGHT_MODS[gameState.night] || NIGHT_MODS[MAX_NIGHT];
  return {
    cycleMs: Math.round(b.cycleMs * m.cycle),
    dangerChance: Math.min(0.9, b.dangerChance * m.chance),
    dangerLimitMs: Math.round(b.dangerLimitMs * m.limit),
    openRollDangerChance: Math.min(0.9, b.openRollDangerChance * m.chance)
  };
}

function baseHourDifficulty() {
  switch (gameState.hour) {
    case 22:
      return {
        cycleMs: 9000,
        dangerChance: 0.08,
        dangerLimitMs: 14000,
        openRollDangerChance: 0.08
      };
    case 23:
      return {
        cycleMs: 7800,
        dangerChance: 0.12,
        dangerLimitMs: 13000,
        openRollDangerChance: 0.10
      };
    case 0:
      return {
        cycleMs: 6500,
        dangerChance: 0.18,
        dangerLimitMs: 12000,
        openRollDangerChance: 0.14
      };
    case 1:
      return {
        cycleMs: 5200,
        dangerChance: 0.24,
        dangerLimitMs: 11000,
        openRollDangerChance: 0.18
      };
    case 2:
    default:
      return {
        cycleMs: 4000,
        dangerChance: 0.30,
        dangerLimitMs: 10000,
        openRollDangerChance: 0.22
      };
  }
}

// --- ZVUKOVÝ SYNTETIZÁTOR ---
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

async function ensureAudioReady() {
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }
}

// Dech u okna: dva pomalé nádechy a výdechy ze šumu, bez hudební složky (zazní jen jednou).
// Menší BREATH_VOLUME = tišší dech = těžší hra.
const BREATH_VOLUME = 0.05;
async function playBreathingSound() {
  await ensureAudioReady();
  const t0 = audioCtx.currentTime + 0.05;
  const total = 7.6;

  // růžový šum (měkčí a přirozenější než bílý)
  const len = Math.floor(audioCtx.sampleRate * total);
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.0990460;
    b1 = 0.96300 * b1 + w * 0.2965164;
    b2 = 0.57000 * b2 + w * 1.0526913;
    d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.25;
  }
  const src = audioCtx.createBufferSource();
  src.buffer = buf;

  const out = audioCtx.createGain();
  out.gain.value = BREATH_VOLUME;
  out.connect(audioCtx.destination);

  // hlavní proud vzduchu: horní propust + pohyblivé pásmo (vzduch v krku a ústech)
  const hp = audioCtx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 300;
  const bp = audioCtx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 0.9;
  // lehká drsnost, jako by dech chrčel
  const rough = audioCtx.createGain();
  rough.gain.value = 0.78;
  const lfo = audioCtx.createOscillator();
  lfo.frequency.value = 26;
  const lfoGain = audioCtx.createGain();
  lfoGain.gain.value = 0.22;
  lfo.connect(lfoGain);
  lfoGain.connect(rough.gain);
  const air = audioCtx.createGain();
  air.gain.value = 0.0001;
  src.connect(hp);
  hp.connect(bp);
  bp.connect(rough);
  rough.connect(air);
  air.connect(out);

  // hluboký chraplavý podtón, jen při výdechu
  const lp = audioCtx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 240;
  const rasp = audioCtx.createGain();
  rasp.gain.value = 0.0001;
  src.connect(lp);
  lp.connect(rasp);
  rasp.connect(out);

  // jeden nádech + výdech začínající v čase s, síla k
  function breath(s, k) {
    // nádech: stoupající pásmo, kratší
    bp.frequency.setValueAtTime(1100, s);
    bp.frequency.linearRampToValueAtTime(2000, s + 1.3);
    air.gain.setValueAtTime(0.0001, s);
    air.gain.linearRampToValueAtTime(0.7 * k, s + 0.8);
    air.gain.linearRampToValueAtTime(0.55 * k, s + 1.0);
    air.gain.linearRampToValueAtTime(0.0001, s + 1.3);
    // výdech: klesající pásmo, delší a hlasitější
    const e = s + 1.5;
    bp.frequency.setValueAtTime(1700, e);
    bp.frequency.linearRampToValueAtTime(750, e + 1.9);
    air.gain.setValueAtTime(0.0001, e);
    air.gain.linearRampToValueAtTime(1.0 * k, e + 0.45);
    air.gain.linearRampToValueAtTime(0.0001, e + 1.9);
    rasp.gain.setValueAtTime(0.0001, e);
    rasp.gain.linearRampToValueAtTime(0.5 * k, e + 0.5);
    rasp.gain.linearRampToValueAtTime(0.0001, e + 1.8);
  }
  breath(t0, 1.0);
  breath(t0 + 3.9, 0.8);

  src.start(t0);
  lfo.start(t0);
  src.stop(t0 + total);
  lfo.stop(t0 + total);
}

// Jumpscare zvuk: ostrý úder šumu, hluboký dunivý třesk, pištivý "křik" přes zkreslení,
// disharmonický kovový jekot a dozvuk. Přes kompresor, aby byl hodně hlasitý, ale nepraskal.
function makeDistortionCurve(amount) {
  const n = 2048;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = ((3 + amount) * x * 20 * (Math.PI / 180)) / (Math.PI + amount * Math.abs(x));
  }
  return curve;
}

async function playJumpscareSound() {
  await ensureAudioReady();
  const t = audioCtx.currentTime + 0.03;
  const end = t + 2.6;

  const comp = audioCtx.createDynamicsCompressor();
  comp.threshold.value = -10;
  comp.knee.value = 6;
  comp.ratio.value = 14;
  comp.attack.value = 0.002;
  comp.release.value = 0.25;
  const master = audioCtx.createGain();
  master.gain.value = 0.9;
  comp.connect(master);
  master.connect(audioCtx.destination);

  const shaper = audioCtx.createWaveShaper();
  shaper.curve = makeDistortionCurve(50);
  shaper.oversample = '2x';
  shaper.connect(comp);

  const stoppers = [];

  // 1) úder: bílý šum, který se rychle "zavírá"
  const nbuf = audioCtx.createBuffer(1, Math.floor(audioCtx.sampleRate * 1.4), audioCtx.sampleRate);
  const nd = nbuf.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  const noise = audioCtx.createBufferSource();
  noise.buffer = nbuf;
  const nlp = audioCtx.createBiquadFilter();
  nlp.type = 'lowpass';
  nlp.frequency.setValueAtTime(9000, t);
  nlp.frequency.exponentialRampToValueAtTime(250, t + 0.9);
  const ng = audioCtx.createGain();
  ng.gain.setValueAtTime(1.0, t);
  ng.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
  noise.connect(nlp);
  nlp.connect(ng);
  ng.connect(shaper);
  noise.start(t);
  stoppers.push(noise);

  // 2) dunivý třesk (čistý, pod zkreslením) + druhý otřes o chvíli později
  [[t, 75, 26, 1.0, 1.3], [t + 0.6, 55, 30, 0.7, 0.9]].forEach(([s, f0, f1, vol, len]) => {
    const o = audioCtx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(f0, s);
    o.frequency.exponentialRampToValueAtTime(f1, s + len * 0.7);
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(vol, s);
    g.gain.exponentialRampToValueAtTime(0.001, s + len);
    o.connect(g);
    g.connect(comp);
    o.start(s);
    stoppers.push(o);
  });

  // 3) "křik": čtyři rozladěné pily, které prudce stoupají, s chvěním a formantem
  const scream = audioCtx.createGain();
  scream.gain.setValueAtTime(0.0001, t);
  scream.gain.linearRampToValueAtTime(0.55, t + 0.02);
  scream.gain.setValueAtTime(0.55, t + 0.6);
  scream.gain.exponentialRampToValueAtTime(0.001, t + 1.9);
  const formant = audioCtx.createBiquadFilter();
  formant.type = 'bandpass';
  formant.frequency.value = 1300;
  formant.Q.value = 2.5;
  formant.connect(scream);
  scream.connect(shaper);
  const vib = audioCtx.createOscillator();
  vib.frequency.value = 18;
  const vibGain = audioCtx.createGain();
  vibGain.gain.value = 28;
  vib.connect(vibGain);
  vib.start(t);
  stoppers.push(vib);
  [520, 548, 780, 1180].forEach((f) => {
    const o = audioCtx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * 2.2, t + 0.3);
    o.frequency.linearRampToValueAtTime(f * 1.9, t + 1.8);
    vibGain.connect(o.frequency);
    o.connect(formant);
    o.start(t);
    stoppers.push(o);
  });

  // 4) kovový jekot: dva tóny o půltón vedle sebe s rychlým chvěním
  const screech = audioCtx.createGain();
  screech.gain.setValueAtTime(0.1, t);
  screech.gain.exponentialRampToValueAtTime(0.001, t + 1.8);
  const trem = audioCtx.createOscillator();
  trem.frequency.value = 38;
  const tremGain = audioCtx.createGain();
  tremGain.gain.value = 0.08;
  trem.connect(tremGain);
  tremGain.connect(screech.gain);
  trem.start(t);
  stoppers.push(trem);
  [2093, 2217].forEach((f) => {
    const o = audioCtx.createOscillator();
    o.type = 'sine';
    o.frequency.value = f;
    o.connect(screech);
    o.start(t);
    stoppers.push(o);
  });
  screech.connect(comp);

  // 5) dozvuk: disharmonický dron, který pomalu dohasíná
  const tailLp = audioCtx.createBiquadFilter();
  tailLp.type = 'lowpass';
  tailLp.frequency.value = 350;
  const tail = audioCtx.createGain();
  tail.gain.setValueAtTime(0.35, t);
  tail.gain.exponentialRampToValueAtTime(0.001, t + 2.4);
  tailLp.connect(tail);
  tail.connect(comp);
  [55, 58.3].forEach((f) => {
    const o = audioCtx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = f;
    o.connect(tailLp);
    o.start(t);
    stoppers.push(o);
  });

  stoppers.forEach((n) => { try { n.stop(end); } catch (e) {} });
  if (navigator.vibrate) navigator.vibrate([250, 60, 350]);
}

async function playCreakSound() {
  await ensureAudioReady();
  const now = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  const lfo = audioCtx.createOscillator();
  const lfoGain = audioCtx.createGain();
  const gain = audioCtx.createGain();

  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(200, now);
  osc.frequency.linearRampToValueAtTime(110, now + 0.9);
  osc.frequency.linearRampToValueAtTime(235, now + 1.8);
  lfo.type = 'square';
  lfo.frequency.value = 9;
  lfoGain.gain.value = 35;
  lfo.connect(lfoGain);
  lfoGain.connect(osc.frequency);

  gain.gain.setValueAtTime(0.001, now);
  gain.gain.linearRampToValueAtTime(0.16, now + 0.3);
  gain.gain.setValueAtTime(0.16, now + 1.4);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 1.9);

  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.start(now);
  lfo.start(now);
  osc.stop(now + 1.95);
  lfo.stop(now + 1.95);
}

async function playSlamSound() {
  await ensureAudioReady();
  const now = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(110, now);
  osc.frequency.exponentialRampToValueAtTime(38, now + 0.2);
  gain.gain.setValueAtTime(0.35, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.start(now);
  osc.stop(now + 0.3);
}

// --- HUDBA NA POZADÍ (generovaná v kódu, nepotřebuje žádný soubor) ---
// Temný dron, hučení ventilátoru, vysoký tón a občasné vzdálené zvuky (bouchnutí, zvon).
// Při pohledu z okna se ztiší, aby šel slyšet dech. M = zapnout/vypnout.
const MUSIC_KEY = 'noci_u_kaci_music_v1';
const MUSIC_VOLUME = 0.22;       // celková hlasitost hudby
const MUSIC_WINDOW_DUCK = 0.35;  // kolik z hlasitosti zbyde při pohledu z okna
const musicBtn = document.getElementById('music-btn');
let musicEnabled = true;
try { musicEnabled = localStorage.getItem(MUSIC_KEY) !== 'off'; } catch (e) {}
let music = null;
let musicDucked = false;
let musicEventTimeout = null;
let musicWatchInterval = null;
let musicNoiseBuf = null;

function makeBrownNoise(seconds) {
  const len = Math.floor(audioCtx.sampleRate * seconds);
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    d[i] = last * 3.5;
  }
  return buf;
}

async function startMusic() {
  if (music || !musicEnabled || gameState.isGameOver || gameState.isWin) return;
  await ensureAudioReady();
  if (music || !musicEnabled || gameState.isGameOver || gameState.isWin) return;

  const now = audioCtx.currentTime;
  const master = audioCtx.createGain();
  master.gain.setValueAtTime(0.0001, now);
  master.gain.linearRampToValueAtTime(MUSIC_VOLUME, now + 5);
  master.connect(audioCtx.destination);

  const filter = audioCtx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 240;
  filter.Q.value = 4;
  filter.connect(master);

  const sources = [];

  // dron: půltón a tritón pro nepříjemný pocit
  [[55, 0.9], [55.6, 0.8], [77.8, 0.55], [110.3, 0.25]].forEach(([freq, level]) => {
    const o = audioCtx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = freq;
    const g = audioCtx.createGain();
    g.gain.value = level * 0.45;
    o.connect(g);
    g.connect(filter);
    o.start();
    sources.push(o);
  });

  // pomalé "dýchání" filtru
  const lfo = audioCtx.createOscillator();
  lfo.frequency.value = 0.07;
  const lfoGain = audioCtx.createGain();
  lfoGain.gain.value = 90;
  lfo.connect(lfoGain);
  lfoGain.connect(filter.frequency);
  lfo.start();
  sources.push(lfo);

  // hučení ventilátoru
  musicNoiseBuf = musicNoiseBuf || makeBrownNoise(4);
  const noise = audioCtx.createBufferSource();
  noise.buffer = musicNoiseBuf;
  noise.loop = true;
  const noiseFilter = audioCtx.createBiquadFilter();
  noiseFilter.type = 'lowpass';
  noiseFilter.frequency.value = 380;
  const noiseGain = audioCtx.createGain();
  noiseGain.gain.value = 0.25;
  noise.connect(noiseFilter);
  noiseFilter.connect(noiseGain);
  noiseGain.connect(master);
  noise.start();
  sources.push(noise);

  // vysoký tón, který se pomalu vynořuje a mizí
  const hi = audioCtx.createOscillator();
  hi.type = 'sine';
  hi.frequency.value = 1318;
  const hiGain = audioCtx.createGain();
  hiGain.gain.value = 0.012;
  const hiLfo = audioCtx.createOscillator();
  hiLfo.frequency.value = 0.05;
  const hiLfoGain = audioCtx.createGain();
  hiLfoGain.gain.value = 0.012;
  hiLfo.connect(hiLfoGain);
  hiLfoGain.connect(hiGain.gain);
  hi.connect(hiGain);
  hiGain.connect(master);
  hi.start();
  hiLfo.start();
  sources.push(hi, hiLfo);

  music = { master, filter, sources };
  musicDucked = false;
  scheduleMusicEvent();
  clearInterval(musicWatchInterval);
  musicWatchInterval = setInterval(updateMusic, 300);
}

function updateMusic() {
  if (!music) return;
  const t = audioCtx.currentTime;
  const ducked = !!gameState.isAtWindow;
  if (ducked !== musicDucked) {
    musicDucked = ducked;
    music.master.gain.setTargetAtTime(ducked ? MUSIC_VOLUME * MUSIC_WINDOW_DUCK : MUSIC_VOLUME, t, 0.25);
  }
  // čím blíž ke 3:00, tím je dron jasnější a hrozivější
  const idx = (gameState.hour + 24 - 22) % 24;
  music.filter.frequency.setTargetAtTime(240 + idx * 45, t, 2);
}

function scheduleMusicEvent() {
  clearTimeout(musicEventTimeout);
  const idx = (gameState.hour + 24 - 22) % 24;
  const delay = Math.max(5000, 14000 - idx * 1800) + Math.random() * 14000;
  musicEventTimeout = setTimeout(() => {
    if (!music) return;
    playMusicEvent();
    scheduleMusicEvent();
  }, delay);
}

function playMusicEvent() {
  const t = audioCtx.currentTime;
  const kind = Math.floor(Math.random() * 3);
  if (kind === 0) {
    // vzdálené kovové bouchnutí
    const src = audioCtx.createBufferSource();
    src.buffer = musicNoiseBuf;
    const bp = audioCtx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 140;
    bp.Q.value = 8;
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.9, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.4);
    src.connect(bp);
    bp.connect(g);
    g.connect(music.master);
    src.start(t);
    src.stop(t + 1.5);
  } else if (kind === 1) {
    // hluboký dunivý úder
    const o = audioCtx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(62, t);
    o.frequency.exponentialRampToValueAtTime(34, t + 0.5);
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.7, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
    o.connect(g);
    g.connect(music.master);
    o.start(t);
    o.stop(t + 0.8);
  } else {
    // osamělý zvonek (dva tóny o půltón vedle sebe)
    [622, 659].forEach((freq) => {
      const o = audioCtx.createOscillator();
      o.type = 'sine';
      o.frequency.value = freq;
      const g = audioCtx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.1, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 3.5);
      o.connect(g);
      g.connect(music.master);
      o.start(t);
      o.stop(t + 3.6);
    });
  }
}

function stopMusic(fadeSec = 0.4) {
  clearTimeout(musicEventTimeout);
  clearInterval(musicWatchInterval);
  if (!music) return;
  const m = music;
  music = null;
  const t = audioCtx.currentTime;
  m.master.gain.cancelScheduledValues(t);
  m.master.gain.setValueAtTime(Math.max(0.0001, m.master.gain.value), t);
  m.master.gain.linearRampToValueAtTime(0.0001, t + fadeSec);
  setTimeout(() => m.sources.forEach((s) => { try { s.stop(); } catch (e) {} }), fadeSec * 1000 + 150);
}

function toggleMusic() {
  musicEnabled = !musicEnabled;
  try { localStorage.setItem(MUSIC_KEY, musicEnabled ? 'on' : 'off'); } catch (e) {}
  if (musicBtn) musicBtn.textContent = musicEnabled ? '🔊' : '🔇';
  if (musicEnabled) startMusic();
  else stopMusic(0.3);
}

if (musicBtn) {
  musicBtn.textContent = musicEnabled ? '🔊' : '🔇';
  musicBtn.addEventListener('click', toggleMusic);
}
window.addEventListener('keydown', (e) => {
  if (e.key === 'm' || e.key === 'M') toggleMusic();
});
// prohlížeč dovolí zvuk až po prvním kliknutí
function unlockMusicOnce(e) {
  if (e && e.type === 'keydown' && (e.key === 'm' || e.key === 'M')) return;
  window.removeEventListener('pointerdown', unlockMusicOnce);
  window.removeEventListener('keydown', unlockMusicOnce);
  startMusic();
}
window.addEventListener('pointerdown', unlockMusicOnce);
window.addEventListener('keydown', unlockMusicOnce);

// --- RETRO SEGMENTY ENERGIE ---
const ENERGY_SEGMENTS = 10;
const segmentElements = [];

if (energyBar) {
  energyBar.innerHTML = '';
  for (let i = 0; i < ENERGY_SEGMENTS; i++) {
    const seg = document.createElement('div');
    seg.className = 'energy-segment';
    energyBar.appendChild(seg);
    segmentElements.push(seg);
  }
}

const hungerSegmentElements = [];
if (hungerBar) {
  hungerBar.innerHTML = '';
  for (let i = 0; i < ENERGY_SEGMENTS; i++) {
    const seg = document.createElement('div');
    seg.className = 'energy-segment';
    hungerBar.appendChild(seg);
    hungerSegmentElements.push(seg);
  }
}

function showMessage(text, duration = 3000) {
  dialogueBox.textContent = text;
  dialogueBox.classList.remove('hidden');
  clearTimeout(dialogueTimeout);
  dialogueTimeout = setTimeout(() => {
    dialogueBox.classList.add('hidden');
  }, duration);
}

function updateClock() {
  const formattedHour = String(gameState.hour).padStart(2, '0');
  clockLabel.textContent = `${formattedHour}:00`;
}

function updateEnergyUI() {
  const clamped = Math.max(0, Math.min(100, gameState.energy));
  const rounded = Math.ceil(clamped);
  const activeSegments = Math.ceil((clamped / 100) * ENERGY_SEGMENTS);

  energyLabel.textContent = `${rounded}%`;
  segmentElements.forEach((seg, index) => {
    seg.classList.toggle('off', index >= activeSegments);
  });

  if (energyHud) {
    energyHud.classList.toggle('mid', clamped > 25 && clamped <= 55);
    energyHud.classList.toggle('low', clamped <= 25);
  }
}

function updateHungerUI() {
  const clamped = Math.max(0, Math.min(100, gameState.hunger));
  const activeSegments = Math.ceil((clamped / 100) * ENERGY_SEGMENTS);

  hungerLabel.textContent = `${Math.ceil(clamped)}%`;
  hungerSegmentElements.forEach((seg, index) => {
    seg.classList.toggle('off', index >= activeSegments);
  });
  hungerHud.classList.toggle('low', clamped <= 25);
}

// Pozadí pokoje: při zavřeném okně se ukáže druhá kresba (assets/Room_closet_window.png)
const roomBg = document.getElementById('room-bg');
const ROOM_OPEN_SRC = 'assets/Room.png';
const ROOM_CLOSED_SRC = 'assets/Room_closet_window.png';
let roomClosedLoaded = false;
{
  const probe = new Image();
  probe.onload = () => { roomClosedLoaded = true; updateRoomImage(); };
  probe.src = ROOM_CLOSED_SRC;
}
function updateRoomImage() {
  if (!roomBg) return;
  const wanted = gameState.windowClosed && roomClosedLoaded ? ROOM_CLOSED_SRC : ROOM_OPEN_SRC;
  if (!roomBg.src.endsWith(wanted)) roomBg.src = wanted;
}

function updateWindowUI() {
  updateRoomImage();
  if (!windowDoorBtn) return;
  windowDoorBtn.classList.toggle(
    'hidden',
    gameState.isAtWindow || gameState.isGameOver || gameState.isWin
  );
  windowDoorBtn.classList.toggle('closed', gameState.windowClosed);
  windowDoorBtn.textContent = gameState.windowClosed ? 'OTEVŘÍT OKNO' : 'ZAVŘÍT OKNO';
}

function clearDangerDeadline() {
  clearTimeout(dangerDeadlineTimeout);
  dangerDeadlineActive = false;
}

function clearWindowTimers() {
  clearTimeout(breathingTimeout);
  clearDangerDeadline();
  clearTimeout(windowCycleTimeout);
}

function stopAllLoops() {
  clearInterval(hourInterval);
  clearInterval(energyInterval);
  clearWindowTimers();
  clearTimeout(threatCycleTimeout);
  clearTimeout(threatDeadlineTimeout);
  clearTimeout(threatEyesTimeout);
  clearTimeout(radCycleTimeout);
  clearTimeout(radSettleTimeout);
  clearTimeout(radDeadlineTimeout);
  clearTimeout(radListenTimeout);
  clearTimeout(pentTimeout);
  clearPentVisuals();
  stopMusic(gameState.isGameOver ? 0.03 : 0.8); // při smrti hudba utne okamžitě, ať jumpscare víc zabere
}

function syncForestVisual() {
  if (gameState.windowState === 'forest_figure') {
    forestPlaceholder.textContent = '🌲🌲 [V DÁLCE ZA STROMEM NĚKDO STOJÍ] 🌲🌲';
    forestPlaceholder.classList.add('has-figure');
  } else {
    forestPlaceholder.textContent = '🌲🌲 [JEN PRÁZDNÝ TEMNÝ LES] 🌲🌲';
    forestPlaceholder.classList.remove('has-figure');
  }
}

function armDangerDeadline(limitMs, failMessage) {
  clearTimeout(dangerDeadlineTimeout);
  dangerDeadlineActive = true;
  dangerDeadlineTimeout = setTimeout(() => {
    dangerDeadlineActive = false;
    if (
      !gameState.windowClosed &&
      gameState.windowState === 'at_window' &&
      !gameState.isGameOver &&
      !gameState.isWin
    ) {
      triggerGameOver(failMessage, true);
    }
  }, limitMs);
}

function scheduleBreathingIfViewing() {
  clearTimeout(breathingTimeout);
  if (gameState.isAtWindow && gameState.windowState === 'at_window' && !gameState.windowClosed) {
    breathingTimeout = setTimeout(() => {
      if (gameState.isAtWindow && gameState.windowState === 'at_window' && !gameState.isGameOver) {
        playBreathingSound(); // zazní jen jednou, nikdy se neopakuje
        if (!seenHints.breath) {
          markHintSeen('breath');
          showMessage('Slyšíš to? Něco je u okna. Zavři ho: ESC a pak tlačítko vedle okna!', 6500);
        }
      }
    }, 350);
  }
}

function setWindowState(nextState) {
  if (gameState.windowClosed || gameState.isGameOver || gameState.isWin) return;

  if (gameState.windowState === 'at_window' && nextState !== 'at_window') {
    return;
  }

  gameState.windowState = nextState;
  syncForestVisual();

  if (nextState === 'at_window') {
    const { dangerLimitMs } = getHourDifficulty();
    armDangerDeadline(
      dangerLimitMs,
      'Něco se objevilo u okna a nestihla jsi ho včas zavřít!'
    );
    scheduleBreathingIfViewing();
  } else {
    clearTimeout(breathingTimeout);
  }
}

function scheduleNextWindowCycle() {
  clearTimeout(windowCycleTimeout);
  if (gameState.isGameOver || gameState.isWin) return;

  const { cycleMs, dangerChance } = getHourDifficulty();

  windowCycleTimeout = setTimeout(() => {
    if (gameState.isGameOver || gameState.isWin) return;

    if (!gameState.windowClosed && gameState.windowState !== 'at_window') {
      const rand = Math.random();
      if (rand < dangerChance) {
        setWindowState('at_window');
      } else if (rand < dangerChance + 0.25) {
        setWindowState('forest_figure');
      } else {
        setWindowState('empty');
      }
    }

    scheduleNextWindowCycle();
  }, cycleMs);
}

function setWindowClosed(closed) {
  if (closed && gameState.energy <= 0) {
    showMessage('Energie je na nule, okno nejde udržet zavřené.');
    return;
  }

  gameState.windowClosed = closed;

  if (closed) {
    gameState.pendingWindowClose = false;
    clearDangerDeadline();
    clearTimeout(breathingTimeout);
    gameState.windowState = 'empty';
    syncForestVisual();
  } else {
    gameState.windowState = 'empty';
    scheduleNextWindowCycle();
  }

  updateWindowUI();
}

function setLampState(on) {
  if (on && gameState.energy <= 0) {
    showMessage('Energie je pryč. Lampička už se nerozsvítí.');
    return;
  }
  gameState.lampOn = on;
  darknessOverlay.classList.toggle('lights-off', !gameState.lampOn);
  if (on && pentActive) endPent(); // lampa postavu zažene
}

function triggerGameOver(reason, isJumpscare = true, kind = 'window') {
  if (gameState.isGameOver || gameState.isWin) return;
  gameState.isGameOver = true;
  gameState.pendingWindowClose = false;
  stopAllLoops();
  setLampState(false);
  setFlashlightState(false);
  updateWindowUI();

  if (isJumpscare) {
    playJumpscareSound();
    jumpscareVisual.textContent = '';
    // Michaela (obrázek) jumpscare při smrti u okna a od postavy v pentagramu, ostatní hrozby mají oči a zuby
    const scareEl = (kind === 'bed' || kind === 'radiator') ? threatScare : jumpscareImg;
    scareEl.classList.remove('hidden');
    endScreen.classList.add('scare');
    setTimeout(() => {
      scareEl.classList.add('hidden');
      endScreen.classList.remove('scare');
    }, JUMPSCARE_IMAGE_MS);
  } else {
    jumpscareImg.classList.add('hidden');
    jumpscareVisual.textContent = '🕯️';
  }

  endScreen.classList.remove('win');
  endTitle.textContent = 'PROHRÁLA JSI';
  endSubtitle.textContent = reason;
  endScreen.classList.remove('hidden');
}

function triggerWin() {
  if (gameState.isGameOver || gameState.isWin) return;
  gameState.isWin = true;
  gameState.pendingWindowClose = false;
  stopAllLoops();
  setLampState(false);
  setFlashlightState(false);
  updateWindowUI();

  jumpscareImg.classList.add('hidden');
  jumpscareVisual.textContent = '🌅';
  endScreen.classList.add('win');
  endTitle.textContent = '03:00 – PŘEŽILA JSI';
  if (gameState.night < MAX_NIGHT) {
    saveNight(gameState.night + 1);
    saveStartEnergy(gameState.night + 1, gameState.energy);
    const carried = Math.max(ENERGY_MIN_START, Math.round(gameState.energy));
    endSubtitle.textContent = `Zvládla jsi noc ${gameState.night}. Do další noci ti zbývá ${carried} % energie (nedobíjí se).`;
    restartBtn.textContent = 'DALŠÍ NOC';
  } else {
    endSubtitle.textContent = 'Zvládla jsi všechny tři noci. Hra je dohraná!';
    restartBtn.textContent = 'TITULKY ▶';
  }
  endScreen.classList.remove('hidden');
}

// --- MECHANIKA OKNA A BATERKY ---
async function openWindow() {
  if (gameState.isGameOver || gameState.isWin) return;

  if (gameState.windowClosed) {
    showMessage('Okno je zavřené – nejde se z něj kouknout.');
    return;
  }

  await ensureAudioReady();

  setLampState(false);
  gameState.isAtWindow = true;
  updateWindowUI();
  windowView.classList.remove('hidden');
  dialogueBox.classList.add('hidden');

  const { openRollDangerChance } = getHourDifficulty();
  // Úplně poprvé se příšera objeví vždy, aby hráč uslyšel, jak zní nebezpečí
  const forceFirstScare = !seenHints.breath && gameState.windowState !== 'at_window';
  if (forceFirstScare || (gameState.windowState === 'empty' && Math.random() < openRollDangerChance)) {
    setWindowState('at_window');
  } else {
    syncForestVisual();
    scheduleBreathingIfViewing();
  }
}

function exitWindowView(fromEscape = false) {
  if (!gameState.isAtWindow) return;

  const hadDangerAtWindow = gameState.windowState === 'at_window';
  gameState.isAtWindow = false;
  setFlashlightState(false);
  windowView.classList.add('hidden');
  clearTimeout(breathingTimeout);
  updateWindowUI();

  if (fromEscape && hadDangerAtWindow && !gameState.windowClosed) {
    gameState.pendingWindowClose = true;
    if (!seenHints.closeBtn) {
      markHintSeen('closeBtn');
      showMessage('Rychle zavři okno tlačítkem vedle okna!', 4000);
    }
    // Odpočet už běží od chvíle, kdy se příšera objevila – nepřepisovat ho,
    // jinak by šel donekonečna prodlužovat opakovaným otevíráním a zavíráním okna.
    if (!dangerDeadlineActive) {
      armDangerDeadline(
        ESC_CLOSE_GRACE_MS,
        'Nestihla jsi zavřít okno včas poté, co bylo u okna nebezpečí!'
      );
    }
  }

  if (fromEscape) maybeSpawnPent(hadDangerAtWindow);
}

function setFlashlightState(on) {
  if (on && (!gameState.isAtWindow || gameState.energy <= 0 || gameState.isGameOver)) {
    return;
  }

  if (on && gameState.windowState === 'at_window') {
    triggerGameOver('Posvítila jsi přímo do očí tomu, co stálo pod oknem!', true);
    return;
  }

  gameState.flashlightOn = on;
  windowView.classList.toggle('flashlight-on', on);
}

if (windowDoorBtn) {
  windowDoorBtn.addEventListener('click', () => {
    if (gameState.isGameOver || gameState.isWin) return;

    if (!gameState.windowClosed) {
      setWindowClosed(true);
      showMessage('Okno je zavřené. Žere to energii, ale nic neprojde.');
    } else {
      setWindowClosed(false);
      showMessage('Okno je zase otevřené.');
    }
  });
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !manualModal.classList.contains('hidden')) {
    closeManual();
    return;
  }
  if (e.key === 'Shift' && gameState.isAtWindow && !gameState.flashlightOn) {
    setFlashlightState(true);
  }
  if (e.key === 'Escape' && gameState.isAtWindow) {
    exitWindowView(true);
  }
});

window.addEventListener('keyup', (e) => {
  if (e.key === 'Shift' && gameState.flashlightOn) {
    setFlashlightState(false);
  }
});

closeWindowBtn.addEventListener('click', () => exitWindowView(true));
restartBtn.addEventListener('click', () => {
  if (gameState.isWin) {
    if (gameState.night >= MAX_NIGHT) showCredits();
    else goToNight(gameState.night + 1);
  } else {
    markSkipMenu();
    location.reload(); // po smrti se opakuje stejná noc
  } // po smrti se opakuje stejná noc
});

// --- HERNÍ SMYČKY ---
let hourInterval = null;
const hourTick = () => {
  if (gameState.isGameOver || gameState.isWin) return;

  gameState.hour = (gameState.hour + 1) % 24;
  updateClock();

  if (gameState.hour === gameState.targetHour) {
    triggerWin();
    return;
  }

  scheduleNextWindowCycle();
};

// Hlad klesá až od 2. noci. Při držení marshmallows se postupně doplňuje.
const HUNGER_START_NIGHT = 2;
const HUNGER_DRAIN_PER_SEC = 0.5;   // 0.5 %/s = z plna na nulu za ~200 s
const EAT_HOLD_MS = 5000;           // tolik sekund musíš držet marshmallows
const EAT_RESTORE = 10;             // kolik % hladu to doplní (po celých 5 s držení)
let hungerWarned = false;

// Spotřeba energie (% za sekundu). Energie se mezi nocemi nedobíjí, proto je nízká.
const LAMP_DRAIN_PER_SEC = 0.7;
const FLASHLIGHT_DRAIN_PER_SEC = 1.2;
const WINDOW_CLOSED_DRAIN_PER_SEC = 0.3;

let lastTick = performance.now();

let energyInterval = null;
const energyTick = () => {
  const now = performance.now();
  const deltaSec = (now - lastTick) / 1000;
  lastTick = now;

  if (gameState.isGameOver || gameState.isWin) return;

  // Hlad: při držení marshmallows se doplňuje, jinak klesá (od 2. noci)
  if (gameState.night >= HUNGER_START_NIGHT) {
    gameState.hunger = Math.max(0, gameState.hunger - HUNGER_DRAIN_PER_SEC * ((NIGHT_MODS[gameState.night] || NIGHT_MODS[MAX_NIGHT]).hunger || 1) * deltaSec);
  }
  updateHungerUI();
  if (!hungerWarned && gameState.night >= HUNGER_START_NIGHT && gameState.hunger <= 30) {
    hungerWarned = true;
    showMessage('Kručí ti v břiše… Drž marshmallows na stole.', 4000);
  }
  if (gameState.hunger <= 0) {
    triggerGameOver('Dostal tě hlad dřív než to venku.', false);
    return;
  }

  // Skříň: lampička musí svítit nepřerušeně, aby se dveře zavřely
  if (threatActive) {
    if (gameState.lampOn) {
      threatLitMs += deltaSec * 1000;
      if (threatLitMs >= THREAT_LIGHT_NEEDED_MS) endThreat();
    } else {
      threatLitMs = 0;
    }
  }

  let drainPerSec = 0;
  if (gameState.lampOn) drainPerSec += LAMP_DRAIN_PER_SEC;
  if (gameState.flashlightOn) drainPerSec += FLASHLIGHT_DRAIN_PER_SEC;
  if (gameState.windowClosed) drainPerSec += WINDOW_CLOSED_DRAIN_PER_SEC;

  if (drainPerSec <= 0) return;

  gameState.energy = Math.max(0, gameState.energy - drainPerSec * deltaSec);
  updateEnergyUI();

  if (gameState.windowClosed && gameState.energy <= 0) {
    setWindowClosed(false);
  }

  if (gameState.energy <= 0) {
    triggerGameOver('Došla ti veškerá energie... Ve tmě jsi bezbranná.', false);
  }
};

// --- MANUÁL (KNIHA NA STOLE) ---
function openManual() {
  manualModal.classList.remove('hidden');
  dialogueBox.classList.add('hidden');
}
function closeManual() {
  manualModal.classList.add('hidden');
}
manualCloseBtn.addEventListener('click', closeManual);

// --- JÍDLO (drž marshmallows 5 s, kolečko u myši se plní) ---
const eatRing = document.createElement('div');
eatRing.id = 'eat-ring';
eatRing.innerHTML = '<svg viewBox="0 0 44 44"><circle class="ring-bg" cx="22" cy="22" r="18"/><circle class="ring-fg" cx="22" cy="22" r="18"/></svg>';
document.body.appendChild(eatRing);
const eatRingFg = eatRing.querySelector('.ring-fg');
const RING_LEN = 2 * Math.PI * 18;
eatRingFg.style.strokeDasharray = RING_LEN;

let eatRaf = null;
let eatCycleStart = 0;

function moveEatRing(e) {
  eatRing.style.left = (e.clientX + 30) + 'px';
  eatRing.style.top = (e.clientY + 30) + 'px';
}

function setEatRing(p) {
  eatRingFg.style.strokeDashoffset = RING_LEN * (1 - Math.max(0, Math.min(1, p)));
}

function eatTick() {
  if (!gameState.isEating) return;
  if (gameState.isGameOver || gameState.isWin || gameState.isAtWindow) {
    stopEating();
    return;
  }
  const p = (performance.now() - eatCycleStart) / EAT_HOLD_MS;
  if (p >= 1) {
    gameState.hunger = Math.min(100, gameState.hunger + EAT_RESTORE);
    if (gameState.hunger > 50) hungerWarned = false;
    updateHungerUI();
    eatCycleStart = performance.now();
    setEatRing(0);
    if (gameState.hunger >= 100) {
      stopEating();
      showMessage('Jsi nasycená.', 1800);
      return;
    }
  } else {
    setEatRing(p);
  }
  eatRaf = requestAnimationFrame(eatTick);
}

function startEating(e) {
  if (gameState.isGameOver || gameState.isWin || gameState.isAtWindow) return;
  if (gameState.hunger >= 100) {
    showMessage('Nemáš hlad.', 1500);
    return;
  }
  gameState.isEating = true;
  eatCycleStart = performance.now();
  setEatRing(0);
  moveEatRing(e);
  eatRing.style.display = 'block';
  showMessage('Jíš marshmallows… drž 5 sekund, než se kolečko naplní.', 60000);
  eatRaf = requestAnimationFrame(eatTick);
}

function stopEating() {
  if (!gameState.isEating) return;
  gameState.isEating = false;
  cancelAnimationFrame(eatRaf);
  eatRing.style.display = 'none';
  clearTimeout(dialogueTimeout);
  dialogueBox.classList.add('hidden');
}

const marshmallowSpot = document.querySelector('.hotspot[data-target="marshmallows"]');
if (marshmallowSpot) {
  marshmallowSpot.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    startEating(e);
  });
}
window.addEventListener('pointermove', (e) => { if (gameState.isEating) moveEatRing(e); });
window.addEventListener('pointerup', stopEating);
window.addEventListener('pointercancel', stopEating);
window.addEventListener('blur', stopEating);

// --- HROZBA POD POSTELÍ (zavrže → rozsviť lampičku a drž ji, než to ustoupí) ---
const THREAT_LIGHT_NEEDED_MS = 2500; // jak dlouho musí lampička svítit
const THREAT_COOLDOWN_MS = 12000;    // klid po zavření skříně
const THREAT_CYCLE_MS = 8000;        // jak často se hází, jestli se skříň otevře
let threatActive = false;
let threatLitMs = 0;
let threatForceFirst = true;         // první vrzání přijde vždy (v 1. noci pro testování)

// Volitelná vlastní kresba: assets/bed_threat.png (stejná velikost jako Room.png, průhledná všude kromě
// toho, co se má objevit, např. boule pod peřinou). Když existuje, hra ji postupně ukáže místo kódových očí.
const bedArt = document.getElementById('bed-art');
{
  const probe = new Image();
  probe.onload = () => {
    bedArt.style.backgroundImage = "url('assets/bed_threat.png')";
    bedArt.classList.add('has-art');
    threatLayer.classList.add('hide');
  };
  probe.src = 'assets/bed_threat.png';
}
let threatCycleTimeout = null;
let threatDeadlineTimeout = null;
let threatEyesTimeout = null;

function getThreatDifficulty() {
  const m = NIGHT_MODS[gameState.night] || NIGHT_MODS[MAX_NIGHT];
  // hodina: [šance za cyklus, limit v ms]
  const byHour = { 22: [0.10, 10000], 23: [0.14, 10000], 0: [0.18, 9000], 1: [0.22, 9000], 2: [0.26, 8000] };
  const [chance, limit] = byHour[gameState.hour] || byHour[2];
  return { chance: Math.min(0.9, chance * m.chance), limitMs: Math.round(limit * m.limit) };
}

function scheduleThreatCycle(delayMs) {
  clearTimeout(threatCycleTimeout);
  threatCycleTimeout = setTimeout(() => {
    if (gameState.isGameOver || gameState.isWin) return;
    const canOpen = !threatActive && !radActive && !gameState.lampOn;
    if (canOpen && (threatForceFirst || Math.random() < getThreatDifficulty().chance)) {
      threatForceFirst = false;
      startThreat();
      return;
    }
    scheduleThreatCycle(threatForceFirst ? 3000 : THREAT_CYCLE_MS);
  }, delayMs);
}

function startThreat() {
  threatActive = true;
  threatLitMs = 0;
  const { limitMs } = getThreatDifficulty();
  playCreakSound();

  threatLayer.classList.add('active');
  threatGap.style.transition = 'none';
  threatGap.style.height = '0%';
  bedArt.style.transition = 'none';
  bedArt.style.opacity = '0';
  void threatGap.offsetWidth; // vynutí překreslení před animací
  threatGap.style.transition = `height ${limitMs}ms linear`;
  threatGap.style.height = '100%';
  bedArt.style.transition = `opacity ${limitMs}ms linear`;
  bedArt.style.opacity = '1';
  threatEyesTimeout = setTimeout(() => threatLayer.classList.add('eyes'), limitMs * 0.45);

  if (!seenHints.bedThreat) {
    markHintSeen('bedThreat');
    showMessage('Zpod postele se ozvalo vrzání! Rozsviť lampičku a nech ji svítit, dokud to neustoupí.', 6500);
  }

  threatDeadlineTimeout = setTimeout(() => {
    if (threatActive) triggerGameOver('Něco se vyplazilo zpod postele.', true, 'bed');
  }, limitMs);
}

function endThreat() {
  clearTimeout(threatDeadlineTimeout);
  clearTimeout(threatEyesTimeout);
  threatActive = false;
  threatLitMs = 0;
  threatLayer.classList.remove('eyes');
  threatGap.style.transition = 'height 0.25s ease-out';
  threatGap.style.height = '0%';
  bedArt.style.transition = 'opacity 0.25s ease-out';
  bedArt.style.opacity = '0';
  setTimeout(() => { if (!threatActive) threatLayer.classList.remove('active'); }, 350);
  playSlamSound();
  showMessage('Něco se stáhlo zpod postele. Zatím.', 2800);
  scheduleThreatCycle(THREAT_COOLDOWN_MS);
}

// --- TOPENÍ (od Noci 3): v trubkách to klepe, odpověz stejným počtem klepnutí ---
const RAD_START_NIGHT = 3;
const RAD_COOLDOWN_MS = 10000;  // klid po úspěšné odpovědi
const RAD_CYCLE_MS = 9000;      // jak často se hází, jestli začne klepat
const RAD_SETTLE_MS = 1300;     // po tak dlouhé pauze se vyhodnotí tvoje klepání
let radActive = false;
let radListening = false;       // klepání už dohrálo, můžeš odpovídat
let radExpected = 0;
let radCount = 0;
let radStrikes = 0;
let radLimitMs = 12000;
let radForceFirst = true;
let radCycleTimeout = null;
let radSettleTimeout = null;
let radDeadlineTimeout = null;
let radListenTimeout = null;
const radGlow = document.getElementById('rad-glow');

function getRadDifficulty() {
  const m = NIGHT_MODS[gameState.night] || NIGHT_MODS[MAX_NIGHT];
  // hodina: [šance za cyklus, [min klepnutí, max klepnutí], limit v ms po dohrání klepání]
  const byHour = {
    22: [0.12, [2, 2], 16000], 23: [0.16, [2, 3], 15000], 0: [0.20, [2, 3], 14000],
    1: [0.25, [3, 4], 13000], 2: [0.30, [3, 4], 12000]
  };
  const [chance, range, limit] = byHour[gameState.hour] || byHour[2];
  return { chance: Math.min(0.9, chance * m.chance), range, limitMs: Math.round(limit * m.limit) };
}

async function playKnock(when, vol) {
  await ensureAudioReady();
  const t = when;
  const len = Math.floor(audioCtx.sampleRate * 0.15);
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const n = audioCtx.createBufferSource();
  n.buffer = buf;
  const bp = audioCtx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 850;
  bp.Q.value = 9;
  const ng = audioCtx.createGain();
  ng.gain.setValueAtTime(vol, t);
  ng.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
  n.connect(bp);
  bp.connect(ng);
  ng.connect(audioCtx.destination);
  n.start(t);

  const o = audioCtx.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(250, t);
  o.frequency.exponentialRampToValueAtTime(165, t + 0.22);
  const og = audioCtx.createGain();
  og.gain.setValueAtTime(vol * 0.9, t);
  og.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
  o.connect(og);
  og.connect(audioCtx.destination);
  o.start(t);
  o.stop(t + 0.3);
}

// zahraje n klepnutí (nepravidelné rozestupy) a vrátí délku v ms
function playKnockSequence(n) {
  const t0 = audioCtx.currentTime + 0.1;
  let t = t0;
  for (let i = 0; i < n; i++) {
    playKnock(t, 0.5);
    t += 0.5 + Math.random() * 0.25;
  }
  return Math.round((t - t0) * 1000) + 300;
}

function beginRadListening(seqMs, limitMs) {
  radListening = false;
  radCount = 0;
  clearTimeout(radListenTimeout);
  clearTimeout(radDeadlineTimeout);
  radListenTimeout = setTimeout(() => {
    radListening = true;
    radGlow.classList.add('on');
  }, seqMs);
  radDeadlineTimeout = setTimeout(failRad, seqMs + limitMs);
}

function scheduleRadCycle(delayMs) {
  clearTimeout(radCycleTimeout);
  radCycleTimeout = setTimeout(() => {
    if (gameState.isGameOver || gameState.isWin) return;
    const canStart = !radActive && !threatActive;
    if (canStart && (radForceFirst || Math.random() < getRadDifficulty().chance)) {
      radForceFirst = false;
      startRad();
      return;
    }
    scheduleRadCycle(radForceFirst ? 3000 : RAD_CYCLE_MS);
  }, delayMs);
}

function startRad() {
  const { range, limitMs } = getRadDifficulty();
  radActive = true;
  radStrikes = 0;
  radLimitMs = limitMs;
  radExpected = range[0] + Math.floor(Math.random() * (range[1] - range[0] + 1));
  const seqMs = playKnockSequence(radExpected);
  beginRadListening(seqMs, limitMs);
  if (!seenHints.radiator) {
    markHintSeen('radiator');
    showMessage('Topení klepe! Spočítej klepnutí, odpověz stejným počtem klepnutí na topení a pak chvíli počkej.', 7000);
  }
}

function radClick() {
  if (!radActive) {
    showMessage('Topení je ledové, i když by mělo hřát. V trubkách něco tiše zaklepalo.');
    return;
  }
  if (!radListening) return; // klepání ještě hraje
  radCount += 1;
  playKnock(audioCtx.currentTime, 0.3);
  clearTimeout(radSettleTimeout);
  radSettleTimeout = setTimeout(evaluateRad, RAD_SETTLE_MS);
}

function evaluateRad() {
  if (!radActive || gameState.isGameOver || gameState.isWin) return;
  if (radCount === radExpected) {
    endRad();
    return;
  }
  radStrikes += 1;
  if (radStrikes >= 2) {
    failRad();
    return;
  }
  showMessage('Špatně! Klepe to znovu… Poslouchej líp.', 3000);
  radGlow.classList.remove('on');
  const seqMs = playKnockSequence(radExpected);
  beginRadListening(seqMs, Math.round(radLimitMs * 0.8));
}

function endRad() {
  clearTimeout(radSettleTimeout);
  clearTimeout(radListenTimeout);
  clearTimeout(radDeadlineTimeout);
  radActive = false;
  radListening = false;
  radCount = 0;
  radGlow.classList.remove('on');
  showMessage('Klepání ustalo. Zatím.', 2800);
  scheduleRadCycle(RAD_COOLDOWN_MS);
}

function failRad() {
  if (!radActive) return;
  triggerGameOver('Něco vylezlo z potrubí u topení.', true, 'radiator');
}

// --- POSTAVA V PENTAGRAMU (po ESC od okna: světla zablikají, 2 s na rozsvícení lampy) ---
// Šance roste s číslem noci (a o trochu i s hodinou). Vlastní kresba: assets/pentagram_figure.png
// (stejná velikost jako Room.png, průhledná všude kromě postavy). Bez ní se ukáže kódová silueta.
const PENT_LIMIT_MS = 2000;          // tolik času máš na rozsvícení lampy
const PENT_COOLDOWN_MS = 20000;      // minimální pauza mezi dvěma objeveními
const PENT_CHANCE_BY_NIGHT = { 1: 0.05, 2: 0.09, 3: 0.14 };
let pentActive = false;
let pentTimeout = null;
let pentLastEnd = -1e9;
const pentFigure = document.getElementById('pent-figure');
const pentArt = document.getElementById('pent-art');
const flickerOverlay = document.getElementById('flicker-overlay');
{
  const probe = new Image();
  probe.onload = () => {
    pentArt.style.backgroundImage = "url('assets/pentagram_figure.png')";
    pentFigure.classList.add('hide');
    pentArt.classList.add('has-art');
  };
  probe.src = 'assets/pentagram_figure.png';
}

function getPentChance() {
  const base = PENT_CHANCE_BY_NIGHT[gameState.night] ?? PENT_CHANCE_BY_NIGHT[MAX_NIGHT];
  const idx = (gameState.hour + 24 - 22) % 24;
  return Math.min(0.5, base * (1 + idx * 0.12));
}

async function playFlickerBuzz() {
  await ensureAudioReady();
  const t = audioCtx.currentTime;
  const gate = audioCtx.createGain();
  gate.gain.value = 0.0001;
  gate.connect(audioCtx.destination);
  for (let i = 0; i < 20; i++) {
    gate.gain.setValueAtTime(Math.random() > 0.45 ? 0.1 : 0.0001, t + i * 0.1);
  }
  gate.gain.setValueAtTime(0.0001, t + 2);
  [100, 150, 3100].forEach((f, i) => {
    const o = audioCtx.createOscillator();
    o.type = i === 2 ? 'sine' : 'sawtooth';
    o.frequency.value = f;
    const g = audioCtx.createGain();
    g.gain.value = i === 2 ? 0.25 : 1;
    o.connect(g);
    g.connect(gate);
    o.start(t);
    o.stop(t + 2.05);
  });
}

function maybeSpawnPent(hadDangerAtWindow) {
  if (pentActive || hadDangerAtWindow || gameState.isGameOver || gameState.isWin) return;
  if (threatActive || radActive || gameState.lampOn) return;
  if (performance.now() - pentLastEnd < PENT_COOLDOWN_MS) return;
  const forced = new URLSearchParams(location.search).has('pent'); // ?pent=1 pro testování
  if (!forced && Math.random() >= getPentChance()) return;
  startPent();
}

function startPent() {
  pentActive = true;
  pentFigure.classList.add('on');
  pentArt.style.opacity = '1';
  flickerOverlay.classList.add('on');
  playFlickerBuzz();
  if (!seenHints.pentagram) {
    markHintSeen('pentagram');
    showMessage('Světla blikají a v pentagramu někdo stojí! Rychle rozsviť lampičku!', 2600);
  }
  clearTimeout(pentTimeout);
  pentTimeout = setTimeout(failPent, PENT_LIMIT_MS);
}

function clearPentVisuals() {
  pentFigure.classList.remove('on');
  pentArt.style.opacity = '0';
  flickerOverlay.classList.remove('on');
}

function endPent() {
  clearTimeout(pentTimeout);
  pentActive = false;
  pentLastEnd = performance.now();
  clearPentVisuals();
  playSlamSound();
}

function failPent() {
  if (!pentActive) return;
  triggerGameOver('Postava uprostřed pentagramu byla rychlejší než světlo.', true, 'pentagram');
}

// --- INTERAKCE V POKOJI ---
const interactions = {
  closet: () => showMessage('Jen police s krámy. Ve tmě vypadají trochu zlověstně.'),
  book: () => openManual(),
  window: () => {
    if (gameState.windowClosed) {
      showMessage('Okno je zavřené – nejde se z něj kouknout.');
      return;
    }
    openWindow();
  },
  radiator: () => radClick(),
  pentagram: () => showMessage('Červený kruh na podlaze. Měl být jen ze srandy, ale vzduch v pokoji ztěžkl.'),
  lamp: () => {
    if (gameState.energy <= 0) {
      showMessage('Lampička ani necvakla. Energie je na nule.');
      return;
    }
    setLampState(!gameState.lampOn);
    showMessage(
      gameState.lampOn
        ? 'Rozsvítila jsi lampičku. Žere to energii.'
        : 'Zhasla jsi. Šetříš energii, ale tma houstne.'
    );
  },
  bed: () => showMessage(threatActive ? 'Pod postelí se něco hýbe! Rychle rozsviť lampičku!' : 'Postel je prázdná. Teď rozhodně neusneš.')
};

hotspots.forEach((spot) => {
  spot.addEventListener('click', () => {
    if (gameState.isGameOver || gameState.isWin || gameState.isAtWindow || gameState.isEating) return;
    const target = spot.dataset.target;
    if (interactions[target]) {
      interactions[target]();
    }
  });
});

// --- KAMERA A ROZHLÍŽENÍ ---
const CAMERA_ZOOM = 1.24;
const MAX_OFFSET_X = ((CAMERA_ZOOM - 1) / (2 * CAMERA_ZOOM)) * 100 * 0.85;
const MAX_OFFSET_Y = ((CAMERA_ZOOM - 1) / (2 * CAMERA_ZOOM)) * 100 * 0.25;

let targetX = 0;
let targetY = 0;
let currentX = 0;
let currentY = 0;

function updatePointerTarget(clientX, clientY) {
  const rect = scene.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const normX = ((clientX - rect.left) / rect.width) * 2 - 1;
  const normY = ((clientY - rect.top) / rect.height) * 2 - 1;
  targetX = Math.max(-1, Math.min(1, normX)) * -MAX_OFFSET_X;
  targetY = Math.max(-1, Math.min(1, normY)) * -MAX_OFFSET_Y;
}

window.addEventListener('mousemove', (e) => updatePointerTarget(e.clientX, e.clientY));
window.addEventListener('touchmove', (e) => {
  if (e.touches.length > 0) updatePointerTarget(e.touches[0].clientX, e.touches[0].clientY);
}, { passive: true });

function animateCamera() {
  currentX += (targetX - currentX) * 0.08;
  currentY += (targetY - currentY) * 0.08;
  cameraView.style.transform = `scale(${CAMERA_ZOOM}) translate(${currentX}%, ${currentY}%)`;
  requestAnimationFrame(animateCamera);
}

animateCamera();

// Startovní stav
setLampState(false);
updateEnergyUI();
updateHungerUI();
updateWindowUI();
updateClock();
nightLabel.textContent = `Noc ${gameState.night}`;
// Noc začne až po kliknutí v úvodním menu (nebo hned, když se menu přeskakuje)
function beginNight() {
  lastTick = performance.now();
  hourInterval = setInterval(hourTick, HOUR_DURATION_MS);
  energyInterval = setInterval(energyTick, 200);
  scheduleNextWindowCycle();
  {
    // první vrzání pod postelí: 22–38 s od začátku noci (v adrese jde nastavit ?bed=5 pro rychlý test)
    const testSec = parseInt(new URLSearchParams(location.search).get('bed'), 10);
    scheduleThreatCycle(testSec > 0 ? testSec * 1000 : 22000 + Math.random() * 16000);
  }
  if (gameState.night >= RAD_START_NIGHT) {
    // první klepání: 25–40 s od začátku noci (v adrese jde nastavit &rad=5 pro rychlý test)
    const radTest = parseInt(new URLSearchParams(location.search).get('rad'), 10);
    scheduleRadCycle(radTest > 0 ? radTest * 1000 : 25000 + Math.random() * 15000);
  }
  showMessage(NIGHT_INTRO[gameState.night] || NIGHT_INTRO[1], 6000);
}

// --- TITULKY po dohrání poslední noci ---
// Uprav si texty tady. Každý řádek je [nadpis, jméno]; prázdný nadpis = jen mezera.
const CREDITS = [
  ['3 NOCI U KAČI', ''],
  ['', ''],
  ['Přežila jsi všechny noci.', ''],
  ['', ''],
  ['HLAVNÍ ROLE', 'Kača'],
  ['HLÍDAČ OKNA', 'Kača'],
  ['OBRÁNCE LAMPIČKY', 'Kača'],
  ['DOZOR NAD MARSHMALLOWS', 'Kača'],
  ['', ''],
  ['NÁPAD, KRESBY A PROGRAMOVÁNÍ', 'Váša'],
  ['HUDBA A ZVUKY', 'vytvořeny přímo ve hře'],
  ['', ''],
  ['Při natáčení nebyl zraněn žádný marshmallow.', ''],
  ['Většina z nich ale nepřežila.', ''],
  ['', ''],
  ['Veselé Vánoce, Lasko ❤️', 'final']
];
const CREDITS_SPEED_PX_PER_SEC = 45;
const creditsEl = document.getElementById('credits');
const creditsRoll = document.getElementById('credits-roll');
const creditsSkip = document.getElementById('credits-skip');
const creditsMenu = document.getElementById('credits-menu');
let creditsAudio = null;

function showCredits() {
  creditsRoll.innerHTML = '';
  CREDITS.forEach(([head, name]) => {
    const row = document.createElement('div');
    row.className = 'credit-row' + (name === 'final' ? ' final' : '');
    if (!head && !name) row.classList.add('gap');
    if (head) {
      const h = document.createElement('div');
      h.className = 'credit-head';
      h.textContent = head;
      row.appendChild(h);
    }
    if (name && name !== 'final') {
      const n = document.createElement('div');
      n.className = 'credit-name';
      n.textContent = name;
      row.appendChild(n);
    }
    creditsRoll.appendChild(row);
  });
  creditsEl.classList.remove('hidden');
  creditsMenu.classList.add('hidden');
  creditsSkip.classList.remove('hidden');

  // klidná hudba k titulkům (pokud je assets/hudba.mp3)
  try {
    creditsAudio = new Audio('assets/hudba.mp3');
    creditsAudio.loop = true;
    creditsAudio.volume = 0.5;
    creditsAudio.play().catch(() => {});
  } catch (e) {}

  const ch = creditsEl.clientHeight;
  const rh = creditsRoll.scrollHeight;
  const anim = creditsRoll.animate(
    [{ transform: `translateY(${ch}px)` }, { transform: `translateY(${-rh + ch * 0.55}px)` }],
    { duration: ((ch + rh) / CREDITS_SPEED_PX_PER_SEC) * 1000, easing: 'linear', fill: 'forwards' }
  );
  const done = () => {
    creditsSkip.classList.add('hidden');
    creditsMenu.classList.remove('hidden');
  };
  anim.finished.then(done).catch(() => {});
  creditsSkip.onclick = () => anim.finish();
}

creditsMenu.addEventListener('click', () => {
  // po dohrání se hra vrátí na začátek (nová hra od Noci 1) a ukáže se úvodní menu
  saveNight(1);
  saveStartEnergy(1, 100);
  try { sessionStorage.removeItem(SKIP_MENU_KEY); } catch (e) {}
  location.reload();
});

// --- ÚVODNÍ MENU ---
const startScreen = document.getElementById('start-screen');
const btnContinue = document.getElementById('btn-continue');
const btnNew = document.getElementById('btn-new');
const btnHow = document.getElementById('btn-how');

function startGame() {
  startScreen.classList.add('hidden');
  beginNight();
  startMusic();
}

if (shouldSkipMenu()) {
  startScreen.classList.add('hidden');
  beginNight();
} else {
  const savedNight = loadSavedNight();
  if (savedNight > 1) {
    btnContinue.classList.remove('hidden');
    btnContinue.textContent = `POKRAČOVAT (NOC ${savedNight})`;
  }
  btnContinue.addEventListener('click', startGame);
  let confirmNew = false;
  btnNew.addEventListener('click', () => {
    if (savedNight > 1) {
      if (!confirmNew) {
        confirmNew = true;
        btnNew.textContent = 'OPRAVDU? SMAŽE POSTUP';
        setTimeout(() => { confirmNew = false; btnNew.textContent = 'NOVÁ HRA'; }, 3000);
        return;
      }
      saveNight(1);
      saveStartEnergy(1, 100);
      markSkipMenu();
      location.reload();
      return;
    }
    startGame();
  });
  btnHow.addEventListener('click', openManual);
}