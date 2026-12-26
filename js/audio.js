/* Motor de audio Web Audio API, efectos avanzados bajo demanda y exportación WAV */
(function () {
  window.NC = window.NC || {};

  let activeSourceNode = null;
  let activeGainNode = null;
  let activeEffectsChain = null;
  let playbackTimerId = null;
  let isStartingPlayback = false;

  const reverbImpulseCache = new Map();
  let overdriveCurveCache = {};
  let bassDriveCurveCache = null;
  const MAX_AUDIO_FILE_BYTES = 200 * 1024 * 1024;
  const MAX_WAV_BYTES = 500 * 1024 * 1024;
  const WARN_DURATION_SECONDS = 600;
  const MAX_DURATION_SECONDS = 2700;
  const REVERB_IMPULSE_SECONDS = 2.4;
  const DELAY_TAIL_SECONDS = 1.5;
  const PARAM_SMOOTH_TC = 0.025;

  /* Crea o reanuda el AudioContext nativo de forma segura */
  async function ensureAudioContext() {
    const state = window.NC.state;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error('Tu navegador es muy viejito para sonar aquí x_x Prueba abriéndolo en Chrome, Edge o Firefox actualizados.');
    }
    if (!state.audioCtx) {
      state.audioCtx = new AudioCtx();
    }
    if (state.audioCtx.state === 'suspended') {
      await state.audioCtx.resume();
    }
    return state.audioCtx;
  }

  /* Lee un archivo como ArrayBuffer usando FileReader con manejo de errores */
  function readFileAsArrayBuffer(file) {
    return new Promise(function (resolve, reject) {
      let reader;
      try {
        reader = new FileReader();
      } catch (err) {
        reject(new Error('Uy bro, el navegador no pudo abrir el archivo x_x Intenta elegir la canción otra vez.'));
        return;
      }
      reader.onload = function () {
        if (reader.result instanceof ArrayBuffer) {
          resolve(reader.result);
        } else {
          reject(new Error('Uy, no pudimos leer bien esa canción x_x Prueba subiendo otro archivo.'));
        }
      };
      reader.onerror = function () {
        reject(new Error('No pudimos abrir esa canción desde tu carpeta x_x Prueba moviéndola al Escritorio o elige otra pista.'));
      };
      reader.onabort = function () {
        reject(new Error('Se cortó la carga de la canción antes de terminar :O Intenta subirla otra vez.'));
      };
      try {
        reader.readAsArrayBuffer(file);
      } catch (err) {
        reject(new Error('Algo falló al abrir esa canción x_x Prueba con otro archivo MP3, WAV u OGG.'));
      }
    });
  }

  /* Valida formato/tamaño y decodifica un archivo MP3, WAV u OGG a AudioBuffer */
  async function validateAndDecodeAudioFile(file) {
    if (!file) {
      throw new Error('Todavía no elegiste ninguna canción, bro :P');
    }
    if (file.size <= 0) {
      throw new Error('Esa canción parece estar vacía y no trae sonido x_x Prueba con otro temazo.');
    }
    if (file.size > MAX_AUDIO_FILE_BYTES) {
      throw new Error('¡Wow bro, ese archivo es pesadísimo! XDDD Prueba con una canción suelta más ligera para que no se congele la página.');
    }

    const nameLower = (file.name || '').toLowerCase();
    const typeLower = (file.type || '').toLowerCase();
    const validExt = /\.(mp3|wav|ogg)$/.test(nameLower);
    const allowedMimes = [
      'audio/mpeg',
      'audio/mp3',
      'audio/wav',
      'audio/x-wav',
      'audio/wave',
      'audio/ogg',
      'application/ogg'
    ];
    const validMime = allowedMimes.indexOf(typeLower) !== -1;

    if (!validExt && !validMime) {
      throw new Error('Ese tipo de archivo no nos sirve todavía x_x Sube una canción en MP3, WAV u OGG.');
    }

    const arrayBuffer = await readFileAsArrayBuffer(file);
    const ctx = await ensureAudioContext();

    let decoded;
    try {
      decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    } catch (err) {
      throw new Error('Uy bro, no pudimos abrir esa canción (quizá está dañada o viene en un formato raro) x_x Prueba con otra canción MP3, WAV u OGG.');
    }

    if (!decoded || !Number.isFinite(decoded.duration) || decoded.duration <= 0) {
      throw new Error('Esa canción dura cero segundos, qué loco x_x Prueba subiendo otra pista.');
    }
    if (decoded.duration > MAX_DURATION_SECONDS) {
      throw new Error('¡Tremendo mix de más de 45 minutos bro! XDDD Mejor sube una canción suelta más corta para que tu PC no se ahogue al guardarla.');
    }

    return {
      buffer: decoded,
      isLongAudio: decoded.duration > WARN_DURATION_SECONDS
    };
  }

  /* Genera o reutiliza un impulso estéreo según duración de decay para ConvolverNode */
  function getOrCreateReverbImpulse(ctx, decaySeconds) {
    const safeDecay = Math.max(0.8, Math.min(4.5, Number(decaySeconds) || REVERB_IMPULSE_SECONDS));
    const sampleRate = ctx.sampleRate;
    const cacheKey = sampleRate + '_' + safeDecay.toFixed(2);
    if (reverbImpulseCache.has(cacheKey)) {
      return reverbImpulseCache.get(cacheKey);
    }
    if (reverbImpulseCache.size >= 12) {
      reverbImpulseCache.clear();
    }

    const length = Math.max(1, Math.floor(sampleRate * safeDecay));
    const impulse = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch += 1) {
      const data = impulse.getChannelData(ch);
      let last = 0;
      for (let i = 0; i < length; i += 1) {
        const progress = i / length;
        const decay = Math.pow(1 - progress, 3.2);
        const white = (Math.random() * 2 - 1) * decay;
        last = last * 0.38 + white * 0.62;
        data[i] = last * 0.85;
      }
    }

    reverbImpulseCache.set(cacheKey, impulse);
    return impulse;
  }

  /* Convierte decibelios a ganancia lineal */
  function dbToGain(db) {
    return Math.pow(10, Number(db) / 20);
  }

  /* Aplica un valor a un AudioParam de forma inmediata o suavizada con setTargetAtTime */
  function applyAudioParam(param, targetValue, ctx, immediate) {
    if (!param || !Number.isFinite(targetValue)) {
      return;
    }
    if (immediate || !ctx || typeof param.setTargetAtTime !== 'function') {
      param.value = targetValue;
      return;
    }
    param.setTargetAtTime(targetValue, ctx.currentTime, PARAM_SMOOTH_TC);
  }

  /* Genera o reutiliza una curva de saturación según el carácter elegido (tape, tube o crunch) */
  function getOrCreateOverdriveCurve(mode) {
    const key = mode === 'tube' || mode === 'crunch' ? mode : 'tape';
    if (overdriveCurveCache[key]) {
      return overdriveCurveCache[key];
    }
    const samples = 4096;
    const curve = new Float32Array(samples);
    for (let i = 0; i < samples; i += 1) {
      const x = (i * 2) / (samples - 1) - 1;
      if (key === 'tube') {
        curve[i] = x >= 0 ? Math.tanh(x * 2.6) / Math.tanh(2.6) : Math.tanh(x * 1.8) / Math.tanh(1.8);
      } else if (key === 'crunch') {
        curve[i] = Math.tanh(x * 3.4) / Math.tanh(3.4);
      } else {
        curve[i] = Math.tanh(x * 2.1) / Math.tanh(2.1);
      }
    }
    overdriveCurveCache[key] = curve;
    return curve;
  }

  /* Genera o reutiliza una curva suave de saturación cálida para Bass Boost */
  function getOrCreateBassDriveCurve() {
    if (bassDriveCurveCache) {
      return bassDriveCurveCache;
    }
    const samples = 2048;
    const curve = new Float32Array(samples);
    const norm = Math.tanh(2.2);
    for (let i = 0; i < samples; i += 1) {
      const x = (i * 2) / (samples - 1) - 1;
      curve[i] = Math.tanh(x * 2.2) / norm;
    }
    bassDriveCurveCache = curve;
    return curve;
  }

  /* Indica si hay al menos un efecto activado por checkbox y con mezcla mayor a 0% */
  function hasAnyAudioEffect(targetState) {
    const s = targetState || window.NC.state;
    return (
      (Boolean(s.reverbEnabled) && Number(s.reverbMix) > 0) ||
      (Boolean(s.bassEnabled) && Number(s.bassBoost) > 0) ||
      (Boolean(s.delayEnabled) && Number(s.delayMix) > 0) ||
      (Boolean(s.overdriveEnabled) && Number(s.overdriveMix) > 0)
    );
  }

  /* Devuelve el snapshot del motor de audio activo, su pista, velocidad y efectos FX */
  function getActiveEngineSnapshot() {
    const state = window.NC.state;
    const isOpen = Boolean(state && state.windows && state.windows.audio && state.windows.audio.created);
    const engine = isOpen && typeof window.NC.getAudioEngineById === 'function'
      ? window.NC.getAudioEngineById(state.activeAudioEngine)
      : null;

    if (!isOpen || !engine) {
      return {
        isOpen: false,
        engine: null,
        engineId: '',
        title: '',
        audioMode: 'nightcore',
        outputPrefix: 'nightcore - ',
        buffer: null,
        fileName: '',
        rate: 1.0,
        hasEffects: false,
        activeFxNames: [],
        fxParams: null
      };
    }

    const activeFxNames = [];
    if (Boolean(state.reverbEnabled) && Number(state.reverbMix) > 0) {
      activeFxNames.push('Reverb');
    }
    if (Boolean(state.bassEnabled) && Number(state.bassBoost) > 0) {
      activeFxNames.push('Bass Boost');
    }
    if (Boolean(state.delayEnabled) && Number(state.delayMix) > 0) {
      activeFxNames.push('Delay');
    }
    if (Boolean(state.overdriveEnabled) && Number(state.overdriveMix) > 0) {
      activeFxNames.push('Overdrive');
    }

    const fxParams = {
      reverbEnabled: Boolean(state.reverbEnabled),
      reverbMix: Number(state.reverbMix) || 0,
      reverbDecay: Number(state.reverbDecay) || 2.4,
      reverbPreDelayMs: Number(state.reverbPreDelayMs) || 15,
      reverbHighpassHz: Number(state.reverbHighpassHz) || 200,
      reverbLowpassHz: Number(state.reverbLowpassHz) || 7000,
      bassEnabled: Boolean(state.bassEnabled),
      bassBoost: Number(state.bassBoost) || 0,
      bassFreqHz: Number(state.bassFreqHz) || 100,
      bassQ: Number(state.bassQ) || 0.7,
      bassCompDb: Number(state.bassCompDb) || 0,
      bassDrive: Number(state.bassDrive) || 0,
      delayEnabled: Boolean(state.delayEnabled),
      delayMix: Number(state.delayMix) || 0,
      delayTimeMs: Number(state.delayTimeMs) || 280,
      delayFeedback: Number(state.delayFeedback) || 35,
      delayFilterHz: Number(state.delayFilterHz) || 4500,
      delayHighpassHz: Number(state.delayHighpassHz) || 220,
      delayPingPong: Number(state.delayPingPong) || 0,
      overdriveEnabled: Boolean(state.overdriveEnabled),
      overdriveMix: Number(state.overdriveMix) || 0,
      overdriveMode: state.overdriveMode || 'tape',
      overdriveHighpassHz: Number(state.overdriveHighpassHz) || 160,
      overdriveToneHz: Number(state.overdriveToneHz) || 5500,
      overdriveCompDb: Number(state.overdriveCompDb) || 0
    };

    return {
      isOpen: true,
      engine: engine,
      engineId: engine.id,
      title: engine.title,
      audioMode: engine.audioMode,
      outputPrefix: engine.outputPrefix || 'nightcore - ',
      buffer: state.audioBuffer || null,
      fileName: state.audioFileName || '',
      rate: Number(state.playbackRate) || 1.0,
      hasEffects: activeFxNames.length > 0,
      activeFxNames: activeFxNames,
      fxParams: fxParams
    };
  }

  /* Calcula la cola dinámica en segundos para que Reverb y Delay no se corten al exportar */
  function computeExportTailSeconds(targetState) {
    const s = targetState || window.NC.state;
    let reverbTail = 0;
    let delayTail = 0;

    if (Boolean(s.reverbEnabled) && Number(s.reverbMix) > 0) {
      const decay = Math.max(0.8, Math.min(4.5, Number(s.reverbDecay) || REVERB_IMPULSE_SECONDS));
      const preDelay = Math.max(0, Math.min(80, Number(s.reverbPreDelayMs) || 0)) / 1000;
      reverbTail = preDelay + decay;
    }

    if (Boolean(s.delayEnabled) && Number(s.delayMix) > 0) {
      const timeSec = Math.max(0.08, Math.min(0.65, (Number(s.delayTimeMs) || 280) / 1000));
      const fb = Math.max(0.01, Math.min(0.75, (Number(s.delayFeedback) || 0) / 100));
      const echoes = fb <= 0.01 ? 1 : Math.ceil(Math.log(0.001) / Math.log(fb));
      const ppExtra = Number(s.delayPingPong) > 0 ? timeSec * 0.5 : 0;
      delayTail = Math.min(12.0, Math.max(DELAY_TAIL_SECONDS, echoes * timeSec + ppExtra));
    }

    return Math.max(reverbTail, delayTail);
  }

  /* Desconecta un nodo Web Audio ignorando si ya estaba desconectado */
  function safeDisconnect(node) {
    if (!node) {
      return;
    }
    try {
      node.disconnect();
    } catch (err) {
      if (err && err.name !== 'InvalidAccessError') {
        console.warn('Error inesperado al desconectar nodo:', err);
      }
    }
  }

  /* Desconecta un nodo origen de un destino específico de forma idempotente */
  function safeDisconnectTarget(sourceNode, destNode) {
    if (!sourceNode || !destNode) {
      return;
    }
    try {
      sourceNode.disconnect(destNode);
    } catch (err) {
      if (err && err.name !== 'InvalidAccessError') {
        console.warn('Error inesperado al desconectar destino:', err);
      }
    }
  }

  /* Conecta Bass Boost, Overdrive, Delay, Reverberación con subcontroles DSP y compresor */
  function connectAudioEffects(ctx, inputNode, options) {
    const state = window.NC.state;
    const opts = options || {};
    const current = {
      reverbEnabled: typeof opts.reverbEnabled === 'boolean' ? opts.reverbEnabled : Boolean(state.reverbEnabled),
      reverbMix: typeof opts.reverbMix === 'number' ? opts.reverbMix : state.reverbMix,
      reverbDecay: typeof opts.reverbDecay === 'number' ? opts.reverbDecay : state.reverbDecay,
      reverbPreDelayMs: typeof opts.reverbPreDelayMs === 'number' ? opts.reverbPreDelayMs : state.reverbPreDelayMs,
      reverbHighpassHz: typeof opts.reverbHighpassHz === 'number' ? opts.reverbHighpassHz : state.reverbHighpassHz,
      reverbLowpassHz: typeof opts.reverbLowpassHz === 'number' ? opts.reverbLowpassHz : state.reverbLowpassHz,
      bassEnabled: typeof opts.bassEnabled === 'boolean' ? opts.bassEnabled : Boolean(state.bassEnabled),
      bassBoost: typeof opts.bassBoost === 'number' ? opts.bassBoost : state.bassBoost,
      bassFreqHz: typeof opts.bassFreqHz === 'number' ? opts.bassFreqHz : state.bassFreqHz,
      bassQ: typeof opts.bassQ === 'number' ? opts.bassQ : state.bassQ,
      bassCompDb: typeof opts.bassCompDb === 'number' ? opts.bassCompDb : state.bassCompDb,
      bassDrive: typeof opts.bassDrive === 'number' ? opts.bassDrive : state.bassDrive,
      delayEnabled: typeof opts.delayEnabled === 'boolean' ? opts.delayEnabled : Boolean(state.delayEnabled),
      delayMix: typeof opts.delayMix === 'number' ? opts.delayMix : state.delayMix,
      delayTimeMs: typeof opts.delayTimeMs === 'number' ? opts.delayTimeMs : state.delayTimeMs,
      delayFeedback: typeof opts.delayFeedback === 'number' ? opts.delayFeedback : state.delayFeedback,
      delayFilterHz: typeof opts.delayFilterHz === 'number' ? opts.delayFilterHz : state.delayFilterHz,
      delayHighpassHz: typeof opts.delayHighpassHz === 'number' ? opts.delayHighpassHz : state.delayHighpassHz,
      delayPingPong: typeof opts.delayPingPong === 'number' ? opts.delayPingPong : state.delayPingPong,
      overdriveEnabled: typeof opts.overdriveEnabled === 'boolean' ? opts.overdriveEnabled : Boolean(state.overdriveEnabled),
      overdriveMix: typeof opts.overdriveMix === 'number' ? opts.overdriveMix : state.overdriveMix,
      overdriveMode: typeof opts.overdriveMode === 'string' ? opts.overdriveMode : state.overdriveMode,
      overdriveHighpassHz: typeof opts.overdriveHighpassHz === 'number' ? opts.overdriveHighpassHz : state.overdriveHighpassHz,
      overdriveToneHz: typeof opts.overdriveToneHz === 'number' ? opts.overdriveToneHz : state.overdriveToneHz,
      overdriveCompDb: typeof opts.overdriveCompDb === 'number' ? opts.overdriveCompDb : state.overdriveCompDb
    };

    const bassFilter = ctx.createBiquadFilter();
    bassFilter.type = 'lowshelf';
    bassFilter.frequency.value = current.bassFreqHz;
    bassFilter.Q.value = current.bassQ;
    bassFilter.gain.value = 0;

    const bassDryGain = ctx.createGain();
    const bassCompGain = ctx.createGain();
    const shaperDryGain = ctx.createGain();
    const preFxBus = ctx.createGain();
    const dryGain = ctx.createGain();
    const outBus = ctx.createGain();

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -4;
    compressor.knee.value = 16;
    compressor.ratio.value = 2.8;
    compressor.attack.value = 0.015;
    compressor.release.value = 0.22;

    inputNode.connect(bassFilter);
    bassFilter.connect(bassDryGain);
    bassDryGain.connect(bassCompGain);
    bassCompGain.connect(shaperDryGain);
    shaperDryGain.connect(preFxBus);
    preFxBus.connect(dryGain);
    dryGain.connect(outBus);
    outBus.connect(compressor);

    let bassDriveGain = null;
    let bassShaper = null;
    let bassDriveWetGain = null;

    let overdriveHp = null;
    let driveGain = null;
    let waveShaper = null;
    let overdriveTone = null;
    let overdriveComp = null;
    let shaperWetGain = null;
    let lastOverdriveMode = '';

    let reverbPreDelay = null;
    let convolver = null;
    let reverbHp = null;
    let reverbLp = null;
    let reverbWetGain = null;
    let lastImpulseDecay = 0;

    let delayNode = null;
    let delayHp = null;
    let delayLp = null;
    let delayFeedback = null;
    let delaySplitter = null;
    let delayPingDelay = null;
    let delayDirectGain = null;
    let delayDirectR = null;
    let delayPingGain = null;
    let delayMerger = null;
    let delayWetGain = null;
    let disposed = false;

    /* Desconecta y libera la rama de saturación suave de Bass Boost */
    function releaseBassDrive() {
      safeDisconnectTarget(bassFilter, bassDriveGain);
      safeDisconnect(bassDriveGain);
      bassDriveGain = null;
      if (bassShaper) {
        safeDisconnect(bassShaper);
        bassShaper.curve = null;
        bassShaper = null;
      }
      safeDisconnect(bassDriveWetGain);
      bassDriveWetGain = null;
    }

    /* Desconecta y libera la rama de overdrive si está apagada */
    function releaseOverdrive() {
      if (shaperWetGain) {
        shaperWetGain.gain.value = 0;
      }
      safeDisconnectTarget(bassCompGain, overdriveHp);
      safeDisconnect(overdriveHp);
      safeDisconnect(driveGain);
      overdriveHp = null;
      driveGain = null;
      if (waveShaper) {
        safeDisconnect(waveShaper);
        waveShaper.curve = null;
        waveShaper = null;
      }
      safeDisconnect(overdriveTone);
      safeDisconnect(overdriveComp);
      safeDisconnect(shaperWetGain);
      overdriveTone = null;
      overdriveComp = null;
      shaperWetGain = null;
      lastOverdriveMode = '';
    }

    /* Desconecta y libera la rama de reverberación y sus filtros */
    function releaseConvolver() {
      safeDisconnectTarget(preFxBus, reverbPreDelay);
      safeDisconnect(reverbPreDelay);
      reverbPreDelay = null;
      if (convolver) {
        safeDisconnect(convolver);
        convolver.buffer = null;
        convolver = null;
      }
      safeDisconnect(reverbHp);
      safeDisconnect(reverbLp);
      safeDisconnect(reverbWetGain);
      reverbHp = null;
      reverbLp = null;
      reverbWetGain = null;
      lastImpulseDecay = 0;
    }

    /* Desconecta y libera el DelayNode, filtros y etapa ping-pong sin clics */
    function releaseDelay() {
      if (delayFeedback) {
        delayFeedback.gain.value = 0;
      }
      if (delayWetGain) {
        delayWetGain.gain.value = 0;
      }
      safeDisconnectTarget(preFxBus, delayNode);
      safeDisconnect(delayNode);
      delayNode = null;
      safeDisconnect(delayHp);
      safeDisconnect(delayLp);
      safeDisconnect(delayFeedback);
      safeDisconnect(delaySplitter);
      safeDisconnect(delayPingDelay);
      safeDisconnect(delayDirectGain);
      safeDisconnect(delayDirectR);
      safeDisconnect(delayPingGain);
      safeDisconnect(delayMerger);
      safeDisconnect(delayWetGain);
      delayHp = null;
      delayLp = null;
      delayFeedback = null;
      delaySplitter = null;
      delayPingDelay = null;
      delayDirectGain = null;
      delayDirectR = null;
      delayPingGain = null;
      delayMerger = null;
      delayWetGain = null;
    }

    /* Sincroniza Bass Boost con filtro lowshelf, compensación gradual y saturación suave */
    function syncBass(immediate) {
      const active = current.bassEnabled && current.bassBoost > 0;
      const norm = active ? Math.max(0, Math.min(1, current.bassBoost / 100)) : 0;
      const driveNorm = active ? Math.max(0, Math.min(1, (Number(current.bassDrive) || 0) / 100)) : 0;
      const gainDb = norm > 0 ? Math.pow(norm, 0.85) * 12 : 0;

      applyAudioParam(bassFilter.frequency, Math.max(50, Math.min(180, current.bassFreqHz)), ctx, immediate);
      applyAudioParam(bassFilter.Q, Math.max(0.4, Math.min(1.4, current.bassQ)), ctx, immediate);
      applyAudioParam(bassFilter.gain, gainDb, ctx, immediate);

      const compDb = active ? Math.max(-6, Math.min(0, current.bassCompDb)) * norm * 0.5 : 0;
      applyAudioParam(bassCompGain.gain, dbToGain(compDb), ctx, immediate);

      if (driveNorm <= 0) {
        applyAudioParam(bassDryGain.gain, 1, ctx, immediate);
        if (bassDriveWetGain) {
          applyAudioParam(bassDriveWetGain.gain, 0, ctx, immediate);
        }
        if (immediate) {
          releaseBassDrive();
        }
        return;
      }

      if (!bassShaper) {
        try {
          bassDriveGain = ctx.createGain();
          bassShaper = ctx.createWaveShaper();
          bassShaper.curve = getOrCreateBassDriveCurve();
          bassShaper.oversample = '2x';
          bassDriveWetGain = ctx.createGain();

          bassFilter.connect(bassDriveGain);
          bassDriveGain.connect(bassShaper);
          bassShaper.connect(bassDriveWetGain);
          bassDriveWetGain.connect(bassCompGain);
        } catch (err) {
          console.warn('No se pudo inicializar saturación de graves:', err);
          releaseBassDrive();
          applyAudioParam(bassDryGain.gain, 1, ctx, immediate);
          return;
        }
      }

      applyAudioParam(bassDryGain.gain, 1 - driveNorm * norm * 0.15, ctx, immediate);
      applyAudioParam(bassDriveGain.gain, 1 + driveNorm * 1.4, ctx, immediate);
      applyAudioParam(bassDriveWetGain.gain, driveNorm * norm * 0.35, ctx, immediate);
    }

    /* Sincroniza Overdrive con pasa-altos previo, carácter (tape/tube/crunch) y tono musical */
    function syncOverdrive(immediate) {
      const active = current.overdriveEnabled && current.overdriveMix > 0;
      const norm = active ? Math.max(0, Math.min(1, current.overdriveMix / 100)) : 0;
      const mode = current.overdriveMode === 'tube' || current.overdriveMode === 'crunch' ? current.overdriveMode : 'tape';

      if (norm <= 0) {
        applyAudioParam(shaperDryGain.gain, 1, ctx, immediate);
        if (shaperWetGain) {
          applyAudioParam(shaperWetGain.gain, 0, ctx, immediate);
        }
        if (immediate) {
          releaseOverdrive();
        }
        return;
      }

      applyAudioParam(shaperDryGain.gain, 1 - norm * 0.55, ctx, immediate);

      if (!waveShaper) {
        try {
          overdriveHp = ctx.createBiquadFilter();
          overdriveHp.type = 'highpass';
          driveGain = ctx.createGain();
          waveShaper = ctx.createWaveShaper();
          waveShaper.curve = getOrCreateOverdriveCurve(mode);
          waveShaper.oversample = '2x';
          lastOverdriveMode = mode;
          overdriveTone = ctx.createBiquadFilter();
          overdriveTone.type = 'lowpass';
          overdriveComp = ctx.createGain();
          shaperWetGain = ctx.createGain();

          bassCompGain.connect(overdriveHp);
          overdriveHp.connect(driveGain);
          driveGain.connect(waveShaper);
          waveShaper.connect(overdriveTone);
          overdriveTone.connect(overdriveComp);
          overdriveComp.connect(shaperWetGain);
          shaperWetGain.connect(preFxBus);
        } catch (err) {
          console.warn('No se pudo inicializar WaveShaperNode:', err);
          releaseOverdrive();
          applyAudioParam(shaperDryGain.gain, 1, ctx, immediate);
          return;
        }
      } else if (lastOverdriveMode !== mode) {
        waveShaper.curve = getOrCreateOverdriveCurve(mode);
        lastOverdriveMode = mode;
      }

      const driveScale = mode === 'crunch' ? 2.5 : (mode === 'tube' ? 2.0 : 1.6);
      const toneCeiling = mode === 'crunch' ? 8500 : (mode === 'tube' ? 7800 : 7200);
      applyAudioParam(overdriveHp.frequency, Math.max(60, Math.min(400, Number(current.overdriveHighpassHz) || 160)), ctx, immediate);
      applyAudioParam(driveGain.gain, 1 + norm * driveScale, ctx, immediate);
      applyAudioParam(overdriveTone.frequency, Math.max(2000, Math.min(toneCeiling, current.overdriveToneHz)), ctx, immediate);
      applyAudioParam(overdriveComp.gain, dbToGain(Math.max(-8, Math.min(0, current.overdriveCompDb)) * norm), ctx, immediate);
      applyAudioParam(shaperWetGain.gain, norm * 0.68, ctx, immediate);
    }

    /* Sincroniza Reverberación con pre-delay, decay y filtros pasa-altos/bajos en rama wet */
    function syncReverb(immediate) {
      const active = current.reverbEnabled && current.reverbMix > 0;
      const norm = active ? Math.max(0, Math.min(1, current.reverbMix / 100)) : 0;

      if (norm <= 0) {
        applyAudioParam(dryGain.gain, 1, ctx, immediate);
        if (reverbWetGain) {
          applyAudioParam(reverbWetGain.gain, 0, ctx, immediate);
        }
        if (immediate) {
          releaseConvolver();
        }
        return;
      }

      applyAudioParam(dryGain.gain, 1 - norm * 0.35, ctx, immediate);

      const safeDecay = Math.max(0.8, Math.min(4.5, Number(current.reverbDecay) || REVERB_IMPULSE_SECONDS));
      if (!convolver) {
        try {
          reverbPreDelay = ctx.createDelay(0.2);
          convolver = ctx.createConvolver();
          convolver.buffer = getOrCreateReverbImpulse(ctx, safeDecay);
          lastImpulseDecay = safeDecay;

          reverbHp = ctx.createBiquadFilter();
          reverbHp.type = 'highpass';

          reverbLp = ctx.createBiquadFilter();
          reverbLp.type = 'lowpass';

          reverbWetGain = ctx.createGain();

          preFxBus.connect(reverbPreDelay);
          reverbPreDelay.connect(convolver);
          convolver.connect(reverbHp);
          reverbHp.connect(reverbLp);
          reverbLp.connect(reverbWetGain);
          reverbWetGain.connect(outBus);
        } catch (err) {
          console.warn('No se pudo inicializar ConvolverNode:', err);
          releaseConvolver();
          applyAudioParam(dryGain.gain, 1, ctx, immediate);
          return;
        }
      } else if (Math.abs(safeDecay - lastImpulseDecay) >= 0.05) {
        convolver.buffer = getOrCreateReverbImpulse(ctx, safeDecay);
        lastImpulseDecay = safeDecay;
      }

      applyAudioParam(reverbPreDelay.delayTime, Math.max(0, Math.min(0.08, current.reverbPreDelayMs / 1000)), ctx, immediate);
      applyAudioParam(reverbHp.frequency, Math.max(40, Math.min(450, Number(current.reverbHighpassHz) || 200)), ctx, immediate);
      applyAudioParam(reverbLp.frequency, Math.max(1500, Math.min(16000, Number(current.reverbLowpassHz) || 7000)), ctx, immediate);
      applyAudioParam(reverbWetGain.gain, norm * 1.1, ctx, immediate);
    }

    /* Sincroniza Delay con tiempo, feedback, corte de graves/agudos y apertura ping-pong */
    function syncDelay(immediate) {
      const active = current.delayEnabled && current.delayMix > 0;
      const norm = active ? Math.max(0, Math.min(1, current.delayMix / 100)) : 0;

      if (norm <= 0) {
        if (delayWetGain) {
          applyAudioParam(delayWetGain.gain, 0, ctx, immediate);
        }
        if (delayFeedback) {
          applyAudioParam(delayFeedback.gain, 0, ctx, immediate);
        }
        if (immediate) {
          releaseDelay();
        }
        return;
      }

      if (!delayNode) {
        try {
          delayNode = ctx.createDelay(1.0);
          delayHp = ctx.createBiquadFilter();
          delayHp.type = 'highpass';
          delayLp = ctx.createBiquadFilter();
          delayLp.type = 'lowpass';
          delayFeedback = ctx.createGain();
          delaySplitter = ctx.createChannelSplitter(2);
          delayPingDelay = ctx.createDelay(1.0);
          delayDirectGain = ctx.createGain();
          delayDirectR = ctx.createGain();
          delayPingGain = ctx.createGain();
          delayMerger = ctx.createChannelMerger(2);
          delayWetGain = ctx.createGain();

          preFxBus.connect(delayNode);
          delayNode.connect(delayHp);
          delayHp.connect(delayLp);
          delayLp.connect(delayFeedback);
          delayFeedback.connect(delayNode);

          delayLp.connect(delaySplitter);
          delaySplitter.connect(delayDirectGain, 0);
          delayDirectGain.connect(delayMerger, 0, 0);
          delaySplitter.connect(delayDirectR, 1);
          delayDirectR.connect(delayMerger, 0, 1);

          delaySplitter.connect(delayPingDelay, 0);
          delayPingDelay.connect(delayPingGain);
          delayPingGain.connect(delayMerger, 0, 1);

          delayMerger.connect(delayWetGain);
          delayWetGain.connect(outBus);
        } catch (err) {
          console.warn('No se pudo inicializar DelayNode:', err);
          releaseDelay();
          return;
        }
      }

      const timeSec = Math.max(0.08, Math.min(0.65, current.delayTimeMs / 1000));
      const ppNorm = Math.max(0, Math.min(1, (Number(current.delayPingPong) || 0) / 100));

      applyAudioParam(delayNode.delayTime, timeSec, ctx, immediate);
      applyAudioParam(delayHp.frequency, Math.max(60, Math.min(600, Number(current.delayHighpassHz) || 220)), ctx, immediate);
      applyAudioParam(delayLp.frequency, Math.max(1500, Math.min(9000, current.delayFilterHz)), ctx, immediate);
      applyAudioParam(delayFeedback.gain, Math.max(0, Math.min(0.75, current.delayFeedback / 100)), ctx, immediate);
      applyAudioParam(delayPingDelay.delayTime, timeSec * 0.5, ctx, immediate);
      applyAudioParam(delayDirectGain.gain, 1 - ppNorm * 0.35, ctx, immediate);
      applyAudioParam(delayDirectR.gain, 1 - ppNorm * 0.85, ctx, immediate);
      applyAudioParam(delayPingGain.gain, ppNorm * 0.85, ctx, immediate);
      applyAudioParam(delayWetGain.gain, norm * 0.55, ctx, immediate);
    }

    /* Actualiza uno o varios parámetros de efectos con transición suave */
    function updateParams(patch, immediate) {
      if (disposed) {
        return;
      }
      if (patch && typeof patch === 'object') {
        const keys = Object.keys(patch);
        for (let i = 0; i < keys.length; i += 1) {
          current[keys[i]] = patch[keys[i]];
        }
      }
      syncBass(immediate);
      syncOverdrive(immediate);
      syncReverb(immediate);
      syncDelay(immediate);
    }

    updateParams(null, true);

    /* Desconecta y libera todos los nodos internos de la cadena de efectos de forma idempotente */
    function dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      releaseConvolver();
      releaseDelay();
      releaseBassDrive();
      releaseOverdrive();
      safeDisconnectTarget(inputNode, bassFilter);
      safeDisconnect(bassFilter);
      safeDisconnect(bassDryGain);
      safeDisconnect(bassCompGain);
      safeDisconnect(shaperDryGain);
      safeDisconnect(preFxBus);
      safeDisconnect(dryGain);
      safeDisconnect(outBus);
      safeDisconnect(compressor);
    }

    return {
      outputNode: compressor,
      updateParams: updateParams,
      dispose: dispose
    };
  }

  /* Calcula la ganancia lineal efectiva considerando volumen y mute */
  function getEffectiveGain() {
    const state = window.NC.state;
    if (state.isMuted) {
      return 0;
    }
    return Math.max(0, Math.min(1, state.volume / 100));
  }

  /* Calcula el offset actual en segundos dentro del buffer original */
  function getCurrentBufferOffset() {
    const state = window.NC.state;
    if (!state.isPlaying || !state.audioCtx) {
      return state.bufferOffset;
    }
    const elapsedCtx = Math.max(0, state.audioCtx.currentTime - state.lastStartContextTime);
    const current = state.bufferOffset + elapsedCtx * state.playbackRate;
    if (state.audioBuffer) {
      return Math.min(state.audioBuffer.duration, current);
    }
    return current;
  }

  /* Actualiza etiquetas de duración, velocidad, volumen, tono calculado y reverb */
  function updateAudioUi() {
    const state = window.NC.state;
    const ui = window.NC.ui;
    const rateValueEl = document.getElementById('rateValue');
    const volumeValueEl = document.getElementById('volumeValue');
    const muteBtnEl = document.getElementById('muteBtn');
    const origDurEl = document.getElementById('audioOrigDuration');
    const adjDurEl = document.getElementById('audioAdjDuration');
    const timeLabelEl = document.getElementById('playbackTimeLabel');
    const naturalPitchEl = document.getElementById('naturalPitchInfo');
    const reverbValEl = document.getElementById('reverbValue');
    const bassBoostValEl = document.getElementById('bassBoostValue');
    const delayValEl = document.getElementById('delayValue');
    const overdriveValEl = document.getElementById('overdriveValue');

    const cbMap = [
      { id: 'fxReverbEnabled', val: state.reverbEnabled },
      { id: 'fxBassEnabled', val: state.bassEnabled },
      { id: 'fxDelayEnabled', val: state.delayEnabled },
      { id: 'fxOverdriveEnabled', val: state.overdriveEnabled }
    ];
    for (let i = 0; i < cbMap.length; i += 1) {
      const cb = document.getElementById(cbMap[i].id);
      if (cb) {
        cb.checked = Boolean(cbMap[i].val);
      }
    }

    const subLabels = [
      { id: 'reverbDecayValue', text: Number(state.reverbDecay).toFixed(1) + ' s' },
      { id: 'reverbPreDelayValue', text: Math.round(state.reverbPreDelayMs) + ' ms' },
      { id: 'reverbHighpassValue', text: Math.round(state.reverbHighpassHz) + ' Hz' },
      { id: 'reverbLowpassValue', text: Math.round(state.reverbLowpassHz) + ' Hz' },
      { id: 'bassFreqValue', text: Math.round(state.bassFreqHz) + ' Hz' },
      { id: 'bassQValue', text: Number(state.bassQ).toFixed(1) },
      { id: 'bassCompValue', text: Math.round(state.bassCompDb) + ' dB' },
      { id: 'bassDriveValue', text: Math.round(state.bassDrive) + '%' },
      { id: 'delayTimeValue', text: Math.round(state.delayTimeMs) + ' ms' },
      { id: 'delayFeedbackValue', text: Math.round(state.delayFeedback) + '%' },
      { id: 'delayFilterValue', text: Math.round(state.delayFilterHz) + ' Hz' },
      { id: 'delayHighpassValue', text: Math.round(state.delayHighpassHz) + ' Hz' },
      { id: 'delayPingPongValue', text: Math.round(state.delayPingPong) + '%' },
      { id: 'overdriveHighpassValue', text: Math.round(state.overdriveHighpassHz) + ' Hz' },
      { id: 'overdriveToneValue', text: Math.round(state.overdriveToneHz) + ' Hz' },
      { id: 'overdriveCompValue', text: Math.round(state.overdriveCompDb) + ' dB' }
    ];
    for (let i = 0; i < subLabels.length; i += 1) {
      const el = document.getElementById(subLabels[i].id);
      if (el) {
        el.textContent = subLabels[i].text;
      }
    }
    const odModeEl = document.getElementById('overdriveModeSelect');
    if (odModeEl) {
      odModeEl.value = state.overdriveMode || 'tape';
    }

    if (rateValueEl) {
      rateValueEl.textContent = state.playbackRate.toFixed(2) + 'x';
    }
    if (volumeValueEl) {
      volumeValueEl.textContent = Math.round(state.volume) + '%';
    }
    if (muteBtnEl) {
      muteBtnEl.textContent = state.isMuted ? 'Quitar silencio' : 'Silenciar';
    }
    if (naturalPitchEl) {
      const naturalSemi = 12 * Math.log2(state.playbackRate);
      const sign = naturalSemi >= 0 ? '+' : '';
      naturalPitchEl.textContent = 'Tono natural por velocidad: ' + sign + naturalSemi.toFixed(2) + ' semitonos (' + state.playbackRate.toFixed(2) + 'x)';
    }
    if (reverbValEl) {
      reverbValEl.textContent = state.reverbMix <= 0 ? '0% (Apagada)' : Math.round(state.reverbMix) + '%';
    }
    if (bassBoostValEl) {
      bassBoostValEl.textContent = state.bassBoost <= 0 ? '0% (Apagado)' : Math.round(state.bassBoost) + '%';
    }
    if (delayValEl) {
      delayValEl.textContent = state.delayMix <= 0 ? '0% (Apagado)' : Math.round(state.delayMix) + '%';
    }
    if (overdriveValEl) {
      overdriveValEl.textContent = state.overdriveMix <= 0 ? '0% (Apagado)' : Math.round(state.overdriveMix) + '%';
    }

    const origDur = state.audioBuffer ? state.audioBuffer.duration : 0;
    const adjDur = origDur > 0 ? origDur / state.playbackRate : 0;
    const currentAdj = origDur > 0 ? getCurrentBufferOffset() / state.playbackRate : 0;

    if (origDurEl) {
      origDurEl.textContent = ui.formatTime(origDur);
    }
    if (adjDurEl) {
      adjDurEl.textContent = ui.formatTime(adjDur);
    }
    if (timeLabelEl) {
      timeLabelEl.textContent = ui.formatTime(currentAdj) + ' / ' + ui.formatTime(adjDur);
    }
  }

  /* Limpia nodos activos, efectos y el intervalo de actualización del reloj */
  function clearActivePlaybackNodes() {
    if (playbackTimerId !== null) {
      window.clearInterval(playbackTimerId);
      playbackTimerId = null;
    }
    if (activeEffectsChain) {
      activeEffectsChain.dispose();
      activeEffectsChain = null;
    }
    if (activeSourceNode) {
      activeSourceNode.onended = null;
      try {
        activeSourceNode.stop();
      } catch (err) {
        if (err && err.name !== 'InvalidStateError') {
          console.warn('Error inesperado al detener source:', err);
        }
      }
      safeDisconnect(activeSourceNode);
      activeSourceNode = null;
    }
    if (activeGainNode) {
      safeDisconnect(activeGainNode);
      activeGainNode = null;
    }
  }

  /* Carga un archivo de audio en Pestaña 1, prellena "nightcore - ..." y resetea estado */
  async function loadAudioFile(file) {
    const state = window.NC.state;
    const ui = window.NC.ui;

    stop(true);
    ui.setStatus('Cargando tu temazo, aguanta un segundito... :D', false);

    try {
      const result = await validateAndDecodeAudioFile(file);
      state.audioBuffer = result.buffer;
      state.audioFileName = file.name;
      state.bufferOffset = 0;
      state.isPaused = false;
      state.wavNameEdited = false;

      const fileNameEl = document.getElementById('audioFileName');
      if (fileNameEl) {
        fileNameEl.textContent = file.name;
      }

      const extraSubSync = [
      { id: 'bassDriveSlider', val: state.bassDrive },
      { id: 'delayHighpassSlider', val: state.delayHighpassHz },
      { id: 'delayPingPongSlider', val: state.delayPingPong },
      { id: 'overdriveHighpassSlider', val: state.overdriveHighpassHz }
    ];
    for (let i = 0; i < extraSubSync.length; i += 1) {
      const el = document.getElementById(extraSubSync[i].id);
      if (el) {
        el.value = String(extraSubSync[i].val);
        if (typeof ui.syncSliderFill === 'function') {
          ui.syncSliderFill(el, 'steps');
        }
      }
    }
    const odModeSyncEl = document.getElementById('overdriveModeSelect');
    if (odModeSyncEl) {
      odModeSyncEl.value = state.overdriveMode || 'tape';
    }

    const wavInput = document.getElementById('wavFileNameInput');
      if (wavInput) {
        wavInput.value = ui.buildNightcoreOutputName(file.name, state.audioMode);
      }

      updateAudioUi();
      if (window.NC.video && typeof window.NC.video.refreshAudioSummary === 'function') {
        window.NC.video.refreshAudioSummary();
      }
      if (window.NC.video && typeof window.NC.video.syncSuggestedVideoName === 'function') {
        window.NC.video.syncSuggestedVideoName(false);
      }

      if (result.isLongAudio) {
        ui.setStatus('¡Temazo cargado! :D Como dura más de 10 minutos, tenle un poquito de paciencia cuando lo vayas a guardar.', false);
      } else {
        ui.setStatus('¡Temazo listo! :D Súbele la velocidad y dale a Reproducir.', false);
      }
    } catch (err) {
      ui.setStatus(err.message || 'No pudimos cargar esa canción x_x Prueba con otra pista.', true);
    }
  }

  /* Restaura el nombre sugerido "nightcore - [canción]" en el campo de salida WAV */
  function restoreSuggestedWavName() {
    const state = window.NC.state;
    const ui = window.NC.ui;
    const extraSubSync = [
      { id: 'bassDriveSlider', val: state.bassDrive },
      { id: 'delayHighpassSlider', val: state.delayHighpassHz },
      { id: 'delayPingPongSlider', val: state.delayPingPong },
      { id: 'overdriveHighpassSlider', val: state.overdriveHighpassHz }
    ];
    for (let i = 0; i < extraSubSync.length; i += 1) {
      const el = document.getElementById(extraSubSync[i].id);
      if (el) {
        el.value = String(extraSubSync[i].val);
        if (typeof ui.syncSliderFill === 'function') {
          ui.syncSliderFill(el, 'steps');
        }
      }
    }
    const odModeSyncEl = document.getElementById('overdriveModeSelect');
    if (odModeSyncEl) {
      odModeSyncEl.value = state.overdriveMode || 'tape';
    }

    const wavInput = document.getElementById('wavFileNameInput');
    state.wavNameEdited = false;
    if (wavInput) {
      wavInput.value = ui.buildNightcoreOutputName(state.audioFileName, state.audioMode);
    }
    ui.setStatus('Listo bro, volvimos a poner el nombre sugerido de la canción :D', false);
  }

  /* Inicia o reanuda la reproducción del audio con velocidad y reverberación */
  async function play() {
    const state = window.NC.state;
    const ui = window.NC.ui;

    if (!state.audioBuffer) {
      ui.setStatus('Primero sube una canción (MP3, WAV u OGG) para darle caña, bro :P', true);
      return;
    }
    if (state.isVideoPreviewing && window.NC.video && typeof window.NC.video.stopPreview === 'function') {
      window.NC.video.stopPreview();
    }
    if (state.isPlaying || isStartingPlayback) {
      return;
    }

    isStartingPlayback = true;
    try {
      const ctx = await ensureAudioContext();
      clearActivePlaybackNodes();

      if (state.bufferOffset >= state.audioBuffer.duration) {
        state.bufferOffset = 0;
      }

      const source = ctx.createBufferSource();
      source.buffer = state.audioBuffer;
      source.playbackRate.value = state.playbackRate;

      const effects = connectAudioEffects(ctx, source, state);

      const gain = ctx.createGain();
      gain.gain.value = getEffectiveGain();

      effects.outputNode.connect(gain);
      gain.connect(ctx.destination);

      const startedOffset = state.bufferOffset;
      source.onended = function () {
        if (activeSourceNode === source && state.isPlaying) {
          clearActivePlaybackNodes();
          state.isPlaying = false;
          state.isPaused = false;
          state.bufferOffset = 0;
          updateAudioUi();
          ui.setStatus('¡Temazo terminado! :D ¿Lo ponemos otra vez o lo guardamos?', false);
        }
      };

      activeSourceNode = source;
      activeEffectsChain = effects;
      activeGainNode = gain;
      state.lastStartContextTime = ctx.currentTime;
      state.isPlaying = true;
      state.isPaused = false;

      source.start(0, startedOffset);
      playbackTimerId = window.setInterval(updateAudioUi, 200);
      updateAudioUi();
      ui.setStatus('Sonando a ' + state.playbackRate.toFixed(2) + 'x :D', false);
    } catch (err) {
      clearActivePlaybackNodes();
      state.isPlaying = false;
      ui.setStatus('Uy, no pudimos reproducir la canción ahora mismo x_x Prueba darle a Reproducir otra vez o sube otro archivo.', true);
    } finally {
      isStartingPlayback = false;
    }
  }

  /* Pausa la reproducción conservando la posición exacta dentro del buffer */
  function pause() {
    const state = window.NC.state;
    const ui = window.NC.ui;
    if (!state.isPlaying) {
      return;
    }
    state.bufferOffset = getCurrentBufferOffset();
    state.isPlaying = false;
    state.isPaused = true;
    clearActivePlaybackNodes();
    updateAudioUi();
    ui.setStatus('Canción en pausa ;)', false);
  }

  /* Detiene la reproducción y vuelve al segundo 0 */
  function stop(silent) {
    const state = window.NC.state;
    const ui = window.NC.ui;
    clearActivePlaybackNodes();
    state.isPlaying = false;
    state.isPaused = false;
    state.bufferOffset = 0;
    updateAudioUi();
    if (!silent && state.audioBuffer) {
      ui.setStatus('Canción detenida y lista desde el principio :D', false);
    }
  }

  /* Aplica la configuración del motor de audio elegido desde el registro escalable */
  function setAudioMode(nextMode) {
    const state = window.NC.state;
    const ui = window.NC.ui;
    const engine = typeof window.NC.getAudioEngineById === 'function'
      ? window.NC.getAudioEngineById(nextMode)
      : null;
    const normalizedMode = engine ? engine.audioMode : 'nightcore';
    const bounds = engine && Array.isArray(engine.rateBounds) ? engine.rateBounds : [1.0, 1.5];
    const minRate = bounds[0];
    const maxRate = bounds[1];
    const defRate = engine && typeof engine.defaultRate === 'number' ? engine.defaultRate : minRate;

    state.audioMode = normalizedMode;

    const adjLabel = document.getElementById('audioAdjDurationLabel');
    if (adjLabel) {
      adjLabel.textContent = engine && engine.durationLabel
        ? engine.durationLabel
        : 'Duración estimada:';
    }

    if (typeof ui.renderRatePresets === 'function') {
      ui.renderRatePresets(normalizedMode);
    }

    let targetRate = state.playbackRate;
    if (targetRate < minRate || targetRate > maxRate || (defRate < 1.0 && targetRate >= 1.0)) {
      targetRate = defRate;
    }
    if (ui.rateController && typeof ui.rateController.setBounds === 'function') {
      ui.rateController.setBounds(minRate, maxRate, targetRate);
    }
    setRate(targetRate);

    if (engine && engine.defaultFx) {
      const fxDef = engine.defaultFx;
      const nextMix = state.reverbMix > 0 ? state.reverbMix : (fxDef.reverbMix || 40);
      const fxPatch = {
        reverbEnabled: Boolean(fxDef.reverbEnabled),
        reverbMix: nextMix,
        reverbDecay: fxDef.reverbDecay || state.reverbDecay,
        reverbPreDelayMs: typeof fxDef.reverbPreDelayMs === 'number' ? fxDef.reverbPreDelayMs : state.reverbPreDelayMs,
        reverbHighpassHz: typeof fxDef.reverbHighpassHz === 'number' ? fxDef.reverbHighpassHz : state.reverbHighpassHz,
        reverbLowpassHz: fxDef.reverbLowpassHz || state.reverbLowpassHz
      };
      state.reverbEnabled = fxPatch.reverbEnabled;
      state.reverbMix = fxPatch.reverbMix;
      state.reverbDecay = fxPatch.reverbDecay;
      state.reverbPreDelayMs = fxPatch.reverbPreDelayMs;
      state.reverbHighpassHz = fxPatch.reverbHighpassHz;
      state.reverbLowpassHz = fxPatch.reverbLowpassHz;

      const subMap = {
        reverbDecaySlider: fxPatch.reverbDecay,
        reverbPreDelaySlider: fxPatch.reverbPreDelayMs,
        reverbHighpassSlider: fxPatch.reverbHighpassHz,
        reverbLowpassSlider: fxPatch.reverbLowpassHz
      };
      const subIds = Object.keys(subMap);
      for (let i = 0; i < subIds.length; i += 1) {
        const el = document.getElementById(subIds[i]);
        if (el) {
          el.value = String(subMap[subIds[i]]);
          if (typeof ui.syncSliderFill === 'function') {
            ui.syncSliderFill(el, 'steps');
          }
        }
      }
      if (ui.reverbController) {
        ui.reverbController.syncValue(nextMix);
      }
      syncActiveChainPatch(fxPatch);
    }

    const extraSubSync = [
      { id: 'bassDriveSlider', val: state.bassDrive },
      { id: 'delayHighpassSlider', val: state.delayHighpassHz },
      { id: 'delayPingPongSlider', val: state.delayPingPong },
      { id: 'overdriveHighpassSlider', val: state.overdriveHighpassHz }
    ];
    for (let i = 0; i < extraSubSync.length; i += 1) {
      const el = document.getElementById(extraSubSync[i].id);
      if (el) {
        el.value = String(extraSubSync[i].val);
        if (typeof ui.syncSliderFill === 'function') {
          ui.syncSliderFill(el, 'steps');
        }
      }
    }
    const odModeSyncEl = document.getElementById('overdriveModeSelect');
    if (odModeSyncEl) {
      odModeSyncEl.value = state.overdriveMode || 'tape';
    }

    const wavInput = document.getElementById('wavFileNameInput');
    if (wavInput && !state.wavNameEdited) {
      wavInput.value = ui.buildNightcoreOutputName(state.audioFileName, normalizedMode);
    }
    if (window.NC.video && typeof window.NC.video.syncEngineReferenceUi === 'function') {
      window.NC.video.syncEngineReferenceUi();
    }

    ui.setStatus(
      engine && engine.statusMsg ? engine.statusMsg : 'Motor de audio activado :D',
      false
    );
  }

  /* Cambia la velocidad respetando el rango del motor activo sin perder la posición */
  function setRate(newRate) {
    const state = window.NC.state;
    const engine = typeof window.NC.getAudioEngineById === 'function'
      ? window.NC.getAudioEngineById(state.audioMode)
      : null;
    const bounds = engine && Array.isArray(engine.rateBounds) ? engine.rateBounds : [1.0, 1.5];
    const clamped = Math.min(bounds[1], Math.max(bounds[0], Number(newRate)));
    if (!Number.isFinite(clamped)) {
      return;
    }

    if (state.isPlaying && activeSourceNode && state.audioCtx) {
      const elapsedCtx = Math.max(0, state.audioCtx.currentTime - state.lastStartContextTime);
      state.bufferOffset = Math.min(
        state.audioBuffer ? state.audioBuffer.duration : Infinity,
        state.bufferOffset + elapsedCtx * state.playbackRate
      );
      state.lastStartContextTime = state.audioCtx.currentTime;
      activeSourceNode.playbackRate.value = clamped;
    }

    state.playbackRate = Number(clamped.toFixed(2));
    updateAudioUi();
    if (window.NC.video && typeof window.NC.video.refreshAudioSummary === 'function') {
      window.NC.video.refreshAudioSummary();
    }
  }

  /* Cambia el volumen maestro entre 0 y 100 */
  function setVolume(newVolume) {
    const state = window.NC.state;
    const clamped = Math.min(100, Math.max(0, Number(newVolume)));
    if (!Number.isFinite(clamped)) {
      return;
    }
    state.volume = Math.round(clamped);
    if (activeGainNode) {
      activeGainNode.gain.value = getEffectiveGain();
    }
    updateAudioUi();
  }

  /* Alterna el estado de silencio manteniendo el valor del slider */
  function toggleMute() {
    const state = window.NC.state;
    state.isMuted = !state.isMuted;
    if (activeGainNode) {
      activeGainNode.gain.value = getEffectiveGain();
    }
    updateAudioUi();
  }

  /* Actualiza un parámetro de efecto en el estado y lo suaviza en la cadena activa */
  function syncActiveChainPatch(patch) {
    if (activeEffectsChain && typeof activeEffectsChain.updateParams === 'function') {
      activeEffectsChain.updateParams(patch, false);
    }
    updateAudioUi();
    if (window.NC.video && typeof window.NC.video.syncEngineReferenceUi === 'function') {
      window.NC.video.syncEngineReferenceUi();
    }
  }

  /* Actualiza un efecto avanzado de audio en estado y cadena en vivo */
  function updateEffectValue(stateProp, val) {
    const state = window.NC.state;
    const clamped = Math.min(100, Math.max(0, Number(val)));
    if (!Number.isFinite(clamped)) {
      return;
    }
    state[stateProp] = Math.round(clamped);
    const patch = {};
    patch[stateProp] = state[stateProp];
    syncActiveChainPatch(patch);
  }

  /* Activa o desactiva un efecto por checkbox manteniendo sus valores */
  function setEffectEnabled(effectKey, enabled) {
    const state = window.NC.state;
    const map = {
      reverb: 'reverbEnabled',
      bass: 'bassEnabled',
      delay: 'delayEnabled',
      overdrive: 'overdriveEnabled'
    };
    const prop = map[effectKey];
    if (!prop) {
      return;
    }
    state[prop] = Boolean(enabled);
    const patch = {};
    patch[prop] = state[prop];
    syncActiveChainPatch(patch);
  }

  /* Actualiza un subcontrol DSP numérico o modo de carácter dentro de los rangos seguros */
  function setEffectParam(paramKey, rawValue) {
    const state = window.NC.state;
    if (paramKey === 'overdriveMode') {
      const validMode = rawValue === 'tube' || rawValue === 'crunch' ? rawValue : 'tape';
      state.overdriveMode = validMode;
      syncActiveChainPatch({ overdriveMode: validMode });
      return;
    }
    const limits = {
      reverbDecay: [0.8, 4.5],
      reverbPreDelayMs: [0, 80],
      reverbHighpassHz: [40, 450],
      reverbLowpassHz: [1500, 16000],
      bassFreqHz: [50, 180],
      bassQ: [0.4, 1.4],
      bassCompDb: [-6, 0],
      bassDrive: [0, 100],
      delayTimeMs: [80, 650],
      delayFeedback: [0, 75],
      delayFilterHz: [1500, 9000],
      delayHighpassHz: [60, 600],
      delayPingPong: [0, 100],
      overdriveHighpassHz: [60, 400],
      overdriveToneHz: [2000, 10000],
      overdriveCompDb: [-8, 0]
    };
    const range = limits[paramKey];
    const num = Number(rawValue);
    if (!range || !Number.isFinite(num)) {
      return;
    }
    const clamped = Math.min(range[1], Math.max(range[0], num));
    state[paramKey] = clamped;
    const patch = {};
    patch[paramKey] = clamped;
    syncActiveChainPatch(patch);
  }

  /* Actualiza la mezcla dry/wet de reverberación suave en vivo */
  function setReverbMix(val) {
    updateEffectValue('reverbMix', val);
  }

  /* Actualiza el nivel de Bass Boost en vivo */
  function setBassBoost(val) {
    updateEffectValue('bassBoost', val);
  }

  /* Actualiza la mezcla de Delay en vivo */
  function setDelayMix(val) {
    updateEffectValue('delayMix', val);
  }

  /* Actualiza la mezcla de Overdrive en vivo */
  function setOverdriveMix(val) {
    updateEffectValue('overdriveMix', val);
  }

  /* Restaura un efecto individual y sus subcontroles DSP a sus valores por defecto */
  function resetSingleEffect(winId) {
    const state = window.NC.state;
    const ui = window.NC.ui;
    const presets = {
      'fx-reverb': {
        ctrl: 'reverbController',
        defaults: { reverbEnabled: false, reverbMix: 0, reverbDecay: 2.4, reverbPreDelayMs: 15, reverbHighpassHz: 200, reverbLowpassHz: 7000 },
        sliders: { reverbDecaySlider: 2.4, reverbPreDelaySlider: 15, reverbHighpassSlider: 200, reverbLowpassSlider: 7000 }
      },
      'fx-bass': {
        ctrl: 'bassBoostController',
        defaults: { bassEnabled: false, bassBoost: 0, bassFreqHz: 100, bassQ: 0.7, bassCompDb: -2, bassDrive: 20 },
        sliders: { bassFreqSlider: 100, bassQSlider: 0.7, bassCompSlider: -2, bassDriveSlider: 20 }
      },
      'fx-delay': {
        ctrl: 'delayController',
        defaults: { delayEnabled: false, delayMix: 0, delayTimeMs: 280, delayFeedback: 35, delayFilterHz: 4500, delayHighpassHz: 220, delayPingPong: 35 },
        sliders: { delayTimeSlider: 280, delayFeedbackSlider: 35, delayFilterSlider: 4500, delayHighpassSlider: 220, delayPingPongSlider: 35 }
      },
      'fx-overdrive': {
        ctrl: 'overdriveController',
        defaults: { overdriveEnabled: false, overdriveMix: 0, overdriveMode: 'tape', overdriveHighpassHz: 160, overdriveToneHz: 5500, overdriveCompDb: -2 },
        sliders: { overdriveHighpassSlider: 160, overdriveToneSlider: 5500, overdriveCompSlider: -2 }
      }
    };

    const preset = presets[winId];
    if (!preset) {
      return;
    }
    const defKeys = Object.keys(preset.defaults);
    for (let i = 0; i < defKeys.length; i += 1) {
      state[defKeys[i]] = preset.defaults[defKeys[i]];
    }
    const sliderIds = Object.keys(preset.sliders);
    for (let i = 0; i < sliderIds.length; i += 1) {
      const el = document.getElementById(sliderIds[i]);
      if (el) {
        el.value = String(preset.sliders[sliderIds[i]]);
        if (typeof ui.syncSliderFill === 'function') {
          ui.syncSliderFill(el, 'steps');
        }
      }
    }
    if (ui[preset.ctrl]) {
      ui[preset.ctrl].syncValue(0);
    }
    syncActiveChainPatch(preset.defaults);
    ui.setStatus('Efecto restaurado a sus valores iniciales :D', false);
  }

  /* Restaura todos los efectos avanzados de audio a 0% */
  function resetAdvancedControls() {
    const ids = ['fx-reverb', 'fx-bass', 'fx-delay', 'fx-overdrive'];
    for (let i = 0; i < ids.length; i += 1) {
      resetSingleEffect(ids[i]);
    }
  }

  /* Cede el hilo de UI para actualizar el progreso y detectar cancelación */
  function yieldToBrowser() {
    return new Promise(function (resolve) {
      if (!document.hidden && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(function () {
          resolve();
        });
      } else {
        window.setTimeout(resolve, 16);
      }
    });
  }

  /* Escribe una cadena ASCII en un DataView para construir la cabecera WAV */
  function writeAscii(view, offset, text) {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  }

  /* Exporta el AudioBuffer procesado (velocidad y reverb opcional) a .WAV PCM 16-bit */
  async function exportWav() {
    const state = window.NC.state;
    const ui = window.NC.ui;

    if (!state.audioBuffer) {
      ui.setStatus('Primero sube una canción para poder guardarla en .WAV, bro :P', true);
      return;
    }

    let cancelled = false;
    ui.openModal(
      'Guardando tu Nightcore (.WAV)',
      'Paso 1/3: Preparando tu canción...',
      'Alistando todo a velocidad ' + state.playbackRate.toFixed(2) + 'x :D',
      function () {
        cancelled = true;
        ui.failModal('Guardado cancelado', 'Paraste la descarga a tiempo, bro. Todo limpio y sin dramas ;)');
        ui.setStatus('Cancelaste el guardado del .WAV sin problema ;)', false);
      }
    );

    let offlineEffects = null;
    let offlineSource = null;

    try {
      const sourceBuffer = state.audioBuffer;
      const rate = state.playbackRate;
      const channels = Math.min(2, Math.max(1, sourceBuffer.numberOfChannels));
      const sampleRate = sourceBuffer.sampleRate;
      const useEffects = hasAnyAudioEffect(state);
      const tailSeconds = useEffects ? computeExportTailSeconds(state) : 0;
      const tailFrames = tailSeconds > 0 ? Math.ceil(sampleRate * tailSeconds) : 0;
      const outFrames = Math.max(1, Math.ceil(sourceBuffer.length / rate) + tailFrames);
      const totalByteLength = 44 + outFrames * channels * 2;

      if (totalByteLength > MAX_WAV_BYTES) {
        throw new Error('¡Esa canción quedaría gigante al guardarla! XDDD Prueba con un tema más corto para que no falle la descarga.');
      }

      const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!OfflineCtx) {
        throw new Error('Tu navegador no permite guardar canciones desde aquí x_x Prueba abriendo la página en Chrome, Edge o Firefox recientes.');
      }

      const offlineCtx = new OfflineCtx(channels, outFrames, sampleRate);
      offlineSource = offlineCtx.createBufferSource();
      offlineSource.buffer = sourceBuffer;
      offlineSource.playbackRate.value = rate;

      if (useEffects) {
        offlineEffects = connectAudioEffects(offlineCtx, offlineSource, state);
        offlineEffects.outputNode.connect(offlineCtx.destination);
      } else {
        offlineSource.connect(offlineCtx.destination);
      }

      offlineSource.start(0);

      const modeLabel = state.audioMode === 'slowed_reverb' ? 'Slowed + Reverb' : 'Nightcore';
      ui.updateModal(
        'Paso 2/3: Aplicando el toque ' + modeLabel + '...',
        25,
        'Procesando tu temazo a ' + rate.toFixed(2) + 'x' + (useEffects ? ' con tus efectos de audio' : '') + ' :3'
      );
      await yieldToBrowser();
      if (cancelled) {
        return;
      }

      const renderedBuffer = await offlineCtx.startRendering();
      if (cancelled) {
        return;
      }

      if (offlineEffects) {
        offlineEffects.dispose();
        offlineEffects = null;
      }

      ui.updateModal('Paso 3/3: Armando tu archivo .WAV...', 50, 'Ya casi está listo para bajar a tu PC...');
      const finalFrames = renderedBuffer.length;
      const finalDataBytes = finalFrames * channels * 2;
      const wavBuffer = new ArrayBuffer(44 + finalDataBytes);
      const view = new DataView(wavBuffer);

      writeAscii(view, 0, 'RIFF');
      view.setUint32(4, 36 + finalDataBytes, true);
      writeAscii(view, 8, 'WAVE');
      writeAscii(view, 12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, channels, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * channels * 2, true);
      view.setUint16(32, channels * 2, true);
      view.setUint16(34, 16, true);
      writeAscii(view, 36, 'data');
      view.setUint32(40, finalDataBytes, true);

      const channelData = [];
      for (let ch = 0; ch < channels; ch += 1) {
        channelData.push(renderedBuffer.getChannelData(ch));
      }

      const chunkSize = 262144;
      let byteOffset = 44;

      for (let start = 0; start < finalFrames; start += chunkSize) {
        if (cancelled) {
          return;
        }
        const end = Math.min(finalFrames, start + chunkSize);
        for (let i = start; i < end; i += 1) {
          for (let ch = 0; ch < channels; ch += 1) {
            const sample = Math.max(-1, Math.min(1, channelData[ch][i]));
            const intSample = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
            view.setInt16(byteOffset, intSample, true);
            byteOffset += 2;
          }
        }
        const pct = 50 + Math.round((end / finalFrames) * 50);
        ui.updateModal('Paso 3/3: Armando tu archivo .WAV...', pct, 'Dejando tu canción lista (' + pct + '%)... ¡aguanta un toque!');
        await yieldToBrowser();
      }

      if (cancelled) {
        return;
      }

      const wavBlob = new Blob([wavBuffer], { type: 'audio/wav' });
      const rawName = document.getElementById('wavFileNameInput') ? document.getElementById('wavFileNameInput').value : '';
      const cleanName = ui.sanitizeFileName(rawName, 'nightcore - mi cancion') + '.wav';
      const downloadUrl = URL.createObjectURL(wavBlob);

      window.NC.resources.registerTempObjectUrl(downloadUrl, 15000);

      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = cleanName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      ui.finishModal('¡Listo crack! \\(^o^)/', 'Tu canción "' + cleanName + '" ya se está descargando. ¡A disfrutar ese temazo! :D');
      ui.setStatus('¡Temazo "' + cleanName + '" descargado con éxito! :D', false);
    } catch (err) {
      if (!cancelled) {
        const friendlyErr = err && err.message ? err.message : 'Algo salió mal mientras armábamos la canción. Prueba con otra pista o vuelve a intentarlo.';
        ui.failModal('Uy, no se pudo guardar x_x', friendlyErr);
        ui.setStatus('No pudimos guardar el .WAV x_x ' + friendlyErr, true);
      }
    } finally {
      if (offlineEffects) {
        offlineEffects.dispose();
        offlineEffects = null;
      }
      if (offlineSource) {
        try {
          offlineSource.disconnect();
        } catch (err) {
          console.warn('Offline source ya desconectado:', err);
        }
        offlineSource = null;
      }
    }
  }

  window.NC.getActiveAudioEngine = getActiveEngineSnapshot;

  window.NC.audio = {
    ensureAudioContext: ensureAudioContext,
    validateAndDecodeAudioFile: validateAndDecodeAudioFile,
    connectAudioEffects: connectAudioEffects,
    hasAnyAudioEffect: hasAnyAudioEffect,
    getActiveEngineSnapshot: getActiveEngineSnapshot,
    loadAudioFile: loadAudioFile,
    restoreSuggestedWavName: restoreSuggestedWavName,
    play: play,
    pause: pause,
    stop: stop,
    setRate: setRate,
    setAudioMode: setAudioMode,
    setVolume: setVolume,
    toggleMute: toggleMute,
    setReverbMix: setReverbMix,
    setBassBoost: setBassBoost,
    setDelayMix: setDelayMix,
    setOverdriveMix: setOverdriveMix,
    setEffectEnabled: setEffectEnabled,
    setEffectParam: setEffectParam,
    resetSingleEffect: resetSingleEffect,
    resetAdvancedControls: resetAdvancedControls,
    exportWav: exportWav,
    updateAudioUi: updateAudioUi
  };
})();
