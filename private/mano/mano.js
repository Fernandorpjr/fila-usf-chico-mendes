// Interface Administrativa Restrita do Mano (SISREG III Assistido)
// Sem upload próprio, sem IA externa: consome somente os encaminhamentos de receitas_previas.
(function () {
  let _atendimentos = [];
  let _selecionado = null;
  let _zoom = 1;
  let _rot = 0;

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
    if (badge) badge.textContent = String(_atendimentos.length);
    box.innerHTML = '';

    if (_atendimentos.length === 0) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'Nenhum encaminhamento recente encontrado nos últimos 7 dias.';
      box.appendChild(p);
      return;
    }

    for (const item of _atendimentos) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `mano-item${_selecionado && Number(_selecionado.patient_id) === Number(item.patient_id) ? ' active' : ''}`;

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

  function preencherFormulario(item) {
    const campos = item.campos_json || {};
    const ext = item.dados_extras || {};
    const map = {
      nu_cns: campos.nu_cns || item.paciente_cns || '',
      nome_paciente: campos.nome_paciente || item.fila_nome || item.paciente_nome_ocr || '',
      nome_mae: campos.nome_mae || ext.paciente_mae || '',
      dt_nascimento: campos.dt_nascimento || ext.paciente_data_nascimento || '',
      cid10: campos.cid10 || ext.cid10 || '',
      nomeprofsol: campos.nomeprofsol || item.medico_emitente || '',
      crm: campos.crm || '',
      dt_desejada: campos.dt_desejada || '',
      carater: campos.carater || '',
      observacao: campos.observacao || ext.observacoes_revisada || ext.justificativa || item.observacoes || ''
    };
    for (const [k, v] of Object.entries(map)) {
      const input = el(`f-${k}`);
      if (input) input.value = v || '';
    }
    const cod = el('f-codigo_solicitacao');
    if (cod) cod.value = item.codigo_solicitacao || ext.codigo_solicitacao || '';
    const pill = el('form-status-pill');
    if (pill) pill.textContent = item.mano_status || 'pendente';
  }

  function coletarCamposFormulario() {
    const ids = ['nu_cns', 'nome_paciente', 'nome_mae', 'dt_nascimento', 'cid10', 'nomeprofsol', 'crm', 'dt_desejada', 'carater', 'observacao'];
    const campos = {};
    for (const k of ids) {
      const input = el(`f-${k}`);
      if (input) campos[k] = input.value;
    }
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
    } catch (err) {
      definirFeedback(`Erro ao carregar: ${err.message}`, true);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    el('btn-atualizar-lista')?.addEventListener('click', carregarTudo);
    el('btn-zoom-in')?.addEventListener('click', () => { _zoom = Math.min(3, _zoom + 0.25); aplicarTransformViewer(); });
    el('btn-zoom-out')?.addEventListener('click', () => { _zoom = Math.max(0.5, _zoom - 0.25); aplicarTransformViewer(); });
    el('btn-rotate')?.addEventListener('click', () => { _rot = (_rot + 90) % 360; aplicarTransformViewer(); });

    el('btn-salvar-rascunho')?.addEventListener('click', async () => {
      if (!_selecionado) return;
      try {
        const res = await apiJson(`/api/admin/mano/atendimentos/${_selecionado.patient_id}/rascunho`, {
          method: 'PUT',
          body: JSON.stringify({ campos: coletarCamposFormulario() })
        });
        _selecionado.mano_status = res.solicitacao.status;
        definirFeedback('💾 Rascunho salvo com sucesso.');
        renderLista();
      } catch (err) {
        definirFeedback(err.message, true);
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

    void carregarTudo();
  });
})();
