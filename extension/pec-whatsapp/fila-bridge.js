// Ponte segura entre a extensão PEC → Fila & WhatsApp e a página da Fila (v0.3.1).
// Roda exclusivamente em fila-usf-chico-mendes.vercel.app (e localhost/127.0.0.1).
(function () {
  const PEC_WA_VERSION = '0.3.1';

  function entregarPayloadPagina(payload) {
    if (!payload || typeof payload !== 'object') return;
    const isLote = payload.destino === 'lote_agendamento' && Array.isArray(payload.itens) && payload.itens.length > 0;
    if (!isLote && !payload.nome) return;
    const disparar = () => {
      try {
        window.postMessage(
          {
            source: 'PEC_WA_EXT_BRIDGE',
            type: 'PEC_WA_APLICAR_DADOS',
            version: PEC_WA_VERSION,
            payload
          },
          window.location.origin
        );
      } catch (_) {}
    };
    if (typeof document !== 'undefined' && document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        if (typeof setTimeout === 'function') setTimeout(disparar, 250);
        else disparar();
      }, { once: true });
    } else if (typeof setTimeout === 'function') {
      setTimeout(disparar, 120);
    } else {
      disparar();
    }
  }

  function consumirPendenteAoAbrir() {
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: 'PEC_WA_BG_CONSUMIR_PAYLOAD' }, resp => {
        if (chrome.runtime.lastError || !resp || !resp.ok || !resp.payload) return;
        entregarPayloadPagina(resp.payload);
      });
    } catch (_) {}
  }

  if (!window.__pecWaFilaBridgeAtivo) {
    window.__pecWaFilaBridgeAtivo = true;
    consumirPendenteAoAbrir();
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (msg && msg.type === 'PEC_WA_APLICAR_NA_FILA' && msg.payload) {
          entregarPayloadPagina(msg.payload);
          try {
            chrome.runtime.sendMessage({ type: 'PEC_WA_BG_CONSUMIR_PAYLOAD' }, () => {});
          } catch (_) {}
          sendResponse({ ok: true, version: PEC_WA_VERSION });
          return false;
        }
        return false;
      });
    }
  }
})();
