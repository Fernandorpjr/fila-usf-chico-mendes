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
      readOnly: Boolean(el.readOnly),
      visible: el.style ? el.style.display !== 'none' : true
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

  function extrairTokensSignificativos(strNorm) {
    const stopwords = new Set(['de', 'da', 'do', 'dos', 'das', 'em', 'para', 'com', 'por', 'ao', 'aos', 'na', 'no', 'nas', 'nos']);
    return String(strNorm || '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(tok => tok.length >= 3 && !stopwords.has(tok));
  }

  const SINONIMOS_PA_SISREG = [
    {
      match: /\bcoleta\b.*\b(laborat|sangue|exame)\b|\b(laborat|sangue|exame)\b.*\bcoleta\b/,
      alvos: ['coleta de material p/ exame laboratorial', 'coleta de material']
    },
    {
      match: /\bexames?\s+laborator|\bexame\s+de\s+sangue\b|\bhemograma\b|\blaboratorio\b|\bpatologia\s+clinica\b/,
      alvos: ['patologia clinica (exames de laboratorio)', 'exames de laboratorio', 'patologia clinica']
    },
    {
      match: /\bultrassonograf|\bultra[-\s]?sonograf|\bultrassom\b|\busg\b|\bdoppler\b|\becografia/,
      alvos: ['exames ultra-sonograficos (doppler) e ecografias', 'exames ultra-sonograficos', 'ecografias', 'doppler']
    },
    {
      match: /\braio\s*x\b|\braiox\b|\brx\b|\bradiograf/,
      alvos: ['diagnostico por radiologia', 'radiologia']
    },
    {
      match: /\bfisioterap/,
      alvos: ['atendimento fisioterapeutico', 'fisioterapeutico']
    },
    {
      match: /\bortoped|\btraumato/,
      alvos: ['traumato-ortopedia', 'ortopedia']
    },
    {
      match: /\botorrino/,
      alvos: ['otorrinolaringologia']
    },
    {
      match: /\becg\b|\beletrocardiograma\b/,
      alvos: ['eletrocardiograma']
    },
    {
      match: /\bmapa\b|\bpressao\s+arterial\b/,
      alvos: ['monitorizacao ambulatorial de pressao arterial']
    },
    {
      match: /\bespirometria\b|\bfuncao\s+pulmonar\b/,
      alvos: ['prova de funcao pulmonar']
    },
    {
      match: /\bmamografia\b/,
      alvos: ['mamografia bilateral']
    },
    {
      match: /\bpreventivo\b|\bcolposcopia\b|\bcolpocitologia\b/,
      alvos: ['colposcopia']
    },
    {
      match: /\bpre[-\s]?natal\b/,
      alvos: ['pre-natal de alto risco', 'pre-natal']
    },
    {
      match: /\boftalmo/,
      alvos: ['oftalmologia']
    },
    {
      match: /\bgineco/,
      alvos: ['ginecologia']
    },
    {
      match: /\bodonto|\bdentista\b/,
      alvos: ['odontologia', 'odontologica']
    }
  ];

  function expandirBuscasProcedimento(alvoNorm) {
    const lista = [];
    const semHifen = String(alvoNorm || '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();

    for (const regra of SINONIMOS_PA_SISREG) {
      if (regra.match.test(semHifen) || regra.match.test(alvoNorm)) {
        for (const a of regra.alvos) {
          const an = normTexto(a);
          if (an && !lista.includes(an)) lista.push(an);
        }
      }
    }

    if (alvoNorm && !lista.includes(alvoNorm)) lista.push(alvoNorm);
    if (semHifen && !lista.includes(semHifen)) lista.push(semHifen);
    return lista;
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
      const frases = modo === 'procedimento' ? expandirBuscasProcedimento(alvoNorm) : [alvoNorm];
      for (let i = 0; i < frases.length; i++) {
        const f = frases[i];
        melhor = buscarMelhorOpcaoPorFrase(candidatos, f, i === 0 ? alvoDigitos : '', modo);
        if (melhor) break;
      }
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

  const SINONIMOS_EXAME_PASSO2 = [
    { match: /\bhemograma\b/, alvos: ['hemograma completo'] },
    { match: /\bglicose\b|\bglicemia\b/, alvos: ['dosagem de glicose'] },
    { match: /\bcolesterol\s+total\b/, alvos: ['dosagem de colesterol total'] },
    { match: /\bhdl\b/, alvos: ['dosagem de colesterol hdl'] },
    { match: /\bldl\b/, alvos: ['dosagem de colesterol ldl'] },
    { match: /\btriglicerid/, alvos: ['dosagem de triglicerideos'] },
    { match: /\bureia\b/, alvos: ['dosagem de ureia'] },
    { match: /\bcreatinina\b/, alvos: ['dosagem de creatinina'] },
    { match: /\btsh\b/, alvos: ['hormonio tireoestimulante', 'dosagem de hormonio tireoestimulante'] },
    { match: /\bt4\s*livre\b/, alvos: ['tiroxina livre', 'dosagem de tiroxina livre'] },
    { match: /\bsumario\s+de\s+urina\b|\beas\b|\burina\s*tipo\s*1\b/, alvos: ['analise de caracteres fisicos elementos e sedimento da urina'] },
    { match: /\btgo\b|\bast\b/, alvos: ['transaminase glutamico oxalacetica', 'dosagem de transaminase glutamico-oxalacetica'] },
    { match: /\btgp\b|\balt\b/, alvos: ['transaminase glutamico piruvica', 'dosagem de transaminase glutamico-piruvica'] },
    { match: /\bhemoglobina\s+glicada\b|\bhba1c\b/, alvos: ['hemoglobina glicosilada', 'dosagem de hemoglobina glicosilada'] },
    { match: /\bacido\s+urico\b/, alvos: ['dosagem de acido urico'] },
    { match: /\bpsa\b/, alvos: ['antigeno prostatico especifico', 'dosagem de antigeno prostatico especifico'] },
    { match: /\bvdrl\b/, alvos: ['teste nao treponemico'] },
    { match: /\bbeta\s*hcg\b/, alvos: ['gonadotrofina corionica'] },
    { match: /\bultrassonograf|\busg\b/, alvos: ['ultra-sonografia'] }
  ];

  function expandirBuscasExamePasso2(itemNorm) {
    const lista = [];
    const semHifen = String(itemNorm || '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
    for (const regra of SINONIMOS_EXAME_PASSO2) {
      if (regra.match.test(semHifen) || regra.match.test(itemNorm)) {
        for (const a of regra.alvos) {
          const an = normTexto(a);
          if (an && !lista.includes(an)) lista.push(an);
        }
      }
    }
    if (itemNorm && !lista.includes(itemNorm)) lista.push(itemNorm);
    if (semHifen && !lista.includes(semHifen)) lista.push(semHifen);
    return lista;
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

  function obterRotuloCheckboxProcedimento(cb) {
    if (!cb) return '';
    if (cb.labels && cb.labels[0] && containerTemUmUnicoCheckbox(cb.labels[0])) {
      const lbl = String(cb.labels[0].textContent || cb.labels[0].text || '').replace(/\s+/g, ' ').trim();
      if (lbl) return lbl;
    }
    if (typeof cb.closest === 'function') {
      const lblClosest = cb.closest('label');
      if (lblClosest && containerTemUmicoCheckboxSafe(lblClosest)) {
        const txtLbl = String(lblClosest.textContent || '').replace(/\s+/g, ' ').trim();
        if (txtLbl) return txtLbl;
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
    if (txtIrmaos.length >= 3) return txtIrmaos;

    // Layout tabular: <td>[cb] Texto</td> ou <td>[cb]</td><td>Texto</td>
    if (typeof cb.closest === 'function') {
      const td = cb.closest('td, th');
      if (td && containerTemUmUnicoCheckbox(td)) {
        const txtTd = String(td.textContent || '').replace(/\s+/g, ' ').trim();
        if (txtTd.length >= 3) return txtTd;
        const proxTd = td.nextElementSibling;
        if (proxTd && !elementoTemCheckbox(proxTd)) {
          const txtProx = String(proxTd.textContent || '').replace(/\s+/g, ' ').trim();
          if (txtProx.length >= 3) return txtProx;
        }
      }
      const trOuLi = cb.closest('tr, li');
      if (trOuLi && containerTemUmUnicoCheckbox(trOuLi)) {
        const txtTr = String(trOuLi.textContent || '').replace(/\s+/g, ' ').trim();
        if (txtTr.length >= 3) return txtTr;
      }
    }

    if (cb.parentElement && containerTemUmUnicoCheckbox(cb.parentElement)) {
      const txtPai = String(cb.parentElement.textContent || '').replace(/\s+/g, ' ').trim();
      if (txtPai.length >= 3) return txtPai;
    }

    return String(cb.getAttribute?.('aria-label') || cb.getAttribute?.('title') || '').trim();
  }

  function containerTemUmicoCheckboxSafe(el) {
    return containerTemUmUnicoCheckbox(el);
  }

  function encontrarMelhorCheckboxPorItem(itensCb, itemDesejado) {
    const itemNorm = normTexto(itemDesejado);
    if (!itemNorm) return null;
    const candidatos = itensCb.map(entry => ({
      entry,
      value: entry.name || '',
      textContent: entry.rotulo
    }));
    const exato = candidatos.find(c => normTexto(c.textContent) === itemNorm);
    if (exato) return exato.entry;
    const frases = expandirBuscasExamePasso2(itemNorm);
    for (const f of frases) {
      const m = buscarMelhorOpcaoPorFrase(candidatos, f, '', 'procedimento');
      if (m) return m.entry;
    }
    return null;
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
      if (payload.pa && definirSelectPorTexto(document.querySelector('select[name="pa"]'), payload.pa, avisos, 'Procedimento Ambulatorial (pa)', 'procedimento')) {
        preenchidos.push('pa');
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

      const solicitados = bruto
        .split(/[,;\n]+/)
        .map(s => s.trim())
        .filter(Boolean);

      const todosCb = Array.from(document.querySelectorAll('input[type="checkbox"][name^="pa"]'));
      const itensCb = todosCb
        .filter(cb => cb && !cb.disabled && !cb.readOnly)
        .map(cb => ({
          cb,
          name: String(cb.getAttribute?.('name') || ''),
          rotulo: obterRotuloCheckboxProcedimento(cb)
        }))
        .filter(entry => entry.rotulo.length > 0);

      const elMax = document.querySelector('input[name="max_count"]');
      const maxCountRaw = elMax ? parseInt(String(elMax.value || '').trim(), 10) : NaN;
      const maxCount = Number.isFinite(maxCountRaw) && maxCountRaw > 0 ? maxCountRaw : null;
      let totalMarcados = todosCb.filter(cb => Boolean(cb && cb.checked)).length;
      let primeiroMarcado = null;

      for (const item of solicitados) {
        if (maxCount !== null && totalMarcados >= maxCount) {
          avisos.push(`Limite máximo (${maxCount}) do SISREG atingido; não foi possível marcar "${item}".`);
          continue;
        }
        const match = encontrarMelhorCheckboxPorItem(itensCb, item);
        if (!match) {
          avisos.push(`Não encontrado na lista: "${item}"`);
          continue;
        }
        const cb = match.cb;
        if (!cb.checked) {
          cb.checked = true;
          if (typeof Event === 'function') {
            cb.dispatchEvent(new Event('input', { bubbles: true }));
            cb.dispatchEvent(new Event('change', { bubbles: true }));
          }
          totalMarcados++;
        }
        destacarLinhaOuCheckbox(cb);
        if (!primeiroMarcado) primeiroMarcado = cb;
        const rotCurto = match.rotulo.length > 50 ? `${match.rotulo.slice(0, 50)}...` : match.rotulo;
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
  window.__manoVerificarBairroSisreg = aplicarSinalizacaoBairroCadweb;

  try {
    if (detectarTelaSisreg() === 'cadweb_confirmacao') {
      aplicarSinalizacaoBairroCadweb();
    }
  } catch {}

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
