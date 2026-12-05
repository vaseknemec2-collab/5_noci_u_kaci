const gameState = {
  night: 1,
  startHour: 22,
  hour: 22,
  targetHour: 3, // Vyhráváš, když odbije 03:00
  energy: 100,
  lampOn: false,
  isAtWindow: false,
  windowClosed: false,
  flashlightOn: false,
  windowState: 'empty', // 'empty' | 'forest_figure' | 'at_window'
  pendingWindowClose: false,
  isGameOver: false,
  isWin: false
};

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
const dialogueBox = document.getElementById('dialogue-box');
const darknessOverlay = document.getElementById('darkness-overlay');
const hotspots = document.querySelectorAll('.hotspot');

const endScreen = document.getElementById('end-screen');
const jumpscareVisual = document.getElementById('jumpscare-visual');
const endTitle = document.getElementById('end-title');
const endSubtitle = document.getElementById('end-subtitle');
const restartBtn = document.getElementById('restart-btn');

const HOUR_DURATION_MS = 60000; // 1 herní hodina = 60 sekund v realitě
const ESC_CLOSE_GRACE_MS = 5000;

let dialogueTimeout = null;
let breathingTimeout = null;
let dangerDeadlineTimeout = null;
let windowCycleTimeout = null;

// --- NASTAVENÍ OBTÍŽNOSTI PODLE HODINY ---
function getHourDifficulty() {
  switch (gameState.hour) {
    case 22:
      return {
        cycleMs: 9000,
        dangerChance: 0.16,
        dangerLimitMs: 11500,
        openRollDangerChance: 0.15
      };
    case 23:
      return {
        cycleMs: 7800,
        dangerChance: 0.24,
        dangerLimitMs: 10500,
        openRollDangerChance: 0.20
      };
    case 0:
      return {
        cycleMs: 6500,
        dangerChance: 0.34,
        dangerLimitMs: 9500,
        openRollDangerChance: 0.25
      };
    case 1:
      return {
        cycleMs: 5200,
        dangerChance: 0.45,
        dangerLimitMs: 8500,
        openRollDangerChance: 0.30
      };
    case 2:
    default:
      return {
        cycleMs: 4000,
        dangerChance: 0.58,
        dangerLimitMs: 7200,
        openRollDangerChance: 0.38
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

async function playBreathingSound() {
  await ensureAudioReady();
  const now = audioCtx.currentTime;

  const osc = audioCtx.createOscillator();
  const oscGain = audioCtx.createGain();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(62, now);
  osc.frequency.linearRampToValueAtTime(42, now + 1.4);

  oscGain.gain.setValueAtTime(0.001, now);
  oscGain.gain.linearRampToValueAtTime(0.24, now + 0.35);
  oscGain.gain.exponentialRampToValueAtTime(0.001, now + 1.5);

  osc.connect(oscGain);
  oscGain.connect(audioCtx.destination);
  osc.start(now);
  osc.stop(now + 1.55);

  const bufferSize = Math.floor(audioCtx.sampleRate * 1.5);
  const noiseBuffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
  const output = noiseBuffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) {
    output[i] = Math.random() * 2 - 1;
  }

  const whiteNoise = audioCtx.createBufferSource();
  whiteNoise.buffer = noiseBuffer;

  const filter = audioCtx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(420, now);
  filter.Q.setValueAtTime(2.5, now);

  const noiseGain = audioCtx.createGain();
  noiseGain.gain.setValueAtTime(0.001, now);
  noiseGain.gain.linearRampToValueAtTime(0.22, now + 0.3);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 1.5);

  whiteNoise.connect(filter);
  filter.connect(noiseGain);
  noiseGain.connect(audioCtx.destination);

  whiteNoise.start(now);
  whiteNoise.stop(now + 1.55);
}

async function playJumpscareSound() {
  await ensureAudioReady();
  const now = audioCtx.currentTime;

  const osc1 = audioCtx.createOscillator();
  const osc2 = audioCtx.createOscillator();
  const gain = audioCtx.createGain();

  osc1.type = 'sawtooth';
  osc2.type = 'square';
  osc1.frequency.setValueAtTime(150, now);
  osc1.frequency.linearRampToValueAtTime(680, now + 0.25);
  osc2.frequency.setValueAtTime(155, now);
  osc2.frequency.linearRampToValueAtTime(640, now + 0.25);

  gain.gain.setValueAtTime(0.42, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.85);

  osc1.connect(gain);
  osc2.connect(gain);
  gain.connect(audioCtx.destination);

  osc1.start(now);
  osc2.start(now);
  osc1.stop(now + 0.9);
  osc2.stop(now + 0.9);
}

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

function updateWindowUI() {
  if (!windowDoorBtn) return;
  windowDoorBtn.classList.toggle(
    'hidden',
    gameState.isAtWindow || gameState.isGameOver || gameState.isWin
  );
  windowDoorBtn.classList.toggle('closed', gameState.windowClosed);
  windowDoorBtn.textContent = gameState.windowClosed ? 'OTEVŘÍT OKNO' : 'ZAVŘÍT OKNO';
}

function clearWindowTimers() {
  clearTimeout(breathingTimeout);
  clearTimeout(dangerDeadlineTimeout);
  clearTimeout(windowCycleTimeout);
}

function stopAllLoops() {
  clearInterval(hourInterval);
  clearInterval(energyInterval);
  clearWindowTimers();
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
  dangerDeadlineTimeout = setTimeout(() => {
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
        playBreathingSound();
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
      'Něco se objevilo u okna a nestihl jsi ho včas zavřít!'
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
    clearTimeout(dangerDeadlineTimeout);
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
}

function triggerGameOver(reason, isJumpscare = true) {
  if (gameState.isGameOver || gameState.isWin) return;
  gameState.isGameOver = true;
  gameState.pendingWindowClose = false;
  stopAllLoops();
  setLampState(false);
  setFlashlightState(false);
  updateWindowUI();

  if (isJumpscare) {
    playJumpscareSound();
    jumpscareVisual.textContent = '💀';
  } else {
    jumpscareVisual.textContent = '🕯️';
  }

  endScreen.classList.remove('win');
  endTitle.textContent = 'PROHRÁL JSI';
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

  jumpscareVisual.textContent = '🌅';
  endScreen.classList.add('win');
  endTitle.textContent = '03:00 – PŘEŽIL JSI';
  endSubtitle.textContent = `Zvládl jsi noc ${gameState.night}.`;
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
  if (gameState.windowState === 'empty' && Math.random() < openRollDangerChance) {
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
    showMessage('Rychle zavři okno tlačítkem vedle okna!', 4000);
    armDangerDeadline(
      ESC_CLOSE_GRACE_MS,
      'Nestihl jsi zavřít okno včas poté, co bylo u okna nebezpečí!'
    );
  }
}

function setFlashlightState(on) {
  if (on && (!gameState.isAtWindow || gameState.energy <= 0 || gameState.isGameOver)) {
    return;
  }

  if (on && gameState.windowState === 'at_window') {
    triggerGameOver('Posvítil jsi přímo do očí tomu, co stálo pod oknem!', true);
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
restartBtn.addEventListener('click', () => location.reload());

// --- HERNÍ SMYČKY ---
const hourInterval = setInterval(() => {
  if (gameState.isGameOver || gameState.isWin) return;

  gameState.hour = (gameState.hour + 1) % 24;
  updateClock();

  if (gameState.hour === gameState.targetHour) {
    triggerWin();
    return;
  }

  scheduleNextWindowCycle();
}, HOUR_DURATION_MS);

const LAMP_DRAIN_PER_SEC = 2.5;
const FLASHLIGHT_DRAIN_PER_SEC = 4.0;
const WINDOW_CLOSED_DRAIN_PER_SEC = 1.5;

let lastTick = performance.now();

const energyInterval = setInterval(() => {
  const now = performance.now();
  const deltaSec = (now - lastTick) / 1000;
  lastTick = now;

  if (gameState.isGameOver || gameState.isWin) return;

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
    triggerGameOver('Došla ti veškerá energie... Ve tmě jsi bezbranný.', false);
  }
}, 200);

// --- INTERAKCE V POKOJI ---
const interactions = {
  closet: () => showMessage('Ve skříni je tma. Něco se uvnitř pohnulo?'),
  book: () => showMessage('Otevřená kniha s návodem na rituál. Stránky jsou popsané tužkou.'),
  marshmallows: () => showMessage('Miska s marshmallows. Ještě před hodinou to měl být jen nevinný večer.'),
  window: () => {
    if (gameState.windowClosed) {
      showMessage('Okno je zavřené – nejde se z něj kouknout.');
      return;
    }
    openWindow();
  },
  radiator: () => showMessage('Topení je ledové, i když by mělo hřát. V trubkách něco tiše zaklepalo.'),
  pentagram: () => showMessage('Červený kruh na podlaze. Měl být jen ze srandy, ale vzduch v pokoji ztěžkl.'),
  lamp: () => {
    if (gameState.energy <= 0) {
      showMessage('Lampička ani necvakla. Energie je na nule.');
      return;
    }
    setLampState(!gameState.lampOn);
    showMessage(
      gameState.lampOn
        ? 'Rozsvítil jsi lampičku. Žere to energii.'
        : 'Zhasnul jsi. Šetříš energii, ale tma houstne.'
    );
  },
  bed: () => showMessage('Postel je prázdná. Teď rozhodně neusneš.')
};

hotspots.forEach((spot) => {
  spot.addEventListener('click', () => {
    if (gameState.isGameOver || gameState.isWin || gameState.isAtWindow) return;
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
updateWindowUI();
updateClock();
nightLabel.textContent = `Noc ${gameState.night}`;
scheduleNextWindowCycle();
showMessage('22:00 – Rituál se nepovedl. Vydrž do 03:00 a hlídej okno i energii.', 4000);