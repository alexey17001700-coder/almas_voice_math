/* ============================================================
   ALMAS VOICE MATH — формантный синтез речи чистой математикой
   Модель «источник — фильтр» (Klatt):
     источник  = импульсы Розенберга (голос) или белый шум
     фильтр    = 3 двухполюсных резонатора (F1, F2, F3)
   Ни одного аудиофайла. Ни одной модели. Только формулы.
   ============================================================ */

const SR = 22050;            // частота дискретизации
let actx = null;
let lastBuf = null;

/* ------------------------------------------------------------
   1. ФОНЕМЫ
   f = [F1, F2, F3] — частоты формант, Гц
   v = 1 голосовая (импульсный источник), 0 шумовая
   d = длительность, сек
   a = амплитуда
   stop  = взрывная (смычка + всплеск)
   noise = доля шума в источнике (для звонких щелевых)
   trill = дрожащий (для «Р»)
   ------------------------------------------------------------ */
const PH = {
  // ---- ГЛАСНЫЕ ----
  'А': { v:1, f:[ 700,1300,2500], d:0.140, a:1.00 },
  'Э': { v:1, f:[ 550,1800,2500], d:0.130, a:0.95 },
  'И': { v:1, f:[ 300,2200,3000], d:0.130, a:0.90 },
  'О': { v:1, f:[ 500, 900,2400], d:0.140, a:1.00 },
  'У': { v:1, f:[ 350, 700,2400], d:0.130, a:0.90 },
  'Ы': { v:1, f:[ 400,1500,2500], d:0.130, a:0.95 },

  // ---- СОНОРНЫЕ ----
  'М': { v:1, f:[ 250,1100,2200], d:0.090, a:0.70 },
  'Н': { v:1, f:[ 250,1700,2600], d:0.090, a:0.70 },
  'Л': { v:1, f:[ 350,1100,2600], d:0.080, a:0.75 },
  'Р': { v:1, f:[ 500,1300,2500], d:0.090, a:0.80, trill:1 },

  // ---- ЩЕЛЕВЫЕ (шум) ----
  'С': { v:0, f:[4000,6500,8000], d:0.100, a:0.32 },
  'Ш': { v:0, f:[2000,3200,4500], d:0.110, a:0.38 },
  'Ф': { v:0, f:[1200,3000,5000], d:0.090, a:0.28 },
  'Х': { v:0, f:[1200,2200,3500], d:0.090, a:0.28 },
  'Щ': { v:0, f:[2200,3400,4800], d:0.120, a:0.36 },
  'Ц': { v:0, f:[4000,6500,8000], d:0.110, a:0.34, stop:1 },

  // ---- ЗВОНКИЕ ЩЕЛЕВЫЕ ----
  'З': { v:1, f:[4000,6500,8000], d:0.090, a:0.30, noise:0.75 },
  'Ж': { v:1, f:[2000,3200,4500], d:0.100, a:0.34, noise:0.75 },
  'В': { v:1, f:[ 400,1200,2500], d:0.070, a:0.50, noise:0.45 },

  // ---- ВЗРЫВНЫЕ ----
  'П': { v:0, f:[ 800,1200,2200], d:0.075, a:0.50, stop:1 },
  'Б': { v:1, f:[ 800,1200,2200], d:0.075, a:0.50, stop:1 },
  'Т': { v:0, f:[1800,2600,3500], d:0.075, a:0.50, stop:1 },
  'Д': { v:1, f:[1800,2600,3500], d:0.075, a:0.50, stop:1 },
  'К': { v:0, f:[1500,2200,3200], d:0.080, a:0.50, stop:1 },
  'Г': { v:1, f:[1500,2200,3200], d:0.080, a:0.50, stop:1 },
  'Ч': { v:0, f:[2000,3200,4500], d:0.110, a:0.34, stop:1 },

  // ---- ПОЛУГЛАСНЫЙ ----
  'Й': { v:1, f:[ 300,2200,3000], d:0.060, a:0.60 }
};

/* Слова, где простая транскрипция врёт — правим вручную */
const DICT = {
  'ПРИВЕТ':  'ПРИВЭТ',
  'НЕТ':     'НЭТ',
  'МОЛОКО':  'МАЛАКО',
  'ХОРОШО':  'ХАРАШО',
  'СПАСИБО': 'СПАСИБА',
  'ЧЕЛОВЕК': 'ЧЭЛАВЭК',
  'ГОЛОВА':  'ГАЛАВА',
  'СОБАКА':  'САБАКА',
  'КОРОВА':  'КАРОВА',
  'ОКНО':    'АКНО',
  'Я ТЕБЯ СЛЫШУ': 'ЙА ТЭБЙА СЛЫШУ',
  'КАК ДЕЛА':     'КАК ДЭЛА'
};

const VOWELS = 'АЭИОУЫ';

/* ------------------------------------------------------------
   2. ГРАФЕМЫ → ФОНЕМЫ (простая транскрипция русского)
   ------------------------------------------------------------ */
function toPhonemes(text) {
  const src = text.toUpperCase().replace(/Ё/g, 'Е').replace(/[^А-Я\s]/g, '');
  const words = src.split(/\s+/).filter(Boolean);
  const out = [];

  for (let wi = 0; wi < words.length; wi++) {
    let w = words[wi];
    if (DICT[w]) w = DICT[w];
    const ch = w.split('');

    for (let i = 0; i < ch.length; i++) {
      const c = ch[i];
      const prev = i > 0 ? ch[i - 1] : '';
      const afterVowel = (i === 0) || VOWELS.includes(prev) || prev === 'Ь' || prev === 'Ъ';

      if (c === 'Е') {
        if (afterVowel) { out.push({ ph:'Й' }); out.push({ ph:'Э' }); }
        else out.push({ ph:'Э' });
      } else if (c === 'Ю') {
        if (afterVowel) { out.push({ ph:'Й' }); out.push({ ph:'У' }); }
        else out.push({ ph:'У' });
      } else if (c === 'Я') {
        if (afterVowel) { out.push({ ph:'Й' }); out.push({ ph:'А' }); }
        else out.push({ ph:'А' });
      } else if (c === 'Ь' || c === 'Ъ') {
        /* знаки не звучат */
      } else if (PH[c]) {
        out.push({ ph:c });
      }
    }
    if (wi < words.length - 1) out.push({ gap:1 });
  }
  return out;
}

/* ------------------------------------------------------------
   3. РЕЗОНАТОР — сердце синтеза
   y[n] = A·x[n] + B·y[n−1] + C·y[n−2]
   B = 2·e^(−π·BW/fs)·cos(2π·F/fs)
   C = −e^(−2π·BW/fs)
   A = 1 − B − C
   ------------------------------------------------------------ */
function reso(x, F, BW, st) {
  const r = Math.exp(-Math.PI * BW / SR);
  const B = 2 * r * Math.cos(2 * Math.PI * F / SR);
  const C = -r * r;
  const A = 1 - B - C;
  const y = A * x + B * st.y1 + C * st.y2;
  st.y2 = st.y1;
  st.y1 = y;
  return y;
}

/* ------------------------------------------------------------
   4. СИНТЕЗ — собираем PCM-массив из фонем
   ------------------------------------------------------------ */
function synthesize(phList, f0, speed) {
  /* --- таймлайн фонем --- */
  const segs = [];
  let total = 0;
  for (const p of phList) {
    if (p.gap) {
      const d = Math.round(0.085 * SR / speed);
      segs.push({ p:{ silent:1 }, start:total, end:total + d });
      total += d;
      continue;
    }
    const def = PH[p.ph] || PH['А'];
    const d = Math.round(def.d * SR / speed);
    segs.push({ p:def, start:total, end:total + d });
    total += d;
  }
  total += Math.round(0.07 * SR);          // хвост, чтобы резонаторы дозвучали

  const out = new Float32Array(total);

  /* --- состояния трёх резонаторов --- */
  const st = [ {y1:0,y2:0}, {y1:0,y2:0}, {y1:0,y2:0} ];
  const curF = [500, 1500, 2500];          // текущие форманты (плавно плывут)
  let phase = 0;                           // фаза голосовых связок
  let trillPhase = 0;

  for (let n = 0; n < total; n++) {
    /* какая фонема звучит сейчас */
    let seg = segs[segs.length - 1];
    for (let i = 0; i < segs.length; i++) {
      if (n >= segs[i].start && n < segs[i].end) { seg = segs[i]; break; }
    }
    const p = seg.p;
    if (p.silent) { out[n] = 0; continue; }

    /* --- плавная интерполяция формант (переходы между звуками) --- */
    for (let i = 0; i < 3; i++) curF[i] += (p.f[i] - curF[i]) * 0.0028;

    /* --- ИСТОЧНИК --- */
    let src = 0;
    if (p.v) {
      /* Голосовые связки: импульс Розенберга — КОРОТКИЙ всплеск, потом ТИШИНА.
         Тишина обязательна: она даёт богатый гармониками спектр, из которого
         форманты лепят гласный. Без тишины источник = чистая волна = свист. */
      phase += f0 / SR;
      if (phase >= 1) phase -= 1;
      const t = phase;
      src = (t < 0.30)
        ? 0.5 * (1 - Math.cos(Math.PI * t / 0.30))
        : 0;
      src -= 0.18;                              // снимаем постоянную составляющую
      src += (Math.random() * 2 - 1) * 0.015;   // лёгкая придыхательность
    } else {
      /* щелевой: белый шум */
      src = Math.random() * 2 - 1;
    }
    /* звонкие щелевые — смесь голоса и шума */
    if (p.noise) src = src * (1 - p.noise) + (Math.random() * 2 - 1) * p.noise;

    /* --- взрывные: смычка (тишина) → всплеск --- */
    if (p.stop) {
      const t = (n - seg.start) / (seg.end - seg.start);
      src *= (t < 0.45) ? 0.04 : 1.7;
    }

    /* --- дрожащий «Р» --- */
    if (p.trill) {
      trillPhase += 26 / SR;
      src *= 0.35 + 0.65 * Math.abs(Math.sin(trillPhase * Math.PI));
    }

    /* --- ФИЛЬТР: три резонатора последовательно --- */
    let y = src;
    y = reso(y, curF[0], 55,  st[0]);      // F1 — узкая полоса = острый пик
    y = reso(y, curF[1], 80,  st[1]);      // F2
    y = reso(y, curF[2], 110, st[2]);      // F3

    /* --- огибающая: мягкий вход/выход, чтобы не щёлкало --- */
    const t = (n - seg.start) / (seg.end - seg.start);
    const env = Math.min(1, t * 16) * (0.30 + 0.70 * Math.min(1, (1 - t) * 9));

    /* согласные громче: иначе щелевые и взрывные «жуются» и речь нечёткая */
    const gain = (p.v && !p.noise && !p.stop) ? 1.0 : 1.45;
    out[n] = y * (p.a || 0.8) * gain * env;
  }

  /* --- общий фейд в начале и конце --- */
  const fade = Math.round(0.012 * SR);
  for (let i = 0; i < fade && i < total; i++) {
    out[i] *= i / fade;
    out[total - 1 - i] *= i / fade;
  }

  /* --- нормализация --- */
  let mx = 0;
  for (let i = 0; i < total; i++) { const a = Math.abs(out[i]); if (a > mx) mx = a; }
  if (mx > 0) for (let i = 0; i < total; i++) out[i] = out[i] / mx * 0.88;

  return out;
}

/* ------------------------------------------------------------
   5. ВОСПРОИЗВЕДЕНИЕ
   ------------------------------------------------------------ */
function play(samples) {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === 'suspended') actx.resume();

  const buf = actx.createBuffer(1, samples.length, SR);
  buf.copyToChannel(samples, 0);

  const src = actx.createBufferSource();
  src.buffer = buf;
  src.connect(actx.destination);
  src.start();
}

/* ------------------------------------------------------------
   6. ВИЗУАЛ: осциллограмма
   ------------------------------------------------------------ */
function drawWave(samples) {
  const cv = document.getElementById('wave');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);

  /* сетка */
  ctx.strokeStyle = '#1a1714';
  ctx.lineWidth = 1;
  for (let i = 1; i < 8; i++) {
    const x = W * i / 8;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
  }
  ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();

  /* сигнал */
  ctx.strokeStyle = '#4dff88';
  ctx.lineWidth = 1.4;
  ctx.shadowColor = 'rgba(77,255,136,.6)';
  ctx.shadowBlur = 6;
  ctx.beginPath();
  const step = Math.max(1, Math.floor(samples.length / W));
  for (let x = 0; x < W; x++) {
    const i = x * step;
    const y = H / 2 - samples[i] * (H / 2 - 6);
    if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.shadowBlur = 0;
}

/* ------------------------------------------------------------
   7. ВИЗУАЛ: спектрограмма (видно форманты как полосы)
   ------------------------------------------------------------ */
function drawSpec(samples) {
  const cv = document.getElementById('spec');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#050504';
  ctx.fillRect(0, 0, W, H);

  const COLS = 170;                       // столбцов по времени
  const BINS = 46;                        // частотных полос
  const FMAX = 4000;                      // до 4 кГц — там все форманты
  const WIN  = 256;                       // окно анализа

  const colStep = Math.max(1, Math.floor(samples.length / COLS));

  for (let c = 0; c < COLS; c++) {
    const start = c * colStep;
    if (start + WIN >= samples.length) break;

    for (let b = 0; b < BINS; b++) {
      const freq = (b + 0.5) * FMAX / BINS;

      /* дискретное преобразование Фурье на одной частоте */
      let re = 0, im = 0;
      for (let i = 0; i < WIN; i++) {
        const a = 2 * Math.PI * freq * i / SR;
        const s = samples[start + i];
        re += s * Math.cos(a);
        im -= s * Math.sin(a);
      }
      const mag = Math.sqrt(re * re + im * im) / WIN;

      /* логарифмическая яркость */
      const v = Math.min(1, Math.pow(mag * 26, 0.62));
      if (v < 0.03) continue;

      const x = c * (W / COLS);
      const y = H - (b + 1) * (H / BINS);
      const w = W / COLS + 1;
      const h = H / BINS + 1;

      /* палитра: тёмно-красный → оранжевый → жёлто-белый */
      const r = Math.round(255 * Math.min(1, v * 1.5));
      const g = Math.round(190 * Math.pow(v, 1.7));
      const bl = Math.round(60 * Math.pow(v, 3.2));
      ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + bl + ')';
      ctx.fillRect(x, y, w, h);
    }
  }

  /* подписи частот */
  ctx.fillStyle = 'rgba(255,167,38,.55)';
  ctx.font = '10px monospace';
  for (let f = 1000; f <= FMAX; f += 1000) {
    const y = H - (f / FMAX) * H;
    ctx.fillText((f / 1000) + 'к', 3, y - 2);
  }
}

/* ------------------------------------------------------------
   8. ИНТЕРФЕЙС
   ------------------------------------------------------------ */
const elText = document.getElementById('text');
const elPh   = document.getElementById('ph');
const elF0   = document.getElementById('f0');
const elF0v  = document.getElementById('f0v');
const elSp   = document.getElementById('sp');
const elSpv  = document.getElementById('spv');
const elPlay = document.getElementById('play');

function showPhonemes(list) {
  elPh.innerHTML = '';
  for (const p of list) {
    const i = document.createElement('i');
    if (p.gap) { i.textContent = '␣'; i.className = 'g'; }
    else {
      i.textContent = p.ph;
      const def = PH[p.ph];
      i.className = (def && def.v) ? 'v' : '';
    }
    elPh.appendChild(i);
  }
}

function run() {
  const text = elText.value;
  const f0 = parseInt(elF0.value, 10);
  const speed = parseInt(elSp.value, 10) / 100;

  const phList = toPhonemes(text);
  showPhonemes(phList);

  if (!phList.length) {
    drawWave(new Float32Array(10));
    drawSpec(new Float32Array(600));
    return;
  }

  const samples = synthesize(phList, f0, speed);
  lastBuf = samples;
  drawWave(samples);
  drawSpec(samples);
  play(samples);
}

/* --- события --- */
elPlay.addEventListener('click', run);

elF0.addEventListener('input', () => { elF0v.textContent = elF0.value; });
elSp.addEventListener('input', () => {
  elSpv.textContent = (parseInt(elSp.value, 10) / 100).toFixed(2);
});

document.querySelectorAll('.preset').forEach(b => {
  b.addEventListener('click', () => {
    elText.value = b.dataset.w;
    run();
  });
});

elText.addEventListener('keydown', e => {
  if (e.key === 'Enter') { elText.blur(); run(); }
});

/* --- первый прогон: рисуем графики без звука --- */
(function init() {
  const phList = toPhonemes(elText.value);
  showPhonemes(phList);
  const samples = synthesize(phList, 120, 1);
  drawWave(samples);
  drawSpec(samples);
})();
