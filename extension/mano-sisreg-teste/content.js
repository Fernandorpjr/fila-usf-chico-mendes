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

  const TELAS_PAINEL_FLUTUANTE = new Set([
    'cadweb_busca',
    'cadweb_confirmacao',
    'marcar_passo1',
    'marcar_procedimentos',
    'marcar_final'
  ]);

  const TELAS_AVANCO_PERMITIDO = new Set([
    'cadweb_busca',
    'cadweb_confirmacao',
    'marcar_passo1',
    'marcar_procedimentos'
  ]);

  const REGEX_BOTAO_PROIBIDO_AVANCO = /\b(enviar|solicitar|finalizar|gravar|salvar|concluir|excluir|apagar|cancelar|voltar|limpar|editar|sair|fechar|imprimir)\b/i;
  const REGEX_BOTAO_AVANCO_POSITIVO = /\b(continuar|prosseguir|avancar|proximo|proxima|pesquisar|procurar|confirmar|selecionar|incluir|seguir|agendar)\b/i;

  function botaoEhProibidoParaAvanco(el) {
    if (!el || el.disabled) return true;
    const tipo = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
    if (tipo === 'hidden') return true;
    if (el.style && el.style.display === 'none') return true;
    const desc = normTexto([
      el.id || '',
      el.getAttribute?.('name') || '',
      el.value || '',
      el.textContent || ''
    ].join(' '));
    return REGEX_BOTAO_PROIBIDO_AVANCO.test(desc);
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

    if (telaAtual === 'cadweb_busca') {
      const btnPesq = document.querySelector('input[name="btn_pesquisar"]');
      return (btnPesq && !botaoEhProibidoParaAvanco(btnPesq)) ? btnPesq : null;
    }
    if (telaAtual === 'cadweb_confirmacao') {
      const btnCont = document.querySelector('input[name="btn_continuar"]');
      return (btnCont && !botaoEhProibidoParaAvanco(btnCont)) ? btnCont : null;
    }

    const candidatos = Array.from(document.querySelectorAll('input[type="button"], button, input[type="submit"]') || [])
      .filter(el => !botaoEhProibidoParaAvanco(el));
    if (candidatos.length === 0) return null;

    const matchPositivo = candidatos.find(el => {
      const desc = normTexto([el.value || '', el.textContent || '', el.getAttribute?.('name') || '', el.id || ''].join(' '));
      return REGEX_BOTAO_AVANCO_POSITIVO.test(desc);
    });
    if (matchPositivo) return matchPositivo;

    if ((telaAtual === 'marcar_passo1' || telaAtual === 'marcar_procedimentos') && candidatos.length === 1) {
      return candidatos[0];
    }
    return null;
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
    if (!btn) {
      return {
        ok: false,
        bloqueado: false,
        tela: telaAtual,
        motivo: 'Botão de avançar não encontrado nesta tela.'
      };
    }

    if (typeof btn.click === 'function') {
      btn.click();
    } else if (typeof Event === 'function' && typeof btn.dispatchEvent === 'function') {
      btn.dispatchEvent(new Event('click', { bubbles: true }));
    }

    return {
      ok: true,
      tela: telaAtual,
      acao: String(btn.value || btn.textContent || btn.getAttribute?.('name') || 'Avançar').trim()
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

  function obterEstadoPainelFlutuante() {
    if (!window.__manoFloatUiState) {
      window.__manoFloatUiState = {
        minimizado: false,
        fechado: false,
        posLeft: null,
        posTop: null,
        payload: null
      };
    }
    return window.__manoFloatUiState;
  }

  function montarOuAtualizarPainelFlutuanteSisreg(payloadForcado) {
    const telaAtual = detectarTelaSisreg();
    const existente = typeof document.getElementById === 'function'
      ? document.getElementById('mano-float-widget')
      : null;
    const reabrirExistente = typeof document.getElementById === 'function'
      ? document.getElementById('mano-float-reabrir')
      : null;

    if (!TELAS_PAINEL_FLUTUANTE.has(telaAtual)) {
      if (existente && typeof existente.remove === 'function') existente.remove();
      if (reabrirExistente && typeof reabrirExistente.remove === 'function') reabrirExistente.remove();
      return null;
    }
    if (!document.body || typeof document.body.appendChild !== 'function' || typeof document.createElement !== 'function') {
      return null;
    }

    const st = obterEstadoPainelFlutuante();
    if (payloadForcado !== undefined) {
      st.payload = payloadForcado || null;
    }

    let reabrirBtn = reabrirExistente;
    if (!reabrirBtn) {
      reabrirBtn = document.createElement('button');
      reabrirBtn.id = 'mano-float-reabrir';
      reabrirBtn.type = 'button';
      reabrirBtn.textContent = '📋 Abrir Mano';
      reabrirBtn.hidden = true;
      if (reabrirBtn.style) {
        reabrirBtn.style.position = 'fixed';
        reabrirBtn.style.right = '16px';
        reabrirBtn.style.bottom = '16px';
        reabrirBtn.style.zIndex = '2147483000';
        reabrirBtn.style.background = 'linear-gradient(135deg, #0b3d6b, #1d4ed8)';
        reabrirBtn.style.backgroundColor = '#0f4c81';
        reabrirBtn.style.color = '#ffffff';
        reabrirBtn.style.border = '2px solid #93c5fd';
        reabrirBtn.style.borderRadius = '999px';
        reabrirBtn.style.padding = '8px 14px';
        reabrirBtn.style.fontFamily = 'Segoe UI, Arial, sans-serif';
        reabrirBtn.style.fontSize = '12px';
        reabrirBtn.style.fontWeight = '800';
        reabrirBtn.style.cursor = 'pointer';
        reabrirBtn.style.boxShadow = '0 8px 20px rgba(15, 23, 42, 0.25)';
      }
      if (typeof reabrirBtn.addEventListener === 'function') {
        reabrirBtn.addEventListener('click', () => {
          st.fechado = false;
          montarOuAtualizarPainelFlutuanteSisreg(st.payload);
        });
      }
      document.body.appendChild(reabrirBtn);
    }

    let box = existente;
    if (!box) {
      box = document.createElement('div');
      box.id = 'mano-float-widget';
      box.setAttribute?.('data-mano-tela', telaAtual);
      if (box.style) {
        box.style.position = 'fixed';
        box.style.right = '16px';
        box.style.bottom = '16px';
        box.style.width = '308px';
        box.style.zIndex = '2147483000';
        box.style.backgroundColor = '#ffffff';
        box.style.border = '1.5px solid #1e40af';
        box.style.borderRadius = '14px';
        box.style.boxShadow = '0 14px 34px rgba(15, 23, 42, 0.26)';
        box.style.fontFamily = 'Segoe UI, Arial, sans-serif';
        box.style.fontSize = '12px';
        box.style.color = '#0f172a';
        box.style.overflow = 'hidden';
      }

      const hdr = document.createElement('div');
      hdr.id = 'mano-float-hdr';
      if (hdr.style) {
        hdr.style.background = 'linear-gradient(135deg, #0b3d6b, #1d4ed8)';
        hdr.style.backgroundColor = '#0f4c81';
        hdr.style.color = '#ffffff';
        hdr.style.padding = '8px 10px';
        hdr.style.display = 'flex';
        hdr.style.alignItems = 'center';
        hdr.style.justifyContent = 'space-between';
        hdr.style.cursor = 'move';
        hdr.style.fontWeight = '800';
        hdr.style.userSelect = 'none';
      }
      const hdrTitle = document.createElement('span');
      hdrTitle.textContent = '📋 Mano SISREG · v1.3';
      const hdrBtns = document.createElement('div');
      if (hdrBtns.style) {
        hdrBtns.style.display = 'flex';
        hdrBtns.style.alignItems = 'center';
        hdrBtns.style.gap = '4px';
      }
      const btnMin = document.createElement('button');
      btnMin.id = 'mano-float-min';
      btnMin.type = 'button';
      btnMin.textContent = '—';
      btnMin.title = 'Minimizar';
      if (btnMin.style) {
        btnMin.style.width = '26px';
        btnMin.style.height = '24px';
        btnMin.style.padding = '0';
        btnMin.style.display = 'inline-flex';
        btnMin.style.alignItems = 'center';
        btnMin.style.justifyContent = 'center';
        btnMin.style.background = 'rgba(255,255,255,0.18)';
        btnMin.style.color = '#ffffff';
        btnMin.style.border = '0';
        btnMin.style.borderRadius = '6px';
        btnMin.style.cursor = 'pointer';
        btnMin.style.fontWeight = '800';
      }
      const btnClose = document.createElement('button');
      btnClose.id = 'mano-float-close';
      btnClose.type = 'button';
      btnClose.textContent = '✕';
      btnClose.title = 'Fechar painel (pode reabrir a qualquer momento)';
      if (btnClose.style) {
        btnClose.style.width = '26px';
        btnClose.style.height = '24px';
        btnClose.style.padding = '0';
        btnClose.style.display = 'inline-flex';
        btnClose.style.alignItems = 'center';
        btnClose.style.justifyContent = 'center';
        btnClose.style.background = 'rgba(239,68,68,0.85)';
        btnClose.style.color = '#ffffff';
        btnClose.style.border = '0';
        btnClose.style.borderRadius = '6px';
        btnClose.style.cursor = 'pointer';
        btnClose.style.fontWeight = '800';
      }
      hdrBtns.appendChild(btnMin);
      hdrBtns.appendChild(btnClose);
      hdr.appendChild(hdrTitle);
      hdr.appendChild(hdrBtns);

      const corpo = document.createElement('div');
      corpo.id = 'mano-float-body';
      if (corpo.style) {
        corpo.style.padding = '9px 10px';
        corpo.style.display = 'flex';
        corpo.style.flexDirection = 'column';
        corpo.style.gap = '7px';
      }

      const stepperEl = document.createElement('div');
      stepperEl.id = 'mano-float-stepper';
      if (stepperEl.style) {
        stepperEl.style.fontSize = '10.5px';
        stepperEl.style.fontWeight = '800';
        stepperEl.style.color = '#1e3a8a';
        stepperEl.style.backgroundColor = '#eff6ff';
        stepperEl.style.border = '1px solid #bfdbfe';
        stepperEl.style.borderRadius = '6px';
        stepperEl.style.padding = '4px 7px';
        stepperEl.style.textAlign = 'center';
      }

      const resumoEl = document.createElement('div');
      resumoEl.id = 'mano-float-resumo';
      if (resumoEl.style) {
        resumoEl.style.fontSize = '11.5px';
        resumoEl.style.fontWeight = '700';
        resumoEl.style.color = '#1e293b';
        resumoEl.style.backgroundColor = '#f8fafc';
        resumoEl.style.border = '1px solid #cbd5e1';
        resumoEl.style.borderRadius = '7px';
        resumoEl.style.padding = '5px 7px';
        resumoEl.style.wordBreak = 'break-word';
      }

      const bairroStatusEl = document.createElement('div');
      bairroStatusEl.id = 'mano-float-bairro-status';
      bairroStatusEl.hidden = true;
      if (bairroStatusEl.style) {
        bairroStatusEl.style.fontSize = '11.5px';
        bairroStatusEl.style.fontWeight = '800';
        bairroStatusEl.style.borderRadius = '7px';
        bairroStatusEl.style.padding = '6px 8px';
      }

      const examesEl = document.createElement('textarea');
      examesEl.id = 'mano-float-exames';
      examesEl.rows = 2;
      examesEl.placeholder = 'Exames (1 por linha ou vírgula)';
      examesEl.hidden = true;
      if (examesEl.style) {
        examesEl.style.width = '100%';
        examesEl.style.boxSizing = 'border-box';
        examesEl.style.padding = '6px';
        examesEl.style.border = '1px solid #94a3b8';
        examesEl.style.borderRadius = '7px';
        examesEl.style.fontSize = '11.5px';
        examesEl.style.fontFamily = 'inherit';
      }

      const acoesRow = document.createElement('div');
      acoesRow.id = 'mano-float-actions';
      if (acoesRow.style) {
        acoesRow.style.display = 'flex';
        acoesRow.style.gap = '6px';
        acoesRow.style.alignItems = 'center';
      }

      const btnPreencher = document.createElement('button');
      btnPreencher.id = 'mano-float-btn-preencher';
      btnPreencher.type = 'button';
      if (btnPreencher.style) {
        btnPreencher.style.flex = '1';
        btnPreencher.style.height = '34px';
        btnPreencher.style.boxSizing = 'border-box';
        btnPreencher.style.display = 'inline-flex';
        btnPreencher.style.alignItems = 'center';
        btnPreencher.style.justifyContent = 'center';
        btnPreencher.style.backgroundColor = '#15803d';
        btnPreencher.style.color = '#ffffff';
        btnPreencher.style.border = '0';
        btnPreencher.style.borderRadius = '7px';
        btnPreencher.style.padding = '0 10px';
        btnPreencher.style.fontSize = '12px';
        btnPreencher.style.fontWeight = '800';
        btnPreencher.style.cursor = 'pointer';
      }

      const btnLimpar = document.createElement('button');
      btnLimpar.id = 'mano-float-btn-limpar';
      btnLimpar.type = 'button';
      btnLimpar.textContent = '🧹';
      btnLimpar.title = 'Limpar paciente da memória RAM';
      if (btnLimpar.style) {
        btnLimpar.style.width = '36px';
        btnLimpar.style.height = '34px';
        btnLimpar.style.boxSizing = 'border-box';
        btnLimpar.style.display = 'inline-flex';
        btnLimpar.style.alignItems = 'center';
        btnLimpar.style.justifyContent = 'center';
        btnLimpar.style.backgroundColor = '#fee2e2';
        btnLimpar.style.color = '#991b1b';
        btnLimpar.style.border = '1px solid #fca5a5';
        btnLimpar.style.borderRadius = '7px';
        btnLimpar.style.padding = '0';
        btnLimpar.style.fontSize = '12px';
        btnLimpar.style.fontWeight = '800';
        btnLimpar.style.cursor = 'pointer';
      }

      acoesRow.appendChild(btnPreencher);
      acoesRow.appendChild(btnLimpar);

      const btnAvancar = document.createElement('button');
      btnAvancar.id = 'mano-float-btn-avancar';
      btnAvancar.type = 'button';
      btnAvancar.hidden = true;
      if (btnAvancar.style) {
        btnAvancar.style.width = '100%';
        btnAvancar.style.height = '34px';
        btnAvancar.style.boxSizing = 'border-box';
        btnAvancar.style.display = 'inline-flex';
        btnAvancar.style.alignItems = 'center';
        btnAvancar.style.justifyContent = 'center';
        btnAvancar.style.background = 'linear-gradient(135deg, #1d4ed8, #0f4c81)';
        btnAvancar.style.backgroundColor = '#1d4ed8';
        btnAvancar.style.color = '#ffffff';
        btnAvancar.style.border = '0';
        btnAvancar.style.borderRadius = '7px';
        btnAvancar.style.padding = '0 10px';
        btnAvancar.style.fontSize = '12px';
        btnAvancar.style.fontWeight = '800';
        btnAvancar.style.cursor = 'pointer';
      }

      const travaFinalEl = document.createElement('div');
      travaFinalEl.id = 'mano-float-trava-final';
      travaFinalEl.hidden = true;
      travaFinalEl.textContent = '🔒 Última fase: botão Passar proibido — confira e envie manualmente no SISREG.';
      if (travaFinalEl.style) {
        travaFinalEl.style.fontSize = '11px';
        travaFinalEl.style.fontWeight = '800';
        travaFinalEl.style.color = '#78350f';
        travaFinalEl.style.backgroundColor = '#fef3c7';
        travaFinalEl.style.border = '1px solid #f59e0b';
        travaFinalEl.style.borderRadius = '7px';
        travaFinalEl.style.padding = '6px 8px';
      }

      const feedbackEl = document.createElement('div');
      feedbackEl.id = 'mano-float-feedback';
      feedbackEl.hidden = true;
      if (feedbackEl.style) {
        feedbackEl.style.fontSize = '11px';
        feedbackEl.style.fontWeight = '700';
        feedbackEl.style.color = '#065f46';
      }

      const rodapeEl = document.createElement('div');
      rodapeEl.textContent = '🔒 Nunca clica em Enviar/Confirmar';
      if (rodapeEl.style) {
        rodapeEl.style.fontSize = '10.5px';
        rodapeEl.style.color = '#64748b';
      }

      corpo.appendChild(stepperEl);
      corpo.appendChild(resumoEl);
      corpo.appendChild(bairroStatusEl);
      corpo.appendChild(examesEl);
      corpo.appendChild(acoesRow);
      corpo.appendChild(btnAvancar);
      corpo.appendChild(travaFinalEl);
      corpo.appendChild(feedbackEl);
      corpo.appendChild(rodapeEl);

      box.appendChild(hdr);
      box.appendChild(corpo);
      document.body.appendChild(box);

      if (typeof btnMin.addEventListener === 'function') {
        btnMin.addEventListener('click', () => {
          st.minimizado = !st.minimizado;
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
          const txtEx = String(examesEl.value || '').trim();
          const payloadEfetivo = telaClick === 'marcar_procedimentos'
            ? { ...(st.payload || {}), procedimento_nome: txtEx || st.payload?.procedimento_nome || '' }
            : st.payload;
          if (!payloadEfetivo) return;
          const res = preencherTelaSisreg(payloadEfetivo);
          feedbackEl.hidden = false;
          if (res && res.ok && Array.isArray(res.preenchidos) && res.preenchidos.length > 0) {
            if (feedbackEl.style) feedbackEl.style.color = '#065f46';
            const av = res.avisos && res.avisos.length > 0 ? ` (${res.avisos.join('; ')})` : '';
            feedbackEl.textContent = `✅ Preenchido: ${res.preenchidos.join(', ')}${av}`;
          } else {
            if (feedbackEl.style) feedbackEl.style.color = '#b91c1c';
            const av = res && res.avisos && res.avisos.length > 0 ? res.avisos.join('; ') : 'Nenhum campo encontrado nesta tela.';
            feedbackEl.textContent = `⚠️ ${av}`;
          }
        });
      }

      if (typeof btnAvancar.addEventListener === 'function') {
        btnAvancar.addEventListener('click', () => {
          const resAv = avancarFaseIntermediariaSisreg();
          feedbackEl.hidden = false;
          if (resAv && resAv.ok) {
            if (feedbackEl.style) feedbackEl.style.color = '#1d4ed8';
            feedbackEl.textContent = `➡️ Avançando (${resAv.acao || 'Continuar'})...`;
          } else {
            if (feedbackEl.style) feedbackEl.style.color = '#b91c1c';
            feedbackEl.textContent = `⚠️ ${resAv?.motivo || 'Não foi possível passar de fase.'}`;
          }
        });
      }

      if (typeof btnLimpar.addEventListener === 'function') {
        btnLimpar.addEventListener('click', () => {
          void limparPayloadRamSisreg().then(() => {
            st.payload = null;
            feedbackEl.hidden = false;
            if (feedbackEl.style) feedbackEl.style.color = '#475569';
            feedbackEl.textContent = '🧹 Memória limpa.';
            montarOuAtualizarPainelFlutuanteSisreg(null);
          });
        });
      }

      if (typeof hdr.addEventListener === 'function' && typeof document.addEventListener === 'function') {
        let arrastando = false;
        let offX = 0;
        let offY = 0;
        hdr.addEventListener('mousedown', ev => {
          if (ev.target === btnMin || ev.target === btnClose) return;
          if (typeof box.getBoundingClientRect !== 'function') return;
          const rect = box.getBoundingClientRect();
          arrastando = true;
          offX = ev.clientX - rect.left;
          offY = ev.clientY - rect.top;
        });
        document.addEventListener('mousemove', ev => {
          if (!arrastando || !box.style) return;
          const x = Math.max(4, ev.clientX - offX);
          const y = Math.max(4, ev.clientY - offY);
          st.posLeft = x;
          st.posTop = y;
          box.style.left = `${x}px`;
          box.style.top = `${y}px`;
          box.style.right = 'auto';
          box.style.bottom = 'auto';
        });
        document.addEventListener('mouseup', () => {
          arrastando = false;
        });
      }
    }

    box.setAttribute?.('data-mano-tela', telaAtual);
    if (st.posLeft !== null && st.posTop !== null && box.style) {
      box.style.left = `${st.posLeft}px`;
      box.style.top = `${st.posTop}px`;
      box.style.right = 'auto';
      box.style.bottom = 'auto';
    }

    const corpoEl = typeof document.getElementById === 'function' ? document.getElementById('mano-float-body') : null;
    const minEl = typeof document.getElementById === 'function' ? document.getElementById('mano-float-min') : null;
    const stepperNode = typeof document.getElementById === 'function' ? document.getElementById('mano-float-stepper') : null;
    const resumoNode = typeof document.getElementById === 'function' ? document.getElementById('mano-float-resumo') : null;
    const bairroNode = typeof document.getElementById === 'function' ? document.getElementById('mano-float-bairro-status') : null;
    const examesNode = typeof document.getElementById === 'function' ? document.getElementById('mano-float-exames') : null;
    const btnFillNode = typeof document.getElementById === 'function' ? document.getElementById('mano-float-btn-preencher') : null;
    const btnClrNode = typeof document.getElementById === 'function' ? document.getElementById('mano-float-btn-limpar') : null;
    const btnAvNode = typeof document.getElementById === 'function' ? document.getElementById('mano-float-btn-avancar') : null;
    const travaFinalNode = typeof document.getElementById === 'function' ? document.getElementById('mano-float-trava-final') : null;

    if (stepperNode) {
      const mapasEtapas = {
        cadweb_busca: 'Etapa 1/5 · Busca CADWEB',
        cadweb_confirmacao: 'Etapa 2/5 · Conferir Bairro',
        marcar_passo1: 'Etapa 3/5 · Solicitação Passo 1',
        marcar_procedimentos: 'Etapa 4/5 · Exames Passo 2',
        marcar_final: 'Etapa 5/5 · Formulário Final 🔒'
      };
      stepperNode.textContent = mapasEtapas[telaAtual] || 'Mano SISREG';
    }

    if (corpoEl) corpoEl.hidden = Boolean(st.minimizado);
    if (minEl) minEl.textContent = st.minimizado ? '⬜' : '—';
    box.hidden = Boolean(st.fechado);
    if (reabrirBtn) reabrirBtn.hidden = !st.fechado;
    if (box.style) box.style.width = st.minimizado ? '195px' : '308px';

    const p = st.payload;
    if (resumoNode) {
      if (p) {
        const nm = p.nome_paciente || '(Sem nome)';
        const cns = p.nu_cns ? ` · CNS ${p.nu_cns}` : '';
        resumoNode.textContent = `👤 ${nm}${cns}`;
      } else {
        resumoNode.textContent = 'Nenhum paciente na memória. Envie pela Prévia Regulação ou /admin/mano.';
      }
    }

    let statusBairroAtual = null;
    if (bairroNode) {
      if (telaAtual === 'cadweb_confirmacao') {
        const vb = aplicarSinalizacaoBairroCadweb();
        statusBairroAtual = vb ? vb.status : null;
        bairroNode.hidden = false;
        if (vb && vb.status === 'permitido') {
          bairroNode.textContent = `✅ Bairro correto (${vb.bairroPermitido}) — Área da USF`;
          if (bairroNode.style) {
            bairroNode.style.backgroundColor = '#dcfce7';
            bairroNode.style.color = '#14532d';
          }
        } else if (vb && vb.status === 'fora_area') {
          bairroNode.textContent = '⛔ BAIRRO FORA DA ÁREA (Regulação volta!)';
          if (bairroNode.style) {
            bairroNode.style.backgroundColor = '#fee2e2';
            bairroNode.style.color = '#991b1b';
          }
        } else if (vb && vb.status === 'vazio') {
          bairroNode.textContent = '⛔ BAIRRO EM BRANCO no cadastro!';
          if (bairroNode.style) {
            bairroNode.style.backgroundColor = '#fee2e2';
            bairroNode.style.color = '#991b1b';
          }
        } else {
          bairroNode.textContent = '⚠️ Confira se o bairro é Areias, Estância ou Caçote.';
          if (bairroNode.style) {
            bairroNode.style.backgroundColor = '#fef3c7';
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
      if (ehPasso2 && !String(examesNode.value || '').trim() && p && p.procedimento_nome) {
        examesNode.value = p.procedimento_nome;
      }
    }

    if (btnClrNode) {
      btnClrNode.hidden = !p;
    }

    if (btnFillNode) {
      if (telaAtual === 'cadweb_confirmacao') {
        btnFillNode.hidden = true;
      } else {
        btnFillNode.hidden = false;
        const rotulosBotao = {
          cadweb_busca: '✍️ Preencher Busca CADWEB',
          marcar_passo1: '✍️ Preencher Passo 1',
          marcar_procedimentos: '☑️ Marcar Exames (Passo 2)',
          marcar_final: '✍️ Preencher Formulário Final'
        };
        btnFillNode.textContent = rotulosBotao[telaAtual] || '✍️ Preencher Tela';
        const temEx = Boolean(examesNode && String(examesNode.value || '').trim());
        btnFillNode.disabled = ehPasso2 ? !(p || temEx) : !p;
        if (btnFillNode.style) {
          btnFillNode.style.opacity = btnFillNode.disabled ? '0.5' : '1';
        }
      }
    }

    if (btnAvNode) {
      if (telaAtual === 'marcar_final' || !TELAS_AVANCO_PERMITIDO.has(telaAtual)) {
        btnAvNode.hidden = true;
        btnAvNode.disabled = true;
      } else {
        btnAvNode.hidden = false;
        const bairroBloq = telaAtual === 'cadweb_confirmacao' &&
          (statusBairroAtual === 'fora_area' || statusBairroAtual === 'vazio');
        btnAvNode.disabled = bairroBloq;
        if (btnAvNode.style) btnAvNode.style.opacity = bairroBloq ? '0.48' : '1';
        const rotulosAv = {
          cadweb_busca: '➡️ Pesquisar no SISREG',
          cadweb_confirmacao: bairroBloq ? '⛔ Bairro fora da área' : '➡️ Continuar (Bairro OK)',
          marcar_passo1: '➡️ Passar para Exames',
          marcar_procedimentos: '➡️ Passar para Final'
        };
        btnAvNode.textContent = rotulosAv[telaAtual] || '➡️ Passar de Fase';
      }
    }

    if (travaFinalNode) {
      travaFinalNode.hidden = telaAtual !== 'marcar_final';
    }

    return box;
  }

  window.__manoColetarDiagnosticoSisreg = coletarDiagnosticoSomenteLeitura;
  window.__manoDetectarTelaSisreg = detectarTelaSisreg;
  window.__manoPreencherTelaSisreg = preencherTelaSisreg;
  window.__manoVerificarBairroSisreg = aplicarSinalizacaoBairroCadweb;
  window.__manoMontarPainelFlutuante = montarOuAtualizarPainelFlutuanteSisreg;
  window.__manoAvancarFaseSisreg = avancarFaseIntermediariaSisreg;

  try {
    if (detectarTelaSisreg() === 'cadweb_confirmacao') {
      aplicarSinalizacaoBairroCadweb();
    }
    if (TELAS_PAINEL_FLUTUANTE.has(detectarTelaSisreg())) {
      const temChromePayload = typeof chrome !== 'undefined' && (
        (chrome.runtime && typeof chrome.runtime.sendMessage === 'function') ||
        (chrome.storage && chrome.storage.session && typeof chrome.storage.session.get === 'function')
      );
      if (temChromePayload) {
        void lerPayloadRamSisreg()
          .then(payload => {
            try { montarOuAtualizarPainelFlutuanteSisreg(payload); } catch {}
          })
          .catch(() => {});
      } else {
        montarOuAtualizarPainelFlutuanteSisreg(null);
      }
    }
  } catch {}

  if (!window.__manoFloatStorageListenerAtivo && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    window.__manoFloatStorageListenerAtivo = true;
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'session' && changes && Object.prototype.hasOwnProperty.call(changes, 'mano_payload_ativo')) {
        if (TELAS_PAINEL_FLUTUANTE.has(detectarTelaSisreg())) {
          montarOuAtualizarPainelFlutuanteSisreg(changes.mano_payload_ativo?.newValue || null);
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
      }
      return false;
    });
  }
})();
