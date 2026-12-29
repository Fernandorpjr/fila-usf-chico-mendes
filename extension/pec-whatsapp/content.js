// Extensão PEC → Fila & WhatsApp (v0.2.0)
// Injeta botões rápidos "➕ Fila" e "📲 WhatsApp" nos cards da agenda do e-SUS PEC
// e mantém o coletor estrutural somente leitura acessível via popup (zero PII).
(function () {
  const PEC_WA_VERSION = '0.2.0';
  const POPPER_IGNORAR_TESTIDS = new Set([
    'EventoAgendamentoPopperButton.button',
    'ContainerAgendamentoConsulta.container',
    'MenuAcoesAgendamento.button',
    'EventoAgendamentoReserva.container'
  ]);

  function ehElementoPecWa(el) {
    let cur = el;
    while (cur) {
      const id = String(cur.id || '');
      const cls = typeof cur.className === 'string' ? cur.className : '';
      if (id.startsWith('pec-wa-') || /\b(pec-wa-card-bar|pec-wa-btn)\b/.test(cls)) {
        return true;
      }
      cur = cur.parentElement || cur.parentNode || null;
    }
    return false;
  }
  const DIALOG_SELECTOR = '[role="dialog"], [aria-modal="true"], dialog, .modal, .MuiDialog-root, .MuiDrawer-root';
  const OPEN_DIALOG_SELECTOR = '[role="dialog"], [aria-modal="true"], dialog[open], .MuiDialog-root, .MuiDrawer-root';
  const AGENDA_CLASS_REGEX = /(agenda|schedule|appointment|slot|card|list|grid|calendar|table|drawer|modal|profissional|horario|consulta|agend)/i;
  const REGEX_TEM_TELEFONE = /\(\s*\d{2}\s*\)\s*\d{4,5}[-\s]?\d{4}|\b\d{2}\s*9\d{4}[-\s]?\d{4}\b/;
  const REGEX_TEM_HORARIO = /\b([01]?\d|2[0-3]):[0-5]\d\b/;
  const REGEX_TEM_DATA = /\b\d{2}\/\d{2}\/\d{4}\b/;

  const UI_VOCAB_SEGURO = /\b(agenda\w*|agend\w*|novo|nova|salvar|cancel\w*|edit\w*|exclu\w*|remov\w*|fech\w*|volt\w*|confirm\w*|busc\w*|pesquis\w*|filtr\w*|limp\w*|imprim\w*|detalh\w*|visualiz\w*|abr\w*|adicion\w*|incluir|atend\w*|cham\w*|horari\w*|hora|cidad\w*|pacient\w*|telefon\w*|celul\w*|contat\w*|profission\w*|medic\w*|enferm\w*|dentist\w*|equipe|unidad\w*|data|dia|semana|mes|ano|hoje|observac\w*|acao|acoes|menu|opco\w*|mais|ver|ok|sim|nao|anterior|proxim\w*|avanc\w*|reagend\w*|bloque\w*|desbloque\w*|encaixe|retorno|triag\w*|consult\w*|exame\w*|procediment\w*|whats\w*|fila|copi\w*|export\w*|import\w*|list\w*|grade|calend\w*|puericult\w*|clinic\w*|geral|marcar|marcad\w*|finaliz\w*|conclu\w*|pend\w*|status|situac\w*|cns|cpf|sus|prontuar\w*|fich\w*|cadastr\w*|selecion\w*|escolh\w*|tipo|especialidad\w*|motivo|enviar|criar|atualiz\w*|recarreg\w*|info\w*|ajud\w*|config\w*)\b/i;

  function normSimples(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  function rotuloUiSeguro(raw, maxLen = 36) {
    const s = mascararTextoEstrutural(raw, maxLen + 8);
    if (!s || s.length > maxLen) return '';
    // Rejeita se contém palavra totalmente em CAIXA ALTA com 4+ letras que não é termo de UI (ex: nomes de pacientes)
    const palavras = s.split(/\s+/).filter(Boolean);
    if (palavras.length >= 2) {
      const suspeitaNome = palavras.some(p => {
        const clean = p.replace(/[^A-Za-zÀ-ÿ]/g, '');
        return clean.length >= 3 && clean === clean.toUpperCase() && !/^(CNS|CPF|SUS|PEC|ESUS|USF|OK|SMS|UBS|ACS)$/.test(normSimples(clean).toUpperCase());
      });
      if (suspeitaNome) return '';
    }
    const temTermoUi = palavras.some(p => UI_VOCAB_SEGURO.test(normSimples(p)));
    if (!temTermoUi) return '';
    return s;
  }

  function mascararTextoEstrutural(raw, maxLen = 48) {
    if (raw === undefined || raw === null) return '';
    let s = String(raw).replace(/\s+/g, ' ').trim();
    if (!s) return '';
    // Rejeita strings com aparência de e-mail
    if (/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(s)) {
      return '[email]';
    }
    // Mascara telefones com DDD, CPF, CNS ou sequências de 4+ dígitos
    s = s.replace(/\(\s*\d{2}\s*\)\s*[\d\s.-]{4,}/g, '(xx) ###');
    s = s.replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '###');
    s = s.replace(/\d{4,}/g, '###');
    if (s.length > maxLen) {
      s = s.slice(0, maxLen).trim();
    }
    return s;
  }

  function textoCurtoSeguro(raw, maxLen = 36) {
    const s = mascararTextoEstrutural(raw, maxLen + 8);
    if (!s || s.length > maxLen) return '';
    return s;
  }

  function elementoVisivel(el) {
    if (!el) return false;
    if (el.hidden) return false;
    const style = el.style || {};
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      try {
        const cs = window.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      } catch (_) {}
    }
    return true;
  }

  function getAttr(el, name) {
    if (!el) return '';
    if (typeof el.getAttribute === 'function') {
      const v = el.getAttribute(name);
      return v === null || v === undefined ? '' : String(v);
    }
    return el[name] === null || el[name] === undefined ? '' : String(el[name]);
  }

  function estaEmDialog(el) {
    if (!el) return false;
    if (typeof el.closest === 'function') {
      try {
        if (el.closest(DIALOG_SELECTOR)) return true;
      } catch (_) {}
    }
    let cur = el.parentElement || el.parentNode || null;
    while (cur) {
      const role = getAttr(cur, 'role').toLowerCase();
      const ariaModal = getAttr(cur, 'aria-modal').toLowerCase();
      const tag = String(cur.tagName || '').toLowerCase();
      const cls = String(cur.className || '');
      if (
        role === 'dialog' ||
        ariaModal === 'true' ||
        tag === 'dialog' ||
        /\b(modal|MuiDialog-root|MuiDrawer-root)\b/.test(cls)
      ) {
        return true;
      }
      cur = cur.parentElement || cur.parentNode || null;
    }
    return false;
  }

  function obterPadraoRotaPec(pathname) {
    const p = String(pathname || '/');
    return p
      .split('/')
      .map(seg => (/^\d+$/.test(seg) ? ':num' : seg))
      .join('/');
  }

  function estaEmBarraBrasil(el) {
    if (!el) return false;
    if (typeof el.closest === 'function') {
      try {
        if (el.closest('#barra-brasil, .lista-barra-brasil')) return true;
      } catch (_) {}
    }
    let cur = el;
    while (cur) {
      const id = String(cur.id || '').toLowerCase();
      const cls = typeof cur.className === 'string' ? cur.className : '';
      if (id === 'barra-brasil' || /\blista-barra-brasil\b/.test(cls)) return true;
      cur = cur.parentElement || cur.parentNode || null;
    }
    return false;
  }

  function detectarTelaPec() {
    if (typeof document === 'undefined') return 'pec_outra';
    const pathLower = String((window && window.location && window.location.pathname) || '').toLowerCase();
    const q = sel => (typeof document.querySelector === 'function' ? document.querySelector(sel) : null);
    const temLoginDom = Boolean(
      q('input[type="password"]') ||
      q('input[name="password"]') ||
      q('[data-testid="LoginForm.access-button"]')
    );
    if (temLoginDom || pathLower.includes('/login') || pathLower.includes('/auth')) {
      return 'login';
    }
    if (pathLower.startsWith('/agenda') || pathLower.includes('/agenda/')) {
      return 'agenda';
    }
    if (
      pathLower.includes('/cidadao') ||
      pathLower.includes('/prontuario') ||
      pathLower.includes('/atendimento')
    ) {
      return 'atendimento';
    }
    return 'pec_outra';
  }

  function obterLabelCampo(el) {
    const id = String(el.id || getAttr(el, 'id') || '').trim();
    if (id && typeof document.querySelectorAll === 'function') {
      const labels = Array.from(document.querySelectorAll('label') || []);
      const match = labels.find(lbl => getAttr(lbl, 'for') === id);
      if (match) {
        const txt = textoCurtoSeguro(match.textContent, 42);
        if (txt) return txt;
      }
    }
    const labelledBy = getAttr(el, 'aria-labelledby').trim();
    if (labelledBy && typeof document.getElementById === 'function') {
      const firstId = labelledBy.split(/\s+/)[0];
      const lblEl = firstId ? document.getElementById(firstId) : null;
      if (lblEl) {
        const txt = textoCurtoSeguro(lblEl.textContent, 42);
        if (txt) return txt;
      }
    }
    let cur = el.parentElement || el.parentNode || null;
    for (let depth = 0; depth < 3 && cur; depth++) {
      if (String(cur.tagName || '').toLowerCase() === 'label') {
        const txt = textoCurtoSeguro(cur.textContent, 42);
        if (txt) return txt;
        break;
      }
      cur = cur.parentElement || cur.parentNode || null;
    }
    return '';
  }

  function extrairClassesPrincipais(el, maxClasses = 4) {
    const clsRaw = typeof el.className === 'string' ? el.className : '';
    if (!clsRaw) return [];
    return clsRaw
      .split(/\s+/)
      .map(c => c.trim())
      .filter(c => c && c.length <= 45)
      .slice(0, maxClasses);
  }

  function extrairArvoreSemTexto(el, maxDepth = 2, depth = 0) {
    if (!el || depth > maxDepth) return null;
    const node = {
      tag: String(el.tagName || '').toLowerCase(),
      classes: extrairClassesPrincipais(el, 3)
    };
    const testId = getAttr(el, 'data-testid') || getAttr(el, 'data-cy');
    if (testId) node.dataTestId = testId.slice(0, 60);
    const aria = rotuloUiSeguro(getAttr(el, 'aria-label'), 36);
    if (aria) node.ariaLabel = aria;
    const role = getAttr(el, 'role');
    if (role) node.role = role.slice(0, 24);
    const txtBruto = String(el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txtBruto) {
      node.temTextoCurto = true;
      if (REGEX_TEM_TELEFONE.test(txtBruto)) node.temPadraoTelefone = true;
      if (REGEX_TEM_HORARIO.test(txtBruto)) node.temPadraoHorario = true;
      if (REGEX_TEM_DATA.test(txtBruto)) node.temPadraoData = true;
    }
    if (depth < maxDepth && el.children && el.children.length > 0) {
      const filhos = Array.from(el.children)
        .slice(0, 12)
        .map(ch => extrairArvoreSemTexto(ch, maxDepth, depth + 1))
        .filter(Boolean);
      if (filhos.length > 0) node.filhos = filhos;
    }
    return node;
  }

  function coletarDiagnosticoPecSomenteLeitura() {
    const loc = (typeof window !== 'undefined' && window.location) || {};
    const host = String(loc.host || '');
    const pathname = String(loc.pathname || '/');
    const rotaPadrao = obterPadraoRotaPec(pathname);
    const telaDetectada = detectarTelaPec();
    const isTopFrame = typeof window !== 'undefined' ? window === window.top : true;
    const frameName = typeof window !== 'undefined' && window.name ? String(window.name) : null;
    const readyState = typeof document !== 'undefined' && document.readyState ? String(document.readyState) : '';

    if (telaDetectada === 'login') {
      return {
        ok: true,
        versao: PEC_WA_VERSION,
        host,
        rotaPadrao,
        isTopFrame,
        frameName,
        readyState,
        telaDetectada: 'login',
        counts: {
          forms: 0,
          inputsVisiveis: 0,
          selects: 0,
          textareas: 0,
          buttons: 0,
          dialogs: 0,
          tables: 0,
          testIds: 0
        },
        estruturaCampos: [],
        estruturaBotoes: [],
        estruturaModais: [],
        estruturaAgenda: null
      };
    }

    const qAll = sel => {
      if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return [];
      try {
        return Array.from(document.querySelectorAll(sel) || []);
      } catch (_) {
        return [];
      }
    };

    const forms = qAll('form');
    const rawInputs = qAll('input, select, textarea');
    const camposFiltrados = rawInputs.filter(el => {
      if (ehElementoPecWa(el)) return false;
      const tag = String(el.tagName || '').toLowerCase();
      const type = String(getAttr(el, 'type') || el.type || '').toLowerCase();
      if (tag === 'input' && (type === 'password' || type === 'hidden' || type === 'button' || type === 'submit' || type === 'reset')) {
        return false;
      }
      return elementoVisivel(el);
    });

    const estruturaCampos = camposFiltrados.slice(0, 80).map(el => {
      const tag = String(el.tagName || '').toLowerCase();
      const type = tag === 'input' ? String(getAttr(el, 'type') || el.type || 'text').toLowerCase() : null;
      return {
        tag,
        type,
        id: el.id || getAttr(el, 'id') || null,
        name: el.name || getAttr(el, 'name') || null,
        role: getAttr(el, 'role') || null,
        dataTestId: getAttr(el, 'data-testid') || getAttr(el, 'data-cy') || null,
        ariaLabel: textoCurtoSeguro(getAttr(el, 'aria-label'), 42) || null,
        placeholder: mascararTextoEstrutural(getAttr(el, 'placeholder'), 45) || null,
        labelTexto: obterLabelCampo(el) || null,
        disabled: Boolean(el.disabled),
        readOnly: Boolean(el.readOnly),
        inDialog: estaEmDialog(el)
      };
    });

    const botoesRaw = qAll('button, [role="button"], input[type="button"], input[type="submit"]')
      .filter(el => !ehElementoPecWa(el) && elementoVisivel(el));
    const estruturaBotoes = botoesRaw.slice(0, 60).map(el => {
      const tag = String(el.tagName || '').toLowerCase();
      const rawTxt = tag === 'input' ? '' : (el.textContent || '');
      return {
        tag,
        id: el.id || getAttr(el, 'id') || null,
        name: el.name || getAttr(el, 'name') || null,
        type: getAttr(el, 'type') || el.type || null,
        dataTestId: getAttr(el, 'data-testid') || getAttr(el, 'data-cy') || null,
        ariaLabel: textoCurtoSeguro(getAttr(el, 'aria-label'), 42) || null,
        title: textoCurtoSeguro(getAttr(el, 'title'), 42) || null,
        textoCurto: rotuloUiSeguro(rawTxt, 36) || null,
        inDialog: estaEmDialog(el),
        disabled: Boolean(el.disabled)
      };
    });

    const dialogsRaw = qAll(OPEN_DIALOG_SELECTOR).filter(el => !ehElementoPecWa(el) && elementoVisivel(el));
    const estruturaModais = dialogsRaw.slice(0, 5).map(dlg => {
      const qDlg = sel => {
        try {
          return typeof dlg.querySelectorAll === 'function' ? Array.from(dlg.querySelectorAll(sel) || []) : [];
        } catch (_) {
          return [];
        }
      };
      const heading = qDlg('h1, h2, h3, h4, [role="heading"]')[0] || null;
      const inputsDlg = qDlg('input, select, textarea').filter(el => {
        const tag = String(el.tagName || '').toLowerCase();
        const tp = String(getAttr(el, 'type') || el.type || '').toLowerCase();
        return !(tag === 'input' && (tp === 'password' || tp === 'hidden' || tp === 'button' || tp === 'submit' || tp === 'reset'));
      });
      const btnsDlg = qDlg('button, [role="button"], input[type="button"], input[type="submit"]').filter(elementoVisivel);
      const botoesResumo = [];
      for (const b of btnsDlg) {
        const bTag = String(b.tagName || '').toLowerCase();
        const lbl = rotuloUiSeguro(
          getAttr(b, 'aria-label') || getAttr(b, 'title') || (bTag === 'input' ? '' : b.textContent),
          36
        );
        if (lbl && !botoesResumo.includes(lbl)) {
          botoesResumo.push(lbl);
        }
        if (botoesResumo.length >= 12) break;
      }
      const camposResumo = inputsDlg.slice(0, 25).map(el => {
        const tag = String(el.tagName || '').toLowerCase();
        return {
          tag,
          type: tag === 'input' ? String(getAttr(el, 'type') || el.type || 'text').toLowerCase() : null,
          name: el.name || getAttr(el, 'name') || null,
          dataTestId: getAttr(el, 'data-testid') || getAttr(el, 'data-cy') || null,
          placeholder: mascararTextoEstrutural(getAttr(el, 'placeholder'), 40) || null,
          labelTexto: obterLabelCampo(el) || null
        };
      });
      return {
        tag: String(dlg.tagName || '').toLowerCase(),
        role: getAttr(dlg, 'role') || null,
        id: dlg.id || getAttr(dlg, 'id') || null,
        dataTestId: getAttr(dlg, 'data-testid') || getAttr(dlg, 'data-cy') || null,
        ariaLabel: textoCurtoSeguro(getAttr(dlg, 'aria-label'), 42) || null,
        classesPrincipais: extrairClassesPrincipais(dlg, 4),
        tituloModal: heading ? (rotuloUiSeguro(heading.textContent, 45) || null) : null,
        qtdInputs: inputsDlg.filter(e => String(e.tagName || '').toLowerCase() === 'input').length,
        qtdSelects: inputsDlg.filter(e => String(e.tagName || '').toLowerCase() === 'select').length,
        qtdBotoes: btnsDlg.length,
        botoesResumo,
        camposResumo
      };
    });

    const tablesRaw = qAll('table');
    const allTestIdsRaw = qAll('[data-testid], [data-cy]');
    let estruturaAgenda = null;
    if (telaDetectada === 'agenda' || tablesRaw.length > 0 || allTestIdsRaw.length > 0) {
      const headersTabela = [];
      for (const th of qAll('th, [role="columnheader"]')) {
        const t = textoCurtoSeguro(th.textContent, 36);
        if (t && !headersTabela.includes(t)) headersTabela.push(t);
        if (headersTabela.length >= 20) break;
      }

      const testIdsAgenda = [];
      for (const el of allTestIdsRaw) {
        if (ehElementoPecWa(el)) continue;
        const tid = (getAttr(el, 'data-testid') || getAttr(el, 'data-cy')).trim();
        if (tid && !testIdsAgenda.includes(tid)) testIdsAgenda.push(tid.slice(0, 60));
        if (testIdsAgenda.length >= 80) break;
      }

      const classesContainerAgenda = [];
      for (const el of qAll('[class]')) {
        if (ehElementoPecWa(el) || estaEmBarraBrasil(el)) continue;
        const clsStr = typeof el.className === 'string' ? el.className : '';
        for (const c of clsStr.split(/\s+/)) {
          const clean = c.trim();
          if (clean && clean.length <= 45 && AGENDA_CLASS_REGEX.test(clean) && !classesContainerAgenda.includes(clean)) {
            classesContainerAgenda.push(clean);
            if (classesContainerAgenda.length >= 30) break;
          }
        }
        if (classesContainerAgenda.length >= 30) break;
      }

      const iconesEChips = [];
      for (const el of qAll('button[aria-label], button[title], [role="button"][aria-label], [role="button"][title]')) {
        const rot = textoCurtoSeguro(getAttr(el, 'aria-label') || getAttr(el, 'title'), 40);
        if (rot && !iconesEChips.includes(rot)) iconesEChips.push(rot);
        if (iconesEChips.length >= 25) break;
      }

      const containerAgendEl = qAll('[data-testid="ContainerAgendamentoConsulta.container"]').find(el => !estaEmBarraBrasil(el)) || null;
      const amostraContainerAgendamento = containerAgendEl ? extrairArvoreSemTexto(containerAgendEl, 3, 0) : null;

      const candidatosPopper = qAll(
        '[data-popper-placement], [role="dialog"], [role="tooltip"], [aria-modal="true"], dialog[open], .MuiDialog-root, .MuiDrawer-root, .MuiPopper-root, .MuiPopover-root, [data-testid*="Popper"], [data-testid*="Popover"], [data-testid*="Modal"], [data-testid*="Agendar"], [data-testid*="Detalhes"], [data-testid*="Agendamento"]'
      ).filter(el => {
        if (ehElementoPecWa(el) || estaEmBarraBrasil(el) || !elementoVisivel(el)) return false;
        const tid = getAttr(el, 'data-testid');
        if (POPPER_IGNORAR_TESTIDS.has(tid)) return false;
        return true;
      });
      // Fallback: captura portais React posicionados diretamente em body > div com z-index >= 100
      const bodyChildren = (typeof document !== 'undefined' && document.body && document.body.children)
        ? Array.from(document.body.children)
        : [];
      for (const ch of bodyChildren) {
        if (!ch || String(ch.tagName || '').toLowerCase() !== 'div') continue;
        if (ehElementoPecWa(ch) || estaEmBarraBrasil(ch) || !elementoVisivel(ch)) continue;
        let pos = String((ch.style && ch.style.position) || '').toLowerCase();
        let zRaw = (ch.style && ch.style.zIndex !== undefined) ? String(ch.style.zIndex) : '';
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
          try {
            const cs = window.getComputedStyle(ch);
            if (cs) {
              if (!pos && cs.position) pos = String(cs.position).toLowerCase();
              if (!zRaw && cs.zIndex) zRaw = String(cs.zIndex);
            }
          } catch (_) {}
        }
        const zNum = parseInt(zRaw, 10);
        if ((pos === 'fixed' || pos === 'absolute') && Number.isFinite(zNum) && zNum >= 100) {
          candidatosPopper.push(ch);
        }
      }
      const amostrasPopperOuForm = [];
      const poppersVistos = new Set();
      for (const pEl of candidatosPopper) {
        if (poppersVistos.has(pEl)) continue;
        poppersVistos.add(pEl);
        const arvore = extrairArvoreSemTexto(pEl, 3, 0);
        if (arvore) amostrasPopperOuForm.push(arvore);
        if (amostrasPopperOuForm.length >= 5) break;
      }

      const toolbarDataEl = qAll('[data-testid="AgendaToolbar.data"]')[0] || null;
      const amostraToolbarData = toolbarDataEl ? extrairArvoreSemTexto(toolbarDataEl, 2, 0) : null;

      const lotacaoEl = qAll('[data-testid="Combobox.LotacaoAgendaSelect"]')[0] || null;
      const lotacaoPai = lotacaoEl ? (lotacaoEl.parentElement || lotacaoEl.parentNode || null) : null;
      const amostraLotacaoSelect = lotacaoEl
        ? {
            existe: true,
            tag: String(lotacaoEl.tagName || '').toLowerCase(),
            paiDataTestId: lotacaoPai ? (getAttr(lotacaoPai, 'data-testid') || null) : null,
            paiClasses: lotacaoPai ? extrairClassesPrincipais(lotacaoPai, 3) : []
          }
        : null;

      const candidatoItem = qAll('tbody tr, [role="row"], [data-testid*="item"], [data-testid*="slot"], [data-testid*="card"], li')
        .find(el => !estaEmBarraBrasil(el))
        || qAll('[data-testid*="agenda"], [data-testid*="agend"]').find(el => !estaEmBarraBrasil(el))
        || null;
      const amostraEstruturaItem = candidatoItem ? extrairArvoreSemTexto(candidatoItem, 2, 0) : null;

      estruturaAgenda = {
        headersTabela,
        testIdsAgenda,
        classesContainerAgenda,
        iconesEChips,
        amostraEstruturaItem,
        amostraContainerAgendamento,
        amostrasPopperOuForm,
        amostraToolbarData,
        amostraLotacaoSelect
      };
    }

    return {
      ok: true,
      versao: PEC_WA_VERSION,
      host,
      rotaPadrao,
      isTopFrame,
      frameName,
      readyState,
      telaDetectada,
      counts: {
        forms: forms.length,
        inputsVisiveis: camposFiltrados.filter(e => String(e.tagName || '').toLowerCase() === 'input').length,
        selects: camposFiltrados.filter(e => String(e.tagName || '').toLowerCase() === 'select').length,
        textareas: camposFiltrados.filter(e => String(e.tagName || '').toLowerCase() === 'textarea').length,
        buttons: botoesRaw.length,
        dialogs: dialogsRaw.length,
        tables: tablesRaw.length,
        testIds: allTestIdsRaw.length
      },
      estruturaCampos,
      estruturaBotoes,
      estruturaModais,
      estruturaAgenda
    };
  }

  const PEC_WA_CARD_CSS = `
    .pec-wa-card-bar {
      display: inline-flex !important;
      align-items: center !important;
      gap: 3px !important;
      margin-right: 4px !important;
      flex-shrink: 0 !important;
      z-index: 3 !important;
    }
    .pec-wa-btn {
      border: none !important;
      border-radius: 5px !important;
      padding: 2px 6px !important;
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif !important;
      font-size: 10.5px !important;
      font-weight: 700 !important;
      line-height: 1.25 !important;
      color: #ffffff !important;
      cursor: pointer !important;
      white-space: nowrap !important;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.22) !important;
      transition: filter 0.12s ease !important;
    }
    .pec-wa-btn:hover { filter: brightness(1.08) !important; }
    .pec-wa-btn-fila { background: #1d4ed8 !important; }
    .pec-wa-btn-wa { background: #0f766e !important; }
    .pec-wa-btn.is-ok { background: #15803d !important; }
    .pec-wa-btn.is-err { background: #b91c1c !important; }
  `;

  const REGEX_TEL_CARD_PEC = /(?:\+?\s*55[\s-]*)?(?:\(\s*(\d{2})\s*\)|\b(\d{2}))?[\s.-]*(9?\d{4})[\s.-]*(\d{4})\b/;
  const MESES_PT_PEC = {
    janeiro: 1, jan: 1,
    fevereiro: 2, fev: 2,
    marco: 3, mar: 3,
    abril: 4, abr: 4,
    maio: 5, mai: 5,
    junho: 6, jun: 6,
    julho: 7, jul: 7,
    agosto: 8, ago: 8,
    setembro: 9, set: 9,
    outubro: 10, out: 10,
    novembro: 11, nov: 11,
    dezembro: 12, dez: 12
  };

  function injetarEstilosCardPec() {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    if (typeof document.getElementById === 'function' && document.getElementById('pec-wa-styles')) return;
    const parent = document.head || document.body;
    if (!parent || typeof parent.appendChild !== 'function') return;
    const styleEl = document.createElement('style');
    styleEl.id = 'pec-wa-styles';
    styleEl.textContent = PEC_WA_CARD_CSS;
    parent.appendChild(styleEl);
  }

  function formatarTelefonePec(raw) {
    if (!raw) return '';
    let dig = String(raw).replace(/\D/g, '');
    if (dig.length === 12 || dig.length === 13) {
      if (dig.startsWith('55')) dig = dig.slice(2);
    }
    if (dig.length === 8 || dig.length === 9) {
      dig = `81${dig}`;
    }
    if (dig.length === 11) {
      return `+55 ${dig.slice(0, 2)} ${dig.slice(2, 7)}-${dig.slice(7)}`;
    }
    if (dig.length === 10) {
      return `+55 ${dig.slice(0, 2)} ${dig.slice(2, 6)}-${dig.slice(6)}`;
    }
    return '';
  }

  function lerTextoSemPecWa(el) {
    if (!el || ehElementoPecWa(el)) return '';
    if (el.nodeType === 3) return String(el.nodeValue || '');
    const children = el.children || el.childNodes;
    if (children && children.length > 0) {
      const partes = [];
      for (const ch of Array.from(children)) {
        if (ehElementoPecWa(ch)) continue;
        const tid = getAttr(ch, 'data-testid');
        if (tid === 'MenuAcoesAgendamento.button') continue;
        partes.push(lerTextoSemPecWa(ch));
      }
      const unido = partes.join(' ').replace(/\s+/g, ' ').trim();
      if (unido) return unido;
    }
    return String(el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function extrairProfissionalAgendaPec() {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return '';
    const inp = document.querySelector('[data-testid="Combobox.LotacaoAgendaSelect"]');
    if (!inp) return '';
    const raw = String(inp.value || getAttr(inp, 'value') || '').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    const limpo = raw.split(/\s*(?:[-–—|\/])\s*/)[0].trim();
    return limpo.slice(0, 140);
  }

  function parseMesAnoToolbarPec() {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return null;
    const tb = document.querySelector('[data-testid="AgendaToolbar.data"]');
    if (!tb) return null;
    const txt = normSimples(tb.textContent || '');
    if (!txt) return null;
    const mAno = txt.match(/\b(20\d{2})\b/);
    const ano = mAno ? Number(mAno[1]) : null;
    let mes = null;
    for (const [nome, num] of Object.entries(MESES_PT_PEC)) {
      if (new RegExp(`\\b${nome}\\b`).test(txt)) {
        mes = num;
        break;
      }
    }
    return (mes && ano) ? { mes, ano } : { mes, ano };
  }

  function extrairDataCardAgendamentoPec(container) {
    const pathname = String((typeof window !== 'undefined' && window.location && window.location.pathname) || '');
    let anoUrl = null;
    let mesUrl = null;
    let diaUrl = null;
    const mUrl = pathname.match(/\/agenda\/\d+\/(\d{2})(\d{2})(\d{4})/);
    if (mUrl) {
      diaUrl = Number(mUrl[1]);
      mesUrl = Number(mUrl[2]);
      anoUrl = Number(mUrl[3]);
    }

    const qAll = sel => (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function'
      ? Array.from(document.querySelectorAll(sel) || [])
      : []);
    const daySlots = qAll('.rbc-day-slot');
    if (daySlots.length > 1 && container) {
      let colEl = null;
      let cur = container;
      while (cur) {
        const cls = typeof cur.className === 'string' ? cur.className : '';
        if (/\brbc-day-slot\b/.test(cls)) {
          colEl = cur;
          break;
        }
        cur = cur.parentElement || cur.parentNode || null;
      }
      const idxCol = colEl ? daySlots.indexOf(colEl) : -1;
      const headers = qAll('.rbc-header');
      if (idxCol >= 0 && headers[idxCol]) {
        const mDia = String(headers[idxCol].textContent || '').match(/\b([0-3]?\d)\b/);
        if (mDia) {
          const diaHdr = Number(mDia[1]);
          const tb = parseMesAnoToolbarPec();
          const mes = (tb && tb.mes) || mesUrl || (new Date().getMonth() + 1);
          const ano = (tb && tb.ano) || anoUrl || new Date().getFullYear();
          if (diaHdr >= 1 && diaHdr <= 31 && mes >= 1 && mes <= 12) {
            return `${String(ano).padStart(4, '0')}-${String(mes).padStart(2, '0')}-${String(diaHdr).padStart(2, '0')}`;
          }
        }
      }
    }

    if (diaUrl && mesUrl && anoUrl) {
      return `${String(anoUrl).padStart(4, '0')}-${String(mesUrl).padStart(2, '0')}-${String(diaUrl).padStart(2, '0')}`;
    }
    return '';
  }

  function extrairHorarioCardAgendamentoPec(container) {
    let evEl = null;
    let cur = container;
    while (cur) {
      const cls = typeof cur.className === 'string' ? cur.className : '';
      if (/\brbc-event\b/.test(cls)) {
        evEl = cur;
        break;
      }
      cur = cur.parentElement || cur.parentNode || null;
    }

    if (evEl && typeof evEl.querySelector === 'function') {
      const lbl = evEl.querySelector('.rbc-event-label');
      const mLbl = lbl ? String(lbl.textContent || '').match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/) : null;
      if (mLbl) {
        return `${mLbl[1].padStart(2, '0')}:${mLbl[2]}`;
      }
      const titleEv = getAttr(evEl, 'title');
      const mTitle = titleEv.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
      if (mTitle) {
        return `${mTitle[1].padStart(2, '0')}:${mTitle[2]}`;
      }
    }

    const txtCard = lerTextoSemPecWa(container);
    const mCard = txtCard.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
    if (mCard) {
      return `${mCard[1].padStart(2, '0')}:${mCard[2]}`;
    }

    if (container && typeof container.getBoundingClientRect === 'function' && typeof document.querySelectorAll === 'function') {
      try {
        const rectCard = container.getBoundingClientRect();
        const slots = Array.from(document.querySelectorAll('[data-testid^="HoverSlotDisponivel."]') || []);
        let melhorHora = '';
        let menorDist = Infinity;
        for (const s of slots) {
          const tid = getAttr(s, 'data-testid');
          const mH = tid.match(/(\d{2}:\d{2})$/);
          if (!mH || typeof s.getBoundingClientRect !== 'function') continue;
          const r = s.getBoundingClientRect();
          const dist = Math.abs(r.top - rectCard.top);
          if (dist < menorDist) {
            menorDist = dist;
            melhorHora = mH[1];
          }
        }
        if (melhorHora && menorDist <= 40) return melhorHora;
      } catch (_) {}
    }

    return '';
  }

  function limparNomePacientePec(textoBruto, matchTelRaw) {
    let s = String(textoBruto || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    if (matchTelRaw) {
      s = s.replace(matchTelRaw, ' ');
    }
    // Remove telefones residuais, horários, datas, CNS/CPF, idades e status curtos
    s = s.replace(/(?:\+?\s*55[\s-]*)?(?:\(\s*\d{2}\s*\)|\b\d{2}\b)?[\s.-]*9?\d{4}[\s.-]*\d{4}\b/g, ' ');
    s = s.replace(/\b([01]?\d|2[0-3]):[0-5]\d(?:\s*[-–a]\s*([01]?\d|2[0-3]):[0-5]\d)?\b/g, ' ');
    s = s.replace(/\b\d{2}\/\d{2}\/\d{4}\b/g, ' ');
    s = s.replace(/\b\d{6,}\b/g, ' ');
    s = s.replace(/\b\d{1,3}\s*(?:a|anos?|m|meses?|d|dias?)\b/gi, ' ');
    s = s.replace(/\b(?:agendado|confirmado|aguardando|atendido|encaixe|falta|cancelado|retorno|consulta|procedimento|demanda espontanea)\b/gi, ' ');
    s = s.replace(/[•|·]+/g, ' ');
    s = s.replace(/\s*[-–—:,;/]+\s*$/g, '').replace(/^\s*[-–—:,;/]+\s*/g, '');
    s = s.replace(/\s+/g, ' ').trim();
    return s.slice(0, 160);
  }

  function extrairDadosCardAgendamentoPec(container) {
    if (!container) {
      return { nome: '', telefone: '', data: '', horario: '', profissional: '' };
    }
    const btnPopper = typeof container.querySelector === 'function'
      ? container.querySelector('[data-testid="EventoAgendamentoPopperButton.button"]')
      : null;
    const textoBase = lerTextoSemPecWa(btnPopper || container);
    const mTel = textoBase.match(REGEX_TEL_CARD_PEC);
    const telefone = mTel ? formatarTelefonePec(mTel[0]) : '';
    const nome = limparNomePacientePec(textoBase, mTel ? mTel[0] : '');
    const data = extrairDataCardAgendamentoPec(container);
    const horario = extrairHorarioCardAgendamentoPec(container);
    const profissional = extrairProfissionalAgendaPec();

    return {
      nome,
      telefone,
      data,
      horario,
      profissional
    };
  }

  function criarBotaoAcaoCardPec(label, classeExtra, titleTxt, destino, container) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pec-wa-btn ${classeExtra}`;
    btn.textContent = label;
    btn.title = titleTxt;
    const parar = ev => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
    };
    if (typeof btn.addEventListener === 'function') {
      btn.addEventListener('mousedown', parar);
      btn.addEventListener('pointerdown', parar);
      btn.addEventListener('click', ev => {
        parar(ev);
        const dados = extrairDadosCardAgendamentoPec(container);
        const mostrarStatus = (txtTemp, clsTemp) => {
          btn.textContent = txtTemp;
          btn.className = `pec-wa-btn ${classeExtra} ${clsTemp}`;
          if (typeof setTimeout === 'function') {
            setTimeout(() => {
              btn.textContent = label;
              btn.className = `pec-wa-btn ${classeExtra}`;
            }, 2200);
          }
        };
        if (!dados.nome) {
          mostrarStatus('⚠️ Sem nome', 'is-err');
          return;
        }
        const payload = { destino, ...dados };
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'PEC_WA_BG_ENVIAR_FILA', payload }, resp => {
            if (chrome.runtime.lastError || !resp || !resp.ok) {
              mostrarStatus('⚠️ Erro', 'is-err');
              return;
            }
            mostrarStatus('✅ Enviado', 'is-ok');
          });
        } else {
          mostrarStatus('⚠️ Recarregue', 'is-err');
        }
      });
    }
    return btn;
  }

  function injetarBotoesNosCardsAgendaPec() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return 0;
    if (window !== window.top) return 0;
    if (detectarTelaPec() !== 'agenda') return 0;
    if (typeof document.querySelectorAll !== 'function' || typeof document.createElement !== 'function') return 0;

    injetarEstilosCardPec();
    const cards = Array.from(document.querySelectorAll('[data-testid="ContainerAgendamentoConsulta.container"]') || []);
    let injetados = 0;
    for (const card of cards) {
      if (!card || ehElementoPecWa(card)) continue;
      if (typeof card.querySelector === 'function' && card.querySelector('.pec-wa-card-bar')) {
        continue;
      }
      const bar = document.createElement('div');
      bar.className = 'pec-wa-card-bar';

      const btnFila = criarBotaoAcaoCardPec(
        '➕ Fila',
        'pec-wa-btn-fila',
        'Enviar paciente para a Recepção (Fila)',
        'fila',
        card
      );
      const btnWa = criarBotaoAcaoCardPec(
        '📲 WhatsApp',
        'pec-wa-btn-wa',
        'Enviar para Agendamentos / WhatsApp na Fila',
        'agendamento',
        card
      );
      bar.appendChild(btnFila);
      bar.appendChild(btnWa);

      const menuAcoes = typeof card.querySelector === 'function'
        ? card.querySelector('[data-testid="MenuAcoesAgendamento.button"]')
        : null;
      if (menuAcoes && menuAcoes.parentNode && typeof menuAcoes.parentNode.insertBefore === 'function') {
        menuAcoes.parentNode.insertBefore(bar, menuAcoes);
      } else if (typeof card.appendChild === 'function') {
        card.appendChild(bar);
      }
      injetados += 1;
    }
    return injetados;
  }

  function iniciarObservadorAgendaPec() {
    if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) return;
    if (window !== window.top || window.__pecWaAgendaObserverAtivo) return;
    window.__pecWaAgendaObserverAtivo = true;

    let timerDebounce = null;
    const agendarInjecao = () => {
      if (detectarTelaPec() !== 'agenda') return;
      if (timerDebounce !== null && typeof clearTimeout === 'function') clearTimeout(timerDebounce);
      if (typeof setTimeout === 'function') {
        timerDebounce = setTimeout(() => {
          timerDebounce = null;
          injetarBotoesNosCardsAgendaPec();
        }, 180);
      } else {
        injetarBotoesNosCardsAgendaPec();
      }
    };

    if (typeof MutationObserver === 'function') {
      const obs = new MutationObserver(mutations => {
        const relevante = Array.isArray(mutations) && mutations.some(m => m && m.target && !ehElementoPecWa(m.target));
        if (relevante) agendarInjecao();
      });
      obs.observe(document.body, { childList: true, subtree: true });
    }
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('popstate', agendarInjecao);
    }
    if (typeof setInterval === 'function') {
      setInterval(() => {
        if (detectarTelaPec() === 'agenda') injetarBotoesNosCardsAgendaPec();
      }, 2000);
    }
  }

  if (typeof window !== 'undefined') {
    window.__pecWaColetarDiagnostico = coletarDiagnosticoPecSomenteLeitura;
    window.__pecWaExtrairDadosCard = extrairDadosCardAgendamentoPec;
    window.__pecWaInjetarBotoesAgenda = injetarBotoesNosCardsAgendaPec;
    injetarBotoesNosCardsAgendaPec();
    iniciarObservadorAgendaPec();
  }

  if (!window.__pecWaDiagListenerAtivo && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    window.__pecWaDiagListenerAtivo = true;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === 'PEC_WA_PING_DIAGNOSTICO') {
        sendResponse(coletarDiagnosticoPecSomenteLeitura());
      }
      return false;
    });
  }
})();
