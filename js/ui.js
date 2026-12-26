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

  /* Construye el nombre sugerido según el motor activo limpiando prefijos registrados */
  function buildNightcoreOutputName(rawTrackFileName, audioMode) {
    const mode = audioMode || (window.NC.state && window.NC.state.audioMode) || 'nightcore';
    const engine = typeof window.NC.getAudioEngineById === 'function'
      ? window.NC.getAudioEngineById(mode)
      : null;
    const prefix = (engine && engine.outputPrefix) ? engine.outputPrefix : 'nightcore - ';
    const fallback = prefix + 'mi cancion';

    if (typeof rawTrackFileName !== 'string' || rawTrackFileName.trim() === '') {
      return fallback;
    }
    const withoutExt = rawTrackFileName.replace(/\.[^/.]+$/, '');
    const engines = window.NC.AUDIO_ENGINES || [];
    const tokens = ['nightcore', 'slowed\\s*\\+?\\s*reverb'];
    for (let i = 0; i < engines.length; i += 1) {
      const rawPrefix = (engines[i].outputPrefix || '').replace(/\s*-\s*$/, '').trim();
      if (rawPrefix) {
        const escaped = rawPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
        if (tokens.indexOf(escaped) === -1) {
          tokens.push(escaped);
        }
      }
    }
    const prefixRegex = new RegExp('^(?:' + tokens.join('|') + ')\\s*-\\s*', 'i');
    const cleanTitle = withoutExt
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(prefixRegex, '')
      .trim();
    if (cleanTitle === '') {
      return fallback;
    }
    return sanitizeFileName(prefix + cleanTitle, fallback);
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

  /* Actualiza la variable CSS --vlc-fill y opcionalmente data-slider-mode sin forzar precision */
  function syncSliderFill(inputEl, mode) {
    if (!inputEl) {
      return;
    }
    const min = Number(inputEl.min || 0);
    const max = Number(inputEl.max || 100);
    const val = Number(inputEl.value || 0);
    const span = max - min;
    const pct = span > 0 ? ((val - min) / span) * 100 : 0;
    const clampedPct = Math.min(100, Math.max(0, pct));
    inputEl.style.setProperty('--vlc-fill', clampedPct.toFixed(1) + '%');
    if (mode === 'steps' || mode === 'precision') {
      inputEl.setAttribute('data-slider-mode', mode);
    } else {
      inputEl.removeAttribute('data-slider-mode');
    }
  }

  /* Crea un controlador de slider dual estilo VLC entre Pasos y Precisión */
  function createDualSliderController(config) {
    let mode = config.initialMode || 'steps';
    let needsSnapOnNextMove = false;

    /* Actualiza el porcentaje de relleno VLC y el modo visual en el input range */
    function updateVlcVisuals(val) {
      config.inputEl.value = String(val);
      syncSliderFill(config.inputEl, mode);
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
      setBounds: function (newMin, newMax, newVal) {
        config.min = newMin;
        config.max = newMax;
        config.inputEl.min = String(newMin);
        config.inputEl.max = String(newMax);
        this.syncValue(newVal);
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
  let pendingConfirmAction = null;

  const WINDOW_MAP = {
    audio: { elId: 'tabAudio', btnId: 'btnTabAudio', label: 'Nightcore.exe', isFx: false },
    video: { elId: 'tabVideo', btnId: 'btnTabVideo', label: 'Video.exe', isFx: false },
    'fx-reverb': { elId: 'winFxReverb', btnId: 'btnTabFxReverb', label: 'Reverb', isFx: true, fxKey: 'reverb' },
    'fx-bass': { elId: 'winFxBass', btnId: 'btnTabFxBass', label: 'Bass Boost', isFx: true, fxKey: 'bass' },
    'fx-delay': { elId: 'winFxDelay', btnId: 'btnTabFxDelay', label: 'Delay', isFx: true, fxKey: 'delay' },
    'fx-overdrive': { elId: 'winFxOverdrive', btnId: 'btnTabFxOverdrive', label: 'Overdrive', isFx: true, fxKey: 'overdrive' }
  };

  /* Abre el modal retro de confirmación con acción asociada al aceptar */
  function openConfirmModal(titleText, messageText, acceptLabel, onConfirm) {
    const dialog = document.getElementById('confirmModal');
    const titleEl = document.getElementById('confirmModalTitle');
    const msgEl = document.getElementById('confirmModalMessage');
    const acceptBtn = document.getElementById('confirmModalAcceptBtn');
    if (!dialog) {
      if (typeof onConfirm === 'function') {
        onConfirm();
      }
      return;
    }
    pendingConfirmAction = typeof onConfirm === 'function' ? onConfirm : null;
    if (titleEl) {
      titleEl.textContent = titleText;
    }
    if (msgEl) {
      msgEl.textContent = messageText;
    }
    if (acceptBtn) {
      acceptBtn.textContent = acceptLabel || 'Confirmar';
    }
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else {
      dialog.setAttribute('open', 'open');
    }
  }

  /* Cierra el modal retro de confirmación y limpia la acción pendiente */
  function closeConfirmModal() {
    pendingConfirmAction = null;
    const dialog = document.getElementById('confirmModal');
    if (!dialog) {
      return;
    }
    if (typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  /* Devuelve la definición de un motor de audio registrado por su ID */
  function getAudioEngineMeta(engineId) {
    const list = window.NC.AUDIO_ENGINES || [];
    for (let i = 0; i < list.length; i += 1) {
      if (list[i].id === engineId) {
        return list[i];
      }
    }
    return list[0] || null;
  }

  /* Construye las opciones de Audio -> Programas desde el registro escalable de motores */
  function renderAudioEngineMenu() {
    const listEl = document.getElementById('startMenuAudioPrograms');
    if (!listEl) {
      return;
    }
    listEl.textContent = '';
    const engines = window.NC.AUDIO_ENGINES || [];
    for (let i = 0; i < engines.length; i += 1) {
      const eng = engines[i];
      const li = document.createElement('li');
      li.setAttribute('role', 'none');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'w2k-menu-item';
      btn.setAttribute('role', 'menuitem');
      btn.setAttribute('data-open-engine', eng.id);

      const plaque = document.createElement('span');
      plaque.className = 'w2k-icon-plaque';

      const icon = document.createElement('img');
      icon.className = 'w2k-item-icon';
      icon.src = eng.icon;
      icon.alt = '';
      plaque.appendChild(icon);

      const label = document.createElement('span');
      label.className = 'w2k-item-label';
      label.textContent = eng.menuLabel;

      const status = document.createElement('span');
      status.className = 'w2k-item-status';
      status.textContent = '';

      btn.appendChild(plaque);
      btn.appendChild(label);
      btn.appendChild(status);
      li.appendChild(btn);
      listEl.appendChild(li);
    }
  }

  /* Cierra cualquier submenú abierto manualmente dentro del menú de Inicio */
  function collapseStartSubmenus() {
    const branches = document.querySelectorAll('#startMenuPanel [data-submenu-branch]');
    for (let i = 0; i < branches.length; i += 1) {
      branches[i].classList.remove('is-open');
      const trig = branches[i].querySelector(':scope > .w2k-menu-trigger');
      if (trig) {
        trig.setAttribute('aria-expanded', 'false');
      }
    }
  }

  /* Cierra el menú desplegable de Inicio y restaura el estado visual del botón */
  function closeStartMenu() {
    const panel = document.getElementById('startMenuPanel');
    const btn = document.getElementById('btnStartMenu');
    if (panel) {
      panel.hidden = true;
    }
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
    }
    collapseStartSubmenus();
  }

  /* Alterna la apertura del menú desplegable de Inicio */
  function toggleStartMenu() {
    const panel = document.getElementById('startMenuPanel');
    const btn = document.getElementById('btnStartMenu');
    if (!panel || !btn) {
      return;
    }
    const willOpen = panel.hidden;
    if (willOpen) {
      syncDispatcherUi();
      panel.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
    } else {
      closeStartMenu();
    }
  }

  /* Devuelve la lista de IDs de ventanas registradas en el escritorio */
  function getAllWindowIds() {
    return Object.keys(WINDOW_MAP);
  }

  /* Devuelve el elemento DOM asociado a una ventana del escritorio */
  function getWindowElement(winId) {
    const meta = WINDOW_MAP[winId];
    return meta ? document.getElementById(meta.elId) : null;
  }

  /* Devuelve el botón del dispatcher asociado a una ventana */
  function getDispatcherButton(winId) {
    const meta = WINDOW_MAP[winId];
    return meta ? document.getElementById(meta.btnId) : null;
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
      const ids = getAllWindowIds();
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

  /* Sincroniza barra de tareas de ventanas abiertas y bloqueos del menú de Inicio */
  function syncDispatcherUi() {
    const state = window.NC.state;
    const ids = getAllWindowIds();

    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const winEl = getWindowElement(id);
      const btnEl = getDispatcherButton(id);
      const winState = state.windows[id];
      const isCreated = Boolean(winState && winState.created);
      const isMinimized = Boolean(winState && winState.minimized);
      const isVisible = isCreated && !isMinimized;
      const isFocused = isVisible && state.focusedWindow === id;

      if (winEl) {
        winEl.hidden = !isVisible;
        winEl.classList.toggle('is-focused', isFocused);
        winEl.classList.toggle('is-inactive', !isFocused);
      }
      if (btnEl) {
        btnEl.hidden = !isCreated;
        btnEl.classList.toggle('is-focused', isFocused);
        btnEl.classList.toggle('is-open', isVisible && !isFocused);
        btnEl.classList.toggle('is-minimized', isCreated && isMinimized);
        btnEl.setAttribute('aria-pressed', isFocused ? 'true' : 'false');
      }

      const menuWinBtn = document.querySelector('#startMenuPanel [data-open-window="' + id + '"]');
      if (menuWinBtn) {
        menuWinBtn.disabled = isCreated;
        let statusEl = menuWinBtn.querySelector('.w2k-item-status');
        if (!statusEl) {
          statusEl = document.createElement('span');
          statusEl.className = 'w2k-item-status';
          menuWinBtn.appendChild(statusEl);
        }
        statusEl.textContent = isCreated ? '(Abierto)' : '';
      }
    }

    const audioOpen = Boolean(state.windows.audio && state.windows.audio.created);
    const engineBtns = document.querySelectorAll('#startMenuAudioPrograms [data-open-engine]');
    for (let i = 0; i < engineBtns.length; i += 1) {
      const btn = engineBtns[i];
      const engId = btn.getAttribute('data-open-engine');
      const isCurrentEngine = audioOpen && state.activeAudioEngine === engId;
      btn.disabled = audioOpen;
      const statusEl = btn.querySelector('.w2k-item-status');
      if (statusEl) {
        if (!audioOpen) {
          statusEl.textContent = '';
        } else if (isCurrentEngine) {
          statusEl.textContent = '(Abierto)';
        } else {
          statusEl.textContent = '(Bloqueado)';
        }
      }
      btn.title = audioOpen && !isCurrentEngine
        ? 'Cierra el motor de audio actual con X para abrir otro'
        : '';
    }

    if (window.NC.video && typeof window.NC.video.syncEngineReferenceUi === 'function') {
      window.NC.video.syncEngineReferenceUi();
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
    const wasCreated = Boolean(winState.created);
    if (wasCreated && !wasMinimized && state.focusedWindow === winId) {
      return;
    }

    winState.created = true;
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

  /* Sincroniza icono, título, encabezado y tema visual exclusivo del motor de audio activo */
  function applyAudioEngineHeader(engineMeta) {
    if (!engineMeta) {
      return;
    }
    WINDOW_MAP.audio.label = engineMeta.title;
    const audioWinEl = getWindowElement('audio');
    const titleIcon = document.getElementById('audioWinTitleIcon');
    const titleText = document.getElementById('audioWinTitleText');
    const taskIcon = document.getElementById('taskAudioIcon');
    const taskLabel = document.getElementById('taskAudioLabel');
    const headingEl = document.getElementById('audioWinHeading');

    if (audioWinEl) {
      const isMono = engineMeta.theme === 'mono';
      audioWinEl.classList.toggle('is-theme-mono', isMono);
      audioWinEl.setAttribute('data-engine-theme', engineMeta.theme || 'default');
    }
    if (titleIcon) {
      titleIcon.src = engineMeta.icon;
    }
    if (titleText) {
      titleText.textContent = engineMeta.title;
    }
    if (taskIcon) {
      taskIcon.src = engineMeta.icon;
    }
    if (taskLabel) {
      taskLabel.textContent = engineMeta.title;
    }
    if (headingEl) {
      headingEl.textContent = 'Audio ';
      const waveSpan = document.createElement('span');
      waveSpan.className = 'fx-wave';
      waveSpan.textContent = engineMeta.waveWord;
      headingEl.appendChild(waveSpan);
      initWaveElement(waveSpan);
    }
  }

  /* Abre un motor de audio desde el menú de Inicio respetando el bloqueo de instancia única */
  function openAudioEngine(engineId) {
    const state = window.NC.state;
    if (state.windows.audio && state.windows.audio.created) {
      setStatus('Cierra primero el motor de audio actual con X para abrir otro ;)', true);
      return;
    }
    const engineMeta = getAudioEngineMeta(engineId);
    if (!engineMeta) {
      return;
    }
    state.activeAudioEngine = engineMeta.id;
    applyAudioEngineHeader(engineMeta);
    if (window.NC.audio && typeof window.NC.audio.setAudioMode === 'function') {
      window.NC.audio.setAudioMode(engineMeta.audioMode);
    }
    state.windows.audio.created = true;
    state.windows.audio.minimized = false;
    focusWindow('audio');
  }

  /* Abre o restaura una ventana secundaria o de efecto desde el menú de Inicio */
  function openProgramOrFxWindow(winId) {
    const meta = WINDOW_MAP[winId];
    const winState = window.NC.state.windows[winId];
    if (!meta || !winState || winId === 'audio') {
      return;
    }
    winState.created = true;
    winState.minimized = false;
    focusWindow(winId);
    if (winId === 'video' && window.NC.video) {
      if (typeof window.NC.video.refreshAudioSummary === 'function') {
        window.NC.video.refreshAudioSummary();
      }
      if (typeof window.NC.video.drawFrame === 'function') {
        window.requestAnimationFrame(function () {
          window.NC.video.drawFrame();
        });
      }
    }
  }

  /* Cierra inmediatamente una ventana, la quita de la barra superior y pasa el foco */
  function closeWindowImmediate(winId) {
    const state = window.NC.state;
    const winState = state.windows[winId];
    if (!winState) {
      return;
    }
    winState.created = false;
    winState.minimized = false;
    winState.expanded = false;
    winState.savedBounds = null;

    if (state.focusedWindow === winId) {
      const ids = getAllWindowIds();
      let nextFocus = '';
      for (let i = 0; i < ids.length; i += 1) {
        const candidate = state.windows[ids[i]];
        if (candidate && candidate.created && !candidate.minimized) {
          nextFocus = ids[i];
          break;
        }
      }
      state.focusedWindow = nextFocus;
      if (nextFocus) {
        state.activeTab = nextFocus;
      }
    }
    syncDispatcherUi();
  }

  /* Gestiona el clic en X pidiendo confirmación en ventanas FX o cerrando motores */
  function requestCloseWindow(winId) {
    const state = window.NC.state;
    const meta = WINDOW_MAP[winId];
    const winState = state.windows[winId];
    if (!meta || !winState || !winState.created) {
      return;
    }

    if (meta.isFx) {
      openConfirmModal(
        'Cerrar efecto - ' + meta.label,
        'Si cierras esta ventana se quitará y desactivará el efecto ' + meta.label + ' en el motor de audio. ¿Quieres cerrarla?',
        'Quitar efecto',
        function () {
          if (window.NC.audio && typeof window.NC.audio.setEffectEnabled === 'function') {
            window.NC.audio.setEffectEnabled(meta.fxKey, false);
          }
          closeWindowImmediate(winId);
          setStatus('Efecto ' + meta.label + ' desactivado y cerrado ;)', false);
        }
      );
      return;
    }

    if (winId === 'audio') {
      if (window.NC.audio && typeof window.NC.audio.stop === 'function') {
        window.NC.audio.stop(true);
      }
      if (
        state.activeAudioEngine === 'slowed_reverb' &&
        (!state.windows['fx-reverb'] || !state.windows['fx-reverb'].created) &&
        window.NC.audio &&
        typeof window.NC.audio.setEffectEnabled === 'function'
      ) {
        window.NC.audio.setEffectEnabled('reverb', false);
      }
      closeWindowImmediate('audio');
      setStatus('Motor de audio cerrado. Ya puedes elegir otro en Inicio -> Audio -> Programas :D', false);
      return;
    }

    if (winId === 'video') {
      if (state.isRecordingVideo) {
        setStatus('Espera a que termine la grabación o cancélala antes de cerrar Video.exe ;)', true);
        return;
      }
      if (window.NC.video && typeof window.NC.video.stopPreview === 'function') {
        window.NC.video.stopPreview();
      }
      closeWindowImmediate('video');
      setStatus('Video.exe cerrado ;)', false);
    }
  }

  /* Comprueba si hay audio, imagen o efectos cargados antes de limpiar la instancia */
  function hasLoadedInstanceData() {
    const s = window.NC.state;
    return Boolean(
      s.audioBuffer ||
      s.videoCustomBuffer ||
      s.selectedImage ||
      s.reverbEnabled || s.reverbMix > 0 ||
      s.bassEnabled || s.bassBoost > 0 ||
      s.delayEnabled || s.delayMix > 0 ||
      s.overdriveEnabled || s.overdriveMix > 0
    );
  }

  /* Limpia pistas, imágenes y efectos de la instancia actual conservando ventanas principales */
  function resetInstanceData() {
    const state = window.NC.state;
    if (state.isRecordingVideo) {
      setStatus('Cancela primero la grabación en curso antes de hacer Reset ;)', true);
      return;
    }
    if (window.NC.audio && typeof window.NC.audio.stop === 'function') {
      window.NC.audio.stop(true);
    }
    if (window.NC.video && typeof window.NC.video.stopPreview === 'function') {
      window.NC.video.stopPreview();
    }

    state.audioBuffer = null;
    state.audioFileName = '';
    state.bufferOffset = 0;
    state.isPaused = false;
    state.wavNameEdited = false;
    state.isMuted = false;

    const audioInput = document.getElementById('audioFileInput');
    if (audioInput) {
      audioInput.value = '';
    }
    const fileNameEl = document.getElementById('audioFileName');
    if (fileNameEl) {
      fileNameEl.textContent = 'Ninguno cargado todavía';
    }

    if (window.NC.audio) {
      window.NC.audio.setVolume(100);
      if (window.NC.ui.volumeController) {
        window.NC.ui.volumeController.syncValue(100);
      }
      window.NC.audio.resetAdvancedControls();
    }

    const fxIds = ['fx-reverb', 'fx-bass', 'fx-delay', 'fx-overdrive'];
    for (let i = 0; i < fxIds.length; i += 1) {
      if (state.windows[fxIds[i]]) {
        state.windows[fxIds[i]].created = false;
        state.windows[fxIds[i]].minimized = false;
      }
    }

    if (state.windows.audio && state.windows.audio.created && window.NC.audio) {
      const eng = getAudioEngineMeta(state.activeAudioEngine);
      state.playbackRate = 1.0;
      window.NC.audio.setAudioMode(eng ? eng.audioMode : 'nightcore');
    } else {
      state.playbackRate = 1.0;
      if (window.NC.ui.rateController) {
        window.NC.ui.rateController.syncValue(1.0);
      }
    }

    const wavInput = document.getElementById('wavFileNameInput');
    if (wavInput) {
      wavInput.value = buildNightcoreOutputName('', state.audioMode);
    }

    if (state.localImageUrl) {
      window.NC.resources.revokeUrlSafe(state.localImageUrl);
      state.localImageUrl = null;
    }
    state.selectedImage = null;
    state.selectedImageLabel = 'Ninguna';
    state.canvasTainted = false;
    state.videoCustomBuffer = null;
    state.videoCustomName = '';
    state.videoNameEdited = false;

    const localImgInput = document.getElementById('localImageInput');
    if (localImgInput) {
      localImgInput.value = '';
    }
    const videoAudInput = document.getElementById('videoAudioInput');
    if (videoAudInput) {
      videoAudInput.value = '';
    }
    const selectedInfo = document.getElementById('selectedImageInfo');
    if (selectedInfo) {
      selectedInfo.textContent = 'Ninguno';
    }

    if (window.NC.video) {
      window.NC.video.resetAdvancedControls();
      window.NC.video.refreshAudioSummary();
      window.NC.video.syncSuggestedVideoName(true);
      window.NC.video.drawFrame();
    }
    if (window.NC.audio) {
      window.NC.audio.updateAudioUi();
    }

    syncDispatcherUi();
    setStatus('Instancia reiniciada desde cero y lista para otro temazo :D', false, 'happy');
  }

  /* Pide confirmación si hay datos cargados antes de limpiar la instancia */
  function requestInstanceReset() {
    closeStartMenu();
    if (!hasLoadedInstanceData()) {
      resetInstanceData();
      return;
    }
    openConfirmModal(
      'Reiniciar instancia',
      'Tienes audio, fondo o efectos cargados ahora mismo. ¿Quieres limpiar todos los datos de esta sesión?',
      'Reiniciar todo',
      function () {
        resetInstanceData();
      }
    );
  }

  /* Minimiza una ventana conservando su contenido y pasando el foco si otra está abierta */
  function minimizeWindow(winId) {
    const state = window.NC.state;
    const winState = state.windows[winId];
    if (!winState || !winState.created) {
      return;
    }
    winState.minimized = true;
    if (state.focusedWindow === winId) {
      const ids = getAllWindowIds();
      let nextFocus = '';
      for (let i = 0; i < ids.length; i += 1) {
        const candidate = state.windows[ids[i]];
        if (ids[i] !== winId && candidate && candidate.created && !candidate.minimized) {
          nextFocus = ids[i];
          break;
        }
      }
      state.focusedWindow = nextFocus;
      if (nextFocus) {
        state.activeTab = nextFocus;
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

  /* Restablece la posición y ancho en cascada de todas las ventanas creadas */
  function resetWindowsLayout() {
    const state = window.NC.state;
    const defaults = {
      audio: { x: 18, y: 16, width: 720 },
      video: { x: 64, y: 52, width: 740 },
      'fx-reverb': { x: 96, y: 40, width: 420 },
      'fx-bass': { x: 132, y: 76, width: 420 },
      'fx-delay': { x: 168, y: 112, width: 420 },
      'fx-overdrive': { x: 204, y: 148, width: 420 }
    };

    const ids = getAllWindowIds();
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const winState = state.windows[id];
      const def = defaults[id];
      if (!winState || !def) {
        continue;
      }
      winState.expanded = false;
      winState.savedBounds = null;
      winState.x = def.x;
      winState.y = def.y;
      winState.width = def.width;
      clampWindowToDesk(id);
      applyWindowGeometry(id);
    }

    syncDispatcherUi();
    setStatus('Ventanas ordenadas en cascada :D', false);
  }

  /* Habilita arrastre fluido por rAF y GPU sobre barras de título */
  function bindWindowDragging() {
    const titlebars = document.querySelectorAll('.w2k-titlebar[data-drag-window]');
    for (let i = 0; i < titlebars.length; i += 1) {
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

  /* Actualiza los botones de presets rápidos según el registro del motor de audio */
  function renderRatePresets(mode) {
    const container = document.getElementById('ratePresetButtons');
    if (!container) {
      return;
    }
    const engine = typeof window.NC.getAudioEngineById === 'function'
      ? window.NC.getAudioEngineById(mode)
      : null;
    const rates = (engine && Array.isArray(engine.presets) && engine.presets.length > 0)
      ? engine.presets
      : ['1.05', '1.10', '1.20', '1.25', '1.30', '1.40'];
    container.textContent = '';
    for (let i = 0; i < rates.length; i += 1) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rate-preset';
      btn.setAttribute('data-rate', rates[i]);
      btn.textContent = rates[i] + 'x';
      container.appendChild(btn);
      if (i < rates.length - 1) {
        container.appendChild(document.createTextNode(' '));
      }
    }
  }
  function switchTab(targetTab) {
    restoreWindow(targetTab === 'video' ? 'video' : 'audio');
  }

  /* Enlaza los controles del DOM con los módulos de audio, Wallhaven y video */
  function bindEvents() {
    const state = window.NC.state;

    renderAudioEngineMenu();

    const ids = getAllWindowIds();
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const btn = getDispatcherButton(id);
      if (btn) {
        btn.addEventListener('click', function () {
          closeStartMenu();
          toggleWindow(id);
        });
      }
    }

    const btnStartMenu = document.getElementById('btnStartMenu');
    if (btnStartMenu) {
      btnStartMenu.addEventListener('click', function () {
        toggleStartMenu();
      });
    }

    const btnInstanceReset = document.getElementById('btnInstanceReset');
    if (btnInstanceReset) {
      btnInstanceReset.addEventListener('click', function () {
        requestInstanceReset();
      });
    }

    const startMenuPanel = document.getElementById('startMenuPanel');
    if (startMenuPanel) {
      startMenuPanel.addEventListener('click', function (ev) {
        const triggerBtn = ev.target.closest('.w2k-menu-trigger');
        if (triggerBtn) {
          const branch = triggerBtn.parentElement;
          if (branch && branch.hasAttribute('data-submenu-branch')) {
            const wasOpen = branch.classList.contains('is-open');
            const siblings = branch.parentElement ? branch.parentElement.querySelectorAll(':scope > [data-submenu-branch]') : [];
            for (let s = 0; s < siblings.length; s += 1) {
              siblings[s].classList.remove('is-open');
              const sibTrig = siblings[s].querySelector(':scope > .w2k-menu-trigger');
              if (sibTrig) {
                sibTrig.setAttribute('aria-expanded', 'false');
              }
            }
            branch.classList.toggle('is-open', !wasOpen);
            triggerBtn.setAttribute('aria-expanded', !wasOpen ? 'true' : 'false');
          }
          return;
        }

        const engineBtn = ev.target.closest('[data-open-engine]');
        if (engineBtn && !engineBtn.disabled) {
          const engId = engineBtn.getAttribute('data-open-engine');
          closeStartMenu();
          openAudioEngine(engId);
          return;
        }

        const winBtn = ev.target.closest('[data-open-window]');
        if (winBtn && !winBtn.disabled) {
          const targetWinId = winBtn.getAttribute('data-open-window');
          closeStartMenu();
          openProgramOrFxWindow(targetWinId);
        }
      });
    }

    document.addEventListener('pointerdown', function (ev) {
      const startWrap = document.getElementById('startMenuWrap');
      const panel = document.getElementById('startMenuPanel');
      if (panel && !panel.hidden && startWrap && !startWrap.contains(ev.target)) {
        closeStartMenu();
      }
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        const panel = document.getElementById('startMenuPanel');
        if (panel && !panel.hidden) {
          closeStartMenu();
          const startBtn = document.getElementById('btnStartMenu');
          if (startBtn) {
            startBtn.focus();
          }
        }
      }
    });

    const btnResetWindows = document.getElementById('btnResetWindows');
    if (btnResetWindows) {
      btnResetWindows.addEventListener('click', function () {
        closeStartMenu();
        resetWindowsLayout();
      });
    }

    const minButtons = document.querySelectorAll('[data-win-minimize]');
    for (let i = 0; i < minButtons.length; i += 1) {
      minButtons[i].addEventListener('click', function (ev) {
        const winId = ev.currentTarget.getAttribute('data-win-minimize');
        minimizeWindow(winId);
      });
    }

    const closeButtons = document.querySelectorAll('[data-win-close]');
    for (let i = 0; i < closeButtons.length; i += 1) {
      closeButtons[i].addEventListener('click', function (ev) {
        const winId = ev.currentTarget.getAttribute('data-win-close');
        requestCloseWindow(winId);
      });
    }

    const confirmAcceptBtn = document.getElementById('confirmModalAcceptBtn');
    if (confirmAcceptBtn) {
      confirmAcceptBtn.addEventListener('click', function () {
        const action = pendingConfirmAction;
        closeConfirmModal();
        if (typeof action === 'function') {
          action();
        }
      });
    }

    const confirmCancelBtn = document.getElementById('confirmModalCancelBtn');
    if (confirmCancelBtn) {
      confirmCancelBtn.addEventListener('click', function () {
        closeConfirmModal();
      });
    }

    const windowSections = document.querySelectorAll('.w2k-window[data-window-id]');
    for (let i = 0; i < windowSections.length; i += 1) {
      windowSections[i].addEventListener('pointerdown', function (ev) {
        if (
          ev.target.closest('[data-win-minimize]') ||
          ev.target.closest('[data-win-close]') ||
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
        const winIds = getAllWindowIds();
        for (let i = 0; i < winIds.length; i += 1) {
          clampWindowToDesk(winIds[i]);
          applyWindowGeometry(winIds[i]);
        }
        scheduleWorkspaceSync();
      });
    });

    bindWindowDragging();
    bindWindowResizing();
    const initialWinIds = getAllWindowIds();
    for (let i = 0; i < initialWinIds.length; i += 1) {
      clampWindowToDesk(initialWinIds[i]);
      applyWindowGeometry(initialWinIds[i]);
    }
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

    const audioEffectConfigs = [
      {
        prop: 'reverbMix',
        modeProp: 'reverbMode',
        ctrlName: 'reverbController',
        sliderId: 'reverbSlider',
        modeBtnId: 'reverbModeBtn',
        modeLabelId: 'reverbModeLabel',
        setter: 'setReverbMix'
      },
      {
        prop: 'bassBoost',
        modeProp: 'bassBoostMode',
        ctrlName: 'bassBoostController',
        sliderId: 'bassBoostSlider',
        modeBtnId: 'bassBoostModeBtn',
        modeLabelId: 'bassBoostModeLabel',
        setter: 'setBassBoost'
      },
      {
        prop: 'delayMix',
        modeProp: 'delayMode',
        ctrlName: 'delayController',
        sliderId: 'delaySlider',
        modeBtnId: 'delayModeBtn',
        modeLabelId: 'delayModeLabel',
        setter: 'setDelayMix'
      },
      {
        prop: 'overdriveMix',
        modeProp: 'overdriveSliderMode',
        ctrlName: 'overdriveController',
        sliderId: 'overdriveSlider',
        modeBtnId: 'overdriveModeBtn',
        modeLabelId: 'overdriveModeLabel',
        setter: 'setOverdriveMix'
      }
    ];

    for (let i = 0; i < audioEffectConfigs.length; i += 1) {
      const cfg = audioEffectConfigs[i];
      window.NC.ui[cfg.ctrlName] = createDualSliderController({
        inputEl: document.getElementById(cfg.sliderId),
        modeBtnEl: document.getElementById(cfg.modeBtnId),
        modeLabelEl: document.getElementById(cfg.modeLabelId),
        min: 0,
        max: 100,
        stepCoarse: 10,
        stepFine: 1,
        decimals: 0,
        initialMode: 'steps',
        getValue: function () {
          return state[cfg.prop];
        },
        onChange: function (newVal) {
          if (window.NC.audio && typeof window.NC.audio[cfg.setter] === 'function') {
            window.NC.audio[cfg.setter](newVal);
          }
        },
        onModeChange: function (newMode) {
          state[cfg.modeProp] = newMode;
        },
        formatModeLabel: function (mode) {
          return mode === 'steps' ? 'Modo actual: Pasos (10%)' : 'Modo actual: Precisión (1%)';
        }
      });
    }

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

    const ratePresetButtons = document.getElementById('ratePresetButtons');
    if (ratePresetButtons) {
      ratePresetButtons.addEventListener('click', function (ev) {
        const btn = ev.target.closest('.rate-preset');
        if (!btn) {
          return;
        }
        const rate = Number(btn.getAttribute('data-rate'));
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

    const fxCheckboxes = [
      { id: 'fxReverbEnabled', key: 'reverb' },
      { id: 'fxBassEnabled', key: 'bass' },
      { id: 'fxDelayEnabled', key: 'delay' },
      { id: 'fxOverdriveEnabled', key: 'overdrive' }
    ];
    for (let i = 0; i < fxCheckboxes.length; i += 1) {
      const cbCfg = fxCheckboxes[i];
      const cbEl = document.getElementById(cbCfg.id);
      if (cbEl) {
        cbEl.addEventListener('change', function (ev) {
          if (window.NC.audio && typeof window.NC.audio.setEffectEnabled === 'function') {
            window.NC.audio.setEffectEnabled(cbCfg.key, Boolean(ev.target.checked));
          }
        });
      }
    }

    const fxSubSliders = [
      { id: 'reverbDecaySlider', key: 'reverbDecay' },
      { id: 'reverbPreDelaySlider', key: 'reverbPreDelayMs' },
      { id: 'reverbHighpassSlider', key: 'reverbHighpassHz' },
      { id: 'reverbLowpassSlider', key: 'reverbLowpassHz' },
      { id: 'bassFreqSlider', key: 'bassFreqHz' },
      { id: 'bassQSlider', key: 'bassQ' },
      { id: 'bassCompSlider', key: 'bassCompDb' },
      { id: 'bassDriveSlider', key: 'bassDrive' },
      { id: 'delayTimeSlider', key: 'delayTimeMs' },
      { id: 'delayFeedbackSlider', key: 'delayFeedback' },
      { id: 'delayFilterSlider', key: 'delayFilterHz' },
      { id: 'delayHighpassSlider', key: 'delayHighpassHz' },
      { id: 'delayPingPongSlider', key: 'delayPingPong' },
      { id: 'overdriveHighpassSlider', key: 'overdriveHighpassHz' },
      { id: 'overdriveToneSlider', key: 'overdriveToneHz' },
      { id: 'overdriveCompSlider', key: 'overdriveCompDb' }
    ];
    for (let i = 0; i < fxSubSliders.length; i += 1) {
      const subCfg = fxSubSliders[i];
      const subEl = document.getElementById(subCfg.id);
      if (subEl) {
        syncSliderFill(subEl, 'steps');
        subEl.addEventListener('input', function (ev) {
          syncSliderFill(ev.target, 'steps');
          if (window.NC.audio && typeof window.NC.audio.setEffectParam === 'function') {
            window.NC.audio.setEffectParam(subCfg.key, Number(ev.target.value));
          }
        });
      }
    }

    const odModeSelect = document.getElementById('overdriveModeSelect');
    if (odModeSelect) {
      odModeSelect.addEventListener('change', function (ev) {
        if (window.NC.audio && typeof window.NC.audio.setEffectParam === 'function') {
          window.NC.audio.setEffectParam('overdriveMode', ev.target.value);
        }
      });
    }

    const fxResetBtns = document.querySelectorAll('[data-fx-reset]');
    for (let i = 0; i < fxResetBtns.length; i += 1) {
      fxResetBtns[i].addEventListener('click', function (ev) {
        const winId = ev.currentTarget.getAttribute('data-fx-reset');
        if (window.NC.audio && typeof window.NC.audio.resetSingleEffect === 'function') {
          window.NC.audio.resetSingleEffect(winId);
        }
      });
    }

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
        if (ev.target.disabled) {
          return;
        }
        state.videoAudioMode = ev.target.value;
        state.videoForcedCustomByLock = false;
        if (window.NC.video && typeof window.NC.video.syncEngineReferenceUi === 'function') {
          window.NC.video.syncEngineReferenceUi();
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
      if (window.NC.video && typeof window.NC.video.syncEngineReferenceUi === 'function') {
        window.NC.video.syncEngineReferenceUi();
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
      if (typeof window.NC.video.syncEngineReferenceUi === 'function') {
        window.NC.video.syncEngineReferenceUi();
      }
      window.NC.video.drawFrame();
    }
    if (window.NC.audio && typeof window.NC.audio.updateAudioUi === 'function') {
      window.NC.audio.updateAudioUi();
    }
    initPageTextAnimations(document);
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'video') {
      openProgramOrFxWindow('video');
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
    syncSliderFill: syncSliderFill,
    renderRatePresets: renderRatePresets,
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
      openAudioEngine: openAudioEngine,
      openProgramOrFxWindow: openProgramOrFxWindow,
      requestCloseWindow: requestCloseWindow,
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
