const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const vercelJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));

function extractFnSlice(src, startMarker, endMarker) {
  const i1 = src.indexOf(startMarker);
  const i2 = src.indexOf(endMarker, i1);
  assert.ok(i1 >= 0, `Start marker missing: ${startMarker}`);
  assert.ok(i2 > i1, `End marker missing: ${endMarker}`);
  return src.slice(i1, i2);
}

test('Prorrogação temporária hoje (02/12/2026 até 21h45 Recife) funciona e expira automaticamente depois das 21h45', () => {
  // 1. Extrair e validar lógica do backend (aplicarPisoExpedienteExtra)
  const serverFloorSlice = extractFnSlice(
    serverSrc,
    'const EXPEDIENTE_EXTRA_PADRAO_ATE_ISO =',
    'const _pisoInicialExp ='
  );
  const serverCtx = {};
  vm.runInNewContext(serverFloorSlice, serverCtx);

  const dentro2045 = Date.parse('2026-12-02T20:45:00-03:00');
  const dentro2144 = Date.parse('2026-12-02T21:44:59-03:00');
  const depois2145 = Date.parse('2026-12-02T21:45:01-03:00');
  const amanha1830 = Date.parse('2026-12-03T18:30:00-03:00');

  const cfg2045 = serverCtx.aplicarPisoExpedienteExtra('', dentro2045);
  assert.equal(cfg2045.extraAteIso, '2026-12-03T00:45:00.000Z');
  assert.equal(dentro2045 < cfg2045.extraAteMs, true);

  const cfg2144 = serverCtx.aplicarPisoExpedienteExtra('', dentro2144);
  assert.equal(dentro2144 < cfg2144.extraAteMs, true);

  const cfg2145 = serverCtx.aplicarPisoExpedienteExtra('', depois2145);
  assert.equal(cfg2145.extraAteMs, 0);

  const cfgAmanha = serverCtx.aplicarPisoExpedienteExtra('', amanha1830);
  assert.equal(cfgAmanha.extraAteMs, 0);

  // 2. Extrair e validar isDentroDoHorario + EXPEDIENTE_EXTRA_HOJE_ATE_MS do frontend
  const appTimeSlice = extractFnSlice(
    appSrc,
    'const EXPEDIENTE_EXTRA_HOJE_ATE_MS =',
    'function atualizarBotaoMutirao()'
  );

  function evalFrontDentroHorario(nowIso) {
    const fakeNow = Date.parse(nowIso);
    function FakeDate(...args) {
      if (args.length === 0) return new Date(fakeNow);
      return new Date(...args);
    }
    FakeDate.now = () => fakeNow;
    FakeDate.parse = Date.parse;
    FakeDate.UTC = Date.UTC;
    const ctx = {
      Date: FakeDate,
      Intl,
      parseInt,
      Number,
      Boolean,
      String
    };
    vm.runInNewContext(appTimeSlice, ctx);
    return ctx.isDentroDoHorario();
  }

  assert.equal(evalFrontDentroHorario('2026-12-02T20:45:00-03:00'), true);
  assert.equal(evalFrontDentroHorario('2026-12-02T21:44:59-03:00'), true);
  assert.equal(evalFrontDentroHorario('2026-12-02T21:45:01-03:00'), false);
  assert.equal(evalFrontDentroHorario('2026-12-03T18:30:00-03:00'), false);
});

test('responderJsonComEtag gera ETag W/"...", evita cache compartilhado e responde 304 no If-None-Match', () => {
  const etagSlice = extractFnSlice(
    serverSrc,
    'function responderJsonComEtag(req, res, payload)',
    '// === BLOQUEIO POR HORÁRIO'
  );
  const ctx = { crypto, Buffer };
  vm.runInNewContext(etagSlice, ctx);

  function createMockRes() {
    const headers = {};
    return {
      headers,
      statusCode: 200,
      contentType: null,
      body: undefined,
      ended: false,
      set(k, v) { headers[k.toLowerCase()] = v; },
      removeHeader(k) { delete headers[k.toLowerCase()]; },
      status(code) { this.statusCode = code; return this; },
      type(t) { this.contentType = t; return this; },
      send(b) { this.body = b; return this; },
      end() { this.ended = true; return this; }
    };
  }

  const payload = { ok: true, itens: [1, 2, 3] };
  const res1 = createMockRes();
  ctx.responderJsonComEtag({ headers: {} }, res1, payload);

  assert.equal(res1.statusCode, 200);
  assert.match(res1.headers.etag, /^W\/"[0-9a-f]+-[0-9a-f]{16}"$/);
  assert.equal(res1.headers['cache-control'], 'private, no-cache, must-revalidate');
  assert.equal(res1.headers['surrogate-control'], 'no-store');
  assert.equal(res1.body, JSON.stringify(payload));

  const res2 = createMockRes();
  ctx.responderJsonComEtag({ headers: { 'if-none-match': res1.headers.etag } }, res2, payload);
  assert.equal(res2.statusCode, 304);
  assert.equal(res2.ended, true);
  assert.equal(res2.body, undefined);

  const res3 = createMockRes();
  ctx.responderJsonComEtag({ headers: { 'if-none-match': res1.headers.etag } }, res3, { ok: true, itens: [1, 2, 4] });
  assert.equal(res3.statusCode, 200);
  assert.notEqual(res3.headers.etag, res1.headers.etag);
});

test('Bloco 2 SQL & Vercel/Neon: elimina loops N+1, protege initDB por versão e otimiza chat/ETag', () => {
  // 1. Pool & Express & Vercel config
  assert.equal(serverSrc.includes('allowExitOnIdle: true'), true);
  assert.equal(serverSrc.includes("limit: '4.4mb'"), true);
  assert.equal(vercelJson.functions['server.js'].maxDuration, 120);
  assert.equal(vercelJson.functions['api/**/*'].maxDuration, 120);

  // 2. initDB version guard + composite indexes
  assert.equal(serverSrc.includes('const DB_SCHEMA_VERSION ='), true);
  assert.equal(serverSrc.includes("chave = 'db_schema_version'"), true);
  assert.equal(serverSrc.includes('idx_patients_setor_status'), true);
  assert.equal(serverSrc.includes('idx_patients_status_created'), true);
  assert.equal(serverSrc.includes('idx_call_history_created_at'), true);
  assert.equal(serverSrc.includes('idx_chat_channels_canal_id'), true);

  // 3. /api/current-calling sem loop for(SETORES), usando CTE única e projeção LGPD segura
  const idxCurr = serverSrc.indexOf("app.get('/api/current-calling'");
  const idxDashMetrics = serverSrc.indexOf("app.get('/api/dashboard/metrics'", idxCurr);
  const currSlice = serverSrc.slice(idxCurr, idxDashMetrics);
  assert.equal(currSlice.includes('for (const setor of SETORES)'), false);
  assert.equal(currSlice.includes('DISTINCT ON (setor'), true);
  assert.equal(currSlice.includes('responderJsonComEtag(req, res,'), true);
  assert.equal(currSlice.includes('exames_coleta'), false);
  assert.equal(currSlice.includes('cartao_sus'), false);

  // 4. /api/chat/unread/:setor e /api/chat/resumo/:setor em consulta única (sem loop N+1)
  const idxUnread = serverSrc.indexOf("app.get('/api/chat/unread/:setor'");
  const idxPresenca = serverSrc.indexOf("app.post('/api/chat/presenca'");
  const chatSummarySlice = serverSrc.slice(idxUnread, idxPresenca);
  assert.equal(chatSummarySlice.includes('for (const canal of CANAIS_CHAT)'), false);
  assert.equal(chatSummarySlice.includes('unnest($1::text[])'), true);
  assert.equal(chatSummarySlice.includes("app.get('/api/chat/resumo/:setor'"), true);
  assert.equal(chatSummarySlice.includes(', anexo_base64'), false);
  assert.equal(chatSummarySlice.includes('SELECT *'), false);

  // 5. ETag aplicado nas rotas quentes de polling
  for (const route of [
    "app.get('/api/queues'",
    "app.get('/api/history'",
    "app.get('/api/tv/history'",
    "app.get('/api/acolhimento/fluxo'"
  ]) {
    const idx = serverSrc.indexOf(route);
    assert.ok(idx >= 0, `Route not found: ${route}`);
    const slice = serverSrc.slice(idx, idx + 1500);
    assert.equal(slice.includes('responderJsonComEtag(req, res,'), true, `${route} should use responderJsonComEtag`);
  }

  // 6. Reordenações em lote via unnest (sem loop de UPDATE individual)
  const idxReord = serverSrc.indexOf('async function reordenarFilaSetor');
  const idxFixar = serverSrc.indexOf('async function fixarPrioritarioNoTopoDaFila');
  const reordSlice = serverSrc.slice(idxReord, idxFixar);
  assert.equal(reordSlice.includes('FROM unnest($1::int[], $2::int[], $3::smallint[])'), true);

  // 7. Frontend loadAllChannels consome /chat/resumo/:setor em 1 única chamada por ciclo
  const idxLoadAll = appSrc.indexOf('async function loadAllChannels()');
  const idxFmt = appSrc.indexOf('function formatarRotuloDataChatRecife');
  const loadAllSlice = appSrc.slice(idxLoadAll, idxFmt);
  assert.equal(loadAllSlice.includes('/chat/resumo/'), true);
  assert.equal(loadAllSlice.includes('getVisibleCanais().map(c => loadChannelMessages'), false);
});

test('Enfermeira Renata Célia está cadastrada no setor Enfermagem, agendamentos, formulários e SISREG', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const regJs = fs.readFileSync(path.join(ROOT, 'public', 'regulacao-sisreg.js'), 'utf8');
  const { inferirSetorDestinoDevolucao } = require('../lib/sisreg');

  assert.equal(serverSrc.includes("'Renata Célia', 'Enfermeira – Estratégia Saúde da Família'"), true);
  assert.equal(serverSrc.includes("profNorm.includes('renata')"), true);
  assert.match(appSrc, /'Enfermagem':[\s\S]{0,180}profissionais:\s*\[[^\]]*'Renata Célia'/);
  assert.equal(appSrc.includes("'renata célia': 'Enfermeira – Estratégia Saúde da Família'"), true);
  assert.equal(regJs.includes("'Renata Célia'"), true);
  assert.equal(inferirSetorDestinoDevolucao('Exame pendente', 'Renata Célia'), 'Enfermagem');

  const ocorrenciasHtml = indexHtml.match(/Renata Célia/g) || [];
  assert.equal(ocorrenciasHtml.length >= 4, true, 'Renata Célia deve aparecer nos 4 selects de filtros/agendamento');
});

test('Sincronização unificada (/api/sync e /api/tv/sync), TTS paralelo ao sino e limpeza de pendências de voz', () => {
  const histLib = fs.readFileSync(path.join(ROOT, 'lib', 'historico.js'), 'utf8');

  // 1. Pool ampliado + rotas /api/tv/sync e /api/sync com ETag, mantendo rotas legadas
  assert.match(serverSrc, /max:\s*10\b/);
  assert.equal(serverSrc.includes("app.get('/api/tv/sync'"), true);
  assert.equal(serverSrc.includes("app.get('/api/sync'"), true);
  assert.equal(serverSrc.includes("app.get('/api/queues'"), true);
  assert.equal(serverSrc.includes("app.get('/api/current-calling'"), true);
  assert.equal(serverSrc.includes("app.get('/api/history'"), true);
  assert.equal(serverSrc.includes("app.get('/api/tv/history'"), true);

  const idxTvSync = serverSrc.indexOf("app.get('/api/tv/sync'");
  const idxSync = serverSrc.indexOf("app.get('/api/sync'");
  assert.ok(idxTvSync > 0 && idxSync > idxTvSync);
  const tvSyncSlice = serverSrc.slice(idxTvSync, idxSync);
  assert.equal(tvSyncSlice.includes('responderJsonComEtag(req, res,'), true);
  const syncSlice = serverSrc.slice(idxSync, idxSync + 3800);
  assert.equal(syncSlice.includes('responderJsonComEtag(req, res,'), true);
  assert.equal(syncSlice.includes('acolhimentoFluxo'), true);

  // 2. Frontend: loopData1 usa /tv/sync e /sync com fallback automático e DOM diffing
  const idxLoop1 = appSrc.indexOf('async function loopData1()');
  const idxLoop2 = appSrc.indexOf('async function loopData2()');
  const loop1Slice = appSrc.slice(idxLoop1, idxLoop2);
  assert.equal(loop1Slice.includes('/tv/sync'), true);
  assert.equal(loop1Slice.includes('/sync?'), true);
  assert.equal(loop1Slice.includes('loadQueues()'), true);
  assert.equal(loop1Slice.includes('loadCurrentCalling()'), true);

  // 3. Sem chamadas duplicadas de /busca-ativa/resumo em loadQueues e loadAcolhimentoFluxo
  const idxLoadQueues = appSrc.indexOf('async function loadQueues()');
  const idxLoadCurr = appSrc.indexOf('async function loadCurrentCalling()');
  assert.equal(appSrc.slice(idxLoadQueues, idxLoadCurr).includes('/busca-ativa/resumo'), false);
  const idxLoadAcol = appSrc.indexOf('async function loadAcolhimentoFluxo()');
  const idxRenderAcol = appSrc.indexOf('function renderAcolhimentoFluxo()');
  assert.equal(appSrc.slice(idxLoadAcol, idxRenderAcol).includes('/busca-ativa/resumo'), false);

  // 4. Assinaturas de diffing e TTS em paralelo com o sino
  assert.equal(appSrc.includes('let _lastQueuesSig ='), true);
  assert.equal(appSrc.includes('let _lastAcolFluxoSig ='), true);
  assert.equal(appSrc.includes('let _lastAttendedSig ='), true);
  const idxSpeechQueue = appSrc.indexOf('async function processSpeechQueue()');
  const idxFmtVoz = appSrc.indexOf('function formatarTextoVozClinica(');
  const speechSlice = appSrc.slice(idxSpeechQueue, idxFmtVoz);
  assert.ok(
    speechSlice.indexOf('obterDadosTtsBrasileiro(') > 0 &&
    speechSlice.indexOf('obterDadosTtsBrasileiro(') < speechSlice.indexOf('await playChime()'),
    'TTS deve iniciar em paralelo antes de aguardar o término do sino'
  );

  // 5. Limpeza de pending_voice_calls expiradas (> 2h) mesmo sem ack
  assert.equal(histLib.includes("INTERVAL '2 hours'"), true);
});

test('Fase 3 (#8A SQL Indexável & Fuso Recife): zero America/Sao_Paulo no backend e zero WHERE DATE(... AT TIME ZONE) não-indexável', () => {
  const vm = require('node:vm');
  const libDir = path.join(ROOT, 'lib');
  const libFiles = fs.readdirSync(libDir).filter(f => f.endsWith('.js'));

  const allBackend = [
    { name: 'server.js', src: serverSrc },
    ...libFiles.map(f => ({ name: `lib/${f}`, src: fs.readFileSync(path.join(libDir, f), 'utf8') }))
  ];

  for (const file of allBackend) {
    assert.equal(
      file.src.includes('America/Sao_Paulo'),
      false,
      `${file.name} não deve mais usar fuso America/Sao_Paulo`
    );
    assert.equal(
      /\b(?:WHERE|AND)\s+DATE\([^)]*AT TIME ZONE/i.test(file.src),
      false,
      `${file.name} não deve filtrar usando WHERE/AND DATE(... AT TIME ZONE ...)`
    );
  }

  // Extrai e valida a saída SQL dos helpers sargables em America/Recife
  const idxHelpersStart = serverSrc.indexOf('function sqlHojeRecifeRange(');
  const idxHelpersEnd = serverSrc.indexOf('function responderErroInterno(');
  assert.ok(idxHelpersStart > 0 && idxHelpersEnd > idxHelpersStart);
  const helpersCode = serverSrc.slice(idxHelpersStart, idxHelpersEnd);

  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(helpersCode, ctx);

  const hojeSql = ctx.sqlHojeRecifeRange('criado_em');
  assert.equal(hojeSql.includes('criado_em >='), true);
  assert.equal(hojeSql.includes('criado_em <'), true);
  assert.equal(hojeSql.includes("AT TIME ZONE 'America/Recife'"), true);

  const diaSql = ctx.sqlDiaRecifeRange('created_at', '$1::date');
  assert.equal(diaSql.includes('created_at >= (($1::date)::timestamp'), true);
  assert.equal(diaSql.includes("created_at < ((($1::date) + INTERVAL '1 day')::timestamp"), true);

  const manhaSql = ctx.sqlTurnoDiaRecifeRange('created_at', 'manha', '$1::date');
  const tardeSql = ctx.sqlTurnoDiaRecifeRange('created_at', 'tarde', '$1::date');
  assert.equal(manhaSql.includes("INTERVAL '12 hours'"), true);
  assert.equal(tardeSql.includes("INTERVAL '12 hours'"), true);

  const periodoSql = ctx.sqlPeriodoRecifeRange('data_hora', '$1::date', '$2::date');
  assert.equal(periodoSql.includes('data_hora >= (($1::date)::timestamp'), true);
  assert.equal(periodoSql.includes("data_hora < ((($2::date) + INTERVAL '1 day')::timestamp"), true);

  // Corrige bug de cálculo de gargalo > 30 min sem deslocamento duplo de timezone
  assert.equal(serverSrc.includes("AND created_at < (NOW() - INTERVAL '30 minutes')"), true);
  assert.equal(serverSrc.includes("NOW() AT TIME ZONE 'America/Recife' - INTERVAL '30 minutes'"), false);
});

test('Fase 3 (#8B Receitas Leves): anexarResumoPrevias lê tem_imagem/qtd_anexos/anexos_meta sem descompactar TOAST e salvarPreviaReceita grava metadados leves', async () => {
  const receitasPath = path.join(ROOT, 'lib', 'receitas.js');
  const receitasSrc = fs.readFileSync(receitasPath, 'utf8');
  const { salvarPreviaReceita, anexarResumoPrevias } = require('../lib/receitas');

  const idxAnexar = receitasSrc.indexOf('async function anexarResumoPrevias(');
  const idxEndAnexar = receitasSrc.indexOf('const PROMPT_OCR_RECEITA');
  assert.ok(idxAnexar > 0 && idxEndAnexar > idxAnexar);
  const anexarSlice = receitasSrc.slice(idxAnexar, idxEndAnexar);

  assert.equal(anexarSlice.includes('tem_imagem'), true);
  assert.equal(anexarSlice.includes('qtd_anexos'), true);
  assert.equal(anexarSlice.includes('anexos_meta'), true);
  assert.equal(anexarSlice.includes('imagem_base64'), false);
  assert.equal(anexarSlice.includes('LENGTH('), false);
  assert.equal(anexarSlice.includes('jsonb_array_elements'), false);

  const queries = [];
  let storedRow = null;
  const mockDb = {
    async query(sql, params = []) {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      queries.push({ sql: s, params });
      if (s.startsWith('INSERT INTO receitas_previas')) {
        const metaParsed = params[19] ? JSON.parse(params[19]) : null;
        storedRow = {
          id: 10,
          patient_id: params[0],
          tipo_receita: params[1],
          medicamentos: params[2],
          data_emissao: params[3],
          data_vencimento: params[4],
          dias_restantes: params[5],
          urgencia: params[6],
          paciente_nome_ocr: params[7],
          paciente_cns: params[8],
          medico_emitente: params[9],
          confianca: params[10],
          fila_sugerida: params[11],
          observacoes: params[12],
          dados_extras: params[14] ? JSON.parse(params[14]) : null,
          itens_medicamentos: params[16] ? JSON.parse(params[16]) : null,
          status_revisao: 'pendente',
          revisado_por: null,
          tem_imagem: params[17],
          qtd_anexos: params[18],
          anexos_meta: metaParsed
        };
        return { rows: [storedRow] };
      }
      if (s.includes('FROM receitas_previas WHERE patient_id = ANY(')) {
        assert.equal(s.includes('imagem_base64'), false);
        assert.equal(s.includes('jsonb_array_elements'), false);
        return { rows: storedRow ? [storedRow] : [] };
      }
      return { rows: [] };
    }
  };

  const saved = await salvarPreviaReceita(mockDb, 77, {
    tipo_receita: 'comum',
    medicamentos: 'Losartana 50mg',
    anexos: [
      { id: 'a1', categoria: 'receita_branca', rotulo: 'Frente', imagem_base64: 'data:image/jpeg;base64,' + 'A'.repeat(40) },
      { id: 'a2', categoria: 'receita_branca', rotulo: 'Verso', imagem_base64: 'data:image/jpeg;base64,' + 'B'.repeat(40) }
    ]
  });

  const insCall = queries.find(q => q.sql.startsWith('INSERT INTO receitas_previas'));
  assert.ok(insCall);
  assert.equal(insCall.params[17], true);
  assert.equal(insCall.params[18], 2);
  const parsedMeta = JSON.parse(insCall.params[19]);
  assert.equal(parsedMeta.length, 2);
  assert.equal(parsedMeta[0].id, 'a1');
  assert.equal(parsedMeta[0].rotulo, 'Frente');
  assert.equal(parsedMeta[0].imagem_base64, undefined);
  assert.equal(saved.tem_imagem, true);
  assert.equal(saved.qtd_anexos, 2);

  const queueRows = [{ id: 77 }];
  await anexarResumoPrevias(queueRows, mockDb);
  assert.ok(queueRows[0].previa_receita);
  assert.equal(queueRows[0].previa_receita.tem_imagem, true);
  assert.equal(queueRows[0].previa_receita.qtd_anexos, 2);
  assert.equal(queueRows[0].previa_receita.anexos_meta.length, 2);
});

test('Fase 3 (#13 Multi-Consultório na TV): backend retorna chamandoAtivos por sala sem vazar dados clínicos e TV limita cards simultâneos', () => {
  const vm = require('node:vm');
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');

  // 1. Backend (/api/current-calling e consultarCurrentCallingPayload) retorna chamandoAtivos por sala sem vazar LGPD/categoria clínica
  const idxCurr = serverSrc.indexOf("app.get('/api/current-calling'");
  const currEnd = serverSrc.indexOf('// ====== DASHBOARD METRICS ======');
  assert.ok(idxCurr > 0 && currEnd > idxCurr);
  const currRouteSlice = serverSrc.slice(idxCurr, currEnd);
  assert.equal(currRouteSlice.includes('chamando_salas'), true);
  assert.equal(currRouteSlice.includes('chamandoAtivos: chamandoRows'), true);
  assert.equal(currRouteSlice.includes('eh_prioritario'), true);
  assert.equal(currRouteSlice.includes('tipo_prioridade'), false);
  assert.equal(currRouteSlice.includes('cartao_sus'), false);

  const idxConsult = serverSrc.indexOf('async function consultarCurrentCallingPayload()');
  const consultEnd = serverSrc.indexOf('async function consultarTvHistoryRows()');
  assert.ok(idxConsult > 0 && consultEnd > idxConsult);
  const consultSlice = serverSrc.slice(idxConsult, consultEnd);
  assert.equal(consultSlice.includes('chamando_salas'), true);
  assert.equal(consultSlice.includes('chamandoAtivos: chamandoRows'), true);
  assert.equal(consultSlice.includes('eh_prioritario'), true);
  assert.equal(consultSlice.includes('tipo_prioridade'), false);
  assert.equal(consultSlice.includes('cartao_sus'), false);

  // 2. Frontend: aplicarDadosCurrentCalling popula chamandoAtivos e obterChamadasSimultaneasPainel controla deduplicação e limite
  assert.equal(appSrc.includes('let chamandoAtivos = [];'), true);
  assert.equal(appSrc.includes('const MAX_CARDS_SIMULTANEOS_TV = 3;'), true);
  assert.equal(appSrc.includes('chamandoAtivos = Array.isArray(d.chamandoAtivos)'), true);

  const idxStartHelpers = appSrc.indexOf('function normalizarTextoPainelKey(val)');
  const idxUpdatePainel = appSrc.indexOf('function updatePainel()');
  assert.ok(idxStartHelpers > 0 && idxUpdatePainel > idxStartHelpers);
  const helpersSrc = appSrc.slice(idxStartHelpers, idxUpdatePainel);

  const ctx = { MAX_CARDS_SIMULTANEOS_TV: 3 };
  vm.createContext(ctx);
  vm.runInContext(helpersSrc, ctx);

  // Cenário A: 2 médicos chamando simultaneamente no mesmo setor (call_history.id != patients.id)
  const heroMedico2 = { id: 999, nome: 'João Silva', setor: 'Médico', consultorio: '2', profissional: 'Dr. Carlos' };
  const ativosDoisMedicos = [
    { id: 12, nome: 'João Silva', setor: 'Médico', consultorio: '2', profissional: 'Dr. Carlos', eh_prioritario: false },
    { id: 15, nome: 'Maria Souza', setor: 'Médico', consultorio: '1', profissional: 'Dra. Ana', eh_prioritario: true }
  ];
  const resDoisMedicos = ctx.obterChamadasSimultaneasPainel(heroMedico2, ativosDoisMedicos, 3);
  assert.equal(resDoisMedicos.visiveis.length, 1);
  assert.equal(resDoisMedicos.visiveis[0].nome, 'Maria Souza');
  assert.equal(resDoisMedicos.visiveis[0].consultorio, '1');
  assert.equal(resDoisMedicos.excedentes, 0);

  // Cenário B: 6 salas chamando simultaneamente -> exibe no máximo 3 extras e sinaliza +2 salas
  const ativosSeisSalas = [
    { id: 12, nome: 'João Silva', setor: 'Médico', consultorio: '2', profissional: 'Dr. Carlos' },
    { id: 15, nome: 'Maria Souza', setor: 'Médico', consultorio: '1', profissional: 'Dra. Ana', eh_prioritario: true },
    { id: 18, nome: 'Pedro Santos', setor: 'Enfermagem', consultorio: '3', profissional: 'Enf. Paula' },
    { id: 21, nome: 'Clara Lima', setor: 'Odontologia', consultorio: 'Odontológico', profissional: 'Dr. Lucas' },
    { id: 24, nome: 'José Costa', setor: 'Farmácia', profissional: 'Farmacêutico' },
    { id: 27, nome: 'Rita Alves', setor: 'Acolhimento', profissional: '2ª Escuta' },
    // Encaminhamento ou sala duplicada não pode entrar
    { id: 28, nome: 'Duplicado Cons 1', setor: 'Médico', consultorio: '1', profissional: 'Dra. Ana' },
    { id: 29, nome: 'Encaminhado Teste', setor: 'Regulação', profissional: '➡️ Encaminhado pela Recepção' }
  ];
  const resSeis = ctx.obterChamadasSimultaneasPainel(heroMedico2, ativosSeisSalas, 3);
  assert.equal(resSeis.visiveis.length, 3);
  assert.equal(resSeis.excedentes, 2);
  assert.deepEqual(
    JSON.parse(JSON.stringify(resSeis.visiveis.map(x => x.nome))),
    ['Maria Souza', 'Pedro Santos', 'Clara Lima']
  );

  // Cenário C: Apenas 1 sala chamando -> zero cards simultâneos extras
  const resUnico = ctx.obterChamadasSimultaneasPainel(heroMedico2, [ativosDoisMedicos[0]], 3);
  assert.equal(resUnico.visiveis.length, 0);
  assert.equal(resUnico.excedentes, 0);

  // 3. CSS responsivo + alto contraste na TV
  assert.equal(indexHtml.includes('.painel-simultaneos-grid'), true);
  assert.equal(indexHtml.includes('.painel-sim-card'), true);
  assert.equal(indexHtml.includes('.painel-screen.painel-alto-contraste .painel-sim-card'), true);
});

test('Fase 4 (Item 1 Limpeza): ws declarado explicitamente no package.json, socket.io removido e voz/WebSocket preservados', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.dependencies && typeof pkg.dependencies.ws === 'string' && pkg.dependencies.ws.length > 0);
  assert.equal(Object.prototype.hasOwnProperty.call(pkg.dependencies, 'socket.io'), false);

  const wsLib = require('ws');
  const gttsLib = require('google-tts-api');
  assert.equal(typeof wsLib, 'function');
  assert.equal(typeof gttsLib.getAudioBase64, 'function');

  assert.equal(serverSrc.includes("require('ws')"), true);
  assert.equal(serverSrc.includes("require('socket.io')"), false);
});
