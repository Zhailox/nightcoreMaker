/* Apartado experimental de video: hardware, canvas reactivo, efectos y MediaRecorder */
(function () {
  window.NC = window.NC || {};

  const QUALITY_MAP = {
    '480p': { width: 854, height: 480, bitrate: 1500000 },
    '720p': { width: 1280, height: 720, bitrate: 3000000 },
    '1080p': { width: 1920, height: 1080, bitrate: 5500000 }
  };

  const MAX_VIDEO_WARN_SECONDS = 600;
  const MAX_VIDEO_LIMIT_SECONDS = 1800;
  const freqBins = new Uint8Array(128);
  const TITLE_FONT_MAP = {
    trebuchet: '"Trebuchet MS", Verdana, sans-serif',
    impact: 'Impact, "Arial Black", sans-serif',
    pixel: '"Lucida Console", "Courier New", monospace',
    comic: '"Comic Sans MS", cursive, sans-serif',
    georgia: 'Georgia, "Times New Roman", serif'
  };

  let processedBgCanvas = null;
  let lastBgImageRef = null;
  let lastBgBrightness = 100;
  let lastBgContrast = 100;
  let lastBgCanvasW = 0;
  let lastBgCanvasH = 0;
  let cachedVignetteGrad = null;
  let cachedVignetteW = 0;
  let cachedVignetteH = 0;
  let cachedVignetteStrength = -1;
  let cachedScanlinePattern = null;
  let lastHardwareHintMessage = '';

  let previewRafId = null;
  let previewSource = null;
  let previewEffects = null;
  let previewAnalyser = null;
  let previewGain = null;

  let recordRafId = null;
  let recordIntervalId = null;
  let recordProgressTimerId = null;
  let activeRecorder = null;
  let activeRecordStream = null;
  let activeRecordSource = null;
  let activeRecordEffects = null;
  let activeRecordAnalyser = null;
  let activeRecordMonitorGain = null;
  let activeRecordDest = null;

  /* Aplica la calidad elegida al select y a la resolución real del canvas */
  function applyQualitySelection(qualityKey, updateSelectEl) {
    const spec = QUALITY_MAP[qualityKey] || QUALITY_MAP['720p'];
    const normalizedKey = QUALITY_MAP[qualityKey] ? qualityKey : '720p';
    window.NC.state.videoQuality = normalizedKey;

    const selectEl = document.getElementById('videoQualitySelect');
    if (updateSelectEl && selectEl) {
      selectEl.value = normalizedKey;
    }

    const canvas = document.getElementById('videoCanvas');
    if (canvas && (canvas.width !== spec.width || canvas.height !== spec.height)) {
      canvas.width = spec.width;
      canvas.height = spec.height;
    }

    updateImageQualityHint();
    drawFrame(previewAnalyser || activeRecordAnalyser || null);
  }

  /* Actualiza hardwareHint comparando la calidad elegida con la resolución de la imagen */
  function updateImageQualityHint() {
    const state = window.NC.state;
    const hintEl = document.getElementById('hardwareHint');
    if (!hintEl) {
      return;
    }
    const baseMsg = lastHardwareHintMessage || hintEl.textContent || '';
    const img = state.selectedImage;
    const spec = QUALITY_MAP[state.videoQuality] || QUALITY_MAP['720p'];
    if (!img) {
      if (lastHardwareHintMessage) {
        hintEl.textContent = lastHardwareHintMessage;
      }
      return;
    }
    const imgW = Number(img.naturalWidth || img.width) || 0;
    const imgH = Number(img.naturalHeight || img.height) || 0;
    if (imgW <= 0 || imgH <= 0) {
      return;
    }
    let imgNote = '';
    if (imgW < spec.width || imgH < spec.height) {
      imgNote = ' | Ojo: tu imagen (' + imgW + 'x' + imgH + ') es menor a ' + state.videoQuality + ' (' + spec.width + 'x' + spec.height + ').';
    } else if (imgW >= 1920 && imgH >= 1080 && state.videoQuality !== '1080p') {
      imgNote = ' | Tip: tu imagen (' + imgW + 'x' + imgH + ') da de sobra para 1080p si quieres más nitidez.';
    } else {
      imgNote = ' | Imagen (' + imgW + 'x' + imgH + ') ideal para ' + state.videoQuality + ' :D';
    }
    hintEl.textContent = baseMsg + imgNote;
  }

  /* Detecta memoria y núcleos del equipo para recomendar 480p, 720p o 1080p */
  function detectHardwareQuality(memOverride, coresOverride) {
    let mem = null;
    let cores = null;

    if (memOverride !== undefined) {
      mem = typeof memOverride === 'number' && Number.isFinite(memOverride) ? memOverride : null;
    } else {
      try {
        mem = typeof navigator.deviceMemory === 'number' && Number.isFinite(navigator.deviceMemory)
          ? navigator.deviceMemory
          : null;
      } catch (err) {
        mem = null;
      }
    }

    if (coresOverride !== undefined) {
      cores = typeof coresOverride === 'number' && Number.isFinite(coresOverride) ? coresOverride : null;
    } else {
      try {
        cores = typeof navigator.hardwareConcurrency === 'number' && Number.isFinite(navigator.hardwareConcurrency)
          ? navigator.hardwareConcurrency
          : null;
      } catch (err) {
        cores = null;
      }
    }

    let recommended = '720p';
    let message = '';

    if (mem === null && cores === null) {
      recommended = '720p';
      message = 'No pudimos adivinar la potencia de tu PC, así que te dejamos 720p que va de lujo casi siempre :D Si notas tirones, bájalo a 480p.';
    } else if ((mem !== null && mem <= 4) || (cores !== null && cores <= 4)) {
      recommended = '480p';
      message = 'buen cacharro bro, pero no se vaya a morir hoy XDDD — Te dejamos 480p estilo clásico para que vaya suavecito (puedes cambiarlo arriba si te animas).';
    } else if (cores !== null && cores >= 8 && (mem === null || mem >= 8)) {
      recommended = '1080p';
      message = '¡Tremenda nave tienes bro! :D Te pusimos 1080p para que el video salga bien nítido.';
    } else {
      recommended = '720p';
      message = 'Tu PC se ve bastante bien bro :D Te dejamos 720p para que grabe fluido y con buena calidad.';
    }

    lastHardwareHintMessage = message;
    applyQualitySelection(recommended, true);
    updateImageQualityHint();

    return {
      recommended: recommended,
      message: message
    };
  }

  /* Obtiene el snapshot del motor de audio activo mediante el hook global */
  function readActiveEngineHook() {
    if (typeof window.NC.getActiveAudioEngine === 'function') {
      return window.NC.getActiveAudioEngine();
    }
    if (window.NC.audio && typeof window.NC.audio.getActiveEngineSnapshot === 'function') {
      return window.NC.audio.getActiveEngineSnapshot();
    }
    return null;
  }

  /* Resuelve AudioBuffer, velocidad, modo y efectos FX para el video usando el hook del motor */
  function resolveVideoAudioTrack() {
    const state = window.NC.state;
    const snap = readActiveEngineHook();
    const canReuseEngine = Boolean(snap && snap.isOpen && state.videoAudioMode === 'reuse');

    if (!canReuseEngine) {
      return {
        fromEngine: false,
        engine: null,
        audioMode: 'nightcore',
        buffer: state.videoCustomBuffer,
        rate: 1.0,
        useEngineFx: false,
        hasActiveFx: false,
        fxParams: null,
        label: state.videoCustomName
          ? state.videoCustomName + ' (audio propio a 1.00x)'
          : 'Ningún audio propio subido todavía'
      };
    }

    const applyEngineProcessing = Boolean(state.videoUseTab1Rate);
    const effectiveRate = applyEngineProcessing ? snap.rate : 1.0;
    const hasFx = Boolean(applyEngineProcessing && snap.hasEffects);
    const fxSuffix = hasFx ? ' + FX: ' + snap.activeFxNames.join(', ') : '';
    const detailText = applyEngineProcessing
      ? snap.title + ' a ' + effectiveRate.toFixed(2) + 'x' + fxSuffix
      : 'original 1.00x desde ' + snap.title;

    return {
      fromEngine: true,
      engine: snap.engine,
      audioMode: applyEngineProcessing ? snap.audioMode : 'nightcore',
      buffer: snap.buffer,
      rate: effectiveRate,
      useEngineFx: applyEngineProcessing,
      hasActiveFx: hasFx,
      fxParams: snap.fxParams,
      label: snap.buffer
        ? snap.fileName + ' (' + detailText + ')'
        : 'Referenciando ' + snap.title + ' (ninguna pista cargada todavía)'
    };
  }

  /* Actualiza el resumen visible de la pista de audio elegida para el video */
  function refreshAudioSummary() {
    const infoEl = document.getElementById('videoAudioInfo');
    if (!infoEl) {
      return;
    }
    const track = resolveVideoAudioTrack();
    infoEl.textContent = track.label;
  }

  /* Bloquea o reactiva la referencia al motor de audio según si hay un motor abierto */
  function syncEngineReferenceUi() {
    const state = window.NC.state;
    const snap = readActiveEngineHook();
    const engineOpen = Boolean(snap && snap.isOpen);

    const reuseRadio = document.getElementById('videoSourceReuseRadio');
    const customRadio = document.getElementById('videoSourceCustomRadio');
    const reuseLabel = document.getElementById('videoSourceReuseLabel');
    const reuseText = document.getElementById('videoSourceReuseText');
    const useFxCheck = document.getElementById('videoUseTab1Rate');
    const useFxLabel = document.getElementById('videoUseEngineFxLabel');
    const lockHint = document.getElementById('videoEngineLockHint');
    const customRow = document.getElementById('videoCustomAudioRow');

    if (!engineOpen) {
      if (state.videoAudioMode === 'reuse') {
        state.videoForcedCustomByLock = true;
        state.videoAudioMode = 'custom';
        if (state.isVideoPreviewing) {
          stopPreview();
        }
      }
      if (reuseRadio) {
        reuseRadio.disabled = true;
        reuseRadio.checked = false;
      }
      if (customRadio) {
        customRadio.checked = true;
      }
      if (reuseLabel) {
        reuseLabel.classList.add('w2k-disabled-option');
      }
      if (reuseText) {
        reuseText.textContent = 'Usar motor activo (ninguno abierto)';
      }
      if (useFxCheck) {
        useFxCheck.disabled = true;
      }
      if (useFxLabel) {
        useFxLabel.classList.add('w2k-disabled-option');
      }
      if (lockHint) {
        lockHint.hidden = false;
      }
      if (customRow) {
        customRow.hidden = false;
      }
    } else {
      if (reuseRadio) {
        reuseRadio.disabled = false;
      }
      if (reuseLabel) {
        reuseLabel.classList.remove('w2k-disabled-option');
      }
      if (reuseText) {
        reuseText.textContent = 'Usar motor activo (' + snap.title + ')';
      }
      if (lockHint) {
        lockHint.hidden = true;
      }

      if (state.videoForcedCustomByLock) {
        state.videoForcedCustomByLock = false;
        state.videoAudioMode = 'reuse';
      }

      const isReuseSelected = state.videoAudioMode === 'reuse';
      if (reuseRadio) {
        reuseRadio.checked = isReuseSelected;
      }
      if (customRadio) {
        customRadio.checked = !isReuseSelected;
      }
      if (customRow) {
        customRow.hidden = isReuseSelected;
      }
      if (useFxCheck) {
        useFxCheck.disabled = !isReuseSelected;
      }
      if (useFxLabel) {
        useFxLabel.classList.toggle('w2k-disabled-option', !isReuseSelected);
      }

      if (state.isVideoPreviewing && isReuseSelected) {
        if (previewSource) {
          previewSource.playbackRate.value = state.videoUseTab1Rate ? snap.rate : 1.0;
        }
        if (previewEffects && state.videoUseTab1Rate && snap.fxParams && typeof previewEffects.updateParams === 'function') {
          previewEffects.updateParams(snap.fxParams, false);
        }
      }
    }

    refreshAudioSummary();
    syncSuggestedVideoName(false);
  }

  /* Prellena el nombre sugerido según el motor activo respetando ediciones manuales */
  function syncSuggestedVideoName(forceReset) {
    const state = window.NC.state;
    const ui = window.NC.ui;
    const inputEl = document.getElementById('videoFileNameInput');

    if (forceReset) {
      state.videoNameEdited = false;
    }
    if (!inputEl || state.videoNameEdited) {
      return;
    }

    const snap = readActiveEngineHook();
    const canReuseEngine = Boolean(snap && snap.isOpen && state.videoAudioMode === 'reuse');
    const sourceName = canReuseEngine ? snap.fileName : state.videoCustomName;
    const effectiveMode = (canReuseEngine && state.videoUseTab1Rate) ? snap.audioMode : 'nightcore';
    if (sourceName) {
      inputEl.value = ui.buildNightcoreOutputName(sourceName, effectiveMode);
    } else if (forceReset) {
      inputEl.value = ui.buildNightcoreOutputName('', effectiveMode);
    }

    if (forceReset) {
      ui.setStatus('Nombre del video restaurado al formato sugerido :D', false);
    }
    drawFrame(previewAnalyser || activeRecordAnalyser || null);
  }

  /* Decodifica un audio personalizado subido directamente en Video.exe */
  async function loadCustomVideoAudio(file) {
    const state = window.NC.state;
    const ui = window.NC.ui;

    if (!window.NC.audio || typeof window.NC.audio.validateAndDecodeAudioFile !== 'function') {
      ui.setStatus('Falta cargar el reproductor de canciones para preparar esta pista x_x', true);
      return;
    }

    ui.setStatus('Cargando esa canción para el video, aguanta un seg...', false);
    try {
      const result = await window.NC.audio.validateAndDecodeAudioFile(file);
      state.videoCustomBuffer = result.buffer;
      state.videoCustomName = file.name;
      refreshAudioSummary();
      syncSuggestedVideoName(false);
      ui.setStatus('¡Canción "' + file.name + '" lista para el video! :D', false);
    } catch (err) {
      ui.setStatus(err.message || 'No pudimos cargar esa canción para el video x_x Prueba con otro archivo.', true);
    }
  }

  /* Actualiza las etiquetas numéricas de los controles avanzados de video */
  function updateVideoAdvancedUi() {
    const state = window.NC.state;
    const barsEl = document.getElementById('barCountValue');
    const fxEl = document.getElementById('fxIntensityValue');
    const briEl = document.getElementById('brightnessValue');
    const conEl = document.getElementById('contrastValue');
    const vigEl = document.getElementById('vignetteValue');

    if (barsEl) {
      barsEl.textContent = Math.round(state.videoBarCount) + ' barras';
    }
    if (fxEl) {
      fxEl.textContent = Math.round(state.videoFxIntensity) + '%';
    }
    if (briEl) {
      briEl.textContent = Math.round(state.videoBrightness) + '%';
    }
    if (conEl) {
      conEl.textContent = Math.round(state.videoContrast) + '%';
    }
    if (vigEl) {
      vigEl.textContent = Math.round(state.videoVignette) + '%';
    }
  }

  /* Pre-renderiza brillo y contraste ajustados al tamaño del canvas actual */
  function rebuildProcessedBackground() {
    const state = window.NC.state;
    const img = state.selectedImage;
    const canvas = document.getElementById('videoCanvas');
    const canvasW = canvas ? canvas.width : 1280;
    const canvasH = canvas ? canvas.height : 720;

    lastBgImageRef = img;
    lastBgBrightness = state.videoBrightness;
    lastBgContrast = state.videoContrast;
    lastBgCanvasW = canvasW;
    lastBgCanvasH = canvasH;

    if (!img || (state.videoBrightness === 100 && state.videoContrast === 100)) {
      processedBgCanvas = null;
      updateImageQualityHint();
      return;
    }

    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    if (!naturalW || !naturalH) {
      processedBgCanvas = null;
      return;
    }

    const coverScale = Math.max(canvasW / naturalW, canvasH / naturalH);
    const scale = Math.min(1, coverScale);
    const targetW = Math.max(1, Math.round(naturalW * scale));
    const targetH = Math.max(1, Math.round(naturalH * scale));

    try {
      if (!processedBgCanvas) {
        processedBgCanvas = document.createElement('canvas');
      }
      processedBgCanvas.width = targetW;
      processedBgCanvas.height = targetH;
      const offCtx = processedBgCanvas.getContext('2d');
      offCtx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in offCtx) {
        offCtx.imageSmoothingQuality = 'high';
      }
      offCtx.filter = 'brightness(' + state.videoBrightness + '%) contrast(' + state.videoContrast + '%)';
      offCtx.drawImage(img, 0, 0, targetW, targetH);
      offCtx.filter = 'none';
      updateImageQualityHint();
    } catch (err) {
      console.warn('No se pudo preprocesar brillo/contraste:', err);
      processedBgCanvas = null;
    }
  }

  /* Actualiza un ajuste visual avanzado de video y redibuja el canvas */
  function setVisualSetting(settingName, rawVal) {
    const state = window.NC.state;

    if (settingName === 'titleFont') {
      state.videoTitleFont = TITLE_FONT_MAP[rawVal] ? rawVal : 'trebuchet';
      drawFrame(previewAnalyser || activeRecordAnalyser || null);
      return;
    }
    if (settingName === 'titleColor') {
      if (typeof rawVal === 'string' && /^#[0-9a-fA-F]{6}$/.test(rawVal)) {
        state.videoTitleColor = rawVal;
        drawFrame(previewAnalyser || activeRecordAnalyser || null);
      }
      return;
    }
    if (settingName === 'titlePos') {
      const allowedPos = ['top-left', 'top-center', 'top-right', 'center', 'bottom-left', 'bottom-center', 'bottom-right', 'hidden'];
      state.videoTitlePos = allowedPos.indexOf(rawVal) !== -1 ? rawVal : 'top-left';
      drawFrame(previewAnalyser || activeRecordAnalyser || null);
      return;
    }
    if (settingName === 'vizStyle') {
      const allowedStyles = ['bars', 'wave', 'both', 'mirror', 'sides', 'radial', 'none'];
      state.videoVizStyle = allowedStyles.indexOf(rawVal) !== -1 ? rawVal : 'bars';
      drawFrame(previewAnalyser || activeRecordAnalyser || null);
      return;
    }
    if (settingName === 'beatPulse') {
      state.videoBeatPulse = Boolean(rawVal);
      drawFrame(previewAnalyser || activeRecordAnalyser || null);
      return;
    }
    if (settingName === 'scanlines') {
      state.videoRetroScanlines = Boolean(rawVal);
      drawFrame(previewAnalyser || activeRecordAnalyser || null);
      return;
    }

    const num = Math.round(Number(rawVal));
    if (!Number.isFinite(num)) {
      return;
    }

    if (settingName === 'barCount') {
      state.videoBarCount = Math.min(64, Math.max(16, num));
    } else if (settingName === 'intensity') {
      state.videoFxIntensity = Math.min(200, Math.max(0, num));
    } else if (settingName === 'brightness') {
      state.videoBrightness = Math.min(150, Math.max(50, num));
      rebuildProcessedBackground();
    } else if (settingName === 'contrast') {
      state.videoContrast = Math.min(150, Math.max(50, num));
      rebuildProcessedBackground();
    } else if (settingName === 'vignette') {
      state.videoVignette = Math.min(100, Math.max(0, num));
    }

    updateVideoAdvancedUi();
    drawFrame(previewAnalyser || activeRecordAnalyser || null);
  }

  /* Restaura los controles avanzados de video a valores ligeros por defecto */
  function resetAdvancedControls() {
    const state = window.NC.state;
    const ui = window.NC.ui;

    state.videoBarCount = 32;
    state.videoTitleFont = 'trebuchet';
    state.videoTitleColor = '#ffffff';
    state.videoTitlePos = 'top-left';
    state.videoVizStyle = 'bars';
    state.videoBeatPulse = true;
    state.videoRetroScanlines = false;
    state.videoFxIntensity = 100;
    state.videoBrightness = 100;
    state.videoContrast = 100;
    state.videoVignette = 0;
    state.videoPreferredMime = 'auto';

    if (ui.barCountController) {
      ui.barCountController.syncValue(32);
    }
    if (ui.fxIntensityController) {
      ui.fxIntensityController.syncValue(100);
    }
    if (ui.brightnessController) {
      ui.brightnessController.syncValue(100);
    }
    if (ui.contrastController) {
      ui.contrastController.syncValue(100);
    }
    if (ui.vignetteController) {
      ui.vignetteController.syncValue(0);
    }

    const fontSelect = document.getElementById('titleFontSelect');
    if (fontSelect) {
      fontSelect.value = 'trebuchet';
    }
    const colorInput = document.getElementById('titleColorInput');
    if (colorInput) {
      colorInput.value = '#ffffff';
    }
    const titlePosSelect = document.getElementById('titlePosSelect');
    if (titlePosSelect) {
      titlePosSelect.value = 'top-left';
    }
    const vizSelect = document.getElementById('vizStyleSelect');
    if (vizSelect) {
      vizSelect.value = 'bars';
    }
    const pulseCheck = document.getElementById('fxBeatPulseCheck');
    if (pulseCheck) {
      pulseCheck.checked = true;
    }
    const scanCheck = document.getElementById('fxScanlinesCheck');
    if (scanCheck) {
      scanCheck.checked = false;
    }
    const formatSelect = document.getElementById('videoFormatSelect');
    if (formatSelect) {
      formatSelect.value = 'auto';
    }

    rebuildProcessedBackground();
    updateVideoAdvancedUi();
    drawFrame(previewAnalyser || activeRecordAnalyser || null);
    ui.setStatus('Controles avanzados restaurados :D', false);
  }

  /* Devuelve la lista ordenada de formatos y códecs soportados por MediaRecorder */
function getSupportedVideoFormats() {
  if (typeof window.MediaRecorder === 'undefined' || typeof window.MediaRecorder.isTypeSupported !== 'function') {
    return [];
  }

  const candidates = [
    { mime: 'video/webm;codecs=av01.0.05M.08,opus', label: 'Video .WEBM/AV1 (Maxima calidad/compresion - Requiere equipo moderno)' },
    { mime: 'video/webm;codecs=vp9,opus', label: 'Video .WEBM/VP9 (Alta calidad para equipos modernos)' },
    { mime: 'video/webm;codecs=vp09.00.10.08,opus', label: 'Video .WEBM/VP9 (Alta calidad para equipos modernos)' },
    { mime: 'video/webm;codecs=vp8,opus', label: 'Video .WEBM/VP8 (codec Ligero para Equipos modestos)' },
    { mime: 'video/webm', label: 'Video .WEBM (Estándar)' },
    { mime: 'video/mp4;codecs=avc1,mp4a', label: 'Video .MP4/AVC (Compatibilidad universal)' },
    { mime: 'video/mp4', label: 'Video .MP4 (Estándar)' }
  ];

  const supported = [];
  for (let i = 0; i < candidates.length; i += 1) {
    try {
      if (window.MediaRecorder.isTypeSupported(candidates[i].mime)) {
        const alreadyHasVP9 = candidates[i].mime.includes('vp') && supported.some(s => s.label === candidates[i].label);
        if (!alreadyHasVP9) {
          supported.push(candidates[i]);
        }
      }
    } catch (err) {
      console.warn('Error consultando isTypeSupported:', err);
    }
  }
  return supported;
}

/* Obtener compatibilidad con decodificación por Hardware */
async function getSupportedVideoDecoding() {
  if (!('mediaCapabilities' in navigator) || typeof navigator.mediaCapabilities.decodingInfo !== 'function') {
    return 'vp8';
  }

  const supportAV1 = {
    type: 'file',
    video: { contentType: 'video/mp4; codecs="av01.0.08M.08"', width: 1920, height: 1080, bitrate: 5500000, framerate: 60 }
  };
  const supportVP9 = {
    type: 'file',
    video: { contentType: 'video/mp4; codecs="vp09.00.10.08"', width: 1920, height: 1080, bitrate: 5500000, framerate: 60 }
  };

  try {
    const [sav, svp] = await Promise.all([
      navigator.mediaCapabilities.decodingInfo(supportAV1),
      navigator.mediaCapabilities.decodingInfo(supportVP9)
    ]);

    const hasHardwareAV1 = sav.supported && sav.powerEfficient;
    const hasHardwareVP9 = svp.supported && svp.powerEfficient;

    if (hasHardwareAV1) {
      return 'av01';
    } else if (hasHardwareVP9) {
      return 'vp';
    } else {
      return 'vp8';
    }
  } catch (err) {
    console.warn('Error verificando decodificación por hardware:', err);
    return 'vp8';
  }
}

/* Inicializa el selector de formatos nativos y la nota explicativa de compatibilidad */
async function initSupportedVideoFormats() {
  const selectEl = document.getElementById('videoFormatSelect');
  const hintEl = document.getElementById('videoFormatHint');
  const supported = getSupportedVideoFormats();
  const preferredCodec = await getSupportedVideoDecoding();

  if (selectEl) {
    selectEl.innerHTML = '';
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';

    if (supported.length > 0) {
      const bf = supported.find(item => item.mime.includes(preferredCodec)) || supported[0];
      autoOpt.textContent = 'Automático (' + bf.label + ')';
      autoOpt.dataset.resolvedMime = bf.mime;
    } else {
      autoOpt.textContent = 'Este navegador no puede grabar video todavía';
    }

    selectEl.appendChild(autoOpt);

    for (let i = 0; i < supported.length; i += 1) {
      const opt = document.createElement('option');
      opt.value = supported[i].mime;
      opt.textContent = supported[i].label;
      selectEl.appendChild(opt);
    }
    selectEl.value = 'auto';
  }

  if (hintEl) {
    if (supported.length === 0) {
      hintEl.textContent = 'Uy bro, este navegador no permite grabar videos directamente x_x Prueba abriendo la página en Chrome o Edge recientes.';
    } else {
      const hasMp4 = supported.some(function (item) {
        return item.mime.indexOf('mp4') !== -1;
      });
      hintEl.textContent = hasMp4
        ? 'Tip: Guardamos directo en .WEBM por defecto (o .MP4 si lo eliges arriba) sin conversiones pesadas, así tu PC va ligerito y no se congela :D'
        : 'Tip: Tu video se guarda directo en .WEBM para que tu PC vaya fresquito y sin trabarse con conversiones pesadas :D Lo puedes ver en VLC, en el navegador o subirlo directo a YouTube.';
    }
  }
}


  /* Guarda el formato preferido elegido entre los códecs nativos soportados */
  function setPreferredMime(mimeValue) {
    window.NC.state.videoPreferredMime = mimeValue || 'auto';
  }

  /* Busca el códec nativo elegido o el primero disponible priorizando WebM */
  function pickSupportedVideoMime() {
    const supported = getSupportedVideoFormats();
    if (supported.length === 0) {
      return '';
    }
    const preferred = window.NC.state.videoPreferredMime;
    if (preferred && preferred !== 'auto') {
      const match = supported.find(function (item) {
        return item.mime === preferred;
      });
      if (match) {
        return match.mime;
      }
    }
    return supported[0].mime;
  }

  /* Dibuja el fondo en modo cover dentro del canvas con suavizado alto y pulso por graves */
  function drawBackgroundCover(ctx, canvas, imgSource, scaleFactor) {
    const imgW = imgSource.naturalWidth || imgSource.width;
    const imgH = imgSource.naturalHeight || imgSource.height;
    if (!imgW || !imgH) {
      return;
    }
    const baseScale = Math.max(canvas.width / imgW, canvas.height / imgH) * scaleFactor;
    const drawW = imgW * baseScale;
    const drawH = imgH * baseScale;
    const drawX = (canvas.width - drawW) / 2;
    const drawY = (canvas.height - drawH) / 2;
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = 'high';
    }
    ctx.drawImage(imgSource, drawX, drawY, drawW, drawH);
  }

  /* Dibuja la viñeta suave reutilizando un gradiente cacheado por resolución */
  function drawVignette(ctx, canvas, amountPercent) {
    if (amountPercent <= 0) {
      return;
    }
    if (!cachedVignetteGrad || cachedVignetteW !== canvas.width || cachedVignetteH !== canvas.height) {
      const cx = canvas.width / 2;
      const cy = canvas.height / 2;
      const outerR = Math.hypot(cx, cy);
      const grad = ctx.createRadialGradient(cx, cy, outerR * 0.35, cx, cy, outerR);
      grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0.85)');
      cachedVignetteGrad = grad;
      cachedVignetteW = canvas.width;
      cachedVignetteH = canvas.height;
    }
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, amountPercent / 100));
    ctx.fillStyle = cachedVignetteGrad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  /* Devuelve la pila tipográfica segura elegida para el título del video */
  function getTitleFontStack(fontKey) {
    return TITLE_FONT_MAP[fontKey] || TITLE_FONT_MAP.trebuchet;
  }

  /* Elige borde oscuro o claro según el brillo del color elegido para máxima legibilidad */
  function resolveContrastOutlineColor(hexColor) {
    if (typeof hexColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hexColor)) {
      return '#140924';
    }
    const r = parseInt(hexColor.slice(1, 3), 16);
    const g = parseInt(hexColor.slice(3, 5), 16);
    const b = parseInt(hexColor.slice(5, 7), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum < 0.28 ? '#f3eaff' : '#140924';
  }

  /* Aplica rayitas de tele retro con un patrón diminuto cacheado en una sola pasada */
  function drawScanlinesOverlay(ctx, canvas, fxFactor) {
    if (!window.NC.state.videoRetroScanlines || fxFactor <= 0) {
      return;
    }
    if (!cachedScanlinePattern) {
      const patCanvas = document.createElement('canvas');
      patCanvas.width = 4;
      patCanvas.height = 4;
      const patCtx = patCanvas.getContext('2d');
      patCtx.fillStyle = 'rgba(20, 9, 36, 0.55)';
      patCtx.fillRect(0, 2, 4, 2);
      cachedScanlinePattern = ctx.createPattern(patCanvas, 'repeat');
    }
    if (!cachedScanlinePattern) {
      return;
    }
    ctx.save();
    ctx.globalAlpha = Math.min(0.55, 0.26 * Math.max(0.5, fxFactor));
    ctx.fillStyle = cachedScanlinePattern;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  /* Obtiene la energía normalizada de una barra interpolando sobre las frecuencias activas */
  function sampleBarEnergy(barIndex, totalBars) {
    const maxBin = 56;
    const pos = totalBars > 1 ? (barIndex / (totalBars - 1)) * maxBin : 0;
    const idx0 = Math.min(maxBin, Math.floor(pos));
    const idx1 = Math.min(maxBin, idx0 + 1);
    const frac = pos - idx0;
    return ((freqBins[idx0] * (1 - frac)) + (freqBins[idx1] * frac)) / 255;
  }

  /* Dibuja barras, onda, espejo, laterales o radial sobre el fondo limpio sin shadowBlur */
  function drawVisualizer(ctx, canvas, fxFactor) {
    const state = window.NC.state;
    const style = state.videoVizStyle || 'bars';
    if (style === 'none' || fxFactor <= 0) {
      return;
    }

    const barCount = Math.min(64, Math.max(16, Math.round(state.videoBarCount || 32)));
    const marginX = canvas.width * 0.07;
    const usableW = canvas.width - marginX * 2;
    const slotW = usableW / barCount;
    const barW = Math.max(2, slotW * 0.66);
    const baseY = canvas.height * 0.94;
    const maxBarH = canvas.height * 0.24 * fxFactor;
    const mainColor = state.videoTitleColor || '#ffffff';
    const outlineColor = resolveContrastOutlineColor(mainColor);
    const shadowShift = Math.max(1, Math.round(canvas.height * 0.003));

    ctx.save();
    if (style === 'bars' || style === 'both') {
      ctx.globalAlpha = style === 'both' ? 0.80 : 0.92;
      for (let i = 0; i < barCount; i += 1) {
        const val = sampleBarEnergy(i, barCount);
        const barH = Math.max(4, Math.min(canvas.height * 0.44, val * maxBarH));
        const x = marginX + i * slotW + (slotW - barW) * 0.5;
        const y = baseY - barH;
        ctx.fillStyle = outlineColor;
        ctx.fillRect(x + shadowShift, y + shadowShift, barW, barH);
        ctx.fillStyle = mainColor;
        ctx.fillRect(x, y, barW, barH);
      }
    }

    if (style === 'mirror') {
      const centerY = canvas.height * 0.53;
      ctx.globalAlpha = 0.90;
      for (let i = 0; i < barCount; i += 1) {
        const val = sampleBarEnergy(i, barCount);
        const halfH = Math.max(3, Math.min(canvas.height * 0.22, val * maxBarH * 0.9));
        const x = marginX + i * slotW + (slotW - barW) * 0.5;
        const y = centerY - halfH;
        ctx.fillStyle = outlineColor;
        ctx.fillRect(x + shadowShift, y + shadowShift, barW, halfH * 2);
        ctx.fillStyle = mainColor;
        ctx.fillRect(x, y, barW, halfH * 2);
      }
    }

    if (style === 'sides') {
      const marginY = canvas.height * 0.14;
      const usableH = canvas.height * 0.76;
      const slotH = usableH / barCount;
      const sideBarH = Math.max(2, slotH * 0.65);
      const maxSideW = canvas.width * 0.16 * fxFactor;
      ctx.globalAlpha = 0.90;
      for (let i = 0; i < barCount; i += 1) {
        const val = sampleBarEnergy(i, barCount);
        const len = Math.max(4, Math.min(canvas.width * 0.26, val * maxSideW));
        const y = marginY + i * slotH + (slotH - sideBarH) * 0.5;
        ctx.fillStyle = outlineColor;
        ctx.fillRect(shadowShift, y + shadowShift, len, sideBarH);
        ctx.fillRect(canvas.width - len + shadowShift, y + shadowShift, len, sideBarH);
        ctx.fillStyle = mainColor;
        ctx.fillRect(0, y, len, sideBarH);
        ctx.fillRect(canvas.width - len, y, len, sideBarH);
      }
    }

    if (style === 'radial') {
      const cx = canvas.width * 0.5;
      const cy = canvas.height * 0.52;
      const baseR = Math.min(canvas.width, canvas.height) * 0.16;
      const maxRadialLen = baseR * 1.15 * fxFactor;
      const radialW = Math.max(3, (2 * Math.PI * baseR / barCount) * 0.58);
      ctx.globalAlpha = 0.92;
      for (let i = 0; i < barCount; i += 1) {
        const val = sampleBarEnergy(i, barCount);
        const len = Math.max(4, Math.min(baseR * 1.35, val * maxRadialLen));
        const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        ctx.fillStyle = outlineColor;
        ctx.fillRect(baseR + shadowShift, -radialW * 0.5 + shadowShift, len, radialW);
        ctx.fillStyle = mainColor;
        ctx.fillRect(baseR, -radialW * 0.5, len, radialW);
        ctx.restore();
      }
    }

    if (style === 'wave' || style === 'both') {
      ctx.globalAlpha = 0.96;
      ctx.beginPath();
      for (let i = 0; i < barCount; i += 1) {
        const val = sampleBarEnergy(i, barCount);
        const barH = Math.max(4, Math.min(canvas.height * 0.44, val * maxBarH));
        const px = marginX + i * slotW + slotW * 0.5;
        const py = baseY - barH;
        if (i === 0) {
          ctx.moveTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(5, Math.round(canvas.height * 0.009));
      ctx.strokeStyle = outlineColor;
      ctx.stroke();
      ctx.lineWidth = Math.max(2, Math.round(canvas.height * 0.0045));
      ctx.strokeStyle = style === 'both' ? '#2ef2b8' : mainColor;
      ctx.stroke();
    }
    ctx.restore();
  }

  /* Dibuja el título en la posición elegida con contorno y sombra limpia */
  function drawVideoTitle(ctx, canvas) {
    const state = window.NC.state;
    const pos = state.videoTitlePos || 'top-left';
    if (pos === 'hidden') {
      return;
    }

    const nameInput = document.getElementById('videoFileNameInput');
    const customTitle = nameInput && typeof nameInput.value === 'string' ? nameInput.value.trim() : '';
    const track = resolveVideoAudioTrack();
    const titleText = customTitle !== '' ? customTitle : track.label;

    const fontSize = Math.max(22, Math.round(canvas.height * 0.052));
    const fontStack = getTitleFontStack(state.videoTitleFont);
    const titleColor = state.videoTitleColor || '#ffffff';
    const outlineColor = resolveContrastOutlineColor(titleColor);
    const maxW = Math.round(canvas.width * 0.90);
    const shadowOffset = Math.max(2, Math.round(fontSize * 0.07));

    let x = Math.round(canvas.width * 0.05);
    let textAlign = 'left';
    if (pos === 'top-center' || pos === 'center' || pos === 'bottom-center') {
      x = Math.round(canvas.width * 0.50);
      textAlign = 'center';
    } else if (pos === 'top-right' || pos === 'bottom-right') {
      x = Math.round(canvas.width * 0.95);
      textAlign = 'right';
    }

    let y = Math.round(canvas.height * 0.095);
    let textBaseline = 'alphabetic';
    if (pos === 'center') {
      y = Math.round(canvas.height * 0.50);
      textBaseline = 'middle';
    } else if (pos.indexOf('bottom-') === 0) {
      y = Math.round(canvas.height * 0.92);
    }

    ctx.save();
    ctx.font = 'bold ' + fontSize + 'px ' + fontStack;
    ctx.textAlign = textAlign;
    ctx.textBaseline = textBaseline;
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    ctx.fillStyle = outlineColor;
    ctx.fillText(titleText, x + shadowOffset, y + shadowOffset, maxW);

    ctx.lineWidth = Math.max(4, Math.round(fontSize * 0.16));
    ctx.strokeStyle = outlineColor;
    ctx.strokeText(titleText, x, y, maxW);

    ctx.fillStyle = titleColor;
    ctx.fillText(titleText, x, y, maxW);
    ctx.restore();
  }

  /* Dibuja un fotograma limpio con fondo, efectos retro opcionales, barras/onda y título */
  function drawFrame(analyserNode) {
    const canvas = document.getElementById('videoCanvas');
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    const state = window.NC.state;
    if (
      state.selectedImage !== lastBgImageRef ||
      state.videoBrightness !== lastBgBrightness ||
      state.videoContrast !== lastBgContrast ||
      canvas.width !== lastBgCanvasW ||
      canvas.height !== lastBgCanvasH
    ) {
      rebuildProcessedBackground();
    }

    let bassEnergy = 0;
    if (analyserNode) {
      analyserNode.getByteFrequencyData(freqBins);
      let bassSum = 0;
      for (let i = 0; i < 10; i += 1) {
        bassSum += freqBins[i];
      }
      bassEnergy = bassSum / (10 * 255);
    } else {
      freqBins.fill(0);
    }

    const fxFactor = Math.max(0, Math.min(2, state.videoFxIntensity / 100));
    const pulseScale = state.videoBeatPulse ? (1 + bassEnergy * 0.045 * fxFactor) : 1;

    ctx.fillStyle = '#111118';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const drawSource = processedBgCanvas || state.selectedImage;
    if (drawSource) {
      try {
        drawBackgroundCover(ctx, canvas, drawSource, pulseScale);
      } catch (err) {
        ctx.fillStyle = '#222233';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    } else {
      ctx.fillStyle = '#e0e0e0';
      ctx.font = Math.max(16, Math.round(canvas.height * 0.04)) + 'px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Elige un fondo de Wallhaven arriba o sube una imagen de tu PC :D', canvas.width / 2, canvas.height / 2);
    }

    drawVignette(ctx, canvas, state.videoVignette);
    drawScanlinesOverlay(ctx, canvas, fxFactor);
    drawVisualizer(ctx, canvas, fxFactor);
    drawVideoTitle(ctx, canvas);
  }

  /* Detiene la vista previa de video y libera sus nodos y timers */
  function stopPreview() {
    if (previewRafId !== null) {
      window.cancelAnimationFrame(previewRafId);
      previewRafId = null;
    }
    if (previewEffects) {
      previewEffects.dispose();
      previewEffects = null;
    }
    if (previewSource) {
      previewSource.onended = null;
      try {
        previewSource.stop();
      } catch (err) {
        if (err && err.name !== 'InvalidStateError') {
          console.warn('Error deteniendo preview source:', err);
        }
      }
      try {
        previewSource.disconnect();
      } catch (err) {
        if (err && err.name !== 'InvalidAccessError') {
          console.warn('Error desconectando preview source:', err);
        }
      }
      previewSource = null;
    }
    if (previewAnalyser) {
      try {
        previewAnalyser.disconnect();
      } catch (err) {
        console.warn('Preview analyser ya desconectado:', err);
      }
      previewAnalyser = null;
    }
    if (previewGain) {
      try {
        previewGain.disconnect();
      } catch (err) {
        console.warn('Preview gain ya desconectado:', err);
      }
      previewGain = null;
    }
    window.NC.state.isVideoPreviewing = false;
    drawFrame(null);
  }

  /* Inicia la vista previa en vivo en canvas sincronizada con el audio y efectos elegidos */
  async function startPreview() {
    const state = window.NC.state;
    const ui = window.NC.ui;

    if (state.isRecordingVideo) {
      ui.setStatus('Ya estamos grabando un video ahora mismo, bro ;) Espera a que termine o cancélalo primero.', true);
      return;
    }

    const track = resolveVideoAudioTrack();
    if (!track.buffer) {
      ui.setStatus(
        track.fromEngine
          ? 'Sube primero una canción en ' + (track.engine ? track.engine.title : 'el motor activo') + ' para ver la vista previa :D'
          : 'Sube primero un archivo de audio propio para el video :D',
        true
      );
      return;
    }

    if (state.isPlaying && window.NC.audio && typeof window.NC.audio.stop === 'function') {
      window.NC.audio.stop(true);
    }
    stopPreview();

    try {
      const ctx = await window.NC.audio.ensureAudioContext();
      const source = ctx.createBufferSource();
      source.buffer = track.buffer;
      source.playbackRate.value = track.rate;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;

      const gain = ctx.createGain();
      gain.gain.value = state.isMuted ? 0 : Math.max(0, Math.min(1, state.volume / 100));

      let effects = null;
      if (track.useEngineFx && track.fxParams && typeof window.NC.audio.connectAudioEffects === 'function') {
        effects = window.NC.audio.connectAudioEffects(ctx, source, track.fxParams);
        effects.outputNode.connect(analyser);
      } else {
        source.connect(analyser);
      }

      analyser.connect(gain);
      gain.connect(ctx.destination);

      previewSource = source;
      previewEffects = effects;
      previewAnalyser = analyser;
      previewGain = gain;
      state.isVideoPreviewing = true;

      source.onended = function () {
        if (previewSource === source) {
          stopPreview();
          ui.setStatus('Vista previa finalizada :D', false);
        }
      };

      const renderLoop = function () {
        if (!state.isVideoPreviewing) {
          return;
        }
        drawFrame(analyser);
        previewRafId = window.requestAnimationFrame(renderLoop);
      };

      source.start(0);
      previewRafId = window.requestAnimationFrame(renderLoop);
      ui.setStatus('¡Vista previa en marcha a ' + track.rate.toFixed(2) + 'x! Mira cómo se mueve con el ritmo :D', false);
    } catch (err) {
      stopPreview();
      ui.setStatus('Uy, no pudimos arrancar la vista previa x_x Prueba otra vez o elige otra canción.', true);
    }
  }

  /* Limpia nodos, streams y timers usados durante la grabación experimental */
  function cleanupRecordingResources() {
    if (recordRafId !== null) {
      window.cancelAnimationFrame(recordRafId);
      recordRafId = null;
    }
    if (recordIntervalId !== null) {
      window.clearInterval(recordIntervalId);
      recordIntervalId = null;
    }
    if (recordProgressTimerId !== null) {
      window.clearInterval(recordProgressTimerId);
      recordProgressTimerId = null;
    }
    if (activeRecordEffects) {
      activeRecordEffects.dispose();
      activeRecordEffects = null;
    }
    if (activeRecordSource) {
      activeRecordSource.onended = null;
      try {
        activeRecordSource.stop();
      } catch (err) {
        if (err && err.name !== 'InvalidStateError') {
          console.warn('Error deteniendo record source:', err);
        }
      }
      try {
        activeRecordSource.disconnect();
      } catch (err) {
        if (err && err.name !== 'InvalidAccessError') {
          console.warn('Error desconectando record source:', err);
        }
      }
      activeRecordSource = null;
    }
    if (activeRecordAnalyser) {
      try {
        activeRecordAnalyser.disconnect();
      } catch (err) {
        console.warn('Record analyser ya desconectado:', err);
      }
      activeRecordAnalyser = null;
    }
    if (activeRecordMonitorGain) {
      try {
        activeRecordMonitorGain.disconnect();
      } catch (err) {
        console.warn('Record monitor gain ya desconectado:', err);
      }
      activeRecordMonitorGain = null;
    }
    if (activeRecordDest) {
      try {
        activeRecordDest.disconnect();
      } catch (err) {
        console.warn('Record dest ya desconectado:', err);
      }
      activeRecordDest = null;
    }
    if (activeRecordStream) {
      const tracks = activeRecordStream.getTracks();
      for (let i = 0; i < tracks.length; i += 1) {
        try {
          tracks[i].stop();
        } catch (err) {
          console.warn('No se pudo detener track:', err);
        }
      }
      activeRecordStream = null;
    }
    activeRecorder = null;
    window.NC.state.isRecordingVideo = false;
    drawFrame(null);
  }

  /* Graba el canvas y el audio en tiempo real usando MediaRecorder con progreso y cancelación */
  async function exportVideo() {
    const state = window.NC.state;
    const ui = window.NC.ui;

    if (state.isRecordingVideo) {
      return;
    }

    if (state.isPlaying && window.NC.audio && typeof window.NC.audio.stop === 'function') {
      window.NC.audio.stop(true);
    }
    stopPreview();

    const track = resolveVideoAudioTrack();
    if (!track.buffer) {
      ui.setStatus('Primero sube una canción en el motor de audio activo o en Video.exe para armar tu video, bro :P', true);
      return;
    }

    if (!state.selectedImage) {
      ui.setStatus('Elige primero un fondo de Wallhaven o sube una imagen desde tu PC para el video :D', true);
      return;
    }

    if (state.canvasTainted) {
      ui.setStatus('El navegador no nos deja grabar el video con esa imagen de internet x_x Prueba con otro fondo de la galería o sube una imagen guardada en tu PC.', true);
      return;
    }

    const canvas = document.getElementById('videoCanvas');
    if (!canvas || typeof canvas.captureStream !== 'function') {
      ui.setStatus('Tu navegador no permite grabar videos desde aquí x_x Prueba abriendo la página en Chrome o Edge actualizados.', true);
      return;
    }

    drawFrame(null);
    try {
      const testCtx = canvas.getContext('2d', { willReadFrequently: true });
      testCtx.getImageData(0, 0, 1, 1);
    } catch (err) {
      state.canvasTainted = true;
      ui.setStatus('El navegador no nos deja grabar el video con esa imagen de internet x_x Prueba con otro fondo de la galería o sube una imagen guardada en tu PC.', true);
      return;
    }

    if (typeof window.MediaRecorder === 'undefined') {
      ui.setStatus('Tu navegador no permite grabar videos desde aquí x_x Prueba abriendo la página en Chrome o Edge actualizados.', true);
      return;
    }

    const mimeType = pickSupportedVideoMime();
    if (!mimeType) {
      ui.setStatus('Tu navegador no permite guardar video en ningún formato compatible x_x Prueba en Chrome o Edge actualizados.', true);
      return;
    }

    const adjustedDuration = track.buffer.duration / track.rate;
    if (adjustedDuration > MAX_VIDEO_LIMIT_SECONDS) {
      ui.setStatus('¡Esa canción dura más de media hora, bro! XDDD Como el video se graba mientras suena, prueba con un tema más corto para que no se congele la página.', true);
      return;
    }

    let cancelled = false;
    let chunks = [];

    ui.openModal(
      'Grabando tu Video bro',
      'Paso 1/3: Preparando la imagen y la música...',
      adjustedDuration > MAX_VIDEO_WARN_SECONDS
        ? 'Ojo bro, el video se graba en tiempo real y dura más de 10 minutos, ¡paciencia!'
        : 'Dejando todo listo en calidad ' + state.videoQuality + ' :D',
      function () {
        cancelled = true;
        chunks = [];
        if (activeRecorder && activeRecorder.state !== 'inactive') {
          try {
            activeRecorder.stop();
          } catch (err) {
            console.warn('Error deteniendo grabadora al cancelar:', err);
          }
        }
        cleanupRecordingResources();
        ui.failModal('Grabación cancelada', 'Paraste la grabación sin problema, bro. No se descargó nada ;)');
        ui.setStatus('Grabación de video cancelada sin drama ;)', false);
      }
    );

    try {
      const ctx = await window.NC.audio.ensureAudioContext();
      if (cancelled) {
        return;
      }

      const source = ctx.createBufferSource();
      source.buffer = track.buffer;
      source.playbackRate.value = track.rate;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;

      const dest = ctx.createMediaStreamDestination();
      const monitorGain = ctx.createGain();
      monitorGain.gain.value = state.isMuted ? 0 : Math.max(0, Math.min(1, state.volume / 100));

      let effects = null;
      if (track.hasActiveFx && track.fxParams && typeof window.NC.audio.connectAudioEffects === 'function') {
        effects = window.NC.audio.connectAudioEffects(ctx, source, track.fxParams);
        effects.outputNode.connect(analyser);
      } else {
        source.connect(analyser);
      }

      analyser.connect(dest);
      analyser.connect(monitorGain);
      monitorGain.connect(ctx.destination);

      const canvasStream = canvas.captureStream(30);
      const combinedTracks = canvasStream.getVideoTracks().concat(dest.stream.getAudioTracks());
      const combinedStream = new MediaStream(combinedTracks);

      const qualitySpec = QUALITY_MAP[state.videoQuality] || QUALITY_MAP['720p'];
      const recorderOptions = {
        mimeType: mimeType,
        videoBitsPerSecond: qualitySpec.bitrate
      };

      let recorder;
      try {
        recorder = new MediaRecorder(combinedStream, recorderOptions);
      } catch (err) {
        recorder = new MediaRecorder(combinedStream);
      }

      activeRecorder = recorder;
      activeRecordStream = combinedStream;
      activeRecordSource = source;
      activeRecordEffects = effects;
      activeRecordAnalyser = analyser;
      activeRecordMonitorGain = monitorGain;
      activeRecordDest = dest;
      state.isRecordingVideo = true;

      recorder.ondataavailable = function (ev) {
        if (!cancelled && ev.data && ev.data.size > 0) {
          chunks.push(ev.data);
        }
      };

      recorder.onerror = function (ev) {
        if (cancelled) {
          return;
        }
        cleanupRecordingResources();
        ui.failModal('Uy, se cortó la grabación x_x', 'Tu PC o el navegador se atoraron grabando. Prueba bajando la calidad a 480p o usando otra imagen.');
        ui.setStatus('Uy, se cortó la grabación x_x Prueba bajando la calidad a 480p.', true);
      };

      recorder.onstop = function () {
        if (cancelled) {
          chunks = [];
          cleanupRecordingResources();
          return;
        }

        ui.updateModal('Paso 3/3: Terminando tu archivo de video...', 95, 'Dándole los últimos retoques para descargarlo a tu PC...');
        const ext = mimeType.indexOf('mp4') !== -1 ? '.mp4' : '.webm';
        const outputBlob = new Blob(chunks, { type: mimeType });
        chunks = [];
        cleanupRecordingResources();

        if (outputBlob.size <= 0) {
          ui.failModal('El video salió vacío x_x', 'No se alcanzó a guardar nada. Prueba bajando la calidad a 480p o eligiendo otra imagen.');
          ui.setStatus('El video salió vacío x_x Prueba en 480p.', true);
          return;
        }

        const rawName = document.getElementById('videoFileNameInput') ? document.getElementById('videoFileNameInput').value : '';
        const cleanName = ui.sanitizeFileName(rawName, 'nightcore - mi cancion') + ext;
        const downloadUrl = URL.createObjectURL(outputBlob);

        window.NC.resources.registerTempObjectUrl(downloadUrl, 15000);

        const link = document.createElement('a');
        link.href = downloadUrl;
        link.download = cleanName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);

        ui.finishModal('¡Video listo crack! \\(^o^)/', 'Ya se está descargando "' + cleanName + '". ¡Directo pa YouTube como en 2009! :D');
        ui.setStatus('¡Video "' + cleanName + '" descargado con éxito! :D', false);
      };

      const startedAtMs = Date.now();
      const totalDurationFormatted = ui.formatTime(adjustedDuration);

      const renderLoop = function () {
        if (!state.isRecordingVideo || cancelled) {
          return;
        }
        drawFrame(analyser);
        recordRafId = window.requestAnimationFrame(renderLoop);
      };

      source.onended = function () {
        if (cancelled) {
          return;
        }
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch (err) {
            console.warn('Error cerrando MediaRecorder al finalizar audio:', err);
          }
        }
      };

      ui.updateModal('Paso 2/3: Grabando mientras suena tu temazo...', 5, '00:00 / ' + totalDurationFormatted);
      recorder.start(500);
      source.start(0);

      recordIntervalId = window.setInterval(function () {
        if (document.hidden && state.isRecordingVideo && !cancelled) {
          drawFrame(analyser);
        }
      }, 33);

      recordProgressTimerId = window.setInterval(function () {
        if (!state.isRecordingVideo || cancelled) {
          return;
        }
        const elapsedSec = (Date.now() - startedAtMs) / 1000;
        const pct = Math.min(90, Math.max(5, Math.round((elapsedSec / adjustedDuration) * 90)));
        ui.updateModal(
          'Paso 2/3: Grabando mientras suena tu temazo...',
          pct,
          ui.formatTime(Math.min(elapsedSec, adjustedDuration)) + ' / ' + totalDurationFormatted + ' (' + state.videoQuality + ') — ¡aguanta que va quedando épico!'
        );
      }, 250);

      recordRafId = window.requestAnimationFrame(renderLoop);
    } catch (err) {
      if (!cancelled) {
        cleanupRecordingResources();
        ui.failModal('Uy, no pudimos empezar a grabar x_x', 'Algo salió mal preparando el video. Prueba bajando la calidad a 480p o usando otra imagen.');
        ui.setStatus('No pudimos empezar la grabación x_x Prueba en 480p o con otra imagen.', true);
      }
    }
  }

  window.NC.video = {
    applyQualitySelection: applyQualitySelection,
    detectHardwareQuality: detectHardwareQuality,
    updateImageQualityHint: updateImageQualityHint,
    loadCustomVideoAudio: loadCustomVideoAudio,
    refreshAudioSummary: refreshAudioSummary,
    syncEngineReferenceUi: syncEngineReferenceUi,
    syncSuggestedVideoName: syncSuggestedVideoName,
    setVisualSetting: setVisualSetting,
    resetAdvancedControls: resetAdvancedControls,
    initSupportedVideoFormats: initSupportedVideoFormats,
    setPreferredMime: setPreferredMime,
    drawFrame: drawFrame,
    startPreview: startPreview,
    stopPreview: stopPreview,
    exportVideo: exportVideo
  };
})();
