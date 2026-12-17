// Módulo Backend do Mano (SISREG III Assistido) — Área estritamente restrita ao Administrador.
// Regras: custo zero (sem IA externa), sem upload duplicado, lê o anexo mais recente direto de
// receitas_previas, expiração 7 dias (168h) e Opção 1 no apagamento do anexo após concluir.
const fs = require('fs');
const path = require('path');
const {
  getSessionFromRequest: defaultGetSessionFromRequest,
  isValidAdminPass: defaultIsValidAdminPass
} = require('./seguranca');
const {
  ENCAMINHAMENTO_RETENCAO_HORAS,
  PREVIA_RETENCAO_HORAS,
  SQL_EH_ENCAMINHAMENTO_PREVIA,
  limparPreviasExpiradasThrottled,
  normalizarAnexosPrevia
} = require('./receitas');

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
 * Garante acesso exclusivo de Administrador (role === 'admin') a páginas, assets e APIs do Mano.
 */
function requireStrictAdmin(deps = {}) {
  const getSession = deps.getSessionFromRequest || defaultGetSessionFromRequest;
  const checkAdminPass = deps.isValidAdminPass || defaultIsValidAdminPass;

  return (req, res, next) => {
    setAdminNoStoreHeaders(res);

    const isApi = String(req.originalUrl || req.path || '').startsWith('/api');
    const sess = req.session || getSession(req);
    const headerPass = req.headers?.['x-admin-password'] || req.headers?.['x-admin-pass'];
    const passValid = Boolean(headerPass && checkAdminPass(headerPass));

    if (!sess && !passValid) {
      if (isApi) {
        return res.status(401).json({
          error: 'Sessão de administrador necessária.',
          code: 'ADMIN_AUTH_REQUIRED'
        });
      }
      return res.status(401).type('text/plain; charset=utf-8').send('Sessão de administrador necessária.');
    }

    const role = passValid ? 'admin' : String(sess?.role || '');
    if (role !== 'admin') {
      if (isApi) {
        return res.status(403).json({
          error: 'Acesso restrito exclusivamente ao administrador.',
          code: 'ADMIN_ONLY'
        });
      }
      return res.status(403).type('text/plain; charset=utf-8').send('Acesso restrito exclusivamente ao administrador.');
    }

    req.manoAdminUser = passValid ? 'admin_header' : (sess?.usuario || sess?.role || 'admin');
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
function extrairAnexoMaisRecentePrevia(row) {
  if (!row || typeof row !== 'object') return null;
  const anexosNorm = normalizarAnexosPrevia(row.anexos, row.imagem_base64, row.tipo_receita);
  const comDados = anexosNorm.filter(a => a && typeof a.imagem_base64 === 'string' && a.imagem_base64.length > 20);
  if (comDados.length > 0) {
    const maisRecente = comDados[comDados.length - 1];
    const mime = maisRecente.mime_type ||
      (maisRecente.imagem_base64.startsWith('data:application/pdf') ? 'application/pdf' : 'image/jpeg');
    return {
      origem: 'receitas_previas',
      qtd_anexos: comDados.length,
      indice: comDados.length - 1,
      tipo: mime === 'application/pdf' ? 'pdf' : 'image',
      mime_type: mime,
      categoria: maisRecente.categoria || 'encaminhamento',
      rotulo: maisRecente.rotulo || null,
      nome_arquivo: maisRecente.nome_arquivo || null,
      imagem_base64: maisRecente.imagem_base64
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
  'crm'
];

function sanitizarCamposMano(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const k of CAMPOS_MANO_TEXTO) {
    if (raw[k] === undefined || raw[k] === null) continue;
    const s = String(raw[k]).trim();
    const maxLen = k === 'procedimento_nome' ? 500 : 200;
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

function listarQuemUsaAnexo(pacienteRow) {
  const consumidores = ['Mano (Admin · até 7 dias)'];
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

  // Área restrita HTML/CSS/JS servida fora de public/ apenas para Administrador
  app.get('/admin/mano', guard, (_req, res) => responderArquivoRestrito(res, 'index.html'));
  app.get('/admin/mano/', guard, (_req, res) => responderArquivoRestrito(res, 'index.html'));
  app.get('/admin/mano/assets/:file', guard, (req, res) => {
    responderArquivoRestrito(res, String(req.params.file || '').trim());
  });

  app.get('/api/admin/mano/status', guard, (_req, res) => {
    res.json({
      ok: true,
      modulo: 'mano',
      fase: 1,
      role: 'admin',
      retencao_encaminhamento_horas: ENCAMINHAMENTO_RETENCAO_HORAS,
      retencao_encaminhamento_dias: 7,
      retencao_receita_horas: PREVIA_RETENCAO_HORAS,
      apagamento_modo: 'opcao_1',
      upload_no_mano: false,
      ia_externa_no_mano: false,
      db_endpoint_host: extrairHostBancoSeguro()
    });
  });

  app.get('/api/admin/mano/atendimentos', guard, async (_req, res) => {
    try {
      await garantirTabelaMano(pool);
      await limparPreviasExpiradasThrottled(pool, PREVIA_RETENCAO_HORAS, ENCAMINHAMENTO_RETENCAO_HORAS);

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
         LIMIT 100`
      );

      res.json({ ok: true, atendimentos: r.rows || [] });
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
                p.nome AS fila_nome, p.setor AS fila_setor, p.status AS fila_status,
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
      const anexo = extrairAnexoMaisRecentePrevia(row);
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
}

module.exports = {
  MANO_ASSETS,
  requireStrictAdmin,
  garantirTabelaMano,
  limparSolicitacoesManoExpiradas,
  extrairAnexoMaisRecentePrevia,
  sanitizarCamposMano,
  validarCodigoSolicitacaoMano,
  listarQuemUsaAnexo,
  limparBinarioPreviaMantendoMetadados,
  setupMano
};
