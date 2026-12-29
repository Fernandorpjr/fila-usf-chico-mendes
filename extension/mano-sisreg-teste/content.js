// Content script do RegulaAí · SISREG III (v1.8.3)
// PRIVACIDADE E TRAVA DE SEGURANÇA:
// 1. Nunca lê valores preenchidos nem textos de pacientes/operadores no diagnóstico.
// 2. Nunca preenche ou toca na tela de login (usuario/senha).
// 3. Nunca clica em Enviar/Confirmar nem aciona envio final automático de formulário.
// 4. Preenche visivelmente apenas os campos mapeados no domínio sisregiii.saude.gov.br.
(function () {
  const MANO_EXT_VERSION = '1.8.3';
  const TIPOS_BOTAO = new Set(['button', 'submit', 'reset']);

  function ehElementoDoMano(el) {
    if (!el) return false;
    const id = String(el.id || '');
    if (id.startsWith('mano-')) return true;
    if (typeof el.closest === 'function' && el.closest('#mano-float-widget, #mano-float-reabrir, #mano-alerta-bairro, #mano-float-styles, #mano-amb-toolbar, #mano-amb-visual-styles')) {
      return true;
    }
    let cur = el.parentElement || el.parentNode || null;
    while (cur) {
      const cid = String(cur.id || '');
      if (cid === 'mano-float-widget' || cid === 'mano-float-reabrir' || cid === 'mano-alerta-bairro' || cid === 'mano-amb-toolbar' || cid === 'mano-amb-visual-styles') {
        return true;
      }
      cur = cur.parentElement || cur.parentNode || null;
    }
    return false;
  }

  function normTexto(v) {
    return String(v || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();
  }

  function limparNomeProfissional(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    s = s.split(/\s*[·|]\s*/)[0].trim();
    s = s.replace(/\s*[-–]\s*(?:crm|coren|cro|crefito)\b.*$/i, '').trim();
    s = s.replace(/^(?:dr\.?|dra\.?|doutor|doutora|medico|medica|m[eé]dico|m[eé]dica|enf\.?|enfermeir[oa])\s+/i, '').trim();
    return s;
  }

  function escaparRegex(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  const BAIRROS_PERMITIDOS_USF = {
    areias: 'Areias',
    estancia: 'Estância',
    cacote: 'Caçote'
  };

  function normalizarNomeBairro(raw) {
    let s = normTexto(raw).replace(/\s+/g, ' ').trim();
    if (!s) return '';
    s = s.replace(/^bairro\s*[:\-]?\s*/i, '').trim();
    s = s.replace(/^(?:de|da|do)\s+/i, '').trim();
    s = s.replace(/\s*[-–/,]\s*recife(?:\s*[-–/]\s*pe)?$/i, '').trim();
    s = s.replace(/\s*\(\s*recife(?:\s*[-–/]\s*pe)?\s*\)$/i, '').trim();
    s = s.replace(/[.,;:]+$/g, '').trim();
    return s;
  }

  function classificarBairroUsf(raw) {
    const norm = normalizarNomeBairro(raw);
    if (!norm || norm === '-' || norm === 'nao informado' || norm === 'sem informacao') {
      return { status: 'vazio', bairroPermitido: null };
    }
    if (Object.prototype.hasOwnProperty.call(BAIRROS_PERMITIDOS_USF, norm)) {
      return { status: 'permitido', bairroPermitido: BAIRROS_PERMITIDOS_USF[norm] };
    }
    return { status: 'fora_area', bairroPermitido: null };
  }

  function localizarElementoBairroCadweb() {
    const camposForm = Array.from(document.querySelectorAll('input, select') || []);
    for (const el of camposForm) {
      if (!el) continue;
      const tipo = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
      if (tipo === 'hidden') continue;
      const nomeCampo = String(el.getAttribute?.('name') || el.name || el.id || '');
      if (/bairro/i.test(nomeCampo)) {
        return { valorEl: el, valorBruto: String(el.value || '').trim() };
      }
    }

    const candidatos = Array.from(document.querySelectorAll('td, th, dt, label, b, strong') || []);
    for (const el of candidatos) {
      if (!el) continue;
      const tag = String(el.tagName || '').toUpperCase();
      const txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt) continue;
      const n = normTexto(txt);

      if (tag === 'TD' || tag === 'TH') {
        const mMesmaCel = txt.match(/^\s*bairro\s*[:\-]\s*(.+)$/i);
        if (mMesmaCel && mMesmaCel[1].trim()) {
          return { valorEl: el, valorBruto: mMesmaCel[1].trim() };
        }
        if (n === 'bairro' || n === 'bairro:') {
          const prox = el.nextElementSibling;
          if (prox) {
            const proxTxt = String(prox.textContent || '').replace(/\s+/g, ' ').trim();
            if (!/:\s*$/.test(proxTxt)) {
              return { valorEl: prox, labelEl: el, valorBruto: proxTxt };
            }
          }
          const tr = typeof el.closest === 'function' ? el.closest('tr') : null;
          const proxTr = tr ? tr.nextElementSibling : null;
          const idx = typeof el.cellIndex === 'number' ? el.cellIndex : -1;
          if (proxTr && idx >= 0 && proxTr.cells && proxTr.cells[idx]) {
            const celAbaixo = proxTr.cells[idx];
            return {
              valorEl: celAbaixo,
              labelEl: el,
              valorBruto: String(celAbaixo.textContent || '').replace(/\s+/g, ' ').trim()
            };
          }
        }
      } else if (tag === 'DT') {
        if (n === 'bairro' || n === 'bairro:') {
          const dd = el.nextElementSibling;
          if (dd) {
            return {
              valorEl: dd,
              labelEl: el,
              valorBruto: String(dd.textContent || '').replace(/\s+/g, ' ').trim()
            };
          }
        }
      } else if (tag === 'LABEL' || tag === 'B' || tag === 'STRONG') {
        if (n === 'bairro' || n === 'bairro:') {
          if (el.nextSibling && el.nextSibling.nodeType === 3) {
            const tSib = String(el.nextSibling.textContent || '').replace(/\s+/g, ' ').trim();
            if (tSib) return { valorEl: el.parentElement || el, labelEl: el, valorBruto: tSib };
          }
          if (el.parentElement) {
            const txtPai = String(el.parentElement.textContent || '').replace(/\s+/g, ' ').trim();
            const semRotulo = txtPai.replace(/^bairro\s*[:\-]?\s*/i, '').trim();
            return { valorEl: el.parentElement, labelEl: el, valorBruto: semRotulo };
          }
        }
      }
    }
    return null;
  }

  function aplicarSinalizacaoBairroCadweb() {
    const telaAtual = detectarTelaSisreg();
    if (telaAtual !== 'cadweb_confirmacao') {
      const temInputBairro = telaAtual === 'cadweb_outro' && Array.from(document.querySelectorAll('input, select') || []).some(el => {
        const tipo = String(el?.getAttribute?.('type') || el?.type || '').toLowerCase();
        const nomeCampo = String(el?.getAttribute?.('name') || el?.name || '');
        return tipo !== 'hidden' && /bairro/i.test(nomeCampo);
      });
      if (!temInputBairro) return null;
    }

    if (typeof document.getElementById === 'function') {
      const oldBadge = document.getElementById('mano-badge-bairro');
      if (oldBadge && typeof oldBadge.remove === 'function') oldBadge.remove();
      const oldBanner = document.getElementById('mano-alerta-bairro');
      if (oldBanner && typeof oldBanner.remove === 'function') oldBanner.remove();
    }

    const encontrado = localizarElementoBairroCadweb();
    const classif = encontrado
      ? classificarBairroUsf(encontrado.valorBruto)
      : { status: 'nao_identificado', bairroPermitido: null };

    if (encontrado && encontrado.valorEl && encontrado.valorEl.style) {
      const vEl = encontrado.valorEl;
      const vTag = String(vEl.tagName || '').toUpperCase();
      if (classif.status === 'permitido') {
        vEl.style.backgroundColor = '#dcfce7';
        vEl.style.border = '2px solid #16a34a';
        vEl.style.color = '#14532d';
        vEl.style.fontWeight = '800';
        vEl.style.padding = '4px 8px';
      } else {
        vEl.style.backgroundColor = '#fee2e2';
        vEl.style.border = '3px solid #dc2626';
        vEl.style.color = '#991b1b';
        vEl.style.fontWeight = '800';
        vEl.style.padding = '4px 8px';
        const btnEditar = document.querySelector('input[name="btn_editar"]');
        if (btnEditar && btnEditar.style) {
          btnEditar.style.outline = '2px solid #d97706';
        }
      }

      if (typeof document.createElement === 'function' && typeof vEl.appendChild === 'function' && vTag !== 'INPUT' && vTag !== 'SELECT') {
        const badge = document.createElement('span');
        badge.id = 'mano-badge-bairro';
        badge.textContent = classif.status === 'permitido'
          ? ' ✅ ÁREA DA USF'
          : ' ⛔ FORA DA ÁREA (REGULAÇÃO VOLTA)';
        if (badge.style) {
          badge.style.display = 'inline-block';
          badge.style.marginLeft = '8px';
          badge.style.padding = '2px 7px';
          badge.style.borderRadius = '6px';
          badge.style.fontSize = '11px';
          badge.style.fontWeight = '800';
          badge.style.backgroundColor = classif.status === 'permitido' ? '#16a34a' : '#dc2626';
          badge.style.color = '#ffffff';
        }
        vEl.appendChild(badge);
      }
    }

    if (document.body && typeof document.createElement === 'function') {
      const banner = document.createElement('div');
      banner.id = 'mano-alerta-bairro';
      banner.setAttribute?.('role', 'alert');
      if (classif.status === 'permitido') {
        banner.textContent = `✅ BAIRRO CORRETO (${classif.bairroPermitido}) — Área da USF Chico Mendes (Areias, Estância e Caçote). Pode continuar.`;
        if (banner.style) {
          banner.style.backgroundColor = '#dcfce7';
          banner.style.border = '2px solid #16a34a';
          banner.style.color = '#14532d';
        }
      } else if (classif.status === 'fora_area') {
        banner.textContent = '⛔ ATENÇÃO: BAIRRO FORA DA ÁREA! Somente usuários dos bairros AREIAS, ESTÂNCIA ou CAÇOTE podem ser regulados pela USF Chico Mendes, senão a regulação volta. Confira o cadastro ou clique em Editar.';
        if (banner.style) {
          banner.style.backgroundColor = '#fee2e2';
          banner.style.border = '2px solid #dc2626';
          banner.style.color = '#991b1b';
        }
      } else if (classif.status === 'vazio') {
        banner.textContent = '⛔ ATENÇÃO: BAIRRO NÃO INFORMADO NO CADASTRO! Somente usuários de AREIAS, ESTÂNCIA ou CAÇOTE podem ser regulados pela USF Chico Mendes, senão a regulação volta. Clique em Editar para conferir.';
        if (banner.style) {
          banner.style.backgroundColor = '#fee2e2';
          banner.style.border = '2px solid #dc2626';
          banner.style.color = '#991b1b';
        }
      } else {
        banner.textContent = '⚠️ CONFERIR BAIRRO: somente usuários dos bairros AREIAS, ESTÂNCIA ou CAÇOTE podem ser regulados pela USF Chico Mendes (outros bairros voltam da regulação).';
        if (banner.style) {
          banner.style.backgroundColor = '#fef3c7';
          banner.style.border = '2px solid #f59e0b';
          banner.style.color = '#78350f';
        }
      }
      if (banner.style) {
        banner.style.padding = '10px 14px';
        banner.style.margin = '8px 8px 12px';
        banner.style.borderRadius = '8px';
        banner.style.fontFamily = 'Segoe UI, Arial, sans-serif';
        banner.style.fontSize = '13px';
        banner.style.fontWeight = '800';
      }
      if (typeof document.body.prepend === 'function') {
        document.body.prepend(banner);
      } else if (typeof document.body.insertBefore === 'function') {
        document.body.insertBefore(banner, document.body.firstChild || null);
      }
    }

    return {
      status: classif.status,
      bairroPermitido: classif.bairroPermitido
    };
  }

  function extrairCns15DeTexto(raw) {
    const txt = String(raw || '');
    const mFmt = txt.match(/\b([12789]\d{2}[\s.\-]?\d{4}[\s.\-]?\d{4}[\s.\-]?\d{4})\b/);
    if (mFmt) {
      const dig = mFmt[1].replace(/\D/g, '');
      if (/^\d{15}$/.test(dig)) return dig;
    }
    const mPuro = txt.match(/\b(\d{15})\b/);
    if (mPuro) return mPuro[1];
    return '';
  }

  function extrairCnsDaTelaCadwebConfirmacao() {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') {
      return '';
    }
    // 1) Inputs cujo name/id contém cns
    const inputs = Array.from(document.querySelectorAll('input') || []).filter(el => !ehElementoDoMano(el));
    for (const inp of inputs) {
      const chave = `${inp.getAttribute?.('name') || ''} ${inp.id || ''}`;
      if (/cns/i.test(chave)) {
        const dig = String(inp.value || '').replace(/\D/g, '');
        if (/^\d{15}$/.test(dig)) return dig;
      }
    }

    // 2) Rótulos em tabela/lista (CNS, Cartão Nacional, Cartão SUS)
    const elsRotulo = Array.from(document.querySelectorAll('td, th, dt, label, b, strong') || [])
      .filter(el => !ehElementoDoMano(el));
    for (const el of elsRotulo) {
      const txtBruto = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txtBruto || txtBruto.length > 100) continue;
      const n = normTexto(txtBruto);
      if (!/\b(cns|cartao nacional|cartao sus|num\.?\s*cns)\b/.test(n)) continue;

      const cnsMesmo = extrairCns15DeTexto(txtBruto);
      if (cnsMesmo) return cnsMesmo;

      const prox = el.nextElementSibling;
      if (prox && !ehElementoDoMano(prox)) {
        const cnsProx = extrairCns15DeTexto(prox.textContent || '');
        if (cnsProx) return cnsProx;
      }

      if (el.tagName === 'TD' || el.tagName === 'TH') {
        const tr = typeof el.closest === 'function' ? el.closest('tr') : null;
        const proxTr = tr ? tr.nextElementSibling : null;
        const idx = typeof el.cellIndex === 'number' ? el.cellIndex : -1;
        if (proxTr && idx >= 0 && proxTr.cells && proxTr.cells[idx] && !ehElementoDoMano(proxTr.cells[idx])) {
          const cnsAbaixo = extrairCns15DeTexto(proxTr.cells[idx].textContent || '');
          if (cnsAbaixo) return cnsAbaixo;
        }
      }
    }

    // 3) Fallback no corpo da página (ignorando elementos do painel RegulaAí)
    const blocos = document.body && document.body.children
      ? Array.from(document.body.children).filter(el => !ehElementoDoMano(el))
      : [];
    for (const bloco of blocos) {
      const cnsBloco = extrairCns15DeTexto(bloco.textContent || '');
      if (cnsBloco && /^[12789]/.test(cnsBloco)) return cnsBloco;
    }
    return '';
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
      if (document.querySelector('input[type="checkbox"][name^="pa"]')) {
        return 'marcar_procedimentos';
      }
      const elPa = document.querySelector('select[name="pa"]');
      const elCid = document.querySelector('input[name="cid10"]');
      const elProf = document.querySelector('input[name="nomeprofsol"]');
      const ehVisivelNaoHidden = el => Boolean(
        el && String(el.getAttribute?.('type') || el.type || 'text').toLowerCase() !== 'hidden'
      );
      if (elPa || ehVisivelNaoHidden(elCid) || ehVisivelNaoHidden(elProf)) {
        return 'marcar_passo1';
      }
      if (document.querySelector('input#btnSolicitar, input[name="btnSolicitar"]')) {
        return 'marcar_resumo';
      }
      return 'marcar_outro';
    }

    if (pathname === '/cgi-bin/gerenciador_solicitacao') {
      if (document.querySelector('input[name="cns_paciente"]')) {
        return 'consulta_amb';
      }
      return 'gerenciador_outro';
    }

    return 'sisreg_outra';
  }

  function coletarDiagnosticoSomenteLeitura() {
    const forms = document.querySelectorAll('form').length;
    const allInputs = Array.from(document.querySelectorAll('input')).filter(el => !ehElementoDoMano(el));
    const visibleInputs = allInputs.filter(el => {
      const t = String(el.getAttribute('type') || 'text').toLowerCase();
      return t !== 'hidden' && !TIPOS_BOTAO.has(t);
    });
    const selects = Array.from(document.querySelectorAll('select')).filter(el => !ehElementoDoMano(el));
    const textareas = Array.from(document.querySelectorAll('textarea')).filter(el => !ehElementoDoMano(el));
    const buttons = Array.from(document.querySelectorAll('button, input[type="submit"], input[type="button"], input[type="reset"]'))
      .filter(el => !ehElementoDoMano(el));
    const iframes = document.querySelectorAll('iframe, frame').length;

    const elementos = [...visibleInputs, ...selects, ...textareas, ...buttons].slice(0, 120);
    const estruturaCampos = elementos.map(el => {
      const tag = el.tagName.toLowerCase();
      const type = el.tagName === 'INPUT' ? String(el.getAttribute('type') || 'text').toLowerCase() : null;
      const ehBotao = tag === 'button' || (type && TIPOS_BOTAO.has(type));
      const lbl = ehBotao
        ? (String(el.value || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40) || null)
        : null;
      return {
        tag,
        type,
        id: el.id || null,
        name: el.getAttribute('name') || null,
        role: el.getAttribute('role') || null,
        ...(ehBotao ? { labelBotao: lbl } : {}),
        disabled: Boolean(el.disabled),
        readOnly: Boolean(el.readOnly),
        visible: el.style ? el.style.display !== 'none' : true
      };
    });

    const estruturaTabelas = Array.from(document.querySelectorAll('table'))
      .filter(t => !ehElementoDoMano(t))
      .slice(0, 15)
      .map(t => ({
        id: t.id || null,
        className: String(t.className || '').trim().slice(0, 80) || null,
        qtdLinhas: t.querySelectorAll('tr').length,
        colunas: Array.from(t.querySelectorAll('th'))
          .slice(0, 20)
          .map(th => String(th.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 50))
          .filter(Boolean)
      }));

    const telaDetectada = detectarTelaSisreg();
    const verificacaoBairro = telaDetectada === 'cadweb_confirmacao'
      ? aplicarSinalizacaoBairroCadweb()
      : null;

    return {
      ok: true,
      isTopFrame: window === window.top,
      host: window.location.host || '',
      pathname: window.location.pathname || '',
      frameName: window.name || null,
      telaDetectada,
      verificacaoBairro,
      readyState: document.readyState,
      counts: {
        forms,
        inputsVisiveis: visibleInputs.length,
        selects: selects.length,
        textareas: textareas.length,
        buttons: buttons.length,
        iframes
      },
      estruturaCampos,
      estruturaTabelas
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
      el.dispatchEvent(new Event('blur', { bubbles: true }));
    }
    destacarCampo(el);
    return true;
  }

  function limparValorTextoSilencioso(el) {
    if (!el || el.disabled || el.readOnly) return;
    if (!String(el.value || '').trim()) return;
    const tag = String(el.tagName || '').toUpperCase();
    const proto = tag === 'TEXTAREA'
      ? (window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : null)
      : (window.HTMLInputElement ? window.HTMLInputElement.prototype : null);
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, '');
    } else {
      el.value = '';
    }
    if (typeof Event === 'function') {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function extrairDocumentosPacientePayload(payload) {
    if (!payload || typeof payload !== 'object') {
      return { cns15: '', cpf11: '', docBuscaCadweb: '', resumoDocs: '' };
    }
    const cnsDig = String(payload.nu_cns || '').replace(/\D/g, '');
    const cpfDig = String(payload.cpf || '').replace(/\D/g, '');
    let cns15 = '';
    let cpf11 = '';
    if (cnsDig.length === 15) cns15 = cnsDig;
    else if (cnsDig.length === 11) cpf11 = cnsDig;
    if (cpfDig.length === 11) cpf11 = cpfDig;
    else if (cpfDig.length === 15 && !cns15) cns15 = cpfDig;
    const docExtra = (!cns15 && !cpf11) ? (cnsDig || cpfDig) : '';
    const docBuscaCadweb = cns15 || cpf11 || docExtra;
    const partes = [];
    if (cns15) partes.push(`CNS ${cns15}`);
    if (cpf11) partes.push(`CPF ${cpf11}`);
    if (!partes.length && docExtra) partes.push(`Doc ${docExtra}`);
    return { cns15, cpf11, docBuscaCadweb, resumoDocs: partes.join(' · ') };
  }

  function extrairCnsConsultaAmb(payload) {
    if (!payload || typeof payload !== 'object') return '';
    const candidatos = [payload.cns, payload.nu_cns, payload.cpf];
    for (const raw of candidatos) {
      const dig = String(raw || '').replace(/\D/g, '');
      if (/^\d{15}$/.test(dig)) return dig;
    }
    return '';
  }

  function formatarCnsBlocos(cnsRaw) {
    const dig = String(cnsRaw || '').replace(/\D/g, '');
    if (/^\d{15}$/.test(dig)) {
      return `${dig.slice(0, 3)} ${dig.slice(3, 7)} ${dig.slice(7, 11)} ${dig.slice(11, 15)}`;
    }
    return String(cnsRaw || '').trim();
  }

  function formatarCpfBlocos(cpfRaw) {
    const dig = String(cpfRaw || '').replace(/\D/g, '');
    if (/^\d{11}$/.test(dig)) {
      return `${dig.slice(0, 3)}.${dig.slice(3, 6)}.${dig.slice(6, 9)}-${dig.slice(9, 11)}`;
    }
    return String(cpfRaw || '').trim();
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

  function extrairTokensSignificativos(strNorm) {
    const stopwords = new Set(['de', 'da', 'do', 'dos', 'das', 'em', 'para', 'com', 'por', 'ao', 'aos', 'na', 'no', 'nas', 'nos']);
    return String(strNorm || '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(tok => tok.length >= 3 && !stopwords.has(tok));
  }

  const STOPWORDS_PA_SISREG = new Set([
    'de', 'da', 'do', 'dos', 'das', 'em', 'para', 'com', 'por', 'ao', 'aos',
    'na', 'no', 'nas', 'nos', 'p', 'e', 'ou', 'grupo', 'procedimento', 'procedimentos',
    'ambulatorial', 'atendimento', 'adulto', 'adultos', 'material'
  ]);

  const DISCRIMINADORES_CRITICOS_PA = [
    { key: 'pediatria', rx: /\b(?:pediatr\w*|infantil|hebiatria|olhinho)\b/, missPen: 120, extraPen: 45 },
    { key: 'retorno', rx: /\bretorno\b/, missPen: 120, extraPen: 90 },
    { key: 'hanseniase', rx: /\bhanseniase\b/, missPen: 120, extraPen: 45 },
    { key: 'tuberculose', rx: /\btuberculose\b/, missPen: 120, extraPen: 45 },
    { key: 'sifilis', rx: /\bsifilis\b/, missPen: 120, extraPen: 45 },
    { key: 'pequenas', rx: /\bpequen\w*\b/, missPen: 120, extraPen: 60 },
    { key: 'cabeca', rx: /\bcabeca\b/, missPen: 120, extraPen: 60 },
    { key: 'pescoco', rx: /\bpescoco\b/, missPen: 120, extraPen: 60 },
    { key: 'geral', rx: /\bgeral\b/, missPen: 40, extraPen: 15 },
    { key: 'vascular', rx: /\b(?:vascular|angiolog\w*)\b/, missPen: 120, extraPen: 60 },
    { key: 'ginecologia', rx: /\bginecolog\w*\b/, missPen: 120, extraPen: 55 },
    { key: 'uroginecologia', rx: /\buroginecolog\w*\b/, missPen: 120, extraPen: 55 },
    { key: 'buco', rx: /\bbuco\b/, missPen: 120, extraPen: 55 },
    { key: 'maxilo', rx: /\bmaxilo\b/, missPen: 120, extraPen: 55 },
    { key: 'odontologia', rx: /\bodontolog\w*\b/, missPen: 120, extraPen: 55 },
    { key: 'primeira', rx: /\bprimeir\w*\b/, missPen: 60, extraPen: 20 },
    { key: 'fisioterapia', rx: /\bfisioterap\w*\b/, missPen: 140, extraPen: 60 },
    { key: 'colposcopia', rx: /\bcolposcop\w*\b/, missPen: 120, extraPen: 50 },
    { key: 'vulvoscopia', rx: /\bvulvoscop\w*\b/, missPen: 120, extraPen: 50 },
    { key: 'avaliacao', rx: /\bavaliacao\b/, missPen: 25, extraPen: 10 },
    { key: 'mamografia', rx: /\bmamograf\w*\b/, missPen: 140, extraPen: 60 },
    { key: 'densitometria', rx: /\bdensitometr\w*\b/, missPen: 140, extraPen: 60 },
    { key: 'eletrocardiograma', rx: /\beletrocardiogram\w*\b/, missPen: 140, extraPen: 60 },
    { key: 'eletroneuromiografia', rx: /\beletroneuromiograf\w*\b/, missPen: 140, extraPen: 60 },
    { key: 'espirometria', rx: /\b(?:espirometr\w*|funcao pulmonar)\b/, missPen: 140, extraPen: 60 },
    { key: 'ergometrico', rx: /\b(?:ergometric\w*|esforco)\b/, missPen: 140, extraPen: 60 },
    { key: 'holter', rx: /\bholter\b/, missPen: 140, extraPen: 60 },
    { key: 'mapa', rx: /\b(?:mapa|monitorizacao ambulatorial)\b/, missPen: 140, extraPen: 60 },
    { key: 'endoscopia', rx: /\bendoscop\w*\b/, missPen: 140, extraPen: 60 },
    { key: 'puncao', rx: /\b(?:puncao|biopsia)\b/, missPen: 140, extraPen: 60 },
    { key: 'estomaterapia', rx: /\bestomaterap\w*\b/, missPen: 140, extraPen: 60 },
    { key: 'ostomizado', rx: /\bostomizad\w*\b/, missPen: 140, extraPen: 60 },
    { key: 'cadeira', rx: /\bcadeira de rodas\b/, missPen: 140, extraPen: 60 },
    { key: 'acupuntura', rx: /\bacupuntur\w*\b/, missPen: 140, extraPen: 60 },
    { key: 'oci', rx: /\b(?:oci|cuidados integrados)\b/, missPen: 100, extraPen: 45 },
    { key: 'pre_natal', rx: /\bpre\s*natal\b/, missPen: 120, extraPen: 120 },
    { key: 'alto_risco', rx: /\balto risco\b/, missPen: 80, extraPen: 45 },
    { key: 'coleta', rx: /\bcoleta\b/, missPen: 180, extraPen: 120 },
    { key: 'laboratorio', rx: /\b(?:laborator\w*|patologia clinica)\b/, missPen: 90, extraPen: 45 },
    { key: 'doppler', rx: /\bdoppler\b/, missPen: 160, extraPen: 140 },
    { key: 'ecografia', rx: /\becograf\w*\b/, missPen: 90, extraPen: 45 }
  ];

  function extrairCodigo10Pa(texto) {
    const m = String(texto || '').match(/\b(0\d{9})\b/);
    return m ? m[1] : null;
  }

  function limparPrefixoPaSisreg(textoRaw) {
    return String(textoRaw || '')
      .replace(/^\s*\d+(?:\.\d+)*\s*[-–.)]?\s*/, '')
      .replace(/^\s*grupo\s*[-–:]\s*/i, '')
      .replace(/\(\s*0\d{9}(?:[-.]\d+)?\s*\)/g, ' ')
      .replace(/\b0\d{9}\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizarTextoPaSisreg(raw) {
    let s = normTexto(limparPrefixoPaSisreg(raw))
      .replace(/[-–_/.,;:()[\]]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!s) return '';

    // Normaliza apenas siglas isoladas e sinônimos seguros sem alterar cirurgia/uroginecologia!
    s = s
      .replace(/\bconsultas\b/g, 'consulta')
      .replace(/\bcirurgias\b/g, 'cirurgia')
      .replace(/\bexames\b/g, 'exame')
      .replace(/\bultra\s*sonograf\w*\b|\bultrassonograf\w*\b|\bultrassom\b|\busg\b/g, 'ultrassonografia')
      .replace(/\braio\s*x\b|\braiox\b|\brx\b|\bradiograf\w*\b/g, 'radiologia')
      .replace(/\becg\b/g, 'eletrocardiograma')
      .replace(/\benmg\b|\bemg\b/g, 'eletroneuromiografia')
      .replace(/\bespiro\w*\b/g, 'espirometria')
      .replace(/\bdensi\w*\b|\bdmo\b/g, 'densitometria')
      .replace(/\bmamo\w*\b|\bmmg\b/g, 'mamografia')
      .replace(/\bexame\s+de\s+sangue\b|\bhemograma\b|\blab\b/g, 'patologia clinica exame laboratorio')
      .replace(/\boftalmo\b/g, 'oftalmologia')
      .replace(/\bcardio\b/g, 'cardiologia')
      .replace(/\bdermato\b/g, 'dermatologia')
      .replace(/\bneuro\b/g, 'neurologia')
      .replace(/\borto\b|\btraumato\b/g, 'traumato ortopedia')
      .replace(/\botorrino\b|\borl\b/g, 'otorrinolaringologia')
      .replace(/\bpneumo\b/g, 'pneumologia')
      .replace(/\breumato\b/g, 'reumatologia')
      .replace(/\bendocrino\b/g, 'endocrinologia')
      .replace(/\bgastro\b/g, 'gastroenterologia')
      .replace(/\bhemato\b/g, 'hematologia')
      .replace(/\bhepato\b/g, 'hepatologia')
      .replace(/\binfecto\b/g, 'infectologia')
      .replace(/\bnefro\b/g, 'nefrologia')
      .replace(/\bprocto\b/g, 'proctologia')
      .replace(/\bmasto\b/g, 'mastologia')
      .replace(/\bpsiq\b|\bpsiquiatra\b/g, 'psiquiatria')
      .replace(/\bpsico\b/g, 'psicologia')
      .replace(/\bfisio\b/g, 'fisioterapia')
      .replace(/\bfono\b/g, 'fonoaudiologia')
      .replace(/\bnutri\b/g, 'nutricao')
      .replace(/\bdentista\b/g, 'odontologia')
      .replace(/\bodonto\b/g, 'odontologia')
      .replace(/\bpre\s+natal\b/g, 'pre natal')
      .replace(/\bgineco\b/g, 'ginecologia')
      .replace(/\s+/g, ' ')
      .trim();

    return s;
  }

  function extrairTokensPa(textoNorm) {
    return String(textoNorm || '')
      .split(/\s+/)
      .filter(tok => tok.length >= 3 && !STOPWORDS_PA_SISREG.has(tok));
  }

  function inferirPaLinhaUnica(linhaRaw) {
    const raw = String(linhaRaw || '').trim();
    if (!raw) return null;
    const cod = extrairCodigo10Pa(raw);
    const n = normTexto(raw)
      .replace(/[-–_/.,;:()[\]]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!n) return null;

    // Consultas cirúrgicas e clínicas mais específicas primeiro
    if (/\bconsulta\b.*\bcirurg\w*\s+ginecolog|\bcirurg\w*\s+ginecolog/.test(n)) return 'CONSULTAS EM CIRURGIA GINECOLOGICA';
    if (/\bconsulta\b.*\bginecolog|\bginecolog/.test(n) && !/\bfisioterap|\bultra\s*son|\busg\b/.test(n)) return 'CONSULTAS EM GINECOLOGIA';
    if (/\bconsulta\b.*\bcirurg\w*\s+pediatr|\bcirurg\w*\s+pediatr/.test(n)) return 'CONSULTAS EM CIRURGIA PEDIATRICA';
    if (/\bconsulta\b.*\bpediatr/.test(n) && !/\bpneumo|\boftalmo|\bcirurg/.test(n)) return 'CONSULTA EM PEDIATRIA';
    if (/\bfisioterap/.test(n)) return 'ATENDIMENTO FISIOTERAPEUTICO';

    // Exames com separação estrita Doppler vs Sem Doppler
    const ehUsg = /\b(?:ultra\s*sonograf|ultrassonograf|ultrassom|usg)\b/.test(n) || (cod && cod.startsWith('020502'));
    if (ehUsg || (cod === '0205010040')) {
      if (/\bdoppler\b/.test(n) || cod === '0205010040') {
        return 'EXAMES ULTRA-SONOGRAFICOS (DOPPLER) E ECOGRAFIAS';
      }
      return 'EXAMES ULTRA-SONOGRAFICOS';
    }

    // Exames cardiológicos / imagem / métodos gráficos
    if (cod === '0205010032' || /\becocardiograf|\becocardiogram/.test(n)) return 'DIAGNOSE EM CARDIOLOGIA';
    if (cod === '0204030188' || /\bmamograf/.test(n)) return 'MAMOGRAFIA BILATERAL PARA RASTREAMENTO';
    if (cod === '0204060028' || /\bdensitometr/.test(n)) return 'DENSITOMETRIA';
    if (cod === '0204050170' || /\buretrocistograf/.test(n)) return 'URETROCISTOGRAFIA';
    if (cod === '0204050189' || /\burograf/.test(n)) return 'UROGRAFIA EXCRETORA';
    if ((cod && cod.startsWith('0204')) || /\bradiograf|\braio\s*x\b|\braiox\b/.test(n)) return 'DIAGNOSTICO POR RADIOLOGIA';
    if (cod === '0211020036' || /\beletrocardiogram|\becg\b/.test(n)) return 'ELETROCARDIOGRAMA';
    if (cod === '0211020052' || /\bmapa\b|\bmonitorizacao ambulatorial/.test(n)) return 'MONITORIZACAO AMBULATORIAL DE PRESSAO ARTERIAL';
    if (cod === '0211080055' || /\bespirometr|\bfuncao pulmonar/.test(n)) return 'PROVA DE FUNCAO PULMONAR COMPLETA - ESPIROMETRIA';
    if (cod === '0211020060' || /\bergometric|\bteste de esforco/.test(n)) return 'TESTE DE ESFORCO OU TESTE ERGOMETRICO';
    if (cod === '0211050083' || /\beletroneuromiograf|\benmg\b/.test(n)) return 'ELETRONEUROMIOGRAFIA';
    if (/\bholter\b/.test(n)) return 'HOLTER 24 HS';
    if (/\bendoscop|\bcolonoscop|\bretossigmoidoscop/.test(n)) return 'ENDOSCOPIA DIGESTIVA';
    if (/\beletroencefalogram|\beeg\b/.test(n)) return 'DIAGNOSE EM NEUROLOGIA';
    if (/\bbera\b|\baudiometr|\bvideolaringoscop/.test(n)) return 'DIAGNOSE EM OTORRINOLARINGOLOGIA/FONOAUDIOLOGIA';
    if (/\burodinamic|\burofluxometr/.test(n)) return 'DIAGNOSE EM UROLOGIA';
    if (/\bbiopsia\b|\bpuncao\b/.test(n)) return 'PUNCAO / BIOPSIA';
    if (/\bcolposcop/.test(n)) return 'COLPOSCOPIA';
    if (/\bvulvoscop/.test(n)) return 'VULVOSCOPIA';

    // Exames laboratoriais (Patologia Clínica)
    if (/\bcoleta\b.*\b(?:laborat|sangue|exame)/.test(n)) {
      return /\bpre\s*natal\b/.test(n)
        ? 'COLETA DE MATERIAL P/ EXAME LABORATORIAL - PRE-NATAL'
        : 'COLETA DE MATERIAL P/ EXAME LABORATORIAL';
    }
    if (
      (cod && cod.startsWith('0202')) ||
      /\b(?:hemogram|hemog\b|glicem|glicos|creatin|ureia|colesterol|triglicerid|tgo\b|tgp\b|tsh\b|t4\b|psa\b|eas\b|vdrl\b|vitamina|folato|folico|urico|bilirrub|proteina|rubeola|cultura|urocul|antiperoxid|atpo\b|ferritin|fosforo|magnesio|potassio|sodio)\b/.test(n)
    ) {
      return 'PATOLOGIA CLINICA (EXAMES DE LABORATORIO)';
    }

    return null;
  }

  function inferirPaDeProcedimentos(textoBruto) {
    const linhas = dividirItensProcedimentosSolicitados(textoBruto);
    if (linhas.length === 0) return null;
    const contagem = [];
    for (let i = 0; i < linhas.length; i++) {
      const pa = inferirPaLinhaUnica(linhas[i]);
      if (!pa) continue;
      let achou = false;
      for (let j = 0; j < contagem.length; j++) {
        if (contagem[j].pa === pa) {
          contagem[j].cnt++;
          achou = true;
          break;
        }
      }
      if (!achou) contagem.push({ pa, cnt: 1 });
    }
    if (contagem.length === 0) return null;
    contagem.sort((a, b) => b.cnt - a.cnt);
    return contagem[0].pa;
  }

  function montarAlvoBuscaPa(payload) {
    const paRaw = String(payload?.pa || '').trim();
    const procRaw = String(payload?.procedimento_nome || '').trim();
    const paNorm = normalizarTextoPaSisreg(paRaw);
    const procLinhas = dividirItensProcedimentosSolicitados(procRaw);
    const primeiraLinha = procLinhas.length > 0 ? procLinhas[0] : '';
    const procNorm = normalizarTextoPaSisreg(primeiraLinha);

    const paInferidoProcs = inferirPaDeProcedimentos(procRaw);
    const paInferidoDoProprioPa = inferirPaDeProcedimentos(paRaw);

    const paGenerico = !paNorm || /^(?:consulta|exame|procedimento|encaminhamento|laboratorio|ultrassonografia|ginecologia|oftalmologia|dermatologia|pediatria|ortopedia|neurologia|cardiologia)$/.test(paNorm);

    // Conflito crítico: ex. PA veio "DOPPLER" mas todos os exames são USG sem Doppler, ou PA veio "GINECOLOGIA" mas pedido é "CIRURGIA GINECOLOGICA"
    const paConflitaComProcs = Boolean(
      paInferidoProcs && paNorm && (
        (/\bdoppler\b/.test(paNorm) !== /\bdoppler\b/.test(normalizarTextoPaSisreg(paInferidoProcs))) ||
        (/\bcirurg/.test(paNorm) !== /\bcirurg/.test(normalizarTextoPaSisreg(paInferidoProcs))) ||
        (/\bcoleta\b/.test(paNorm) !== /\bcoleta\b/.test(normalizarTextoPaSisreg(paInferidoProcs))) ||
        (/\bdiagnose\b/.test(paNorm) !== /\bdiagnose\b/.test(normalizarTextoPaSisreg(paInferidoProcs)))
      )
    );

    if (paInferidoProcs && (!paRaw || paGenerico || paConflitaComProcs)) {
      return {
        textoExibicao: paInferidoProcs,
        norm: normalizarTextoPaSisreg(paInferidoProcs),
        cod10: extrairCodigo10Pa(paRaw) || extrairCodigo10Pa(primeiraLinha)
      };
    }

    // Se o próprio campo `pa` veio preenchido com o nome de um exame (ex.: "ULTRA-SONOGRAFIA DE PAREDE ABDOMINAL (0205020046)")
    if (paInferidoDoProprioPa && paRaw) {
      const paEhNomeDeExame = /\b(?:parede|abdomen|abdome|total|superior|ombro|joelho|mama|tireoide|pelvica|transvaginal|hemograma|creatinina|ureia|glicose|glicemia|colesterol|tgo|tgp|vitamina|folato)\b/.test(paNorm) || Boolean(extrairCodigo10Pa(paRaw));
      if (paEhNomeDeExame) {
        return {
          textoExibicao: paInferidoDoProprioPa,
          norm: normalizarTextoPaSisreg(paInferidoDoProprioPa),
          cod10: null
        };
      }
    }

    // Se PA for vazio/genérico, ou se o procedimento detalhado carregar discriminador mais específico
    // (ex.: PA = "GINECOLOGIA", procedimento = "CONSULTA EM CIRURGIA GINECOLOGICA - MIOMECTOMIA")
    const procTemDiscriminadorExtra = Boolean(
      procNorm &&
      (
        (/\bcirurg/.test(procNorm) && !/\bcirurg/.test(paNorm)) ||
        (/\bdiagnose\b/.test(procNorm) && !/\bdiagnose\b/.test(paNorm)) ||
        (/\bcoleta\b/.test(procNorm) && !/\bcoleta\b/.test(paNorm)) ||
        (/\b(?:pediatr|infantil|olhinho|hebiatria)\b/.test(procNorm) && !/\b(?:pediatr|infantil|olhinho|hebiatria)\b/.test(paNorm)) ||
        (/\bretorno\b/.test(procNorm) && !/\bretorno\b/.test(paNorm)) ||
        (/\b(?:hanseniase|tuberculose|sifilis|uroginec)\b/.test(procNorm) && !/\b(?:hanseniase|tuberculose|sifilis|uroginec)\b/.test(paNorm))
      )
    );

    const paTemEspecialidade = paNorm && extrairTokensPa(paNorm).some(t => t !== 'consulta' && t !== 'exame');
    const procCompativelComPa = !paTemEspecialidade || extrairTokensPa(paNorm).some(t => {
      if (t === 'consulta' || t === 'exame') return false;
      return tokensCompativeis(t, procNorm);
    });

    if ((!paRaw || paGenerico || procTemDiscriminadorExtra) && procNorm && procCompativelComPa) {
      return {
        textoExibicao: primeiraLinha || paRaw,
        norm: procNorm,
        cod10: extrairCodigo10Pa(primeiraLinha) || extrairCodigo10Pa(paRaw)
      };
    }

    return {
      textoExibicao: paRaw || primeiraLinha,
      norm: paNorm || procNorm,
      cod10: extrairCodigo10Pa(paRaw) || extrairCodigo10Pa(primeiraLinha)
    };
  }

  function tokenPaEquivalente(tokQ, tokO) {
    if (!tokQ || !tokO) return false;
    if (tokQ === tokO) return true;
    const mQ = normalizarMorfologia(tokQ);
    const mO = normalizarMorfologia(tokO);
    if (mQ === mO) return true;
    if (mQ.length >= 4 && mO.length >= 4) {
      if (mQ + 's' === mO || mO + 's' === mQ) return true;
      if (mQ.length >= 6 && mO.length >= 6 && mQ.slice(0, 6) === mO.slice(0, 6)) {
        // Nunca deixar "ginecologica" perder a diferença em relação a "uroginecologica"
        if ((mQ.startsWith('uro') !== mO.startsWith('uro'))) return false;
        return true;
      }
    }
    return false;
  }

  function pontuarOpcaoPaSisreg(alvo, optInfo) {
    const qNorm = alvo.norm;
    const oNorm = optInfo.norm;
    if (!qNorm || !oNorm) return null;

    const qTokens = extrairTokensPa(qNorm);
    const oTokens = extrairTokensPa(oNorm);
    if (qTokens.length === 0 && !alvo.cod10) return null;

    // 1. Bloqueio BIDIRECIONAL estrito: Cirurgia vs Clínica
    const qTemCirurgia = /\bcirurg/.test(qNorm);
    const oTemCirurgia = /\bcirurg/.test(oNorm);
    const qPermiteCirurgiaImplicita = /\b(?:angiolog\w*|vascular|buco|maxilo)\b/.test(qNorm);
    if (qTemCirurgia && !oTemCirurgia) return null;
    if (!qTemCirurgia && oTemCirurgia && !qPermiteCirurgiaImplicita) return null;

    // 2. Bloqueio de fisioterapia uroginecológica vs ginecologia comum
    const qTemFisio = /\bfisioterap/.test(qNorm);
    const oTemFisio = /\bfisioterap/.test(oNorm);
    if (qTemFisio && !oTemFisio) return null;

    // Igualdade exata (com ou sem prefixo GRUPO - / numeração)
    let score = 0;
    if (qNorm === oNorm || (optInfo.rawSemCodNorm && normalizarTextoPaSisreg(optInfo.rawSemCodNorm) === qNorm)) {
      score += 500;
    }

    // Código SISREG 10 dígitos exato (quando a opção no <select> traz código)
    if (alvo.cod10 && optInfo.cod10 && alvo.cod10 === optInfo.cod10) {
      score += 280;
    }

    // 3. Sobreposição de tokens significativos
    let hits = 0;
    let hitsExatos = 0;
    const oMatched = [];
    for (let i = 0; i < qTokens.length; i++) {
      const tq = qTokens[i];
      let casou = false;
      let exato = false;
      for (let j = 0; j < oTokens.length; j++) {
        const to = oTokens[j];
        if (tq === to) {
          casou = true;
          exato = true;
          if (oMatched.indexOf(j) === -1) oMatched.push(j);
        } else if (tokenPaEquivalente(tq, to)) {
          casou = true;
          if (oMatched.indexOf(j) === -1) oMatched.push(j);
        }
      }
      if (casou) {
        hits++;
        if (exato) hitsExatos++;
      }
    }

    // Casos semânticos especiais conhecidos do SISREG Recife
    const qEhLab = /\b(?:patologia clinica|laborator\w*|exame de sangue)\b/.test(qNorm);
    const oEhLab = /\b(?:patologia clinica|laborator\w*)\b/.test(oNorm);
    if (qEhLab && oEhLab && hits === 0) {
      hits = 1;
      score += 45;
    }
    const qEhUsg = /\b(?:ultrassonografia|doppler|ecografia)\b/.test(qNorm);
    const oEhUsg = /\b(?:ultrassonografia|doppler|ecografia)\b/.test(oNorm);
    if (qEhUsg && oEhUsg) {
      score += 50;
    }
    const qEhRadiol = /\bradiologia\b/.test(qNorm);
    const oEhRadiol = /\bradiologia\b/.test(oNorm);
    if (qEhRadiol && oEhRadiol) {
      score += 50;
    }

    // Exige pelo menos 1 token de especialidade/assunto real casado (não aceitar só "consulta" ou "exame"!)
    const qAssunto = qTokens.filter(t => t !== 'consulta' && t !== 'exame' && t !== 'cirurgia');
    const casouAssunto = qAssunto.length === 0
      ? hits > 0
      : qAssunto.some(tq => oTokens.some(to => tokenPaEquivalente(tq, to))) || (qEhLab && oEhLab) || (qEhUsg && oEhUsg) || (qEhRadiol && oEhRadiol);
    if (!casouAssunto && !(alvo.cod10 && optInfo.cod10 === alvo.cod10)) {
      return null;
    }

    // Bloqueia casamento parcial que ignore especialidade principal (ex.: "consulta em cirurgia ginecologica" ≠ "consulta em cirurgia geral")
    if (qAssunto.length > 0 && !(alvo.cod10 && optInfo.cod10 === alvo.cod10)) {
      const hitsAssunto = qAssunto.filter(tq => oTokens.some(to => tokenPaEquivalente(tq, to))).length;
      if (hitsAssunto === 0 && !(qEhLab && oEhLab) && !(qEhUsg && oEhUsg) && !(qEhRadiol && oEhRadiol)) {
        return null;
      }
      // Se pediu especialidade específica (não genérica) e menos de metade bateu, descarta
      if (qAssunto.length >= 2 && hitsAssunto < Math.ceil(qAssunto.length * 0.5) && !(qEhLab && oEhLab) && !(qEhUsg && oEhUsg)) {
        return null;
      }
    }

    score += hits * 45 + hitsExatos * 15;

    // 4. Separação estrita Diagnose vs Consulta
    const qTemDiagnose = /\b(?:diagnose|diagnostico|ecocardiograf|ultrassonografia|radiologia|eletrocardiograma|eletroneuromiografia)\b/.test(qNorm);
    const oTemDiagnose = /\bdiagnose\b/.test(oNorm);
    const qTemConsulta = /\bconsulta\b/.test(qNorm);
    const oTemConsulta = /\bconsulta\b/.test(oNorm);
    if (qTemDiagnose && !qTemConsulta) {
      if (oTemDiagnose) score += 45;
      else if (oTemConsulta) score -= 140;
    } else if (!qTemDiagnose && oTemDiagnose && !qEhRadiol) {
      score -= 140;
    }

    // 5. Discriminadores clínicos críticos bidirecionais
    for (let i = 0; i < DISCRIMINADORES_CRITICOS_PA.length; i++) {
      const d = DISCRIMINADORES_CRITICOS_PA[i];
      const qHas = d.rx.test(qNorm);
      const oHas = d.rx.test(oNorm);
      if (qHas && !oHas) {
        // Subespecialidade de fisioterapia (ex.: uroginecológica) fica dentro do grupo único ATENDIMENTO FISIOTERAPEUTICO
        if (d.key === 'uroginecologia' && qTemFisio && oTemFisio) {
          score -= 10;
        } else {
          score -= d.missPen;
        }
      } else if (!qHas && oHas) {
        score -= d.extraPen;
      } else if (qHas && oHas) {
        score += 20;
      }
    }

    // 6. Penalidade suave por tokens extras não solicitados na opção
    let extras = 0;
    for (let j = 0; j < oTokens.length; j++) {
      if (oMatched.indexOf(j) === -1) extras++;
    }
    score -= extras * 8;

    return score >= 35 ? score : null;
  }

  function selecionarOpcaoPaInteligente(el, payload, avisos) {
    if (!el) return false;
    if (el.disabled || el.readOnly) {
      avisos.push('Campo "Procedimento Ambulatorial (pa)" está bloqueado/somente leitura.');
      return false;
    }

    const alvo = montarAlvoBuscaPa(payload);
    if (!alvo.norm && !alvo.cod10) return false;

    const todasOpcoes = Array.from(el.options || []);
    const candidatos = [];
    for (let i = 0; i < todasOpcoes.length; i++) {
      const opt = todasOpcoes[i];
      if (!opt || opt.disabled) continue;
      const valRaw = String(opt.value || '').trim();
      const txtRaw = String(opt.textContent || opt.text || '').trim();
      const valNorm = normTexto(valRaw);
      const txtNorm = normTexto(txtRaw);
      if (!valNorm && !txtNorm) continue;
      if (!valNorm && (txtNorm.startsWith('selecione') || txtNorm.startsWith('escolha') || txtNorm.includes('---'))) continue;
      candidatos.push({
        opt,
        idx: i,
        txtRaw,
        rawSemCodNorm: limparPrefixoPaSisreg(txtRaw),
        norm: normalizarTextoPaSisreg(txtRaw),
        cod10: extrairCodigo10Pa(txtRaw) || extrairCodigo10Pa(valRaw)
      });
    }

    const ranqueados = [];
    for (let i = 0; i < candidatos.length; i++) {
      const info = candidatos[i];
      const sc = pontuarOpcaoPaSisreg(alvo, info);
      if (sc !== null) {
        ranqueados.push({ info, score: sc });
      }
    }

    if (ranqueados.length === 0) {
      avisos.push(`Opção "${alvo.textoExibicao || payload.pa}" não encontrada em "Procedimento Ambulatorial (pa)". Selecione manualmente.`);
      return false;
    }

    ranqueados.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.info.txtRaw.length - b.info.txtRaw.length;
    });

    if (ranqueados.length >= 2 && (ranqueados[0].score - ranqueados[1].score) < 12) {
      const op1 = ranqueados[0].info.txtRaw;
      const op2 = ranqueados[1].info.txtRaw;
      if (ranqueados[0].info.norm !== ranqueados[1].info.norm) {
        avisos.push(`PA ambíguo para "${alvo.textoExibicao}" — empatou entre: "${op1}" e "${op2}". Selecione manualmente.`);
        return false;
      }
    }

    aplicarSelecaoSelect(el, todasOpcoes, ranqueados[0].info.opt);
    return { ok: true, textoSelecionado: ranqueados[0].info.txtRaw };
  }

  function normalizarMorfologia(s) {
    return String(s || '')
      .replace(/[-_]/g, '')
      .replace(/ss/g, 's')
      .trim();
  }

  function tokensCompativeis(tokBusca, txtNorm) {
    if (!tokBusca || !txtNorm) return false;
    if (txtNorm.includes(tokBusca)) return true;

    const tokMorf = normalizarMorfologia(tokBusca);
    const txtMorfEspaco = String(txtNorm || '').replace(/-/g, ' ').replace(/ss/g, 's');
    const txtMorfJunto = normalizarMorfologia(txtNorm);

    if (tokMorf && (txtMorfEspaco.includes(tokMorf) || txtMorfJunto.includes(tokMorf))) {
      return true;
    }

    if (tokMorf.length >= 6) {
      const rad = tokMorf.slice(0, 6);
      const palavras = txtMorfEspaco
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(Boolean);
      const palavrasJuntas = txtMorfJunto
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(Boolean);
      if ([...palavras, ...palavrasJuntas].some(w => w.length >= 6 && w.slice(0, 6) === rad)) {
        return true;
      }
    }
    return false;
  }

  function buscarMelhorOpcaoPorFrase(candidatos, fraseNorm, alvoDigitos = '', modo = 'padrao') {
    if (!fraseNorm && !alvoDigitos) return null;

    // Tier 1: igualdade exata por value, text ou dígitos do CPF
    let melhor = candidatos.find(opt => {
      const valNorm = normTexto(opt.value);
      const txtNorm = normTexto(opt.textContent || opt.text);
      if (alvoDigitos && alvoDigitos.length >= 11 && String(opt.value || '').replace(/\D/g, '') === alvoDigitos) {
        return true;
      }
      return Boolean(fraseNorm && (valNorm === fraseNorm || txtNorm === fraseNorm));
    }) || null;
    if (melhor) return melhor;

    // Tier 2: substring exata com preferência por fronteira de palavra e opção mais curta
    if (fraseNorm) {
      const reWord = new RegExp(`(?:^|[^a-z0-9])${escaparRegex(fraseNorm)}(?:$|[^a-z0-9])`);
      const subs = candidatos
        .map(opt => {
          const txtNorm = normTexto(opt.textContent || opt.text);
          if (!txtNorm.includes(fraseNorm)) return null;
          return {
            opt,
            fronteira: reWord.test(txtNorm) ? 1 : 0,
            len: txtNorm.length
          };
        })
        .filter(Boolean)
        .sort((a, b) => (b.fronteira - a.fronteira) || (a.len - b.len));
      if (subs.length > 0) return subs[0].opt;
    }

    // Tier 3: sobreposição de tokens significativos com normalização morfológica
    if (fraseNorm) {
      const tokensAlvo = extrairTokensSignificativos(fraseNorm);
      if (tokensAlvo.length > 0) {
        const minHits = tokensAlvo.length >= 3 ? Math.ceil(tokensAlvo.length * 0.75) : tokensAlvo.length;
        const ranked = candidatos
          .map(opt => {
            const txtNorm = normTexto(opt.textContent || opt.text);
            const hits = tokensAlvo.filter(t => tokensCompativeis(t, txtNorm)).length;
            if (hits < minHits) return null;
            return { opt, hits, len: txtNorm.length };
          })
          .filter(Boolean)
          .sort((a, b) => (b.hits - a.hits) || (a.len - b.len));
        if (ranked.length > 0) return ranked[0].opt;
      }

      // Tier 4 (somente profissional): primeiro + último nome (ex.: "FERNANDO R. P. JUNIOR")
      if (modo === 'profissional' && tokensAlvo.length >= 2) {
        const primeiro = tokensAlvo[0];
        const ultimo = tokensAlvo[tokensAlvo.length - 1];
        const reFirst = new RegExp(`(?:^|[^a-z0-9])${escaparRegex(primeiro)}(?:$|[^a-z0-9])`);
        const reLast = new RegExp(`(?:^|[^a-z0-9])${escaparRegex(ultimo)}(?:$|[^a-z0-9])`);
        const matchesPrimeiroUltimo = candidatos
          .map(opt => {
            const txtNorm = normTexto(opt.textContent || opt.text);
            if (!reFirst.test(txtNorm) || !reLast.test(txtNorm)) return null;
            return { opt, len: txtNorm.length };
          })
          .filter(Boolean)
          .sort((a, b) => a.len - b.len);
        if (matchesPrimeiroUltimo.length > 0) return matchesPrimeiroUltimo[0].opt;
      }
    }

    return null;
  }

  function aplicarSelecaoSelect(el, todasOpcoes, melhor) {
    const idx = todasOpcoes.indexOf(melhor);
    if (idx >= 0) {
      try { el.selectedIndex = idx; } catch (_) {}
    }
    try { melhor.selected = true; } catch (_) {}

    const proto = window.HTMLSelectElement ? window.HTMLSelectElement.prototype : null;
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, melhor.value);
    } else {
      el.value = melhor.value;
    }

    if (typeof Event === 'function') {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    destacarCampo(el);
  }

  function selecionarOpcaoOutroProfissional(el) {
    if (!el || el.disabled || el.readOnly) return false;
    const todasOpcoes = Array.from(el.options || []);
    const alvo = todasOpcoes.find(opt => {
      if (!opt || opt.disabled) return false;
      const valNorm = normTexto(opt.value);
      const txtNorm = normTexto(opt.textContent || opt.text);
      if (!valNorm && !txtNorm) return false;
      if (!valNorm && (txtNorm.startsWith('selecione') || txtNorm.startsWith('escolha') || txtNorm.includes('---'))) return false;
      return (
        /\boutro\b|\boutra\b|\bnao cadastrado\b|\bnao listado\b|\bexterno\b/.test(txtNorm) ||
        /\boutro\b|\bexterno\b/.test(valNorm)
      );
    });
    if (!alvo) return false;
    aplicarSelecaoSelect(el, todasOpcoes, alvo);
    return true;
  }

  function definirSelectPorTexto(el, desejado, avisos, nomeCampo, modo = 'padrao') {
    if (!el) return false;
    if (el.disabled || el.readOnly) {
      avisos.push(`Campo "${nomeCampo}" está bloqueado/somente leitura.`);
      return false;
    }

    const textoBusca = modo === 'profissional'
      ? (limparNomeProfissional(desejado) || String(desejado || ''))
      : String(desejado || '');
    const alvoNorm = normTexto(textoBusca);
    const alvoDigitos = modo === 'profissional' ? String(desejado || '').replace(/\D/g, '') : '';
    if (!alvoNorm && !alvoDigitos) return false;

    const todasOpcoes = Array.from(el.options || []);
    const candidatos = todasOpcoes.filter(opt => {
      if (!opt || opt.disabled) return false;
      const valNorm = normTexto(opt.value);
      const txtNorm = normTexto(opt.textContent || opt.text);
      if (!valNorm && !txtNorm) return false;
      if (!valNorm && (txtNorm.startsWith('selecione') || txtNorm.startsWith('escolha') || txtNorm.includes('---'))) return false;
      return true;
    });

    // Tier 1 exato na busca original tem prioridade absoluta antes dos sinônimos
    let melhor = candidatos.find(opt => {
      const valNorm = normTexto(opt.value);
      const txtNorm = normTexto(opt.textContent || opt.text);
      if (alvoDigitos && alvoDigitos.length >= 11 && String(opt.value || '').replace(/\D/g, '') === alvoDigitos) {
        return true;
      }
      return Boolean(alvoNorm && (valNorm === alvoNorm || txtNorm === alvoNorm));
    }) || null;

    if (!melhor) {
      melhor = buscarMelhorOpcaoPorFrase(candidatos, alvoNorm, alvoDigitos, modo);
    }
    if (!melhor && alvoDigitos) {
      melhor = buscarMelhorOpcaoPorFrase(candidatos, '', alvoDigitos, modo);
    }

    if (!melhor) {
      avisos.push(`Opção "${desejado}" não encontrada em "${nomeCampo}". Selecione manualmente.`);
      return false;
    }

    aplicarSelecaoSelect(el, todasOpcoes, melhor);
    return true;
  }

  const STOPWORDS_EXAME_SISREG = new Set([
    'de', 'da', 'do', 'dos', 'das', 'em', 'para', 'com', 'por',
    'ao', 'aos', 'na', 'no', 'nas', 'nos', 'p', 'e', 'ou'
  ]);
  const LADOS_DIR_EXAME = new Set(['direito', 'direita', 'mid', 'msd']);
  const LADOS_ESQ_EXAME = new Set(['esquerdo', 'esquerda', 'mie', 'mse']);
  const MODALIDADES_EXAME_GENERICAS = new Set(['ultrassonografia', 'radiografia', 'tomografia', 'ressonancia']);
  const TOKENS_GENERICOS_EXAME = new Set([
    'dosagem', 'pesquisa', 'determinacao', 'quantitativa', 'qualitativa',
    'contagem', 'completo', 'completa', 'exame', 'exames', 'prova', 'teste', 'analise'
  ]);
  const QUALIFICADORES_CRITICOS_EXAME = new Set([
    'doppler', 'parede', 'abdominal', 'abdomen', 'total', 'superior', 'inferior', 'anti',
    'transvaginal', 'transretal', 'obstetrica', 'obstetrico', 'morfologico', 'morfologica',
    'prostata', 'tireoide', 'mamas', 'mama', 'axila', 'cervical', 'inguinal', 'bolsa',
    'escrotal', 'urinario', 'transfontanelar', 'torax', 'ombro', 'joelho',
    'cotovelo', 'punho', 'tornozelo', 'coxo', 'femural', 'venoso', 'arterial', 'carotidas',
    'livre', 'bilateral', 'pediatria'
  ]);

  function dividirItensProcedimentosSolicitados(bruto) {
    const itens = [];
    let atual = '';
    let depth = 0;
    const texto = String(bruto || '');
    for (let i = 0; i < texto.length; i++) {
      const ch = texto[i];
      if (ch === '(') {
        depth++;
        atual += ch;
      } else if (ch === ')') {
        if (depth > 0) depth--;
        atual += ch;
      } else if (ch === '\n' || ch === '\r' || ch === ';' || (ch === ',' && depth === 0)) {
        const limpo = atual.replace(/^\s*(?:[-•*]\s+|\d[.)]\s+(?=[A-Za-zÀ-ÿ]))/, '').trim();
        if (limpo) itens.push(limpo);
        atual = '';
      } else {
        atual += ch;
      }
    }
    const resto = atual.replace(/^\s*(?:[-•*]\s+|\d[.)]\s+(?=[A-Za-zÀ-ÿ]))/, '').trim();
    if (resto) itens.push(resto);
    return itens;
  }

  function normalizarNomeClinicoExame(nomeSemCodigos) {
    let s = normTexto(nomeSemCodigos)
      .replace(/[,()/._-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!s) return '';

    // Substituições anatômicas e siglas IN-PLACE (nunca apagam o restante da frase!)
    s = s
      .replace(/\bultra\s+sonograf(?:ia|ico|ica|icos|icas)?\b/g, 'ultrassonografia')
      .replace(/\bultrassonograf(?:ia|ico|ica|icos|icas)?\b/g, 'ultrassonografia')
      .replace(/\bultrassom\b/g, 'ultrassonografia')
      .replace(/\busg\b/g, 'ultrassonografia')
      .replace(/\becograf(?:ia|ias)?\b/g, 'ultrassonografia')
      .replace(/\bus\b(?=\s+(?:de|da|do|abdom|pelv|obst|transv|mama|tireoid|prost|bolsa|aparelho|rins|artic|ombro|joelho|punho|tornoz|cotov|mao|axil|cervic|inguin|partes|parede|doppler|torax))/g, 'ultrassonografia')
      .replace(/\babdome\b/g, 'abdomen')
      .replace(/\braio\s*x\b|\braiox\b|\brx\b/g, 'radiografia')
      .replace(/\btomografia\s+computadorizada\b|\btc\b/g, 'tomografia')
      .replace(/\bressonancia\s+magnetica\b|\brnm\b|\brm\b/g, 'ressonancia magnetica')
      .replace(/\beda\b/g, 'endoscopia digestiva alta')
      .replace(/\becg\b/g, 'eletrocardiograma')
      .replace(/\beeg\b/g, 'eletroencefalograma')
      .replace(/\bmapa\b/g, 'monitorizacao ambulatorial de pressao arterial')
      .replace(/\bhba1c\b|\bhemoglobina\s+glicada\b|\bhb\s+glicada\b/g, 'hemoglobina glicosilada')
      .replace(/\beas\b|\bsumario\s+de\s+urina\b|\burina\s+tipo\s*(?:1|i)\b/g, 'analise de caracteres fisicos elementos e sedimento da urina')
      .replace(/\btgo\b|\bast\b/g, 'transaminase glutamico oxalacetica')
      .replace(/\btgp\b|\balt\b/g, 'transaminase glutamico piruvica')
      .replace(/\btsh\b/g, 'hormonio tireoestimulante')
      .replace(/\bt4\s+livre\b|\bt4l\b/g, 'tiroxina livre')
      .replace(/\bglicemia\b/g, 'glicose')
      .replace(/\bhemog(?:r(?:ama)?)?\b|\bhmg\b/g, 'hemograma completo')
      .replace(/\bcreat(?:in(?:ina)?)?\b/g, 'creatinina')
      .replace(/\bac\s+urico\b/g, 'acido urico')
      .replace(/\bac\s+fol(?:ico)?\b|\bacido\s+folico\b/g, 'dosagem de folato')
      .replace(/\bbilir\s+t\s*(?:\+)?\s*f\b|\bbilirrubina\s+t\s*(?:\+)?\s*f\b/g, 'bilirrubina total e fracoes')
      .replace(/\bprot\s+t\s*(?:\+)?\s*f\b|\bproteina(?:s)?\s+t\s*(?:\+)?\s*f\b/g, 'proteinas totais e fracoes')
      .replace(/\burocul(?:tura)?\b|\buroc\b|\bcultura\s+de\s+urina\b/g, 'cultura para identificacao de bacterias urina')
      .replace(/\batpo\b|\banti\s+tpo\b/g, 'antiperoxidase anti tpo')
      .replace(/\brubeolag\b|\brubeola\s+g\b|\brubg\b/g, 'rubeola anticorpos igg')
      .replace(/\brubeolam\b|\brubeola\s+m\b|\brubm\b/g, 'rubeola anticorpos igm')
      .replace(/\bpsa\b/g, 'antigeno prostatico especifico')
      .replace(/\bvdrl\b/g, 'teste nao treponemico')
      .replace(/\bbeta\s*hcg\b|\bbhcg\b/g, 'gonadotrofina corionica')
      .replace(/\bm\s+i\s+d\b/g, 'mid')
      .replace(/\bm\s+i\s+e\b/g, 'mie')
      .replace(/\bm\s+s\s+d\b/g, 'msd')
      .replace(/\bm\s+s\s+e\b/g, 'mse')
      .replace(/\bc\b(?=\s+doppler)/g, 'com')
      .replace(/\s+/g, ' ')
      .trim();
    return s;
  }

  const SIGLAS_LAB_CURTAS_IGNORAR_EXCLUIDAS = new Set([
    'doppler', 'direito', 'direita', 'esquerdo', 'esquerda', 'bilateral',
    'parede', 'total', 'superior', 'inferior', 'rins', 'bexiga', 'ldl', 'hdl',
    'vldl', 'livre', 'igg', 'igm', 'ige', 'iga', 'anti', 'com', 'sem', 'pelve',
    'urina', 'boca', 'ferida', 'fezes', 'sangue', 'soro', 'jejum', 'saliva',
    'pele', 'unha', 'liquor'
  ]);

  function temCodigoSisreg10(txt) {
    return /\b0\d{9}\b|\b0\d\.\d{2}\.\d{2}\.\d{3}-\d\b/.test(String(txt || ''));
  }

  function limparSiglasParentesesRedundantes(texto) {
    return String(texto || '').replace(/\(([^()]{1,18})\)/g, (match, inner) => {
      const limpo = String(inner || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
      if (!limpo) return ' ';
      if (limpo.includes(' ') || limpo.includes(',') || SIGLAS_LAB_CURTAS_IGNORAR_EXCLUIDAS.has(limpo)) {
        return match;
      }
      if (/^[a-z0-9]{1,6}$/.test(limpo)) {
        return ' ';
      }
      return match;
    });
  }

  function decomporTextoProcedimentoSisreg(raw, ehRotuloDom = false) {
    let texto = String(raw || '').replace(/\s+/g, ' ').trim();
    let codigoSisreg = null;

    const mFmt = texto.match(/\b(0\d\.\d{2}\.\d{2}\.\d{3}-\d)\b/);
    if (mFmt) {
      codigoSisreg = mFmt[1].replace(/\D/g, '');
      texto = texto.replace(mFmt[0], ' ');
    } else {
      const mPlain = texto.match(/\b(0\d{9})\b/);
      if (mPlain) {
        codigoSisreg = mPlain[1];
        texto = texto.replace(mPlain[0], ' ');
      }
    }

    // Remove código interno SISREG de 6–8 dígitos no final (ignorado propositalmente)
    if (ehRotuloDom || /[A-Za-zÀ-ÿ]/.test(texto) || codigoSisreg) {
      texto = texto.replace(/\s+\d{6,8}\s*$/, ' ');
    }
    const nomeSemCodigos = texto
      .replace(/\(\s*\)/g, ' ')
      .replace(/\s+[-–:]\s*$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    const nomeParaTokens = limparSiglasParentesesRedundantes(nomeSemCodigos);
    const nomeCanonic = normalizarNomeClinicoExame(nomeParaTokens);
    const tokens = nomeCanonic
      ? nomeCanonic.split(' ').filter(t => t.length >= 2 && !STOPWORDS_EXAME_SISREG.has(t))
      : [];

    return {
      bruto: String(raw || '').trim(),
      codigoSisreg,
      nomeSemCodigos: nomeSemCodigos || String(raw || '').trim(),
      nomeCanonic,
      tokens
    };
  }

  function tokenExameCasa(tokQ, tokC) {
    if (!tokQ || !tokC) return false;
    if (tokQ === tokC) return true;
    if (tokQ.length >= 4 && (tokQ + 's' === tokC || tokC + 's' === tokQ)) return true;
    if (
      tokQ.length >= 5 &&
      tokC.length >= 5 &&
      tokQ.length === tokC.length &&
      tokQ.slice(0, -1) === tokC.slice(0, -1) &&
      /[oa]$/.test(tokQ) &&
      /[oa]$/.test(tokC)
    ) {
      return true;
    }
    return false;
  }

  function containerTemUmUnicoCheckbox(el) {
    if (!el) return false;
    if (typeof el.querySelectorAll === 'function') {
      const cbs = el.querySelectorAll('input[type="checkbox"]');
      return Boolean(cbs && cbs.length <= 1);
    }
    return true;
  }

  function elementoTemCheckbox(el) {
    if (!el || (el.nodeType && el.nodeType !== 1)) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT' && String(el.type || '').toLowerCase() === 'checkbox') return true;
    if (typeof el.querySelectorAll === 'function') {
      const cbs = el.querySelectorAll('input[type="checkbox"]');
      return Boolean(cbs && cbs.length > 0);
    }
    return false;
  }

  const TAGS_INLINE_TEXTO_CB = new Set(['SPAN', 'FONT', 'B', 'STRONG', 'I', 'EM', 'SMALL', 'LABEL', 'A', 'U']);
  const TAGS_PARADA_CB = new Set(['BR', 'HR', 'INPUT', 'TR', 'TD', 'TH', 'LI', 'DIV', 'P', 'TABLE']);

  function coletarColunasSeguintesTd(td) {
    const colPartes = [];
    let proxTd = td ? td.nextElementSibling : null;
    let colPassos = 0;
    while (proxTd && colPassos < 8 && !elementoTemCheckbox(proxTd)) {
      colPassos += 1;
      const txtProx = String(proxTd.textContent || '').replace(/\s+/g, ' ').trim();
      if (txtProx) colPartes.push(txtProx);
      proxTd = proxTd.nextElementSibling;
    }
    return colPartes.join(' ').replace(/\s+/g, ' ').trim();
  }

  function anexarCodigoValueSeNecessario(txt, cb) {
    const base = String(txt || '').trim();
    if (temCodigoSisreg10(base)) return base;
    const valStr = String(cb && cb.value !== undefined ? cb.value : '').trim();
    const mCodVal = valStr.match(/\b(0\d{9})\b/);
    if (mCodVal) {
      return base ? `${base} ${mCodVal[1]}` : mCodVal[1];
    }
    return base;
  }

  function obterRotuloCheckboxProcedimento(cb) {
    if (!cb) return '';

    if (typeof cb.closest === 'function') {
      const trUnico = cb.closest('tr');
      if (trUnico && containerTemUmUnicoCheckbox(trUnico)) {
        const txtTr = String(trUnico.textContent || '').replace(/\s+/g, ' ').trim();
        if (txtTr.length >= 3) return anexarCodigoValueSeNecessario(txtTr, cb);
      }
    }

    if (cb.labels && cb.labels[0] && containerTemUmUnicoCheckbox(cb.labels[0])) {
      const lbl = String(cb.labels[0].textContent || cb.labels[0].text || '').replace(/\s+/g, ' ').trim();
      if (lbl) {
        if (!temCodigoSisreg10(lbl) && typeof cb.closest === 'function') {
          const tdLbl = cb.closest('td, th');
          if (tdLbl && containerTemUmUnicoCheckbox(tdLbl)) {
            const extraCols = coletarColunasSeguintesTd(tdLbl);
            if (extraCols) return anexarCodigoValueSeNecessario(`${lbl} ${extraCols}`, cb);
          }
        }
        return anexarCodigoValueSeNecessario(lbl, cb);
      }
    }
    if (typeof cb.closest === 'function') {
      const lblClosest = cb.closest('label');
      if (lblClosest && containerTemUmicoCheckboxSafe(lblClosest)) {
        const txtLbl = String(lblClosest.textContent || '').replace(/\s+/g, ' ').trim();
        if (txtLbl) return anexarCodigoValueSeNecessario(txtLbl, cb);
      }
    }

    // Layout SISREG comum: varios checkboxes na mesma celula/linha separados por <br>
    const partes = [];
    let irmao = cb.nextSibling;
    let passos = 0;
    while (irmao && passos < 20) {
      passos += 1;
      if (irmao.nodeType === 3) {
        const t = String(irmao.textContent || '').replace(/\s+/g, ' ').trim();
        if (t) partes.push(t);
      } else if (irmao.nodeType === 1 || irmao.tagName) {
        const tag = String(irmao.tagName || '').toUpperCase();
        if (TAGS_PARADA_CB.has(tag) || elementoTemCheckbox(irmao)) {
          break;
        }
        if (TAGS_INLINE_TEXTO_CB.has(tag)) {
          const t = String(irmao.textContent || '').replace(/\s+/g, ' ').trim();
          if (t) partes.push(t);
        } else {
          break;
        }
      } else if (irmao.textContent) {
        const t = String(irmao.textContent || '').replace(/\s+/g, ' ').trim();
        if (t) partes.push(t);
      } else {
        break;
      }
      irmao = irmao.nextSibling;
    }
    const txtIrmaos = partes.join(' ').replace(/\s+/g, ' ').trim();
    if (txtIrmaos.length >= 3) {
      if (!temCodigoSisreg10(txtIrmaos) && typeof cb.closest === 'function') {
        const tdIrm = cb.closest('td, th');
        if (tdIrm && containerTemUmUnicoCheckbox(tdIrm)) {
          const extraCols = coletarColunasSeguintesTd(tdIrm);
          if (extraCols) return anexarCodigoValueSeNecessario(`${txtIrmaos} ${extraCols}`, cb);
        }
      }
      return anexarCodigoValueSeNecessario(txtIrmaos, cb);
    }

    // Layout tabular multi-coluna: <td>[cb]</td><td>NOME</td><td>0205020046</td><td>1401998</td>
    // Concatena colunas seguintes até encontrar outro checkbox na mesma linha.
    if (typeof cb.closest === 'function') {
      const td = cb.closest('td, th');
      if (td && containerTemUmUnicoCheckbox(td)) {
        const txtTd = String(td.textContent || '').replace(/\s+/g, ' ').trim();
        const extraCols = coletarColunasSeguintesTd(td);
        const combinado = [txtTd, extraCols].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        if (combinado.length >= 3) return anexarCodigoValueSeNecessario(combinado, cb);
      }
      const li = cb.closest('li');
      if (li && containerTemUmUnicoCheckbox(li)) {
        const txtLi = String(li.textContent || '').replace(/\s+/g, ' ').trim();
        if (txtLi.length >= 3) return anexarCodigoValueSeNecessario(txtLi, cb);
      }
    }

    if (cb.parentElement && containerTemUmUnicoCheckbox(cb.parentElement)) {
      const txtPai = String(cb.parentElement.textContent || '').replace(/\s+/g, ' ').trim();
      if (txtPai.length >= 3) return anexarCodigoValueSeNecessario(txtPai, cb);
    }

    return anexarCodigoValueSeNecessario(
      String(cb.getAttribute?.('aria-label') || cb.getAttribute?.('title') || '').trim(),
      cb
    );
  }

  function containerTemUmicoCheckboxSafe(el) {
    return containerTemUmUnicoCheckbox(el);
  }

  function pontuarCandidatoExameSisreg(q, c) {
    // Bloqueio estrito de lateralidade conflitante (Direito vs Esquerdo)
    const qTemDir = q.tokens.some(t => LADOS_DIR_EXAME.has(t));
    const qTemEsq = q.tokens.some(t => LADOS_ESQ_EXAME.has(t));
    const cTemDir = c.tokens.some(t => LADOS_DIR_EXAME.has(t));
    const cTemEsq = c.tokens.some(t => LADOS_ESQ_EXAME.has(t));
    if (qTemDir && !qTemEsq && cTemEsq && !cTemDir) return null;
    if (qTemEsq && !qTemDir && cTemDir && !cTemEsq) return null;

    const codigoBate = Boolean(q.codigoSisreg && c.codigoSisreg && q.codigoSisreg === c.codigoSisreg);
    if (q.nomeCanonic && q.nomeCanonic === c.nomeCanonic) {
      return 1000 + (codigoBate ? 100 : 0);
    }

    const qMatched = [];
    const cMatchedIdx = new Set();
    let hits = 0;
    for (let i = 0; i < q.tokens.length; i++) {
      const tokQ = q.tokens[i];
      let achou = false;
      for (let j = 0; j < c.tokens.length; j++) {
        if (tokenExameCasa(tokQ, c.tokens[j])) {
          achou = true;
          cMatchedIdx.add(j);
        }
      }
      if (achou) {
        hits++;
        qMatched.push(tokQ);
      }
    }

    if (q.tokens.length === 1) {
      if (hits !== 1) return null;
      if (MODALIDADES_EXAME_GENERICAS.has(q.tokens[0]) && c.tokens.length >= 2) return null;
    } else if (q.tokens.length === 2) {
      if (hits < 2) return null;
    } else {
      const minHits = q.tokens.length >= 5 ? q.tokens.length - 1 : q.tokens.length;
      if (hits < minHits) return null;
    }

    let penalidade = 0;
    for (let j = 0; j < c.tokens.length; j++) {
      if (cMatchedIdx.has(j)) continue;
      const tokExtra = c.tokens[j];
      if (QUALIFICADORES_CRITICOS_EXAME.has(tokExtra)) {
        penalidade += 45;
      } else if (LADOS_DIR_EXAME.has(tokExtra) || LADOS_ESQ_EXAME.has(tokExtra)) {
        penalidade += 15;
      } else if (TOKENS_GENERICOS_EXAME.has(tokExtra)) {
        penalidade += 2;
      } else {
        penalidade += 8;
      }
    }

    const score = hits * 40 + (codigoBate ? 80 : 0) - penalidade;
    return score >= 25 ? score : null;
  }

  function temConflitoClinicoDireto(q, c) {
    if (!q || !c || !q.tokens || !c.tokens) return false;
    const qTemDir = q.tokens.some(t => LADOS_DIR_EXAME.has(t));
    const qTemEsq = q.tokens.some(t => LADOS_ESQ_EXAME.has(t));
    const cTemDir = c.tokens.some(t => LADOS_DIR_EXAME.has(t));
    const cTemEsq = c.tokens.some(t => LADOS_ESQ_EXAME.has(t));
    if (qTemDir && !qTemEsq && cTemEsq && !cTemDir) return true;
    if (qTemEsq && !qTemDir && cTemDir && !cTemEsq) return true;

    if (q.tokens.length > 0) {
      if (q.tokens.includes('doppler') !== c.tokens.includes('doppler')) return true;
      if (q.tokens.includes('parede') !== c.tokens.includes('parede')) return true;
      if (q.tokens.includes('anti') !== c.tokens.includes('anti')) return true;
      const qSup = q.tokens.includes('superior');
      const qTot = q.tokens.includes('total');
      const cSup = c.tokens.includes('superior');
      const cTot = c.tokens.includes('total');
      if (qSup && !qTot && cTot && !cSup) return true;
      if (qTot && !qSup && cSup && !cTot) return true;
    }
    return false;
  }

  function pontuarSobreposicaoDentroCodigo(q, c) {
    if (temConflitoClinicoDireto(q, c)) return null;
    if (q.nomeCanonic && q.nomeCanonic === c.nomeCanonic) return 1000;
    let hits = 0;
    const cMatched = new Set();
    for (let i = 0; i < q.tokens.length; i++) {
      for (let j = 0; j < c.tokens.length; j++) {
        if (tokenExameCasa(q.tokens[i], c.tokens[j])) {
          hits++;
          cMatched.add(j);
          break;
        }
      }
    }
    if (hits === 0) return null;
    let pen = 0;
    for (let j = 0; j < c.tokens.length; j++) {
      if (cMatched.has(j)) continue;
      if (QUALIFICADORES_CRITICOS_EXAME.has(c.tokens[j])) pen += 30;
      else if (LADOS_DIR_EXAME.has(c.tokens[j]) || LADOS_ESQ_EXAME.has(c.tokens[j])) pen += 15;
      else pen += 5;
    }
    return hits * 40 - pen;
  }

  function selecionarCheckboxProcedimentoSeguro(itensCb, itemDesejado) {
    const q = decomporTextoProcedimentoSisreg(itemDesejado, false);
    if (!q.codigoSisreg && q.tokens.length === 0) {
      return { entry: null, motivoAmbiguidade: null };
    }

    const telaTemCodigos = itensCb.some(e => Boolean(e.parsed && e.parsed.codigoSisreg));
    let pool = itensCb;
    if (q.codigoSisreg) {
      const poolCodigo = itensCb.filter(e => e.parsed && e.parsed.codigoSisreg === q.codigoSisreg);
      if (poolCodigo.length === 1) {
        if (q.tokens.length === 0 || !temConflitoClinicoDireto(q, poolCodigo[0].parsed)) {
          return { entry: poolCodigo[0], motivoAmbiguidade: null };
        }
        return { entry: null, motivoAmbiguidade: null };
      }
      if (poolCodigo.length > 1) {
        if (q.tokens.length === 0) {
          const exemplos = poolCodigo.slice(0, 3).map(e => e.parsed.nomeSemCodigos).join(' / ');
          return {
            entry: null,
            motivoAmbiguidade: `Código SISREG ${q.codigoSisreg} vale para ${poolCodigo.length} exames nesta tela (${exemplos}). Informe também o nome completo.`
          };
        }
        pool = poolCodigo;
      } else if (telaTemCodigos) {
        const exatoMesmoNome = itensCb.find(
          e => e.parsed && !e.parsed.codigoSisreg && q.nomeCanonic && e.parsed.nomeCanonic === q.nomeCanonic
        );
        return { entry: exatoMesmoNome || null, motivoAmbiguidade: null };
      }
    }

    const ranqueados = [];
    for (let i = 0; i < pool.length; i++) {
      const entry = pool[i];
      const sc = pontuarCandidatoExameSisreg(q, entry.parsed);
      if (sc !== null) {
        ranqueados.push({ entry, score: sc });
      }
    }

    if (ranqueados.length === 0 && q.codigoSisreg && pool.length > 1 && pool !== itensCb) {
      for (let i = 0; i < pool.length; i++) {
        const entry = pool[i];
        const sc = pontuarSobreposicaoDentroCodigo(q, entry.parsed);
        if (sc !== null) {
          ranqueados.push({ entry, score: sc });
        }
      }
    }

    if (ranqueados.length === 0) {
      return { entry: null, motivoAmbiguidade: null };
    }

    ranqueados.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.entry.parsed.nomeSemCodigos.length - b.entry.parsed.nomeSemCodigos.length;
    });

    if (ranqueados.length >= 2 && (ranqueados[0].score - ranqueados[1].score) < 12) {
      const n1 = ranqueados[0].entry.parsed.nomeSemCodigos;
      const n2 = ranqueados[1].entry.parsed.nomeSemCodigos;
      return {
        entry: null,
        motivoAmbiguidade: `Pedido ambíguo para "${itemDesejado}" — empatou entre: ${n1} e ${n2}. Especifique o nome completo/lado ou marque manualmente.`
      };
    }

    return { entry: ranqueados[0].entry, motivoAmbiguidade: null };
  }

  function destacarLinhaOuCheckbox(cb) {
    const tr = typeof cb.closest === 'function' ? cb.closest('tr') : null;
    const td = typeof cb.closest === 'function' ? cb.closest('td, th') : null;
    const alvoVisual = (tr && containerTemUmUnicoCheckbox(tr))
      ? tr
      : ((td && containerTemUmUnicoCheckbox(td)) ? td : cb);
    destacarCampo(alvoVisual);
    if (alvoVisual !== cb && cb.style) {
      cb.style.outline = '2px solid #16a34a';
    }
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
    let paSelecionado = null;

    if (tela === 'consulta_amb') {
      const cns15 = extrairCnsConsultaAmb(payload);
      if (!cns15) {
        return {
          ok: false,
          tela,
          preenchidos: [],
          avisos: ['A consulta AMB aceita somente CNS (15 dígitos). CPF não é aceito nesta tela.'],
          pathname,
          frameName
        };
      }
      const elCnsAmb = document.querySelector('input[name="cns_paciente"]');
      if (definirValorTexto(elCnsAmb, cns15, avisos, 'cns_paciente')) {
        preenchidos.push('cns_paciente');
      }
      return {
        ok: preenchidos.length > 0,
        tela,
        preenchidos,
        documentoTipo: 'CNS',
        avisos,
        pathname,
        frameName
      };
    }

    if (tela === 'cadweb_busca') {
      const docs = extrairDocumentosPacientePayload(payload);
      const forcadoDig = String(payload.doc_cadweb_forcado || '').replace(/\D/g, '');
      const docFinalCadweb = forcadoDig || docs.docBuscaCadweb;
      const documentoTipo = docFinalCadweb.length === 11
        ? 'CPF'
        : (docFinalCadweb.length === 15 ? 'CNS' : (docFinalCadweb ? 'DOC' : null));
      const elCpfSeparado = document.querySelector('input[name="nu_cpf"], input[name="cpf"]');
      if (elCpfSeparado) {
        if (forcadoDig && forcadoDig.length === 11) {
          if (definirValorTexto(elCpfSeparado, forcadoDig, avisos, 'cpf')) {
            preenchidos.push('cpf');
          }
        } else if (forcadoDig && forcadoDig.length === 15) {
          const elCns = document.querySelector('input[name="nu_cns"]');
          if (definirValorTexto(elCns, forcadoDig, avisos, 'nu_cns')) {
            preenchidos.push('nu_cns');
          }
        } else {
          if (docs.cns15) {
            const elCns = document.querySelector('input[name="nu_cns"]');
            if (definirValorTexto(elCns, docs.cns15, avisos, 'nu_cns')) {
              preenchidos.push('nu_cns');
            }
          }
          if (docs.cpf11 && definirValorTexto(elCpfSeparado, docs.cpf11, avisos, 'cpf')) {
            preenchidos.push('cpf');
          }
        }
      } else if (docFinalCadweb) {
        const elCns = document.querySelector('input[name="nu_cns"]');
        if (definirValorTexto(elCns, docFinalCadweb, avisos, 'nu_cns')) {
          preenchidos.push('nu_cns');
          limparValorTextoSilencioso(document.querySelector('input[name="nome_paciente"]'));
          limparValorTextoSilencioso(document.querySelector('input[name="nome_mae"]'));
          limparValorTextoSilencioso(document.querySelector('input[name="dt_nascimento"]'));
        }
      }

      if (preenchidos.length === 0) {
        if (payload.nome_paciente && definirValorTexto(document.querySelector('input[name="nome_paciente"]'), payload.nome_paciente, avisos, 'nome_paciente')) {
          preenchidos.push('nome_paciente');
        }
        if (payload.nome_mae && definirValorTexto(document.querySelector('input[name="nome_mae"]'), payload.nome_mae, avisos, 'nome_mae')) {
          preenchidos.push('nome_mae');
        }
        if (payload.dt_nascimento && definirValorTexto(document.querySelector('input[name="dt_nascimento"]'), payload.dt_nascimento, avisos, 'dt_nascimento')) {
          preenchidos.push('dt_nascimento');
        }
        if (preenchidos.length > 0) {
          avisos.push('Sem CPF/CNS carregados (preenchido por nome) — digite o CPF (11) ou CNS (15) no painel para pesquisar por documento.');
        }
      }

      return {
        ok: preenchidos.length > 0,
        tela,
        preenchidos,
        documentoTipo,
        avisos,
        pathname,
        frameName
      };
    }

    if (tela === 'marcar_passo1') {
      if (payload.pa || payload.procedimento_nome) {
        const resPa = selecionarOpcaoPaInteligente(document.querySelector('select[name="pa"]'), payload, avisos);
        if (resPa && resPa.ok) {
          preenchidos.push('pa');
          paSelecionado = resPa.textoSelecionado || null;
        }
      }
      if (payload.ret) {
        if (definirCheckbox(document.querySelector('input[name="ret"]'), true, avisos, 'ret')) {
          preenchidos.push('ret');
        }
      }
      if (payload.cid10 && definirValorTexto(document.querySelector('input[name="cid10"]'), payload.cid10, avisos, 'cid10')) {
        preenchidos.push('cid10');
      }
      let profSelectOk = false;
      let outroProfOk = false;
      let nomeProfOk = false;
      const avisosProf = [];
      const buscaProf = payload.cpfprofsol || payload.nomeprofsol;
      const elCpfProf = document.querySelector('select[name="cpfprofsol"]');
      if (buscaProf && elCpfProf) {
        if (definirSelectPorTexto(elCpfProf, buscaProf, avisosProf, 'Profissional Solicitante (cpfprofsol)', 'profissional')) {
          preenchidos.push('cpfprofsol');
          profSelectOk = true;
        } else if (payload.nomeprofsol && selecionarOpcaoOutroProfissional(elCpfProf)) {
          outroProfOk = true;
        }
      }
      if (payload.nomeprofsol) {
        const elNomeProf = document.querySelector('input[name="nomeprofsol"]');
        const oculto = Boolean(elNomeProf && elNomeProf.style && elNomeProf.style.display === 'none');
        if (elNomeProf && !elNomeProf.disabled && !elNomeProf.readOnly && !oculto) {
          const nomeLimpo = limparNomeProfissional(payload.nomeprofsol) || payload.nomeprofsol;
          if (definirValorTexto(elNomeProf, nomeLimpo, avisosProf, 'nomeprofsol')) {
            if (typeof Event === 'function') {
              elNomeProf.dispatchEvent(new Event('keyup', { bubbles: true }));
            }
            preenchidos.push('nomeprofsol');
            nomeProfOk = true;
          }
        } else if (elNomeProf && oculto && !profSelectOk) {
          avisosProf.push(
            outroProfOk
              ? 'Opção "OUTRO" selecionada, mas campo nomeprofsol continuou oculto.'
              : 'Selecione o médico em "cpfprofsol" (ou escolha OUTRO para liberar o campo de texto).'
          );
        } else if (elNomeProf && (elNomeProf.disabled || elNomeProf.readOnly) && !profSelectOk) {
          avisosProf.push('Campo "nomeprofsol" está bloqueado/somente leitura.');
        }
      }
      if (!profSelectOk && !nomeProfOk && avisosProf.length > 0) {
        avisos.push(...avisosProf);
      }

      return {
        ok: preenchidos.length > 0 || avisos.length > 0,
        tela,
        preenchidos,
        paSelecionado,
        avisos,
        pathname,
        frameName
      };
    }

    if (tela === 'marcar_procedimentos') {
      const bruto = String(payload.procedimento_nome || '').trim();
      if (!bruto) {
        return {
          ok: false,
          tela,
          preenchidos,
          avisos: ['Preencha "Exame(s) / Procedimento(s) Solicitado(s)" no /admin/mano e envie novamente para marcar as caixinhas.'],
          pathname,
          frameName
        };
      }

      const solicitadosRaw = dividirItensProcedimentosSolicitados(bruto);
      const ehCabecalhoGenerico = txt => {
        const n = normTexto(txt).replace(/[.,;:!?()[\]]+/g, ' ').replace(/\s+/g, ' ').trim();
        return !n || /^exames?\s+laboratoriais?(?:\s+diversos|\s+de\s+rotina|\s+gerais)?$/.test(n) ||
          n === 'exames de laboratorio' || n === 'exames de sangue' || n === 'solicitacao de exames' ||
          n === 'pedido de exames' || n === 'exame' || n === 'exames' || n === 'patologia clinica';
      };
      const temEspecificosSol = solicitadosRaw.some(s => !ehCabecalhoGenerico(s));
      const solicitados = [];
      const itensVistos = [];
      for (const sRaw of solicitadosRaw) {
        if (temEspecificosSol && ehCabecalhoGenerico(sRaw)) continue;
        const chaveS = normTexto(sRaw).replace(/\s+/g, ' ').trim();
        if (!chaveS || itensVistos.indexOf(chaveS) !== -1) continue;
        itensVistos.push(chaveS);
        solicitados.push(sRaw);
      }

      const todosCb = Array.from(document.querySelectorAll('input[type="checkbox"][name^="pa"]'));
      const itensCb = todosCb
        .filter(cb => cb && !cb.disabled && !cb.readOnly)
        .map(cb => {
          const rotulo = obterRotuloCheckboxProcedimento(cb);
          return {
            cb,
            name: String(cb.getAttribute?.('name') || ''),
            rotulo,
            parsed: decomporTextoProcedimentoSisreg(rotulo, true)
          };
        })
        .filter(entry => entry.rotulo.length > 0);

      const elMax = document.querySelector('input[name="max_count"]');
      const maxCountRaw = elMax ? parseInt(String(elMax.value || '').trim(), 10) : NaN;
      const maxCount = Number.isFinite(maxCountRaw) && maxCountRaw > 0 ? maxCountRaw : null;
      let totalMarcados = todosCb.filter(cb => Boolean(cb && cb.checked)).length;
      let primeiroMarcado = null;
      const cbProcessados = [];

      for (const item of solicitados) {
        const { entry: match, motivoAmbiguidade } = selecionarCheckboxProcedimentoSeguro(itensCb, item);
        if (motivoAmbiguidade) {
          avisos.push(motivoAmbiguidade);
          continue;
        }
        if (!match) {
          avisos.push(`Não encontrado na lista: "${item}"`);
          continue;
        }
        const cb = match.cb;
        if (cbProcessados.indexOf(cb) !== -1) {
          continue;
        }
        cbProcessados.push(cb);
        if (!cb.checked) {
          if (maxCount !== null && totalMarcados >= maxCount) {
            avisos.push(`Limite máximo (${maxCount}) do SISREG atingido; não foi possível marcar "${item}".`);
            continue;
          }
          cb.checked = true;
          if (typeof Event === 'function') {
            cb.dispatchEvent(new Event('input', { bubbles: true }));
            cb.dispatchEvent(new Event('change', { bubbles: true }));
          }
          totalMarcados++;
        }
        destacarLinhaOuCheckbox(cb);
        if (!primeiroMarcado) primeiroMarcado = cb;
        const nomeExibir = match.parsed?.nomeSemCodigos || match.rotulo;
        const rotCurto = nomeExibir.length > 50 ? `${nomeExibir.slice(0, 50)}...` : nomeExibir;
        preenchidos.push(rotCurto || match.name || item);
      }

      const elCount = document.querySelector('input[name="count"]');
      if (elCount) {
        const countAtual = parseInt(String(elCount.value || '').trim(), 10);
        if (!Number.isFinite(countAtual) || countAtual !== totalMarcados) {
          const protoIn = window.HTMLInputElement ? window.HTMLInputElement.prototype : null;
          const descIn = protoIn ? Object.getOwnPropertyDescriptor(protoIn, 'value') : null;
          if (descIn && typeof descIn.set === 'function') {
            descIn.set.call(elCount, String(totalMarcados));
          } else {
            elCount.value = String(totalMarcados);
          }
          if (typeof Event === 'function') {
            elCount.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
      }

      if (primeiroMarcado && typeof primeiroMarcado.scrollIntoView === 'function') {
        primeiroMarcado.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }

      return {
        ok: preenchidos.length > 0 || avisos.length > 0,
        tela,
        preenchidos,
        paSelecionado,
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
        paSelecionado,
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

  const TELAS_PAINEL_FLUTUANTE = new Set([
    'cadweb_busca',
    'cadweb_confirmacao',
    'marcar_passo1',
    'marcar_procedimentos',
    'marcar_final',
    'consulta_amb'
  ]);

  const TELAS_AVANCO_PERMITIDO = new Set([
    'cadweb_busca',
    'cadweb_confirmacao',
    'marcar_passo1',
    'marcar_procedimentos',
    'consulta_amb'
  ]);

  const TELAS_VOLTAR_PERMITIDO = new Set([
    'cadweb_confirmacao',
    'marcar_passo1',
    'marcar_procedimentos',
    'marcar_final',
    'marcar_resumo'
  ]);

  const REGEX_BOTAO_PROIBIDO_SEM_VOLTAR = /\b(enviar|solicitar|finalizar|gravar|salvar|concluir|excluir|apagar|cancelar|limpar|editar|sair|fechar|imprimir)\b/i;
  const REGEX_BOTAO_PROIBIDO_AVANCO = /\b(enviar|solicitar|finalizar|gravar|salvar|concluir|excluir|apagar|cancelar|voltar|limpar|editar|sair|fechar|imprimir)\b/i;
  const REGEX_BOTAO_AVANCO_PRIORITARIO = /\b(continuar|prosseguir|avancar|proximo|proxima|ok|confirmar)\b/i;
  const REGEX_BOTAO_AVANCO_POSITIVO = /\b(continuar|prosseguir|avancar|proximo|proxima|pesquisar|procurar|confirmar|ok|selecionar|incluir|seguir|agendar)\b/i;
  const REGEX_BOTAO_VOLTAR_POSITIVO = /\b(voltar|anterior|retornar)\b/i;

  function obterDescricaoBotao(el) {
    if (!el) return '';
    return normTexto([
      el.id || '',
      el.getAttribute?.('name') || '',
      el.getAttribute?.('value') || '',
      el.value || '',
      el.title || '',
      el.textContent || ''
    ].join(' '));
  }

  function botaoEstaOcultoOuDesabilitado(el) {
    if (!el || el.disabled || ehElementoDoMano(el)) return true;
    const tipo = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
    if (tipo === 'hidden') return true;
    if (el.style && el.style.display === 'none') return true;
    return false;
  }

  function botaoEhProibidoParaAvanco(el) {
    if (botaoEstaOcultoOuDesabilitado(el)) return true;
    return REGEX_BOTAO_PROIBIDO_AVANCO.test(obterDescricaoBotao(el));
  }

  function botaoEhProibidoParaVoltar(el) {
    if (botaoEstaOcultoOuDesabilitado(el)) return true;
    return REGEX_BOTAO_PROIBIDO_SEM_VOLTAR.test(obterDescricaoBotao(el));
  }

  function localizarBotaoAvancoIntermediario(telaAtual) {
    if (!TELAS_AVANCO_PERMITIDO.has(telaAtual)) return null;
    if (
      document.querySelector('textarea[name="observacao"]') ||
      document.querySelector('input[name="dt_desejada"]') ||
      document.querySelector('input#btnSolicitar, input[name="btnSolicitar"]')
    ) {
      return null;
    }

    if (telaAtual === 'consulta_amb') {
      const btnPesqAmb = document.querySelector('input[name="pesquisar"]');
      return (btnPesqAmb && !botaoEhProibidoParaAvanco(btnPesqAmb)) ? btnPesqAmb : null;
    }

    if (telaAtual === 'cadweb_busca') {
      const btnPesq = document.querySelector('input[name="btn_pesquisar"]');
      if (btnPesq && !botaoEhProibidoParaAvanco(btnPesq)) return btnPesq;
      const candsBusca = Array.from(document.querySelectorAll('input[type="button"], button, input[type="submit"]') || [])
        .filter(el => !botaoEhProibidoParaAvanco(el));
      return candsBusca.find(el => /\b(pesquisar|procurar)\b/i.test(obterDescricaoBotao(el))) || null;
    }
    if (telaAtual === 'cadweb_confirmacao') {
      const btnCont = document.querySelector('input[name="btn_continuar"]');
      return (btnCont && !botaoEhProibidoParaAvanco(btnCont)) ? btnCont : null;
    }

    const candidatos = Array.from(document.querySelectorAll('input[type="button"], button, input[type="submit"]') || [])
      .filter(el => !botaoEhProibidoParaAvanco(el));
    if (candidatos.length === 0) return null;

    const matchPrioritario = candidatos.find(el => REGEX_BOTAO_AVANCO_PRIORITARIO.test(obterDescricaoBotao(el)));
    if (matchPrioritario) return matchPrioritario;

    const matchPositivo = candidatos.find(el => REGEX_BOTAO_AVANCO_POSITIVO.test(obterDescricaoBotao(el)));
    if (matchPositivo) return matchPositivo;

    if ((telaAtual === 'marcar_passo1' || telaAtual === 'marcar_procedimentos') && candidatos.length === 1) {
      return candidatos[0];
    }
    return null;
  }

  function localizarBotaoVoltarSisreg() {
    const diretos = Array.from(
      document.querySelectorAll('input[name="btn_voltar"], input[name="btnVoltar"], input#btn_voltar, input#btnVoltar, button[name="btn_voltar"], button[name="btnVoltar"]') || []
    );
    for (const direto of diretos) {
      if (!botaoEhProibidoParaVoltar(direto)) return direto;
    }
    const candidatos = Array.from(document.querySelectorAll('input[type="button"], button, input[type="submit"]') || [])
      .filter(el => !botaoEhProibidoParaVoltar(el));
    return candidatos.find(el => REGEX_BOTAO_VOLTAR_POSITIVO.test(obterDescricaoBotao(el))) || null;
  }

  function acionarElementoIntermediarioSeguro(btn) {
    if (!btn) return;
    if (typeof btn.click === 'function') {
      btn.click();
    } else if (typeof Event === 'function' && typeof btn.dispatchEvent === 'function') {
      btn.dispatchEvent(new Event('click', { bubbles: true }));
    }
  }

  function avancarFaseIntermediariaSisreg() {
    const telaAtual = detectarTelaSisreg();
    if (
      !TELAS_AVANCO_PERMITIDO.has(telaAtual) ||
      document.querySelector('textarea[name="observacao"]') ||
      document.querySelector('input[name="dt_desejada"]')
    ) {
      return {
        ok: false,
        bloqueado: true,
        tela: telaAtual,
        motivo: 'Última fase bloqueada: o envio final deve ser feito manualmente pelo operador no SISREG.'
      };
    }

    if (telaAtual === 'cadweb_confirmacao') {
      const vb = aplicarSinalizacaoBairroCadweb();
      if (vb && (vb.status === 'fora_area' || vb.status === 'vazio')) {
        return {
          ok: false,
          bloqueado: true,
          tela: telaAtual,
          motivo: 'Bairro fora da área permitida (Areias, Estância e Caçote). Confira ou clique em Editar.'
        };
      }
    }

    const btn = localizarBotaoAvancoIntermediario(telaAtual);
    if (!btn || botaoEhProibidoParaAvanco(btn)) {
      return {
        ok: false,
        bloqueado: false,
        tela: telaAtual,
        motivo: 'Botão de avançar não encontrado nesta tela.'
      };
    }

    acionarElementoIntermediarioSeguro(btn);

    return {
      ok: true,
      tela: telaAtual,
      acao: String(btn.value || btn.getAttribute?.('value') || btn.textContent || btn.getAttribute?.('name') || 'Avançar').trim()
    };
  }

  function voltarFaseSisreg() {
    const telaAtual = detectarTelaSisreg();
    if (!TELAS_VOLTAR_PERMITIDO.has(telaAtual)) {
      return {
        ok: false,
        bloqueado: true,
        tela: telaAtual,
        motivo: 'Voltar etapa não disponível nesta tela.'
      };
    }

    const btnVoltar = localizarBotaoVoltarSisreg();
    if (btnVoltar && !botaoEhProibidoParaVoltar(btnVoltar)) {
      acionarElementoIntermediarioSeguro(btnVoltar);
      return {
        ok: true,
        tela: telaAtual,
        acao: String(btnVoltar.value || btnVoltar.getAttribute?.('value') || btnVoltar.textContent || 'Voltar').trim()
      };
    }

    if (typeof window !== 'undefined' && window.history && typeof window.history.back === 'function') {
      window.history.back();
      return {
        ok: true,
        tela: telaAtual,
        acao: 'Voltar (histórico)'
      };
    }

    return {
      ok: false,
      bloqueado: false,
      tela: telaAtual,
      motivo: 'Botão Voltar não encontrado nesta tela.'
    };
  }

  function lerPayloadRamSisreg() {
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'MANO_BG_GET_PAYLOAD' }, resp => {
            if (!chrome.runtime.lastError && resp && resp.ok) {
              resolve(resp.payload || null);
              return;
            }
            lerPayloadSessionDireto().then(resolve);
          });
          return;
        }
      } catch (_) {}
      lerPayloadSessionDireto().then(resolve);
    });
  }

  function lerPayloadSessionDireto() {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.get !== 'function') return Promise.resolve(null);
      return Promise.resolve(store.get('mano_payload_ativo')).then(res => {
        const atual = res ? res.mano_payload_ativo : null;
        if (!atual) return null;
        if (atual.expira_em && Date.now() > Number(atual.expira_em)) return null;
        return atual;
      }).catch(() => null);
    } catch (_) {
      return Promise.resolve(null);
    }
  }

  function limparPayloadRamSisreg() {
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'MANO_BG_CLEAR_PAYLOAD' }, () => {
            if (!chrome.runtime.lastError) {
              resolve(true);
              return;
            }
            limparPayloadSessionDireto().then(resolve);
          });
          return;
        }
      } catch (_) {}
      limparPayloadSessionDireto().then(resolve);
    });
  }

  function limparPayloadSessionDireto() {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.remove !== 'function') return Promise.resolve(false);
      return Promise.resolve(store.remove('mano_payload_ativo')).then(() => true).catch(() => false);
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  function lerConsultaAmbRamSisreg() {
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'REGULAAI_BG_GET_AMB_CNS' }, resp => {
            if (!chrome.runtime.lastError && resp && resp.ok) {
              resolve(resp.amb || null);
              return;
            }
            lerConsultaAmbSessionDireto().then(resolve);
          });
          return;
        }
      } catch (_) {}
      lerConsultaAmbSessionDireto().then(resolve);
    });
  }

  function lerConsultaAmbSessionDireto() {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.get !== 'function') return Promise.resolve(null);
      return Promise.resolve(store.get('regulaai_amb_cns_ativo')).then(res => {
        const atual = res ? res.regulaai_amb_cns_ativo : null;
        if (!atual) return null;
        if (atual.expira_em && Date.now() > Number(atual.expira_em)) return null;
        return atual;
      }).catch(() => null);
    } catch (_) {
      return Promise.resolve(null);
    }
  }

  function limparConsultaAmbRamSisreg() {
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'REGULAAI_BG_CLEAR_AMB_CNS' }, () => {
            if (!chrome.runtime.lastError) {
              resolve(true);
              return;
            }
            limparConsultaAmbSessionDireto().then(resolve);
          });
          return;
        }
      } catch (_) {}
      limparConsultaAmbSessionDireto().then(resolve);
    });
  }

  function limparConsultaAmbSessionDireto() {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.remove !== 'function') return Promise.resolve(false);
      return Promise.resolve(store.remove('regulaai_amb_cns_ativo')).then(() => true).catch(() => false);
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  function consumirAutoPesquisaAmbSessionDireto(token) {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
        return Promise.resolve(false);
      }
      return Promise.resolve(store.get('regulaai_amb_cns_ativo')).then(res => {
        const atual = res ? res.regulaai_amb_cns_ativo : null;
        if (!atual) return false;
        if (!token || String(atual.auto_pesquisar_token || '') === String(token)) {
          return Promise.resolve(store.set({
            regulaai_amb_cns_ativo: { ...atual, auto_pesquisar_pendente: false }
          })).then(() => true).catch(() => false);
        }
        return false;
      }).catch(() => false);
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  function consumirAutoPesquisaAmbRamSisreg(token) {
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'REGULAAI_BG_CONSUMIR_AUTO_PESQUISA_AMB', token }, () => {
            if (!chrome.runtime.lastError) {
              resolve(true);
              return;
            }
            consumirAutoPesquisaAmbSessionDireto(token).then(resolve);
          });
          return;
        }
      } catch (_) {}
      consumirAutoPesquisaAmbSessionDireto(token).then(resolve);
    });
  }

  function lerTurboSessionDireto() {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.get !== 'function') return Promise.resolve(null);
      return Promise.resolve(store.get('regulaai_turbo_ativo')).then(res => {
        const atual = res ? res.regulaai_turbo_ativo : null;
        if (!atual || !atual.ativo) return null;
        if (atual.expira_em && Date.now() > Number(atual.expira_em)) return null;
        return atual;
      }).catch(() => null);
    } catch (_) {
      return Promise.resolve(null);
    }
  }

  function lerTurboRamSisreg() {
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'REGULAAI_BG_TURBO_GET' }, resp => {
            if (!chrome.runtime.lastError && resp && resp.ok) {
              resolve(resp.turbo || null);
              return;
            }
            lerTurboSessionDireto().then(resolve);
          });
          return;
        }
      } catch (_) {}
      lerTurboSessionDireto().then(resolve);
    });
  }

  function salvarTurboSessionDireto(turbo) {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.set !== 'function') return Promise.resolve(null);
      return Promise.resolve(store.set({ regulaai_turbo_ativo: turbo })).then(() => turbo).catch(() => null);
    } catch (_) {
      return Promise.resolve(null);
    }
  }

  function salvarTurboRamSisreg(turbo) {
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'REGULAAI_BG_TURBO_SET', turbo }, resp => {
            if (!chrome.runtime.lastError && resp && resp.ok) {
              resolve(resp.turbo || turbo);
              return;
            }
            salvarTurboSessionDireto(turbo).then(resolve);
          });
          return;
        }
      } catch (_) {}
      salvarTurboSessionDireto(turbo).then(resolve);
    });
  }

  function pararTurboSessionDireto() {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.remove !== 'function') return Promise.resolve(true);
      return Promise.resolve(store.remove('regulaai_turbo_ativo')).then(() => true).catch(() => false);
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  function pararTurboRamSisreg(motivo) {
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'REGULAAI_BG_TURBO_STOP', motivo: String(motivo || '') }, () => {
            if (!chrome.runtime.lastError) {
              resolve(true);
              return;
            }
            pararTurboSessionDireto().then(resolve);
          });
          return;
        }
      } catch (_) {}
      pararTurboSessionDireto().then(resolve);
    });
  }

  function normalizarPosUiPref(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 8000 ? Math.round(n) : null;
  }

  function normalizarDockUiPref(v) {
    const s = String(v || '').trim();
    return (s === 'right' || s === 'left' || s === 'bottom') ? s : '';
  }

  function lerUiPrefsSessionDireto() {
    const padrao = {
      opacidade: 86,
      compacto: false,
      posLeft: null,
      posTop: null,
      dock: '',
      ambVisualLimpo: true,
      ambFiltrosRecolhidos: false
    };
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.get !== 'function') {
        return Promise.resolve(padrao);
      }
      return Promise.resolve(store.get('regulaai_ui_prefs')).then(res => {
        const raw = res ? res.regulaai_ui_prefs : null;
        if (!raw || typeof raw !== 'object') {
          return padrao;
        }
        const op = Number(raw.opacidade);
        return {
          opacidade: Number.isFinite(op) ? Math.max(35, Math.min(100, Math.round(op))) : 86,
          compacto: Boolean(raw.compacto),
          posLeft: normalizarPosUiPref(raw.posLeft),
          posTop: normalizarPosUiPref(raw.posTop),
          dock: normalizarDockUiPref(raw.dock),
          ambVisualLimpo: raw.ambVisualLimpo === false ? false : true,
          ambFiltrosRecolhidos: Boolean(raw.ambFiltrosRecolhidos)
        };
      }).catch(() => padrao);
    } catch (_) {
      return Promise.resolve(padrao);
    }
  }

  function lerUiPrefsRamSisreg() {
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'REGULAAI_BG_UI_PREFS_GET' }, resp => {
            if (!chrome.runtime.lastError && resp && resp.ok && resp.prefs) {
              resolve(resp.prefs);
              return;
            }
            lerUiPrefsSessionDireto().then(resolve);
          });
          return;
        }
      } catch (_) {}
      lerUiPrefsSessionDireto().then(resolve);
    });
  }

  function salvarUiPrefsSessionDireto(prefs) {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.set !== 'function') return Promise.resolve(prefs);
      return Promise.resolve(store.set({ regulaai_ui_prefs: prefs })).then(() => prefs).catch(() => prefs);
    } catch (_) {
      return Promise.resolve(prefs);
    }
  }

  function salvarUiPrefsRamSisreg(prefs) {
    const seguro = {
      opacidade: Math.max(35, Math.min(100, Math.round(Number(prefs && prefs.opacidade) || 86))),
      compacto: Boolean(prefs && prefs.compacto),
      posLeft: normalizarPosUiPref(prefs ? prefs.posLeft : null),
      posTop: normalizarPosUiPref(prefs ? prefs.posTop : null),
      dock: normalizarDockUiPref(prefs ? prefs.dock : ''),
      ambVisualLimpo: prefs && prefs.ambVisualLimpo === false ? false : true,
      ambFiltrosRecolhidos: Boolean(prefs && prefs.ambFiltrosRecolhidos)
    };
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'REGULAAI_BG_UI_PREFS_SET', prefs: seguro }, resp => {
            if (!chrome.runtime.lastError && resp && resp.ok && resp.prefs) {
              resolve(resp.prefs);
              return;
            }
            salvarUiPrefsSessionDireto(seguro).then(resolve);
          });
          return;
        }
      } catch (_) {}
      salvarUiPrefsSessionDireto(seguro).then(resolve);
    });
  }

  function persistirUiPrefsEstado(st) {
    if (!st || typeof st !== 'object') return Promise.resolve(null);
    return salvarUiPrefsRamSisreg({
      opacidade: st.opacidade || 86,
      compacto: Boolean(st.minimizado),
      posLeft: st.posLeft,
      posTop: st.posTop,
      dock: st.dock || '',
      ambVisualLimpo: st.ambVisualLimpo !== false,
      ambFiltrosRecolhidos: Boolean(st.ambFiltrosRecolhidos)
    });
  }

  function monitorSisregVazio() {
    return {
      dataAvisoSisreg: '',
      docModificado: '',
      ultimoCheckEm: 0,
      alterado: false,
      telaAlterada: '',
      camposAusentes: [],
      assinaturas: {}
    };
  }

  function lerMonitorSisregSessionDireto() {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.get !== 'function') return Promise.resolve(monitorSisregVazio());
      return Promise.resolve(store.get('regulaai_sisreg_monitor')).then(res => {
        const raw = res ? res.regulaai_sisreg_monitor : null;
        return raw && typeof raw === 'object' ? { ...monitorSisregVazio(), ...raw } : monitorSisregVazio();
      }).catch(() => monitorSisregVazio());
    } catch (_) {
      return Promise.resolve(monitorSisregVazio());
    }
  }

  function lerMonitorSisregRam() {
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'REGULAAI_BG_SISREG_MONITOR_GET' }, resp => {
            if (!chrome.runtime.lastError && resp && resp.ok && resp.monitor) {
              resolve({ ...monitorSisregVazio(), ...resp.monitor });
              return;
            }
            lerMonitorSisregSessionDireto().then(resolve);
          });
          return;
        }
      } catch (_) {}
      lerMonitorSisregSessionDireto().then(resolve);
    });
  }

  function salvarMonitorSisregSessionDireto(monitor) {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.set !== 'function') return Promise.resolve(monitor);
      return lerMonitorSisregSessionDireto().then(prev => {
        const merged = {
          ...monitorSisregVazio(),
          ...prev,
          ...monitor,
          dataAvisoSisreg: (monitor && monitor.dataAvisoSisreg) || prev.dataAvisoSisreg || '',
          docModificado: (monitor && monitor.docModificado) || prev.docModificado || '',
          assinaturas: { ...(prev.assinaturas || {}), ...((monitor && monitor.assinaturas) || {}) }
        };
        return Promise.resolve(store.set({ regulaai_sisreg_monitor: merged })).then(() => merged).catch(() => merged);
      });
    } catch (_) {
      return Promise.resolve(monitor);
    }
  }

  function salvarMonitorSisregRam(monitor) {
    const payload = { ...monitorSisregVazio(), ...(monitor || {}) };
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'REGULAAI_BG_SISREG_MONITOR_SET', monitor: payload }, resp => {
            if (!chrome.runtime.lastError && resp && resp.ok && resp.monitor) {
              resolve(resp.monitor);
              return;
            }
            salvarMonitorSisregSessionDireto(payload).then(resolve);
          });
          return;
        }
      } catch (_) {}
      salvarMonitorSisregSessionDireto(payload).then(resolve);
    });
  }

  function formatarDataLastModifiedSisreg(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const d = new Date(s);
    if (Number.isNaN(d.getTime()) || d.getFullYear() < 2020 || d.getFullYear() > 2100) return '';
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    return `${dd}/${mm}/${d.getFullYear()}`;
  }

  function extrairDataRecenteAvisosSisreg() {
    if (typeof document === 'undefined' || !document.body) return '';
    const texto = String(document.body.textContent || '');
    const rx = /\b(\d{2})\/(\d{2})\/(20\d{2})\b/g;
    let melhorTime = 0;
    let melhorStr = '';
    let m;
    while ((m = rx.exec(texto)) !== null) {
      const dd = Number(m[1]);
      const mm = Number(m[2]);
      const yyyy = Number(m[3]);
      if (mm < 1 || mm > 12 || dd < 1 || dd > 31) continue;
      const dt = new Date(yyyy, mm - 1, dd);
      if (dt.getFullYear() !== yyyy || dt.getMonth() !== (mm - 1) || dt.getDate() !== dd) continue;
      const t = dt.getTime();
      if (t > melhorTime) {
        melhorTime = t;
        melhorStr = `${m[1]}/${m[2]}/${m[3]}`;
      }
    }
    return melhorStr;
  }

  function hashEstruturaSimples(str) {
    let h = 5381;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) + h) ^ s.charCodeAt(i);
    }
    return (h >>> 0).toString(36);
  }

  function inspecionarMudancaSisregTela(monitorAnterior) {
    const prev = monitorAnterior && typeof monitorAnterior === 'object' ? monitorAnterior : monitorSisregVazio();
    const tela = detectarTelaSisreg();
    const docModificado = formatarDataLastModifiedSisreg(typeof document !== 'undefined' ? document.lastModified : '');
    const dataAvisoSisreg = tela === 'avisos'
      ? (extrairDataRecenteAvisosSisreg() || prev.dataAvisoSisreg || '')
      : (prev.dataAvisoSisreg || '');

    const camposAusentes = [];
    const temSel = sel => {
      if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false;
      const el = document.querySelector(sel);
      return Boolean(el && !ehElementoDoMano(el));
    };

    if (tela === 'cadweb_busca') {
      if (!temSel('input[name="nu_cns"]') && !temSel('input[name="nome_paciente"]')) {
        camposAusentes.push('nu_cns');
      }
      if (!localizarBotaoAvancoIntermediario('cadweb_busca')) {
        camposAusentes.push('btn_pesquisar');
      }
    } else if (tela === 'cadweb_confirmacao') {
      if (!temSel('input[name="btn_continuar"]')) camposAusentes.push('btn_continuar');
    } else if (tela === 'marcar_passo1') {
      if (!temSel('select[name="pa"]')) camposAusentes.push('pa');
      if (!temSel('input[name="cid10"]')) camposAusentes.push('cid10');
      if (!temSel('select[name="cpfprofsol"]') && !temSel('input[name="nomeprofsol"]')) {
        camposAusentes.push('nomeprofsol');
      }
    } else if (tela === 'marcar_procedimentos') {
      if (!temSel('input[type="checkbox"][name^="pa"]')) camposAusentes.push('pa_checkbox');
    } else if (tela === 'marcar_final') {
      if (!temSel('textarea[name="observacao"]')) camposAusentes.push('observacao');
    } else if (tela === 'consulta_amb') {
      if (!temSel('input[name="cns_paciente"]')) camposAusentes.push('cns_paciente');
      if (!temSel('input[name="pesquisar"]')) camposAusentes.push('pesquisar');
    }

    const elsTec = (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function')
      ? Array.from(document.querySelectorAll('input, select, textarea') || []).filter(el => {
          if (!el || ehElementoDoMano(el)) return false;
          const tp = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
          return tp !== 'hidden';
        })
      : [];
    const tokensEstr = elsTec
      .slice(0, 80)
      .map(el => {
        const tag = String(el.tagName || '').toLowerCase();
        const tp = tag === 'input' ? String(el.getAttribute?.('type') || el.type || 'text').toLowerCase() : '';
        const nm = String(el.getAttribute?.('name') || '').trim();
        return `${tag}:${tp}:${nm.startsWith('pa') && tp === 'checkbox' ? 'pa_cb' : nm}`;
      })
      .sort();
    const assinatura = tokensEstr.length > 0 ? hashEstruturaSimples(`${tela}|${tokensEstr.join(',')}`) : '';

    const telasMonitoradas = new Set([
      'cadweb_busca',
      'cadweb_confirmacao',
      'marcar_passo1',
      'marcar_procedimentos',
      'marcar_final',
      'consulta_amb'
    ]);
    const prevAss = (prev.assinaturas && prev.assinaturas[tela]) || '';
    const mudouAssinatura = Boolean(
      telasMonitoradas.has(tela) &&
      prevAss &&
      assinatura &&
      prevAss !== assinatura
    );
    const alterado = Boolean(camposAusentes.length > 0 || mudouAssinatura);
    const assinaturas = { ...(prev.assinaturas || {}) };
    if (telasMonitoradas.has(tela) && assinatura && !prevAss) {
      assinaturas[tela] = assinatura;
    }

    const refData = dataAvisoSisreg || docModificado;
    let resumoTexto = 'SISREG OK';
    if (alterado) {
      resumoTexto = 'SISREG mudou';
    } else if (refData) {
      resumoTexto = `SISREG OK · ${refData}`;
    }

    return {
      tela,
      alterado,
      telaAlterada: alterado ? tela : '',
      camposAusentes,
      assinatura,
      assinaturas,
      docModificado,
      dataAvisoSisreg,
      ultimoCheckEm: Date.now(),
      resumoTexto
    };
  }

  const REGEX_AMB_NEGADO = /\b(neg|negad\w*|indeferid\w*|recusad\w*|rejeitad\w*)\b/;
  const REGEX_AMB_DEVOLVIDA_SIGLA = /\b(dev|devolvid\w*|devoluc\w*)\b/;
  const REGEX_AMB_DEVOLVIDO = /\b(can|neg|dev|devolvid\w*|devoluc\w*|negad\w*|cancelad\w*|indeferid\w*|recusad\w*|rejeitad\w*|estornad\w*)\b/;
  const REGEX_AMB_SEM_AGENDAMENTO = /\b(sem agendamento|nao regulad\w*)\b/;
  const REGEX_AMB_AGENDADO = /\b(agendad\w*|agendamento|autorizad\w*|autorizacao|confirmad\w*|confirmacao|executad\w*|execucao|marcad\w*|marcacao|realizad\w*|realizacao|atendid\w*|regulad[oa]s?|recepcionad\w*)\b/;
  const REGEX_AMB_AGENDADO_SIGLA = /\b(ag|age|agd|agend|aut|autoriz|conf|confirm|exec|marc|realiz|atend)\b/;
  const REGEX_AMB_PENDENTE = /\b(pendent\w*|aguard\w*|fila|analis\w*|solicitad\w*|reavali\w*|encaminhad\w*|nao regulad\w*)\b|\bem regulacao\b|\bsem agendamento\b/;
  const REGEX_AMB_PENDENTE_SIGLA = /\b(pen|pend|reav|agu|fil)\b/;
  const REGEX_AMB_DATA_HORA = /\b(\d{2}\/\d{2}\/\d{4})(?:(?:\s*(?:[-–]|as|às)?\s*)(\d{2}:\d{2})(?::\d{2})?)?\b/i;
  const REGEX_AMB_DATA_HORA_GLOBAL = /\b(\d{2})\/(\d{2})\/(\d{4})(?:(?:\s*(?:[-–]|as|às)?\s*)(\d{2}:\d{2})(?::\d{2})?)?\b/gi;
  const REGEX_AMB_CABECALHO = /\b(solicitac\w*|situac\w*|status|procedimento|data|paciente|executante|unidade|cns|central)\b/;
  const REGEX_AMB_IGNORAR_LINHA = /\b(nenhum registro|nenhuma solicitac\w*|total de registros|registros encontrados|pagina\s+\d|mostrando\s+\d)\b/;

  function parseDatasBrAmb(texto) {
    const out = [];
    const s = String(texto || '');
    REGEX_AMB_DATA_HORA_GLOBAL.lastIndex = 0;
    let m;
    while ((m = REGEX_AMB_DATA_HORA_GLOBAL.exec(s)) !== null) {
      const dd = Number(m[1]);
      const mm = Number(m[2]);
      const yyyy = Number(m[3]);
      if (mm < 1 || mm > 12 || dd < 1 || dd > 31 || yyyy < 1900 || yyyy > 2200) continue;
      const dataObj = new Date(yyyy, mm - 1, dd);
      if (
        dataObj.getFullYear() !== yyyy ||
        dataObj.getMonth() !== (mm - 1) ||
        dataObj.getDate() !== dd
      ) {
        continue;
      }
      out.push({
        texto: m[4] ? `${m[1]}/${m[2]}/${m[3]} ${m[4]}` : `${m[1]}/${m[2]}/${m[3]}`,
        dataObj
      });
    }
    return out;
  }

  function dataAmbNaoVencidaHoje(dataObj, refDate) {
    if (!(dataObj instanceof Date) || Number.isNaN(dataObj.getTime())) return false;
    const ref = refDate instanceof Date && !Number.isNaN(refDate.getTime()) ? refDate : new Date();
    const hoje = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
    return dataObj.getTime() >= hoje.getTime();
  }

  function aplicarEstiloImpAmb(el, propJs, propCss, val) {
    if (!el || !el.style) return;
    el.style[propJs] = val;
    if (typeof el.style.setProperty === 'function') {
      try { el.style.setProperty(propCss, val, 'important'); } catch {}
    }
  }

  function definirAttrAmb(el, attr, val) {
    if (!el || typeof el.setAttribute !== 'function') return;
    try { el.setAttribute(attr, String(val)); } catch {}
  }

  function aplicarCorLinksCelulaAmb(td, cor) {
    if (!td || typeof td.querySelectorAll !== 'function') return;
    for (const a of Array.from(td.querySelectorAll('a') || [])) {
      aplicarEstiloImpAmb(a, 'color', 'color', cor);
    }
  }

  function destacarLinhaNegadaEscuraAmb(tr, celulasEls) {
    definirAttrAmb(tr, 'data-mano-amb-row', 'negado');
    aplicarEstiloImpAmb(tr, 'borderLeft', 'border-left', '5px solid #7f1d1d');
    aplicarEstiloImpAmb(tr, 'backgroundColor', 'background-color', '#991b1b');
    aplicarEstiloImpAmb(tr, 'color', 'color', '#ffffff');
    for (const td of celulasEls || []) {
      aplicarEstiloImpAmb(td, 'backgroundColor', 'background-color', '#991b1b');
      aplicarEstiloImpAmb(td, 'color', 'color', '#ffffff');
      aplicarEstiloImpAmb(td, 'fontWeight', 'font-weight', '700');
      aplicarCorLinksCelulaAmb(td, '#fef2f2');
    }
  }

  function destacarLinhaCanceladaAmb(tr, celulasEls) {
    definirAttrAmb(tr, 'data-mano-amb-row', 'cancelado');
    aplicarEstiloImpAmb(tr, 'borderLeft', 'border-left', '4px solid #dc2626');
    aplicarEstiloImpAmb(tr, 'backgroundColor', 'background-color', '#fee2e2');
    for (const td of celulasEls || []) {
      aplicarEstiloImpAmb(td, 'backgroundColor', 'background-color', '#fee2e2');
      aplicarEstiloImpAmb(td, 'color', 'color', '#991b1b');
      aplicarCorLinksCelulaAmb(td, '#7f1d1d');
    }
  }

  function destacarLinhaDevolvidaLaranjaAmb(tr, celulasEls, celulas) {
    definirAttrAmb(tr, 'data-mano-amb-row', 'devolvido');
    aplicarEstiloImpAmb(tr, 'borderLeft', 'border-left', '4px solid #ea580c');
    aplicarEstiloImpAmb(tr, 'backgroundColor', 'background-color', '#ffedd5');
    (celulasEls || []).forEach((td, idx) => {
      aplicarEstiloImpAmb(td, 'backgroundColor', 'background-color', '#ffedd5');
      aplicarEstiloImpAmb(td, 'color', 'color', '#9a3412');
      aplicarCorLinksCelulaAmb(td, '#7c2d12');
      const txtCel = celulas && celulas[idx] ? normTexto(celulas[idx]) : '';
      if (txtCel && REGEX_AMB_DEVOLVIDA_SIGLA.test(txtCel)) {
        aplicarEstiloImpAmb(td, 'backgroundColor', 'background-color', '#fed7aa');
        aplicarEstiloImpAmb(td, 'color', 'color', '#7c2d12');
        aplicarEstiloImpAmb(td, 'fontWeight', 'font-weight', '800');
      }
    });
  }

  function destacarLinhaFuturaTodoVerdeAmb(tr, celulasEls, datasNaoVencidas) {
    definirAttrAmb(tr, 'data-mano-amb-row', 'futuro');
    aplicarEstiloImpAmb(tr, 'borderLeft', 'border-left', '4px solid #16a34a');
    aplicarEstiloImpAmb(tr, 'backgroundColor', 'background-color', '#dcfce7');
    for (const td of celulasEls || []) {
      aplicarEstiloImpAmb(td, 'backgroundColor', 'background-color', '#dcfce7');
      aplicarEstiloImpAmb(td, 'color', 'color', '#14532d');
      aplicarCorLinksCelulaAmb(td, '#14532d');
    }
    for (const d of datasNaoVencidas || []) {
      if (d && d.el) {
        aplicarEstiloImpAmb(d.el, 'backgroundColor', 'background-color', '#86efac');
        aplicarEstiloImpAmb(d.el, 'color', 'color', '#052e16');
        aplicarEstiloImpAmb(d.el, 'fontWeight', 'font-weight', '800');
        aplicarEstiloImpAmb(d.el, 'borderRadius', 'border-radius', '4px');
      }
    }
  }

  function destacarCelulaDataVerdeAmb(td) {
    if (!td || !td.style) return;
    td.style.backgroundColor = '#dcfce7';
    td.style.color = '#14532d';
    td.style.fontWeight = '700';
    td.style.borderRadius = '4px';
  }

  function destacarCelulaStatusVermelhoAmb(td) {
    if (!td || !td.style) return;
    td.style.color = '#991b1b';
    td.style.fontWeight = '700';
  }

  function limparTextoCelulaAmb(el) {
    const txt = String((el && el.textContent) || '').replace(/\s+/g, ' ').trim();
    if (txt) return txt;
    if (el && typeof el.querySelectorAll === 'function') {
      const extras = [];
      const vistos = new Set();
      for (const node of Array.from(el.querySelectorAll('img[alt], img[title], [title]') || [])) {
        for (const attr of ['alt', 'title']) {
          const val = String((node && typeof node.getAttribute === 'function' ? node.getAttribute(attr) : (node && node[attr])) || '')
            .replace(/\s+/g, ' ')
            .trim();
          const key = normTexto(val);
          if (val && key && !vistos.has(key)) {
            vistos.add(key);
            extras.push(val);
          }
        }
      }
      if (extras.length > 0) return extras.join(' ');
    }
    return '';
  }

  function ehTabelaDeFiltroAmb(tabela) {
    if (!tabela || ehElementoDoMano(tabela)) return true;
    if (typeof tabela.querySelector === 'function') {
      if (tabela.querySelector('input[name="cns_paciente"], input[name="pesquisar"]')) {
        return true;
      }
    }
    return false;
  }

  function classificarStatusCelulaAmb(textoNorm, permitirSiglasCurta) {
    if (!textoNorm) return null;
    if (REGEX_AMB_DEVOLVIDO.test(textoNorm)) return 'devolvido';
    if (REGEX_AMB_SEM_AGENDAMENTO.test(textoNorm)) return 'pendente';
    if (REGEX_AMB_AGENDADO.test(textoNorm) || (permitirSiglasCurta && REGEX_AMB_AGENDADO_SIGLA.test(textoNorm))) {
      return 'agendado';
    }
    if (REGEX_AMB_PENDENTE.test(textoNorm) || (permitirSiglasCurta && REGEX_AMB_PENDENTE_SIGLA.test(textoNorm))) {
      return 'pendente';
    }
    return null;
  }

  function classificarStatusAmb(textoNorm) {
    return classificarStatusCelulaAmb(textoNorm, false);
  }

  function rotuloCategoriaAmb(cat) {
    if (cat === 'agendado') return 'Agendado';
    if (cat === 'pendente') return 'Pendente';
    if (cat === 'devolvido') return 'Devolvido';
    return 'Outro';
  }

  function destacarLinhaResultadoAmb(tr, categoria, celulasEls, celulas) {
    if (!tr || !tr.style) return;
    if (categoria === 'pendente') {
      definirAttrAmb(tr, 'data-mano-amb-row', 'pendente');
      aplicarEstiloImpAmb(tr, 'borderLeft', 'border-left', '4px solid #d97706');
      aplicarEstiloImpAmb(tr, 'backgroundColor', 'background-color', '#fffbeb');
      if (Array.isArray(celulasEls)) {
        celulasEls.forEach((td, idx) => {
          aplicarEstiloImpAmb(td, 'backgroundColor', 'background-color', '#fffbeb');
          aplicarEstiloImpAmb(td, 'color', 'color', '#78350f');
          aplicarCorLinksCelulaAmb(td, '#92400e');
          if (Array.isArray(celulas) && celulas[idx]) {
            const txtCel = normTexto(celulas[idx]);
            if (txtCel && classificarStatusCelulaAmb(txtCel, txtCel.length <= 30) === 'pendente') {
              definirAttrAmb(td, 'data-mano-amb-badge', 'pendente');
              aplicarEstiloImpAmb(td, 'backgroundColor', 'background-color', '#fde68a');
              aplicarEstiloImpAmb(td, 'color', 'color', '#78350f');
              aplicarEstiloImpAmb(td, 'fontWeight', 'font-weight', '800');
            }
          }
        });
      }
      return;
    }

    if (categoria === 'agendado') {
      definirAttrAmb(tr, 'data-mano-amb-row', 'passado');
      aplicarEstiloImpAmb(tr, 'borderLeft', 'border-left', '3px solid #94a3b8');
      if (Array.isArray(celulasEls)) {
        celulasEls.forEach((td, idx) => {
          if (Array.isArray(celulas) && celulas[idx]) {
            const txtCel = normTexto(celulas[idx]);
            if (txtCel && classificarStatusCelulaAmb(txtCel, txtCel.length <= 30) === 'agendado') {
              definirAttrAmb(td, 'data-mano-amb-badge', 'passado');
              aplicarEstiloImpAmb(td, 'backgroundColor', 'background-color', '#e2e8f0');
              aplicarEstiloImpAmb(td, 'color', 'color', '#334155');
              aplicarEstiloImpAmb(td, 'fontWeight', 'font-weight', '700');
            }
          }
        });
      }
      return;
    }

    if (categoria === 'devolvido') {
      destacarLinhaCanceladaAmb(tr, celulasEls);
      return;
    }

    definirAttrAmb(tr, 'data-mano-amb-row', 'outro');
    aplicarEstiloImpAmb(tr, 'borderLeft', 'border-left', '3px solid #cbd5e1');
  }

  const MANO_AMB_VISUAL_CSS = `
    table[data-mano-amb-filtros="recolhidos"] {
      display: none !important;
    }
    table[data-mano-amb-role="resultado"] tr[data-mano-amb-hidden="1"] {
      display: none !important;
    }
    table[data-mano-amb-role="resultado"] tr[data-mano-amb-match="1"] td {
      box-shadow: inset 0 2px 0 #2563eb, inset 0 -2px 0 #2563eb !important;
    }
    #mano-amb-toolbar {
      display: flex !important;
      flex-direction: column !important;
      align-items: stretch !important;
      gap: 6px !important;
      padding: 7px 10px !important;
      margin: 6px 0 8px !important;
      background: #f8fafc !important;
      border: 1px solid #cbd5e1 !important;
      border-left: 4px solid #0f3a6d !important;
      border-radius: 8px !important;
      font-family: system-ui, -apple-system, 'Segoe UI', Arial, sans-serif !important;
      font-size: 12px !important;
      color: #0f172a !important;
      box-sizing: border-box !important;
    }
    #mano-amb-toolbar .mano-amb-tb-top {
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      flex-wrap: wrap !important;
      gap: 8px !important;
    }
    #mano-amb-toolbar .mano-amb-tb-search-row {
      display: flex !important;
      align-items: center !important;
      flex-wrap: wrap !important;
      gap: 6px !important;
    }
    #mano-amb-busca-input {
      flex: 1 1 220px !important;
      min-width: 180px !important;
      padding: 5px 10px !important;
      border: 1px solid #94a3b8 !important;
      border-radius: 6px !important;
      font-family: system-ui, -apple-system, 'Segoe UI', Arial, sans-serif !important;
      font-size: 12px !important;
      background: #ffffff !important;
      color: #0f172a !important;
      box-sizing: border-box !important;
    }
    #mano-amb-busca-input:focus {
      outline: 2px solid #2563eb !important;
      outline-offset: 0 !important;
      border-color: #2563eb !important;
    }
    #mano-amb-busca-count {
      font-size: 11.5px !important;
      font-weight: 700 !important;
      color: #1e3a8a !important;
      padding: 2px 6px !important;
      border-radius: 999px !important;
      background: #dbeafe !important;
      white-space: nowrap !important;
    }
    #mano-amb-busca-count.is-empty {
      color: #b91c1c !important;
      background: #fee2e2 !important;
    }
    #mano-amb-toolbar .mano-amb-tb-chips {
      display: flex !important;
      align-items: center !important;
      flex-wrap: wrap !important;
      gap: 4px !important;
    }
    #mano-amb-toolbar .mano-amb-tb-chip {
      border: 1px solid #cbd5e1 !important;
      background: #ffffff !important;
      color: #334155 !important;
      border-radius: 999px !important;
      padding: 3px 9px !important;
      font-family: system-ui, -apple-system, 'Segoe UI', Arial, sans-serif !important;
      font-size: 11px !important;
      font-weight: 700 !important;
      cursor: pointer !important;
      line-height: 1.25 !important;
    }
    #mano-amb-toolbar .mano-amb-tb-chip:hover {
      background: #eff6ff !important;
      border-color: #93c5fd !important;
    }
    #mano-amb-toolbar .mano-amb-tb-chip.is-active {
      background: #0f3a6d !important;
      color: #ffffff !important;
      border-color: #0a2540 !important;
    }
    #mano-amb-toolbar .mano-amb-tb-info {
      display: flex !important;
      align-items: center !important;
      flex-wrap: wrap !important;
      gap: 8px !important;
      font-weight: 600 !important;
    }
    #mano-amb-toolbar .mano-amb-tb-title {
      color: #0f3a6d !important;
      font-weight: 800 !important;
    }
    #mano-amb-toolbar .mano-amb-tb-stats {
      color: #334155 !important;
      font-size: 11.5px !important;
      font-weight: 600 !important;
    }
    #mano-amb-toolbar .mano-amb-tb-actions {
      display: flex !important;
      align-items: center !important;
      flex-wrap: wrap !important;
      gap: 6px !important;
    }
    #mano-amb-toolbar .mano-amb-tb-btn {
      border: 1px solid #cbd5e1 !important;
      background: #ffffff !important;
      color: #0f3a6d !important;
      border-radius: 6px !important;
      padding: 4px 10px !important;
      font-family: system-ui, -apple-system, 'Segoe UI', Arial, sans-serif !important;
      font-size: 11.5px !important;
      font-weight: 700 !important;
      cursor: pointer !important;
      line-height: 1.25 !important;
    }
    #mano-amb-toolbar .mano-amb-tb-btn:hover {
      background: #eff6ff !important;
      border-color: #93c5fd !important;
    }
    #mano-amb-toolbar .mano-amb-tb-btn.is-active {
      background: #0f3a6d !important;
      color: #ffffff !important;
      border-color: #0a2540 !important;
    }
    [data-mano-amb-visual="on"] table[data-mano-amb-role="filtro"] {
      width: 100% !important;
      max-width: 100% !important;
      border: 1px solid #cbd5e1 !important;
      border-radius: 8px !important;
      background: #f8fafc !important;
      padding: 4px !important;
      box-sizing: border-box !important;
    }
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] {
      width: 100% !important;
      max-width: 100% !important;
      border-collapse: separate !important;
      border-spacing: 0 !important;
      border: 1px solid #cbd5e1 !important;
      border-radius: 8px !important;
      overflow: visible !important;
      background: #ffffff !important;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06) !important;
      font-family: system-ui, -apple-system, 'Segoe UI', Arial, sans-serif !important;
      font-size: 12.5px !important;
      line-height: 1.4 !important;
    }
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] tr[data-mano-amb-row="header"] th,
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] tr[data-mano-amb-row="header"] td {
      position: sticky !important;
      top: 0 !important;
      z-index: 6 !important;
      background: #0f3a6d !important;
      color: #ffffff !important;
      font-weight: 700 !important;
      font-size: 11.5px !important;
      letter-spacing: 0.02em !important;
      text-transform: uppercase !important;
      padding: 8px 9px !important;
      border-bottom: 2px solid #0a2540 !important;
      text-align: left !important;
      white-space: nowrap !important;
    }
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] tr[data-mano-amb-row]:not([data-mano-amb-row="header"]) td {
      padding: 7px 9px !important;
      border-bottom: 1px solid #e2e8f0 !important;
      vertical-align: middle !important;
      font-size: 12.5px !important;
      line-height: 1.38 !important;
    }
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] tr[data-mano-amb-row]:not([data-mano-amb-row="header"]) a {
      text-decoration: underline !important;
      text-underline-offset: 2px !important;
      font-weight: 600 !important;
    }
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] tr[data-mano-amb-row="passado"]:nth-child(odd) td,
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] tr[data-mano-amb-row="outro"]:nth-child(odd) td {
      background-color: #ffffff !important;
    }
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] tr[data-mano-amb-row="passado"]:nth-child(even) td,
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] tr[data-mano-amb-row="outro"]:nth-child(even) td {
      background-color: #f8fafc !important;
    }
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] tr[data-mano-amb-row="passado"] td {
      color: #475569 !important;
    }
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] tr[data-mano-amb-row="outro"] td {
      color: #334155 !important;
    }
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] td[data-mano-amb-badge="passado"] {
      background-color: #e2e8f0 !important;
      color: #334155 !important;
      font-weight: 700 !important;
      border-radius: 4px !important;
    }
    [data-mano-amb-visual="on"] table[data-mano-amb-role="resultado"] tr[data-mano-amb-row]:not([data-mano-amb-row="header"]):hover td {
      filter: brightness(0.965) !important;
    }
  `;

  function injetarEstilosVisualAmb() {
    if (typeof document === 'undefined') return;
    try {
      if (typeof document.getElementById === 'function' && document.getElementById('mano-amb-visual-styles')) return;
      const parent = document.head || document.body;
      if (!parent || typeof parent.appendChild !== 'function' || typeof document.createElement !== 'function') return;
      const styleEl = document.createElement('style');
      styleEl.id = 'mano-amb-visual-styles';
      styleEl.textContent = MANO_AMB_VISUAL_CSS;
      parent.appendChild(styleEl);
    } catch (_) {}
  }

  function sincronizarBotoesAmbPainel(st) {
    const { uiDoc } = obterHostUiSisreg();
    if (!uiDoc || typeof uiDoc.getElementById !== 'function') return;
    const filtrosRecolhidos = Boolean(st && st.ambFiltrosRecolhidos);
    const visualLimpo = !st || st.ambVisualLimpo !== false;
    const btnFiltrosPainel = uiDoc.getElementById('mano-float-amb-btn-filtros');
    if (btnFiltrosPainel) {
      btnFiltrosPainel.textContent = filtrosRecolhidos ? '🔽 Mostrar filtros' : '🔼 Recolher filtros';
      btnFiltrosPainel.className = `mf-amb-tool-btn${filtrosRecolhidos ? ' is-active' : ''}`;
    }
    const btnVisualPainel = uiDoc.getElementById('mano-float-amb-btn-visual');
    if (btnVisualPainel) {
      btnVisualPainel.textContent = visualLimpo ? '✨ Visual melhorado' : '📄 Visual original';
      btnVisualPainel.className = `mf-amb-tool-btn${visualLimpo ? ' is-active' : ''}`;
    }
  }

  function formatarResumoNumericoAmbToolbar(res) {
    if (!res || !res.total || !Array.isArray(res.itens)) return '';
    let futuros = 0;
    let pendentes = 0;
    let alertas = 0;
    for (const item of res.itens) {
      if (!item) continue;
      if (item.negado || item.devolvidaLaranja || item.categoria === 'devolvido') alertas += 1;
      else if (item.dataNaoVencida) futuros += 1;
      else if (item.categoria === 'pendente') pendentes += 1;
    }
    const partes = [];
    if (futuros > 0) partes.push(`🟢 ${futuros} futuro(s)`);
    if (pendentes > 0) partes.push(`🟡 ${pendentes} pendente(s)`);
    if (alertas > 0) partes.push(`🔴 ${alertas} neg/dev/can`);
    return partes.join(' · ') || `${res.total} registro(s)`;
  }

  function alternarFiltrosPaginaAmb() {
    const st = obterEstadoPainelFlutuante();
    st.ambFiltrosRecolhidos = !st.ambFiltrosRecolhidos;
    void persistirUiPrefsEstado(st);
    aplicarVisualPaginaAmb();
  }

  function alternarVisualLimpoPaginaAmb() {
    const st = obterEstadoPainelFlutuante();
    st.ambVisualLimpo = st.ambVisualLimpo === false ? true : false;
    void persistirUiPrefsEstado(st);
    aplicarVisualPaginaAmb();
  }

  function itemCombinaBuscaAmb(reg, termoRaw, filtroStatus) {
    if (!reg || typeof reg !== 'object') return false;
    const filtro = String(filtroStatus || 'todos');
    if (filtro === 'futuro' && !reg.dataNaoVencida) return false;
    if (filtro === 'pendente' && !(reg.categoria === 'pendente' && !reg.negado && !reg.devolvidaLaranja)) return false;
    if (filtro === 'alerta' && !(reg.negado || reg.devolvidaLaranja || reg.categoria === 'devolvido')) return false;
    if (filtro === 'agendado' && !(reg.categoria === 'agendado' || (reg.categoria !== 'devolvido' && reg.dataNaoVencida))) return false;
    if (filtro === 'devolvido' && !(reg.categoria === 'devolvido' || reg.negado || reg.devolvidaLaranja)) return false;

    const termoNorm = normTexto(termoRaw);
    if (!termoNorm) return true;
    const tokens = termoNorm.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return true;

    const baseBusca = reg.buscaNorm || normTexto([
      reg.codigo || '',
      reg.procedimento || '',
      reg.unidade || '',
      reg.situacao || '',
      reg.dataHora || ''
    ].join(' '));
    const codLimpo = String(reg.codigo || '').replace(/\D/g, '');
    return tokens.every(tok => {
      if (baseBusca.includes(tok)) return true;
      const digTok = tok.replace(/\D/g, '');
      if (digTok.length >= 3 && codLimpo && codLimpo.includes(digTok)) return true;
      return false;
    });
  }

  function aplicarFiltroBuscaPaginaAmb(opcoes) {
    const st = obterEstadoPainelFlutuante();
    const termo = String(st.ambBuscaTexto || '').trim();
    const filtro = st.ambPaginaFiltroStatus || 'todos';
    const linhas = Array.isArray(st.ambLinhasDom) ? st.ambLinhasDom : [];
    const temFiltroOuBusca = Boolean(termo) || filtro !== 'todos';

    let visiveis = 0;
    let primeiroMatch = null;
    for (const reg of linhas) {
      if (!reg || !reg.tr) continue;
      const ok = itemCombinaBuscaAmb(reg, termo, filtro);
      if (ok) {
        visiveis += 1;
        definirAttrAmb(reg.tr, 'data-mano-amb-hidden', '0');
        definirAttrAmb(reg.tr, 'data-mano-amb-match', termo ? '1' : '0');
        if (!primeiroMatch) primeiroMatch = reg.tr;
      } else {
        definirAttrAmb(reg.tr, 'data-mano-amb-hidden', '1');
        definirAttrAmb(reg.tr, 'data-mano-amb-match', '0');
      }
    }

    if (opcoes && opcoes.rolarParaPrimeiro && primeiroMatch && typeof primeiroMatch.scrollIntoView === 'function') {
      try { primeiroMatch.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch {}
    }

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const inpPag = document.getElementById('mano-amb-busca-input');
      if (inpPag && inpPag.value !== (st.ambBuscaTexto || '')) {
        inpPag.value = st.ambBuscaTexto || '';
      }
      const countEl = document.getElementById('mano-amb-busca-count');
      if (countEl) {
        if (temFiltroOuBusca && linhas.length > 0) {
          countEl.hidden = false;
          countEl.textContent = visiveis === 0
            ? `0 de ${linhas.length} encontrado(s)`
            : `Mostrando ${visiveis} de ${linhas.length}`;
          countEl.className = visiveis === 0 ? 'is-empty' : '';
        } else {
          countEl.hidden = true;
          countEl.textContent = '';
          countEl.className = '';
        }
      }
      const btnLimpar = document.getElementById('mano-amb-busca-limpar');
      if (btnLimpar) {
        btnLimpar.hidden = !temFiltroOuBusca;
      }
      for (const key of ['todos', 'futuro', 'pendente', 'alerta']) {
        const chipEl = document.getElementById(`mano-amb-chip-${key}`);
        if (chipEl) {
          chipEl.className = `mano-amb-tb-chip${filtro === key ? ' is-active' : ''}`;
        }
      }
    }

    const { uiDoc } = obterHostUiSisreg();
    if (uiDoc && typeof uiDoc.getElementById === 'function') {
      const inpPainel = uiDoc.getElementById('mano-float-amb-busca');
      if (inpPainel && inpPainel.value !== (st.ambBuscaTexto || '')) {
        inpPainel.value = st.ambBuscaTexto || '';
      }
      const listContainer = uiDoc.getElementById('mano-float-amb-list-container');
      if (listContainer && st.ultimoResultadoAmb) {
        atualizarListaCardsAmbPainel(listContainer, st.ultimoResultadoAmb, st);
      }
    }

    return { total: linhas.length, visiveis, termo, filtro };
  }

  function aplicarVisualPaginaAmb(resOpcional) {
    if (detectarTelaSisreg() !== 'consulta_amb') return null;
    if (typeof document === 'undefined') return null;
    injetarEstilosVisualAmb();
    const st = obterEstadoPainelFlutuante();
    const visualLimpo = st.ambVisualLimpo !== false;
    const filtrosRecolhidos = Boolean(st.ambFiltrosRecolhidos);

    if (document.documentElement) {
      definirAttrAmb(document.documentElement, 'data-mano-amb-visual', visualLimpo ? 'on' : 'off');
    }
    if (document.body) {
      definirAttrAmb(document.body, 'data-mano-amb-visual', visualLimpo ? 'on' : 'off');
    }

    const todasTabelas = typeof document.querySelectorAll === 'function'
      ? Array.from(document.querySelectorAll('table') || [])
      : [];
    let primeiraTabelaFiltro = null;
    for (const t of todasTabelas) {
      if (!t || ehElementoDoMano(t)) continue;
      if (ehTabelaDeFiltroAmb(t)) {
        if (!primeiraTabelaFiltro) primeiraTabelaFiltro = t;
        definirAttrAmb(t, 'data-mano-amb-role', 'filtro');
        definirAttrAmb(t, 'data-mano-amb-filtros', filtrosRecolhidos ? 'recolhidos' : 'visiveis');
      }
    }

    if (resOpcional && typeof resOpcional === 'object') {
      st.ultimoResumoAmbVisual = {
        total: Number(resOpcional.total) || 0,
        stats: formatarResumoNumericoAmbToolbar(resOpcional)
      };
    }

    let toolbar = typeof document.getElementById === 'function'
      ? document.getElementById('mano-amb-toolbar')
      : null;
    if (!toolbar && typeof document.createElement === 'function' && (document.body || primeiraTabelaFiltro)) {
      toolbar = document.createElement('div');
      toolbar.id = 'mano-amb-toolbar';

      const topRow = document.createElement('div');
      topRow.className = 'mano-amb-tb-top';

      const info = document.createElement('div');
      info.className = 'mano-amb-tb-info';
      const title = document.createElement('span');
      title.className = 'mano-amb-tb-title';
      title.textContent = 'RegulaAí · Pesquisa AMB';
      const stats = document.createElement('span');
      stats.id = 'mano-amb-tb-stats';
      stats.className = 'mano-amb-tb-stats';
      info.appendChild(title);
      info.appendChild(stats);

      const actions = document.createElement('div');
      actions.className = 'mano-amb-tb-actions';

      const btnFiltros = document.createElement('button');
      btnFiltros.id = 'mano-amb-btn-filtros';
      btnFiltros.type = 'button';
      btnFiltros.className = 'mano-amb-tb-btn';
      if (typeof btnFiltros.addEventListener === 'function') {
        btnFiltros.addEventListener('click', alternarFiltrosPaginaAmb);
      }

      const btnVisual = document.createElement('button');
      btnVisual.id = 'mano-amb-btn-visual';
      btnVisual.type = 'button';
      btnVisual.className = 'mano-amb-tb-btn';
      if (typeof btnVisual.addEventListener === 'function') {
        btnVisual.addEventListener('click', alternarVisualLimpoPaginaAmb);
      }

      actions.appendChild(btnFiltros);
      actions.appendChild(btnVisual);
      topRow.appendChild(info);
      topRow.appendChild(actions);

      const searchRow = document.createElement('div');
      searchRow.id = 'mano-amb-search-row';
      searchRow.className = 'mano-amb-tb-search-row';

      const inpBusca = document.createElement('input');
      inpBusca.id = 'mano-amb-busca-input';
      inpBusca.type = 'search';
      inpBusca.placeholder = '🔎 Buscar código, procedimento, unidade ou data...';
      inpBusca.value = st.ambBuscaTexto || '';
      if (typeof inpBusca.setAttribute === 'function') {
        inpBusca.setAttribute('autocomplete', 'off');
        inpBusca.setAttribute('aria-label', 'Buscar na tabela de resultados AMB');
      }
      if (typeof inpBusca.addEventListener === 'function') {
        inpBusca.addEventListener('input', () => {
          st.ambBuscaTexto = String(inpBusca.value || '');
          aplicarFiltroBuscaPaginaAmb();
        });
        inpBusca.addEventListener('keydown', ev => {
          if (ev && ev.key === 'Enter') {
            if (typeof ev.preventDefault === 'function') ev.preventDefault();
            aplicarFiltroBuscaPaginaAmb({ rolarParaPrimeiro: true });
          } else if (ev && ev.key === 'Escape') {
            st.ambBuscaTexto = '';
            inpBusca.value = '';
            aplicarFiltroBuscaPaginaAmb();
          }
        });
      }

      const btnLimparBusca = document.createElement('button');
      btnLimparBusca.id = 'mano-amb-busca-limpar';
      btnLimparBusca.type = 'button';
      btnLimparBusca.className = 'mano-amb-tb-btn';
      btnLimparBusca.textContent = '✕ Limpar';
      btnLimparBusca.hidden = true;
      if (typeof btnLimparBusca.addEventListener === 'function') {
        btnLimparBusca.addEventListener('click', () => {
          st.ambBuscaTexto = '';
          st.ambPaginaFiltroStatus = 'todos';
          inpBusca.value = '';
          aplicarFiltroBuscaPaginaAmb();
        });
      }

      const countEl = document.createElement('span');
      countEl.id = 'mano-amb-busca-count';
      countEl.hidden = true;

      const chipsWrap = document.createElement('div');
      chipsWrap.className = 'mano-amb-tb-chips';
      const chipDefs = [
        { key: 'todos', label: 'Todos' },
        { key: 'futuro', label: '🟢 Futuros' },
        { key: 'pendente', label: '🟡 Pendentes' },
        { key: 'alerta', label: '🔴 Alertas' }
      ];
      for (const def of chipDefs) {
        const chipBtn = document.createElement('button');
        chipBtn.id = `mano-amb-chip-${def.key}`;
        chipBtn.type = 'button';
        chipBtn.className = `mano-amb-tb-chip${(st.ambPaginaFiltroStatus || 'todos') === def.key ? ' is-active' : ''}`;
        chipBtn.textContent = def.label;
        definirAttrAmb(chipBtn, 'data-amb-chip', def.key);
        if (typeof chipBtn.addEventListener === 'function') {
          chipBtn.addEventListener('click', () => {
            st.ambPaginaFiltroStatus = def.key;
            aplicarFiltroBuscaPaginaAmb();
          });
        }
        chipsWrap.appendChild(chipBtn);
      }

      searchRow.appendChild(inpBusca);
      searchRow.appendChild(btnLimparBusca);
      searchRow.appendChild(countEl);
      searchRow.appendChild(chipsWrap);

      toolbar.appendChild(topRow);
      toolbar.appendChild(searchRow);

      if (primeiraTabelaFiltro && primeiraTabelaFiltro.parentNode && typeof primeiraTabelaFiltro.parentNode.insertBefore === 'function') {
        primeiraTabelaFiltro.parentNode.insertBefore(toolbar, primeiraTabelaFiltro);
      } else if (document.body && typeof document.body.appendChild === 'function') {
        document.body.appendChild(toolbar);
      }
    }

    if (toolbar) {
      const statsEl = typeof document.getElementById === 'function' ? document.getElementById('mano-amb-tb-stats') : null;
      if (statsEl) {
        const resumoStats = (st.ultimoResumoAmbVisual && st.ultimoResumoAmbVisual.stats) || '';
        statsEl.textContent = resumoStats;
        statsEl.hidden = !resumoStats;
      }
      const btnFiltros = typeof document.getElementById === 'function' ? document.getElementById('mano-amb-btn-filtros') : null;
      if (btnFiltros) {
        btnFiltros.textContent = filtrosRecolhidos ? '🔽 Mostrar filtros' : '🔼 Recolher filtros';
        btnFiltros.className = `mano-amb-tb-btn${filtrosRecolhidos ? ' is-active' : ''}`;
      }
      const btnVisual = typeof document.getElementById === 'function' ? document.getElementById('mano-amb-btn-visual') : null;
      if (btnVisual) {
        btnVisual.textContent = visualLimpo ? '✨ Visual melhorado' : '📄 Visual original';
        btnVisual.className = `mano-amb-tb-btn${visualLimpo ? ' is-active' : ''}`;
      }
      const searchRowEl = typeof document.getElementById === 'function' ? document.getElementById('mano-amb-search-row') : null;
      if (searchRowEl) {
        const temResultados = Array.isArray(st.ambLinhasDom) && st.ambLinhasDom.length > 0;
        searchRowEl.hidden = !temResultados;
      }
    }

    aplicarFiltroBuscaPaginaAmb();
    sincronizarBotoesAmbPainel(st);
    return { visualLimpo, filtrosRecolhidos };
  }

  function extrairResultadosConsultaAmb(refDate) {
    const refHoje = refDate instanceof Date && !Number.isNaN(refDate.getTime()) ? refDate : new Date();
    const vazio = {
      total: 0,
      contadores: { agendado: 0, pendente: 0, devolvido: 0, outro: 0 },
      itens: []
    };
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') {
      return vazio;
    }

    const tabelasPrimarias = [];
    const tabelasFallback = [];
    const tabelasVistas = new Set();

    const tabelasListagem = Array.from(document.querySelectorAll('table.table_listagem') || []);
    for (const t of tabelasListagem) {
      if (!t || ehElementoDoMano(t) || tabelasVistas.has(t)) continue;
      if (ehTabelaDeFiltroAmb(t)) {
        definirAttrAmb(t, 'data-mano-amb-role', 'filtro');
        tabelasVistas.add(t);
        continue;
      }
      tabelasVistas.add(t);
      tabelasPrimarias.push(t);
    }

    for (const t of Array.from(document.querySelectorAll('table') || [])) {
      if (!t || ehElementoDoMano(t) || tabelasVistas.has(t)) continue;
      if (ehTabelaDeFiltroAmb(t)) {
        definirAttrAmb(t, 'data-mano-amb-role', 'filtro');
        tabelasVistas.add(t);
        continue;
      }
      if (typeof t.querySelector === 'function' && t.querySelector('table.table_listagem')) continue;
      const trs = Array.from(t.querySelectorAll?.('tr') || []);
      if (trs.length < 2) continue;
      const txt = normTexto(
        t.textContent ||
        trs.slice(0, 20).map(tr => Array.from(tr.querySelectorAll?.('td, th') || []).map(limparTextoCelulaAmb).join(' ')).join(' ')
      );
      if (classificarStatusCelulaAmb(txt, true) || REGEX_AMB_DATA_HORA.test(txt)) {
        tabelasVistas.add(t);
        tabelasFallback.push(t);
      }
    }

    const elCnsFiltro = typeof document.querySelector === 'function'
      ? document.querySelector('input[name="cns_paciente"]')
      : null;
    const cnsFiltro = String((elCnsFiltro && elCnsFiltro.value) || '').replace(/\D/g, '');

    const contadores = { agendado: 0, pendente: 0, devolvido: 0, outro: 0 };
    const itens = [];
    const linhasDom = [];
    const vistos = new Set();
    let rowIdxGlobal = 0;

    const processarTabelaAmb = tabela => {
      const itensAntes = itens.length;
      const linhasCabecalhoTabela = [];
      const linhas = Array.from(tabela.querySelectorAll?.('tr') || []);
      let mapaCols = {
        codigo: -1,
        situacao: -1,
        procedimento: -1,
        data: -1,
        dataSolic: -1,
        dataAgend: -1,
        paciente: -1,
        unidade: -1
      };

      for (const tr of linhas) {
        rowIdxGlobal += 1;
        if (itens.length >= 200) break;
        if (!tr || ehElementoDoMano(tr)) continue;
        if (typeof tr.querySelector === 'function' && tr.querySelector('input[type="text"], select, table')) {
          continue;
        }
        const celulasEls = Array.from(tr.querySelectorAll?.('td, th') || []);
        const celulas = celulasEls.map(limparTextoCelulaAmb);
        const celulasNaoVazias = celulas.filter(Boolean);
        if (celulasNaoVazias.length < 2) continue;

        const textoLinha = celulasNaoVazias.join(' | ');
        const textoNorm = normTexto(textoLinha);
        if (!textoNorm || REGEX_AMB_IGNORAR_LINHA.test(textoNorm)) continue;

        const clsTr = String(tr.className || '').toLowerCase();
        const temData = REGEX_AMB_DATA_HORA.test(textoLinha);
        const codigosNaLinha = (textoLinha.match(/\b\d{6,15}\b/g) || [])
          .filter(cod => cod !== cnsFiltro && cod.length !== 15);
        const temCodigoValido = codigosNaLinha.length > 0;

        let catSituacao = null;
        if (mapaCols.situacao >= 0 && celulas[mapaCols.situacao]) {
          catSituacao = classificarStatusCelulaAmb(normTexto(celulas[mapaCols.situacao]), true);
        }
        let catCurta = null;
        if (!catSituacao) {
          const catsCurtas = [];
          for (const c of celulas) {
            if (!c || c.length > 30) continue;
            const ct = classificarStatusCelulaAmb(normTexto(c), true);
            if (ct) catsCurtas.push(ct);
          }
          if (catsCurtas.includes('devolvido')) catCurta = 'devolvido';
          else if (catsCurtas.includes('agendado')) catCurta = 'agendado';
          else if (catsCurtas.includes('pendente')) catCurta = 'pendente';
        }
        const catLinha = catSituacao || catCurta || classificarStatusCelulaAmb(textoNorm, false);

        const qtdHeaderHits = celulas.filter(c => c && c.length <= 35 && REGEX_AMB_CABECALHO.test(normTexto(c))).length;
        const ehCabecalho = clsTr.includes('cabecalho') ||
          clsTr.includes('header') ||
          (qtdHeaderHits >= 2 && !temData && !catLinha && !temCodigoValido);

        if (ehCabecalho) {
          linhasCabecalhoTabela.push(tr);
          mapaCols = {
            codigo: -1,
            situacao: -1,
            procedimento: -1,
            data: -1,
            dataSolic: -1,
            dataAgend: -1,
            paciente: -1,
            unidade: -1
          };
          celulas.forEach((c, idx) => {
            const cn = normTexto(c);
            if (!cn) return;
            if (mapaCols.codigo < 0 && /\b(solicitac\w*|codigo|cod\.?|num\w*)\b/.test(cn)) mapaCols.codigo = idx;
            else if (mapaCols.situacao < 0 && /\b(situac\w*|status)\b/.test(cn)) mapaCols.situacao = idx;
            else if (mapaCols.procedimento < 0 && /\b(procedimento|exame|especialidade|consulta)\b/.test(cn)) mapaCols.procedimento = idx;
            else if (/\b(data|dt\.?)\b/.test(cn) && /\b(agend\w*|marc\w*|atend\w*|exec\w*|realiz\w*)\b/.test(cn)) {
              if (mapaCols.dataAgend < 0) mapaCols.dataAgend = idx;
            } else if (/\b(data|dt\.?)\b/.test(cn) && /\b(solic\w*|pedid\w*|cadas\w*)\b/.test(cn)) {
              if (mapaCols.dataSolic < 0) mapaCols.dataSolic = idx;
            } else if (mapaCols.data < 0 && /\b(data|dt\.?)\b/.test(cn)) mapaCols.data = idx;
            else if (mapaCols.paciente < 0 && /\b(paciente|usuario|nome)\b/.test(cn)) mapaCols.paciente = idx;
            else if (mapaCols.unidade < 0 && /\b(executante|unidade|ups|estabelecimento|local)\b/.test(cn)) mapaCols.unidade = idx;
          });
          continue;
        }

        if (!catLinha && !temData && !temCodigoValido) {
          continue;
        }

        const categoria = catLinha || 'outro';

        let codigo = '';
        if (mapaCols.codigo >= 0 && celulas[mapaCols.codigo]) {
          const mCod = celulas[mapaCols.codigo].match(/\b(\d{6,15})\b/);
          if (mCod && mCod[1] !== cnsFiltro) codigo = mCod[1];
        }
        if (!codigo && codigosNaLinha.length > 0) {
          codigo = codigosNaLinha[0];
        }

        const datasLinha = [];
        celulas.forEach((celTxt, colIdx) => {
          const parsed = parseDatasBrAmb(celTxt);
          for (const d of parsed) {
            datasLinha.push({
              texto: d.texto,
              dataObj: d.dataObj,
              naoVencida: dataAmbNaoVencidaHoje(d.dataObj, refHoje),
              el: celulasEls[colIdx] || null,
              colIdx
            });
          }
        });

        const datasNaoVencidas = datasLinha.filter(d => d.naoVencida);
        const temDataAgendCol = mapaCols.dataAgend >= 0 && datasLinha.some(d => d.colIdx === mapaCols.dataAgend);
        let dataEscolhida = null;
        if (datasNaoVencidas.length > 0) {
          dataEscolhida = (mapaCols.dataAgend >= 0
            ? datasNaoVencidas.find(d => d.colIdx === mapaCols.dataAgend)
            : null) || (mapaCols.data >= 0
            ? datasNaoVencidas.find(d => d.colIdx === mapaCols.data)
            : null) || datasNaoVencidas.reduce((best, cur) => (
            cur.dataObj.getTime() > best.dataObj.getTime() ? cur : best
          ), datasNaoVencidas[0]);
        } else if (datasLinha.length > 0) {
          dataEscolhida = (mapaCols.dataAgend >= 0
            ? datasLinha.find(d => d.colIdx === mapaCols.dataAgend)
            : null) || (mapaCols.data >= 0
            ? datasLinha.find(d => d.colIdx === mapaCols.data)
            : null) || (mapaCols.dataSolic >= 0
            ? datasLinha.find(d => d.colIdx === mapaCols.dataSolic)
            : null) || datasLinha[datasLinha.length - 1];
        }

        const ehAgendamentoComDataFutura = Boolean(
          dataEscolhida &&
          dataEscolhida.naoVencida &&
          (categoria === 'agendado' || (categoria === 'outro' && temDataAgendCol))
        );
        const dataHora = dataEscolhida ? dataEscolhida.texto : '';
        const dataNaoVencida = ehAgendamentoComDataFutura;

        let situacao = '';
        if (mapaCols.situacao >= 0 && celulas[mapaCols.situacao]) {
          situacao = celulas[mapaCols.situacao].slice(0, 48);
        } else {
          const celStatus = celulas.find(c => Boolean(classificarStatusCelulaAmb(normTexto(c), c.length <= 30)));
          situacao = celStatus ? celStatus.slice(0, 48) : rotuloCategoriaAmb(categoria);
        }

        const nomePacienteRef = mapaCols.paciente >= 0 ? normTexto(celulas[mapaCols.paciente] || '') : '';
        let procedimento = '';
        if (mapaCols.procedimento >= 0 && celulas[mapaCols.procedimento]) {
          procedimento = celulas[mapaCols.procedimento].slice(0, 110);
        } else {
          const candidatasProc = celulas.filter(c => {
            if (!c || c.length < 4) return false;
            const cn = normTexto(c);
            if (cn === normTexto(situacao)) return false;
            if (nomePacienteRef && cn === nomePacienteRef) return false;
            if (/^[\d\s./:\-]+$/.test(c)) return false;
            if (REGEX_AMB_DATA_HORA.test(c) && c.length <= 22) return false;
            return true;
          }).sort((a, b) => b.length - a.length);
          procedimento = (candidatasProc[0] || '').slice(0, 110);
        }

        const unidade = (mapaCols.unidade >= 0 && celulas[mapaCols.unidade])
          ? celulas[mapaCols.unidade].slice(0, 70)
          : '';

        const chaveItem = `${codigo || `idx${rowIdxGlobal}`}|${dataHora}|${normTexto(procedimento)}|${normTexto(unidade)}|${categoria}`;
        if (vistos.has(chaveItem)) continue;
        vistos.add(chaveItem);

        const baseStatusNegDev = (mapaCols.situacao >= 0 && catSituacao && celulas[mapaCols.situacao])
          ? normTexto(celulas[mapaCols.situacao])
          : textoNorm;
        const ehNegado = REGEX_AMB_NEGADO.test(baseStatusNegDev);
        const ehDevolvidaLaranja = !ehNegado && REGEX_AMB_DEVOLVIDA_SIGLA.test(baseStatusNegDev);
        contadores[categoria] = (contadores[categoria] || 0) + 1;
        itens.push({
          codigo,
          dataHora,
          dataNaoVencida,
          negado: ehNegado,
          devolvidaLaranja: ehDevolvidaLaranja,
          situacao,
          categoria,
          procedimento: procedimento || 'Solicitação ambulatorial',
          unidade,
          _rowIdx: linhasDom.length
        });
        linhasDom.push({
          tr,
          codigo,
          categoria,
          dataNaoVencida,
          negado: ehNegado,
          devolvidaLaranja: ehDevolvidaLaranja,
          buscaNorm: normTexto(`${codigo} ${procedimento} ${unidade} ${situacao} ${dataHora} ${textoLinha}`)
        });
        if (ehNegado) {
          destacarLinhaNegadaEscuraAmb(tr, celulasEls);
        } else if (ehDevolvidaLaranja) {
          destacarLinhaDevolvidaLaranjaAmb(tr, celulasEls, celulas);
        } else if (categoria === 'devolvido') {
          destacarLinhaCanceladaAmb(tr, celulasEls);
          let marcouCelStatus = false;
          celulas.forEach((celTxt, colIdx) => {
            if (REGEX_AMB_DEVOLVIDO.test(normTexto(celTxt))) {
              aplicarEstiloImpAmb(celulasEls[colIdx], 'fontWeight', 'font-weight', '700');
              marcouCelStatus = true;
            }
          });
          if (!marcouCelStatus && mapaCols.situacao >= 0) {
            aplicarEstiloImpAmb(celulasEls[mapaCols.situacao], 'fontWeight', 'font-weight', '700');
          }
        } else if (dataNaoVencida) {
          destacarLinhaFuturaTodoVerdeAmb(tr, celulasEls, datasNaoVencidas);
        } else {
          destacarLinhaResultadoAmb(tr, categoria, celulasEls, celulas);
        }
      }

      if (itens.length > itensAntes) {
        definirAttrAmb(tabela, 'data-mano-amb-role', 'resultado');
        for (const trHdr of linhasCabecalhoTabela) {
          definirAttrAmb(trHdr, 'data-mano-amb-row', 'header');
        }
      }
    };

    for (const tabela of tabelasPrimarias) {
      processarTabelaAmb(tabela);
    }
    if (itens.length === 0) {
      for (const tabela of tabelasFallback) {
        processarTabelaAmb(tabela);
      }
    }

    const resultado = {
      total: itens.length,
      contadores,
      itens
    };
    if (detectarTelaSisreg() === 'consulta_amb') {
      const stAmbDom = obterEstadoPainelFlutuante();
      stAmbDom.ambLinhasDom = linhasDom;
      stAmbDom.ultimoResultadoAmb = resultado;
      aplicarVisualPaginaAmb(resultado);
    }
    return resultado;
  }

  function definirConteudoEstaticoSvg(el, svgMarkup) {
    if (!el) return;
    try {
      if ('innerHTML' in el || typeof document.createElementNS === 'function') {
        el.innerHTML = svgMarkup;
      }
    } catch (_) {}
  }

  const MANO_SVG = {
    clipboard: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M9 12h6"/><path d="M9 16h4"/></svg>',
    grip: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" opacity="0.72" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
    minus: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    expand: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
    close: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    user: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
    fill: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    trash: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    arrowLeft: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>',
    arrowRight: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>',
    lock: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    bolt: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
    stop: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>',
    drop: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>',
    dock: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="15" y1="4" x2="15" y2="20"/></svg>',
    check: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
  };

  const MANO_FLOAT_CSS = `
    #mano-float-widget, #mano-float-widget *, #mano-float-reabrir, #mano-float-reabrir * {
      box-sizing: border-box !important;
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif !important;
      letter-spacing: normal !important;
      line-height: 1.35 !important;
    }
    #mano-float-widget button *, #mano-float-reabrir * {
      pointer-events: none !important;
    }
    #mano-float-widget {
      position: fixed !important;
      right: 16px;
      bottom: 16px;
      top: auto;
      left: auto;
      width: 336px;
      height: auto !important;
      max-height: calc(100vh - 20px) !important;
      z-index: 2147483647 !important;
      pointer-events: auto !important;
      isolation: isolate !important;
      background: rgba(255, 255, 255, var(--mf-bg-alpha, 0.86)) !important;
      backdrop-filter: blur(10px) !important;
      -webkit-backdrop-filter: blur(10px) !important;
      border: 1px solid rgba(148, 163, 184, 0.65) !important;
      border-radius: 14px !important;
      box-shadow: 0 20px 44px -10px rgba(15, 23, 42, 0.34), 0 0 0 1px rgba(15, 76, 129, 0.14) !important;
      color: #0f172a !important;
      font-size: 12px !important;
      overflow-x: hidden !important;
      overflow-y: auto !important;
      margin: 0 !important;
      padding: 0 !important;
      transition: background-color 180ms ease !important;
    }
    #mano-float-widget:hover:not(.is-adjusting-opacity) {
      background: rgba(255, 255, 255, var(--mf-hover-alpha, 0.96)) !important;
      --mf-card-alpha: var(--mf-hover-card-alpha, 0.90);
    }
    #mano-float-widget[hidden], #mano-float-reabrir[hidden], #mano-float-body[hidden],
    #mano-float-compact-bar[hidden], #mano-float-hdr-mini-steps[hidden],
    #mano-float-bairro-status[hidden], #mano-float-exames[hidden],
    #mano-float-btn-preencher[hidden], #mano-float-btn-limpar[hidden],
    #mano-float-btn-voltar[hidden], #mano-float-btn-avancar[hidden],
    #mano-float-btn-amb-etapa2[hidden], #mano-float-btn-turbo[hidden],
    #mano-float-cmp-voltar[hidden], #mano-float-cmp-avancar[hidden], #mano-float-cmp-turbo[hidden],
    #mano-float-nav-row[hidden], #mano-float-amb-resumo[hidden],
    #mano-float-trava-final[hidden], #mano-float-feedback[hidden],
    #mano-float-resumo-doc[hidden], .mf-stepper-dots[hidden] {
      display: none !important;
    }
    #mano-float-hdr {
      background: linear-gradient(135deg, rgba(10, 37, 64, var(--mf-hdr-alpha, 0.94)) 0%, rgba(15, 76, 129, var(--mf-hdr-alpha, 0.94)) 65%, rgba(29, 78, 216, var(--mf-hdr-alpha, 0.94)) 100%) !important;
      color: #ffffff !important;
      padding: 9px 11px !important;
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      gap: 6px !important;
      cursor: move !important;
      user-select: none !important;
    }
    .mf-hdr-brand {
      display: inline-flex !important;
      align-items: center !important;
      gap: 6px !important;
      font-size: 13px !important;
      font-weight: 800 !important;
      color: #ffffff !important;
      min-width: 0 !important;
      flex: 1 !important;
      overflow: hidden !important;
    }
    .mf-hdr-brand-name {
      white-space: nowrap !important;
      color: #ffffff !important;
    }
    .mf-hdr-badge {
      font-size: 10px !important;
      font-weight: 700 !important;
      background: rgba(255, 255, 255, 0.2) !important;
      padding: 1px 6px !important;
      border-radius: 999px !important;
      color: #fde68a !important;
      flex-shrink: 0 !important;
    }
    #mano-float-hdr-mini-steps {
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      gap: 6px !important;
      padding: 6px 10px !important;
      background: rgba(15, 23, 42, var(--mf-mini-alpha, 0.10)) !important;
      border-bottom: 1px solid rgba(148, 163, 184, 0.35) !important;
      margin-left: 0 !important;
    }
    .mf-mini-dots {
      display: inline-flex !important;
      align-items: center !important;
      gap: 4px !important;
    }
    .mf-mini-step {
      width: 19px !important;
      height: 19px !important;
      border-radius: 999px !important;
      background: #cbd5e1 !important;
      color: #334155 !important;
      font-size: 10px !important;
      font-weight: 800 !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      flex-shrink: 0 !important;
    }
    .mf-mini-step.done { background: #10b981 !important; color: #ffffff !important; }
    .mf-mini-step.active {
      background: #1d4ed8 !important;
      color: #ffffff !important;
      box-shadow: 0 0 0 2px rgba(29, 78, 216, 0.25) !important;
    }
    #mano-float-mini-label {
      font-size: 11px !important;
      font-weight: 800 !important;
      color: #0f4c81 !important;
      white-space: nowrap !important;
    }
    .mf-hdr-btns {
      display: flex !important;
      align-items: center !important;
      gap: 4px !important;
      flex-shrink: 0 !important;
    }
    .mf-icon-btn {
      width: 25px !important;
      height: 25px !important;
      padding: 0 !important;
      margin: 0 !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      background: rgba(255, 255, 255, 0.16) !important;
      color: #ffffff !important;
      border: 1px solid rgba(255, 255, 255, 0.2) !important;
      border-radius: 7px !important;
      cursor: pointer !important;
      transition: background-color 150ms ease, transform 120ms ease !important;
    }
    .mf-icon-btn:hover { background: rgba(255, 255, 255, 0.3) !important; }
    .mf-icon-btn-close:hover { background: #dc2626 !important; border-color: #ef4444 !important; }
    .mf-icon-btn:focus-visible, .mf-btn:focus-visible, #mano-float-reabrir:focus-visible, #mano-float-exames:focus-visible, #mano-float-opacity-slider:focus-visible {
      outline: 2px solid #2563eb !important;
      outline-offset: 2px !important;
    }
    #mano-float-body {
      padding: 9px 11px 10px !important;
      display: flex !important;
      flex-direction: column !important;
      gap: 8px !important;
      background: transparent !important;
    }
    #mano-float-opacity-bar {
      display: flex !important;
      align-items: center !important;
      gap: 6px !important;
      padding: 3px 6px !important;
      border-radius: 8px !important;
      background: rgba(241, 245, 249, var(--mf-card-alpha, 0.72)) !important;
      border: 1px solid rgba(203, 213, 225, 0.8) !important;
      color: #334155 !important;
      font-size: 10.5px !important;
      font-weight: 700 !important;
    }
    #mano-float-opacity-bar svg { color: #0f4c81 !important; flex-shrink: 0 !important; }
    #mano-float-opacity-slider {
      flex: 1 !important;
      height: 5px !important;
      cursor: pointer !important;
      accent-color: #1d4ed8 !important;
      margin: 0 !important;
    }
    #mano-float-opacity-val {
      min-width: 30px !important;
      text-align: right !important;
      color: #0f4c81 !important;
      font-variant-numeric: tabular-nums !important;
    }
    #mano-float-stepper {
      background: rgba(248, 250, 252, var(--mf-card-alpha, 0.72)) !important;
      border: 1px solid #bfdbfe !important;
      border-radius: 10px !important;
      padding: 7px 8px !important;
      display: flex !important;
      flex-direction: column !important;
      gap: 6px !important;
    }
    .mf-stepper-dots {
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      gap: 0 !important;
      padding: 0 4px !important;
    }
    .mf-step-bar {
      width: 24px !important;
      height: 24px !important;
      border-radius: 999px !important;
      background: #e2e8f0 !important;
      color: #64748b !important;
      font-size: 11px !important;
      font-weight: 800 !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      flex-shrink: 0 !important;
      transition: background-color 160ms ease, color 160ms ease, box-shadow 160ms ease !important;
    }
    .mf-step-bar.done { background: #10b981 !important; color: #ffffff !important; }
    .mf-step-bar.active {
      background: #1d4ed8 !important;
      color: #ffffff !important;
      box-shadow: 0 0 0 3px rgba(29, 78, 216, 0.22) !important;
    }
    .mf-step-line {
      flex: 1 !important;
      height: 2.5px !important;
      background: #cbd5e1 !important;
      margin: 0 3px !important;
      border-radius: 2px !important;
    }
    .mf-step-line.done { background: #10b981 !important; }
    #mano-float-stepper-label {
      font-size: 11px !important;
      font-weight: 800 !important;
      color: #ffffff !important;
      background: linear-gradient(135deg, #0f4c81 0%, #1d4ed8 100%) !important;
      border-radius: 999px !important;
      padding: 4px 10px !important;
      text-align: center !important;
    }
    #mano-float-resumo {
      display: flex !important;
      align-items: center !important;
      gap: 8px !important;
      background: rgba(255, 255, 255, var(--mf-card-alpha, 0.76)) !important;
      border: 1px solid #cbd5e1 !important;
      border-radius: 10px !important;
      padding: 8px 10px !important;
      word-break: break-word !important;
    }
    .mf-resumo-ico {
      width: 28px !important;
      height: 28px !important;
      border-radius: 999px !important;
      background: #eff6ff !important;
      color: #1d4ed8 !important;
      flex-shrink: 0 !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
    }
    .mf-resumo-stack {
      display: flex !important;
      flex-direction: column !important;
      gap: 2px !important;
      min-width: 0 !important;
      flex: 1 !important;
    }
    #mano-float-resumo-text {
      font-size: 12.5px !important;
      font-weight: 800 !important;
      color: #0f172a !important;
      line-height: 1.25 !important;
    }
    #mano-float-resumo-doc {
      font-size: 11px !important;
      font-weight: 700 !important;
      color: #475569 !important;
      font-variant-numeric: tabular-nums !important;
      letter-spacing: 0.3px !important;
    }
    #mano-float-bairro-status {
      font-size: 11.5px !important;
      font-weight: 700 !important;
      border-radius: 9px !important;
      padding: 7px 9px !important;
      border: 1px solid rgba(15, 23, 42, 0.08) !important;
    }
    #mano-float-exames {
      width: 100% !important;
      min-height: 54px !important;
      padding: 7px 9px !important;
      border: 1px solid #cbd5e1 !important;
      border-radius: 9px !important;
      font-size: 11.5px !important;
      color: #0f172a !important;
      background: rgba(255, 255, 255, var(--mf-card-alpha, 0.78)) !important;
      resize: vertical !important;
    }
    #mano-float-actions {
      display: grid !important;
      grid-template-columns: 1.55fr 1fr !important;
      gap: 6px !important;
      align-items: stretch !important;
    }
    #mano-float-nav-row {
      display: grid !important;
      grid-template-columns: 1fr 1.85fr !important;
      gap: 6px !important;
      align-items: stretch !important;
    }
    #mano-float-compact-bar {
      padding: 7px 9px !important;
      display: flex !important;
      align-items: center !important;
      gap: 6px !important;
      background: transparent !important;
    }
    .mf-btn {
      height: 38px !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      gap: 5px !important;
      border-radius: 9px !important;
      padding: 0 10px !important;
      margin: 0 !important;
      font-size: 12px !important;
      font-weight: 800 !important;
      cursor: pointer !important;
      border: 1px solid transparent !important;
      text-decoration: none !important;
      transition: background-color 150ms ease, filter 150ms ease, transform 100ms ease !important;
    }
    .mf-btn-sm {
      height: 31px !important;
      font-size: 11.5px !important;
      padding: 0 8px !important;
      border-radius: 8px !important;
    }
    .mf-btn:hover:not(:disabled) { filter: brightness(0.95) !important; }
    .mf-btn:active:not(:disabled) { transform: scale(0.98) !important; }
    .mf-btn:disabled { opacity: 0.48 !important; cursor: not-allowed !important; }
    .mf-btn-fill {
      background: #0f766e !important;
      color: #ffffff !important;
      border-color: #0d9488 !important;
    }
    .mf-btn-clear {
      background: #dc2626 !important;
      color: #ffffff !important;
      border-color: #b91c1c !important;
    }
    .mf-btn-back {
      background: #ffffff !important;
      color: #1e293b !important;
      border-color: #cbd5e1 !important;
    }
    .mf-btn-back:hover:not(:disabled) { background: #f1f5f9 !important; filter: none !important; }
    .mf-btn-next {
      background: linear-gradient(135deg, #0f4c81 0%, #2563eb 100%) !important;
      color: #ffffff !important;
      border-color: #1e40af !important;
      grid-column: auto !important;
    }
    .mf-btn-turbo {
      width: 100% !important;
      height: 38px !important;
      background: linear-gradient(135deg, #facc15 0%, #f59e0b 100%) !important;
      color: #0f172a !important;
      border: 1.5px solid #d97706 !important;
      box-shadow: 0 4px 12px rgba(245, 158, 11, 0.34) !important;
      font-size: 12.5px !important;
      font-weight: 900 !important;
    }
    .mf-btn-turbo.is-running {
      background: linear-gradient(135deg, #dc2626 0%, #b91c1c 100%) !important;
      color: #ffffff !important;
      border-color: #991b1b !important;
      box-shadow: 0 4px 12px rgba(220, 38, 38, 0.34) !important;
    }
    .mf-btn-cmp-back {
      width: 34px !important;
      flex: 0 0 34px !important;
      height: 32px !important;
      padding: 0 !important;
    }
    .mf-btn-cmp-next {
      flex: 1 !important;
      height: 32px !important;
      font-size: 11.5px !important;
      padding: 0 8px !important;
    }
    .mf-btn-cmp-turbo {
      width: auto !important;
      flex: 0 0 auto !important;
      height: 32px !important;
      font-size: 11.5px !important;
      padding: 0 9px !important;
    }
    .mf-btn-next.mf-span-2 {
      grid-column: 1 / -1 !important;
    }
    .mf-btn-back.mf-span-2 {
      grid-column: 1 / -1 !important;
    }
    #mano-float-trava-final {
      display: flex !important;
      align-items: flex-start !important;
      gap: 7px !important;
      font-size: 11px !important;
      font-weight: 700 !important;
      color: #78350f !important;
      background: rgba(255, 251, 235, var(--mf-card-alpha, 0.80)) !important;
      border: 1px solid #f59e0b !important;
      border-radius: 9px !important;
      padding: 7px 9px !important;
    }
    #mano-float-amb-resumo {
      display: flex !important;
      flex-direction: column !important;
      gap: 6px !important;
      background: rgba(248, 250, 252, var(--mf-card-alpha, 0.76)) !important;
      border: 1px solid #cbd5e1 !important;
      border-radius: 9px !important;
      padding: 7px !important;
    }
    .mf-amb-chips {
      display: flex !important;
      flex-wrap: wrap !important;
      gap: 4px !important;
    }
    .mf-amb-chip {
      border: 1px solid #cbd5e1 !important;
      background: #ffffff !important;
      color: #334155 !important;
      border-radius: 999px !important;
      padding: 2px 7px !important;
      font-size: 10.5px !important;
      font-weight: 700 !important;
      cursor: pointer !important;
    }
    .mf-amb-chip.active {
      background: #0f4c81 !important;
      border-color: #0f4c81 !important;
      color: #ffffff !important;
    }
    .mf-amb-chip.cat-agendado { border-color: #86efac !important; color: #166534 !important; }
    .mf-amb-chip.cat-agendado.active { background: #16a34a !important; border-color: #16a34a !important; color: #ffffff !important; }
    .mf-amb-chip.cat-pendente { border-color: #fcd34d !important; color: #92400e !important; }
    .mf-amb-chip.cat-pendente.active { background: #d97706 !important; border-color: #d97706 !important; color: #ffffff !important; }
    .mf-amb-chip.cat-devolvido { border-color: #fca5a5 !important; color: #991b1b !important; }
    .mf-amb-chip.cat-devolvido.active { background: #dc2626 !important; border-color: #dc2626 !important; color: #ffffff !important; }
    .mf-amb-list {
      display: flex !important;
      flex-direction: column !important;
      gap: 5px !important;
      max-height: 220px !important;
      overflow-y: auto !important;
      padding-right: 2px !important;
    }
    .mf-amb-item {
      background: #ffffff !important;
      border: 1px solid #e2e8f0 !important;
      border-left: 3px solid #64748b !important;
      border-radius: 7px !important;
      padding: 5px 7px !important;
      display: flex !important;
      flex-direction: column !important;
      gap: 3px !important;
    }
    .mf-amb-item.cat-agendado { border-left-color: #16a34a !important; }
    .mf-amb-item.cat-agendado-passado {
      background: #f8fafc !important;
      border-color: #cbd5e1 !important;
      border-left: 4px solid #64748b !important;
    }
    .mf-amb-item.cat-agendado-passado .mf-amb-item-proc { color: #334155 !important; }
    .mf-amb-item.cat-pendente { border-left-color: #d97706 !important; }
    .mf-amb-item.cat-devolvido { border-left-color: #dc2626 !important; }
    .mf-btn-amb {
      width: 100% !important;
      background: #0f4c81 !important;
      color: #ffffff !important;
      border-color: #0b3d6b !important;
    }
    .mf-amb-item.is-devolvida-laranja {
      background: #ffedd5 !important;
      border-color: #fb923c !important;
      border-left: 4px solid #ea580c !important;
    }
    .mf-amb-item.is-devolvida-laranja .mf-amb-item-proc {
      color: #9a3412 !important;
    }
    .mf-amb-pill.is-devolvida-laranja {
      background: #fed7aa !important;
      color: #7c2d12 !important;
    }
    .mf-amb-item.is-negado {
      background: #7f1d1d !important;
      border-color: #450a0a !important;
      border-left: 4px solid #450a0a !important;
    }
    .mf-amb-item.is-negado .mf-amb-item-proc {
      color: #ffffff !important;
    }
    .mf-amb-item.is-negado .mf-amb-item-meta {
      color: #fecaca !important;
    }
    .mf-amb-pill.is-negado {
      background: #450a0a !important;
      color: #fecaca !important;
    }
    .mf-amb-item.is-negado .mf-amb-copy-btn {
      background: #991b1b !important;
      color: #ffffff !important;
      border-color: #fca5a5 !important;
    }
    .mf-amb-item.is-futuro {
      background: #dcfce7 !important;
      border-color: #4ade80 !important;
      border-left: 4px solid #16a34a !important;
    }
    .mf-amb-item.is-futuro .mf-amb-item-proc {
      color: #14532d !important;
    }
    .mf-amb-item-proc {
      font-size: 11px !important;
      font-weight: 700 !important;
      color: #0f172a !important;
      word-break: break-word !important;
    }
    .mf-amb-item-unidade {
      font-size: 10px !important;
      font-weight: 600 !important;
      color: #475569 !important;
      word-break: break-word !important;
    }
    .mf-amb-item.is-negado .mf-amb-item-unidade {
      color: #fecaca !important;
    }
    .mf-amb-item.is-devolvida-laranja .mf-amb-item-unidade {
      color: #9a3412 !important;
    }
    .mf-amb-item.is-futuro .mf-amb-item-unidade {
      color: #166534 !important;
    }
    .mf-amb-head {
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      gap: 6px !important;
      font-size: 10.5px !important;
      font-weight: 700 !important;
      color: #334155 !important;
    }
    .mf-amb-refresh-btn {
      border: 1px solid #cbd5e1 !important;
      background: #ffffff !important;
      color: #0f4c81 !important;
      border-radius: 6px !important;
      padding: 2px 7px !important;
      font-size: 10px !important;
      font-weight: 700 !important;
      cursor: pointer !important;
    }
    .mf-amb-refresh-btn:hover { background: #eff6ff !important; }
    .mf-amb-tools {
      display: grid !important;
      grid-template-columns: 1fr 1fr !important;
      gap: 4px !important;
      margin: 2px 0 !important;
    }
    .mf-amb-tool-btn {
      border: 1px solid #cbd5e1 !important;
      background: #ffffff !important;
      color: #0f3a6d !important;
      border-radius: 6px !important;
      padding: 3px 6px !important;
      font-size: 9.5px !important;
      font-weight: 700 !important;
      cursor: pointer !important;
      text-align: center !important;
      white-space: nowrap !important;
      overflow: hidden !important;
      text-overflow: ellipsis !important;
    }
    .mf-amb-tool-btn:hover { background: #eff6ff !important; border-color: #93c5fd !important; }
    .mf-amb-tool-btn.is-active {
      background: #0f3a6d !important;
      color: #ffffff !important;
      border-color: #0a2540 !important;
    }
    .mf-amb-search-wrap {
      margin: 2px 0 !important;
    }
    #mano-float-amb-busca {
      width: 100% !important;
      padding: 4px 8px !important;
      border: 1px solid #94a3b8 !important;
      border-radius: 6px !important;
      font-size: 11px !important;
      background: #ffffff !important;
      color: #0f172a !important;
      box-sizing: border-box !important;
    }
    #mano-float-amb-busca:focus {
      outline: 2px solid #2563eb !important;
      outline-offset: 0 !important;
      border-color: #2563eb !important;
    }
    .mf-amb-jump-btn {
      border: 1px solid #93c5fd !important;
      background: #eff6ff !important;
      color: #1e40af !important;
      border-radius: 5px !important;
      padding: 1px 6px !important;
      font-size: 10px !important;
      font-weight: 700 !important;
      cursor: pointer !important;
    }
    .mf-amb-jump-btn:hover { background: #dbeafe !important; }
    .mf-amb-item-meta {
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      flex-wrap: wrap !important;
      gap: 4px !important;
      font-size: 10px !important;
      color: #475569 !important;
    }
    .mf-amb-pill {
      display: inline-block !important;
      border-radius: 999px !important;
      padding: 1px 6px !important;
      font-size: 9.5px !important;
      font-weight: 700 !important;
    }
    .mf-amb-pill.cat-agendado { background: #dcfce7 !important; color: #166534 !important; }
    .mf-amb-pill.cat-agendado-passado { background: #e2e8f0 !important; color: #334155 !important; }
    .mf-amb-pill.cat-pendente { background: #fef3c7 !important; color: #92400e !important; }
    .mf-amb-pill.cat-devolvido { background: #fee2e2 !important; color: #991b1b !important; }
    .mf-amb-pill.cat-outro { background: #e2e8f0 !important; color: #334155 !important; }
    .mf-amb-date-ok {
      display: inline-block !important;
      background: #dcfce7 !important;
      color: #14532d !important;
      border: 1px solid #86efac !important;
      border-radius: 999px !important;
      padding: 1px 6px !important;
      font-size: 10px !important;
      font-weight: 700 !important;
    }
    .mf-amb-date-vencida {
      color: #64748b !important;
      font-size: 10px !important;
      font-weight: 600 !important;
    }
    .mf-amb-copy-btn {
      border: 1px solid #cbd5e1 !important;
      background: #f8fafc !important;
      color: #0f4c81 !important;
      border-radius: 5px !important;
      padding: 1px 6px !important;
      font-size: 10px !important;
      font-weight: 700 !important;
      cursor: pointer !important;
    }
    .mf-amb-copy-btn:hover { background: #eff6ff !important; }
    .mf-amb-empty {
      font-size: 10.5px !important;
      color: #475569 !important;
      text-align: center !important;
      padding: 4px 2px !important;
    }
    .mf-trava-ico { color: #d97706 !important; flex-shrink: 0 !important; margin-top: 1px !important; display: inline-flex !important; }
    #mano-float-feedback {
      font-size: 11px !important;
      font-weight: 700 !important;
      padding: 6px 11px 8px !important;
      background: rgba(255, 255, 255, var(--mf-card-alpha, 0.72)) !important;
      border-top: 1px solid rgba(148, 163, 184, 0.28) !important;
    }
    #mano-float-footer {
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      flex-wrap: wrap !important;
      gap: 5px !important;
      font-size: 10.5px !important;
      font-weight: 600 !important;
      color: #64748b !important;
      border-top: 1px solid rgba(148, 163, 184, 0.35) !important;
      padding-top: 6px !important;
    }
    .mf-footer-left {
      display: inline-flex !important;
      align-items: center !important;
      gap: 4px !important;
      min-width: 0 !important;
    }
    .mf-sisreg-status-btn {
      border: 1px solid #86efac !important;
      background: #dcfce7 !important;
      color: #14532d !important;
      border-radius: 999px !important;
      padding: 2px 7px !important;
      font-size: 9.5px !important;
      font-weight: 800 !important;
      cursor: pointer !important;
      white-space: nowrap !important;
    }
    .mf-sisreg-status-btn.is-alert {
      border-color: #f59e0b !important;
      background: #fef3c7 !important;
      color: #92400e !important;
    }
    .mf-sisreg-status-btn:hover { filter: brightness(0.96) !important; }
    #mano-float-reabrir {
      position: fixed !important;
      right: 16px !important;
      bottom: 16px !important;
      z-index: 2147483647 !important;
      pointer-events: auto !important;
      isolation: isolate !important;
      display: inline-flex !important;
      align-items: center !important;
      gap: 7px !important;
      background: linear-gradient(135deg, #0b3d6b 0%, #1d4ed8 100%) !important;
      color: #ffffff !important;
      border: 1.5px solid #93c5fd !important;
      border-radius: 999px !important;
      padding: 8px 15px !important;
      font-size: 12px !important;
      font-weight: 700 !important;
      cursor: pointer !important;
      box-shadow: 0 10px 24px rgba(15, 23, 42, 0.28) !important;
      transition: transform 150ms ease, filter 150ms ease !important;
    }
    #mano-float-reabrir:hover { filter: brightness(1.06) !important; transform: translateY(-1px) !important; }
    @media (prefers-reduced-motion: reduce) {
      #mano-float-widget *, #mano-float-reabrir { transition: none !important; }
    }
  `;

  function obterHostUiSisreg() {
    try {
      if (
        typeof window !== 'undefined' &&
        window.top &&
        window.top !== window &&
        window.top.document &&
        window.top.document.body &&
        typeof window.top.document.createElement === 'function' &&
        typeof window.top.document.getElementById === 'function'
      ) {
        const topHost = String((window.top.location && window.top.location.host) || '');
        if (!topHost || topHost === 'sisregiii.saude.gov.br') {
          return { uiWin: window.top, uiDoc: window.top.document, externo: true };
        }
      }
    } catch (_) {}
    return { uiWin: window, uiDoc: document, externo: false };
  }

  function injetarEstilosPainelFlutuante(targetDoc) {
    const doc = targetDoc || document;
    try {
      if (typeof doc.getElementById === 'function' && doc.getElementById('mano-float-styles')) return;
      const parent = doc.head || doc.body;
      if (!parent || typeof parent.appendChild !== 'function' || typeof doc.createElement !== 'function') return;
      const styleEl = doc.createElement('style');
      styleEl.id = 'mano-float-styles';
      styleEl.textContent = MANO_FLOAT_CSS;
      parent.appendChild(styleEl);
    } catch (_) {}
  }

  function atualizarSeloMonitorSisreg(uiDoc, monitor) {
    const btn = uiDoc && typeof uiDoc.getElementById === 'function'
      ? uiDoc.getElementById('mano-float-sisreg-status')
      : null;
    if (!btn) return;
    const m = monitor && typeof monitor === 'object' ? monitor : monitorSisregVazio();
    const alterado = Boolean(m.alterado);
    btn.className = `mf-sisreg-status-btn${alterado ? ' is-alert' : ''}`;
    const dataRef = m.dataAvisoSisreg || m.docModificado || '';
    if (alterado) {
      btn.textContent = '⚠️ SISREG mudou';
      btn.title = `Possível atualização do SISREG III${m.camposAusentes && m.camposAusentes.length ? ` (ausentes: ${m.camposAusentes.join(', ')})` : ''}. Clique para copiar diagnóstico sem PII.`;
    } else if (dataRef) {
      btn.textContent = `🟢 SISREG · ${dataRef}`;
      btn.title = `SISREG III compatível · Última ref.: ${dataRef}${m.docModificado && m.docModificado !== dataRef ? ` · Página: ${m.docModificado}` : ''}.`;
    } else {
      btn.textContent = '🟢 SISREG OK';
      btn.title = 'SISREG III compatível com a versão atual da extensão.';
    }
  }

  function obterContainerUi(uiDoc) {
    if (uiDoc && uiDoc.documentElement && typeof uiDoc.documentElement.appendChild === 'function') {
      return uiDoc.documentElement;
    }
    if (uiDoc && uiDoc.body && typeof uiDoc.body.appendChild === 'function') {
      return uiDoc.body;
    }
    return null;
  }

  function obterLimitesViewportUi(uiWin, uiDoc, box) {
    const docEl = uiDoc && uiDoc.documentElement ? uiDoc.documentElement : null;
    const rawW = typeof uiWin.innerWidth === 'number' && uiWin.innerWidth > 120 ? uiWin.innerWidth : 0;
    const rawH = typeof uiWin.innerHeight === 'number' && uiWin.innerHeight > 120 ? uiWin.innerHeight : 0;
    const cliW = docEl && typeof docEl.clientWidth === 'number' && docEl.clientWidth > 120 ? docEl.clientWidth : rawW;
    const cliH = docEl && typeof docEl.clientHeight === 'number' && docEl.clientHeight > 120 ? docEl.clientHeight : rawH;
    const effW = (rawW && cliW) ? Math.min(rawW, cliW) : (rawW || cliW);
    const effH = (rawH && cliH) ? Math.min(rawH, cliH) : (rawH || cliH);
    const bw = (box && box.offsetWidth) || 336;
    const maxL = effW > 120 ? Math.max(12, effW - bw - 12) : 4000;
    const maxT = effH > 120 ? Math.max(12, effH - 72) : 4000;
    return { maxL, maxT };
  }

  function setEstiloBoxImp(box, prop, val) {
    if (!box || !box.style) return;
    if (typeof box.style.setProperty === 'function') {
      box.style.setProperty(prop, val, 'important');
    } else {
      box.style[prop] = val;
    }
  }

  function aplicarPosicaoDockOuLivre(box, st, uiWin, uiDoc) {
    if (!box || !box.style) return;
    const dock = normalizarDockUiPref(st && st.dock);
    if (dock === 'right') {
      setEstiloBoxImp(box, 'right', '12px');
      setEstiloBoxImp(box, 'top', '88px');
      setEstiloBoxImp(box, 'left', 'auto');
      setEstiloBoxImp(box, 'bottom', 'auto');
      return;
    }
    if (dock === 'left') {
      setEstiloBoxImp(box, 'left', '12px');
      setEstiloBoxImp(box, 'top', '88px');
      setEstiloBoxImp(box, 'right', 'auto');
      setEstiloBoxImp(box, 'bottom', 'auto');
      return;
    }
    if (dock === 'bottom') {
      setEstiloBoxImp(box, 'right', '16px');
      setEstiloBoxImp(box, 'bottom', '16px');
      setEstiloBoxImp(box, 'left', 'auto');
      setEstiloBoxImp(box, 'top', 'auto');
      return;
    }
    if (st && st.posLeft !== null && st.posTop !== null) {
      const { maxL, maxT } = obterLimitesViewportUi(uiWin, uiDoc, box);
      const clampL = Math.max(12, Math.min(Number(st.posLeft) || 12, maxL));
      const clampT = Math.max(12, Math.min(Number(st.posTop) || 12, maxT));
      st.posLeft = clampL;
      st.posTop = clampT;
      setEstiloBoxImp(box, 'left', `${clampL}px`);
      setEstiloBoxImp(box, 'top', `${clampT}px`);
      setEstiloBoxImp(box, 'right', 'auto');
      setEstiloBoxImp(box, 'bottom', 'auto');
    }
  }

  function obterEstadoPainelFlutuante() {
    if (!window.__manoFloatUiState) {
      window.__manoFloatUiState = {
        minimizado: false,
        fechado: false,
        posLeft: null,
        posTop: null,
        dock: '',
        opacidade: 86,
        ambVisualLimpo: true,
        ambFiltrosRecolhidos: false,
        ambBuscaTexto: '',
        ambPaginaFiltroStatus: 'todos',
        ambLinhasDom: [],
        ultimoResultadoAmb: null,
        ultimoResumoAmbVisual: null,
        payload: null,
        ambPayload: null,
        monitor: null,
        ambFiltroCat: 'todos',
        turbo: null,
        turboTimerId: null,
        ultimoMotivoTurbo: '',
        ultimoMotivoTurboSucesso: false,
        ultimoAmbAutoKey: '',
        ultimoAutoPesquisaToken: '',
        ultimoExamesAutoKey: '',
        ultimoAutoPreenchimentoKey: ''
      };
    }
    return window.__manoFloatUiState;
  }

  function obterPayloadKeyTurbo(p) {
    if (!p || typeof p !== 'object') return '';
    return `${p.patient_id || 0}|${p.enviado_em || 0}`;
  }

  function aplicarVariaveisOpacidadePainel(box, opacidade) {
    if (!box || !box.style || typeof box.style.setProperty !== 'function') return 86;
    const op = Math.max(35, Math.min(100, Math.round(Number(opacidade) || 86)));
    const bg = Number((op / 100).toFixed(2));
    const card = Math.max(0.20, Number((bg * 0.80).toFixed(2)));
    const hdr = Math.min(1, Math.max(0.52, Number((bg + 0.14).toFixed(2))));
    const hoverBg = Math.min(0.98, Number((bg + 0.14).toFixed(2)));
    const hoverCard = Math.min(0.96, Number((card + 0.16).toFixed(2)));
    const mini = Math.max(0.06, Number((bg * 0.14).toFixed(2)));
    box.style.setProperty('--mf-bg-alpha', String(bg));
    box.style.setProperty('--mf-card-alpha', String(card));
    box.style.setProperty('--mf-hdr-alpha', String(hdr));
    box.style.setProperty('--mf-hover-alpha', String(hoverBg));
    box.style.setProperty('--mf-hover-card-alpha', String(hoverCard));
    box.style.setProperty('--mf-mini-alpha', String(mini));
    return op;
  }

  function selectObrigatorioSemEscolha(selName) {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false;
    const sel = document.querySelector(`select[name="${selName}"]`);
    if (!sel || sel.disabled || ehElementoDoMano(sel)) return false;
    if (sel.style && sel.style.display === 'none') return false;
    const todasOpts = Array.from(sel.options || []);
    const optSelecionada = (typeof sel.selectedIndex === 'number' && sel.selectedIndex >= 0 && todasOpts[sel.selectedIndex])
      ? todasOpts[sel.selectedIndex]
      : todasOpts.find(o => String((o && o.value) || '').trim() === '');
    const txtSelNorm = normTexto((optSelecionada && optSelecionada.textContent) || (optSelecionada && optSelecionada.text) || '');
    if (optSelecionada && String(optSelecionada.value || '').trim() === '' && /\b(tod[ao]s?|qualquer|indiferente)\b/.test(txtSelNorm)) {
      return false;
    }
    const opts = todasOpts.filter(o => {
      const v = String((o && o.value) || '').trim();
      const t = normTexto((o && o.textContent) || (o && o.text) || '');
      return v !== '' && !/^(selecione|escolha|--)/.test(t);
    });
    const valAtual = String(sel.value || '').trim();
    return opts.length >= 2 && valAtual === '';
  }

  function avaliarProntidaoTurboEtapa(telaAtual, payload, resFill, statusBairro) {
    if (telaAtual === 'marcar_final' || telaAtual === 'marcar_resumo') {
      return {
        podeAvancar: false,
        concluir: true,
        motivo: '✅ Turbo concluído na Etapa 5/5 — confira os dados e clique manualmente em Enviar no SISREG.'
      };
    }
    if (telaAtual === 'login') {
      return {
        podeAvancar: false,
        concluir: false,
        motivo: 'Turbo parado: faça login manualmente no SISREG.'
      };
    }
    if (telaAtual === 'cadweb_busca') {
      const temCampoBuscaPreenchido = ['nu_cns', 'nu_cpf', 'cpf', 'nome_paciente'].some(nm => {
        const inp = typeof document !== 'undefined' && typeof document.querySelector === 'function'
          ? document.querySelector(`input[name="${nm}"]`)
          : null;
        if (!inp || ehElementoDoMano(inp)) return false;
        const tipo = String(inp.getAttribute?.('type') || inp.type || '').toLowerCase();
        return tipo !== 'hidden' && Boolean(String(inp.value || '').trim());
      });
      const ok = Boolean((payload && resFill && resFill.ok && Array.isArray(resFill.preenchidos) && resFill.preenchidos.length > 0) || temCampoBuscaPreenchido);
      if (!ok) {
        return {
          podeAvancar: false,
          concluir: false,
          motivo: 'Turbo parado na Etapa 1/5: faltam dados (CNS, CPF ou Nome) para pesquisar.'
        };
      }
      return { podeAvancar: true };
    }
    if (telaAtual === 'cadweb_confirmacao') {
      if (statusBairro === 'permitido') {
        return { podeAvancar: true };
      }
      return {
        podeAvancar: false,
        concluir: false,
        motivo: 'Turbo parado na Etapa 2/5: confira o bairro (somente Areias, Estância ou Caçote).'
      };
    }
    if (telaAtual === 'marcar_passo1') {
      const preench = Array.isArray(resFill && resFill.preenchidos) ? resFill.preenchidos : [];
      const avisos = Array.isArray(resFill && resFill.avisos) ? resFill.avisos : [];
      const selPaDom = typeof document !== 'undefined' && typeof document.querySelector === 'function'
        ? document.querySelector('select[name="pa"]')
        : null;
      const paOk = preench.includes('pa') || Boolean(selPaDom && !ehElementoDoMano(selPaDom) && String(selPaDom.value || '').trim() !== '');
      const selProfDom = typeof document !== 'undefined' && typeof document.querySelector === 'function'
        ? document.querySelector('select[name="cpfprofsol"]')
        : null;
      const inpProfDom = typeof document !== 'undefined' && typeof document.querySelector === 'function'
        ? document.querySelector('input[name="nomeprofsol"]')
        : null;
      const profDomOk = Boolean(
        (selProfDom && !ehElementoDoMano(selProfDom) && String(selProfDom.value || '').trim() !== '') ||
        (inpProfDom && !ehElementoDoMano(inpProfDom) && !(inpProfDom.style && inpProfDom.style.display === 'none') && String(inpProfDom.value || '').trim() !== '')
      );
      const profOk = preench.includes('cpfprofsol') || preench.includes('nomeprofsol') || profDomOk;
      if (!paOk) {
        return {
          podeAvancar: false,
          concluir: false,
          motivo: 'Turbo parado na Etapa 3/5: selecione o procedimento (PA) manualmente.'
        };
      }
      if (!profOk) {
        return {
          podeAvancar: false,
          concluir: false,
          motivo: 'Turbo parado na Etapa 3/5: selecione ou digite o profissional solicitante.'
        };
      }
      const avisosReais = avisos.filter(av => {
        const avNorm = normTexto(av);
        if (paOk && avNorm.includes('procedimento ambulatorial')) return false;
        if (profOk && (avNorm.includes('profissional') || avNorm.includes('cpfprofsol') || avNorm.includes('nomeprofsol'))) return false;
        return true;
      });
      if (avisosReais.length > 0) {
        return {
          podeAvancar: false,
          concluir: false,
          motivo: `Turbo parado na Etapa 3/5: ${avisosReais[0]}`
        };
      }
      if (selectObrigatorioSemEscolha('upsexec') || selectObrigatorioSemEscolha('centralexec')) {
        return {
          podeAvancar: false,
          concluir: false,
          motivo: 'Turbo parado na Etapa 3/5: escolha a unidade/central executante manualmente.'
        };
      }
      return { podeAvancar: true };
    }
    if (telaAtual === 'marcar_procedimentos') {
      const preench = Array.isArray(resFill && resFill.preenchidos) ? resFill.preenchidos : [];
      const avisos = Array.isArray(resFill && resFill.avisos) ? resFill.avisos : [];
      if (preench.length === 0) {
        return {
          podeAvancar: false,
          concluir: false,
          motivo: 'Turbo parado na Etapa 4/5: nenhum procedimento marcado automaticamente.'
        };
      }
      if (avisos.length > 0) {
        return {
          podeAvancar: false,
          concluir: false,
          motivo: `Turbo parado na Etapa 4/5: confira os procedimentos (${avisos[0]}).`
        };
      }
      return { podeAvancar: true };
    }
    return {
      podeAvancar: false,
      concluir: false,
      motivo: 'Turbo parado: tela fora do fluxo assistido de 5 etapas.'
    };
  }

  function pararTurboSisreg(motivo, opcoes) {
    const st = obterEstadoPainelFlutuante();
    if (st.turboTimerId !== null && typeof clearTimeout === 'function') {
      clearTimeout(st.turboTimerId);
    }
    st.turboTimerId = null;
    st.turbo = null;
    st.ultimoMotivoTurbo = String(motivo || 'Turbo interrompido pelo operador.');
    st.ultimoMotivoTurboSucesso = Boolean(opcoes && opcoes.sucesso);
    void pararTurboRamSisreg(st.ultimoMotivoTurbo);
    try {
      const { uiDoc } = obterHostUiSisreg();
      const fb = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-feedback') : null;
      if (fb) {
        fb.hidden = false;
        if (fb.style) fb.style.color = st.ultimoMotivoTurboSucesso ? '#065f46' : '#b45309';
        fb.textContent = st.ultimoMotivoTurbo;
      }
      if (TELAS_PAINEL_FLUTUANTE.has(detectarTelaSisreg())) {
        montarOuAtualizarPainelFlutuanteSisreg(st.payload, st.ambPayload);
      }
    } catch {}
    return { ok: true, ativo: false, motivo: st.ultimoMotivoTurbo };
  }

  function executarPassoTurboAtual(opcoes) {
    const st = obterEstadoPainelFlutuante();
    const turbo = st.turbo;
    const telaAtual = detectarTelaSisreg();
    if (!turbo || !turbo.ativo) {
      return { ok: false, ativo: false, motivo: 'Turbo inativo.' };
    }
    if (turbo.expira_em && Date.now() > Number(turbo.expira_em)) {
      return pararTurboSisreg('Turbo parado: tempo limite de 2 minutos atingido.');
    }
    const chaveAtual = obterPayloadKeyTurbo(st.payload);
    if (turbo.payload_key && chaveAtual && turbo.payload_key !== chaveAtual) {
      return pararTurboSisreg('Turbo parado: o paciente em memória foi alterado.');
    }
    if (telaAtual === 'marcar_final' || telaAtual === 'marcar_resumo') {
      if (telaAtual === 'marcar_final' && st.payload) {
        preencherTelaSisreg(st.payload);
      }
      return pararTurboSisreg(
        '✅ Turbo concluído na Etapa 5/5 — confira data, unidade e clique manualmente em Enviar no SISREG.',
        { sucesso: true }
      );
    }
    if (Array.isArray(turbo.etapas_avancadas) && turbo.etapas_avancadas.includes(telaAtual)) {
      return pararTurboSisreg('Turbo pausado: o SISREG manteve a mesma tela (verifique se há aviso ou erro).');
    }

    let resFill = null;
    let statusBairro = null;
    let payloadPasso = st.payload;
    if (telaAtual === 'cadweb_confirmacao') {
      const vb = aplicarSinalizacaoBairroCadweb();
      statusBairro = vb ? vb.status : null;
    } else if (telaAtual === 'marcar_procedimentos') {
      const { uiDoc } = obterHostUiSisreg();
      const elEx = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-exames') : null;
      const txtEx = elEx ? String(elEx.value || '').trim() : '';
      payloadPasso = txtEx
        ? { ...(st.payload || {}), procedimento_nome: txtEx }
        : st.payload;
      resFill = payloadPasso ? preencherTelaSisreg(payloadPasso) : { ok: false, preenchidos: [], avisos: ['Sem paciente na memória.'] };
    } else if (telaAtual === 'cadweb_busca' || telaAtual === 'marcar_passo1') {
      resFill = st.payload ? preencherTelaSisreg(st.payload) : { ok: false, preenchidos: [], avisos: ['Sem paciente na memória.'] };
    }

    const avaliacao = avaliarProntidaoTurboEtapa(telaAtual, payloadPasso, resFill, statusBairro);
    if (!avaliacao.podeAvancar) {
      return pararTurboSisreg(avaliacao.motivo, { sucesso: Boolean(avaliacao.concluir) });
    }

    const novasEtapas = [...(Array.isArray(turbo.etapas_avancadas) ? turbo.etapas_avancadas : []), telaAtual];
    const novoTurbo = {
      ...turbo,
      ativo: true,
      etapa_atual: telaAtual,
      etapas_avancadas: novasEtapas
    };
    st.turbo = novoTurbo;

    const dispararAvanco = () => {
      st.turboTimerId = null;
      if (!st.turbo || !st.turbo.ativo) return;
      const resAv = avancarFaseIntermediariaSisreg();
      if (!resAv || !resAv.ok) {
        pararTurboSisreg((resAv && resAv.motivo) || 'Turbo parado: não foi possível avançar nesta tela.');
      }
    };

    const nomesEtapaCurto = {
      cadweb_busca: 'Etapa 1/5',
      cadweb_confirmacao: 'Etapa 2/5',
      marcar_passo1: 'Etapa 3/5',
      marcar_procedimentos: 'Etapa 4/5'
    };

    try {
      const { uiDoc } = obterHostUiSisreg();
      const fb = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-feedback') : null;
      if (fb) {
        fb.hidden = false;
        if (fb.style) fb.style.color = '#1d4ed8';
        fb.textContent = `⚡ Turbo avançando (${nomesEtapaCurto[telaAtual] || telaAtual})... para na Etapa 5/5.`;
      }
    } catch {}

    const agendarDisparo = () => {
      if (!st.turbo || !st.turbo.ativo) return;
      if (typeof setTimeout === 'function') {
        if (st.turboTimerId !== null && typeof clearTimeout === 'function') {
          clearTimeout(st.turboTimerId);
        }
        st.turboTimerId = setTimeout(dispararAvanco, 350);
      } else {
        dispararAvanco();
      }
    };

    if (opcoes && opcoes.imediato === true) {
      void salvarTurboRamSisreg(novoTurbo);
      dispararAvanco();
    } else {
      void salvarTurboRamSisreg(novoTurbo).then(agendarDisparo, agendarDisparo);
    }
    return { ok: true, ativo: true, tela: telaAtual };
  }

  function iniciarTurboSisreg(opcoes) {
    const st = obterEstadoPainelFlutuante();
    const telaAtual = detectarTelaSisreg();
    if (telaAtual === 'marcar_final' || telaAtual === 'marcar_resumo') {
      if (telaAtual === 'marcar_final' && st.payload) preencherTelaSisreg(st.payload);
      return pararTurboSisreg(
        'Você já está na Etapa 5/5 — confira e clique manualmente em Enviar no SISREG.',
        { sucesso: true }
      );
    }
    if (!['cadweb_busca', 'cadweb_confirmacao', 'marcar_passo1', 'marcar_procedimentos'].includes(telaAtual)) {
      return pararTurboSisreg('Abra uma das etapas 1 a 4 do SISREG para usar o modo Turbo.');
    }
    if (!st.payload && telaAtual !== 'cadweb_confirmacao') {
      return pararTurboSisreg('Envie um paciente pela Prévia Regulação ou /admin/regulaai antes de usar o Turbo.');
    }
    const now = Date.now();
    st.ultimoMotivoTurbo = '';
    st.ultimoMotivoTurboSucesso = false;
    st.turbo = {
      ativo: true,
      iniciado_em: now,
      expira_em: now + 120000,
      payload_key: obterPayloadKeyTurbo(st.payload),
      etapa_atual: telaAtual,
      etapas_avancadas: [],
      ultimo_motivo: ''
    };
    try { montarOuAtualizarPainelFlutuanteSisreg(st.payload, st.ambPayload); } catch {}
    return executarPassoTurboAtual(opcoes);
  }

  function iniciarObservadorResultadosAmb() {
    try {
      if (window.__regulaAiAmbObserverAtivo) return;
      if (typeof MutationObserver !== 'function' || !document.body) return;
      window.__regulaAiAmbObserverAtivo = true;
      let timerId = null;
      const obs = new MutationObserver(mutations => {
        if (detectarTelaSisreg() !== 'consulta_amb') return;
        const relevante = Array.isArray(mutations) && mutations.some(m => {
          const alvo = m && m.target;
          return alvo && !ehElementoDoMano(alvo);
        });
        if (!relevante) return;
        if (timerId !== null && typeof clearTimeout === 'function') clearTimeout(timerId);
        const atualizar = () => {
          timerId = null;
          if (detectarTelaSisreg() !== 'consulta_amb') return;
          const { uiDoc } = obterHostUiSisreg();
          const node = typeof uiDoc.getElementById === 'function'
            ? uiDoc.getElementById('mano-float-amb-resumo')
            : null;
          if (node) renderizarResumoAmbPainel(node, obterEstadoPainelFlutuante());
        };
        if (typeof setTimeout === 'function') {
          timerId = setTimeout(atualizar, 260);
        } else {
          atualizar();
        }
      });
      obs.observe(document.body, { childList: true, subtree: true });
    } catch (_) {}
  }

  function rankPrioridadeItemAmb(item) {
    if (!item) return 4;
    if ((item.categoria === 'agendado' || (item.categoria !== 'devolvido' && item.dataNaoVencida)) && item.dataNaoVencida) {
      return 0;
    }
    if (item.categoria === 'agendado') return 1;
    if (item.categoria === 'pendente') return 2;
    if (item.categoria === 'devolvido') return 3;
    return 4;
  }

  function atualizarListaCardsAmbPainel(listContainer, res, st) {
    if (!listContainer) return;
    while (listContainer.firstChild) listContainer.removeChild(listContainer.firstChild);
    const containerDoc = (listContainer && listContainer.ownerDocument) || obterHostUiSisreg().uiDoc || document;
    const filtroAtual = (st && st.ambFiltroCat) || 'todos';
    const termoBusca = (st && st.ambBuscaTexto) || '';
    const linhasDom = (st && Array.isArray(st.ambLinhasDom)) ? st.ambLinhasDom : [];

    const filtrados = (res && Array.isArray(res.itens) ? res.itens : []).filter(item =>
      itemCombinaBuscaAmb(item, termoBusca, filtroAtual)
    );
    const ordenados = filtrados.slice().sort((a, b) => rankPrioridadeItemAmb(a) - rankPrioridadeItemAmb(b));

    const listEl = containerDoc.createElement('div');
    listEl.className = 'mf-amb-list';
    if (ordenados.length === 0) {
      const semEl = containerDoc.createElement('div');
      semEl.className = 'mf-amb-empty';
      semEl.textContent = termoBusca
        ? `Nenhum item encontrado para "${termoBusca}".`
        : 'Nenhum item nesta categoria.';
      listEl.appendChild(semEl);
    } else {
      for (const item of ordenados) {
        const card = containerDoc.createElement('div');
        const ehAgPassado = item.categoria === 'agendado' && !item.dataNaoVencida;
        const catCardVisual = item.dataNaoVencida
          ? 'agendado'
          : (ehAgPassado ? 'agendado-passado' : item.categoria);
        const extraCardCls = item.negado
          ? ' is-negado'
          : (item.devolvidaLaranja ? ' is-devolvida-laranja' : (item.dataNaoVencida ? ' is-futuro' : ''));
        card.className = `mf-amb-item cat-${catCardVisual}${extraCardCls}`;
        const procEl = containerDoc.createElement('div');
        procEl.className = 'mf-amb-item-proc';
        procEl.textContent = item.procedimento;
        card.appendChild(procEl);

        if (item.unidade) {
          const uniEl = containerDoc.createElement('div');
          uniEl.className = 'mf-amb-item-unidade';
          uniEl.textContent = item.unidade;
          card.appendChild(uniEl);
        }

        const metaEl = containerDoc.createElement('div');
        metaEl.className = 'mf-amb-item-meta';

        const pill = containerDoc.createElement('span');
        const catPillVisual = ehAgPassado ? 'agendado-passado' : item.categoria;
        const extraPillCls = item.negado ? ' is-negado' : (item.devolvidaLaranja ? ' is-devolvida-laranja' : '');
        pill.className = `mf-amb-pill cat-${catPillVisual}${extraPillCls}`;
        pill.textContent = item.situacao || rotuloCategoriaAmb(item.categoria);
        metaEl.appendChild(pill);

        if (item.dataHora) {
          const dtEl = containerDoc.createElement('span');
          dtEl.className = item.dataNaoVencida ? 'mf-amb-date-ok' : 'mf-amb-date-vencida';
          dtEl.textContent = item.dataHora;
          metaEl.appendChild(dtEl);
        }

        if (item.codigo) {
          const btnCod = containerDoc.createElement('button');
          btnCod.type = 'button';
          btnCod.className = 'mf-amb-copy-btn';
          btnCod.textContent = `Copiar ${item.codigo}`;
          if (typeof btnCod.addEventListener === 'function') {
            btnCod.addEventListener('click', () => {
              if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                void navigator.clipboard.writeText(item.codigo).then(() => {
                  btnCod.textContent = 'Copiado!';
                }).catch(() => {});
              }
            });
          }
          metaEl.appendChild(btnCod);
        }

        const regDom = (typeof item._rowIdx === 'number' && linhasDom[item._rowIdx])
          ? linhasDom[item._rowIdx]
          : (item.codigo ? linhasDom.find(r => r && r.codigo === item.codigo) : null);
        if (regDom && regDom.tr) {
          const btnVer = containerDoc.createElement('button');
          btnVer.type = 'button';
          btnVer.className = 'mf-amb-jump-btn';
          btnVer.textContent = '📍 Ver';
          if (typeof btnVer.addEventListener === 'function') {
            btnVer.addEventListener('click', () => {
              for (const outro of linhasDom) {
                if (outro && outro.tr) definirAttrAmb(outro.tr, 'data-mano-amb-match', '0');
              }
              definirAttrAmb(regDom.tr, 'data-mano-amb-hidden', '0');
              definirAttrAmb(regDom.tr, 'data-mano-amb-match', '1');
              if (typeof regDom.tr.scrollIntoView === 'function') {
                try { regDom.tr.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch {}
              }
            });
          }
          metaEl.appendChild(btnVer);
        }

        card.appendChild(metaEl);
        listEl.appendChild(card);
      }
    }
    listContainer.appendChild(listEl);
  }

  function renderizarResumoAmbPainel(container, st) {
    if (!container) return;
    while (container.firstChild) container.removeChild(container.firstChild);
    const res = extrairResultadosConsultaAmb();
    if (st && typeof st === 'object') {
      st.ultimoResultadoAmb = res;
    }

    const containerDoc = (container && container.ownerDocument) || obterHostUiSisreg().uiDoc || document;
    const headRow = containerDoc.createElement('div');
    headRow.className = 'mf-amb-head';
    const headTxt = containerDoc.createElement('span');
    headTxt.textContent = res && res.total > 0
      ? `${res.total} solicitação(ões)`
      : 'Consulta AMB';
    const btnRefresh = containerDoc.createElement('button');
    btnRefresh.type = 'button';
    btnRefresh.className = 'mf-amb-refresh-btn';
    btnRefresh.textContent = '🔄 Atualizar';
    if (typeof btnRefresh.addEventListener === 'function') {
      btnRefresh.addEventListener('click', () => {
        renderizarResumoAmbPainel(container, st);
      });
    }
    headRow.appendChild(headTxt);
    headRow.appendChild(btnRefresh);
    container.appendChild(headRow);

    const toolsRow = containerDoc.createElement('div');
    toolsRow.className = 'mf-amb-tools';
    const btnFiltrosPainel = containerDoc.createElement('button');
    btnFiltrosPainel.id = 'mano-float-amb-btn-filtros';
    btnFiltrosPainel.type = 'button';
    btnFiltrosPainel.className = `mf-amb-tool-btn${st && st.ambFiltrosRecolhidos ? ' is-active' : ''}`;
    btnFiltrosPainel.textContent = st && st.ambFiltrosRecolhidos ? '🔽 Mostrar filtros' : '🔼 Recolher filtros';
    if (typeof btnFiltrosPainel.addEventListener === 'function') {
      btnFiltrosPainel.addEventListener('click', alternarFiltrosPaginaAmb);
    }
    const visualAtivo = !st || st.ambVisualLimpo !== false;
    const btnVisualPainel = containerDoc.createElement('button');
    btnVisualPainel.id = 'mano-float-amb-btn-visual';
    btnVisualPainel.type = 'button';
    btnVisualPainel.className = `mf-amb-tool-btn${visualAtivo ? ' is-active' : ''}`;
    btnVisualPainel.textContent = visualAtivo ? '✨ Visual melhorado' : '📄 Visual original';
    if (typeof btnVisualPainel.addEventListener === 'function') {
      btnVisualPainel.addEventListener('click', alternarVisualLimpoPaginaAmb);
    }
    toolsRow.appendChild(btnFiltrosPainel);
    toolsRow.appendChild(btnVisualPainel);
    container.appendChild(toolsRow);

    if (!res || res.total === 0) {
      const vazioEl = containerDoc.createElement('div');
      vazioEl.className = 'mf-amb-empty';
      vazioEl.textContent = 'Informe ou preencha o CNS e clique em Pesquisar para ver o resumo colorido aqui.';
      container.appendChild(vazioEl);
      return;
    }

    const searchWrap = containerDoc.createElement('div');
    searchWrap.className = 'mf-amb-search-wrap';
    const inpPainelBusca = containerDoc.createElement('input');
    inpPainelBusca.id = 'mano-float-amb-busca';
    inpPainelBusca.type = 'search';
    inpPainelBusca.placeholder = '🔎 Filtrar código, exame ou unidade...';
    inpPainelBusca.value = (st && st.ambBuscaTexto) || '';
    if (typeof inpPainelBusca.setAttribute === 'function') {
      inpPainelBusca.setAttribute('autocomplete', 'off');
      inpPainelBusca.setAttribute('aria-label', 'Filtrar resultados AMB');
    }
    if (typeof inpPainelBusca.addEventListener === 'function') {
      inpPainelBusca.addEventListener('input', () => {
        if (st) st.ambBuscaTexto = String(inpPainelBusca.value || '');
        aplicarFiltroBuscaPaginaAmb();
      });
      inpPainelBusca.addEventListener('keydown', ev => {
        if (ev && ev.key === 'Enter') {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          aplicarFiltroBuscaPaginaAmb({ rolarParaPrimeiro: true });
        } else if (ev && ev.key === 'Escape') {
          if (st) st.ambBuscaTexto = '';
          inpPainelBusca.value = '';
          aplicarFiltroBuscaPaginaAmb();
        }
      });
    }
    searchWrap.appendChild(inpPainelBusca);
    container.appendChild(searchWrap);

    const filtroAtual = st.ambFiltroCat || 'todos';
    const chipsRow = containerDoc.createElement('div');
    chipsRow.className = 'mf-amb-chips';
    const defs = [
      { key: 'todos', label: `Todos (${res.total})`, cls: '' },
      { key: 'agendado', label: `Agendados (${res.contadores.agendado || 0})`, cls: 'cat-agendado' },
      { key: 'pendente', label: `Pendentes (${res.contadores.pendente || 0})`, cls: 'cat-pendente' },
      { key: 'devolvido', label: `Devolvidos (${res.contadores.devolvido || 0})`, cls: 'cat-devolvido' }
    ];
    for (const def of defs) {
      const chip = containerDoc.createElement('button');
      chip.type = 'button';
      chip.className = `mf-amb-chip${def.cls ? ` ${def.cls}` : ''}${filtroAtual === def.key ? ' active' : ''}`;
      chip.textContent = def.label;
      if (typeof chip.addEventListener === 'function') {
        chip.addEventListener('click', () => {
          st.ambFiltroCat = def.key;
          renderizarResumoAmbPainel(container, st);
        });
      }
      chipsRow.appendChild(chip);
    }
    container.appendChild(chipsRow);

    const listContainer = containerDoc.createElement('div');
    listContainer.id = 'mano-float-amb-list-container';
    container.appendChild(listContainer);
    atualizarListaCardsAmbPainel(listContainer, res, st);
  }

  function montarOuAtualizarPainelFlutuanteSisreg(payloadForcado, ambPayloadForcado) {
    const telaAtual = detectarTelaSisreg();
    const { uiWin, uiDoc } = obterHostUiSisreg();
    let existente = typeof uiDoc.getElementById === 'function'
      ? uiDoc.getElementById('mano-float-widget')
      : null;
    let reabrirExistente = typeof uiDoc.getElementById === 'function'
      ? uiDoc.getElementById('mano-float-reabrir')
      : null;

    if (!TELAS_PAINEL_FLUTUANTE.has(telaAtual)) {
      if (existente && typeof existente.remove === 'function') existente.remove();
      if (reabrirExistente && typeof reabrirExistente.remove === 'function') reabrirExistente.remove();
      return null;
    }
    const containerUi = obterContainerUi(uiDoc);
    if (!containerUi) {
      return null;
    }

    if (existente && existente.__manoOwnerWin && existente.__manoOwnerWin !== window) {
      if (typeof existente.remove === 'function') existente.remove();
      existente = null;
    }
    if (reabrirExistente && reabrirExistente.__manoOwnerWin && reabrirExistente.__manoOwnerWin !== window) {
      if (typeof reabrirExistente.remove === 'function') reabrirExistente.remove();
      reabrirExistente = null;
    }

    injetarEstilosPainelFlutuante(uiDoc);

    const st = obterEstadoPainelFlutuante();
    if (payloadForcado !== undefined) {
      st.payload = payloadForcado || null;
    }
    if (ambPayloadForcado !== undefined) {
      st.ambPayload = ambPayloadForcado || null;
    }

    let reabrirBtn = reabrirExistente;
    if (!reabrirBtn) {
      reabrirBtn = uiDoc.createElement('button');
      reabrirBtn.id = 'mano-float-reabrir';
      reabrirBtn.__manoOwnerWin = window;
      reabrirBtn.type = 'button';
      reabrirBtn.hidden = true;
      const reabrirIco = uiDoc.createElement('span');
      definirConteudoEstaticoSvg(reabrirIco, MANO_SVG.clipboard);
      const reabrirLbl = uiDoc.createElement('span');
      reabrirLbl.id = 'mano-float-reabrir-lbl';
      reabrirLbl.textContent = 'RegulaAí · 1/5 ›';
      reabrirBtn.appendChild(reabrirIco);
      reabrirBtn.appendChild(reabrirLbl);
      if (typeof reabrirBtn.addEventListener === 'function') {
        reabrirBtn.addEventListener('click', () => {
          st.fechado = false;
          montarOuAtualizarPainelFlutuanteSisreg(st.payload);
        });
      }
      containerUi.appendChild(reabrirBtn);
    }

    let box = existente;
    if (!box) {
      box = uiDoc.createElement('div');
      box.id = 'mano-float-widget';
      box.__manoOwnerWin = window;
      box.setAttribute?.('data-mano-tela', telaAtual);

      const hdr = uiDoc.createElement('div');
      hdr.id = 'mano-float-hdr';
      const hdrTitle = uiDoc.createElement('div');
      hdrTitle.className = 'mf-hdr-brand';
      const hdrGrip = uiDoc.createElement('span');
      hdrGrip.className = 'mf-hdr-grip';
      hdrGrip.title = 'Arraste para mover o painel';
      definirConteudoEstaticoSvg(hdrGrip, MANO_SVG.grip);
      const hdrIco = uiDoc.createElement('span');
      definirConteudoEstaticoSvg(hdrIco, MANO_SVG.clipboard);
      const hdrName = uiDoc.createElement('span');
      hdrName.className = 'mf-hdr-brand-name';
      hdrName.textContent = 'RegulaAí SISREG';
      const hdrBadge = uiDoc.createElement('span');
      hdrBadge.className = 'mf-hdr-badge';
      hdrBadge.textContent = `v${MANO_EXT_VERSION}`;
      const hdrMiniSteps = uiDoc.createElement('div');
      hdrMiniSteps.id = 'mano-float-hdr-mini-steps';
      hdrMiniSteps.hidden = true;
      const miniDots = uiDoc.createElement('div');
      miniDots.className = 'mf-mini-dots';
      for (let i = 1; i <= 5; i++) {
        const ms = uiDoc.createElement('span');
        ms.id = `mano-float-mini-step-${i}`;
        ms.className = 'mf-mini-step';
        ms.textContent = String(i);
        miniDots.appendChild(ms);
      }
      const miniLabel = uiDoc.createElement('span');
      miniLabel.id = 'mano-float-mini-label';
      miniLabel.textContent = 'Etapa 1/5';
      hdrMiniSteps.appendChild(miniDots);
      hdrMiniSteps.appendChild(miniLabel);
      hdrTitle.appendChild(hdrGrip);
      hdrTitle.appendChild(hdrIco);
      hdrTitle.appendChild(hdrName);
      hdrTitle.appendChild(hdrBadge);

      const hdrBtns = uiDoc.createElement('div');
      hdrBtns.className = 'mf-hdr-btns';

      const btnDock = uiDoc.createElement('button');
      btnDock.id = 'mano-float-dock';
      btnDock.type = 'button';
      btnDock.className = 'mf-icon-btn';
      btnDock.title = 'Alternar margem (Direita / Esquerda / Inferior)';
      btnDock.setAttribute?.('aria-label', 'Alternar posição do painel na margem');
      definirConteudoEstaticoSvg(btnDock, MANO_SVG.dock);

      const btnMin = uiDoc.createElement('button');
      btnMin.id = 'mano-float-min';
      btnMin.type = 'button';
      btnMin.className = 'mf-icon-btn';
      btnMin.title = 'Minimizar ou expandir';
      btnMin.setAttribute?.('aria-label', 'Minimizar painel');
      definirConteudoEstaticoSvg(btnMin, MANO_SVG.minus);

      const btnClose = uiDoc.createElement('button');
      btnClose.id = 'mano-float-close';
      btnClose.type = 'button';
      btnClose.className = 'mf-icon-btn mf-icon-btn-close';
      btnClose.title = 'Fechar painel (pode reabrir a qualquer momento)';
      btnClose.setAttribute?.('aria-label', 'Fechar painel');
      definirConteudoEstaticoSvg(btnClose, MANO_SVG.close);

      hdrBtns.appendChild(btnDock);
      hdrBtns.appendChild(btnMin);
      hdrBtns.appendChild(btnClose);
      hdr.appendChild(hdrTitle);
      hdr.appendChild(hdrBtns);

      const corpo = uiDoc.createElement('div');
      corpo.id = 'mano-float-body';

      const opacityBar = uiDoc.createElement('div');
      opacityBar.id = 'mano-float-opacity-bar';
      const opacityIco = uiDoc.createElement('span');
      definirConteudoEstaticoSvg(opacityIco, MANO_SVG.drop);
      const opacityLbl = uiDoc.createElement('span');
      opacityLbl.textContent = 'Transparência';
      const opacitySlider = uiDoc.createElement('input');
      opacitySlider.id = 'mano-float-opacity-slider';
      opacitySlider.type = 'range';
      opacitySlider.min = '35';
      opacitySlider.max = '100';
      opacitySlider.value = String(st.opacidade || 86);
      opacitySlider.setAttribute?.('aria-label', 'Ajustar transparência do painel');
      const opacityVal = uiDoc.createElement('span');
      opacityVal.id = 'mano-float-opacity-val';
      opacityVal.textContent = `${st.opacidade || 86}%`;
      opacityBar.appendChild(opacityIco);
      opacityBar.appendChild(opacityLbl);
      opacityBar.appendChild(opacitySlider);
      opacityBar.appendChild(opacityVal);

      const stepperEl = uiDoc.createElement('div');
      stepperEl.id = 'mano-float-stepper';
      const stepperDots = uiDoc.createElement('div');
      stepperDots.className = 'mf-stepper-dots';
      for (let i = 1; i <= 5; i++) {
        const bar = uiDoc.createElement('span');
        bar.id = `mano-float-step-bar-${i}`;
        bar.className = 'mf-step-bar';
        bar.textContent = String(i);
        stepperDots.appendChild(bar);
        if (i < 5) {
          const ln = uiDoc.createElement('span');
          ln.id = `mano-float-step-line-${i}`;
          ln.className = 'mf-step-line';
          stepperDots.appendChild(ln);
        }
      }
      const stepperLabel = uiDoc.createElement('div');
      stepperLabel.id = 'mano-float-stepper-label';
      stepperEl.appendChild(stepperDots);
      stepperEl.appendChild(stepperLabel);

      const resumoEl = uiDoc.createElement('div');
      resumoEl.id = 'mano-float-resumo';
      const resumoIco = uiDoc.createElement('span');
      resumoIco.className = 'mf-resumo-ico';
      definirConteudoEstaticoSvg(resumoIco, MANO_SVG.user);
      const resumoStack = uiDoc.createElement('div');
      resumoStack.className = 'mf-resumo-stack';
      const resumoText = uiDoc.createElement('span');
      resumoText.id = 'mano-float-resumo-text';
      const resumoDoc = uiDoc.createElement('span');
      resumoDoc.id = 'mano-float-resumo-doc';
      resumoDoc.hidden = true;
      resumoStack.appendChild(resumoText);
      resumoStack.appendChild(resumoDoc);
      resumoEl.appendChild(resumoIco);
      resumoEl.appendChild(resumoStack);

      const bairroStatusEl = uiDoc.createElement('div');
      bairroStatusEl.id = 'mano-float-bairro-status';
      bairroStatusEl.hidden = true;

      const examesEl = uiDoc.createElement('textarea');
      examesEl.id = 'mano-float-exames';
      examesEl.rows = 2;
      examesEl.placeholder = 'Exames (1 por linha ou vírgula)';
      examesEl.hidden = true;

      const acoesRow = uiDoc.createElement('div');
      acoesRow.id = 'mano-float-actions';

      const btnPreencher = uiDoc.createElement('button');
      btnPreencher.id = 'mano-float-btn-preencher';
      btnPreencher.type = 'button';
      btnPreencher.className = 'mf-btn mf-btn-sm mf-btn-fill';
      const btnPreencherIco = uiDoc.createElement('span');
      definirConteudoEstaticoSvg(btnPreencherIco, MANO_SVG.fill);
      const btnPreencherLbl = uiDoc.createElement('span');
      btnPreencherLbl.id = 'mano-float-preencher-lbl';
      btnPreencher.appendChild(btnPreencherIco);
      btnPreencher.appendChild(btnPreencherLbl);

      const btnLimpar = uiDoc.createElement('button');
      btnLimpar.id = 'mano-float-btn-limpar';
      btnLimpar.type = 'button';
      btnLimpar.className = 'mf-btn mf-btn-sm mf-btn-clear';
      btnLimpar.title = 'Descartar paciente da memória RAM';
      btnLimpar.setAttribute?.('aria-label', 'Descartar paciente da memória RAM');
      const btnLimparIco = uiDoc.createElement('span');
      definirConteudoEstaticoSvg(btnLimparIco, MANO_SVG.trash);
      const btnLimparLbl = uiDoc.createElement('span');
      btnLimparLbl.textContent = 'Descartar';
      btnLimpar.appendChild(btnLimparIco);
      btnLimpar.appendChild(btnLimparLbl);

      acoesRow.appendChild(btnPreencher);
      acoesRow.appendChild(btnLimpar);

      const navRow = uiDoc.createElement('div');
      navRow.id = 'mano-float-nav-row';

      const btnVoltar = uiDoc.createElement('button');
      btnVoltar.id = 'mano-float-btn-voltar';
      btnVoltar.type = 'button';
      btnVoltar.className = 'mf-btn mf-btn-back';
      btnVoltar.hidden = true;
      const btnVoltarIco = uiDoc.createElement('span');
      definirConteudoEstaticoSvg(btnVoltarIco, MANO_SVG.arrowLeft);
      const btnVoltarLbl = uiDoc.createElement('span');
      btnVoltarLbl.textContent = 'Voltar';
      btnVoltar.appendChild(btnVoltarIco);
      btnVoltar.appendChild(btnVoltarLbl);

      const btnAvancar = uiDoc.createElement('button');
      btnAvancar.id = 'mano-float-btn-avancar';
      btnAvancar.type = 'button';
      btnAvancar.className = 'mf-btn mf-btn-next';
      btnAvancar.hidden = true;
      const btnAvancarLbl = uiDoc.createElement('span');
      btnAvancarLbl.id = 'mano-float-avancar-lbl';
      const btnAvancarIco = uiDoc.createElement('span');
      definirConteudoEstaticoSvg(btnAvancarIco, MANO_SVG.arrowRight);
      btnAvancar.appendChild(btnAvancarLbl);
      btnAvancar.appendChild(btnAvancarIco);

      navRow.appendChild(btnVoltar);
      navRow.appendChild(btnAvancar);

      const ambResumoEl = uiDoc.createElement('div');
      ambResumoEl.id = 'mano-float-amb-resumo';
      ambResumoEl.hidden = true;

      const travaFinalEl = uiDoc.createElement('div');
      travaFinalEl.id = 'mano-float-trava-final';
      travaFinalEl.hidden = true;
      const travaIco = uiDoc.createElement('span');
      travaIco.className = 'mf-trava-ico';
      definirConteudoEstaticoSvg(travaIco, MANO_SVG.lock);
      const travaTxt = uiDoc.createElement('span');
      travaTxt.textContent = 'Última fase: botão Passar proibido — confira e clique manualmente em Enviar no SISREG.';
      travaFinalEl.appendChild(travaIco);
      travaFinalEl.appendChild(travaTxt);

      const feedbackEl = uiDoc.createElement('div');
      feedbackEl.id = 'mano-float-feedback';
      feedbackEl.hidden = true;

      const rodapeEl = uiDoc.createElement('div');
      rodapeEl.id = 'mano-float-footer';
      const rodapeLeft = uiDoc.createElement('span');
      rodapeLeft.className = 'mf-footer-left';
      const rodapeIco = uiDoc.createElement('span');
      definirConteudoEstaticoSvg(rodapeIco, MANO_SVG.lock);
      const rodapeTxt = uiDoc.createElement('span');
      rodapeTxt.id = 'mano-float-footer-txt';
      rodapeTxt.textContent = 'Nunca clica em Enviar/Confirmar final';
      rodapeLeft.appendChild(rodapeIco);
      rodapeLeft.appendChild(rodapeTxt);
      const btnSisregStatus = uiDoc.createElement('button');
      btnSisregStatus.id = 'mano-float-sisreg-status';
      btnSisregStatus.type = 'button';
      btnSisregStatus.className = 'mf-sisreg-status-btn';
      btnSisregStatus.textContent = '🟢 SISREG OK';
      rodapeEl.appendChild(rodapeLeft);
      rodapeEl.appendChild(btnSisregStatus);

      const btnAmbEtapa2 = uiDoc.createElement('button');
      btnAmbEtapa2.id = 'mano-float-btn-amb-etapa2';
      btnAmbEtapa2.type = 'button';
      btnAmbEtapa2.className = 'mf-btn mf-btn-amb';
      btnAmbEtapa2.hidden = true;
      const btnAmbEtapa2Lbl = uiDoc.createElement('span');
      btnAmbEtapa2Lbl.id = 'mano-float-amb-etapa2-lbl';
      btnAmbEtapa2Lbl.textContent = '🔎 Pesquisar AMB';
      btnAmbEtapa2.appendChild(btnAmbEtapa2Lbl);

      const btnTurbo = uiDoc.createElement('button');
      btnTurbo.id = 'mano-float-btn-turbo';
      btnTurbo.type = 'button';
      btnTurbo.className = 'mf-btn mf-btn-turbo';
      btnTurbo.hidden = true;
      const btnTurboIco = uiDoc.createElement('span');
      btnTurboIco.id = 'mano-float-turbo-ico';
      definirConteudoEstaticoSvg(btnTurboIco, MANO_SVG.bolt);
      const btnTurboLbl = uiDoc.createElement('span');
      btnTurboLbl.id = 'mano-float-turbo-lbl';
      btnTurboLbl.textContent = 'Turbo · Ir até a Etapa 5';
      btnTurbo.appendChild(btnTurboIco);
      btnTurbo.appendChild(btnTurboLbl);

      const compactBar = uiDoc.createElement('div');
      compactBar.id = 'mano-float-compact-bar';
      compactBar.hidden = true;
      const cmpVoltar = uiDoc.createElement('button');
      cmpVoltar.id = 'mano-float-cmp-voltar';
      cmpVoltar.type = 'button';
      cmpVoltar.className = 'mf-btn mf-btn-back mf-btn-cmp-back';
      cmpVoltar.title = 'Voltar etapa';
      definirConteudoEstaticoSvg(cmpVoltar, MANO_SVG.arrowLeft);
      const cmpAvancar = uiDoc.createElement('button');
      cmpAvancar.id = 'mano-float-cmp-avancar';
      cmpAvancar.type = 'button';
      cmpAvancar.className = 'mf-btn mf-btn-next mf-btn-cmp-next';
      const cmpAvLbl = uiDoc.createElement('span');
      cmpAvLbl.id = 'mano-float-cmp-avancar-lbl';
      cmpAvLbl.textContent = 'Pesquisar →';
      cmpAvancar.appendChild(cmpAvLbl);
      const cmpTurbo = uiDoc.createElement('button');
      cmpTurbo.id = 'mano-float-cmp-turbo';
      cmpTurbo.type = 'button';
      cmpTurbo.className = 'mf-btn mf-btn-turbo mf-btn-cmp-turbo';
      const cmpTurboLbl = uiDoc.createElement('span');
      cmpTurboLbl.id = 'mano-float-cmp-turbo-lbl';
      cmpTurboLbl.textContent = '⚡ Turbo';
      cmpTurbo.appendChild(cmpTurboLbl);
      compactBar.appendChild(cmpVoltar);
      compactBar.appendChild(cmpAvancar);
      compactBar.appendChild(cmpTurbo);

      corpo.appendChild(opacityBar);
      corpo.appendChild(stepperEl);
      corpo.appendChild(resumoEl);
      corpo.appendChild(bairroStatusEl);
      corpo.appendChild(examesEl);
      corpo.appendChild(acoesRow);
      corpo.appendChild(btnAmbEtapa2);
      corpo.appendChild(navRow);
      corpo.appendChild(btnTurbo);
      corpo.appendChild(ambResumoEl);
      corpo.appendChild(travaFinalEl);
      corpo.appendChild(rodapeEl);

      if (typeof btnSisregStatus.addEventListener === 'function') {
        btnSisregStatus.addEventListener('click', () => {
          const mAtual = inspecionarMudancaSisregTela(st.monitor);
          st.monitor = mAtual;
          void salvarMonitorSisregRam(mAtual);
          atualizarSeloMonitorSisreg(uiDoc, mAtual);
          feedbackEl.hidden = false;
          if (mAtual.alterado) {
            if (feedbackEl.style) feedbackEl.style.color = '#92400e';
            const det = mAtual.camposAusentes.length > 0
              ? `campos ausentes: ${mAtual.camposAusentes.join(', ')}`
              : 'estrutura da tela alterada';
            feedbackEl.textContent = `⚠️ Possível atualização do SISREG (${det}).`;
            try {
              if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                void navigator.clipboard.writeText(JSON.stringify(coletarDiagnosticoSomenteLeitura(), null, 2)).catch(() => {});
              }
            } catch {}
          } else {
            if (feedbackEl.style) feedbackEl.style.color = '#065f46';
            const ref = mAtual.dataAvisoSisreg || mAtual.docModificado || 'não informada pelo site';
            feedbackEl.textContent = `🟢 SISREG III compatível · Última ref.: ${ref}.`;
          }
        });
      }

      if (typeof opacitySlider.addEventListener === 'function') {
        const marcarAjustando = ativo => {
          if (!box || !box.classList) return;
          if (ativo) box.classList.add('is-adjusting-opacity');
          else box.classList.remove('is-adjusting-opacity');
        };
        opacitySlider.addEventListener('mousedown', () => marcarAjustando(true));
        opacitySlider.addEventListener('pointerdown', () => marcarAjustando(true));
        opacitySlider.addEventListener('mouseup', () => marcarAjustando(false));
        opacitySlider.addEventListener('pointerup', () => marcarAjustando(false));
        opacitySlider.addEventListener('change', () => marcarAjustando(false));
        opacitySlider.addEventListener('blur', () => marcarAjustando(false));
        opacitySlider.addEventListener('input', () => {
          const val = aplicarVariaveisOpacidadePainel(box, opacitySlider.value);
          st.opacidade = val;
          opacityVal.textContent = `${val}%`;
          void persistirUiPrefsEstado(st);
        });
      }

      const acionarToggleTurbo = () => {
        if (st.turbo && st.turbo.ativo) {
          pararTurboSisreg('Turbo parado pelo operador.');
        } else {
          iniciarTurboSisreg();
        }
      };
      if (typeof btnTurbo.addEventListener === 'function') {
        btnTurbo.addEventListener('click', acionarToggleTurbo);
      }
      if (typeof cmpTurbo.addEventListener === 'function') {
        cmpTurbo.addEventListener('click', acionarToggleTurbo);
      }
      if (typeof cmpVoltar.addEventListener === 'function') {
        cmpVoltar.addEventListener('click', () => {
          const resVol = voltarFaseSisreg();
          feedbackEl.hidden = false;
          if (resVol && resVol.ok) {
            if (feedbackEl.style) feedbackEl.style.color = '#334155';
            feedbackEl.textContent = `Voltando (${resVol.acao || 'Voltar'})...`;
          }
        });
      }
      if (typeof cmpAvancar.addEventListener === 'function') {
        cmpAvancar.addEventListener('click', () => {
          const resAv = avancarFaseIntermediariaSisreg();
          feedbackEl.hidden = false;
          if (resAv && resAv.ok) {
            if (feedbackEl.style) feedbackEl.style.color = '#1d4ed8';
            feedbackEl.textContent = `Avançando (${resAv.acao || 'Continuar'})...`;
          }
        });
      }

      if (typeof btnAmbEtapa2.addEventListener === 'function') {
        btnAmbEtapa2.addEventListener('click', () => {
          const cns15 = extrairCnsDaTelaCadwebConfirmacao() || extrairCnsConsultaAmb(st.payload);
          feedbackEl.hidden = false;
          if (!cns15) {
            if (feedbackEl.style) feedbackEl.style.color = '#b91c1c';
            feedbackEl.textContent = 'CNS de 15 dígitos não localizado nesta tela.';
            return;
          }
          if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
            chrome.runtime.sendMessage({
              type: 'REGULAAI_BG_ABRIR_AMB_SISREG',
              payload: {
                cns: cns15,
                nome_ref: (st.payload && st.payload.nome_paciente) || '',
                patient_id: (st.payload && st.payload.patient_id) || null,
                auto_pesquisar: true,
                forcar_nova_aba: true
              }
            }, () => {});
            if (feedbackEl.style) feedbackEl.style.color = '#065f46';
            feedbackEl.textContent = `🔎 Abrindo Pesquisa AMB com CNS ${cns15} em nova aba...`;
          } else if (typeof window.open === 'function') {
            window.open('https://sisregiii.saude.gov.br/cgi-bin/gerenciador_solicitacao', '_blank', 'noopener,noreferrer');
            if (feedbackEl.style) feedbackEl.style.color = '#065f46';
            feedbackEl.textContent = `🔎 Pesquisa AMB aberta (CNS ${cns15}).`;
          }
        });
      }

      box.appendChild(hdr);
      box.appendChild(hdrMiniSteps);
      box.appendChild(compactBar);
      box.appendChild(corpo);
      box.appendChild(feedbackEl);
      containerUi.appendChild(box);

      if (typeof btnDock.addEventListener === 'function') {
        btnDock.addEventListener('click', () => {
          const atual = normalizarDockUiPref(st.dock);
          const proximo = atual === 'right' ? 'left' : (atual === 'left' ? 'bottom' : 'right');
          st.dock = proximo;
          st.posLeft = null;
          st.posTop = null;
          aplicarPosicaoDockOuLivre(box, st, uiWin, uiDoc);
          void persistirUiPrefsEstado(st);
        });
      }

      if (typeof btnMin.addEventListener === 'function') {
        btnMin.addEventListener('click', () => {
          st.minimizado = !st.minimizado;
          void persistirUiPrefsEstado(st);
          montarOuAtualizarPainelFlutuanteSisreg(st.payload);
        });
      }

      if (typeof btnClose.addEventListener === 'function') {
        btnClose.addEventListener('click', () => {
          st.fechado = true;
          montarOuAtualizarPainelFlutuanteSisreg(st.payload);
        });
      }

      if (typeof examesEl.addEventListener === 'function') {
        examesEl.addEventListener('input', () => {
          const temEx = Boolean(String(examesEl.value || '').trim());
          btnPreencher.disabled = !(st.payload || temEx);
        });
      }

      if (typeof btnPreencher.addEventListener === 'function') {
        btnPreencher.addEventListener('click', () => {
          const telaClick = detectarTelaSisreg();
          let payloadEfetivo = st.payload;
          if (telaClick === 'consulta_amb') {
            const cnsAmbClick = extrairCnsConsultaAmb(st.ambPayload) || extrairCnsConsultaAmb(st.payload);
            if (!cnsAmbClick) return;
            payloadEfetivo = { cns: cnsAmbClick };
          } else if (telaClick === 'marcar_procedimentos') {
            const txtEx = String(examesEl.value || '').trim();
            payloadEfetivo = { ...(st.payload || {}), procedimento_nome: txtEx || st.payload?.procedimento_nome || '' };
          }
          if (!payloadEfetivo) return;
          const res = preencherTelaSisreg(payloadEfetivo);
          feedbackEl.hidden = false;
          if (res && res.ok && Array.isArray(res.preenchidos) && res.preenchidos.length > 0) {
            if (feedbackEl.style) feedbackEl.style.color = res.avisos && res.avisos.length > 0 && !res.documentoTipo ? '#92400e' : '#065f46';
            const tipoDocTag = res.documentoTipo ? ` (${res.documentoTipo})` : '';
            const paTag = res.paSelecionado ? ` · PA: ${res.paSelecionado}` : '';
            const av = res.avisos && res.avisos.length > 0 ? ` — ${res.avisos.join('; ')}` : '';
            feedbackEl.textContent = `Preenchido: ${res.preenchidos.join(', ')}${tipoDocTag}${paTag}${av}`;
          } else {
            if (feedbackEl.style) feedbackEl.style.color = '#b91c1c';
            const av = res && res.avisos && res.avisos.length > 0 ? res.avisos.join('; ') : 'Nenhum campo encontrado nesta tela.';
            feedbackEl.textContent = av;
          }
        });
      }

      if (typeof btnVoltar.addEventListener === 'function') {
        btnVoltar.addEventListener('click', () => {
          const resVol = voltarFaseSisreg();
          feedbackEl.hidden = false;
          if (resVol && resVol.ok) {
            if (feedbackEl.style) feedbackEl.style.color = '#334155';
            feedbackEl.textContent = `Voltando (${resVol.acao || 'Voltar'})...`;
          } else {
            if (feedbackEl.style) feedbackEl.style.color = '#b91c1c';
            feedbackEl.textContent = resVol?.motivo || 'Não foi possível voltar nesta tela.';
          }
        });
      }

      if (typeof btnAvancar.addEventListener === 'function') {
        btnAvancar.addEventListener('click', () => {
          const resAv = avancarFaseIntermediariaSisreg();
          feedbackEl.hidden = false;
          if (resAv && resAv.ok) {
            if (feedbackEl.style) feedbackEl.style.color = '#1d4ed8';
            feedbackEl.textContent = `Avançando (${resAv.acao || 'Continuar'})...`;
          } else {
            if (feedbackEl.style) feedbackEl.style.color = '#b91c1c';
            feedbackEl.textContent = resAv?.motivo || 'Não foi possível passar de fase.';
          }
        });
      }

      if (typeof btnLimpar.addEventListener === 'function') {
        btnLimpar.addEventListener('click', () => {
          const ehAmb = detectarTelaSisreg() === 'consulta_amb';
          if (ehAmb) {
            void limparConsultaAmbRamSisreg().then(() => {
              st.ambPayload = null;
              st.ultimoAmbAutoKey = '';
              feedbackEl.hidden = false;
              if (feedbackEl.style) feedbackEl.style.color = '#475569';
              feedbackEl.textContent = 'CNS AMB removido da memória RAM.';
              montarOuAtualizarPainelFlutuanteSisreg(st.payload, null);
            });
            return;
          }
          void limparPayloadRamSisreg().then(() => {
            st.payload = null;
            if (st.turbo) pararTurboSisreg('Paciente descartado.');
            feedbackEl.hidden = false;
            if (feedbackEl.style) feedbackEl.style.color = '#475569';
            feedbackEl.textContent = 'Memória RAM limpa.';
            montarOuAtualizarPainelFlutuanteSisreg(null, st.ambPayload);
          });
        });
      }

      if (typeof hdr.addEventListener === 'function' && typeof uiDoc.addEventListener === 'function') {
        let arrastando = false;
        let moveu = false;
        let offX = 0;
        let offY = 0;
        let iframesSalvos = [];
        const restaurarIframes = () => {
          for (const item of iframesSalvos) {
            try {
              if (item.el && item.el.style) {
                item.el.style.pointerEvents = item.prev || '';
              }
            } catch {}
          }
          iframesSalvos = [];
        };
        const desabilitarIframes = () => {
          if (iframesSalvos.length > 0 || typeof uiDoc.querySelectorAll !== 'function') return;
          try {
            const lista = Array.from(uiDoc.querySelectorAll('iframe') || []);
            for (const el of lista) {
              if (el && el.style) {
                iframesSalvos.push({ el, prev: el.style.pointerEvents || '' });
                el.style.pointerEvents = 'none';
              }
            }
          } catch {}
        };
        const finalizarArraste = salvar => {
          const estava = arrastando;
          const haviaMov = moveu;
          arrastando = false;
          moveu = false;
          restaurarIframes();
          if (estava && salvar && haviaMov) {
            st.dock = '';
            void persistirUiPrefsEstado(st);
          }
        };
        hdr.addEventListener('mousedown', ev => {
          if (ev.target === btnDock || ev.target === btnMin || ev.target === btnClose || (typeof ev.target?.closest === 'function' && ev.target.closest('.mf-hdr-btns'))) return;
          if (typeof box.getBoundingClientRect !== 'function') return;
          const rect = box.getBoundingClientRect();
          arrastando = true;
          moveu = false;
          offX = ev.clientX - rect.left;
          offY = ev.clientY - rect.top;
          desabilitarIframes();
        });
        hdr.addEventListener('dblclick', ev => {
          if (ev.target === btnDock || ev.target === btnMin || ev.target === btnClose || (typeof ev.target?.closest === 'function' && ev.target.closest('.mf-hdr-btns'))) return;
          finalizarArraste(false);
          st.dock = 'right';
          st.posLeft = null;
          st.posTop = null;
          aplicarPosicaoDockOuLivre(box, st, uiWin, uiDoc);
          void persistirUiPrefsEstado(st);
        });
        const onMouseMove = ev => {
          if (!arrastando || !box.style) return;
          if (typeof ev.buttons === 'number' && ev.buttons === 0) {
            finalizarArraste(true);
            return;
          }
          const { maxL, maxT } = obterLimitesViewportUi(uiWin, uiDoc, box);
          const x = Math.max(12, Math.min(ev.clientX - offX, maxL));
          const y = Math.max(12, Math.min(ev.clientY - offY, maxT));
          moveu = true;
          st.dock = '';
          st.posLeft = x;
          st.posTop = y;
          setEstiloBoxImp(box, 'left', `${x}px`);
          setEstiloBoxImp(box, 'top', `${y}px`);
          setEstiloBoxImp(box, 'right', 'auto');
          setEstiloBoxImp(box, 'bottom', 'auto');
        };
        const onMouseUp = () => finalizarArraste(true);
        const onWinBlur = () => finalizarArraste(false);
        const onKeyDown = ev => {
          if (arrastando && ev && ev.key === 'Escape') {
            finalizarArraste(false);
          }
        };
        uiDoc.addEventListener('mousemove', onMouseMove);
        uiDoc.addEventListener('mouseup', onMouseUp);
        uiDoc.addEventListener('keydown', onKeyDown);
        if (typeof uiWin.addEventListener === 'function') {
          uiWin.addEventListener('mousemove', onMouseMove, true);
          uiWin.addEventListener('mouseup', onMouseUp, true);
          uiWin.addEventListener('blur', onWinBlur);
        }
        if (uiDoc !== document && typeof document.addEventListener === 'function') {
          document.addEventListener('mouseup', onMouseUp);
        }
        const limparListenersDrag = () => {
          finalizarArraste(false);
          if (typeof uiDoc.removeEventListener === 'function') {
            uiDoc.removeEventListener('mousemove', onMouseMove);
            uiDoc.removeEventListener('mouseup', onMouseUp);
            uiDoc.removeEventListener('keydown', onKeyDown);
          }
          if (typeof uiWin.removeEventListener === 'function') {
            uiWin.removeEventListener('mousemove', onMouseMove, true);
            uiWin.removeEventListener('mouseup', onMouseUp, true);
            uiWin.removeEventListener('blur', onWinBlur);
          }
          if (uiDoc !== document && typeof document.removeEventListener === 'function') {
            document.removeEventListener('mouseup', onMouseUp);
          }
          if (box && box.__manoOwnerWin === window && typeof box.remove === 'function') {
            try { box.remove(); } catch {}
          }
          if (reabrirBtn && reabrirBtn.__manoOwnerWin === window && typeof reabrirBtn.remove === 'function') {
            try { reabrirBtn.remove(); } catch {}
          }
        };
        if (typeof window.addEventListener === 'function') {
          window.addEventListener('pagehide', limparListenersDrag, { once: true });
          window.addEventListener('unload', limparListenersDrag, { once: true });
        }
      }
    }

    const setEstiloBox = (prop, val) => setEstiloBoxImp(box, prop, val);
    box.setAttribute?.('data-mano-tela', telaAtual);
    aplicarPosicaoDockOuLivre(box, st, uiWin, uiDoc);

    const corpoEl = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-body') : null;
    const compactBarNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-compact-bar') : null;
    const hdrMiniStepsNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-hdr-mini-steps') : null;
    const opacitySliderNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-opacity-slider') : null;
    const opacityValNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-opacity-val') : null;
    const minEl = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-min') : null;
    const reabrirLblNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-reabrir-lbl') : null;
    const stepperDotsNode = typeof box.querySelector === 'function' ? box.querySelector('.mf-stepper-dots') : null;
    const stepperLblNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-stepper-label') : null;
    const resumoTextNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-resumo-text') : null;
    const resumoDocNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-resumo-doc') : null;
    const bairroNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-bairro-status') : null;
    const examesNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-exames') : null;
    const btnFillNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-btn-preencher') : null;
    const btnFillLblNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-preencher-lbl') : null;
    const btnClrNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-btn-limpar') : null;
    const navRowNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-nav-row') : null;
    const btnVoltarNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-btn-voltar') : null;
    const btnAvNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-btn-avancar') : null;
    const btnAvLblNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-avancar-lbl') : null;
    const btnTurboNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-btn-turbo') : null;
    const btnTurboIcoNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-turbo-ico') : null;
    const btnTurboLblNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-turbo-lbl') : null;
    const cmpVoltarNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-cmp-voltar') : null;
    const cmpAvNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-cmp-avancar') : null;
    const cmpAvLblNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-cmp-avancar-lbl') : null;
    const cmpTurboNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-cmp-turbo') : null;
    const cmpTurboLblNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-cmp-turbo-lbl') : null;
    const ambResumoNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-amb-resumo') : null;
    const travaFinalNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-trava-final') : null;
    const rodapeTxtNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-footer-txt') : null;
    const ehConsultaAmb = telaAtual === 'consulta_amb';

    const opAtual = aplicarVariaveisOpacidadePainel(box, st.opacidade || 86);
    if (opacitySliderNode) opacitySliderNode.value = String(opAtual);
    if (opacityValNode) opacityValNode.textContent = `${opAtual}%`;

    if (stepperDotsNode) stepperDotsNode.hidden = ehConsultaAmb;

    const indiceEtapa = {
      cadweb_busca: 1,
      cadweb_confirmacao: 2,
      marcar_passo1: 3,
      marcar_procedimentos: 4,
      marcar_final: 5
    }[telaAtual] || 1;

    if (!ehConsultaAmb) {
      for (let i = 1; i <= 5; i++) {
        const bar = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById(`mano-float-step-bar-${i}`) : null;
        if (bar) {
          bar.className = `mf-step-bar${i < indiceEtapa ? ' done' : (i === indiceEtapa ? ' active' : '')}`;
          bar.textContent = i < indiceEtapa ? '✓' : String(i);
        }
        const ln = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById(`mano-float-step-line-${i}`) : null;
        if (ln) {
          ln.className = `mf-step-line${i < indiceEtapa ? ' done' : ''}`;
        }
        const ms = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById(`mano-float-mini-step-${i}`) : null;
        if (ms) {
          ms.className = `mf-mini-step${i < indiceEtapa ? ' done' : (i === indiceEtapa ? ' active' : '')}`;
          ms.textContent = i < indiceEtapa ? '✓' : String(i);
        }
      }
      const miniLabelNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-mini-label') : null;
      if (miniLabelNode) {
        miniLabelNode.textContent = `Etapa ${indiceEtapa}/5`;
      }
    }

    if (st.monitor) {
      atualizarSeloMonitorSisreg(uiDoc, st.monitor);
    }

    if (stepperLblNode) {
      const mapasEtapas = {
        cadweb_busca: 'Etapa 1/5 · Busca CADWEB',
        cadweb_confirmacao: 'Etapa 2/5 · Confirmação CADWEB (Bairro)',
        marcar_passo1: 'Etapa 3/5 · Solicitação Passo 1',
        marcar_procedimentos: 'Etapa 4/5 · Procedimentos (Passo 2)',
        marcar_final: 'Etapa 5/5 · Formulário Final (Conferência)',
        consulta_amb: '🔎 Consulta AMB · Somente CNS'
      };
      stepperLblNode.textContent = mapasEtapas[telaAtual] || 'RegulaAí SISREG';
    }

    if (reabrirLblNode) {
      reabrirLblNode.textContent = ehConsultaAmb ? 'RegulaAí · AMB ›' : `RegulaAí · ${indiceEtapa}/5 ›`;
    }

    if (rodapeTxtNode) {
      rodapeTxtNode.textContent = ehConsultaAmb
        ? 'Somente consulta (CNS) · zero envio automático'
        : 'Nunca clica em Enviar/Confirmar final';
    }

    const modoCompacto = Boolean(st.minimizado);
    if (corpoEl) corpoEl.hidden = modoCompacto;
    if (compactBarNode) compactBarNode.hidden = !modoCompacto;
    if (hdrMiniStepsNode) hdrMiniStepsNode.hidden = !modoCompacto || ehConsultaAmb;
    if (minEl) {
      definirConteudoEstaticoSvg(minEl, modoCompacto ? MANO_SVG.expand : MANO_SVG.minus);
      minEl.title = modoCompacto ? 'Expandir painel completo' : 'Modo compacto (etapas + botões)';
    }
    box.hidden = Boolean(st.fechado);
    if (reabrirBtn) reabrirBtn.hidden = !st.fechado;
    setEstiloBox('width', '336px');

    const p = st.payload;
    const cnsAmbAtivo = extrairCnsConsultaAmb(st.ambPayload) || extrairCnsConsultaAmb(p);
    const nomeAmbAtivo = (st.ambPayload && st.ambPayload.nome_ref) || (p && p.nome_paciente) || '';
    const docsResumo = extrairDocumentosPacientePayload(p);
    const ehBuscaCadweb = telaAtual === 'cadweb_busca';
    if (resumoTextNode) {
      if (ehConsultaAmb) {
        if (cnsAmbAtivo) {
          resumoTextNode.textContent = nomeAmbAtivo || 'Consulta AMB';
          if (resumoDocNode) {
            resumoDocNode.hidden = false;
            resumoDocNode.textContent = `CNS ${formatarCnsBlocos(cnsAmbAtivo)}`;
          }
        } else {
          resumoTextNode.textContent = 'Nenhum CNS (15 dígitos) na memória.';
          if (resumoDocNode) resumoDocNode.hidden = true;
        }
      } else if (p) {
        const nm = p.nome_paciente || '(Sem nome)';
        if (ehBuscaCadweb && docsResumo.resumoDocs) {
          const docPrincipal = docsResumo.cns15
            ? `CNS ${docsResumo.cns15}`
            : (docsResumo.cpf11 ? `CPF ${docsResumo.cpf11}` : docsResumo.resumoDocs);
          resumoTextNode.textContent = `${nm} · ${docPrincipal}`;
          if (resumoDocNode) {
            resumoDocNode.hidden = false;
            resumoDocNode.textContent = docsResumo.cns15
              ? `CNS ${formatarCnsBlocos(docsResumo.cns15)}`
              : (docsResumo.cpf11 ? `CPF ${formatarCpfBlocos(docsResumo.cpf11)}` : '');
          }
        } else {
          resumoTextNode.textContent = nm;
          if (resumoDocNode) {
            if (docsResumo.cns15 && telaAtual !== 'marcar_procedimentos') {
              resumoDocNode.hidden = false;
              resumoDocNode.textContent = `CNS ${formatarCnsBlocos(docsResumo.cns15)}`;
            } else {
              resumoDocNode.hidden = true;
            }
          }
        }
      } else {
        resumoTextNode.textContent = 'Nenhum paciente na memória. Envie pela Prévia Regulação ou /admin/regulaai.';
        if (resumoDocNode) resumoDocNode.hidden = true;
      }
    }

    let statusBairroAtual = null;
    if (bairroNode) {
      if (telaAtual === 'cadweb_confirmacao') {
        const vb = aplicarSinalizacaoBairroCadweb();
        statusBairroAtual = vb ? vb.status : null;
        bairroNode.hidden = false;
        if (vb && vb.status === 'permitido') {
          bairroNode.textContent = `Bairro correto (${vb.bairroPermitido}) — Área da USF`;
          if (bairroNode.style) {
            bairroNode.style.backgroundColor = 'rgba(220, 252, 231, var(--mf-card-alpha, 0.85))';
            bairroNode.style.color = '#14532d';
          }
        } else if (vb && vb.status === 'fora_area') {
          bairroNode.textContent = 'BAIRRO FORA DA ÁREA (Regulação volta!)';
          if (bairroNode.style) {
            bairroNode.style.backgroundColor = 'rgba(254, 226, 226, var(--mf-card-alpha, 0.85))';
            bairroNode.style.color = '#991b1b';
          }
        } else if (vb && vb.status === 'vazio') {
          bairroNode.textContent = 'BAIRRO EM BRANCO no cadastro!';
          if (bairroNode.style) {
            bairroNode.style.backgroundColor = 'rgba(254, 226, 226, var(--mf-card-alpha, 0.85))';
            bairroNode.style.color = '#991b1b';
          }
        } else {
          bairroNode.textContent = 'Confira se o bairro é Areias, Estância ou Caçote.';
          if (bairroNode.style) {
            bairroNode.style.backgroundColor = 'rgba(254, 243, 199, var(--mf-card-alpha, 0.85))';
            bairroNode.style.color = '#78350f';
          }
        }
      } else {
        bairroNode.hidden = true;
      }
    }

    const ehPasso2 = telaAtual === 'marcar_procedimentos';
    if (examesNode) {
      examesNode.hidden = !ehPasso2;
      if (ehPasso2) {
        const chaveExames = p ? `${p.patient_id || ''}|${p.enviado_em || ''}|${p.procedimento_nome || ''}` : '__vazio__';
        if (st.ultimoExamesAutoKey !== chaveExames) {
          st.ultimoExamesAutoKey = chaveExames;
          examesNode.value = (p && p.procedimento_nome) || '';
        }
      }
    }

    const btnAmbEtapa2Node = typeof uiDoc.getElementById === 'function'
      ? uiDoc.getElementById('mano-float-btn-amb-etapa2')
      : null;
    const btnAmbEtapa2LblNode = typeof uiDoc.getElementById === 'function'
      ? uiDoc.getElementById('mano-float-amb-etapa2-lbl')
      : null;
    if (btnAmbEtapa2Node) {
      if (telaAtual === 'cadweb_confirmacao') {
        const cnsEtapa2 = extrairCnsDaTelaCadwebConfirmacao() || extrairCnsConsultaAmb(st.payload);
        st.cnsEtapa2 = cnsEtapa2;
        btnAmbEtapa2Node.hidden = false;
        btnAmbEtapa2Node.disabled = !cnsEtapa2;
        if (btnAmbEtapa2LblNode) {
          btnAmbEtapa2LblNode.textContent = cnsEtapa2
            ? `🔎 Pesquisar AMB (${cnsEtapa2})`
            : '🔎 Pesquisar AMB (CNS não localizado)';
        }
      } else {
        btnAmbEtapa2Node.hidden = true;
      }
    }

    if (btnClrNode) {
      btnClrNode.hidden = ehConsultaAmb ? !Boolean(st.ambPayload || cnsAmbAtivo) : !p;
    }

    if (btnFillNode) {
      if (telaAtual === 'cadweb_confirmacao') {
        btnFillNode.hidden = true;
      } else {
        btnFillNode.hidden = false;
        const rotulosBotao = {
          cadweb_busca: 'Reaplicar Busca',
          marcar_passo1: 'Reaplicar Passo 1',
          marcar_procedimentos: 'Reaplicar Exames',
          marcar_final: 'Reaplicar Final',
          consulta_amb: 'Preencher CNS'
        };
        const rotulo = rotulosBotao[telaAtual] || 'Preencher Tela';
        if (btnFillLblNode) btnFillLblNode.textContent = rotulo;
        btnFillNode.setAttribute?.('aria-label', rotulo);
        const temEx = Boolean(examesNode && String(examesNode.value || '').trim());
        btnFillNode.disabled = ehConsultaAmb
          ? !cnsAmbAtivo
          : (ehPasso2 ? !(p || temEx) : !p);
      }
    }

    const podeVoltar = TELAS_VOLTAR_PERMITIDO.has(telaAtual);
    const podeAvancarTela = telaAtual !== 'marcar_final' && TELAS_AVANCO_PERMITIDO.has(telaAtual);

    if (btnVoltarNode) {
      btnVoltarNode.hidden = !podeVoltar;
      btnVoltarNode.disabled = !podeVoltar;
      btnVoltarNode.className = `mf-btn mf-btn-back${!podeAvancarTela ? ' mf-span-2' : ''}`;
    }

    if (btnAvNode) {
      if (!podeAvancarTela) {
        btnAvNode.hidden = true;
        btnAvNode.disabled = true;
      } else {
        btnAvNode.hidden = false;
        const bairroBloq = telaAtual === 'cadweb_confirmacao' &&
          (statusBairroAtual === 'fora_area' || statusBairroAtual === 'vazio');
        btnAvNode.disabled = bairroBloq;
        btnAvNode.className = `mf-btn mf-btn-next${!podeVoltar ? ' mf-span-2' : ''}`;
        const rotulosAv = {
          cadweb_busca: 'Pesquisar',
          cadweb_confirmacao: bairroBloq ? 'Bairro fora da área' : 'Continuar',
          marcar_passo1: 'Avançar (OK)',
          marcar_procedimentos: 'Avançar para Final',
          consulta_amb: 'Pesquisar'
        };
        const textoAv = rotulosAv[telaAtual] || 'Passar de Fase';
        if (btnAvLblNode) btnAvLblNode.textContent = textoAv;
        btnAvNode.setAttribute?.('aria-label', textoAv);
      }
    }

    if (navRowNode) {
      navRowNode.hidden = !podeVoltar && !podeAvancarTela;
    }

    const turboAtivo = Boolean(st.turbo && st.turbo.ativo);
    const podeExibirTurbo = !ehConsultaAmb && telaAtual !== 'marcar_final';
    if (btnTurboNode) {
      btnTurboNode.hidden = !podeExibirTurbo;
      btnTurboNode.disabled = !turboAtivo && !p && telaAtual !== 'cadweb_confirmacao';
      btnTurboNode.className = `mf-btn mf-btn-turbo${turboAtivo ? ' is-running' : ''}`;
      if (btnTurboIcoNode) {
        definirConteudoEstaticoSvg(btnTurboIcoNode, turboAtivo ? MANO_SVG.stop : MANO_SVG.bolt);
      }
      if (btnTurboLblNode) {
        btnTurboLblNode.textContent = turboAtivo
          ? `Parar · Turbo (Etapa ${indiceEtapa}/5)`
          : 'Turbo · Ir até a Etapa 5';
      }
    }

    if (cmpVoltarNode) {
      cmpVoltarNode.hidden = !podeVoltar;
      cmpVoltarNode.disabled = !podeVoltar;
    }
    if (cmpAvNode) {
      cmpAvNode.hidden = !podeAvancarTela;
      cmpAvNode.disabled = Boolean(btnAvNode && btnAvNode.disabled);
      if (cmpAvLblNode && btnAvLblNode) {
        cmpAvLblNode.textContent = `${btnAvLblNode.textContent} →`;
      }
    }
    if (cmpTurboNode) {
      cmpTurboNode.hidden = !podeExibirTurbo;
      cmpTurboNode.disabled = Boolean(btnTurboNode && btnTurboNode.disabled);
      cmpTurboNode.className = `mf-btn mf-btn-turbo mf-btn-cmp-turbo${turboAtivo ? ' is-running' : ''}`;
      if (cmpTurboLblNode) {
        cmpTurboLblNode.textContent = turboAtivo ? `⏹ Parar` : '⚡ Turbo';
      }
    }

    if (ambResumoNode) {
      ambResumoNode.hidden = !ehConsultaAmb;
      if (ehConsultaAmb) {
        renderizarResumoAmbPainel(ambResumoNode, st);
        iniciarObservadorResultadosAmb();
      }
    }

    if (travaFinalNode) {
      travaFinalNode.hidden = telaAtual !== 'marcar_final';
    }

    const feedbackNode = typeof uiDoc.getElementById === 'function' ? uiDoc.getElementById('mano-float-feedback') : null;
    if (ehConsultaAmb && cnsAmbAtivo) {
      if (st.ambPayload && st.ambPayload.auto_pesquisar_pendente) {
        executarBuscaAmbAutomatica(st.ambPayload);
      } else {
        const elCnsAmbInput = typeof document.querySelector === 'function'
          ? document.querySelector('input[name="cns_paciente"]')
          : null;
        const jaPreenchido = Boolean(elCnsAmbInput && String(elCnsAmbInput.value || '').trim());
        const enviadoEmAmb = st.ambPayload && Number(st.ambPayload.enviado_em);
        const autoKeyAmb = `${cnsAmbAtivo}|${enviadoEmAmb || ''}`;
        const enviadoRecentemente = Boolean(enviadoEmAmb && (Date.now() - enviadoEmAmb) < 20000);
        if (st.ultimoAmbAutoKey !== autoKeyAmb && (!jaPreenchido || enviadoRecentemente)) {
          st.ultimoAmbAutoKey = autoKeyAmb;
          const resAmbAuto = preencherTelaSisreg({ cns: cnsAmbAtivo });
          if (elCnsAmbInput && typeof elCnsAmbInput.focus === 'function') {
            try { elCnsAmbInput.focus(); } catch {}
          }
          if (feedbackNode && resAmbAuto && resAmbAuto.ok) {
            feedbackNode.hidden = false;
            if (feedbackNode.style) feedbackNode.style.color = '#065f46';
            feedbackNode.textContent = `⚡ Automático: CNS ${cnsAmbAtivo} preenchido. Clique em Pesquisar.`;
          }
        }
      }
    } else if (p && (telaAtual === 'cadweb_busca' || telaAtual === 'marcar_passo1' || telaAtual === 'marcar_procedimentos' || telaAtual === 'marcar_final')) {
      const autoKey = `${telaAtual}|${p.patient_id || ''}|${p.enviado_em || ''}|${docsResumo.docBuscaCadweb || ''}|${p.procedimento_nome || ''}`;
      if (st.ultimoAutoPreenchimentoKey !== autoKey) {
        st.ultimoAutoPreenchimentoKey = autoKey;
        const resAuto = preencherTelaSisreg(p);
        if (feedbackNode) {
          feedbackNode.hidden = false;
          if (resAuto && resAuto.ok && Array.isArray(resAuto.preenchidos) && resAuto.preenchidos.length > 0) {
            if (feedbackNode.style) {
              feedbackNode.style.color = resAuto.avisos && resAuto.avisos.length > 0 && !resAuto.documentoTipo ? '#92400e' : '#065f46';
            }
            const tipoDocTag = resAuto.documentoTipo ? ` (${resAuto.documentoTipo})` : '';
            const paTag = resAuto.paSelecionado ? ` · PA: ${resAuto.paSelecionado}` : '';
            const av = resAuto.avisos && resAuto.avisos.length > 0 ? ` — ${resAuto.avisos.join('; ')}` : '';
            feedbackNode.textContent = `⚡ Automático: ${resAuto.preenchidos.join(', ')}${tipoDocTag}${paTag}${av}`;
          } else {
            if (feedbackNode.style) feedbackNode.style.color = '#b91c1c';
            const av = resAuto && resAuto.avisos && resAuto.avisos.length > 0
              ? resAuto.avisos.join('; ')
              : 'Nenhum campo encontrado nesta tela.';
            feedbackNode.textContent = `⚡ Automático: ${av}`;
          }
        }
      }
    }

    return box;
  }

  function executarBuscaAmbAutomatica(ambForcado) {
    if (detectarTelaSisreg() !== 'consulta_amb') {
      return { ok: false, motivo: 'Fora da tela Consulta AMB.' };
    }
    const st = obterEstadoPainelFlutuante();
    if (ambForcado && typeof ambForcado === 'object') {
      st.ambPayload = ambForcado;
    }
    const ambAtivo = st.ambPayload;
    const cns15 = extrairCnsConsultaAmb(ambAtivo) || extrairCnsConsultaAmb(st.payload);
    if (!cns15) {
      return { ok: false, motivo: 'CNS inválido (exige 15 dígitos).' };
    }

    const resFill = preencherTelaSisreg({ cns: cns15 });
    const elCnsAmbInput = typeof document.querySelector === 'function'
      ? document.querySelector('input[name="cns_paciente"]')
      : null;
    if (elCnsAmbInput && typeof elCnsAmbInput.focus === 'function') {
      try { elCnsAmbInput.focus(); } catch {}
    }
    const enviadoEmAmb = ambAtivo && Number(ambAtivo.enviado_em);
    st.ultimoAmbAutoKey = `${cns15}|${enviadoEmAmb || ''}`;

    const { uiDoc: ambUiDoc } = obterHostUiSisreg();
    const feedbackNode = typeof ambUiDoc.getElementById === 'function'
      ? ambUiDoc.getElementById('mano-float-feedback')
      : null;

    if (ambAtivo && ambAtivo.auto_pesquisar_pendente) {
      const token = String(ambAtivo.auto_pesquisar_token || `${cns15}|${enviadoEmAmb || ''}`);
      if (st.ultimoAutoPesquisaToken !== token) {
        st.ultimoAutoPesquisaToken = token;
        ambAtivo.auto_pesquisar_pendente = false;
        if (feedbackNode) {
          feedbackNode.hidden = false;
          if (feedbackNode.style) feedbackNode.style.color = '#065f46';
          feedbackNode.textContent = `⚡ Automático: CNS ${cns15} preenchido — pesquisando...`;
        }
        void consumirAutoPesquisaAmbRamSisreg(token).then(() => {
          avancarFaseIntermediariaSisreg();
        });
        return { ok: Boolean(resFill && resFill.ok), cns: cns15, pesquisando: true };
      }
    }

    if (feedbackNode && resFill && resFill.ok) {
      feedbackNode.hidden = false;
      if (feedbackNode.style) feedbackNode.style.color = '#065f46';
      feedbackNode.textContent = `⚡ Automático: CNS ${cns15} preenchido. Clique em Pesquisar.`;
    }
    return { ok: Boolean(resFill && resFill.ok), cns: cns15, pesquisando: false };
  }

  window.__manoColetarDiagnosticoSisreg = coletarDiagnosticoSomenteLeitura;
  window.__manoDetectarTelaSisreg = detectarTelaSisreg;
  window.__manoPreencherTelaSisreg = preencherTelaSisreg;
  window.__manoVerificarBairroSisreg = aplicarSinalizacaoBairroCadweb;
  window.__manoMontarPainelFlutuante = montarOuAtualizarPainelFlutuanteSisreg;
  window.__manoAvancarFaseSisreg = avancarFaseIntermediariaSisreg;
  window.__manoVoltarFaseSisreg = voltarFaseSisreg;
  window.__regulaAiExtrairResultadosAmb = extrairResultadosConsultaAmb;
  window.__regulaAiExecutarBuscaAmb = executarBuscaAmbAutomatica;
  window.__regulaAiExtrairCnsCadweb = extrairCnsDaTelaCadwebConfirmacao;
  window.__regulaAiFormatarCnsBlocos = formatarCnsBlocos;
  window.__regulaAiIniciarTurbo = iniciarTurboSisreg;
  window.__regulaAiPararTurbo = pararTurboSisreg;
  window.__regulaAiExecutarPassoTurbo = executarPassoTurboAtual;
  window.__regulaAiObterHostUi = obterHostUiSisreg;
  window.__regulaAiExtrairDataAvisos = extrairDataRecenteAvisosSisreg;
  window.__regulaAiVerificarSisregMonitor = inspecionarMudancaSisregTela;
  window.__regulaAiAplicarVisualAmb = aplicarVisualPaginaAmb;
  window.__regulaAiFiltrarTabelaAmb = aplicarFiltroBuscaPaginaAmb;

  try {
    const telaInit = detectarTelaSisreg();
    if (telaInit === 'cadweb_confirmacao') {
      aplicarSinalizacaoBairroCadweb();
    }
    const temChromePayload = typeof chrome !== 'undefined' && (
      (chrome.runtime && typeof chrome.runtime.sendMessage === 'function') ||
      (chrome.storage && chrome.storage.session && typeof chrome.storage.session.get === 'function')
    );
    if (telaInit === 'avisos' && temChromePayload) {
      const dataAviso = extrairDataRecenteAvisosSisreg();
      const docMod = formatarDataLastModifiedSisreg(typeof document !== 'undefined' ? document.lastModified : '');
      if (dataAviso || docMod) {
        void salvarMonitorSisregRam({ dataAvisoSisreg: dataAviso, docModificado: docMod, ultimoCheckEm: Date.now() });
      }
    }
    if (telaInit === 'moldura_sisreg' && typeof document.querySelector === 'function') {
      const iframePrinc = document.querySelector('iframe[name="f_principal"]');
      if (iframePrinc && typeof iframePrinc.addEventListener === 'function') {
        iframePrinc.addEventListener('load', () => {
          if (typeof setTimeout !== 'function') return;
          setTimeout(() => {
            try {
              const w = document.getElementById('mano-float-widget');
              if (w && w.__manoOwnerWin && iframePrinc.contentWindow && w.__manoOwnerWin !== iframePrinc.contentWindow) {
                if (typeof w.remove === 'function') w.remove();
                const rb = document.getElementById('mano-float-reabrir');
                if (rb && typeof rb.remove === 'function') rb.remove();
              }
            } catch {}
          }, 700);
        });
      }
    }
    if (TELAS_PAINEL_FLUTUANTE.has(telaInit)) {
      if (temChromePayload) {
        void Promise.all([
          lerPayloadRamSisreg(),
          lerConsultaAmbRamSisreg(),
          lerTurboRamSisreg(),
          lerUiPrefsRamSisreg(),
          lerMonitorSisregRam()
        ])
          .then(([payload, amb, turbo, prefs, monitor]) => {
            try {
              const stInit = obterEstadoPainelFlutuante();
              if (prefs && typeof prefs === 'object') {
                stInit.opacidade = Math.max(35, Math.min(100, Math.round(Number(prefs.opacidade) || 86)));
                stInit.minimizado = Boolean(prefs.compacto);
                stInit.posLeft = normalizarPosUiPref(prefs.posLeft);
                stInit.posTop = normalizarPosUiPref(prefs.posTop);
                stInit.dock = normalizarDockUiPref(prefs.dock);
                stInit.ambVisualLimpo = prefs.ambVisualLimpo === false ? false : true;
                stInit.ambFiltrosRecolhidos = Boolean(prefs.ambFiltrosRecolhidos);
              }
              const monAtual = inspecionarMudancaSisregTela(monitor);
              stInit.monitor = monAtual;
              void salvarMonitorSisregRam(monAtual);
              stInit.turbo = turbo && turbo.ativo ? turbo : null;
              montarOuAtualizarPainelFlutuanteSisreg(payload, amb);
              if (stInit.turbo && stInit.turbo.ativo && detectarTelaSisreg() !== 'consulta_amb') {
                executarPassoTurboAtual();
              }
            } catch {}
          })
          .catch(() => {});
      } else {
        const stInit = obterEstadoPainelFlutuante();
        stInit.monitor = inspecionarMudancaSisregTela(null);
        montarOuAtualizarPainelFlutuanteSisreg(null, null);
      }
    } else if (temChromePayload && (telaInit === 'marcar_outro' || telaInit === 'cadweb_outro' || telaInit === 'login')) {
      void lerTurboRamSisreg()
        .then(turbo => {
          if (turbo && turbo.ativo) {
            return pararTurboRamSisreg('Tela requer escolha manual.');
          }
          return false;
        })
        .catch(() => {});
    }
  } catch {}

  if (!window.__manoFloatStorageListenerAtivo && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    window.__manoFloatStorageListenerAtivo = true;
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'session' && changes) {
        const mudouPayload = Object.prototype.hasOwnProperty.call(changes, 'mano_payload_ativo');
        const mudouAmb = Object.prototype.hasOwnProperty.call(changes, 'regulaai_amb_cns_ativo');
        if ((mudouPayload || mudouAmb) && TELAS_PAINEL_FLUTUANTE.has(detectarTelaSisreg())) {
          const novoPayload = mudouPayload ? (changes.mano_payload_ativo?.newValue || null) : undefined;
          const novoAmb = mudouAmb ? (changes.regulaai_amb_cns_ativo?.newValue || null) : undefined;
          montarOuAtualizarPainelFlutuanteSisreg(novoPayload, novoAmb);
        }
      }
    });
  }

  if (!window.__manoTesteSisregListenerAtivo && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    window.__manoTesteSisregListenerAtivo = true;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && (msg.type === 'MANO_TESTE_PING' || msg.type === 'MANO_PING_DIAGNOSTICO')) {
        sendResponse(window.__manoColetarDiagnosticoSisreg());
      } else if (msg && msg.type === 'MANO_PREENCHER_TELA') {
        sendResponse(window.__manoPreencherTelaSisreg(msg.payload));
      } else if (msg && msg.type === 'MANO_AVANCAR_FASE') {
        sendResponse(window.__manoAvancarFaseSisreg());
      } else if (msg && msg.type === 'MANO_VOLTAR_FASE') {
        sendResponse(window.__manoVoltarFaseSisreg());
      }
      return false;
    });
  }
})();
