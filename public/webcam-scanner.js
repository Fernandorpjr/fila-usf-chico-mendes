// Módulo Reutilizável — Scanner de Documentos via Webcam USB (SISREG / Prévia)
(function (root) {
  'use strict';

  const LS_DEVICE_KEY = 'usf_webcam_device_id';
  const LS_PREFS_KEY = 'usf_webcam_prefs_v1';

  const RESOLUCOES = {
    fullhd: { label: 'Full HD (1920×1080 · Melhor OCR)', width: 1920, height: 1080 },
    hd: { label: 'HD (1280×720)', width: 1280, height: 720 },
    padrao: { label: 'Padrão (Compatível)', width: 800, height: 600 }
  };

  function avaliarQualidadePixels(rgba, width, height) {
    if (!rgba || !width || !height || width < 4 || height < 4 || rgba.length < width * height * 4) {
      return {
        status: 'ok',
        brilho: 128,
        nitidez: 20,
        titulo: 'Pronta para envio',
        dica: 'Confira se o nome, CNS e pedido estão legíveis na imagem.'
      };
    }

    const totalPixels = width * height;
    const lum = new Float32Array(totalPixels);
    let somaLum = 0;

    for (let i = 0; i < totalPixels; i++) {
      const idx = i * 4;
      const y = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      lum[i] = y;
      somaLum += y;
    }

    let somaGrad = 0;
    let amostras = 0;
    for (let y = 0; y < height - 1; y++) {
      const rowOffset = y * width;
      for (let x = 0; x < width - 1; x++) {
        const p = rowOffset + x;
        const dx = Math.abs(lum[p] - lum[p + 1]);
        const dy = Math.abs(lum[p] - lum[p + width]);
        somaGrad += (dx + dy) * 0.5;
        amostras++;
      }
    }

    const brilho = Math.round(somaLum / totalPixels);
    const nitidez = Number((amostras > 0 ? somaGrad / amostras : 0).toFixed(1));

    if (brilho < 55) {
      return {
        status: 'escuro',
        brilho,
        nitidez,
        titulo: '⚠️ Imagem escura',
        dica: 'Aproxime uma luminária ou melhore a iluminação sobre a ficha antes de enviar.'
      };
    }
    if (brilho > 225) {
      return {
        status: 'estourado',
        brilho,
        nitidez,
        titulo: '⚠️ Muita luz / reflexo',
        dica: 'Evite luz refletindo direto no papel para não apagar letras claras.'
      };
    }
    if (nitidez < 9) {
      return {
        status: 'tremido',
        brilho,
        nitidez,
        titulo: '⚠️ Imagem pode estar desfocada ou tremida',
        dica: 'Aproxime ou ajuste o foco da webcam e experimente o Timer 3s para segurar firme.'
      };
    }
    return {
      status: 'ok',
      brilho,
      nitidez,
      titulo: '✅ Nitidez e iluminação adequadas para OCR',
      dica: 'Confira na prévia se o texto e os números estão nítidos e clique em Usar Foto.'
    };
  }

  function calcularDimensoesCaptura(videoW, videoH, rotacaoDeg = 0, maxDim = 1600) {
    const wRaw = Number(videoW) || 0;
    const hRaw = Number(videoH) || 0;
    const rot = ((Number(rotacaoDeg) || 0) % 360 + 360) % 360;
    const swapped = rot === 90 || rot === 270;

    if (wRaw <= 0 || hRaw <= 0) {
      return { drawW: 0, drawH: 0, canvasW: 0, canvasH: 0, swapped, rotacaoDeg: rot };
    }

    let drawW = wRaw;
    let drawH = hRaw;
    if (drawW > maxDim || drawH > maxDim) {
      if (drawW >= drawH) {
        drawH = Math.round(drawH * (maxDim / drawW));
        drawW = maxDim;
      } else {
        drawW = Math.round(drawW * (maxDim / drawH));
        drawH = maxDim;
      }
    }

    return {
      drawW,
      drawH,
      canvasW: swapped ? drawH : drawW,
      canvasH: swapped ? drawW : drawH,
      swapped,
      rotacaoDeg: rot
    };
  }

  function formatarErroWebcam(err) {
    const name = String(err?.name || err?.code || '').trim();
    const msg = String(err?.message || err || '').trim();

    if (name === 'INSECURE_CONTEXT' || name === 'SecurityError') {
      return 'O navegador bloqueou a câmera porque o endereço não está em conexão segura (HTTPS ou localhost).';
    }
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Permissão da webcam negada. Clique no ícone de cadeado/câmera ao lado do endereço do site, libere a Câmera e clique em "Tentar Novamente".';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'Nenhuma webcam encontrada neste computador. Conecte a webcam na porta USB e clique em "Atualizar Câmeras".';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'A webcam está ocupada por outro programa (WhatsApp Web, Zoom, Meet ou outra aba). Feche o outro aplicativo e tente novamente.';
    }
    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
      return 'A resolução escolhida não foi aceita por esta webcam. Selecione "HD (1280×720)" ou "Padrão" e tente novamente.';
    }
    return msg
      ? `Não foi possível iniciar a webcam (${msg}). Verifique a conexão USB e as permissões do navegador.`
      : 'Não foi possível iniciar a webcam. Verifique a conexão USB e as permissões do navegador.';
  }

  const _state = {
    stream: null,
    opcoes: null,
    rotacao: 0,
    espelhar: false,
    realceOcr: true,
    resolucao: 'fullhd',
    deviceId: '',
    countdownId: null,
    timerSecondsLeft: 0,
    pendenteFile: null,
    pendenteUrl: '',
    filaArquivos: [],
    keyHandler: null,
    mounted: false,
    aberto: false
  };

  function carregarPrefs() {
    try {
      const savedDev = localStorage.getItem(LS_DEVICE_KEY) || '';
      if (savedDev) _state.deviceId = savedDev;
      const raw = localStorage.getItem(LS_PREFS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if ([0, 90, 180, 270].includes(Number(p.rotacao))) _state.rotacao = Number(p.rotacao);
        if (typeof p.espelhar === 'boolean') _state.espelhar = p.espelhar;
        if (typeof p.realceOcr === 'boolean') _state.realceOcr = p.realceOcr;
        if (p.resolucao && RESOLUCOES[p.resolucao]) _state.resolucao = p.resolucao;
      }
    } catch (_) {}
  }

  function salvarPrefs() {
    try {
      if (_state.deviceId) localStorage.setItem(LS_DEVICE_KEY, _state.deviceId);
      localStorage.setItem(LS_PREFS_KEY, JSON.stringify({
        rotacao: _state.rotacao,
        espelhar: _state.espelhar,
        realceOcr: _state.realceOcr,
        resolucao: _state.resolucao
      }));
    } catch (_) {}
  }

  function injetarEstilos() {
    if (typeof document === 'undefined' || document.getElementById('webcam-scanner-styles')) return;
    const style = document.createElement('style');
    style.id = 'webcam-scanner-styles';
    style.textContent = `
      #modal-webcam-scanner {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 10090;
        background: rgba(15, 23, 42, 0.82);
        align-items: center;
        justify-content: center;
        padding: 14px;
      }
      #modal-webcam-scanner.show { display: flex; }
      .wc-card {
        width: 100%;
        max-width: 960px;
        max-height: 94vh;
        background: #ffffff;
        border-radius: 16px;
        overflow: hidden;
        display: flex;
        flex-direction: column;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
        font-family: 'Nunito', Arial, sans-serif;
      }
      .wc-head {
        background: linear-gradient(135deg, #064e3b, #0f766e);
        color: #ffffff;
        padding: 12px 16px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }
      .wc-head-left { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .wc-title { font-size: 15.5px; font-weight: 900; }
      .wc-sub { font-size: 11.5px; opacity: 0.9; font-weight: 600; }
      .wc-head-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .wc-res-pill {
        background: rgba(255, 255, 255, 0.16);
        border: 1px solid rgba(255, 255, 255, 0.3);
        color: #ffffff;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 800;
        font-variant-numeric: tabular-nums;
      }
      .wc-body {
        padding: 14px 16px;
        overflow-y: auto;
        background: #f8fafc;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .wc-controls-bar {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        background: #ffffff;
        border: 1.5px solid #cbd5e1;
        border-radius: 11px;
        padding: 8px 10px;
      }
      .wc-controls-bar select {
        padding: 6px 9px;
        border: 1.5px solid #cbd5e1;
        border-radius: 8px;
        font-size: 12px;
        font-weight: 800;
        color: #0f172a;
        background: #ffffff;
        max-width: 240px;
      }
      .wc-toggle-check {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 12px;
        font-weight: 800;
        color: #0f172a;
        background: #f0fdf4;
        border: 1px solid #86efac;
        padding: 5px 9px;
        border-radius: 8px;
        cursor: pointer;
      }
      .wc-stage {
        position: relative;
        width: 100%;
        height: 410px;
        background: #020617;
        border-radius: 12px;
        overflow: hidden;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 2px solid #1e293b;
      }
      .wc-video {
        max-width: 100%;
        max-height: 100%;
        width: 100%;
        height: 100%;
        object-fit: contain;
        transition: transform 0.2s ease, filter 0.2s ease;
      }
      .wc-guide-overlay {
        pointer-events: none;
        position: absolute;
        inset: 7% 14%;
        border: 2px dashed rgba(52, 211, 153, 0.78);
        border-radius: 10px;
        box-shadow: 0 0 0 9999px rgba(2, 6, 23, 0.24);
        display: flex;
        align-items: flex-end;
        justify-content: center;
        padding-bottom: 8px;
      }
      .wc-guide-hint {
        background: rgba(15, 23, 42, 0.82);
        color: #ecfdf5;
        font-size: 11.5px;
        font-weight: 800;
        padding: 4px 10px;
        border-radius: 999px;
        border: 1px solid rgba(52, 211, 153, 0.5);
      }
      .wc-countdown {
        position: absolute;
        inset: 0;
        display: none;
        align-items: center;
        justify-content: center;
        background: rgba(2, 6, 23, 0.45);
        color: #ffffff;
        font-size: 86px;
        font-weight: 900;
        text-shadow: 0 4px 20px rgba(0, 0, 0, 0.7);
      }
      .wc-error-box {
        display: none;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        gap: 10px;
        padding: 24px;
        color: #f8fafc;
        max-width: 520px;
      }
      .wc-error-msg {
        font-size: 13.5px;
        font-weight: 700;
        line-height: 1.5;
        color: #fecaca;
      }
      .wc-review-wrap {
        display: none;
        flex-direction: column;
        gap: 10px;
      }
      .wc-review-stage {
        width: 100%;
        height: 410px;
        background: #0f172a;
        border-radius: 12px;
        border: 2px solid #16a34a;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        padding: 8px;
      }
      .wc-review-img {
        max-width: 100%;
        max-height: 100%;
        object-fit: contain;
        border-radius: 6px;
        background: #ffffff;
      }
      .wc-quality-badge {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 10px 12px;
        border-radius: 10px;
        font-size: 12.5px;
        font-weight: 800;
        border: 1.5px solid #cbd5e1;
      }
      .wc-quality-badge.ok { background: #ecfdf5; border-color: #6ee7b7; color: #065f46; }
      .wc-quality-badge.warn { background: #fffbeb; border-color: #fcd34d; color: #92400e; }
      .wc-actions-bar {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        justify-content: space-between;
      }
      .wc-actions-group { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
      .wc-queue-strip {
        display: none;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
        padding: 8px 10px;
        background: #ffffff;
        border: 1px solid #cbd5e1;
        border-radius: 10px;
      }
      .wc-queue-thumb {
        width: 48px;
        height: 48px;
        object-fit: cover;
        border-radius: 6px;
        border: 1.5px solid #16a34a;
      }
      @media (max-width: 720px) {
        .wc-stage, .wc-review-stage { height: 290px; }
      }
    `;
    document.head.appendChild(style);
  }

  function garantirModalMontado() {
    if (typeof document === 'undefined') return null;
    injetarEstilos();
    let modal = document.getElementById('modal-webcam-scanner');
    if (modal) return modal;

    carregarPrefs();
    modal = document.createElement('div');
    modal.id = 'modal-webcam-scanner';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'wc-modal-title');
    modal.addEventListener('click', (e) => {
      if (e.target === modal) fechar();
    });

    modal.innerHTML = `
      <div class="wc-card">
        <div class="wc-head">
          <div class="wc-head-left">
            <div class="wc-title" id="wc-modal-title">🎥 Scanner por Webcam USB</div>
            <div class="wc-sub" id="wc-modal-sub">Enquadre a ficha, confira a nitidez na prévia e envie para o OCR</div>
          </div>
          <div class="wc-head-right">
            <span id="wc-res-pill" class="wc-res-pill">⏳ Iniciando webcam...</span>
            <button type="button" class="previa-btn-close-red" onclick="WebcamScanner.fechar()" title="Fechar webcam">✕ Fechar</button>
          </div>
        </div>

        <div class="wc-body">
          <div class="wc-controls-bar">
            <select id="wc-device-select" title="Selecionar câmera/webcam USB" aria-label="Selecionar webcam"></select>
            <button type="button" class="btn btn-outline btn-sm" onclick="WebcamScanner.atualizarDispositivos(true)" title="Procurar webcams USB conectadas">🔄 Atualizar Câmeras</button>
            <select id="wc-res-select" title="Qualidade / Resolução" aria-label="Resolução da webcam">
              <option value="fullhd">Full HD (1920×1080 · Melhor OCR)</option>
              <option value="hd">HD (1280×720)</option>
              <option value="padrao">Padrão (Compatível)</option>
            </select>
            <button type="button" class="btn btn-outline btn-sm" onclick="WebcamScanner.girar90()" title="Girar visualização em 90 graus">🔄 Girar 90°</button>
            <button type="button" id="wc-btn-mirror" class="btn btn-outline btn-sm" onclick="WebcamScanner.toggleEspelhar()" title="Espelhar horizontalmente">🪞 Espelhar</button>
            <label class="wc-toggle-check" title="Aumenta levemente o contraste para destacar letras na leitura OCR">
              <input type="checkbox" id="wc-chk-realce" checked>
              <span>✨ Realce OCR</span>
            </label>
          </div>

          <div id="wc-live-wrap">
            <div class="wc-stage" id="wc-stage-live">
              <video id="wc-video" class="wc-video" playsinline autoplay muted></video>
              <div class="wc-guide-overlay" id="wc-guide-overlay">
                <span class="wc-guide-hint">📄 Enquadre a ficha dentro da moldura · Boa luz · Barra de Espaço captura</span>
              </div>
              <div class="wc-countdown" id="wc-countdown">3</div>
              <div class="wc-error-box" id="wc-error-box">
                <div style="font-size:34px;">📷</div>
                <div class="wc-error-msg" id="wc-error-msg">Não foi possível abrir a webcam.</div>
                <button type="button" class="btn btn-green btn-sm" onclick="WebcamScanner.iniciarStream()">🔄 Tentar Novamente</button>
              </div>
            </div>

            <div class="wc-actions-bar" style="margin-top:10px;">
              <div class="wc-actions-group">
                <button type="button" id="wc-btn-capturar" class="btn btn-green" style="font-weight:900;padding:10px 18px;font-size:14px;" onclick="WebcamScanner.capturarAgora()">📸 Capturar Foto (Espaço)</button>
                <button type="button" id="wc-btn-timer" class="btn btn-primary btn-sm" style="padding:10px 14px;" onclick="WebcamScanner.iniciarTimer3s()">⏱️ Timer 3s (Mãos Livres)</button>
              </div>
              <div class="wc-actions-group">
                <button type="button" id="wc-btn-enviar-fila" class="btn btn-teal btn-sm" style="display:none;padding:10px 14px;font-weight:900;" onclick="WebcamScanner.enviarSomenteFila()">✅ Enviar para OCR</button>
              </div>
            </div>
          </div>

          <div id="wc-review-wrap" class="wc-review-wrap">
            <div class="wc-review-stage">
              <img id="wc-review-img" class="wc-review-img" alt="Prévia capturada pela webcam">
            </div>
            <div id="wc-quality-badge" class="wc-quality-badge ok">
              <span id="wc-quality-titulo">✅ Nitidez e iluminação adequadas</span>
              <span id="wc-quality-dica" style="font-weight:700;opacity:0.9;"></span>
            </div>
            <div class="wc-actions-bar">
              <div class="wc-actions-group">
                <button type="button" id="wc-btn-usar" class="btn btn-green" style="font-weight:900;padding:10px 18px;font-size:14px;" onclick="WebcamScanner.confirmarCaptura()">✅ Usar Foto e Escanear (OCR)</button>
                <button type="button" id="wc-btn-outra" class="btn btn-primary btn-sm" style="padding:10px 14px;font-weight:800;" onclick="WebcamScanner.guardarEContinuar()">➕ Guardar e Tirar Outra Página</button>
              </div>
              <button type="button" class="btn btn-outline btn-sm" style="padding:10px 14px;font-weight:800;" onclick="WebcamScanner.voltarParaCamera()">🔄 Tirar Novamente</button>
            </div>
          </div>

          <div id="wc-queue-strip" class="wc-queue-strip"></div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    const selDev = document.getElementById('wc-device-select');
    if (selDev) {
      selDev.addEventListener('change', () => {
        _state.deviceId = selDev.value || '';
        salvarPrefs();
        iniciarStream();
      });
    }
    const selRes = document.getElementById('wc-res-select');
    if (selRes) {
      selRes.value = _state.resolucao;
      selRes.addEventListener('change', () => {
        _state.resolucao = selRes.value in RESOLUCOES ? selRes.value : 'fullhd';
        salvarPrefs();
        iniciarStream();
      });
    }
    const chkRealce = document.getElementById('wc-chk-realce');
    if (chkRealce) {
      chkRealce.checked = _state.realceOcr;
      chkRealce.addEventListener('change', () => {
        _state.realceOcr = Boolean(chkRealce.checked);
        salvarPrefs();
        aplicarTransformPreview();
      });
    }

    _state.mounted = true;
    return modal;
  }

  function aplicarTransformPreview() {
    const video = document.getElementById('wc-video');
    if (!video) return;
    const scaleX = _state.espelhar ? -1 : 1;
    video.style.transform = `rotate(${_state.rotacao}deg) scaleX(${scaleX})`;
    video.style.filter = _state.realceOcr ? 'contrast(1.12) brightness(1.03)' : 'none';
    const btnMirror = document.getElementById('wc-btn-mirror');
    if (btnMirror) {
      btnMirror.style.background = _state.espelhar ? '#dcfce7' : '';
      btnMirror.style.borderColor = _state.espelhar ? '#16a34a' : '';
    }
  }

  function cancelarTimer() {
    if (_state.countdownId) {
      clearInterval(_state.countdownId);
      _state.countdownId = null;
    }
    _state.timerSecondsLeft = 0;
    const cd = document.getElementById('wc-countdown');
    if (cd) cd.style.display = 'none';
  }

  function pararStream() {
    cancelarTimer();
    if (_state.stream) {
      try {
        _state.stream.getTracks().forEach((t) => {
          try { t.stop(); } catch (_) {}
        });
      } catch (_) {}
      _state.stream = null;
    }
    const video = document.getElementById('wc-video');
    if (video) {
      try { video.pause(); } catch (_) {}
      video.srcObject = null;
    }
  }

  function limparPendente() {
    _state.pendenteFile = null;
    if (_state.pendenteUrl) {
      try { URL.revokeObjectURL(_state.pendenteUrl); } catch (_) {}
      _state.pendenteUrl = '';
    }
    const revImg = document.getElementById('wc-review-img');
    if (revImg) revImg.removeAttribute('src');
  }

  function renderFilaThumbs() {
    const strip = document.getElementById('wc-queue-strip');
    const btnEnviarFila = document.getElementById('wc-btn-enviar-fila');
    const total = _state.filaArquivos.length;
    if (btnEnviarFila) {
      btnEnviarFila.style.display = total > 0 ? 'inline-flex' : 'none';
      btnEnviarFila.textContent = `✅ Enviar ${total} Foto(s) para OCR`;
    }
    if (!strip) return;
    if (total === 0) {
      strip.style.display = 'none';
      strip.innerHTML = '';
      return;
    }
    strip.style.display = 'flex';
    strip.innerHTML = `<span style="font-size:12px;font-weight:900;color:#065f46;">📎 ${total} página(s) pronta(s):</span>` +
      _state.filaArquivos.map((item, idx) =>
        `<img class="wc-queue-thumb" src="${item.url}" alt="Página ${idx + 1}" title="Página ${idx + 1}">`
      ).join('');
  }

  function limparFila() {
    _state.filaArquivos.forEach((item) => {
      try { if (item.url) URL.revokeObjectURL(item.url); } catch (_) {}
    });
    _state.filaArquivos = [];
    renderFilaThumbs();
  }

  async function atualizarDispositivos(forcarToast = false) {
    const sel = document.getElementById('wc-device-select');
    if (!sel || !navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === 'videoinput');
      sel.innerHTML = '';
      if (cams.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'Nenhuma webcam detectada';
        sel.appendChild(opt);
        if (forcarToast && typeof window.showToast === 'function') {
          window.showToast('Nenhuma webcam USB detectada no momento.', true);
        }
        return;
      }
      cams.forEach((cam, idx) => {
        const opt = document.createElement('option');
        opt.value = cam.deviceId || '';
        opt.textContent = cam.label || `Webcam USB ${idx + 1}`;
        sel.appendChild(opt);
      });
      if (_state.deviceId && cams.some((c) => c.deviceId === _state.deviceId)) {
        sel.value = _state.deviceId;
      } else {
        _state.deviceId = cams[0].deviceId || '';
        sel.value = _state.deviceId;
      }
      if (forcarToast && typeof window.showToast === 'function') {
        window.showToast(`🎥 ${cams.length} câmera(s) detectada(s).`);
      }
    } catch (_) {}
  }

  function mostrarErroWebcam(err) {
    const errBox = document.getElementById('wc-error-box');
    const errMsg = document.getElementById('wc-error-msg');
    const guide = document.getElementById('wc-guide-overlay');
    const resPill = document.getElementById('wc-res-pill');
    if (errMsg) errMsg.textContent = formatarErroWebcam(err);
    if (errBox) errBox.style.display = 'flex';
    if (guide) guide.style.display = 'none';
    if (resPill) resPill.textContent = '⚠️ Sem câmera';
  }

  async function iniciarStream() {
    if (!_state.aberto) return;
    pararStream();

    const errBox = document.getElementById('wc-error-box');
    const guide = document.getElementById('wc-guide-overlay');
    const resPill = document.getElementById('wc-res-pill');
    const video = document.getElementById('wc-video');
    if (errBox) errBox.style.display = 'none';
    if (guide) guide.style.display = 'flex';
    if (resPill) resPill.textContent = '⏳ Abrindo webcam...';

    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      mostrarErroWebcam({ name: 'INSECURE_CONTEXT' });
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      mostrarErroWebcam({ name: 'NotFoundError' });
      return;
    }

    const resCfg = RESOLUCOES[_state.resolucao] || RESOLUCOES.fullhd;
    const videoConstraints = {
      width: { ideal: resCfg.width },
      height: { ideal: resCfg.height }
    };
    if (_state.deviceId) {
      videoConstraints.deviceId = { ideal: _state.deviceId };
    }

    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
    } catch (err) {
      // Fallback compatível caso a câmera rejeite resolução Full HD ou deviceId salvo
      if (err && (err.name === 'OverconstrainedError' || err.name === 'ConstraintNotSatisfiedError' || _state.deviceId)) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } catch (err2) {
          mostrarErroWebcam(err2);
          return;
        }
      } else {
        mostrarErroWebcam(err);
        return;
      }
    }

    if (!_state.aberto) {
      try { stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      return;
    }

    _state.stream = stream;
    if (video) {
      video.srcObject = stream;
      try { await video.play(); } catch (_) {}
    }
    aplicarTransformPreview();

    const atualizarBadgeResolucao = () => {
      if (!video || !resPill) return;
      const vw = video.videoWidth || 0;
      const vh = video.videoHeight || 0;
      if (vw && vh) {
        const tag = vw >= 1900 ? 'Full HD' : vw >= 1200 ? 'HD' : 'OK';
        resPill.textContent = `🟢 ${vw}×${vh} ${tag}`;
      }
    };
    if (video) {
      video.onloadedmetadata = atualizarBadgeResolucao;
      setTimeout(atualizarBadgeResolucao, 250);
    }

    const track = stream.getVideoTracks()[0];
    const settings = track && typeof track.getSettings === 'function' ? track.getSettings() : null;
    if (settings && settings.deviceId) {
      _state.deviceId = settings.deviceId;
      salvarPrefs();
    }
    await atualizarDispositivos(false);
  }

  function mostrarLive() {
    const liveWrap = document.getElementById('wc-live-wrap');
    const revWrap = document.getElementById('wc-review-wrap');
    if (liveWrap) liveWrap.style.display = 'block';
    if (revWrap) revWrap.style.display = 'none';
  }

  function mostrarReview(url, qualidade) {
    const liveWrap = document.getElementById('wc-live-wrap');
    const revWrap = document.getElementById('wc-review-wrap');
    const revImg = document.getElementById('wc-review-img');
    const qBox = document.getElementById('wc-quality-badge');
    const qTit = document.getElementById('wc-quality-titulo');
    const qDica = document.getElementById('wc-quality-dica');
    const btnOutra = document.getElementById('wc-btn-outra');

    if (revImg) revImg.src = url;
    if (qBox) qBox.className = `wc-quality-badge ${qualidade.status === 'ok' ? 'ok' : 'warn'}`;
    if (qTit) qTit.textContent = `${qualidade.titulo} (Brilho ${qualidade.brilho} · Nitidez ${qualidade.nitidez})`;
    if (qDica) qDica.textContent = qualidade.dica;

    const maxArq = Number(_state.opcoes?.maxArquivos) || 1;
    const permitirMulti = Boolean(_state.opcoes?.permitirMultiplas) && (_state.filaArquivos.length + 1 < maxArq);
    if (btnOutra) btnOutra.style.display = permitirMulti ? 'inline-flex' : 'none';

    if (liveWrap) liveWrap.style.display = 'none';
    if (revWrap) revWrap.style.display = 'flex';
  }

  function medirQualidadeCanvas(canvas) {
    try {
      const sampleW = Math.min(240, canvas.width);
      const sampleH = Math.max(4, Math.round(canvas.height * (sampleW / canvas.width)));
      const probe = document.createElement('canvas');
      probe.width = sampleW;
      probe.height = sampleH;
      const pCtx = probe.getContext('2d');
      pCtx.drawImage(canvas, 0, 0, sampleW, sampleH);
      const imgData = pCtx.getImageData(0, 0, sampleW, sampleH);
      const res = avaliarQualidadePixels(imgData.data, sampleW, sampleH);
      probe.width = 0;
      probe.height = 0;
      return res;
    } catch (_) {
      return avaliarQualidadePixels(null, 0, 0);
    }
  }

  function capturarAgora() {
    cancelarTimer();
    const video = document.getElementById('wc-video');
    if (!video || !video.videoWidth || !video.videoHeight) {
      if (typeof window.showToast === 'function') window.showToast('⏳ Aguarde a webcam carregar a imagem.', true);
      return;
    }

    const dims = calcularDimensoesCaptura(video.videoWidth, video.videoHeight, _state.rotacao, 1600);
    if (!dims.canvasW || !dims.canvasH) return;

    const canvas = document.createElement('canvas');
    canvas.width = dims.canvasW;
    canvas.height = dims.canvasH;
    const ctx = canvas.getContext('2d');

    try {
      ctx.save();
      ctx.translate(dims.canvasW / 2, dims.canvasH / 2);
      if (dims.rotacaoDeg) ctx.rotate((dims.rotacaoDeg * Math.PI) / 180);
      if (_state.espelhar) ctx.scale(-1, 1);
      if (_state.realceOcr && typeof ctx.filter !== 'undefined') {
        ctx.filter = 'contrast(1.18) brightness(1.04)';
      }
      ctx.drawImage(video, -dims.drawW / 2, -dims.drawH / 2, dims.drawW, dims.drawH);
      ctx.restore();

      const qualidade = medirQualidadeCanvas(canvas);
      canvas.toBlob((blob) => {
        if (!blob) {
          if (typeof window.showToast === 'function') window.showToast('Erro ao capturar foto da webcam.', true);
          return;
        }
        limparPendente();
        let file = blob;
        try {
          file = new File([blob], `webcam_doc_${Date.now()}.jpg`, { type: 'image/jpeg' });
        } catch (_) {
          file.name = `webcam_doc_${Date.now()}.jpg`;
        }
        _state.pendenteFile = file;
        _state.pendenteUrl = URL.createObjectURL(blob);
        mostrarReview(_state.pendenteUrl, qualidade);
      }, 'image/jpeg', 0.90);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  function iniciarTimer3s() {
    cancelarTimer();
    const cd = document.getElementById('wc-countdown');
    let sec = 3;
    _state.timerSecondsLeft = sec;
    if (cd) {
      cd.textContent = String(sec);
      cd.style.display = 'flex';
    }
    _state.countdownId = setInterval(() => {
      sec--;
      _state.timerSecondsLeft = sec;
      if (sec <= 0) {
        cancelarTimer();
        capturarAgora();
      } else if (cd) {
        cd.textContent = String(sec);
      }
    }, 1000);
  }

  function voltarParaCamera() {
    limparPendente();
    mostrarLive();
    if (!_state.stream) iniciarStream();
  }

  function guardarEContinuar() {
    if (!_state.pendenteFile) return;
    _state.filaArquivos.push({ file: _state.pendenteFile, url: _state.pendenteUrl });
    _state.pendenteFile = null;
    _state.pendenteUrl = '';
    renderFilaThumbs();
    mostrarLive();
    if (!_state.stream) iniciarStream();
  }

  function entregarArquivos(arquivos) {
    const cb = _state.opcoes && typeof _state.opcoes.onCapturar === 'function' ? _state.opcoes.onCapturar : null;
    fechar();
    if (cb && arquivos.length > 0) cb(arquivos);
  }

  function confirmarCaptura() {
    const todos = _state.filaArquivos.map((x) => x.file);
    if (_state.pendenteFile) todos.push(_state.pendenteFile);
    entregarArquivos(todos);
  }

  function enviarSomenteFila() {
    const todos = _state.filaArquivos.map((x) => x.file);
    entregarArquivos(todos);
  }

  function girar90() {
    _state.rotacao = (_state.rotacao + 90) % 360;
    salvarPrefs();
    aplicarTransformPreview();
  }

  function toggleEspelhar() {
    _state.espelhar = !_state.espelhar;
    salvarPrefs();
    aplicarTransformPreview();
  }

  function fechar() {
    if (!_state.aberto && !_state.stream) return;
    _state.aberto = false;
    pararStream();
    limparPendente();
    limparFila();
    if (_state.keyHandler && typeof document !== 'undefined') {
      document.removeEventListener('keydown', _state.keyHandler);
      _state.keyHandler = null;
    }
    const modal = typeof document !== 'undefined' ? document.getElementById('modal-webcam-scanner') : null;
    if (modal) modal.classList.remove('show');
  }

  function abrir(opcoes = {}) {
    const modal = garantirModalMontado();
    if (!modal) return;
    fechar();
    _state.opcoes = opcoes;
    _state.aberto = true;

    const tit = document.getElementById('wc-modal-title');
    const sub = document.getElementById('wc-modal-sub');
    if (tit) tit.textContent = opcoes.titulo || '🎥 Scanner por Webcam USB';
    if (sub) sub.textContent = opcoes.subtitulo || 'Enquadre a ficha, confira a nitidez na prévia e envie para o OCR';

    mostrarLive();
    renderFilaThumbs();
    modal.classList.add('show');

    _state.keyHandler = (e) => {
      if (!_state.aberto) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        fechar();
      } else if (e.code === 'Space' && !_state.pendenteFile) {
        const tag = (e.target && e.target.tagName) || '';
        if (!['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(tag)) {
          e.preventDefault();
          capturarAgora();
        }
      }
    };
    document.addEventListener('keydown', _state.keyHandler);
    iniciarStream();
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && _state.aberto) fechar();
    });
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', fechar);
    }
  }

  const api = {
    abrir,
    fechar,
    iniciarStream,
    atualizarDispositivos,
    capturarAgora,
    iniciarTimer3s,
    voltarParaCamera,
    guardarEContinuar,
    confirmarCaptura,
    enviarSomenteFila,
    girar90,
    toggleEspelhar,
    avaliarQualidadePixels,
    calcularDimensoesCaptura,
    formatarErroWebcam
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.WebcamScanner = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
