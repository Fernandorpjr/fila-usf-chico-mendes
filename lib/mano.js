// Módulo Backend do Mano (SISREG III Assistido) — Área estritamente restrita ao Administrador.
// Regras: sem upload duplicado, lê o anexo mais recente direto de receitas_previas,
// leitura por IA Gemini (API paga) apenas sob demanda do Admin, expiração 7 dias (168h) e Opção 1 no apagamento.
const fs = require('fs');
const path = require('path');
const {
  getSessionFromRequest: defaultGetSessionFromRequest,
  isValidAdminPass: defaultIsValidAdminPass,
  isValidReguladorPass: defaultIsValidReguladorPass
} = require('./seguranca');
const {
  ENCAMINHAMENTO_RETENCAO_HORAS,
  PREVIA_RETENCAO_HORAS,
  SQL_EH_ENCAMINHAMENTO_PREVIA,
  limparPreviasExpiradasThrottled,
  normalizarAnexosPrevia
} = require('./receitas');
const {
  executarOcrGeminiJson,
  isOcrIaDesativado
} = require('./ocr-ai');
const {
  carregarCatalogoSisregAtivo,
  buscarProcedimentosSisreg,
  ehRotuloGenericoExame,
  ehContextoPedidoExame,
  expandirAbreviacoesExame,
  mapearExamesComIaNoCatalogo
} = require('./sisreg');

const MANO_ASSETS = Object.freeze({
  'index.html': {
    filePath: path.join(__dirname, '..', 'private', 'mano', 'index.html'),
    contentType: 'text/html; charset=utf-8'
  },
  'mano.css': {
    filePath: path.join(__dirname, '..', 'private', 'mano', 'mano.css'),
    contentType: 'text/css; charset=utf-8'
  },
  'mano.js': {
    filePath: path.join(__dirname, '..', 'private', 'mano', 'mano.js'),
    contentType: 'application/javascript; charset=utf-8'
  }
});

let _tabelaManoCriada = false;

function setAdminNoStoreHeaders(res) {
  res.set('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  res.set('Surrogate-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
}

function extrairHostBancoSeguro(databaseUrl = process.env.DATABASE_URL) {
  if (!databaseUrl) return null;
  try {
    return new URL(String(databaseUrl)).hostname || null;
  } catch {
    return null;
  }
}

/**
 * Garante acesso exclusivo de Administrador (role === 'admin') ou Regulador (role === 'regulador')
 * a páginas, assets e APIs do Mano. Gerente e equipe comum recebem HTTP 403.
 */
function requireStrictAdmin(deps = {}) {
  const getSession = deps.getSessionFromRequest || defaultGetSessionFromRequest;
  const checkAdminPass = deps.isValidAdminPass || defaultIsValidAdminPass;
  const checkReguladorPass = deps.isValidReguladorPass || defaultIsValidReguladorPass;

  return (req, res, next) => {
    setAdminNoStoreHeaders(res);

    const isApi = String(req.originalUrl || req.path || '').startsWith('/api');
    const sess = req.session || getSession(req);
    const headerPass = req.headers?.['x-admin-password'] || req.headers?.['x-admin-pass'];
    const passValid = Boolean(headerPass && checkAdminPass(headerPass));
    const regPassValid = Boolean(!passValid && headerPass && checkReguladorPass(headerPass));

    if (!sess && !passValid && !regPassValid) {
      if (isApi) {
        return res.status(401).json({
          error: 'Sessão de administrador ou regulador necessária.',
          code: 'ADMIN_AUTH_REQUIRED'
        });
      }
      return res.status(401).type('text/plain; charset=utf-8').send('Sessão de administrador ou regulador necessária.');
    }

    const role = passValid ? 'admin' : (regPassValid ? 'regulador' : String(sess?.role || ''));
    if (role !== 'admin' && role !== 'regulador') {
      if (isApi) {
        return res.status(403).json({
          error: 'Acesso restrito ao Administrador e Regulador.',
          code: 'ADMIN_ONLY'
        });
      }
      return res.status(403).type('text/plain; charset=utf-8').send('Acesso restrito ao Administrador e Regulador.');
    }

    req.manoRole = role;
    req.manoAdminUser = passValid
      ? 'admin_header'
      : (regPassValid ? 'regulador_header' : (sess?.usuario || role));
    return next();
  };
}

async function garantirTabelaMano(db) {
  if (_tabelaManoCriada || !db || typeof db.query !== 'function') return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS mano_solicitacoes (
      id SERIAL PRIMARY KEY,
      patient_id INTEGER UNIQUE NOT NULL,
      previa_id INTEGER,
      status TEXT NOT NULL DEFAULT 'pendente',
      campos_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      codigo_solicitacao TEXT,
      anexo_apagado BOOLEAN NOT NULL DEFAULT FALSE,
      anexo_apagado_em TIMESTAMPTZ,
      criado_por TEXT,
      concluido_por TEXT,
      concluido_em TIMESTAMPTZ,
      expira_em TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '7 days'),
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await db.query('CREATE INDEX IF NOT EXISTS idx_mano_solicitacoes_status ON mano_solicitacoes (status)');
  await db.query('CREATE INDEX IF NOT EXISTS idx_mano_solicitacoes_expira ON mano_solicitacoes (expira_em)');
  _tabelaManoCriada = true;
}

async function limparSolicitacoesManoExpiradas(db) {
  if (!db || typeof db.query !== 'function') return 0;
  try {
    const tblRes = await db.query("SELECT to_regclass('public.mano_solicitacoes') AS tbl");
    if (!tblRes?.rows?.[0]?.tbl) return 0;
    const delRes = await db.query(
      `DELETE FROM mano_solicitacoes
       WHERE expira_em < CURRENT_TIMESTAMP`
    );
    return delRes?.rowCount || 0;
  } catch (err) {
    console.warn('[mano] Aviso ao limpar solicitações expiradas:', err.message);
    return 0;
  }
}

/**
 * Extrai o anexo mais recente diretamente da linha de receitas_previas sem duplicar arquivo.
 */
function extrairAnexoMaisRecentePrevia(row, indiceSolicitado = null) {
  if (!row || typeof row !== 'object') return null;
  const anexosNorm = normalizarAnexosPrevia(row.anexos, row.imagem_base64, row.tipo_receita);
  const comDados = anexosNorm.filter(a => a && typeof a.imagem_base64 === 'string' && a.imagem_base64.length > 20);
  if (comDados.length > 0) {
    const idxValido = (Number.isInteger(indiceSolicitado) && indiceSolicitado >= 0 && indiceSolicitado < comDados.length)
      ? indiceSolicitado
      : (comDados.length - 1);
    const selecionado = comDados[idxValido];
    const mime = selecionado.mime_type ||
      (selecionado.imagem_base64.startsWith('data:application/pdf') ? 'application/pdf' : 'image/jpeg');
    return {
      origem: 'receitas_previas',
      qtd_anexos: comDados.length,
      indice: idxValido,
      tipo: mime === 'application/pdf' ? 'pdf' : 'image',
      mime_type: mime,
      categoria: selecionado.categoria || 'encaminhamento',
      rotulo: selecionado.rotulo || null,
      nome_arquivo: selecionado.nome_arquivo || null,
      imagem_base64: selecionado.imagem_base64
    };
  }
  if (typeof row.imagem_base64 === 'string' && row.imagem_base64.length > 20) {
    const mime = row.imagem_base64.startsWith('data:application/pdf') ? 'application/pdf' : 'image/jpeg';
    return {
      origem: 'receitas_previas',
      qtd_anexos: 1,
      indice: 0,
      tipo: mime === 'application/pdf' ? 'pdf' : 'image',
      mime_type: mime,
      categoria: 'encaminhamento',
      rotulo: null,
      nome_arquivo: null,
      imagem_base64: row.imagem_base64
    };
  }
  return null;
}

const CAMPOS_MANO_TEXTO = [
  'nu_cns',
  'cpf',
  'nome_paciente',
  'nome_mae',
  'dt_nascimento',
  'sexo',
  'pa',
  'cid10',
  'nomeprofsol',
  'cpfprofsol',
  'procedimento_nome',
  'dt_desejada',
  'carater',
  'cnes_desejada',
  'centralreg',
  'crm',
  'telefone',
  'bairro',
  'endereco',
  'hipotese_diagnostica'
];

function sanitizarCamposMano(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const k of CAMPOS_MANO_TEXTO) {
    if (raw[k] === undefined || raw[k] === null) continue;
    const s = String(raw[k]).trim();
    const maxLen = k === 'procedimento_nome'
      ? 2500
      : ((k === 'endereco' || k === 'hipotese_diagnostica') ? 300 : 200);
    if (s) out[k] = s.slice(0, maxLen);
  }
  if (raw.observacao !== undefined && raw.observacao !== null) {
    const obs = String(raw.observacao).trim();
    if (obs) out.observacao = obs.slice(0, 2000);
  }
  if (raw.ret !== undefined) {
    out.ret = Boolean(raw.ret);
  }
  return out;
}

function validarCodigoSolicitacaoMano(raw) {
  const codigo = String(raw || '').trim();
  const alnum = (codigo.match(/[A-Za-z0-9]/g) || []).length;
  if (!codigo || alnum < 5 || codigo.length > 40 || !/^[A-Za-z0-9._-]+$/.test(codigo)) {
    return {
      valid: false,
      error: 'Informe um Código da Solicitação válido (mínimo 5 caracteres alfanuméricos) para concluir.'
    };
  }
  return { valid: true, codigo };
}

const PROMPT_OCR_MANO_SISREG = `Você auxilia um operador do SUS (USF Chico Mendes, Recife/PE) a transcrever um encaminhamento, guia ou pedido de exame para o sistema SISREG III.
REGRA CLÍNICA OBRIGATÓRIA:
- Extraia SOMENTE o que estiver claramente legível no documento.
- Se um campo estiver ilegível, rasurado, cortado ou ausente, retorne null. NUNCA adivinhe nem invente dados clínicos, códigos, CPF, CNS ou nomes.
- Responda exclusivamente com um objeto JSON válido com estas chaves:
{
  "paciente_nome": string | null,
  "nu_cns": string | null,
  "cpf": string | null,
  "nome_mae": string | null,
  "dt_nascimento": string | null,
  "telefone": string | null,
  "bairro": string | null,
  "endereco": string | null,
  "especialidade": string | null,
  "procedimento_nome": string | null,
  "procedimentos_pedidos": string[],
  "hipotese_diagnostica": string | null,
  "codigo_solicitacao": string | null,
  "ret": boolean | null,
  "cid10": string | null,
  "nomeprofsol": string | null,
  "crm": string | null,
  "carater": "Eletivo" | "Prioritário" | "Urgência" | "Emergência" | null,
  "observacao": string | null,
  "confianca": number,
  "alerta_ilegibilidade": string | null
}
Orientação dos campos:
- "nu_cns": apenas dígitos (15 dígitos do Cartão SUS / CNS) se legível. ATENÇÃO CRÍTICA: na Ficha de Solicitação Ambulatorial do SUS Recife, muitas vezes o CPF de 11 dígitos está escrito dentro do campo impresso "Número do Cartão Nacional de Saúde - CNS" — nunca descarte 11 dígitos legíveis; coloque-os obrigatoriamente em "cpf" e deixe "nu_cns" como null!
- "cpf": apenas dígitos (11 dígitos do CPF do paciente, ex.: "12345678901") se legível — extraia OBRIGATORIAMENTE mesmo quando escrito no campo impresso de CNS; caso contrário null.
- "dt_nascimento": formato DD/MM/AAAA se legível; caso contrário null.
- "telefone": telefone/celular com DDD se legível; caso contrário null.
- "bairro": bairro do paciente (esta unidade atende Areias, Estância e Caçote em Recife/PE).
- "endereco": logradouro e número se legível.
- "especialidade": especialidade ou grupo ambulatorial do SISREG (ex.: "EXAME LABORATORIAL", "CARDIOLOGIA", "ULTRASSONOGRAFIA", "OFTALMOLOGIA").
- "procedimentos_pedidos": lista em array com CADA exame ou procedimento solicitado separadamente (1 item por exame). EXPANDA abreviações laboratoriais brasileiras (ex.: "Hemog." -> "Hemograma completo", "Creat." -> "Creatinina", "Ac. Fol." -> "Ácido fólico (Folato)", "Ac. Urico" -> "Ácido úrico", "Bilir. T.+F" -> "Bilirrubina total e frações", "Col. T.+Fr" -> ["Colesterol total", "Colesterol HDL", "Colesterol LDL"], "Prot. T + F" -> "Proteínas totais e frações", "Urocul" -> "Urocultura", "Rubeolag" -> "Rubéola anticorpos IgG", "Atpo" -> "Anti-TPO"). Transcreva SEMPRE o NOME COMPLETO com região anatômica e subtipo exato (ex.: diferencie "ABDOMEN TOTAL" de "ABDOMEN SUPERIOR" e de "PAREDE ABDOMINAL"), inclua "DOPPLER" somente se estiver explicitamente pedido e inclua o lado ("DIREITO", "ESQUERDO", "BILATERAL") quando legível. Se o código unificado SISREG/SUS de 10 dígitos (ex.: 0205020046) estiver impresso no documento, inclua-o ao lado do nome (ex.: "ULTRA-SONOGRAFIA DE ABDOMEN TOTAL (0205020046)"). NÃO duplique sinônimos (ex.: não repetir TGO e AST, TGP e ALT, B12 e Vitamina B12). NUNCA inclua cabeçalhos genéricos como "Exames laboratoriais diversos". Ignore códigos internos curtos de 6–7 dígitos.
- "procedimento_nome": mesmos itens de "procedimentos_pedidos" separados por quebra de linha (1 por linha). Se for apenas consulta de especialidade sem lista separada, pode ser null.
- "hipotese_diagnostica": hipótese diagnóstica ou diagnóstico inicial se legível.
- "codigo_solicitacao": protocolo/código da solicitação se for espelho PDF do SISREG; caso contrário null.
- "ret": true somente se indicar retorno/reavaliação; false se 1ª vez explícita; caso contrário null.
- "cid10": código CID-10 se legível (ex.: "I10", "E11.9"); caso contrário null.
- "nomeprofsol": nome do médico/profissional solicitante (sem CRM).
- "crm": conselho/registro (ex.: "CRM-PE 12345").
- "observacao": justificativa clínica / quadro clínico / motivo do encaminhamento legível.`;

function extrairBase64EMime(dataUrl) {
  const s = String(dataUrl || '').trim();
  const m = s.match(/^data:([a-z0-9.+\-\/]+);base64,(.+)$/i);
  if (m) {
    return { mimeType: m[1].toLowerCase(), base64Data: m[2].replace(/\s+/g, '') };
  }
  return { mimeType: 'image/jpeg', base64Data: s };
}

function normalizarCaraterMano(raw) {
  const v = String(raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  if (!v) return null;
  if (v === 'eletivo' || v === 'azul' || v === 'rotina') return 'Eletivo';
  if (v === 'prioritario' || v === 'verde' || v === 'prioridade') return 'Prioritário';
  if (v === 'urgencia' || v === 'amarelo') return 'Urgência';
  if (v === 'emergencia' || v === 'vermelho') return 'Emergência';
  return null;
}

function separarDigitosCnsCpfMano(cnsRaw, cpfRaw) {
  const cStr = String(cnsRaw || '').trim();
  const pStr = String(cpfRaw || '').trim();
  const cDig = cStr.replace(/\D/g, '');
  const pDig = pStr.replace(/\D/g, '');

  let nu_cns = null;
  let cpf = null;

  if (cDig.length === 15) nu_cns = cDig;
  else if (cDig.length === 11) cpf = cDig;

  if (pDig.length === 11) cpf = pDig;
  else if (pDig.length === 15 && !nu_cns) nu_cns = pDig;

  if (!nu_cns && cStr && cDig.length > 0 && cDig.length !== 11) nu_cns = cStr;
  if (!cpf && pStr && pDig.length > 0 && pDig.length !== 15) cpf = pStr;

  return { nu_cns: nu_cns || null, cpf: cpf || null };
}

function normTextoSimplesMano(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function extrairPaLimpoDaHierarquiaMano(hierarchyRaw, fallback = '') {
  const fb = String(fallback || '').trim();
  const raw = String(hierarchyRaw || '').trim();
  if (!raw) return fb;
  const genericos = new Set(['procedimento ambulatorial', 'grupo principal', 'procedimentos', 'consultas', 'exames']);
  const partes = raw.split('>').map(p => p.trim()).filter(Boolean).reverse();
  for (const parte of partes) {
    const limpa = parte.replace(/^\s*\d+(?:\.\d+)*\s*[-–.)]?\s*/, '').replace(/\s+/g, ' ').trim();
    if (!limpa) continue;
    if (genericos.has(normTextoSimplesMano(limpa))) continue;
    return limpa;
  }
  return fb;
}

function dividirListaProcedimentosMano(raw) {
  if (Array.isArray(raw)) {
    return raw.map(x => String(x || '').trim()).filter(Boolean);
  }
  const s = String(raw || '').trim();
  if (!s) return [];
  const partes = [];
  let atual = '';
  let prof = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(') {
      prof++;
      atual += ch;
    } else if (ch === ')') {
      prof = Math.max(0, prof - 1);
      atual += ch;
    } else if (prof === 0 && (ch === '\n' || ch === '\r' || ch === ';')) {
      const limpo = atual.trim();
      if (limpo) partes.push(limpo);
      atual = '';
    } else {
      atual += ch;
    }
  }
  const fim = atual.trim();
  if (fim) partes.push(fim);
  return partes;
}

function enriquecerProcedimentosComCatalogo(catalogoLista, procedimentosBrutos, opts = {}) {
  const listaCat = Array.isArray(catalogoLista) ? catalogoLista : [];
  const itensRaw = dividirListaProcedimentosMano(procedimentosBrutos);
  const temEspecificos = itensRaw.some(it => !ehRotuloGenericoExame(it));
  const itensFiltrados = temEspecificos ? itensRaw.filter(it => !ehRotuloGenericoExame(it)) : [];
  const itensEntrada = [];
  for (const it of itensFiltrados) {
    for (const exp of expandirAbreviacoesExame(it)) {
      if (!ehRotuloGenericoExame(exp)) itensEntrada.push(exp);
    }
  }
  const tipoFiltro = ehContextoPedidoExame(itensEntrada, opts.especialidade || '') ? 'Exame' : null;
  const linhas = [];
  const vistos = new Set();
  const codigosVistos = new Set();
  const votosPa = new Map();
  let totalResolvidos = 0;

  const adicionarLinha = (txt, codigoUnico = '') => {
    const limpo = String(txt || '').trim();
    if (!limpo) return;
    const codClean = String(codigoUnico || '').replace(/\D/g, '');
    const nomeSemParen = normTextoSimplesMano(limpo.replace(/\([^)]*\)/g, ' '));
    const temVarAnat = /\b(direit|esquerd|urina|boca|ferida|lagrimal|orofaringe|uretral|vaginal|fezes|parede|abdomen|superior|total|doppler|mama|tireoide|pelvic|transvaginal|obstetric|prostata)\b/.test(nomeSemParen);
    if (/^0\d{9}$/.test(codClean) && !temVarAnat) {
      if (codigosVistos.has(codClean)) return;
      codigosVistos.add(codClean);
    }
    const chave = normTextoSimplesMano(limpo);
    if (vistos.has(chave)) return;
    vistos.add(chave);
    linhas.push(limpo);
  };

  const registrarPa = (hierarchy) => {
    const pa = extrairPaLimpoDaHierarquiaMano(hierarchy, '');
    if (!pa) return;
    votosPa.set(pa, (votosPa.get(pa) || 0) + 1);
  };

  for (const item of itensEntrada) {
    const mCod = item.match(/\b(0\d{9})\b/);
    if (mCod) {
      const cod = mCod[1];
      const matchCat = listaCat.find(p => String(p.code || '').replace(/\D/g, '') === cod && (!tipoFiltro || p.type === tipoFiltro));
      if (matchCat?.hierarchy) registrarPa(matchCat.hierarchy);
      adicionarLinha(item, cod);
      totalResolvidos++;
      continue;
    }

    if (listaCat.length === 0) {
      adicionarLinha(item);
      continue;
    }

    const ehConsulta = /^(?:primeira\s+)?consulta\b/.test(normTextoSimplesMano(item));
    const resultados = buscarProcedimentosSisreg(listaCat, item, {
      tipo: ehConsulta ? null : tipoFiltro,
      idade: opts.idade || null,
      tipoVaga: opts.tipoVaga || null,
      limite: 4
    });

    const top = resultados && resultados[0] ? resultados[0] : null;
    const segundo = resultados && resultados[1] ? resultados[1] : null;
    const normSemParen = (v) => normTextoSimplesMano(String(v || '').replace(/\([^)]*\)/g, ' '));
    const itemNormSemP = normSemParen(item);
    const topNormSemP = top ? normSemParen(top.name) : '';
    const codTopClean = top ? String(top.code || '').replace(/\D/g, '') : '';
    const codSegClean = segundo ? String(segundo.code || '').replace(/\D/g, '') : '';
    const limparAliasMano = (nome) => normTextoSimplesMano(
      String(nome || '').replace(/\([^()]{1,18}\)/g, (match, inner) => {
        const n = normTextoSimplesMano(inner);
        if (/\b(?:doppler|direit|esquerd|bilateral|parede|total|superior|inferior|urina|boca|ferida|fezes|vaginal|uretral|orofaringe|lagrimal|pediatr|adulto|retorno|diagnost|cirurg)\b/.test(n)) {
          return match;
        }
        return n.includes(' ') || n.includes(',') ? match : ' ';
      })
    ).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const temConflitoEmpate = (a, b) => {
      const na = normTextoSimplesMano(a?.name || '');
      const nb = normTextoSimplesMano(b?.name || '');
      if (/\bdireit/.test(na) !== /\bdireit/.test(nb)) return true;
      if (/\besquerd/.test(na) !== /\besquerd/.test(nb)) return true;
      if (/\bparede\b/.test(na) !== /\bparede\b/.test(nb)) return true;
      if (/\bdoppler\b/.test(na) !== /\bdoppler\b/.test(nb)) return true;
      if (/\bsuperior\b/.test(na) !== /\bsuperior\b/.test(nb)) return true;
      if (/\bretorno\b/.test(na) !== /\bretorno\b/.test(nb)) return true;
      if (/\bcirurg/.test(na) !== /\bcirurg/.test(nb)) return true;
      const baseA = limparAliasMano(a?.name || '');
      const baseB = limparAliasMano(b?.name || '');
      if (baseA && baseB && baseA !== baseB) return true;
      return false;
    };
    const mesmoCodigoSemConflito = Boolean(
      top && segundo &&
      /^0\d{9}$/.test(codTopClean) &&
      codTopClean === codSegClean &&
      (Number(top.score || 0) - Number(segundo.score || 0)) >= 0 &&
      !temConflitoEmpate(top, segundo) &&
      !resultados.slice(1).some(r => {
        const cr = String(r.code || '').replace(/\D/g, '');
        return cr !== codTopClean && (Number(top.score || 0) - Number(r.score || 0)) < 12;
      }) &&
      !resultados.slice(1).some(r => {
        const cr = String(r.code || '').replace(/\D/g, '');
        return cr === codTopClean && (Number(top.score || 0) - Number(r.score || 0)) < 12 && temConflitoEmpate(top, r);
      })
    );
    const diffOk = top && (!segundo || (Number(top.score || 0) - Number(segundo.score || 0)) >= 12);
    const matchExato = top && topNormSemP && itemNormSemP && topNormSemP === itemNormSemP;

    if (top && (resultados.length === 1 || diffOk || mesmoCodigoSemConflito || matchExato)) {
      const linhaResolvida = /^0\d{9}$/.test(codTopClean) ? `${top.name} (${codTopClean})` : top.name;
      registrarPa(top.hierarchy);
      adicionarLinha(linhaResolvida, codTopClean);
      totalResolvidos++;
    } else {
      // Mesmo quando subtipos empatam no Passo 2, se todos compartilham o mesmo grupo PA, registra o PA!
      if (resultados.length > 0) {
        const pasUnicos = Array.from(new Set(
          resultados.map(r => extrairPaLimpoDaHierarquiaMano(r?.hierarchy, '')).filter(Boolean)
        ));
        if (pasUnicos.length === 1) {
          registrarPa(resultados[0].hierarchy);
        }
      }
      adicionarLinha(item);
    }
  }

  let paSugerido = null;
  let maxVotos = 0;
  for (const [pa, cnt] of votosPa.entries()) {
    if (cnt > maxVotos) {
      maxVotos = cnt;
      paSugerido = pa;
    }
  }

  return {
    linhas,
    procedimento_nome: linhas.join('\n'),
    pa_sugerido: paSugerido,
    total_resolvidos: totalResolvidos
  };
}

function normalizarCamposOcrMano(parsed) {
  if (!parsed || typeof parsed !== 'object') return {};
  const listaProcs = [];
  const vistosProc = new Set();
  const addProc = (v) => {
    for (const item of dividirListaProcedimentosMano(v)) {
      const k = normTextoSimplesMano(item);
      if (k && !vistosProc.has(k)) {
        vistosProc.add(k);
        listaProcs.push(item);
      }
    }
  };
  if (Array.isArray(parsed.procedimentos_pedidos) && parsed.procedimentos_pedidos.length > 0) {
    addProc(parsed.procedimentos_pedidos);
  }
  addProc(parsed.procedimento_nome);
  const procedimento_nome = listaProcs.length > 0 ? listaProcs.join('\n') : null;
  const { nu_cns, cpf } = separarDigitosCnsCpfMano(
    parsed.nu_cns || parsed.paciente_cns,
    parsed.cpf || parsed.paciente_cpf || parsed.nu_cpf
  );
  const bruto = {
    nu_cns,
    cpf,
    nome_paciente: parsed.nome_paciente || parsed.paciente_nome || null,
    nome_mae: parsed.nome_mae || parsed.paciente_mae || null,
    dt_nascimento: parsed.dt_nascimento || parsed.paciente_data_nascimento || null,
    telefone: parsed.telefone || parsed.paciente_telefone || null,
    bairro: parsed.bairro || parsed.paciente_bairro || null,
    endereco: parsed.endereco || parsed.paciente_endereco || null,
    pa: parsed.pa || parsed.especialidade || parsed.especialidade_ou_exame || null,
    procedimento_nome,
    hipotese_diagnostica: parsed.hipotese_diagnostica || null,
    cid10: parsed.cid10 || null,
    nomeprofsol: parsed.nomeprofsol || parsed.medico_solicitante || null,
    crm: parsed.crm || parsed.crm_conselho || null,
    carater: normalizarCaraterMano(parsed.carater || parsed.risco),
    observacao: parsed.observacao || parsed.observacoes_revisada || parsed.justificativa || null
  };
  if (typeof parsed.ret === 'boolean') {
    bruto.ret = parsed.ret;
  }
  return sanitizarCamposMano(bruto);
}

function listarQuemUsaAnexo(pacienteRow) {
  const consumidores = ['RegulaAí (Admin/Regulador · até 7 dias)'];
  if (pacienteRow) {
    const st = String(pacienteRow.status || '').toLowerCase();
    const setor = pacienteRow.setor ? ` (${pacienteRow.setor})` : '';
    if (st === 'aguardando' || st === 'chamado') {
      consumidores.push(`Fila ativa${setor}: paciente com status "${st}"`);
    }
    consumidores.push('Formulários PEC / Resumo (usam apenas os metadados de texto, mantidos após apagar o binário)');
  }
  return consumidores;
}

async function limparBinarioPreviaMantendoMetadados(db, patientId) {
  const r = await db.query(
    `UPDATE receitas_previas
     SET imagem_base64 = NULL,
         anexos = NULL,
         tem_imagem = FALSE,
         qtd_anexos = 0,
         anexos_meta = '[]'::jsonb,
         updated_at = CURRENT_TIMESTAMP
     WHERE patient_id = $1
     RETURNING id, patient_id`,
    [patientId]
  );
  return r.rowCount || 0;
}

function responderArquivoRestrito(res, assetKey) {
  const asset = Object.prototype.hasOwnProperty.call(MANO_ASSETS, assetKey) ? MANO_ASSETS[assetKey] : null;
  if (!asset) {
    return res.status(404).type('text/plain; charset=utf-8').send('Arquivo não encontrado.');
  }
  fs.readFile(asset.filePath, (err, content) => {
    if (err) {
      return res.status(500).type('text/plain; charset=utf-8').send('Falha ao carregar recurso do Mano.');
    }
    res.type(asset.contentType).send(content);
  });
}

function setupMano(app, pool, deps = {}) {
  const guard = requireStrictAdmin(deps);

  // Área restrita HTML/CSS/JS servida fora de public/ apenas para Administrador ou Regulador
  app.get('/admin/mano', guard, (_req, res) => responderArquivoRestrito(res, 'index.html'));
  app.get('/admin/mano/', guard, (_req, res) => responderArquivoRestrito(res, 'index.html'));
  app.get('/admin/mano/assets/:file', guard, (req, res) => {
    responderArquivoRestrito(res, String(req.params.file || '').trim());
  });
  app.get('/admin/regulaai', guard, (_req, res) => responderArquivoRestrito(res, 'index.html'));
  app.get('/admin/regulaai/', guard, (_req, res) => responderArquivoRestrito(res, 'index.html'));
  app.get('/admin/regulaai/assets/:file', guard, (req, res) => {
    responderArquivoRestrito(res, String(req.params.file || '').trim());
  });

  app.get('/api/admin/mano/status', guard, (req, res) => {
    const geminiKey = deps.geminiApiKey || process.env.GEMINI_API_KEY;
    res.json({
      ok: true,
      modulo: 'mano',
      nome_exibicao: 'RegulaAí',
      fase: 2,
      role: req.manoRole || 'admin',
      retencao_encaminhamento_horas: ENCAMINHAMENTO_RETENCAO_HORAS,
      retencao_encaminhamento_dias: 7,
      retencao_receita_horas: PREVIA_RETENCAO_HORAS,
      apagamento_modo: 'opcao_1',
      upload_no_mano: false,
      ia_externa_no_mano: false,
      ia_gemini_disponivel: Boolean(!isOcrIaDesativado() && geminiKey),
      ia_modo: 'gemini_pago_sob_demanda',
      db_endpoint_host: extrairHostBancoSeguro()
    });
  });

  app.get('/api/admin/mano/pa-opcoes', guard, async (_req, res) => {
    try {
      const cat = await carregarCatalogoSisregAtivo(pool);
      const lista = Array.isArray(cat?.procedimentos) ? cat.procedimentos : [];
      const vistos = new Map();
      for (const p of lista) {
        const pa = extrairPaLimpoDaHierarquiaMano(p?.hierarchy, '');
        if (!pa) continue;
        const k = normTextoSimplesMano(pa);
        if (k && !vistos.has(k)) {
          vistos.set(k, pa);
        }
      }
      const opcoes = Array.from(vistos.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
      return res.json({ ok: true, total: opcoes.length, opcoes });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/admin/mano/catalogo-busca', guard, async (req, res) => {
    const q = String(req.query?.q || '').trim().slice(0, 120);
    if (q.length < 2) {
      return res.json({ ok: true, resultados: [] });
    }
    try {
      const cat = await carregarCatalogoSisregAtivo(pool);
      const listaBase = Array.isArray(cat?.procedimentos) ? cat.procedimentos : [];
      const qDigits = q.replace(/\D/g, '');
      let resultados;
      if (qDigits.length === 10 && qDigits.startsWith('0') && /^[0-9.\-\s]+$/.test(q)) {
        resultados = listaBase.filter(p => String(p.code || '').replace(/\D/g, '') === qDigits).slice(0, 20);
      } else {
        resultados = buscarProcedimentosSisreg(listaBase, q, { limite: 10 });
      }
      return res.json({
        ok: true,
        resultados: resultados.map(p => ({
          code: String(p.code || ''),
          name: String(p.name || ''),
          type: String(p.type || ''),
          hierarchy: String(p.hierarchy || '')
        }))
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/admin/mano/atendimentos/:patientId/ler-ia', guard, async (req, res) => {
    const patientId = Number(req.params.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ error: 'ID de atendimento inválido.' });
    }
    if (isOcrIaDesativado()) {
      return res.status(503).json({
        error: 'Leitura automática por IA está temporariamente pausada. Preencha os campos manualmente.',
        fallback_manual: true,
        disabled: true
      });
    }
    try {
      await garantirTabelaMano(pool);
      const r = await pool.query(
        `SELECT rp.id, rp.patient_id, rp.tipo_receita, rp.imagem_base64, rp.anexos
         FROM receitas_previas rp
         WHERE rp.patient_id = $1
           AND ${SQL_EH_ENCAMINHAMENTO_PREVIA}`,
        [patientId]
      );
      const row = r.rows?.[0];
      if (!row) {
        return res.status(404).json({ error: 'Atendimento/prévia não encontrado para este paciente.' });
      }
      const indiceRaw = req.query?.indice;
      const indiceSolicitado = (indiceRaw !== undefined && indiceRaw !== null && /^\d+$/.test(String(indiceRaw)))
        ? Number(indiceRaw)
        : null;
      const anexo = extrairAnexoMaisRecentePrevia(row, indiceSolicitado);
      if (!anexo || !anexo.imagem_base64) {
        return res.status(404).json({ error: 'Nenhum anexo disponível para leitura por IA.' });
      }
      const { mimeType, base64Data } = extrairBase64EMime(anexo.imagem_base64);
      const ocr = await executarOcrGeminiJson({
        apiKey: deps.geminiApiKey || process.env.GEMINI_API_KEY,
        prompt: PROMPT_OCR_MANO_SISREG,
        mimeType,
        base64Data,
        maxOutputTokens: 1800,
        cacheNamespace: 'mano_sisreg_v2',
        geminiCallImpl: deps.geminiCallImpl
      });
      if (!ocr.ok) {
        const statusErr = ocr.disabled ? 503 : 502;
        return res.status(statusErr).json({
          error: ocr.error || 'Não foi possível ler o documento com a IA. Preencha os campos manualmente.',
          fallback_manual: true
        });
      }
      const campos = normalizarCamposOcrMano(ocr.parsed);
      let totalExamesResolvidos = 0;
      let mapeamentoIaInfo = { usada: false, provider: null, model: null, nao_encontrados: [] };
      try {
        const cat = await carregarCatalogoSisregAtivo(pool);
        const listaCat = Array.isArray(cat?.procedimentos) ? cat.procedimentos : [];
        const baseProcs = campos.procedimento_nome || ocr.parsed?.procedimentos_pedidos || campos.pa || '';
        const termosLista = dividirListaProcedimentosMano(baseProcs);
        const mapIa = await mapearExamesComIaNoCatalogo({
          termos: termosLista,
          catalogoLista: listaCat,
          especialidade: campos.pa || '',
          usarIa: true,
          groqApiKey: deps.groqApiKey || process.env.GROQ_API_KEY,
          geminiApiKey: deps.geminiApiKey || process.env.GEMINI_API_KEY,
          textoIaImpl: deps.textoIaImpl
        });
        const finais = [...mapIa.linhas_resolvidas, ...mapIa.nao_encontrados].filter(Boolean);
        if (finais.length > 0) {
          campos.procedimento_nome = finais.join('\n').slice(0, 2500);
        }
        totalExamesResolvidos = mapIa.total_resolvidos || 0;
        mapeamentoIaInfo = {
          usada: mapIa.ia_usada,
          provider: mapIa.ia_provider,
          model: mapIa.ia_model,
          nao_encontrados: mapIa.nao_encontrados
        };
        const enriq = enriquecerProcedimentosComCatalogo(listaCat, finais.length > 0 ? finais : baseProcs, { especialidade: campos.pa || '' });
        const paAtualNorm = normTextoSimplesMano(campos.pa);
        const paSugNorm = normTextoSimplesMano(enriq.pa_sugerido || '');
        const paEhGenerico = !paAtualNorm || ['exame', 'exames', 'consulta', 'consultas', 'ultrassonografia', 'usg', 'laboratorio'].includes(paAtualNorm);
        const paConflita = Boolean(
          paSugNorm && paAtualNorm && (
            (/\bdoppler\b/.test(paAtualNorm) !== /\bdoppler\b/.test(paSugNorm)) ||
            (/\bcirurg/.test(paAtualNorm) !== /\bcirurg/.test(paSugNorm))
          )
        );
        if (enriq.pa_sugerido && (paEhGenerico || paConflita)) {
          campos.pa = enriq.pa_sugerido.slice(0, 200);
        }
      } catch (_) {}
      return res.json({
        ok: true,
        patient_id: patientId,
        campos,
        codigo_solicitacao: ocr.parsed?.codigo_solicitacao ? String(ocr.parsed.codigo_solicitacao).trim().slice(0, 40) : null,
        total_exames_resolvidos: totalExamesResolvidos,
        mapeamento_ia: mapeamentoIaInfo,
        alerta_ilegibilidade: ocr.parsed?.alerta_ilegibilidade || ocr.alerta_ilegibilidade || null,
        provider: ocr.provider || 'gemini',
        model: ocr.model || null,
        fromCache: Boolean(ocr.fromCache),
        elapsedMs: ocr.elapsedMs || 0
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/admin/mano/mapear-exames-ia', guard, async (req, res) => {
    const rawProcs = req.body?.procedimento_nome ?? req.body?.termos ?? '';
    const termos = dividirListaProcedimentosMano(rawProcs).slice(0, 60);
    if (termos.length === 0) {
      return res.status(400).json({ error: 'Informe ao menos um exame ou procedimento para mapear.' });
    }
    const pa = String(req.body?.pa || '').trim().slice(0, 180);
    try {
      const cat = await carregarCatalogoSisregAtivo(pool);
      const listaCat = Array.isArray(cat?.procedimentos) ? cat.procedimentos : [];
      const mapIa = await mapearExamesComIaNoCatalogo({
        termos,
        catalogoLista: listaCat,
        especialidade: pa,
        usarIa: true,
        groqApiKey: deps.groqApiKey || process.env.GROQ_API_KEY,
        geminiApiKey: deps.geminiApiKey || process.env.GEMINI_API_KEY,
        textoIaImpl: deps.textoIaImpl
      });
      const linhasFinais = [...mapIa.linhas_resolvidas, ...mapIa.nao_encontrados].filter(Boolean);
      const enriq = enriquecerProcedimentosComCatalogo(listaCat, linhasFinais, { especialidade: pa });
      return res.json({
        ok: true,
        procedimento_nome: linhasFinais.join('\n').slice(0, 2500),
        pa_sugerido: enriq.pa_sugerido || null,
        total_resolvidos: mapIa.total_resolvidos || 0,
        nao_encontrados: mapIa.nao_encontrados || [],
        ia_usada: Boolean(mapIa.ia_usada),
        ia_provider: mapIa.ia_provider || null,
        ia_model: mapIa.ia_model || null
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/admin/mano/atendimentos', guard, async (_req, res) => {
    try {
      await garantirTabelaMano(pool);
      await limparPreviasExpiradasThrottled(pool, PREVIA_RETENCAO_HORAS, ENCAMINHAMENTO_RETENCAO_HORAS);
      await limparSolicitacoesManoExpiradas(pool);

      const r = await pool.query(
        `SELECT rp.id AS previa_id,
                rp.patient_id,
                rp.tipo_receita,
                rp.fila_sugerida,
                rp.paciente_nome_ocr,
                rp.paciente_cns,
                rp.medico_emitente,
                rp.observacoes,
                rp.dados_extras,
                COALESCE(rp.tem_imagem, false) AS tem_imagem,
                COALESCE(rp.qtd_anexos, 0) AS qtd_anexos,
                rp.anexos_meta,
                rp.created_at AS previa_created_at,
                rp.updated_at AS previa_updated_at,
                p.nome AS fila_nome,
                p.cpf AS fila_cpf,
                p.cartao_sus AS fila_cartao_sus,
                p.setor AS fila_setor,
                p.status AS fila_status,
                p.horario AS fila_horario,
                m.id AS mano_id,
                COALESCE(m.status, 'pendente') AS mano_status,
                m.campos_json,
                m.codigo_solicitacao,
                COALESCE(m.anexo_apagado, false) AS anexo_apagado,
                m.concluido_em,
                COALESCE(m.expira_em, COALESCE(rp.updated_at, rp.created_at) + INTERVAL '7 days') AS expira_em
         FROM receitas_previas rp
         LEFT JOIN patients p ON p.id = rp.patient_id
         LEFT JOIN mano_solicitacoes m ON m.patient_id = rp.patient_id
         WHERE ${SQL_EH_ENCAMINHAMENTO_PREVIA}
           AND COALESCE(rp.updated_at, rp.created_at) >= (CURRENT_TIMESTAMP - INTERVAL '7 days')
         ORDER BY COALESCE(rp.updated_at, rp.created_at) DESC
         LIMIT 200`
      );

      let listaCat = [];
      try {
        const cat = await carregarCatalogoSisregAtivo(pool);
        listaCat = Array.isArray(cat?.procedimentos) ? cat.procedimentos : [];
      } catch (_) {}

      const atendimentos = (r.rows || []).map(row => {
        const ext = (row && row.dados_extras && typeof row.dados_extras === 'object') ? row.dados_extras : {};
        const procsSisregSalvos = Array.isArray(ext.procedimentos_sisreg) ? ext.procedimentos_sisreg.filter(Boolean) : [];
        if (procsSisregSalvos.length > 0) {
          return {
            ...row,
            catalogo_sugerido: {
              pa: ext.pa_sisreg || null,
              procedimento_nome: procsSisregSalvos.join('\n'),
              total_exames: procsSisregSalvos.length
            }
          };
        }
        const fonteProcs = (Array.isArray(ext.procedimentos_pedidos) && ext.procedimentos_pedidos.length > 0)
          ? ext.procedimentos_pedidos
          : (ext.especialidade || '');
        if (!fonteProcs || (Array.isArray(fonteProcs) && fonteProcs.length === 0)) {
          return row;
        }
        const enriq = enriquecerProcedimentosComCatalogo(listaCat, fonteProcs);
        if (!enriq.procedimento_nome && !enriq.pa_sugerido) return row;
        return {
          ...row,
          catalogo_sugerido: {
            pa: enriq.pa_sugerido || ext.pa_sisreg || null,
            procedimento_nome: enriq.procedimento_nome || null,
            total_exames: enriq.linhas.length
          }
        };
      });

      res.json({ ok: true, atendimentos });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/admin/mano/atendimentos/:patientId/anexo', guard, async (req, res) => {
    const patientId = Number(req.params.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ error: 'ID de atendimento inválido.' });
    }
    try {
      await garantirTabelaMano(pool);
      const r = await pool.query(
        `SELECT rp.id, rp.patient_id, rp.tipo_receita, rp.fila_sugerida, rp.paciente_nome_ocr, rp.paciente_cns,
                rp.medico_emitente, rp.observacoes, rp.dados_extras, rp.imagem_base64, rp.anexos,
                p.nome AS fila_nome, p.cpf AS fila_cpf, p.cartao_sus AS fila_cartao_sus, p.setor AS fila_setor, p.status AS fila_status,
                m.status AS mano_status, m.campos_json, m.codigo_solicitacao, m.anexo_apagado
         FROM receitas_previas rp
         LEFT JOIN patients p ON p.id = rp.patient_id
         LEFT JOIN mano_solicitacoes m ON m.patient_id = rp.patient_id
         WHERE rp.patient_id = $1
           AND ${SQL_EH_ENCAMINHAMENTO_PREVIA}`,
        [patientId]
      );
      const row = r.rows?.[0];
      if (!row) {
        return res.status(404).json({ error: 'Atendimento/prévia não encontrado.' });
      }
      const indiceRaw = req.query?.indice;
      const indiceSolicitado = (indiceRaw !== undefined && indiceRaw !== null && /^\d+$/.test(String(indiceRaw)))
        ? Number(indiceRaw)
        : null;
      const anexo = extrairAnexoMaisRecentePrevia(row, indiceSolicitado);
      if (!anexo) {
        return res.status(404).json({
          error: row.anexo_apagado
            ? 'O anexo binário deste atendimento já foi apagado após conclusão.'
            : 'Nenhum anexo disponível em receitas_previas para este atendimento.'
        });
      }
      const pacienteAtivoFila = ['aguardando', 'chamado'].includes(String(row.fila_status || '').toLowerCase());
      res.json({
        ok: true,
        patient_id: patientId,
        anexo,
        paciente_ativo_fila: pacienteAtivoFila,
        quem_usa: listarQuemUsaAnexo({ status: row.fila_status, setor: row.fila_setor })
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/admin/mano/atendimentos/:patientId/rascunho', guard, async (req, res) => {
    const patientId = Number(req.params.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ error: 'ID de atendimento inválido.' });
    }
    try {
      await garantirTabelaMano(pool);
      const prevRes = await pool.query(
        'SELECT id FROM receitas_previas WHERE patient_id = $1',
        [patientId]
      );
      const previa = prevRes.rows?.[0];
      if (!previa) {
        return res.status(404).json({ error: 'Atendimento não possui prévia ativa em receitas_previas.' });
      }
      const campos = sanitizarCamposMano(req.body?.campos || req.body);
      const up = await pool.query(
        `INSERT INTO mano_solicitacoes (
           patient_id, previa_id, status, campos_json, criado_por,
           expira_em, updated_at
         )
         VALUES (
           $1, $2, 'em_revisao', $3::jsonb, $4,
           CURRENT_TIMESTAMP + INTERVAL '7 days', CURRENT_TIMESTAMP
         )
         ON CONFLICT (patient_id) DO UPDATE SET
           previa_id = EXCLUDED.previa_id,
           campos_json = EXCLUDED.campos_json,
           status = CASE WHEN mano_solicitacoes.status = 'concluido' THEN 'concluido' ELSE 'em_revisao' END,
           updated_at = CURRENT_TIMESTAMP
         RETURNING id, patient_id, status, campos_json, codigo_solicitacao, anexo_apagado, expira_em, updated_at`,
        [patientId, previa.id, JSON.stringify(campos), req.manoAdminUser]
      );
      res.json({ ok: true, solicitacao: up.rows[0] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/admin/mano/atendimentos/:patientId/concluir', guard, async (req, res) => {
    const patientId = Number(req.params.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ error: 'ID de atendimento inválido.' });
    }
    const codCheck = validarCodigoSolicitacaoMano(req.body?.codigo_solicitacao);
    if (!codCheck.valid) {
      return res.status(400).json({ error: codCheck.error });
    }

    try {
      await garantirTabelaMano(pool);
      const prevRes = await pool.query(
        'SELECT id FROM receitas_previas WHERE patient_id = $1',
        [patientId]
      );
      const previa = prevRes.rows?.[0] || null;
      const campos = req.body?.campos ? sanitizarCamposMano(req.body.campos) : null;

      const patRes = await pool.query(
        'SELECT id, status, setor FROM patients WHERE id = $1',
        [patientId]
      );
      const pacRow = patRes.rows?.[0] || null;
      const pacienteAtivoFila = Boolean(
        pacRow && ['aguardando', 'chamado'].includes(String(pacRow.status || '').toLowerCase())
      );
      const forcarApagar = Boolean(req.body?.forcar_apagar_anexo);
      const deveApagarAgora = !pacienteAtivoFila || forcarApagar;

      let anexoApagado = false;
      if (deveApagarAgora && previa) {
        const qtdLimpa = await limparBinarioPreviaMantendoMetadados(pool, patientId);
        anexoApagado = qtdLimpa > 0;
      }

      const up = await pool.query(
        `INSERT INTO mano_solicitacoes (
           patient_id, previa_id, status, campos_json, codigo_solicitacao,
           anexo_apagado, anexo_apagado_em, criado_por, concluido_por, concluido_em,
           expira_em, updated_at
         )
         VALUES (
           $1, $2, 'concluido', COALESCE($3::jsonb, '{}'::jsonb), $4,
           $5, CASE WHEN $5 THEN CURRENT_TIMESTAMP ELSE NULL END,
           $6, $6, CURRENT_TIMESTAMP,
           CURRENT_TIMESTAMP + INTERVAL '7 days', CURRENT_TIMESTAMP
         )
         ON CONFLICT (patient_id) DO UPDATE SET
           previa_id = COALESCE(EXCLUDED.previa_id, mano_solicitacoes.previa_id),
           status = 'concluido',
           campos_json = CASE WHEN $3::jsonb IS NOT NULL THEN $3::jsonb ELSE mano_solicitacoes.campos_json END,
           codigo_solicitacao = EXCLUDED.codigo_solicitacao,
           anexo_apagado = mano_solicitacoes.anexo_apagado OR EXCLUDED.anexo_apagado,
           anexo_apagado_em = CASE
             WHEN EXCLUDED.anexo_apagado AND mano_solicitacoes.anexo_apagado_em IS NULL THEN CURRENT_TIMESTAMP
             ELSE mano_solicitacoes.anexo_apagado_em
           END,
           concluido_por = EXCLUDED.concluido_por,
           concluido_em = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
         RETURNING id, patient_id, status, codigo_solicitacao, anexo_apagado, concluido_em, expira_em`,
        [
          patientId,
          previa?.id || null,
          campos ? JSON.stringify(campos) : null,
          codCheck.codigo,
          anexoApagado,
          req.manoAdminUser
        ]
      );

      res.json({
        ok: true,
        solicitacao: up.rows[0],
        anexo_apagado: anexoApagado,
        paciente_ativo_fila: pacienteAtivoFila,
        quem_usa: listarQuemUsaAnexo(pacRow),
        aviso_anexo_ativo: (!deveApagarAgora && previa)
          ? 'Solicitação concluída, mas o paciente ainda está ativo na fila. Confirme se deseja apagar o anexo agora ou aguardar o término do atendimento (expira em até 7 dias).'
          : null
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/admin/mano/atendimentos/:patientId/apagar-anexo', guard, async (req, res) => {
    const patientId = Number(req.params.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ error: 'ID de atendimento inválido.' });
    }
    try {
      await garantirTabelaMano(pool);
      const qtd = await limparBinarioPreviaMantendoMetadados(pool, patientId);
      await pool.query(
        `UPDATE mano_solicitacoes
         SET anexo_apagado = TRUE,
             anexo_apagado_em = COALESCE(anexo_apagado_em, CURRENT_TIMESTAMP),
             updated_at = CURRENT_TIMESTAMP
         WHERE patient_id = $1`,
        [patientId]
      );
      res.json({
        ok: true,
        patient_id: patientId,
        anexo_apagado: qtd > 0,
        metadados_preservados: true
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/admin/mano/atendimentos-concluidos', guard, async (_req, res) => {
    try {
      await garantirTabelaMano(pool);
      const sel = await pool.query(
        "SELECT patient_id FROM mano_solicitacoes WHERE status = 'concluido'"
      );
      const ids = (sel.rows || [])
        .map(r => Number(r.patient_id))
        .filter(n => Number.isInteger(n) && n > 0);
      if (ids.length === 0) {
        return res.json({ ok: true, total_excluidos: 0 });
      }
      await pool.query(
        `DELETE FROM receitas_previas
         WHERE patient_id = ANY($1::int[])
           AND ${SQL_EH_ENCAMINHAMENTO_PREVIA}`,
        [ids]
      );
      const delMano = await pool.query(
        "DELETE FROM mano_solicitacoes WHERE status = 'concluido'"
      );
      return res.json({
        ok: true,
        total_excluidos: Math.max(delMano?.rowCount || 0, ids.length)
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/admin/mano/atendimentos/:patientId', guard, async (req, res) => {
    const patientId = Number(req.params.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ error: 'ID de atendimento inválido.' });
    }
    try {
      await garantirTabelaMano(pool);
      const delPrevia = await pool.query(
        `DELETE FROM receitas_previas
         WHERE patient_id = $1
           AND ${SQL_EH_ENCAMINHAMENTO_PREVIA}
         RETURNING id`,
        [patientId]
      );
      const delMano = await pool.query(
        'DELETE FROM mano_solicitacoes WHERE patient_id = $1 RETURNING id',
        [patientId]
      );
      if ((delPrevia?.rowCount || 0) === 0 && (delMano?.rowCount || 0) === 0) {
        return res.status(404).json({ error: 'Encaminhamento não encontrado no Mano.' });
      }
      return res.json({
        ok: true,
        patient_id: patientId,
        removido_previa: (delPrevia?.rowCount || 0) > 0,
        removido_mano: (delMano?.rowCount || 0) > 0
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });
}

module.exports = {
  MANO_ASSETS,
  requireStrictAdmin,
  requireManoAccess: requireStrictAdmin,
  garantirTabelaMano,
  limparSolicitacoesManoExpiradas,
  extrairAnexoMaisRecentePrevia,
  sanitizarCamposMano,
  validarCodigoSolicitacaoMano,
  PROMPT_OCR_MANO_SISREG,
  separarDigitosCnsCpfMano,
  normalizarCamposOcrMano,
  enriquecerProcedimentosComCatalogo,
  listarQuemUsaAnexo,
  limparBinarioPreviaMantendoMetadados,
  setupMano
};
