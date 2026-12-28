// Interface Administrativa Restrita do Mano (SISREG III Assistido)
// Consome os encaminhamentos de receitas_previas, sincroniza campos da Prévia Regulação
// e aciona leitura por IA Gemini (API paga) exclusivamente sob clique do administrador.
(function () {
  let _atendimentos = [];
  let _selecionado = null;
  let _zoom = 1;
  let _rot = 0;
  let _tipoDocumentoAtual = null;
  let _pdfDocAtual = null;
  let _pdfBlobUrl = null;
  let _pdfRenderSeq = 0;
  let _extensaoConectada = false;
  let _extVersao = null;
  let _extReqSeq = 0;
  let _lendoIa = false;
  let _filtroTexto = '';
  let _filtroStatus = 'pendente';
  let _ordenacao = 'recentes';
  let _anexoIndiceAtual = null;
  let _anexoQtdAtual = 0;
  let _modoAtual = 'solicitar';
  let _ambFiltroTexto = '';
  let _roleAtual = 'admin';
  let _autoSelecaoPendente = (() => {
    try {
      const p = new URLSearchParams(window.location.search).get('patient_id');
      const n = Number(p);
      return Number.isInteger(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  })();
  const _extPending = new Map();
  const _autoOcrTentado = new Set();
  let _contextoPreviaAtual = { telefone: '', bairro: '', endereco: '', hipotese_diagnostica: '' };

  function atualizarSeloExtensao(conectada, versao, temDados, extraAviso = '') {
    _extensaoConectada = Boolean(conectada);
    if (versao) _extVersao = versao;
    const pill = el('mano-ext-pill');
    if (pill) {
      if (_extensaoConectada) {
        pill.className = 'mano-pill mano-pill-ok';
        pill.textContent = `✅ Extensão conectada (v${_extVersao || '1.0.2'})`;
      } else {
        pill.className = 'mano-pill mano-pill-warn';
        pill.textContent = extraAviso || '⚠️ Extensão não detectada';
      }
    }
    const btnLimpar = el('btn-limpar-extensao');
    if (btnLimpar) {
      btnLimpar.hidden = !(_extensaoConectada && temDados);
    }
  }

  function enviarMensagemExtensao(type, payload = null, timeoutMs = 2000) {
    return new Promise(resolve => {
      const requestId = `mano_${Date.now()}_${++_extReqSeq}`;
      const timer = setTimeout(() => {
        _extPending.delete(requestId);
        resolve({ ok: false, timeout: true, error: 'Extensão não respondeu. Recarregue-a em chrome://extensions e atualize esta página.' });
      }, timeoutMs);

      _extPending.set(requestId, res => {
        clearTimeout(timer);
        resolve(res);
      });

      window.postMessage(
        {
          source: 'MANO_PAGE',
          type,
          requestId,
          payload
        },
        window.location.origin
      );
    });
  }

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.source !== 'MANO_EXT_BRIDGE') return;

    if (msg.type === 'MANO_EXT_READY') {
      atualizarSeloExtensao(true, msg.version || '1.0.0', Boolean(msg.temDados));
      return;
    }

    if (msg.type === 'MANO_EXT_RESULT' && msg.requestId && _extPending.has(msg.requestId)) {
      const cb = _extPending.get(msg.requestId);
      _extPending.delete(msg.requestId);
      if (msg.ok && msg.version) {
        atualizarSeloExtensao(true, msg.version, Boolean(msg.temDados));
      }
      cb(msg);
    }
  });

  function el(id) {
    return document.getElementById(id);
  }

  function definirFeedback(msg, isErro = false) {
    const f = el('mano-feedback');
    if (!f) return;
    f.className = isErro ? 'mano-feedback erro' : 'mano-feedback';
    f.textContent = msg || '';
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(opts.headers || {})
      },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function base64ParaUint8Array(dataUrl) {
    const str = String(dataUrl || '');
    const b64 = str.includes(',') ? str.split(',')[1] : str;
    const limpo = b64.replace(/\s+/g, '');
    const bin = atob(limpo);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function limparRecursosPdfViewer() {
    _pdfRenderSeq++;
    if (_pdfDocAtual) {
      try {
        if (typeof _pdfDocAtual.destroy === 'function') _pdfDocAtual.destroy();
      } catch (_) {}
      _pdfDocAtual = null;
    }
    if (_pdfBlobUrl) {
      try { URL.revokeObjectURL(_pdfBlobUrl); } catch (_) {}
      _pdfBlobUrl = null;
    }
    const pagesBox = el('viewer-pdf-pages');
    if (pagesBox) {
      pagesBox.innerHTML = '';
      pagesBox.hidden = true;
    }
    const pdf = el('viewer-pdf');
    if (pdf) {
      pdf.src = 'about:blank';
      pdf.hidden = true;
      pdf.style.transform = '';
    }
  }

  function atualizarLabelZoom() {
    const lbl = el('btn-zoom-reset-lbl');
    if (lbl) lbl.textContent = `${Math.round(_zoom * 100)}%`;
  }

  async function renderizarPaginasPdfViewer() {
    const pagesBox = el('viewer-pdf-pages');
    const stage = el('viewer-stage');
    if (!pagesBox || !_pdfDocAtual) return;
    const seq = ++_pdfRenderSeq;
    const doc = _pdfDocAtual;
    const numPages = Number(doc.numPages || 0);
    if (numPages <= 0) return;

    const stageWidth = Math.max(300, Number(stage?.clientWidth || 560) - 36);
    const dpr = Math.min(Number(window.devicePixelRatio || 1) || 1, 2);
    const frag = document.createDocumentFragment();

    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      if (seq !== _pdfRenderSeq) return;
      const page = await doc.getPage(pageNum);
      if (seq !== _pdfRenderSeq) return;

      const rotation = (((Number(page.rotate || 0) + _rot) % 360) + 360) % 360;
      const baseVp = page.getViewport({ scale: 1, rotation });
      const fitScale = Math.max(0.6, Math.min(1.6, stageWidth / Math.max(1, baseVp.width)));
      const scale = fitScale * _zoom;
      const viewport = page.getViewport({ scale, rotation });

      const wrap = document.createElement('div');
      wrap.className = 'viewer-pdf-page-wrap';
      if (numPages > 1) {
        const lbl = document.createElement('span');
        lbl.className = 'viewer-pdf-page-label';
        lbl.textContent = `Página ${pageNum} de ${numPages}`;
        wrap.appendChild(lbl);
      }

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.scale(dpr, dpr);
        await page.render({ canvasContext: ctx, viewport }).promise;
      }
      if (seq !== _pdfRenderSeq) return;

      wrap.appendChild(canvas);
      frag.appendChild(wrap);
    }

    if (seq !== _pdfRenderSeq) return;
    pagesBox.innerHTML = '';
    pagesBox.appendChild(frag);
    pagesBox.hidden = false;
  }

  async function carregarPdfNoViewer(dataUrl) {
    limparRecursosPdfViewer();
    const pdf = el('viewer-pdf');
    const pagesBox = el('viewer-pdf-pages');
    const bytes = base64ParaUint8Array(dataUrl);

    if (typeof window !== 'undefined' && window.pdfjsLib && typeof window.pdfjsLib.getDocument === 'function') {
      try {
        if (window.pdfjsLib.GlobalWorkerOptions) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.js';
        }
        let doc = null;
        try {
          doc = await window.pdfjsLib.getDocument({ data: bytes.slice() }).promise;
        } catch (_) {
          doc = await window.pdfjsLib.getDocument({ data: bytes.slice(), disableWorker: true }).promise;
        }
        _pdfDocAtual = doc;
        if (pdf) pdf.hidden = true;
        if (pagesBox) pagesBox.hidden = false;
        await renderizarPaginasPdfViewer();
        return;
      } catch (_) {
        limparRecursosPdfViewer();
      }
    }

    // Fallback automático via iframe Blob URL com transform CSS
    try {
      const blob = new Blob([bytes], { type: 'application/pdf' });
      _pdfBlobUrl = URL.createObjectURL(blob);
    } catch (_) {
      _pdfBlobUrl = null;
    }
    if (pdf) {
      pdf.src = _pdfBlobUrl || dataUrl;
      pdf.hidden = false;
      aplicarTransformViewer();
    }
  }

  function aplicarTransformViewer() {
    atualizarLabelZoom();
    if (_tipoDocumentoAtual === 'pdf') {
      if (_pdfDocAtual) {
        void renderizarPaginasPdfViewer();
        return;
      }
      const pdf = el('viewer-pdf');
      if (pdf && !pdf.hidden) {
        pdf.style.transform = `scale(${_zoom}) rotate(${_rot}deg)`;
      }
      return;
    }
    const img = el('viewer-img');
    if (!img) return;
    img.style.transform = `scale(${_zoom}) rotate(${_rot}deg)`;
  }

  function calcularBadgePrazo(item) {
    const expRaw = item?.expira_em;
    if (!expRaw) return null;
    const expMs = new Date(expRaw).getTime();
    if (!Number.isFinite(expMs)) return null;
    const diffMs = expMs - Date.now();
    const diffDias = Math.ceil(diffMs / (24 * 60 * 60 * 1000));
    if (diffDias <= 0) return { label: 'Expira hoje', cls: 'mano-age-badge mano-age-urgent' };
    if (diffDias === 1) return { label: 'Expira amanhã', cls: 'mano-age-badge mano-age-warn' };
    if (diffDias <= 2) return { label: `${diffDias}d`, cls: 'mano-age-badge mano-age-warn' };
    return { label: `${diffDias}d`, cls: 'mano-age-badge' };
  }

  function atualizarContadoresFiltros() {
    let qtdPendentes = 0;
    let qtdConcluidos = 0;
    for (const item of _atendimentos) {
      const st = String(item.mano_status || 'pendente').toLowerCase();
      if (st === 'concluido') qtdConcluidos++;
      else qtdPendentes++;
    }
    const qtdTodos = _atendimentos.length;
    const rotulos = {
      pendente: `Pendentes (${qtdPendentes})`,
      concluido: `Concluídos (${qtdConcluidos})`,
      todos: `Todos (${qtdTodos})`
    };
    document.querySelectorAll('#mano-filtros-status .mano-filter-chip').forEach(btn => {
      const key = btn.getAttribute('data-filtro');
      if (key && rotulos[key]) btn.textContent = rotulos[key];
    });
    const btnLimparConc = el('btn-limpar-concluidos');
    const lblLimparConc = el('btn-limpar-concluidos-lbl');
    if (btnLimparConc) {
      btnLimparConc.hidden = qtdConcluidos === 0;
      if (lblLimparConc) {
        lblLimparConc.textContent = `Limpar concluídos (${qtdConcluidos})`;
      }
    }
  }

  function fecharEditorLocal() {
    _selecionado = null;
    _tipoDocumentoAtual = null;
    limparRecursosPdfViewer();
    const ed = el('mano-editor');
    const emp = el('mano-empty');
    if (ed) ed.hidden = true;
    if (emp) emp.hidden = false;
  }

  async function excluirAtendimentoMano(item) {
    if (!item || !item.patient_id) return;
    const nome = item.fila_nome || item.paciente_nome_ocr || `Atendimento #${item.patient_id}`;
    const ativoFila = ['aguardando', 'chamado'].includes(String(item.fila_status || '').toLowerCase());
    const avisoFila = ativoFila
      ? '\n\nATENÇÃO: este paciente ainda está ativo na fila. O paciente NÃO será removido da fila, mas o anexo/encaminhamento sairá do RegulaAí.'
      : '\n\nO paciente permanecerá no histórico da fila; apenas o encaminhamento e anexo do RegulaAí serão excluídos.';
    const confirmou = window.confirm(`Excluir encaminhamento de "${nome}" do RegulaAí agora (sem esperar 7 dias)?${avisoFila}`);
    if (!confirmou) return;
    try {
      await apiJson(`/api/admin/mano/atendimentos/${item.patient_id}`, { method: 'DELETE' });
      if (_selecionado && Number(_selecionado.patient_id) === Number(item.patient_id)) {
        fecharEditorLocal();
        if (_extensaoConectada) {
          await enviarMensagemExtensao('MANO_EXT_LIMPAR_PAYLOAD', null, 900);
          atualizarSeloExtensao(true, _extVersao || '1.4.0', false);
        }
      }
      await carregarTudo();
      definirFeedback(`Encaminhamento de "${nome}" excluído do RegulaAí.`);
    } catch (err) {
      definirFeedback(err.message || 'Falha ao excluir encaminhamento.', true);
    }
  }

  function renderLista() {
    const box = el('mano-lista');
    const badge = el('mano-total-badge');
    if (!box) return;
    atualizarContadoresFiltros();
    const termo = String(_filtroTexto || '').trim().toLowerCase();
    const filtrados = _atendimentos.filter(item => {
      const st = String(item.mano_status || 'pendente').toLowerCase();
      if (_filtroStatus === 'pendente' && st === 'concluido') return false;
      if (_filtroStatus === 'concluido' && st !== 'concluido') return false;
      if (!termo) return true;
      const nome = String(item.fila_nome || item.paciente_nome_ocr || '').toLowerCase();
      const docs = extrairDocumentosItemMano(item);
      const docTexto = [
        item.paciente_cns,
        item.campos_json?.nu_cns,
        item.fila_cartao_sus,
        item.campos_json?.cpf,
        item.dados_extras?.paciente_cpf,
        item.fila_cpf,
        item.codigo_solicitacao,
        docs.nu_cns,
        docs.cpf
      ].filter(Boolean).join(' ').toLowerCase();
      const termoDigitos = termo.replace(/\D/g, '');
      const docDigitos = docTexto.replace(/\D/g, '');
      const bateDoc = docTexto.includes(termo) || (termoDigitos.length >= 3 && docDigitos.includes(termoDigitos));
      return nome.includes(termo) || bateDoc || String(item.patient_id).includes(termo);
    });
    if (_ordenacao === 'vencimento') {
      filtrados.sort((a, b) => {
        const ea = new Date(a.expira_em || 0).getTime() || Number.MAX_SAFE_INTEGER;
        const eb = new Date(b.expira_em || 0).getTime() || Number.MAX_SAFE_INTEGER;
        return ea - eb;
      });
    }
    if (badge) badge.textContent = filtrados.length === _atendimentos.length ? String(_atendimentos.length) : `${filtrados.length}/${_atendimentos.length}`;
    box.innerHTML = '';

    if (filtrados.length === 0) {
      const p = document.createElement('p');
      p.className = 'muted';
      if (_atendimentos.length === 0) {
        p.textContent = 'Nenhum encaminhamento recente encontrado nos últimos 7 dias.';
      } else if (_filtroStatus === 'pendente') {
        p.textContent = 'Nenhum encaminhamento pendente no momento. Veja "Concluídos" ou "Todos".';
      } else {
        p.textContent = 'Nenhum atendimento corresponde ao filtro atual.';
      }
      box.appendChild(p);
      return;
    }

    for (const item of filtrados) {
      const row = document.createElement('div');
      row.className = 'mano-item-row';

      const btn = document.createElement('button');
      btn.type = 'button';
      const statusCls = item.mano_status === 'concluido'
        ? 'status-concluido'
        : (item.mano_status === 'em_revisao' ? 'status-revisao' : 'status-pendente');
      btn.className = `mano-item ${statusCls}${_selecionado && Number(_selecionado.patient_id) === Number(item.patient_id) ? ' active' : ''}`;

      const topRow = document.createElement('div');
      topRow.className = 'mano-item-top';

      const titulo = document.createElement('div');
      titulo.className = 'mano-item-title';
      titulo.textContent = item.fila_nome || item.paciente_nome_ocr || `Atendimento #${item.patient_id}`;
      topRow.appendChild(titulo);

      const prazo = calcularBadgePrazo(item);
      if (prazo) {
        const ageSpan = document.createElement('span');
        ageSpan.className = prazo.cls;
        ageSpan.textContent = prazo.label;
        ageSpan.title = 'Tempo restante até expirar automaticamente (7 dias)';
        topRow.appendChild(ageSpan);
      }

      const sub = document.createElement('div');
      sub.className = 'mano-item-sub';
      const statusTxt = item.mano_status === 'concluido'
        ? `Concluído (${item.codigo_solicitacao || ''})`
        : (item.mano_status === 'em_revisao' ? 'Em revisão' : 'Pendente');
      const anexTxt = item.anexo_apagado ? 'Anexo apagado' : (item.tem_imagem ? 'Anexo pronto' : 'Sem binário');
      sub.textContent = `${statusTxt} · ${anexTxt}`;

      btn.appendChild(topRow);
      btn.appendChild(sub);
      btn.addEventListener('click', () => selecionarAtendimento(item));

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'mano-item-del';
      btnDel.title = 'Excluir encaminhamento do RegulaAí agora';
      btnDel.setAttribute('aria-label', `Excluir encaminhamento de ${titulo.textContent}`);
      btnDel.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
      btnDel.addEventListener('click', ev => {
        ev.stopPropagation();
        void excluirAtendimentoMano(item);
      });

      row.appendChild(btn);
      row.appendChild(btnDel);
      box.appendChild(row);
    }
  }

  function separarMedicoEConselho(medicoEmitenteRaw) {
    const raw = String(medicoEmitenteRaw || '').trim();
    if (!raw) return { nome: '', crm: '' };
    const partes = raw.split(/\s*[·|]\s*/).map(p => p.trim()).filter(Boolean);
    if (partes.length >= 2) {
      return {
        nome: partes[0],
        crm: partes.slice(1).join(' ')
      };
    }
    const mCrm = raw.match(/^(.*?)\s*[-–]\s*((?:crm|coren|cro|crefito)\b.*)$/i);
    if (mCrm) {
      return {
        nome: mCrm[1].trim(),
        crm: mCrm[2].trim()
      };
    }
    return { nome: raw, crm: '' };
  }

  function mapearRiscoParaCarater(riscoRaw) {
    const r = String(riscoRaw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    if (r === 'azul' || r === 'eletivo' || r === 'rotina') return 'Eletivo';
    if (r === 'verde' || r === 'prioritario' || r === 'prioridade') return 'Prioritário';
    if (r === 'amarelo' || r === 'urgencia') return 'Urgência';
    if (r === 'vermelho' || r === 'emergencia') return 'Emergência';
    return '';
  }

  function montarObservacaoMano(campos, ext, obsSimples) {
    if (campos.observacao) return campos.observacao;
    const base = ext.observacoes_revisada || ext.justificativa || obsSimples || '';
    const hip = String(ext.hipotese_diagnostica || '').trim();
    if (hip && base && !base.toLowerCase().includes(hip.toLowerCase())) {
      return `Hipótese diagnóstica: ${hip}\n${base}`;
    }
    return base || (hip ? `Hipótese diagnóstica: ${hip}` : '');
  }

  function extrairProcedimentosPrevia(campos, ext, item) {
    if (campos.procedimento_nome) return campos.procedimento_nome;
    if (Array.isArray(ext.procedimentos_sisreg) && ext.procedimentos_sisreg.length > 0) {
      return ext.procedimentos_sisreg.map(p => String(p || '').trim()).filter(Boolean).join('\n');
    }
    if (item && item.catalogo_sugerido && item.catalogo_sugerido.procedimento_nome) {
      return item.catalogo_sugerido.procedimento_nome;
    }
    if (Array.isArray(ext.procedimentos_pedidos) && ext.procedimentos_pedidos.length > 0) {
      return ext.procedimentos_pedidos.map(p => String(p || '').trim()).filter(Boolean).join('\n');
    }
    if (ext.especialidade) return String(ext.especialidade).trim();
    return '';
  }

  function atualizarChipsExames() {
    const box = el('regulaai-exames-chips');
    const tx = el('f-procedimento_nome');
    if (!box || !tx) return;
    const linhas = String(tx.value || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    box.innerHTML = '';
    if (linhas.length === 0) {
      box.hidden = true;
      return;
    }
    for (const linha of linhas.slice(0, 24)) {
      const mCod = linha.match(/\b(0\d{9})\b/);
      const chip = document.createElement('span');
      chip.className = `regulaai-exame-chip ${mCod ? 'ok' : 'warn'}`;
      chip.textContent = mCod ? `✔ ${linha}` : `⚠ ${linha} (sem cód.)`;
      box.appendChild(chip);
    }
    box.hidden = false;
  }

  function atualizarSemaforoProntidao() {
    const container = el('regulaai-readiness');
    if (!container) return;
    const pills = container.querySelectorAll('.readiness-pill');
    const cnsDig = String(el('f-nu_cns')?.value || '').replace(/\D/g, '');
    const cpfDig = String(el('f-cpf')?.value || '').replace(/\D/g, '');
    const pa = String(el('f-pa')?.value || '').trim();
    const procs = String(el('f-procedimento_nome')?.value || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const comCod = procs.filter(l => /\b0\d{9}\b/.test(l)).length;
    const sol = String(el('f-nomeprofsol')?.value || '').trim();
    const bairro = String(_contextoPreviaAtual?.bairro || '').trim();
    const bairroCls = classificarBairroAreaUsf(bairro);

    const setPill = (idx, cls, text) => {
      const p = pills[idx];
      if (!p) return;
      p.className = `readiness-pill ${cls}`;
      p.textContent = text;
    };

    if (cnsDig.length === 15) setPill(0, 'ok', '✔ CNS (15)');
    else if (cpfDig.length === 11) setPill(0, 'ok', '✔ CPF (11)');
    else setPill(0, 'pending', '⚠ Sem CNS/CPF');

    if (bairroCls === 'ok') setPill(1, 'ok', `✔ Área USF (${bairro})`);
    else if (bairroCls === 'alerta') setPill(1, 'danger', `⛔ Fora da área (${bairro})`);
    else setPill(1, 'neutral', '• Bairro não lido');

    if (pa && procs.length > 0 && comCod === procs.length) setPill(2, 'ok', `✔ PA + ${procs.length} cód.`);
    else if (pa && procs.length > 0) setPill(2, 'pending', `⚠ ${comCod}/${procs.length} c/ cód.`);
    else if (pa) setPill(2, 'pending', '⚠ Falta exame');
    else setPill(2, 'pending', '⚠ Falta PA/exames');

    if (sol) setPill(3, 'ok', '✔ Solicitante');
    else setPill(3, 'neutral', '• Sem solicitante');

    const alertaBairro = el('regulaai-bairro-alerta');
    if (alertaBairro) {
      if (bairroCls === 'alerta') {
        alertaBairro.textContent = `⛔ ATENÇÃO: bairro "${bairro}" fora da área de abrangência da USF Chico Mendes (Areias, Estância, Caçote). Confirme antes de enviar ao SISREG para evitar devolução.`;
        alertaBairro.hidden = false;
      } else {
        alertaBairro.hidden = true;
        alertaBairro.textContent = '';
      }
    }
  }

  function atualizarContadorExames() {
    const badge = el('mano-exames-count');
    const txt = el('f-procedimento_nome');
    if (badge && txt) {
      const qtd = String(txt.value || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).length;
      if (qtd > 0) {
        badge.textContent = `${qtd} exame(s)`;
        badge.hidden = false;
      } else {
        badge.textContent = '';
        badge.hidden = true;
      }
    }
    atualizarChipsExames();
    atualizarSemaforoProntidao();
  }

  function classificarBairroAreaUsf(bairroRaw) {
    const norm = String(bairroRaw || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
    if (!norm) return 'vazio';
    if (/\b(areias|estancia|cacote)\b/.test(norm)) return 'ok';
    return 'alerta';
  }

  function renderResumoPreviaMano(ctx) {
    const box = el('mano-previa-resumo');
    if (!box) return;
    const c = ctx || {};
    const tel = String(c.telefone || '').trim();
    const bairro = String(c.bairro || '').trim();
    const endereco = String(c.endereco || '').trim();
    const hip = String(c.hipotese_diagnostica || '').trim();
    box.innerHTML = '';

    if (!tel && !bairro && !endereco && !hip) {
      box.hidden = true;
      return;
    }

    const linha1 = document.createElement('div');
    linha1.className = 'mano-resumo-linha';
    if (tel) {
      const chipTel = document.createElement('span');
      chipTel.className = 'mano-resumo-chip';
      const txtTel = document.createElement('span');
      txtTel.textContent = `Tel: ${tel}`;
      const btnCopy = document.createElement('button');
      btnCopy.type = 'button';
      btnCopy.className = 'mano-resumo-copy';
      btnCopy.textContent = 'Copiar';
      btnCopy.addEventListener('click', () => {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(tel).then(() => {
            definirFeedback(`Telefone copiado: ${tel}`);
          }).catch(() => {});
        }
      });
      chipTel.appendChild(txtTel);
      chipTel.appendChild(btnCopy);
      linha1.appendChild(chipTel);
    }
    if (bairro) {
      const clsB = classificarBairroAreaUsf(bairro);
      const chipBairro = document.createElement('span');
      chipBairro.className = `mano-resumo-chip ${clsB === 'ok' ? 'bairro-ok' : (clsB === 'alerta' ? 'bairro-alerta' : '')}`;
      chipBairro.textContent = clsB === 'ok'
        ? `Bairro: ${bairro} (Área da USF)`
        : `Bairro: ${bairro} (FORA DA ÁREA!)`;
      linha1.appendChild(chipBairro);
    }
    if (linha1.childNodes.length > 0) box.appendChild(linha1);

    if (endereco) {
      const divEnd = document.createElement('div');
      divEnd.className = 'mano-resumo-chip';
      divEnd.textContent = `End.: ${endereco}`;
      box.appendChild(divEnd);
    }
    if (hip) {
      const divHip = document.createElement('div');
      divHip.className = 'mano-resumo-chip';
      divHip.textContent = `Hipótese: ${hip}`;
      box.appendChild(divHip);
    }
    box.hidden = false;
    atualizarSemaforoProntidao();
  }

  function extrairDocumentosItemMano(item) {
    const campos = (item && item.campos_json) || {};
    const ext = (item && item.dados_extras) || {};
    const metaList = Array.isArray(item && item.anexos_meta) ? item.anexos_meta : [];
    const ocrMetaList = metaList.map(m => (m && m.ocr) || null).filter(Boolean);
    let nu_cns = '';
    let cpf = '';

    const candidatosCns = [campos.nu_cns, item?.paciente_cns, item?.fila_cartao_sus, ...ocrMetaList.map(o => o.paciente_cns)];
    const candidatosCpf = [campos.cpf, ext.paciente_cpf, item?.fila_cpf, ...ocrMetaList.map(o => o.paciente_cpf)];

    for (const raw of candidatosCns) {
      const s = String(raw || '').trim();
      if (!s) continue;
      const dig = s.replace(/\D/g, '');
      if (dig.length === 15 && !nu_cns) nu_cns = dig;
      else if (dig.length === 11 && !cpf) cpf = dig;
    }

    for (const raw of candidatosCpf) {
      const s = String(raw || '').trim();
      if (!s) continue;
      const dig = s.replace(/\D/g, '');
      if (dig.length === 11 && !cpf) cpf = dig;
      else if (dig.length === 15 && !nu_cns) nu_cns = dig;
    }

    if (!nu_cns) {
      const manualCns = String(campos.nu_cns || '').trim();
      const digManualCns = manualCns.replace(/\D/g, '');
      if (manualCns && digManualCns.length !== 11) nu_cns = manualCns;
    }
    if (!cpf) {
      const manualCpf = String(campos.cpf || '').trim();
      const digManualCpf = manualCpf.replace(/\D/g, '');
      if (manualCpf && digManualCpf.length !== 15) cpf = manualCpf;
    }

    return { nu_cns, cpf };
  }

  function preencherFormulario(item) {
    const campos = item.campos_json || {};
    const ext = item.dados_extras || {};
    const medSep = separarMedicoEConselho(item.medico_emitente);
    const docs = extrairDocumentosItemMano(item);
    const map = {
      nu_cns: docs.nu_cns,
      cpf: docs.cpf,
      nome_paciente: campos.nome_paciente || item.fila_nome || item.paciente_nome_ocr || '',
      nome_mae: campos.nome_mae || ext.paciente_mae || '',
      dt_nascimento: campos.dt_nascimento || ext.paciente_data_nascimento || '',
      pa: campos.pa || ext.pa_sisreg || item.catalogo_sugerido?.pa || ext.especialidade || '',
      procedimento_nome: extrairProcedimentosPrevia(campos, ext, item),
      cid10: campos.cid10 || ext.cid10 || '',
      nomeprofsol: campos.nomeprofsol || medSep.nome || '',
      crm: campos.crm || medSep.crm || '',
      dt_desejada: campos.dt_desejada || '',
      carater: campos.carater || mapearRiscoParaCarater(ext.risco) || '',
      observacao: montarObservacaoMano(campos, ext, item.observacoes)
    };
    for (const [k, v] of Object.entries(map)) {
      const input = el(`f-${k}`);
      if (input) input.value = v || '';
    }
    _contextoPreviaAtual = {
      telefone: campos.telefone || ext.paciente_telefone || '',
      bairro: campos.bairro || ext.paciente_bairro || '',
      endereco: campos.endereco || [ext.paciente_endereco, ext.paciente_cep].filter(Boolean).join(' · '),
      hipotese_diagnostica: campos.hipotese_diagnostica || ext.hipotese_diagnostica || ''
    };
    renderResumoPreviaMano(_contextoPreviaAtual);
    atualizarContadorExames();
    const cod = el('f-codigo_solicitacao');
    if (cod) cod.value = item.codigo_solicitacao || ext.codigo_solicitacao || '';
    const checkRet = el('f-ret');
    if (checkRet) {
      checkRet.checked = campos.ret !== undefined
        ? Boolean(campos.ret)
        : String(ext.tipo_vaga || '').trim().toLowerCase() === 'retorno';
    }
    const pill = el('form-status-pill');
    if (pill) {
      const st = String(item.mano_status || 'pendente').toLowerCase();
      pill.textContent = st === 'concluido' ? 'Concluído' : (st === 'em_revisao' ? 'Em revisão' : 'Pendente');
      pill.className = `mano-pill ${st === 'concluido' ? 'pill-concluido' : (st === 'em_revisao' ? 'pill-revisao' : 'pill-pendente')}`;
    }
  }

  function coletarCamposFormulario() {
    const ids = ['nu_cns', 'cpf', 'nome_paciente', 'nome_mae', 'dt_nascimento', 'pa', 'procedimento_nome', 'cid10', 'nomeprofsol', 'crm', 'dt_desejada', 'carater', 'observacao'];
    const campos = {};
    for (const k of ids) {
      const input = el(`f-${k}`);
      if (input) campos[k] = input.value;
    }
    if (_contextoPreviaAtual.telefone) campos.telefone = _contextoPreviaAtual.telefone;
    if (_contextoPreviaAtual.bairro) campos.bairro = _contextoPreviaAtual.bairro;
    if (_contextoPreviaAtual.endereco) campos.endereco = _contextoPreviaAtual.endereco;
    if (_contextoPreviaAtual.hipotese_diagnostica) campos.hipotese_diagnostica = _contextoPreviaAtual.hipotese_diagnostica;
    const checkRet = el('f-ret');
    campos.ret = Boolean(checkRet && checkRet.checked);
    return campos;
  }

  function atualizarNavegacaoAnexos(indice, qtd) {
    _anexoIndiceAtual = Number.isInteger(indice) ? indice : null;
    _anexoQtdAtual = Number(qtd) || 0;
    const nav = el('viewer-anexo-nav');
    const lbl = el('viewer-anexo-lbl');
    const prev = el('btn-anexo-prev');
    const next = el('btn-anexo-next');
    if (!nav) return;
    if (_anexoQtdAtual > 1 && _anexoIndiceAtual !== null) {
      nav.hidden = false;
      if (lbl) lbl.textContent = `${_anexoIndiceAtual + 1}/${_anexoQtdAtual}`;
      if (prev) prev.disabled = _anexoIndiceAtual <= 0;
      if (next) next.disabled = _anexoIndiceAtual >= _anexoQtdAtual - 1;
    } else {
      nav.hidden = true;
    }
  }

  async function carregarAnexoNoViewer(patientId, indice = null) {
    const img = el('viewer-img');
    const miss = el('viewer-missing');
    const meta = el('viewer-meta');
    limparRecursosPdfViewer();
    if (img) {
      img.hidden = true;
      img.src = '';
      img.style.transform = '';
    }
    if (miss) {
      miss.hidden = false;
      miss.textContent = 'Carregando anexo de receitas_previas...';
    }
    try {
      const qs = Number.isInteger(indice) ? `?indice=${indice}` : '';
      const data = await apiJson(`/api/admin/mano/atendimentos/${patientId}/anexo${qs}`);
      const a = data.anexo;
      atualizarNavegacaoAnexos(a.indice, a.qtd_anexos);
      if (meta) {
        meta.textContent = `Origem: receitas_previas · Anexo ${a.indice + 1} de ${a.qtd_anexos} · Uso atual: ${(data.quem_usa || []).join(' | ')}`;
      }
      if (miss) miss.hidden = true;
      if (a.tipo === 'pdf') {
        _tipoDocumentoAtual = 'pdf';
        await carregarPdfNoViewer(a.imagem_base64);
      } else {
        _tipoDocumentoAtual = 'image';
        if (img) {
          img.src = a.imagem_base64;
          img.hidden = false;
        }
        aplicarTransformViewer();
      }
    } catch (err) {
      atualizarNavegacaoAnexos(null, 0);
      if (meta) meta.textContent = '';
      if (miss) {
        miss.hidden = false;
        miss.textContent = err.message || 'Anexo indisponível.';
      }
    }
  }

  async function selecionarAtendimento(item) {
    _selecionado = item;
    _zoom = 1;
    _rot = 0;
    _tipoDocumentoAtual = null;
    atualizarLabelZoom();
    atualizarNavegacaoAnexos(null, 0);
    definirFeedback('');
    const aviso = el('mano-aviso-ativo');
    if (aviso) {
      aviso.hidden = true;
      aviso.innerHTML = '';
    }

    renderLista();
    el('mano-empty').hidden = true;
    el('mano-editor').hidden = false;
    preencherFormulario(item);
    atualizarSemaforoProntidao();
    await carregarAnexoNoViewer(item.patient_id, null);
  }

  function mostrarAvisoOpcao1(patientId, textoAviso, quemUsa) {
    const aviso = el('mano-aviso-ativo');
    if (!aviso) return;
    aviso.hidden = false;
    aviso.innerHTML = '';

    const msg = document.createElement('div');
    msg.textContent = `${textoAviso} Em uso por: ${(quemUsa || []).join(', ')}.`;
    const btnApagar = document.createElement('button');
    btnApagar.type = 'button';
    btnApagar.className = 'btn btn-danger btn-sm';
    btnApagar.textContent = '🗑️ Confirmar e apagar anexo agora (mantém textos para PEC)';
    btnApagar.addEventListener('click', async () => {
      try {
        await apiJson(`/api/admin/mano/atendimentos/${patientId}/apagar-anexo`, { method: 'POST', body: '{}' });
        aviso.hidden = true;
        definirFeedback('✅ Anexo apagado com confirmação do administrador.');
        await carregarTudo();
      } catch (e) {
        definirFeedback(e.message, true);
      }
    });

    aviso.appendChild(msg);
    aviso.appendChild(btnApagar);
  }

  let _paOpcoesCarregadas = false;

  async function carregarOpcoesPaDatalist() {
    if (_paOpcoesCarregadas) return;
    const dl = el('mano-pa-sugestoes');
    if (!dl) return;
    try {
      const data = await apiJson('/api/admin/mano/pa-opcoes');
      const opcoes = Array.isArray(data?.opcoes) ? data.opcoes : [];
      if (opcoes.length === 0) return;
      dl.innerHTML = '';
      for (const op of opcoes) {
        const opt = document.createElement('option');
        opt.value = op;
        dl.appendChild(opt);
      }
      _paOpcoesCarregadas = true;
    } catch (_) {}
  }

  async function carregarTudo() {
    definirFeedback('');
    void carregarOpcoesPaDatalist();
    try {
      const [st, lista] = await Promise.all([
        apiJson('/api/admin/mano/status'),
        apiJson('/api/admin/mano/atendimentos')
      ]);
      const dbPill = el('mano-db-pill');
      if (dbPill) {
        dbPill.textContent = st.db_endpoint_host ? `Banco: ${st.db_endpoint_host}` : 'Banco conectado';
      }
      _roleAtual = st.role === 'regulador' ? 'regulador' : 'admin';
      const roleLbl = el('mano-role-label');
      if (roleLbl) {
        roleLbl.textContent = _roleAtual === 'regulador' ? 'REGULADOR' : 'ADMIN';
      }
      _atendimentos = lista.atendimentos || [];
      if (_selecionado) {
        const atualizado = _atendimentos.find(a => Number(a.patient_id) === Number(_selecionado.patient_id));
        if (atualizado) _selecionado = atualizado;
        else fecharEditorLocal();
      }
      renderLista();
      renderListaAmbCns();
      if (_autoSelecaoPendente) {
        const alvoId = _autoSelecaoPendente;
        _autoSelecaoPendente = null;
        const alvo = _atendimentos.find(a => Number(a.patient_id) === alvoId);
        if (alvo) {
          void selecionarAtendimento(alvo);
        }
      }
    } catch (err) {
      definirFeedback(`Erro ao carregar: ${err.message}`, true);
    }
  }

  async function verificarConexaoExtensao() {
    const attrVer = document.documentElement?.getAttribute('data-mano-ext-version');
    const ping = await enviarMensagemExtensao('MANO_EXT_PING', null, 1800);
    if (ping && ping.ok) {
      atualizarSeloExtensao(true, ping.version || attrVer || '1.0.2', Boolean(ping.temDados));
      return { ok: true };
    }
    if (ping && ping.serviceWorkerOff) {
      atualizarSeloExtensao(false, null, false, '⚠️ Reinstale a extensão (Remover → Carregar)');
      definirFeedback(ping.error, true);
      return { ok: false, serviceWorkerOff: true, error: ping.error };
    }
    atualizarSeloExtensao(false, null, false);
    return {
      ok: false,
      error: ping?.error || '⚠️ Extensão ainda não detectada. Recarregue em chrome://extensions e clique no ícone do Mano nesta aba.'
    };
  }

  function definirAmbFeedback(msg, isErro = false) {
    const f = el('amb-feedback');
    if (!f) return;
    f.className = isErro ? 'mano-feedback erro' : 'mano-feedback';
    f.textContent = msg || '';
  }

  function atualizarValidacaoAmbCns() {
    const inp = el('amb-cns-input');
    const st = el('amb-cns-status');
    const btnSend = el('btn-amb-enviar-ext');
    const btnOpen = el('btn-amb-abrir-sisreg');
    const dig = String(inp?.value || '').replace(/\D/g, '');
    const valido = /^\d{15}$/.test(dig);
    if (st) {
      if (valido) {
        st.className = 'regulaai-amb-status ok';
        st.textContent = `✔ CNS válido (${dig}) — pronto para copiar ou pesquisar no SISREG.`;
      } else if (dig.length === 11) {
        st.className = 'regulaai-amb-status pending';
        st.textContent = '⚠ 11 dígitos detectados (parece CPF). A pesquisa AMB do SISREG exige CNS de 15 dígitos.';
      } else {
        st.className = 'regulaai-amb-status pending';
        st.textContent = `Informe exatamente 15 dígitos do CNS (${dig.length}/15).`;
      }
    }
    if (btnSend) btnSend.disabled = !valido;
    if (btnOpen) btnOpen.disabled = !valido;
    return { dig, valido };
  }

  function alternarModoRegulaAi(modo) {
    _modoAtual = modo === 'amb' ? 'amb' : 'solicitar';
    const isAmb = _modoAtual === 'amb';
    const tabSol = el('tab-modo-solicitar');
    const tabAmb = el('tab-modo-amb');
    const viewSol = el('regulaai-solicitar-view');
    const panelAmb = el('regulaai-amb-panel');
    if (tabSol) {
      tabSol.classList.toggle('active', !isAmb);
      tabSol.setAttribute('aria-selected', String(!isAmb));
    }
    if (tabAmb) {
      tabAmb.classList.toggle('active', isAmb);
      tabAmb.setAttribute('aria-selected', String(isAmb));
    }
    if (viewSol) viewSol.hidden = isAmb;
    if (panelAmb) panelAmb.hidden = !isAmb;
    if (isAmb) {
      atualizarValidacaoAmbCns();
      renderListaAmbCns();
    }
  }

  function renderListaAmbCns() {
    const box = el('amb-lista-cns');
    if (!box) return;
    const termo = String(_ambFiltroTexto || '').trim().toLowerCase();
    const termoDig = termo.replace(/\D/g, '');
    const vistos = new Set();
    const comCns = [];
    for (const item of _atendimentos) {
      const docs = extrairDocumentosItemMano(item);
      const cns = String(docs.nu_cns || '').replace(/\D/g, '');
      if (!/^\d{15}$/.test(cns) || vistos.has(cns)) continue;
      const nome = String(item.fila_nome || item.paciente_nome_ocr || `Atendimento #${item.patient_id}`).trim();
      if (termo && !nome.toLowerCase().includes(termo) && !(termoDig.length >= 3 && cns.includes(termoDig))) {
        continue;
      }
      vistos.add(cns);
      comCns.push({ patient_id: item.patient_id, nome, cns });
    }
    box.innerHTML = '';
    if (comCns.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'Nenhum atendimento recente com CNS de 15 dígitos encontrado.';
      box.appendChild(empty);
      return;
    }
    for (const it of comCns.slice(0, 30)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'regulaai-amb-item';
      const spNome = document.createElement('span');
      spNome.className = 'regulaai-amb-item-nome';
      spNome.textContent = it.nome;
      const spCns = document.createElement('span');
      spCns.className = 'regulaai-amb-item-cns';
      spCns.textContent = `CNS: ${it.cns}`;
      b.appendChild(spNome);
      b.appendChild(spCns);
      b.addEventListener('click', () => {
        const inp = el('amb-cns-input');
        if (inp) inp.value = it.cns;
        atualizarValidacaoAmbCns();
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(it.cns).catch(() => {});
        }
        definirAmbFeedback(`CNS de ${it.nome} selecionado e copiado: ${it.cns}`);
      });
      box.appendChild(b);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    el('tab-modo-solicitar')?.addEventListener('click', () => alternarModoRegulaAi('solicitar'));
    el('tab-modo-amb')?.addEventListener('click', () => alternarModoRegulaAi('amb'));
    el('amb-cns-input')?.addEventListener('input', () => {
      atualizarValidacaoAmbCns();
      definirAmbFeedback('');
    });
    el('amb-busca-lista')?.addEventListener('input', ev => {
      _ambFiltroTexto = String(ev.target?.value || '');
      renderListaAmbCns();
    });
    el('btn-amb-copiar-cns')?.addEventListener('click', () => {
      const { dig, valido } = atualizarValidacaoAmbCns();
      if (!valido) {
        definirAmbFeedback('Informe exatamente 15 dígitos do CNS antes de copiar.', true);
        return;
      }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(dig).then(() => {
          definirAmbFeedback(`📋 CNS copiado: ${dig}`);
        }).catch(() => {
          definirAmbFeedback(`CNS pronto: ${dig}`);
        });
      } else {
        definirAmbFeedback(`CNS pronto: ${dig}`);
      }
    });
    el('btn-amb-enviar-ext')?.addEventListener('click', async () => {
      const { dig, valido } = atualizarValidacaoAmbCns();
      if (!valido) {
        definirAmbFeedback('A pesquisa AMB aceita somente CNS com 15 dígitos.', true);
        return;
      }
      const resp = await enviarMensagemExtensao('REGULAAI_EXT_ENVIAR_AMB_CNS', {
        cns: dig,
        patient_id: _selecionado?.patient_id || null,
        nome_ref: _selecionado?.fila_nome || _selecionado?.paciente_nome_ocr || ''
      });
      if (resp && resp.ok) {
        atualizarSeloExtensao(true, resp.version || _extVersao || '1.7.3', true);
        definirAmbFeedback(`✅ CNS ${dig} guardado na memória da extensão v${resp.version || _extVersao || '1.7.3'}.`);
      } else {
        definirAmbFeedback(resp?.error || '⚠️ Extensão não detectada. Atualize para a v1.7.3 em chrome://extensions.', true);
      }
    });
    el('btn-amb-abrir-sisreg')?.addEventListener('click', async () => {
      const { dig, valido } = atualizarValidacaoAmbCns();
      if (!valido) {
        definirAmbFeedback('A pesquisa AMB aceita somente CNS com 15 dígitos.', true);
        return;
      }
      const urlAmb = 'https://sisregiii.saude.gov.br/cgi-bin/gerenciador_solicitacao';
      const resp = await enviarMensagemExtensao('REGULAAI_EXT_ABRIR_AMB_SISREG', {
        cns: dig,
        patient_id: _selecionado?.patient_id || null,
        nome_ref: _selecionado?.fila_nome || _selecionado?.paciente_nome_ocr || ''
      });
      if (resp && resp.ok) {
        atualizarSeloExtensao(true, resp.version || _extVersao || '1.7.3', true);
        if (!resp.aberto) {
          window.open(urlAmb, '_blank', 'noopener,noreferrer');
        }
        if (resp.modo === 'login_pendente') {
          definirAmbFeedback(`🔐 Faça login no SISREG III — o CNS ${dig} já está pronto na memória.`);
        } else {
          definirAmbFeedback(`🔎 SISREG AMB aberto com CNS ${dig}. Clique em Pesquisar no painel flutuante.`);
        }
      } else {
        window.open(urlAmb, '_blank', 'noopener,noreferrer');
        definirAmbFeedback(resp?.error || `⚠️ SISREG AMB aberto. Atualize a extensão para v1.7.3 para preenchimento automático.`, true);
      }
    });
    el('btn-abrir-amb-cns')?.addEventListener('click', () => {
      const dig = String(el('f-nu_cns')?.value || '').replace(/\D/g, '');
      const inp = el('amb-cns-input');
      if (inp && dig) inp.value = dig;
      alternarModoRegulaAi('amb');
      if (/^\d{15}$/.test(dig)) {
        definirAmbFeedback(`CNS carregado da ficha: ${dig}`);
      } else {
        definirAmbFeedback('Esta ficha ainda não tem CNS de 15 dígitos preenchido.', true);
      }
    });
    el('btn-atualizar-lista')?.addEventListener('click', carregarTudo);
    el('btn-fechar-pagina')?.addEventListener('click', () => {
      window.close();
      setTimeout(() => {
        if (!window.closed) {
          window.location.href = '/';
        }
      }, 150);
    });
    el('btn-fechar-editor')?.addEventListener('click', () => {
      fecharEditorLocal();
      definirFeedback('');
      renderLista();
    });
    el('btn-excluir-atendimento')?.addEventListener('click', () => {
      if (_selecionado) void excluirAtendimentoMano(_selecionado);
    });
    el('btn-limpar-concluidos')?.addEventListener('click', async () => {
      const concluidos = _atendimentos.filter(a => String(a.mano_status || '').toLowerCase() === 'concluido');
      if (concluidos.length === 0) return;
      const ok = window.confirm(
        `Remover ${concluidos.length} encaminhamento(s) já concluído(s) do RegulaAí agora?\n\nItens pendentes e pacientes da fila NÃO serão afetados.`
      );
      if (!ok) return;
      try {
        const res = await apiJson('/api/admin/mano/atendimentos-concluidos', { method: 'DELETE' });
        if (_selecionado && String(_selecionado.mano_status || '').toLowerCase() === 'concluido') {
          fecharEditorLocal();
        }
        await carregarTudo();
        definirFeedback(`${res.total_excluidos || 0} encaminhamento(s) concluído(s) removido(s) do RegulaAí.`);
      } catch (err) {
        definirFeedback(err.message || 'Falha ao limpar concluídos.', true);
      }
    });
    el('mano-ext-pill')?.addEventListener('click', async () => {
      const res = await verificarConexaoExtensao();
      if (res && res.ok) {
        definirFeedback('✅ Extensão RegulaAí conectada.');
      } else {
        definirFeedback(res?.error || '⚠️ Extensão não detectada.', true);
      }
    });
    el('btn-viewer-expand')?.addEventListener('click', () => {
      const split = el('mano-editor');
      const btn = el('btn-viewer-expand');
      if (!split) return;
      const expanded = split.classList.toggle('viewer-expanded');
      if (btn) btn.innerHTML = expanded ? '<span>⤡ Normal</span>' : '<span>⤢ Expandir</span>';
    });
    el('btn-anexo-prev')?.addEventListener('click', () => {
      if (_selecionado && _anexoIndiceAtual !== null && _anexoIndiceAtual > 0) {
        void carregarAnexoNoViewer(_selecionado.patient_id, _anexoIndiceAtual - 1);
      }
    });
    el('btn-anexo-next')?.addEventListener('click', () => {
      if (_selecionado && _anexoIndiceAtual !== null && _anexoIndiceAtual < _anexoQtdAtual - 1) {
        void carregarAnexoNoViewer(_selecionado.patient_id, _anexoIndiceAtual + 1);
      }
    });
    el('regulaai-ordenacao')?.addEventListener('change', ev => {
      _ordenacao = String(ev.target?.value || 'recentes');
      renderLista();
    });
    el('regulaai-readiness')?.addEventListener('click', ev => {
      const pill = ev.target?.closest?.('.readiness-pill');
      const targetId = pill?.getAttribute('data-focus');
      if (!targetId) return;
      const targetEl = el(targetId);
      if (targetEl && typeof targetEl.scrollIntoView === 'function') {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (typeof targetEl.focus === 'function') targetEl.focus();
      }
    });
    const copiarCampoDoc = (inputId, rotulo) => {
      const raw = String(el(inputId)?.value || '').trim();
      const dig = raw.replace(/\D/g, '') || raw;
      if (!dig) {
        definirFeedback(`Campo ${rotulo} vazio.`, true);
        return;
      }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(dig).then(() => {
          definirFeedback(`📋 ${rotulo} copiado: ${dig}`);
        }).catch(() => {});
      }
    };
    el('btn-copiar-cns')?.addEventListener('click', () => copiarCampoDoc('f-nu_cns', 'CNS'));
    el('btn-copiar-cpf')?.addEventListener('click', () => copiarCampoDoc('f-cpf', 'CPF'));
    ['f-nu_cns', 'f-cpf', 'f-pa', 'f-nomeprofsol'].forEach(id => {
      el(id)?.addEventListener('input', atualizarSemaforoProntidao);
    });
    document.addEventListener('keydown', ev => {
      if ((ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === 's') {
        if (_selecionado && !el('mano-editor')?.hidden) {
          ev.preventDefault();
          el('btn-salvar-rascunho')?.click();
        }
      } else if (ev.key === 'Escape') {
        const split = el('mano-editor');
        if (split && split.classList.contains('viewer-expanded')) {
          split.classList.remove('viewer-expanded');
          const btnExp = el('btn-viewer-expand');
          if (btnExp) btnExp.innerHTML = '<span>⤢ Expandir</span>';
        }
      }
    });
    el('btn-zoom-in')?.addEventListener('click', () => { _zoom = Math.min(3, Number((_zoom + 0.25).toFixed(2))); aplicarTransformViewer(); });
    el('btn-zoom-out')?.addEventListener('click', () => { _zoom = Math.max(0.5, Number((_zoom - 0.25).toFixed(2))); aplicarTransformViewer(); });
    el('btn-zoom-reset')?.addEventListener('click', () => { _zoom = 1; _rot = 0; aplicarTransformViewer(); });
    el('btn-rotate')?.addEventListener('click', () => { _rot = (_rot + 90) % 360; aplicarTransformViewer(); });
    el('viewer-stage')?.addEventListener('wheel', ev => {
      if (!ev.ctrlKey) return;
      ev.preventDefault();
      const delta = ev.deltaY < 0 ? 0.25 : -0.25;
      _zoom = Math.max(0.5, Math.min(3, Number((_zoom + delta).toFixed(2))));
      aplicarTransformViewer();
    }, { passive: false });

    el('mano-busca')?.addEventListener('input', ev => {
      _filtroTexto = String(ev.target?.value || '');
      renderLista();
    });

    // Busca rápida no catálogo oficial SISREG por Nome ou Código de 10 dígitos
    let _catBuscaTimer = null;
    const catBuscaInput = el('mano-catalogo-busca');
    const catSugBox = el('mano-catalogo-sugestoes');
    const fecharSugestoesCatalogo = () => {
      if (!catSugBox) return;
      catSugBox.hidden = true;
      catSugBox.innerHTML = '';
    };
    const extrairPaGrupoCatalogo = (hier) => {
      const h = String(hier || '').trim();
      if (!h) return '';
      const partes = h.split('>').map(s => s.trim()).filter(Boolean);
      const alvo = partes.length > 1 ? partes[partes.length - 1] : partes[0];
      return alvo.replace(/^\d+(?:\.\d+)*\.?\s*/, '').trim();
    };
    const inserirProcedimentoCatalogo = (item) => {
      if (!item || !item.name) return;
      const code = String(item.code || '').replace(/\D/g, '');
      const linha = /^0\d{9}$/.test(code) ? `${item.name} (${code})` : item.name;
      const tx = el('f-procedimento_nome');
      if (tx) {
        const existentes = String(tx.value || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        if (!existentes.some(e => norm(e) === norm(linha))) {
          existentes.push(linha);
          tx.value = existentes.join('\n');
        }
      }
      const fPa = el('f-pa');
      if (fPa && !String(fPa.value || '').trim()) {
        const grupo = extrairPaGrupoCatalogo(item.hierarchy);
        if (grupo) fPa.value = grupo;
      }
      if (catBuscaInput) catBuscaInput.value = '';
      fecharSugestoesCatalogo();
      definirFeedback(`Adicionado: ${linha}`);
    };
    catBuscaInput?.addEventListener('input', ev => {
      const q = String(ev.target?.value || '').trim();
      if (_catBuscaTimer) clearTimeout(_catBuscaTimer);
      if (q.length < 2) {
        fecharSugestoesCatalogo();
        return;
      }
      _catBuscaTimer = setTimeout(async () => {
        try {
          const data = await apiJson(`/api/admin/mano/catalogo-busca?q=${encodeURIComponent(q)}`);
          if (!catSugBox) return;
          const lista = Array.isArray(data?.resultados) ? data.resultados : [];
          catSugBox.innerHTML = '';
          if (lista.length === 0) {
            const emp = document.createElement('div');
            emp.className = 'mano-cat-empty';
            emp.textContent = 'Nenhum procedimento encontrado no catálogo para esta busca.';
            catSugBox.appendChild(emp);
            catSugBox.hidden = false;
            return;
          }
          for (const it of lista) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'mano-cat-item';
            const spNome = document.createElement('span');
            spNome.className = 'mano-cat-item-nome';
            spNome.textContent = it.name;
            b.appendChild(spNome);
            if (it.code && /^0\d{9}$/.test(String(it.code).replace(/\D/g, ''))) {
              const spCod = document.createElement('span');
              spCod.className = 'mano-cat-item-code';
              spCod.textContent = String(it.code).replace(/\D/g, '');
              b.appendChild(spCod);
            }
            b.addEventListener('click', () => inserirProcedimentoCatalogo(it));
            catSugBox.appendChild(b);
          }
          catSugBox.hidden = false;
        } catch {
          fecharSugestoesCatalogo();
        }
      }, 180);
    });
    document.addEventListener('click', ev => {
      if (!catSugBox || catSugBox.hidden) return;
      if (ev.target === catBuscaInput || catSugBox.contains(ev.target)) return;
      fecharSugestoesCatalogo();
    });
    el('mano-filtros-status')?.addEventListener('click', ev => {
      const btn = ev.target?.closest?.('.mano-filter-chip');
      if (!btn) return;
      _filtroStatus = btn.getAttribute('data-filtro') || 'todos';
      document.querySelectorAll('#mano-filtros-status .mano-filter-chip').forEach(b => {
        b.classList.toggle('active', b === btn);
      });
      renderLista();
    });

    el('f-procedimento_nome')?.addEventListener('input', atualizarContadorExames);

    el('btn-mapear-exames-ia-mano')?.addEventListener('click', async () => {
      const tx = el('f-procedimento_nome');
      const bruto = String(tx?.value || '').trim();
      if (!bruto) {
        definirFeedback('Digite ou cole os exames antes de resolver os códigos com IA.', true);
        return;
      }
      const btn = el('btn-mapear-exames-ia-mano');
      const origTxt = btn ? btn.textContent : '✨ Resolver códigos';
      if (btn) {
        btn.disabled = true;
        btn.textContent = '⏳ Resolvendo...';
      }
      definirFeedback('✨ Interpretando exames e buscando códigos oficiais SISREG (sem dados do paciente)...');
      try {
        const res = await apiJson('/api/admin/mano/mapear-exames-ia', {
          method: 'POST',
          body: JSON.stringify({
            procedimento_nome: bruto,
            pa: String(el('f-pa')?.value || '').trim()
          })
        });
        if (tx && res.procedimento_nome) {
          tx.value = res.procedimento_nome;
        }
        const fPa = el('f-pa');
        if (fPa && res.pa_sugerido) {
          const paAtualNorm = String(fPa.value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
          if (!paAtualNorm || ['exame', 'exames', 'consulta', 'consultas', 'ultrassonografia', 'usg', 'laboratorio'].includes(paAtualNorm)) {
            fPa.value = res.pa_sugerido;
          }
        }
        atualizarContadorExames();
        const naoEnc = Array.isArray(res.nao_encontrados) ? res.nao_encontrados : [];
        const infoProv = res.ia_usada && res.ia_provider ? ` (IA: ${res.ia_provider})` : '';
        const avisoNao = naoEnc.length > 0 ? ` · Não encontrado na tabela local: ${naoEnc.join('; ')}` : '';
        definirFeedback(
          `✅ ${Number(res.total_resolvidos || 0)} exame(s) mapeado(s) com código SISREG${infoProv}${avisoNao}`,
          naoEnc.length > 0
        );
      } catch (err) {
        definirFeedback(`⚠️ ${err.message || 'Não foi possível resolver os exames agora.'}`, true);
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = origTxt;
        }
      }
    });

    el('btn-ler-ia-mano')?.addEventListener('click', async () => {
      if (!_selecionado || _lendoIa) return;
      const btnIa = el('btn-ler-ia-mano');
      const lblIa = btnIa ? btnIa.querySelector('span') : null;
      const txtOrig = lblIa ? lblIa.textContent : (btnIa ? btnIa.textContent : 'Ler documento');
      _lendoIa = true;
      if (btnIa) btnIa.disabled = true;
      if (lblIa) lblIa.textContent = '⏳ Lendo...';
      else if (btnIa) btnIa.textContent = '⏳ Lendo...';
      definirFeedback('✨ Lendo documento com IA (Gemini)...');
      try {
        const res = await apiJson(`/api/admin/mano/atendimentos/${_selecionado.patient_id}/ler-ia`, {
          method: 'POST',
          body: '{}'
        });
        const c = (res && res.campos) || {};
        let qtdPreenchidos = 0;
        const textoIds = ['nu_cns', 'cpf', 'nome_paciente', 'nome_mae', 'dt_nascimento', 'pa', 'procedimento_nome', 'cid10', 'nomeprofsol', 'crm', 'carater', 'observacao'];
        for (const k of textoIds) {
          const val = c[k];
          if (val !== undefined && val !== null && String(val).trim() !== '') {
            const input = el(`f-${k}`);
            if (input) {
              input.value = String(val).trim();
              qtdPreenchidos++;
            }
          }
        }
        if (typeof c.ret === 'boolean') {
          const chk = el('f-ret');
          if (chk) {
            chk.checked = c.ret;
            qtdPreenchidos++;
          }
        }
        if (c.telefone) _contextoPreviaAtual.telefone = String(c.telefone).trim();
        if (c.bairro) _contextoPreviaAtual.bairro = String(c.bairro).trim();
        if (c.endereco) _contextoPreviaAtual.endereco = String(c.endereco).trim();
        if (c.hipotese_diagnostica) _contextoPreviaAtual.hipotese_diagnostica = String(c.hipotese_diagnostica).trim();
        renderResumoPreviaMano(_contextoPreviaAtual);
        atualizarContadorExames();
        const codInput = el('f-codigo_solicitacao');
        if (codInput && !codInput.value.trim() && res.codigo_solicitacao) {
          codInput.value = String(res.codigo_solicitacao).trim();
          qtdPreenchidos++;
        }
        const infoModel = res.model ? ` (${res.model})` : '';
        const infoEx = Number(res.total_exames_resolvidos) > 0 ? ` · ${res.total_exames_resolvidos} exame(s) com cód. SISREG` : '';
        const alerta = res.alerta_ilegibilidade ? ` ⚠️ ${res.alerta_ilegibilidade}` : '';
        if (qtdPreenchidos > 0) {
          definirFeedback(`✨ ${qtdPreenchidos} campo(s) sugerido(s) pela IA${infoModel}${infoEx}. Confira ao lado antes de enviar.${alerta}`, Boolean(res.alerta_ilegibilidade));
        } else {
          definirFeedback(`⚠️ A IA não conseguiu extrair campos legíveis${infoModel}. Confira e preencha manualmente.${alerta}`, true);
        }
      } catch (err) {
        definirFeedback(`⚠️ ${err.message || 'Falha na leitura com IA. Preencha manualmente.'}`, true);
      } finally {
        _lendoIa = false;
        if (btnIa) btnIa.disabled = false;
        if (lblIa) lblIa.textContent = txtOrig;
        else if (btnIa) btnIa.textContent = txtOrig;
      }
    });

    el('btn-salvar-rascunho')?.addEventListener('click', async () => {
      if (!_selecionado) return;
      const campos = coletarCamposFormulario();
      try {
        const res = await apiJson(`/api/admin/mano/atendimentos/${_selecionado.patient_id}/rascunho`, {
          method: 'PUT',
          body: JSON.stringify({ campos })
        });
        _selecionado.mano_status = res.solicitacao.status;
        _selecionado.campos_json = res.solicitacao.campos_json || campos;
        renderLista();
        if (_extensaoConectada) {
          const respExt = await enviarMensagemExtensao('MANO_EXT_ENVIAR_PAYLOAD', {
            patient_id: _selecionado.patient_id,
            ...campos,
            nu_cns: campos.nu_cns || campos.cpf || ''
          }, 1200);
          if (respExt && respExt.ok) {
            atualizarSeloExtensao(true, respExt.version || _extVersao || '1.0.7', true);
            definirFeedback('💾 Rascunho salvo e sincronizado com a extensão.');
            return;
          }
        }
        definirFeedback('💾 Rascunho salvo com sucesso.');
      } catch (err) {
        definirFeedback(err.message, true);
      }
    });

    el('btn-enviar-extensao')?.addEventListener('click', async () => {
      if (!_selecionado) return;
      const semDocAntes = !String(el('f-nu_cns')?.value || '').trim() && !String(el('f-cpf')?.value || '').trim();
      if (semDocAntes && _selecionado.tem_imagem && !_selecionado.anexo_apagado && !_autoOcrTentado.has(_selecionado.patient_id)) {
        _autoOcrTentado.add(_selecionado.patient_id);
        definirFeedback('⏳ CPF/CNS em branco — lendo documento automaticamente antes de enviar...');
        try {
          const resIa = await apiJson(`/api/admin/mano/atendimentos/${_selecionado.patient_id}/ler-ia`, {
            method: 'POST',
            body: '{}'
          });
          const c = (resIa && resIa.campos) || {};
          for (const k of ['nu_cns', 'cpf', 'nome_paciente', 'nome_mae', 'dt_nascimento', 'pa', 'procedimento_nome', 'cid10', 'nomeprofsol', 'crm', 'carater', 'observacao']) {
            const input = el(`f-${k}`);
            if (input && !String(input.value || '').trim() && c[k]) {
              input.value = String(c[k]).trim();
            }
          }
          if (c.telefone && !_contextoPreviaAtual.telefone) _contextoPreviaAtual.telefone = String(c.telefone).trim();
          if (c.bairro && !_contextoPreviaAtual.bairro) _contextoPreviaAtual.bairro = String(c.bairro).trim();
          if (c.endereco && !_contextoPreviaAtual.endereco) _contextoPreviaAtual.endereco = String(c.endereco).trim();
          if (c.hipotese_diagnostica && !_contextoPreviaAtual.hipotese_diagnostica) _contextoPreviaAtual.hipotese_diagnostica = String(c.hipotese_diagnostica).trim();
          renderResumoPreviaMano(_contextoPreviaAtual);
          atualizarContadorExames();
        } catch (_) {}
      }

      const campos = coletarCamposFormulario();
      try {
        const res = await apiJson(`/api/admin/mano/atendimentos/${_selecionado.patient_id}/rascunho`, {
          method: 'PUT',
          body: JSON.stringify({ campos })
        });
        _selecionado.mano_status = res.solicitacao.status;
        _selecionado.campos_json = res.solicitacao.campos_json || campos;
        renderLista();
      } catch (err) {
        definirFeedback(`Erro ao salvar rascunho antes de enviar: ${err.message}`, true);
        return;
      }

      const respExt = await enviarMensagemExtensao('MANO_EXT_ENVIAR_PAYLOAD', {
        patient_id: _selecionado.patient_id,
        ...campos,
        nu_cns: campos.nu_cns || campos.cpf || ''
      });
      if (respExt && respExt.ok) {
        atualizarSeloExtensao(true, respExt.version || _extVersao || '1.7.3', true);
        const temDoc = Boolean(String(campos.nu_cns || '').replace(/\D/g, '') || String(campos.cpf || '').replace(/\D/g, ''));
        if (temDoc) {
          definirFeedback('✅ Dados enviados para a memória da Extensão! Vá na aba do SISREG III e use o painel flutuante.');
        } else {
          definirFeedback('✅ Enviado para a extensão, mas CPF e Cartão SUS estão em branco — na Etapa 1 do SISREG informe o CPF (11) ou CNS (15) no painel flutuante ou digite acima.', true);
        }
      } else if (respExt && respExt.serviceWorkerOff) {
        atualizarSeloExtensao(false, _extVersao, false, '⚠️ Reinstale a extensão (Remover → Carregar)');
        definirFeedback(respExt.error, true);
      } else {
        atualizarSeloExtensao(false, _extVersao, false);
        definirFeedback(
          respExt?.error || '⚠️ Extensão não detectada. Abra chrome://extensions, remova e carregue novamente a pasta extension/mano-sisreg-teste e atualize esta página.',
          true
        );
      }
    });

    el('btn-limpar-extensao')?.addEventListener('click', async () => {
      const respExt = await enviarMensagemExtensao('MANO_EXT_LIMPAR_PAYLOAD');
      if (respExt && respExt.ok) {
        atualizarSeloExtensao(true, _extVersao || '1.0.0', false);
        definirFeedback('🧹 Memória da extensão limpa.');
      } else {
        definirFeedback(respExt?.error || 'Não foi possível limpar a memória da extensão.', true);
      }
    });

    el('btn-concluir')?.addEventListener('click', async () => {
      if (!_selecionado) return;
      const codigo = el('f-codigo_solicitacao')?.value || '';
      try {
        const res = await apiJson(`/api/admin/mano/atendimentos/${_selecionado.patient_id}/concluir`, {
          method: 'POST',
          body: JSON.stringify({
            codigo_solicitacao: codigo,
            campos: coletarCamposFormulario()
          })
        });
        if (_extensaoConectada) {
          await enviarMensagemExtensao('MANO_EXT_LIMPAR_PAYLOAD', null, 1000);
          atualizarSeloExtensao(true, _extVersao || '1.0.0', false);
        }
        if (res.aviso_anexo_ativo) {
          mostrarAvisoOpcao1(_selecionado.patient_id, res.aviso_anexo_ativo, res.quem_usa);
          definirFeedback(`✅ Concluído (${res.solicitacao.codigo_solicitacao}) — aguardando sua decisão sobre o anexo.`);
        } else {
          definirFeedback(`✅ Solicitação concluída (${res.solicitacao.codigo_solicitacao}) e anexo higienizado.`);
        }
        const abrirProximo = Boolean(el('chk-concluir-proximo')?.checked) && !res.aviso_anexo_ativo;
        const conclId = _selecionado.patient_id;
        await carregarTudo();
        if (abrirProximo) {
          const prox = _atendimentos.find(a =>
            Number(a.patient_id) !== Number(conclId) &&
            String(a.mano_status || 'pendente').toLowerCase() !== 'concluido'
          );
          if (prox) {
            await selecionarAtendimento(prox);
            definirFeedback(`✅ Concluído (${res.solicitacao.codigo_solicitacao}). Próximo pendente aberto.`);
          }
        }
      } catch (err) {
        definirFeedback(err.message, true);
      }
    });

    void verificarConexaoExtensao();
    setTimeout(() => { if (!_extensaoConectada) void verificarConexaoExtensao(); }, 700);
    setTimeout(() => { if (!_extensaoConectada) void verificarConexaoExtensao(); }, 1800);

    window.addEventListener('focus', () => {
      if (!_extensaoConectada) void verificarConexaoExtensao();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !_extensaoConectada) void verificarConexaoExtensao();
    });

    void carregarTudo();
  });
})();
