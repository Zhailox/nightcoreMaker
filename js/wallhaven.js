/* Cliente de Wallhaven, galería paginada de 5 en 5, SHINE!!!! e imagen local */
(function () {
  window.NC = window.NC || {};

  const API_PER_PAGE = 24;
  const UI_PER_PAGE = 5;
  const MAX_CACHED_API_PAGES = 12;
  const PROXY_MAX_IMAGE_BYTES = 4 * 1024 * 1024;
  let activeSearchAbort = null;

  /* Formatea el tamaño de archivo en KB o MB para mostrarlo en la galería */
  function formatFileSize(bytes) {
    const num = Number(bytes);
    if (!Number.isFinite(num) || num <= 0) {
      return '';
    }
    if (num >= 1024 * 1024) {
      return (num / (1024 * 1024)).toFixed(1) + ' MB';
    }
    return Math.max(1, Math.round(num / 1024)) + ' KB';
  }

  /* Ordena las URLs candidatas para el proxy priorizando versiones ligeras si supera 4 MB */
  function buildProxyCandidates(item) {
    const fileSize = Number(item && item.file_size) || 0;
    const isHeavy = fileSize > PROXY_MAX_IMAGE_BYTES;
    const thumbs = (item && item.thumbs) || {};
    const rawList = isHeavy
      ? [thumbs.original, thumbs.large, thumbs.small]
      : [item && item.path, thumbs.original, thumbs.large, thumbs.small];

    const candidates = [];
    for (let i = 0; i < rawList.length; i += 1) {
      const url = rawList[i];
      if (typeof url === 'string' && url && candidates.indexOf(url) === -1) {
        candidates.push(url);
      }
    }
    if (candidates.length === 0 && item && item.path) {
      candidates.push(item.path);
    }

    return {
      candidates: candidates,
      isHeavy: isHeavy
    };
  }

  /* Construye la máscara de categorías de Wallhaven garantizando al menos una activa */
  function buildCategoryMask() {
    const genEl = document.getElementById('catGeneral');
    const animeEl = document.getElementById('catAnime');
    const peopleEl = document.getElementById('catPeople');

    const g = genEl && genEl.checked ? '1' : '0';
    const a = animeEl && animeEl.checked ? '1' : '0';
    const p = peopleEl && peopleEl.checked ? '1' : '0';
    const mask = g + a + p;

    if (mask === '000') {
      if (animeEl) {
        animeEl.checked = true;
      }
      window.NC.ui.setStatus('Activamos Anime por defecto para no buscar al vacío bro :D', false);
      return '010';
    }
    return mask;
  }

  /* Genera un seed alfanumérico corto para el modo aleatorio SHINE!!!! */
  function createRandomSeed() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let out = '';
    for (let i = 0; i < 6; i += 1) {
      out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
  }

  /* Actualiza el texto informativo dentro del bloque de Wallhaven */
  function setWhMessage(text) {
    const el = document.getElementById('whStatusText');
    if (el) {
      el.textContent = text;
    }
  }

  /* Guarda una página de la API en caché limitando el máximo de entradas en memoria */
  function saveApiPageInCache(apiPage, payload) {
    const cache = window.NC.state.whApiCache;
    if (cache.has(apiPage)) {
      cache.delete(apiPage);
    }
    cache.set(apiPage, payload);
    if (cache.size > MAX_CACHED_API_PAGES) {
      const oldestKey = cache.keys().next().value;
      cache.delete(oldestKey);
    }
  }

  /* Pide una página de Wallhaven usando api/proxy.php en HTTP o fetch directo como respaldo */
  async function fetchApiPage(apiPage, signal) {
    const state = window.NC.state;
    if (state.whApiCache.has(apiPage)) {
      return state.whApiCache.get(apiPage);
    }

    const params = new URLSearchParams();
    if (state.whQuery.trim() !== '') {
      params.set('q', state.whQuery.trim());
    }
    params.set('categories', state.whCategories);
    params.set('purity', state.whPurity);
    params.set('sorting', state.whSorting);
    if (state.whAspectRatio) {
      params.set('ratios', state.whAspectRatio);
    }
    if (state.whSorting === 'random' && state.whSeed !== '') {
      params.set('seed', state.whSeed);
    }
    params.set('page', String(apiPage));

    const canUseProxy = window.location.protocol === 'http:' || window.location.protocol === 'https:';
    let responseData = null;

    if (canUseProxy) {
      let proxyHandledError = null;
      try {
        const proxyUrl = 'api/proxy.php?action=search&' + params.toString();
        const res = await fetch(proxyUrl, { signal: signal });
        const rawText = await res.text();

        if (rawText.trimStart().indexOf('<?php') !== 0) {
          if (res.status === 429) {
            proxyHandledError = new Error('¡Whoa, vamos muy rápido! Wallhaven nos pidió esperar unos segunditos antes de buscar más fondos :P.');
          } else {
            let parsed = null;
            try {
              parsed = JSON.parse(rawText);
            } catch (parseErr) {
              parsed = null;
            }
            if (!res.ok && parsed && parsed.error) {
              proxyHandledError = new Error(parsed.error + ' x_x');
            } else if (res.ok && parsed) {
              responseData = parsed;
            }
          }
        }
      } catch (err) {
        if (err && err.name === 'AbortError') {
          throw err;
        }
      }
      if (proxyHandledError) {
        throw proxyHandledError;
      }
    }

    if (!responseData) {
      try {
        const directUrl = 'https://wallhaven.cc/api/v1/search?' + params.toString();
        const directRes = await fetch(directUrl, { signal: signal });
        if (!directRes.ok) {
          throw new Error('Wallhaven no pudo responder ahora mismo.');
        }
        responseData = await directRes.json();
      } catch (err) {
        if (err && err.name === 'AbortError') {
          throw err;
        }
        throw new Error('No pudimos conectar con Wallhaven ahora mismo x_x Revisa tu internet, abre la página desde tu servidor local (localhost) o sube una imagen de tu PC.');
      }
    }

    if (!responseData || !Array.isArray(responseData.data) || !responseData.meta) {
      throw new Error('Wallhaven nos respondió algo raro esta vez x_x Prueba buscando otra palabra o dale a SHINE!!!!');
    }

    saveApiPageInCache(apiPage, responseData);
    return responseData;
  }

  /* Renderiza hasta 5 resultados en el contenedor de galería y actualiza paginación */
  function renderGallery(items, uiPage, totalItems) {
    const galleryEl = document.getElementById('whGallery');
    const pageInfoEl = document.getElementById('whPageInfo');
    const prevBtn = document.getElementById('whPrevBtn');
    const nextBtn = document.getElementById('whNextBtn');

    if (!galleryEl) {
      return;
    }

    galleryEl.innerHTML = '';

    const totalPages = totalItems > 0 ? Math.ceil(totalItems / UI_PER_PAGE) : 0;
    if (pageInfoEl) {
      pageInfoEl.textContent = 'Página ' + (totalPages > 0 ? uiPage : 0) + ' de ' + totalPages + ' (' + totalItems + ' resultados)';
    }
    if (prevBtn) {
      prevBtn.disabled = uiPage <= 1;
    }
    if (nextBtn) {
      nextBtn.disabled = totalPages === 0 || uiPage >= totalPages;
    }

    if (items.length === 0) {
      const emptyMsg = document.createElement('p');
      emptyMsg.textContent = 'No salió nada con esos filtros x_x Prueba otro tag o dale a SHINE!!!!';
      galleryEl.appendChild(emptyMsg);
      return;
    }

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const card = document.createElement('div');
      card.setAttribute('data-wh-id', item.id || String(i));

      const img = document.createElement('img');
      img.src = (item.thumbs && (item.thumbs.small || item.thumbs.large)) || item.path || '';
      img.alt = 'Wallpaper ' + (item.id || i);
      img.width = 160;
      img.loading = 'lazy';

      const metaLine = document.createElement('span');
      const resText = item.resolution ? item.resolution : 'tamaño desconocido';
      const fileSize = Number(item && item.file_size) || 0;
      const sizeText = formatFileSize(fileSize);
      const metaParts = [item.id || 'sin-id', resText];
      if (sizeText) {
        metaParts.push(sizeText);
      }
      if (fileSize > PROXY_MAX_IMAGE_BYTES) {
        metaParts.push('pesado: usará versión ligera');
      }
      metaLine.textContent = ' [' + metaParts.join(' - ') + '] ';

      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.textContent = 'Usar este fondo';
      useBtn.addEventListener('click', function () {
        selectWallhavenImage(item);
      });

      card.appendChild(img);
      card.appendChild(metaLine);
      card.appendChild(useBtn);
      galleryEl.appendChild(card);
    }

    if (window.NC.ui && window.NC.ui.dispatcher && typeof window.NC.ui.dispatcher.scheduleWorkspaceSync === 'function') {
      window.NC.ui.dispatcher.scheduleWorkspaceSync();
    }
  }

  /* Carga una página de galería de 5 en 5 combinando páginas de 24 de Wallhaven */
  async function loadGalleryPage(uiPage) {
    const state = window.NC.state;
    const ui = window.NC.ui;

    if (activeSearchAbort) {
      activeSearchAbort.abort();
    }
    activeSearchAbort = new AbortController();
    const signal = activeSearchAbort.signal;

    const targetPage = Math.max(1, uiPage);
    setWhMessage('Buscando fondos en Wallhaven (página ' + targetPage + ')...');

    try {
      const startIdx = (targetPage - 1) * UI_PER_PAGE;
      const firstApiPage = Math.floor(startIdx / API_PER_PAGE) + 1;
      const firstPayload = await fetchApiPage(firstApiPage, signal);
      if (signal.aborted) {
        return;
      }

      const totalItems = Number(firstPayload.meta && firstPayload.meta.total) || firstPayload.data.length;
      state.whTotalItems = totalItems;

      if (totalItems === 0 || firstPayload.data.length === 0) {
        state.whUiPage = 1;
        renderGallery([], 1, 0);
        setWhMessage('Wallhaven no encontró resultados para esa búsqueda x_x Cambia los filtros o pulsa SHINE!!!!');
        return;
      }

      const clampedMaxPage = Math.max(1, Math.ceil(totalItems / UI_PER_PAGE));
      const safePage = Math.min(targetPage, clampedMaxPage);
      const safeStart = (safePage - 1) * UI_PER_PAGE;
      const safeEnd = Math.min(totalItems - 1, safeStart + UI_PER_PAGE - 1);

      const apiPageStart = Math.floor(safeStart / API_PER_PAGE) + 1;
      const apiPageEnd = Math.floor(safeEnd / API_PER_PAGE) + 1;

      const startPayload = apiPageStart === firstApiPage
        ? firstPayload
        : await fetchApiPage(apiPageStart, signal);

      let endPayload = startPayload;
      if (apiPageEnd !== apiPageStart) {
        endPayload = await fetchApiPage(apiPageEnd, signal);
      }
      if (signal.aborted) {
        return;
      }

      const collected = [];
      for (let globalIdx = safeStart; globalIdx <= safeEnd; globalIdx += 1) {
        const currentApiPage = Math.floor(globalIdx / API_PER_PAGE) + 1;
        const localIdx = globalIdx % API_PER_PAGE;
        const sourcePayload = currentApiPage === apiPageStart ? startPayload : endPayload;
        if (sourcePayload && Array.isArray(sourcePayload.data) && sourcePayload.data[localIdx]) {
          collected.push(sourcePayload.data[localIdx]);
        }
      }

      state.whUiPage = safePage;
      renderGallery(collected, safePage, totalItems);
      setWhMessage('Mostrando ' + collected.length + ' fondos (página ' + safePage + ') :D');
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return;
      }
      setWhMessage(err.message || 'Error consultando Wallhaven.');
      ui.setStatus(err.message || 'Error consultando Wallhaven.', true);
    }
  }

  /* Lee los filtros actuales de la UI y lanza una nueva búsqueda desde la página 1 */
  function searchFromFilters() {
    const state = window.NC.state;
    const queryInput = document.getElementById('whQueryInput');
    const sortSelect = document.getElementById('whSortSelect');
    const ratioCheck = document.getElementById('whRatio16x9Check');

    state.whQuery = queryInput ? queryInput.value : 'retro';
    state.whCategories = buildCategoryMask();
    state.whPurity = '100';
    state.whSorting = sortSelect ? sortSelect.value : 'relevance';
    state.whAspectRatio = ratioCheck && ratioCheck.checked ? '16x9' : '';
    state.whSeed = '';
    state.whApiCache.clear();
    loadGalleryPage(1);
  }

  /* Lanza la búsqueda aleatoria SHINE!!!! usando las categorías activas y pureza SFW */
  function surpriseShine() {
    const state = window.NC.state;
    const ratioCheck = document.getElementById('whRatio16x9Check');
    state.whQuery = '';
    state.whCategories = buildCategoryMask();
    state.whPurity = '100';
    state.whSorting = 'random';
    state.whAspectRatio = ratioCheck && ratioCheck.checked ? '16x9' : '';
    state.whSeed = createRandomSeed();
    state.whApiCache.clear();
    window.NC.ui.setStatus('SHINE!!!! Trayendo fondos sorpresa anime/retro...', false);
    loadGalleryPage(1);
  }

  /* Comprueba si una imagen ya cargada puede leerse en un canvas sin error CORS */
  function isImageCanvasClean(img) {
    try {
      const testCanvas = document.createElement('canvas');
      testCanvas.width = 1;
      testCanvas.height = 1;
      const ctx = testCanvas.getContext('2d');
      ctx.drawImage(img, 0, 0, 1, 1);
      ctx.getImageData(0, 0, 1, 1);
      return true;
    } catch (err) {
      return false;
    }
  }

  /* Carga una URL de imagen con timeout y soporte opcional de crossOrigin */
  function loadHtmlImage(src, useAnonymousCors) {
    return new Promise(function (resolve, reject) {
      const img = new Image();
      let settled = false;

      const timerId = window.setTimeout(function () {
        if (!settled) {
          settled = true;
          reject(new Error('Tiempo de espera agotado al cargar la imagen.'));
        }
      }, 15000);

      if (useAnonymousCors) {
        img.crossOrigin = 'anonymous';
      }

      img.onload = function () {
        if (settled) {
          return;
        }
        settled = true;
        window.clearTimeout(timerId);
        resolve(img);
      };

      img.onerror = function () {
        if (settled) {
          return;
        }
        settled = true;
        window.clearTimeout(timerId);
        reject(new Error('No se pudo cargar la imagen desde el servidor remoto.'));
      };

      img.src = src;
    });
  }

  /* Actualiza la etiqueta del fondo activo y redibuja el canvas de vista previa */
  function applySelectedBackground(img, label, tainted) {
    const state = window.NC.state;
    state.selectedImage = img;
    state.selectedImageLabel = label;
    state.canvasTainted = tainted;

    const infoEl = document.getElementById('selectedImageInfo');
    if (infoEl) {
      infoEl.textContent = tainted ? label + ' (solo para mirar; sube una foto de tu PC si vas a grabar video)' : label;
    }

    if (window.NC.video && typeof window.NC.video.drawFrame === 'function') {
      window.NC.video.drawFrame();
    }
  }

  /* Descarga una imagen de Wallhaven mediante api/proxy.php con timeout de 15 s */
  async function fetchImageViaProxy(targetUrl, state) {
    const proxiedUrl = 'api/proxy.php?action=image&url=' + encodeURIComponent(targetUrl);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timerId = controller ? window.setTimeout(function () {
      controller.abort();
    }, 15000) : 0;
    let res;
    try {
      res = await fetch(proxiedUrl, controller ? { signal: controller.signal } : undefined);
    } catch (fetchErr) {
      if (fetchErr && fetchErr.name === 'AbortError') {
        return { img: null, error: 'El proxy tardó demasiado en bajar el fondo x_x Prueba con otro o sube una imagen de tu PC.' };
      }
      throw fetchErr;
    } finally {
      if (timerId) {
        window.clearTimeout(timerId);
      }
    }
    if (!res.ok) {
      let errText = '';
      try {
        const errJson = await res.json();
        if (errJson && errJson.error) {
          errText = errJson.error;
        }
      } catch (parseErr) {
        errText = '';
      }
      const message = res.status === 413
        ? (errText || 'El fondo elegido pesa demasiado para el proxy.') + ' Elige otro fondo o sube una imagen desde tu PC.'
        : (errText ? errText + ' Prueba eligiendo otro fondo o sube una imagen de tu PC.' : 'No pudimos bajar esa imagen ahora mismo.');
      return { img: null, error: message };
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.indexOf('image/') !== 0) {
      return { img: null, error: 'El servidor no devolvió una imagen válida.' };
    }

    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    window.NC.resources.registerTempObjectUrl(objectUrl, 0);
    state.localImageUrl = objectUrl;
    try {
      const proxiedImg = await loadHtmlImage(objectUrl, false);
      if (!isImageCanvasClean(proxiedImg)) {
        window.NC.resources.revokeUrlSafe(objectUrl);
        state.localImageUrl = null;
        return { img: null, error: 'No pudimos preparar esa imagen para el lienzo.' };
      }
      return { img: proxiedImg, error: null };
    } catch (imgErr) {
      window.NC.resources.revokeUrlSafe(objectUrl);
      state.localImageUrl = null;
      return { img: null, error: 'No pudimos decodificar la imagen descargada.' };
    }
  }

  /* Selecciona un wallpaper de Wallhaven usando api/proxy.php en HTTP/HTTPS */
  async function selectWallhavenImage(item) {
    const ui = window.NC.ui;
    const state = window.NC.state;
    const imageUrl = (item && item.path) || (item && item.thumbs && (item.thumbs.original || item.thumbs.large || item.thumbs.small));

    if (!imageUrl) {
      ui.setStatus('Ese fondo venía sin imagen disponible x_x Prueba eligiendo otro de la galería.', true);
      return;
    }

    ui.setStatus('Trayendo fondo "' + (item.id || 'wallhaven') + '", un seg...', false);

    if (state.localImageUrl) {
      window.NC.resources.revokeUrlSafe(state.localImageUrl);
      state.localImageUrl = null;
    }

    const canUseProxy = window.location.protocol === 'http:' || window.location.protocol === 'https:';
    if (canUseProxy) {
      let lastError = null;
      const plan = buildProxyCandidates(item);

      for (let i = 0; i < plan.candidates.length; i += 1) {
        const candidateUrl = plan.candidates[i];
        try {
          const result = await fetchImageViaProxy(candidateUrl, state);
          if (result.img) {
            const usedLighter = Boolean(item && item.path && candidateUrl !== item.path);
            applySelectedBackground(result.img, 'Wallhaven ' + (item.id || ''), false);
            if (usedLighter && plan.isHeavy) {
              ui.setStatus('¡Fondo "' + (item.id || '') + '" puesto en versión ligera (el original pasaba de 4 MB) :D', false);
            } else if (usedLighter) {
              ui.setStatus('¡Fondo "' + (item.id || '') + '" puesto en versión ligera para que no falle en el video! :D', false);
            } else {
              ui.setStatus('¡Fondo "' + (item.id || '') + '" puesto y listo para tu video! :D', false);
            }
            return;
          }
          if (result.error) {
            lastError = result.error;
          }
        } catch (err) {
          lastError = 'No pudimos conectar con el proxy local para traer ese fondo.';
        }
      }

      if (lastError) {
        ui.setStatus(lastError + ' x_x', true);
        return;
      }
    } else {
      try {
        const directImg = await loadHtmlImage(imageUrl, true);
        if (isImageCanvasClean(directImg)) {
          applySelectedBackground(directImg, 'Wallhaven ' + (item.id || ''), false);
          ui.setStatus('¡Fondo "' + (item.id || '') + '" puesto y listo para tu video! :D', false);
          return;
        }
      } catch (err) {
        console.warn('Carga directa falló sin servidor local:', err);
      }
    }

    try {
      const taintedImg = await loadHtmlImage(imageUrl, false);
      applySelectedBackground(taintedImg, 'Wallhaven ' + (item.id || ''), true);
      ui.setStatus('Este fondo de internet se puede ver aquí, pero el navegador no nos deja grabar el video con él x_x Prueba eligiendo otro fondo o sube una imagen guardada en tu PC.', true);
    } catch (err) {
      ui.setStatus('No pudimos abrir ese fondo x_x Prueba eligiendo otro de la galería o sube una imagen de tu PC.', true);
    }
  }

  /* Carga una imagen local elegida por el usuario sin bloqueos externos */
  async function loadLocalImage(file) {
    const state = window.NC.state;
    const ui = window.NC.ui;

    if (!file) {
      return;
    }
    if (!file.type || file.type.indexOf('image/') !== 0) {
      ui.setStatus('Ese archivo no es una imagen x_x Sube una foto en JPG, PNG o WEBP.', true);
      return;
    }

    if (state.localImageUrl) {
      window.NC.resources.revokeUrlSafe(state.localImageUrl);
      state.localImageUrl = null;
    }

    const objectUrl = URL.createObjectURL(file);
    window.NC.resources.registerTempObjectUrl(objectUrl, 0);
    state.localImageUrl = objectUrl;

    try {
      const img = await loadHtmlImage(objectUrl, false);
      applySelectedBackground(img, 'Local: ' + file.name, false);
      ui.setStatus('¡Imagen "' + file.name + '" cargada desde tu PC y lista! :D', false);
    } catch (err) {
      window.NC.resources.revokeUrlSafe(objectUrl);
      state.localImageUrl = null;
      ui.setStatus('Uy, no pudimos abrir esa imagen de tu PC x_x Prueba con otra foto.', true);
    }
  }

  window.NC.wallhaven = {
    buildCategoryMask: buildCategoryMask,
    searchFromFilters: searchFromFilters,
    surpriseShine: surpriseShine,
    loadGalleryPage: loadGalleryPage,
    selectWallhavenImage: selectWallhavenImage,
    loadLocalImage: loadLocalImage
  };
})();
