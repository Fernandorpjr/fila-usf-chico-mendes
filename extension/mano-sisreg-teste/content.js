// Content script de TESTE CONTROLADO para o SISREG III (v0.2.0).
// PRIVACIDADE E TRAVA DE SEGURANÇA:
// 1. Nunca lê valores preenchidos nem textos de pacientes/operadores.
// 2. Escreve APENAS a palavra literal "TESTE" exclusivamente em textarea[name="observacao"]
//    na rota /cgi-bin/marcar quando o usuário clica no botão do popup.
// 3. Nunca clica em nenhum botão, nunca submete formulários e nunca envia dados externos.
(function () {
  const TIPOS_BOTAO = new Set(['button', 'submit', 'reset']);

  function coletarDiagnosticoSomenteLeitura() {
    const forms = document.querySelectorAll('form').length;
    const allInputs = Array.from(document.querySelectorAll('input'));
    const visibleInputs = allInputs.filter(el => {
      const t = String(el.getAttribute('type') || 'text').toLowerCase();
      return t !== 'hidden' && !TIPOS_BOTAO.has(t);
    });
    const selects = Array.from(document.querySelectorAll('select'));
    const textareas = Array.from(document.querySelectorAll('textarea'));
    const buttons = Array.from(document.querySelectorAll('button, input[type="submit"], input[type="button"], input[type="reset"]'));
    const iframes = document.querySelectorAll('iframe, frame').length;

    const elementos = [...visibleInputs, ...selects, ...textareas, ...buttons].slice(0, 120);
    const estruturaCampos = elementos.map(el => ({
      tag: el.tagName.toLowerCase(),
      type: el.tagName === 'INPUT' ? String(el.getAttribute('type') || 'text').toLowerCase() : null,
      id: el.id || null,
      name: el.getAttribute('name') || null,
      role: el.getAttribute('role') || null,
      disabled: Boolean(el.disabled),
      readOnly: Boolean(el.readOnly)
    }));

    return {
      ok: true,
      isTopFrame: window === window.top,
      host: window.location.host || '',
      pathname: window.location.pathname || '',
      frameName: window.name || null,
      readyState: document.readyState,
      counts: {
        forms,
        inputsVisiveis: visibleInputs.length,
        selects: selects.length,
        textareas: textareas.length,
        buttons: buttons.length,
        iframes
      },
      estruturaCampos
    };
  }

  function escreverTesteEmObservacao() {
    const host = String(window.location.host || '');
    const pathname = String(window.location.pathname || '');
    const frameName = window.name || null;

    if (host !== 'sisregiii.saude.gov.br' || pathname !== '/cgi-bin/marcar') {
      return { ok: false, found: false, pathname, frameName };
    }

    const campo = document.querySelector('textarea[name="observacao"]');
    if (!campo) {
      return { ok: false, found: false, pathname, frameName };
    }

    if (campo.disabled || campo.readOnly) {
      return {
        ok: false,
        found: true,
        pathname,
        frameName,
        error: 'Campo observacao bloqueado ou somente leitura.'
      };
    }

    const proto = window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : null;
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (desc && typeof desc.set === 'function') {
      desc.set.call(campo, 'TESTE');
    } else {
      campo.value = 'TESTE';
    }

    if (typeof Event === 'function') {
      campo.dispatchEvent(new Event('input', { bubbles: true }));
      campo.dispatchEvent(new Event('change', { bubbles: true }));
    }

    if (campo.style) {
      campo.style.outline = '3px solid #16a34a';
      campo.style.backgroundColor = '#f0fdf4';
    }

    if (typeof campo.scrollIntoView === 'function') {
      campo.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    return {
      ok: true,
      found: true,
      written: 'TESTE',
      pathname,
      frameName
    };
  }

  window.__manoColetarDiagnosticoSisreg = coletarDiagnosticoSomenteLeitura;
  window.__manoTestarObservacaoSisreg = escreverTesteEmObservacao;

  if (!window.__manoTesteSisregListenerAtivo && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    window.__manoTesteSisregListenerAtivo = true;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === 'MANO_TESTE_PING') {
        sendResponse(window.__manoColetarDiagnosticoSisreg());
      } else if (msg && msg.type === 'MANO_TESTE_OBSERVACAO') {
        sendResponse(window.__manoTestarObservacaoSisreg());
      }
      return false;
    });
  }
})();
