const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

function extractSlice(src, startMarker, endMarker) {
  const i1 = src.indexOf(startMarker);
  const i2 = src.indexOf(endMarker, i1);
  assert.ok(i1 >= 0, `Start marker missing: ${startMarker}`);
  assert.ok(i2 > i1, `End marker missing: ${endMarker}`);
  return src.slice(i1, i2);
}

test('Agendamentos UI/CSS: elimina sobrescrita que deixava botões brancos e garante contraste no modal WhatsApp', () => {
  // Não deve existir regra genérica `.agend-actions button{` sem `:not(.agend-action-btn)`
  assert.equal(/\.agend-actions\s+button\s*\{/.test(indexHtml), false);
  assert.equal(indexHtml.includes('.agend-actions button:not(.agend-action-btn)'), true);
  assert.equal(indexHtml.includes('.agend-action-btn--wa { background: linear-gradient(135deg, #16a34a, #15803d) !important;'), true);
  assert.equal(indexHtml.includes('.wa-modal .btn-ghost { background: #f1f5f9; color: #334155;'), true);
  assert.equal(indexHtml.includes('id="wa-dest-info"'), true);
  assert.equal(indexHtml.includes('id="wa-aviso-telefone"'), true);
  assert.equal(indexHtml.includes('id="wa-fallback-link"'), true);
  assert.equal(indexHtml.includes('id="lembretes-d1-quando"'), true);
});

test('WhatsApp helpers: normalização de telefone brasileiro (DDD + DDI 55), URL mobile vs desktop e D-1 pulando fim de semana', () => {
  const waHelpersSlice = extractSlice(
    appSrc,
    '// ====== WHATSAPP: helpers de telefone',
    'async function buscarAgendamentoPorId('
  );

  // Testar modo Desktop
  const desktopCtx = {
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0' }
  };
  vm.runInNewContext(waHelpersSlice, desktopCtx);

  assert.equal(desktopCtx.normalizarTelefoneWhatsApp('(81) 99988-7766'), '5581999887766');
  assert.equal(desktopCtx.normalizarTelefoneWhatsApp('+55 81 99988-7766'), '5581999887766');
  assert.equal(desktopCtx.normalizarTelefoneWhatsApp('081 999887766'), '5581999887766');
  assert.equal(desktopCtx.normalizarTelefoneWhatsApp('81 3333-4444'), '558133334444');
  assert.equal(desktopCtx.normalizarTelefoneWhatsApp('12345'), '');
  assert.equal(desktopCtx.formatarTelefoneExibicao('81999887766'), '+55 (81) 99988-7766');
  assert.equal(
    desktopCtx.montarUrlWhatsApp('5581999887766', 'Olá Paciente'),
    'https://web.whatsapp.com/send?phone=5581999887766&text=Ol%C3%A1%20Paciente'
  );

  // Testar modo Mobile (wa.me)
  const mobileCtx = {
    navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) Mobile Safari/537.36' }
  };
  vm.runInNewContext(waHelpersSlice, mobileCtx);
  assert.equal(
    mobileCtx.montarUrlWhatsApp('5581999887766', 'Oi'),
    'https://wa.me/5581999887766?text=Oi'
  );

  // Testar getProximoDiaUtilRecife (sexta 27/11/2026 -> segunda 30/11/2026; quinta 26/11/2026 -> sexta 27/11/2026)
  const d1Slice = extractSlice(
    appSrc,
    'function getProximoDiaUtilRecife()',
    'async function loadLembretesD1()'
  );
  const d1SexCtx = { getDataHojeRecife: () => '2026-11-27', Date };
  vm.runInNewContext(d1Slice, d1SexCtx);
  assert.equal(d1SexCtx.getProximoDiaUtilRecife(), '2026-11-30');
  assert.equal(d1SexCtx.descreverQuandoDia('2026-11-30'), 'segunda-feira');
  assert.equal(d1SexCtx.descreverQuandoDia('2026-11-27'), 'hoje');

  const d1QuiCtx = { getDataHojeRecife: () => '2026-11-26', Date };
  vm.runInNewContext(d1Slice, d1QuiCtx);
  assert.equal(d1QuiCtx.getProximoDiaUtilRecife(), '2026-11-27');
  assert.equal(d1QuiCtx.descreverQuandoDia('2026-11-27'), 'amanhã');
});

test('WhatsApp abertura síncrona sem bloqueio de pop-up e rota GET /api/agendamentos/:id', () => {
  // abrirWhatsAppEEnviar chama concluirAberturaWhatsApp ANTES de await registrarMensagemEnviada
  const sendSlice = extractSlice(appSrc, 'async function abrirWhatsAppEEnviar()', 'async function registrarMensagemEnviada(');
  const idxOpenSync = sendSlice.indexOf('concluirAberturaWhatsApp(');
  const idxAwaitReg = sendSlice.indexOf('await registrarMensagemEnviada(');
  assert.ok(idxOpenSync > 0 && idxAwaitReg > idxOpenSync, 'abrirWhatsAppEEnviar deve abrir a aba antes do await');

  // salvarEditarEnvio (individual) e dispararItemFila chamam abrirJanelaWhatsAppPendente() antes do primeiro await
  const salvarSlice = extractSlice(appSrc, 'async function salvarEditarEnvio()', '// ====== FILA DE DISPARO EM LOTE');
  const idxInd = salvarSlice.indexOf('// Individual');
  const indSlice = salvarSlice.slice(idxInd);
  assert.ok(indSlice.indexOf('abrirJanelaWhatsAppPendente()') < indSlice.indexOf('await fetch('));
  assert.equal(indSlice.includes('concluirAberturaWhatsApp('), true);

  const loteSlice = extractSlice(appSrc, 'async function dispararItemFila(index)', 'function fecharFilaDisparoLote()');
  assert.ok(loteSlice.indexOf('abrirJanelaWhatsAppPendente()') < loteSlice.indexOf('await copiarImagemParaClipboard('));
  assert.equal(loteSlice.includes('concluirAberturaWhatsApp('), true);

  // Busca por ID via API + rota segura no server.js que não sombreia subrotas nomeadas
  assert.equal(appSrc.includes('async function buscarAgendamentoPorId('), true);
  assert.equal(serverSrc.includes("app.get('/api/agendamentos/:id'"), true);
  assert.equal(serverSrc.includes("!/^\\d+$/.test(rawId)"), true);
  assert.equal(serverSrc.includes('LIMIT 2000'), true);
});

test('Agendamentos UX Pro: remove Coleta de Sangue e Enviar p/ Fila, reorganiza botões coloridos e painéis recolhíveis', () => {
  // Dashboard de Coleta de Sangue removido da aba Agendamentos
  assert.equal(indexHtml.includes('id="coleta-dashboard-container"'), false);
  assert.equal(indexHtml.includes('Dashboard de Coleta de Sangue'), false);

  // Botão Enviar p/ Fila removido da tabela de agendamentos
  const renderAgendSlice = extractSlice(appSrc, 'function renderAgendamentos(list)', 'async function updateAgendStatus(');
  assert.equal(renderAgendSlice.includes('Enviar p/ Fila'), false);
  assert.equal(renderAgendSlice.includes('agend-action-btn--fila'), false);

  // loadAgendamentos não chama mais loadColetasStats
  const loadAgendSlice = extractSlice(appSrc, 'async function loadAgendamentos()', 'function filtrarAgendamentosLocal()');
  assert.equal(loadAgendSlice.includes('loadColetasStats'), false);

  // Organização semântica dos botões + cores vivas + KPI strip + busca rápida + seções recolhíveis
  assert.equal(indexHtml.includes('.agend-actions-primary'), true);
  assert.equal(indexHtml.includes('.agend-actions-utils'), true);
  assert.equal(indexHtml.includes('.agend-action-btn--edit'), true);
  assert.equal(indexHtml.includes('.agend-action-btn--img'), true);
  assert.equal(indexHtml.includes('id="agend-kpi-strip"'), true);
  assert.equal(indexHtml.includes('id="agend-filter-busca"'), true);
  assert.equal(indexHtml.includes('.agend-d1-collapse'), true);
  assert.equal(indexHtml.includes('.agend-secondary-collapse'), true);

  assert.equal(renderAgendSlice.includes('agend-actions-primary'), true);
  assert.equal(renderAgendSlice.includes('agend-actions-utils'), true);
  assert.equal(renderAgendSlice.includes('agend-action-btn--edit'), true);
  assert.equal(renderAgendSlice.includes('openWaPreview('), true);

  const renderD1Slice = extractSlice(appSrc, 'function renderLembretesD1(', 'async function excluirLembreteD1(');
  assert.equal(renderD1Slice.includes('agend-actions-primary'), true);
  assert.equal(renderD1Slice.includes('agend-actions-utils'), true);
  assert.equal(renderD1Slice.includes('agend-action-btn--img'), true);
  assert.equal(renderD1Slice.includes('openWaPreview('), true);
});

test('Agendamentos: formulário ajustado (.agend-form-card) e filtros por Profissional e Categoria (Odontologia, Médico, Enfermagem, Coleta)', () => {
  // Formulário com largura confortável, seções claras e selects sem aperto de 2 colunas
  assert.equal(indexHtml.includes('.agend-form-card'), true);
  assert.equal(indexHtml.includes('grid-template-columns:390px minmax(0, 1fr)'), true);
  assert.equal(indexHtml.includes('agend-form-section-label'), true);

  // Filtros na lista Agendamentos & Disparos WhatsApp
  assert.equal(indexHtml.includes('id="agend-cat-pills"'), true);
  assert.equal(indexHtml.includes('id="agend-filter-profissional"'), true);
  assert.equal(indexHtml.includes('id="agend-filter-categoria"'), true);
  assert.equal(indexHtml.includes('limparFiltrosAgendamento()'), true);
  assert.equal(indexHtml.includes("selecionarCategoriaFiltroAgend('odontologia')"), true);

  // Classificação de categorias por tipo e por profissão do profissional
  const catSlice = extractSlice(
    appSrc,
    'function classificarCategoriaAgendamento(agend)',
    'function atualizarOpcoesFiltroProfissionalAgendamentos('
  );
  const ctx = {
    getProfissaoProfissional(nome) {
      const n = String(nome || '').toLowerCase();
      if (n.includes('juliana')) return 'Dentista';
      if (n.includes('israel') || n.includes('joene') || n.includes('mirela')) return 'Médico';
      if (n.includes('mariana') || n.includes('jorge') || n.includes('lucelia')) return 'Enfermeira';
      return '';
    }
  };
  vm.runInNewContext(catSlice, ctx);

  assert.equal(ctx.classificarCategoriaAgendamento({ tipo_atendimento: 'Odontologia', profissional: '' }), 'odontologia');
  assert.equal(ctx.classificarCategoriaAgendamento({ tipo_atendimento: 'Consulta', profissional: 'Dra. Juliana Cavalcante' }), 'odontologia');
  assert.equal(ctx.classificarCategoriaAgendamento({ tipo_atendimento: 'Pré-Natal', profissional: 'Mariana Vaz' }), 'enfermagem');
  assert.equal(ctx.classificarCategoriaAgendamento({ tipo_atendimento: 'Consulta', profissional: 'Jorge Marcio' }), 'enfermagem');
  assert.equal(ctx.classificarCategoriaAgendamento({ tipo_atendimento: 'Clínico Geral', profissional: 'Dr. Israel Christian' }), 'medico');
  assert.equal(ctx.classificarCategoriaAgendamento({ tipo_atendimento: 'Hiperdia', profissional: '' }), 'medico');
  assert.equal(ctx.classificarCategoriaAgendamento({ tipo_atendimento: 'Coleta de Sangue', profissional: '' }), 'coleta');

  // PDF usa os agendamentos filtrados
  const pdfSlice = extractSlice(appSrc, 'function exportarListaAgendamentosPDF()', 'function exportarRelatorioMensagensPDF()');
  assert.equal(pdfSlice.includes('_agendamentosFiltrados'), true);
  assert.equal(pdfSlice.includes('agend-filter-profissional'), true);
  assert.equal(pdfSlice.includes('agend-filter-categoria'), true);
});

test('Agendamentos v0.3.0: aviso de 15 min antes (sem duplicar e fora do cancelamento), presença, faltas seguras e rotas novas', () => {
  // 1) Templates e buildWaMessage
  const tplSlice = extractSlice(appSrc, 'const AVISO_CHEGAR_15_MIN =', 'const EXAMES_CHECKLIST =');
  const buildSlice = extractSlice(appSrc, 'function buildWaMessage(agend)', 'function handleAgendTipoChange()');
  const editMsgSlice = extractSlice(appSrc, 'function gerarMensagemEditarEnvio(', 'async function abrirModalEditarEnvio(');

  const ctx = {
    getProfissaoProfissional: () => 'Médico',
    getPeriodoDia: () => 'de manhã ☀️',
    getOrientacaoTipo: () => '* Leve exames recentes.',
    formatarProfissionalComProfissao: p => p,
    descreverQuandoDia: () => 'amanhã',
    MAPS_LINK_USF: 'https://maps.example',
    Date
  };
  vm.createContext(ctx);
  vm.runInContext(`${tplSlice}\n${buildSlice}\n${editMsgSlice}`, ctx);

  const base = { nome: 'Maria', data_agendamento: '2026-12-30', horario: '08:00', profissional: 'Dr. Israel', tipo_atendimento: 'Consulta' };
  for (const tpl of ['lembrete', 'confirmacao', 'reagendamento', 'preparo_exames', 'lembrete_d1']) {
    const msg = ctx.buildWaMessage({ ...base, template: tpl });
    assert.equal(msg.includes('15 minutos de antecedência'), true, `Template ${tpl} deve incluir aviso de 15 min`);
  }
  const msgCanc = ctx.buildWaMessage({ ...base, template: 'cancelamento' });
  assert.equal(msgCanc.includes('15 minutos'), false, 'Cancelamento não deve incluir aviso de 15 min');

  // Deduplicação quando observações já mencionam 15 min
  const msgDup = ctx.buildWaMessage({ ...base, template: 'lembrete', observacoes: 'Chegar com 15 minutos de antecedência.' });
  const ocorrencias = (msgDup.match(/15 min/gi) || []).length;
  assert.equal(ocorrencias, 1, 'Não deve duplicar aviso de 15 min se já estiver nas observações');

  // Mensagem de reagendamento do modal Editar Envio inclui 15 min
  const msgReagModal = ctx.gerarMensagemEditarEnvio(base, 'reagendado', 'Pedido no PEC', '2026-12-31', '09:30');
  assert.equal(msgReagModal.includes('15 minutos de antecedência'), true);

  // 2) Presença automática, conferência segura de faltosos e modais
  assert.equal(indexHtml.includes('.agend-status.presente'), true);
  assert.equal(indexHtml.includes('.agend-badge-nao-comp'), true);
  assert.equal(indexHtml.includes('id="btn-conferir-faltosos"'), true);
  assert.equal(indexHtml.includes('id="modal-conferir-faltosos"'), true);
  assert.equal(indexHtml.includes('id="modal-pec-lote"'), true);
  assert.equal(indexHtml.includes('id="pec-agend-alerta-banner"'), true);
  assert.equal(appSrc.includes("presente: '🏥 Presente na unidade'"), true);
  assert.equal(appSrc.includes('⏳ Não compareceu ainda'), true);

  // 3) Backend: coluna presente_em, sincronização e novas rotas
  assert.equal(serverSrc.includes('ADD COLUMN IF NOT EXISTS presente_em TIMESTAMPTZ'), true);
  assert.equal(serverSrc.includes('async function marcarPresencaAgendamentoHoje('), true);
  assert.equal(serverSrc.includes('marcarPresencaAgendamentoHoje(pool, novoPaciente.nome)'), true);
  assert.equal(serverSrc.includes("app.get('/api/agendamentos/buscar-paciente'"), true);
  assert.equal(serverSrc.includes("app.put('/api/agendamentos/marcar-faltas'"), true);
  assert.equal(serverSrc.includes("app.post('/api/agendamentos/lote'"), true);
  // As subrotas precisam aparecer ANTES de /api/agendamentos/:id para não serem sombreadas
  const idxParam = serverSrc.indexOf("app.get('/api/agendamentos/:id'");
  assert.ok(serverSrc.indexOf("app.get('/api/agendamentos/buscar-paciente'") < idxParam);
  assert.ok(serverSrc.indexOf("app.put('/api/agendamentos/marcar-faltas'") < idxParam);
  assert.ok(serverSrc.indexOf("app.post('/api/agendamentos/lote'") < idxParam);
});

test('Agendamentos v0.3.1: modais com botões Fechar visíveis, clique fora e lote PEC sem travar pacientes sem WhatsApp', () => {
  // Contraste de .btn-ghost dentro de .modal-box
  assert.equal(indexHtml.includes('.modal-box .btn-ghost { background: #f1f5f9; color: #1e293b;'), true);

  // Botões claros de fechar e clique no backdrop nos 2 modais
  assert.equal(indexHtml.includes('id="modal-conferir-faltosos" role="dialog" aria-modal="true" aria-labelledby="modal-faltosos-titulo" onclick="if(event.target===this)fecharModalConferirFaltosos()"'), true);
  assert.equal(indexHtml.includes('id="modal-pec-lote" role="dialog" aria-modal="true" aria-labelledby="modal-pec-lote-titulo" onclick="if(event.target===this)fecharModalPecLote()"'), true);
  assert.equal(indexHtml.includes('✕ Fechar'), true);
  assert.equal(indexHtml.includes('✖ Fechar sem importar'), true);
  assert.equal(indexHtml.includes('id="pec-lote-data"'), true);
  assert.equal(indexHtml.includes('alternarTodosLotePec(true)'), true);
  assert.equal(indexHtml.includes('alternarTodosLotePec(false)'), true);

  // Lote PEC: não trava sem telefone, usa .pec-lote-row com inputs editáveis e atualiza filtro de data ao salvar
  assert.equal(appSrc.includes('const disabled = it.jaExiste;'), true);
  assert.equal(appSrc.includes('pec-lote-tel'), true);
  assert.equal(appSrc.includes('pec-lote-hora'), true);
  assert.equal(appSrc.includes('if (elFiltroData && dataLoteFinal) elFiltroData.value = dataLoteFinal;'), true);
  assert.equal(appSrc.includes('📞 Falta WhatsApp — clique em ✏️'), true);
  assert.equal(appSrc.includes('window.alternarTodosLotePec = alternarTodosLotePec;'), true);

  // Backend aceita telefone vazio no lote e usa fallback '08:00'
  const loteSlice = extractSlice(serverSrc, "app.post('/api/agendamentos/lote'", "app.get('/api/agendamentos/:id'");
  assert.equal(loteSlice.includes("const horario = /^\\d{2}:\\d{2}$/.test(horaRaw) ? horaRaw : '08:00';"), true);
  assert.equal(loteSlice.includes('if (!nome || !/^\\d{4}-\\d{2}-\\d{2}$/.test(dataAg))'), true);
  assert.equal(loteSlice.includes('duplicados, invalidos, ignorados: duplicados + invalidos'), true);
});

test('Agendamentos v0.3.2: layout organizado do modal em lote e controle/distribuição de horários', () => {
  // Layout estruturado em seções claras
  for (const cls of ['.pec-lote-box', '.pec-lote-header', '.pec-lote-toolbar', '.pec-lote-list-head', '.pec-lote-footer']) {
    assert.equal(indexHtml.includes(cls), true, `CSS deve definir ${cls}`);
  }
  assert.equal(indexHtml.includes('id="pec-lote-hora-inicio"'), true);
  assert.equal(indexHtml.includes('id="pec-lote-hora-intervalo"'), true);
  assert.equal(indexHtml.includes('id="btn-distribuir-horarios-lote"'), true);
  assert.equal(indexHtml.includes('id="pec-lote-alerta-horarios"'), true);

  // Não força 08:00 mudo no modal e valida horários antes de salvar
  assert.equal(appSrc.includes('function distribuirHorariosLotePec()'), true);
  assert.equal(appSrc.includes('function atualizarEstadoHorariosLotePec()'), true);
  assert.equal(appSrc.includes('const horaItem = /^\\d{2}:\\d{2}$/.test(horaRaw) ? horaRaw : \'\';'), true);
  assert.equal(appSrc.includes('type="time" class="pec-lote-hora pec-lote-input"'), true);
  assert.equal(appSrc.includes('if (primeiroInputSemHora)'), true);
  assert.equal(appSrc.includes('window.distribuirHorariosLotePec = distribuirHorariosLotePec;'), true);
});
