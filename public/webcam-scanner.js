// Módulo Reutilizável — Scanner de Documentos A4 via Webcam USB (SISREG / Prévia)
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
        dica: 'Aproxime uma luminária ou melhore a iluminação sobre a folha A4.'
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
        titulo: '⚠️ Pode estar fora de foco ou tremida',
        dica: 'Ajuste o foco/distância da webcam e use o Timer 3s/5s para segurar firme.'
      };
    }
    return {
      status: 'ok',
      brilho,
      nitidez,
      titulo: '✅ Nitidez e iluminação adequadas para OCR',
      dica: 'Confira os textos na prévia A4 e clique em Usar Foto.'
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

  function calcularRecorteA4(videoW, videoH, opcoes = {}) {
    const vw = Number(videoW) || 0;
    const vh = Number(videoH) || 0;
    const rot = ((Number(opcoes.rotacao) || 0) % 360 + 360) % 360;
    const swapped = rot === 90 || rot === 270;
    const modo = opcoes.modo === 'horizontal' ? 'horizontal' : 'a4_vertical';
    const zoomNum = Number(opcoes.zoom);
    const zoom = Number.isFinite(zoomNum) ? Math.max(1, Math.min(2.2, zoomNum)) : 1;
    const maxDim = Number(opcoes.maxDim) > 0 ? Number(opcoes.maxDim) : 1600;

    if (vw <= 0 || vh <= 0) {
      return { outW: 0, outH: 0, drawScale: 1, videoW: vw, videoH: vh, rotacaoDeg: rot, swapped, modo, zoom };
    }

    const effW = swapped ? vh : vw;
    const effH = swapped ? vw : vh;
    const targetAspect = modo === 'horizontal' ? (297 / 210) : (210 / 297);

    let cropW;
    let cropH;
    if (effW / effH > targetAspect) {
      cropH = effH;
      cropW = effH * targetAspect;
    } else {
      cropW = effW;
      cropH = effW / targetAspect;
    }

    const zoomedW = cropW / zoom;
    const zoomedH = cropH / zoom;
    const drawScale = Math.min(1, maxDim / Math.max(zoomedW, zoomedH));
    const outW = Math.max(1, Math.round(zoomedW * drawScale));
    const outH = Math.max(1, Math.round(zoomedH * drawScale));

    return {
      outW,
      outH,
      drawScale,
      videoW: vw,
      videoH: vh,
      rotacaoDeg: rot,
      swapped,
      modo,
      zoom
    };
  }

  function desenharFrameNoCanvas(ctx, video, dims, espelhar, realceOcr) {
    if (!ctx || !video || !dims || !dims.outW || !dims.outH) return;
    ctx.save();
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, dims.outW, dims.outH);
    ctx.translate(dims.outW / 2, dims.outH / 2);
    if (dims.rotacaoDeg) ctx.rotate((dims.rotacaoDeg * Math.PI) / 180);
    ctx.scale(espelhar ? -dims.drawScale : dims.drawScale, dims.drawScale);
    if (realceOcr && typeof ctx.filter !== 'undefined') {
      ctx.filter = 'contrast(1.18) brightness(1.04)';
    } else if (typeof ctx.filter !== 'undefined') {
      ctx.filter = 'none';
    }
    ctx.drawImage(video, -dims.videoW / 2, -dims.videoH / 2, dims.videoW, dims.videoH);
    ctx.restore();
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
      return 'Nenhuma webcam encontrada neste computador. Conecte a webcam na porta USB e clique em "Atualizar".';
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
    modo: 'a4_vertical',
    zoom: 1,
    deviceId: '',
    countdownId: null,
    rafId: null,
    lastLiveQualityCheckMs: 0,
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
        if (p.modo === 'horizontal' || p.modo === 'a4_vertical') _state.modo = p.modo;
        const z = Number(p.zoom);
        if (Number.isFinite(z) && z >= 1 && z <= 2.2) _state.zoom = Number(z.toFixed(2));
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
        resolucao: _state.resolucao,
        modo: _state.modo,
        zoom: _state.zoom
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
        background: rgba(15, 23, 42, 0.84);
        align-items: center;
        justify-content: center;
        padding: 12px;
      }
      #modal-webcam-scanner.show { display: flex; }
      .wc-card {
        width: 100%;
        max-width: 1080px;
        max-height: 95vh;
        background: #ffffff;
        border-radius: 16px;
        overflow: hidden;
        display: flex;
        flex-direction: column;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.48);
        font-family: 'Nunito', Arial, sans-serif;
      }
      .wc-head {
        background: linear-gradient(135deg, #064e3b, #0f766e);
        color: #ffffff;
        padding: 11px 16px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }
      .wc-head-left { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .wc-title { font-size: 15.5px; font-weight: 900; }
      .wc-sub { font-size: 11.5px; opacity: 0.92; font-weight: 600; }
      .wc-head-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .wc-res-pill {
        background: rgba(255, 255, 255, 0.16);
        border: 1px solid rgba(255, 255, 255, 0.32);
        color: #ffffff;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 800;
        font-variant-numeric: tabular-nums;
      }
      .wc-body {
        padding: 14px;
        overflow-y: auto;
        background: #f1f5f9;
        display: grid;
        grid-template-columns: minmax(0, 1fr) 310px;
        gap: 14px;
        align-items: start;
      }
      .wc-viewport-col {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        background: #0f172a;
        border-radius: 14px;
        padding: 12px;
        min-height: 540px;
        position: relative;
      }
      .wc-stage {
        position: relative;
        aspect-ratio: 210 / 297;
        height: min(72vh, 600px);
        max-width: 100%;
        width: auto;
        background: #020617;
        border-radius: 10px;
        overflow: hidden;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 2px solid #334155;
        box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
      }
      .wc-stage.wc-stage--landscape {
        aspect-ratio: 297 / 210;
        width: 100%;
        height: auto;
        max-height: min(64vh, 520px);
      }
      .wc-live-canvas {
        width: 100%;
        height: 100%;
        display: block;
        object-fit: contain;
        background: #020617;
      }
      .wc-guide-overlay {
        pointer-events: none;
        position: absolute;
        inset: 4.5%;
        border: 2px dashed rgba(52, 211, 153, 0.85);
        border-radius: 8px;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        align-items: center;
        padding: 6px;
      }
      .wc-guide-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        width: 100%;
        gap: 6px;
      }
      .wc-guide-tag {
        background: rgba(15, 23, 42, 0.82);
        color: #ecfdf5;
        font-size: 11px;
        font-weight: 800;
        padding: 3px 9px;
        border-radius: 999px;
        border: 1px solid rgba(52, 211, 153, 0.5);
      }
      .wc-live-quality {
        background: rgba(15, 23, 42, 0.84);
        color: #e2e8f0;
        font-size: 11px;
        font-weight: 800;
        padding: 3px 9px;
        border-radius: 999px;
        border: 1px solid rgba(148, 163, 184, 0.45);
      }
      .wc-live-quality.ok { color: #bbf7d0; border-color: rgba(74, 222, 128, 0.65); }
      .wc-live-quality.warn { color: #fde68a; border-color: rgba(251, 191, 36, 0.7); }
      .wc-guide-hint {
        background: rgba(15, 23, 42, 0.84);
        color: #f8fafc;
        font-size: 11px;
        font-weight: 800;
        padding: 4px 10px;
        border-radius: 999px;
        text-align: center;
      }
      .wc-countdown {
        position: absolute;
        inset: 0;
        display: none;
        align-items: center;
        justify-content: center;
        background: rgba(2, 6, 23, 0.52);
        color: #ffffff;
        font-size: 92px;
        font-weight: 900;
        text-shadow: 0 4px 20px rgba(0, 0, 0, 0.75);
      }
      .wc-error-box {
        position: absolute;
        inset: 0;
        display: none;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        gap: 10px;
        padding: 22px;
        background: rgba(2, 6, 23, 0.92);
        color: #f8fafc;
      }
      .wc-error-msg { font-size: 13px; font-weight: 700; line-height: 1.5; color: #fecaca; }
      .wc-review-img {
        width: 100%;
        height: 100%;
        object-fit: contain;
        background: #ffffff;
        display: block;
      }
      .wc-side-col {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .wc-panel {
        background: #ffffff;
        border: 1.5px solid #cbd5e1;
        border-radius: 12px;
        padding: 11px 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .wc-panel-title {
        font-size: 11.5px;
        font-weight: 900;
        color: #0f766e;
        text-transform: uppercase;
        letter-spacing: 0.35px;
      }
      .wc-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        width: 100%;
        min-height: 40px;
        padding: 9px 12px;
        border-radius: 10px;
        border: 1.5px solid #cbd5e1;
        background: #ffffff;
        color: #0f172a;
        font-family: 'Nunito', sans-serif;
        font-size: 13px;
        font-weight: 800;
        cursor: pointer;
        transition: background-color 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
      }
      .wc-btn:hover { background: #f8fafc; border-color: #94a3b8; }
      .wc-btn-primary-green {
        background: linear-gradient(135deg, #16a34a, #15803d);
        border-color: #15803d;
        color: #ffffff;
        font-size: 14px;
        font-weight: 900;
        min-height: 44px;
        box-shadow: 0 4px 14px rgba(22, 163, 74, 0.3);
      }
      .wc-btn-primary-green:hover { background: linear-gradient(135deg, #22c55e, #16a34a); border-color: #16a34a; transform: translateY(-1px); }
      .wc-btn-blue {
        background: linear-gradient(135deg, #2563eb, #1d4ed8);
        border-color: #1d4ed8;
        color: #ffffff;
        font-weight: 800;
      }
      .wc-btn-blue:hover { background: linear-gradient(135deg, #3b82f6, #2563eb); border-color: #2563eb; }
      .wc-btn-teal {
        background: linear-gradient(135deg, #0d9488, #0f766e);
        border-color: #0f766e;
        color: #ffffff;
        font-weight: 900;
      }
      .wc-btn-grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
      .wc-seg-btn {
        min-height: 36px;
        padding: 6px 8px;
        border-radius: 9px;
        border: 1.5px solid #cbd5e1;
        background: #f8fafc;
        color: #334155;
        font-family: 'Nunito', sans-serif;
        font-size: 12px;
        font-weight: 800;
        cursor: pointer;
      }
      .wc-seg-btn.active {
        background: #0f766e;
        border-color: #0f766e;
        color: #ffffff;
      }
      .wc-zoom-row {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .wc-zoom-mini {
        width: 30px;
        height: 30px;
        border-radius: 7px;
        border: 1.5px solid #cbd5e1;
        background: #f8fafc;
        font-weight: 900;
        cursor: pointer;
        flex-shrink: 0;
      }
      .wc-zoom-range { flex: 1; accent-color: #0f766e; cursor: pointer; }
      .wc-select-row { display: flex; gap: 6px; align-items: center; }
      .wc-select-row select {
        flex: 1;
        min-width: 0;
        padding: 7px 9px;
        border: 1.5px solid #cbd5e1;
        border-radius: 8px;
        font-size: 12px;
        font-weight: 800;
        color: #0f172a;
        background: #ffffff;
      }
      .wc-icon-btn {
        width: 34px;
        height: 34px;
        border-radius: 8px;
        border: 1.5px solid #cbd5e1;
        background: #f8fafc;
        cursor: pointer;
        flex-shrink: 0;
        font-size: 14px;
      }
      .wc-toggle-check {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 12px;
        font-weight: 800;
        color: #0f172a;
        background: #f0fdf4;
        border: 1px solid #86efac;
        padding: 7px 10px;
        border-radius: 8px;
        cursor: pointer;
        text-transform: none;
        letter-spacing: 0;
      }
      .wc-quality-badge {
        padding: 9px 11px;
        border-radius: 10px;
        font-size: 12px;
        font-weight: 800;
        border: 1.5px solid #cbd5e1;
        line-height: 1.4;
      }
      .wc-quality-badge.ok { background: #ecfdf5; border-color: #6ee7b7; color: #065f46; }
      .wc-quality-badge.warn { background: #fffbeb; border-color: #fcd34d; color: #92400e; }
      .wc-tip-box {
        font-size: 11.5px;
        color: #475569;
        line-height: 1.45;
        background: #f8fafc;
        border: 1px dashed #cbd5e1;
        border-radius: 9px;
        padding: 8px 10px;
      }
      .wc-queue-strip {
        display: none;
        flex-direction: column;
        gap: 6px;
        padding: 8px 10px;
        background: #ecfdf5;
        border: 1.5px solid #6ee7b7;
        border-radius: 10px;
      }
      .wc-queue-thumbs { display: flex; gap: 6px; flex-wrap: wrap; }
      .wc-queue-thumb {
        width: 40px;
        height: 54px;
        object-fit: cover;
        border-radius: 5px;
        border: 1.5px solid #16a34a;
      }
      @media (max-width: 860px) {
        .wc-body { grid-template-columns: 1fr; }
        .wc-viewport-col { min-height: 360px; }
        .wc-stage { height: min(56vh, 460px); }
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
            <div class="wc-title" id="wc-modal-title">🎥 Scanner A4 por Webcam USB</div>
            <div class="wc-sub" id="wc-modal-sub">Enquadre a folha A4 na vertical, teste a nitidez e envie direto para leitura OCR</div>
          </div>
          <div class="wc-head-right">
            <span id="wc-res-pill" class="wc-res-pill">⏳ Iniciando webcam...</span>
            <button type="button" class="previa-btn-close-red" onclick="WebcamScanner.fechar()" title="Fechar webcam">✕ Fechar</button>
          </div>
        </div>

        <div class="wc-body">
          <div class="wc-viewport-col">
            <video id="wc-video" playsinline autoplay muted style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;"></video>

            <div class="wc-stage" id="wc-stage-live">
              <canvas id="wc-live-canvas" class="wc-live-canvas"></canvas>
              <div class="wc-guide-overlay" id="wc-guide-overlay">
                <div class="wc-guide-top">
                  <span class="wc-guide-tag" id="wc-guide-tag">📄 Folha A4 Vertical</span>
                  <span class="wc-live-quality" id="wc-live-quality-pill">⏳ Medindo luz/foco...</span>
                </div>
                <span class="wc-guide-hint">Enquadre a folha dentro da moldura · Use Timer 3s/5s ou Espaço</span>
              </div>
              <div class="wc-countdown" id="wc-countdown">3</div>
              <div class="wc-error-box" id="wc-error-box">
                <div style="font-size:34px;">📷</div>
                <div class="wc-error-msg" id="wc-error-msg">Não foi possível abrir a webcam.</div>
                <button type="button" class="wc-btn wc-btn-primary-green" style="max-width:220px;" onclick="WebcamScanner.iniciarStream()">🔄 Tentar Novamente</button>
              </div>
            </div>

            <div class="wc-stage" id="wc-stage-review" style="display:none;border-color:#16a34a;">
              <img id="wc-review-img" class="wc-review-img" alt="Prévia A4 capturada pela webcam">
            </div>
          </div>

          <div class="wc-side-col">
            <div id="wc-panel-live-actions" class="wc-panel">
              <div class="wc-panel-title">📸 Capturar Documento</div>
              <button type="button" id="wc-btn-capturar" class="wc-btn wc-btn-primary-green" onclick="WebcamScanner.capturarAgora()">📸 Capturar Folha A4 (Espaço)</button>
              <div class="wc-btn-grid-2">
                <button type="button" class="wc-btn wc-btn-blue" onclick="WebcamScanner.iniciarTimer(3)">⏱️ Timer 3s</button>
                <button type="button" class="wc-btn wc-btn-blue" onclick="WebcamScanner.iniciarTimer(5)">⏱️ Timer 5s</button>
              </div>
              <button type="button" id="wc-btn-enviar-fila" class="wc-btn wc-btn-teal" style="display:none;" onclick="WebcamScanner.enviarSomenteFila()">✅ Enviar para OCR</button>
            </div>

            <div id="wc-panel-review-actions" class="wc-panel" style="display:none;border-color:#86efac;">
              <div class="wc-panel-title">🔍 Conferência antes do OCR</div>
              <div id="wc-quality-badge" class="wc-quality-badge ok">
                <div id="wc-quality-titulo">✅ Nitidez e iluminação adequadas</div>
                <div id="wc-quality-dica" style="font-weight:700;opacity:0.9;margin-top:2px;"></div>
              </div>
              <button type="button" id="wc-btn-usar" class="wc-btn wc-btn-primary-green" onclick="WebcamScanner.confirmarCaptura()">✅ Usar Foto e Escanear (OCR)</button>
              <button type="button" id="wc-btn-outra" class="wc-btn wc-btn-blue" onclick="WebcamScanner.guardarEContinuar()">➕ Guardar e Tirar Outra Página</button>
              <button type="button" class="wc-btn" onclick="WebcamScanner.voltarParaCamera()">🔄 Tirar Novamente</button>
            </div>

            <div class="wc-panel">
              <div class="wc-panel-title">📐 Enquadramento A4</div>
              <div class="wc-btn-grid-2">
                <button type="button" id="wc-mode-a4" class="wc-seg-btn active" onclick="WebcamScanner.definirModo('a4_vertical')">📄 A4 Vertical</button>
                <button type="button" id="wc-mode-horiz" class="wc-seg-btn" onclick="WebcamScanner.definirModo('horizontal')">🖼️ Horizontal</button>
              </div>
              <div style="font-size:11.5px;font-weight:800;color:#334155;display:flex;justify-content:space-between;">
                <span>🔍 Zoom de Aproximação</span>
                <span id="wc-zoom-val">1.00x</span>
              </div>
              <div class="wc-zoom-row">
                <button type="button" class="wc-zoom-mini" onclick="WebcamScanner.ajustarZoom(-0.15)" title="Diminuir zoom">−</button>
                <input type="range" id="wc-zoom-range" class="wc-zoom-range" min="1" max="2.2" step="0.05" value="1">
                <button type="button" class="wc-zoom-mini" onclick="WebcamScanner.ajustarZoom(0.15)" title="Aumentar zoom">+</button>
                <button type="button" class="wc-zoom-mini" style="width:auto;padding:0 6px;font-size:11px;" onclick="WebcamScanner.definirZoom(1)" title="Resetar zoom">1x</button>
              </div>
              <div class="wc-btn-grid-2">
                <button type="button" id="wc-btn-rotate" class="wc-btn" style="min-height:36px;font-size:12px;" onclick="WebcamScanner.girar90()">🔄 Girar 90° (0°)</button>
                <button type="button" id="wc-btn-mirror" class="wc-btn" style="min-height:36px;font-size:12px;" onclick="WebcamScanner.toggleEspelhar()">🪞 Espelhar</button>
              </div>
              <label class="wc-toggle-check" title="Aumenta levemente o contraste para destacar letras na leitura OCR">
                <input type="checkbox" id="wc-chk-realce" checked>
                <span>✨ Realce de Texto (OCR)</span>
              </label>
            </div>

            <div class="wc-panel">
              <div class="wc-panel-title">🎥 Câmera &amp; Resolução</div>
              <div class="wc-select-row">
                <select id="wc-device-select" title="Selecionar webcam USB" aria-label="Selecionar webcam"></select>
                <button type="button" class="wc-icon-btn" onclick="WebcamScanner.atualizarDispositivos(true)" title="Procurar webcams USB conectadas">🔄</button>
              </div>
              <select id="wc-res-select" style="width:100%;padding:7px 9px;border:1.5px solid #cbd5e1;border-radius:8px;font-size:12px;font-weight:800;color:#0f172a;background:#fff;" aria-label="Resolução da webcam">
                <option value="fullhd">Full HD (1920×1080 · Melhor OCR)</option>
                <option value="hd">HD (1280×720)</option>
                <option value="padrao">Padrão (Compatível)</option>
              </select>
              <div class="wc-tip-box">
                💡 <strong>Dica para folha A4:</strong> clique em <strong>⏱️ Timer 3s</strong> ou <strong>5s</strong> para segurar o papel esticado com as duas mãos. Se quiser aproveitar toda a lente na vertical, vire a webcam 90° no suporte e clique em <strong>Girar 90°</strong>.
              </div>
            </div>

            <div id="wc-queue-strip" class="wc-queue-strip"></div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    document.getElementById('wc-device-select')?.addEventListener('change', (e) => {
      _state.deviceId = e.target.value || '';
      salvarPrefs();
      iniciarStream();
    });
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
      });
    }
    const zoomRange = document.getElementById('wc-zoom-range');
    if (zoomRange) {
      zoomRange.value = String(_state.zoom);
      zoomRange.addEventListener('input', () => {
        definirZoom(parseFloat(zoomRange.value));
      });
    }

    aplicarEstadoControlesUI();
    _state.mounted = true;
    return modal;
  }

  function aplicarEstadoControlesUI() {
    const isHoriz = _state.modo === 'horizontal';
    ['wc-stage-live', 'wc-stage-review'].forEach((id) => {
      document.getElementById(id)?.classList.toggle('wc-stage--landscape', isHoriz);
    });
    document.getElementById('wc-mode-a4')?.classList.toggle('active', !isHoriz);
    document.getElementById('wc-mode-horiz')?.classList.toggle('active', isHoriz);

    const tag = document.getElementById('wc-guide-tag');
    if (tag) tag.textContent = isHoriz ? '🖼️ Documento Horizontal' : '📄 Folha A4 Vertical';

    const btnRot = document.getElementById('wc-btn-rotate');
    if (btnRot) btnRot.textContent = `🔄 Girar 90° (${_state.rotacao}°)`;

    const btnMirror = document.getElementById('wc-btn-mirror');
    if (btnMirror) {
      btnMirror.style.background = _state.espelhar ? '#dcfce7' : '';
      btnMirror.style.borderColor = _state.espelhar ? '#16a34a' : '';
    }

    const zr = document.getElementById('wc-zoom-range');
    const zv = document.getElementById('wc-zoom-val');
    if (zr) zr.value = String(_state.zoom);
    if (zv) zv.textContent = `${_state.zoom.toFixed(2)}x`;
  }

  function cancelarTimer() {
    if (_state.countdownId) {
      clearInterval(_state.countdownId);
      _state.countdownId = null;
    }
    const cd = document.getElementById('wc-countdown');
    if (cd) cd.style.display = 'none';
  }

  function pararLoopPreview() {
    if (_state.rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(_state.rafId);
    }
    _state.rafId = null;
  }

  function iniciarLoopPreview() {
    pararLoopPreview();
    if (!_state.aberto || _state.pendenteFile) return;

    const tick = (ts) => {
      if (!_state.aberto || _state.pendenteFile) {
        _state.rafId = null;
        return;
      }
      const video = document.getElementById('wc-video');
      const canvas = document.getElementById('wc-live-canvas');
      if (video && canvas && video.videoWidth > 0 && video.videoHeight > 0) {
        const dims = calcularRecorteA4(video.videoWidth, video.videoHeight, {
          rotacao: _state.rotacao,
          modo: _state.modo,
          zoom: _state.zoom,
          maxDim: 900
        });
        if (dims.outW > 0 && dims.outH > 0) {
          if (canvas.width !== dims.outW || canvas.height !== dims.outH) {
            canvas.width = dims.outW;
            canvas.height = dims.outH;
          }
          const ctx = canvas.getContext('2d');
          desenharFrameNoCanvas(ctx, video, dims, _state.espelhar, _state.realceOcr);

          if (!ts || ts - _state.lastLiveQualityCheckMs > 550) {
            _state.lastLiveQualityCheckMs = ts || Date.now();
            atualizarBadgeQualidadeAoVivo(canvas);
          }
        }
      }
      if (typeof requestAnimationFrame === 'function') {
        _state.rafId = requestAnimationFrame(tick);
      }
    };

    if (typeof requestAnimationFrame === 'function') {
      _state.rafId = requestAnimationFrame(tick);
    }
  }

  function atualizarBadgeQualidadeAoVivo(sourceCanvas) {
    const pill = document.getElementById('wc-live-quality-pill');
    if (!pill || !sourceCanvas || !sourceCanvas.width) return;
    const q = medirQualidadeCanvas(sourceCanvas);
    if (q.status === 'ok') {
      pill.className = 'wc-live-quality ok';
      pill.textContent = `🟢 Foco/Luz OK (${q.nitidez})`;
    } else if (q.status === 'escuro') {
      pill.className = 'wc-live-quality warn';
      pill.textContent = '🟡 Pouca luz — ilumine a folha';
    } else if (q.status === 'estourado') {
      pill.className = 'wc-live-quality warn';
      pill.textContent = '🟡 Reflexo forte no papel';
    } else {
      pill.className = 'wc-live-quality warn';
      pill.textContent = `🟡 Ajuste foco / aproxime (${q.nitidez})`;
    }
  }

  function pararStream() {
    cancelarTimer();
    pararLoopPreview();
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
      btnEnviarFila.textContent = `✅ Enviar ${total} Página(s) para OCR`;
    }
    if (!strip) return;
    if (total === 0) {
      strip.style.display = 'none';
      strip.innerHTML = '';
      return;
    }
    strip.style.display = 'flex';
    strip.innerHTML = `<div style="font-size:12px;font-weight:900;color:#065f46;">📎 ${total} página(s) capturada(s):</div>` +
      `<div class="wc-queue-thumbs">` +
      _state.filaArquivos.map((item, idx) =>
        `<img class="wc-queue-thumb" src="${item.url}" alt="Página ${idx + 1}" title="Página ${idx + 1}">`
      ).join('') +
      `</div>`;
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
    iniciarLoopPreview();
  }

  function mostrarLive() {
    const stLive = document.getElementById('wc-stage-live');
    const stRev = document.getElementById('wc-stage-review');
    const pLive = document.getElementById('wc-panel-live-actions');
    const pRev = document.getElementById('wc-panel-review-actions');
    if (stLive) stLive.style.display = 'flex';
    if (stRev) stRev.style.display = 'none';
    if (pLive) pLive.style.display = 'flex';
    if (pRev) pRev.style.display = 'none';
    iniciarLoopPreview();
  }

  function mostrarReview(url, qualidade) {
    pararLoopPreview();
    const stLive = document.getElementById('wc-stage-live');
    const stRev = document.getElementById('wc-stage-review');
    const pLive = document.getElementById('wc-panel-live-actions');
    const pRev = document.getElementById('wc-panel-review-actions');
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

    if (stLive) stLive.style.display = 'none';
    if (stRev) stRev.style.display = 'flex';
    if (pLive) pLive.style.display = 'none';
    if (pRev) pRev.style.display = 'flex';
  }

  function medirQualidadeCanvas(canvas) {
    try {
      const sampleW = Math.min(200, canvas.width);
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

    const dims = calcularRecorteA4(video.videoWidth, video.videoHeight, {
      rotacao: _state.rotacao,
      modo: _state.modo,
      zoom: _state.zoom,
      maxDim: 1600
    });
    if (!dims.outW || !dims.outH) return;

    const canvas = document.createElement('canvas');
    canvas.width = dims.outW;
    canvas.height = dims.outH;
    const ctx = canvas.getContext('2d');

    try {
      desenharFrameNoCanvas(ctx, video, dims, _state.espelhar, _state.realceOcr);
      const qualidade = medirQualidadeCanvas(canvas);
      canvas.toBlob((blob) => {
        if (!blob) {
          if (typeof window.showToast === 'function') window.showToast('Erro ao capturar foto da webcam.', true);
          return;
        }
        limparPendente();
        let file = blob;
        try {
          file = new File([blob], `webcam_a4_${Date.now()}.jpg`, { type: 'image/jpeg' });
        } catch (_) {
          file.name = `webcam_a4_${Date.now()}.jpg`;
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

  function iniciarTimer(segundos = 3) {
    cancelarTimer();
    const cd = document.getElementById('wc-countdown');
    let sec = Math.max(1, Math.min(10, parseInt(segundos, 10) || 3));
    if (cd) {
      cd.textContent = String(sec);
      cd.style.display = 'flex';
    }
    _state.countdownId = setInterval(() => {
      sec--;
      if (sec <= 0) {
        cancelarTimer();
        capturarAgora();
      } else if (cd) {
        cd.textContent = String(sec);
      }
    }, 1000);
  }

  function iniciarTimer3s() {
    iniciarTimer(3);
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

  function definirModo(modo) {
    _state.modo = modo === 'horizontal' ? 'horizontal' : 'a4_vertical';
    salvarPrefs();
    aplicarEstadoControlesUI();
  }

  function definirZoom(valor) {
    const z = Number(valor);
    _state.zoom = Number.isFinite(z) ? Number(Math.max(1, Math.min(2.2, z)).toFixed(2)) : 1;
    salvarPrefs();
    aplicarEstadoControlesUI();
  }

  function ajustarZoom(delta) {
    definirZoom(_state.zoom + (Number(delta) || 0));
  }

  function girar90() {
    _state.rotacao = (_state.rotacao + 90) % 360;
    salvarPrefs();
    aplicarEstadoControlesUI();
  }

  function toggleEspelhar() {
    _state.espelhar = !_state.espelhar;
    salvarPrefs();
    aplicarEstadoControlesUI();
  }

  function fechar() {
    if (!_state.aberto && !_state.stream && !_state.rafId) return;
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
    if (tit) tit.textContent = opcoes.titulo || '🎥 Scanner A4 por Webcam USB';
    if (sub) sub.textContent = opcoes.subtitulo || 'Enquadre a folha A4 na vertical, teste a nitidez e envie direto para leitura OCR';

    aplicarEstadoControlesUI();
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
    iniciarTimer,
    iniciarTimer3s,
    voltarParaCamera,
    guardarEContinuar,
    confirmarCaptura,
    enviarSomenteFila,
    definirModo,
    definirZoom,
    ajustarZoom,
    girar90,
    toggleEspelhar,
    avaliarQualidadePixels,
    calcularDimensoesCaptura,
    calcularRecorteA4,
    formatarErroWebcam
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.WebcamScanner = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
