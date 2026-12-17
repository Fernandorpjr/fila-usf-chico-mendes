// Content script do Mano SISREG III (v1.0.0)
// PRIVACIDADE E TRAVA DE SEGURANÇA:
// 1. Nunca lê valores preenchidos nem textos de pacientes/operadores.
// 2. Nunca preenche ou toca na tela de login (usuario/senha).
// 3. Nunca clica em botões nem aciona envio automático de formulário.
// 4. Preenche visivelmente apenas os campos mapeados no domínio sisregiii.saude.gov.br.
(function () {
  const TIPOS_BOTAO = new Set(['button', 'submit', 'reset']);

  function normTexto(v) {
    return String(v || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();
  }

  function detectarTelaSisreg() {
    const host = String(window.location.host || '');
    const pathname = String(window.location.pathname || '');
    if (host !== 'sisregiii.saude.gov.br') {
      return 'fora_sisreg';
    }

    const temLogin = Boolean(
      document.querySelector('input#usuario, input[name="usuario"], input#senha, input[name="senha"]')
    );
    if (pathname === '/' || pathname === '/cgi-bin/index') {
      if (temLogin) return 'login';
      if (window === window.top && document.querySelector('iframe[name="f_principal"]')) {
        return 'moldura_sisreg';
      }
      return 'index';
    }
    if (temLogin) return 'login';

    if (pathname === '/cgi-bin/avisos') return 'avisos';

    if (pathname === '/cgi-bin/cadweb50') {
      if (document.querySelector('input[name="nu_cns"], input[name="nome_paciente"]')) {
        return 'cadweb_busca';
      }
      if (document.querySelector('input[name="btn_continuar"]')) {
        return 'cadweb_confirmacao';
      }
      return 'cadweb_outro';
    }

    if (pathname === '/cgi-bin/marcar') {
      if (document.querySelector('textarea[name="observacao"]')) {
        return 'marcar_final';
      }
      if (document.querySelector('input[name="cid10"], input[name="nomeprofsol"]')) {
        return 'marcar_passo1';
      }
      if (document.querySelector('input[type="checkbox"][name^="pa"]') && document.querySelector('input[name="btnConfirmar"]')) {
        return 'marcar_procedimentos';
      }
      if (document.querySelector('input#btnSolicitar, input[name="btnSolicitar"]')) {
        return 'marcar_resumo';
      }
      return 'marcar_outro';
    }

    return 'sisreg_outra';
  }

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
      telaDetectada: detectarTelaSisreg(),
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

  function destacarCampo(el) {
    if (el && el.style) {
      el.style.outline = '3px solid #16a34a';
      el.style.backgroundColor = '#f0fdf4';
    }
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function definirValorTexto(el, valor, avisos, nomeCampo) {
    if (!el) return false;
    if (el.disabled || el.readOnly) {
      avisos.push(`Campo "${nomeCampo}" está bloqueado/somente leitura.`);
      return false;
    }
    const strVal = String(valor ?? '').trim();
    if (!strVal) return false;

    const tag = String(el.tagName || '').toUpperCase();
    const proto = tag === 'TEXTAREA'
      ? (window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : null)
      : (window.HTMLInputElement ? window.HTMLInputElement.prototype : null);
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, strVal);
    } else {
      el.value = strVal;
    }

    if (typeof Event === 'function') {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    destacarCampo(el);
    return true;
  }

  function definirCheckbox(el, marcado, avisos, nomeCampo) {
    if (!el) return false;
    if (el.disabled || el.readOnly) {
      avisos.push(`Campo "${nomeCampo}" está bloqueado/somente leitura.`);
      return false;
    }
    const alvo = Boolean(marcado);
    if (Boolean(el.checked) === alvo) {
      if (alvo) destacarCampo(el);
      return alvo;
    }
    el.checked = alvo;
    if (typeof Event === 'function') {
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    destacarCampo(el);
    return true;
  }

  function definirSelectPorTexto(el, desejado, avisos, nomeCampo) {
    if (!el) return false;
    if (el.disabled || el.readOnly) {
      avisos.push(`Campo "${nomeCampo}" está bloqueado/somente leitura.`);
      return false;
    }
    const alvoNorm = normTexto(desejado);
    if (!alvoNorm) return false;

    const options = Array.from(el.options || []);
    const match = options.find(opt => {
      const valNorm = normTexto(opt.value);
      const txtNorm = normTexto(opt.text);
      return valNorm === alvoNorm || txtNorm === alvoNorm || txtNorm.includes(alvoNorm);
    });

    if (!match) {
      avisos.push(`Opção "${desejado}" não encontrada em "${nomeCampo}". Selecione manualmente.`);
      return false;
    }

    const proto = window.HTMLSelectElement ? window.HTMLSelectElement.prototype : null;
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, match.value);
    } else {
      el.value = match.value;
    }

    if (typeof Event === 'function') {
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    destacarCampo(el);
    return true;
  }

  function preencherTelaSisreg(payload) {
    const host = String(window.location.host || '');
    const pathname = String(window.location.pathname || '');
    const frameName = window.name || null;
    const tela = detectarTelaSisreg();

    if (host !== 'sisregiii.saude.gov.br') {
      return { ok: false, tela, preenchidos: [], avisos: ['Aba fora do SISREG III.'], pathname, frameName };
    }
    if (tela === 'login') {
      return { ok: false, tela, preenchidos: [], avisos: ['Tela de login protegida: a extensão nunca preenche usuário ou senha.'], pathname, frameName };
    }
    if (!payload || typeof payload !== 'object') {
      return { ok: false, tela, preenchidos: [], avisos: ['Nenhum dado recebido do Mano.'], pathname, frameName };
    }

    const preenchidos = [];
    const avisos = [];

    if (tela === 'cadweb_busca') {
      const cnsDigitos = String(payload.nu_cns || '').replace(/\D/g, '');
      if (cnsDigitos) {
        const elCns = document.querySelector('input[name="nu_cns"]');
        if (definirValorTexto(elCns, cnsDigitos, avisos, 'nu_cns')) {
          preenchidos.push('nu_cns');
        }
      } else {
        if (payload.nome_paciente && definirValorTexto(document.querySelector('input[name="nome_paciente"]'), payload.nome_paciente, avisos, 'nome_paciente')) {
          preenchidos.push('nome_paciente');
        }
        if (payload.nome_mae && definirValorTexto(document.querySelector('input[name="nome_mae"]'), payload.nome_mae, avisos, 'nome_mae')) {
          preenchidos.push('nome_mae');
        }
        if (payload.dt_nascimento && definirValorTexto(document.querySelector('input[name="dt_nascimento"]'), payload.dt_nascimento, avisos, 'dt_nascimento')) {
          preenchidos.push('dt_nascimento');
        }
      }

      return {
        ok: preenchidos.length > 0,
        tela,
        preenchidos,
        avisos,
        pathname,
        frameName
      };
    }

    if (tela === 'marcar_passo1') {
      if (payload.ret) {
        if (definirCheckbox(document.querySelector('input[name="ret"]'), true, avisos, 'ret')) {
          preenchidos.push('ret');
        }
      }
      if (payload.cid10 && definirValorTexto(document.querySelector('input[name="cid10"]'), payload.cid10, avisos, 'cid10')) {
        preenchidos.push('cid10');
      }
      if (payload.nomeprofsol && definirValorTexto(document.querySelector('input[name="nomeprofsol"]'), payload.nomeprofsol, avisos, 'nomeprofsol')) {
        preenchidos.push('nomeprofsol');
      }

      return {
        ok: preenchidos.length > 0 || avisos.length > 0,
        tela,
        preenchidos,
        avisos,
        pathname,
        frameName
      };
    }

    if (tela === 'marcar_final') {
      if (payload.dt_desejada && definirValorTexto(document.querySelector('input[name="dt_desejada"]'), payload.dt_desejada, avisos, 'dt_desejada')) {
        preenchidos.push('dt_desejada');
      }
      if (payload.carater && definirSelectPorTexto(document.querySelector('select[name="carater"]'), payload.carater, avisos, 'carater')) {
        preenchidos.push('carater');
      }
      if (payload.crm && definirValorTexto(document.querySelector('input[name="crm"]'), payload.crm, avisos, 'crm')) {
        preenchidos.push('crm');
      }
      if (payload.observacao && definirValorTexto(document.querySelector('textarea[name="observacao"]'), payload.observacao, avisos, 'observacao')) {
        preenchidos.push('observacao');
      }

      return {
        ok: preenchidos.length > 0 || avisos.length > 0,
        tela,
        preenchidos,
        avisos,
        pathname,
        frameName
      };
    }

    return {
      ok: false,
      tela,
      preenchidos,
      avisos: [],
      pathname,
      frameName
    };
  }

  window.__manoColetarDiagnosticoSisreg = coletarDiagnosticoSomenteLeitura;
  window.__manoDetectarTelaSisreg = detectarTelaSisreg;
  window.__manoPreencherTelaSisreg = preencherTelaSisreg;

  if (!window.__manoTesteSisregListenerAtivo && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    window.__manoTesteSisregListenerAtivo = true;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && (msg.type === 'MANO_TESTE_PING' || msg.type === 'MANO_PING_DIAGNOSTICO')) {
        sendResponse(window.__manoColetarDiagnosticoSisreg());
      } else if (msg && msg.type === 'MANO_PREENCHER_TELA') {
        sendResponse(window.__manoPreencherTelaSisreg(msg.payload));
      }
      return false;
    });
  }
})();
