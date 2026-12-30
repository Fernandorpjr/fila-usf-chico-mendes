// @ts-nocheck
if (process.env.NODE_ENV !== 'production') {
  try { require('dotenv').config(); } catch (e) {}
}
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const app = express();
const server = http.createServer(app);

// Socket.io removido completamente para economizar Invocations/GB-h no Vercel
const io = { emit: () => {} };

const {
  setupDispositivos,
  getDeviceId,
  MAX_TENTATIVAS_ANTES_BLOQUEIO,
  MAX_TENTATIVAS_EMERGENCIA,
  consultarEstadoBloqueioDispositivo,
  registrarFalhaAuthDispositivo,
  registrarFalhaEmergenciaDispositivo,
  resetarTentativasAuthDispositivo
} = require('./lib/dispositivos');
const { setupHistorico } = require('./lib/historico');
const {
  SETORES_HORARIO_MARCADO,
  normalizarHorarioMarcado,
  calcularOrdemPrioridadeOdonto,
  sortQueueRows,
  isRegistroRechamadaOuEncaminhamento,
  deduplicarAtendimentosPorDiaSetor,
  agruparEtapaAcolhimento,
  resolverEstadoTransferenciaAcolhimento
} = require('./lib/prioridade');
const {
  setupReceitas,
  anexarResumoPrevias,
  salvarPreviaReceita,
  SQL_EH_ENCAMINHAMENTO_PREVIA
} = require('./lib/receitas');
const { setupSisreg } = require('./lib/sisreg');
const { setupMano } = require('./lib/mano');
const { setupMobileScan } = require('./lib/mobile-scan');
const {
  normalizarPayloadExamesColeta,
  extrairCodigosExamesDeTexto,
  calcularResumoTubosColeta
} = require('./public/exames-tubos');
const {
  SESSION_TTL_MS,
  isValidGatePass,
  isValidAdminPass,
  isValidManagerPass,
  isValidReguladorPass,
  resolvePrivilegedRole,
  isPublicApiRoute,
  verifySameOriginMutation,
  getSessionFromRequest,
  gerarTokenQrPaciente,
  validarTokenQrPaciente,
  shouldRefreshSession,
  warnIfWeakSessionSecret,
  setSessionCookie,
  clearSessionCookie,
  getClientIp,
  isRateLimited,
  recordRateLimitHit,
  resetRateLimit,
  checkRateLimit,
  buildCorsOptions,
  securityHeadersMiddleware
} = require('./lib/seguranca');

warnIfWeakSessionSecret();

const SQL_HOJE_RECIFE_RANGE = `(created_at >= (date_trunc('day', NOW() AT TIME ZONE 'America/Recife') AT TIME ZONE 'America/Recife') AND created_at < ((date_trunc('day', NOW() AT TIME ZONE 'America/Recife') + INTERVAL '1 day') AT TIME ZONE 'America/Recife'))`;

function sqlHojeRecifeRange(col = 'created_at') {
  return `(${col} >= (date_trunc('day', NOW() AT TIME ZONE 'America/Recife') AT TIME ZONE 'America/Recife') AND ${col} < ((date_trunc('day', NOW() AT TIME ZONE 'America/Recife') + INTERVAL '1 day') AT TIME ZONE 'America/Recife'))`;
}

function sqlDiaRecifeRange(col = 'created_at', dateExpr = '$1::date') {
  return `(${col} >= ((${dateExpr})::timestamp AT TIME ZONE 'America/Recife') AND ${col} < (((${dateExpr}) + INTERVAL '1 day')::timestamp AT TIME ZONE 'America/Recife'))`;
}

function sqlTurnoDiaRecifeRange(col = 'created_at', turno = 'manha', dateExpr = '$1::date') {
  if (turno === 'tarde') {
    return `(${col} >= (((${dateExpr}) + INTERVAL '12 hours')::timestamp AT TIME ZONE 'America/Recife') AND ${col} < (((${dateExpr}) + INTERVAL '1 day')::timestamp AT TIME ZONE 'America/Recife'))`;
  }
  return `(${col} >= ((${dateExpr})::timestamp AT TIME ZONE 'America/Recife') AND ${col} < (((${dateExpr}) + INTERVAL '12 hours')::timestamp AT TIME ZONE 'America/Recife'))`;
}

function sqlPeriodoRecifeRange(col = 'data_hora', startExpr = '$1::date', endExpr = '$2::date') {
  return `(${col} >= ((${startExpr})::timestamp AT TIME ZONE 'America/Recife') AND ${col} < (((${endExpr}) + INTERVAL '1 day')::timestamp AT TIME ZONE 'America/Recife'))`;
}

function responderErroInterno(res, contexto, error, fallbackMsg = 'Erro interno no servidor. Tente novamente em instantes.') {
  console.error(`❌ [${contexto}]`, error?.message || error);
  return res.status(500).json({ error: fallbackMsg });
}

const PORT = process.env.PORT || 3000;

function getDataHojeRecife() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Recife',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

// ====== CONFIGURAÇÃO ÚNICA: PRIORIDADE POR IDADE (PARTE A) ======
const CONFIG_PRIORIDADE = {
  PROPORCAO_PRIORITARIOS: 2,
  LIMITE_ESPERA_NORMAL_MIN: 60,
  SUPERPRIORIDADE_MAX_RANK: 4 // 1=80+, 2=PCD, 3=TEA, 4=Gestante (sempre na frente)
};

function calcularNivelPrioridade(idadeVal, prioridadeManual, tipoPrioridade, condicoesEspeciais) {
  let idadeNum = null;
  if (idadeVal !== undefined && idadeVal !== null && String(idadeVal).trim() !== '') {
    const parsed = Number(idadeVal);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 120) {
      return { erro: 'A idade deve ser um número inteiro entre 0 e 120 anos (ou ficar em branco).' };
    }
    idadeNum = parsed;
  }

  const tipoNorm = String(tipoPrioridade || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const condNorm = String(condicoesEspeciais || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  // Criança de colo (meses / idade 0 ou selecionada no tipo/condição) tem prioridade Nível 1 igual a 80+ anos
  const isCriancaColo =
    tipoNorm.includes('colo') ||
    condNorm.includes('crianca_colo') ||
    prioridadeManual === 'crianca_colo' ||
    (idadeNum !== null && idadeNum === 0);

  const temCondicaoPrioritaria =
    condNorm.includes('gestante') ||
    condNorm.includes('idoso') ||
    condNorm.includes('deficiencia') ||
    condNorm.includes('pcd') ||
    condNorm.includes('autismo') ||
    condNorm.includes('tea');

  let nivel = 3;
  if ((idadeNum !== null && idadeNum >= 80) || isCriancaColo) {
    nivel = 1;
  } else if (
    (idadeNum !== null && idadeNum >= 60 && idadeNum <= 79) ||
    prioridadeManual === 'prioritario' ||
    Boolean(tipoNorm) ||
    temCondicaoPrioritaria
  ) {
    nivel = 2;
  } else {
    nivel = 3;
  }

  let tipoResolvido = tipoPrioridade ? String(tipoPrioridade).trim() : null;
  if (nivel === 1) {
    if (isCriancaColo && (!tipoResolvido || !tipoNorm.includes('colo'))) {
      tipoResolvido = 'Criança de Colo';
    } else if (!tipoResolvido) {
      tipoResolvido = 'Idoso 80+ (Prioridade Especial)';
    }
  } else if (nivel === 2 && !tipoResolvido) {
    if (idadeNum !== null && idadeNum >= 60) tipoResolvido = 'Idoso 60+';
    else if (condNorm.includes('gestante')) tipoResolvido = 'Gestante';
    else if (condNorm.includes('autismo') || condNorm.includes('tea')) tipoResolvido = 'Autismo/TEA';
    else if (condNorm.includes('deficiencia') || condNorm.includes('pcd')) tipoResolvido = 'PCD';
  }

  return {
    idade: idadeNum,
    nivel,
    prioridade: nivel <= 2 ? 'prioritario' : 'geral',
    tipo_prioridade: tipoResolvido,
    is_crianca_colo: isCriancaColo
  };
}

function preservarOuElevarPrioridade(patientAntes, novosDados = {}) {
  const idadeEfetiva = novosDados.idade !== undefined && novosDados.idade !== null && String(novosDados.idade).trim() !== ''
    ? novosDados.idade
    : patientAntes?.idade;
  const prioManual = novosDados.prioridade || patientAntes?.prioridade || 'geral';
  const tipoPrio = novosDados.tipo_prioridade || patientAntes?.tipo_prioridade || null;
  const condEfetiva = novosDados.condicoes_especiais || patientAntes?.condicoes_especiais || null;

  const calc = calcularNivelPrioridade(idadeEfetiva, prioManual, tipoPrio, condEfetiva);
  const nivelAnterior = Number(patientAntes?.nivel_prioridade || (patientAntes?.prioridade === 'prioritario' ? 2 : 3));
  const nivelNovo = calc.erro ? nivelAnterior : Math.min(nivelAnterior, calc.nivel);
  const prioridadeFinal = nivelNovo <= 2 ? 'prioritario' : 'geral';
  const tipoFinal = calc.tipo_prioridade || patientAntes?.tipo_prioridade || null;

  return {
    nivel_prioridade: nivelNovo,
    prioridade: prioridadeFinal,
    tipo_prioridade: tipoFinal
  };
}

// ====== REGRAS DE PRIORIDADE E HORÁRIO MARCADO EXCLUSIVAS PARA ODONTOLOGIA (Lei nº 10.048/2000) ======
// Ordem estrita de Atendimento Prioritário conforme a imagem (1 a 10):
//  1. Idosos com 80 anos ou mais – prioridade especial.
//  2. Pessoas com deficiência – incluindo cadeirantes.
//  3. Pessoas com TEA.
//  4. Gestantes.
//  5. Lactantes.
//  6. Pessoas acompanhadas de criança de colo (incluindo bebês e crianças menores de 2 anos).
//  7. Pessoas com mobilidade reduzida.
//  8. Pessoas com obesidade.
//  9. Demais pessoas idosas (60 anos ou mais).
// 10. Doadores de sangue, após os demais grupos prioritários.
// 99. Atendimento Geral (sem prioridade legal).
// Regras de prioridade (1 a 10) e Horário Marcado importadas de ./lib/prioridade

function sanitizarPacientePublico(p) {
  if (!p) return p;
  const clone = { ...p };
  clone.eh_prioritario = Boolean(
    clone.eh_prioritario || clone.prioridade === 'prioritario' || Number(clone.nivel_prioridade) <= 2
  );
  delete clone.idade;
  delete clone.busca_ativa;
  delete clone.busca_ativa_ofertada;
  delete clone.busca_ativa_detalhes;
  delete clone.motivo_primeira_escuta;
  delete clone.observacao_segunda_escuta;
  delete clone.previa_receita;
  delete clone.exames_coleta;
  delete clone.cpf;
  delete clone.cartao_sus;
  delete clone.tipo_prioridade;
  delete clone.tipo_atendimento;
  delete clone.ordem_prioridade_odonto;
  delete clone.condicoes_especiais;
  delete clone.queixa;
  delete clone.risco_clinico;
  delete clone.gravidade_final;
  delete clone.nivel_prioridade;
  return clone;
}

function omitirDocumentosPii(row) {
  if (!row || typeof row !== 'object') return row;
  const { cpf, cartao_sus, ...safe } = row;
  return safe;
}

async function obterUsuarioDispositivo(req, dbClientOrPool, rotuloExtra) {
  try {
    const deviceId = getDeviceId(req);
    let deviceNome = 'Dispositivo não identificado';
    if (deviceId && dbClientOrPool) {
      const dRes = await dbClientOrPool.query('SELECT nome, setor FROM dispositivos WHERE id = $1', [deviceId]);
      if (dRes.rows.length > 0) {
        const r = dRes.rows[0];
        deviceNome = r.nome || 'Sem nome';
        if (r.setor && !rotuloExtra) rotuloExtra = r.setor;
      }
    }
    const extra = rotuloExtra ? ` (${rotuloExtra})` : '';
    return `${deviceNome}${extra}`.slice(0, 80);
  } catch (e) {
    return (rotuloExtra ? `Sistema (${rotuloExtra})` : 'Sistema').slice(0, 80);
  }
}

async function anexarBuscaAtivaDetalhes(rows, dbPool) {
  if (!rows || rows.length === 0) return rows;
  const idsComBusca = rows.filter(r => r.busca_ativa).map(r => r.id);
  if (idsComBusca.length === 0) {
    rows.forEach(r => { r.busca_ativa_detalhes = []; });
    return rows;
  }
  try {
    const itensRes = await dbPool.query(
      `SELECT bi.id, bi.entrada_fila_id, bi.motivo_id, bi.texto_outro, bi.ofertado, bi.ofertado_por, bi.ofertado_em,
              m.descricao AS motivo_descricao, m.setor_sugerido
       FROM busca_ativa_itens bi
       JOIN motivos_busca_ativa m ON m.id = bi.motivo_id
       WHERE bi.entrada_fila_id = ANY($1::int[])
       ORDER BY bi.id ASC`,
      [idsComBusca]
    );
    const map = {};
    itensRes.rows.forEach(item => {
      if (!map[item.entrada_fila_id]) map[item.entrada_fila_id] = [];
      map[item.entrada_fila_id].push(item);
    });
    rows.forEach(r => {
      r.busca_ativa_detalhes = map[r.id] || [];
    });
  } catch (e) {
    rows.forEach(r => { r.busca_ativa_detalhes = []; });
  }
  return rows;
}

// Middleware
app.use(cors(buildCorsOptions()));
app.use(securityHeadersMiddleware);
app.use(express.json({ limit: '4.4mb' }));
app.use(express.urlencoded({ limit: '4.4mb', extended: true }));
app.use(express.static('public', {
  etag: true,
  setHeaders(res, filePath) {
    const normPath = String(filePath || '').replace(/\\/g, '/');
    if (normPath.includes('/vendor/pdfjs/') || normPath.includes('/vendor/sortable/')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return;
    }
    const ext = path.extname(normPath).toLowerCase();
    if (ext === '.html' || ext === '.js' || ext === '.css') {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
  }
}));

function responderJsonComEtag(req, res, payload) {
  const body = JSON.stringify(payload);
  const hash = crypto.createHash('sha1').update(body).digest('hex').slice(0, 16);
  const etag = `W/"${Buffer.byteLength(body).toString(16)}-${hash}"`;
  res.set('Cache-Control', 'private, no-cache, must-revalidate');
  res.set('Surrogate-Control', 'no-store');
  res.removeHeader('Pragma');
  res.removeHeader('Expires');
  res.set('ETag', etag);

  const inm = req.headers['if-none-match'];
  if (inm) {
    const tags = String(inm).split(',').map(s => s.trim());
    if (tags.includes(etag) || tags.includes('*')) {
      return res.status(304).end();
    }
  }
  return res.type('application/json; charset=utf-8').send(body);
}

// === BLOQUEIO POR HORÁRIO (06:00 - 18:00 America/Recife | Seg-Sex, Mutirão ou Hora Extra temporária) ===
const EXPEDIENTE_EXTRA_PADRAO_ATE_ISO = '2026-12-03T00:45:00.000Z';
function aplicarPisoExpedienteExtra(extraAteIsoRaw, nowMs = Date.now()) {
  const isoStr = extraAteIsoRaw ? String(extraAteIsoRaw).trim() : '';
  const dbMs = isoStr ? Date.parse(isoStr) : 0;
  const dbValidMs = Number.isFinite(dbMs) && dbMs > 0 ? dbMs : 0;
  const pisoMs = Date.parse(EXPEDIENTE_EXTRA_PADRAO_ATE_ISO);
  if (Number.isFinite(pisoMs) && nowMs < pisoMs && dbValidMs < pisoMs) {
    return { extraAteIso: EXPEDIENTE_EXTRA_PADRAO_ATE_ISO, extraAteMs: pisoMs };
  }
  return {
    extraAteIso: dbValidMs > 0 ? isoStr : '',
    extraAteMs: dbValidMs
  };
}

const _pisoInicialExp = aplicarPisoExpedienteExtra('');
const _mutiraoServerCache = {
  data: '',
  extraAteIso: _pisoInicialExp.extraAteIso,
  extraAteMs: _pisoInicialExp.extraAteMs,
  checkedAt: 0
};
async function getExpedienteConfigServer() {
  const now = Date.now();
  if (now - _mutiraoServerCache.checkedAt < 30000) {
    const piso = aplicarPisoExpedienteExtra(_mutiraoServerCache.extraAteIso, now);
    _mutiraoServerCache.extraAteIso = piso.extraAteIso;
    _mutiraoServerCache.extraAteMs = piso.extraAteMs;
    return _mutiraoServerCache;
  }
  try {
    const r = await pool.query(
      `SELECT chave, valor FROM configuracoes WHERE chave IN ('mutirao_data_liberada', 'expediente_extra_ate')`
    );
    let mutiraoData = '';
    let extraAteIso = '';
    for (const row of r.rows || []) {
      if (row.chave === 'mutirao_data_liberada') mutiraoData = row.valor || '';
      if (row.chave === 'expediente_extra_ate') extraAteIso = row.valor || '';
    }
    const piso = aplicarPisoExpedienteExtra(extraAteIso, now);
    _mutiraoServerCache.data = mutiraoData;
    _mutiraoServerCache.extraAteIso = piso.extraAteIso;
    _mutiraoServerCache.extraAteMs = piso.extraAteMs;
    _mutiraoServerCache.checkedAt = now;
  } catch {
    const piso = aplicarPisoExpedienteExtra(_mutiraoServerCache.extraAteIso, now);
    _mutiraoServerCache.extraAteIso = piso.extraAteIso;
    _mutiraoServerCache.extraAteMs = piso.extraAteMs;
  }
  return _mutiraoServerCache;
}

async function isMutiraoLiberadoHojeServer() {
  const hoje = getDataHojeRecife();
  const cfg = await getExpedienteConfigServer();
  return cfg.data === hoje;
}

async function isDentroDoHorario() {
  const cfg = await getExpedienteConfigServer();
  if (cfg.extraAteMs && Date.now() < cfg.extraAteMs) return true;
  const now = new Date();
  const hoje = getDataHojeRecife();
  const hour = parseInt(new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Recife', hour: '2-digit', hour12: false
  }).format(now), 10);
  if (hour < 6 || hour >= 18) return false;
  const day = new Date(hoje + 'T00:00:00Z').getUTCDay();
  if (day >= 1 && day <= 5) return true;
  const DATAS_MUTIRAO = ['2026-09-26', '2026-11-07', '2026-04-11', '2026-11-14', '2026-04-18'];
  if (DATAS_MUTIRAO.includes(hoje)) return true;
  return cfg.data === hoje;
}

app.use('/api', async (req, res, next) => {
  if (req.method === 'GET' && (req.path === '/config/jingle' || req.path === '/config-prioridade')) {
    res.set('Cache-Control', 'public, max-age=15');
  } else {
    res.set('Cache-Control', 'private, no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    res.set('Surrogate-Control', 'no-store');
  }

  // Proteção anti-CSRF por verificação estrita de Origin em requisições mutantes
  const originCheck = verifySameOriginMutation(req);
  if (!originCheck.ok) {
    return res.status(403).json({
      error: 'Origem da requisição não autorizada para esta operação.',
      code: 'CSRF_ORIGIN_DENIED'
    });
  }

  // Autenticação obrigatória para rotas protegidas da API (TV e QR Code têm rotas públicas sanitizadas)
  if (!isPublicApiRoute(req.method, req.path)) {
    const sess = getSessionFromRequest(req);
    const adminHdr = req.headers['x-admin-password'] || req.headers['x-admin-pass'];
    const headerRole = resolvePrivilegedRole(adminHdr) || (isValidReguladorPass(adminHdr) ? 'regulador' : null);
    if (!sess && !headerRole) {
      return res.status(401).json({
        error: 'Sessão não autenticada ou expirada. Faça login novamente.',
        code: 'AUTH_REQUIRED'
      });
    }
    req.session = sess || { role: headerRole, via: 'header' };
  } else {
    req.session = getSessionFromRequest(req);
  }

  const isExempt =
    req.path === '/health' ||
    req.path === '/auth/login' ||
    req.path === '/auth/logout' ||
    req.path === '/auth/downgrade-staff' ||
    req.path === '/auth/session' ||
    req.path === '/verify-admin' ||
    req.path === '/cron/limpeza' ||
    req.path.startsWith('/config/mutirao-hoje') ||
    req.path.startsWith('/config/pausa');
  if (!isExempt && !(await isDentroDoHorario())) {
    return res.status(503).json({
      error: 'Sistema fora do horário de funcionamento. Banco de dados suspenso para economia.'
    });
  }

  next();
});

function isAdminAuthorized(req) {
  if (req.session && req.session.role === 'admin') return true;
  const senha = req.headers['x-admin-password'] || req.headers['x-admin-pass'] || req.body?.senha;
  return isValidAdminPass(senha);
}

function requireAdmin(req, res, next) {
  if (!isAdminAuthorized(req)) {
    return res.status(403).json({ error: 'Acesso restrito ao administrador.', code: 'ADMIN_REQUIRED' });
  }
  next();
}

function isManagerOrAdminAuthorized(req) {
  if (req.session && (req.session.role === 'admin' || req.session.role === 'gerente')) return true;
  const senha = req.headers['x-admin-password'] || req.headers['x-admin-pass'] || req.body?.senha;
  return Boolean(resolvePrivilegedRole(senha));
}

function requireManagerOrAdmin(req, res, next) {
  if (!isManagerOrAdminAuthorized(req)) {
    return res.status(403).json({ error: 'Acesso restrito à gerência ou administração.', code: 'MANAGER_REQUIRED' });
  }
  next();
}


// Database setup
function buildPgPoolConfig(rawUrl = process.env.DATABASE_URL, env = process.env) {
  let connectionString = rawUrl ? String(rawUrl).trim() : '';
  let sslOption;
  if (env && env.PG_SSL_REJECT_UNAUTHORIZED === 'false') {
    sslOption = { rejectUnauthorized: false };
  } else if (connectionString) {
    try {
      const parsed = new URL(connectionString);
      const host = String(parsed.hostname || '').toLowerCase();
      const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
      const mode = String(parsed.searchParams.get('sslmode') || '').toLowerCase();
      const libpqCompat = String(parsed.searchParams.get('uselibpqcompat') || '').toLowerCase() === 'true';
      if (!libpqCompat && (mode === 'require' || mode === 'prefer' || mode === 'verify-ca')) {
        parsed.searchParams.set('sslmode', 'verify-full');
        connectionString = parsed.toString();
      } else if (!mode && !isLocal) {
        sslOption = { rejectUnauthorized: true };
      }
    } catch (_) {
      sslOption = { rejectUnauthorized: true };
    }
  }
  const cfg = {
    connectionString,
    max: 10, // Pool ampliado para concorrência na Vercel Pro + Neon Launch
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 15000,
    allowExitOnIdle: true
  };
  if (sslOption) cfg.ssl = sslOption;
  return cfg;
}

const pool = new Pool(buildPgPoolConfig());
pool.on('error', (err) => {
  console.error('⚠️ [pg-pool] Erro inesperado em conexão ociosa:', err?.code || '', err?.message || err);
});

// Setores válidos
const SETORES = ['Acolhimento', 'Farmácia', 'Regulação', 'Médico', 'Enfermagem', 'Odontologia', 'Téc. Enfermagem'];

// Canais de chat válidos
const CANAIS_CHAT = ['geral', 'recepcao', 'acolhimento', 'acs', 'medico', 'enfermagem', 'odontologia', 'farmacia', 'regulacao', 'gerencia'];

const DB_SCHEMA_VERSION = '2026-11-26-fix-setor-profissionais-v2';

const SETORES_PROFISSIONAIS_PERMITIDOS = ['Médico', 'Enfermagem', 'Odontologia', 'Téc. Enfermagem'];

function corrigirSetorProfissionalRegistro(row) {
  if (!row || typeof row !== 'object') return row;
  const setorRaw = String(row.setor || '').trim();
  const profNorm = String(row.profissao || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const nomeNorm = String(row.nome || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  let setorCorrigido = SETORES_PROFISSIONAIS_PERMITIDOS.includes(setorRaw) ? setorRaw : '';
  if (!setorCorrigido || setorCorrigido === 'Médico') {
    if (
      /dentist|odonto/.test(profNorm) ||
      nomeNorm === 'dra. juliana cavalcante' ||
      nomeNorm === 'juliana cavalcante'
    ) {
      setorCorrigido = 'Odontologia';
    } else if (
      (/tecnic/.test(profNorm) && /enferm/.test(profNorm)) ||
      ['viviane', 'vilma', 'fernando'].includes(nomeNorm)
    ) {
      setorCorrigido = 'Téc. Enfermagem';
    } else if (
      (/enferm/.test(profNorm) && !/tecnic/.test(profNorm)) ||
      ['mariana vaz', 'jorge marcio', 'lucelia de abreu', 'renata celia'].includes(nomeNorm)
    ) {
      setorCorrigido = 'Enfermagem';
    } else if (!setorCorrigido) {
      setorCorrigido = 'Médico';
    }
  }
  return setorCorrigido === row.setor ? row : { ...row, setor: setorCorrigido };
}

// Create tables on startup
async function initDB() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS configuracoes (
        chave TEXT PRIMARY KEY,
        valor TEXT NOT NULL
      )
    `);
    const verRes = await pool.query(`SELECT valor FROM configuracoes WHERE chave = 'db_schema_version'`);
    if (verRes.rows[0]?.valor === DB_SCHEMA_VERSION) {
      _colunasEscutaGarantidas = true;
      await garantirIndicesPerformance(pool);
      return;
    }

    await pool.query(`
      CREATE TABLE IF NOT EXISTS patients (
        id SERIAL PRIMARY KEY,
        nome TEXT NOT NULL,
        setor TEXT NOT NULL,
        horario TEXT NOT NULL,
        status TEXT DEFAULT 'aguardando',
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS call_history (
        id SERIAL PRIMARY KEY,
        patient_id INTEGER,
        nome TEXT NOT NULL,
        setor TEXT NOT NULL,
        horario_chamada TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    
    await pool.query(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id SERIAL PRIMARY KEY,
        remetente TEXT NOT NULL,
        mensagem TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Chat avançado com canais (agora com suporte a anexos)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS chat_channels (
        id SERIAL PRIMARY KEY,
        canal TEXT NOT NULL,
        autor TEXT NOT NULL,
        texto TEXT NOT NULL,
        urgente BOOLEAN DEFAULT false,
        anexo_nome TEXT,
        anexo_base64 TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    
    // Assegura que colunas existam se a tabela já foi criada antes
    await pool.query('ALTER TABLE chat_channels ADD COLUMN IF NOT EXISTS anexo_nome TEXT');
    await pool.query('ALTER TABLE chat_channels ADD COLUMN IF NOT EXISTS anexo_base64 TEXT');

    // Leitura de mensagens por setor
    await pool.query(`
      CREATE TABLE IF NOT EXISTS chat_leituras (
        canal TEXT NOT NULL,
        setor TEXT NOT NULL,
        last_read_id INTEGER DEFAULT 0,
        PRIMARY KEY (canal, setor)
      )
    `);

    /* === MELHORIA C: TABELAS DE PRESENÇA E PINS === */
    await pool.query(`
      CREATE TABLE IF NOT EXISTS chat_presenca (
        setor TEXT PRIMARY KEY,
        last_seen TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS chat_channel_pins (
        canal TEXT PRIMARY KEY,
        texto TEXT NOT NULL,
        autor TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    /* === FIM MELHORIA C: TABELAS === */

    /* === MELHORIA D: TABELA DE NOTIFICAÇÕES === */
    await pool.query(`
      CREATE TABLE IF NOT EXISTS notificacoes (
        id SERIAL PRIMARY KEY,
        setor TEXT NOT NULL,
        titulo TEXT NOT NULL,
        mensagem TEXT NOT NULL,
        tipo TEXT DEFAULT 'presenca',
        patient_id INTEGER,
        dismissed BOOLEAN DEFAULT false,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    /* === FIM MELHORIA D: TABELA === */

    // Agendamentos
    await pool.query(`
      CREATE TABLE IF NOT EXISTS agendamentos (
        id SERIAL PRIMARY KEY,
        nome TEXT NOT NULL,
        telefone TEXT NOT NULL,
        data_agendamento DATE NOT NULL,
        horario TEXT NOT NULL,
        profissional TEXT,
        tipo_atendimento TEXT,
        template TEXT DEFAULT 'lembrete',
        observacoes TEXT,
        checklist_exames TEXT,
        status TEXT DEFAULT 'pendente',
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Garantir colunas para cancelamento/reagendamento e histórico
    await pool.query(`ALTER TABLE agendamentos ADD COLUMN IF NOT EXISTS motivo_cancelamento TEXT`);
    await pool.query(`ALTER TABLE agendamentos ADD COLUMN IF NOT EXISTS data_original DATE`);
    await pool.query(`ALTER TABLE agendamentos ADD COLUMN IF NOT EXISTS horario_original TEXT`);
    await pool.query(`ALTER TABLE agendamentos ADD COLUMN IF NOT EXISTS cancelado_em TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE agendamentos ADD COLUMN IF NOT EXISTS reagendado_em TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE agendamentos ADD COLUMN IF NOT EXISTS cancelado_por TEXT`);
    await pool.query(`ALTER TABLE agendamentos ADD COLUMN IF NOT EXISTS arquivado BOOLEAN DEFAULT false`);
    await pool.query(`ALTER TABLE agendamentos ADD COLUMN IF NOT EXISTS equipe TEXT`);
    await pool.query(`ALTER TABLE agendamentos ADD COLUMN IF NOT EXISTS presente_em TIMESTAMPTZ`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS agendamento_historico (
        id SERIAL PRIMARY KEY,
        agendamento_id INTEGER,
        paciente TEXT,
        telefone TEXT,
        tipo_atendimento TEXT,
        profissional TEXT,
        status_anterior TEXT,
        novo_status TEXT NOT NULL,
        motivo TEXT,
        data_anterior DATE,
        horario_anterior TEXT,
        nova_data DATE,
        novo_horario TEXT,
        em_lote BOOLEAN DEFAULT false,
        criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`ALTER TABLE agendamento_historico ADD COLUMN IF NOT EXISTS dispositivo_id UUID`);
    await pool.query(`ALTER TABLE agendamento_historico ADD COLUMN IF NOT EXISTS usuario TEXT`);
    await pool.query(`ALTER TABLE agendamento_historico ADD COLUMN IF NOT EXISTS arquivado BOOLEAN DEFAULT false`);
    await pool.query(`ALTER TABLE agendamento_historico ADD COLUMN IF NOT EXISTS arquivado_em TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE agendamento_historico ADD COLUMN IF NOT EXISTS vaga_reaproveitada BOOLEAN DEFAULT false`);

    // Tabela de dispositivos conectados
    await pool.query(`
      CREATE TABLE IF NOT EXISTS dispositivos (
        id UUID PRIMARY KEY,
        nome TEXT DEFAULT 'Sem nome',
        setor TEXT,
        ultimo_ip TEXT,
        user_agent TEXT,
        primeiro_acesso TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        ultimo_acesso TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        ativo BOOLEAN DEFAULT true
      )
    `);

    // Histórico de logins / primeiros acessos diários por dispositivo
    await pool.query(`
      CREATE TABLE IF NOT EXISTS dispositivo_acessos (
        id SERIAL PRIMARY KEY,
        dispositivo_id UUID REFERENCES dispositivos(id) ON DELETE CASCADE,
        ip TEXT,
        user_agent TEXT,
        tipo TEXT DEFAULT 'login',
        criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Tabela de configurações (ex: prazo de retenção)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS configuracoes (
        chave TEXT PRIMARY KEY,
        valor TEXT NOT NULL
      )
    `);
    await pool.query(`
      INSERT INTO configuracoes (chave, valor)
      VALUES ('historico_retencao_dias', '30')
      ON CONFLICT (chave) DO NOTHING
    `);

    // ====== CTRL AGENDAMENTOS (Checklist interno – Sala de Agendamento) ======
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ctrl_agendamentos (
        id SERIAL PRIMARY KEY,
        patient_id   INTEGER,
        nome         TEXT NOT NULL,
        horario      TEXT NOT NULL,
        queixa       TEXT,
        equipe       TEXT,
        cpf6         TEXT,
        status       TEXT DEFAULT 'pendente',
        operador     TEXT DEFAULT 'Carlos',
        criado_em    TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    // Compat: garantir que colunas existam em tabelas já criadas
    await pool.query(`ALTER TABLE ctrl_agendamentos ADD COLUMN IF NOT EXISTS queixa TEXT`);
    await pool.query(`ALTER TABLE ctrl_agendamentos ADD COLUMN IF NOT EXISTS equipe TEXT`);
    await pool.query(`ALTER TABLE ctrl_agendamentos ADD COLUMN IF NOT EXISTS cpf6 TEXT`);
    // Melhoria 3: colunas para encaminhamentos de outros setores
    await pool.query(`ALTER TABLE ctrl_agendamentos ADD COLUMN IF NOT EXISTS setor_origem TEXT`);
    await pool.query(`ALTER TABLE ctrl_agendamentos ADD COLUMN IF NOT EXISTS motivo TEXT`);
    await pool.query(`ALTER TABLE ctrl_agendamentos ADD COLUMN IF NOT EXISTS mes_agendamento INTEGER`);
    await pool.query(`ALTER TABLE ctrl_agendamentos ADD COLUMN IF NOT EXISTS ano_agendamento INTEGER`);
    // ====== FIM CTRL AGENDAMENTOS ======
    
    // Safe schema updates – ADD COLUMN IF NOT EXISTS for all new/existing columns
    const columns = [
      { table: 'patients', column: 'medico', type: 'TEXT' },
      { table: 'patients', column: 'prioridade', type: "TEXT DEFAULT 'geral'" },
      { table: 'patients', column: 'tipo_prioridade', type: 'TEXT' },
      { table: 'patients', column: 'tipo_atendimento', type: 'TEXT' },
      { table: 'patients', column: 'consultorio', type: 'TEXT' },
      { table: 'patients', column: 'profissional', type: 'TEXT' },
      { table: 'call_history', column: 'medico', type: 'TEXT' },
      { table: 'call_history', column: 'prioridade', type: 'TEXT' },
      { table: 'call_history', column: 'tipo_prioridade', type: 'TEXT' },
      { table: 'call_history', column: 'tipo_atendimento', type: 'TEXT' },
      { table: 'call_history', column: 'consultorio', type: 'TEXT' },
      { table: 'call_history', column: 'profissional', type: 'TEXT' },
      // Acolhimento workflow columns
      { table: 'patients', column: 'etapa_fluxo', type: "TEXT DEFAULT 'recepcao'" },
      { table: 'patients', column: 'queixa', type: 'TEXT' },
      { table: 'patients', column: 'risco_clinico', type: "TEXT DEFAULT 'verde'" },
      { table: 'patients', column: 'acs_responsavel', type: 'TEXT' },
      { table: 'patients', column: 'profissional_destino', type: 'TEXT' },
      { table: 'patients', column: 'tipo_profissional_destino', type: 'TEXT' },
      { table: 'patients', column: 'inicio_etapa', type: 'TIMESTAMPTZ' },
      { table: 'patients', column: 'cpf', type: 'TEXT' },
      { table: 'patients', column: 'cartao_sus', type: 'TEXT' },
      { table: 'patients', column: 'gravidade_final', type: 'TEXT' },
      { table: 'patients', column: 'agendamento_realizado', type: 'BOOLEAN DEFAULT false' },
      { table: 'patients', column: 'condicoes_especiais', type: 'TEXT' },
      { table: 'call_history', column: 'cpf', type: 'TEXT' },
      { table: 'call_history', column: 'cartao_sus', type: 'TEXT' },
      { table: 'call_history', column: 'gravidade_final', type: 'TEXT' },
      { table: 'call_history', column: 'acs_responsavel', type: 'TEXT' },
      { table: 'call_history', column: 'agendamento_realizado', type: 'BOOLEAN DEFAULT false' },
      { table: 'call_history', column: 'condicoes_especiais', type: 'TEXT' },
      { table: 'call_history', column: 'queixa', type: 'TEXT' },
      { table: 'call_history', column: 'risco_clinico', type: 'TEXT' },
      // Melhoria E: Confirmação de presença
      { table: 'patients', column: 'presenca_confirmada', type: 'BOOLEAN DEFAULT false' },
      // Melhoria G: Posição manual da fila (RBAC Admin)
      { table: 'patients', column: 'sort_order', type: 'INTEGER' },
      // Histórico de origem
      { table: 'patients', column: 'origem_transferencia', type: 'TEXT' },
    ];
    
    for (const col of columns) {
      await pool.query(`ALTER TABLE ${col.table} ADD COLUMN IF NOT EXISTS ${col.column} ${col.type}`);
    }

    // Convert existing TIMESTAMP columns to TIMESTAMPTZ (assuming current data is UTC)
    const tablesToMigrate = ['patients', 'call_history', 'chat_messages'];
    for (const table of tablesToMigrate) {
      // Check column type before altering
      const typeResult = await pool.query(`
        SELECT data_type FROM information_schema.columns 
        WHERE table_name = $1 AND column_name = 'created_at'
      `, [table]);
      
      if (typeResult.rows.length > 0 && typeResult.rows[0].data_type !== 'timestamp with time zone') {
        console.log(`🌀 Migrando ${table}.created_at para TIMESTAMPTZ...`);
        await pool.query(`ALTER TABLE ${table} ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC'`);
      }
    }

    // Add updated_at column to patients
    await pool.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`);

    // ====== TÉCNICOS DE ENFERMAGEM ======
    await pool.query(`
      CREATE TABLE IF NOT EXISTS atendimentos_tec_enfermagem (
        id SERIAL PRIMARY KEY,
        profissional TEXT NOT NULL,
        servico TEXT NOT NULL,
        nome_paciente TEXT NOT NULL,
        observacoes TEXT,
        horario TEXT,
        status TEXT DEFAULT 'realizado',
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // ====== MELHORIA 3: VAGAS MENSAIS POR MÉDICO ======
    await pool.query(`
      CREATE TABLE IF NOT EXISTS vagas_medicos (
        id SERIAL PRIMARY KEY,
        medico TEXT NOT NULL,
        mes INTEGER NOT NULL,
        ano INTEGER NOT NULL,
        vagas INTEGER DEFAULT 0,
        UNIQUE(medico, mes, ano)
      )
    `);
    // ====== FIM MELHORIA 3: TABELA ======

    // ====== MELHORIA 4: CHAMADAS DE VOZ REMOTAS ======
    await pool.query(`
      CREATE TABLE IF NOT EXISTS pending_voice_calls (
        id SERIAL PRIMARY KEY,
        nome TEXT NOT NULL,
        setor TEXT DEFAULT 'Agendamento',
        destino TEXT,
        processed BOOLEAN DEFAULT false,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    // ====== FIM MELHORIA 4: TABELA ======

    // ====== CADASTRO DE PROFISSIONAIS (com profissão, setor e regime fixo/mutirão) ======
    await pool.query(`
      CREATE TABLE IF NOT EXISTS profissionais_cadastro (
        id SERIAL PRIMARY KEY,
        nome TEXT NOT NULL UNIQUE,
        profissao TEXT,
        setor TEXT,
        regime TEXT NOT NULL DEFAULT 'fixo',
        ordem SMALLINT DEFAULT 50,
        ativo BOOLEAN DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query(`ALTER TABLE profissionais_cadastro ADD COLUMN IF NOT EXISTS setor TEXT`);
    await pool.query(`ALTER TABLE profissionais_cadastro ADD COLUMN IF NOT EXISTS regime TEXT NOT NULL DEFAULT 'fixo'`);
    await pool.query(`ALTER TABLE profissionais_cadastro ADD COLUMN IF NOT EXISTS ordem SMALLINT DEFAULT 50`);

    // Reparo para bases antigas onde ALTER TABLE ADD COLUMN setor DEFAULT 'Médico' gravou 'Médico' em todos os cargos
    await pool.query(`
      UPDATE profissionais_cadastro
      SET setor = CASE
        WHEN LOWER(COALESCE(profissao, '')) ~ 'dentist|odonto'
          OR LOWER(TRIM(nome)) IN ('dra. juliana cavalcante', 'juliana cavalcante') THEN 'Odontologia'
        WHEN (LOWER(COALESCE(profissao, '')) ~ 't[eé]cnic' AND LOWER(COALESCE(profissao, '')) ~ 'enferm')
          OR LOWER(TRIM(nome)) IN ('viviane', 'vilma', 'fernando') THEN 'Téc. Enfermagem'
        WHEN (LOWER(COALESCE(profissao, '')) ~ 'enferm' AND LOWER(COALESCE(profissao, '')) !~ 't[eé]cnic')
          OR LOWER(TRIM(nome)) IN ('mariana vaz', 'jorge marcio', 'lucelia de abreu', 'renata célia', 'renata celia') THEN 'Enfermagem'
        ELSE setor
      END
      WHERE setor IS NULL OR TRIM(setor) = '' OR setor = 'Médico'
    `);

    // Seed idempotente – corrige setor contaminado e preserva alterações posteriores no setor correto
    const profSeed = [
      ['Dr. Israel Christian', 'Médico – Estratégia Saúde da Família', 'Médico', 'fixo', 1],
      ['Dr. Joene Halan', 'Médico – Estratégia Saúde da Família', 'Médico', 'fixo', 2],
      ['Dra. Mirela Mota', 'Clínica Geral – Médica da Estratégia Saúde da Família', 'Médico', 'fixo', 3],
      ['Mariana Vaz', 'Enfermeira – Estratégia Saúde da Família', 'Enfermagem', 'fixo', 11],
      ['Jorge Marcio', 'Enfermeiro – Estratégia Saúde da Família', 'Enfermagem', 'fixo', 12],
      ['Lucelia de Abreu', 'Enfermeira – Estratégia Saúde da Família', 'Enfermagem', 'fixo', 13],
      ['Renata Célia', 'Enfermeira – Estratégia Saúde da Família', 'Enfermagem', 'mutirao', 14],
      ['Dra. Juliana Cavalcante', 'Cirurgiã-Dentista – Estratégia Saúde da Família', 'Odontologia', 'fixo', 21],
      ['Viviane', 'Técnica de Enfermagem', 'Téc. Enfermagem', 'fixo', 31],
      ['Vilma', 'Técnica de Enfermagem', 'Téc. Enfermagem', 'fixo', 32],
      ['Fernando', 'Técnico de Enfermagem', 'Téc. Enfermagem', 'fixo', 33]
    ];
    for (const [nome, profissao, setor, regime, ordem] of profSeed) {
      await pool.query(
        `INSERT INTO profissionais_cadastro (nome, profissao, setor, regime, ordem)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (nome) DO UPDATE SET
           profissao = COALESCE(NULLIF(profissionais_cadastro.profissao, ''), EXCLUDED.profissao),
           regime = CASE
             WHEN (profissionais_cadastro.setor IS NULL OR profissionais_cadastro.setor = '' OR profissionais_cadastro.setor = 'Médico')
                  AND EXCLUDED.setor <> 'Médico' THEN EXCLUDED.regime
             ELSE COALESCE(NULLIF(profissionais_cadastro.regime, ''), EXCLUDED.regime)
           END,
           setor = EXCLUDED.setor,
           ordem = COALESCE(profissionais_cadastro.ordem, EXCLUDED.ordem)`,
        [nome, profissao, setor, regime, ordem]
      );
    }
    // ====== FIM CADASTRO DE PROFISSIONAIS ======

    // ====== RESPONSÁVEIS DE SETORES DE APOIO ======
    await pool.query(`
      CREATE TABLE IF NOT EXISTS responsaveis_setor (
        id SERIAL PRIMARY KEY,
        nome TEXT NOT NULL,
        setor TEXT NOT NULL,
        cargo TEXT,
        ativo BOOLEAN DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(nome, setor)
      )
    `);
    // Seed: Vivi (Regulação) e Leandra (Farmácia)
    // Atualiza registro legado 'Viviane' → 'Vivi' se existir
    await pool.query(
      `UPDATE responsaveis_setor SET nome = 'Vivi' WHERE nome = 'Viviane' AND setor = 'Regulação'`
    );
    await pool.query(
      `INSERT INTO responsaveis_setor (nome, setor, cargo) VALUES ('Vivi', 'Regulação', 'Responsável pela Regulação')
       ON CONFLICT (nome, setor) DO NOTHING`
    );
    await pool.query(
      `INSERT INTO responsaveis_setor (nome, setor, cargo) VALUES ('Leandra', 'Farmácia', 'Responsável pela Farmácia')
       ON CONFLICT (nome, setor) DO NOTHING`
    );
    // ====== FIM RESPONSÁVEIS DE SETORES ======

    // ====== MENSAGENS ENVIADAS (Relatório) ======
    await pool.query(`
      CREATE TABLE IF NOT EXISTS mensagens_enviadas (
        id SERIAL PRIMARY KEY,
        agendamento_id INTEGER,
        profissional TEXT,
        paciente TEXT NOT NULL,
        template TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    // ====== FIM MENSAGENS ENVIADAS ======

    // ====== PARTE A: PRIORIDADE POR IDADE ======
    await pool.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS idade SMALLINT NULL`);
    await pool.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS nivel_prioridade SMALLINT NOT NULL DEFAULT 3`);
    await pool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_patients_idade') THEN
          ALTER TABLE patients ADD CONSTRAINT chk_patients_idade CHECK (idade IS NULL OR (idade >= 0 AND idade <= 120));
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_patients_nivel_prioridade') THEN
          ALTER TABLE patients ADD CONSTRAINT chk_patients_nivel_prioridade CHECK (nivel_prioridade IN (1, 2, 3));
        END IF;
      END $$;
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS log_prioridade (
        id SERIAL PRIMARY KEY,
        paciente_id INT REFERENCES patients(id) ON DELETE SET NULL,
        setor VARCHAR(60) NOT NULL,
        filtro_profissional TEXT,
        idade_informada SMALLINT,
        nivel_calculado SMALLINT NOT NULL,
        regra_aplicada CHAR(1) NOT NULL CHECK (regra_aplicada IN ('a', 'b', 'c', 'd')),
        espera_min NUMERIC(10,2),
        usuario_dispositivo VARCHAR(80),
        data_hora TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_log_prioridade_setor_data ON log_prioridade(setor, data_hora DESC)`);
    // ====== FIM PARTE A ======

    // ====== PARTE B: BUSCA ATIVA (alumIA) ======
    await pool.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS busca_ativa BOOLEAN NOT NULL DEFAULT false`);
    await pool.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS busca_ativa_ofertada BOOLEAN NOT NULL DEFAULT false`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS motivos_busca_ativa (
        id SERIAL PRIMARY KEY,
        descricao VARCHAR(120) NOT NULL UNIQUE,
        setor_sugerido VARCHAR(60) NOT NULL,
        ativo BOOLEAN NOT NULL DEFAULT true
      )
    `);

    const motivosSeed = [
      ['Criança com vacina em atraso: completar vacinação', 'Sala de vacina'],
      ['Criança: puericultura em atraso', 'Enfermagem'],
      ['Hipertenso: consulta de acompanhamento', 'Enfermagem/Clínico'],
      ['Diabético: consulta de acompanhamento', 'Enfermagem/Clínico'],
      ['Diabético ou hipertenso: retirar medicamento na farmácia', 'Farmácia'],
      ['Gestante: pré-natal em atraso', 'Enfermagem'],
      ['Puérpera: consulta pós-parto pendente', 'Enfermagem'],
      ['Rastreamento de câncer em atraso', 'Enfermagem'],
      ['Saúde bucal: consulta ou procedimento pendente', 'Odontologia'],
      ['Outro', 'Geral']
    ];
    for (const [descricao, setor_sugerido] of motivosSeed) {
      await pool.query(
        `INSERT INTO motivos_busca_ativa (descricao, setor_sugerido, ativo)
         VALUES ($1, $2, true)
         ON CONFLICT (descricao) DO NOTHING`,
        [descricao, setor_sugerido]
      );
    }

    await pool.query(`
      CREATE TABLE IF NOT EXISTS busca_ativa_itens (
        id SERIAL PRIMARY KEY,
        entrada_fila_id INT REFERENCES patients(id) ON DELETE CASCADE,
        motivo_id INT REFERENCES motivos_busca_ativa(id),
        texto_outro VARCHAR(120),
        ofertado BOOLEAN DEFAULT false,
        ofertado_por VARCHAR(80),
        ofertado_em TIMESTAMPTZ
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_busca_ativa_itens_fila ON busca_ativa_itens(entrada_fila_id)`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS log_busca_ativa (
        id SERIAL PRIMARY KEY,
        acao VARCHAR(40) NOT NULL,
        entrada_fila_id INT,
        motivo_id INT,
        motivo_descricao VARCHAR(120),
        detalhes TEXT,
        usuario_dispositivo VARCHAR(80),
        data_hora TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_log_busca_ativa_data ON log_busca_ativa(data_hora DESC)`);
    // ====== FIM PARTE B ======

    // ====== FLUXO 1ª ESCUTA (RECEPÇÃO) & 2ª ESCUTA (INTERCORRÊNCIA DO ACOLHIMENTO) ======
    await garantirColunasEscuta(pool);
    // ====== FIM FLUXO 1ª & 2ª ESCUTA ======

    // Índices compostos para consultas frequentes de fila, TV e chat
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_patients_setor_status ON patients (setor, status)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_patients_status_created ON patients (status, created_at)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_call_history_created_at ON call_history (created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_chat_channels_canal_id ON chat_channels (canal, id DESC)`);
    await garantirIndicesPerformance(pool);

    await pool.query(
      `INSERT INTO configuracoes (chave, valor)
       VALUES ('db_schema_version', $1)
       ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor`,
      [DB_SCHEMA_VERSION]
    );

    console.log('✅ Banco de dados inicializado com sucesso!');
  } catch (error) {
    console.error('❌ Erro ao inicializar banco de dados:', error.message);
  }
}

let _indicesPerformanceGarantidos = false;
async function garantirIndicesPerformance(dbClientOrPool) {
  if (_indicesPerformanceGarantidos) return;
  const runner = dbClientOrPool || pool;
  try {
    await runner.query(`CREATE INDEX IF NOT EXISTS idx_agendamentos_data_horario ON agendamentos (data_agendamento, horario)`);
    await runner.query(`CREATE INDEX IF NOT EXISTS idx_notificacoes_setor_dismissed ON notificacoes (setor, dismissed)`);
    await runner.query(`CREATE INDEX IF NOT EXISTS idx_pending_voice_calls_proc_created ON pending_voice_calls (processed, created_at)`);
    await runner.query(`CREATE INDEX IF NOT EXISTS idx_ctrl_agendamentos_mes_ano ON ctrl_agendamentos (ano_agendamento, mes_agendamento)`);
    _indicesPerformanceGarantidos = true;
  } catch (e) {
    console.warn('[garantirIndicesPerformance] Aviso ao garantir índices:', e.message);
  }
}

let _colunasEscutaGarantidas = false;
async function garantirColunasEscuta(dbClientOrPool) {
  if (_colunasEscutaGarantidas) return;
  const runner = dbClientOrPool || pool;
  try {
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS equipe_paciente TEXT`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS motivo_primeira_escuta TEXT`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS observacao_segunda_escuta TEXT`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS is_intercorrencia_acolhimento BOOLEAN NOT NULL DEFAULT false`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS setor_destino TEXT`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS profissional_destino TEXT`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS horario_marcado TEXT`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS ordem_prioridade_odonto SMALLINT`);

    await runner.query(`ALTER TABLE call_history ADD COLUMN IF NOT EXISTS equipe_paciente TEXT`);
    await runner.query(`ALTER TABLE call_history ADD COLUMN IF NOT EXISTS motivo_primeira_escuta TEXT`);
    await runner.query(`ALTER TABLE call_history ADD COLUMN IF NOT EXISTS observacao_segunda_escuta TEXT`);
    await runner.query(`ALTER TABLE call_history ADD COLUMN IF NOT EXISTS is_intercorrencia_acolhimento BOOLEAN DEFAULT false`);
    await runner.query(`ALTER TABLE call_history ADD COLUMN IF NOT EXISTS horario_marcado TEXT`);

    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS exames_coleta JSONB DEFAULT NULL`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS ausente_temporario BOOLEAN NOT NULL DEFAULT false`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS chamado_em TIMESTAMPTZ DEFAULT NULL`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS finalizado_em TIMESTAMPTZ DEFAULT NULL`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS ausente_desde TIMESTAMPTZ DEFAULT NULL`);
    await runner.query(`ALTER TABLE call_history ADD COLUMN IF NOT EXISTS finalizado_em TIMESTAMPTZ DEFAULT NULL`);
    await runner.query(`ALTER TABLE call_history ADD COLUMN IF NOT EXISTS duracao_atendimento_seg INTEGER DEFAULT NULL`);
    await runner.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS client_request_id VARCHAR(64)`);
    await runner.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_patients_client_req_id ON patients (client_request_id) WHERE client_request_id IS NOT NULL`);
    await runner.query(`ALTER TABLE agendamentos ADD COLUMN IF NOT EXISTS patient_fila_id INTEGER DEFAULT NULL`);

    await runner.query(`
      CREATE TABLE IF NOT EXISTS log_auditoria_fila (
        id SERIAL PRIMARY KEY,
        paciente_id INT REFERENCES patients(id) ON DELETE SET NULL,
        acao VARCHAR(50) NOT NULL,
        setor VARCHAR(60),
        valor_anterior TEXT,
        valor_novo TEXT,
        motivo TEXT,
        perfil_usuario VARCHAR(30),
        usuario_dispositivo VARCHAR(80),
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await runner.query(`CREATE INDEX IF NOT EXISTS idx_log_auditoria_fila_data ON log_auditoria_fila(created_at DESC)`);
    _colunasEscutaGarantidas = true;
  } catch (e) {
    console.warn('[garantirColunasEscuta] Aviso ao verificar colunas:', e.message);
  }
}

function inferirProfissionalPorEquipe(setorReal, equipePaciente, profExplicito) {
  if (profExplicito && String(profExplicito).trim() && String(profExplicito).trim() !== '__TODOS__') {
    return String(profExplicito).trim();
  }
  if (profExplicito === '__TODOS__') return null;
  if (setorReal === 'Odontologia') return 'Dra. Juliana Cavalcante';
  const eq = String(equipePaciente || '').toLowerCase();
  if (setorReal === 'Médico') {
    if (eq.includes('chico mendes') || eq.includes('eq 1') || eq.includes('equipe 1') || eq.includes('equipe i')) return 'Dr. Israel Christian';
    if (eq.includes('ximbor') || eq.includes('eq 2') || eq.includes('equipe 2') || eq.includes('equipe ii')) return 'Dr. Joene Halan';
    if (eq.includes('aurora') || eq.includes('eq 3') || eq.includes('equipe 3') || eq.includes('equipe iii')) return 'Dra. Mirela Mota';
  }
  if (setorReal === 'Enfermagem') {
    if (eq.includes('chico mendes') || eq.includes('eq 1') || eq.includes('equipe 1') || eq.includes('equipe i')) return 'Mariana Vaz';
    if (eq.includes('ximbor') || eq.includes('eq 2') || eq.includes('equipe 2') || eq.includes('equipe ii')) return 'Jorge Marcio';
    if (eq.includes('aurora') || eq.includes('eq 3') || eq.includes('equipe 3') || eq.includes('equipe iii')) return 'Lucelia de Abreu';
  }
  return null;
}

initDB();

// Configurar módulos integrados
setupDispositivos(app, pool, isValidAdminPass);
setupHistorico(app, pool, isValidAdminPass);
setupReceitas(app, pool);
setupSisreg(app, pool, isValidAdminPass);
setupMobileScan(app, pool);

// ====== API Routes ======

// Healthcheck leve para o semáforo de internet no frontend (sem tocar no banco)
app.get('/api/health', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json({ ok: true, ts: Date.now() });
});

// Autenticação do Portão de Entrada (sessão em cookie HttpOnly assinado + trava progressiva por dispositivo)
app.post('/api/auth/login', async (req, res) => {
  try {
    const rlIp = checkRateLimit('auth_login_ip', getClientIp(req), 30, 5 * 60 * 1000);
    if (!rlIp.allowed) {
      return res.status(429).json({
        ok: false,
        segundos_restantes: rlIp.retryAfterSec,
        error: `Muitas tentativas deste IP. Aguarde ${rlIp.retryAfterSec}s para tentar novamente.`
      });
    }
    const estado = await consultarEstadoBloqueioDispositivo(req, pool);
    if (estado.bloqueadoDefinitivo) {
      return res.status(423).json({
        ok: false,
        bloqueado_definitivo: true,
        motivo: estado.motivoBloqueio || 'excesso_tentativas',
        error: 'Este aparelho foi bloqueado por excesso de tentativas incorretas. Apenas o Administrador pode desbloqueá-lo.'
      });
    }
    if (estado.bloqueioTemporario) {
      return res.status(429).json({
        ok: false,
        bloqueado_temporario: true,
        desbloqueio_em: estado.lockedUntil ? new Date(estado.lockedUntil).getTime() : null,
        segundos_restantes: estado.retryAfterSec,
        error: `Muitas tentativas incorretas. Aguarde ${Math.max(1, Math.ceil(estado.retryAfterSec / 60))} minuto(s) para tentar novamente.`
      });
    }

    const { senha } = req.body || {};
    const privRole = resolvePrivilegedRole(senha);
    if (privRole) {
      await resetarTentativasAuthDispositivo(pool, estado.deviceId);
      setSessionCookie(res, privRole);
      return res.json({
        ok: true,
        authenticated: true,
        role: privRole,
        expiresInMs: SESSION_TTL_MS
      });
    }
    if (isValidReguladorPass(senha)) {
      await resetarTentativasAuthDispositivo(pool, estado.deviceId);
      setSessionCookie(res, 'regulador');
      return res.json({
        ok: true,
        authenticated: true,
        role: 'regulador',
        expiresInMs: SESSION_TTL_MS
      });
    }
    if (isValidGatePass(senha)) {
      await resetarTentativasAuthDispositivo(pool, estado.deviceId);
      const sessAtual = getSessionFromRequest(req);
      const roleEfetivo = (sessAtual && (sessAtual.role === 'admin' || sessAtual.role === 'gerente' || sessAtual.role === 'regulador'))
        ? sessAtual.role
        : 'staff';
      setSessionCookie(res, roleEfetivo);
      return res.json({
        ok: true,
        authenticated: true,
        role: roleEfetivo,
        expiresInMs: SESSION_TTL_MS
      });
    }

    const falha = await registrarFalhaAuthDispositivo(req, res, pool);
    if (falha.ativo === false) {
      return res.status(423).json({
        ok: false,
        bloqueado_definitivo: true,
        tentativas_falhas: falha.tentativas_falhas,
        error: 'Aparelho bloqueado em definitivo por nova senha incorreta após o bloqueio temporário. Apenas um Administrador pode desbloquear.'
      });
    }
    if (falha.bloqueado_temporario_ate) {
      const unlockMs = new Date(falha.bloqueado_temporario_ate).getTime();
      return res.status(429).json({
        ok: false,
        bloqueado_temporario: true,
        tentativas_falhas: falha.tentativas_falhas,
        desbloqueio_em: unlockMs,
        segundos_restantes: Math.max(1, Math.ceil((unlockMs - Date.now()) / 1000)),
        error: 'Você errou a senha 5 vezes. Este aparelho foi bloqueado por 5 minutos.'
      });
    }
    const rest = Math.max(0, MAX_TENTATIVAS_ANTES_BLOQUEIO - Number(falha.tentativas_falhas || 0));
    return res.status(401).json({
      ok: false,
      tentativas_falhas: falha.tentativas_falhas,
      tentativas_restantes: rest,
      error: `Senha incorreta. Restam ${rest} tentativa(s).`
    });
  } catch (error) {
    console.error('Erro em /api/auth/login:', error.message);
    return res.status(500).json({ ok: false, error: 'Erro interno ao validar acesso.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.post('/api/auth/downgrade-staff', (req, res) => {
  const sess = getSessionFromRequest(req);
  if (!sess) {
    return res.status(401).json({ ok: false, error: 'Sessão não encontrada' });
  }
  setSessionCookie(res, 'staff');
  return res.json({ ok: true, role: 'staff' });
});

app.get('/api/auth/session', async (req, res) => {
  const sess = getSessionFromRequest(req);
  let estado = { deviceId: null, bloqueadoDefinitivo: false, bloqueioTemporario: false, lockedUntil: null, motivoBloqueio: null };
  try {
    estado = await consultarEstadoBloqueioDispositivo(req, pool);
  } catch (_) {}

  const blockedNonAdmin = Boolean(estado.bloqueadoDefinitivo && (!sess || sess.role !== 'admin'));
  let effectiveExp = sess && !blockedNonAdmin ? sess.exp : null;
  if (sess && !blockedNonAdmin && shouldRefreshSession(sess)) {
    setSessionCookie(res, sess.role);
    effectiveExp = Date.now() + SESSION_TTL_MS;
  }
  res.json({
    authenticated: Boolean(sess && !blockedNonAdmin),
    role: sess && !blockedNonAdmin ? sess.role : null,
    exp: effectiveExp,
    deviceId: estado.deviceId || null,
    deviceBlocked: Boolean(estado.bloqueadoDefinitivo),
    emergencyBlocked: Boolean(estado.emergenciaBloqueada),
    motivoBloqueio: estado.motivoBloqueio || null,
    tempLockedUntil: (estado.bloqueioTemporario && estado.lockedUntil)
      ? new Date(estado.lockedUntil).getTime()
      : null
  });
});

// Verify admin or gerente password (issues session cookie + per-device progressive lockout)
app.post('/api/verify-admin', async (req, res) => {
  try {
    const { senha, modo_emergencia, apenas_admin, permitir_regulador } = req.body || {};
    const ip = getClientIp(req);
    const rlVerify = checkRateLimit('verify_admin_ip', ip, 25, 5 * 60 * 1000);
    if (!rlVerify.allowed) {
      return res.status(429).json({
        valid: false,
        error: `Muitas tentativas de autenticação administrativa. Aguarde ${rlVerify.retryAfterSec}s.`
      });
    }
    const estado = await consultarEstadoBloqueioDispositivo(req, pool);

    if (modo_emergencia === true) {
      if (estado.emergenciaBloqueada) {
        return res.status(423).json({
          valid: false,
          bloqueado_definitivo: true,
          bloqueio_total: true,
          emergencia_bloqueada: true,
          tentativas_restantes: 0,
          motivo: 'bloqueio_total_emergencia',
          error: '⛔ BLOQUEIO TOTAL: este dispositivo errou a senha de Administrador 3 vezes e não pode mais tentar desbloquear por aqui. O Administrador deve liberá-lo na aba Dispositivos de outro aparelho.'
        });
      }
      if (isValidAdminPass(senha)) {
        resetRateLimit('admin_emergency_fail', ip);
        if (estado.deviceId) {
          await resetarTentativasAuthDispositivo(pool, estado.deviceId, true).catch(() => {});
        }
        setSessionCookie(res, 'admin');
        return res.json({ valid: true, role: 'admin', unlockedDevice: true });
      }
      const falhaEmerg = await registrarFalhaEmergenciaDispositivo(req, res, pool);
      if (falhaEmerg.blockedTotal) {
        return res.status(423).json({
          valid: false,
          bloqueado_definitivo: true,
          bloqueio_total: true,
          emergencia_bloqueada: true,
          tentativas_emergencia: falhaEmerg.tentativas_emergencia,
          tentativas_restantes: 0,
          motivo: 'bloqueio_total_emergencia',
          error: '⛔ BLOQUEIO TOTAL: 3 tentativas incorretas no acesso emergencial! Este aparelho foi bloqueado totalmente e só pode ser liberado pelo Administrador na aba Dispositivos de outro computador.'
        });
      }
      return res.status(403).json({
        valid: false,
        bloqueado_definitivo: Boolean(estado.bloqueadoDefinitivo),
        bloqueio_total: false,
        emergencia_bloqueada: false,
        tentativas_emergencia: falhaEmerg.tentativas_emergencia,
        tentativas_restantes: falhaEmerg.restantes,
        error: `Senha exclusiva de Administrador incorreta. Restam ${falhaEmerg.restantes} tentativa(s) de ${MAX_TENTATIVAS_EMERGENCIA} antes do BLOQUEIO TOTAL do aparelho.`
      });
    }

    if (estado.bloqueadoDefinitivo) {
      return res.status(423).json({
        valid: false,
        bloqueado_definitivo: true,
        motivo: estado.motivoBloqueio || 'excesso_tentativas',
        error: 'Este aparelho foi bloqueado por excesso de tentativas incorretas. Apenas o Administrador pode desbloqueá-lo.'
      });
    }
    if (estado.bloqueioTemporario) {
      return res.status(429).json({
        valid: false,
        bloqueado_temporario: true,
        desbloqueio_em: estado.lockedUntil ? new Date(estado.lockedUntil).getTime() : null,
        segundos_restantes: estado.retryAfterSec,
        error: `Muitas tentativas incorretas. Aguarde ${Math.max(1, Math.ceil(estado.retryAfterSec / 60))} minuto(s).`
      });
    }

    const role = resolvePrivilegedRole(senha);
    if (apenas_admin && role === 'gerente') {
      return res.status(403).json({
        valid: false,
        role: 'gerente',
        error: 'Ação restrita ao Administrador. A senha de gerente não libera este recurso.'
      });
    }

    if (role) {
      await resetarTentativasAuthDispositivo(pool, estado.deviceId);
      setSessionCookie(res, role);
      return res.json({ valid: true, role });
    }

    if (isValidReguladorPass(senha)) {
      if (apenas_admin) {
        return res.status(403).json({
          valid: false,
          role: 'regulador',
          error: 'Ação restrita ao Administrador. A senha de regulador não libera este recurso.'
        });
      }
      if (permitir_regulador === true) {
        await resetarTentativasAuthDispositivo(pool, estado.deviceId);
        setSessionCookie(res, 'regulador');
        return res.json({ valid: true, role: 'regulador' });
      }
    }

    const falha = await registrarFalhaAuthDispositivo(req, res, pool);
    if (falha.ativo === false) {
      return res.status(423).json({
        valid: false,
        bloqueado_definitivo: true,
        tentativas_falhas: falha.tentativas_falhas,
        error: 'Aparelho bloqueado em definitivo por nova senha incorreta após o bloqueio temporário. Apenas o Administrador pode desbloquear.'
      });
    }
    if (falha.bloqueado_temporario_ate) {
      const unlockMs = new Date(falha.bloqueado_temporario_ate).getTime();
      return res.status(429).json({
        valid: false,
        bloqueado_temporario: true,
        tentativas_falhas: falha.tentativas_falhas,
        desbloqueio_em: unlockMs,
        segundos_restantes: Math.max(1, Math.ceil((unlockMs - Date.now()) / 1000)),
        error: 'Você errou a senha 5 vezes. Este aparelho foi bloqueado por 5 minutos.'
      });
    }
    const rest = Math.max(0, MAX_TENTATIVAS_ANTES_BLOQUEIO - Number(falha.tentativas_falhas || 0));
    return res.status(403).json({
      valid: false,
      tentativas_falhas: falha.tentativas_falhas,
      tentativas_restantes: rest,
      error: `Senha incorreta. Restam ${rest} tentativa(s).`
    });
  } catch (error) {
    console.error('Erro em /api/verify-admin:', error.message);
    return res.status(500).json({ valid: false, error: 'Erro interno ao verificar credenciais.' });
  }
});

// Get config de prioridade (Parte A)
app.get('/api/config-prioridade', (req, res) => {
  res.json(CONFIG_PRIORIDADE);
});

// Mutirão / Sábado liberado hoje + hora extra temporária (persistido no banco para todas as estações)
app.get('/api/config/mutirao-hoje', async (req, res) => {
  try {
    const hoje = getDataHojeRecife();
    const r = await pool.query(
      `SELECT chave, valor FROM configuracoes WHERE chave IN ('mutirao_data_liberada', 'expediente_extra_ate')`
    );
    let data = '';
    let extraAteIsoRaw = '';
    for (const row of r.rows || []) {
      if (row.chave === 'mutirao_data_liberada') data = row.valor || '';
      if (row.chave === 'expediente_extra_ate') extraAteIsoRaw = row.valor || '';
    }
    const { extraAteIso, extraAteMs } = aplicarPisoExpedienteExtra(extraAteIsoRaw);
    const extraAtivo = Boolean(extraAteMs && extraAteMs > Date.now());
    _mutiraoServerCache.data = data;
    _mutiraoServerCache.extraAteIso = extraAteIso;
    _mutiraoServerCache.extraAteMs = extraAteMs;
    _mutiraoServerCache.checkedAt = Date.now();
    res.json({
      liberado: data === hoje,
      data: data || null,
      hoje,
      extra_ate: extraAtivo ? extraAteIso : null,
      extra_ativo: extraAtivo
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/config/mutirao-hoje', async (req, res) => {
  try {
    const senha = req.body?.senha || req.headers['x-admin-password'];
    if (!isAdminAuthorized(req) && !isValidAdminPass(senha)) {
      return res.status(401).json({ error: 'Senha de administrador inválida.' });
    }
    const hoje = getDataHojeRecife();

    if (req.body?.horas_extra !== undefined) {
      const rawHoras = Number(req.body.horas_extra);
      const horas = Number.isFinite(rawHoras) ? Math.max(0, Math.min(12, rawHoras)) : 0;
      const extraIso = horas > 0 ? new Date(Date.now() + horas * 3600000).toISOString() : '';
      await pool.query(
        `INSERT INTO configuracoes (chave, valor)
         VALUES ('expediente_extra_ate', $1)
         ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor`,
        [extraIso]
      );
      _mutiraoServerCache.extraAteIso = extraIso;
      _mutiraoServerCache.extraAteMs = extraIso ? Date.parse(extraIso) : 0;
      _mutiraoServerCache.checkedAt = Date.now();
      if (req.body?.liberado === undefined) {
        return res.json({
          success: true,
          extra_ate: extraIso || null,
          extra_ativo: Boolean(extraIso),
          horas_extra: horas,
          hoje
        });
      }
    }

    const liberado = req.body?.liberado !== undefined ? Boolean(req.body.liberado) : true;
    const novoValor = liberado ? hoje : '';
    await pool.query(
      `INSERT INTO configuracoes (chave, valor)
       VALUES ('mutirao_data_liberada', $1)
       ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor`,
      [novoValor]
    );
    _mutiraoServerCache.data = novoValor;
    _mutiraoServerCache.checkedAt = Date.now();
    res.json({
      success: true,
      liberado,
      data: novoValor || null,
      hoje,
      extra_ate: _mutiraoServerCache.extraAteMs > Date.now() ? _mutiraoServerCache.extraAteIso : null,
      extra_ativo: Boolean(_mutiraoServerCache.extraAteMs > Date.now())
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Configurações de áudio e voz da TV compartilhadas entre todas as estações e TVs
app.get('/api/config/jingle', async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT chave, valor FROM configuracoes WHERE chave IN ('jingle_chamada', 'tratamento_voz', 'voz_preferida')`
    );
    const map = {};
    for (const row of r.rows) {
      map[row.chave] = row.valor;
    }
    res.json({
      jingle: map.jingle_chamada || 'classic',
      tratamento_voz: map.tratamento_voz || 'por_setor',
      voz: map.voz_preferida || 'feminina_br'
    });
  } catch (err) {
    res.json({
      jingle: 'classic',
      tratamento_voz: 'por_setor',
      voz: 'feminina_br'
    });
  }
});

app.post('/api/config/jingle', async (req, res) => {
  try {
    const senha = req.body?.senha || req.headers['x-admin-password'];
    if (!isManagerOrAdminAuthorized(req) && !isValidAdminPass(senha)) {
      return res.status(401).json({ error: 'Senha de administrador inválida.' });
    }
    const permitidosJingle = ['classic', 'airport', 'natal', 'soft', 'none'];
    const permitidosTratamento = ['por_setor', 'usuario', 'paciente', 'atencao', 'atencao_setor'];
    const permitidasVozes = [
      'feminina_br', 'elza_br', 'brenda_br', 'thalita_br',
      'masculina_br', 'donato_br', 'humberto_br', 'sistema_padrao'
    ];

    const upserts = [];
    let jingleAtualizado = null;
    let tratamentoAtualizado = null;
    let vozAtualizada = null;

    if (req.body?.jingle !== undefined) {
      jingleAtualizado = permitidosJingle.includes(req.body.jingle) ? req.body.jingle : 'classic';
      upserts.push(['jingle_chamada', jingleAtualizado]);
    }
    if (req.body?.tratamento_voz !== undefined) {
      tratamentoAtualizado = permitidosTratamento.includes(req.body.tratamento_voz)
        ? req.body.tratamento_voz
        : 'por_setor';
      upserts.push(['tratamento_voz', tratamentoAtualizado]);
    }
    if (req.body?.voz !== undefined) {
      vozAtualizada = permitidasVozes.includes(req.body.voz) ? req.body.voz : 'feminina_br';
      upserts.push(['voz_preferida', vozAtualizada]);
    }

    for (const [chave, valor] of upserts) {
      await pool.query(
        `INSERT INTO configuracoes (chave, valor)
         VALUES ($1, $2)
         ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor`,
        [chave, valor]
      );
    }

    const r = await pool.query(
      `SELECT chave, valor FROM configuracoes WHERE chave IN ('jingle_chamada', 'tratamento_voz', 'voz_preferida')`
    );
    const map = {};
    for (const row of r.rows) map[row.chave] = row.valor;

    res.json({
      success: true,
      jingle: map.jingle_chamada || jingleAtualizado || 'classic',
      tratamento_voz: map.tratamento_voz || tratamentoAtualizado || 'por_setor',
      voz: map.voz_preferida || vozAtualizada || 'feminina_br'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Pausa global do atendimento compartilhada entre todos os computadores e TVs
function parseStatusPausaRaw(raw) {
  if (!raw || raw === 'false') return { pausado: false, motivo: null, pausado_em: null };
  if (raw === 'true') return { pausado: true, motivo: null, pausado_em: null };
  try {
    const parsed = JSON.parse(raw);
    return {
      pausado: Boolean(parsed.pausado),
      motivo: parsed.motivo || null,
      pausado_em: parsed.pausado_em || null
    };
  } catch {
    return { pausado: raw === 'true', motivo: null, pausado_em: null };
  }
}

async function getStatusPausaServer() {
  try {
    const r = await pool.query(`SELECT valor FROM configuracoes WHERE chave = 'sistema_pausado'`);
    return parseStatusPausaRaw(r.rows[0]?.valor || '');
  } catch {
    return { pausado: false, motivo: null, pausado_em: null };
  }
}

app.get('/api/config/pausa', async (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.json(await getStatusPausaServer());
});

app.post('/api/config/pausa', async (req, res) => {
  try {
    const senha = req.body?.senha || req.headers['x-admin-password'];
    if (!isAdminAuthorized(req) && !isValidAdminPass(senha)) {
      return res.status(401).json({ error: 'Senha de administrador inválida.' });
    }
    const pausado = Boolean(req.body?.pausado);
    const motivo = req.body?.motivo ? String(req.body.motivo).trim().slice(0, 200) : null;
    const pausado_em = pausado ? new Date().toISOString() : null;
    const payload = JSON.stringify({ pausado, motivo, pausado_em });
    await pool.query(
      `INSERT INTO configuracoes (chave, valor)
       VALUES ('sistema_pausado', $1)
       ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor`,
      [payload]
    );
    res.json({ success: true, pausado, motivo, pausado_em });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Metas editáveis de agendados (Manhã/Tarde/Hiperdia/Pré-Natal) e intercorrências por profissional
const DEFAULT_METAS_DIA = {
  padrao: {
    manha: 8,
    tarde: 5,
    intercorrencias: 4,
    modo: 'turno', // 'turno' (Manhã <12h / Tarde >=12h) ou 'fixo' (dia inteiro ex: Hiperdia 12/15, Pré-Natal 5)
    meta_fixa: 13,
    tipo_dia: 'Padrão (8 Manhã · 5 Tarde)'
  },
  por_profissional: {}
};

function sanitizarBlocoMetaDia(src, fallback = DEFAULT_METAS_DIA.padrao) {
  const s = (src && typeof src === 'object') ? src : {};
  const clampInt = (val, def, min, max) => {
    const n = parseInt(val, 10);
    if (!Number.isFinite(n)) return def;
    return Math.max(min, Math.min(max, n));
  };
  const modo = s.modo === 'fixo' ? 'fixo' : 'turno';
  const manha = clampInt(s.manha, fallback.manha ?? 8, 1, 60);
  const tarde = clampInt(s.tarde, fallback.tarde ?? 5, 1, 60);
  const meta_fixa = clampInt(s.meta_fixa, fallback.meta_fixa ?? (manha + tarde), 1, 80);
  const intercorrencias = clampInt(s.intercorrencias, fallback.intercorrencias ?? 4, 0, 30);
  const tipo_dia = s.tipo_dia ? String(s.tipo_dia).trim().slice(0, 60) : (fallback.tipo_dia || 'Personalizado');
  return { manha, tarde, meta_fixa, intercorrencias, modo, tipo_dia };
}

function normalizarMetasDiaConfig(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch { obj = {}; }
  }
  if (!obj || typeof obj !== 'object') obj = {};
  const padrao = sanitizarBlocoMetaDia(obj.padrao, DEFAULT_METAS_DIA.padrao);
  const porProf = {};
  if (obj.por_profissional && typeof obj.por_profissional === 'object') {
    for (const [nome, cfg] of Object.entries(obj.por_profissional)) {
      const nomeLimpo = String(nome || '').trim().slice(0, 80);
      if (!nomeLimpo || !cfg || typeof cfg !== 'object') continue;
      porProf[nomeLimpo] = sanitizarBlocoMetaDia(cfg, padrao);
    }
  }
  return { padrao, por_profissional: porProf };
}

app.get('/api/config/metas-dia', async (req, res) => {
  res.set('Cache-Control', 'no-cache, must-revalidate');
  try {
    const r = await pool.query(`SELECT valor FROM configuracoes WHERE chave = 'metas_dia_profissionais' LIMIT 1`);
    res.json(normalizarMetasDiaConfig(r.rows[0]?.valor || ''));
  } catch {
    res.json(normalizarMetasDiaConfig(null));
  }
});

app.post('/api/config/metas-dia', async (req, res) => {
  try {
    const senha = req.body?.senha || req.headers['x-admin-password'];
    if (!isManagerOrAdminAuthorized(req) && !isValidAdminPass(senha) && !isValidManagerPass(senha)) {
      return res.status(401).json({ error: 'Senha de Administrador ou Gerente necessária para alterar metas.' });
    }
    const config = normalizarMetasDiaConfig(req.body?.config || req.body);
    await pool.query(
      `INSERT INTO configuracoes (chave, valor)
       VALUES ('metas_dia_profissionais', $1)
       ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor`,
      [JSON.stringify(config)]
    );
    if (typeof io !== 'undefined' && io && typeof io.emit === 'function') {
      io.emit('configUpdate');
    }
    res.json({ success: true, config });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get all queues (sorted: priority level first, then arrival order)
// ====== ORDEM PADRÃO DA FILA (única fonte de verdade para tela, QR Code e reordenação) ======
// - sort_order (posição manual, fixação de prioridade no topo ou exceção de 3ª posição) vem sempre primeiro;
// - Pacientes com prioridade legal/clínica (Nível 1: 80+ / Criança de Colo; Nível 2: 60+ / Gestante / TEA / PCD)
//   mantêm SEMPRE sua prioridade na fila, mesmo quando encaminhados da 1ª e 2ª Escuta (Acolhimento);
// - Intercorrência SEM prioridade vinda da 2ª Escuta entra no FINAL da fila naquele instante (created_at = momento
//   da transferência) e segue o fluxo dinâmico conforme novos pacientes chegam.
const SQL_NIVEL_EFETIVO = `CASE WHEN COALESCE(nivel_prioridade, 3) IN (1, 2) THEN nivel_prioridade WHEN prioridade = 'prioritario' THEN 2 ELSE 3 END`;
const SQL_PRIO_EFETIVA = `CASE WHEN prioridade = 'prioritario' OR COALESCE(nivel_prioridade, 3) IN (1, 2) THEN 0 ELSE 1 END`;
const SQL_ODONTO_PRIO_RANK = `COALESCE(ordem_prioridade_odonto, CASE WHEN COALESCE(nivel_prioridade, 3) = 1 THEN 1 WHEN prioridade = 'prioritario' OR COALESCE(nivel_prioridade, 3) = 2 THEN 9 ELSE 99 END)`;
const SQL_ODONTO_HORARIO_MARCADO = `CASE
  WHEN setor IN ('Médico', 'Odontologia', 'Enfermagem') THEN COALESCE(NULLIF(TRIM(horario_marcado), ''), '99:99')
  ELSE '00:00'
END`;
const SQL_ORDEM_FILA = `
         CASE WHEN sort_order IS NOT NULL THEN 0 ELSE 1 END ASC,
         COALESCE(sort_order, 2147483647) ASC,
         ${SQL_ODONTO_PRIO_RANK} ASC,
         ${SQL_NIVEL_EFETIVO} ASC,
         ${SQL_PRIO_EFETIVA} ASC,
         ${SQL_ODONTO_HORARIO_MARCADO} ASC,
         created_at ASC,
         id ASC`;

// Excluir rechamadas e logs de transferência das contagens de atendimento, mantendo 1 contagem por paciente/setor no dia
const SQL_ONLY_REAL_ATTEND = `COALESCE(profissional, '') NOT LIKE '🔊 Rechamar%' AND COALESCE(profissional, '') NOT LIKE '➡️ Encaminhado%'`;
const SQL_ONLY_REAL_ATTEND_C = `COALESCE(c.profissional, '') NOT LIKE '🔊 Rechamar%' AND COALESCE(c.profissional, '') NOT LIKE '➡️ Encaminhado%'`;
const SQL_ONLY_REAL_ATTEND_CH = `COALESCE(ch.profissional, '') NOT LIKE '🔊 Rechamar%' AND COALESCE(ch.profissional, '') NOT LIKE '➡️ Encaminhado%'`;
const SQL_PATIENT_KEY = `COALESCE(patient_id::text, LOWER(TRIM(nome)))`;
const SQL_PATIENT_KEY_C = `COALESCE(c.patient_id::text, LOWER(TRIM(c.nome)))`;

// Fecha automaticamente o último atendimento real em aberto no call_history (entrada -> saída), sem incluir espera
async function fecharAtendimentoAnteriorNoHistorico(db, patientIds) {
  const ids = (Array.isArray(patientIds) ? patientIds : [])
    .map(Number)
    .filter(n => Number.isInteger(n) && n > 0);
  if (!ids.length) return;
  await db.query(
    `UPDATE call_history ch
     SET finalizado_em = CURRENT_TIMESTAMP,
         duracao_atendimento_seg = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - ch.created_at)))::int)
     WHERE ch.id IN (
       SELECT DISTINCT ON (patient_id) id
       FROM call_history
       WHERE patient_id = ANY($1::int[])
         AND finalizado_em IS NULL
         AND ${SQL_ONLY_REAL_ATTEND}
       ORDER BY patient_id, created_at DESC, id DESC
     )`,
    [ids]
  );
}

// Reordena automaticamente a fila do setor segundo a regra de prioridade (Lei nº 10.048/2000, 1 a 10):
// 1º Preferenciais na ordem estrita de 1 a 10 (desempatando por horário marcado e chegada);
// 2º Pacientes sem prioridade ordenados pelo Horário Marcado e depois pelo Horário de Chegada.
async function reordenarFilaSetor(db, setor = 'Odontologia') {
  const res = await db.query(
    `SELECT id, idade, prioridade, tipo_prioridade, condicoes_especiais, ordem_prioridade_odonto, horario_marcado, created_at
     FROM patients
     WHERE setor = $1 AND status = 'aguardando'`,
    [setor]
  );
  if (res.rows.length === 0) return;

  const rows = sortQueueRows(res.rows, setor);
  const ids = [];
  const ords = [];
  const ranks = [];
  for (let i = 0; i < rows.length; i++) {
    ids.push(Number(rows[i].id));
    ords.push(i + 1);
    ranks.push(Number(rows[i].rank));
  }
  await db.query(
    `UPDATE patients AS p
     SET sort_order = u.ord, ordem_prioridade_odonto = u.rk
     FROM unnest($1::int[], $2::int[], $3::smallint[]) AS u(id, ord, rk)
     WHERE p.id = u.id`,
    [ids, ords, ranks]
  );
}

async function reordenarFilaOdontologia(db) {
  return reordenarFilaSetor(db, 'Odontologia');
}

// Garante que pacientes prioritários fiquem fixados no topo da fila (acima dos pacientes normais, mesmo quando
// já existiam pacientes na fila com sort_order preenchido).
async function fixarPrioritarioNoTopoDaFila(db, patient, { fixarPrimeiroDireto = false } = {}) {
  if (!patient || !patient.id || !patient.setor) return;
  const nv = Number(patient.nivel_prioridade || (patient.prioridade === 'prioritario' ? 2 : 3));
  const isPrio = nv <= 2 || patient.prioridade === 'prioritario';
  if (!isPrio) return;

  const meuNivel = nv === 1 ? 1 : 2;
  const params = [patient.setor];
  let filtroProfSql = '';
  if (patient.profissional && String(patient.profissional).trim()) {
    params.push(String(patient.profissional).trim());
    filtroProfSql = ` AND (profissional = $2 OR profissional IS NULL OR profissional = '')`;
  }

  const filaRes = await db.query(
    `SELECT id, nivel_prioridade, prioridade, sort_order
     FROM patients
     WHERE setor = $1 AND status = 'aguardando'${filtroProfSql}
     ORDER BY ${SQL_ORDEM_FILA}`,
    params
  );

  const outros = filaRes.rows.filter(r => Number(r.id) !== Number(patient.id));
  const obterNivelRow = (r) => {
    const n = Number(r.nivel_prioridade || 3);
    if (n === 1) return 1;
    if (n === 2 || r.prioridade === 'prioritario') return 2;
    return 3;
  };

  let insertIdx = 0;
  if (fixarPrimeiroDireto) {
    if (meuNivel === 1) {
      // Superprioridade (80+ / Criança de Colo) inserida diretamente fixa como #1 absoluto
      insertIdx = 0;
    } else {
      // Prioridade inserida diretamente fixa como #1 (ou logo após Nível 1 se houver 80+/Criança de Colo aguardando)
      const firstNonNivel1 = outros.findIndex(r => obterNivelRow(r) > 1);
      insertIdx = firstNonNivel1 === -1 ? outros.length : firstNonNivel1;
    }
  } else {
    // Prioridade vinda do Acolhimento (1ª -> 2ª Escuta -> Médico) entra no grupo prioritário, acima de todos os normais
    const firstLowerPriority = outros.findIndex(r => obterNivelRow(r) > meuNivel);
    insertIdx = firstLowerPriority === -1 ? outros.length : firstLowerPriority;
  }

  const novaOrdem = [...outros];
  novaOrdem.splice(insertIdx, 0, { id: patient.id, nivel_prioridade: meuNivel, prioridade: 'prioritario' });

  if (novaOrdem.length > 0) {
    const ids = novaOrdem.map(item => Number(item.id));
    const ords = novaOrdem.map((_, idx) => idx + 1);
    await db.query(
      `UPDATE patients AS p
       SET sort_order = u.ord
       FROM unnest($1::int[], $2::int[]) AS u(id, ord)
       WHERE p.id = u.id`,
      [ids, ords]
    );
  }
  patient.sort_order = insertIdx + 1;
}

// Setores com a regra de exceção da 3ª posição (botão "Chamar 3 Próximos")
function isParRegulacaoFarmacia(origem, destino) {
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const o = norm(origem), d = norm(destino);
  return (o.includes('regula') && d.includes('farm')) || (o.includes('farm') && d.includes('regula'));
}

app.get('/api/queues', async (req, res) => {
  try {
    await garantirColunasEscuta(pool);
    const queues = {};
    SETORES.forEach(s => queues[s] = []);

    const result = await pool.query(
      `SELECT *,
              FLOOR(EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0)::int AS espera_minutos,
              CASE
                WHEN COALESCE(ausente_temporario, false) = true AND ausente_desde IS NOT NULL
                THEN GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - ausente_desde)) / 60.0)::int)
                ELSE NULL
              END AS ausente_minutos
       FROM patients
       WHERE status NOT IN ('atendido', 'desistencia')
       ORDER BY
         CASE
           WHEN status = 'chamado' THEN 0
           WHEN COALESCE(ausente_temporario, false) = true THEN 2
           ELSE 1
         END ASC,
         ${SQL_ORDEM_FILA}`
    );

    await anexarBuscaAtivaDetalhes(result.rows, pool);
    await anexarResumoPrevias(result.rows, pool);

    result.rows.forEach(patient => {
      if (queues[patient.setor]) {
        queues[patient.setor].push(omitirDocumentosPii(patient));
      }
    });

    responderJsonComEtag(req, res, queues);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Autocomplete de pacientes (busca no histórico por nome, CPF ou Cartão SUS)
app.get('/api/patients/autocomplete', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q || q.length < 2) {
      return res.json([]);
    }

    const searchParam = `%${q}%`;
    const result = await pool.query(
      `SELECT DISTINCT ON (nome) nome, cpf, cartao_sus, condicoes_especiais
       FROM (
         SELECT nome, cpf, cartao_sus, condicoes_especiais, created_at FROM call_history WHERE nome ILIKE $1 OR cpf ILIKE $1 OR cartao_sus ILIKE $1
         UNION ALL
         SELECT nome, cpf, cartao_sus, condicoes_especiais, created_at FROM patients WHERE nome ILIKE $1 OR cpf ILIKE $1 OR cartao_sus ILIKE $1
       ) AS historico_unificado
       ORDER BY nome, created_at DESC
       LIMIT 8`,
      [searchParam]
    );

    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Busca sob demanda de CPF/Cartão SUS apenas para sessão autenticada (evita trafegar PII no polling)
app.get('/api/patients/:id/documentos', async (req, res) => {
  try {
    const idNum = parseInt(req.params?.id, 10);
    if (!Number.isInteger(idNum) || idNum <= 0) {
      return res.status(400).json({ error: 'Código do paciente inválido.' });
    }
    const docRes = await pool.query(
      'SELECT id, cpf, cartao_sus FROM patients WHERE id = $1',
      [idNum]
    );
    if (docRes.rows.length === 0) {
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    const row = docRes.rows[0];
    return res.json({
      id: row.id,
      cpf: row.cpf || null,
      cartao_sus: row.cartao_sus || null
    });
  } catch (error) {
    return responderErroInterno(res, 'GET /api/patients/:id/documentos', error);
  }
});

// Iniciar consulta (marca paciente como em_consulta)
app.post('/api/patients/:id/iniciar-consulta', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      `UPDATE patients SET status = 'em_consulta', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status NOT IN ('atendido', 'desistencia')
       RETURNING *`,
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(409).json({ error: 'Paciente não encontrado ou já finalizado/desistente.' });
    }
    io.emit('queueUpdate');
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Relatório diário de fechamento do expediente
app.get('/api/relatorio-diario', async (req, res) => {
  try {
    let dataFiltro = req.query.data ? String(req.query.data).trim() : '';
    if (!dataFiltro || dataFiltro === 'undefined' || dataFiltro === 'null') {
      dataFiltro = getDataHojeRecife();
    } else if (dataFiltro.includes('/')) {
      const parts = dataFiltro.split('/');
      if (parts.length === 3) {
        dataFiltro = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
      }
    }

    // Atendimentos por setor no dia (sem duplicar rechamada nem contar transferência)
    let porSetorRows = [];
    try {
      const porSetor = await pool.query(
        `SELECT setor, COUNT(DISTINCT ${SQL_PATIENT_KEY}) as total
         FROM call_history
         WHERE ${sqlDiaRecifeRange('created_at', '$1::date')}
           AND ${SQL_ONLY_REAL_ATTEND}
         GROUP BY setor
         ORDER BY total DESC`,
        [dataFiltro]
      );
      porSetorRows = porSetor.rows;
    } catch (e) {
      console.warn('Erro em porSetor no relatorio-diario:', e.message);
    }

    // Atendimentos por profissional no dia (com mapeamento automático de responsáveis para Regulação e Farmácia)
    let porProfRows = [];
    try {
      // Corrigido: sem JOIN em responsaveis_setor para evitar multiplicação de linhas (COUNT duplo)
      const porProf = await pool.query(
        `SELECT 
           CASE 
             WHEN NULLIF(TRIM(COALESCE(c.profissional, c.medico, '')), '') IS NOT NULL 
                  AND TRIM(COALESCE(c.profissional, c.medico, '')) <> 'Não especificado'
               THEN TRIM(COALESCE(c.profissional, c.medico))
             WHEN c.setor ILIKE '%Regula%' THEN 'Vivi'
             WHEN c.setor ILIKE '%Farm%' THEN 'Leandra'
             ELSE 'Não especificado'
           END as profissional,
           c.setor,
           COUNT(DISTINCT ${SQL_PATIENT_KEY_C}) as total
         FROM call_history c
         WHERE ${sqlDiaRecifeRange('c.created_at', '$1::date')}
           AND ${SQL_ONLY_REAL_ATTEND_C}
         GROUP BY 
           CASE 
             WHEN NULLIF(TRIM(COALESCE(c.profissional, c.medico, '')), '') IS NOT NULL 
                  AND TRIM(COALESCE(c.profissional, c.medico, '')) <> 'Não especificado'
               THEN TRIM(COALESCE(c.profissional, c.medico))
             WHEN c.setor ILIKE '%Regula%' THEN 'Vivi'
             WHEN c.setor ILIKE '%Farm%' THEN 'Leandra'
             ELSE 'Não especificado'
           END,
           c.setor
         ORDER BY total DESC`,
        [dataFiltro]
      );
      porProfRows = porProf.rows;
    } catch (e) {
      console.warn('Erro em porProf no relatorio-diario:', e.message);
    }

    // Tipos de atendimento especiais (Intercorrências, Urgências, etc.)
    let porTipoRows = [];
    try {
      const porTipo = await pool.query(
        `SELECT tipo_atendimento, COUNT(DISTINCT ${SQL_PATIENT_KEY} || '|' || setor) as total
         FROM call_history
         WHERE ${sqlDiaRecifeRange('created_at', '$1::date')}
           AND tipo_atendimento IS NOT NULL
           AND ${SQL_ONLY_REAL_ATTEND}
         GROUP BY tipo_atendimento
         ORDER BY total DESC`,
        [dataFiltro]
      );
      porTipoRows = porTipo.rows;
    } catch (e) {
      console.warn('Erro em porTipo no relatorio-diario:', e.message);
    }

    // Total de desistências no dia
    let totalDesistencias = 0;
    try {
      const desistencias = await pool.query(
        `SELECT COUNT(*) as total
         FROM patients
         WHERE status = 'desistencia' AND ${sqlDiaRecifeRange('created_at', '$1::date')}`,
        [dataFiltro]
      );
      totalDesistencias = parseInt(desistencias.rows[0]?.total || 0, 10);
    } catch (e) {
      console.warn('Erro em desistencias no relatorio-diario:', e.message);
    }

    // Total na sala de agendamentos no dia
    let agendamentosRows = [];
    try {
      const agendamentos = await pool.query(
        `SELECT status, COUNT(*) as total
         FROM ctrl_agendamentos
         WHERE ${sqlDiaRecifeRange('criado_em', '$1::date')}
         GROUP BY status`,
        [dataFiltro]
      );
      agendamentosRows = agendamentos.rows;
    } catch (e) {
      console.warn('Erro em agendamentos no relatorio-diario:', e.message);
    }

    // Total geral de atendidos
    const totalGeral = porSetorRows.reduce((acc, row) => acc + parseInt(row.total, 10), 0);

    // Atendidos por turno (manhã < 12h, tarde >= 12h)
    let totalManha = 0;
    let totalTarde = 0;
    try {
      const turnoManha = await pool.query(
        `SELECT COUNT(DISTINCT ${SQL_PATIENT_KEY} || '|' || setor) as total FROM call_history
         WHERE ${sqlTurnoDiaRecifeRange('created_at', 'manha', '$1::date')}
         AND ${SQL_ONLY_REAL_ATTEND}`,
        [dataFiltro]
      );
      totalManha = parseInt(turnoManha.rows[0]?.total || 0, 10);
    } catch (e) {
      console.warn('Erro em turnoManha no relatorio-diario:', e.message);
    }

    try {
      const turnoTarde = await pool.query(
        `SELECT COUNT(DISTINCT ${SQL_PATIENT_KEY} || '|' || setor) as total FROM call_history
         WHERE ${sqlTurnoDiaRecifeRange('created_at', 'tarde', '$1::date')}
         AND ${SQL_ONLY_REAL_ATTEND}`,
        [dataFiltro]
      );
      totalTarde = parseInt(turnoTarde.rows[0]?.total || 0, 10);
    } catch (e) {
      console.warn('Erro em turnoTarde no relatorio-diario:', e.message);
    }

    // Responsáveis de setores de apoio (Vivi -> Regulação, Leandra -> Farmácia)
    let responsaveisRows = [];
    try {
      const responsaveis = await pool.query(
        'SELECT nome, setor, cargo FROM responsaveis_setor WHERE ativo = true ORDER BY setor ASC, nome ASC'
      );
      if (responsaveis.rows && responsaveis.rows.length > 0) {
        responsaveisRows = responsaveis.rows;
      } else {
        responsaveisRows = [
          { nome: 'Vivi', setor: 'Regulação', cargo: 'Responsável pela Regulação' },
          { nome: 'Leandra', setor: 'Farmácia', cargo: 'Responsável pela Farmácia' }
        ];
      }
    } catch (e) {
      responsaveisRows = [
        { nome: 'Vivi', setor: 'Regulação', cargo: 'Responsável pela Regulação' },
        { nome: 'Leandra', setor: 'Farmácia', cargo: 'Responsável pela Farmácia' }
      ];
    }

    res.json({
      data: dataFiltro,
      totalAtendidos: totalGeral,
      atendidosManha: totalManha,
      atendidosTarde: totalTarde,
      porSetor: porSetorRows,
      porProfissional: porProfRows,
      porTipo: porTipoRows,
      desistencias: totalDesistencias,
      agendamentos: agendamentosRows,
      responsaveisSetor: responsaveisRows
    });
  } catch (error) {
    console.error('Erro geral em /api/relatorio-diario:', error);
    res.status(500).json({ error: error.message });
  }
});

// Add patient
app.post('/api/patients', async (req, res) => {
  const client = await pool.connect();
  let clientReleased = false;
  let inTx = false;
  try {
    await garantirColunasEscuta(client);
    const {
      nome,
      setor,
      prioridade,
      tipo_prioridade,
      tipo_atendimento,
      profissional,
      condicoes_especiais,
      etapa_fluxo,
      idade,
      equipe_paciente,
      motivo_primeira_escuta,
      queixa,
      horario_marcado,
      exames_coleta,
      client_request_id
    } = req.body;

    const nomeLimpo = String(nome || '').replace(/\s+/g, ' ').trim();
    if (!nomeLimpo || !setor) {
      return res.status(400).json({ error: 'Nome e setor são obrigatórios' });
    }
    if (nomeLimpo.length < 2 || nomeLimpo.length > 120) {
      return res.status(400).json({ error: 'Nome do paciente deve ter entre 2 e 120 caracteres.' });
    }
    if (!SETORES.includes(setor)) {
      return res.status(400).json({ error: 'Setor informado é inválido.' });
    }
    const clientReqId = client_request_id ? String(client_request_id).trim().slice(0, 64) : null;

    const examesColetaNorm = normalizarPayloadExamesColeta(exames_coleta);

    const calc = calcularNivelPrioridade(idade, prioridade, tipo_prioridade, condicoes_especiais);
    if (calc.erro) {
      return res.status(400).json({ error: calc.erro });
    }

    let prioridadeFinal = calc.prioridade;
    let tipoPrioridadeFinal = calc.tipo_prioridade;
    let nivelFinal = calc.nivel;
    const calcOdonto = calcularOrdemPrioridadeOdonto(idade, prioridade, tipo_prioridade, condicoes_especiais);
    prioridadeFinal = calcOdonto.prioridade;
    tipoPrioridadeFinal = calcOdonto.tipo_prioridade;
    nivelFinal = calcOdonto.nivel;
    let ordemPrioridadeOdontoFinal = calcOdonto.ordem_prioridade_odonto;
    let horarioMarcadoFinal = SETORES_HORARIO_MARCADO.includes(setor) ? normalizarHorarioMarcado(horario_marcado) : null;

    const horario = new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Recife', hour: '2-digit', minute: '2-digit' });
    const profFinal = profissional ? String(profissional).trim().slice(0, 80) : null;
    const etapaFinal = etapa_fluxo || 'recepcao';
    const equipeFinal = equipe_paciente ? String(equipe_paciente).trim().slice(0, 80) : null;
    const motivoEscuta1Final = motivo_primeira_escuta
      ? String(motivo_primeira_escuta).trim().slice(0, 500)
      : (queixa ? String(queixa).trim().slice(0, 500) : null);

    await client.query('BEGIN');
    inTx = true;

    const dedupLockKey = `${nomeLimpo.toLowerCase()}|${setor}|${(profFinal || '').toLowerCase()}|${etapaFinal}`;
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('add_patient_dedup'), hashtext($1))`,
      [dedupLockKey]
    );

    if (clientReqId) {
      const dupRes = await client.query(
        'SELECT * FROM patients WHERE client_request_id = $1 LIMIT 1',
        [clientReqId]
      );
      if (dupRes.rows.length > 0) {
        await client.query('ROLLBACK');
        inTx = false;
        return res.status(200).json({ ...dupRes.rows[0], idempotent: true });
      }
    }

    const recentDupRes = await client.query(
      `SELECT * FROM patients
       WHERE setor = $1
         AND LOWER(TRIM(nome)) = LOWER($2)
         AND COALESCE(profissional, '') = COALESCE($3, '')
         AND COALESCE(etapa_fluxo, 'recepcao') = $4
         AND status IN ('aguardando', 'chamado')
         AND created_at >= NOW() - INTERVAL '10 seconds'
       ORDER BY id DESC
       LIMIT 1`,
      [setor, nomeLimpo, profFinal, etapaFinal]
    );
    if (recentDupRes.rows.length > 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(200).json({
        ...recentDupRes.rows[0],
        idempotent: true,
        duplicate_prevented: true
      });
    }

    let result;
    try {
      result = await client.query(
        `INSERT INTO patients (
           nome, setor, horario, status, prioridade, tipo_prioridade, tipo_atendimento,
           profissional, condicoes_especiais, etapa_fluxo, idade, nivel_prioridade,
           equipe_paciente, motivo_primeira_escuta, queixa, setor_destino, profissional_destino,
           horario_marcado, ordem_prioridade_odonto, exames_coleta, client_request_id, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, CURRENT_TIMESTAMP)
         RETURNING *`,
        [
          nomeLimpo,
          setor,
          horario,
          'aguardando',
          prioridadeFinal,
          tipoPrioridadeFinal,
          tipo_atendimento ? String(tipo_atendimento).trim().slice(0, 60) : null,
          profFinal,
          condicoes_especiais ? String(condicoes_especiais).trim().slice(0, 200) : null,
          etapaFinal,
          calc.idade,
          nivelFinal,
          equipeFinal,
          motivoEscuta1Final,
          motivoEscuta1Final,
          setor,
          profFinal,
          horarioMarcadoFinal,
          ordemPrioridadeOdontoFinal,
          examesColetaNorm ? JSON.stringify(examesColetaNorm) : null,
          clientReqId
        ]
      );
    } catch (insErr) {
      if (insErr && insErr.code === '23505' && clientReqId) {
        await client.query('ROLLBACK');
        inTx = false;
        const dupAfter = await pool.query('SELECT * FROM patients WHERE client_request_id = $1 LIMIT 1', [clientReqId]);
        if (dupAfter.rows.length > 0) {
          return res.status(200).json({ ...dupAfter.rows[0], idempotent: true });
        }
      }
      throw insErr;
    }

    const novoPaciente = result.rows[0];
    await reordenarFilaSetor(client, setor);
    await client.query('COMMIT');
    inTx = false;
    client.release();
    clientReleased = true;

    novoPaciente.busca_ativa_detalhes = [];
    novoPaciente.previa_receita = null;
    if (req.body?.previa_receita && typeof req.body.previa_receita === 'object') {
      try {
        novoPaciente.previa_receita = await salvarPreviaReceita(pool, novoPaciente.id, req.body.previa_receita);
      } catch (prErr) {
        console.warn('[receitas] Aviso ao salvar prévia no cadastro:', prErr.message);
      }
    }

    io.emit('queueUpdate');

    try {
      if (typeof marcarPresencaAgendamentoHoje === 'function') {
        const qtdPresenca = await marcarPresencaAgendamentoHoje(pool, novoPaciente.nome);
        if (qtdPresenca > 0) {
          novoPaciente.agendamento_presenca_atualizado = true;
        }
      }
    } catch (presErr) {
      console.warn('[agendamentos] Aviso ao marcar presença na fila:', presErr.message);
    }

    res.status(201).json(novoPaciente);
  } catch (error) {
    if (inTx) {
      await client.query('ROLLBACK').catch(() => {});
      inTx = false;
    }
    res.status(500).json({ error: error.message });
  } finally {
    if (!clientReleased) {
      client.release();
      clientReleased = true;
    }
  }
});

// Patient status for QR Code (exige token HMAC assinado ou sessão autenticada, com rate-limit e sem categorias clínicas sensíveis)
app.get('/api/patients/:id/status', async (req, res) => {
  try {
    const rl = checkRateLimit('patient_qr_status_ip', getClientIp(req), 40, 60 * 1000);
    if (!rl.allowed) {
      return res.status(429).json({
        error: 'Muitas consultas seguidas neste dispositivo. Aguarde alguns segundos e tente novamente.'
      });
    }

    const idNum = parseInt(req.params?.id, 10);
    if (!Number.isInteger(idNum) || idNum <= 0) {
      return res.status(400).json({ error: 'Código do paciente inválido.' });
    }

    await garantirColunasEscuta(pool);

    const pResult = await pool.query(
      `SELECT id, nome, setor, horario, horario_marcado, status, medico, consultorio, profissional,
              prioridade, nivel_prioridade, etapa_fluxo, created_at, updated_at
       FROM patients WHERE id = $1`,
      [idNum]
    );
    if (pResult.rows.length === 0) return res.status(404).json({ error: 'Paciente não encontrado' });
    const p = pResult.rows[0];

    const isEquipeAutenticada = Boolean(req.session);
    const tokenRecebido = String(req.query?.t || '').trim();
    const tokenValido = validarTokenQrPaciente(tokenRecebido, p.id, p.created_at);
    if (!isEquipeAutenticada && !tokenValido) {
      return res.status(403).json({
        error: tokenRecebido
          ? 'Este QR Code expirou ou não é mais válido. Solicite um novo comprovante na recepção.'
          : 'Este QR Code está no formato antigo e foi desativado para proteger seus dados (LGPD). Solicite um novo QR Code na recepção.',
        code: tokenRecebido ? 'QR_TOKEN_INVALID' : 'QR_TOKEN_REQUIRED'
      });
    }

    const patientPublico = {
      id: p.id,
      nome: p.nome,
      setor: p.setor,
      horario: p.horario,
      horario_marcado: p.horario_marcado || null,
      status: p.status,
      medico: p.medico || null,
      consultorio: p.consultorio || null,
      profissional: p.profissional || null,
      eh_prioritario: Boolean(p.prioridade === 'prioritario' || Number(p.nivel_prioridade) <= 2),
      etapa_fluxo: p.etapa_fluxo || null,
      created_at: p.created_at,
      updated_at: p.updated_at
    };
    if (isEquipeAutenticada) {
      patientPublico.qr_token = gerarTokenQrPaciente(p.id, p.created_at);
    }

    if (p.status !== 'aguardando') {
      return res.json({ patient: patientPublico, position: 0 });
    }

    const queueParams = [p.setor];
    let filtroProfSql = '';
    if (p.profissional && String(p.profissional).trim()) {
      queueParams.push(String(p.profissional).trim());
      filtroProfSql = ` AND (profissional = $2 OR profissional IS NULL OR profissional = '')`;
    }
    if (p.setor === 'Acolhimento' && p.etapa_fluxo) {
      queueParams.push(p.etapa_fluxo);
      filtroProfSql += ` AND etapa_fluxo = $${queueParams.length}`;
    }

    const queueResult = await pool.query(
      `SELECT id FROM patients 
       WHERE status = 'aguardando' AND setor = $1${filtroProfSql}
       ORDER BY ${SQL_ORDEM_FILA}`,
      queueParams
    );

    const position = queueResult.rows.findIndex(row => row.id == idNum) + 1;
    res.json({ patient: patientPublico, position, total_fila: queueResult.rows.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const _recentCallNextByReqId = new Map();
function limparCacheCallNextReqId() {
  const agora = Date.now();
  for (const [k, v] of _recentCallNextByReqId.entries()) {
    if (!v || (agora - v.ts) > 60000) _recentCallNextByReqId.delete(k);
  }
  while (_recentCallNextByReqId.size > 300) {
    const firstKey = _recentCallNextByReqId.keys().next().value;
    if (!firstKey) break;
    _recentCallNextByReqId.delete(firstKey);
  }
}

// Call next patient (Algoritmo Parte A: Regras a, b, c, d com anti-starvation e alternância)
app.post('/api/call-next/:setor', async (req, res) => {
  const client = await pool.connect();
  try {
    await garantirColunasEscuta(client);
    const { setor } = req.params;
    const {
      medico,
      consultorio,
      profissional,
      filtro_profissional,
      filtro_etapa,
      multi_batch,
      client_call_id
    } = req.body || {};

    const consultorioFinal = setor === 'Odontologia' ? 'Odontológico' : (consultorio || null);
    let profissionalFinal = profissional || null;
    if (!profissionalFinal) {
      if (setor === 'Odontologia') profissionalFinal = 'Dra. Juliana Cavalcante';
      else if (setor && setor.toLowerCase().includes('regula')) profissionalFinal = 'Vivi';
      else if (setor && setor.toLowerCase().includes('farm')) profissionalFinal = 'Leandra';
    }
    const medicoFinal = setor === 'Odontologia'
      ? `Consultório Odontológico - ${profissionalFinal}`
      : (medico || null);
    const etapaFiltroFinal = (setor === 'Acolhimento' && filtro_etapa) ? String(filtro_etapa).trim() : null;
    const isMultiBatch = Boolean(multi_batch);
    const clientCallIdLimpo = client_call_id ? String(client_call_id).trim().slice(0, 80) : '';

    await client.query('BEGIN');

    // Serializa chamadas concorrentes do mesmo profissional/chamador sem bloquear colegas do mesmo setor
    const callerIdentity = profissionalFinal || consultorioFinal || etapaFiltroFinal || medicoFinal || 'geral';
    const callerLockKey = `${setor}::${callerIdentity}`;
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('call_next_caller'), hashtext($1))`,
      [callerLockKey]
    );

    limparCacheCallNextReqId();
    if (clientCallIdLimpo && _recentCallNextByReqId.has(clientCallIdLimpo)) {
      const cachedCall = _recentCallNextByReqId.get(clientCallIdLimpo);
      await client.query('ROLLBACK');
      return res.json({ ...cachedCall.patient, idempotent: true, duplicate_call_prevented: true });
    }

    if (!isMultiBatch) {
      let recentCallWhere = `setor = $1 AND status = 'chamado' AND chamado_em >= NOW() - INTERVAL '2500 milliseconds'`;
      const recentCallParams = [setor];
      if (profissionalFinal) {
        recentCallParams.push(profissionalFinal);
        recentCallWhere += ` AND (profissional = $2 OR profissional IS NULL OR profissional = '')`;
      } else if (consultorioFinal) {
        recentCallParams.push(consultorioFinal);
        recentCallWhere += ` AND (consultorio = $2 OR consultorio IS NULL OR consultorio = '')`;
      } else if (etapaFiltroFinal) {
        recentCallParams.push(etapaFiltroFinal);
        recentCallWhere += ` AND (etapa_fluxo = $2 OR etapa_fluxo IS NULL OR etapa_fluxo = '')`;
      }
      const recentCallRes = await client.query(
        `SELECT * FROM patients WHERE ${recentCallWhere} ORDER BY chamado_em DESC, id DESC LIMIT 1`,
        recentCallParams
      );
      if (recentCallRes.rows.length > 0) {
        const jaChamado = recentCallRes.rows[0];
        await client.query('ROLLBACK');
        await anexarBuscaAtivaDetalhes([jaChamado], pool);
        return res.json({ ...jaChamado, idempotent: true, duplicate_call_prevented: true });
      }
    }

    let baseWhere = `setor = $1 AND status = 'aguardando' AND COALESCE(ausente_temporario, false) = false`;
    const baseParams = [setor];
    if (filtro_profissional) {
      baseParams.push(filtro_profissional);
      baseWhere += ` AND (profissional = $${baseParams.length} OR profissional IS NULL OR profissional = '')`;
    }
    if (filtro_etapa && setor === 'Acolhimento') {
      baseParams.push(filtro_etapa);
      baseWhere += ` AND etapa_fluxo = $${baseParams.length}`;
    }

    let chosenPatient = null;
    let regraAplicada = 'd';

    // 1. Posição manual do especialista / fixação manual (sort_order IS NOT NULL):
    // respeita EXATAMENTE a ordem fixada na tela antes da alternância automática.
    const manualTopRes = await client.query(
      `SELECT *, EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0 AS espera_calc_min
       FROM patients
       WHERE ${baseWhere}
         AND sort_order IS NOT NULL
       ORDER BY sort_order ASC, created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      baseParams
    );
    if (manualTopRes.rows.length > 0) {
      chosenPatient = manualTopRes.rows[0];
      regraAplicada = 'd';
    }

    // 2. Superprioridade absoluta (80+, PCD, TEA e Gestante — ranks 1..4 sempre na frente)
    if (!chosenPatient) {
      const superPrioMaxRank = Number(CONFIG_PRIORIDADE.SUPERPRIORIDADE_MAX_RANK || 4);
      const superPrioRes = await client.query(
        `SELECT *, EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0 AS espera_calc_min
         FROM patients
         WHERE ${baseWhere}
           AND ${SQL_ODONTO_PRIO_RANK} <= $${baseParams.length + 1}
         ORDER BY ${SQL_ORDEM_FILA}
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        [...baseParams, superPrioMaxRank]
      );
      if (superPrioRes.rows.length > 0) {
        chosenPatient = superPrioRes.rows[0];
        regraAplicada = 'c';
      }
    }

    // 3. Regra (a): Há paciente normal (nivel_prioridade = 3) esperando no setor há >= LIMITE_ESPERA_NORMAL_MIN minutos
    if (!chosenPatient) {
      const paramsRegraA = [...baseParams, CONFIG_PRIORIDADE.LIMITE_ESPERA_NORMAL_MIN];
      const regraARes = await client.query(
        `SELECT *, EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0 AS espera_calc_min
         FROM patients
         WHERE ${baseWhere}
           AND ${SQL_NIVEL_EFETIVO} = 3
           AND EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0 >= $${paramsRegraA.length}
         ORDER BY created_at ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        paramsRegraA
      );

      if (regraARes.rows.length > 0) {
        chosenPatient = regraARes.rows[0];
        regraAplicada = 'a';
      }
    }

    // 4. Regra (b): Alternância 2 Prioritários : 1 Normal — se os últimos PROPORCAO_PRIORITARIOS chamados hoje forem prioritários e houver normal aguardando
    if (!chosenPatient) {
      const filtroProfNorm = filtro_profissional ? String(filtro_profissional).trim() : '';
      const ultimosRes = await client.query(
        `SELECT nivel_calculado FROM log_prioridade
         WHERE setor = $1
           AND COALESCE(filtro_profissional, '') = COALESCE($2, '')
           AND data_hora >= (date_trunc('day', NOW() AT TIME ZONE 'America/Recife') AT TIME ZONE 'America/Recife')
           AND data_hora < ((date_trunc('day', NOW() AT TIME ZONE 'America/Recife') + INTERVAL '1 day') AT TIME ZONE 'America/Recife')
         ORDER BY data_hora DESC, id DESC
         LIMIT $3`,
        [setor, filtroProfNorm, CONFIG_PRIORIDADE.PROPORCAO_PRIORITARIOS]
      );

      const ultimosForamPrioritarios =
        ultimosRes.rows.length >= CONFIG_PRIORIDADE.PROPORCAO_PRIORITARIOS &&
        ultimosRes.rows.every(r => Number(r.nivel_calculado) === 1 || Number(r.nivel_calculado) === 2);

      if (ultimosForamPrioritarios) {
        const regraBRes = await client.query(
          `SELECT *, EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0 AS espera_calc_min
           FROM patients
           WHERE ${baseWhere}
             AND ${SQL_NIVEL_EFETIVO} = 3
           ORDER BY ${SQL_ORDEM_FILA}
           LIMIT 1
           FOR UPDATE SKIP LOCKED`,
          baseParams
        );
        if (regraBRes.rows.length > 0) {
          chosenPatient = regraBRes.rows[0];
          regraAplicada = 'b';
        }
      }
    }

    // 5. Regra (c): Demais prioritários legais (60+, Lactante, Colo, Mobilidade, Obesidade, Doador)
    if (!chosenPatient) {
      const regraCRes = await client.query(
        `SELECT *, EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0 AS espera_calc_min
         FROM patients
         WHERE ${baseWhere}
           AND ${SQL_NIVEL_EFETIVO} IN (1, 2)
         ORDER BY ${SQL_ORDEM_FILA}
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        baseParams
      );
      if (regraCRes.rows.length > 0) {
        chosenPatient = regraCRes.rows[0];
        regraAplicada = 'c';
      }
    }

    // 6. Regra (d): Caso contrário -> chamar o próximo da fila restante na ordem exibida na tela
    if (!chosenPatient) {
      const regraDRes = await client.query(
        `SELECT *, EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0 AS espera_calc_min
         FROM patients
         WHERE ${baseWhere}
         ORDER BY ${SQL_ORDEM_FILA}
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        baseParams
      );
      if (regraDRes.rows.length > 0) {
        chosenPatient = regraDRes.rows[0];
        regraAplicada = 'd';
      }
    }

    if (!chosenPatient) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nenhum paciente aguardando' });
    }

    const next = chosenPatient;

    // Update patient status and assign medico/consultorio/profissional (limpa sort_order e ausente_temporario ao ser chamado)
    await client.query(
      `UPDATE patients
       SET status = 'chamado',
           sort_order = NULL,
           ausente_temporario = false,
           ausente_desde = NULL,
           chamado_em = CURRENT_TIMESTAMP,
           finalizado_em = NULL,
           medico = $2,
           consultorio = $3,
           profissional = $4,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [next.id, medicoFinal, consultorioFinal, profissionalFinal]
    );

    // Encerra o paciente em atendimento anterior apenas do mesmo profissional/consultório/etapa (nunca atropela colega do mesmo setor e não deixa Acolhimento preso)
    let closedRes;
    if (profissionalFinal) {
      closedRes = await client.query(
        `UPDATE patients
         SET status = 'atendido',
             finalizado_em = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE setor = $1 AND status = 'chamado' AND id != $2
           AND (profissional = $3 OR profissional IS NULL OR profissional = '')
         RETURNING id, nome`,
        [setor, next.id, profissionalFinal]
      );
    } else if (consultorioFinal) {
      closedRes = await client.query(
        `UPDATE patients
         SET status = 'atendido',
             finalizado_em = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE setor = $1 AND status = 'chamado' AND id != $2
           AND (consultorio = $3 OR consultorio IS NULL OR consultorio = '')
         RETURNING id, nome`,
        [setor, next.id, consultorioFinal]
      );
    } else if (etapaFiltroFinal) {
      closedRes = await client.query(
        `UPDATE patients
         SET status = 'atendido',
             finalizado_em = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE setor = $1 AND status = 'chamado' AND id != $2
           AND (etapa_fluxo = $3 OR etapa_fluxo IS NULL OR etapa_fluxo = '')
         RETURNING id, nome`,
        [setor, next.id, etapaFiltroFinal]
      );
    } else {
      closedRes = await client.query(
        `UPDATE patients
         SET status = 'atendido',
             finalizado_em = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE setor = $1 AND status = 'chamado' AND id != $2
         RETURNING id, nome`,
        [setor, next.id]
      );
    }
    if (closedRes.rows.length > 0) {
      await fecharAtendimentoAnteriorNoHistorico(client, closedRes.rows.map(r => r.id));
    }

    // Add to history (inclui horario_marcado e is_intercorrencia_acolhimento para resumo do profissional)
    const horarioChamada = new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Recife', hour: '2-digit', minute: '2-digit' });
    const isIntercCall = Boolean(next.is_intercorrencia_acolhimento || next.etapa_fluxo === 'encaminhado_intercorrencia');
    await client.query(
      `INSERT INTO call_history (patient_id, nome, setor, horario_chamada, medico, prioridade, tipo_prioridade, tipo_atendimento, consultorio, profissional, horario_marcado, is_intercorrencia_acolhimento)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [next.id, next.nome, setor, horarioChamada, medicoFinal, next.prioridade, next.tipo_prioridade, next.tipo_atendimento, consultorioFinal, profissionalFinal, next.horario_marcado || null, isIntercCall]
    );

    // Registrar auditoria em log_prioridade (Parte A) usando COALESCE($3, '') para filtro_profissional
    const usuarioDisp = await obterUsuarioDispositivo(req, client, profissionalFinal || medicoFinal || setor);
    const esperaMin = next.espera_calc_min !== undefined && next.espera_calc_min !== null
      ? Number(Number(next.espera_calc_min).toFixed(2))
      : 0;
    const filtroProfInsert = filtro_profissional ? String(filtro_profissional).trim() : '';
    await client.query(
      `INSERT INTO log_prioridade
         (paciente_id, setor, filtro_profissional, idade_informada, nivel_calculado, regra_aplicada, espera_min, usuario_dispositivo, data_hora)
       VALUES ($1, $2, COALESCE($3, ''), $4, $5, $6, $7, $8, NOW())`,
      [
        next.id,
        setor,
        filtroProfInsert,
        next.idade !== undefined ? next.idade : null,
        next.nivel_prioridade || 3,
        regraAplicada,
        esperaMin,
        usuarioDisp
      ]
    );

    await client.query('COMMIT');

    if (typeof marcarAgendamentoRealizadoHoje === 'function' && closedRes && Array.isArray(closedRes.rows) && closedRes.rows.length > 0) {
      for (const rowEnc of closedRes.rows) {
        if (rowEnc && rowEnc.nome) {
          await marcarAgendamentoRealizadoHoje(pool, rowEnc.nome);
        }
      }
    }

    const updatedResult = await pool.query('SELECT * FROM patients WHERE id = $1', [next.id]);
    await anexarBuscaAtivaDetalhes(updatedResult.rows, pool);
    const nextPatient = updatedResult.rows[0];
    nextPatient.regra_aplicada = regraAplicada;

    if (clientCallIdLimpo) {
      _recentCallNextByReqId.set(clientCallIdLimpo, { ts: Date.now(), patient: nextPatient });
    }

    // Emite atualização imediata
    io.emit('queueUpdate');

    // Libera a requisição IMEDIATAMENTE
    res.json(nextPatient);

    // Emissão de evento para painéis em background
    setTimeout(() => {
      io.emit('callPatient', { patient: sanitizarPacientePublico(nextPatient), setor, audioUrl: null });
    }, 100);

  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// POST /api/patients/:id/rechamar — Rechamar paciente em TODOS os computadores e Painel de TV
app.post('/api/patients/:id/rechamar', async (req, res) => {
  const client = await pool.connect();
  let inTx = false;
  try {
    const { id } = req.params;
    await client.query('BEGIN');
    inTx = true;

    const pRes = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (pRes.rows.length === 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    const p = pRes.rows[0];
    if (p.status === 'atendido' || p.status === 'desistencia') {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(409).json({ error: 'Paciente já teve o atendimento encerrado.' });
    }
    const recentDup = await client.query(
      `SELECT id FROM call_history WHERE patient_id = $1 AND created_at >= NOW() - INTERVAL '2 seconds' LIMIT 1`,
      [id]
    );
    if (recentDup.rows.length > 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.json({ success: true, patient: p, idempotent: true });
    }
    await client.query(
      `UPDATE patients
       SET status = CASE WHEN status = 'aguardando' AND COALESCE(ausente_temporario, false) = true THEN 'chamado' ELSE status END,
           chamado_em = CASE WHEN status = 'aguardando' AND COALESCE(ausente_temporario, false) = true THEN CURRENT_TIMESTAMP ELSE chamado_em END,
           ausente_temporario = false,
           ausente_desde = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status NOT IN ('atendido', 'desistencia')`,
      [id]
    );

    const horarioChamada = new Date().toLocaleTimeString('pt-BR', {
      timeZone: 'America/Recife',
      hour: '2-digit',
      minute: '2-digit'
    });
    const profLabel = p.profissional ? `🔊 Rechamar · ${p.profissional}` : '🔊 Rechamar';
    await client.query(
      `INSERT INTO call_history (patient_id, nome, setor, horario_chamada, medico, prioridade, tipo_prioridade, tipo_atendimento, consultorio, profissional)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [p.id, p.nome, p.setor, horarioChamada, p.medico || null, p.prioridade || 'geral', p.tipo_prioridade || null, p.tipo_atendimento || null, p.consultorio || null, profLabel]
    );

    await client.query('COMMIT');
    inTx = false;
    io.emit('queueUpdate');
    res.json({ success: true, patient: p });
  } catch (err) {
    if (inTx) await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ====== MELHORIA G: REORDENAÇÃO E TRANSFERÊNCIA (Admin RBAC) ======

// PUT /api/patients/:id/reorder — Reposicionar paciente na fila (sessão autenticada ou senha admin)
app.put('/api/patients/:id/reorder', async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { setor, newPosition, profissional, senha } = req.body;

    if (!req.session && !isValidAdminPass(senha)) {
      return res.status(403).json({ error: 'Sessão inválida ou senha administrativa incorreta' });
    }
    if (!setor || !newPosition || isNaN(parseInt(newPosition))) {
      return res.status(400).json({ error: 'Setor e nova posição são obrigatórios' });
    }

    const pos = Math.max(1, parseInt(newPosition));

    await client.query('BEGIN');

    // Trava o paciente alvo antes de calcular a reordenação para evitar corrida com chamada/transferência
    const targetRes = await client.query(
      'SELECT id, status, setor, profissional FROM patients WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (targetRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado na fila do setor informado' });
    }
    const targetPatient = targetRes.rows[0];
    if (targetPatient.status !== 'aguardando' || targetPatient.setor !== setor) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Paciente já foi chamado, transferido ou finalizado em outro computador.' });
    }

    const profEfetivo = (profissional && String(profissional).trim())
      ? String(profissional).trim()
      : (targetPatient.profissional ? String(targetPatient.profissional).trim() : '');

    // Busca e trava todos os pacientes aguardando neste setor (e profissional correspondente)
    const reorderParams = [setor];
    let profFilterSql = '';
    if (profEfetivo) {
      reorderParams.push(profEfetivo);
      profFilterSql = ` AND (profissional = $2 OR profissional IS NULL OR profissional = '')`;
    }

    const queueResult = await client.query(
      `SELECT id FROM patients
       WHERE setor = $1 AND status = 'aguardando'${profFilterSql}
       ORDER BY ${SQL_ORDEM_FILA}
       FOR UPDATE`,
      reorderParams
    );

    const ids = queueResult.rows.map(r => r.id);
    const currentIdx = ids.indexOf(parseInt(id));
    if (currentIdx === -1) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado na fila do setor informado' });
    }

    // Remove da posição atual e insere na nova
    ids.splice(currentIdx, 1);
    const targetIdx = Math.min(pos - 1, ids.length);
    ids.splice(targetIdx, 0, parseInt(id));

    // Reatribui sort_order sequencial para toda a fila em lote único
    if (ids.length > 0) {
      const ords = ids.map((_, idx) => idx + 1);
      await client.query(
        `UPDATE patients AS p
         SET sort_order = u.ord, updated_at = CURRENT_TIMESTAMP
         FROM unnest($1::int[], $2::int[]) AS u(id, ord)
         WHERE p.id = u.id AND p.status = 'aguardando'`,
        [ids.map(Number), ords]
      );
    }

    await client.query('COMMIT');
    io.emit('queueUpdate');
    res.json({ message: 'Fila reordenada com sucesso', newOrder: ids });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// Helper compartilhado de auditoria para alterações de rotina na fila (não mistura com log_prioridade)
async function registrarAuditoriaFila(db, req, {
  pacienteId,
  acao,
  setor = null,
  valorAnterior = null,
  valorNovo = null,
  motivo = null,
  rotuloExtra = null
}) {
  try {
    const perfilUsuario = req.session?.role || (isManagerOrAdminAuthorized(req) ? 'admin' : 'staff');
    const usuarioDisp = await obterUsuarioDispositivo(req, db, rotuloExtra || setor || 'Equipe');
    await db.query(
      `INSERT INTO log_auditoria_fila
         (paciente_id, acao, setor, valor_anterior, valor_novo, motivo, perfil_usuario, usuario_dispositivo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        pacienteId || null,
        String(acao || '').slice(0, 50),
        setor ? String(setor).slice(0, 60) : null,
        valorAnterior ? String(valorAnterior).slice(0, 400) : null,
        valorNovo ? String(valorNovo).slice(0, 400) : null,
        motivo ? String(motivo).trim().slice(0, 300) : null,
        String(perfilUsuario).slice(0, 30),
        usuarioDisp
      ]
    );
  } catch (err) {
    console.warn('[auditoria-fila] Aviso ao gravar log:', err.message);
  }
}

// PUT /api/patients/:id/rename — Editar nome do paciente diretamente na fila (Modo Público / equipe autenticada, com sincronização e auditoria)
app.put('/api/patients/:id/rename', async (req, res) => {
  const client = await pool.connect();
  try {
    await garantirColunasEscuta(client);
    const { id } = req.params;
    const novoNomeRaw = req.body?.novoNome;
    if (!req.session && !isManagerOrAdminAuthorized(req)) {
      return res.status(401).json({ error: 'Sessão não autenticada. Faça login novamente.' });
    }
    const nomeLimpo = String(novoNomeRaw || '').replace(/\s+/g, ' ').trim();
    if (nomeLimpo.length < 2 || nomeLimpo.length > 120) {
      return res.status(400).json({ error: 'Informe um nome válido (entre 2 e 120 caracteres).' });
    }

    await client.query('BEGIN');
    const curRes = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (curRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    const pacienteAntes = curRes.rows[0];
    if (pacienteAntes.nome === nomeLimpo) {
      await client.query('COMMIT');
      return res.json({ message: 'Nome mantido sem alterações', patient: pacienteAntes });
    }

    const updRes = await client.query(
      `UPDATE patients SET nome = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *`,
      [id, nomeLimpo]
    );
    const updated = updRes.rows[0];

    // Sincronizar o histórico de chamadas de hoje (para TV/Atendidos), controle de agendamento e prévia sem nome OCR
    await client.query('SAVEPOINT sp_sync_rename');
    try {
      await client.query(
        `UPDATE call_history
         SET nome = $2
         WHERE patient_id = $1
           AND ${SQL_HOJE_RECIFE_RANGE}`,
        [id, nomeLimpo]
      );
      await client.query(
        `UPDATE ctrl_agendamentos SET nome = $2, atualizado_em = CURRENT_TIMESTAMP WHERE patient_id = $1`,
        [id, nomeLimpo]
      );
      await client.query(
        `UPDATE receitas_previas SET paciente_nome_ocr = $2 WHERE patient_id = $1 AND (paciente_nome_ocr IS NULL OR paciente_nome_ocr = $3)`,
        [id, nomeLimpo, pacienteAntes.nome]
      );
    } catch (syncErr) {
      await client.query('ROLLBACK TO SAVEPOINT sp_sync_rename');
      console.warn('[rename] Aviso ao sincronizar tabelas relacionadas:', syncErr.message);
    }

    await registrarAuditoriaFila(client, req, {
      pacienteId: updated.id,
      acao: 'editar_nome',
      setor: updated.setor,
      valorAnterior: pacienteAntes.nome,
      valorNovo: nomeLimpo,
      motivo: req.body?.motivo || null
    });

    await client.query('COMMIT');
    await anexarBuscaAtivaDetalhes([updated], pool);
    await anexarResumoPrevias([updated], pool);
    io.emit('queueUpdate');
    io.emit('acolhimentoUpdate');
    res.json({ message: 'Nome atualizado com sucesso', patient: updated });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// PUT /api/patients/:id/prioridade — Alterar/acrescentar prioridade com paciente já na fila e reordenar automaticamente (Modo Público / equipe autenticada)
app.put('/api/patients/:id/prioridade', async (req, res) => {
  const client = await pool.connect();
  try {
    await garantirColunasEscuta(client);
    const { id } = req.params;
    const {
      prioridade,
      tipo_prioridade,
      idade,
      condicoes_especiais,
      motivo
    } = req.body || {};

    if (!req.session && !isManagerOrAdminAuthorized(req)) {
      return res.status(401).json({ error: 'Sessão não autenticada. Faça login novamente.' });
    }

    await client.query('BEGIN');
    const pRes = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (pRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    const antes = pRes.rows[0];
    if (antes.status === 'atendido' || antes.status === 'desistencia') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Não é possível alterar prioridade de atendimento já finalizado.' });
    }

    const idadeInput = idade !== undefined ? idade : antes.idade;
    const prioInput = prioridade || 'geral';
    const tipoInput = prioInput === 'prioritario' ? (tipo_prioridade || null) : null;
    const condInput = condicoes_especiais !== undefined ? condicoes_especiais : antes.condicoes_especiais;

    const calc = calcularNivelPrioridade(idadeInput, prioInput, tipoInput, condInput);
    if (calc.erro) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: calc.erro });
    }
    const calcOdonto = calcularOrdemPrioridadeOdonto(calc.idade, calc.prioridade, calc.tipo_prioridade, condInput);

    const updRes = await client.query(
      `UPDATE patients
       SET prioridade = $2,
           tipo_prioridade = $3,
           nivel_prioridade = $4,
           ordem_prioridade_odonto = $5,
           idade = $6,
           condicoes_especiais = $7,
           sort_order = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [
        id,
        calcOdonto.prioridade,
        calcOdonto.tipo_prioridade,
        calcOdonto.nivel,
        calcOdonto.ordem_prioridade_odonto,
        calc.idade,
        condInput || null
      ]
    );
    const updated = updRes.rows[0];

    // Reordena a fila do setor imediatamente pela ordem legal (1º a 10º) + Horário Marcado + Chegada
    if (updated.status === 'aguardando') {
      await reordenarFilaSetor(client, updated.setor);
    }

    await client.query('SAVEPOINT sp_sync_prio');
    try {
      await client.query(
        `UPDATE call_history
         SET prioridade = $2, tipo_prioridade = $3
         WHERE patient_id = $1
           AND ${SQL_HOJE_RECIFE_RANGE}`,
        [id, updated.prioridade, updated.tipo_prioridade]
      );
    } catch (_) {
      await client.query('ROLLBACK TO SAVEPOINT sp_sync_prio');
    }

    const descAntes = antes.prioridade === 'prioritario'
      ? `Prioritário (${antes.tipo_prioridade || `Nível ${antes.nivel_prioridade || 2}`})`
      : 'Geral';
    const descNovo = updated.prioridade === 'prioritario'
      ? `Prioritário (${updated.tipo_prioridade || `Nível ${updated.nivel_prioridade || 2}`})`
      : 'Geral';

    await registrarAuditoriaFila(client, req, {
      pacienteId: updated.id,
      acao: 'alterar_prioridade',
      setor: updated.setor,
      valorAnterior: descAntes,
      valorNovo: descNovo,
      motivo: motivo || null
    });

    await client.query('COMMIT');
    const finalRes = await pool.query('SELECT * FROM patients WHERE id = $1', [id]);
    const finalPatient = finalRes.rows[0] || updated;
    await anexarBuscaAtivaDetalhes([finalPatient], pool);
    await anexarResumoPrevias([finalPatient], pool);

    io.emit('queueUpdate');
    io.emit('acolhimentoUpdate');
    res.json({
      message: 'Prioridade atualizada e fila reordenada com sucesso',
      patient: finalPatient
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// PUT /api/patients/:id/exames-coleta — Atualizar exames e tubos de coleta na fila (Téc. Enfermagem / Recepção)
app.put('/api/patients/:id/exames-coleta', async (req, res) => {
  const client = await pool.connect();
  let inTx = false;
  try {
    await garantirColunasEscuta(client);
    const { id } = req.params;
    if (!req.session && !isManagerOrAdminAuthorized(req)) {
      return res.status(401).json({ error: 'Sessão não autenticada.' });
    }
    const normExames = normalizarPayloadExamesColeta(req.body?.exames_coleta ?? req.body);

    await client.query('BEGIN');
    inTx = true;
    const curRes = await client.query(
      'SELECT id, nome, setor, status, exames_coleta FROM patients WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (curRes.rows.length === 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    const antes = curRes.rows[0];
    if (antes.status === 'atendido' || antes.status === 'desistencia') {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(409).json({ error: 'Não é possível alterar exames de atendimento já encerrado.' });
    }

    const upd = await client.query(
      `UPDATE patients SET exames_coleta = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status NOT IN ('atendido', 'desistencia')
       RETURNING *`,
      [id, normExames ? JSON.stringify(normExames) : null]
    );
    const updated = upd.rows[0];
    const resumoAntes = calcularResumoTubosColeta(antes.exames_coleta).resumoCurto || 'Sem tubos';
    const resumoNovo = calcularResumoTubosColeta(normExames).resumoCurto || 'Sem tubos';
    await registrarAuditoriaFila(client, req, {
      pacienteId: updated.id,
      acao: 'atualizar_tubos_coleta',
      setor: updated.setor,
      valorAnterior: resumoAntes,
      valorNovo: resumoNovo
    });
    await client.query('COMMIT');
    inTx = false;
    io.emit('queueUpdate');
    res.json({ message: 'Tubos de coleta atualizados', patient: updated, resumo: calcularResumoTubosColeta(normExames) });
  } catch (error) {
    if (inTx) await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// PUT /api/patients/:id/ausente-temporario — Marca paciente (aguardando ou chamado) como ausente FIXADO até retornar
app.put('/api/patients/:id/ausente-temporario', async (req, res) => {
  const client = await pool.connect();
  try {
    await garantirColunasEscuta(client);
    const { id } = req.params;
    if (!req.session && !isManagerOrAdminAuthorized(req)) {
      return res.status(401).json({ error: 'Sessão não autenticada.' });
    }

    await client.query('BEGIN');
    const pRes = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (pRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    const p = pRes.rows[0];
    if (p.status !== 'chamado' && p.status !== 'aguardando') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Apenas paciente aguardando ou em chamada pode ser marcado como ausente.' });
    }

    const paramsFila = [p.setor, p.id];
    let profFilter = '';
    if (p.profissional && String(p.profissional).trim()) {
      paramsFila.push(String(p.profissional).trim());
      profFilter = ` AND (profissional = $3 OR profissional IS NULL OR profissional = '')`;
    }
    const esperaRes = await client.query(
      `SELECT id FROM patients
       WHERE setor = $1 AND status = 'aguardando' AND COALESCE(ausente_temporario, false) = false AND id <> $2${profFilter}
       ORDER BY ${SQL_ORDEM_FILA}`,
      paramsFila
    );
    const ids = esperaRes.rows.map(r => r.id);

    await client.query(
      `UPDATE patients
       SET status = 'aguardando',
           ausente_temporario = true,
           ausente_desde = CURRENT_TIMESTAMP,
           chamado_em = NULL,
           sort_order = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [p.id]
    );
    if (ids.length > 0) {
      const ords = ids.map((_, idx) => idx + 1);
      await client.query(
        `UPDATE patients AS p
         SET sort_order = u.ord
         FROM unnest($1::int[], $2::int[]) AS u(id, ord)
         WHERE p.id = u.id`,
        [ids.map(Number), ords]
      );
    }

    await registrarAuditoriaFila(client, req, {
      pacienteId: p.id,
      acao: 'ausente_temporario',
      setor: p.setor,
      valorAnterior: p.status,
      valorNovo: 'ausente fixado (aguardando retorno)',
      motivo: req.body?.motivo || 'Paciente ausente temporariamente'
    });

    await client.query('COMMIT');
    const outRes = await pool.query('SELECT * FROM patients WHERE id = $1', [p.id]);
    io.emit('queueUpdate');
    res.json({
      message: `${p.nome} fixado em Ausentes até retornar.`,
      patient: outRes.rows[0]
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// PUT /api/patients/:id/retornar-ausente — Devolve o paciente ausente fixado para o topo da fila ativa ao retornar
app.put('/api/patients/:id/retornar-ausente', async (req, res) => {
  const client = await pool.connect();
  try {
    await garantirColunasEscuta(client);
    const { id } = req.params;
    if (!req.session && !isManagerOrAdminAuthorized(req)) {
      return res.status(401).json({ error: 'Sessão não autenticada.' });
    }

    await client.query('BEGIN');
    const pRes = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (pRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    const p = pRes.rows[0];
    if (p.status === 'atendido' || p.status === 'desistencia') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Atendimento já finalizado.' });
    }

    const paramsFila = [p.setor, p.id];
    let profFilter = '';
    if (p.profissional && String(p.profissional).trim()) {
      paramsFila.push(String(p.profissional).trim());
      profFilter = ` AND (profissional = $3 OR profissional IS NULL OR profissional = '')`;
    }
    const esperaRes = await client.query(
      `SELECT id FROM patients
       WHERE setor = $1 AND status = 'aguardando' AND COALESCE(ausente_temporario, false) = false AND id <> $2${profFilter}
       ORDER BY ${SQL_ORDEM_FILA}`,
      paramsFila
    );
    const ids = esperaRes.rows.map(r => r.id);
    ids.unshift(p.id);

    await client.query(
      `UPDATE patients
       SET status = 'aguardando',
           ausente_temporario = false,
           ausente_desde = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [p.id]
    );
    if (ids.length > 0) {
      const ords = ids.map((_, idx) => idx + 1);
      await client.query(
        `UPDATE patients AS p
         SET sort_order = u.ord
         FROM unnest($1::int[], $2::int[]) AS u(id, ord)
         WHERE p.id = u.id`,
        [ids.map(Number), ords]
      );
    }

    await registrarAuditoriaFila(client, req, {
      pacienteId: p.id,
      acao: 'retorno_ausente',
      setor: p.setor,
      valorAnterior: 'ausente fixado',
      valorNovo: 'aguardando (retornou para 1º da fila ativa)',
      motivo: req.body?.motivo || 'Paciente retornou'
    });

    await client.query('COMMIT');
    const outRes = await pool.query('SELECT * FROM patients WHERE id = $1', [p.id]);
    io.emit('queueUpdate');
    res.json({
      message: `${p.nome} retornou para o topo da fila!`,
      patient: outRes.rows[0]
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// GET /api/admin/auditoria-fila — Consultar logs de alterações na fila (Gerente / Admin)
app.get('/api/admin/auditoria-fila', requireManagerOrAdmin, async (req, res) => {
  try {
    await garantirColunasEscuta(pool);
    const limit = Math.max(1, Math.min(200, parseInt(req.query?.limit, 10) || 100));
    const r = await pool.query(
      `SELECT l.*, p.nome AS paciente_nome_atual
       FROM log_auditoria_fila l
       LEFT JOIN patients p ON p.id = l.paciente_id
       ORDER BY l.created_at DESC
       LIMIT $1`,
      [limit]
    );
    res.json(r.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/patients/:id/transfer — Transferir paciente para outro setor (requer senha admin)
app.put('/api/patients/:id/transfer', async (req, res) => {
  const client = await pool.connect();
  try {
    await garantirColunasEscuta(client);
    const { id } = req.params;
    const {
      novoSetor,
      novoTipoAtendimento,
      novoProfissional,
      observacao_segunda_escuta,
      is_intercorrencia_acolhimento,
      horario_marcado,
      exames_coleta,
      senha
    } = req.body;

    if (!req.session && !isValidAdminPass(senha)) {
      return res.status(403).json({ error: 'Sessão inválida ou senha administrativa incorreta' });
    }
    if (!novoSetor || !SETORES.includes(novoSetor)) {
      return res.status(400).json({ error: 'Setor de destino inválido' });
    }

    await client.query('BEGIN');

    // Busca o paciente atual antes de mover (para log de histórico)
    const pResult = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (pResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    const patientAntes = pResult.rows[0];
    if (patientAntes.status === 'atendido' || patientAntes.status === 'desistencia') {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente já finalizado' });
    }

    const novoHorario = new Date().toLocaleTimeString('pt-BR', {
      timeZone: 'America/Recife', hour: '2-digit', minute: '2-digit'
    });
    const estadoAcol = resolverEstadoTransferenciaAcolhimento(
      patientAntes,
      novoSetor,
      is_intercorrencia_acolhimento
    );
    const isIntercFinal = estadoAcol.isIntercFinal;
    const tipo = estadoAcol.indoParaAcolhimento
      ? (novoTipoAtendimento || null)
      : (novoTipoAtendimento || (estadoAcol.veioDoAcolhimento ? 'Intercorrência (Acolhimento)' : null));
    const prof = estadoAcol.indoParaAcolhimento
      ? null
      : inferirProfissionalPorEquipe(novoSetor, patientAntes.equipe_paciente, novoProfissional);
    const motivo1Preservado = (patientAntes.motivo_primeira_escuta && String(patientAntes.motivo_primeira_escuta).trim())
      || (patientAntes.queixa && String(patientAntes.queixa).trim())
      || null;
    const obs2Preservada = (observacao_segunda_escuta && String(observacao_segunda_escuta).trim())
      ? String(observacao_segunda_escuta).trim()
      : (patientAntes.observacao_segunda_escuta || null);
    const novaEtapaFluxo = estadoAcol.novaEtapaFluxo;
    const origemTransf = patientAntes.setor === 'Acolhimento' && patientAntes.etapa_fluxo === 'segunda_escuta'
      ? '2ª Escuta (Acolhimento)'
      : patientAntes.setor;

    // Preservar ou elevar prioridade do paciente ao transferir (regra 1 a 10 para todos os setores)
    let prioInfo = preservarOuElevarPrioridade(patientAntes);
    const horarioMarcadoTransfer = SETORES_HORARIO_MARCADO.includes(novoSetor)
      ? (horario_marcado !== undefined ? normalizarHorarioMarcado(horario_marcado) : (patientAntes.horario_marcado || null))
      : null;
    const calcOd = calcularOrdemPrioridadeOdonto(
      patientAntes.idade,
      prioInfo.prioridade,
      prioInfo.tipo_prioridade,
      patientAntes.condicoes_especiais
    );
    prioInfo = {
      prioridade: calcOd.prioridade,
      nivel_prioridade: calcOd.nivel,
      tipo_prioridade: calcOd.tipo_prioridade
    };
    const ordemOdontoTransfer = calcOd.ordem_prioridade_odonto;
    const novoSortOrder = null;
    const examesColetaTransfer = exames_coleta !== undefined
      ? normalizarPayloadExamesColeta(exames_coleta)
      : undefined;

    if (patientAntes.status === 'chamado') {
      await fecharAtendimentoAnteriorNoHistorico(client, [Number(id)]);
    }

    const result = await client.query(
      `UPDATE patients
       SET setor = $2,
           setor_destino = $3,
           sort_order = $4,
           horario = $5,
           tipo_atendimento = $6,
           profissional = $7,
           profissional_destino = $8,
           origem_transferencia = $9,
           etapa_fluxo = $10,
           is_intercorrencia_acolhimento = $11,
           motivo_primeira_escuta = COALESCE($12::text, motivo_primeira_escuta),
           queixa = COALESCE($13::text, queixa),
           observacao_segunda_escuta = COALESCE($14::text, observacao_segunda_escuta),
           prioridade = $15,
           nivel_prioridade = $16,
           tipo_prioridade = COALESCE($17::text, tipo_prioridade),
           horario_marcado = $18,
           ordem_prioridade_odonto = $19,
           acs_responsavel = CASE WHEN $20 THEN NULL ELSE acs_responsavel END,
           inicio_etapa = CASE WHEN $20 THEN NULL ELSE inicio_etapa END,
           tipo_profissional_destino = CASE WHEN $20 THEN NULL ELSE tipo_profissional_destino END,
           exames_coleta = CASE WHEN $21::boolean THEN $22::jsonb ELSE exames_coleta END,
           status = 'aguardando',
           ausente_temporario = false,
           ausente_desde = NULL,
           chamado_em = NULL,
           created_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [
        id,
        novoSetor,
        novoSetor,
        novoSortOrder,
        novoHorario,
        tipo,
        prof,
        prof,
        origemTransf,
        novaEtapaFluxo,
        isIntercFinal,
        motivo1Preservado,
        motivo1Preservado,
        obs2Preservada,
        prioInfo.prioridade,
        prioInfo.nivel_prioridade,
        prioInfo.tipo_prioridade,
        horarioMarcadoTransfer,
        ordemOdontoTransfer,
        estadoAcol.limparCamposAcolhimento,
        examesColetaTransfer !== undefined,
        examesColetaTransfer ? JSON.stringify(examesColetaTransfer) : null
      ]
    );
    const patient = result.rows[0];

    // ===== EXCEÇÃO: Regulação ⇄ Farmácia entra na 3ª POSIÇÃO da fila de destino =====
    // (relacionada ao botão "Chamar 3 Próximos"). Só fixa a posição dos 2 primeiros e do encaminhado;
    // os demais pacientes mantêm exatamente a ordem relativa que já tinham.
    let posicaoAplicada = null;
    if (isParRegulacaoFarmacia(patientAntes.setor, novoSetor)) {
      const filaDestino = await client.query(
        `SELECT id, sort_order FROM patients
         WHERE setor = $1 AND status = 'aguardando' AND id <> $2
         ORDER BY ${SQL_ORDEM_FILA}`,
        [novoSetor, patient.id]
      );
      const lista = filaDestino.rows.map(r => ({ id: r.id, sort_order: r.sort_order }));
      const insertIdx = Math.min(2, lista.length);
      lista.splice(insertIdx, 0, { id: patient.id, sort_order: null, encaminhado: true });
      for (let i = 0; i < lista.length; i++) {
        const item = lista[i];
        // Os itens até o encaminhado (inclusive) recebem posição fixa; depois dele, apenas quem já tinha
        // posição manual é renumerado (para não colidir), o restante continua dinâmico (NULL).
        if (i <= insertIdx || item.sort_order !== null) {
          await client.query(
            'UPDATE patients SET sort_order = $1 WHERE id = $2',
            [i + 1, item.id]
          );
        }
      }
      posicaoAplicada = insertIdx + 1;
      patient.sort_order = posicaoAplicada;
    } else {
      await reordenarFilaSetor(client, novoSetor);
    }

    // Registrar no histórico de chamadas (log de transferência)
    const horarioLog = new Date().toLocaleTimeString('pt-BR', {
      timeZone: 'America/Recife', hour: '2-digit', minute: '2-digit'
    });

    await client.query('SAVEPOINT sp_transfer_hist');
    try {
      await client.query(
        `INSERT INTO call_history
           (patient_id, nome, setor, medico, horario_chamada, profissional, prioridade, tipo_prioridade,
            equipe_paciente, motivo_primeira_escuta, observacao_segunda_escuta, is_intercorrencia_acolhimento)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          patient.id,
          patient.nome,
          patientAntes.setor, // Origem
          prof || null,       // Se houver um profissional destino específico
          horarioLog,
          `➡️ Encaminhado p/ ${novoSetor}${prof ? ' (' + prof + ')' : ''}`, // Aparece na coluna Profissional no PDF
          patient.prioridade || 'geral',
          patient.tipo_prioridade || null,
          patient.equipe_paciente || null,
          motivo1Preservado,
          obs2Preservada,
          isIntercFinal
        ]
      );
    } catch (histErr) {
      await client.query('ROLLBACK TO SAVEPOINT sp_transfer_hist');
      console.warn('[transfer] Aviso ao gravar call_history:', histErr.message);
    }

    await client.query('COMMIT');
    await anexarBuscaAtivaDetalhes([patient], pool);
    io.emit('queueUpdate');
    io.emit('acolhimentoUpdate');
    res.json({
      message: posicaoAplicada
        ? `Paciente transferido para ${novoSetor} na ${posicaoAplicada}ª posição`
        : `Paciente transferido para ${novoSetor}`,
      patient,
      posicao_aplicada: posicaoAplicada
    });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// ====== FIM MELHORIA G ======

// Remove patient (desistência) – Modo Público (equipe autenticada, transacional com FOR UPDATE e guarda de status)
app.post('/api/remove-patient', async (req, res) => {
  const client = await pool.connect();
  let inTx = false;
  try {
    const { id } = req.body;

    if (!req.session && !isManagerOrAdminAuthorized(req)) {
      return res.status(401).json({ error: 'Sessão não autenticada. Faça login novamente.' });
    }

    if (!id) {
      return res.status(400).json({ error: 'ID do paciente é obrigatório' });
    }

    await client.query('BEGIN');
    inTx = true;

    const curRes = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (curRes.rows.length === 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    const antes = curRes.rows[0];

    if (antes.status === 'atendido') {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(409).json({ error: 'Não é possível marcar desistência: este paciente já foi atendido.' });
    }
    if (antes.status === 'desistencia') {
      await client.query('ROLLBACK');
      inTx = false;
      return res.json({ message: 'Paciente já registrado como desistência', patient: antes, idempotent: true });
    }

    if (antes.status === 'chamado') {
      await fecharAtendimentoAnteriorNoHistorico(client, [Number(id)]);
    }

    const result = await client.query(
      `UPDATE patients
       SET status = 'desistencia',
           ausente_temporario = false,
           ausente_desde = NULL,
           finalizado_em = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status NOT IN ('atendido', 'desistencia')
       RETURNING *`,
      [id]
    );
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(409).json({ error: 'Paciente teve o status alterado em outro computador.' });
    }

    const pacRem = result.rows[0];
    await registrarAuditoriaFila(client, req, {
      pacienteId: pacRem.id,
      acao: 'DESISTENCIA',
      setor: pacRem.setor,
      valorAnterior: `${antes.nome} (${antes.status})`,
      valorNovo: 'desistencia'
    });

    await client.query('COMMIT');
    inTx = false;
    io.emit('queueUpdate');
    res.json({ message: 'Paciente removido com sucesso', patient: pacRem });
  } catch (error) {
    if (inTx) await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// Get call history (today only - authenticated staff)
app.get('/api/history', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM call_history
       WHERE ${SQL_HOJE_RECIFE_RANGE}
       ORDER BY created_at DESC, id DESC`
    );
    responderJsonComEtag(req, res, (result.rows || []).map(omitirDocumentosPii));
  } catch (error) {
    responderErroInterno(res, 'GET /api/history', error);
  }
});

// Get TV panel history (public sanitized projection — no CPF, CNS, queixa, or clinical fields)
app.get('/api/tv/history', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, nome, setor, horario_chamada, medico, (prioridade = 'prioritario') AS eh_prioritario, consultorio, profissional, created_at
       FROM call_history
       WHERE ${SQL_HOJE_RECIFE_RANGE}
         AND COALESCE(profissional, '') NOT LIKE '➡️ Encaminhado%'
       ORDER BY created_at DESC, id DESC
       LIMIT 30`
    );
    responderJsonComEtag(req, res, (result.rows || []).map(omitirDocumentosPii));
  } catch (error) {
    responderErroInterno(res, 'GET /api/tv/history', error);
  }
});

// Get filtered history (for reports)
app.get('/api/history/filtered', async (req, res) => {
  try {
    const { data, dataInicio, dataFim, setor, profissional } = req.query;
    const inicio = String(dataInicio || data || '').trim();
    const fim = String(dataFim || data || '').trim();
    let query = `SELECT * FROM call_history WHERE ${SQL_ONLY_REAL_ATTEND}`;
    const params = [];
    let idx = 1;

    if (inicio) {
      query += ` AND created_at >= ($${idx}::timestamp AT TIME ZONE 'America/Recife')`;
      params.push(`${inicio} 00:00:00`);
      idx++;
    }

    if (fim) {
      query += ` AND created_at < (($${idx}::date + 1)::timestamp AT TIME ZONE 'America/Recife')`;
      params.push(fim);
      idx++;
    }

    if (setor && setor !== 'all') {
      query += ` AND setor = $${idx}`;
      params.push(setor);
      idx++;
    }

    if (profissional && profissional !== 'all') {
      if (profissional === 'Vivi') {
        query += ` AND (profissional = $${idx} OR medico = $${idx} OR (COALESCE(profissional, '') = '' AND setor ILIKE '%Regula%'))`;
      } else if (profissional === 'Leandra') {
        query += ` AND (profissional = $${idx} OR medico = $${idx} OR (COALESCE(profissional, '') = '' AND setor ILIKE '%Farm%'))`;
      } else {
        query += ` AND (profissional = $${idx} OR medico = $${idx})`;
      }
      params.push(profissional);
      idx++;
    }

    query += " ORDER BY created_at DESC, id DESC LIMIT 1500";

    const result = await pool.query(query, params);
    const enriched = result.rows.map(r => {
      if (!r.profissional && !r.medico) {
        const s = String(r.setor || '').toLowerCase();
        if (s.includes('regula')) return { ...r, profissional: 'Vivi' };
        if (s.includes('farm')) return { ...r, profissional: 'Leandra' };
      }
      return r;
    });
    res.json(deduplicarAtendimentosPorDiaSetor(enriched));
  } catch (error) {
    responderErroInterno(res, 'GET /api/history/filtered', error);
  }
});

// Get monthly report
app.get('/api/history/monthly', async (req, res) => {
  try {
    const { mes, ano } = req.query;
    const month = parseInt(mes) || new Date().getMonth() + 1;
    const year = parseInt(ano) || new Date().getFullYear();
    const padMes = String(Math.max(1, Math.min(12, month))).padStart(2, '0');
    const inicioMesStr = `${year}-${padMes}-01 00:00:00`;
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    const fimMesStr = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01 00:00:00`;

    const result = await pool.query(
      `SELECT * FROM call_history
       WHERE created_at >= ($1::timestamp AT TIME ZONE 'America/Recife')
         AND created_at < ($2::timestamp AT TIME ZONE 'America/Recife')
         AND ${SQL_ONLY_REAL_ATTEND}
       ORDER BY created_at DESC`,
      [inicioMesStr, fimMesStr]
    );
    
    const seenMonthly = new Set();
    const records = [];
    for (const r of result.rows) {
      if (isRegistroRechamadaOuEncaminhamento(r)) continue;
      const day = new Date(r.created_at).toLocaleDateString('pt-BR', { timeZone: 'America/Recife' });
      const pKey = r.patient_id ? `id:${r.patient_id}` : `n:${String(r.nome || '').trim().toLowerCase()}`;
      const uniq = `${day}|${r.setor || ''}|${pKey}`;
      if (seenMonthly.has(uniq)) continue;
      seenMonthly.add(uniq);
      records.push(r);
    }
    const bySetor = {};
    const byProfissional = {};
    const byDay = {};
    
    records.forEach(r => {
      bySetor[r.setor] = (bySetor[r.setor] || 0) + 1;
      let prof = r.profissional || r.medico;
      if (!prof || prof === 'Não especificado') {
        if (r.setor && r.setor.toLowerCase().includes('regula')) prof = 'Vivi';
        else if (r.setor && r.setor.toLowerCase().includes('farm')) prof = 'Leandra';
        else prof = 'Não especificado';
      }
      byProfissional[prof] = (byProfissional[prof] || 0) + 1;
      const day = new Date(r.created_at).toLocaleDateString('pt-BR', { timeZone: 'America/Recife' });
      byDay[day] = (byDay[day] || 0) + 1;
    });
    
    res.json({ total: records.length, bySetor, byProfissional, byDay, records });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get attended patients list (today only, 1 por paciente+setor, sem duplicar rechamada)
app.get('/api/attended', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM (
         SELECT DISTINCT ON (setor, ${SQL_PATIENT_KEY}) *
         FROM call_history
         WHERE ${SQL_HOJE_RECIFE_RANGE}
           AND ${SQL_ONLY_REAL_ATTEND}
         ORDER BY setor, ${SQL_PATIENT_KEY}, created_at DESC
       ) dedup
       ORDER BY created_at DESC`
    );
    res.json(result.rows);
  } catch (error) {
    responderErroInterno(res, 'GET /api/attended', error);
  }
});

// Get current calling (consulta única consolidada para TV e polling principal)
app.get('/api/current-calling', async (req, res) => {
  try {
    const current = {};
    SETORES.forEach(s => { current[s] = null; });

    const r = await pool.query(
      `WITH chamando_salas AS (
         SELECT DISTINCT ON (setor, COALESCE(NULLIF(TRIM(consultorio), ''), NULLIF(TRIM(profissional), ''), NULLIF(TRIM(medico), ''), id::text))
           id, nome, setor, (prioridade = 'prioritario' OR COALESCE(nivel_prioridade, 3) IN (1, 2)) AS eh_prioritario,
           horario, status, medico, consultorio, profissional, etapa_fluxo, created_at, updated_at
         FROM patients
         WHERE setor = ANY($1::text[]) AND status = 'chamado'
         ORDER BY setor, COALESCE(NULLIF(TRIM(consultorio), ''), NULLIF(TRIM(profissional), ''), NULLIF(TRIM(medico), ''), id::text), updated_at DESC NULLS LAST, id DESC
       ),
       chamando AS (
         SELECT * FROM chamando_salas
         ORDER BY updated_at DESC NULLS LAST, id DESC
         LIMIT 12
       ),
       atend AS (
         SELECT COUNT(DISTINCT ${SQL_PATIENT_KEY} || '|' || setor)::int AS cnt
         FROM call_history
         WHERE ${SQL_HOJE_RECIFE_RANGE}
           AND ${SQL_ONLY_REAL_ATTEND}
       ),
       desist AS (
         SELECT COUNT(*)::int AS cnt
         FROM patients
         WHERE status = 'desistencia'
           AND ${SQL_HOJE_RECIFE_RANGE}
       ),
       pausa AS (
         SELECT valor FROM configuracoes WHERE chave = 'sistema_pausado' LIMIT 1
       ),
       silencio AS (
         SELECT valor FROM configuracoes WHERE chave = 'aviso_silencio_ultimo' LIMIT 1
       )
       SELECT
         COALESCE((SELECT json_agg(chamando) FROM chamando), '[]'::json) AS chamando_rows,
         (SELECT cnt FROM atend) AS total_atendidos,
         (SELECT cnt FROM desist) AS total_desistencias,
         (SELECT valor FROM pausa) AS pausa_raw,
         (SELECT valor FROM silencio) AS silencio_raw`,
      [SETORES]
    );

    const row = r.rows[0] || {};
    const chamandoRows = Array.isArray(row.chamando_rows) ? row.chamando_rows : [];
    for (const p of chamandoRows) {
      if (p && p.setor && Object.prototype.hasOwnProperty.call(current, p.setor) && !current[p.setor]) {
        current[p.setor] = p;
      }
    }
    const pausaStatus = parseStatusPausaRaw(row.pausa_raw || '');
    let avisoSilencio = null;
    try {
      if (row.silencio_raw) {
        const parsedSil = JSON.parse(row.silencio_raw);
        const sid = Number(parsedSil?.id) || 0;
        const ts = Number(parsedSil?.ts) || 0;
        const ageMs = ts > 0 ? Math.max(0, Date.now() - ts) : 0;
        if (sid > 0 && ts > 0 && ageMs <= 60000) {
          avisoSilencio = {
            id: sid,
            token: parsedSil.token || '__AVISO_SILENCIO__',
            ts,
            ageMs
          };
        }
      }
    } catch (_) {}

    responderJsonComEtag(req, res, {
      current,
      chamandoAtivos: chamandoRows,
      totalAtendidos: parseInt(row.total_atendidos, 10) || 0,
      totalDesistencias: parseInt(row.total_desistencias, 10) || 0,
      sistemaPausado: pausaStatus.pausado,
      pausaMotivo: pausaStatus.motivo,
      avisoSilencio
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ====== DASHBOARD METRICS ======
app.get('/api/dashboard/metrics', requireManagerOrAdmin, async (req, res) => {
  try {
    const { data } = req.query;
    const hojeRecife = getDataHojeRecife();
    const dataEfetiva = (data && String(data).trim()) || hojeRecife;
    const isToday = dataEfetiva === hojeRecife;
    const dateQuery = `$1::date`;
    const params = [dataEfetiva];

    // Attended today by sector (sem duplicar rechamada nem transferência)
    const attendedResult = await pool.query(
      `SELECT COUNT(DISTINCT ${SQL_PATIENT_KEY}) as total, setor FROM call_history WHERE ${sqlDiaRecifeRange('created_at', dateQuery)} AND ${SQL_ONLY_REAL_ATTEND} GROUP BY setor`,
      params
    );

    // Desistencias today
    const desistResult = await pool.query(
      `SELECT COUNT(*) as total FROM patients WHERE status = 'desistencia' AND ${sqlDiaRecifeRange('updated_at', dateQuery)}`,
      params
    );

    // Currently waiting & bottleneck (somente para o dia atual)
    const waitingResult = isToday
      ? await pool.query(`SELECT COUNT(*) as total, setor FROM patients WHERE status = 'aguardando' GROUP BY setor`)
      : { rows: [] };

    // Average wait time by sector
    const avgWaitResult = await pool.query(
      `SELECT ch.setor,
              AVG(EXTRACT(EPOCH FROM (ch.created_at - p.created_at)) / 60) as avg_minutes
       FROM call_history ch
       JOIN patients p ON ch.patient_id = p.id
       WHERE ${sqlDiaRecifeRange('ch.created_at', dateQuery)}
         AND ${SQL_ONLY_REAL_ATTEND_CH}
       GROUP BY ch.setor`,
      params
    );

    // Bottleneck (waiting > 30 min) — somente para o dia atual
    const bottleneckResult = isToday
      ? await pool.query(
          `SELECT COUNT(*) as total, setor FROM patients
           WHERE status = 'aguardando'
           AND created_at < (NOW() - INTERVAL '30 minutes')
           GROUP BY setor`
        )
      : { rows: [] };

    // Atendidos por turno (manhã < 12h, tarde >= 12h)
    const turnoManhaResult = await pool.query(
      `SELECT COUNT(DISTINCT ${SQL_PATIENT_KEY} || '|' || setor) as total FROM call_history
       WHERE ${sqlTurnoDiaRecifeRange('created_at', 'manha', dateQuery)}
       AND ${SQL_ONLY_REAL_ATTEND}`,
      params
    );
    const turnoTardeResult = await pool.query(
      `SELECT COUNT(DISTINCT ${SQL_PATIENT_KEY} || '|' || setor) as total FROM call_history
       WHERE ${sqlTurnoDiaRecifeRange('created_at', 'tarde', dateQuery)}
       AND ${SQL_ONLY_REAL_ATTEND}`,
      params
    );

    // Responsáveis de setores de apoio (Vivi -> Regulação, Leandra -> Farmácia)
    let responsaveisRows = [];
    try {
      const responsaveisResult = await pool.query(
        'SELECT nome, setor, cargo FROM responsaveis_setor WHERE ativo = true ORDER BY setor ASC, nome ASC'
      );
      if (responsaveisResult.rows.length === 0) {
        await pool.query(`
          INSERT INTO responsaveis_setor (nome, setor, cargo) VALUES
          ('Vivi', 'Regulação', 'Responsável pela Regulação'),
          ('Leandra', 'Farmácia', 'Responsável pela Farmácia')
          ON CONFLICT (nome, setor) DO NOTHING
        `);
        const recheck = await pool.query('SELECT nome, setor, cargo FROM responsaveis_setor WHERE ativo = true ORDER BY setor ASC, nome ASC');
        responsaveisRows = recheck.rows.length > 0 ? recheck.rows : [
          { nome: 'Vivi', setor: 'Regulação', cargo: 'Responsável pela Regulação' },
          { nome: 'Leandra', setor: 'Farmácia', cargo: 'Responsável pela Farmácia' }
        ];
      } else {
        responsaveisRows = responsaveisResult.rows;
      }
    } catch (e) {
      responsaveisRows = [
        { nome: 'Vivi', setor: 'Regulação', cargo: 'Responsável pela Regulação' },
        { nome: 'Leandra', setor: 'Farmácia', cargo: 'Responsável pela Farmácia' }
      ];
    }

    // Atendimentos por profissional no dia (com mapeamento automático de responsáveis)
    let porProfRows = [];
    try {
      const porProfResult = await pool.query(
        `SELECT 
           CASE 
             WHEN NULLIF(TRIM(COALESCE(c.profissional, c.medico, '')), '') IS NOT NULL 
                  AND TRIM(COALESCE(c.profissional, c.medico, '')) <> 'Não especificado'
               THEN TRIM(COALESCE(c.profissional, c.medico))
             WHEN c.setor ILIKE '%Regula%' THEN 'Vivi'
             WHEN c.setor ILIKE '%Farm%' THEN 'Leandra'
             ELSE 'Não especificado'
           END as profissional,
           c.setor,
           COUNT(DISTINCT ${SQL_PATIENT_KEY_C}) as total
         FROM call_history c
         WHERE ${sqlDiaRecifeRange('c.created_at', dateQuery)}
           AND ${SQL_ONLY_REAL_ATTEND_C}
         GROUP BY 
           CASE 
             WHEN NULLIF(TRIM(COALESCE(c.profissional, c.medico, '')), '') IS NOT NULL 
                  AND TRIM(COALESCE(c.profissional, c.medico, '')) <> 'Não especificado'
               THEN TRIM(COALESCE(c.profissional, c.medico))
             WHEN c.setor ILIKE '%Regula%' THEN 'Vivi'
             WHEN c.setor ILIKE '%Farm%' THEN 'Leandra'
             ELSE 'Não especificado'
           END,
           c.setor
         ORDER BY total DESC`,
        params
      );
      porProfRows = porProfResult.rows;
    } catch (e) {
      console.warn('Erro em porProf no metrics:', e.message);
    }

    const totalAttended = attendedResult.rows.reduce((sum, r) => sum + parseInt(r.total, 10), 0);
    const totalDesist = parseInt(desistResult.rows[0]?.total || 0, 10);
    const dropoutRate = totalAttended + totalDesist > 0
      ? ((totalDesist / (totalAttended + totalDesist)) * 100).toFixed(1)
      : '0.0';

    res.json({
      data: dataEfetiva,
      isToday,
      attendedBySetor: attendedResult.rows,
      totalAttended,
      totalDesist,
      dropoutRate,
      waitingBySetor: waitingResult.rows,
      avgWaitBySetor: avgWaitResult.rows,
      bottleneckBySetor: bottleneckResult.rows,
      attendedManha: parseInt(turnoManhaResult.rows[0]?.total || 0, 10),
      attendedTarde: parseInt(turnoTardeResult.rows[0]?.total || 0, 10),
      responsaveisSetor: responsaveisRows,
      porProfissional: porProfRows
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Dashboard hourly data
app.get('/api/dashboard/hourly', requireManagerOrAdmin, async (req, res) => {
  try {
    const { data } = req.query;
    const dataEfetiva = (data && String(data).trim()) || getDataHojeRecife();
    const dateQuery = `$1::date`;
    const params = [dataEfetiva];

    const entriesResult = await pool.query(
      `SELECT EXTRACT(HOUR FROM created_at AT TIME ZONE 'America/Recife') as hour, COUNT(*) as total
       FROM patients WHERE ${sqlDiaRecifeRange('created_at', dateQuery)}
       GROUP BY hour
       ORDER BY hour`,
      params
    );

    const callsResult = await pool.query(
      `SELECT EXTRACT(HOUR FROM created_at AT TIME ZONE 'America/Recife') as hour, COUNT(DISTINCT ${SQL_PATIENT_KEY} || '|' || setor) as total
       FROM call_history WHERE ${sqlDiaRecifeRange('created_at', dateQuery)} AND ${SQL_ONLY_REAL_ATTEND}
       GROUP BY hour
       ORDER BY hour`,
      params
    );

    const desistResult = await pool.query(
      `SELECT EXTRACT(HOUR FROM updated_at AT TIME ZONE 'America/Recife') as hour, COUNT(*) as total
       FROM patients WHERE status = 'desistencia' AND ${sqlDiaRecifeRange('updated_at', dateQuery)}
       GROUP BY hour
       ORDER BY hour`,
      params
    );

    res.json({
      entries: entriesResult.rows,
      calls: callsResult.rows,
      desistencias: desistResult.rows
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Resumo operacional privado: Devoluções SISREG + Sala de Agendamento + Dispositivos Online (dispositivos só para admin)
app.get('/api/dashboard/resumo-operacional', requireManagerOrAdmin, async (req, res) => {
  try {
    const dataFiltro = (req.query.data && String(req.query.data).trim()) || getDataHojeRecife();

    let sisreg = {
      total: 0,
      pendentes: 0,
      respondidas: 0,
      corrigidas: 0,
      vencidas: 0,
      total_anexos: 0,
      total_bytes: 0,
      por_setor: []
    };
    try {
      const [sisRes, sisSetorRes] = await Promise.all([
        pool.query(`
          SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE COALESCE(status, 'pendente') = 'pendente')::int AS pendentes,
            COUNT(*) FILTER (WHERE status = 'respondida')::int AS respondidas,
            COUNT(*) FILTER (WHERE status = 'corrigida')::int AS corrigidas,
            COUNT(*) FILTER (WHERE COALESCE(status, 'pendente') IN ('pendente', 'respondida') AND prazo_em IS NOT NULL AND prazo_em < CURRENT_TIMESTAMP)::int AS vencidas,
            COUNT(*) FILTER (WHERE anexo_base64 IS NOT NULL)::int AS total_anexos,
            COALESCE(SUM(COALESCE(anexo_bytes, 0)), 0)::bigint AS total_bytes
          FROM regulacao_devolucoes
        `),
        pool.query(`
          SELECT
            COALESCE(NULLIF(TRIM(setor_destino), ''), 'Médico') AS setor,
            COUNT(*) FILTER (WHERE COALESCE(status, 'pendente') = 'pendente')::int AS pendentes,
            COUNT(*) FILTER (WHERE status = 'respondida')::int AS respondidas,
            COUNT(*) FILTER (WHERE status = 'corrigida')::int AS corrigidas,
            COUNT(*) FILTER (WHERE COALESCE(status, 'pendente') IN ('pendente', 'respondida') AND prazo_em IS NOT NULL AND prazo_em < CURRENT_TIMESTAMP)::int AS vencidas
          FROM regulacao_devolucoes
          GROUP BY COALESCE(NULLIF(TRIM(setor_destino), ''), 'Médico')
          ORDER BY (COUNT(*) FILTER (WHERE COALESCE(status, 'pendente') = 'pendente') + COUNT(*) FILTER (WHERE status = 'respondida')) DESC, setor ASC
        `)
      ]);
      if (sisRes.rows[0]) {
        sisreg = {
          ...sisreg,
          ...sisRes.rows[0],
          total_bytes: Number(sisRes.rows[0].total_bytes || 0),
          por_setor: sisSetorRes.rows || []
        };
      }
    } catch (_) {}

    let agendamento = { total: 0, agendados: 0, pendentes: 0, consultas: 0, coletas: 0 };
    try {
      const agRes = await pool.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status = 'agendado')::int AS agendados,
           COUNT(*) FILTER (WHERE COALESCE(status, 'pendente') <> 'agendado')::int AS pendentes,
           COUNT(*) FILTER (WHERE COALESCE(motivo, '') ILIKE '%consulta%')::int AS consultas,
           COUNT(*) FILTER (WHERE COALESCE(motivo, '') ILIKE '%coleta%')::int AS coletas
         FROM ctrl_agendamentos
         WHERE ${sqlDiaRecifeRange('criado_em', '$1::date')}`,
        [dataFiltro]
      );
      if (agRes.rows[0]) agendamento = agRes.rows[0];
    } catch (_) {}

    let dispositivos = null;
    if (isAdminAuthorized(req)) {
      dispositivos = {
        total: 0,
        online: 0,
        com_nome: 0,
        sem_nome: 0,
        bloqueados: 0,
        bloquear_sem_nome: false,
        lista: []
      };
      try {
        const [dispSumRes, dispCfgRes, dispListRes] = await Promise.all([
          pool.query(`
            SELECT
              COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE ultimo_acesso >= (CURRENT_TIMESTAMP - INTERVAL '2 minutes'))::int AS online,
              COUNT(*) FILTER (WHERE nome IS NOT NULL AND TRIM(nome) <> '' AND LOWER(TRIM(nome)) <> 'sem nome')::int AS com_nome,
              COUNT(*) FILTER (WHERE nome IS NULL OR TRIM(nome) = '' OR LOWER(TRIM(nome)) = 'sem nome')::int AS sem_nome,
              COUNT(*) FILTER (WHERE ativo = false)::int AS bloqueados
            FROM dispositivos
          `),
          pool.query(`SELECT valor FROM configuracoes WHERE chave = 'bloquear_dispositivos_sem_nome'`),
          pool.query(`
            SELECT
              id, nome, setor, ultimo_ip, ultimo_acesso, ativo,
              (ultimo_acesso >= (CURRENT_TIMESTAMP - INTERVAL '2 minutes')) AS online,
              (nome IS NULL OR TRIM(nome) = '' OR LOWER(TRIM(nome)) = 'sem nome') AS sem_nome
            FROM dispositivos
            ORDER BY (ultimo_acesso >= (CURRENT_TIMESTAMP - INTERVAL '2 minutes')) DESC NULLS LAST, ultimo_acesso DESC NULLS LAST
            LIMIT 50
          `)
        ]);
        if (dispSumRes.rows[0]) {
          dispositivos = {
            ...dispSumRes.rows[0],
            bloquear_sem_nome: dispCfgRes.rows[0]?.valor === 'true',
            lista: dispListRes.rows || []
          };
        }
      } catch (_) {}
    }

    res.json({
      data: dataFiltro,
      sisreg,
      agendamento,
      dispositivos
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Reset database (requires admin password) – full daily reset (transactional)
app.post('/api/reset', async (req, res) => {
  const { senha } = req.body || {};

  if (!isValidAdminPass(senha)) {
    return res.status(403).json({ error: 'Senha administrativa incorreta' });
  }

  let client = null;
  let inTx = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    inTx = true;

    // Full daily reset: clear active queue, today's call history, and chat without restarting ID sequences
    await client.query('DELETE FROM patients');
    await client.query('SAVEPOINT sp_reset_receitas');
    try {
      await client.query(
        `DELETE FROM receitas_previas
         WHERE NOT ${SQL_EH_ENCAMINHAMENTO_PREVIA}
            OR COALESCE(updated_at, created_at) < (CURRENT_TIMESTAMP - INTERVAL '7 days')`
      );
      await client.query('RELEASE SAVEPOINT sp_reset_receitas');
    } catch (_) {
      await client.query('ROLLBACK TO SAVEPOINT sp_reset_receitas');
      await client.query('RELEASE SAVEPOINT sp_reset_receitas').catch(() => {});
    }

    await client.query(
      `DELETE FROM call_history
       WHERE ${SQL_HOJE_RECIFE_RANGE}`
    );
    await client.query('DELETE FROM chat_messages');
    await client.query('DELETE FROM chat_channels');
    await client.query('DELETE FROM chat_leituras');

    // Limpar apenas checklist pendente criado hoje (America/Recife), preservando agendados e meses futuros
    await client.query(
      `DELETE FROM ctrl_agendamentos
       WHERE criado_em >= (date_trunc('day', NOW() AT TIME ZONE 'America/Recife') AT TIME ZONE 'America/Recife')
         AND criado_em < ((date_trunc('day', NOW() AT TIME ZONE 'America/Recife') + INTERVAL '1 day') AT TIME ZONE 'America/Recife')
         AND COALESCE(status, 'pendente') <> 'agendado'
         AND NOT (
           ano_agendamento IS NOT NULL
           AND mes_agendamento IS NOT NULL
           AND (ano_agendamento * 100 + mes_agendamento) > (
             EXTRACT(YEAR FROM NOW() AT TIME ZONE 'America/Recife')::int * 100
             + EXTRACT(MONTH FROM NOW() AT TIME ZONE 'America/Recife')::int
           )
         )`
    );

    await registrarAuditoriaFila(client, req, {
      pacienteId: null,
      acao: 'RESET_DIARIO',
      setor: 'Admin',
      valorAnterior: 'filas_do_dia',
      valorNovo: 'zerado'
    });

    await client.query('COMMIT');
    inTx = false;

    io.emit('queueUpdate');
    io.emit('chatReset');
    io.emit('chatChannelClear', { canal: '__all__' });

    res.json({ message: 'Fila diária resetada com sucesso! Tudo zerado.' });
  } catch (error) {
    if (client && inTx) {
      await client.query('ROLLBACK').catch(() => {});
    }
    res.status(500).json({ error: error.message });
  } finally {
    if (client) {
      client.release();
    }
  }
});

// ====== CHAT INTERNO (legacy – mantido para compatibilidade) ======
app.get('/api/chat', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM chat_messages ORDER BY created_at ASC LIMIT 200'
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const { remetente, mensagem } = req.body;
    if (!remetente || !mensagem) {
      return res.status(400).json({ error: 'Remetente e mensagem são obrigatórios' });
    }
    const result = await pool.query(
      'INSERT INTO chat_messages (remetente, mensagem) VALUES ($1, $2) RETURNING *',
      [remetente, mensagem]
    );
    io.emit('chatMessage', result.rows[0]);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ====== CHAT AVANÇADO COM CANAIS ======

// GET mensagens de um canal (leve: omite anexo_base64 para não estourar payload de 4.5MB da Vercel)
app.get('/api/chat/canais/:canal', async (req, res) => {
  try {
    const { canal } = req.params;
    const result = await pool.query(
      `SELECT * FROM (
         SELECT id, canal, autor, texto, urgente, anexo_nome, created_at,
                (anexo_base64 IS NOT NULL AND LENGTH(anexo_base64) > 0) AS tem_anexo
         FROM chat_channels
         WHERE canal = $1
         ORDER BY created_at DESC
         LIMIT 100
       ) sub ORDER BY created_at ASC`,
      [canal]
    );
    responderJsonComEtag(req, res, result.rows);
  } catch (error) {
    responderErroInterno(res, 'GET /api/chat/canais/:canal', error);
  }
});

// GET anexo do chat sob demanda (evita trafegar centenas de KB/MB no polling normal do canal)
app.get('/api/chat/anexo/:id', async (req, res) => {
  try {
    const msgId = parseInt(req.params.id, 10);
    if (!Number.isInteger(msgId) || msgId <= 0) {
      return res.status(400).json({ error: 'ID de mensagem inválido.' });
    }
    const r = await pool.query(
      'SELECT id, canal, anexo_nome, anexo_base64 FROM chat_channels WHERE id = $1',
      [msgId]
    );
    if (!r.rows.length || !r.rows[0].anexo_base64) {
      return res.status(404).json({ error: 'Anexo não encontrado para esta mensagem.' });
    }
    res.set('Cache-Control', 'private, max-age=3600');
    res.json(r.rows[0]);
  } catch (error) {
    responderErroInterno(res, 'GET /api/chat/anexo/:id', error);
  }
});

// POST mensagem em um canal
app.post('/api/chat/canais/:canal', async (req, res) => {
  try {
    const { canal } = req.params;
    if (!CANAIS_CHAT.includes(canal)) {
      return res.status(400).json({ error: 'Canal de chat inválido.' });
    }
    const { autor, texto, urgente, anexo_nome, anexo_base64 } = req.body;
    const autorLimpo = String(autor || '').trim().slice(0, 80);
    const textoLimpo = String(texto || '').trim().slice(0, 4000);
    if (!autorLimpo || (!textoLimpo && !anexo_base64)) {
      console.error(`❌ Chat error [${canal}]: Autor or texto/anexo missing`);
      return res.status(400).json({ error: 'Autor e texto/anexo são obrigatórios' });
    }
    
    // Limite de segurança no backend (~3MB de base64) para evitar estourar o limite da Vercel
    if (anexo_base64 && anexo_base64.length > 4000000) {
      return res.status(413).json({ error: 'Arquivo muito grande. O limite é de aproximadamente 2MB.' });
    }

    const result = await pool.query(
      'INSERT INTO chat_channels (canal, autor, texto, urgente, anexo_nome, anexo_base64) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [canal, autorLimpo, textoLimpo, Boolean(urgente), anexo_nome ? String(anexo_nome).trim().slice(0, 180) : null, anexo_base64 || null]
    );
    const msg = result.rows[0];
    io.emit('chatChannelMessage', { canal, mensagem: msg });
    res.status(201).json(msg);
  } catch (error) {
    console.error(`❌ Chat DB Error [${canal}]:`, error.message);
    res.status(500).json({ error: error.message });
  }
});

// POST limpar canal (admin)
app.post('/api/chat/canais/:canal/clear', async (req, res) => {
  try {
    const { canal } = req.params;
    const { senha } = req.body || {};
    if (!isAdminAuthorized(req) && !isValidAdminPass(senha)) {
      return res.status(403).json({ error: 'Senha administrativa incorreta' });
    }
    await pool.query('DELETE FROM chat_channels WHERE canal = $1', [canal]);
    await pool.query('DELETE FROM chat_leituras WHERE canal = $1', [canal]);
    io.emit('chatChannelClear', { canal });
    res.json({ message: `Canal ${canal} limpo com sucesso` });
  } catch (error) {
    responderErroInterno(res, 'POST /api/chat/canais/:canal/clear', error);
  }
});

// POST/GET/DELETE pin e read com validação de canal
app.post('/api/chat/read', async (req, res) => {
  try {
    const { canal, setor } = req.body;
    if (!canal || !setor || !CANAIS_CHAT.includes(canal)) {
      return res.status(400).json({ error: 'Canal e setor válidos são obrigatórios' });
    }
    // Get latest message id
    const latestResult = await pool.query(
      'SELECT COALESCE(MAX(id), 0) as max_id FROM chat_channels WHERE canal = $1',
      [canal]
    );
    const maxId = latestResult.rows[0].max_id;
    await pool.query(
      `INSERT INTO chat_leituras (canal, setor, last_read_id) VALUES ($1, $2, $3)
       ON CONFLICT (canal, setor) DO UPDATE SET last_read_id = $3`,
      [canal, setor, maxId]
    );
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET não lidas por setor (consulta SQL única em lote)
app.get('/api/chat/unread/:setor', async (req, res) => {
  try {
    const { setor } = req.params;
    const unread = {};
    CANAIS_CHAT.forEach(c => { unread[c] = 0; });

    const r = await pool.query(
      `SELECT c.canal, COUNT(m.id)::int AS cnt
       FROM unnest($1::text[]) AS c(canal)
       LEFT JOIN chat_leituras l ON l.canal = c.canal AND l.setor = $2
       LEFT JOIN chat_channels m ON m.canal = c.canal AND m.id > COALESCE(l.last_read_id, 0)
       GROUP BY c.canal`,
      [CANAIS_CHAT, setor]
    );
    for (const row of r.rows) {
      if (Object.prototype.hasOwnProperty.call(unread, row.canal)) {
        unread[row.canal] = parseInt(row.cnt, 10) || 0;
      }
    }
    responderJsonComEtag(req, res, unread);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET resumo leve de todos os canais (não lidas + metadados da última mensagem, sem anexo_base64)
app.get('/api/chat/resumo/:setor', async (req, res) => {
  try {
    const { setor } = req.params;
    const unread = {};
    const latest = {};
    CANAIS_CHAT.forEach(c => { unread[c] = 0; latest[c] = null; });

    const r = await pool.query(
      `WITH canais AS (
         SELECT unnest($1::text[]) AS canal
       ),
       contagem AS (
         SELECT c.canal, COUNT(m.id)::int AS cnt
         FROM canais c
         LEFT JOIN chat_leituras l ON l.canal = c.canal AND l.setor = $2
         LEFT JOIN chat_channels m ON m.canal = c.canal AND m.id > COALESCE(l.last_read_id, 0)
         GROUP BY c.canal
       ),
       ultimas AS (
         SELECT DISTINCT ON (canal)
           canal, id, autor, LEFT(COALESCE(texto, ''), 240) AS texto, urgente, anexo_nome, created_at
         FROM chat_channels
         WHERE canal = ANY($1::text[])
         ORDER BY canal, id DESC
       )
       SELECT
         c.canal,
         COALESCE(ct.cnt, 0)::int AS unread,
         u.id AS last_id,
         u.autor AS last_autor,
         u.texto AS last_texto,
         u.urgente AS last_urgente,
         u.anexo_nome AS last_anexo_nome,
         u.created_at AS last_created_at
       FROM canais c
       LEFT JOIN contagem ct ON ct.canal = c.canal
       LEFT JOIN ultimas u ON u.canal = c.canal`,
      [CANAIS_CHAT, setor]
    );

    for (const row of r.rows) {
      if (!Object.prototype.hasOwnProperty.call(unread, row.canal)) continue;
      unread[row.canal] = parseInt(row.unread, 10) || 0;
      latest[row.canal] = row.last_id ? {
        id: row.last_id,
        autor: row.last_autor,
        texto: row.last_texto || '',
        urgente: Boolean(row.last_urgente),
        anexo_nome: row.last_anexo_nome || null,
        created_at: row.last_created_at
      } : null;
    }

    responderJsonComEtag(req, res, { unread, latest });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/* === MELHORIA C: ROTAS DE PRESENÇA ONLINE === */

// POST registrar presença
app.post('/api/chat/presenca', async (req, res) => {
  try {
    const { setor } = req.body;
    if (!setor) return res.status(400).json({ error: 'Setor obrigatório' });
    await pool.query(
      `INSERT INTO chat_presenca (setor, last_seen) VALUES ($1, CURRENT_TIMESTAMP)
       ON CONFLICT (setor) DO UPDATE SET last_seen = CURRENT_TIMESTAMP`,
      [setor]
    );
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET listar presenças
app.get('/api/chat/presenca', async (req, res) => {
  try {
    const result = await pool.query('SELECT setor, last_seen FROM chat_presenca');
    const map = {};
    result.rows.forEach(r => { map[r.setor] = r.last_seen; });
    res.json(map);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/* === MELHORIA C: ROTAS DE PIN === */

// GET pin de um canal
app.get('/api/chat/canais/:canal/pin', async (req, res) => {
  try {
    const { canal } = req.params;
    if (!CANAIS_CHAT.includes(canal)) {
      return res.status(400).json({ error: 'Canal inválido.' });
    }
    const result = await pool.query('SELECT * FROM chat_channel_pins WHERE canal = $1', [canal]);
    res.json(result.rows.length ? result.rows[0] : null);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST fixar mensagem
app.post('/api/chat/canais/:canal/pin', async (req, res) => {
  try {
    const { canal } = req.params;
    if (!CANAIS_CHAT.includes(canal)) {
      return res.status(400).json({ error: 'Canal inválido.' });
    }
    const { texto, autor } = req.body;
    const textoPin = String(texto || '').trim().slice(0, 500);
    const autorPin = String(autor || '').trim().slice(0, 80);
    if (!textoPin || !autorPin) return res.status(400).json({ error: 'Texto e autor obrigatórios' });
    await pool.query(
      `INSERT INTO chat_channel_pins (canal, texto, autor) VALUES ($1, $2, $3)
       ON CONFLICT (canal) DO UPDATE SET texto = $2, autor = $3, created_at = CURRENT_TIMESTAMP`,
      [canal, textoPin, autorPin]
    );
    io.emit('chatPinUpdate', { canal, pin: { texto: textoPin, autor: autorPin } });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE remover pin
app.delete('/api/chat/canais/:canal/pin', async (req, res) => {
  try {
    const { canal } = req.params;
    if (!CANAIS_CHAT.includes(canal)) {
      return res.status(400).json({ error: 'Canal inválido.' });
    }
    await pool.query('DELETE FROM chat_channel_pins WHERE canal = $1', [canal]);
    io.emit('chatPinUpdate', { canal, pin: null });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/* === FIM MELHORIA C: ROTAS === */

/* === MELHORIA D: ROTAS DE NOTIFICAÇÕES POP-UP === */

// GET notificações ativas para um setor
app.get('/api/notificacoes/:setor', async (req, res) => {
  try {
    const { setor } = req.params;
    const result = await pool.query(
      `SELECT * FROM notificacoes WHERE setor = $1 AND dismissed = false
       ORDER BY created_at ASC`,
      [setor]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST criar notificação (uso interno)
app.post('/api/notificacoes', async (req, res) => {
  try {
    const { setor, titulo, mensagem, tipo, patient_id } = req.body;
    if (!setor || !titulo || !mensagem) {
      return res.status(400).json({ error: 'Setor, titulo e mensagem são obrigatórios' });
    }
    const result = await pool.query(
      `INSERT INTO notificacoes (setor, titulo, mensagem, tipo, patient_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [setor, titulo, mensagem, tipo || 'sistema', patient_id || null]
    );
    const notif = result.rows[0];
    io.emit('notificacaoNova', { setor, notificacao: notif });
    res.status(201).json(notif);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST dismiss notificação (sincroniza entre dispositivos)
app.post('/api/notificacoes/:id/dismiss', async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query('UPDATE notificacoes SET dismissed = true WHERE id = $1', [id]);
    io.emit('notificacaoDismissed', { id: parseInt(id) });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/* === FIM MELHORIA D: ROTAS === */

/* === MELHORIA E: CONFIRMAÇÃO DE PRESENÇA === */

// POST confirmar presença de paciente
app.post('/api/patients/:id/confirmar-presenca', async (req, res) => {
  try {
    const { id } = req.params;
    
    // Atualizar paciente
    const result = await pool.query(
      `UPDATE patients SET presenca_confirmada = true, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 RETURNING *`,
      [id]
    );
    
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    
    const patient = result.rows[0];
    const setor = patient.setor;
    const profLabel = patient.profissional ? ` — ${patient.profissional}` : '';
    
    // Criar notificação para o setor do profissional
    const notifResult = await pool.query(
      `INSERT INTO notificacoes (setor, titulo, mensagem, tipo, patient_id)
       VALUES ($1, $2, $3, 'presenca', $4) RETURNING *`,
      [
        setor,
        '✅ Paciente Presente',
        `${patient.nome} confirmou presença na recepção${profLabel}`,
        patient.id
      ]
    );
    
    const notif = notifResult.rows[0];
    
    // Emitir eventos Socket.IO
    io.emit('queueUpdate');
    io.emit('notificacaoNova', { setor, notificacao: notif });
    
    res.json({ message: 'Presença confirmada', patient, notificacao: notif });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/* === FIM MELHORIA E: CONFIRMAÇÃO DE PRESENÇA === */

// ====== CTRL AGENDAMENTOS (Checklist Interno – Sala de Agendamento) ======

// GET /api/ctrl-agendamentos — Lista do dia, pendentes no topo
app.get('/api/ctrl-agendamentos', async (req, res) => {
  try {
    // === MELHORIA 1: Filtro de data ===
    const { data } = req.query;
    let dateFilter;
    let params = [];
    if (data === 'todos') {
      dateFilter = '1=1';
    } else if (data) {
      dateFilter = sqlDiaRecifeRange('criado_em', '$1::date');
      params = [data];
    } else {
      dateFilter = sqlHojeRecifeRange('criado_em');
    }
    const result = await pool.query(
      `SELECT * FROM ctrl_agendamentos
       WHERE ${dateFilter}
       ORDER BY
         CASE WHEN status = 'pendente' THEN 0 ELSE 1 END ASC,
         criado_em ASC`,
      params
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/ctrl-agendamentos — Cria entrada (disparado pela 1ª Escuta / setores, ou Admin manual)
app.post('/api/ctrl-agendamentos', async (req, res) => {
  try {
    const { patient_id, nome, horario, queixa, equipe, cpf6, setor_origem, motivo, origem_manual, senha } = req.body;
    if (!nome || !String(nome).trim()) {
      return res.status(400).json({ error: 'Nome é obrigatório' });
    }
    const isManual = origem_manual === true || !patient_id;
    if (isManual && !isValidAdminPass(senha)) {
      return res.status(401).json({ error: 'Registro manual é restrito ao administrador. Todos os agendamentos devem passar pela 1ª Escuta.' });
    }
    const horarioFinal = horario && String(horario).trim()
      ? String(horario).trim()
      : new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Recife', hour: '2-digit', minute: '2-digit' });
    const result = await pool.query(
      `INSERT INTO ctrl_agendamentos (patient_id, nome, horario, queixa, equipe, cpf6, setor_origem, motivo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [
        patient_id || null,
        String(nome).trim(),
        horarioFinal,
        queixa || null,
        equipe || null,
        cpf6 || null,
        setor_origem || (isManual ? 'Admin (Manual)' : '1ª Escuta'),
        motivo || null
      ]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PATCH /api/ctrl-agendamentos/:id/toggle — Alterna status pendente <-> agendado
app.patch('/api/ctrl-agendamentos/:id/toggle', async (req, res) => {
  try {
    const { id } = req.params;
    const { mes_agendamento, ano_agendamento } = req.body || {};
    // Busca status atual e inverte
    const current = await pool.query('SELECT status FROM ctrl_agendamentos WHERE id = $1', [id]);
    if (current.rows.length === 0) {
      return res.status(404).json({ error: 'Registro não encontrado' });
    }
    const novoStatus = current.rows[0].status === 'pendente' ? 'agendado' : 'pendente';
    const result = await pool.query(
      `UPDATE ctrl_agendamentos
       SET status = $2,
           mes_agendamento = COALESCE($3, mes_agendamento),
           ano_agendamento = COALESCE($4, ano_agendamento),
           atualizado_em = CURRENT_TIMESTAMP
       WHERE id = $1 RETURNING *`,
      [id, novoStatus, mes_agendamento ? parseInt(mes_agendamento) : null, ano_agendamento ? parseInt(ano_agendamento) : null]
    );
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
// DELETE /api/ctrl-agendamentos/:id — Remove o registro (Desistência)
app.delete('/api/ctrl-agendamentos/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isAdminAuthorized(req)) {
      return res.status(401).json({ error: 'Senha de administrador obrigatória para excluir agendamento!' });
    }
    const result = await pool.query('DELETE FROM ctrl_agendamentos WHERE id = $1 RETURNING *', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Registro não encontrado' });
    }
    res.json({ success: true, message: 'Registro removido (Desistência)', deleted: result.rows[0] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/ctrl-agendamentos/:id — Editar registro na Sala de Agendamento
app.put('/api/ctrl-agendamentos/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { nome, horario, queixa, equipe, cpf6, status, motivo, mes_agendamento, ano_agendamento } = req.body;

    if (!isManagerOrAdminAuthorized(req)) {
      return res.status(403).json({ error: 'Senha de gerente ou administrador incorreta' });
    }
    if (!nome || !horario) {
      return res.status(400).json({ error: 'Nome e horário são obrigatórios' });
    }

    const result = await pool.query(
      `UPDATE ctrl_agendamentos
       SET nome = $1, horario = $2, queixa = $3, equipe = $4, cpf6 = $5,
           status = COALESCE($6, status), motivo = COALESCE($7, motivo),
           mes_agendamento = COALESCE($9, mes_agendamento),
           ano_agendamento = COALESCE($10, ano_agendamento),
           atualizado_em = CURRENT_TIMESTAMP
       WHERE id = $8 RETURNING *`,
      [
        nome, horario, queixa || null, equipe || null, cpf6 || null, status || null, motivo || null, id,
        mes_agendamento ? parseInt(mes_agendamento) : null,
        ano_agendamento ? parseInt(ano_agendamento) : null
      ]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Registro não encontrado' });
    }
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ====== FIM CTRL AGENDAMENTOS ======

// ====== ENCAMINHAMENTO PARA SALA DE AGENDAMENTO ======

// POST /api/patients/:id/encaminhar-agendamento — Encaminhar paciente da fila para a Sala de Agendamento
app.post('/api/patients/:id/encaminhar-agendamento', async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { motivo, senha, mes_agendamento, ano_agendamento } = req.body;

    if (!req.session && !isValidAdminPass(senha)) {
      return res.status(403).json({ error: 'Sessão inválida ou senha administrativa incorreta' });
    }
    if (!motivo) {
      return res.status(400).json({ error: 'O motivo do encaminhamento é obrigatório (Consulta ou Coleta de Sangue)' });
    }

    await client.query('BEGIN');

    // Buscar e travar paciente atual para evitar conflito com outro computador
    const pResult = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (pResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    const patient = pResult.rows[0];
    if (patient.status === 'atendido' || patient.status === 'desistencia') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Paciente já finalizado em outro computador.' });
    }

    const setorOrigem = patient.setor;

    // Regra de Negócio (Ajuste 2): Regulação e Farmácia só podem encaminhar "Fazer exame de coleta"
    if ((setorOrigem === 'Regulação' || setorOrigem === 'Farmácia') && motivo !== 'Fazer exame de coleta') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: `⛔ Encaminhamento bloqueado: A ${setorOrigem} só permite encaminhar exames do tipo 'Fazer exame de coleta' para a Sala de Agendamento.`
      });
    }
    const horarioAtual = new Date().toLocaleTimeString('pt-BR', {
      timeZone: 'America/Recife', hour: '2-digit', minute: '2-digit'
    });

    const now = new Date();
    const targetMes = parseInt(mes_agendamento) || (now.getMonth() + 1);
    const targetAno = parseInt(ano_agendamento) || now.getFullYear();

    // 1. Criar registro na checklist da Sala de Agendamento com o mês/ano de destino
    await client.query(
      `INSERT INTO ctrl_agendamentos (patient_id, nome, horario, queixa, equipe, cpf6, setor_origem, motivo, mes_agendamento, ano_agendamento)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        patient.id,
        patient.nome,
        horarioAtual,
        patient.queixa || null,
        null, // equipe será preenchida pelo operador da Sala de Agendamento
        null, // cpf6 idem
        setorOrigem,
        motivo,
        targetMes,
        targetAno
      ]
    );

    // 2. Marcar paciente como atendido (saiu da fila do setor original)
    if (patient.status === 'chamado') {
      await fecharAtendimentoAnteriorNoHistorico(client, [Number(id)]);
    }
    await client.query(
      `UPDATE patients SET status = 'atendido', finalizado_em = CURRENT_TIMESTAMP, ausente_temporario = false, ausente_desde = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status NOT IN ('atendido', 'desistencia')`,
      [id]
    );

    // 3. Registrar no histórico de chamadas (log de transferência)
    await client.query(
      `INSERT INTO call_history
         (patient_id, nome, setor, horario_chamada, profissional, prioridade, tipo_prioridade)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        patient.id,
        patient.nome,
        setorOrigem,
        horarioAtual,
        `➡️ Enc. p/ Sala de Agendamento (${motivo})`,
        patient.prioridade || 'geral',
        patient.tipo_prioridade || null
      ]
    );

    await client.query('COMMIT');
    if (typeof marcarAgendamentoRealizadoHoje === 'function') {
      await marcarAgendamentoRealizadoHoje(pool, patient.nome);
    }
    io.emit('queueUpdate');
    res.json({ message: `Paciente encaminhado para Sala de Agendamento (${motivo})`, patient });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// ====== FIM ENCAMINHAMENTO PARA SALA DE AGENDAMENTO ======

// GET /api/vagas-medicos/primeiro-disponivel — Varrer meses futuros e encontrar o primeiro com vagas restantes
app.get('/api/vagas-medicos/primeiro-disponivel', async (req, res) => {
  try {
    const now = new Date();
    let currentMonth = now.getMonth() + 1;
    let currentYear = now.getFullYear();

    for (let i = 0; i < 12; i++) {
      let m = currentMonth + i;
      let y = currentYear;
      while (m > 12) {
        m -= 12;
        y += 1;
      }

      const vagasResult = await pool.query(
        'SELECT * FROM vagas_medicos WHERE mes = $1 AND ano = $2',
        [m, y]
      );

      if (vagasResult.rows.length > 0) {
        const usadosResult = await pool.query(
          `SELECT 
             CASE 
               WHEN equipe IN ('Eq 1 Chico Mendes', 'Equipe 1 Chico Mendes', 'Chico Mendes') THEN 'Dr. Israel Christian'
               WHEN equipe IN ('Eq 2 Ximboré', 'Equipe 2 Ximboré', 'Equipe 2 Ximbore', 'Ximboré', 'Ximbore') THEN 'Dr. Joene Halan'
               WHEN equipe IN ('Eq 3 Aurora', 'Equipe 3 Aurora', 'Aurora') THEN 'Dra. Mirela Mota'
               ELSE equipe
             END AS medico, 
             COUNT(*) AS usados
           FROM ctrl_agendamentos
           WHERE status = 'agendado'
             AND COALESCE(mes_agendamento, EXTRACT(MONTH FROM criado_em AT TIME ZONE 'America/Recife')) = $1
             AND COALESCE(ano_agendamento, EXTRACT(YEAR FROM criado_em AT TIME ZONE 'America/Recife')) = $2
           GROUP BY 
             CASE 
               WHEN equipe IN ('Eq 1 Chico Mendes', 'Equipe 1 Chico Mendes', 'Chico Mendes') THEN 'Dr. Israel Christian'
               WHEN equipe IN ('Eq 2 Ximboré', 'Equipe 2 Ximboré', 'Equipe 2 Ximbore', 'Ximboré', 'Ximbore') THEN 'Dr. Joene Halan'
               WHEN equipe IN ('Eq 3 Aurora', 'Equipe 3 Aurora', 'Aurora') THEN 'Dra. Mirela Mota'
               ELSE equipe
             END`,
          [m, y]
        );

        const usadosMap = {};
        usadosResult.rows.forEach(r => { usadosMap[r.medico] = parseInt(r.usados); });

        const temVagas = vagasResult.rows.some(v => (v.vagas - (usadosMap[v.medico] || 0)) > 0);
        if (temVagas) {
          return res.json({ mes: m, ano: y, encontrado: true });
        }
      }
    }

    res.json({ mes: currentMonth, ano: currentYear, encontrado: false });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/vagas-medicos — Lista vagas e contagem de agendamentos do mês
app.get('/api/vagas-medicos', async (req, res) => {
  try {
    const now = new Date();
    const mes = parseInt(req.query.mes) || (now.getMonth() + 1);
    const ano = parseInt(req.query.ano) || now.getFullYear();

    // Buscar vagas cadastradas
    const vagasResult = await pool.query(
      'SELECT * FROM vagas_medicos WHERE mes = $1 AND ano = $2',
      [mes, ano]
    );

    // Contar agendamentos realizados (status = 'agendado') no mês para cada médico
    // Cruza com ctrl_agendamentos usando mes_agendamento/ano_agendamento (ou criado_em como fallback)
    const usadosResult = await pool.query(
      `SELECT 
         CASE 
           WHEN equipe IN ('Eq 1 Chico Mendes', 'Equipe 1 Chico Mendes', 'Chico Mendes') THEN 'Dr. Israel Christian'
           WHEN equipe IN ('Eq 2 Ximboré', 'Equipe 2 Ximboré', 'Equipe 2 Ximbore', 'Ximboré', 'Ximbore') THEN 'Dr. Joene Halan'
           WHEN equipe IN ('Eq 3 Aurora', 'Equipe 3 Aurora', 'Aurora') THEN 'Dra. Mirela Mota'
           ELSE equipe
         END AS medico, 
         COUNT(*) AS usados
       FROM ctrl_agendamentos
       WHERE status = 'agendado'
         AND COALESCE(mes_agendamento, EXTRACT(MONTH FROM criado_em AT TIME ZONE 'America/Recife')) = $1
         AND COALESCE(ano_agendamento, EXTRACT(YEAR FROM criado_em AT TIME ZONE 'America/Recife')) = $2
       GROUP BY 
         CASE 
           WHEN equipe IN ('Eq 1 Chico Mendes', 'Equipe 1 Chico Mendes', 'Chico Mendes') THEN 'Dr. Israel Christian'
           WHEN equipe IN ('Eq 2 Ximboré', 'Equipe 2 Ximboré', 'Equipe 2 Ximbore', 'Ximboré', 'Ximbore') THEN 'Dr. Joene Halan'
           WHEN equipe IN ('Eq 3 Aurora', 'Equipe 3 Aurora', 'Aurora') THEN 'Dra. Mirela Mota'
           ELSE equipe
         END`,
      [mes, ano]
    );

    const usadosMap = {};
    usadosResult.rows.forEach(r => { usadosMap[r.medico] = parseInt(r.usados); });

    const vagas = vagasResult.rows.map(v => ({
      ...v,
      usados: usadosMap[v.medico] || 0,
      restantes: v.vagas - (usadosMap[v.medico] || 0)
    }));

    res.json({ mes, ano, vagas });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/vagas-medicos — Criar/atualizar vagas de um médico
app.put('/api/vagas-medicos', async (req, res) => {
  try {
    if (!isManagerOrAdminAuthorized(req)) {
      return res.status(403).json({ error: 'Senha de gerente ou administrador incorreta' });
    }
    const { medico, mes, ano, vagas } = req.body;
    if (!medico || !mes || !ano || vagas === undefined) {
      return res.status(400).json({ error: 'medico, mes, ano e vagas são obrigatórios' });
    }

    // Validação: não permitir mês/ano retroativo
    const now = new Date();
    const mesAtual = now.getMonth() + 1;
    const anoAtual = now.getFullYear();
    if (parseInt(ano) < anoAtual || (parseInt(ano) === anoAtual && parseInt(mes) < mesAtual)) {
      return res.status(400).json({ error: 'Não é permitido cadastrar vagas para meses anteriores ao atual.' });
    }

    const result = await pool.query(
      `INSERT INTO vagas_medicos (medico, mes, ano, vagas)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (medico, mes, ano) DO UPDATE SET vagas = $4
       RETURNING *`,
      [medico, mes, ano, parseInt(vagas)]
    );
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE /api/vagas-medicos/:id — Excluir registro de vaga (permite refazer)
app.delete('/api/vagas-medicos/:id', async (req, res) => {
  try {
    if (!isManagerOrAdminAuthorized(req)) {
      return res.status(403).json({ error: 'Senha de gerente ou administrador incorreta' });
    }
    const { id } = req.params;
    const result = await pool.query('DELETE FROM vagas_medicos WHERE id = $1 RETURNING *', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Registro de vaga não encontrado' });
    }
    res.json({ message: 'Vaga excluída com sucesso', deleted: result.rows[0] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ====== FIM MELHORIA 3 ======

// ====== MELHORIA 4: CHAMADAS DE VOZ REMOTAS ======
const AVISOS_INSTITUCIONAIS_TOKENS = [
  '__AVISO_SILENCIO__',
  '__AVISO_DOCUMENTOS__',
  '__AVISO_AGUARDE_PAINEL__',
  '__AVISO_LEI_PRIORIDADE__'
];

// POST /api/voice-call — Registrar chamada de voz pendente
app.post('/api/voice-call', async (req, res) => {
  try {
    const rl = checkRateLimit('voice_call_ip', getClientIp(req), 30, 60 * 1000);
    if (!rl.allowed) {
      return res.status(429).json({ error: 'Limite de chamadas de voz atingido. Aguarde alguns segundos.' });
    }
    const { nome, setor, destino } = req.body || {};
    const nomeLimpo = String(nome || '').trim().slice(0, 120);
    const setorLimpo = String(setor || 'Agendamento').trim().slice(0, 60);
    const destinoLimpo = String(destino || 'Sala de Agendamento').trim().slice(0, 80);
    if (!nomeLimpo) {
      return res.status(400).json({ error: 'Nome é obrigatório' });
    }
    let savedRow = null;
    let isDupSilencio = false;
    const isAvisoInstitucional = nomeLimpo === '__AVISO_SILENCIO__' || AVISOS_INSTITUCIONAIS_TOKENS.includes(nomeLimpo);
    if (isAvisoInstitucional) {
      const senhaSilencio = req.body?.senha || req.headers['x-admin-password'];
      const temPermissaoSilencio = isManagerOrAdminAuthorized(req) || Boolean(resolvePrivilegedRole(senhaSilencio));
      if (!temPermissaoSilencio) {
        return res.status(403).json({
          error: 'Apenas Gerente ou Administrador pode emitir avisos institucionais na TV.',
          requiresManagerPassword: true
        });
      }
      const dupSilencio = await pool.query(
        `SELECT id, nome, setor, destino, created_at
         FROM pending_voice_calls
         WHERE nome = $1
           AND created_at >= NOW() - INTERVAL '3 seconds'
         ORDER BY id DESC
         LIMIT 1`,
        [nomeLimpo]
      );
      if (dupSilencio.rows.length > 0) {
        savedRow = dupSilencio.rows[0];
        isDupSilencio = true;
      }
    }
    if (!savedRow) {
      const result = await pool.query(
        `INSERT INTO pending_voice_calls (nome, setor, destino)
         VALUES ($1, $2, $3) RETURNING id, nome, setor, destino, created_at`,
        [nomeLimpo, setorLimpo, destinoLimpo]
      );
      savedRow = result.rows[0];
    }
    if (isAvisoInstitucional && savedRow?.id && !isDupSilencio) {
      try {
        await pool.query(
          `INSERT INTO configuracoes (chave, valor)
           VALUES ('aviso_silencio_ultimo', $1)
           ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor`,
          [JSON.stringify({ id: Number(savedRow.id), token: nomeLimpo, ts: Date.now() })]
        );
      } catch (cfgErr) {
        console.warn('[voice-call] Falha ao gravar aviso_silencio_ultimo:', cfgErr.message);
      }
    }
    res.status(isDupSilencio ? 200 : 201).json(isDupSilencio ? { ...savedRow, deduplicated: true } : savedRow);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/voice-call/pending — Listar chamadas não processadas + broadcast multi-TV de avisos institucionais (60s)
app.get('/api/voice-call/pending', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, nome, setor, destino, created_at,
              GREATEST(0, ROUND(EXTRACT(EPOCH FROM (NOW() - created_at)) * 1000))::bigint AS age_ms
       FROM pending_voice_calls
       WHERE (
         (processed = false AND NOT (nome = ANY($1::text[])) AND created_at >= NOW() - INTERVAL '90 seconds')
         OR
         (nome = ANY($1::text[]) AND created_at >= NOW() - INTERVAL '60 seconds')
       )
       ORDER BY created_at ASC, id ASC
       LIMIT 20`,
      [AVISOS_INSTITUCIONAIS_TOKENS]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/voice-call/:id/ack — Marcar chamada individual como processada (não consome broadcast de avisos institucionais)
app.post('/api/voice-call/:id/ack', async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query(
      `UPDATE pending_voice_calls SET processed = true WHERE id = $1 AND nome <> '__AVISO_SILENCIO__' AND NOT (nome = ANY($2::text[]))`,
      [id, AVISOS_INSTITUCIONAIS_TOKENS]
    );
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ====== SINCRONIZAÇÃO UNIFICADA (/api/tv/sync e /api/sync) ======
async function consultarCurrentCallingPayload() {
  const current = {};
  SETORES.forEach(s => { current[s] = null; });

  const r = await pool.query(
    `WITH chamando_salas AS (
       SELECT DISTINCT ON (setor, COALESCE(NULLIF(TRIM(consultorio), ''), NULLIF(TRIM(profissional), ''), NULLIF(TRIM(medico), ''), id::text))
         id, nome, setor, (prioridade = 'prioritario' OR COALESCE(nivel_prioridade, 3) IN (1, 2)) AS eh_prioritario,
         horario, status, medico, consultorio, profissional, etapa_fluxo, created_at, updated_at
       FROM patients
       WHERE setor = ANY($1::text[]) AND status = 'chamado'
       ORDER BY setor, COALESCE(NULLIF(TRIM(consultorio), ''), NULLIF(TRIM(profissional), ''), NULLIF(TRIM(medico), ''), id::text), updated_at DESC NULLS LAST, id DESC
     ),
     chamando AS (
       SELECT * FROM chamando_salas
       ORDER BY updated_at DESC NULLS LAST, id DESC
       LIMIT 12
     ),
     atend AS (
       SELECT COUNT(DISTINCT ${SQL_PATIENT_KEY} || '|' || setor)::int AS cnt
       FROM call_history
       WHERE ${SQL_HOJE_RECIFE_RANGE}
         AND ${SQL_ONLY_REAL_ATTEND}
     ),
     desist AS (
       SELECT COUNT(*)::int AS cnt
       FROM patients
       WHERE status = 'desistencia'
         AND ${SQL_HOJE_RECIFE_RANGE}
     ),
     pausa AS (
       SELECT valor FROM configuracoes WHERE chave = 'sistema_pausado' LIMIT 1
     ),
     silencio AS (
       SELECT valor FROM configuracoes WHERE chave = 'aviso_silencio_ultimo' LIMIT 1
     )
     SELECT
       COALESCE((SELECT json_agg(chamando) FROM chamando), '[]'::json) AS chamando_rows,
       (SELECT cnt FROM atend) AS total_atendidos,
       (SELECT cnt FROM desist) AS total_desistencias,
       (SELECT valor FROM pausa) AS pausa_raw,
       (SELECT valor FROM silencio) AS silencio_raw`,
    [SETORES]
  );

  const row = r.rows[0] || {};
  const chamandoRows = Array.isArray(row.chamando_rows) ? row.chamando_rows : [];
  for (const p of chamandoRows) {
    if (p && p.setor && Object.prototype.hasOwnProperty.call(current, p.setor) && !current[p.setor]) {
      current[p.setor] = p;
    }
  }
  const pausaStatus = parseStatusPausaRaw(row.pausa_raw || '');
  let avisoSilencio = null;
  try {
    if (row.silencio_raw) {
      const parsedSil = JSON.parse(row.silencio_raw);
      const sid = Number(parsedSil?.id) || 0;
      const ts = Number(parsedSil?.ts) || 0;
      const ageMs = ts > 0 ? Math.max(0, Date.now() - ts) : 0;
      if (sid > 0 && ts > 0 && ageMs <= 60000) {
        avisoSilencio = {
          id: sid,
          token: parsedSil.token || '__AVISO_SILENCIO__',
          ts,
          ageMs
        };
      }
    }
  } catch (_) {}

  return {
    current,
    chamandoAtivos: chamandoRows,
    totalAtendidos: parseInt(row.total_atendidos, 10) || 0,
    totalDesistencias: parseInt(row.total_desistencias, 10) || 0,
    sistemaPausado: pausaStatus.pausado,
    pausaMotivo: pausaStatus.motivo,
    avisoSilencio
  };
}

async function consultarTvHistoryRows() {
  const result = await pool.query(
    `SELECT id, nome, setor, horario_chamada, medico, (prioridade = 'prioritario') AS eh_prioritario, consultorio, profissional, created_at
     FROM call_history
     WHERE ${SQL_HOJE_RECIFE_RANGE}
       AND COALESCE(profissional, '') NOT LIKE '➡️ Encaminhado%'
     ORDER BY created_at DESC, id DESC
     LIMIT 30`
  );
  return result.rows;
}

async function consultarPendingVoiceRows() {
  const result = await pool.query(
    `SELECT id, nome, setor, destino, created_at,
            GREATEST(0, ROUND(EXTRACT(EPOCH FROM (NOW() - created_at)) * 1000))::bigint AS age_ms
     FROM pending_voice_calls
     WHERE (
       (processed = false AND NOT (nome = ANY($1::text[])) AND created_at >= NOW() - INTERVAL '90 seconds')
       OR
       (nome = ANY($1::text[]) AND created_at >= NOW() - INTERVAL '60 seconds')
     )
     ORDER BY created_at ASC, id ASC
     LIMIT 20`,
    [AVISOS_INSTITUCIONAIS_TOKENS]
  );
  return result.rows;
}

async function consultarChatResumoPayload(setor) {
  const unread = {};
  const latest = {};
  CANAIS_CHAT.forEach(c => { unread[c] = 0; latest[c] = null; });

  const r = await pool.query(
    `WITH canais AS (
       SELECT unnest($1::text[]) AS canal
     ),
     contagem AS (
       SELECT c.canal, COUNT(m.id)::int AS cnt
       FROM canais c
       LEFT JOIN chat_leituras l ON l.canal = c.canal AND l.setor = $2
       LEFT JOIN chat_channels m ON m.canal = c.canal AND m.id > COALESCE(l.last_read_id, 0)
       GROUP BY c.canal
     ),
     ultimas AS (
       SELECT DISTINCT ON (canal)
         canal, id, autor, LEFT(COALESCE(texto, ''), 240) AS texto, urgente, anexo_nome, created_at
       FROM chat_channels
       WHERE canal = ANY($1::text[])
       ORDER BY canal, id DESC
     )
     SELECT
       c.canal,
       COALESCE(ct.cnt, 0)::int AS unread,
       u.id AS last_id,
       u.autor AS last_autor,
       u.texto AS last_texto,
       u.urgente AS last_urgente,
       u.anexo_nome AS last_anexo_nome,
       u.created_at AS last_created_at
     FROM canais c
     LEFT JOIN contagem ct ON ct.canal = c.canal
     LEFT JOIN ultimas u ON u.canal = c.canal`,
    [CANAIS_CHAT, setor]
  );

  for (const row of r.rows) {
    if (!Object.prototype.hasOwnProperty.call(unread, row.canal)) continue;
    unread[row.canal] = parseInt(row.unread, 10) || 0;
    latest[row.canal] = row.last_id ? {
      id: row.last_id,
      autor: row.last_autor,
      texto: row.last_texto || '',
      urgente: Boolean(row.last_urgente),
      anexo_nome: row.last_anexo_nome || null,
      created_at: row.last_created_at
    } : null;
  }

  return { setor, unread, latest };
}

function ordenarEAgruparAcolhimento(rows) {
  const riscoPeso = { vermelho: 0, amarelo: 1, verde: 2, azul: 3 };
  const acolRows = rows
    .filter(p => p && p.setor === 'Acolhimento')
    .slice()
    .sort((a, b) => {
      const ra = Object.prototype.hasOwnProperty.call(riscoPeso, a.risco_clinico) ? riscoPeso[a.risco_clinico] : 2;
      const rb = Object.prototype.hasOwnProperty.call(riscoPeso, b.risco_clinico) ? riscoPeso[b.risco_clinico] : 2;
      if (ra !== rb) return ra - rb;
      const na = a.nivel_prioridade != null ? Number(a.nivel_prioridade) : 3;
      const nb = b.nivel_prioridade != null ? Number(b.nivel_prioridade) : 3;
      if (na !== nb) return na - nb;
      const pa = a.prioridade === 'prioritario' ? 0 : 1;
      const pb = b.prioridade === 'prioritario' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      return ta - tb;
    });

  const grouped = { recepcao: [], primeira_escuta: [], segunda_escuta: [] };
  acolRows.forEach(p => {
    const etapa = agruparEtapaAcolhimento(p.etapa_fluxo);
    grouped[etapa].push(p);
  });
  return grouped;
}

// GET /api/tv/sync — Sincronização sanitizada única para o Painel de TV (sem dados clínicos/LGPD)
app.get('/api/tv/sync', async (req, res) => {
  try {
    const [currentCalling, history, pendingVoiceCalls] = await Promise.all([
      consultarCurrentCallingPayload(),
      consultarTvHistoryRows(),
      consultarPendingVoiceRows()
    ]);
    responderJsonComEtag(req, res, { currentCalling, history, pendingVoiceCalls });
  } catch (error) {
    responderErroInterno(res, 'GET /api/tv/sync', error);
  }
});

// GET /api/sync — Sincronização consolidada para computadores autenticados (1 viagem por ciclo)
app.get('/api/sync', async (req, res) => {
  try {
    const setor = String(req.query?.setor || '').trim();
    const chatSetor = String(req.query?.chatSetor || '').trim();
    const includeAttended = req.query?.includeAttended === '1';
    const includeVoice = req.query?.includeVoice === '1';
    const includeAcolStats = req.query?.includeAcolStats === '1';

    await garantirColunasEscuta(pool);

    const [
      patientsRes,
      currentCalling,
      historyRes,
      notifRes,
      chatResumo,
      attendedRes,
      pendingVoiceCalls,
      acolStatsRes
    ] = await Promise.all([
      pool.query(
        `SELECT *,
                FLOOR(EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0)::int AS espera_minutos,
                CASE
                  WHEN COALESCE(ausente_temporario, false) = true AND ausente_desde IS NOT NULL
                  THEN GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - ausente_desde)) / 60.0)::int)
                  ELSE NULL
                END AS ausente_minutos
         FROM patients
         WHERE status NOT IN ('atendido', 'desistencia')
         ORDER BY
           CASE
             WHEN status = 'chamado' THEN 0
             WHEN COALESCE(ausente_temporario, false) = true THEN 2
             ELSE 1
           END ASC,
           ${SQL_ORDEM_FILA}`
      ),
      consultarCurrentCallingPayload(),
      pool.query(
        `SELECT * FROM call_history
         WHERE ${SQL_HOJE_RECIFE_RANGE}
         ORDER BY created_at DESC, id DESC`
      ),
      setor
        ? pool.query(
            `SELECT * FROM notificacoes WHERE setor = $1 AND dismissed = false ORDER BY created_at ASC`,
            [setor]
          )
        : Promise.resolve({ rows: [] }),
      chatSetor ? consultarChatResumoPayload(chatSetor) : Promise.resolve(null),
      includeAttended
        ? pool.query(
            `SELECT * FROM (
               SELECT DISTINCT ON (setor, ${SQL_PATIENT_KEY}) *
               FROM call_history
               WHERE ${SQL_HOJE_RECIFE_RANGE}
                 AND ${SQL_ONLY_REAL_ATTEND}
               ORDER BY setor, ${SQL_PATIENT_KEY}, created_at DESC
             ) dedup
             ORDER BY created_at DESC`
          )
        : Promise.resolve(null),
      includeVoice ? consultarPendingVoiceRows() : Promise.resolve(null),
      includeAcolStats
        ? pool.query(
            `SELECT COUNT(DISTINCT ${SQL_PATIENT_KEY})::int AS total
             FROM call_history
             WHERE setor = 'Acolhimento'
               AND ${SQL_HOJE_RECIFE_RANGE}`
          )
        : Promise.resolve(null)
    ]);

    const activeRows = patientsRes.rows || [];
    await anexarBuscaAtivaDetalhes(activeRows, pool);
    await anexarResumoPrevias(activeRows, pool);
    const safeActiveRows = activeRows.map(omitirDocumentosPii);

    const queues = {};
    SETORES.forEach(s => { queues[s] = []; });
    safeActiveRows.forEach(patient => {
      if (queues[patient.setor]) {
        queues[patient.setor].push(patient);
      }
    });

    const acolhimentoFluxo = ordenarEAgruparAcolhimento(safeActiveRows);
    const podeVerDocsAtendidos = isManagerOrAdminAuthorized(req);
    const attendedSafe = attendedRes
      ? (podeVerDocsAtendidos ? (attendedRes.rows || []) : (attendedRes.rows || []).map(omitirDocumentosPii))
      : null;

    responderJsonComEtag(req, res, {
      queues,
      acolhimentoFluxo,
      currentCalling,
      history: (historyRes.rows || []).map(omitirDocumentosPii),
      notificacoes: notifRes.rows || [],
      chatResumo,
      attended: attendedSafe,
      pendingVoiceCalls,
      acolStatAtendidos: acolStatsRes ? (parseInt(acolStatsRes.rows?.[0]?.total, 10) || 0) : null
    });
  } catch (error) {
    responderErroInterno(res, 'GET /api/sync', error);
  }
});

// ====== FIM MELHORIA 4 ======

// ====== VOZ NEURAL BRASILEIRA (TTS SERVER-SIDE COM CACHE + FALLBACK) ======
let googleTTS = null;
try { googleTTS = require('google-tts-api'); } catch (e) {}
let WebSocketLib = null;
try { WebSocketLib = require('ws'); } catch (e) {}

const TTS_CACHE = new Map();
const TTS_CACHE_MAX = 100;

function getEdgeVoiceProfile(vozKey) {
  const v = String(vozKey || 'feminina_br').toLowerCase().trim();
  if (v.includes('elza')) {
    return {
      key: 'elza_br',
      voiceName: 'pt-BR-FranciscaNeural',
      pitch: '-10%',
      rate: '-7%',
      label: 'Elza',
      gender: 'F',
      nativeAzureVoice: 'pt-BR-ElzaNeural'
    };
  }
  if (v.includes('brenda')) {
    return {
      key: 'brenda_br',
      voiceName: 'pt-BR-ThalitaMultilingualNeural',
      pitch: '+6%',
      rate: '+2%',
      label: 'Brenda',
      gender: 'F',
      nativeAzureVoice: 'pt-BR-BrendaNeural'
    };
  }
  if (v.includes('thalita') || v.includes('suave')) {
    return {
      key: 'thalita_br',
      voiceName: 'pt-BR-ThalitaMultilingualNeural',
      pitch: '+0Hz',
      rate: '-1%',
      label: 'Thalita',
      gender: 'F',
      nativeAzureVoice: 'pt-BR-ThalitaMultilingualNeural'
    };
  }
  if (v.includes('donato')) {
    return {
      key: 'donato_br',
      voiceName: 'pt-BR-AntonioNeural',
      pitch: '-14%',
      rate: '-6%',
      label: 'Donato',
      gender: 'M',
      nativeAzureVoice: 'pt-BR-DonatoNeural'
    };
  }
  if (v.includes('humberto')) {
    return {
      key: 'humberto_br',
      voiceName: 'pt-BR-AntonioNeural',
      pitch: '+6%',
      rate: '+2%',
      label: 'Humberto',
      gender: 'M',
      nativeAzureVoice: 'pt-BR-HumbertoNeural'
    };
  }
  if (v.includes('masc') || v.includes('antonio')) {
    return {
      key: 'masculina_br',
      voiceName: 'pt-BR-AntonioNeural',
      pitch: '+0Hz',
      rate: '-2%',
      label: 'Antônio',
      gender: 'M',
      nativeAzureVoice: 'pt-BR-AntonioNeural'
    };
  }
  return {
    key: 'feminina_br',
    voiceName: 'pt-BR-FranciscaNeural',
    pitch: '+0Hz',
    rate: '-2%',
    label: 'Francisca',
    gender: 'F',
    nativeAzureVoice: 'pt-BR-FranciscaNeural'
  };
}

function generateSecMsGecToken() {
  const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
  const WIN_EPOCH = 11644473600;
  let ticks = Math.floor(Date.now() / 1000) + WIN_EPOCH;
  ticks -= ticks % 300;
  const ticks100ns = BigInt(ticks) * 10000000n;
  const strToHash = `${ticks100ns.toString()}${TRUSTED_CLIENT_TOKEN}`;
  return crypto.createHash('sha256').update(strToHash, 'ascii').digest('hex').toUpperCase();
}

function escapeXmlText(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function synthesizeEdgeNeuralTTSOnce(texto, voiceProfile, timeoutMs = 5500) {
  const profile = typeof voiceProfile === 'string'
    ? { voiceName: voiceProfile, pitch: '+0Hz', rate: '-2%' }
    : (voiceProfile || { voiceName: 'pt-BR-FranciscaNeural', pitch: '+0Hz', rate: '-2%' });
  const voiceName = profile.voiceName || 'pt-BR-FranciscaNeural';
  const pitch = profile.pitch || '+0Hz';
  const rate = profile.rate || '-2%';

  return new Promise((resolve, reject) => {
    if (!WebSocketLib) return reject(new Error('ws module unavailable'));
    const connId = crypto.randomBytes(16).toString('hex');
    const reqId = crypto.randomBytes(16).toString('hex');
    const muid = crypto.randomBytes(16).toString('hex').toUpperCase();
    const secMsGec = generateSecMsGecToken();
    const CHROMIUM_FULL_VERSION = '143.0.3650.75';
    const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
    const wsUrl =
      `wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1` +
      `?Ocp-Apim-Subscription-Key=${TRUSTED_CLIENT_TOKEN}` +
      `&Sec-MS-GEC=${secMsGec}` +
      `&Sec-MS-GEC-Version=1-${CHROMIUM_FULL_VERSION}` +
      `&ConnectionId=${connId}`;

    const audioChunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { ws.close(); } catch (e) {}
        reject(new Error('Edge Neural TTS timeout'));
      }
    }, timeoutMs);

    let ws;
    try {
      ws = new WebSocketLib(wsUrl, {
        headers: {
          'Pragma': 'no-cache',
          'Cache-Control': 'no-cache',
          'Origin': 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
          'Cookie': `muid=${muid};`
        }
      });
    } catch (err) {
      clearTimeout(timer);
      return reject(err);
    }

    ws.on('open', () => {
      const configMsg =
        `X-Timestamp:${new Date().toString()}\r\n` +
        `Content-Type:application/json; charset=utf-8\r\n` +
        `Path:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                outputFormat: 'audio-24khz-48kbitrate-mono-mp3'
              }
            }
          }
        });
      ws.send(configMsg);

      const ssml =
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='pt-BR'>` +
        `<voice name='${voiceName}'>` +
        `<prosody pitch='${pitch}' rate='${rate}' volume='+0%'>${escapeXmlText(texto)}</prosody>` +
        `</voice></speak>`;

      const ssmlMsg =
        `X-RequestId:${reqId}\r\n` +
        `Content-Type:application/ssml+xml\r\n` +
        `X-Timestamp:${new Date().toString()}Z\r\n` +
        `Path:ssml\r\n\r\n` +
        ssml;
      ws.send(ssmlMsg);
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (buf.length < 2) return;
        const headerLen = buf.readUInt16BE(0);
        if (buf.length > 2 + headerLen) {
          const headerStr = buf.subarray(2, 2 + headerLen).toString('utf8');
          if (headerStr.includes('Path:audio')) {
            audioChunks.push(buf.subarray(2 + headerLen));
          }
        }
      } else {
        const str = data.toString('utf8');
        if (str.includes('Path:turn.end')) {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            try { ws.close(); } catch (e) {}
            const fullBuf = Buffer.concat(audioChunks);
            if (fullBuf.length > 100) {
              resolve(fullBuf.toString('base64'));
            } else {
              reject(new Error('Edge TTS returned empty audio'));
            }
          }
        }
      }
    });

    ws.on('unexpected-response', (req, res) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        try { ws.close(); } catch (e) {}
        reject(new Error(`Edge TTS HTTP ${res.statusCode}`));
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    ws.on('close', () => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        const fullBuf = Buffer.concat(audioChunks);
        if (fullBuf.length > 100) {
          resolve(fullBuf.toString('base64'));
        } else {
          reject(new Error('Edge TTS closed before turn.end'));
        }
      }
    });
  });
}

async function synthesizeEdgeNeuralTTS(texto, voiceProfile) {
  try {
    return await synthesizeEdgeNeuralTTSOnce(texto, voiceProfile, 3800);
  } catch (firstErr) {
    // Segunda tentativa imediata em caso de oscilação de rede
    return await synthesizeEdgeNeuralTTSOnce(texto, voiceProfile, 2500);
  }
}

async function synthesizeGooglePtBrTTS(texto) {
  if (!googleTTS) throw new Error('google-tts-api não disponível');
  const results = await googleTTS.getAllAudioBase64(texto, {
    lang: 'pt-BR',
    slow: false,
    host: 'https://translate.google.com',
    timeout: 6000,
    splitPunct: ',.?!;:'
  });
  const segments = results.map(item => item.base64).filter(Boolean);
  const buffers = segments.map(b64 => Buffer.from(b64, 'base64'));
  const combined = Buffer.concat(buffers);
  if (!combined.length) throw new Error('Google TTS retornou áudio vazio');
  return { audioBase64: combined.toString('base64'), segments };
}

async function handleTtsRequest(req, res) {
  try {
    const rl = checkRateLimit('tts', getClientIp(req), 60, 60 * 1000);
    if (!rl.allowed) {
      return res.status(429).json({ error: 'Limite de chamadas de voz excedido temporariamente.' });
    }
    const rawTexto = (req.body && req.body.texto) || (req.query && req.query.texto) || '';
    const voz = (req.body && req.body.voz) || (req.query && req.query.voz) || 'feminina_br';
    const texto = String(rawTexto).trim().slice(0, 300);
    if (!texto) {
      return res.status(400).json({ error: 'Texto é obrigatório para síntese de voz' });
    }

    const cacheKey = `${voz}::${texto}`;
    if (TTS_CACHE.has(cacheKey)) {
      return res.json(TTS_CACHE.get(cacheKey));
    }

    const voiceProfile = getEdgeVoiceProfile(voz);
    const edgeVoice = voiceProfile.voiceName;
    let audioBase64 = null;
    let audioSegments = null;
    let provider = 'edge-neural';

    try {
      audioBase64 = await synthesizeEdgeNeuralTTS(texto, voiceProfile);
    } catch (edgeErr) {
      // Fallback imediato para Google TTS Português do Brasil (natural pt-BR)
      provider = 'google-pt-br';
      const gRes = await synthesizeGooglePtBrTTS(texto);
      audioBase64 = gRes.audioBase64;
      audioSegments = gRes.segments && gRes.segments.length > 1 ? gRes.segments : null;
    }

    const payload = {
      audioBase64,
      audioSegments,
      provider,
      voz,
      edgeVoice,
      voiceLabel: voiceProfile.label,
      gender: voiceProfile.gender
    };

    // Só armazena no cache quando vier da voz Neural (evita cachear fallback)
    if (provider === 'edge-neural') {
      if (TTS_CACHE.size >= TTS_CACHE_MAX) {
        const firstKey = TTS_CACHE.keys().next().value;
        if (firstKey) TTS_CACHE.delete(firstKey);
      }
      TTS_CACHE.set(cacheKey, payload);
    }

    res.json(payload);
  } catch (error) {
    console.warn('[TTS] Falha ao sintetizar no servidor:', error.message);
    res.status(502).json({ error: error.message });
  }
}

app.post('/api/tts', handleTtsRequest);
app.get('/api/tts', handleTtsRequest);
// ====== FIM VOZ NEURAL BRASILEIRA ======

// ====== AGENDAMENTOS ======

// GET - Estatísticas de Coletas de Sangue
app.get('/api/agendamentos/coletas/stats', async (req, res) => {
  try {
    const { data } = req.query;
    if (!data) return res.status(400).json({ error: 'Data é obrigatória' });
    const result = await pool.query(
      "SELECT status, COUNT(*) as count FROM agendamentos WHERE tipo_atendimento = 'Coleta de Sangue' AND data_agendamento = $1 GROUP BY status",
      [data]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET - Dashboard semanal de Coletas de Sangue (agendado vs realizado)
app.get('/api/dashboard/coletas-semanal', requireManagerOrAdmin, async (req, res) => {
  try {
    const { semanas } = req.query;
    const numSemanas = parseInt(semanas) || 4;
    
    // Buscar dados diários de coletas das últimas N semanas
    const result = await pool.query(
      `SELECT 
         data_agendamento,
         COUNT(*) as agendados,
         COUNT(*) FILTER (WHERE status IN ('confirmado', 'realizado', 'lembrete_enviado')) as realizados,
         COUNT(*) FILTER (WHERE status = 'faltou') as faltas,
         COUNT(*) FILTER (WHERE status = 'pendente') as pendentes,
         COUNT(*) FILTER (WHERE status = 'cancelado') as cancelados
       FROM agendamentos 
       WHERE tipo_atendimento = 'Coleta de Sangue'
         AND data_agendamento >= (CURRENT_DATE - ($1 * 7 || ' days')::interval)
         AND data_agendamento <= CURRENT_DATE
       GROUP BY data_agendamento
       ORDER BY data_agendamento ASC`,
      [numSemanas]
    );
    
    // Agrupar por semana
    const semanaMap = {};
    result.rows.forEach(row => {
      const date = new Date(row.data_agendamento);
      // Calcular o início da semana (segunda-feira)
      const dayOfWeek = date.getDay();
      const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      const monday = new Date(date);
      monday.setDate(date.getDate() + mondayOffset);
      const weekKey = monday.toISOString().split('T')[0];
      
      if (!semanaMap[weekKey]) {
        semanaMap[weekKey] = { 
          inicio: weekKey, 
          dias: [],
          totalAgendados: 0, 
          totalRealizados: 0, 
          totalFaltas: 0,
          totalPendentes: 0,
          totalCancelados: 0
        };
      }
      
      const dia = {
        data: row.data_agendamento,
        agendados: parseInt(row.agendados),
        realizados: parseInt(row.realizados),
        faltas: parseInt(row.faltas),
        pendentes: parseInt(row.pendentes),
        cancelados: parseInt(row.cancelados)
      };
      semanaMap[weekKey].dias.push(dia);
      semanaMap[weekKey].totalAgendados += dia.agendados;
      semanaMap[weekKey].totalRealizados += dia.realizados;
      semanaMap[weekKey].totalFaltas += dia.faltas;
      semanaMap[weekKey].totalPendentes += dia.pendentes;
      semanaMap[weekKey].totalCancelados += dia.cancelados;
    });
    
    res.json({
      metaDiaria: 12,
      metaSemanal: 36,
      diasColetaPorSemana: 3,
      semanas: Object.values(semanaMap)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET - Dashboard de Coletas para controle manual (entrada manual de dados)
app.get('/api/dashboard/coletas-manual', requireManagerOrAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM coletas_controle ORDER BY data_coleta ASC`
    );
    res.json(result.rows);
  } catch (error) {
    // Tabela pode não existir ainda
    res.json([]);
  }
});

// POST - Salvar registro manual de coleta
app.post('/api/dashboard/coletas-manual', requireManagerOrAdmin, async (req, res) => {
  try {
    // Criar tabela se não existir
    await pool.query(`
      CREATE TABLE IF NOT EXISTS coletas_controle (
        id SERIAL PRIMARY KEY,
        data_coleta DATE NOT NULL,
        agendados INTEGER NOT NULL DEFAULT 0,
        realizados INTEGER NOT NULL DEFAULT 0,
        faltas INTEGER NOT NULL DEFAULT 0,
        observacoes TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(data_coleta)
      )
    `);
    
    const { data_coleta, agendados, realizados, faltas, observacoes } = req.body;
    if (!data_coleta) return res.status(400).json({ error: 'Data é obrigatória' });
    
    const result = await pool.query(
      `INSERT INTO coletas_controle (data_coleta, agendados, realizados, faltas, observacoes)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (data_coleta) 
       DO UPDATE SET agendados = $2, realizados = $3, faltas = $4, observacoes = $5, created_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [data_coleta, agendados || 0, realizados || 0, faltas || 0, observacoes || null]
    );
    
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE - Remover registro manual de coleta
app.delete('/api/dashboard/coletas-manual/:id', requireManagerOrAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query('DELETE FROM coletas_controle WHERE id = $1', [id]);
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET – listar agendamentos com filtros
app.get('/api/agendamentos', async (req, res) => {
  try {
    const { data, profissional, status: statusFilter } = req.query;
    let query = 'SELECT * FROM agendamentos WHERE 1=1';
    const params = [];
    let idx = 1;

    if (data) {
      query += ` AND data_agendamento = $${idx}`;
      params.push(data);
      idx++;
    }
    if (profissional) {
      query += ` AND profissional = $${idx}`;
      params.push(profissional);
      idx++;
    }
    if (statusFilter) {
      query += ` AND status = $${idx}`;
      params.push(statusFilter);
      idx++;
    }

    query += ' ORDER BY data_agendamento ASC, horario ASC LIMIT 2000';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (error) {
    responderErroInterno(res, 'GET /api/agendamentos', error);
  }
});

// Helpers de sincronização automática de presença / realização em agendamentos
function normalizarNomeComparacao(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function obterDataHojeRecifeIso() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Recife' }).format(new Date());
}

async function marcarPresencaAgendamentoHoje(dbPool, nomePaciente) {
  try {
    const normAlvo = normalizarNomeComparacao(nomePaciente);
    if (!normAlvo || normAlvo.length < 3) return 0;
    const hoje = obterDataHojeRecifeIso();
    const res = await dbPool.query(
      `SELECT id, nome FROM agendamentos
       WHERE data_agendamento = $1
         AND status IN ('pendente', 'lembrete_enviado', 'confirmado', 'reagendado')`,
      [hoje]
    );
    const ids = (res.rows || [])
      .filter(r => normalizarNomeComparacao(r.nome) === normAlvo)
      .map(r => Number(r.id))
      .filter(n => Number.isInteger(n) && n > 0);
    if (!ids.length) return 0;
    const upd = await dbPool.query(
      `UPDATE agendamentos
       SET status = 'presente',
           presente_em = COALESCE(presente_em, CURRENT_TIMESTAMP)
       WHERE id = ANY($1::int[])`,
      [ids]
    );
    return upd.rowCount || ids.length;
  } catch (err) {
    console.warn('[agendamentos] marcarPresencaAgendamentoHoje falhou:', err.message);
    return 0;
  }
}

async function marcarAgendamentoRealizadoHoje(dbPool, nomePaciente) {
  try {
    const normAlvo = normalizarNomeComparacao(nomePaciente);
    if (!normAlvo || normAlvo.length < 3) return 0;
    const hoje = obterDataHojeRecifeIso();
    const res = await dbPool.query(
      `SELECT id, nome FROM agendamentos
       WHERE data_agendamento = $1
         AND status IN ('presente', 'confirmado', 'lembrete_enviado', 'pendente', 'reagendado')`,
      [hoje]
    );
    const ids = (res.rows || [])
      .filter(r => normalizarNomeComparacao(r.nome) === normAlvo)
      .map(r => Number(r.id))
      .filter(n => Number.isInteger(n) && n > 0);
    if (!ids.length) return 0;
    const upd = await dbPool.query(
      `UPDATE agendamentos
       SET status = 'realizado',
           presente_em = COALESCE(presente_em, CURRENT_TIMESTAMP)
       WHERE id = ANY($1::int[])`,
      [ids]
    );
    return upd.rowCount || ids.length;
  } catch (err) {
    console.warn('[agendamentos] marcarAgendamentoRealizadoHoje falhou:', err.message);
    return 0;
  }
}

// GET – buscar histórico recente e faltas de um paciente (para detecção de reagendamento, duplicidade e reincidência)
app.get('/api/agendamentos/buscar-paciente', async (req, res) => {
  try {
    const normNome = normalizarNomeComparacao(req.query?.nome || '');
    const telDigits = String(req.query?.telefone || '').replace(/\D/g, '');
    const telUlt8 = telDigits.length >= 8 ? telDigits.slice(-8) : '';

    if (!normNome && !telUlt8) {
      return res.json({ recentes: [], total_faltas: 0 });
    }

    const rRec = await pool.query(
      `SELECT id, nome, telefone, data_agendamento, horario, profissional, tipo_atendimento, status, equipe, data_original, horario_original
       FROM agendamentos
       WHERE data_agendamento >= (CURRENT_DATE - INTERVAL '60 days')
       ORDER BY data_agendamento DESC, horario DESC
       LIMIT 300`
    );
    const casaPaciente = row => {
      const nRow = normalizarNomeComparacao(row.nome);
      if (normNome && normNome.length >= 3 && nRow === normNome) return true;
      if (telUlt8) {
        const dRow = String(row.telefone || '').replace(/\D/g, '');
        if (dRow.length >= 8 && dRow.slice(-8) === telUlt8) return true;
      }
      return false;
    };
    const recentes = (rRec.rows || []).filter(casaPaciente).slice(0, 15);

    const rFaltas = await pool.query(
      `SELECT id, nome, telefone
       FROM agendamentos
       WHERE status = 'faltou'
         AND data_agendamento >= (CURRENT_DATE - INTERVAL '365 days')
       LIMIT 1000`
    );
    const totalFaltas = (rFaltas.rows || []).filter(casaPaciente).length;

    res.json({ recentes, total_faltas: totalFaltas });
  } catch (error) {
    responderErroInterno(res, 'GET /api/agendamentos/buscar-paciente', error);
  }
});

// PUT – marcar faltas em lote mediante confirmação explícita do operador
app.put('/api/agendamentos/marcar-faltas', async (req, res) => {
  try {
    const rawIds = req.body?.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return res.status(400).json({ error: 'Informe ao menos um ID de agendamento para marcar falta.' });
    }
    const ids = [...new Set(rawIds.map(x => Number(x)).filter(n => Number.isInteger(n) && n > 0))].slice(0, 200);
    if (!ids.length) {
      return res.status(400).json({ error: 'Nenhum ID válido informado.' });
    }
    const result = await pool.query(
      `UPDATE agendamentos
       SET status = 'faltou'
       WHERE id = ANY($1::int[])
         AND status IN ('pendente', 'lembrete_enviado', 'confirmado', 'reagendado')
       RETURNING id, nome, status`,
      [ids]
    );
    res.json({ ok: true, atualizados: result.rows.length, itens: result.rows });
  } catch (error) {
    responderErroInterno(res, 'PUT /api/agendamentos/marcar-faltas', error);
  }
});

// POST – criação em lote de agendamentos vindos do PEC (com deduplicação exata; permite telefone vazio para preenchimento posterior)
app.post('/api/agendamentos/lote', async (req, res) => {
  try {
    const rawItens = req.body?.itens;
    if (!Array.isArray(rawItens) || rawItens.length === 0 || rawItens.length > 80) {
      return res.status(400).json({ error: 'Envie uma lista com 1 a 80 agendamentos.' });
    }
    const criados = [];
    let duplicados = 0;
    let invalidos = 0;

    for (const item of rawItens) {
      const nome = String(item?.nome || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      const telefone = String(item?.telefone || '').trim().slice(0, 30);
      const dataAg = String(item?.data_agendamento || '').trim().slice(0, 10);
      const horaRaw = String(item?.horario || '').trim().slice(0, 5);
      const horario = /^\d{2}:\d{2}$/.test(horaRaw) ? horaRaw : '08:00';
      if (!nome || !/^\d{4}-\d{2}-\d{2}$/.test(dataAg)) {
        invalidos += 1;
        continue;
      }
      const dupRes = await pool.query(
        `SELECT id FROM agendamentos
         WHERE LOWER(TRIM(nome)) = LOWER(TRIM($1))
           AND data_agendamento = $2
           AND horario = $3
           AND status <> 'cancelado'
         LIMIT 1`,
        [nome, dataAg, horario]
      );
      if (dupRes.rows.length > 0) {
        duplicados += 1;
        continue;
      }
      const insRes = await pool.query(
        `INSERT INTO agendamentos (nome, telefone, data_agendamento, horario, profissional, tipo_atendimento, template, observacoes, equipe)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [
          nome,
          telefone,
          dataAg,
          horario,
          item?.profissional ? String(item.profissional).trim().slice(0, 140) : null,
          item?.tipo_atendimento ? String(item.tipo_atendimento).trim().slice(0, 80) : 'Consulta',
          item?.template ? String(item.template).trim().slice(0, 40) : 'lembrete_d1',
          item?.observacoes ? String(item.observacoes).trim().slice(0, 300) : null,
          item?.equipe ? String(item.equipe).trim().slice(0, 60) : null
        ]
      );
      if (insRes.rows[0]) criados.push(insRes.rows[0]);
    }

    res.status(201).json({ ok: true, criados, duplicados, invalidos, ignorados: duplicados + invalidos });
  } catch (error) {
    responderErroInterno(res, 'POST /api/agendamentos/lote', error);
  }
});

// GET – buscar agendamento específico por ID numérico (sem sombrear subrotas como /historico ou /coletas/stats)
app.get('/api/agendamentos/:id', async (req, res, next) => {
  const rawId = String(req.params.id || '');
  if (!/^\d+$/.test(rawId)) return next();
  try {
    const id = parseInt(rawId, 10);
    const result = await pool.query('SELECT * FROM agendamentos WHERE id = $1', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Agendamento não encontrado' });
    }
    res.json(result.rows[0]);
  } catch (error) {
    responderErroInterno(res, 'GET /api/agendamentos/:id', error);
  }
});

// POST – criar agendamento
app.post('/api/agendamentos', async (req, res) => {
  try {
    const { nome, telefone, data_agendamento, horario, profissional, tipo_atendimento, template, observacoes, checklist_exames, equipe } = req.body;
    if (!nome || !telefone || !data_agendamento || !horario) {
      return res.status(400).json({ error: 'Nome, telefone, data e horário são obrigatórios' });
    }
    const result = await pool.query(
      `INSERT INTO agendamentos (nome, telefone, data_agendamento, horario, profissional, tipo_atendimento, template, observacoes, checklist_exames, equipe)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [nome, telefone, data_agendamento, horario, profissional || null, tipo_atendimento || null, template || 'lembrete', observacoes || null, checklist_exames || null, equipe || null]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT – atualizar status
app.put('/api/agendamentos/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    if (!status) {
      return res.status(400).json({ error: 'Status é obrigatório' });
    }
    const result = await pool.query(
      'UPDATE agendamentos SET status = $2 WHERE id = $1 RETURNING *',
      [id, status]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Agendamento não encontrado' });
    }
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT - Editar Contato (nome e telefone) do Agendamento
app.put('/api/agendamentos/:id/edit', async (req, res) => {
  try {
    const { id } = req.params;
    const { nome, telefone } = req.body;
    if (!nome || !telefone) {
      return res.status(400).json({ error: 'Nome e telefone são obrigatórios' });
    }
    const result = await pool.query(
      'UPDATE agendamentos SET nome = $1, telefone = $2 WHERE id = $3 RETURNING *',
      [nome, telefone, id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Agendamento não encontrado' });
    }
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT - Editar Envio (Cancelar ou Reagendar individualmente)
app.put('/api/agendamentos/:id/editar-envio', async (req, res) => {
  try {
    const { id } = req.params;
    const { status, motivo, nova_data, novo_horario, setor } = req.body;
    if (!['cancelado', 'reagendado'].includes(status)) {
      return res.status(400).json({ error: 'Status deve ser cancelado ou reagendado' });
    }
    if (status === 'reagendado' && (!nova_data || !novo_horario)) {
      return res.status(400).json({ error: 'Nova data e novo horário são obrigatórios para reagendamento' });
    }

    const atualRes = await pool.query('SELECT * FROM agendamentos WHERE id = $1', [id]);
    if (atualRes.rows.length === 0) {
      return res.status(404).json({ error: 'Agendamento não encontrado' });
    }
    const agendAtual = atualRes.rows[0];

    // Validação de regra: permite nova data ou novo horário no mesmo dia (bloqueia apenas se ambos forem idênticos)
    if (status === 'reagendado') {
      const novaDataStr = String(nova_data || '').trim().slice(0, 10);
      const novoHorarioStr = String(novo_horario || '').trim().slice(0, 5);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(novaDataStr) || !/^\d{2}:\d{2}$/.test(novoHorarioStr)) {
        return res.status(400).json({ error: 'Informe uma nova data (AAAA-MM-DD) e novo horário (HH:MM) válidos.' });
      }
      const dataAtualStr = agendAtual.data_agendamento ? new Date(agendAtual.data_agendamento).toISOString().split('T')[0] : '';
      const horaAtualStr = String(agendAtual.horario || '').trim().slice(0, 5);
      if (novaDataStr === dataAtualStr && novoHorarioStr === horaAtualStr) {
        return res.status(400).json({ error: 'Informe uma nova data ou um novo horário diferente do agendamento atual.' });
      }
    }

    // Identificação do dispositivo e usuário
    const deviceId = getDeviceId(req);
    let deviceNome = 'Sem nome';
    if (deviceId) {
      const dRes = await pool.query('SELECT nome FROM dispositivos WHERE id = $1', [deviceId]);
      if (dRes.rows.length > 0 && dRes.rows[0].nome) {
        deviceNome = dRes.rows[0].nome;
      }
    }
    const usuarioStr = `${deviceNome}${setor ? ' (' + setor + ')' : ''}`;

    let query = '';
    let params = [];
    if (status === 'cancelado') {
      query = `UPDATE agendamentos 
               SET status = 'cancelado',
                   motivo_cancelamento = $2,
                   cancelado_em = CURRENT_TIMESTAMP,
                   cancelado_por = $3
               WHERE id = $1 
               RETURNING *`;
      params = [id, motivo || null, deviceNome];
    } else {
      const dataOrig = agendAtual.data_original || agendAtual.data_agendamento;
      const horaOrig = agendAtual.horario_original || agendAtual.horario;
      query = `UPDATE agendamentos 
               SET status = 'reagendado',
                   data_original = $2,
                   horario_original = $3,
                   data_agendamento = $4,
                   horario = $5,
                   motivo_cancelamento = $6,
                   reagendado_em = CURRENT_TIMESTAMP,
                   cancelado_por = $7
               WHERE id = $1 
               RETURNING *`;
      params = [id, dataOrig, horaOrig, nova_data, novo_horario, motivo || null, deviceNome];
    }

    const result = await pool.query(query, params);
    const atualizado = result.rows[0];

    // Registrar no histórico com dispositivo e usuário
    const histRes = await pool.query(
      `INSERT INTO agendamento_historico 
       (agendamento_id, paciente, telefone, tipo_atendimento, profissional, status_anterior, novo_status, motivo, data_anterior, horario_anterior, nova_data, novo_horario, em_lote, dispositivo_id, usuario)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, false, $13, $14)
       RETURNING id`,
      [
        agendAtual.id,
        agendAtual.nome,
        agendAtual.telefone,
        agendAtual.tipo_atendimento,
        agendAtual.profissional,
        agendAtual.status,
        status,
        motivo || null,
        agendAtual.data_agendamento,
        agendAtual.horario,
        status === 'reagendado' ? nova_data : null,
        status === 'reagendado' ? novo_horario : null,
        deviceId,
        usuarioStr
      ]
    );

    atualizado.snapshot_anterior = [{
      id: agendAtual.id,
      nome: agendAtual.nome,
      status: agendAtual.status,
      data_agendamento: agendAtual.data_agendamento,
      horario: agendAtual.horario,
      data_original: agendAtual.data_original,
      horario_original: agendAtual.horario_original,
      motivo_cancelamento: agendAtual.motivo_cancelamento,
      cancelado_em: agendAtual.cancelado_em,
      reagendado_em: agendAtual.reagendado_em,
      cancelado_por: agendAtual.cancelado_por
    }];
    atualizado.historico_ids = histRes.rows.map(r => r.id);

    res.json(atualizado);
  } catch (error) {
    console.error('Erro ao editar envio:', error);
    res.status(500).json({ error: error.message });
  }
});

// PUT - Editar Envio em Lote (por Categoria e Data)
app.put('/api/agendamentos/batch-editar-envio', async (req, res) => {
  try {
    const { tipo_atendimento, data, status, motivo, nova_data, novo_horario, setor } = req.body;
    if (!tipo_atendimento || !data || !status) {
      return res.status(400).json({ error: 'tipo_atendimento, data e status são obrigatórios' });
    }
    if (!['cancelado', 'reagendado'].includes(status)) {
      return res.status(400).json({ error: 'Status deve ser cancelado ou reagendado' });
    }
    if (status === 'reagendado' && (!nova_data || !novo_horario)) {
      return res.status(400).json({ error: 'Nova data e novo horário são obrigatórios para reagendamento' });
    }
    if (status === 'reagendado' && nova_data <= data) {
      return res.status(400).json({ error: 'A nova data deve ser posterior à data original da consulta.' });
    }

    // Identificação do dispositivo e usuário
    const deviceId = getDeviceId(req);
    let deviceNome = 'Sem nome';
    if (deviceId) {
      const dRes = await pool.query('SELECT nome FROM dispositivos WHERE id = $1', [deviceId]);
      if (dRes.rows.length > 0 && dRes.rows[0].nome) {
        deviceNome = dRes.rows[0].nome;
      }
    }
    const usuarioStr = `${deviceNome}${setor ? ' (' + setor + ')' : ''}`;

    // Busca agendamentos da categoria e data que não estejam cancelados
    const buscaRes = await pool.query(
      `SELECT * FROM agendamentos 
       WHERE tipo_atendimento = $1 AND data_agendamento = $2 AND status != 'cancelado'
       ORDER BY horario ASC`,
      [tipo_atendimento, data]
    );

    const alvos = buscaRes.rows;
    if (alvos.length === 0) {
      return res.status(404).json({ error: 'Nenhum agendamento encontrado para a categoria e data fornecidas' });
    }

    const snapshotAnterior = alvos.map(a => ({
      id: a.id,
      nome: a.nome,
      status: a.status,
      data_agendamento: a.data_agendamento,
      horario: a.horario,
      data_original: a.data_original,
      horario_original: a.horario_original,
      motivo_cancelamento: a.motivo_cancelamento,
      cancelado_em: a.cancelado_em,
      reagendado_em: a.reagendado_em,
      cancelado_por: a.cancelado_por
    }));
    const historicoIds = [];
    const editados = [];

    for (const agendAtual of alvos) {
      let query = '';
      let params = [];
      if (status === 'cancelado') {
        query = `UPDATE agendamentos 
                 SET status = 'cancelado',
                     motivo_cancelamento = $2,
                     cancelado_em = CURRENT_TIMESTAMP,
                     cancelado_por = $3
                 WHERE id = $1 
                 RETURNING *`;
        params = [agendAtual.id, motivo || null, deviceNome];
      } else {
        const dataOrig = agendAtual.data_original || agendAtual.data_agendamento;
        const horaOrig = agendAtual.horario_original || agendAtual.horario;
        query = `UPDATE agendamentos 
                 SET status = 'reagendado',
                     data_original = $2,
                     horario_original = $3,
                     data_agendamento = $4,
                     horario = $5,
                     motivo_cancelamento = $6,
                     reagendado_em = CURRENT_TIMESTAMP,
                     cancelado_por = $7
                 WHERE id = $1 
                 RETURNING *`;
        params = [agendAtual.id, dataOrig, horaOrig, nova_data, novo_horario, motivo || null, deviceNome];
      }

      const r = await pool.query(query, params);
      editados.push(r.rows[0]);

      const histRow = await pool.query(
        `INSERT INTO agendamento_historico 
         (agendamento_id, paciente, telefone, tipo_atendimento, profissional, status_anterior, novo_status, motivo, data_anterior, horario_anterior, nova_data, novo_horario, em_lote, dispositivo_id, usuario)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, true, $13, $14)
         RETURNING id`,
        [
          agendAtual.id,
          agendAtual.nome,
          agendAtual.telefone,
          agendAtual.tipo_atendimento,
          agendAtual.profissional,
          agendAtual.status,
          status,
          motivo || null,
          agendAtual.data_agendamento,
          agendAtual.horario,
          status === 'reagendado' ? nova_data : null,
          status === 'reagendado' ? novo_horario : null,
          deviceId,
          usuarioStr
        ]
      );
      if (histRow.rows[0]?.id) historicoIds.push(histRow.rows[0].id);
    }

    res.json({
      total: editados.length,
      agendamentos: editados,
      snapshot_anterior: snapshotAnterior,
      historico_ids: historicoIds
    });
  } catch (error) {
    console.error('Erro em lote editar envio:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST - Reverter / Desfazer alteração em lote (ou individual) de agendamentos
app.post('/api/agendamentos/reverter-lote', async (req, res) => {
  const client = await pool.connect();
  try {
    const { snapshot_anterior, historico_ids } = req.body || {};
    if (!Array.isArray(snapshot_anterior) || snapshot_anterior.length === 0) {
      return res.status(400).json({ error: 'Nenhum dado de agendamento anterior para reverter.' });
    }

    await client.query('BEGIN');

    let revertidos = 0;
    for (const snap of snapshot_anterior) {
      if (!snap || !snap.id) continue;
      const r = await client.query(
        `UPDATE agendamentos
         SET status = $2,
             data_agendamento = $3,
             horario = $4,
             data_original = $5,
             horario_original = $6,
             motivo_cancelamento = $7,
             cancelado_em = $8,
             reagendado_em = $9,
             cancelado_por = $10
         WHERE id = $1
         RETURNING id`,
        [
          snap.id,
          snap.status || 'pendente',
          snap.data_agendamento,
          snap.horario,
          snap.data_original || null,
          snap.horario_original || null,
          snap.motivo_cancelamento || null,
          snap.cancelado_em || null,
          snap.reagendado_em || null,
          snap.cancelado_por || null
        ]
      );
      if (r.rowCount > 0) revertidos++;
    }

    if (Array.isArray(historico_ids) && historico_ids.length > 0) {
      const idsValidos = historico_ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
      if (idsValidos.length > 0) {
        await client.query(
          `DELETE FROM agendamento_historico WHERE id = ANY($1::int[])`,
          [idsValidos]
        );
      }
    }

    await client.query('COMMIT');
    res.json({
      message: `${revertidos} agendamento(s) restaurado(s) ao estado original com sucesso!`,
      revertidos
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Erro ao reverter lote de agendamentos:', error);
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// POST – check-in rápido em 1 clique do agendamento para a fila do setor
app.post('/api/agendamentos/:id/enviar-fila', async (req, res) => {
  const client = await pool.connect();
  try {
    await garantirColunasEscuta(client);
    const { id } = req.params;
    if (!req.session && !isManagerOrAdminAuthorized(req)) {
      return res.status(401).json({ error: 'Sessão não autenticada.' });
    }

    await client.query('BEGIN');
    const agRes = await client.query('SELECT * FROM agendamentos WHERE id = $1 FOR UPDATE', [id]);
    if (agRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Agendamento não encontrado' });
    }
    const ag = agRes.rows[0];

    if (ag.patient_fila_id) {
      const existRes = await client.query(
        `SELECT id, setor, status FROM patients WHERE id = $1 AND status <> 'desistencia'`,
        [ag.patient_fila_id]
      );
      if (existRes.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: `${ag.nome} já foi enviado(a) para a fila (${existRes.rows[0].setor}).`
        });
      }
    }

    const tipoNorm = String(ag.tipo_atendimento || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const profNorm = String(ag.profissional || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

    let setorDest = req.body?.setor || 'Médico';
    let tipoAtendDest = ag.tipo_atendimento || 'Consulta';
    let profDest = ag.profissional || null;
    let examesColeta = null;

    if (!req.body?.setor) {
      if (tipoNorm.includes('coleta')) {
        setorDest = 'Téc. Enfermagem';
        tipoAtendDest = 'Coleta';
        if (!profDest) profDest = 'Cintia';
        const codigos = extrairCodigosExamesDeTexto(ag.checklist_exames || '');
        if (codigos.length > 0) {
          examesColeta = normalizarPayloadExamesColeta({ exames: codigos });
        }
      } else if (tipoNorm.includes('odont') || profNorm.includes('juliana')) {
        setorDest = 'Odontologia';
        tipoAtendDest = 'Consulta';
        if (!profDest) profDest = 'Dra. Juliana Cavalcante';
      } else if (
        tipoNorm.includes('enferm') ||
        tipoNorm.includes('pre-natal') ||
        tipoNorm.includes('prenatal') ||
        tipoNorm.includes('puericultura') ||
        profNorm.includes('mariana') ||
        profNorm.includes('jorge') ||
        profNorm.includes('lucelia') ||
        profNorm.includes('renata')
      ) {
        setorDest = 'Enfermagem';
      } else if (tipoNorm === 'exame') {
        setorDest = 'Téc. Enfermagem';
        tipoAtendDest = 'Procedimento';
      } else if (profDest) {
        const profCadRes = await client.query(
          `SELECT setor FROM profissionais_cadastro WHERE LOWER(TRIM(nome)) = LOWER(TRIM($1)) LIMIT 1`,
          [profDest]
        );
        if (profCadRes.rows[0]?.setor && SETORES.includes(profCadRes.rows[0].setor)) {
          setorDest = profCadRes.rows[0].setor;
        }
      }
    }

    if (req.body?.exames_coleta) {
      examesColeta = normalizarPayloadExamesColeta(req.body.exames_coleta) || examesColeta;
    }

    const horarioChegada = new Date().toLocaleTimeString('pt-BR', {
      timeZone: 'America/Recife', hour: '2-digit', minute: '2-digit'
    });
    const horarioMarcado = SETORES_HORARIO_MARCADO.includes(setorDest)
      ? normalizarHorarioMarcado(ag.horario)
      : null;

    const pInsert = await client.query(
      `INSERT INTO patients (
         nome, setor, horario, status, prioridade, tipo_prioridade, tipo_atendimento,
         profissional, equipe_paciente, setor_destino, profissional_destino,
         horario_marcado, presenca_confirmada, motivo_primeira_escuta, queixa,
         exames_coleta, updated_at
       )
       VALUES ($1, $2, $3, 'aguardando', 'geral', NULL, $4, $5, $6, $2, $5, $7, true, $8, $8, $9, CURRENT_TIMESTAMP)
       RETURNING *`,
      [
        ag.nome,
        setorDest,
        horarioChegada,
        tipoAtendDest,
        profDest,
        ag.equipe || null,
        horarioMarcado,
        ag.observacoes ? String(ag.observacoes).trim() : null,
        examesColeta ? JSON.stringify(examesColeta) : null
      ]
    );
    const novoPaciente = pInsert.rows[0];
    await reordenarFilaSetor(client, setorDest);

    const agStatusNovo = tipoNorm.includes('coleta') ? 'realizado' : 'confirmado';
    const agUpd = await client.query(
      `UPDATE agendamentos SET status = $2, patient_fila_id = $3 WHERE id = $1 RETURNING *`,
      [id, agStatusNovo, novoPaciente.id]
    );

    await registrarAuditoriaFila(client, req, {
      pacienteId: novoPaciente.id,
      acao: 'checkin_agendamento',
      setor: setorDest,
      valorAnterior: `Agendamento #${ag.id} (${ag.status})`,
      valorNovo: `Fila ${setorDest}${profDest ? ' · ' + profDest : ''}`
    });

    await client.query('COMMIT');
    io.emit('queueUpdate');
    res.status(201).json({
      ok: true,
      patient: novoPaciente,
      agendamento: agUpd.rows[0],
      resumoTubos: calcularResumoTubosColeta(examesColeta)
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// DELETE – excluir agendamento via painel de lembretes D-1 (sem senha, com confirmação no front)
app.delete('/api/agendamentos/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de agendamento inválido' });
    }
    const result = await pool.query('DELETE FROM agendamentos WHERE id = $1 RETURNING *', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Agendamento não encontrado' });
    }
    res.json({ message: 'Agendamento excluído', agendamento: result.rows[0] });
  } catch (error) {
    responderErroInterno(res, 'DELETE /api/agendamentos/:id', error);
  }
});

// DELETE – excluir agendamento (admin)
app.post('/api/agendamentos/:id/delete', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de agendamento inválido' });
    }
    const { senha } = req.body || {};
    if (!isAdminAuthorized(req) && !isValidAdminPass(senha)) {
      return res.status(403).json({ error: 'Senha administrativa incorreta' });
    }
    const result = await pool.query('DELETE FROM agendamentos WHERE id = $1 RETURNING *', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Agendamento não encontrado' });
    }
    res.json({ message: 'Agendamento excluído', agendamento: result.rows[0] });
  } catch (error) {
    responderErroInterno(res, 'POST /api/agendamentos/:id/delete', error);
  }
});

// DELETE – excluir paciente permanentemente (admin)
app.post('/api/patients/:id/delete', async (req, res) => {
  try {
    const { id } = req.params;
    const { senha } = req.body;
    if (!isAdminAuthorized(req) && !isValidAdminPass(senha)) {
      return res.status(403).json({ error: 'Senha administrativa incorreta' });
    }
    const result = await pool.query('DELETE FROM patients WHERE id = $1 RETURNING *', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Paciente não encontrado' });
    }
    const delPat = result.rows[0];
    await registrarAuditoriaFila(pool, req, {
      pacienteId: null,
      acao: 'EXCLUIR_PACIENTE',
      setor: delPat.setor,
      valorAnterior: `${delPat.nome} (#${delPat.id})`,
      valorNovo: 'excluido_admin'
    });
    io.emit('queueUpdate');
    res.json({ message: 'Paciente excluído do banco', patient: result.rows[0] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE – excluir do histórico de chamadas (admin)
app.post('/api/history/:id/delete', async (req, res) => {
  try {
    const { id } = req.params;
    const { senha } = req.body;
    if (!isAdminAuthorized(req) && !isValidAdminPass(senha)) {
      return res.status(403).json({ error: 'Senha administrativa incorreta' });
    }
    const result = await pool.query('DELETE FROM call_history WHERE id = $1 RETURNING *', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Registro não encontrado' });
    }
    const delHist = result.rows[0];
    await registrarAuditoriaFila(pool, req, {
      pacienteId: null,
      acao: 'EXCLUIR_HISTORICO',
      setor: delHist.setor,
      valorAnterior: `${delHist.nome} (#${delHist.id})`,
      valorNovo: 'excluido_admin'
    });
    io.emit('queueUpdate');
    res.json({ message: 'Registro excluído do histórico', record: result.rows[0] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ====== ACOLHIMENTO WORKFLOW ======

// GET fluxo – pacientes do Acolhimento agrupados por etapa
app.get('/api/acolhimento/fluxo', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT *,
              FLOOR(EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0)::int AS espera_minutos
       FROM patients
       WHERE setor = 'Acolhimento' AND status NOT IN ('atendido', 'desistencia')
       ORDER BY
         CASE WHEN risco_clinico = 'vermelho' THEN 0 WHEN risco_clinico = 'amarelo' THEN 1 WHEN risco_clinico = 'verde' THEN 2 WHEN risco_clinico = 'azul' THEN 3 ELSE 2 END ASC,
         COALESCE(nivel_prioridade, 3) ASC,
         CASE WHEN prioridade = 'prioritario' THEN 0 ELSE 1 END ASC,
         created_at ASC`
    );
    await anexarBuscaAtivaDetalhes(result.rows, pool);
    await anexarResumoPrevias(result.rows, pool);
    const grouped = { recepcao: [], primeira_escuta: [], segunda_escuta: [] };
    result.rows.forEach(p => {
      const etapa = agruparEtapaAcolhimento(p.etapa_fluxo);
      grouped[etapa].push(omitirDocumentosPii(p));
    });
    responderJsonComEtag(req, res, grouped);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET relatório do acolhimento (suporta ?data=YYYY-MM-DD opcional e retorna 1ª + 2ª Escuta completas)
app.get('/api/acolhimento/relatorio', async (req, res) => {
  try {
    await garantirColunasEscuta(pool);
    const dataParam = typeof req.query?.data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.data)
      ? req.query.data
      : null;
    const filtroDia = (col) => (dataParam ? sqlDiaRecifeRange(col, '$1::date') : sqlHojeRecifeRange(col));
    const queryParams = dataParam ? [dataParam] : [];

    // Registros de Acolhimento do dia com junção em patients para preservar sempre 1ª e 2ª Escuta
    const finalizadosRaw = await pool.query(
      `SELECT
         ch.*,
         COALESCE(NULLIF(TRIM(ch.motivo_primeira_escuta), ''), NULLIF(TRIM(p.motivo_primeira_escuta), ''), NULLIF(TRIM(ch.queixa), ''), NULLIF(TRIM(p.queixa), '')) AS texto_primeira_escuta,
         COALESCE(NULLIF(TRIM(ch.observacao_segunda_escuta), ''), NULLIF(TRIM(p.observacao_segunda_escuta), '')) AS texto_segunda_escuta,
         COALESCE(NULLIF(TRIM(ch.equipe_paciente), ''), NULLIF(TRIM(p.equipe_paciente), '')) AS equipe_paciente_completa,
         COALESCE(NULLIF(TRIM(ch.acs_responsavel), ''), NULLIF(TRIM(p.acs_responsavel), '')) AS acs_responsavel_completo,
         COALESCE(NULLIF(TRIM(ch.profissional), ''), NULLIF(TRIM(p.profissional_destino), ''), NULLIF(TRIM(ch.medico), '')) AS profissional_exibicao,
         COALESCE(ch.gravidade_final, p.gravidade_final) AS gravidade_final_completa,
         COALESCE(ch.risco_clinico, p.risco_clinico) AS risco_clinico_completo,
         COALESCE(ch.agendamento_realizado, p.agendamento_realizado, false) AS agendamento_completo,
         COALESCE(ch.condicoes_especiais, p.condicoes_especiais) AS condicoes_completas,
         p.setor_destino AS setor_destino_paciente,
         p.etapa_fluxo AS etapa_fluxo_paciente,
         COALESCE(ch.is_intercorrencia_acolhimento, p.is_intercorrencia_acolhimento, false) AS is_intercorrencia_completa
       FROM call_history ch
       LEFT JOIN patients p ON p.id = ch.patient_id
       WHERE ch.setor = 'Acolhimento'
         AND ${filtroDia('ch.created_at')}
       ORDER BY ch.created_at DESC, ch.id DESC`,
      queryParams
    );

    // Deduplica por paciente priorizando o registro mais rico (2ª escuta / encaminhamento / finalização)
    const mapaPacientes = new Map();
    for (const row of finalizadosRaw.rows) {
      const normalized = {
        ...row,
        equipe_paciente: row.equipe_paciente_completa || row.equipe_paciente || null,
        acs_responsavel: row.acs_responsavel_completo || row.acs_responsavel || null,
        profissional: row.profissional_exibicao || row.profissional || row.medico || null,
        gravidade_final: row.gravidade_final_completa || row.gravidade_final || null,
        risco_clinico: row.risco_clinico_completo || row.risco_clinico || null,
        agendamento_realizado: Boolean(row.agendamento_completo),
        condicoes_especiais: row.condicoes_completas || row.condicoes_especiais || null,
        motivo_primeira_escuta: row.texto_primeira_escuta || row.motivo_primeira_escuta || row.queixa || null,
        observacao_segunda_escuta: row.texto_segunda_escuta || row.observacao_segunda_escuta || null,
        is_intercorrencia_acolhimento: Boolean(row.is_intercorrencia_completa)
      };
      const key = row.patient_id ? `id:${row.patient_id}` : `nome:${String(row.nome || '').trim().toLowerCase()}|${row.horario_chamada || row.id}`;
      const score =
        (normalized.observacao_segunda_escuta ? 8 : 0) +
        (normalized.gravidade_final ? 4 : 0) +
        (normalized.is_intercorrencia_acolhimento ? 4 : 0) +
        (normalized.motivo_primeira_escuta ? 2 : 0) +
        (normalized.acs_responsavel ? 1 : 0);
      const prev = mapaPacientes.get(key);
      if (!prev || score > prev._score) {
        normalized._score = score;
        mapaPacientes.set(key, normalized);
      }
    }
    const finalizadosUnicos = Array.from(mapaPacientes.values()).map(({ _score, ...rest }) => rest);

    // Ativos agora
    const ativos = await pool.query(
      `SELECT etapa_fluxo, risco_clinico, COUNT(*) as total
       FROM patients
       WHERE setor = 'Acolhimento' AND status NOT IN ('atendido', 'desistencia')
       GROUP BY etapa_fluxo, risco_clinico`
    );
    // Por ACS
    const porAcs = await pool.query(
      `SELECT acs_responsavel, COUNT(*) as total
       FROM patients
       WHERE setor = 'Acolhimento' AND acs_responsavel IS NOT NULL
       AND ${filtroDia('created_at')}
       GROUP BY acs_responsavel`,
      queryParams
    );
    // Por profissional destino
    const porProf = await pool.query(
      `SELECT profissional_destino, tipo_profissional_destino, COUNT(*) as total
       FROM patients
       WHERE setor = 'Acolhimento' AND profissional_destino IS NOT NULL
       AND ${filtroDia('created_at')}
       GROUP BY profissional_destino, tipo_profissional_destino`,
      queryParams
    );
    // Tempo médio por etapa
    const tempoMedio = await pool.query(
      `SELECT
         AVG(CASE WHEN etapa_fluxo != 'recepcao' THEN EXTRACT(EPOCH FROM (updated_at - created_at))/60 END) as avg_recepcao_min,
         AVG(CASE WHEN etapa_fluxo = 'segunda_escuta' OR etapa_fluxo = 'finalizado' THEN EXTRACT(EPOCH FROM (updated_at - inicio_etapa))/60 END) as avg_escuta_min
       FROM patients
       WHERE setor = 'Acolhimento'
       AND ${filtroDia('created_at')}`,
      queryParams
    );
    // Risco por cor (include all non-green/non-null)
    const riscoCor = await pool.query(
      `SELECT risco_clinico, COUNT(*) as total
       FROM patients
       WHERE setor = 'Acolhimento' AND risco_clinico IS NOT NULL
       AND ${filtroDia('created_at')}
       GROUP BY risco_clinico`,
      queryParams
    );
    res.json({
      data: dataParam || null,
      finalizados: finalizadosUnicos,
      totalFinalizados: finalizadosUnicos.length,
      ativos: ativos.rows,
      porAcs: porAcs.rows,
      porProf: porProf.rows,
      tempoMedio: tempoMedio.rows[0] || {},
      riscoCor: riscoCor.rows
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT iniciar escuta – recepcao -> primeira_escuta (transacional com FOR UPDATE)
app.put('/api/acolhimento/:id/iniciar-escuta', async (req, res) => {
  const client = await pool.connect();
  let inTx = false;
  try {
    const { id } = req.params;
    const { acs_responsavel } = req.body;
    if (!acs_responsavel) {
      return res.status(400).json({ error: 'Nome do ACS é obrigatório' });
    }

    await client.query('BEGIN');
    inTx = true;

    const pRes = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (pRes.rows.length === 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(404).json({ error: 'Paciente não encontrado ou não está na recepção' });
    }
    const p = pRes.rows[0];
    if (
      p.status === 'atendido' ||
      p.status === 'desistencia' ||
      p.setor !== 'Acolhimento' ||
      (p.etapa_fluxo && ['primeira_escuta', 'segunda_escuta', 'finalizado'].includes(p.etapa_fluxo))
    ) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(409).json({ error: 'Paciente já foi puxado por outro ACS ou teve atendimento encerrado.' });
    }

    const result = await client.query(
      `UPDATE patients SET etapa_fluxo = 'primeira_escuta', acs_responsavel = $2, inicio_etapa = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
         AND setor = 'Acolhimento'
         AND status NOT IN ('atendido', 'desistencia')
         AND (etapa_fluxo IS NULL OR etapa_fluxo NOT IN ('primeira_escuta', 'segunda_escuta', 'finalizado'))
       RETURNING *`,
      [id, acs_responsavel]
    );
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      inTx = false;
      return res.status(409).json({ error: 'Paciente já foi puxado por outro ACS ou teve atendimento encerrado.' });
    }
    await client.query('COMMIT');
    inTx = false;
    io.emit('queueUpdate');
    io.emit('acolhimentoUpdate');
    res.json(result.rows[0]);
  } catch (error) {
    if (inTx) await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// PUT encaminhar – primeira_escuta -> segunda_escuta (transacional com lock FOR UPDATE)
app.put('/api/acolhimento/:id/encaminhar', async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const {
      queixa,
      motivo_primeira_escuta,
      equipe_paciente,
      risco_clinico,
      profissional_destino,
      tipo_profissional_destino,
      cpf,
      cartao_sus,
      condicoes_especiais
    } = req.body;
    const queixaFinal = (queixa || motivo_primeira_escuta || '').trim();
    if (!queixaFinal) {
      return res.status(400).json({ error: 'Queixa / Motivo da 1ª Escuta é obrigatório' });
    }
    const equipeFinal = equipe_paciente ? String(equipe_paciente).trim().slice(0, 80) : null;
    await client.query('BEGIN');
    const pAntesRes = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (pAntesRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado na 1ª Escuta' });
    }
    if (pAntesRes.rows[0].status === 'atendido' || pAntesRes.rows[0].status === 'desistencia') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Paciente já teve o atendimento encerrado ou desistência registrada.' });
    }
    const prioEscuta1 = preservarOuElevarPrioridade(pAntesRes.rows[0], { condicoes_especiais });

    const result = await client.query(
      `UPDATE patients
       SET etapa_fluxo = 'segunda_escuta',
           queixa = $2,
           motivo_primeira_escuta = COALESCE(NULLIF(TRIM(motivo_primeira_escuta), ''), $3::text),
           equipe_paciente = COALESCE($4::text, equipe_paciente),
           risco_clinico = $5,
           profissional_destino = $6,
           tipo_profissional_destino = $7,
           cpf = $8,
           cartao_sus = $9,
           condicoes_especiais = COALESCE($10::text, condicoes_especiais),
           prioridade = $11,
           nivel_prioridade = $12,
           tipo_prioridade = COALESCE($13::text, tipo_prioridade),
           inicio_etapa = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND setor = 'Acolhimento' AND etapa_fluxo = 'primeira_escuta' AND status NOT IN ('atendido', 'desistencia')
       RETURNING *`,
      [
        id,
        queixaFinal,
        queixaFinal,
        equipeFinal,
        risco_clinico || 'verde',
        profissional_destino || null,
        tipo_profissional_destino || null,
        cpf || null,
        cartao_sus || null,
        condicoes_especiais || null,
        prioEscuta1.prioridade,
        prioEscuta1.nivel_prioridade,
        prioEscuta1.tipo_prioridade
      ]
    );
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Paciente não está mais na 1ª Escuta (já encaminhado ou finalizado).' });
    }
    await client.query('COMMIT');
    const patient = result.rows[0];
    // Formata o profissional para aparecer no painel
    patient.profissional = patient.profissional_destino ? `2ª Escuta (${patient.profissional_destino})` : '2ª Escuta';
    
    io.emit('queueUpdate');
    io.emit('acolhimentoUpdate');
    
    // Auto call to TV immediately on transition
    setTimeout(() => {
      io.emit('callPatient', { 
        patient: sanitizarPacientePublico({ ...patient, medico: patient.profissional }), 
        setor: 'Acolhimento', 
        audioUrl: null 
      });
    }, 100);

    // Notify professionals about second-listen patients
    if (risco_clinico === 'vermelho') {
      io.emit('acolhimentoUrgente', { patient, risco: risco_clinico });
    }
    res.json(patient);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// PUT/POST /api/fila/:id/encaminhar-acolhimento — Reencaminhar paciente da 2ª Escuta como Intercorrência do Acolhimento
async function handleEncaminharIntercorrenciaAcolhimento(req, res) {
  const client = await pool.connect();
  try {
    await garantirColunasEscuta(client);
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID do paciente inválido.' });
    }

    const {
      setor_destino,
      profissional_destino,
      observacao_segunda_escuta,
      motivo_primeira_escuta,
      equipe_paciente,
      cpf,
      cartao_sus,
      condicoes_especiais
    } = req.body || {};

    const destinoBruto = (setor_destino || '').trim();
    if (!destinoBruto) {
      return res.status(400).json({ error: 'Selecione o setor/profissional de destino do encaminhamento.' });
    }

    // Mapear possíveis rótulos amigáveis ("Médico", "Enfermeiro", "Dentista", etc.) para os setores reais do sistema
    const mapaSetor = {
      'Médico': 'Médico',
      'Medico': 'Médico',
      'Enfermeiro': 'Enfermagem',
      'Enfermeiro(a)': 'Enfermagem',
      'Enfermagem': 'Enfermagem',
      'Dentista': 'Odontologia',
      'Dentista (Odontologia)': 'Odontologia',
      'Odontologia': 'Odontologia',
      'Téc. Enfermagem': 'Téc. Enfermagem',
      'Tec. Enfermagem': 'Téc. Enfermagem',
      'Téc. Enfermagem / Procedimentos': 'Téc. Enfermagem',
      'Vacina': 'Téc. Enfermagem',
      'Sala de Vacina': 'Téc. Enfermagem',
      'Farmácia': 'Farmácia',
      'Farmacia': 'Farmácia',
      'Regulação': 'Regulação',
      'Regulacao': 'Regulação',
      'Acolhimento': 'Acolhimento',
      'Sala de Agendamento': 'Sala de Agendamento'
    };

    const setorReal = mapaSetor[destinoBruto] || (SETORES.includes(destinoBruto) ? destinoBruto : null);
    if (!setorReal) {
      return res.status(400).json({ error: `Setor de destino inválido: ${destinoBruto}` });
    }

    await client.query('BEGIN');

    const pRes = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (pRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado.' });
    }
    const patientAntes = pRes.rows[0];
    if (patientAntes.status === 'atendido' || patientAntes.status === 'desistencia') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Este atendimento já foi finalizado.' });
    }

    const horarioAtual = new Date().toLocaleTimeString('pt-BR', {
      timeZone: 'America/Recife', hour: '2-digit', minute: '2-digit'
    });

    const motivo1Preservado =
      (patientAntes.motivo_primeira_escuta && String(patientAntes.motivo_primeira_escuta).trim()) ||
      (patientAntes.queixa && String(patientAntes.queixa).trim()) ||
      (motivo_primeira_escuta && String(motivo_primeira_escuta).trim()) ||
      null;

    const obs2Final = observacao_segunda_escuta && String(observacao_segunda_escuta).trim()
      ? String(observacao_segunda_escuta).trim()
      : (patientAntes.observacao_segunda_escuta || null);

    const equipeFinal = (equipe_paciente && String(equipe_paciente).trim())
      ? String(equipe_paciente).trim().slice(0, 80)
      : (patientAntes.equipe_paciente || null);

    // Se o profissional não foi especificado manualmente, tenta inferir pela equipe do paciente para Médico/Enfermagem/Odontologia
    const profDestinoFinal = inferirProfissionalPorEquipe(setorReal, equipeFinal, profissional_destino);

    // Caso especial: Sala de Agendamento
    if (setorReal === 'Sala de Agendamento') {
      const textoQueixaAgend = [
        motivo1Preservado ? `1ª Escuta: ${motivo1Preservado}` : null,
        obs2Final ? `2ª Escuta: ${obs2Final}` : null
      ].filter(Boolean).join(' | ') || 'Intercorrência do Acolhimento';

      await client.query(
        `INSERT INTO ctrl_agendamentos (patient_id, nome, horario, queixa, equipe, cpf6, status, setor_origem, motivo)
         VALUES ($1, $2, $3, $4, $5, $6, 'pendente', '2ª Escuta (Acolhimento)', 'Intercorrência do Acolhimento')`,
        [
          patientAntes.id,
          patientAntes.nome,
          horarioAtual,
          textoQueixaAgend,
          equipeFinal,
          (cpf || patientAntes.cpf || '').slice(0, 6) || null
        ]
      );

      const updAgend = await client.query(
        `UPDATE patients
         SET status = 'atendido',
             etapa_fluxo = 'finalizado',
             equipe_paciente = $2,
             motivo_primeira_escuta = $3,
             observacao_segunda_escuta = $4,
             is_intercorrencia_acolhimento = true,
             setor_destino = 'Sala de Agendamento',
             agendamento_realizado = true,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [id, equipeFinal, motivo1Preservado, obs2Final]
      );

      await client.query('COMMIT');
      if (typeof marcarAgendamentoRealizadoHoje === 'function') {
        await marcarAgendamentoRealizadoHoje(pool, updAgend.rows[0]?.nome);
      }
      io.emit('queueUpdate');
      io.emit('acolhimentoUpdate');
      return res.json({
        message: 'Paciente encaminhado para a Sala de Agendamento com sucesso!',
        patient: updAgend.rows[0]
      });
    }

    // Definir tipo de atendimento compatível com o setor de destino mantendo o destaque de Intercorrência
    let tipoAtendimentoFinal = 'Intercorrência (Acolhimento)';
    if (setorReal === 'Téc. Enfermagem' && (destinoBruto === 'Vacina' || destinoBruto === 'Sala de Vacina')) {
      tipoAtendimentoFinal = 'Vacina';
    }

    // Preservar ou elevar prioridade (ex.: paciente prioritário da Recepção ou marcado com Gestante/Criança de Colo/etc. no Acolhimento)
    const prioEscuta2 = preservarOuElevarPrioridade(patientAntes, { condicoes_especiais });

    // Atualizar o paciente para a fila do setor/profissional de destino mantendo intacto o motivo_primeira_escuta e a prioridade
    const updateRes = await client.query(
      `UPDATE patients
       SET setor = $2,
           setor_destino = $3,
           profissional = $4,
           profissional_destino = $5,
           horario = $6,
           status = 'aguardando',
           etapa_fluxo = 'encaminhado_intercorrencia',
           tipo_atendimento = $7,
           origem_transferencia = '2ª Escuta (Acolhimento)',
           is_intercorrencia_acolhimento = true,
           equipe_paciente = $8,
           motivo_primeira_escuta = $9,
           queixa = COALESCE($10::text, queixa),
           observacao_segunda_escuta = $11,
           cpf = COALESCE($12::text, cpf),
           cartao_sus = COALESCE($13::text, cartao_sus),
           condicoes_especiais = COALESCE($14::text, condicoes_especiais),
           prioridade = $15,
           nivel_prioridade = $16,
           tipo_prioridade = COALESCE($17::text, tipo_prioridade),
           sort_order = NULL,
           created_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [
        id,
        setorReal,
        setorReal,
        profDestinoFinal,
        profDestinoFinal,
        horarioAtual,
        tipoAtendimentoFinal,
        equipeFinal,
        motivo1Preservado,
        motivo1Preservado,
        obs2Final,
        cpf || null,
        cartao_sus || null,
        condicoes_especiais || null,
        prioEscuta2.prioridade,
        prioEscuta2.nivel_prioridade,
        prioEscuta2.tipo_prioridade
      ]
    );

    const updatedPatient = updateRes.rows[0];
    await reordenarFilaSetor(client, setorReal);

    // Registrar no call_history o log de transferência da 2ª Escuta (SAVEPOINT evita rollback se houver divergência em call_history)
    await client.query('SAVEPOINT sp_hist_interc');
    try {
      await client.query(
        `INSERT INTO call_history (
           patient_id, nome, setor, medico, horario_chamada, profissional,
           prioridade, tipo_prioridade, tipo_atendimento, cpf, cartao_sus,
           acs_responsavel, condicoes_especiais, queixa, risco_clinico,
           equipe_paciente, motivo_primeira_escuta, observacao_segunda_escuta, is_intercorrencia_acolhimento
         )
         VALUES ($1, $2, 'Acolhimento', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, true)`,
        [
          updatedPatient.id,
          updatedPatient.nome,
          profDestinoFinal,
          horarioAtual,
          `➡️ Encaminhado p/ ${setorReal}${profDestinoFinal ? ' (' + profDestinoFinal + ')' : ''}`,
          updatedPatient.prioridade || 'geral',
          updatedPatient.tipo_prioridade || null,
          tipoAtendimentoFinal,
          updatedPatient.cpf || null,
          updatedPatient.cartao_sus || null,
          updatedPatient.acs_responsavel || null,
          updatedPatient.condicoes_especiais || null,
          motivo1Preservado,
          updatedPatient.risco_clinico || null,
          equipeFinal,
          motivo1Preservado,
          obs2Final
        ]
      );
    } catch (histErr) {
      await client.query('ROLLBACK TO SAVEPOINT sp_hist_interc');
      console.warn('[encaminhar-acolhimento] Aviso ao gravar call_history:', histErr.message);
    }

    await client.query('COMMIT');
    await anexarBuscaAtivaDetalhes([updatedPatient], pool);
    io.emit('queueUpdate');
    io.emit('acolhimentoUpdate');

    res.json({
      message: `Paciente encaminhado como Intercorrência do Acolhimento para ${setorReal}${profDestinoFinal ? ' (' + profDestinoFinal + ')' : ''}`,
      patient: updatedPatient
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[encaminhar-acolhimento] Erro:', error);
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
}

app.put('/api/fila/:id/encaminhar-acolhimento', handleEncaminharIntercorrenciaAcolhimento);
app.post('/api/fila/:id/encaminhar-acolhimento', handleEncaminharIntercorrenciaAcolhimento);
app.put('/api/acolhimento/:id/encaminhar-intercorrencia', handleEncaminharIntercorrenciaAcolhimento);
app.post('/api/acolhimento/:id/encaminhar-intercorrencia', handleEncaminharIntercorrenciaAcolhimento);

// POST chamar – Dispara chamado no painel sem mudar status
app.post('/api/acolhimento/:id/chamar', async (req, res) => {
  try {
    const { id } = req.params;
    const { destino } = req.body || {};
    const result = await pool.query('SELECT * FROM patients WHERE id = $1', [id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Paciente não encontrado' });
    const patient = result.rows[0];
    if (patient.status === 'atendido' || patient.status === 'desistencia' || patient.etapa_fluxo === 'finalizado') {
      return res.status(409).json({ error: 'Paciente já teve o atendimento encerrado.' });
    }
    const recentDup = await pool.query(
      `SELECT id FROM call_history WHERE patient_id = $1 AND setor = 'Acolhimento' AND created_at >= NOW() - INTERVAL '2 seconds' LIMIT 1`,
      [id]
    );
    if (recentDup.rows.length > 0) {
      return res.json({ message: 'Chamado disparado', idempotent: true });
    }
    
    let destinoLimpo = (destino || '2ª Escuta').trim();
    if (/sem designa|se dirija/i.test(destinoLimpo)) {
      destinoLimpo = '2ª Escuta';
    }
    // Insere no histórico para o painel (TV) buscar via polling e tocar o áudio correto
    const horarioChamadaRecife = new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Recife', hour12: false, hour: '2-digit', minute: '2-digit' });
    await pool.query(
      `INSERT INTO call_history (patient_id, nome, setor, medico, horario_chamada) VALUES ($1, $2, $3, $4, $5)`,
      [patient.id, patient.nome, 'Acolhimento', destinoLimpo, horarioChamadaRecife]
    );

    res.json({ message: 'Chamado disparado' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT finalizar-escuta1 – Direto da 1ª Escuta para o fim
app.put('/api/acolhimento/:id/finalizar-escuta1', async (req, res) => {
  const client = await pool.connect();
  try {
    await garantirColunasEscuta(client);
    const { id } = req.params;
    const { queixa, cpf, cartao_sus, agendamento_realizado, condicoes_especiais } = req.body;
    await client.query('BEGIN');
    const pResult = await client.query(
      `SELECT * FROM patients WHERE id = $1 FOR UPDATE`, [id]
    );
    if (pResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado na 1ª Escuta' });
    }
    const existingPatient = pResult.rows[0];
    if (
      existingPatient.status === 'atendido' ||
      existingPatient.status === 'desistencia' ||
      existingPatient.setor !== 'Acolhimento' ||
      existingPatient.etapa_fluxo !== 'primeira_escuta'
    ) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Paciente já foi encaminhado, finalizado ou marcado como desistência em outro computador.' });
    }
    const queixaLimpa = queixa && String(queixa).trim() ? String(queixa).trim() : (existingPatient.motivo_primeira_escuta || existingPatient.queixa || null);

    // Atualiza patient e finaliza preservando motivo_primeira_escuta
    const updtResult = await client.query(
      `UPDATE patients SET 
        etapa_fluxo = 'finalizado', status = 'atendido', finalizado_em = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP,
        queixa = $2, motivo_primeira_escuta = COALESCE(NULLIF(TRIM($2), ''), motivo_primeira_escuta, queixa),
        cpf = $3, cartao_sus = $4, agendamento_realizado = $5, condicoes_especiais = COALESCE($6, condicoes_especiais)
       WHERE id = $1 AND setor = 'Acolhimento' AND etapa_fluxo = 'primeira_escuta' AND status NOT IN ('atendido', 'desistencia')
       RETURNING *`,
      [id, queixaLimpa, cpf || null, cartao_sus || null, agendamento_realizado || false, condicoes_especiais || null]
    );
    if (updtResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Paciente já foi encaminhado ou finalizado em outro computador.' });
    }
    const patient = updtResult.rows[0];

    // Add to history
    const historyCheck = await client.query(`SELECT id FROM call_history WHERE patient_id = $1 AND setor = 'Acolhimento' ORDER BY created_at DESC LIMIT 1`, [patient.id]);
    if (historyCheck.rows.length > 0) {
      await client.query(
        `UPDATE call_history
         SET profissional = $1, cpf = $2, cartao_sus = $3, acs_responsavel = $4, agendamento_realizado = $5,
             condicoes_especiais = $6, queixa = $7, risco_clinico = $8,
             equipe_paciente = COALESCE($9, equipe_paciente),
             motivo_primeira_escuta = COALESCE($10, motivo_primeira_escuta)
         WHERE id = $11`,
        [
          patient.profissional_destino, patient.cpf, patient.cartao_sus, patient.acs_responsavel,
          patient.agendamento_realizado, patient.condicoes_especiais, patient.queixa, patient.risco_clinico,
          patient.equipe_paciente || null, patient.motivo_primeira_escuta || patient.queixa || null,
          historyCheck.rows[0].id
        ]
      );
    } else {
      const horarioChamada = new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Recife', hour: '2-digit', minute: '2-digit' });
      await client.query(
        `INSERT INTO call_history (
           patient_id, nome, setor, horario_chamada, prioridade, tipo_prioridade, profissional, cpf, cartao_sus,
           acs_responsavel, agendamento_realizado, condicoes_especiais, queixa, risco_clinico, equipe_paciente, motivo_primeira_escuta
         )
         VALUES ($1, $2, 'Acolhimento', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          patient.id, patient.nome, horarioChamada, patient.prioridade, patient.tipo_prioridade,
          patient.profissional_destino, patient.cpf, patient.cartao_sus, patient.acs_responsavel,
          patient.agendamento_realizado, patient.condicoes_especiais, patient.queixa, patient.risco_clinico,
          patient.equipe_paciente || null, patient.motivo_primeira_escuta || patient.queixa || null
        ]
      );
    }
    await client.query('COMMIT');
    if (typeof marcarAgendamentoRealizadoHoje === 'function') {
      await marcarAgendamentoRealizadoHoje(pool, patient.nome);
    }
    io.emit('queueUpdate');
    io.emit('acolhimentoUpdate');
    res.json({ message: 'Atendimento finalizado na 1ª Escuta', patient });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// PUT finalizar – segunda_escuta -> finalizado (registra no call_history preservando 1ª e 2ª Escuta)
app.put('/api/acolhimento/:id/finalizar', async (req, res) => {
  const client = await pool.connect();
  try {
    await garantirColunasEscuta(client);
    const { id } = req.params;
    const {
      gravidade_final,
      agendamento_realizado,
      condicoes_especiais,
      observacao_segunda_escuta,
      motivo_primeira_escuta
    } = req.body;
    await client.query('BEGIN');
    const pResult = await client.query(
      `SELECT * FROM patients WHERE id = $1 FOR UPDATE`,
      [id]
    );
    if (pResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado ou não está na 2ª Escuta' });
    }

    const existingPatient = pResult.rows[0];
    if (
      existingPatient.status === 'atendido' ||
      existingPatient.status === 'desistencia' ||
      existingPatient.setor !== 'Acolhimento' ||
      existingPatient.etapa_fluxo !== 'segunda_escuta'
    ) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Paciente já foi encaminhado, finalizado ou marcado como desistência em outro computador.' });
    }
    const motivo1Preservado =
      (existingPatient.motivo_primeira_escuta && String(existingPatient.motivo_primeira_escuta).trim()) ||
      (motivo_primeira_escuta && String(motivo_primeira_escuta).trim()) ||
      (existingPatient.queixa && String(existingPatient.queixa).trim()) ||
      (req.body.queixa && String(req.body.queixa).trim()) ||
      null;

    const queixaEnviada = req.body.queixa && String(req.body.queixa).trim() ? String(req.body.queixa).trim() : null;
    let obs2Final = observacao_segunda_escuta && String(observacao_segunda_escuta).trim()
      ? String(observacao_segunda_escuta).trim()
      : (existingPatient.observacao_segunda_escuta ? String(existingPatient.observacao_segunda_escuta).trim() : null);
    if (!obs2Final && queixaEnviada && motivo1Preservado && queixaEnviada !== motivo1Preservado) {
      obs2Final = queixaEnviada;
    }

    const updtResult = await client.query(
      `UPDATE patients SET 
        etapa_fluxo = 'finalizado', status = 'atendido', finalizado_em = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP,
        gravidade_final = $2, agendamento_realizado = $3,
        queixa = $4, motivo_primeira_escuta = $5, observacao_segunda_escuta = $6,
        cpf = $7, cartao_sus = $8, condicoes_especiais = COALESCE($9, condicoes_especiais)
       WHERE id = $1 AND setor = 'Acolhimento' AND etapa_fluxo = 'segunda_escuta' AND status NOT IN ('atendido', 'desistencia')
       RETURNING *`,
      [
        id,
        gravidade_final || null,
        agendamento_realizado || false,
        queixaEnviada || motivo1Preservado || existingPatient.queixa,
        motivo1Preservado,
        obs2Final,
        req.body.cpf || existingPatient.cpf,
        req.body.cartao_sus || existingPatient.cartao_sus,
        condicoes_especiais || null
      ]
    );
    if (updtResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Paciente já foi encaminhado ou finalizado em outro computador.' });
    }
    const patient = updtResult.rows[0];

    // Add to history preservando sempre 1ª Escuta + 2ª Escuta
    const historyCheck = await client.query(`SELECT id FROM call_history WHERE patient_id = $1 AND setor = 'Acolhimento' ORDER BY created_at DESC LIMIT 1`, [patient.id]);
    if (historyCheck.rows.length > 0) {
      await client.query(
        `UPDATE call_history
         SET profissional = $1, cpf = $2, cartao_sus = $3, acs_responsavel = $4, gravidade_final = $5,
             agendamento_realizado = $6, condicoes_especiais = $7, queixa = $8, risco_clinico = $9,
             equipe_paciente = COALESCE($10, equipe_paciente),
             motivo_primeira_escuta = COALESCE($11, motivo_primeira_escuta),
             observacao_segunda_escuta = COALESCE($12, observacao_segunda_escuta)
         WHERE id = $13`,
        [
          patient.profissional_destino, patient.cpf, patient.cartao_sus, patient.acs_responsavel,
          patient.gravidade_final, patient.agendamento_realizado, patient.condicoes_especiais,
          patient.queixa, patient.risco_clinico, patient.equipe_paciente || null,
          patient.motivo_primeira_escuta || motivo1Preservado,
          patient.observacao_segunda_escuta || obs2Final,
          historyCheck.rows[0].id
        ]
      );
    } else {
      const horarioChamada = new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Recife', hour: '2-digit', minute: '2-digit' });
      await client.query(
        `INSERT INTO call_history (
           patient_id, nome, setor, horario_chamada, prioridade, tipo_prioridade, profissional, cpf, cartao_sus,
           acs_responsavel, gravidade_final, agendamento_realizado, condicoes_especiais, queixa, risco_clinico,
           equipe_paciente, motivo_primeira_escuta, observacao_segunda_escuta
         )
         VALUES ($1, $2, 'Acolhimento', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [
          patient.id, patient.nome, horarioChamada, patient.prioridade, patient.tipo_prioridade,
          patient.profissional_destino, patient.cpf, patient.cartao_sus, patient.acs_responsavel,
          patient.gravidade_final, patient.agendamento_realizado, patient.condicoes_especiais,
          patient.queixa, patient.risco_clinico, patient.equipe_paciente || null,
          patient.motivo_primeira_escuta || motivo1Preservado,
          patient.observacao_segunda_escuta || obs2Final
        ]
      );
    }
    await client.query('COMMIT');
    if (typeof marcarAgendamentoRealizadoHoje === 'function') {
      await marcarAgendamentoRealizadoHoje(pool, patient.nome);
    }
    io.emit('queueUpdate');
    io.emit('acolhimentoUpdate');
    res.json({ message: 'Atendimento finalizado', patient });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// ====== API: PROFISSIONAIS CADASTRO (Dinâmico: Fixos, Mutirão Sábado e Substitutos) ======
const SETORES_PROFISSIONAIS_VALIDOS = ['Médico', 'Enfermagem', 'Odontologia', 'Téc. Enfermagem'];
const REGIMES_PROFISSIONAIS_VALIDOS = ['fixo', 'mutirao', 'substituto'];

// GET – listar profissionais com setor, regime e profissão
app.get('/api/profissionais', async (req, res) => {
  try {
    const incluirInativos = req.query.incluir_inativos === '1' || req.query.incluir_inativos === 'true';
    const sql = incluirInativos
      ? `SELECT id, nome, setor, profissao, regime, ativo, ordem, created_at
         FROM profissionais_cadastro
         ORDER BY COALESCE(ordem, 50) ASC, nome ASC`
      : `SELECT id, nome, setor, profissao, regime, ativo, ordem, created_at
         FROM profissionais_cadastro
         WHERE ativo = true
         ORDER BY COALESCE(ordem, 50) ASC, nome ASC`;
    const result = await pool.query(sql);
    const rowsCorrigidos = result.rows.map(corrigirSetorProfissionalRegistro);
    if (incluirInativos) {
      return res.json(rowsCorrigidos);
    }
    responderJsonComEtag(req, res, rowsCorrigidos);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST – criar ou reativar profissional/plantonista de mutirão (Gerente ou Admin)
app.post('/api/profissionais', requireManagerOrAdmin, async (req, res) => {
  try {
    const { nome, setor, profissao, regime, ativo, ordem } = req.body || {};
    const nomeLimpo = String(nome || '').replace(/\s+/g, ' ').trim();
    if (nomeLimpo.length < 2 || nomeLimpo.length > 80) {
      return res.status(400).json({ error: 'Informe um nome válido (entre 2 e 80 caracteres).' });
    }
    const setorFinal = SETORES_PROFISSIONAIS_VALIDOS.includes(setor) ? setor : null;
    if (!setorFinal) {
      return res.status(400).json({ error: 'Selecione um setor clínico válido (Médico, Enfermagem, Odontologia ou Téc. Enfermagem).' });
    }
    const regimeFinal = REGIMES_PROFISSIONAIS_VALIDOS.includes(regime) ? regime : 'fixo';
    const profissaoFinal = profissao ? String(profissao).trim().slice(0, 120) : null;
    const ativoFinal = ativo !== undefined ? Boolean(ativo) : true;
    const ordemFinal = Number.isInteger(Number(ordem)) ? Number(ordem) : (regimeFinal === 'mutirao' ? 40 : 25);

    const result = await pool.query(
      `INSERT INTO profissionais_cadastro (nome, setor, profissao, regime, ativo, ordem)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (nome) DO UPDATE SET
         setor = EXCLUDED.setor,
         profissao = COALESCE(EXCLUDED.profissao, profissionais_cadastro.profissao),
         regime = EXCLUDED.regime,
         ativo = EXCLUDED.ativo,
         ordem = EXCLUDED.ordem
       RETURNING *`,
      [nomeLimpo, setorFinal, profissaoFinal, regimeFinal, ativoFinal, ordemFinal]
    );
    const saved = result.rows[0];
    await registrarAuditoriaFila(pool, req, {
      pacienteId: null,
      acao: 'SALVAR_PROFISSIONAL',
      setor: setorFinal,
      valorAnterior: null,
      valorNovo: `${saved.nome} (${saved.regime})`
    });
    res.status(201).json(saved);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT – atualizar dados, setor, regime (fixo/mutirão/substituto) ou status ativo (Gerente ou Admin)
app.put('/api/profissionais/:id', requireManagerOrAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { nome, setor, profissao, regime, ativo } = req.body || {};

    const curRes = await pool.query('SELECT * FROM profissionais_cadastro WHERE id = $1', [id]);
    if (curRes.rows.length === 0) {
      return res.status(404).json({ error: 'Profissional não encontrado' });
    }
    const atual = curRes.rows[0];

    const nomeFinal = nome !== undefined ? String(nome).replace(/\s+/g, ' ').trim() : atual.nome;
    if (nomeFinal.length < 2 || nomeFinal.length > 80) {
      return res.status(400).json({ error: 'Nome inválido (entre 2 e 80 caracteres).' });
    }
    const setorFinal = setor !== undefined ? setor : (atual.setor || 'Médico');
    if (!SETORES_PROFISSIONAIS_VALIDOS.includes(setorFinal)) {
      return res.status(400).json({ error: 'Setor inválido.' });
    }
    const regimeFinal = regime !== undefined ? regime : (atual.regime || 'fixo');
    if (!REGIMES_PROFISSIONAIS_VALIDOS.includes(regimeFinal)) {
      return res.status(400).json({ error: 'Regime inválido.' });
    }
    const profissaoFinal = profissao !== undefined ? (profissao ? String(profissao).trim().slice(0, 120) : null) : atual.profissao;
    const ativoFinal = ativo !== undefined ? Boolean(ativo) : atual.ativo;

    const result = await pool.query(
      `UPDATE profissionais_cadastro
       SET nome = $2, setor = $3, profissao = $4, regime = $5, ativo = $6
       WHERE id = $1
       RETURNING *`,
      [id, nomeFinal, setorFinal, profissaoFinal, regimeFinal, ativoFinal]
    );
    const updated = result.rows[0];
    await registrarAuditoriaFila(pool, req, {
      pacienteId: null,
      acao: 'EDITAR_PROFISSIONAL',
      setor: setorFinal,
      valorAnterior: `${atual.nome} [${atual.regime}|ativo=${atual.ativo}]`,
      valorNovo: `${updated.nome} [${updated.regime}|ativo=${updated.ativo}]`
    });
    res.json(updated);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'Já existe um profissional com este nome.' });
    }
    res.status(500).json({ error: error.message });
  }
});

// DELETE – remover profissional (Gerente ou Admin)
app.delete('/api/profissionais/:id', requireManagerOrAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query('DELETE FROM profissionais_cadastro WHERE id = $1 RETURNING *', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Profissional não encontrado' });
    }
    const removed = result.rows[0];
    await registrarAuditoriaFila(pool, req, {
      pacienteId: null,
      acao: 'EXCLUIR_PROFISSIONAL',
      setor: removed.setor || 'Gerência',
      valorAnterior: `${removed.nome} (${removed.regime || 'fixo'})`,
      valorNovo: 'removido'
    });
    res.json({ message: 'Profissional removido com sucesso', profissional: removed });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ====== API: RESPONSÁVEIS DE SETORES DE APOIO ======

// GET – listar responsáveis
app.get('/api/responsaveis-setor', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM responsaveis_setor WHERE ativo = true ORDER BY setor ASC, nome ASC');
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST – criar responsável
app.post('/api/responsaveis-setor', requireManagerOrAdmin, async (req, res) => {
  try {
    const { nome, setor, cargo } = req.body;
    if (!nome || !setor) {
      return res.status(400).json({ error: 'Nome e setor são obrigatórios' });
    }
    const result = await pool.query(
      'INSERT INTO responsaveis_setor (nome, setor, cargo) VALUES ($1, $2, $3) RETURNING *',
      [nome, setor, cargo || null]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'Responsável já cadastrado nesse setor' });
    }
    res.status(500).json({ error: error.message });
  }
});

// PUT – editar responsável
app.put('/api/responsaveis-setor/:id', requireManagerOrAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { nome, setor, cargo } = req.body;
    const result = await pool.query(
      'UPDATE responsaveis_setor SET nome = COALESCE($2, nome), setor = COALESCE($3, setor), cargo = COALESCE($4, cargo) WHERE id = $1 RETURNING *',
      [id, nome || null, setor || null, cargo || null]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Responsável não encontrado' });
    }
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE – remover responsável
app.delete('/api/responsaveis-setor/:id', requireManagerOrAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query('DELETE FROM responsaveis_setor WHERE id = $1 RETURNING *', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Responsável não encontrado' });
    }
    res.json({ message: 'Responsável removido', responsavel: result.rows[0] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ====== API: MENSAGENS ENVIADAS (Relatório) ======

// POST – registrar envio de mensagem
app.post('/api/mensagens-enviadas', async (req, res) => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS mensagens_enviadas (
        id SERIAL PRIMARY KEY,
        agendamento_id INTEGER,
        profissional TEXT,
        paciente TEXT NOT NULL,
        template TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const { agendamento_id, profissional, paciente, template } = req.body;
    if (!paciente) {
      return res.status(400).json({ error: 'Paciente é obrigatório' });
    }
    const result = await pool.query(
      'INSERT INTO mensagens_enviadas (agendamento_id, profissional, paciente, template) VALUES ($1, $2, $3, $4) RETURNING *',
      [agendamento_id || null, profissional || null, paciente, template || null]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Erro ao salvar mensagem enviada:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET – relatório de mensagens por dia
app.get('/api/mensagens-enviadas/relatorio', async (req, res) => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS mensagens_enviadas (
        id SERIAL PRIMARY KEY,
        agendamento_id INTEGER,
        profissional TEXT,
        paciente TEXT NOT NULL,
        template TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const { data } = req.query;
    const targetDate = data || getDataHojeRecife();

    const porProfissional = await pool.query(
      `SELECT COALESCE(NULLIF(TRIM(profissional), ''), 'Sem profissional') as profissional, COUNT(*) as total
       FROM mensagens_enviadas
       WHERE ${sqlDiaRecifeRange('created_at', '$1::date')}
       GROUP BY COALESCE(NULLIF(TRIM(profissional), ''), 'Sem profissional')
       ORDER BY total DESC`,
      [targetDate]
    );
    const totalResult = await pool.query(
      `SELECT COUNT(*) as total
       FROM mensagens_enviadas
       WHERE ${sqlDiaRecifeRange('created_at', '$1::date')}`,
      [targetDate]
    );
    res.json({
      data: targetDate,
      total: parseInt(totalResult.rows[0].total) || 0,
      porProfissional: porProfissional.rows.map(r => ({ profissional: r.profissional, total: parseInt(r.total) }))
    });
  } catch (error) {
    console.error('Erro ao obter relatorio de mensagens:', error);
    res.status(500).json({ error: error.message });
  }
});

// ====== PARTE B: BUSCA ATIVA (alumIA) & RELATÓRIOS ADMIN ======

// GET – listar motivos de busca ativa (?all=1 retorna ativos e inativos; padrão retorna apenas ativos)
app.get('/api/motivos-busca-ativa', async (req, res) => {
  try {
    const mostrarTodos = req.query.all === '1' || req.query.all === 'true';
    const query = mostrarTodos
      ? `SELECT id, descricao, setor_sugerido, ativo FROM motivos_busca_ativa ORDER BY CASE WHEN LOWER(descricao) = 'outro' THEN 1 ELSE 0 END ASC, id ASC`
      : `SELECT id, descricao, setor_sugerido, ativo FROM motivos_busca_ativa WHERE ativo = true ORDER BY CASE WHEN LOWER(descricao) = 'outro' THEN 1 ELSE 0 END ASC, id ASC`;
    const result = await pool.query(query);
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST – adicionar novo motivo de busca ativa (Gerente ou Admin)
app.post('/api/admin/motivos-busca-ativa', async (req, res) => {
  try {
    const { descricao, setor_sugerido } = req.body || {};
    if (!isManagerOrAdminAuthorized(req)) {
      return res.status(403).json({ error: 'Senha de gerente ou administrador incorreta' });
    }
    const descLimpa = String(descricao || '').trim().slice(0, 120);
    const setorLimpo = String(setor_sugerido || '').trim().slice(0, 60);
    if (!descLimpa || !setorLimpo) {
      return res.status(400).json({ error: 'Descrição e setor sugerido são obrigatórios (máx. 120 e 60 caracteres).' });
    }
    const result = await pool.query(
      `INSERT INTO motivos_busca_ativa (descricao, setor_sugerido, ativo)
       VALUES ($1, $2, true)
       RETURNING *`,
      [descLimpa, setorLimpo]
    );
    const usuarioDisp = await obterUsuarioDispositivo(req, pool, 'Admin');
    await pool.query(
      `INSERT INTO log_busca_ativa (acao, entrada_fila_id, motivo_id, motivo_descricao, detalhes, usuario_dispositivo, data_hora)
       VALUES ('admin_criar_motivo', NULL, $1, $2, $3, $4, NOW())`,
      [result.rows[0].id, descLimpa, `Setor sugerido: ${setorLimpo}`, usuarioDisp]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'Já existe um motivo com esta descrição.' });
    }
    res.status(500).json({ error: error.message });
  }
});

// PUT – renomear ou ativar/desativar motivo de busca ativa (Gerente ou Admin)
app.put('/api/admin/motivos-busca-ativa/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { descricao, setor_sugerido, ativo } = req.body || {};
    if (!isManagerOrAdminAuthorized(req)) {
      return res.status(403).json({ error: 'Senha de gerente ou administrador incorreta' });
    }
    const atualRes = await pool.query('SELECT * FROM motivos_busca_ativa WHERE id = $1', [id]);
    if (atualRes.rows.length === 0) {
      return res.status(404).json({ error: 'Motivo não encontrado' });
    }
    const atual = atualRes.rows[0];
    const novaDesc = descricao !== undefined ? String(descricao).trim().slice(0, 120) : atual.descricao;
    const novoSetor = setor_sugerido !== undefined ? String(setor_sugerido).trim().slice(0, 60) : atual.setor_sugerido;
    const novoAtivo = typeof ativo === 'boolean' ? ativo : atual.ativo;

    if (!novaDesc || !novoSetor) {
      return res.status(400).json({ error: 'Descrição e setor sugerido não podem ficar vazios.' });
    }

    const result = await pool.query(
      `UPDATE motivos_busca_ativa
       SET descricao = $2, setor_sugerido = $3, ativo = $4
       WHERE id = $1
       RETURNING *`,
      [id, novaDesc, novoSetor, novoAtivo]
    );

    const usuarioDisp = await obterUsuarioDispositivo(req, pool, 'Admin');
    await pool.query(
      `INSERT INTO log_busca_ativa (acao, entrada_fila_id, motivo_id, motivo_descricao, detalhes, usuario_dispositivo, data_hora)
       VALUES ('admin_editar_motivo', NULL, $1, $2, $3, $4, NOW())`,
      [id, novaDesc, `Setor: ${novoSetor} | Ativo: ${novoAtivo}`, usuarioDisp]
    );

    res.json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'Já existe outro motivo com esta descrição.' });
    }
    res.status(500).json({ error: error.message });
  }
});

// GET – resumo leve e sem cache (no-store) de todos os itens de busca ativa dos pacientes na fila do dia
app.get('/api/busca-ativa/resumo', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT bi.id, bi.entrada_fila_id, bi.motivo_id, bi.texto_outro, bi.ofertado, bi.ofertado_por, bi.ofertado_em,
              m.descricao AS motivo_descricao, m.setor_sugerido
       FROM busca_ativa_itens bi
       JOIN motivos_busca_ativa m ON m.id = bi.motivo_id
       JOIN patients p ON p.id = bi.entrada_fila_id
       WHERE p.status NOT IN ('atendido', 'desistencia')
       ORDER BY bi.id ASC`
    );
    const porPaciente = {};
    result.rows.forEach(item => {
      if (!porPaciente[item.entrada_fila_id]) porPaciente[item.entrada_fila_id] = [];
      porPaciente[item.entrada_fila_id].push(item);
    });
    res.json(porPaciente);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET – obter itens de busca ativa de um paciente da fila
app.get('/api/patients/:id/busca-ativa', async (req, res) => {
  try {
    const { id } = req.params;
    const pRes = await pool.query('SELECT id, nome, setor, busca_ativa, busca_ativa_ofertada FROM patients WHERE id = $1', [id]);
    if (pRes.rows.length === 0) {
      return res.status(404).json({ error: 'Paciente não encontrado na fila ativa' });
    }
    const itensRes = await pool.query(
      `SELECT bi.id, bi.entrada_fila_id, bi.motivo_id, bi.texto_outro, bi.ofertado, bi.ofertado_por, bi.ofertado_em,
              m.descricao AS motivo_descricao, m.setor_sugerido
       FROM busca_ativa_itens bi
       JOIN motivos_busca_ativa m ON m.id = bi.motivo_id
       WHERE bi.entrada_fila_id = $1
       ORDER BY bi.id ASC`,
      [id]
    );
    res.json({
      patient: pRes.rows[0],
      itens: itensRes.rows
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT – salvar/editar/remover marcações de busca ativa de um paciente (JAMAIS altera prioridade ou ordem da fila)
app.put('/api/patients/:id/busca-ativa', async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { itens, setor_operador } = req.body || {};

    if (!Array.isArray(itens)) {
      return res.status(400).json({ error: 'Formato inválido: itens deve ser uma lista.' });
    }

    await client.query('BEGIN');

    const pRes = await client.query('SELECT id, nome, setor, busca_ativa FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (pRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado na fila' });
    }
    const patient = pRes.rows[0];

    const existentesRes = await client.query(
      `SELECT bi.*, m.descricao AS motivo_descricao
       FROM busca_ativa_itens bi
       JOIN motivos_busca_ativa m ON m.id = bi.motivo_id
       WHERE bi.entrada_fila_id = $1`,
      [id]
    );
    const existentesMap = {};
    existentesRes.rows.forEach(r => {
      existentesMap[Number(r.motivo_id)] = r;
    });

    // Validar motivos enviados
    const itensLimpos = [];
    const vistos = new Set();
    for (const item of itens) {
      const motivoId = parseInt(item.motivo_id, 10);
      if (!motivoId || isNaN(motivoId) || vistos.has(motivoId)) continue;
      vistos.add(motivoId);
      const textoOutro = item.texto_outro ? String(item.texto_outro).trim().slice(0, 120) : null;
      itensLimpos.push({ motivo_id: motivoId, texto_outro: textoOutro });
    }

    const usuarioDisp = await obterUsuarioDispositivo(req, client, setor_operador || 'Recepção');

    if (itensLimpos.length === 0) {
      // Remoção total das marcações de busca ativa do paciente
      await client.query('DELETE FROM busca_ativa_itens WHERE entrada_fila_id = $1', [id]);
      await client.query(
        'UPDATE patients SET busca_ativa = false, busca_ativa_ofertada = false WHERE id = $1',
        [id]
      );
      if (existentesRes.rows.length > 0) {
        for (const rem of existentesRes.rows) {
          await client.query(
            `INSERT INTO log_busca_ativa (acao, entrada_fila_id, motivo_id, motivo_descricao, detalhes, usuario_dispositivo, data_hora)
             VALUES ('remover_item', $1, $2, $3, 'Motivo removido pelo usuário', $4, NOW())`,
            [id, rem.motivo_id, rem.motivo_descricao, usuarioDisp]
          );
        }
        await client.query(
          `INSERT INTO log_busca_ativa (acao, entrada_fila_id, motivo_id, motivo_descricao, detalhes, usuario_dispositivo, data_hora)
           VALUES ('remover', $1, NULL, NULL, $2, $3, NOW())`,
          [id, `Marcações removidas (${existentesRes.rows.map(e => e.motivo_descricao).join('; ')})`, usuarioDisp]
        );
      }
      await client.query('COMMIT');
      io.emit('queueUpdate');
      return res.json({
        message: 'Busca ativa removida do paciente.',
        busca_ativa: false,
        busca_ativa_ofertada: false,
        busca_ativa_detalhes: []
      });
    }

    // Buscar metadados dos motivos selecionados
    const motivosIds = itensLimpos.map(i => i.motivo_id);
    const motivosDbRes = await client.query(
      'SELECT id, descricao, setor_sugerido FROM motivos_busca_ativa WHERE id = ANY($1::int[])',
      [motivosIds]
    );
    const motivosDbMap = {};
    motivosDbRes.rows.forEach(m => { motivosDbMap[Number(m.id)] = m; });

    // Validar que se "Outro" foi marcado, texto_outro tenha no máx 120 chars
    for (const item of itensLimpos) {
      const m = motivosDbMap[item.motivo_id];
      if (!m) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Motivo inválido (${item.motivo_id}).` });
      }
      if (m.descricao.toLowerCase() === 'outro' && (!item.texto_outro || !item.texto_outro.trim())) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Para o motivo "Outro", descreva a pendência (máx. 120 caracteres).' });
      }
    }

    // Identificar e logar motivos desmarcados na edição antes de apagar de busca_ativa_itens
    const motivosSet = new Set(motivosIds);
    for (const antigo of existentesRes.rows) {
      if (!motivosSet.has(Number(antigo.motivo_id))) {
        await client.query(
          `INSERT INTO log_busca_ativa (acao, entrada_fila_id, motivo_id, motivo_descricao, detalhes, usuario_dispositivo, data_hora)
           VALUES ('remover_item', $1, $2, $3, 'Motivo desmarcado na edição', $4, NOW())`,
          [id, antigo.motivo_id, antigo.motivo_descricao, usuarioDisp]
        );
      }
    }

    // Remover motivos desmarcados
    await client.query(
      'DELETE FROM busca_ativa_itens WHERE entrada_fila_id = $1 AND NOT (motivo_id = ANY($2::int[]))',
      [id, motivosIds]
    );

    // Inserir novos ou atualizar existentes (preservando ofertado se já havia sido ofertado)
    for (const item of itensLimpos) {
      const m = motivosDbMap[item.motivo_id];
      const existente = existentesMap[item.motivo_id];
      if (existente) {
        await client.query(
          'UPDATE busca_ativa_itens SET texto_outro = $2 WHERE id = $1',
          [existente.id, item.texto_outro]
        );
      } else {
        await client.query(
          `INSERT INTO busca_ativa_itens (entrada_fila_id, motivo_id, texto_outro, ofertado)
           VALUES ($1, $2, $3, false)`,
          [id, item.motivo_id, item.texto_outro]
        );
        // Registrar presença no log por motivo novo marcado (usado no relatório Parte B mesmo após reset diário)
        const descFinal = m.descricao.toLowerCase() === 'outro' && item.texto_outro
          ? `Outro: ${item.texto_outro}`
          : m.descricao;
        await client.query(
          `INSERT INTO log_busca_ativa (acao, entrada_fila_id, motivo_id, motivo_descricao, detalhes, usuario_dispositivo, data_hora)
           VALUES ('marcar_item', $1, $2, $3, $4, $5, NOW())`,
          [id, m.id, m.descricao, descFinal, usuarioDisp]
        );
      }
    }

    // Verificar se todos os itens atuais já estão ofertados
    const statusItensRes = await client.query(
      'SELECT bool_and(COALESCE(ofertado, false)) AS todos_ofertados FROM busca_ativa_itens WHERE entrada_fila_id = $1',
      [id]
    );
    const todosOfertados = Boolean(statusItensRes.rows[0]?.todos_ofertados);

    // Atualizar apenas os sinalizadores informativos (NÃO toca em sort_order, nivel_prioridade, prioridade nem updated_at de chamada)
    await client.query(
      'UPDATE patients SET busca_ativa = true, busca_ativa_ofertada = $2 WHERE id = $1',
      [id, todosOfertados]
    );

    const acaoGeral = existentesRes.rows.length > 0 ? 'editar' : 'marcar';
    const resumoMotivos = itensLimpos.map(i => {
      const m = motivosDbMap[i.motivo_id];
      return m.descricao.toLowerCase() === 'outro' && i.texto_outro ? `Outro (${i.texto_outro})` : m.descricao;
    }).join('; ');

    await client.query(
      `INSERT INTO log_busca_ativa (acao, entrada_fila_id, motivo_id, motivo_descricao, detalhes, usuario_dispositivo, data_hora)
       VALUES ($1, $2, NULL, NULL, $3, $4, NOW())`,
      [acaoGeral, id, resumoMotivos, usuarioDisp]
    );

    await client.query('COMMIT');

    const pFinal = await pool.query('SELECT * FROM patients WHERE id = $1', [id]);
    await anexarBuscaAtivaDetalhes(pFinal.rows, pool);

    io.emit('queueUpdate');
    res.json({
      message: 'Busca ativa (alumIA) atualizada com sucesso.',
      patient: pFinal.rows[0],
      busca_ativa_detalhes: pFinal.rows[0]?.busca_ativa_detalhes || []
    });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// POST – registrar "Oferta feita" (por motivo específico ou todos os motivos do paciente)
app.post('/api/patients/:id/busca-ativa/ofertar', async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { item_id, motivo_id, setor_operador, profissional_operador } = req.body || {};

    await client.query('BEGIN');

    const pRes = await client.query('SELECT id, nome, setor, busca_ativa FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (pRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente não encontrado na fila' });
    }

    const rotulo = profissional_operador || setor_operador || pRes.rows[0].setor || 'Equipe';
    const usuarioDisp = await obterUsuarioDispositivo(req, client, rotulo);

    let whereClause = 'entrada_fila_id = $1';
    const params = [id, usuarioDisp];
    if (item_id) {
      params.push(parseInt(item_id, 10));
      whereClause += ` AND id = $${params.length}`;
    } else if (motivo_id) {
      params.push(parseInt(motivo_id, 10));
      whereClause += ` AND motivo_id = $${params.length}`;
    }

    const updRes = await client.query(
      `UPDATE busca_ativa_itens
       SET ofertado = true, ofertado_por = $2, ofertado_em = NOW()
       WHERE ${whereClause}
       RETURNING *`,
      params
    );

    if (updRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nenhum item de busca ativa encontrado para registrar oferta.' });
    }

    // Registrar auditoria por cada item ofertado
    for (const item of updRes.rows) {
      const mRes = await client.query('SELECT descricao FROM motivos_busca_ativa WHERE id = $1', [item.motivo_id]);
      const mDesc = mRes.rows[0]?.descricao || 'Motivo';
      await client.query(
        `INSERT INTO log_busca_ativa (acao, entrada_fila_id, motivo_id, motivo_descricao, detalhes, usuario_dispositivo, data_hora)
         VALUES ('ofertar', $1, $2, $3, $4, $5, NOW())`,
        [id, item.motivo_id, mDesc, item.texto_outro ? `Oferta feita (${item.texto_outro})` : 'Oferta feita', usuarioDisp]
      );
    }

    const statusItensRes = await client.query(
      'SELECT bool_and(COALESCE(ofertado, false)) AS todos_ofertados FROM busca_ativa_itens WHERE entrada_fila_id = $1',
      [id]
    );
    const todosOfertados = Boolean(statusItensRes.rows[0]?.todos_ofertados);

    await client.query(
      'UPDATE patients SET busca_ativa_ofertada = $2 WHERE id = $1',
      [id, todosOfertados]
    );

    await client.query('COMMIT');

    const pFinal = await pool.query('SELECT * FROM patients WHERE id = $1', [id]);
    await anexarBuscaAtivaDetalhes(pFinal.rows, pool);

    io.emit('queueUpdate');
    res.json({
      message: 'Oferta registrada com sucesso!',
      patient: pFinal.rows[0],
      busca_ativa_detalhes: pFinal.rows[0]?.busca_ativa_detalhes || []
    });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// GET – Relatório Gerencial/Admin Unificado (Parte A + Parte B) com filtro por Dia/Período e Turno no fuso America/Recife
app.get('/api/admin/relatorio-prioridade-busca', async (req, res) => {
  if (!isManagerOrAdminAuthorized(req)) {
    return res.status(403).json({ error: 'Acesso restrito à gerência ou administração.' });
  }
  try {
    const hojeRecife = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Recife' }).format(new Date());
    const dataInicio = (req.query.data_inicio || req.query.data || hojeRecife).trim();
    const dataFim = (req.query.data_fim || req.query.data || dataInicio).trim();
    const periodo = (req.query.periodo || 'integral').trim(); // 'integral' | 'manha' | 'tarde'

    let turnoFilterPrioridade = '';
    let turnoFilterBusca = '';
    if (periodo === 'manha') {
      turnoFilterPrioridade = ` AND EXTRACT(HOUR FROM data_hora AT TIME ZONE 'America/Recife') < 12`;
      turnoFilterBusca = ` AND EXTRACT(HOUR FROM l.data_hora AT TIME ZONE 'America/Recife') < 12`;
    } else if (periodo === 'tarde') {
      turnoFilterPrioridade = ` AND EXTRACT(HOUR FROM data_hora AT TIME ZONE 'America/Recife') >= 12`;
      turnoFilterBusca = ` AND EXTRACT(HOUR FROM l.data_hora AT TIME ZONE 'America/Recife') >= 12`;
    }

    // --- PARTE A: Tempo médio e máximo de espera por nível de prioridade (1, 2 e 3) e acionamentos da Regra (a) ---
    const niveisRes = await pool.query(
      `SELECT
         nivel_calculado,
         COUNT(*) AS total_chamados,
         ROUND(AVG(COALESCE(espera_min, 0)), 1) AS media_espera_min,
         ROUND(MAX(COALESCE(espera_min, 0)), 1) AS max_espera_min
       FROM log_prioridade
       WHERE ${sqlPeriodoRecifeRange('data_hora', '$1::date', '$2::date')}
       ${turnoFilterPrioridade}
       GROUP BY nivel_calculado
       ORDER BY nivel_calculado ASC`,
      [dataInicio, dataFim]
    );

    const regrasRes = await pool.query(
      `SELECT
         regra_aplicada,
         COUNT(*) AS total
       FROM log_prioridade
       WHERE ${sqlPeriodoRecifeRange('data_hora', '$1::date', '$2::date')}
       ${turnoFilterPrioridade}
       GROUP BY regra_aplicada`,
      [dataInicio, dataFim]
    );

    const niveisMap = {
      1: { nivel: 1, descricao: 'Nível 1 (80+ anos - Superprioridade)', total_chamados: 0, media_espera_min: 0, max_espera_min: 0 },
      2: { nivel: 2, descricao: 'Nível 2 (60 a 79 anos / Prioritário Legal)', total_chamados: 0, media_espera_min: 0, max_espera_min: 0 },
      3: { nivel: 3, descricao: 'Nível 3 (Normal / < 60 anos)', total_chamados: 0, media_espera_min: 0, max_espera_min: 0 }
    };
    niveisRes.rows.forEach(r => {
      const nv = Number(r.nivel_calculado);
      if (niveisMap[nv]) {
        niveisMap[nv].total_chamados = parseInt(r.total_chamados, 10) || 0;
        niveisMap[nv].media_espera_min = parseFloat(r.media_espera_min) || 0;
        niveisMap[nv].max_espera_min = parseFloat(r.max_espera_min) || 0;
      }
    });

    let regraAAcionada = 0;
    const porRegra = { a: 0, b: 0, c: 0, d: 0 };
    regrasRes.rows.forEach(r => {
      const reg = String(r.regra_aplicada || '').trim();
      const cnt = parseInt(r.total, 10) || 0;
      if (porRegra[reg] !== undefined) porRegra[reg] = cnt;
      if (reg === 'a') regraAAcionada = cnt;
    });

    // --- PARTE B: Total de pacientes de busca ativa que compareceram por motivo e % com "Oferta feita" ---
    // Consolida o estado final de cada par (dia_recife, entrada_fila_id, motivo_id) para:
    // 1. Evitar colisão de entrada_fila_id após /api/reset em dias diferentes.
    // 2. Descontar motivos marcados e depois removidos ('remover_item') no mesmo dia para aquele paciente.
    const motivosBuscaRes = await pool.query(
      `WITH estado_item AS (
         SELECT
           DATE(l.data_hora AT TIME ZONE 'America/Recife') AS dia_recife,
           l.entrada_fila_id,
           l.motivo_id,
           (ARRAY_AGG(l.acao ORDER BY l.data_hora DESC, l.id DESC) FILTER (WHERE l.acao IN ('marcar_item', 'remover_item')))[1] AS ultima_acao_marcacao,
           BOOL_OR(l.acao = 'ofertar') AS foi_ofertado
         FROM log_busca_ativa l
         WHERE l.entrada_fila_id IS NOT NULL
           AND l.motivo_id IS NOT NULL
           AND ${sqlPeriodoRecifeRange('l.data_hora', '$1::date', '$2::date')}
           ${turnoFilterBusca}
         GROUP BY DATE(l.data_hora AT TIME ZONE 'America/Recife'), l.entrada_fila_id, l.motivo_id
       ),
       itens_ativos AS (
         SELECT dia_recife, entrada_fila_id, motivo_id, foi_ofertado
         FROM estado_item
         WHERE ultima_acao_marcacao = 'marcar_item'
       )
       SELECT
         m.id AS motivo_id,
         m.descricao,
         m.setor_sugerido,
         m.ativo,
         COUNT(ia.entrada_fila_id) AS total_pacientes,
         COUNT(ia.entrada_fila_id) FILTER (WHERE ia.foi_ofertado = true) AS total_ofertados
       FROM motivos_busca_ativa m
       LEFT JOIN itens_ativos ia ON ia.motivo_id = m.id
       GROUP BY m.id, m.descricao, m.setor_sugerido, m.ativo
       ORDER BY total_pacientes DESC, m.id ASC`,
      [dataInicio, dataFim]
    );

    const resumoPacientesBuscaRes = await pool.query(
      `WITH estado_item AS (
         SELECT
           DATE(l.data_hora AT TIME ZONE 'America/Recife') AS dia_recife,
           l.entrada_fila_id,
           l.motivo_id,
           (ARRAY_AGG(l.acao ORDER BY l.data_hora DESC, l.id DESC) FILTER (WHERE l.acao IN ('marcar_item', 'remover_item')))[1] AS ultima_acao_marcacao,
           BOOL_OR(l.acao = 'ofertar') AS foi_ofertado
         FROM log_busca_ativa l
         WHERE l.entrada_fila_id IS NOT NULL
           AND l.motivo_id IS NOT NULL
           AND ${sqlPeriodoRecifeRange('l.data_hora', '$1::date', '$2::date')}
           ${turnoFilterBusca}
         GROUP BY DATE(l.data_hora AT TIME ZONE 'America/Recife'), l.entrada_fila_id, l.motivo_id
       ),
       itens_ativos AS (
         SELECT dia_recife, entrada_fila_id, motivo_id, foi_ofertado
         FROM estado_item
         WHERE ultima_acao_marcacao = 'marcar_item'
       )
       SELECT
         COUNT(DISTINCT (dia_recife, entrada_fila_id)) AS total_pacientes_busca,
         COUNT(DISTINCT CASE WHEN foi_ofertado = true THEN (dia_recife, entrada_fila_id) END) AS total_pacientes_ofertados
       FROM itens_ativos`,
      [dataInicio, dataFim]
    );

    const totalPacBusca = parseInt(resumoPacientesBuscaRes.rows[0]?.total_pacientes_busca, 10) || 0;
    const totalPacOfertados = parseInt(resumoPacientesBuscaRes.rows[0]?.total_pacientes_ofertados, 10) || 0;
    const percentualGeralOfertado = totalPacBusca > 0
      ? Number(((totalPacOfertados / totalPacBusca) * 100).toFixed(1))
      : 0;

    const porMotivo = motivosBuscaRes.rows.map(r => {
      const tot = parseInt(r.total_pacientes, 10) || 0;
      const ofe = Math.min(tot, parseInt(r.total_ofertados, 10) || 0);
      const pct = tot > 0 ? Number(((ofe / tot) * 100).toFixed(1)) : 0;
      return {
        motivo_id: r.motivo_id,
        descricao: r.descricao,
        setor_sugerido: r.setor_sugerido,
        ativo: r.ativo,
        total_pacientes: tot,
        total_ofertados: ofe,
        percentual_ofertado: pct
      };
    });

    res.json({
      filtro: {
        data_inicio: dataInicio,
        data_fim: dataFim,
        periodo,
        fuso: 'America/Recife'
      },
      config_prioridade: CONFIG_PRIORIDADE,
      parteA: {
        por_nivel: [niveisMap[1], niveisMap[2], niveisMap[3]],
        regra_a_acionada: regraAAcionada,
        por_regra: porRegra
      },
      parteB: {
        total_pacientes_busca_ativa: totalPacBusca,
        total_pacientes_com_oferta: totalPacOfertados,
        percentual_geral_oferta: percentualGeralOfertado,
        por_motivo: porMotivo
      }
    });
  } catch (error) {
    console.error('Erro em /api/admin/relatorio-prioridade-busca:', error);
    res.status(500).json({ error: error.message });
  }
});

/* ============================================================================
 * STUB FUTURO (NÃO IMPLEMENTADO NESTA FASE — PREPARAÇÃO PARA IMPORTAÇÃO CSV ALUMIA)
 * ============================================================================
 * Quando a Secretaria de Saúde / Conecta Saúde liberar exportação padronizada CSV
 * do painel alumIA (recife.pe.radarsaude.com.br):
 *
 * // app.post('/api/admin/alumia/import-csv', async (req, res) => {
 * //   // 1. Validar senha administrativa (isValidAdminPass)
 * //   // 2. Receber lote CSV em memória (sem gravar diagnóstico/CID, apenas nome/CNS/pendência administrativa)
 * //   // 3. Cruzar com a fila do dia (patients) para pré-sugerir o sinalizador "Busca ativa (alumIA)" na recepção
 * //   // 4. Descartar dados ao final do expediente seguindo a rotina de limpeza diária (/api/reset)
 * // });
 * ============================================================================ */

setupMano(app, pool, { getSessionFromRequest, isValidAdminPass, isValidReguladorPass });

// Serve dashboard page
app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});



// Serve frontend
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start server
server.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
  console.log(`📊 Database: PostgreSQL (Neon)`);
  // initDB() já foi chamado na linha de boot (antes deste listen).
  // NÃO chamar de novo aqui para evitar ~15 ALTER TABLE queries extras
  // a cada restart, que impediriam o Auto-suspend do Neon.
});
