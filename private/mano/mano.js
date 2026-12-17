// Interface Administrativa Restrita do Mano (SISREG III Assistido)
// Consome os encaminhamentos de receitas_previas, sincroniza campos da Prévia Regulação
// e aciona leitura por IA Gemini (API paga) exclusivamente sob clique do administrador.
(function () {
  let _atendimentos = [];
  let _selecionado = null;
  let _zoom = 1;
  let _rot = 0;
  let _extensaoConectada = false;
  let _extVersao = null;
  let _extReqSeq = 0;
  let _lendoIa = false;
  let _filtroTexto = '';
  let _filtroStatus = 'todos';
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

  function aplicarTransformViewer() {
    const img = el('viewer-img');
    if (!img) return;
    img.style.transform = `scale(${_zoom}) rotate(${_rot}deg)`;
  }

  function renderLista() {
    const box = el('mano-lista');
    const badge = el('mano-total-badge');
    if (!box) return;
    const termo = String(_filtroTexto || '').trim().toLowerCase();
    const filtrados = _atendimentos.filter(item => {
      const st = String(item.mano_status || 'pendente').toLowerCase();
      if (_filtroStatus === 'pendente' && st === 'concluido') return false;
      if (_filtroStatus === 'concluido' && st !== 'concluido') return false;
      if (!termo) return true;
      const nome = String(item.fila_nome || item.paciente_nome_ocr || '').toLowerCase();
      const cns = String(item.paciente_cns || item.campos_json?.nu_cns || '').toLowerCase();
      return nome.includes(termo) || cns.includes(termo) || String(item.patient_id).includes(termo);
    });
    if (badge) badge.textContent = filtrados.length === _atendimentos.length ? String(_atendimentos.length) : `${filtrados.length}/${_atendimentos.length}`;
    box.innerHTML = '';

    if (filtrados.length === 0) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = _atendimentos.length === 0
        ? 'Nenhum encaminhamento recente encontrado nos últimos 7 dias.'
        : 'Nenhum atendimento corresponde ao filtro atual.';
      box.appendChild(p);
      return;
    }

    for (const item of filtrados) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const statusCls = item.mano_status === 'concluido'
        ? 'status-concluido'
        : (item.mano_status === 'em_revisao' ? 'status-revisao' : 'status-pendente');
      btn.className = `mano-item ${statusCls}${_selecionado && Number(_selecionado.patient_id) === Number(item.patient_id) ? ' active' : ''}`;

      const titulo = document.createElement('div');
      titulo.className = 'mano-item-title';
      titulo.textContent = item.fila_nome || item.paciente_nome_ocr || `Atendimento #${item.patient_id}`;

      const sub = document.createElement('div');
      sub.className = 'mano-item-sub';
      const statusTxt = item.mano_status === 'concluido'
        ? `✅ Concluído (${item.codigo_solicitacao || ''})`
        : (item.mano_status === 'em_revisao' ? '📝 Em revisão' : '⏳ Pendente');
      const anexTxt = item.anexo_apagado ? 'Anexo apagado' : (item.tem_imagem ? '📎 Anexo pronto' : 'Sem binário');
      sub.textContent = `${statusTxt} · ${anexTxt}`;

      btn.appendChild(titulo);
      btn.appendChild(sub);
      btn.addEventListener('click', () => selecionarAtendimento(item));
      box.appendChild(btn);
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

  function extrairProcedimentosPrevia(campos, ext) {
    if (campos.procedimento_nome) return campos.procedimento_nome;
    if (Array.isArray(ext.procedimentos_pedidos) && ext.procedimentos_pedidos.length > 0) {
      return ext.procedimentos_pedidos.map(p => String(p || '').trim()).filter(Boolean).join('\n');
    }
    return '';
  }

  function preencherFormulario(item) {
    const campos = item.campos_json || {};
    const ext = item.dados_extras || {};
    const medSep = separarMedicoEConselho(item.medico_emitente);
    const map = {
      nu_cns: campos.nu_cns || item.paciente_cns || '',
      nome_paciente: campos.nome_paciente || item.fila_nome || item.paciente_nome_ocr || '',
      nome_mae: campos.nome_mae || ext.paciente_mae || '',
      dt_nascimento: campos.dt_nascimento || ext.paciente_data_nascimento || '',
      pa: campos.pa || ext.pa_sisreg || ext.especialidade || '',
      procedimento_nome: extrairProcedimentosPrevia(campos, ext),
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
    const ids = ['nu_cns', 'nome_paciente', 'nome_mae', 'dt_nascimento', 'pa', 'procedimento_nome', 'cid10', 'nomeprofsol', 'crm', 'dt_desejada', 'carater', 'observacao'];
    const campos = {};
    for (const k of ids) {
      const input = el(`f-${k}`);
      if (input) campos[k] = input.value;
    }
    const checkRet = el('f-ret');
    campos.ret = Boolean(checkRet && checkRet.checked);
    return campos;
  }

  async function selecionarAtendimento(item) {
    _selecionado = item;
    _zoom = 1;
    _rot = 0;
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

    const img = el('viewer-img');
    const pdf = el('viewer-pdf');
    const miss = el('viewer-missing');
    const meta = el('viewer-meta');
    img.hidden = true;
    pdf.hidden = true;
    miss.hidden = false;
    miss.textContent = 'Carregando anexo de receitas_previas...';

    try {
      const data = await apiJson(`/api/admin/mano/atendimentos/${item.patient_id}/anexo`);
      const a = data.anexo;
      meta.textContent = `Origem: receitas_previas · Anexo ${a.indice + 1} de ${a.qtd_anexos} · Uso atual: ${(data.quem_usa || []).join(' | ')}`;
      miss.hidden = true;
      if (a.tipo === 'pdf') {
        pdf.src = a.imagem_base64;
        pdf.hidden = false;
      } else {
        img.src = a.imagem_base64;
        img.hidden = false;
        aplicarTransformViewer();
      }
    } catch (err) {
      meta.textContent = '';
      miss.hidden = false;
      miss.textContent = err.message || 'Anexo indisponível.';
    }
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

  async function carregarTudo() {
    definirFeedback('');
    try {
      const [st, lista] = await Promise.all([
        apiJson('/api/admin/mano/status'),
        apiJson('/api/admin/mano/atendimentos')
      ]);
      const dbPill = el('mano-db-pill');
      if (dbPill) {
        dbPill.textContent = st.db_endpoint_host ? `Banco: ${st.db_endpoint_host}` : 'Banco conectado';
      }
      _atendimentos = lista.atendimentos || [];
      renderLista();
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

  document.addEventListener('DOMContentLoaded', () => {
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
      _selecionado = null;
      const ed = el('mano-editor');
      const emp = el('mano-empty');
      if (ed) ed.hidden = true;
      if (emp) emp.hidden = false;
      definirFeedback('');
      renderLista();
    });
    el('mano-ext-pill')?.addEventListener('click', async () => {
      const res = await verificarConexaoExtensao();
      if (res && res.ok) {
        definirFeedback('✅ Extensão Mano conectada.');
      } else {
        definirFeedback(res?.error || '⚠️ Extensão não detectada.', true);
      }
    });
    el('btn-zoom-in')?.addEventListener('click', () => { _zoom = Math.min(3, _zoom + 0.25); aplicarTransformViewer(); });
    el('btn-zoom-out')?.addEventListener('click', () => { _zoom = Math.max(0.5, _zoom - 0.25); aplicarTransformViewer(); });
    el('btn-zoom-reset')?.addEventListener('click', () => { _zoom = 1; _rot = 0; aplicarTransformViewer(); });
    el('btn-rotate')?.addEventListener('click', () => { _rot = (_rot + 90) % 360; aplicarTransformViewer(); });

    el('mano-busca')?.addEventListener('input', ev => {
      _filtroTexto = String(ev.target?.value || '');
      renderLista();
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

    el('btn-ler-ia-mano')?.addEventListener('click', async () => {
      if (!_selecionado || _lendoIa) return;
      const btnIa = el('btn-ler-ia-mano');
      const txtOrig = btnIa ? btnIa.textContent : '✨ Ler com IA';
      _lendoIa = true;
      if (btnIa) {
        btnIa.disabled = true;
        btnIa.textContent = '⏳ Lendo documento...';
      }
      definirFeedback('✨ Lendo documento com IA (Gemini)...');
      try {
        const res = await apiJson(`/api/admin/mano/atendimentos/${_selecionado.patient_id}/ler-ia`, {
          method: 'POST',
          body: '{}'
        });
        const c = (res && res.campos) || {};
        let qtdPreenchidos = 0;
        const textoIds = ['nu_cns', 'nome_paciente', 'nome_mae', 'dt_nascimento', 'pa', 'procedimento_nome', 'cid10', 'nomeprofsol', 'crm', 'carater', 'observacao'];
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
        const infoModel = res.model ? ` (${res.model})` : '';
        const alerta = res.alerta_ilegibilidade ? ` ⚠️ ${res.alerta_ilegibilidade}` : '';
        if (qtdPreenchidos > 0) {
          definirFeedback(`✨ ${qtdPreenchidos} campo(s) sugerido(s) pela IA${infoModel}. Confira ao lado antes de enviar.${alerta}`, Boolean(res.alerta_ilegibilidade));
        } else {
          definirFeedback(`⚠️ A IA não conseguiu extrair campos legíveis${infoModel}. Confira e preencha manualmente.${alerta}`, true);
        }
      } catch (err) {
        definirFeedback(`⚠️ ${err.message || 'Falha na leitura com IA. Preencha manualmente.'}`, true);
      } finally {
        _lendoIa = false;
        if (btnIa) {
          btnIa.disabled = false;
          btnIa.textContent = txtOrig;
        }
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
            ...campos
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
        ...campos
      });
      if (respExt && respExt.ok) {
        atualizarSeloExtensao(true, respExt.version || _extVersao || '1.0.2', true);
        definirFeedback('✅ Dados enviados para a memória da Extensão! Vá na aba do SISREG III e clique no ícone do Mano para preencher.');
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
        await carregarTudo();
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
