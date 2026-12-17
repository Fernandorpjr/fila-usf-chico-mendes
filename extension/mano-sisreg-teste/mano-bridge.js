// Ponte segura entre a página /admin/mano e o Service Worker da extensão (v1.0.1).
// Aceita mensagens exclusivamente da mesma origem e do próprio projeto FILA.
(function () {
  const EXT_VERSION = '1.0.1';

  function isHostPermitidoMano(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h) return false;
    if (h === 'fila-usf-chico-mendes.vercel.app') return true;
    if (h.startsWith('fila-usf-chico-mendes-') && h.endsWith('.vercel.app')) return true;
    if (h === 'localhost' || h === '127.0.0.1') return true;
    return false;
  }

  function isPathPermitidoMano(pathname) {
    return String(pathname || '').startsWith('/admin/mano');
  }

  if (!isHostPermitidoMano(window.location.hostname) || !isPathPermitidoMano(window.location.pathname)) {
    return;
  }

  if (document && document.documentElement && typeof document.documentElement.setAttribute === 'function') {
    document.documentElement.setAttribute('data-mano-ext-version', EXT_VERSION);
  }

  function emitirReady(temDados = false, resumo = null) {
    window.postMessage(
      {
        source: 'MANO_EXT_BRIDGE',
        type: 'MANO_EXT_READY',
        version: EXT_VERSION,
        temDados: Boolean(temDados),
        resumo: resumo || null
      },
      window.location.origin
    );
  }

  function responderErro(requestId, error) {
    window.postMessage(
      {
        source: 'MANO_EXT_BRIDGE',
        type: 'MANO_EXT_RESULT',
        requestId: requestId || null,
        ok: false,
        error: String(error || 'Erro ao comunicar com a extensão.')
      },
      window.location.origin
    );
  }

  function consultarStatusInicial() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return;
    chrome.runtime.sendMessage({ type: 'MANO_BG_GET_PAYLOAD' }, resp => {
      if (chrome.runtime.lastError) {
        emitirReady(false, null);
        return;
      }
      emitirReady(Boolean(resp && resp.payload), resp ? resp.resumo : null);
    });
  }

  if (!window.__manoBridgeListenerAtivo) {
    window.__manoBridgeListenerAtivo = true;
    window.addEventListener('message', event => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object' || msg.source !== 'MANO_PAGE') return;

      const requestId = msg.requestId || null;

      if (msg.type === 'MANO_EXT_PING') {
        if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
          responderErro(requestId, 'Extensão indisponível neste contexto.');
          return;
        }
        chrome.runtime.sendMessage({ type: 'MANO_BG_GET_PAYLOAD' }, resp => {
          if (chrome.runtime.lastError) {
            emitirReady(false, null);
            window.postMessage(
              {
                source: 'MANO_EXT_BRIDGE',
                type: 'MANO_EXT_RESULT',
                requestId,
                ok: true,
                version: EXT_VERSION,
                temDados: false,
                resumo: null
              },
              window.location.origin
            );
            return;
          }
          const temDados = Boolean(resp && resp.payload);
          const resumo = resp ? resp.resumo : null;
          emitirReady(temDados, resumo);
          window.postMessage(
            {
              source: 'MANO_EXT_BRIDGE',
              type: 'MANO_EXT_RESULT',
              requestId,
              ok: true,
              version: EXT_VERSION,
              temDados,
              resumo
            },
            window.location.origin
          );
        });
        return;
      }

      if (msg.type === 'MANO_EXT_ENVIAR_PAYLOAD') {
        chrome.runtime.sendMessage({ type: 'MANO_BG_SET_PAYLOAD', payload: msg.payload }, resp => {
          if (chrome.runtime.lastError) {
            responderErro(requestId, chrome.runtime.lastError.message || 'Falha ao enviar para extensão.');
            return;
          }
          window.postMessage(
            {
              source: 'MANO_EXT_BRIDGE',
              type: 'MANO_EXT_RESULT',
              requestId,
              ok: Boolean(resp && resp.ok),
              version: EXT_VERSION,
              temDados: Boolean(resp && resp.ok),
              resumo: resp ? resp.resumo : null,
              error: resp && !resp.ok ? (resp.error || 'Falha ao salvar dados.') : null
            },
            window.location.origin
          );
        });
        return;
      }

      if (msg.type === 'MANO_EXT_LIMPAR_PAYLOAD') {
        chrome.runtime.sendMessage({ type: 'MANO_BG_CLEAR_PAYLOAD' }, resp => {
          if (chrome.runtime.lastError) {
            responderErro(requestId, chrome.runtime.lastError.message || 'Falha ao limpar memória.');
            return;
          }
          window.postMessage(
            {
              source: 'MANO_EXT_BRIDGE',
              type: 'MANO_EXT_RESULT',
              requestId,
              ok: Boolean(resp && resp.ok),
              version: EXT_VERSION,
              temDados: false,
              error: resp && !resp.ok ? (resp.error || 'Falha ao limpar memória.') : null
            },
            window.location.origin
          );
        });
      }
    });
  }

  emitirReady(false, null);
  consultarStatusInicial();
})();
