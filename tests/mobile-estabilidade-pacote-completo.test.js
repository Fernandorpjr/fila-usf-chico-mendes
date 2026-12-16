const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const segSrc = fs.readFileSync(path.join(ROOT, 'lib', 'seguranca.js'), 'utf8');
const histSrc = fs.readFileSync(path.join(ROOT, 'lib', 'historico.js'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const prevSrc = fs.readFileSync(path.join(ROOT, 'public', 'receitas-previa.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');

const {
  SESSION_TTL_MS,
  isPublicApiRoute,
  shouldRefreshSession,
  warnIfWeakSessionSecret
} = require('../lib/seguranca');

test('Segurança e sessão deslizante: /config/metas-dia público e shouldRefreshSession preciso', () => {
  assert.equal(isPublicApiRoute('GET', '/config/metas-dia'), true);
  assert.equal(isPublicApiRoute('POST', '/config/metas-dia'), false);

  const now = Date.now();
  // Sessão faltando 2h (< 5h) -> deve renovar
  assert.equal(shouldRefreshSession({ exp: now + 2 * 60 * 60 * 1000 }), true);
  // Sessão faltando 8h (> 5h) -> não precisa renovar ainda
  assert.equal(shouldRefreshSession({ exp: now + 8 * 60 * 60 * 1000 }), false);
  // Sessão já expirada -> não renova
  assert.equal(shouldRefreshSession({ exp: now - 1000 }), false);
  assert.equal(shouldRefreshSession(null), false);
  assert.equal(typeof warnIfWeakSessionSecret, 'function');
  assert.ok(SESSION_TTL_MS >= 10 * 60 * 60 * 1000);
});

test('Backend Pacote Completo: sliding session, ETag inteiro, chat sob demanda, índices e auth admin padronizado', () => {
  assert.equal(serverSrc.includes('shouldRefreshSession(sess)'), true);
  assert.equal(serverSrc.includes('warnIfWeakSessionSecret();'), true);

  // /api/queues e /api/acolhimento/fluxo usam minuto inteiro para ETag funcionar com 304
  assert.equal(serverSrc.includes('FLOOR(EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0)::int AS espera_minutos'), true);
  assert.equal(serverSrc.includes('ROUND(EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0, 1) AS espera_minutos'), false);

  // Consultas de histórico usam intervalo sargable em America/Recife (ativando idx_call_history_created_at)
  assert.equal(serverSrc.includes('const SQL_HOJE_RECIFE_RANGE ='), true);
  const idxHist = serverSrc.indexOf("app.get('/api/history'");
  const idxHistFilt = serverSrc.indexOf("app.get('/api/history/filtered'");
  const histPublicSlice = serverSrc.slice(idxHist, idxHistFilt);
  assert.equal(histPublicSlice.includes('SQL_HOJE_RECIFE_RANGE'), true);
  assert.equal(histPublicSlice.includes("DATE(created_at AT TIME ZONE 'America/Sao_Paulo')"), false);
  const idxMonthly = serverSrc.indexOf("app.get('/api/history/monthly'");
  const idxAtt = serverSrc.indexOf("app.get('/api/attended'");
  const monthlySlice = serverSrc.slice(idxMonthly, idxAtt);
  assert.equal(monthlySlice.includes("EXTRACT(MONTH FROM created_at AT TIME ZONE 'America/Sao_Paulo')"), false);
  assert.equal(monthlySlice.includes("created_at >= ($1::timestamp AT TIME ZONE 'America/Recife')"), true);

  // Chat leve omite anexo_base64 na listagem e expõe GET /api/chat/anexo/:id
  const idxChatGet = serverSrc.indexOf("app.get('/api/chat/canais/:canal'");
  const idxChatAnexo = serverSrc.indexOf("app.get('/api/chat/anexo/:id'");
  assert.ok(idxChatGet > 0 && idxChatAnexo > idxChatGet);
  const chatGetSlice = serverSrc.slice(idxChatGet, idxChatAnexo);
  assert.equal(chatGetSlice.includes('AS tem_anexo'), true);
  assert.equal(chatGetSlice.includes('SELECT * FROM chat_channels WHERE canal = $1'), false);
  assert.equal(chatGetSlice.includes('responderJsonComEtag(req, res, result.rows)'), true);

  // Rotas admin aceitam isAdminAuthorized (cookie admin) e GET /api/agendamentos tem LIMIT
  assert.equal(serverSrc.includes("LIMIT 2000"), true);
  const idxClear = serverSrc.indexOf("app.post('/api/chat/canais/:canal/clear'");
  assert.equal(serverSrc.slice(idxClear, idxClear + 350).includes('isAdminAuthorized(req)'), true);
  const idxDelPost = serverSrc.indexOf("app.post('/api/agendamentos/:id/delete'");
  assert.equal(serverSrc.slice(idxDelPost, idxDelPost + 450).includes('isAdminAuthorized(req)'), true);
  assert.equal(histSrc.includes('req.session && req.session.role === \'admin\''), true);

  // Novos índices de performance
  assert.equal(serverSrc.includes('idx_agendamentos_data_horario'), true);
  assert.equal(serverSrc.includes('idx_notificacoes_setor_dismissed'), true);
  assert.equal(serverSrc.includes('idx_pending_voice_calls_proc_created'), true);
  assert.equal(serverSrc.includes('idx_ctrl_agendamentos_mes_ano'), true);
  assert.equal(segSrc.includes("p === '/config/metas-dia'"), true);
});

test('Frontend Estabilidade & Mobile: anti-falso-401, retry de sessão, debounce, chat sob demanda e DOM diffing', () => {
  assert.equal(appSrc.includes('function confirmarETratarSessaoExpirada()'), true);
  assert.equal(appSrc.includes('async function fetchSessionComRetry('), true);
  assert.equal(appSrc.includes('function agendarRevalidacaoSessaoSilenciosa()'), true);
  assert.equal(appSrc.includes("gateEl.classList.add('gate-checking')"), true);
  assert.equal(appSrc.includes('window._previaCapturaEmAndamento'), true);
  assert.equal(appSrc.includes('document.addEventListener(\'visibilitychange\', onVisibilityChangeDebounced)'), true);
  assert.equal(appSrc.includes('function setHtmlIfChanged('), true);
  assert.equal(appSrc.includes('async function carregarAnexoChatSobDemanda('), true);
  assert.equal(appSrc.includes("loadHistory({ skipDerived: true })"), true);

  // Bug das sub-abas de agendados corrigido para os IDs reais do HTML
  assert.equal(appSrc.includes("document.getElementById('subtab-btn-principal')"), true);
  assert.equal(appSrc.includes("document.getElementById('subtab-btn-historico')"), true);

  // Nenhum resto acidental de segHtml fora de renderSegundaEscutaScreen
  const segMatches = appSrc.match(/setHtmlIfChanged\(container, segHtml\)/g) || [];
  assert.equal(segMatches.length, 1);
});

test('Câmera Mobile & CSS Anti-Flickering: draft, createImageBitmap, inline opcional, overflow-x: clip e sem 100dvh', () => {
  assert.equal(prevSrc.includes('RECEPCAO_DRAFT_STORAGE_KEY'), true);
  assert.equal(prevSrc.includes('function salvarRascunhoRecepcaoPrevia('), true);
  assert.equal(prevSrc.includes('function restaurarRascunhoRecepcaoPrevia('), true);
  assert.equal(prevSrc.includes("createImageBitmap(file, { imageOrientation: 'from-image' })"), true);
  assert.equal(prevSrc.includes('function acionarCameraNativaPrevia()'), true);
  assert.equal(prevSrc.includes('async function abrirCameraInlinePrevia()'), true);
  assert.equal(prevSrc.includes('function fecharCameraInlinePrevia()'), true);

  // CSS Mobile anti-flickering sem alterar PC
  assert.equal(indexHtml.includes('html, body { overflow-x: hidden; }'), false);
  assert.equal(indexHtml.includes('body { overflow-x: clip; }'), true);
  assert.equal(indexHtml.includes('height: 100dvh !important;'), false);
  assert.equal(indexHtml.includes('max-height: 100dvh !important;'), false);
  assert.equal(indexHtml.includes('max-height: 92dvh;'), false);
  assert.equal(indexHtml.includes('backdrop-filter: none !important;'), true);
  assert.equal(indexHtml.includes('.gate-overlay.gate-checking'), true);
  assert.equal(indexHtml.includes('id="pr-btn-camera-inline"'), true);
  assert.equal(indexHtml.includes('id="pr-inline-camera-box"'), true);
  assert.equal(indexHtml.includes('onclick="acionarCameraNativaPrevia()"'), true);
});

test('Painéis Retráteis (Médico, Enfermagem, Dentista): minimizados por padrão com alertas mesmo fechados', () => {
  const formsSrc = fs.readFileSync(path.join(ROOT, 'public', 'formularios-pec.js'), 'utf8');
  const sisregSrc = fs.readFileSync(path.join(ROOT, 'public', 'regulacao-sisreg.js'), 'utf8');

  // 1. Resumo do Dia minimizado por padrão (só abre com === '1') e com alertas de intercorrência no cabeçalho
  assert.equal(appSrc.includes('function isResumoDiaExpandido(setorKey)'), true);
  assert.equal(appSrc.includes('function toggleResumoDiaSetor(setorKey)'), true);
  assert.equal(appSrc.includes('prof-summary-body${expandido ? \'\' : \' collapsed\'}'), true);
  assert.equal(appSrc.includes('prof-head-alert-pill--${headAlertNivel}'), true);
  assert.equal(appSrc.includes('prof-summary-quick-stats'), true);

  // 2. Bloco Atendidos Hoje nas abas de setor minimizado por padrão em <details>
  assert.equal(appSrc.includes('<details class="sector-attended-collapse"'), true);
  assert.equal(appSrc.includes('<details class="sector-attended-collapse" open'), false);

  // 3. Apoio Clínico & Regulação + Formulários Oficiais minimizados por padrão com alertas SISREG e Chat visíveis no cabeçalho
  assert.equal(formsSrc.includes("localStorage.getItem(`usf_pec_forms_collapsed_${setorKey}`) !== '0'"), true);
  assert.equal(formsSrc.includes('function isPainelApoioClinicoExpandido(setorKey)'), true);
  assert.equal(formsSrc.includes('function togglePainelApoioClinico(setorKey)'), true);
  assert.equal(formsSrc.includes('clinical-deck-body${apoioExpandido ? \'\' : \' collapsed\'}'), true);
  assert.equal(formsSrc.includes('clinical-alert-pill--sisreg'), true);
  assert.equal(formsSrc.includes('clinical-alert-pill--chat'), true);

  // 4. Sincronização de alertas (SISREG + Chat) no cabeçalho minimizado
  assert.equal(appSrc.includes('function atualizarAlertasMinimizadosSetores()'), true);
  assert.equal(appSrc.includes('function abrirChatDoAlertaSetor(event, setor)'), true);
  assert.equal(sisregSrc.includes('.clinical-alert-pill--sisreg'), true);
  assert.equal(sisregSrc.includes('atualizarAlertasMinimizadosSetores'), true);

  // 5. CSS de colapso e destaques de alerta preservando contratos anteriores
  assert.equal(indexHtml.includes('.prof-summary-body.collapsed { display: none; }'), true);
  assert.equal(indexHtml.includes('.clinical-deck-body.collapsed { display: none; }'), true);
  assert.equal(indexHtml.includes('.clinical-alert-pill--sisreg'), true);
  assert.equal(indexHtml.includes('.clinical-alert-pill--chat'), true);
  assert.equal(indexHtml.includes('.prof-head-alert-pill--danger'), true);
});

test('Fase 1 #4: window.fetch aplica timeout automático (18s padrão / 55s rotas longas), limpa timers e loopData1 detecta queda sem cascata', async () => {
  const vm = require('node:vm');

  const idxApiUrl = appSrc.indexOf('const API_URL =');
  const idxGateExpiry = appSrc.indexOf('const GATE_EXPIRY_MS =');
  assert.ok(idxApiUrl >= 0 && idxGateExpiry > idxApiUrl);
  const fetchBlock = appSrc.slice(idxApiUrl, idxGateExpiry);

  const idxIsErroRede = appSrc.indexOf('function isErroDeRede(err)');
  const idxVerificarAgora = appSrc.indexOf('async function verificarConexaoAgora(manual)');
  assert.ok(idxIsErroRede > 0 && idxVerificarAgora > idxIsErroRede);
  const netBlock = appSrc.slice(idxIsErroRede, idxVerificarAgora);

  const idxLoop1 = appSrc.indexOf('async function loopData1()');
  const idxLoop2 = appSrc.indexOf('async function loopData2()');
  assert.ok(idxLoop1 > 0 && idxLoop2 > idxLoop1);
  const loop1Block = appSrc.slice(idxLoop1, idxLoop2);

  let nextTimerId = 1;
  const timersAtivos = new Map();
  const chamadasOriginais = [];
  const chamadasFallback = [];
  let espelhoRestaurado = 0;
  let originalFetchHandler = async () => ({
    ok: true,
    status: 200,
    json: async () => ({})
  });

  const noopEl = () => ({
    classList: {
      contains: () => false,
      add: () => {},
      remove: () => {},
      toggle: () => {}
    },
    textContent: '',
    title: ''
  });

  const ctx = {
    window: { location: { hostname: 'localhost', search: '' } },
    navigator: { onLine: true },
    document: {
      hidden: false,
      getElementById: noopEl
    },
    localStorage: { getItem: () => 'dev-test-1' },
    Headers,
    URLSearchParams,
    DOMException,
    AbortController,
    FormData: typeof FormData === 'function' ? FormData : undefined,
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timersAtivos.set(id, { fn, ms });
      return id;
    },
    clearTimeout: id => {
      timersAtivos.delete(id);
    },
    showToast: () => {},
    _dispositivoAtualId: 'dev-test-1',
    netEstadoAtual: 'online',
    netFalhasConsecutivas: 0,
    socketConnected: true,
    _historySeq: 0,
    _syncFallbackAtivo: false,
    isPausado: false,
    isDentroDoHorario: () => true,
    getMeuSetorAtivo: () => 'Médico',
    obterIdentificacaoRemetenteChat: () => ({ setor: 'Médico' }),
    startPolling1: () => {},
    aplicarDadosCurrentCalling: () => {},
    aplicarDadosQueues: () => {},
    aplicarDadosAcolhimentoFluxo: () => {},
    aplicarDadosHistory: () => {},
    aplicarDadosNotificacoes: () => {},
    aplicarDadosChatResumo: async () => {},
    aplicarDadosAttended: () => {},
    aplicarDadosPendingVoiceCalls: async () => {},
    restaurarEspelhoFilaContingenciaSeVazio: () => { espelhoRestaurado++; },
    loadQueues: async () => { chamadasFallback.push('queues'); },
    loadCurrentCalling: async () => { chamadasFallback.push('currentCalling'); },
    loadHistory: async () => { chamadasFallback.push('history'); },
    loadAttended: async () => { chamadasFallback.push('attended'); },
    loadAcolhimentoFluxo: async () => { chamadasFallback.push('acolhimento'); },
    loadNotificacoes: async () => { chamadasFallback.push('notificacoes'); },
    loadPendingVoiceCalls: async () => { chamadasFallback.push('voice'); },
    handleSessaoExpirada: () => {},
    Promise,
    Error,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    console
  };

  ctx.window.fetch = (resource, cfg) => {
    chamadasOriginais.push({
      resource: typeof resource === 'string' ? resource : String(resource?.url || ''),
      signal: cfg?.signal || null
    });
    return originalFetchHandler(resource, cfg);
  };
  ctx.fetch = ctx.window.fetch;

  vm.createContext(ctx);
  vm.runInContext(
    `${fetchBlock}\nfetch = window.fetch;\nwindow.resolverTimeoutApiFetch = resolverTimeoutApiFetch;\nwindow.executarOriginalFetchComTimeout = executarOriginalFetchComTimeout;\nwindow.FETCH_TIMEOUT_PADRAO_MS = FETCH_TIMEOUT_PADRAO_MS;\nwindow.FETCH_TIMEOUT_LONGO_MS = FETCH_TIMEOUT_LONGO_MS;\nwindow.setGateAuth = v => { isGateAuthenticated = v; };\n${netBlock}\n${loop1Block}\nwindow.fetchWrapped = window.fetch;\nwindow.loopData1 = loopData1;\nwindow.isErroDeRede = isErroDeRede;`,
    ctx
  );

  // 1. Verifica faixas seguras de timeout (15-20s padrão, 45-60s rotas longas e payloads > 50 KB)
  assert.equal(ctx.window.FETCH_TIMEOUT_PADRAO_MS >= 15000 && ctx.window.FETCH_TIMEOUT_PADRAO_MS <= 20000, true);
  assert.equal(ctx.window.FETCH_TIMEOUT_LONGO_MS >= 45000 && ctx.window.FETCH_TIMEOUT_LONGO_MS <= 60000, true);
  assert.equal(ctx.window.resolverTimeoutApiFetch('http://localhost:3000/api/sync?setor=Medico', {}), 18000);
  assert.equal(ctx.window.resolverTimeoutApiFetch('http://localhost:3000/api/patients', { method: 'POST', body: '{"nome":"Ana"}' }), 18000);
  assert.equal(ctx.window.resolverTimeoutApiFetch('http://localhost:3000/api/call-next/M%C3%A9dico', { method: 'POST' }), 18000);
  assert.equal(ctx.window.resolverTimeoutApiFetch('http://localhost:3000/api/patients/10/previa-receita', { method: 'POST' }), 55000);
  assert.equal(ctx.window.resolverTimeoutApiFetch('http://localhost:3000/api/sisreg/analisar', { method: 'POST' }), 55000);
  assert.equal(ctx.window.resolverTimeoutApiFetch('http://localhost:3000/api/sisreg/catalogo/importar', { method: 'POST' }), 55000);
  assert.equal(ctx.window.resolverTimeoutApiFetch('/api/mobile-scan/abc123/upload', { method: 'POST' }), 55000);
  assert.equal(ctx.window.resolverTimeoutApiFetch('http://localhost:3000/api/tts', { method: 'POST' }), 55000);
  assert.equal(ctx.window.resolverTimeoutApiFetch('http://localhost:3000/api/history/filtered', {}), 55000);
  assert.equal(ctx.window.resolverTimeoutApiFetch('http://localhost:3000/api/admin/relatorio-prioridade-busca', {}), 55000);
  assert.equal(ctx.window.resolverTimeoutApiFetch('http://localhost:3000/api/chat/canais/geral', { method: 'POST', body: 'x'.repeat(55000) }), 55000);

  // 2. Rede travada (blackhole sem resposta com navigator.onLine = true) -> aborta no timeout e limpa timer
  timersAtivos.clear();
  chamadasOriginais.length = 0;
  originalFetchHandler = () => new Promise(() => {}); // nunca resolve
  const reqTravada = ctx.window.fetchWrapped('http://localhost:3000/api/queues');
  assert.equal(timersAtivos.size, 1);
  const [tid1, timer1] = Array.from(timersAtivos.entries())[0];
  assert.equal(timer1.ms, 18000);
  assert.equal(chamadasOriginais[0].signal.aborted, false);
  timer1.fn(); // dispara timeout de 18s
  await assert.rejects(reqTravada, err => {
    assert.equal(err.name, 'AbortError');
    assert.equal(ctx.window.isErroDeRede(err), true);
    return true;
  });
  assert.equal(chamadasOriginais[0].signal.aborted, true);
  assert.equal(timersAtivos.has(tid1), false);
  assert.equal(timersAtivos.size, 0);

  // 3. Resposta rápida limpa o timer sem vazamentos + AbortSignal do chamador (ex.: probe 5s) aborta antes e limpa timer externo
  originalFetchHandler = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
  const rOk = await ctx.window.fetchWrapped('http://localhost:3000/api/queues');
  assert.equal(rOk.status, 200);
  assert.equal(timersAtivos.size, 0);

  const callerCtrl = new AbortController();
  originalFetchHandler = () => new Promise(() => {});
  const reqCallerAbort = ctx.window.fetchWrapped('http://localhost:3000/api/health', { signal: callerCtrl.signal });
  assert.equal(timersAtivos.size, 1);
  assert.equal(Array.from(timersAtivos.values())[0].ms, 55000);
  callerCtrl.abort();
  await assert.rejects(reqCallerAbort, err => err && err.name === 'AbortError');
  assert.equal(timersAtivos.size, 0);

  // 4. loopData1 com 2 timeouts seguidos: NÃO dispara 7 fallbacks, vai online -> unstable -> offline, restaura espelho e volta ao online quando responde
  ctx.window.setGateAuth(true);
  chamadasOriginais.length = 0;
  chamadasFallback.length = 0;
  espelhoRestaurado = 0;

  originalFetchHandler = () => new Promise(() => {});
  const pLoop1 = ctx.window.loopData1();
  assert.equal(timersAtivos.size, 1);
  Array.from(timersAtivos.values())[0].fn();
  await pLoop1;
  assert.equal(chamadasOriginais.length, 1);
  assert.equal(chamadasFallback.length, 0);
  assert.equal(ctx.netEstadoAtual, 'unstable');
  assert.equal(espelhoRestaurado, 1);

  const pLoop2 = ctx.window.loopData1();
  assert.equal(timersAtivos.size, 1);
  Array.from(timersAtivos.values())[0].fn();
  await pLoop2;
  assert.equal(chamadasOriginais.length, 2);
  assert.equal(chamadasFallback.length, 0);
  assert.equal(ctx.netEstadoAtual, 'offline');
  assert.equal(espelhoRestaurado, 2);

  // Recupera ao voltar a responder 200 OK
  originalFetchHandler = async () => ({ ok: true, status: 200, json: async () => ({}) });
  await ctx.window.loopData1();
  assert.equal(ctx.netEstadoAtual, 'online');
  assert.equal(ctx.netFalhasConsecutivas, 0);

  // Aguarda microtasks da reconexão (offline -> online) e zera contador antes de simular HTTP 500
  await new Promise(r => setImmediate(r));
  chamadasFallback.length = 0;

  // Erro HTTP 500 (servidor respondeu, não é queda de rede) -> mantém fallback legado
  originalFetchHandler = async () => ({ ok: false, status: 500, json: async () => ({}) });
  await ctx.window.loopData1();
  assert.equal(ctx._syncFallbackAtivo, true);
  assert.equal(chamadasFallback.length, 7);
});

