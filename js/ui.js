/* Utilidades de interfaz, sliders duales, modal y enlace de eventos */
(function () {
  window.NC = window.NC || {};

  const CHIBI_POSES = ['idle', 'listening', 'happy', 'thinking', 'warn', 'shy'];
  const BUBBLE_AUTO_HIDE_MS = 4500;
  const missingSpriteUrls = new Set();

  let activeCancelHandler = null;
  let modalLocked = false;
  let spriteFallbackQueue = [];
  let bubbleHideTimerId = null;

  /* Formatea segundos en mm:ss validando valores no finitos o negativos */
  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) {
      return '00:00';
    }
    const whole = Math.floor(seconds);
    const mins = Math.floor(whole / 60);
    const secs = whole % 60;
    return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }

  /* Limpia caracteres no válidos en nombres de archivo para descarga */
  function sanitizeFileName(rawName, fallback) {
    const base = typeof rawName === 'string' ? rawName : '';
    const cleaned = base
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\.+$/g, '')
      .trim();
    return cleaned !== '' ? cleaned : fallback;
  }

  /* Construye el nombre sugerido "nightcore - [nombre de la cancion]" limpiando extensión y caracteres raros */
  function buildNightcoreOutputName(rawTrackFileName) {
    if (typeof rawTrackFileName !== 'string' || rawTrackFileName.trim() === '') {
      return 'nightcore - mi cancion';
    }
    const withoutExt = rawTrackFileName.replace(/\.[^/.]+$/, '');
    const prefixRegex = new RegExp('^nightcore\\s*-\\s*', 'i');
    const cleanTitle = withoutExt
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(prefixRegex, '')
      .trim();
    if (cleanTitle === '') {
      return 'nightcore - mi cancion';
    }
    return sanitizeFileName('nightcore - ' + cleanTitle, 'nightcore - mi cancion');
  }

  /* Convierte una palabra o frase en letras animadas con la clase fx-wave */
  function initWaveElement(el) {
    if (!el || el.getAttribute('data-wave-ready') === 'true') {
      return;
    }
    const rawText = el.textContent || '';
    if (rawText === '') {
      return;
    }
    const frag = document.createDocumentFragment();
    let charIndex = 0;
    for (let i = 0; i < rawText.length; i += 1) {
      const ch = rawText.charAt(i);
      if (/\s/.test(ch)) {
        frag.appendChild(document.createTextNode(ch));
      } else {
        const letter = document.createElement('span');
        letter.className = 'fx-wave-char';
        letter.style.setProperty('--char-i', String(charIndex));
        letter.textContent = ch;
        frag.appendChild(letter);
        charIndex += 1;
      }
    }
    el.textContent = '';
    el.appendChild(frag);
    el.setAttribute('data-wave-ready', 'true');
  }

  /* Inicializa las palabras marcadas con fx-wave dentro del documento o un bloque */
  function initPageTextAnimations(root) {
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    const waveNodes = scope.querySelectorAll('.fx-wave');
    for (let i = 0; i < waveNodes.length; i += 1) {
      initWaveElement(waveNodes[i]);
    }
  }

  /* Renderiza el mensaje del globo aplicando fx-wave y fx-rainbow a palabras clave */
  function renderBubbleMessageWithFx(boxEl, fullText) {
    boxEl.textContent = '';
    const text = typeof fullText === 'string' ? fullText : '';
    const fxRegex = new RegExp('(SHINE!!!!|Nightcore|temazo|Bienvenido|Sonando|Cargando|ritmo|W2K|cacharro)', 'gi');
    const frag = document.createDocumentFragment();
    let lastIdx = 0;
    let match = fxRegex.exec(text);

    while (match !== null) {
      if (match.index > lastIdx) {
        frag.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
      }
      const token = match[0];
      const lower = token.toLowerCase();
      const span = document.createElement('span');
      if (lower === 'shine!!!!' || lower === 'nightcore' || lower === 'temazo') {
        span.className = 'fx-rainbow';
        span.textContent = token;
      } else {
        span.className = 'fx-wave';
        span.textContent = token;
        initWaveElement(span);
      }
      frag.appendChild(span);
      lastIdx = fxRegex.lastIndex;
      match = fxRegex.exec(text);
    }

    if (lastIdx < text.length) {
      frag.appendChild(document.createTextNode(text.slice(lastIdx)));
    }
    boxEl.appendChild(frag);
  }

  /* Construye la cadena de rutas ligeras y respaldos automáticos para la chibi */
  function buildSpriteCandidates(poseOrPath) {
    if (typeof poseOrPath !== 'string' || poseOrPath.trim() === '') {
      return [];
    }
    const trimmed = poseOrPath.trim();
    const pathRegex = new RegExp('^assets/chibi/chibi-([a-z]+)\\.(?:png|webp)$', 'i');
    const pathMatch = pathRegex.exec(trimmed);
    let pose = '';

    if (CHIBI_POSES.indexOf(trimmed) !== -1) {
      pose = trimmed;
    } else if (pathMatch && CHIBI_POSES.indexOf(pathMatch[1].toLowerCase()) !== -1) {
      pose = pathMatch[1].toLowerCase();
    }

    const rawCandidates = [];
    if (pose !== '') {
      rawCandidates.push('assets/chibi/chibi-' + pose + '.webp');
      rawCandidates.push('assets/chibi/chibi-' + pose + '.png');
      if (pose !== 'idle') {
        rawCandidates.push('assets/chibi/chibi-idle.webp');
        rawCandidates.push('assets/chibi/chibi-idle.png');
      }
    } else {
      rawCandidates.push(trimmed);
      rawCandidates.push('assets/chibi/chibi-idle.webp');
      rawCandidates.push('assets/chibi/chibi-idle.png');
    }

    const filtered = [];
    for (let i = 0; i < rawCandidates.length; i += 1) {
      const candidate = rawCandidates[i];
      if (!missingSpriteUrls.has(candidate) && filtered.indexOf(candidate) === -1) {
        filtered.push(candidate);
      }
    }
    return filtered;
  }

  /* Determina la expresión y una de las 6 poses de la mascota chibi según el evento */
  function resolveChibiMoodAndPose(message, isError, poseHint) {
    if (typeof poseHint === 'string' && CHIBI_POSES.indexOf(poseHint) !== -1) {
      return {
        mood: isError || poseHint === 'warn' ? 'alert' : (poseHint === 'idle' ? 'normal' : poseHint),
        pose: poseHint
      };
    }

    const text = typeof message === 'string' ? message : '';
    if (isError || text.indexOf('buen cacharro bro') !== -1) {
      return { mood: 'alert', pose: 'warn' };
    }
    if (text.indexOf('Sonando a') !== -1 || text.indexOf('Vista previa en marcha') !== -1) {
      return { mood: 'listening', pose: 'listening' };
    }
    if (
      text.indexOf('Cargando') !== -1 ||
      text.indexOf('Trayendo fondo') !== -1 ||
      text.indexOf('Buscando') !== -1 ||
      text.indexOf('Preparando') !== -1
    ) {
      return { mood: 'thinking', pose: 'thinking' };
    }
    if (
      text.indexOf('en pausa') !== -1 ||
      text.indexOf('detenida') !== -1 ||
      text.indexOf('Cancelaste') !== -1 ||
      text.indexOf('cancelada') !== -1 ||
      text.indexOf('paciencia') !== -1 ||
      text.indexOf('al vacío') !== -1
    ) {
      return { mood: 'shy', pose: 'shy' };
    }

    const happyTerms = [
      'SHINE!!!!',
      '¡Listo',
      '¡Temazo',
      '¡Fondo',
      '¡Imagen',
      '¡Canción',
      '¡Video',
      'Bienvenido',
      'descargado',
      'finalizada',
      'ordenad',
      'restaur'
    ];
    for (let i = 0; i < happyTerms.length; i += 1) {
      if (text.indexOf(happyTerms[i]) !== -1) {
        return { mood: 'happy', pose: 'happy' };
      }
    }
    return { mood: 'normal', pose: 'idle' };
  }

  /* Oculta el globo pixelado y devuelve a la chibi automáticamente a su pose idle */
  function hideBubbleAndReturnIdle() {
    bubbleHideTimerId = null;
    const bubble = document.getElementById('chibiBubble');
    const companion = document.getElementById('chibiCompanion');
    if (bubble) {
      bubble.hidden = true;
      bubble.setAttribute('data-error', 'false');
    }
    if (companion) {
      companion.setAttribute('data-mood', 'normal');
    }
    setChibiPose('idle');
  }

  /* Actualiza el globo pixelado, reinicia su temporizador y cambia la pose de la chibi */
  function setStatus(message, isError, poseHint) {
    const box = document.getElementById('statusBox');
    const bubble = document.getElementById('chibiBubble');
    const companion = document.getElementById('chibiCompanion');
    const info = resolveChibiMoodAndPose(message, isError, poseHint);
    const finalText = isError ? '[AVISO x_x] ' + message : message;

    if (bubbleHideTimerId !== null) {
      window.clearTimeout(bubbleHideTimerId);
      bubbleHideTimerId = null;
    }

    if (box) {
      renderBubbleMessageWithFx(box, finalText);
      box.setAttribute('data-error', isError ? 'true' : 'false');
    }
    if (bubble) {
      bubble.hidden = false;
      bubble.setAttribute('data-error', isError ? 'true' : 'false');
    }
    if (companion) {
      companion.setAttribute('data-mood', info.mood);
    }

    setChibiPose(info.pose);
    bubbleHideTimerId = window.setTimeout(hideBubbleAndReturnIdle, BUBBLE_AUTO_HIDE_MS);
  }

  /* Cambia la pose activa de la mascota chibi registrándola en el contenedor */
  function setChibiPose(pose) {
    const safePose = CHIBI_POSES.indexOf(pose) !== -1 ? pose : 'idle';
    const companion = document.getElementById('chibiCompanion');
    if (companion) {
      companion.setAttribute('data-pose', safePose);
    }
    setChibiSprite(safePose);
  }

  /* Asigna el sprite ligero de assets/chibi/ preparando la cadena de respaldo */
  function setChibiSprite(poseOrPath) {
    const sprite = document.getElementById('chibiSprite');
    const placeholder = document.getElementById('chibiPlaceholderLabel');
    if (!sprite) {
      return;
    }

    const candidates = buildSpriteCandidates(poseOrPath);
    if (candidates.length === 0) {
      spriteFallbackQueue = [];
      sprite.removeAttribute('src');
      sprite.hidden = true;
      if (placeholder) {
        placeholder.hidden = false;
      }
      return;
    }

    const primarySrc = candidates[0];
    spriteFallbackQueue = candidates.slice(1);
    if (sprite.getAttribute('src') !== primarySrc) {
      sprite.setAttribute('src', primarySrc);
    }
    sprite.hidden = false;
    if (placeholder) {
      placeholder.hidden = true;
    }
  }

  /* Verifica si un valor está alineado a un paso dado dentro de una tolerancia */
  function isAlignedToStep(value, min, step) {
    const stepsFromMin = (value - min) / step;
    return Math.abs(stepsFromMin - Math.round(stepsFromMin)) < 1e-6;
  }

  /* Crea un controlador de slider dual estilo VLC entre Pasos y Precisión */
  function createDualSliderController(config) {
    let mode = config.initialMode || 'steps';
    let needsSnapOnNextMove = false;

    /* Actualiza el porcentaje de relleno VLC y el modo visual en el input range */
    function updateVlcVisuals(val) {
      const span = config.max - config.min;
      const pct = span > 0 ? ((val - config.min) / span) * 100 : 0;
      const clampedPct = Math.min(100, Math.max(0, pct));
      config.inputEl.style.setProperty('--vlc-fill', clampedPct.toFixed(1) + '%');
      config.inputEl.setAttribute('data-slider-mode', mode);
    }

    /* Sincroniza el atributo step del input sin alterar el valor actual */
    function applyStepWithoutMutatingValue() {
      const currentVal = config.getValue();
      if (mode === 'precision') {
        needsSnapOnNextMove = false;
        config.inputEl.step = String(config.stepFine);
        config.inputEl.value = String(currentVal);
      } else if (isAlignedToStep(currentVal, config.min, config.stepCoarse)) {
        needsSnapOnNextMove = false;
        config.inputEl.step = String(config.stepCoarse);
        config.inputEl.value = String(currentVal);
      } else {
        needsSnapOnNextMove = true;
        config.inputEl.step = String(config.stepFine);
        config.inputEl.value = String(currentVal);
      }
      updateVlcVisuals(currentVal);
      if (config.modeLabelEl) {
        config.modeLabelEl.textContent = config.formatModeLabel(mode);
      }
    }

    /* Ajusta al escalón correspondiente en la dirección del movimiento del usuario */
    function snapValueByDirection(rawValue, prevValue) {
      const ratio = (rawValue - config.min) / config.stepCoarse;
      let snappedIndex;
      if (rawValue > prevValue) {
        snappedIndex = Math.ceil(ratio - 1e-6);
      } else if (rawValue < prevValue) {
        snappedIndex = Math.floor(ratio + 1e-6);
      } else {
        snappedIndex = Math.round(ratio);
      }
      const nextValue = config.min + snappedIndex * config.stepCoarse;
      const clamped = Math.min(config.max, Math.max(config.min, nextValue));
      return Number(clamped.toFixed(config.decimals));
    }

    config.inputEl.addEventListener('input', function () {
      const prevValue = config.getValue();
      let nextValue = Number(config.inputEl.value);
      if (!Number.isFinite(nextValue)) {
        return;
      }
      if (mode === 'steps' && needsSnapOnNextMove) {
        nextValue = snapValueByDirection(nextValue, prevValue);
        needsSnapOnNextMove = false;
        config.inputEl.step = String(config.stepCoarse);
        config.inputEl.value = String(nextValue);
      } else {
        nextValue = Number(nextValue.toFixed(config.decimals));
      }
      updateVlcVisuals(nextValue);
      config.onChange(nextValue);
    });

    config.modeBtnEl.addEventListener('click', function () {
      mode = mode === 'steps' ? 'precision' : 'steps';
      applyStepWithoutMutatingValue();
      if (typeof config.onModeChange === 'function') {
        config.onModeChange(mode);
      }
    });

    applyStepWithoutMutatingValue();

    return {
      syncValue: function (val) {
        if (mode === 'steps' && !isAlignedToStep(val, config.min, config.stepCoarse)) {
          needsSnapOnNextMove = true;
          config.inputEl.step = String(config.stepFine);
        } else if (mode === 'steps') {
          needsSnapOnNextMove = false;
          config.inputEl.step = String(config.stepCoarse);
        }
        config.inputEl.value = String(val);
        updateVlcVisuals(val);
      },
      getMode: function () {
        return mode;
      }
    };
  }

  /* Abre el modal pequeño de progreso paso a paso */
  function openModal(title, stepText, detailText, onCancel) {
    const dialog = document.getElementById('progressModal');
    const titleEl = document.getElementById('modalTitle');
    const stepEl = document.getElementById('modalStep');
    const progressEl = document.getElementById('modalProgress');
    const detailEl = document.getElementById('modalDetail');
    const cancelBtn = document.getElementById('modalCancelBtn');
    const closeBtn = document.getElementById('modalCloseBtn');

    if (!dialog) {
      return;
    }

    activeCancelHandler = typeof onCancel === 'function' ? onCancel : null;
    modalLocked = true;

    titleEl.textContent = title;
    stepEl.textContent = stepText;
    progressEl.value = 0;
    detailEl.textContent = detailText;
    cancelBtn.hidden = false;
    cancelBtn.disabled = false;
    closeBtn.hidden = true;
    closeBtn.disabled = true;

    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
        } catch (err) {
          dialog.setAttribute('open', 'open');
        }
      } else {
        dialog.setAttribute('open', 'open');
      }
    }
  }

  /* Actualiza paso, porcentaje y detalle dentro del modal abierto */
  function updateModal(stepText, percent, detailText) {
    const stepEl = document.getElementById('modalStep');
    const progressEl = document.getElementById('modalProgress');
    const detailEl = document.getElementById('modalDetail');
    if (stepEl && typeof stepText === 'string') {
      stepEl.textContent = stepText;
    }
    if (progressEl && typeof percent === 'number') {
      progressEl.value = Math.max(0, Math.min(100, percent));
    }
    if (detailEl && typeof detailText === 'string') {
      detailEl.textContent = detailText;
    }
  }

  /* Marca el modal como completado y habilita el cierre limpio */
  function finishModal(stepText, detailText) {
    const cancelBtn = document.getElementById('modalCancelBtn');
    const closeBtn = document.getElementById('modalCloseBtn');
    updateModal(stepText, 100, detailText);
    activeCancelHandler = null;
    modalLocked = false;
    if (cancelBtn) {
      cancelBtn.hidden = true;
    }
    if (closeBtn) {
      closeBtn.hidden = false;
      closeBtn.disabled = false;
    }
  }

  /* Muestra un error amigable en el modal y habilita el cierre */
  function failModal(stepText, detailText) {
    const cancelBtn = document.getElementById('modalCancelBtn');
    const closeBtn = document.getElementById('modalCloseBtn');
    updateModal(stepText, 0, detailText);
    activeCancelHandler = null;
    modalLocked = false;
    if (cancelBtn) {
      cancelBtn.hidden = true;
    }
    if (closeBtn) {
      closeBtn.hidden = false;
      closeBtn.disabled = false;
    }
  }

  /* Cierra el modal cuando la tarea ya terminó o fue cancelada */
  function closeModal() {
    const dialog = document.getElementById('progressModal');
    if (!dialog) {
      return;
    }
    if (typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  let workspaceSyncRafId = null;

  /* Devuelve el elemento DOM asociado a una ventana del escritorio */
  function getWindowElement(winId) {
    return document.getElementById(winId === 'video' ? 'tabVideo' : 'tabAudio');
  }

  /* Devuelve el botón del dispatcher asociado a una ventana */
  function getDispatcherButton(winId) {
    return document.getElementById(winId === 'video' ? 'btnTabVideo' : 'btnTabAudio');
  }

  /* Programa en un único rAF el recálculo de altura mínima del escritorio */
  function scheduleWorkspaceSync() {
    if (workspaceSyncRafId !== null) {
      return;
    }
    workspaceSyncRafId = window.requestAnimationFrame(function () {
      workspaceSyncRafId = null;
      const desk = document.getElementById('desktopWorkspace');
      if (!desk) {
        return;
      }
      if (window.innerWidth <= 900) {
        desk.style.minHeight = 'auto';
        return;
      }
      const ids = ['audio', 'video'];
      let maxBottom = 720;
      for (let i = 0; i < ids.length; i += 1) {
        const winEl = getWindowElement(ids[i]);
        const winState = window.NC.state.windows[ids[i]];
        if (winEl && !winEl.hidden && winState) {
          const bottom = winState.y + winEl.offsetHeight + 48;
          if (bottom > maxBottom) {
            maxBottom = bottom;
          }
        }
      }
      desk.style.minHeight = maxBottom + 'px';
    });
  }

  /* Mantiene posición y ancho de una ventana dentro de los límites del escritorio */
  function clampWindowToDesk(winId) {
    const desk = document.getElementById('desktopWorkspace');
    const winState = window.NC.state.windows[winId];
    if (!desk || !winState) {
      return;
    }
    const deskWidth = desk.clientWidth || window.innerWidth || 960;
    const minWidth = 360;
    const maxAllowedWidth = Math.max(minWidth, deskWidth - 16);

    if (winState.expanded) {
      winState.x = 8;
      winState.width = maxAllowedWidth;
    } else {
      winState.width = Math.min(maxAllowedWidth, Math.max(minWidth, winState.width || 720));
      const maxX = Math.max(8, deskWidth - winState.width - 8);
      winState.x = Math.min(maxX, Math.max(8, winState.x));
    }
    winState.y = Math.max(8, winState.y);
  }

  /* Aplica coordenadas y ancho mediante variables CSS para mover sin reflow */
  function applyWindowGeometry(winId) {
    const winEl = getWindowElement(winId);
    const winState = window.NC.state.windows[winId];
    if (!winEl || !winState) {
      return;
    }
    winEl.style.setProperty('--win-x', Math.round(winState.x) + 'px');
    winEl.style.setProperty('--win-y', Math.round(winState.y) + 'px');
    winEl.style.setProperty('--win-w', Math.round(winState.width) + 'px');
  }

  /* Sincroniza clases de foco, expandido y minimizado en ventanas y dispatcher */
  function syncDispatcherUi() {
    const state = window.NC.state;
    const ids = ['audio', 'video'];

    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const winEl = getWindowElement(id);
      const btnEl = getDispatcherButton(id);
      const expandBtn = document.querySelector('[data-win-expand="' + id + '"]');
      const winState = state.windows[id];
      const isMinimized = Boolean(winState && winState.minimized);
      const isFocused = !isMinimized && state.focusedWindow === id;

      if (winEl) {
        winEl.hidden = isMinimized;
        winEl.classList.toggle('is-focused', isFocused);
        winEl.classList.toggle('is-inactive', !isFocused);
      }
      if (btnEl) {
        btnEl.classList.toggle('is-focused', isFocused);
        btnEl.classList.toggle('is-open', !isMinimized && !isFocused);
        btnEl.classList.toggle('is-minimized', isMinimized);
        btnEl.setAttribute('aria-pressed', isFocused ? 'true' : 'false');
      }
      if (expandBtn && winState) {
        expandBtn.textContent = winState.expanded ? '[=]' : '[ ]';
      }
    }
    scheduleWorkspaceSync();
  }

  /* Trae al frente y enfoca una ventana evitando trabajo redundante si ya está enfocada */
  function focusWindow(winId) {
    const state = window.NC.state;
    const winState = state.windows[winId];
    const winEl = getWindowElement(winId);
    if (!winState || !winEl) {
      return;
    }

    const wasMinimized = Boolean(winState.minimized);
    if (!wasMinimized && state.focusedWindow === winId) {
      return;
    }

    winState.minimized = false;
    winEl.hidden = false;
    state.zCounter += 1;
    winEl.style.zIndex = String(state.zCounter);
    state.focusedWindow = winId;
    state.activeTab = winId;
    clampWindowToDesk(winId);
    applyWindowGeometry(winId);
    syncDispatcherUi();

    if (winId === 'video' && wasMinimized) {
      if (window.NC.video && typeof window.NC.video.refreshAudioSummary === 'function') {
        window.NC.video.refreshAudioSummary();
      }
      if (window.NC.video && typeof window.NC.video.drawFrame === 'function') {
        window.requestAnimationFrame(function () {
          window.NC.video.drawFrame();
        });
      }
    }
  }

  /* Restaura una ventana minimizada y le da el foco */
  function restoreWindow(winId) {
    focusWindow(winId);
  }

  /* Minimiza una ventana conservando su contenido y pasando el foco si otra está abierta */
  function minimizeWindow(winId) {
    const state = window.NC.state;
    const winState = state.windows[winId];
    if (!winState) {
      return;
    }
    winState.minimized = true;
    const otherId = winId === 'audio' ? 'video' : 'audio';
    if (state.focusedWindow === winId) {
      if (state.windows[otherId] && !state.windows[otherId].minimized) {
        state.focusedWindow = otherId;
        state.activeTab = otherId;
      } else {
        state.focusedWindow = '';
      }
    }
    syncDispatcherUi();
  }

  /* Alterna entre restaurar, enfocar o minimizar desde los botones del dispatcher */
  function toggleWindow(winId) {
    const state = window.NC.state;
    const winState = state.windows[winId];
    if (!winState) {
      return;
    }
    if (winState.minimized) {
      restoreWindow(winId);
    } else if (state.focusedWindow !== winId) {
      focusWindow(winId);
    } else {
      minimizeWindow(winId);
    }
  }

  /* Expande o restaura el ancho de una ventana sin recrear el buffer del canvas */
  function toggleExpandWindow(winId) {
    const state = window.NC.state;
    const winState = state.windows[winId];
    const desk = document.getElementById('desktopWorkspace');
    if (!winState || !desk) {
      return;
    }

    if (winState.minimized) {
      winState.minimized = false;
    }

    if (!winState.expanded) {
      winState.savedBounds = {
        x: winState.x,
        y: winState.y,
        width: winState.width
      };
      winState.expanded = true;
      winState.x = 8;
      winState.width = Math.max(360, (desk.clientWidth || window.innerWidth || 960) - 16);
    } else {
      const saved = winState.savedBounds;
      winState.expanded = false;
      winState.savedBounds = null;
      if (saved) {
        winState.x = saved.x;
        winState.y = saved.y;
        winState.width = saved.width;
      }
      clampWindowToDesk(winId);
    }

    state.zCounter += 1;
    const winEl = getWindowElement(winId);
    if (winEl) {
      winEl.style.zIndex = String(state.zCounter);
    }
    state.focusedWindow = winId;
    state.activeTab = winId;
    applyWindowGeometry(winId);
    syncDispatcherUi();
  }

  /* Restablece la posición y ancho en cascada de todas las ventanas visibles */
  function resetWindowsLayout() {
    const state = window.NC.state;
    state.windows.audio.expanded = false;
    state.windows.audio.savedBounds = null;
    state.windows.audio.x = 18;
    state.windows.audio.y = 16;
    state.windows.audio.width = 720;

    state.windows.video.expanded = false;
    state.windows.video.savedBounds = null;
    state.windows.video.x = 64;
    state.windows.video.y = 52;
    state.windows.video.width = 740;

    clampWindowToDesk('audio');
    clampWindowToDesk('video');
    applyWindowGeometry('audio');
    applyWindowGeometry('video');
    syncDispatcherUi();
    setStatus('Ventanas ordenadas en cascada :D', false);
  }

  /* Habilita arrastre fluido por rAF y GPU sobre barras de título */
  function bindWindowDragging() {
    const titlebars = document.querySelectorAll('.w2k-titlebar[data-drag-window]');
    for (let i = 0; i < titlebars.length; i += 1) {
      titlebars[i].addEventListener('dblclick', function (ev) {
        if (ev.target.closest('button')) {
          return;
        }
        const winId = ev.currentTarget.getAttribute('data-drag-window');
        toggleExpandWindow(winId);
      });

      titlebars[i].addEventListener('pointerdown', function (ev) {
        if (ev.button !== 0 || ev.target.closest('button')) {
          return;
        }
        const bar = ev.currentTarget;
        const winId = bar.getAttribute('data-drag-window');
        const winEl = getWindowElement(winId);
        const desk = document.getElementById('desktopWorkspace');
        const winState = window.NC.state.windows[winId];
        if (!winEl || !desk || !winState) {
          return;
        }
        if (window.innerWidth <= 900) {
          focusWindow(winId);
          return;
        }

        focusWindow(winId);
        const deskRect = desk.getBoundingClientRect();
        const deskWidth = desk.clientWidth || window.innerWidth || 960;

        if (winState.expanded) {
          const prevW = winState.width || deskWidth - 16;
          const pointerRatio = Math.min(0.85, Math.max(0.15, (ev.clientX - deskRect.left - winState.x) / prevW));
          const restoredW = winState.savedBounds ? winState.savedBounds.width : 720;
          winState.expanded = false;
          winState.savedBounds = null;
          winState.width = Math.min(Math.max(360, deskWidth - 16), restoredW);
          winState.x = Math.round(ev.clientX - deskRect.left - winState.width * pointerRatio);
          clampWindowToDesk(winId);
          applyWindowGeometry(winId);
          syncDispatcherUi();
        }

        const startPointerX = ev.clientX;
        const startPointerY = ev.clientY;
        const origX = winState.x;
        const origY = winState.y;
        const maxX = Math.max(8, deskWidth - Math.min(winState.width, 220));
        let pendingX = origX;
        let pendingY = origY;
        let moveRafId = null;

        winEl.classList.add('is-interacting');
        if (typeof bar.setPointerCapture === 'function') {
          try {
            bar.setPointerCapture(ev.pointerId);
          } catch (err) {
            console.warn('No se pudo capturar puntero en titlebar:', err);
          }
        }

        const flushDrag = function () {
          moveRafId = null;
          winState.x = Math.round(pendingX);
          winState.y = Math.round(pendingY);
          winEl.style.setProperty('--win-x', winState.x + 'px');
          winEl.style.setProperty('--win-y', winState.y + 'px');
        };

        const handleMove = function (moveEv) {
          pendingX = Math.min(maxX, Math.max(8, origX + (moveEv.clientX - startPointerX)));
          pendingY = Math.max(8, origY + (moveEv.clientY - startPointerY));
          if (moveRafId === null) {
            moveRafId = window.requestAnimationFrame(flushDrag);
          }
        };

        const handleUp = function () {
          if (moveRafId !== null) {
            window.cancelAnimationFrame(moveRafId);
            flushDrag();
          }
          winEl.classList.remove('is-interacting');
          window.removeEventListener('pointermove', handleMove);
          window.removeEventListener('pointerup', handleUp);
          window.removeEventListener('pointercancel', handleUp);
          scheduleWorkspaceSync();
        };

        window.addEventListener('pointermove', handleMove);
        window.addEventListener('pointerup', handleUp);
        window.addEventListener('pointercancel', handleUp);
      });
    }
  }

  /* Habilita redimensionamiento suave en ancho por esquina sin recrear el canvas */
  function bindWindowResizing() {
    const grips = document.querySelectorAll('.w2k-resize-grip[data-resize-window]');
    for (let i = 0; i < grips.length; i += 1) {
      grips[i].addEventListener('pointerdown', function (ev) {
        if (ev.button !== 0 || window.innerWidth <= 900) {
          return;
        }
        ev.stopPropagation();
        const grip = ev.currentTarget;
        const winId = grip.getAttribute('data-resize-window');
        const winEl = getWindowElement(winId);
        const desk = document.getElementById('desktopWorkspace');
        const winState = window.NC.state.windows[winId];
        if (!winEl || !desk || !winState) {
          return;
        }

        focusWindow(winId);
        winState.expanded = false;
        winState.savedBounds = null;
        const startX = ev.clientX;
        const origW = winState.width || winEl.offsetWidth || 720;
        const deskWidth = desk.clientWidth || window.innerWidth || 960;
        const maxW = Math.max(360, deskWidth - winState.x - 8);
        let pendingW = origW;
        let resizeRafId = null;

        winEl.classList.add('is-interacting');
        if (typeof grip.setPointerCapture === 'function') {
          try {
            grip.setPointerCapture(ev.pointerId);
          } catch (err) {
            console.warn('No se pudo capturar puntero en grip:', err);
          }
        }

        const flushResize = function () {
          resizeRafId = null;
          winState.width = Math.round(pendingW);
          winEl.style.setProperty('--win-w', winState.width + 'px');
        };

        const handleMove = function (moveEv) {
          pendingW = Math.min(maxW, Math.max(360, origW + (moveEv.clientX - startX)));
          if (resizeRafId === null) {
            resizeRafId = window.requestAnimationFrame(flushResize);
          }
        };

        const handleUp = function () {
          if (resizeRafId !== null) {
            window.cancelAnimationFrame(resizeRafId);
            flushResize();
          }
          winEl.classList.remove('is-interacting');
          syncDispatcherUi();
          window.removeEventListener('pointermove', handleMove);
          window.removeEventListener('pointerup', handleUp);
          window.removeEventListener('pointercancel', handleUp);
        };

        window.addEventListener('pointermove', handleMove);
        window.addEventListener('pointerup', handleUp);
        window.addEventListener('pointercancel', handleUp);
      });
    }
  }

  /* Mantiene compatibilidad de switchTab delegando en el dispatcher de ventanas */
  function switchTab(targetTab) {
    restoreWindow(targetTab === 'video' ? 'video' : 'audio');
  }

  /* Enlaza los controles del DOM con los módulos de audio, Wallhaven y video */
  function bindEvents() {
    const state = window.NC.state;

    document.getElementById('btnTabAudio').addEventListener('click', function () {
      toggleWindow('audio');
    });

    document.getElementById('btnTabVideo').addEventListener('click', function () {
      toggleWindow('video');
    });

    document.getElementById('btnResetWindows').addEventListener('click', function () {
      resetWindowsLayout();
    });

    const minButtons = document.querySelectorAll('[data-win-minimize]');
    for (let i = 0; i < minButtons.length; i += 1) {
      minButtons[i].addEventListener('click', function (ev) {
        const winId = ev.currentTarget.getAttribute('data-win-minimize');
        minimizeWindow(winId);
      });
    }

    const expandButtons = document.querySelectorAll('[data-win-expand]');
    for (let i = 0; i < expandButtons.length; i += 1) {
      expandButtons[i].addEventListener('click', function (ev) {
        const winId = ev.currentTarget.getAttribute('data-win-expand');
        toggleExpandWindow(winId);
      });
    }

    const windowSections = document.querySelectorAll('.w2k-window[data-window-id]');
    for (let i = 0; i < windowSections.length; i += 1) {
      windowSections[i].addEventListener('pointerdown', function (ev) {
        if (
          ev.target.closest('[data-win-minimize]') ||
          ev.target.closest('[data-win-expand]') ||
          ev.target.closest('.w2k-titlebar') ||
          ev.target.closest('.w2k-resize-grip')
        ) {
          return;
        }
        const winId = ev.currentTarget.getAttribute('data-window-id');
        if (window.NC.state.focusedWindow !== winId) {
          focusWindow(winId);
        }
      });
    }

    const detailNodes = document.querySelectorAll('details');
    for (let i = 0; i < detailNodes.length; i += 1) {
      detailNodes[i].addEventListener('toggle', function () {
        scheduleWorkspaceSync();
      });
    }

    const chibiSprite = document.getElementById('chibiSprite');
    if (chibiSprite) {
      chibiSprite.addEventListener('error', function () {
        const failedSrc = chibiSprite.getAttribute('src');
        if (failedSrc) {
          missingSpriteUrls.add(failedSrc);
        }
        while (spriteFallbackQueue.length > 0) {
          const nextSrc = spriteFallbackQueue.shift();
          if (!missingSpriteUrls.has(nextSrc)) {
            chibiSprite.setAttribute('src', nextSrc);
            chibiSprite.hidden = false;
            const placeholder = document.getElementById('chibiPlaceholderLabel');
            if (placeholder) {
              placeholder.hidden = true;
            }
            return;
          }
        }
        setChibiSprite('');
      });
    }

    let viewportResizeRaf = null;
    window.addEventListener('resize', function () {
      if (viewportResizeRaf !== null) {
        return;
      }
      viewportResizeRaf = window.requestAnimationFrame(function () {
        viewportResizeRaf = null;
        clampWindowToDesk('audio');
        clampWindowToDesk('video');
        applyWindowGeometry('audio');
        applyWindowGeometry('video');
        scheduleWorkspaceSync();
      });
    });

    bindWindowDragging();
    bindWindowResizing();
    clampWindowToDesk('audio');
    clampWindowToDesk('video');
    applyWindowGeometry('audio');
    applyWindowGeometry('video');
    syncDispatcherUi();

    /* Sincroniza la altura del escritorio cuando cambia el alto interno de una ventana */
    if (typeof window.ResizeObserver === 'function') {
      const winObserver = new window.ResizeObserver(function () {
        scheduleWorkspaceSync();
      });
      ['audio', 'video'].forEach(function (winId) {
        const winEl = getWindowElement(winId);
        if (winEl) {
          winObserver.observe(winEl);
        }
      });
    }

    const rateController = createDualSliderController({
      inputEl: document.getElementById('rateSlider'),
      modeBtnEl: document.getElementById('rateModeBtn'),
      modeLabelEl: document.getElementById('rateModeLabel'),
      min: 1.0,
      max: 1.5,
      stepCoarse: 0.05,
      stepFine: 0.01,
      decimals: 2,
      initialMode: 'steps',
      getValue: function () {
        return state.playbackRate;
      },
      onChange: function (newRate) {
        if (window.NC.audio) {
          window.NC.audio.setRate(newRate);
        }
      },
      onModeChange: function (newMode) {
        state.rateMode = newMode;
      },
      formatModeLabel: function (mode) {
        return mode === 'steps' ? 'Modo actual: Pasos (0.05x)' : 'Modo actual: Precisión (0.01x)';
      }
    });

    const volumeController = createDualSliderController({
      inputEl: document.getElementById('volumeSlider'),
      modeBtnEl: document.getElementById('volumeModeBtn'),
      modeLabelEl: document.getElementById('volumeModeLabel'),
      min: 0,
      max: 100,
      stepCoarse: 10,
      stepFine: 1,
      decimals: 0,
      initialMode: 'steps',
      getValue: function () {
        return state.volume;
      },
      onChange: function (newVolume) {
        if (window.NC.audio) {
          window.NC.audio.setVolume(newVolume);
        }
      },
      onModeChange: function (newMode) {
        state.volumeMode = newMode;
      },
      formatModeLabel: function (mode) {
        return mode === 'steps' ? 'Modo actual: Pasos (10%)' : 'Modo actual: Precisión (1%)';
      }
    });

    const reverbController = createDualSliderController({
      inputEl: document.getElementById('reverbSlider'),
      modeBtnEl: document.getElementById('reverbModeBtn'),
      modeLabelEl: document.getElementById('reverbModeLabel'),
      min: 0,
      max: 100,
      stepCoarse: 10,
      stepFine: 1,
      decimals: 0,
      initialMode: 'steps',
      getValue: function () {
        return state.reverbMix;
      },
      onChange: function (newMix) {
        if (window.NC.audio) {
          window.NC.audio.setReverbMix(newMix);
        }
      },
      onModeChange: function (newMode) {
        state.reverbMode = newMode;
      },
      formatModeLabel: function (mode) {
        return mode === 'steps' ? 'Modo actual: Pasos (10%)' : 'Modo actual: Precisión (1%)';
      }
    });

    const barCountController = createDualSliderController({
      inputEl: document.getElementById('barCountSlider'),
      modeBtnEl: document.getElementById('barCountModeBtn'),
      modeLabelEl: document.getElementById('barCountModeLabel'),
      min: 16,
      max: 64,
      stepCoarse: 8,
      stepFine: 1,
      decimals: 0,
      initialMode: 'steps',
      getValue: function () {
        return state.videoBarCount;
      },
      onChange: function (newVal) {
        if (window.NC.video) {
          window.NC.video.setVisualSetting('barCount', newVal);
        }
      },
      onModeChange: function (newMode) {
        state.videoBarCountMode = newMode;
      },
      formatModeLabel: function (mode) {
        return mode === 'steps' ? 'Modo actual: Pasos (8)' : 'Modo actual: Precisión (1)';
      }
    });

    const fxIntensityController = createDualSliderController({
      inputEl: document.getElementById('fxIntensitySlider'),
      modeBtnEl: document.getElementById('fxIntensityModeBtn'),
      modeLabelEl: document.getElementById('fxIntensityModeLabel'),
      min: 0,
      max: 200,
      stepCoarse: 25,
      stepFine: 1,
      decimals: 0,
      initialMode: 'steps',
      getValue: function () {
        return state.videoFxIntensity;
      },
      onChange: function (newVal) {
        if (window.NC.video) {
          window.NC.video.setVisualSetting('intensity', newVal);
        }
      },
      onModeChange: function (newMode) {
        state.videoFxMode = newMode;
      },
      formatModeLabel: function (mode) {
        return mode === 'steps' ? 'Modo actual: Pasos (25%)' : 'Modo actual: Precisión (1%)';
      }
    });

    const brightnessController = createDualSliderController({
      inputEl: document.getElementById('brightnessSlider'),
      modeBtnEl: document.getElementById('brightnessModeBtn'),
      modeLabelEl: document.getElementById('brightnessModeLabel'),
      min: 50,
      max: 150,
      stepCoarse: 10,
      stepFine: 1,
      decimals: 0,
      initialMode: 'steps',
      getValue: function () {
        return state.videoBrightness;
      },
      onChange: function (newVal) {
        if (window.NC.video) {
          window.NC.video.setVisualSetting('brightness', newVal);
        }
      },
      onModeChange: function (newMode) {
        state.videoBrightnessMode = newMode;
      },
      formatModeLabel: function (mode) {
        return mode === 'steps' ? 'Modo actual: Pasos (10%)' : 'Modo actual: Precisión (1%)';
      }
    });

    const contrastController = createDualSliderController({
      inputEl: document.getElementById('contrastSlider'),
      modeBtnEl: document.getElementById('contrastModeBtn'),
      modeLabelEl: document.getElementById('contrastModeLabel'),
      min: 50,
      max: 150,
      stepCoarse: 10,
      stepFine: 1,
      decimals: 0,
      initialMode: 'steps',
      getValue: function () {
        return state.videoContrast;
      },
      onChange: function (newVal) {
        if (window.NC.video) {
          window.NC.video.setVisualSetting('contrast', newVal);
        }
      },
      onModeChange: function (newMode) {
        state.videoContrastMode = newMode;
      },
      formatModeLabel: function (mode) {
        return mode === 'steps' ? 'Modo actual: Pasos (10%)' : 'Modo actual: Precisión (1%)';
      }
    });

    const vignetteController = createDualSliderController({
      inputEl: document.getElementById('vignetteSlider'),
      modeBtnEl: document.getElementById('vignetteModeBtn'),
      modeLabelEl: document.getElementById('vignetteModeLabel'),
      min: 0,
      max: 100,
      stepCoarse: 10,
      stepFine: 1,
      decimals: 0,
      initialMode: 'steps',
      getValue: function () {
        return state.videoVignette;
      },
      onChange: function (newVal) {
        if (window.NC.video) {
          window.NC.video.setVisualSetting('vignette', newVal);
        }
      },
      onModeChange: function (newMode) {
        state.videoVignetteMode = newMode;
      },
      formatModeLabel: function (mode) {
        return mode === 'steps' ? 'Modo actual: Pasos (10%)' : 'Modo actual: Precisión (1%)';
      }
    });

    window.NC.ui.rateController = rateController;
    window.NC.ui.volumeController = volumeController;
    window.NC.ui.reverbController = reverbController;
    window.NC.ui.barCountController = barCountController;
    window.NC.ui.fxIntensityController = fxIntensityController;
    window.NC.ui.brightnessController = brightnessController;
    window.NC.ui.contrastController = contrastController;
    window.NC.ui.vignetteController = vignetteController;

    document.getElementById('audioFileInput').addEventListener('change', function (ev) {
      const file = ev.target.files && ev.target.files[0];
      if (file && window.NC.audio) {
        window.NC.audio.loadAudioFile(file);
      }
    });

    const presetButtons = document.querySelectorAll('.rate-preset');
    for (let i = 0; i < presetButtons.length; i += 1) {
      presetButtons[i].addEventListener('click', function (ev) {
        const rate = Number(ev.currentTarget.getAttribute('data-rate'));
        if (window.NC.audio) {
          window.NC.audio.setRate(rate);
          rateController.syncValue(rate);
        }
      });
    }

    document.getElementById('rateResetBtn').addEventListener('click', function () {
      if (window.NC.audio) {
        window.NC.audio.setRate(1.0);
        rateController.syncValue(1.0);
        setStatus('Velocidad devuelta a 1.00x :D', false);
      }
    });

    document.getElementById('muteBtn').addEventListener('click', function () {
      if (window.NC.audio) {
        window.NC.audio.toggleMute();
      }
    });

    document.getElementById('playBtn').addEventListener('click', function () {
      if (window.NC.audio) {
        window.NC.audio.play();
      }
    });

    document.getElementById('pauseBtn').addEventListener('click', function () {
      if (window.NC.audio) {
        window.NC.audio.pause();
      }
    });

    document.getElementById('stopBtn').addEventListener('click', function () {
      if (window.NC.audio) {
        window.NC.audio.stop(false);
      }
    });

    document.getElementById('resetAudioAdvancedBtn').addEventListener('click', function () {
      if (window.NC.audio) {
        window.NC.audio.resetAdvancedControls();
      }
    });

    document.getElementById('wavFileNameInput').addEventListener('input', function () {
      state.wavNameEdited = true;
    });

    document.getElementById('wavRestoreNameBtn').addEventListener('click', function () {
      if (window.NC.audio) {
        window.NC.audio.restoreSuggestedWavName();
      }
    });

    document.getElementById('exportWavBtn').addEventListener('click', function () {
      if (window.NC.audio) {
        window.NC.audio.exportWav();
      }
    });

    document.getElementById('whSearchBtn').addEventListener('click', function () {
      if (window.NC.wallhaven) {
        window.NC.wallhaven.searchFromFilters();
      }
    });

    document.getElementById('whShineBtn').addEventListener('click', function () {
      if (window.NC.wallhaven) {
        window.NC.wallhaven.surpriseShine();
      }
    });

    document.getElementById('whPrevBtn').addEventListener('click', function () {
      if (window.NC.wallhaven && state.whUiPage > 1) {
        window.NC.wallhaven.loadGalleryPage(state.whUiPage - 1);
      }
    });

    document.getElementById('whNextBtn').addEventListener('click', function () {
      if (window.NC.wallhaven) {
        window.NC.wallhaven.loadGalleryPage(state.whUiPage + 1);
      }
    });

    document.getElementById('localImageInput').addEventListener('change', function (ev) {
      const file = ev.target.files && ev.target.files[0];
      if (file && window.NC.wallhaven) {
        window.NC.wallhaven.loadLocalImage(file);
      }
    });

    const sourceRadios = document.querySelectorAll('input[name="videoAudioSource"]');
    for (let i = 0; i < sourceRadios.length; i += 1) {
      sourceRadios[i].addEventListener('change', function (ev) {
        state.videoAudioMode = ev.target.value;
        document.getElementById('videoCustomAudioRow').hidden = state.videoAudioMode !== 'custom';
        if (window.NC.video) {
          window.NC.video.refreshAudioSummary();
          window.NC.video.syncSuggestedVideoName(false);
        }
      });
    }

    document.getElementById('videoFileNameInput').addEventListener('input', function () {
      state.videoNameEdited = true;
      if (window.NC.video && typeof window.NC.video.drawFrame === 'function') {
        window.NC.video.drawFrame();
      }
    });

    document.getElementById('titleFontSelect').addEventListener('change', function (ev) {
      if (window.NC.video) {
        window.NC.video.setVisualSetting('titleFont', ev.target.value);
      }
    });

    document.getElementById('titleColorInput').addEventListener('input', function (ev) {
      if (window.NC.video) {
        window.NC.video.setVisualSetting('titleColor', ev.target.value);
      }
    });

    document.getElementById('vizStyleSelect').addEventListener('change', function (ev) {
      if (window.NC.video) {
        window.NC.video.setVisualSetting('vizStyle', ev.target.value);
      }
    });

    document.getElementById('fxBeatPulseCheck').addEventListener('change', function (ev) {
      if (window.NC.video) {
        window.NC.video.setVisualSetting('beatPulse', ev.target.checked);
      }
    });

    document.getElementById('fxScanlinesCheck').addEventListener('change', function (ev) {
      if (window.NC.video) {
        window.NC.video.setVisualSetting('scanlines', ev.target.checked);
      }
    });

    document.getElementById('fxRetroGlowCheck').addEventListener('change', function (ev) {
      if (window.NC.video) {
        window.NC.video.setVisualSetting('retroGlow', ev.target.checked);
      }
    });

    document.getElementById('videoRestoreNameBtn').addEventListener('click', function () {
      if (window.NC.video) {
        window.NC.video.syncSuggestedVideoName(true);
      }
    });

    document.getElementById('videoFormatSelect').addEventListener('change', function (ev) {
      if (window.NC.video) {
        window.NC.video.setPreferredMime(ev.target.value);
      }
    });

    document.getElementById('resetVideoAdvancedBtn').addEventListener('click', function () {
      if (window.NC.video) {
        window.NC.video.resetAdvancedControls();
      }
    });

    document.getElementById('videoUseTab1Rate').addEventListener('change', function (ev) {
      state.videoUseTab1Rate = ev.target.checked;
      if (window.NC.video) {
        window.NC.video.refreshAudioSummary();
      }
    });

    document.getElementById('videoAudioInput').addEventListener('change', function (ev) {
      const file = ev.target.files && ev.target.files[0];
      if (file && window.NC.video) {
        window.NC.video.loadCustomVideoAudio(file);
      }
    });

    document.getElementById('videoQualitySelect').addEventListener('change', function (ev) {
      if (window.NC.video) {
        window.NC.video.applyQualitySelection(ev.target.value, false);
      }
    });

    document.getElementById('videoPreviewBtn').addEventListener('click', function () {
      if (window.NC.video) {
        window.NC.video.startPreview();
      }
    });

    document.getElementById('videoStopPreviewBtn').addEventListener('click', function () {
      if (window.NC.video) {
        window.NC.video.stopPreview();
        setStatus('Vista previa detenida ;)', false);
      }
    });

    document.getElementById('exportVideoBtn').addEventListener('click', function () {
      if (window.NC.video) {
        window.NC.video.exportVideo();
      }
    });

    document.getElementById('modalCancelBtn').addEventListener('click', function () {
      if (typeof activeCancelHandler === 'function') {
        activeCancelHandler();
      }
    });

    document.getElementById('modalCloseBtn').addEventListener('click', function () {
      if (!modalLocked) {
        closeModal();
      }
    });

    document.getElementById('progressModal').addEventListener('cancel', function (ev) {
      if (modalLocked) {
        ev.preventDefault();
        if (typeof activeCancelHandler === 'function') {
          activeCancelHandler();
        }
      }
    });

    if (window.NC.video && typeof window.NC.video.detectHardwareQuality === 'function') {
      window.NC.video.detectHardwareQuality();
      window.NC.video.initSupportedVideoFormats();
      window.NC.video.drawFrame();
    }
    if (window.NC.audio && typeof window.NC.audio.updateAudioUi === 'function') {
      window.NC.audio.updateAudioUi();
    }
    initPageTextAnimations(document);
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'video') {
      restoreWindow('video');
    }
    setStatus('Bienvenido bro :D Sube un temazo para empezar.', false, 'happy');
  }

  window.NC.ui = {
    formatTime: formatTime,
    sanitizeFileName: sanitizeFileName,
    buildNightcoreOutputName: buildNightcoreOutputName,
    setStatus: setStatus,
    setChibiSprite: setChibiSprite,
    setChibiPose: setChibiPose,
    initWaveElement: initWaveElement,
    createDualSliderController: createDualSliderController,
    openModal: openModal,
    updateModal: updateModal,
    finishModal: finishModal,
    failModal: failModal,
    closeModal: closeModal,
    switchTab: switchTab,
    dispatcher: {
      focusWindow: focusWindow,
      minimizeWindow: minimizeWindow,
      restoreWindow: restoreWindow,
      toggleWindow: toggleWindow,
      toggleExpandWindow: toggleExpandWindow,
      resetWindowsLayout: resetWindowsLayout,
      syncDispatcherUi: syncDispatcherUi,
      scheduleWorkspaceSync: scheduleWorkspaceSync
    },
    rateController: null,
    volumeController: null,
    reverbController: null,
    barCountController: null,
    fxIntensityController: null,
    brightnessController: null,
    contrastController: null,
    vignetteController: null
  };

  document.addEventListener('DOMContentLoaded', bindEvents);
})();
