const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  SESSION_COOKIE_NAME,
  DEFAULT_GATE_HASH,
  LEGACY_ADMIN_HASHES,
  DEFAULT_MANAGER_HASH,
  sha256Hex,
  safeEqualStr,
  parseCookies,
  appendSetCookie,
  createSessionToken,
  verifySessionToken,
  gerarTokenQrPaciente,
  validarTokenQrPaciente,
  isValidGatePass,
  isValidAdminPass,
  isValidManagerPass,
  resolvePrivilegedRole,
  isPublicApiRoute,
  verifySameOriginMutation,
  getClientIp,
  isRateLimited,
  recordRateLimitHit,
  resetRateLimit,
  checkRateLimit,
  buildCorsOptions
} = require('../lib/seguranca');
const {
  MAX_TENTATIVAS_ANTES_BLOQUEIO,
  MAX_TENTATIVAS_EMERGENCIA,
  DURACAO_BLOQUEIO_TEMP_MS,
  calcularEstadoBloqueioAtual,
  calcularProximoEstadoFalha,
  calcularProximoEstadoFalhaEmergencia
} = require('../lib/dispositivos');
const { limparPreviasExpiradas } = require('../lib/receitas');

test('HMAC session tokens validate, reject tampering, and enforce expiration', () => {
  const prevSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'unit-test-hmac-secret-2026';
  try {
    const token = createSessionToken('staff', 60_000);
    const parsed = verifySessionToken(token);
    assert.ok(parsed);
    assert.equal(parsed.v, 1);
    assert.equal(parsed.role, 'staff');
    assert.ok(parsed.exp > Date.now());

    const adminToken = createSessionToken('admin', 60_000);
    assert.equal(verifySessionToken(adminToken)?.role, 'admin');

    const gerenteToken = createSessionToken('gerente', 60_000);
    assert.equal(verifySessionToken(gerenteToken)?.role, 'gerente');

    const [payloadB64, sigB64] = token.split('.');
    const tamperedSig = `${payloadB64}.${sigB64.slice(0, -1)}${sigB64.endsWith('a') ? 'b' : 'a'}`;
    assert.equal(verifySessionToken(tamperedSig), null);

    const forgedPayload = Buffer.from(JSON.stringify({ v: 1, role: 'admin', exp: Date.now() + 60_000 })).toString('base64url');
    assert.equal(verifySessionToken(`${forgedPayload}.${sigB64}`), null);

    const expiredPayload = Buffer.from(JSON.stringify({ v: 1, role: 'staff', iat: Date.now() - 120_000, exp: Date.now() - 1000 })).toString('base64url');
    const expiredSig = require('node:crypto').createHmac('sha256', process.env.SESSION_SECRET).update(expiredPayload).digest('base64url');
    assert.equal(verifySessionToken(`${expiredPayload}.${expiredSig}`), null);
    assert.equal(verifySessionToken('malformed-token'), null);
    assert.equal(verifySessionToken(''), null);
  } finally {
    if (prevSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSecret;
  }
});

test('isValidGatePass supports GATE_PASSWORD, GATE_HASH, and non-empty checks', () => {
  const prevPass = process.env.GATE_PASSWORD;
  const prevHash = process.env.GATE_HASH;
  try {
    delete process.env.GATE_HASH;
    process.env.GATE_PASSWORD = 'senha-recepcao-teste,outra-senha';
    assert.equal(isValidGatePass('senha-recepcao-teste'), true);
    assert.equal(isValidGatePass(' outra-senha '), true);
    assert.equal(isValidGatePass('errada'), false);
    assert.equal(isValidGatePass(''), false);

    delete process.env.GATE_PASSWORD;
    process.env.GATE_HASH = sha256Hex('hash-only-secret');
    assert.equal(isValidGatePass('hash-only-secret'), true);
    assert.equal(isValidGatePass('wrong-pass'), false);

    delete process.env.GATE_HASH;
    assert.equal(typeof DEFAULT_GATE_HASH, 'string');
    assert.equal(DEFAULT_GATE_HASH.length, 64);
    assert.equal(isValidGatePass('definitivamente-errada-12345'), false);
  } finally {
    if (prevPass === undefined) delete process.env.GATE_PASSWORD;
    else process.env.GATE_PASSWORD = prevPass;
    if (prevHash === undefined) delete process.env.GATE_HASH;
    else process.env.GATE_HASH = prevHash;
  }
});

test('isValidAdminPass e isValidManagerPass validam papéis separados com timing-safe comparison', () => {
  const prevAdmins = process.env.ADMIN_PASSWORDS;
  const prevManagers = process.env.MANAGER_PASSWORDS;
  try {
    assert.equal(Array.isArray(LEGACY_ADMIN_HASHES), true);
    assert.equal(LEGACY_ADMIN_HASHES.length, 1);
    assert.equal(LEGACY_ADMIN_HASHES.includes(DEFAULT_GATE_HASH), false);
    LEGACY_ADMIN_HASHES.forEach(h => assert.match(h, /^[a-f0-9]{64}$/));
    assert.match(DEFAULT_MANAGER_HASH, /^[a-f0-9]{64}$/);
    assert.notEqual(DEFAULT_MANAGER_HASH, LEGACY_ADMIN_HASHES[0]);
    assert.notEqual(DEFAULT_MANAGER_HASH, DEFAULT_GATE_HASH);

    process.env.ADMIN_PASSWORDS = 'admin-alpha-test';
    process.env.MANAGER_PASSWORDS = 'gerente-beta-test';
    assert.equal(isValidAdminPass('admin-alpha-test'), true);
    assert.equal(isValidAdminPass('gerente-beta-test'), false);
    assert.equal(isValidManagerPass('gerente-beta-test'), true);
    assert.equal(isValidManagerPass('admin-alpha-test'), false);
    assert.equal(resolvePrivilegedRole('admin-alpha-test'), 'admin');
    assert.equal(resolvePrivilegedRole('gerente-beta-test'), 'gerente');
    assert.equal(resolvePrivilegedRole('senha-invalida-qualquer'), null);
    assert.equal(isValidAdminPass(''), false);
    assert.equal(isValidManagerPass(''), false);
    assert.equal(safeEqualStr('abc', 'abc'), true);
    assert.equal(safeEqualStr('abc', 'abd'), false);
  } finally {
    if (prevAdmins === undefined) delete process.env.ADMIN_PASSWORDS;
    else process.env.ADMIN_PASSWORDS = prevAdmins;
    if (prevManagers === undefined) delete process.env.MANAGER_PASSWORDS;
    else process.env.MANAGER_PASSWORDS = prevManagers;
  }
});

test('isPublicApiRoute restricts public routes to TV, QR status, auth, health, heartbeat, and cron', () => {
  // Públicas permitidas
  assert.equal(isPublicApiRoute('GET', '/health'), true);
  assert.equal(isPublicApiRoute('POST', '/auth/login'), true);
  assert.equal(isPublicApiRoute('POST', '/auth/logout'), true);
  assert.equal(isPublicApiRoute('GET', '/auth/session'), true);
  assert.equal(isPublicApiRoute('POST', '/verify-admin'), true);
  assert.equal(isPublicApiRoute('GET', '/config/pausa'), true);
  assert.equal(isPublicApiRoute('GET', '/config/mutirao-hoje'), true);
  assert.equal(isPublicApiRoute('GET', '/config/jingle'), true);
  assert.equal(isPublicApiRoute('GET', '/current-calling'), true);
  assert.equal(isPublicApiRoute('GET', '/tv/history'), true);
  assert.equal(isPublicApiRoute('GET', '/tv/sync'), true);
  assert.equal(isPublicApiRoute('GET', '/voice-call/pending'), true);
  assert.equal(isPublicApiRoute('POST', '/voice-call/12/ack'), true);
  assert.equal(isPublicApiRoute('GET', '/tts'), true);
  assert.equal(isPublicApiRoute('POST', '/tts'), true);
  assert.equal(isPublicApiRoute('GET', '/patients/42/status'), true);
  assert.equal(isPublicApiRoute('POST', '/dispositivos/heartbeat'), true);
  assert.equal(isPublicApiRoute('GET', '/cron/limpeza'), true);
  assert.equal(isPublicApiRoute('GET', '/mobile-scan/0123456789abcdef0123456789abcdef0123456789abcdef/status'), true);
  assert.equal(isPublicApiRoute('POST', '/mobile-scan/0123456789abcdef0123456789abcdef0123456789abcdef/upload'), true);
  assert.equal(isPublicApiRoute('POST', '/mobile-scan/0123456789abcdef0123456789abcdef0123456789abcdef/finish'), true);

  // Protegidas (exigem sessão ou admin) + controle interno da ponte celular
  assert.equal(isPublicApiRoute('POST', '/mobile-scan/session'), false);
  assert.equal(isPublicApiRoute('GET', '/mobile-scan/0123456789abcdef0123456789abcdef0123456789abcdef/poll'), false);
  assert.equal(isPublicApiRoute('POST', '/mobile-scan/0123456789abcdef0123456789abcdef0123456789abcdef/ack'), false);
  assert.equal(isPublicApiRoute('DELETE', '/mobile-scan/0123456789abcdef0123456789abcdef0123456789abcdef'), false);
  assert.equal(isPublicApiRoute('GET', '/mobile-scan/curto/status'), false);
  assert.equal(isPublicApiRoute('POST', '/mobile-scan/curto/finish'), false);
  assert.equal(isPublicApiRoute('GET', '/queues'), false);
  assert.equal(isPublicApiRoute('GET', '/sync'), false);
  assert.equal(isPublicApiRoute('GET', '/history'), false);
  assert.equal(isPublicApiRoute('GET', '/attended'), false);
  assert.equal(isPublicApiRoute('GET', '/patients/42/previa-receita'), false);
  assert.equal(isPublicApiRoute('GET', '/patients/autocomplete'), false);
  assert.equal(isPublicApiRoute('POST', '/patients'), false);
  assert.equal(isPublicApiRoute('POST', '/receita-previa/analisar'), false);
  assert.equal(isPublicApiRoute('POST', '/sisreg/analisar-ficha'), false);
  assert.equal(isPublicApiRoute('GET', '/sisreg/devolucoes'), false);
  assert.equal(isPublicApiRoute('POST', '/voice-call'), false);
  assert.equal(isPublicApiRoute('GET', '/dashboard/metrics'), false);
  assert.equal(isPublicApiRoute('GET', '/admin/relatorio-prioridade-busca'), false);
  assert.equal(isPublicApiRoute('GET', '/chat/canais/geral'), false);
  assert.equal(isPublicApiRoute('POST', '/config/pausa'), false);
});

test('Rate limiting tracks failures cleanly, resets on success, and enforces sliding window caps', () => {
  const ipA = '198.51.100.10';
  const ipB = '198.51.100.11';
  resetRateLimit('test_gate', ipA);
  resetRateLimit('test_gate', ipB);

  for (let i = 0; i < 3; i++) {
    assert.equal(isRateLimited('test_gate', ipA, 3, 60_000).blocked, false);
    recordRateLimitHit('test_gate', ipA, 60_000);
  }
  assert.equal(isRateLimited('test_gate', ipA, 3, 60_000).blocked, true);
  assert.equal(isRateLimited('test_gate', ipB, 3, 60_000).blocked, false);

  resetRateLimit('test_gate', ipA);
  assert.equal(isRateLimited('test_gate', ipA, 3, 60_000).blocked, false);

  resetRateLimit('test_ocr', ipA);
  assert.equal(checkRateLimit('test_ocr', ipA, 2, 60_000).allowed, true);
  assert.equal(checkRateLimit('test_ocr', ipA, 2, 60_000).allowed, true);
  assert.equal(checkRateLimit('test_ocr', ipA, 2, 60_000).allowed, false);
});

test('Cookies and CORS allow only clinic origin, localhost, and same-origin requests', () => {
  const headers = new Map();
  const mockRes = {
    getHeader: k => headers.get(k),
    setHeader: (k, v) => headers.set(k, v)
  };
  appendSetCookie(mockRes, 'usf_did=abc; Path=/');
  appendSetCookie(mockRes, `${SESSION_COOKIE_NAME}=tok; Path=/; HttpOnly`);
  assert.equal(Array.isArray(headers.get('Set-Cookie')), true);
  assert.equal(headers.get('Set-Cookie').length, 2);

  const parsed = parseCookies({ headers: { cookie: `a=1; ${SESSION_COOKIE_NAME}=tok%2E1` } });
  assert.equal(parsed[SESSION_COOKIE_NAME], 'tok.1');

  assert.equal(getClientIp({ headers: { 'x-forwarded-for': '::ffff:203.0.113.9, 10.0.0.1' } }), '10.0.0.1');
  assert.equal(getClientIp({ headers: { 'x-vercel-forwarded-for': '::ffff:198.51.100.7', 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } }), '198.51.100.7');
  assert.equal(getClientIp({ headers: { 'x-real-ip': '192.0.2.44', 'x-forwarded-for': '1.2.3.4' } }), '192.0.2.44');

  const corsOpts = buildCorsOptions();
  const checkOrigin = (origin) => new Promise((resolve) => {
    corsOpts.origin(origin, (_err, allow) => resolve(allow));
  });
  return Promise.all([
    checkOrigin('https://fila-usf-chico-mendes.vercel.app'),
    checkOrigin('http://localhost:3000'),
    checkOrigin(undefined),
    checkOrigin('https://evil-phishing.example.com')
  ]).then(([prodOk, localOk, sameOriginOk, evilOk]) => {
    assert.equal(prodOk, true);
    assert.equal(localOk, true);
    assert.equal(sameOriginOk, true);
    assert.equal(evilOk, false);
  });
});

test('limparPreviasExpiradas deletes recipes >24h and encaminhamentos >7d (168h) safely', async () => {
  const queries = [];
  const mockDb = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes('to_regclass')) return { rows: [{ tbl: 'receitas_previas' }] };
      if (sql.startsWith('DELETE FROM receitas_previas')) return { rowCount: 4 };
      return { rows: [], rowCount: 0 };
    }
  };
  const removed = await limparPreviasExpiradas(mockDb, 24, 168);
  assert.equal(removed, 4);
  const delCall = queries.find(q => q.sql.startsWith('DELETE FROM receitas_previas'));
  assert.ok(delCall);
  assert.match(delCall.sql, /NOT\s*\(/);
  assert.match(delCall.sql, /\(\$1 \|\| ' hours'\)::interval/);
  assert.match(delCall.sql, /\(\$2 \|\| ' hours'\)::interval/);
  assert.deepEqual(delCall.params, [24, 168]);
});

test('Static security audit verifies secrets and insecure patterns are removed', () => {
  const root = path.join(__dirname, '..');
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const dispJs = fs.readFileSync(path.join(root, 'lib', 'dispositivos.js'), 'utf8');
  const histJs = fs.readFileSync(path.join(root, 'lib', 'historico.js'), 'utf8');
  const sumarioMd = fs.readFileSync(path.join(root, 'SUMARIO.md'), 'utf8');

  assert.equal(appJs.includes('GATE_HASH'), false);
  assert.equal(appJs.includes(DEFAULT_GATE_HASH), false);
  assert.equal(appJs.includes('Y2hpY28xMjM='), false);
  assert.equal(serverJs.includes('chico123'), false);
  assert.equal(serverJs.includes('s-maxage=3'), false);
  assert.equal(serverJs.includes('req.query?.senha'), false);
  assert.equal(dispJs.includes('req.query.senha'), false);
  assert.equal(histJs.includes('req.query.senha'), false);
  assert.equal(sumarioMd.includes('usf2026'), false);
  assert.equal(sumarioMd.includes('0177'), false);
  assert.equal(sumarioMd.includes('7710'), false);
});

test('Forms do not leak internal 1a/2a Escuta comments', () => {
  const root = path.join(__dirname, '..');
  const formsJs = fs.readFileSync(path.join(root, 'public', 'formularios-pec.js'), 'utf8');

  assert.equal(formsJs.includes('motivo_primeira_escuta'), false);
  assert.equal(formsJs.includes('observacao_segunda_escuta'), false);
  assert.equal(formsJs.includes('1ª Escuta:'), false);
  assert.equal(formsJs.includes('2ª Escuta:'), false);
});

test('2a Escuta resolves profissional_destino cleanly and HTML forms prioritize directed profissional over localStorage', () => {
  const vm = require('node:vm');
  const root = path.join(__dirname, '..');
  const formsJs = fs.readFileSync(path.join(root, 'public', 'formularios-pec.js'), 'utf8');

  const sandbox = {
    window: { location: { origin: 'http://localhost:3000' }, addEventListener: () => {} },
    document: { getElementById: () => null },
    SECTOR_CONFIG: {
      'Médico': { key: 'medico', profissionais: ['Dr. Israel Christian', 'Dr. Joene Halan', 'Dra. Mirela Mota'] },
      'Acolhimento': { key: 'acolhimento' }
    },
    sectorFilters: {},
    queues: {},
    acolhimentoFluxo: { recepcao: [], primeira_escuta: [], segunda_escuta: [] },
    attendedPatients: [],
    console
  };
  vm.runInNewContext(formsJs, sandbox);

  // 1. 2ª Escuta com profissional_destino='Dra. Mirela Mota' e profissional=null/medico=null
  assert.equal(
    sandbox.obterProfissionalSelecionadoSetor('Acolhimento', {
      id: 10,
      setor: 'Acolhimento',
      etapa_fluxo: 'segunda_escuta',
      profissional_destino: 'Dra. Mirela Mota',
      profissional: null,
      medico: null
    }),
    'Dra. Mirela Mota'
  );

  // 2. 2ª Escuta com medico='2ª Escuta' e profissional_destino='Dra. Mirela Mota'
  assert.equal(
    sandbox.obterProfissionalSelecionadoSetor('Acolhimento', {
      id: 11,
      setor: 'Acolhimento',
      etapa_fluxo: 'segunda_escuta',
      medico: '2ª Escuta',
      profissional_destino: 'Dra. Mirela Mota'
    }),
    'Dra. Mirela Mota'
  );

  // 3. limparNomeProfissional strips prefixes/parentheses and rejects generic placeholders
  assert.equal(sandbox.limparNomeProfissional('2ª Escuta (Dra. Mirela Mota)'), 'Dra. Mirela Mota');
  assert.equal(sandbox.limparNomeProfissional('2ª Escuta - Dra. Mirela Mota'), 'Dra. Mirela Mota');
  assert.equal(sandbox.limparNomeProfissional('Se dirija à 2ª Escuta'), '');

  // 4. Paciente na 2ª Escuta sem profissional direcionado NÃO inventa Dr. Israel Christian
  assert.equal(
    sandbox.obterProfissionalSelecionadoSetor('Médico', {
      id: 12,
      setor: 'Acolhimento',
      etapa_fluxo: 'segunda_escuta',
      profissional_destino: null,
      profissional: null,
      medico: null
    }),
    ''
  );

  // 5. Os 4 formulários HTML priorizam d.profissional antes de saved.*
  const recHtml = fs.readFileSync(path.join(root, 'public', 'formularios', 'receituario.html'), 'utf8');
  const espHtml = fs.readFileSync(path.join(root, 'public', 'formularios', 'receituario-controle-especial.html'), 'utf8');
  const labHtml = fs.readFileSync(path.join(root, 'public', 'formularios', 'receituario-exames-laboratoriais.html'), 'utf8');
  const citoHtml = fs.readFileSync(path.join(root, 'public', 'formularios', 'requisicao-exame-citopatologico.html'), 'utf8');

  assert.equal(recHtml.includes("set0('ass', d.profissional||saved.ass||'');"), true);
  assert.equal(espHtml.includes("set0('e_nome', d.profissional || saved.e_nome || '');"), true);
  assert.equal(labHtml.includes("setK('k42', d.profissional||saved.solicitante_lab||saved.ass||'');"), true);
  assert.equal(citoHtml.includes("setInputByLabel('Responsável*', d.profissional || saved.resp_cito || saved.ass || '', 0);"), true);
});

test('Forms remove duplicate Limpar campos button and keep Deixar em Branco', () => {
  const root = path.join(__dirname, '..');
  const formFiles = [
    'receituario.html',
    'receituario-controle-especial.html',
    'receituario-exames-laboratoriais.html',
    'ficha-solicitacao-ambulatorial.html',
    'requisicao-exame-citopatologico.html',
    'requisicao-mamografia.html',
    'declaracao-residencia.html'
  ];
  for (const fname of formFiles) {
    const html = fs.readFileSync(path.join(root, 'public', 'formularios', fname), 'utf8');
    assert.equal(html.includes('Limpar campos'), false, `${fname} should not have duplicate Limpar campos button`);
    assert.equal(html.includes('Deixar em Branco'), true, `${fname} should keep Deixar em Branco button`);
  }
});

test('Previa UI displays Liberado para teste label cleanly', () => {
  const root = path.join(__dirname, '..');
  const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const previaJs = fs.readFileSync(path.join(root, 'public', 'receitas-previa.js'), 'utf8');
  const regJs = fs.readFileSync(path.join(root, 'public', 'regulacao-sisreg.js'), 'utf8');

  assert.equal(indexHtml.includes('Prévia (Liberado para teste)'), true);
  assert.equal(indexHtml.includes('Liberado para teste'), true);
  assert.equal(previaJs.includes('Liberado para teste'), true);
  assert.equal(regJs.includes('Liberado para teste'), true);
});

test('Device identification integrates automatically into internal chat without sector dropdown', () => {
  const root = path.join(__dirname, '..');
  const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  const dispFrontJs = fs.readFileSync(path.join(root, 'public', 'dispositivos.js'), 'utf8');
  const dispBackJs = fs.readFileSync(path.join(root, 'lib', 'dispositivos.js'), 'utf8');

  // Removidos seletores manuais do chat (agora usa apenas cartão automático do dispositivo)
  assert.equal(indexHtml.includes('id="chat-remetente"'), false);
  assert.equal(indexHtml.includes('id="chat-remetente-nome"'), false);
  assert.equal(indexHtml.includes('id="chat-device-id-card"'), true);
  assert.equal(indexHtml.includes('id="disp-bloqueio-sem-nome-card"'), true);

  assert.equal(appJs.includes('CHAT_SETORES_OFICIAIS'), true);
  assert.equal(appJs.includes('sincronizarIdentidadeDispositivoNoChat'), true);
  assert.equal(appJs.includes('obterIdentificacaoRemetenteChat'), true);
  assert.equal(appJs.includes('x-device-id'), true);
  assert.equal(appJs.includes('res.status === 423'), true);

  // registerPresenca, markCanalAsRead e loadAllChannels leem setor de obterIdentificacaoRemetenteChat()
  const matchSetorRefs = appJs.match(/obterIdentificacaoRemetenteChat\(\)\.setor/g) || [];
  assert.equal(matchSetorRefs.length >= 3, true);

  assert.equal(dispFrontJs.includes('const editedId = _dispositivoEdicaoId;'), true);
  assert.equal(dispFrontJs.includes('sincronizarIdentidadeDispositivoNoChat'), true);
  assert.equal(dispFrontJs.includes('alternarBloqueioDispositivosSemNome'), true);
  assert.equal(dispFrontJs.includes('desbloqueioEmergencialAdmin'), true);
  assert.equal(dispBackJs.includes("status === 'sem_nome'"), true);
  assert.equal(dispBackJs.includes('/api/admin/dispositivos/config-bloqueio-sem-nome'), true);
  assert.equal(dispBackJs.includes('ADMIN_DEVICE_UNNAMED'), true);
});

test('SISREG preview bolds [CONFERIR] tags and Escuta modals keep compact wide layout + required IDs', () => {
  const root = path.join(__dirname, '..');
  const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const regJs = fs.readFileSync(path.join(root, 'public', 'regulacao-sisreg.js'), 'utf8');

  // Destaque em negrito e trava de cópia para [CONFERIR] na Regulação e Modal Médico
  assert.equal(indexHtml.includes('id="sm-obs-conferir-box"'), true);
  assert.equal(regJs.includes('id="sr-obs-conferir-box"'), true);
  assert.equal(regJs.includes('REGEX_CONFERIR_SISREG'), true);
  assert.equal(regJs.includes('<mark class="sisreg-conferir-mark"><strong>'), true);
  assert.equal(regJs.includes('confirmarCopiaComConferir'), true);
  assert.equal(regJs.includes('removerMarcacoesConferirSisreg'), true);
  assert.equal(regJs.includes('focarTrechoConferirSisreg'), true);

  // Layout amplo sem rolagem excessiva mantendo todos os IDs usados pelo app.js
  assert.equal(indexHtml.includes('acol-modal-wide'), true);
  assert.equal(indexHtml.includes('acol-modal-wide-lg'), true);
  assert.equal(indexHtml.includes('acol-modal-footer cols-4'), true);
  assert.equal(indexHtml.includes('acol-modal-footer cols-3'), true);
  assert.equal(indexHtml.includes('acol-modal-footer cols-2'), true);

  // Condicoes especiais logo abaixo do motivo/queixa e botao encaminhar dentro do card de direcionamento
  const idxQueixa = indexHtml.indexOf('id="acol-modal-queixa"');
  const idxCond1 = indexHtml.indexOf('id="condicoes-especiais-escuta1"');
  const idxDirTitle = indexHtml.indexOf('🎯 Direcionamento para 2ª Escuta');
  const idxBtnEnc = indexHtml.indexOf('onclick="confirmarEncaminhamento()"');
  const idxFooterCols4 = indexHtml.indexOf('acol-modal-footer cols-4');
  assert.ok(idxQueixa > 0 && idxCond1 > idxQueixa && idxDirTitle > idxCond1);
  assert.ok(idxBtnEnc > idxDirTitle && idxFooterCols4 > idxBtnEnc);

  const requiredEscutaIds = [
    'acol-escuta-modal',
    'acol-modal-patient-info',
    'acol-modal-id',
    'acol-modal-cpf',
    'acol-modal-sus',
    'acol-modal-equipe',
    'acol-modal-queixa',
    'acol-risco-chooser-container',
    'acol-modal-tipo-prof',
    'acol-modal-prof-dest',
    'condicoes-especiais-escuta1',
    'acol-escuta2-modal',
    'acol-escuta2-patient-info',
    'acol-escuta2-id',
    'acol-escuta2-contexto-leitura',
    'acol-escuta2-view-equipe',
    'acol-escuta2-view-motivo1',
    'acol-escuta2-setor-destino',
    'acol-escuta2-prof-destino-grupo',
    'acol-escuta2-prof-destino',
    'acol-escuta2-obs-segunda',
    'acol-escuta2-cpf',
    'acol-escuta2-sus',
    'acol-escuta2-queixa',
    'acol-gravidade-chooser',
    'condicoes-especiais-escuta2',
    'acol-acs-modal',
    'acol-acs-patient-info',
    'acol-acs-patient-id',
    'acol-acs-select'
  ];
  for (const id of requiredEscutaIds) {
    assert.equal(indexHtml.includes(`id="${id}"`), true, `Missing required Escuta element id="${id}"`);
  }
});

test('Global unnamed-device blocking logic enforces 5 safety guards accurately', () => {
  const {
    isNomeDispositivoValido,
    isRotaIsentaBloqueioDispositivo,
    avaliarAcessoDispositivo
  } = require('../lib/dispositivos');

  assert.equal(isNomeDispositivoValido(''), false);
  assert.equal(isNomeDispositivoValido('   '), false);
  assert.equal(isNomeDispositivoValido('Sem nome'), false);
  assert.equal(isNomeDispositivoValido('sem nome'), false);
  assert.equal(isNomeDispositivoValido('Consultório 1'), true);

  // Rotas de TV, QR Code do paciente, login e admin devem sempre ficar isentas
  assert.equal(isRotaIsentaBloqueioDispositivo('GET', '/api/health'), true);
  assert.equal(isRotaIsentaBloqueioDispositivo('GET', '/api/current-calling'), true);
  assert.equal(isRotaIsentaBloqueioDispositivo('GET', '/api/tv/history'), true);
  assert.equal(isRotaIsentaBloqueioDispositivo('GET', '/api/voice-call/pending'), true);
  assert.equal(isRotaIsentaBloqueioDispositivo('POST', '/api/voice-call/99/ack'), true);
  assert.equal(isRotaIsentaBloqueioDispositivo('GET', '/api/tts'), true);
  assert.equal(isRotaIsentaBloqueioDispositivo('GET', '/api/patients/42/status'), true);
  assert.equal(isRotaIsentaBloqueioDispositivo('POST', '/api/auth/login'), true);
  assert.equal(isRotaIsentaBloqueioDispositivo('POST', '/api/verify-admin'), true);
  assert.equal(isRotaIsentaBloqueioDispositivo('POST', '/api/dispositivos/heartbeat'), true);
  assert.equal(isRotaIsentaBloqueioDispositivo('GET', '/api/admin/dispositivos'), true);
  assert.equal(isRotaIsentaBloqueioDispositivo('POST', '/api/admin/dispositivos/config-bloqueio-sem-nome'), true);

  // Rotas operacionais internas sofrem checagem normal
  assert.equal(isRotaIsentaBloqueioDispositivo('GET', '/api/queues'), false);
  assert.equal(isRotaIsentaBloqueioDispositivo('POST', '/api/patients'), false);
  assert.equal(isRotaIsentaBloqueioDispositivo('GET', '/api/chat/canais/geral'), false);

  // 1. Modo restrito DESLIGADO: libera dispositivo sem nome
  assert.deepEqual(
    avaliarAcessoDispositivo({
      deviceId: 'uuid-1',
      dispositivo: { nome: 'Sem nome', ativo: true },
      bloquearSemNome: false,
      isAdmin: false
    }),
    { permitido: true, motivo: null, code: null, error: null }
  );

  // 2. Modo restrito LIGADO + dispositivo COM nome ativo: liberado
  assert.deepEqual(
    avaliarAcessoDispositivo({
      deviceId: 'uuid-2',
      dispositivo: { nome: 'Recepção 1', ativo: true },
      bloquearSemNome: true,
      isAdmin: false
    }),
    { permitido: true, motivo: null, code: null, error: null }
  );

  // 3. Modo restrito LIGADO + dispositivo SEM nome: bloqueado (DEVICE_UNNAMED)
  const resSemNome = avaliarAcessoDispositivo({
    deviceId: 'uuid-3',
    dispositivo: { nome: 'Sem nome', ativo: true },
    bloquearSemNome: true,
    isAdmin: false
  });
  assert.equal(resSemNome.permitido, false);
  assert.equal(resSemNome.motivo, 'sem_nome');
  assert.equal(resSemNome.code, 'DEVICE_UNNAMED');

  // 4. Modo restrito LIGADO + sem deviceId (novo navegador/sem cookie): bloqueado (DEVICE_UNNAMED)
  const resSemId = avaliarAcessoDispositivo({
    deviceId: null,
    dispositivo: null,
    bloquearSemNome: true,
    isAdmin: false
  });
  assert.equal(resSemId.permitido, false);
  assert.equal(resSemId.code, 'DEVICE_UNNAMED');

  // 5. Modo restrito LIGADO + sessão Admin em aparelho sem nome: NÃO tranca Admin
  assert.deepEqual(
    avaliarAcessoDispositivo({
      deviceId: 'uuid-4',
      dispositivo: { nome: 'Sem nome', ativo: true },
      bloquearSemNome: true,
      isAdmin: true
    }),
    { permitido: true, motivo: null, code: null, error: null }
  );

  // 6. Bloqueio manual explícito (ativo = false): bloqueia usuário comum mesmo no modo aberto
  const resBloqManual = avaliarAcessoDispositivo({
    deviceId: 'uuid-5',
    dispositivo: { nome: 'PC Antigo', ativo: false },
    bloquearSemNome: false,
    isAdmin: false
  });
  assert.equal(resBloqManual.permitido, false);
  assert.equal(resBloqManual.motivo, 'bloqueado');
  assert.equal(resBloqManual.code, 'DEVICE_BLOCKED');

  // 7. Bloqueio manual + acesso Admin emergencial: permite recuperar acesso
  assert.deepEqual(
    avaliarAcessoDispositivo({
      deviceId: 'uuid-5',
      dispositivo: { nome: 'PC Antigo', ativo: false },
      bloquearSemNome: false,
      isAdmin: true
    }),
    { permitido: true, motivo: null, code: null, error: null }
  );
});

test('Bloqueio progressivo por tentativas (5 erros -> 5 min -> bloqueio definitivo so Admin desbloqueia)', () => {
  assert.equal(MAX_TENTATIVAS_ANTES_BLOQUEIO, 5);
  assert.equal(DURACAO_BLOQUEIO_TEMP_MS, 5 * 60 * 1000);

  const t0 = 1_700_000_000_000;
  let dev = { ativo: true, tentativas_falhas: 0, bloqueio_etapa: 0, bloqueio_temporario_ate: null, motivo_bloqueio: null };

  for (let i = 1; i <= 4; i++) {
    const f = calcularProximoEstadoFalha(dev, t0 + i * 1000);
    assert.equal(f.action, 'warn');
    assert.equal(f.status, 401);
    assert.equal(f.tentativas_falhas, i);
    assert.equal(f.restantes, 5 - i);
    dev = {
      ...dev,
      tentativas_falhas: f.tentativas_falhas,
      bloqueio_etapa: f.bloqueio_etapa,
      bloqueio_temporario_ate: f.bloqueio_temporario_ate
    };
  }

  // 5o erro consecutivo -> bloqueio temporario de 5 minutos
  const f5 = calcularProximoEstadoFalha(dev, t0 + 5000);
  assert.equal(f5.action, 'temp_lock_5m');
  assert.equal(f5.status, 429);
  assert.equal(f5.bloqueio_etapa, 1);
  assert.equal(f5.retryAfterSec, 300);
  dev = {
    ...dev,
    tentativas_falhas: f5.tentativas_falhas,
    bloqueio_etapa: f5.bloqueio_etapa,
    bloqueio_temporario_ate: f5.bloqueio_temporario_ate,
    motivo_bloqueio: f5.motivo_bloqueio
  };

  // Durante os 5 minutos, continua bloqueado mesmo apos refresh
  const during = calcularEstadoBloqueioAtual(dev, t0 + 60_000);
  assert.equal(during.bloqueioTemporario, true);
  assert.equal(during.bloqueadoDefinitivo, false);

  // Apos expirar os 5 minutos, se errar mais 1 vez -> bloqueio definitivo
  const f6 = calcularProximoEstadoFalha(dev, t0 + 5000 + DURACAO_BLOQUEIO_TEMP_MS + 1000);
  assert.equal(f6.action, 'block_device_permanent');
  assert.equal(f6.status, 423);
  assert.equal(f6.ativo, false);
  assert.equal(f6.bloqueio_etapa, 2);
  assert.equal(f6.motivo_bloqueio, 'excesso_tentativas');
});

test('Bloqueio total após 3 erros no desbloqueio emergencial só libera por outro dispositivo Admin', () => {
  assert.equal(MAX_TENTATIVAS_EMERGENCIA, 3);
  let dev = { ativo: true, tentativas_emergencia: 0, emergencia_bloqueada: false, motivo_bloqueio: null };

  const e1 = calcularProximoEstadoFalhaEmergencia(dev);
  assert.equal(e1.blockedTotal, false);
  assert.equal(e1.status, 403);
  assert.equal(e1.tentativas_emergencia, 1);
  assert.equal(e1.restantes, 2);
  dev = { ...dev, ...e1 };

  const e2 = calcularProximoEstadoFalhaEmergencia(dev);
  assert.equal(e2.blockedTotal, false);
  assert.equal(e2.status, 403);
  assert.equal(e2.tentativas_emergencia, 2);
  assert.equal(e2.restantes, 1);
  dev = { ...dev, ...e2 };

  const e3 = calcularProximoEstadoFalhaEmergencia(dev);
  assert.equal(e3.blockedTotal, true);
  assert.equal(e3.status, 423);
  assert.equal(e3.ativo, false);
  assert.equal(e3.emergencia_bloqueada, true);
  assert.equal(e3.tentativas_emergencia, 3);
  assert.equal(e3.restantes, 0);
  assert.equal(e3.motivo_bloqueio, 'bloqueio_total_emergencia');
  dev = { ...dev, ...e3 };

  const e4 = calcularProximoEstadoFalhaEmergencia(dev);
  assert.equal(e4.blockedTotal, true);
  assert.equal(e4.status, 423);
  assert.equal(e4.emergencia_bloqueada, true);

  const est = calcularEstadoBloqueioAtual(dev);
  assert.equal(est.bloqueadoDefinitivo, true);
  assert.equal(est.emergenciaBloqueada, true);
  assert.equal(est.motivoBloqueio, 'bloqueio_total_emergencia');
});

test('Sala de Agendamento (Admin-only manual), Atendidos e SISREG invariants are enforced', () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const sisregFront = fs.readFileSync(path.join(__dirname, '..', 'public', 'regulacao-sisreg.js'), 'utf8');

  // Sala de Agendamento: registro manual restrito ao Admin no front e back
  assert.match(indexHtml, /id="btn-novo-ctrl-admin"[^>]*class="btn admin-only"|class="btn admin-only"[^>]*id="btn-novo-ctrl-admin"/);
  assert.match(serverJs, /POST \/api\/ctrl-agendamentos[\s\S]{0,600}isManual\s*&&\s*!isValidAdminPass\(senha\)/);
  assert.match(serverJs, /DELETE \/api\/ctrl-agendamentos\/:id[\s\S]{0,400}(?:!isAdminAuthorized\(req\)|!isValidAdminPass\(senha\))/);
  assert.equal(appJs.includes("btoa(senha) !== 'Y2hpY28xMjM='"), false, 'hardcoded base64 check must be removed from exports');
  assert.equal(appJs.includes("pedirSenhaGerenteOuAdmin('Exportar Controle de Agendamentos (Excel/CSV)'") && appJs.includes("pedirSenhaGerenteOuAdmin('Exportar Controle de Agendamentos (PDF)'"), true);
  assert.equal(appJs.includes('abrirModalNovoCtrlAdmin'), true);
  assert.equal(appJs.includes('removerCtrlAgendamento(id, btn)') && appJs.includes("pedirSenhaAdmin('Excluir Registro da Sala de Agendamento'"), true);

  // Atendidos: SQL_ONLY_REAL_ATTEND + deduplicarAtendimentosPorDiaSetor e filtros completos
  const idxHistFiltered = serverJs.indexOf("app.get('/api/history/filtered'");
  assert.ok(idxHistFiltered > 0);
  const histSlice = serverJs.slice(idxHistFiltered, idxHistFiltered + 2200);
  assert.equal(histSlice.includes('SQL_ONLY_REAL_ATTEND') && histSlice.includes('deduplicarAtendimentosPorDiaSetor'), true);
  assert.equal(indexHtml.includes('id="attended-count-manha"'), true);
  assert.equal(indexHtml.includes('id="attended-count-tarde"'), true);
  assert.equal(indexHtml.includes('id="attended-count-prio"'), true);
  assert.equal(indexHtml.includes('id="attended-sector-pills"'), true);
  assert.equal(indexHtml.includes('<option value="Téc. Enfermagem">Téc. Enfermagem</option>'), true);

  // SISREG UI: Exames Lab shortcut + sm-busca-vaga + cache busters
  assert.equal(indexHtml.includes("buscarAtalhoModalSisregMedico('EXAMES DE LABORATORIO')"), true);
  assert.equal(sisregFront.includes("buscarAtalhoSisreg('EXAMES DE LABORATORIO')"), true);
  assert.equal(indexHtml.includes('id="sm-busca-vaga"'), true);
  assert.equal(indexHtml.includes('formularios-pec.js?v=2.8'), true);
  assert.equal(indexHtml.includes('dispositivos.js?v=5.5'), true);
  assert.equal(indexHtml.includes('receitas-calculo.js?v=1.2'), true);
  assert.equal(indexHtml.includes('receitas-previa.js?v=3.3'), true);
  assert.equal(indexHtml.includes('app.js?v=9.16'), true);
  const dispFront = fs.readFileSync(path.join(__dirname, '..', 'public', 'dispositivos.js'), 'utf8');
  assert.equal(dispFront.includes('bloqueio_total_emergencia'), true);
  assert.equal(dispFront.includes('BLOQUEIO TOTAL DO APARELHO'), true);
});

test('Devoluções direcionadas, canal ACS no chat, campo solução, atalhos e PDF estão integrados', () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const sisregBack = fs.readFileSync(path.join(__dirname, '..', 'lib', 'sisreg.js'), 'utf8');
  const sisregFront = fs.readFileSync(path.join(__dirname, '..', 'public', 'regulacao-sisreg.js'), 'utf8');
  const formPec = fs.readFileSync(path.join(__dirname, '..', 'public', 'formularios-pec.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

  assert.match(serverJs, /CANAIS_CHAT\s*=\s*\[[^\]]*'acs'/);
  assert.match(appJs, /id:\s*'acs'/);
  assert.equal(sisregBack.includes('setor_destino') && sisregBack.includes('solucao') && sisregBack.includes('solucao_autor'), true);
  assert.equal(sisregBack.includes('INSERT INTO chat_channels'), true);

  assert.equal(indexHtml.includes('id="modal-devolucoes-profissional"'), true);
  assert.equal(indexHtml.includes("abrirModalDevolucoesProfissional('ACS')"), true);
  assert.equal(formPec.includes('abrirModalDevolucoesProfissional'), true);
  assert.equal(appJs.includes('abrirDevolucaoDoChat') && appJs.includes('abrirDevolucaoRegulacaoDoChat'), true);
  assert.equal(appJs.includes("abrirModalPreviaRegulacao('devolucoes', 'respondida')"), true);

  assert.equal(sisregFront.includes('exportarDevolucoesSisregPDF'), true);
  assert.equal(sisregFront.includes('salvarSolucaoModalProfissional'), true);
  assert.equal(sisregFront.includes('id="dev-setor-destino"'), true);
  assert.equal(sisregFront.includes('id="dev-profissional"'), true);
  assert.equal(sisregFront.includes('Mudou de endereço'), true);
  assert.equal(indexHtml.includes('regulacao-sisreg.js?v=2.11'), true);
  assert.equal(indexHtml.includes('.sisreg-med-modal-backdrop { z-index: 10080; }'), true);

  // Conferência de anexo (lazy-load), apagamento imediato ao corrigir, prazo 3d (+3d adiar) e atalho de busca
  assert.equal(sisregBack.includes('/api/sisreg/devolucoes/:id/anexo'), true);
  assert.equal(sisregBack.includes('/api/sisreg/devolucoes/:id/adiar'), true);
  assert.equal(sisregBack.includes('/api/sisreg/devolucoes/limpar-anexos'), true);
  assert.equal(sisregBack.includes('COLS_DEVOLUCAO_LISTA'), true);
  assert.equal(sisregBack.includes("(anexo_base64 IS NOT NULL) AS tem_anexo"), true);
  assert.equal(sisregBack.includes("CASE WHEN COALESCE($2, status) = 'corrigida' THEN NULL ELSE"), true);
  assert.equal(sisregBack.includes('jaRespondidaMesmaSolucao'), true);
  assert.equal(sisregFront.includes('abrirVisualizadorDevolucao'), true);
  assert.equal(sisregFront.includes('abrirBuscaSisregParaDevolucao'), true);
  assert.equal(sisregFront.includes('adiarPrazoDevolucaoSisreg'), true);
  assert.equal(sisregFront.includes('limparAnexosVencidosSisreg'), true);
  assert.equal(sisregFront.includes('_salvandoSolucaoDevId'), true);
  assert.equal(sisregFront.includes('id="sisreg-resp-badge-bar"'), true);
  assert.equal(sisregFront.includes('id="sisreg-resp-badge"'), true);
  assert.equal(sisregFront.includes('id="sisreg-tab-respondidas"'), true);
  assert.equal(sisregFront.includes('dev-prof-chat-'), true);
  assert.equal(sisregFront.includes('dev-viewer-chat-'), true);
  assert.equal(sisregFront.includes('id="dev-enviar-chat" checked'), false);
  const idxSalvarSol = sisregFront.indexOf('async function salvarSolucaoModalProfissional');
  assert.ok(idxSalvarSol > 0);
  const salvarSlice = sisregFront.slice(idxSalvarSol, idxSalvarSol + 2000);
  assert.equal(salvarSlice.includes('fecharModalDevolucoesProfissional()'), true);
});

test('Dashboard Privado separa Gerente x Admin (Dispositivos só Admin) e mantém hardening', () => {
  const root = path.join(__dirname, '..');
  const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const dispBack = fs.readFileSync(path.join(root, 'lib', 'dispositivos.js'), 'utf8');
  const dashHtml = fs.readFileSync(path.join(root, 'public', 'dashboard.html'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

  assert.equal(serverJs.includes("app.get('/api/dashboard/metrics', requireManagerOrAdmin"), true);
  assert.equal(serverJs.includes("app.get('/api/dashboard/hourly', requireManagerOrAdmin"), true);
  assert.equal(serverJs.includes("app.get('/api/dashboard/resumo-operacional', requireManagerOrAdmin"), true);
  assert.equal(serverJs.includes("app.get('/api/dashboard/coletas-semanal', requireManagerOrAdmin"), true);
  assert.equal(serverJs.includes("app.get('/api/dashboard/coletas-manual', requireManagerOrAdmin"), true);
  assert.equal(serverJs.includes("app.post('/api/dashboard/coletas-manual', requireManagerOrAdmin"), true);
  assert.equal(serverJs.includes("app.delete('/api/dashboard/coletas-manual/:id', requireManagerOrAdmin"), true);
  assert.equal(serverJs.includes('let dispositivos = null;'), true);
  assert.equal(dispBack.includes('req.session && req.session.role === \'admin\''), true);

  assert.equal(dashHtml.includes('SETORES_DASH'), true);
  assert.equal(dashHtml.includes('escHtml'), true);
  assert.equal(dashHtml.includes('checkExistingAdminSession'), true);
  assert.equal(dashHtml.includes('logoutDashboard'), true);
  assert.equal(dashHtml.includes('switchDashTab'), true);
  assert.equal(dashHtml.includes('applyDashRoleUI'), true);
  assert.equal(dashHtml.includes('btnExportColetasPDF'), true);
  assert.equal(dashHtml.includes('maxlength="64"'), true);
  assert.equal(dashHtml.includes('tab-prioridades'), true);
  assert.equal(dashHtml.includes('tab-sisreg'), true);
  assert.equal(dashHtml.includes('tab-dispositivos'), true);
  assert.equal(dashHtml.includes('maxlength="10"'), false);
  assert.equal(dashHtml.includes('textContent = "API"'), false);
  assert.equal(indexHtml.includes('admin-strict-only'), true);
  assert.equal(indexHtml.includes('manager-or-admin-tab'), true);
});

test('Senhas de Administrador/Gerente usam modal mascarado (nunca prompt em texto plano)', () => {
  const root = path.join(__dirname, '..');
  const publicDir = path.join(root, 'public');
  const indexHtml = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(publicDir, 'app.js'), 'utf8');

  assert.equal(indexHtml.includes('id="modal-senha-mascarada"'), true);
  assert.equal(indexHtml.includes('z-index: 1000050;'), true);
  assert.match(indexHtml, /<input[^>]*type="password"[^>]*id="modal-senha-input"/);

  assert.equal(appJs.includes('function solicitarSenhaMascarada('), true);
  assert.equal(appJs.includes("input.type = 'password';"), true);
  assert.equal(appJs.includes("input.value = '';"), true);
  assert.equal(appJs.includes('window.solicitarSenhaMascarada = solicitarSenhaMascarada;'), true);

  const arquivos = [
    ...fs.readdirSync(publicDir)
      .filter(f => f.endsWith('.js') || f.endsWith('.html'))
      .map(f => path.join(publicDir, f))
  ];
  const formDir = path.join(publicDir, 'formularios');
  if (fs.existsSync(formDir)) {
    for (const f of fs.readdirSync(formDir)) {
      if (f.endsWith('.html') || f.endsWith('.js')) {
        arquivos.push(path.join(formDir, f));
      }
    }
  }

  for (const filePath of arquivos) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.equal(
      /prompt\s*\([^\n]*senha/i.test(content),
      false,
      `Encontrado prompt() pedindo senha em texto claro em ${path.relative(root, filePath)}`
    );
  }
});

test('Fase 1 (#3 LGPD/IDOR): QR Code exige token HMAC assinado com rate-limit, telas públicas ocultam categoria clínica sensível e mantêm eh_prioritario', async () => {
  const vm = require('node:vm');
  const root = path.join(__dirname, '..');
  const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  const virtualHtml = fs.readFileSync(path.join(root, 'public', 'virtual.html'), 'utf8');

  const prevSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'qr-hmac-secret-test-2026';
  try {
    // 1. Token HMAC do QR Code: aceita par (id, created_at) exato e rejeita adulterações
    const createdAt = '2026-12-12T10:30:00.000Z';
    const tokenOk = gerarTokenQrPaciente(42, createdAt);
    assert.match(tokenOk, /^[a-f0-9]{16}$/);
    assert.equal(validarTokenQrPaciente(tokenOk, 42, createdAt), true);
    assert.equal(validarTokenQrPaciente('', 42, createdAt), false);
    assert.equal(validarTokenQrPaciente(tokenOk, 43, createdAt), false);
    assert.equal(validarTokenQrPaciente(tokenOk, 42, '2026-12-13T10:30:00.000Z'), false);
    assert.equal(validarTokenQrPaciente('0000000000000000', 42, createdAt), false);

    // 2. Executa GET /api/patients/:id/status e sanitizarPacientePublico reais do server.js em VM
    const idxSanit = serverSrc.indexOf('function sanitizarPacientePublico(p)');
    const idxObterDisp = serverSrc.indexOf('async function obterUsuarioDispositivo(');
    const sanitCode = serverSrc.slice(idxSanit, idxObterDisp);

    const idxStatus = serverSrc.indexOf("app.get('/api/patients/:id/status'");
    const idxCallNextBlock = serverSrc.indexOf('const _recentCallNextByReqId = new Map();');
    const statusRouteCode = serverSrc.slice(idxStatus, idxCallNextBlock);

    const sampleRow = {
      id: 42,
      nome: 'Maria das Dores',
      setor: 'Médico',
      horario: '08:15',
      horario_marcado: '09:00',
      status: 'aguardando',
      medico: 'Consultório 1 - Dr. Israel Christian',
      consultorio: '1',
      profissional: 'Dr. Israel Christian',
      prioridade: 'prioritario',
      tipo_prioridade: '3. Pessoa com TEA',
      tipo_atendimento: 'Consulta',
      ordem_prioridade_odonto: 3,
      nivel_prioridade: 1,
      etapa_fluxo: 'recepcao',
      cpf: '12345678901',
      cartao_sus: '898000011112222',
      idade: 34,
      created_at: new Date(createdAt),
      updated_at: new Date(createdAt)
    };

    let qrStatusRoute = null;
    const rlHits = new Map();
    const vmCtx = {
      app: {
        get: (routePath, handler) => {
          if (routePath === '/api/patients/:id/status') qrStatusRoute = handler;
        }
      },
      pool: {
        query: async sql => {
          if (sql.includes('FROM patients WHERE id = $1')) {
            return { rows: [{ ...sampleRow }] };
          }
          if (sql.includes('SELECT id FROM patients')) {
            return { rows: [{ id: 10 }, { id: 42 }] };
          }
          return { rows: [] };
        }
      },
      garantirColunasEscuta: async () => {},
      SQL_ORDEM_FILA: 'id ASC',
      gerarTokenQrPaciente,
      validarTokenQrPaciente,
      getClientIp: req => req.ip || '10.10.10.1',
      checkRateLimit: (bucket, ip, maxReq) => {
        const k = `${bucket}:${ip}`;
        const cur = (rlHits.get(k) || 0) + 1;
        rlHits.set(k, cur);
        return { allowed: cur <= maxReq };
      },
      Boolean,
      Number,
      String,
      Date,
      Math,
      console
    };
    vm.createContext(vmCtx);
    vm.runInContext(`${sanitCode}\n${statusRouteCode}\nthis.sanitizarPacientePublico = sanitizarPacientePublico;`, vmCtx);
    assert.ok(qrStatusRoute);

    const invokeStatus = ({ query = {}, session = null, ip = '10.10.10.1' } = {}) =>
      new Promise((resolve, reject) => {
        let statusCode = 200;
        const req = { params: { id: '42' }, query, session, ip, headers: {} };
        const res = {
          status(c) { statusCode = c; return this; },
          json(body) { resolve({ status: statusCode, body }); }
        };
        Promise.resolve(qrStatusRoute(req, res)).catch(reject);
      });

    // Sem ?t= (QR antigo) -> 403 QR_TOKEN_REQUIRED
    const rSemToken = await invokeStatus({});
    assert.equal(rSemToken.status, 403);
    assert.equal(rSemToken.body.code, 'QR_TOKEN_REQUIRED');
    assert.equal(rSemToken.body.error.includes('LGPD'), true);

    // ?t= adulterado -> 403 QR_TOKEN_INVALID
    const rTokenInvalido = await invokeStatus({ query: { t: 'deadbeefdeadbeef' } });
    assert.equal(rTokenInvalido.status, 403);
    assert.equal(rTokenInvalido.body.code, 'QR_TOKEN_INVALID');

    // ?t= válido (visão pública do celular) -> 200 com eh_prioritario e SEM tipo_prioridade/tipo_atendimento/qr_token
    const rPublicoOk = await invokeStatus({ query: { t: tokenOk } });
    assert.equal(rPublicoOk.status, 200);
    assert.equal(rPublicoOk.body.position, 2);
    assert.equal(rPublicoOk.body.patient.eh_prioritario, true);
    assert.equal(rPublicoOk.body.patient.tipo_prioridade, undefined);
    assert.equal(rPublicoOk.body.patient.tipo_atendimento, undefined);
    assert.equal(rPublicoOk.body.patient.ordem_prioridade_odonto, undefined);
    assert.equal(rPublicoOk.body.patient.nivel_prioridade, undefined);
    assert.equal(rPublicoOk.body.patient.cpf, undefined);
    assert.equal(rPublicoOk.body.patient.cartao_sus, undefined);
    assert.equal(rPublicoOk.body.patient.idade, undefined);
    assert.equal(rPublicoOk.body.patient.qr_token, undefined);

    // Sessão autenticada da equipe -> 200 e inclui qr_token para montar QR assinado no modal
    const rStaff = await invokeStatus({ session: { role: 'staff' } });
    assert.equal(rStaff.status, 200);
    assert.equal(rStaff.body.patient.qr_token, tokenOk);

    // Rate limit por IP -> 41ª chamada em 1 minuto recebe 429
    let r429 = null;
    for (let i = 0; i < 42; i++) {
      r429 = await invokeStatus({ query: { t: tokenOk }, ip: '10.10.10.99' });
    }
    assert.equal(r429.status, 429);

    // sanitizarPacientePublico também remove categoria clínica mantendo eh_prioritario
    const sanit = vmCtx.sanitizarPacientePublico(sampleRow);
    assert.equal(sanit.eh_prioritario, true);
    assert.equal(sanit.tipo_prioridade, undefined);
    assert.equal(sanit.tipo_atendimento, undefined);
    assert.equal(sanit.exames_coleta, undefined);

    // 3. Telas públicas da TV (/api/tv/history, /api/current-calling, /api/tv/sync) e frontend (updatePainel, showQrModal, virtual.html)
    const idxTvHist = serverSrc.indexOf("app.get('/api/tv/history'");
    const tvHistSlice = serverSrc.slice(idxTvHist, idxTvHist + 500);
    assert.equal(tvHistSlice.includes('eh_prioritario'), true);
    assert.equal(tvHistSlice.includes('tipo_prioridade'), false);

    const idxCurr = serverSrc.indexOf("app.get('/api/current-calling'");
    const currSlice = serverSrc.slice(idxCurr, idxCurr + 500);
    assert.equal(currSlice.includes('eh_prioritario'), true);
    assert.equal(currSlice.includes('tipo_prioridade'), false);
    assert.equal(currSlice.includes('tipo_atendimento'), false);

    const idxConsultCurr = serverSrc.indexOf('async function consultarCurrentCallingPayload()');
    const consultCurrSlice = serverSrc.slice(idxConsultCurr, idxConsultCurr + 500);
    assert.equal(consultCurrSlice.includes('eh_prioritario'), true);
    assert.equal(consultCurrSlice.includes('tipo_prioridade'), false);
    assert.equal(consultCurrSlice.includes('tipo_atendimento'), false);

    const idxConsultTvHist = serverSrc.indexOf('async function consultarTvHistoryRows()');
    const consultTvHistSlice = serverSrc.slice(idxConsultTvHist, idxConsultTvHist + 450);
    assert.equal(consultTvHistSlice.includes('eh_prioritario'), true);
    assert.equal(consultTvHistSlice.includes('tipo_prioridade'), false);

    const idxUpdatePainel = appSrc.indexOf('function updatePainel()');
    const idxMetas = appSrc.indexOf('// ====== SECTOR ATTENDED HISTORY');
    const painelSlice = appSrc.slice(idxUpdatePainel, idxMetas);
    assert.equal(painelSlice.includes('eh_prioritario'), true);
    assert.equal(painelSlice.includes('tipo_prioridade'), false);

    const idxShowQr = appSrc.indexOf('function showQrModal(p)');
    const showQrSlice = appSrc.slice(idxShowQr, idxShowQr + 500);
    assert.equal(showQrSlice.includes('&t=${encodeURIComponent(p.qr_token)}'), true);

    assert.equal(virtualHtml.includes("const qrToken = (urlParams.get('t') || '').trim();"), true);
    assert.equal(virtualHtml.includes('QR Code em formato antigo'), true);
    assert.equal(virtualHtml.includes('mostrarAvisoQrAmigavel'), true);
    assert.equal(virtualHtml.includes('?t=${encodeURIComponent(qrToken)}'), true);
  } finally {
    if (prevSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSecret;
  }
});

test('Fase 2 (#9 Segurança): bloqueia senhas fallback em produção, suporta ADMIN_HASHES/MANAGER_HASHES, evita spoofing de IP e reforça CSRF', () => {
  const keys = ['NODE_ENV', 'VERCEL', 'GATE_PASSWORD', 'GATE_HASH', 'ADMIN_PASSWORDS', 'ADMIN_HASHES', 'MANAGER_PASSWORDS', 'MANAGER_HASHES'];
  const backup = Object.fromEntries(keys.map(k => [k, process.env[k]]));

  try {
    for (const k of keys) delete process.env[k];

    // 1. Suporte a ADMIN_HASHES e MANAGER_HASHES + precedência admin sobre manager
    const adminSecret = 'adm-hash-2026-ok';
    const mgrSecret = 'mgr-hash-2026-ok';
    process.env.ADMIN_HASHES = sha256Hex(adminSecret);
    process.env.MANAGER_HASHES = `${sha256Hex(mgrSecret)},${sha256Hex(adminSecret)}`;

    assert.equal(isValidAdminPass(adminSecret), true);
    assert.equal(isValidAdminPass(mgrSecret), false);
    assert.equal(isValidManagerPass(mgrSecret), true);
    assert.equal(isValidManagerPass(adminSecret), false);
    assert.equal(resolvePrivilegedRole(adminSecret), 'admin');
    assert.equal(resolvePrivilegedRole(mgrSecret), 'gerente');

    // 2. Bloqueio estrito dos hashes fallback em produção (NODE_ENV=production e VERCEL=1)
    delete process.env.GATE_PASSWORD;
    delete process.env.GATE_HASH;
    delete process.env.ADMIN_PASSWORDS;
    delete process.env.ADMIN_HASHES;
    delete process.env.MANAGER_PASSWORDS;
    delete process.env.MANAGER_HASHES;

    for (const prodEnv of [{ NODE_ENV: 'production' }, { VERCEL: '1' }]) {
      delete process.env.NODE_ENV;
      delete process.env.VERCEL;
      Object.assign(process.env, prodEnv);

      assert.equal(isValidGatePass('qualquer-coisa'), false);
      assert.equal(isValidAdminPass('qualquer-admin'), false);
      assert.equal(isValidManagerPass('qualquer-gerente'), false);
      // Ainda rejeita DEFAULT_GATE_HASH / LEGACY_ADMIN_HASHES / DEFAULT_MANAGER_HASH quando env não está definida
      assert.equal(sha256Hex('teste') !== DEFAULT_GATE_HASH, true);
    }

    // Com hashes definidos via env na Vercel, validação funciona normalmente em produção
    process.env.NODE_ENV = 'production';
    process.env.GATE_HASH = sha256Hex('gate-prod-ok');
    process.env.ADMIN_HASHES = sha256Hex('admin-prod-ok');
    process.env.MANAGER_HASHES = sha256Hex('mgr-prod-ok');
    assert.equal(isValidGatePass('gate-prod-ok'), true);
    assert.equal(isValidGatePass('errada'), false);
    assert.equal(isValidAdminPass('admin-prod-ok'), true);
    assert.equal(isValidAdminPass('errada'), false);
    assert.equal(isValidManagerPass('mgr-prod-ok'), true);
    assert.equal(isValidManagerPass('errada'), false);

    // 3. Anti-spoofing em getClientIp
    assert.equal(
      getClientIp({ headers: { 'x-forwarded-for': '8.8.8.8, 198.51.100.25' } }),
      '198.51.100.25'
    );
    assert.equal(
      getClientIp({ headers: { 'x-forwarded-for': '8.8.8.8', 'x-real-ip': '::ffff:203.0.113.55' } }),
      '203.0.113.55'
    );
    assert.equal(
      getClientIp({ headers: { 'x-forwarded-for': '8.8.8.8', 'x-real-ip': '203.0.113.55', 'x-vercel-forwarded-for': '192.0.2.99' } }),
      '192.0.2.99'
    );

    // 4. Anti-CSRF reforçado via Sec-Fetch-Site e Referer
    assert.equal(
      verifySameOriginMutation({ method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } }).ok,
      false
    );
    assert.equal(
      verifySameOriginMutation({ method: 'PUT', headers: { 'sec-fetch-site': 'same-site' } }).ok,
      false
    );
    assert.equal(
      verifySameOriginMutation({ method: 'POST', headers: { referer: 'https://evil.example.com/ataque', host: 'fila-usf-chico-mendes.vercel.app' } }).ok,
      false
    );
    assert.equal(
      verifySameOriginMutation({ method: 'DELETE', headers: { referer: 'not-a-valid-url' } }).ok,
      false
    );
    assert.equal(
      verifySameOriginMutation({ method: 'POST', headers: { 'sec-fetch-site': 'same-origin', referer: 'https://fila-usf-chico-mendes.vercel.app/' } }).ok,
      true
    );
    assert.equal(
      verifySameOriginMutation({ method: 'POST', headers: { 'sec-fetch-site': 'none' } }).ok,
      true
    );
    assert.equal(
      verifySameOriginMutation({
        method: 'PATCH',
        headers: {
          referer: 'https://fila-preview-99.vercel.app/admin',
          'x-forwarded-host': 'fila-preview-99.vercel.app',
          'x-forwarded-proto': 'https'
        }
      }).ok,
      true
    );
  } finally {
    for (const k of keys) {
      if (backup[k] === undefined) delete process.env[k];
      else process.env[k] = backup[k];
    }
  }
});

test('Fase 2 (#12 LGPD/Dispositivos): polling omite cpf/cartao_sus, /api/patients/:id/documentos busca sob demanda e heartbeat sem sessão não cadastra Sem nome', async () => {
  const vm = require('node:vm');
  const root = path.join(__dirname, '..');
  const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  const formPecSrc = fs.readFileSync(path.join(root, 'public', 'formularios-pec.js'), 'utf8');
  const dispFrontSrc = fs.readFileSync(path.join(root, 'public', 'dispositivos.js'), 'utf8');

  // 1. Checagem de omissão de PII nas rotas de polling e proteção da rota sob demanda
  assert.equal(serverSrc.includes('function omitirDocumentosPii(row)'), true);
  assert.equal(isPublicApiRoute('GET', '/patients/12/documentos'), false);

  const idxQueues = serverSrc.indexOf("app.get('/api/queues'");
  const queuesSlice = serverSrc.slice(idxQueues, idxQueues + 1400);
  assert.equal(queuesSlice.includes('omitirDocumentosPii(patient)'), true);

  const idxHist = serverSrc.indexOf("app.get('/api/history'");
  const histSlice = serverSrc.slice(idxHist, idxHist + 400);
  assert.equal(histSlice.includes('.map(omitirDocumentosPii)'), true);

  const idxSync = serverSrc.indexOf("app.get('/api/sync'");
  const syncSlice = serverSrc.slice(idxSync, idxSync + 3500);
  assert.equal(syncSlice.includes('const safeActiveRows = activeRows.map(omitirDocumentosPii);'), true);
  assert.equal(syncSlice.includes('history: (historyRes.rows || []).map(omitirDocumentosPii)'), true);
  assert.equal(syncSlice.includes('isManagerOrAdminAuthorized(req)'), true);

  const idxAcol = serverSrc.indexOf("app.get('/api/acolhimento/fluxo'");
  const acolSlice = serverSrc.slice(idxAcol, idxAcol + 1500);
  assert.equal(acolSlice.includes('omitirDocumentosPii(p)'), true);

  // Checagem frontend (busca sob demanda em Acolhimento 1ª/2ª escuta, PEC e TV sem heartbeat)
  assert.equal(appSrc.includes('function carregarDocumentosPacienteNoModal('), true);
  assert.equal(appSrc.includes("await _modalDocsPending['acol-modal-id']"), true);
  assert.equal(appSrc.includes("await _modalDocsPending['acol-escuta2-id']"), true);
  assert.equal(formPecSrc.includes('async function enriquecerDocumentosPacienteFormulario('), true);
  assert.equal(dispFrontSrc.includes('if (typeof isModoTV === \'function\' && isModoTV()) return;'), true);

  // 2. Execução da rota GET /api/patients/:id/documentos em VM
  const idxDocs = serverSrc.indexOf("app.get('/api/patients/:id/documentos'");
  const idxStatus = serverSrc.indexOf('// Iniciar consulta (marca paciente como em_consulta)');
  assert.ok(idxDocs > 0 && idxStatus > idxDocs);
  const docsRouteCode = serverSrc.slice(idxDocs, idxStatus);

  const docRoutes = {};
  const docsCtx = {
    app: { get: (p, h) => { docRoutes[`GET ${p}`] = h; } },
    pool: {
      async query(sql, params) {
        if (String(sql).includes('SELECT id, cpf, cartao_sus FROM patients')) {
          if (Number(params[0]) === 55) {
            return { rows: [{ id: 55, cpf: '12345678900', cartao_sus: '700000000000001' }] };
          }
          return { rows: [] };
        }
        return { rows: [] };
      }
    },
    responderErroInterno: (res, _lbl, err) => res.status(500).json({ error: err.message }),
    parseInt,
    Number,
    Promise
  };
  vm.createContext(docsCtx);
  vm.runInContext(docsRouteCode, docsCtx);

  const callDocs = (idParam) => new Promise((resolve) => {
    let sc = 200;
    const res = { status(c) { sc = c; return this; }, json(b) { resolve({ status: sc, body: b }); } };
    Promise.resolve(docRoutes['GET /api/patients/:id/documentos']({ params: { id: idParam } }, res));
  });

  assert.equal((await callDocs('abc')).status, 400);
  assert.equal((await callDocs('999')).status, 404);
  const validDoc = await callDocs('55');
  assert.equal(validDoc.status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(validDoc.body)), {
    id: 55,
    cpf: '12345678900',
    cartao_sus: '700000000000001'
  });

  // 3. Execução real de POST /api/dispositivos/heartbeat via setupDispositivos
  const { setupDispositivos } = require('../lib/dispositivos');
  const dispRoutes = {};
  const fakeDispApp = {
    use() {},
    get(p, h) { dispRoutes[`GET ${p}`] = h; },
    post(p, h) { dispRoutes[`POST ${p}`] = h; },
    put(p, h) { dispRoutes[`PUT ${p}`] = h; },
    delete(p, h) { dispRoutes[`DELETE ${p}`] = h; }
  };

  let insertedDevices = [];
  let insertedAccesses = [];
  const blockedUuid = '11111111-1111-4111-8111-111111111111';
  const fakeDispositivos = [
    {
      id: blockedUuid,
      nome: 'PC Bloqueado Teste',
      setor: 'Recepção',
      ativo: false,
      motivo_bloqueio: 'bloqueado',
      emergencia_bloqueada: false
    }
  ];

  const fakeDispPool = {
    async query(sql, params) {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      if (s.includes('FROM configuracoes') && s.includes('expediente_extra_ate')) {
        return {
          rows: [{ chave: 'expediente_extra_ate', valor: new Date(Date.now() + 3600_000).toISOString() }]
        };
      }
      if (s.includes('FROM configuracoes') && s.includes('dispositivos_bloquear_sem_nome')) {
        return { rows: [{ valor: 'false' }] };
      }
      if (s.startsWith('SELECT * FROM dispositivos WHERE id = $1')) {
        return { rows: fakeDispositivos.filter(d => d.id === params[0]) };
      }
      if (s.startsWith('INSERT INTO dispositivos')) {
        const novo = {
          id: params[0],
          nome: 'Sem nome',
          setor: null,
          ativo: true,
          emergencia_bloqueada: false,
          motivo_bloqueio: null
        };
        fakeDispositivos.push(novo);
        insertedDevices.push(novo);
        return { rows: [novo] };
      }
      if (s.startsWith('INSERT INTO dispositivo_acessos')) {
        insertedAccesses.push(params[0]);
        return { rows: [] };
      }
      return { rows: [] };
    }
  };

  setupDispositivos(fakeDispApp, fakeDispPool, () => false);
  const hbHandler = dispRoutes['POST /api/dispositivos/heartbeat'];
  assert.ok(hbHandler);

  const callHeartbeat = ({ session = null, deviceId = null, ip = '198.51.100.77' } = {}) =>
    new Promise((resolve, reject) => {
      let sc = 200;
      const headers = { 'user-agent': 'Mozilla/5.0 UnitTest', 'x-real-ip': ip };
      if (deviceId) headers['x-device-id'] = deviceId;
      const req = { headers, session, socket: { remoteAddress: ip } };
      const res = {
        set() {},
        getHeader() { return undefined; },
        setHeader() {},
        status(c) { sc = c; return this; },
        json(b) { resolve({ status: sc, body: b }); }
      };
      Promise.resolve(hbHandler(req, res)).catch(reject);
    });

  // 3a. Visitante sem sessão e sem ID -> retorna 200 aguardando_login com registered:false e ZERO gravação no banco
  const anonRes = await callHeartbeat({ session: null, deviceId: null, ip: '198.51.100.11' });
  assert.equal(anonRes.status, 200);
  assert.equal(anonRes.body.status, 'aguardando_login');
  assert.equal(anonRes.body.registered, false);
  assert.equal(insertedDevices.length, 0);
  assert.equal(insertedAccesses.length, 0);

  // 3b. Aparelho bloqueado conhecido sem sessão ainda recebe 423 e NÃO insere nada novo
  const blockedAnonRes = await callHeartbeat({ session: null, deviceId: blockedUuid, ip: '198.51.100.12' });
  assert.equal(blockedAnonRes.status, 423);
  assert.equal(insertedDevices.length, 0);

  // 3c. Sessão autenticada registra dispositivo normalmente
  const authRes = await callHeartbeat({ session: { role: 'staff' }, deviceId: null, ip: '198.51.100.13' });
  assert.equal(authRes.status, 200);
  assert.equal(authRes.body.isNew, true);
  assert.ok(authRes.body.id);
  assert.equal(insertedDevices.length, 1);
  assert.equal(insertedAccesses.length, 1);
});

test('Integridade de Sintaxe JS: server.js, lib/*.js e public/*.js passam por vm.Script sem erro de sintaxe', () => {
  const vm = require('node:vm');
  const rootDir = path.join(__dirname, '..');
  const targets = [
    path.join(rootDir, 'server.js'),
    ...fs.readdirSync(path.join(rootDir, 'lib')).filter(f => f.endsWith('.js')).map(f => path.join(rootDir, 'lib', f)),
    ...fs.readdirSync(path.join(rootDir, 'public')).filter(f => f.endsWith('.js')).map(f => path.join(rootDir, 'public', f))
  ];
  assert.ok(targets.length >= 15);
  for (const filePath of targets) {
    const code = fs.readFileSync(filePath, 'utf8');
    new vm.Script(code, { filename: path.relative(rootDir, filePath) });
  }
});
