const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const histSrc = fs.readFileSync(path.join(ROOT, 'lib', 'historico.js'), 'utf8');

const { verifySameOriginMutation } = require('../lib/seguranca');

function extractSlice(src, startMarker, endMarker) {
  const i1 = src.indexOf(startMarker);
  const i2 = src.indexOf(endMarker, i1);
  assert.ok(i1 >= 0, `Start marker missing: ${startMarker}`);
  assert.ok(i2 > i1, `End marker missing: ${endMarker}`);
  return src.slice(i1, i2);
}

test('Bloco 1 (CSRF): verifySameOriginMutation libera origem oficial/mesmo host e bloqueia origem externa', () => {
  assert.deepEqual(
    verifySameOriginMutation({ method: 'GET', headers: { origin: 'https://evil.example.com' } }),
    { ok: true }
  );
  assert.deepEqual(
    verifySameOriginMutation({ method: 'POST', headers: {} }),
    { ok: true }
  );
  assert.deepEqual(
    verifySameOriginMutation({ method: 'POST', headers: { origin: 'https://fila-usf-chico-mendes.vercel.app' } }),
    { ok: true }
  );
  assert.deepEqual(
    verifySameOriginMutation({
      method: 'PUT',
      headers: {
        origin: 'https://fila-preview-123.vercel.app',
        'x-forwarded-host': 'fila-preview-123.vercel.app',
        'x-forwarded-proto': 'https'
      }
    }),
    { ok: true }
  );
  const blocked = verifySameOriginMutation({
    method: 'DELETE',
    headers: {
      origin: 'https://phishing-externo.example.com',
      host: 'fila-usf-chico-mendes.vercel.app'
    }
  });
  assert.equal(blocked.ok, false);
});

test('Bloco 1 (Segurança/LGPD/Idempotência): backend protege rotas, valida entradas e limpa campos clínicos antigos', () => {
  // Middleware anti-CSRF ativo no /api
  assert.equal(serverSrc.includes('verifySameOriginMutation(req)'), true);

  // Idempotência e validação em POST /api/patients
  assert.equal(serverSrc.includes('idx_patients_client_req_id'), true);
  assert.equal(serverSrc.includes('client_request_id'), true);
  assert.equal(serverSrc.includes('SETORES.includes(setor)'), true);
  assert.equal(serverSrc.includes("error: 'Setor informado é inválido.'"), true);

  // Rate limit nas rotas críticas e projeção LGPD no pending_voice_calls
  assert.equal(serverSrc.includes("checkRateLimit('auth_login_ip'"), true);
  assert.equal(serverSrc.includes("checkRateLimit('verify_admin_ip'"), true);
  assert.equal(serverSrc.includes("checkRateLimit('voice_call_ip'"), true);
  const idxVoicePending = serverSrc.indexOf("app.get('/api/voice-call/pending'");
  const voiceSlice = serverSrc.slice(idxVoicePending, idxVoicePending + 400);
  assert.equal(voiceSlice.includes('SELECT id, nome, setor, destino, created_at'), true);
  assert.equal(voiceSlice.includes('SELECT * FROM pending_voice_calls'), false);

  // RBAC Gerente/Admin em /api/profissionais e /api/responsaveis-setor
  assert.equal(serverSrc.includes("app.post('/api/profissionais', requireManagerOrAdmin"), true);
  assert.equal(serverSrc.includes("app.put('/api/profissionais/:id', requireManagerOrAdmin"), true);
  assert.equal(serverSrc.includes("app.delete('/api/profissionais/:id', requireManagerOrAdmin"), true);
  assert.equal(serverSrc.includes("app.post('/api/responsaveis-setor', requireManagerOrAdmin"), true);
  assert.equal(serverSrc.includes("app.put('/api/responsaveis-setor/:id', requireManagerOrAdmin"), true);
  assert.equal(serverSrc.includes("app.delete('/api/responsaveis-setor/:id', requireManagerOrAdmin"), true);

  // Logs de auditoria em ações críticas e transação em encaminhar acolhimento
  assert.equal(serverSrc.includes("acao: 'DESISTENCIA'"), true);
  assert.equal(serverSrc.includes("acao: 'RESET_DIARIO'"), true);
  assert.equal(serverSrc.includes("acao: 'EXCLUIR_PACIENTE'"), true);
  assert.equal(serverSrc.includes("acao: 'EXCLUIR_HISTORICO'"), true);
  const idxEnc = serverSrc.indexOf("app.put('/api/acolhimento/:id/encaminhar'");
  const encSlice = serverSrc.slice(idxEnc, idxEnc + 1200);
  assert.equal(encSlice.includes("await client.query('BEGIN')"), true);
  assert.equal(encSlice.includes('FOR UPDATE'), true);

  // Limpeza automática LGPD (7 dias para CPF/CNS/queixas em call_history)
  assert.equal(histSrc.includes('SET cpf = NULL,'), true);
  assert.equal(histSrc.includes("INTERVAL '7 days'"), true);
});

test('Mutirão Dinâmico: filtra profissionais só-mutirão (Renata Célia) na semana e libera no sábado/mutirão', () => {
  const fnSlice = extractSlice(
    appSrc,
    'function normalizarSetorProfissionalFront(',
    'function atualizarSelectPreservandoValor('
  );
  const ctx = {
    _PROFISSIONAIS_FALLBACK: {
      'Médico': ['Dr. Israel Christian'],
      'Enfermagem': ['Mariana Vaz', 'Jorge Marcio', 'Lucelia de Abreu', 'Renata Célia'],
      'Odontologia': ['Dra. Juliana Cavalcante'],
      'Téc. Enfermagem': ['Viviane', 'Vilma', 'Fernando']
    },
    isContextoMutiraoAtivoFront: () => false
  };
  vm.runInNewContext(fnSlice, ctx);

  const lista = [
    { nome: 'Mariana Vaz', setor: 'Enfermagem', regime: 'fixo', ativo: true },
    { nome: 'Jorge Marcio', setor: 'Enfermagem', regime: 'fixo', ativo: true },
    { nome: 'Renata Célia', setor: 'Enfermagem', regime: 'mutirao', ativo: true },
    { nome: 'Dra. Substituta', setor: 'Médico', regime: 'substituto', ativo: true },
    { nome: 'Prof Inativo', setor: 'Médico', regime: 'fixo', ativo: false }
  ];

  // Dia normal de semana: Renata Célia não polui a fila, mas aparece nos selects gerais/agendamento
  const resSemana = JSON.parse(JSON.stringify(ctx.filtrarListaProfissionaisAtivos(lista, false)));
  assert.deepEqual(resSemana.porSetorAtendimento['Enfermagem'], ['Mariana Vaz', 'Jorge Marcio']);
  assert.equal(resSemana.porSetorTodosAtivos['Enfermagem'].includes('Renata Célia'), true);
  assert.equal(resSemana.porSetorAtendimento['Médico'].includes('Dra. Substituta'), true);
  assert.equal(resSemana.porSetorTodosAtivos['Médico'].includes('Prof Inativo'), false);

  // Sábado / Mutirão Ativo: Renata Célia aparece automaticamente nas filas
  const resMutirao = JSON.parse(JSON.stringify(ctx.filtrarListaProfissionaisAtivos(lista, true)));
  assert.deepEqual(resMutirao.porSetorAtendimento['Enfermagem'], ['Mariana Vaz', 'Jorge Marcio', 'Renata Célia']);

  // UI e modal presentes no index.html
  assert.equal(indexHtml.includes('id="modal-equipe-mutirao"'), true);
  assert.equal(indexHtml.includes('abrirModalEquipeMutirao()'), true);
});

test('Separação por Aba/Setor: enfermeiros, dentista e técnicos não vazam para a aba Médico mesmo com legado no banco', () => {
  const serverHelpers = extractSlice(
    serverSrc,
    'const SETORES_PROFISSIONAIS_PERMITIDOS =',
    '// Create tables on startup'
  );
  const sCtx = {};
  vm.runInNewContext(serverHelpers, sCtx);

  const appSlice = extractSlice(
    appSrc,
    'function normalizarSetorProfissionalFront(',
    'function atualizarSelectPreservandoValor('
  );
  const fCtx = {
    _PROFISSIONAIS_FALLBACK: {
      'Médico': ['Dr. Israel Christian', 'Dr. Joene Halan', 'Dra. Mirela Mota'],
      'Enfermagem': ['Mariana Vaz', 'Jorge Marcio', 'Lucelia de Abreu', 'Renata Célia'],
      'Odontologia': ['Dra. Juliana Cavalcante'],
      'Téc. Enfermagem': ['Viviane', 'Vilma', 'Fernando']
    },
    isContextoMutiraoAtivoFront: () => true
  };
  vm.runInNewContext(appSlice, fCtx);

  const linhasContaminadas = [
    { nome: 'Dr. Israel Christian', profissao: 'Médico – Estratégia Saúde da Família', setor: 'Médico', regime: 'fixo', ativo: true },
    { nome: 'Dr. Joene Halan', profissao: 'Médico – Estratégia Saúde da Família', setor: 'Médico', regime: 'fixo', ativo: true },
    { nome: 'Dra. Mirela Mota', profissao: 'Clínica Geral – Médica da Estratégia Saúde da Família', setor: 'Médico', regime: 'fixo', ativo: true },
    { nome: 'Mariana Vaz', profissao: 'Enfermeira – Estratégia Saúde da Família', setor: 'Médico', regime: 'fixo', ativo: true },
    { nome: 'Jorge Marcio', profissao: 'Enfermeiro – Estratégia Saúde da Família', setor: 'Médico', regime: 'fixo', ativo: true },
    { nome: 'Lucelia de Abreu', profissao: 'Enfermeira – Estratégia Saúde da Família', setor: 'Médico', regime: 'fixo', ativo: true },
    { nome: 'Renata Célia', profissao: 'Enfermeira – Estratégia Saúde da Família', setor: 'Médico', regime: 'mutirao', ativo: true },
    { nome: 'Dra. Juliana Cavalcante', profissao: 'Cirurgiã-Dentista – Estratégia Saúde da Família', setor: 'Médico', regime: 'fixo', ativo: true },
    { nome: 'Viviane', profissao: 'Técnica de Enfermagem', setor: 'Médico', regime: 'fixo', ativo: true },
    { nome: 'Vilma', profissao: 'Técnica de Enfermagem', setor: 'Médico', regime: 'fixo', ativo: true },
    { nome: 'Fernando', profissao: 'Técnico de Enfermagem', setor: 'Médico', regime: 'fixo', ativo: true }
  ];

  // Backend corrige todos os registros contaminados em GET /api/profissionais
  const corrigidosBackend = JSON.parse(JSON.stringify(linhasContaminadas.map(sCtx.corrigirSetorProfissionalRegistro)));
  assert.deepEqual(
    corrigidosBackend.filter(r => r.setor === 'Médico').map(r => r.nome),
    ['Dr. Israel Christian', 'Dr. Joene Halan', 'Dra. Mirela Mota']
  );
  assert.deepEqual(
    corrigidosBackend.filter(r => r.setor === 'Enfermagem').map(r => r.nome),
    ['Mariana Vaz', 'Jorge Marcio', 'Lucelia de Abreu', 'Renata Célia']
  );
  assert.deepEqual(
    corrigidosBackend.filter(r => r.setor === 'Odontologia').map(r => r.nome),
    ['Dra. Juliana Cavalcante']
  );
  assert.deepEqual(
    corrigidosBackend.filter(r => r.setor === 'Téc. Enfermagem').map(r => r.nome),
    ['Viviane', 'Vilma', 'Fernando']
  );

  // Frontend também impede vazamento para a aba Médico
  const agrupado = JSON.parse(JSON.stringify(fCtx.filtrarListaProfissionaisAtivos(linhasContaminadas, true)));
  assert.deepEqual(agrupado.porSetorAtendimento['Médico'], ['Dr. Israel Christian', 'Dr. Joene Halan', 'Dra. Mirela Mota']);
  assert.deepEqual(agrupado.porSetorAtendimento['Enfermagem'], ['Mariana Vaz', 'Jorge Marcio', 'Lucelia de Abreu', 'Renata Célia']);
  assert.deepEqual(agrupado.porSetorAtendimento['Odontologia'], ['Dra. Juliana Cavalcante']);
  assert.deepEqual(agrupado.porSetorAtendimento['Téc. Enfermagem'], ['Viviane', 'Vilma', 'Fernando']);

  // Versão do schema incrementada para rodar reparo no banco em produção
  assert.equal(serverSrc.includes("const DB_SCHEMA_VERSION = '2026-11-26-fix-setor-profissionais-v2';"), true);
  assert.equal(serverSrc.includes('ALTER TABLE profissionais_cadastro ADD COLUMN IF NOT EXISTS setor TEXT`'), true);
});

test('Contingência Offline: ofusca espelho local, remove dados clínicos (LGPD), limpa no logout e gera folha imprimível', () => {
  const slice = extractSlice(
    appSrc,
    '// --- Contingência Offline LGPD',
    'async function sincronizarFilaOfflinePendente'
  ) + '\n' + extractSlice(
    appSrc,
    'function limparEspelhoContingenciaLogout(',
    'function renderModalContingenciaOffline('
  ) + '\n' + extractSlice(
    appSrc,
    'function gerarCorpoFolhaContingencia(',
    'document.addEventListener(\'DOMContentLoaded\''
  );

  const localStore = new Map();
  const sessStore = new Map();
  let mockQueues = {
    'Médico': [
      {
        id: 101,
        nome: 'Maria das Dores',
        setor: 'Médico',
        profissional: 'Dr. Israel Christian',
        prioridade: 'prioritario',
        tipo_prioridade: '9. Idoso 60+',
        nivel_prioridade: 2,
        horario: '09:15',
        cpf: '123.456.789-00',
        cartao_sus: '700000000000001',
        queixa: 'Dor torácica intensa',
        exames_coleta: { exames: ['GLI'] }
      }
    ],
    'Enfermagem': []
  };

  const ctx = {
    document: { getElementById: () => null },
    SETORES: ['Médico', 'Enfermagem'],
    queues: mockQueues,
    acolhimentoFluxo: { recepcao: [], primeira_escuta: [], segunda_escuta: [] },
    currentCalling: {},
    localStorage: {
      getItem: k => (localStore.has(k) ? localStore.get(k) : null),
      setItem: (k, v) => localStore.set(k, String(v)),
      removeItem: k => localStore.delete(k)
    },
    sessionStorage: {
      getItem: k => (sessStore.has(k) ? sessStore.get(k) : null),
      setItem: (k, v) => sessStore.set(k, String(v)),
      removeItem: k => sessStore.delete(k)
    },
    getDataHojeRecife: () => '2026-11-25',
    escapeText: (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    updateAll: () => {},
    renderAcolhimentoFluxo: () => {},
    showToast: () => {},
    TextEncoder,
    TextDecoder,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    Date,
    Math
  };
  vm.runInNewContext(slice, ctx);

  // 1. Espelho criptografado/ofuscado não salva texto claro nem campos clínicos LGPD
  ctx.salvarEspelhoFilaContingencia();
  const cipher = localStore.get('usf_contingencia_espelho_v1');
  assert.ok(cipher && cipher.length > 10);
  assert.equal(cipher.includes('Maria das Dores'), false, 'Nome não deve ficar em texto claro no localStorage');
  assert.equal(cipher.includes('123.456.789-00'), false);

  const lido = ctx.lerEspelhoFilaContingencia();
  assert.equal(lido.queues['Médico'].length, 1);
  const pacEspelho = lido.queues['Médico'][0];
  assert.equal(pacEspelho.nome, 'Maria das Dores');
  assert.equal(pacEspelho.cpf, undefined, 'CPF deve ser removido do espelho LGPD');
  assert.equal(pacEspelho.cartao_sus, undefined, 'CNS deve ser removido do espelho LGPD');
  assert.equal(pacEspelho.queixa, undefined, 'Queixa clínica deve ser removida do espelho LGPD');
  assert.equal(pacEspelho.exames_coleta, undefined, 'Exames devem ser removidos do espelho LGPD');

  // 2. Enfileiramento offline + restauração em queda de internet
  ctx.enfileirarPacienteOffline({
    nome: 'José Pereira',
    setor: 'Enfermagem',
    profissional: 'Renata Célia',
    prioridade: 'geral',
    client_request_id: 'req_offline_teste_1'
  }, 'Enfermagem');
  assert.equal(ctx.queues['Enfermagem'].length, 1);
  assert.equal(ctx.queues['Enfermagem'][0].offline_pendente, true);

  // 3. Folha impressa de contingência contém pacientes na ordem + campos de marcação
  const html = ctx.gerarHtmlFolhaContingencia({ queues: ctx.queues });
  assert.equal(html.includes('Maria das Dores'), true);
  assert.equal(html.includes('José Pereira [OFFLINE]'), true);
  assert.equal(html.includes('Dr. Israel Christian'), true);
  assert.equal(html.includes('Renata Célia'), true);
  assert.equal(html.includes('Dor torácica'), false, 'Folha impressa de fila não expõe queixa clínica');

  // 4. Logout apaga espelho, outbox e chave de sessão
  ctx.limparEspelhoContingenciaLogout(true);
  assert.equal(localStore.has('usf_contingencia_espelho_v1'), false);
  assert.equal(localStore.has('usf_contingencia_outbox_v1'), false);
  assert.equal(sessStore.has('usf_contingencia_k1'), false);

  // 5. Botões e modal no index.html
  assert.equal(indexHtml.includes('id="modal-contingencia-offline"'), true);
  assert.equal(indexHtml.includes('imprimirFolhaContingenciaFila()'), true);
  assert.equal(indexHtml.includes('id="contingencia-offline-badge"'), true);
});

test('Fase 1 (#11): sincronizarFilaOfflinePendente preserva cadastro offline em HTTP 400, evita loop automático e restaura na Recepção', async () => {
  const slice = extractSlice(
    appSrc,
    '// --- Contingência Offline LGPD',
    'function limparEspelhoContingenciaLogout('
  ) + '\n' + extractSlice(
    appSrc,
    'function encontrarIndiceOutbox(',
    'function removerItemOutboxOffline('
  );

  const localStore = new Map();
  const sessStore = new Map();
  const elements = {
    'input-nome': { value: '', focus() {} },
    'input-idade': { value: '' },
    'input-setor': { value: '' },
    'input-tipo-atendimento': { value: '' },
    'input-profissional': { value: '' },
    'input-prioridade': { value: 'geral' },
    'input-tipo-prioridade': { value: '' },
    'input-equipe-paciente': { value: '' },
    'input-motivo-primeira-escuta': { value: '' },
    'input-horario-marcado': { value: '' },
    'contingencia-offline-badge': { textContent: '', style: { display: 'none', background: '' }, title: '' }
  };
  const toasts = [];
  const fetchCalls = [];
  let loadQueuesCount = 0;

  const ctx = {
    API_URL: '/api',
    navigator: { onLine: true },
    document: { getElementById: (id) => elements[id] || null },
    SETORES: ['Médico', 'Enfermagem'],
    queues: { 'Médico': [], 'Enfermagem': [] },
    acolhimentoFluxo: { recepcao: [], primeira_escuta: [], segunda_escuta: [] },
    currentCalling: {},
    localStorage: {
      getItem: k => (localStore.has(k) ? localStore.get(k) : null),
      setItem: (k, v) => localStore.set(k, String(v)),
      removeItem: k => localStore.delete(k)
    },
    sessionStorage: {
      getItem: k => (sessStore.has(k) ? sessStore.get(k) : null),
      setItem: (k, v) => sessStore.set(k, String(v)),
      removeItem: k => sessStore.delete(k)
    },
    getDataHojeRecife: () => '2026-12-12',
    escapeText: (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    updateAll: () => {},
    renderAcolhimentoFluxo: () => {},
    toggleTipoAtendimento: () => {},
    togglePrioridadeDetalhes: () => {},
    setCondicoesCheckboxes: () => {},
    fecharModalContingenciaOffline: () => {},
    showScreen: () => {},
    loadQueues: async () => { loadQueuesCount++; },
    showToast: (msg, err) => toasts.push({ msg, err: Boolean(err) }),
    fetch: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      fetchCalls.push(body);
      if (body.client_request_id === 'req_invalido_400') {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: 'Idade inválida no servidor' })
        };
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ id: 99, ...body })
      };
    },
    TextEncoder,
    TextDecoder,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    Date,
    Math
  };
  vm.runInNewContext(slice, ctx);

  ctx.enfileirarPacienteOffline({
    nome: 'Paciente Com Erro 400',
    setor: 'Médico',
    profissional: 'Dr. Israel Christian',
    prioridade: 'geral',
    idade: 150,
    motivo_primeira_escuta: 'Dor lombar',
    client_request_id: 'req_invalido_400'
  }, 'Médico');
  ctx.enfileirarPacienteOffline({
    nome: 'Paciente Válido Offline',
    setor: 'Enfermagem',
    profissional: 'Mariana Vaz',
    prioridade: 'geral',
    client_request_id: 'req_valido_201'
  }, 'Enfermagem');

  // 1. Primeira sincronização automática: válido sobe e inválido fica salvo com erroValidacao (nunca descartado!)
  const res1 = await ctx.sincronizarFilaOfflinePendente(false);
  assert.equal(res1.synced, 1);
  assert.equal(res1.rejected, 1);
  assert.equal(res1.remaining, 1);
  assert.equal(loadQueuesCount, 1);

  const restantes1 = ctx.lerOutboxOffline();
  assert.equal(restantes1.length, 1);
  assert.equal(restantes1[0].payload.client_request_id, 'req_invalido_400');
  assert.equal(restantes1[0].erroValidacao, true);
  assert.equal(restantes1[0].ultimoStatusHttp, 400);
  assert.equal(restantes1[0].ultimoErro, 'Idade inválida no servidor');
  assert.equal(elements['contingencia-offline-badge'].textContent, '1!');
  assert.equal(elements['contingencia-offline-badge'].style.background, '#dc2626');
  assert.equal(toasts.some(t => t.err && t.msg.includes('recusado(s)')), true);

  // 2. Segunda sincronização automática NÃO reenvia item já recusado (evita loop contra o servidor)
  const callsBeforeAuto = fetchCalls.length;
  const res2 = await ctx.sincronizarFilaOfflinePendente(false);
  assert.equal(fetchCalls.length, callsBeforeAuto);
  assert.equal(res2.skippedValidation, 1);
  assert.equal(res2.remaining, 1);

  // 3. Sincronização manual tenta novamente quando o operador clicar no botão
  const res3 = await ctx.sincronizarFilaOfflinePendente(true);
  assert.equal(fetchCalls.length, callsBeforeAuto + 1);
  assert.equal(res3.rejected, 1);
  assert.equal(ctx.lerOutboxOffline().length, 1);

  // 4. Restaurar na Recepção carrega os campos para correção e só então remove da fila offline
  const okRestore = ctx.restaurarItemOutboxNaRecepcao('req_invalido_400', 0);
  assert.equal(okRestore, true);
  assert.equal(elements['input-nome'].value, 'Paciente Com Erro 400');
  assert.equal(elements['input-setor'].value, 'Médico');
  assert.equal(elements['input-idade'].value, '150');
  assert.equal(elements['input-motivo-primeira-escuta'].value, 'Dor lombar');
  assert.equal(ctx.lerOutboxOffline().length, 0);
});

test('Fase 1 (#1 Frontend): callNext, callNextMulti e addPatient bloqueiam duplo clique em rede lenta (> 3s) e preservam client_request_id em retry', async () => {
  const sliceAddCall = extractSlice(appSrc, '// ====== ADD PATIENT ======', '// ====== REMOVE PATIENT ======');

  let nextTimerId = 1;
  const scheduledTimers = new Map();
  const fetchCalls = [];
  let pendingFetchResolvers = [];
  let fetchMode = 'manual'; // 'manual' | 'ok' | 'fail500'
  let reqSeq = 0;

  const elements = {
    'input-nome': { value: 'Maria da Silva', focus: () => {} },
    'input-idade': { value: '45' },
    'input-setor': { value: 'Téc. Enfermagem' },
    'input-prioridade': { value: 'geral' },
    'input-tipo-prioridade': { value: '' },
    'input-tipo-atendimento': { value: 'Coleta' },
    'input-profissional': { value: 'Viviane' },
    'input-equipe-paciente': { value: 'ESF 1' },
    'input-motivo-primeira-escuta': { value: '' },
    'input-horario-marcado': { value: '' },
    'consultorio-medico': { value: '1' },
    'profissional-medico': { value: 'Dr. Israel Christian' },
    'consultorio-tec_enfermagem': { value: 'Sala de Procedimentos' },
    'profissional-tec_enfermagem': { value: 'Viviane' }
  };

  const btnChamarMedico = { disabled: false, innerHTML: '📢 Chamar Próximo' };
  const btnMultiFarmacia = { disabled: false, innerHTML: '📢 Chamar 3 Próximos' };
  const btnCadastrarRec = { disabled: false, innerHTML: '➕ Cadastrar e Enviar para a Fila' };
  const heroBtnsFarmacia = [
    { disabled: false, innerHTML: '📢 Chamar Próximo' },
    btnMultiFarmacia
  ];

  const ctx = {
    API_URL: 'http://localhost:3000/api',
    SETORES_HORARIO_MARCADO: ['Médico', 'Odontologia', 'Enfermagem'],
    SECTOR_CONFIG: {
      'Médico': { key: 'medico', profissionais: ['Dr. Israel Christian'] },
      'Farmácia': { key: 'farmacia' },
      'Téc. Enfermagem': { key: 'tec_enfermagem', profissionais: ['Viviane', 'Vilma'] }
    },
    sectorFilters: {},
    acolhimentoFilter: 'todos',
    audioUnlocked: true,
    lastSpokenCallId: 10,
    _pendingUserCallSpeakUntil: 0,
    _examesColetaRecepcao: null,
    navigator: { onLine: true },
    window: { _previaReceitaPendente: null },
    document: {
      getElementById: id => elements[id] || null,
      querySelectorAll: sel => {
        if (sel.includes('#screen-recepcao')) return [btnCadastrarRec];
        if (sel.includes('#screen-farmacia')) return heroBtnsFarmacia;
        if (sel.includes('#screen-medico')) return [btnChamarMedico];
        return [];
      }
    },
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      scheduledTimers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: id => scheduledTimers.delete(id),
    gerarClientRequestId: () => `req_fix_${++reqSeq}`,
    getCondicoesFromContainer: () => '',
    togglePrioridadeDetalhes: () => {},
    toggleTipoAtendimento: () => {},
    atualizarResumoTubosBox: () => {},
    unlockAudio: () => {},
    showToast: () => {},
    mostrarBannerPosCadastroAlumia: () => {},
    limparPreviaReceitaPendente: () => {},
    loadQueues: async () => {},
    loadAcolhimentoFluxo: async () => {},
    loadCurrentCalling: async () => {},
    loadHistory: async () => {},
    registrarSucessoRede: () => {},
    registrarFalhaRede: () => {},
    isErroDeRede: () => false,
    atualizarStatusConexao: () => {},
    fetch: (url, opts) => {
      const parsed = opts?.body ? JSON.parse(opts.body) : null;
      fetchCalls.push({ url, method: opts?.method || 'GET', body: parsed });
      if (fetchMode === 'ok') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ id: 99, nome: 'Maria', prioridade: 'geral', nivel_prioridade: 3 })
        });
      }
      if (fetchMode === 'fail500') {
        return Promise.resolve({
          ok: false,
          status: 500,
          json: async () => ({ error: 'Erro temporário no servidor' })
        });
      }
      return new Promise(resolve => pendingFetchResolvers.push(resolve));
    },
    Promise,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    JSON,
    Error,
    console
  };

  vm.createContext(ctx);
  vm.runInContext(
    `${sliceAddCall}\nthis.addPatient = addPatient; this.callNext = callNext; this.callNextMulti = callNextMulti;`,
    ctx
  );

  // 1. Duplo/triplo clique em callNext sob rede lenta (> 3s): botão NÃO reabilita antes da resposta real
  fetchMode = 'manual';
  const pCall1 = ctx.callNext('Médico', btnChamarMedico);
  const pCall2 = ctx.callNext('Médico', btnChamarMedico);
  const pCall3 = ctx.callNext('Médico', btnChamarMedico);
  assert.equal(fetchCalls.length, 1);
  assert.equal(btnChamarMedico.disabled, true);
  // Mesmo sem nenhum timer de destravamento precoce (antes era 2500ms fixo), segue bloqueado
  assert.equal(scheduledTimers.size, 0);
  pendingFetchResolvers.shift()({ ok: true, status: 200, json: async () => ({ id: 1 }) });
  assert.equal(await pCall1, true);
  assert.equal(await pCall2, false);
  assert.equal(await pCall3, false);
  // Cooldown pós-resposta (400ms) só roda depois do servidor responder
  assert.equal(scheduledTimers.size, 1);
  Array.from(scheduledTimers.values())[0].fn();
  scheduledTimers.clear();
  assert.equal(btnChamarMedico.disabled, false);

  // 2. callNextMulti em Farmácia envia multi_batch=true e bloqueia cliques paralelos até concluir os 3
  fetchCalls.length = 0;
  fetchMode = 'ok';
  const pMulti1 = ctx.callNextMulti('Farmácia', btnMultiFarmacia, 3);
  const pMulti2 = ctx.callNextMulti('Farmácia', btnMultiFarmacia, 3);
  await Promise.resolve();
  assert.equal(btnMultiFarmacia.disabled, true);
  // Dispara os 2 delays de 800ms entre chamadas
  for (let step = 0; step < 3; step++) {
    await Promise.resolve();
    const timersNow = Array.from(scheduledTimers.entries());
    for (const [id, t] of timersNow) {
      scheduledTimers.delete(id);
      t.fn();
    }
    await new Promise(r => setImmediate(r));
  }
  await Promise.all([pMulti1, pMulti2]);
  assert.equal(fetchCalls.length, 3);
  assert.equal(fetchCalls.every(c => c.body && c.body.multi_batch === true), true);
  assert.equal(btnMultiFarmacia.disabled, false);

  // 3. Triplo disparo simultâneo em addPatient + retry após erro 500 preserva exatamente o mesmo client_request_id
  fetchCalls.length = 0;
  pendingFetchResolvers = [];
  fetchMode = 'manual';
  const pAdd1 = ctx.addPatient(btnCadastrarRec);
  const pAdd2 = ctx.addPatient(btnCadastrarRec);
  const pAdd3 = ctx.addPatient(btnCadastrarRec);
  assert.equal(fetchCalls.length, 1);
  assert.equal(btnCadastrarRec.disabled, true);
  const firstClientReqId = fetchCalls[0].body.client_request_id;
  assert.ok(firstClientReqId);
  // Simula HTTP 500 -> usuário clica de novo -> precisa enviar o MESMO client_request_id
  pendingFetchResolvers.shift()({ ok: false, status: 500, json: async () => ({ error: 'Falha transitória' }) });
  await Promise.all([pAdd1, pAdd2, pAdd3]);
  assert.equal(btnCadastrarRec.disabled, false);

  fetchMode = 'ok';
  await ctx.addPatient(btnCadastrarRec);
  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[1].body.client_request_id, firstClientReqId);
});

test('Fase 1 (#1 Backend Concorrência & 7 Setores): POST /api/call-next e POST /api/patients impedem duplicidade simultânea, isolam Téc. Enfermagem e não prendem chamado no Acolhimento', async () => {
  const idxPatients = serverSrc.indexOf("app.post('/api/patients', async (req, res) =>");
  const idxPatientsEnd = serverSrc.indexOf("app.get('/api/patients/:id/status'");
  const patientsRouteCode = serverSrc.slice(idxPatients, idxPatientsEnd);

  const idxCallNext = serverSrc.indexOf('const _recentCallNextByReqId = new Map();');
  const idxCallNextEnd = serverSrc.indexOf("// POST /api/patients/:id/rechamar");
  const callNextRouteCode = serverSrc.slice(idxCallNext, idxCallNextEnd);

  const idxRechamar = serverSrc.indexOf("app.post('/api/patients/:id/rechamar'");
  const idxRechamarEnd = serverSrc.indexOf("// ====== MELHORIA G:");
  const rechamarRouteCode = serverSrc.slice(idxRechamar, idxRechamarEnd);

  let nextPatientId = 1;
  let nextHistoryId = 1;
  const dbPatients = [];
  const dbHistory = [];
  const dbPriorityLog = [];
  const activeAdvisoryLocks = new Map(); // lockKey -> queue of resolvers
  let nowClockMs = Date.now();

  const waitTick = (ms = 8) => new Promise(r => setTimeout(r, ms));

  function acquireLock(txLocks, lockKey) {
    if (txLocks.has(lockKey)) return Promise.resolve();
    const state = activeAdvisoryLocks.get(lockKey);
    if (!state) {
      activeAdvisoryLocks.set(lockKey, []);
      txLocks.add(lockKey);
      return Promise.resolve();
    }
    return new Promise(resolve => {
      state.push(() => {
        txLocks.add(lockKey);
        resolve();
      });
    });
  }

  function releaseTxLocks(txLocks) {
    for (const lockKey of txLocks) {
      const queue = activeAdvisoryLocks.get(lockKey);
      if (queue && queue.length > 0) {
        const nextFn = queue.shift();
        nextFn();
      } else {
        activeAdvisoryLocks.delete(lockKey);
      }
    }
    txLocks.clear();
  }

  async function execSql(sql, params = [], txLocks = null) {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') {
      if ((s === 'COMMIT' || s === 'ROLLBACK') && txLocks) releaseTxLocks(txLocks);
      return { rows: [] };
    }
    if (s.startsWith('SELECT pg_advisory_xact_lock')) {
      const ns = s.includes('add_patient_dedup') ? 'add_patient_dedup' : 'call_next_caller';
      await acquireLock(txLocks, `${ns}:${params[0]}`);
      await waitTick(10);
      return { rows: [] };
    }
    if (s.startsWith('SELECT * FROM patients WHERE client_request_id = $1')) {
      return { rows: dbPatients.filter(p => p.client_request_id === params[0]).slice(0, 1) };
    }
    if (s.includes("AND created_at >= NOW() - INTERVAL '10 seconds'")) {
      const [setor, nome, prof, etapa] = params;
      const found = dbPatients.filter(p =>
        p.setor === setor &&
        p.nome.trim().toLowerCase() === String(nome).trim().toLowerCase() &&
        (p.profissional || '') === (prof || '') &&
        (p.etapa_fluxo || 'recepcao') === etapa &&
        (p.status === 'aguardando' || p.status === 'chamado') &&
        (nowClockMs - p.created_at_ms) <= 10000
      );
      return { rows: found.slice(-1) };
    }
    if (s.startsWith('INSERT INTO patients (')) {
      await waitTick(8);
      const clientReqId = params[20];
      if (clientReqId && dbPatients.some(p => p.client_request_id === clientReqId)) {
        const err = new Error('duplicate key');
        err.code = '23505';
        throw err;
      }
      const row = {
        id: nextPatientId++,
        nome: params[0],
        setor: params[1],
        horario: params[2],
        status: params[3],
        prioridade: params[4],
        tipo_prioridade: params[5],
        tipo_atendimento: params[6],
        profissional: params[7],
        condicoes_especiais: params[8],
        etapa_fluxo: params[9],
        idade: params[10],
        nivel_prioridade: params[11],
        equipe_paciente: params[12],
        motivo_primeira_escuta: params[13],
        queixa: params[14],
        setor_destino: params[15],
        profissional_destino: params[16],
        horario_marcado: params[17],
        ordem_prioridade_odonto: params[18],
        exames_coleta: params[19],
        client_request_id: clientReqId,
        medico: null,
        consultorio: null,
        ausente_temporario: false,
        chamado_em_ms: null,
        created_at: new Date(nowClockMs),
        created_at_ms: nowClockMs,
        sort_order: null
      };
      dbPatients.push(row);
      return { rows: [row] };
    }
    if (s.includes("chamado_em >= NOW() - INTERVAL '2500 milliseconds'")) {
      const setor = params[0];
      let matches = dbPatients.filter(p =>
        p.setor === setor &&
        p.status === 'chamado' &&
        p.chamado_em_ms !== null &&
        (nowClockMs - p.chamado_em_ms) <= 2500
      );
      if (s.includes('profissional = $2')) {
        matches = matches.filter(p => p.profissional === params[1] || !p.profissional);
      } else if (s.includes('consultorio = $2')) {
        matches = matches.filter(p => p.consultorio === params[1] || !p.consultorio);
      } else if (s.includes('etapa_fluxo = $2')) {
        matches = matches.filter(p => p.etapa_fluxo === params[1] || !p.etapa_fluxo);
      }
      return { rows: matches.slice(-1) };
    }
    if (s.includes('FROM patients WHERE') && s.includes('FOR UPDATE SKIP LOCKED')) {
      await waitTick(10);
      const setor = params[0];
      let idxP = 1;
      let filtroProf = null;
      let filtroEtapa = null;
      if (s.includes('profissional = $')) {
        filtroProf = params[idxP++];
      }
      if (s.includes('etapa_fluxo = $')) {
        filtroEtapa = params[idxP++];
      }
      const candidates = dbPatients
        .filter(p => {
          if (p.setor !== setor || p.status !== 'aguardando' || p.ausente_temporario) return false;
          if (filtroProf && p.profissional && p.profissional !== filtroProf) return false;
          if (filtroEtapa && p.etapa_fluxo !== filtroEtapa) return false;
          if (s.includes('sort_order IS NOT NULL') && p.sort_order == null) return false;
          if (s.includes('99 <= $') && (p.ordem_prioridade_odonto || 99) > Number(params[params.length - 1])) return false;
          if (s.includes('>= $') && 1 < Number(params[params.length - 1])) return false;
          if (s.includes('IN (1, 2)') && !['1', '2'].includes(String(p.nivel_prioridade || 3))) return false;
          return true;
        })
        .map(p => ({ ...p, espera_calc_min: 1 }));
      return { rows: candidates.slice(0, 1) };
    }
    if (s.startsWith("UPDATE patients SET status = 'chamado'")) {
      const [id, medico, consultorio, prof] = params;
      const p = dbPatients.find(x => x.id === Number(id));
      if (p) {
        p.status = 'chamado';
        p.medico = medico;
        p.consultorio = consultorio;
        p.profissional = prof;
        p.chamado_em_ms = nowClockMs;
        p.sort_order = null;
      }
      return { rows: p ? [p] : [] };
    }
    if (s.startsWith("UPDATE patients SET status = 'atendido'")) {
      const setor = params[0];
      const excludeId = Number(params[1]);
      const third = params[2];
      const closed = [];
      for (const p of dbPatients) {
        if (p.setor !== setor || p.status !== 'chamado' || p.id === excludeId) continue;
        if (s.includes('AND (profissional = $3') && p.profissional && p.profissional !== third) continue;
        if (s.includes('AND (consultorio = $3') && p.consultorio && p.consultorio !== third) continue;
        if (s.includes('AND (etapa_fluxo = $3') && p.etapa_fluxo && p.etapa_fluxo !== third) continue;
        p.status = 'atendido';
        closed.push({ id: p.id });
      }
      return { rows: closed };
    }
    if (s.startsWith('SELECT * FROM patients WHERE id = $1')) {
      const p = dbPatients.find(x => x.id === Number(params[0]));
      return { rows: p ? [{ ...p }] : [] };
    }
    if (s.includes("SELECT id FROM call_history WHERE patient_id = $1 AND created_at >= NOW() - INTERVAL '2 seconds'")) {
      const pid = Number(params[0]);
      const found = dbHistory.filter(h => h.patient_id === pid && (nowClockMs - h.created_at_ms) <= 2000);
      return { rows: found.slice(0, 1) };
    }
    if (s.startsWith('UPDATE patients SET status = CASE WHEN')) {
      const p = dbPatients.find(x => x.id === Number(params[0]));
      return { rows: p ? [p] : [] };
    }
    if (s.startsWith('INSERT INTO call_history')) {
      const h = { id: nextHistoryId++, patient_id: Number(params[0]), nome: params[1], setor: params[2], created_at_ms: nowClockMs };
      dbHistory.push(h);
      return { rows: [h] };
    }
    if (s.startsWith('INSERT INTO log_prioridade')) {
      dbPriorityLog.push({ paciente_id: params[0], setor: params[1] });
      return { rows: [] };
    }
    return { rows: [] };
  }

  const fakePool = {
    query: (sql, params) => execSql(sql, params, null),
    connect: async () => {
      const txLocks = new Set();
      return {
        query: (sql, params) => execSql(sql, params, txLocks),
        release: () => releaseTxLocks(txLocks)
      };
    }
  };

  const routes = {};
  const fakeApp = {
    post: (routePath, handler) => { routes[routePath] = handler; }
  };

  const routeCtx = {
    app: fakeApp,
    pool: fakePool,
    io: { emit: () => {} },
    SETORES: ['Acolhimento', 'Farmácia', 'Regulação', 'Médico', 'Enfermagem', 'Odontologia', 'Téc. Enfermagem'],
    SETORES_HORARIO_MARCADO: ['Médico', 'Odontologia', 'Enfermagem'],
    CONFIG_PRIORIDADE: { PROPORCAO_PRIORITARIOS: 99, LIMITE_ESPERA_NORMAL_MIN: 999, SUPERPRIORIDADE_MAX_RANK: 4 },
    SQL_ORDEM_FILA: 'created_at ASC',
    SQL_NIVEL_EFETIVO: '3',
    SQL_ODONTO_PRIO_RANK: '99',
    garantirColunasEscuta: async () => {},
    normalizarPayloadExamesColeta: () => null,
    calcularNivelPrioridade: () => ({ prioridade: 'geral', tipo_prioridade: null, nivel: 3, idade: 30 }),
    calcularOrdemPrioridadeOdonto: () => ({ prioridade: 'geral', tipo_prioridade: null, nivel: 3, ordem_prioridade_odonto: 99 }),
    normalizarHorarioMarcado: () => null,
    reordenarFilaSetor: async () => {},
    salvarPreviaReceita: async () => null,
    anexarBuscaAtivaDetalhes: async rows => rows,
    fecharAtendimentoAnteriorNoHistorico: async () => {},
    obterUsuarioDispositivo: async () => 'PC Teste',
    sanitizarPacientePublico: p => p,
    Map,
    Set,
    Date,
    Number,
    String,
    Boolean,
    JSON,
    Promise,
    Error,
    setTimeout,
    console
  };

  vm.createContext(routeCtx);
  vm.runInContext(`${patientsRouteCode}\n${callNextRouteCode}\n${rechamarRouteCode}`, routeCtx);

  function invokeRoute(routeKey, { params = {}, body = {} }) {
    return new Promise((resolve, reject) => {
      let statusCode = 200;
      const req = { params, body, headers: {} };
      const res = {
        status(code) { statusCode = code; return this; },
        json(payload) { resolve({ status: statusCode, body: payload }); }
      };
      Promise.resolve(routes[routeKey](req, res)).catch(reject);
    });
  }

  // 1. Duplo cadastro simultâneo (Promise.all) mesmo com client_request_id diferentes -> cria só 1 registro!
  const [cad1, cad2] = await Promise.all([
    invokeRoute('/api/patients', {
      body: { nome: 'Maria Oliveira', setor: 'Médico', profissional: 'Dr. Israel Christian', client_request_id: 'req_a' }
    }),
    invokeRoute('/api/patients', {
      body: { nome: 'Maria Oliveira', setor: 'Médico', profissional: 'Dr. Israel Christian', client_request_id: 'req_b' }
    })
  ]);
  const cadStatuses = [cad1.status, cad2.status].sort((a, b) => a - b);
  assert.deepEqual(cadStatuses, [200, 201]);
  assert.equal(dbPatients.filter(p => p.nome === 'Maria Oliveira').length, 1);

  // Adiciona João na fila do mesmo médico
  await invokeRoute('/api/patients', {
    body: { nome: 'João Santos', setor: 'Médico', profissional: 'Dr. Israel Christian', client_request_id: 'req_joao' }
  });

  // 2. Duplo clique simultâneo no Chamar Próximo do mesmo médico -> chama SÓ Maria e NÃO fecha Maria em 0s!
  const [call1, call2] = await Promise.all([
    invokeRoute('/api/call-next/:setor', {
      params: { setor: 'Médico' },
      body: {
        medico: 'Consultório 1 - Dr. Israel Christian',
        consultorio: '1',
        profissional: 'Dr. Israel Christian',
        filtro_profissional: 'Dr. Israel Christian',
        client_call_id: 'call_1'
      }
    }),
    invokeRoute('/api/call-next/:setor', {
      params: { setor: 'Médico' },
      body: {
        medico: 'Consultório 1 - Dr. Israel Christian',
        consultorio: '1',
        profissional: 'Dr. Israel Christian',
        filtro_profissional: 'Dr. Israel Christian',
        client_call_id: 'call_2'
      }
    })
  ]);
  assert.equal(call1.body.nome, 'Maria Oliveira');
  assert.equal(call2.body.nome, 'Maria Oliveira');
  assert.equal(Boolean(call1.body.idempotent || call2.body.idempotent), true);
  assert.equal(dbPatients.find(p => p.nome === 'Maria Oliveira').status, 'chamado');
  assert.equal(dbPatients.find(p => p.nome === 'João Santos').status, 'aguardando');

  // 3. Téc. Enfermagem multi-profissional: Viviane já está chamando P0; Vilma chama P1 e P0 NÃO é encerrado!
  nowClockMs += 5000;
  await invokeRoute('/api/patients', {
    body: { nome: 'Tec Pac 0', setor: 'Téc. Enfermagem', profissional: 'Viviane', client_request_id: 'req_tec0' }
  });
  await invokeRoute('/api/patients', {
    body: { nome: 'Tec Pac 1', setor: 'Téc. Enfermagem', profissional: 'Vilma', client_request_id: 'req_tec1' }
  });
  const callViviane = await invokeRoute('/api/call-next/:setor', {
    params: { setor: 'Téc. Enfermagem' },
    body: { medico: 'Sala de Procedimentos - Viviane', consultorio: 'Sala de Procedimentos', profissional: 'Viviane', filtro_profissional: 'Viviane' }
  });
  const callVilma = await invokeRoute('/api/call-next/:setor', {
    params: { setor: 'Téc. Enfermagem' },
    body: { medico: 'Sala de Procedimentos - Vilma', consultorio: 'Sala de Procedimentos', profissional: 'Vilma', filtro_profissional: 'Vilma' }
  });
  assert.equal(callViviane.body.nome, 'Tec Pac 0');
  assert.equal(callVilma.body.nome, 'Tec Pac 1');
  assert.equal(dbPatients.find(p => p.nome === 'Tec Pac 0').status, 'chamado');
  assert.equal(dbPatients.find(p => p.nome === 'Tec Pac 1').status, 'chamado');

  // 4. Acolhimento (profissional=null, consultorio=null): não deixa chamado preso e respeita filtro_etapa
  nowClockMs += 5000;
  await invokeRoute('/api/patients', {
    body: { nome: 'Acol 1A', setor: 'Acolhimento', etapa_fluxo: 'primeira_escuta', client_request_id: 'req_a1a' }
  });
  await invokeRoute('/api/patients', {
    body: { nome: 'Acol 1B', setor: 'Acolhimento', etapa_fluxo: 'primeira_escuta', client_request_id: 'req_a1b' }
  });
  await invokeRoute('/api/patients', {
    body: { nome: 'Acol 2A', setor: 'Acolhimento', etapa_fluxo: 'segunda_escuta', client_request_id: 'req_a2a' }
  });
  await invokeRoute('/api/call-next/:setor', {
    params: { setor: 'Acolhimento' },
    body: { medico: '1ª Escuta', consultorio: null, profissional: null, filtro_etapa: 'primeira_escuta' }
  });
  await invokeRoute('/api/call-next/:setor', {
    params: { setor: 'Acolhimento' },
    body: { medico: '2ª Escuta', consultorio: null, profissional: null, filtro_etapa: 'segunda_escuta' }
  });
  nowClockMs += 5000;
  await invokeRoute('/api/call-next/:setor', {
    params: { setor: 'Acolhimento' },
    body: { medico: '1ª Escuta', consultorio: null, profissional: null, filtro_etapa: 'primeira_escuta' }
  });
  // Acol 1A foi fechado para atendido; Acol 1B está chamado; Acol 2A (2ª Escuta) segue chamado sem ser atropelado
  assert.equal(dbPatients.find(p => p.nome === 'Acol 1A').status, 'atendido');
  assert.equal(dbPatients.find(p => p.nome === 'Acol 1B').status, 'chamado');
  assert.equal(dbPatients.find(p => p.nome === 'Acol 2A').status, 'chamado');

  // 5. Farmácia multi_batch=true ("Chamar 3 Próximos") chama os 3 dentro de < 2.5s
  nowClockMs += 5000;
  for (let i = 1; i <= 3; i++) {
    await invokeRoute('/api/patients', {
      body: { nome: `Farm ${i}`, setor: 'Farmácia', client_request_id: `req_farm_${i}` }
    });
  }
  const f1 = await invokeRoute('/api/call-next/:setor', { params: { setor: 'Farmácia' }, body: { multi_batch: true } });
  const f2 = await invokeRoute('/api/call-next/:setor', { params: { setor: 'Farmácia' }, body: { multi_batch: true } });
  const f3 = await invokeRoute('/api/call-next/:setor', { params: { setor: 'Farmácia' }, body: { multi_batch: true } });
  assert.equal(f1.body.nome, 'Farm 1');
  assert.equal(f2.body.nome, 'Farm 2');
  assert.equal(f3.body.nome, 'Farm 3');

  // 6. Rechamar duplicado em < 2s gera apenas 1 registro novo em call_history
  const mariaId = dbPatients.find(p => p.nome === 'Maria Oliveira').id;
  nowClockMs += 5000;
  const histAntesRechamar = dbHistory.length;
  const rec1 = await invokeRoute('/api/patients/:id/rechamar', { params: { id: String(mariaId) } });
  const rec2 = await invokeRoute('/api/patients/:id/rechamar', { params: { id: String(mariaId) } });
  assert.equal(rec1.status, 200);
  assert.equal(rec2.body.idempotent, true);
  assert.equal(dbHistory.length, histAntesRechamar + 1);
});

test('Fase 1 (#6 Concorrência entre 2 PCs): FOR UPDATE e guardas de status impedem conflitos em remove-patient, finalizar escutas, rechamar, reorder e iniciar-escuta', async () => {
  const rechamarCode = extractSlice(serverSrc, "app.post('/api/patients/:id/rechamar'", '// ====== MELHORIA G:');
  const reorderCode = extractSlice(serverSrc, "app.put('/api/patients/:id/reorder'", '// Helper compartilhado de auditoria');
  const removeCode = extractSlice(serverSrc, "app.post('/api/remove-patient'", '// Get call history');
  const iniciarCode = extractSlice(serverSrc, "app.put('/api/acolhimento/:id/iniciar-escuta'", '// PUT encaminhar – primeira_escuta');
  const finCode = extractSlice(serverSrc, "app.put('/api/acolhimento/:id/finalizar-escuta1'", '// ====== API: PROFISSIONAIS CADASTRO');

  let nextHistoryId = 1;
  const dbPatients = [
    {
      id: 101,
      nome: 'Paciente Escuta 1',
      setor: 'Acolhimento',
      etapa_fluxo: 'primeira_escuta',
      status: 'chamado',
      prioridade: 'geral',
      tipo_prioridade: null,
      profissional: null,
      profissional_destino: null,
      acs_responsavel: 'ACS Ana',
      motivo_primeira_escuta: 'Dor lombar',
      queixa: 'Dor lombar',
      observacao_segunda_escuta: null,
      sort_order: null
    },
    {
      id: 102,
      nome: 'Paciente Escuta 2',
      setor: 'Acolhimento',
      etapa_fluxo: 'segunda_escuta',
      status: 'chamado',
      prioridade: 'geral',
      tipo_prioridade: null,
      profissional: null,
      profissional_destino: 'Dr. Israel Christian',
      acs_responsavel: 'ACS Ana',
      motivo_primeira_escuta: 'Febre',
      queixa: 'Febre',
      observacao_segunda_escuta: null,
      sort_order: null
    },
    {
      id: 103,
      nome: 'Paciente Dupla Desistencia',
      setor: 'Médico',
      etapa_fluxo: 'recepcao',
      status: 'aguardando',
      prioridade: 'geral',
      tipo_prioridade: null,
      profissional: 'Dr. Israel Christian',
      sort_order: 1
    },
    {
      id: 104,
      nome: 'Paciente Reorder',
      setor: 'Médico',
      etapa_fluxo: 'recepcao',
      status: 'chamado',
      prioridade: 'geral',
      tipo_prioridade: null,
      profissional: 'Dr. Israel Christian',
      sort_order: 2
    },
    {
      id: 105,
      nome: 'Paciente Disputado ACS',
      setor: 'Acolhimento',
      etapa_fluxo: 'recepcao',
      status: 'aguardando',
      prioridade: 'geral',
      tipo_prioridade: null,
      profissional: null,
      acs_responsavel: null,
      sort_order: null
    }
  ];
  const dbHistory = [];
  const auditLogs = [];
  const activeRowLocks = new Map();
  const waitTick = (ms = 10) => new Promise(r => setTimeout(r, ms));

  function acquireRowLock(txLocks, rowId) {
    const k = String(rowId);
    if (txLocks.has(k)) return Promise.resolve();
    const queue = activeRowLocks.get(k);
    if (!queue) {
      activeRowLocks.set(k, []);
      txLocks.add(k);
      return Promise.resolve();
    }
    return new Promise(resolve => {
      queue.push(() => {
        txLocks.add(k);
        resolve();
      });
    });
  }

  function releaseTxRowLocks(txLocks) {
    for (const k of txLocks) {
      const queue = activeRowLocks.get(k);
      if (queue && queue.length > 0) {
        queue.shift()();
      } else {
        activeRowLocks.delete(k);
      }
    }
    txLocks.clear();
  }

  async function execSql(sql, params = [], txLocks = null) {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') {
      if ((s === 'COMMIT' || s === 'ROLLBACK') && txLocks) releaseTxRowLocks(txLocks);
      return { rows: [] };
    }
    if (s.startsWith('SELECT') && s.includes('FROM patients WHERE id = $1') && s.includes('FOR UPDATE')) {
      const idNum = Number(params[0]);
      await acquireRowLock(txLocks, idNum);
      await waitTick(10);
      const p = dbPatients.find(x => x.id === idNum);
      return { rows: p ? [{ ...p }] : [] };
    }
    if (s.startsWith("UPDATE patients SET status = 'desistencia'")) {
      const idNum = Number(params[0]);
      const p = dbPatients.find(x => x.id === idNum);
      if (!p || p.status === 'atendido' || p.status === 'desistencia') return { rows: [] };
      p.status = 'desistencia';
      p.ausente_temporario = false;
      p.ausente_desde = null;
      return { rows: [{ ...p }] };
    }
    if (s.startsWith("UPDATE patients SET etapa_fluxo = 'primeira_escuta'")) {
      const idNum = Number(params[0]);
      const p = dbPatients.find(x => x.id === idNum);
      if (
        !p ||
        p.setor !== 'Acolhimento' ||
        p.status === 'atendido' ||
        p.status === 'desistencia' ||
        ['primeira_escuta', 'segunda_escuta', 'finalizado'].includes(p.etapa_fluxo)
      ) {
        return { rows: [] };
      }
      p.etapa_fluxo = 'primeira_escuta';
      p.acs_responsavel = params[1];
      return { rows: [{ ...p }] };
    }
    if (s.startsWith('UPDATE patients SET etapa_fluxo = \'finalizado\', status = \'atendido\'')) {
      const idNum = Number(params[0]);
      const p = dbPatients.find(x => x.id === idNum);
      const reqEtapa = s.includes("etapa_fluxo = 'primeira_escuta'") ? 'primeira_escuta' : 'segunda_escuta';
      if (!p || p.setor !== 'Acolhimento' || p.etapa_fluxo !== reqEtapa || p.status === 'atendido' || p.status === 'desistencia') {
        return { rows: [] };
      }
      p.etapa_fluxo = 'finalizado';
      p.status = 'atendido';
      return { rows: [{ ...p }] };
    }
    if (s.startsWith('SELECT id FROM call_history WHERE patient_id = $1 AND setor = \'Acolhimento\'')) {
      const found = dbHistory.filter(h => h.patient_id === Number(params[0]) && h.setor === 'Acolhimento');
      return { rows: found.slice(-1) };
    }
    if (s.includes("SELECT id FROM call_history WHERE patient_id = $1 AND created_at >= NOW() - INTERVAL '2 seconds'")) {
      return { rows: [] };
    }
    if (s.startsWith('INSERT INTO call_history')) {
      const h = { id: nextHistoryId++, patient_id: Number(params[0]), nome: params[1], setor: 'Acolhimento' };
      dbHistory.push(h);
      return { rows: [h] };
    }
    return { rows: [] };
  }

  const fakePool = {
    query: (sql, params) => execSql(sql, params, null),
    connect: async () => {
      const txLocks = new Set();
      return {
        query: (sql, params) => execSql(sql, params, txLocks),
        release: () => releaseTxRowLocks(txLocks)
      };
    }
  };

  const routes = {};
  const fakeApp = {
    post: (p, h) => { routes[`POST ${p}`] = h; },
    put: (p, h) => { routes[`PUT ${p}`] = h; }
  };

  const routeCtx = {
    app: fakeApp,
    pool: fakePool,
    io: { emit: () => {} },
    SQL_ORDEM_FILA: 'sort_order ASC, id ASC',
    garantirColunasEscuta: async () => {},
    isValidAdminPass: () => true,
    isManagerOrAdminAuthorized: () => true,
    fecharAtendimentoAnteriorNoHistorico: async () => {},
    registrarAuditoriaFila: async (_db, _req, payload) => { auditLogs.push(payload); },
    Map,
    Set,
    Date,
    Number,
    String,
    Boolean,
    Promise,
    Error,
    console
  };

  vm.createContext(routeCtx);
  vm.runInContext(`${rechamarCode}\n${reorderCode}\n${removeCode}\n${iniciarCode}\n${finCode}`, routeCtx);

  function callEndpoint(key, { params = {}, body = {}, session = { role: 'staff' } } = {}) {
    return new Promise((resolve, reject) => {
      let statusCode = 200;
      const req = { params, body, session, headers: {} };
      const res = {
        status(code) { statusCode = code; return this; },
        json(payload) { resolve({ status: statusCode, body: payload }); }
      };
      Promise.resolve(routes[key](req, res)).catch(reject);
    });
  }

  // 1. Conflito PC 1 finaliza 1ª Escuta x PC 2 tenta marcar desistência ao mesmo tempo (Promise.all)
  const [finRes1, remConflito] = await Promise.all([
    callEndpoint('PUT /api/acolhimento/:id/finalizar-escuta1', {
      params: { id: '101' },
      body: { queixa: 'Alta após escuta' }
    }),
    callEndpoint('POST /api/remove-patient', {
      body: { id: 101 }
    })
  ]);
  assert.deepEqual([finRes1.status, remConflito.status].sort((a, b) => a - b), [200, 409]);
  const status101 = dbPatients.find(p => p.id === 101).status;
  assert.equal(status101, finRes1.status === 200 ? 'atendido' : 'desistencia');

  // 2. Dois cliques simultâneos de desistência no paciente 103: 1º muda para desistencia, 2º retorna idempotent e grava só 1 auditoria
  const [desA, desB] = await Promise.all([
    callEndpoint('POST /api/remove-patient', { body: { id: 103 } }),
    callEndpoint('POST /api/remove-patient', { body: { id: 103 } })
  ]);
  assert.equal(desA.status, 200);
  assert.equal(desB.status, 200);
  assert.equal(Boolean(desA.body.idempotent || desB.body.idempotent), true);
  const desAudits = auditLogs.filter(a => a.pacienteId === 103 && a.acao === 'DESISTENCIA');
  assert.equal(desAudits.length, 1);
  assert.equal(desAudits[0].valorAnterior, 'Paciente Dupla Desistencia (aguardando)');

  // 3. Dupla finalização simultânea na 2ª Escuta (id 102): apenas 1 sucesso (200) e 1 conflito (409), zero histórico duplicado
  const histAntes102 = dbHistory.length;
  const [f2a, f2b] = await Promise.all([
    callEndpoint('PUT /api/acolhimento/:id/finalizar', { params: { id: '102' }, body: { gravidade_final: 'verde' } }),
    callEndpoint('PUT /api/acolhimento/:id/finalizar', { params: { id: '102' }, body: { gravidade_final: 'verde' } })
  ]);
  assert.deepEqual([f2a.status, f2b.status].sort((a, b) => a - b), [200, 409]);
  assert.equal(dbHistory.length, histAntes102 + 1);
  // Tela desatualizada da recepção tentando marcar desistência em paciente já atendido (102) -> bloqueia com 409
  const remPosAtendido = await callEndpoint('POST /api/remove-patient', { body: { id: 102 } });
  assert.equal(remPosAtendido.status, 409);
  assert.equal(dbPatients.find(p => p.id === 102).status, 'atendido');

  // 4. Rechamar paciente já atendido (102) ou desistente (103) -> retorna 409 sem inserir chamada na TV
  const histAntesRec = dbHistory.length;
  const recAtendido = await callEndpoint('POST /api/patients/:id/rechamar', { params: { id: '102' } });
  const recDesist = await callEndpoint('POST /api/patients/:id/rechamar', { params: { id: '103' } });
  assert.equal(recAtendido.status, 409);
  assert.equal(recDesist.status, 409);
  assert.equal(dbHistory.length, histAntesRec);

  // 5. Reordenar paciente que já foi chamado em outro PC (id 104) -> retorna 409 sem mexer em sort_order
  const reordConflito = await callEndpoint('PUT /api/patients/:id/reorder', {
    params: { id: '104' },
    body: { setor: 'Médico', newPosition: 1 }
  });
  assert.equal(reordConflito.status, 409);
  assert.equal(dbPatients.find(p => p.id === 104).sort_order, 2);

  // 6. Dois ACS puxando o mesmo paciente da recepção simultaneamente (id 105) -> 1 sucesso (200) e 1 conflito (409)
  const [acs1, acs2] = await Promise.all([
    callEndpoint('PUT /api/acolhimento/:id/iniciar-escuta', { params: { id: '105' }, body: { acs_responsavel: 'ACS Ana' } }),
    callEndpoint('PUT /api/acolhimento/:id/iniciar-escuta', { params: { id: '105' }, body: { acs_responsavel: 'ACS Bruno' } })
  ]);
  assert.deepEqual([acs1.status, acs2.status].sort((a, b) => a - b), [200, 409]);
});

test('Fase 1 (#2 Reset Transacional): POST /api/reset executa em BEGIN/COMMIT com rollback atômico, não zera patients_id_seq e preserva agendamentos futuros', async () => {
  const resetCode = extractSlice(serverSrc, "app.post('/api/reset'", '// ====== CHAT INTERNO');
  const sqlHojeMatch = serverSrc.match(/const SQL_HOJE_RECIFE_RANGE = `([^`]+)`;/);
  assert.ok(sqlHojeMatch, 'SQL_HOJE_RECIFE_RANGE deve existir em server.js');
  const sqlHojeRecifeRange = sqlHojeMatch[1];

  // Garantia estática: rota não contém ALTER SEQUENCE nem zera patients_id_seq
  assert.equal(/ALTER\s+SEQUENCE/i.test(resetCode), false);
  assert.equal(/patients_id_seq/i.test(resetCode), false);
  assert.equal(/DELETE\s+FROM\s+agendamentos\b/i.test(resetCode), false);

  let state = {
    patients: [{ id: 50, nome: 'Paciente A' }, { id: 51, nome: 'Paciente B' }],
    receitas_previas: [{ id: 10, nome: 'Receita Hoje' }],
    call_history: [
      { id: 1, nome: 'Chamado Hoje', isToday: true },
      { id: 2, nome: 'Chamado Ontem', isToday: false }
    ],
    chat_messages: [{ id: 1, msg: 'Oi' }],
    chat_channels: [{ id: 1, nome: 'geral' }],
    chat_leituras: [{ id: 1, user: 'recepcao' }],
    ctrl_agendamentos: [
      { id: 1, nome: 'Pendente Hoje', isToday: true, status: 'pendente', mes_agendamento: null, ano_agendamento: null },
      { id: 2, nome: 'Pendente Ontem', isToday: false, status: 'pendente', mes_agendamento: null, ano_agendamento: null },
      { id: 3, nome: 'Retorno Futuro 2027/01', isToday: true, status: 'pendente', mes_agendamento: 1, ano_agendamento: 2027 },
      { id: 4, nome: 'Ja Agendado Hoje', isToday: true, status: 'agendado', mes_agendamento: 12, ano_agendamento: 2026 }
    ],
    agendamentos: [{ id: 900, nome: 'Agendamento Consulta Futura' }]
  };

  let auditLogs = [];
  let emittedEvents = [];
  let executedSqls = [];
  let txEvents = [];
  let connectCount = 0;
  let failOnChatChannels = false;

  const refYear = 2026;
  const refMonth = 12;

  const fakePool = {
    connect: async () => {
      connectCount++;
      let draft = null;
      let draftAudits = [];
      let released = false;

      return {
        async query(sql) {
          const s = String(sql).replace(/\s+/g, ' ').trim();
          executedSqls.push(s);

          if (s === 'BEGIN') {
            txEvents.push('BEGIN');
            draft = JSON.parse(JSON.stringify(state));
            draftAudits = [];
            return { rows: [] };
          }
          if (s === 'COMMIT') {
            txEvents.push('COMMIT');
            state = draft;
            auditLogs.push(...draftAudits);
            draft = null;
            return { rows: [] };
          }
          if (s === 'ROLLBACK') {
            txEvents.push('ROLLBACK');
            draft = null;
            draftAudits = [];
            return { rows: [] };
          }
          if (s.startsWith('SAVEPOINT ') || s.startsWith('RELEASE SAVEPOINT ') || s.startsWith('ROLLBACK TO SAVEPOINT ')) {
            return { rows: [] };
          }

          const target = draft || state;
          if (s === 'DELETE FROM patients') {
            target.patients = [];
            return { rows: [] };
          }
          if (s.startsWith('DELETE FROM receitas_previas')) {
            target.receitas_previas = target.receitas_previas.filter(r => r.eh_encaminhamento && !r.expirado_7d);
            return { rows: [] };
          }
          if (s.startsWith('DELETE FROM call_history WHERE')) {
            assert.equal(s.includes("America/Recife"), true);
            target.call_history = target.call_history.filter(h => !h.isToday);
            return { rows: [] };
          }
          if (s === 'DELETE FROM chat_messages') {
            target.chat_messages = [];
            return { rows: [] };
          }
          if (s === 'DELETE FROM chat_channels') {
            if (failOnChatChannels) {
              throw new Error('Falha simulada em chat_channels');
            }
            target.chat_channels = [];
            return { rows: [] };
          }
          if (s === 'DELETE FROM chat_leituras') {
            target.chat_leituras = [];
            return { rows: [] };
          }
          if (s.startsWith('DELETE FROM ctrl_agendamentos WHERE')) {
            assert.equal(s.includes("America/Recife"), true);
            assert.equal(s.includes("COALESCE(status, 'pendente') <> 'agendado'"), true);
            assert.equal(s.includes('ano_agendamento * 100 + mes_agendamento'), true);
            target.ctrl_agendamentos = target.ctrl_agendamentos.filter((row) => {
              if (!row.isToday) return true;
              if ((row.status || 'pendente') === 'agendado') return true;
              if (row.ano_agendamento != null && row.mes_agendamento != null) {
                const rowYM = row.ano_agendamento * 100 + row.mes_agendamento;
                const refYM = refYear * 100 + refMonth;
                if (rowYM > refYM) return true;
              }
              return false;
            });
            return { rows: [] };
          }
          return { rows: [] };
        },
        _pushAudit(payload) {
          if (draft) draftAudits.push(payload);
          else auditLogs.push(payload);
        },
        release() {
          released = true;
        },
        isReleased() {
          return released;
        }
      };
    }
  };

  const routes = {};
  const routeCtx = {
    app: { post: (p, h) => { routes[`POST ${p}`] = h; } },
    pool: fakePool,
    io: { emit: (ev, data) => emittedEvents.push({ ev, data }) },
    SQL_HOJE_RECIFE_RANGE: sqlHojeRecifeRange,
    SQL_EH_ENCAMINHAMENTO_PREVIA: require('../lib/receitas').SQL_EH_ENCAMINHAMENTO_PREVIA,
    isValidAdminPass: (senha) => senha === 'admin-ok',
    registrarAuditoriaFila: async (db, _req, payload) => {
      if (typeof db._pushAudit === 'function') db._pushAudit(payload);
      else auditLogs.push(payload);
    },
    Promise,
    Error,
    console
  };

  vm.createContext(routeCtx);
  vm.runInContext(resetCode, routeCtx);

  function invokeReset(body) {
    return new Promise((resolve, reject) => {
      let statusCode = 200;
      const req = { body, headers: {}, session: { role: 'admin' } };
      const res = {
        status(code) { statusCode = code; return this; },
        json(payload) { resolve({ status: statusCode, body: payload }); }
      };
      Promise.resolve(routes['POST /api/reset'](req, res)).catch(reject);
    });
  }

  // 1. Senha incorreta retorna 403 sem abrir conexão nem BEGIN
  const badPass = await invokeReset({ senha: 'errada' });
  assert.equal(badPass.status, 403);
  assert.equal(connectCount, 0);
  assert.equal(txEvents.length, 0);
  assert.equal(state.patients.length, 2);

  // 2. Senha válida executa reset transacional completo preservando histórico antigo, agendamentos futuros e sem zerar sequence
  const okRes = await invokeReset({ senha: 'admin-ok' });
  assert.equal(okRes.status, 200);
  assert.deepEqual(txEvents, ['BEGIN', 'COMMIT']);
  assert.equal(executedSqls.some(sql => /ALTER\s+SEQUENCE|patients_id_seq/i.test(sql)), false);
  assert.equal(executedSqls.some(sql => sql.includes(sqlHojeRecifeRange.replace(/\s+/g, ' ').trim())), true);
  assert.equal(state.patients.length, 0);
  assert.equal(state.receitas_previas.length, 0);
  assert.deepEqual(state.call_history.map(h => h.id), [2]);
  assert.equal(state.chat_messages.length, 0);
  assert.equal(state.chat_channels.length, 0);
  assert.equal(state.chat_leituras.length, 0);
  assert.deepEqual(state.ctrl_agendamentos.map(c => c.id), [2, 3, 4]);
  assert.equal(state.agendamentos.length, 1);
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].acao, 'RESET_DIARIO');
  assert.deepEqual(emittedEvents.map(e => e.ev), ['queueUpdate', 'chatReset', 'chatChannelClear']);

  // 3. Falha no meio do reset dispara ROLLBACK e mantém todos os dados intactos
  state = {
    patients: [{ id: 88, nome: 'Paciente Intacto' }],
    receitas_previas: [{ id: 20, nome: 'Receita Intacta' }],
    call_history: [{ id: 3, nome: 'Chamado Hoje', isToday: true }],
    chat_messages: [{ id: 9, msg: 'Msg Intacta' }],
    chat_channels: [{ id: 2, nome: 'geral' }],
    chat_leituras: [{ id: 2, user: 'admin' }],
    ctrl_agendamentos: [
      { id: 10, nome: 'Pendente Hoje', isToday: true, status: 'pendente', mes_agendamento: null, ano_agendamento: null }
    ],
    agendamentos: [{ id: 901, nome: 'Agendamento Preservado' }]
  };
  txEvents = [];
  emittedEvents = [];
  auditLogs = [];
  failOnChatChannels = true;

  const failRes = await invokeReset({ senha: 'admin-ok' });
  assert.equal(failRes.status, 500);
  assert.deepEqual(txEvents, ['BEGIN', 'ROLLBACK']);
  assert.equal(emittedEvents.length, 0);
  assert.equal(auditLogs.length, 0);
  assert.equal(state.patients.length, 1);
  assert.equal(state.receitas_previas.length, 1);
  assert.equal(state.call_history.length, 1);
  assert.equal(state.chat_messages.length, 1);
  assert.equal(state.ctrl_agendamentos.length, 1);
  assert.equal(state.agendamentos.length, 1);
});

test('Fase 2 (#10 parcial): SortableJS remove listener ESC no onEnd/destroy sem vazamento e virtual.html encerra polling em desistencia/chamado', async () => {
  // Parte 1: SortableJS ESC listener em public/app.js
  const sortableCode = extractSlice(
    appSrc,
    '// --- SortableJS: Drag & Drop com animação e ESC ---',
    '// ====== FIM MELHORIA G ======'
  );

  const keydownListeners = new Set();
  let lastSortableOpts = null;
  let destroyCount = 0;
  let cancelCount = 0;
  let reorderCalls = [];
  let updateQueuesCalls = 0;
  let loadQueuesCalls = 0;
  let toastMessages = [];

  const mockQueueItems = [{ dataset: { id: '42' } }, { dataset: { id: '43' } }];
  const mockContainer = {
    querySelector: () => ({ id: 'tbody-medico' }),
    querySelectorAll: () => mockQueueItems
  };

  const sortCtx = {
    window: {
      Sortable: {
        create(_el, opts) {
          lastSortableOpts = opts;
          return {
            destroy() { destroyCount++; },
            cancel() { cancelCount++; }
          };
        }
      }
    },
    Sortable: null,
    isManagerOrAdmin: () => true,
    _sortableInstances: {},
    document: {
      getElementById: (id) => (id === 'queue-medico' ? mockContainer : null),
      addEventListener(type, fn) {
        if (type === 'keydown') keydownListeners.add(fn);
      },
      removeEventListener(type, fn) {
        if (type === 'keydown') keydownListeners.delete(fn);
      }
    },
    ManagerGuard: {
      async require(fn) { return await fn(); }
    },
    apiReorder: async (id, setor, pos) => { reorderCalls.push({ id, setor, pos }); },
    updateQueues: () => { updateQueuesCalls++; },
    loadQueues: async () => { loadQueuesCalls++; },
    showToast: (msg, isErr) => { toastMessages.push({ msg, isErr: Boolean(isErr) }); },
    parseInt,
    Promise,
    console
  };
  sortCtx.Sortable = sortCtx.window.Sortable;

  const fireKey = (key) => {
    for (const fn of Array.from(keydownListeners)) {
      fn({ key });
    }
  };

  vm.createContext(sortCtx);
  vm.runInContext(sortableCode, sortCtx);
  sortCtx.initSortable('queue-medico', 'Médico');
  assert.ok(lastSortableOpts, 'Sortable.create deve ser configurado');

  // Caso A: Arraste normal sem pressionar ESC -> limpa listener no onEnd e dispara apiReorder
  lastSortableOpts.onStart({ oldIndex: 0 });
  assert.equal(keydownListeners.size, 1);
  await lastSortableOpts.onEnd({ oldIndex: 0, newIndex: 1, item: { dataset: { id: '42' } } });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(keydownListeners.size, 0, 'Listener ESC deve ser removido após onEnd');
  fireKey('Escape');
  assert.equal(toastMessages.some(t => t.msg.includes('Arraste cancelado')), false);
  assert.equal(updateQueuesCalls, 0);
  assert.deepEqual(reorderCalls, [{ id: 42, setor: 'Médico', pos: 2 }]);
  assert.equal(loadQueuesCalls, 1);

  // Caso B: Pressionar tecla não-ESC não remove o listener; pressionar ESC cancela e bloqueia apiReorder no onEnd
  reorderCalls = [];
  toastMessages = [];
  lastSortableOpts.onStart({ oldIndex: 0 });
  assert.equal(keydownListeners.size, 1);
  fireKey('Shift');
  assert.equal(keydownListeners.size, 1, 'Tecla diferente de Escape não deve derrubar o listener antes do ESC');
  fireKey('Escape');
  assert.equal(keydownListeners.size, 0);
  assert.equal(cancelCount, 1);
  assert.equal(updateQueuesCalls, 1);
  assert.equal(toastMessages.some(t => t.msg.includes('Arraste cancelado')), true);
  await lastSortableOpts.onEnd({ oldIndex: 0, newIndex: 2, item: { dataset: { id: '42' } } });
  assert.equal(reorderCalls.length, 0, 'onEnd após cancelamento via ESC não deve reordenar');

  // Caso C: destroySortableInstance durante arraste em curso remove listener ESC residual
  lastSortableOpts.onStart({ oldIndex: 0 });
  assert.equal(keydownListeners.size, 1);
  sortCtx.destroySortableInstance('queue-medico');
  assert.equal(keydownListeners.size, 0);
  assert.equal(destroyCount, 1);

  // Parte 2: Polling da tela virtual.html em desistencia/chamado e remoção do seletor ::before inválido
  const virtualHtml = fs.readFileSync(path.join(ROOT, 'public', 'virtual.html'), 'utf8');
  assert.equal(virtualHtml.includes('function stopPolling()'), true);
  assert.equal(virtualHtml.includes('if (isCalled || isFinished || isFetching) return;'), true);
  assert.equal(virtualHtml.includes("window.addEventListener('pagehide', stopPolling)"), true);
  assert.equal(virtualHtml.includes("querySelector('.status-badge::before')"), false);

  const scriptMatch = virtualHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'Script de virtual.html deve existir');

  const elements = {};
  const makeEl = () => ({ style: {}, textContent: '', innerHTML: '', appendChild: () => {} });
  let fetchCount = 0;
  const clearedIntervals = [];

  const vCtx = {
    URLSearchParams,
    window: {
      location: { hostname: 'localhost', search: '?id=77&t=0123456789abcdef' },
      addEventListener: () => {}
    },
    document: {
      hidden: false,
      addEventListener: () => {},
      getElementById: (id) => (elements[id] || (elements[id] = makeEl())),
      querySelector: () => null
    },
    navigator: {},
    setInterval: () => 987,
    clearInterval: (id) => { clearedIntervals.push(id); },
    fetch: async () => {
      fetchCount++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          patient: { id: 77, nome: 'Paciente Teste', setor: 'Médico', status: 'desistencia' },
          position: 1
        })
      };
    },
    encodeURIComponent,
    Promise,
    Error,
    console
  };

  vm.createContext(vCtx);
  vm.runInContext(scriptMatch[1], vCtx);
  await new Promise(r => setTimeout(r, 15));

  assert.equal(fetchCount, 1);
  assert.equal(clearedIntervals.includes(987), true, 'desistencia deve encerrar o pollTimer com clearInterval');
  await vCtx.fetchStatus();
  assert.equal(fetchCount, 1, 'Chamadas posteriores a fetchStatus após desistencia devem ser bloqueadas por isFinished');
});

test('Sincronização Offline (20 cadastros): valida nome >= 2 chars, persiste progresso em queda parcial, reenvia restante e exibe pendentes online', async () => {
  const slice = extractSlice(
    appSrc,
    '// --- Contingência Offline LGPD',
    'function limparEspelhoContingenciaLogout('
  ) + '\n' + extractSlice(
    appSrc,
    'function registrarSucessoRede(',
    'function registrarFalhaRede('
  );

  const localStore = new Map();
  const sessStore = new Map();
  const elementos = {};
  const makeEl = () => ({ textContent: '', style: {}, classList: { contains: () => false }, innerHTML: '' });

  let failAfterAttempt = 5;
  const serverDb = [];
  let attemptCount = 0;

  const ctx = {
    API_URL: 'http://localhost:3000/api',
    SETORES: ['Médico', 'Farmácia'],
    queues: { 'Médico': [], 'Farmácia': [] },
    navigator: { onLine: true },
    netEstadoAtual: 'online',
    netFalhasConsecutivas: 0,
    document: {
      getElementById: (id) => (elementos[id] || (elementos[id] = makeEl()))
    },
    localStorage: {
      getItem: k => (localStore.has(k) ? localStore.get(k) : null),
      setItem: (k, v) => localStore.set(k, String(v)),
      removeItem: k => localStore.delete(k)
    },
    sessionStorage: {
      getItem: k => (sessStore.has(k) ? sessStore.get(k) : null),
      setItem: (k, v) => sessStore.set(k, String(v)),
      removeItem: k => sessStore.delete(k)
    },
    getDataHojeRecife: () => '2026-12-13',
    escapeText: (s) => String(s || ''),
    atualizarStatusConexao: () => {},
    updateAll: () => {},
    renderAcolhimentoFluxo: () => {},
    renderModalContingenciaOffline: () => {},
    loadQueues: async () => {},
    showToast: () => {},
    fetch: async (_url, opts) => {
      attemptCount++;
      if (attemptCount > failAfterAttempt) {
        throw new Error('Failed to fetch');
      }
      const body = JSON.parse(opts.body);
      if (!serverDb.some(p => p.client_request_id === body.client_request_id)) {
        serverDb.push({ id: serverDb.length + 1, ...body });
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ id: serverDb.length, ...body })
      };
    },
    TextEncoder,
    TextDecoder,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    Date,
    Math
  };

  vm.runInNewContext(slice, ctx);

  // 1. Enfileira 20 usuários na Farmácia em modo offline
  for (let i = 1; i <= 20; i++) {
    const ok = ctx.enfileirarPacienteOffline({
      nome: `Paciente ${String(i).padStart(2, '0')}`,
      setor: 'Farmácia',
      prioridade: 'geral',
      client_request_id: `req_farm_20_${i}`
    }, 'Farmácia');
    assert.equal(ok, true);
  }
  assert.equal(ctx.lerOutboxOffline().length, 20);
  assert.equal(ctx.queues['Farmácia'].length, 20);

  // 2. Queda após os 5 primeiros: os 5 já saem do outbox incrementalmente e restam 15 intactos
  const res1 = await ctx.sincronizarFilaOfflinePendente(false);
  assert.equal(res1.synced, 5);
  assert.equal(res1.remaining, 15);
  assert.equal(serverDb.length, 5);
  assert.equal(ctx.lerOutboxOffline().length, 15);

  // 3. Rede estabiliza -> registrarSucessoRede reenvia automaticamente os 15 restantes sem duplicar os 5 primeiros
  failAfterAttempt = 999;
  ctx._ultimoAutoSyncOutboxMs = 0;
  ctx.registrarSucessoRede();
  await new Promise(r => setTimeout(r, 30));

  assert.equal(serverDb.length, 20);
  assert.equal(ctx.lerOutboxOffline().length, 0);

  // 4. Checagens estáticas dos 4 bugs corrigidos em public/app.js
  const idxAdd = appSrc.indexOf('async function addPatient(btn)');
  const idxQr = appSrc.indexOf('function showQrModal(p)');
  const addSlice = appSrc.slice(idxAdd, idxQr);
  assert.equal(addSlice.includes('nome.length < 2 || nome.length > 120'), true);
  assert.equal(addSlice.indexOf('limparPreviaReceitaPendente') !== addSlice.lastIndexOf('limparPreviaReceitaPendente'), true);

  const idxAplicar = appSrc.indexOf('function aplicarDadosQueues(');
  const idxLoadQ = appSrc.indexOf('async function loadQueues()');
  const aplicarSlice = appSrc.slice(idxAplicar, idxLoadQ);
  assert.ok(
    aplicarSlice.indexOf('mesclarOutboxLocalNasFilas()') < aplicarSlice.indexOf('updateAll()'),
    'mesclarOutboxLocalNasFilas() deve rodar antes de updateAll()'
  );

  const onlineListeners = appSrc.match(/window\.addEventListener\('online'/g) || [];
  assert.equal(onlineListeners.length, 1, 'Não deve existir listener online duplicado');

  const idxMini = appSrc.indexOf('function updateMiniQueues()');
  const idxRecent = appSrc.indexOf('function updateRecent()');
  const miniSlice = appSrc.slice(idxMini, idxRecent);
  assert.equal(miniSlice.includes("${bodyMiniRows.replace(/^\\s*|\\s*$/g, '')}\n          ${rowsHtml}"), false);
});

test('Melhorias Offline (UI + Kanban Acolhimento): linhas offline mostram selo OFFLINE/Contingência sem botões de servidor e Kanban mescla pendentes', () => {
  // 1. renderQueueItems, updateMiniQueues e renderAcolhimentoEtapa protegem linhas offline_pendente
  const idxRenderQ = appSrc.indexOf('function renderQueueItems(');
  const idxUpdQ = appSrc.indexOf('function updateQueues()');
  const renderQSlice = appSrc.slice(idxRenderQ, idxUpdQ);
  assert.equal(renderQSlice.includes('const isOfflinePend = Boolean(p.offline_pendente) || Number(p.id) < 0;'), true);
  assert.equal(renderQSlice.includes('⏳ OFFLINE'), true);
  assert.equal(renderQSlice.includes("abrirModalContingenciaOffline('contingencia')"), true);
  assert.equal(renderQSlice.includes('!isOfflinePend && isManagerOrAdmin()'), true);

  const idxMini = appSrc.indexOf('function updateMiniQueues()');
  const idxRecent = appSrc.indexOf('function updateRecent()');
  const miniSlice = appSrc.slice(idxMini, idxRecent);
  assert.equal(miniSlice.includes('const isOfflinePend = Boolean(p.offline_pendente) || Number(p.id) < 0;'), true);
  assert.equal(miniSlice.includes('⏳ OFFLINE'), true);
  assert.equal(miniSlice.includes("abrirModalContingenciaOffline('contingencia')"), true);

  const idxEtapa = appSrc.indexOf('function renderAcolhimentoEtapa(');
  const idxFiltAcol = appSrc.indexOf('function filtrarAcolhimento(');
  const etapaSlice = appSrc.slice(idxEtapa, idxFiltAcol);
  assert.equal(etapaSlice.includes('const isOfflineCard = Boolean(p.offline_pendente) || Number(p.id) < 0;'), true);
  assert.equal(etapaSlice.includes('⏳ OFFLINE'), true);
  assert.equal(etapaSlice.includes("abrirModalContingenciaOffline('contingencia')"), true);

  // 2. aplicarDadosAcolhimentoFluxo mescla outbox antes de renderizar
  const idxAplAcol = appSrc.indexOf('function aplicarDadosAcolhimentoFluxo(');
  const idxLoadAcol = appSrc.indexOf('async function loadAcolhimentoFluxo(');
  const aplAcolSlice = appSrc.slice(idxAplAcol, idxLoadAcol);
  assert.ok(
    aplAcolSlice.indexOf('mesclarOutboxLocalNasFilas()') > 0 &&
    aplAcolSlice.indexOf('mesclarOutboxLocalNasFilas()') < aplAcolSlice.indexOf('renderAcolhimentoFluxo()'),
    'aplicarDadosAcolhimentoFluxo deve mesclar outbox antes de renderizar o Kanban'
  );

  // 3. Execução em VM: mesclarOutboxLocalNasFilas popula acolhimentoFluxo por etapa com created_at válido e não salva offline no espelho
  const slice = extractSlice(
    appSrc,
    '// --- Contingência Offline LGPD',
    'function limparEspelhoContingenciaLogout('
  );
  const localStore = new Map();
  const sessStore = new Map();
  let renderAcolCalls = 0;
  const ctx = {
    SETORES: ['Médico', 'Farmácia', 'Acolhimento'],
    queues: { 'Médico': [], 'Farmácia': [], 'Acolhimento': [] },
    acolhimentoFluxo: { recepcao: [], primeira_escuta: [], segunda_escuta: [] },
    currentCalling: {},
    document: { getElementById: () => null },
    localStorage: {
      getItem: k => (localStore.has(k) ? localStore.get(k) : null),
      setItem: (k, v) => localStore.set(k, String(v)),
      removeItem: k => localStore.delete(k)
    },
    sessionStorage: {
      getItem: k => (sessStore.has(k) ? sessStore.get(k) : null),
      setItem: (k, v) => sessStore.set(k, String(v)),
      removeItem: k => sessStore.delete(k)
    },
    getDataHojeRecife: () => '2026-12-13',
    updateAll: () => {},
    renderAcolhimentoFluxo: () => { renderAcolCalls++; },
    TextEncoder,
    TextDecoder,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    Date,
    Math
  };
  vm.runInNewContext(slice, ctx);

  ctx.enfileirarPacienteOffline({
    nome: 'Maria Acolhimento 1',
    setor: 'Acolhimento',
    etapa_fluxo: 'primeira_escuta',
    prioridade: 'geral',
    client_request_id: 'req_acol_off_1'
  }, 'Acolhimento ACS');

  ctx.enfileirarPacienteOffline({
    nome: 'João Acolhimento 2',
    setor: 'Acolhimento',
    etapa_fluxo: 'segunda_escuta',
    prioridade: 'prioritario',
    client_request_id: 'req_acol_off_2'
  }, 'Acolhimento 2ª Escuta');

  assert.equal(ctx.queues['Acolhimento'].length, 2);
  assert.equal(ctx.acolhimentoFluxo.primeira_escuta.length, 1);
  assert.equal(ctx.acolhimentoFluxo.segunda_escuta.length, 1);
  assert.equal(ctx.acolhimentoFluxo.primeira_escuta[0].offline_pendente, true);
  assert.ok(!Number.isNaN(new Date(ctx.acolhimentoFluxo.primeira_escuta[0].created_at).getTime()));
  assert.ok(renderAcolCalls >= 2);

  ctx.salvarEspelhoFilaContingencia();
  const esp = ctx.lerEspelhoFilaContingencia();
  assert.equal(esp.acolhimento.primeira_escuta.length, 0);
  assert.equal(esp.acolhimento.segunda_escuta.length, 0);
});
