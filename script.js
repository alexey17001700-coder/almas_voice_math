/* ============================================================
   ALMAS VOICE MATH v2.0 — ФОРМАНТНЫЙ СИНТЕЗ НА ГРАФЕ WEB AUDIO
   Ни одного аудиофайла. Ни одной модели. Только формулы.

   ГРАФ (OfflineAudioContext):
     источник  → PeriodicWave (40 гармоник, джиттер ±1.5%)
     шум       → AudioBufferSourceNode (белый) → highpass
     фильтр    → 3 × BiquadFilterNode (bandpass) = F1 · F2 · F3
     переходы  → setTargetAtTime (коартикуляция, ~22 мс)
     интонация → падающая кривая F0, вопрос — подъём в конце
     дыхание   → шум через lowpass перед фразой
     взрывные  → смычка + всплеск 10–20 мс
     финал     → DynamicsCompressorNode → ConvolverNode (своя комната)
   ============================================================ */

const SR = 22050;            // частота дискретизации
let actx = null;             // контекст воспроизведения
let lastBuf = null;          // последний отрендеренный сигнал

/* ------------------------------------------------------------
   1. ФОНЕМЫ
   t  = тип (vowel / nasal / liquid / glide / fric / vfric / plos / vplos)
   f  = [F1, F2, F3] — частоты формант, Гц
   bw = [BW1, BW2, BW3] — полосы резонаторов, Гц
   d  = длительность, сек
   a  = амплитуда
   hp = частота среза highpass для шумовой составляющей
   mix= доля шума у звонких щелевых
   ------------------------------------------------------------ */
const PH = {
  // ---- ГЛАСНЫЕ (F1..F5) ----
  'А': { t:'vowel',  f:[ 700,1300,2500,3500,4500], bw:[ 70, 90,120,150,180], d:0.150, a:1.00 },
  'Э': { t:'vowel',  f:[ 550,1800,2500,3400,4400], bw:[ 70, 90,120,150,180], d:0.140, a:0.95 },
  'И': { t:'vowel',  f:[ 300,2200,3000,3600,4600], bw:[ 60, 90,130,160,190], d:0.140, a:0.90 },
  'О': { t:'vowel',  f:[ 500, 900,2400,3300,4300], bw:[ 70, 90,120,150,180], d:0.150, a:1.00 },
  'У': { t:'vowel',  f:[ 350, 700,2400,3300,4300], bw:[ 60, 80,120,150,180], d:0.140, a:0.90 },
  'Ы': { t:'vowel',  f:[ 400,1500,2500,3400,4400], bw:[ 70, 90,120,150,180], d:0.140, a:0.95 },

  // ---- СОНОРНЫЕ ----
  'М': { t:'nasal',  f:[ 250,1100,2200,3300,4300], bw:[ 80,100,140,170,200], d:0.095, a:0.70 },
  'Н': { t:'nasal',  f:[ 250,1700,2600,3400,4400], bw:[ 80,110,150,180,210], d:0.095, a:0.70 },
  'Л': { t:'liquid', f:[ 350,1100,2600,3400,4400], bw:[ 80,100,140,170,200], d:0.085, a:0.78 },
  'Р': { t:'liquid', f:[ 500,1300,2500,3400,4400], bw:[ 80,100,140,170,200], d:0.095, a:0.82 },

  // ---- ЩЕЛЕВЫЕ (шум) ----
  'С': { t:'fric',   f:[4000,6500,8000,9000,10000], bw:[600,900,1200,1400,1600], d:0.110, a:0.30, hp:3500, shape:'s' },
  'Ш': { t:'fric',   f:[2000,3200,4500,6000,7500],  bw:[500,700,1000,1200,1400], d:0.120, a:0.36, hp:1800, shape:'sh' },
  'Ф': { t:'fric',   f:[1200,3000,5000,6500,8000],  bw:[500,800,1100,1300,1500], d:0.100, a:0.26, hp:1000, shape:'f' },
  'Х': { t:'fric',   f:[1200,2200,3500,5000,6500],  bw:[500,700,1000,1200,1400], d:0.100, a:0.26, hp: 900, shape:'x' },
  'Щ': { t:'fric',   f:[2200,3400,4800,6200,7600],  bw:[500,700,1000,1200,1400], d:0.130, a:0.34, hp:2000, shape:'sh' },
  'Ц': { t:'plos',   f:[4000,6500,8000,9000,10000], bw:[600,900,1200,1400,1600], d:0.110, a:0.32, hp:3500, shape:'s' },

  // ---- ЗВОНКИЕ ЩЕЛЕВЫЕ ----
  'З': { t:'vfric',  f:[4000,6500,8000,9000,10000], bw:[600,900,1200,1400,1600], d:0.100, a:0.30, hp:3500, mix:0.75, shape:'s' },
  'Ж': { t:'vfric',  f:[2000,3200,4500,6000,7500],  bw:[500,700,1000,1200,1400], d:0.110, a:0.34, hp:1800, mix:0.75, shape:'sh' },
  'В': { t:'vfric',  f:[ 400,1200,2500,3400,4400],  bw:[ 80,100,140,170,200], d:0.080, a:0.50, hp: 300, mix:0.45 },

  // ---- ВЗРЫВНЫЕ ----
  'П': { t:'plos',   f:[ 800,1200,2200,3300,4300], bw:[200,300,400,500,600], d:0.085, a:0.55, hp: 600, asp:1 },
  'Б': { t:'vplos',  f:[ 800,1200,2200,3300,4300], bw:[200,300,400,500,600], d:0.085, a:0.55, hp: 600 },
  'Т': { t:'plos',   f:[1800,2600,3500,4500,5500], bw:[300,400,500,600,700], d:0.085, a:0.55, hp:1200, asp:1 },
  'Д': { t:'vplos',  f:[1800,2600,3500,4500,5500], bw:[300,400,500,600,700], d:0.085, a:0.55, hp:1200 },
  'К': { t:'plos',   f:[1500,2200,3200,4200,5200], bw:[300,400,500,600,700], d:0.090, a:0.55, hp:1000, asp:1 },
  'Г': { t:'vplos',  f:[1500,2200,3200,4200,5200], bw:[300,400,500,600,700], d:0.090, a:0.55, hp:1000 },
  'Ч': { t:'plos',   f:[2000,3200,4500,6000,7500], bw:[500,700,1000,1200,1400], d:0.120, a:0.34, hp:1800, shape:'sh' },

  // ---- ПОЛУГЛАСНЫЙ ----
  'Й': { t:'glide',  f:[ 300,2200,3000,3600,4600], bw:[ 60, 90,130,160,190], d:0.065, a:0.60 }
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
   3. ГЕНЕРАТОРЫ БУФЕРОВ (тоже математика, без файлов)
   ------------------------------------------------------------ */

/* белый шум — для щелевых и для импульсного отклика комнаты */
function makeNoiseBuf(ctx, dur) {
  const len = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

/* импульсный отклик комнаты: белый шум × затухание + однополюсный lowpass */
function makeIR(ctx, dur, damp) {
  const len = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let y = 0;
  for (let i = 0; i < len; i++) {
    const t = i / len;
    const decay = Math.pow(1 - t, 2.4);      // хвост затухает
    const n = Math.random() * 2 - 1;
    y += (n - y) * damp;                     // сглаживание — «комната», а не «песок»
    d[i] = y * decay;
  }
  return buf;
}

/* голосовые связки: PeriodicWave из гармоник с спадом ~1/n^1.45 */
function makeGlottalWave(ctx, nHarm) {
  const N = 2048;
  const Tp = 0.40, Tn = 0.16;              // доли периода: открытие / закрытие
  const pulse = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const t = i / N;
    let g;
    if (t < Tp) g = 0.5 * (1 - Math.cos(Math.PI * t / Tp));      // плавное открытие
    else if (t < Tp + Tn) g = Math.cos(Math.PI * ((t - Tp) / Tn) * 0.5);  // быстрое закрытие
    else g = 0;
    pulse[i] = g;
  }
  let mean = 0;
  for (let i = 0; i < N; i++) mean += pulse[i];
  mean /= N;
  for (let i = 0; i < N; i++) pulse[i] -= mean;   // снимаем постоянную составляющую

  const real = new Float32Array(nHarm + 1);
  const imag = new Float32Array(nHarm + 1);
  for (let n = 1; n <= nHarm; n++) {
    let re = 0, im = 0;
    for (let i = 0; i < N; i++) {
      const a = 2 * Math.PI * n * i / N;
      re += pulse[i] * Math.cos(a);
      im += pulse[i] * Math.sin(a);
    }
    real[n] = re / N;
    imag[n] = -im / N;
  }
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
}

/* ------------------------------------------------------------
   4. ТАЙМЛАЙН: фонемы → отрезки времени + интонация
   ------------------------------------------------------------ */
function buildTimeline(phList, speed, question) {
  const segs = [];
  let t = 0;

  /* вдох перед фразой */
  segs.push({ kind:'breath', start:0, dur:0.15 });
  t = 0.15;

  /* разбиваем на слова (по маркерам gap) — нужно для ударений */
  const words = [];
  let cur = [];
  for (const p of phList) {
    if (p.gap) { if (cur.length) words.push(cur); cur = []; }
    else cur.push(p);
  }
  if (cur.length) words.push(cur);

  for (let wi = 0; wi < words.length; wi++) {
    const w = words[wi];
    /* ударный — последний гласный слова (простая эвристика) */
    let stressIdx = -1;
    for (let i = w.length - 1; i >= 0; i--) {
      const d = PH[w[i].ph];
      if (d && d.t === 'vowel') { stressIdx = i; break; }
    }
    for (let i = 0; i < w.length; i++) {
      const def = PH[w[i].ph] || PH['А'];
      const isVowel = def.t === 'vowel';
      const stressed = (i === stressIdx);
      let dur = def.d / speed;
      let amp = def.a;
      if (isVowel && !stressed) { dur *= 0.72; amp *= 0.68; }   // редукция безударных
      if (stressed) { dur *= 1.12; amp *= 1.06; }
      segs.push({ kind:'ph', def, ph:w[i].ph, start:t, dur, amp, stressed });
      t += dur;
    }
    if (wi < words.length - 1) {
      const gd = 0.13 / speed;                 // микро-пауза между словами
      segs.push({ kind:'gap', start:t, dur:gd });
      t += gd;
    }
  }
  t += 0.30;                                 // хвост под реверберацию

  /* ИНТОНАЦИЯ: падающая кривая; вопрос — подъём; дрожь в конце; ударный выше */
  const phSegs = segs.filter(s => s.kind === 'ph');
  const N = phSegs.length;
  phSegs.forEach((s, k) => {
    const u = N > 1 ? k / (N - 1) : 0;
    let m = 1.06 - 0.14 * u;                 // начало выше, конец ниже
    if (question && u > 0.6) m += ((u - 0.6) / 0.4) * 0.30;
    if (u > 0.82) m *= (1 - (u - 0.82) * 0.9);   // затухание тона в конце фразы
    if (s.stressed) m *= 1.03;                    // ударный слог чуть выше
    s.pitch = m;
  });

  return { segs, total: Math.ceil(t * SR) };
}

/* ------------------------------------------------------------
   5. СБОРКА ГРАФА И РЕНДЕР
   ------------------------------------------------------------ */
async function renderVoice(phList, f0, speed, reverb, question, soft) {
  const { segs, total } = buildTimeline(phList, speed, question);
  const octx = new OfflineAudioContext(1, total, SR);

  /* --- мастер-цепочка --- */
  const master = octx.createGain();
  master.gain.value = 0.85;

  const comp = octx.createDynamicsCompressor();
  comp.threshold.value = -20; comp.knee.value = 22; comp.ratio.value = 4;
  comp.attack.value = 0.004; comp.release.value = 0.16;

  const dry = octx.createGain(); dry.gain.value = 1 - reverb * 0.45;
  const wet = octx.createGain(); wet.gain.value = reverb * 0.9;

  const conv = octx.createConvolver();
  conv.buffer = makeIR(octx, 0.38, 0.5);

  master.connect(comp);
  comp.connect(dry); dry.connect(octx.destination);
  comp.connect(conv); conv.connect(wet); wet.connect(octx.destination);

  /* --- цепочка формант: F1 → F2 → F3 → F4 → F5 --- */
  const F = [0, 1, 2, 3, 4].map(() => {
    const b = octx.createBiquadFilter();
    b.type = 'bandpass'; b.frequency.value = 500; b.Q.value = 8;
    return b;
  });
  for (let i = 0; i < 4; i++) F[i].connect(F[i + 1]);
  F[4].connect(master);

  const noiseBuf = makeNoiseBuf(octx, 2.5);
  const wave = makeGlottalWave(octx, 48);
  const softK = 1 + (soft || 0) * 1.6;       // «мягкость» расширяет полосы формант

  for (const s of segs) {
    if (s.kind === 'gap') continue;

    /* --- вдох --- */
    if (s.kind === 'breath') {
      const n = octx.createBufferSource(); n.buffer = noiseBuf; n.loop = true;
      const lp = octx.createBiquadFilter(); lp.type = 'lowpass';
      lp.frequency.value = 600; lp.Q.value = 0.7;
      const g = octx.createGain(); g.gain.value = 0;
      n.connect(lp); lp.connect(g); g.connect(master);
      g.gain.setValueAtTime(0.0001, s.start);
      g.gain.linearRampToValueAtTime(0.05, s.start + 0.05);
      g.gain.linearRampToValueAtTime(0.0001, s.start + s.dur);
      n.start(s.start); n.stop(s.start + s.dur + 0.02);
      continue;
    }

    const def = s.def;
    const T = def.t;

    /* --- коартикуляция: разная скорость перехода по типу фонемы --- */
    const tc = (T === 'plos' || T === 'vplos') ? 0.007
             : (T === 'fric' || T === 'vfric') ? 0.028
             : 0.065;                          // гласные/сонорные — плавно
    for (let i = 0; i < 5; i++) {
      F[i].frequency.setTargetAtTime(def.f[i], s.start, tc);
      F[i].Q.setTargetAtTime(Math.max(1.0, def.f[i] / (def.bw[i] * softK)), s.start, tc * 1.3);
    }

    const mix = octx.createGain(); mix.gain.value = 1;
    const env = octx.createGain(); env.gain.value = 0;
    mix.connect(env); env.connect(F[0]);

    const voiced = (T === 'vowel' || T === 'nasal' || T === 'liquid' ||
                    T === 'glide' || T === 'vplos' || T === 'vfric');
    const noisy  = (T === 'fric' || T === 'plos' || T === 'vfric');

    /* --- голосовой источник: PeriodicWave + джиттер --- */
    if (voiced) {
      const osc = octx.createOscillator();
      osc.setPeriodicWave(wave);
      const base = f0 * s.pitch;
      osc.frequency.setValueAtTime(base, s.start);
      for (let tt = s.start + 0.018; tt < s.start + s.dur; tt += 0.018) {
        osc.frequency.setValueAtTime(base * (1 + (Math.random() * 2 - 1) * 0.015), tt);
      }
      const vg = octx.createGain();
      vg.gain.value = (T === 'vfric') ? (1 - (def.mix || 0.7)) : 1;
      osc.connect(vg); vg.connect(mix);
      osc.start(s.start); osc.stop(s.start + s.dur + 0.03);

      /* придыхание: белый шум −20 дБ, смешан с тоном (живой голос не бывает чистым) */
      const asp = octx.createBufferSource(); asp.buffer = noiseBuf; asp.loop = true;
      const ag = octx.createGain(); ag.gain.value = 0.10;
      asp.connect(ag); ag.connect(mix);
      asp.start(s.start); asp.stop(s.start + s.dur + 0.03);
    }

    /* --- шумовой источник: белый шум → фильтры с нужной АЧХ --- */
    if (noisy) {
      const n = octx.createBufferSource(); n.buffer = noiseBuf; n.loop = true;
      const hp = octx.createBiquadFilter(); hp.type = 'highpass';
      hp.frequency.value = def.hp || 1500; hp.Q.value = 0.7;
      n.connect(hp);
      let tail = hp;
      /* АЧХ фрикативов: С — высокие, Ш — средние, Х — широкий спектр */
      if (def.shape === 'sh') {
        const pk = octx.createBiquadFilter(); pk.type = 'peaking';
        pk.frequency.value = 2800; pk.Q.value = 1.1; pk.gain.value = 9;
        hp.connect(pk); tail = pk;
      } else if (def.shape === 's') {
        const pk = octx.createBiquadFilter(); pk.type = 'peaking';
        pk.frequency.value = 6500; pk.Q.value = 1.2; pk.gain.value = 10;
        hp.connect(pk); tail = pk;
      } else if (def.shape === 'x') {
        const lp = octx.createBiquadFilter(); lp.type = 'lowpass';
        lp.frequency.value = 5000; lp.Q.value = 0.6;
        hp.connect(lp); tail = lp;
      }
      const ng = octx.createGain();
      ng.gain.value = (T === 'vfric') ? (def.mix || 0.7) : 1;
      tail.connect(ng); ng.connect(mix);
      n.start(s.start); n.stop(s.start + s.dur + 0.03);
    }

    /* --- огибающая: взрывные — смычка + всплеск, остальные — мягко --- */
    const pre = (T === 'fric' || T === 'plos' || T === 'vfric') ? 1.5 : 1.0;
    const peak = (s.amp || def.a) * pre;

    if (T === 'plos' || T === 'vplos') {
      const bAt = s.start + s.dur * 0.5;
      env.gain.setValueAtTime(0.001, s.start);
      env.gain.setValueAtTime(0.001, Math.max(s.start, bAt - 0.006));
      env.gain.linearRampToValueAtTime(peak * 1.5, bAt + 0.005);
      env.gain.exponentialRampToValueAtTime(0.001, s.start + s.dur);
      /* аспирация после взрыва у глухих (П, Т, К, Ц, Ч) */
      if (def.asp) {
        const n2 = octx.createBufferSource(); n2.buffer = noiseBuf; n2.loop = true;
        const hp2 = octx.createBiquadFilter(); hp2.type = 'highpass';
        hp2.frequency.value = def.hp || 1000; hp2.Q.value = 0.7;
        const g2 = octx.createGain(); g2.gain.value = 0;
        n2.connect(hp2); hp2.connect(g2); g2.connect(mix);
        g2.gain.setValueAtTime(0.0001, bAt + 0.005);
        g2.gain.linearRampToValueAtTime(0.22, bAt + 0.012);
        g2.gain.exponentialRampToValueAtTime(0.001, bAt + 0.055);
        n2.start(bAt + 0.005); n2.stop(bAt + 0.07);
      }
    } else {
      env.gain.setValueAtTime(0.001, s.start);
      env.gain.linearRampToValueAtTime(peak, s.start + 0.016);
      env.gain.setValueAtTime(peak, s.start + s.dur * 0.7);
      env.gain.setTargetAtTime(0.001, s.start + s.dur * 0.7, 0.035);
    }
  }

  const rendered = await octx.startRendering();
  const out = rendered.getChannelData(0);

  /* нормализация */
  let mx = 0;
  for (let i = 0; i < out.length; i++) { const a = Math.abs(out[i]); if (a > mx) mx = a; }
  if (mx > 0) for (let i = 0; i < out.length; i++) out[i] = out[i] / mx * 0.90;

  return out;
}

/* ------------------------------------------------------------
   6. РЕЗЕРВНЫЙ СИНТЕЗ (если OfflineAudioContext недоступен)
   y[n] = A·x[n] + B·y[n−1] + C·y[n−2]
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

function synthesizeFallback(phList, f0, speed) {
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
  total += Math.round(0.07 * SR);

  const out = new Float32Array(total);
  const st = [ {y1:0,y2:0}, {y1:0,y2:0}, {y1:0,y2:0} ];
  const curF = [500, 1500, 2500];
  let phase = 0;

  for (let n = 0; n < total; n++) {
    let seg = segs[segs.length - 1];
    for (let i = 0; i < segs.length; i++) {
      if (n >= segs[i].start && n < segs[i].end) { seg = segs[i]; break; }
    }
    const p = seg.p;
    if (p.silent) { out[n] = 0; continue; }

    for (let i = 0; i < 3; i++) curF[i] += (p.f[i] - curF[i]) * 0.0028;

    let src = 0;
    if (p.v) {
      phase += f0 / SR;
      if (phase >= 1) phase -= 1;
      const t = phase;
      src = (t < 0.30) ? 0.5 * (1 - Math.cos(Math.PI * t / 0.30)) : 0;
      src -= 0.18;
      src += (Math.random() * 2 - 1) * 0.015;
    } else {
      src = Math.random() * 2 - 1;
    }
    if (p.noise) src = src * (1 - p.noise) + (Math.random() * 2 - 1) * p.noise;
    if (p.stop) {
      const t = (n - seg.start) / (seg.end - seg.start);
      src *= (t < 0.45) ? 0.04 : 1.7;
    }

    let y = src;
    y = reso(y, curF[0], 55,  st[0]);
    y = reso(y, curF[1], 80,  st[1]);
    y = reso(y, curF[2], 110, st[2]);

    const t = (n - seg.start) / (seg.end - seg.start);
    const env = Math.min(1, t * 16) * (0.30 + 0.70 * Math.min(1, (1 - t) * 9));
    const gain = (p.v && !p.noise && !p.stop) ? 1.0 : 1.45;
    out[n] = y * (p.a || 0.8) * gain * env;
  }

  const fade = Math.round(0.012 * SR);
  for (let i = 0; i < fade && i < total; i++) {
    out[i] *= i / fade;
    out[total - 1 - i] *= i / fade;
  }
  let mx = 0;
  for (let i = 0; i < total; i++) { const a = Math.abs(out[i]); if (a > mx) mx = a; }
  if (mx > 0) for (let i = 0; i < total; i++) out[i] = out[i] / mx * 0.88;
  return out;
}

/* ------------------------------------------------------------
   7. ВОСПРОИЗВЕДЕНИЕ
   ------------------------------------------------------------ */
function playBuffer(samples) {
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
   8. ВИЗУАЛ: осциллограмма
   ------------------------------------------------------------ */
function drawWave(samples) {
  const cv = document.getElementById('wave');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);

  ctx.strokeStyle = '#1a1714';
  ctx.lineWidth = 1;
  for (let i = 1; i < 8; i++) {
    const x = W * i / 8;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
  }
  ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();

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
   9. ВИЗУАЛ: спектрограмма (видно форманты как полосы)
   ------------------------------------------------------------ */
function drawSpec(samples) {
  const cv = document.getElementById('spec');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#050504';
  ctx.fillRect(0, 0, W, H);

  const COLS = 170;
  const BINS = 46;
  const FMAX = 4000;
  const WIN  = 256;

  const colStep = Math.max(1, Math.floor(samples.length / COLS));

  for (let c = 0; c < COLS; c++) {
    const start = c * colStep;
    if (start + WIN >= samples.length) break;

    for (let b = 0; b < BINS; b++) {
      const freq = (b + 0.5) * FMAX / BINS;

      let re = 0, im = 0;
      for (let i = 0; i < WIN; i++) {
        const a = 2 * Math.PI * freq * i / SR;
        const s = samples[start + i];
        re += s * Math.cos(a);
        im -= s * Math.sin(a);
      }
      const mag = Math.sqrt(re * re + im * im) / WIN;

      const v = Math.min(1, Math.pow(mag * 26, 0.62));
      if (v < 0.03) continue;

      const x = c * (W / COLS);
      const y = H - (b + 1) * (H / BINS);
      const w = W / COLS + 1;
      const h = H / BINS + 1;

      const r = Math.round(255 * Math.min(1, v * 1.5));
      const g = Math.round(190 * Math.pow(v, 1.7));
      const bl = Math.round(60 * Math.pow(v, 3.2));
      ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + bl + ')';
      ctx.fillRect(x, y, w, h);
    }
  }

  ctx.fillStyle = 'rgba(255,167,38,.55)';
  ctx.font = '10px monospace';
  for (let f = 1000; f <= FMAX; f += 1000) {
    const y = H - (f / FMAX) * H;
    ctx.fillText((f / 1000) + 'к', 3, y - 2);
  }
}

/* ------------------------------------------------------------
   10. ИНТЕРФЕЙС
   ------------------------------------------------------------ */
const elText = document.getElementById('text');
const elPh   = document.getElementById('ph');
const elF0   = document.getElementById('f0');
const elF0v  = document.getElementById('f0v');
const elSp   = document.getElementById('sp');
const elSpv  = document.getElementById('spv');
const elRv   = document.getElementById('rv');
const elRvv  = document.getElementById('rvv');
const elPlay = document.getElementById('play');
const elSf   = document.getElementById('sf');
const elSfv  = document.getElementById('sfv');

function showPhonemes(list) {
  elPh.innerHTML = '';
  for (const p of list) {
    const i = document.createElement('i');
    if (p.gap) { i.textContent = '␣'; i.className = 'g'; }
    else {
      i.textContent = p.ph;
      const def = PH[p.ph];
      i.className = (def && (def.t === 'vowel' || def.t === 'nasal' ||
                             def.t === 'liquid' || def.t === 'glide')) ? 'v' : '';
    }
    elPh.appendChild(i);
  }
}

/* собрать сигнал: граф Web Audio, при сбое — резервный синтез */
async function buildSamples(phList, f0, speed, reverb, question, soft) {
  try {
    return await renderVoice(phList, f0, speed, reverb, question, soft);
  } catch (e) {
    console.warn('[VOICE] граф недоступен, резервный синтез:', e);
    return synthesizeFallback(phList, f0, speed);
  }
}

async function run(withSound) {
  const text = elText.value;
  const f0 = parseInt(elF0.value, 10);
  const speed = parseInt(elSp.value, 10) / 100;
  const reverb = parseInt(elRv.value, 10) / 100;
  const soft = elSf ? parseInt(elSf.value, 10) / 100 : 0.35;
  const question = /\?/.test(text);

  const phList = toPhonemes(text);
  showPhonemes(phList);

  if (!phList.length) {
    drawWave(new Float32Array(10));
    drawSpec(new Float32Array(600));
    return;
  }

  const samples = await buildSamples(phList, f0, speed, reverb, question, soft);
  lastBuf = samples;
  drawWave(samples);
  drawSpec(samples);
  if (withSound) playBuffer(samples);
}

/* --- события --- */
elPlay.addEventListener('click', () => run(true));

elF0.addEventListener('input', () => { elF0v.textContent = elF0.value; });
elSp.addEventListener('input', () => {
  elSpv.textContent = (parseInt(elSp.value, 10) / 100).toFixed(2);
});
elRv.addEventListener('input', () => {
  elRvv.textContent = (parseInt(elRv.value, 10) / 100).toFixed(2);
});
if (elSf) elSf.addEventListener('input', () => {
  elSfv.textContent = (parseInt(elSf.value, 10) / 100).toFixed(2);
});

document.querySelectorAll('.preset').forEach(b => {
  b.addEventListener('click', () => {
    elText.value = b.dataset.w;
    run(true);
  });
});

elText.addEventListener('keydown', e => {
  if (e.key === 'Enter') { elText.blur(); run(true); }
});

/* --- первый прогон: рисуем графики без звука --- */
(function init() {
  run(false);
})();
