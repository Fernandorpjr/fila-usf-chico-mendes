const crypto = require('crypto');
const { checkRateLimit, getClientIp } = require('./seguranca');

const MOBILE_SCAN_TOKEN_REGEX = /^[a-f0-9]{32,64}$/;
const MOBILE_SCAN_TTL_MS = 15 * 60 * 1000;
const MAX_MOBILE_UPLOAD_DATAURL_LEN = 3_600_000;
const ALLOWED_DATAURL_PREFIX_REGEX = /^data:(image\/(?:jpeg|jpg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/i;

let _tabelasCriadas = false;

function validarTokenMobileScan(token) {
  return MOBILE_SCAN_TOKEN_REGEX.test(String(token || '').trim());
}

function validarUploadMobileScan({ data_url, nome_arquivo, mime_type } = {}) {
  const raw = String(data_url || '').trim();
  if (!raw) {
    return { ok: false, error: 'Arquivo não enviado (data_url vazio).' };
  }
  if (raw.length > MAX_MOBILE_UPLOAD_DATAURL_LEN) {
    return { ok: false, error: 'Arquivo muito grande (limite ~2,6 MB). Reduza o zoom ou tire uma foto padrão.' };
  }
  const m = raw.match(ALLOWED_DATAURL_PREFIX_REGEX);
  if (!m) {
    return { ok: false, error: 'Formato inválido. Aceita apenas imagem (JPG, PNG, WEBP) ou PDF.' };
  }
  const detectedMime = String(m[1]).toLowerCase() === 'image/jpg' ? 'image/jpeg' : String(m[1]).toLowerCase();
  const mimeFinal = mime_type ? String(mime_type).trim().toLowerCase() : detectedMime;
  if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(mimeFinal)) {
    return { ok: false, error: 'Tipo MIME não permitido.' };
  }
  const nomeLimpo = String(nome_arquivo || (mimeFinal === 'application/pdf' ? 'documento.pdf' : 'celular_doc.jpg'))
    .replace(/[^\w.\-\s()]/g, '_')
    .trim()
    .slice(0, 120) || 'celular_doc.jpg';

  return {
    ok: true,
    data_url: raw,
    nome_arquivo: nomeLimpo,
    mime_type: mimeFinal
  };
}

async function garantirTabelasMobileScan(pool) {
  if (_tabelasCriadas) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mobile_scan_sessions (
      token TEXT PRIMARY KEY,
      contexto TEXT,
      max_arquivos INTEGER NOT NULL DEFAULT 6,
      finalizada_celular BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL
    )
  `);
  await pool.query(`
    ALTER TABLE mobile_scan_sessions
    ADD COLUMN IF NOT EXISTS finalizada_celular BOOLEAN NOT NULL DEFAULT FALSE
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mobile_scan_uploads (
      id SERIAL PRIMARY KEY,
      token TEXT NOT NULL REFERENCES mobile_scan_sessions(token) ON DELETE CASCADE,
      nome_arquivo TEXT,
      mime_type TEXT,
      data_url TEXT NOT NULL,
      consumido BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_mobile_scan_uploads_token
    ON mobile_scan_uploads (token, consumido, id)
  `);
  _tabelasCriadas = true;
}

async function limparSessoesExpiradas(pool) {
  try {
    await pool.query(`DELETE FROM mobile_scan_sessions WHERE expires_at < NOW()`);
  } catch (_) {}
}

function setupMobileScan(app, pool) {
  // PC autenticado cria sessão temporária (15 min) para parear celular via QR Code
  app.post('/api/mobile-scan/session', async (req, res) => {
    try {
      await garantirTabelasMobileScan(pool);
      await limparSessoesExpiradas(pool);
      const token = crypto.randomBytes(24).toString('hex');
      const contexto = String(req.body?.contexto || 'Prévia de Documentos').trim().slice(0, 120) || 'Prévia de Documentos';
      const maxReq = parseInt(req.body?.max_arquivos, 10);
      const maxArquivos = Number.isFinite(maxReq) ? Math.max(1, Math.min(6, maxReq)) : 6;
      const expiresAt = new Date(Date.now() + MOBILE_SCAN_TTL_MS);

      await pool.query(
        `INSERT INTO mobile_scan_sessions (token, contexto, max_arquivos, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [token, contexto, maxArquivos, expiresAt.toISOString()]
      );

      res.json({
        ok: true,
        token,
        contexto,
        max_arquivos: maxArquivos,
        expires_at: expiresAt.toISOString(),
        ttl_segundos: Math.round(MOBILE_SCAN_TTL_MS / 1000)
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Celular verifica se a sessão ainda está ativa antes de fotografar
  app.get('/api/mobile-scan/:token/status', async (req, res) => {
    try {
      const rl = checkRateLimit('mobile_scan_status', getClientIp(req), 120, 60 * 1000);
      if (!rl.allowed) {
        return res.status(429).json({ error: `Muitas requisições. Aguarde ${rl.retryAfterSec}s.` });
      }
      const token = String(req.params.token || '').trim();
      if (!validarTokenMobileScan(token)) {
        return res.status(400).json({ error: 'Token inválido.' });
      }
      await garantirTabelasMobileScan(pool);
      const sessRes = await pool.query(
        `SELECT token, contexto, max_arquivos, expires_at
         FROM mobile_scan_sessions
         WHERE token = $1 AND expires_at > NOW() AND COALESCE(finalizada_celular, FALSE) = FALSE`,
        [token]
      );
      if (sessRes.rows.length === 0) {
        return res.status(404).json({ ok: false, ativo: false, error: 'Sessão concluída, expirada ou encerrada no computador.' });
      }
      const sess = sessRes.rows[0];
      const cntRes = await pool.query(
        `SELECT COUNT(*)::int AS total FROM mobile_scan_uploads WHERE token = $1`,
        [token]
      );
      const enviados = Number(cntRes.rows[0]?.total || 0);
      const maxArq = Number(sess.max_arquivos || 6);
      res.json({
        ok: true,
        ativo: true,
        contexto: sess.contexto,
        max_arquivos: maxArq,
        enviados,
        restantes: Math.max(0, maxArq - enviados),
        expires_at: sess.expires_at
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Celular envia a foto/PDF direto para a sessão tokenizada
  app.post('/api/mobile-scan/:token/upload', async (req, res) => {
    try {
      const rl = checkRateLimit('mobile_scan_upload', getClientIp(req), 40, 60 * 1000);
      if (!rl.allowed) {
        return res.status(429).json({ error: `Limite momentâneo atingido. Aguarde ${rl.retryAfterSec}s.` });
      }
      const token = String(req.params.token || '').trim();
      if (!validarTokenMobileScan(token)) {
        return res.status(400).json({ error: 'Token inválido.' });
      }
      await garantirTabelasMobileScan(pool);
      const sessRes = await pool.query(
        `SELECT token, max_arquivos
         FROM mobile_scan_sessions
         WHERE token = $1 AND expires_at > NOW() AND COALESCE(finalizada_celular, FALSE) = FALSE`,
        [token]
      );
      if (sessRes.rows.length === 0) {
        return res.status(404).json({ error: 'Sessão expirada ou já encerrada no computador. Gere um novo QR Code.' });
      }
      const maxArq = Number(sessRes.rows[0].max_arquivos || 6);
      const cntRes = await pool.query(
        `SELECT COUNT(*)::int AS total FROM mobile_scan_uploads WHERE token = $1`,
        [token]
      );
      const enviadosAtual = Number(cntRes.rows[0]?.total || 0);
      if (enviadosAtual >= maxArq) {
        return res.status(409).json({ error: `Limite de ${maxArq} arquivo(s) atingido nesta sessão.` });
      }

      const check = validarUploadMobileScan({
        data_url: req.body?.data_url,
        nome_arquivo: req.body?.nome_arquivo,
        mime_type: req.body?.mime_type
      });
      if (!check.ok) {
        return res.status(400).json({ error: check.error });
      }

      const ins = await pool.query(
        `INSERT INTO mobile_scan_uploads (token, nome_arquivo, mime_type, data_url)
         VALUES ($1, $2, $3, $4)
         RETURNING id, created_at`,
        [token, check.nome_arquivo, check.mime_type, check.data_url]
      );
      const enviadosNovo = enviadosAtual + 1;

      res.json({
        ok: true,
        id: ins.rows[0].id,
        enviados: enviadosNovo,
        restantes: Math.max(0, maxArq - enviadosNovo),
        max_arquivos: maxArq
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Celular sinaliza que terminou e quer encerrar a sessão com segurança
  app.post('/api/mobile-scan/:token/finish', async (req, res) => {
    try {
      const rl = checkRateLimit('mobile_scan_finish', getClientIp(req), 60, 60 * 1000);
      if (!rl.allowed) {
        return res.status(429).json({ error: `Muitas requisições. Aguarde ${rl.retryAfterSec}s.` });
      }
      const token = String(req.params.token || '').trim();
      if (!validarTokenMobileScan(token)) {
        return res.status(400).json({ error: 'Token inválido.' });
      }
      await garantirTabelasMobileScan(pool);
      const pendRes = await pool.query(
        `SELECT COUNT(*)::int AS pendentes
         FROM mobile_scan_uploads
         WHERE token = $1 AND consumido = FALSE`,
        [token]
      );
      const pendentes = Number(pendRes.rows[0]?.pendentes || 0);
      if (pendentes === 0) {
        await pool.query(`DELETE FROM mobile_scan_sessions WHERE token = $1`, [token]);
      } else {
        await pool.query(
          `UPDATE mobile_scan_sessions
           SET finalizada_celular = TRUE,
               expires_at = LEAST(expires_at, NOW() + INTERVAL '30 seconds')
           WHERE token = $1`,
          [token]
        );
      }
      res.json({ ok: true, encerrada: true, pendentes });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // PC autenticado consulta novos arquivos recebidos
  app.get('/api/mobile-scan/:token/poll', async (req, res) => {
    try {
      const token = String(req.params.token || '').trim();
      if (!validarTokenMobileScan(token)) {
        return res.status(400).json({ error: 'Token inválido.' });
      }
      await garantirTabelasMobileScan(pool);
      const sessRes = await pool.query(
        `SELECT token, expires_at, COALESCE(finalizada_celular, FALSE) AS finalizada_celular
         FROM mobile_scan_sessions
         WHERE token = $1 AND expires_at > NOW()`,
        [token]
      );
      if (sessRes.rows.length === 0) {
        return res.status(404).json({ ok: false, ativo: false, arquivos: [], error: 'Sessão expirada.' });
      }
      const finalizadaCelular = Boolean(sessRes.rows[0].finalizada_celular);
      const filesRes = await pool.query(
        `SELECT id, nome_arquivo, mime_type, data_url, created_at
         FROM mobile_scan_uploads
         WHERE token = $1 AND consumido = FALSE
         ORDER BY id ASC`,
        [token]
      );
      if (finalizadaCelular && filesRes.rows.length === 0) {
        await pool.query(`DELETE FROM mobile_scan_sessions WHERE token = $1`, [token]);
      }
      res.json({
        ok: true,
        ativo: true,
        finalizada_celular: finalizadaCelular,
        expires_at: sessRes.rows[0].expires_at,
        arquivos: filesRes.rows
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // PC confirma recebimento e apaga imediatamente do banco (LGPD)
  app.post('/api/mobile-scan/:token/ack', async (req, res) => {
    try {
      const token = String(req.params.token || '').trim();
      if (!validarTokenMobileScan(token)) {
        return res.status(400).json({ error: 'Token inválido.' });
      }
      const ids = Array.isArray(req.body?.ids)
        ? req.body.ids.map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n > 0)
        : [];
      if (ids.length === 0) {
        return res.json({ ok: true, removidos: 0 });
      }
      await garantirTabelasMobileScan(pool);
      const del = await pool.query(
        `DELETE FROM mobile_scan_uploads WHERE token = $1 AND id = ANY($2::int[])`,
        [token, ids]
      );
      res.json({ ok: true, removidos: del.rowCount || 0 });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // PC encerra sessão manualmente ao fechar modal
  app.delete('/api/mobile-scan/:token', async (req, res) => {
    try {
      const token = String(req.params.token || '').trim();
      if (!validarTokenMobileScan(token)) {
        return res.status(400).json({ error: 'Token inválido.' });
      }
      await garantirTabelasMobileScan(pool);
      await pool.query(`DELETE FROM mobile_scan_sessions WHERE token = $1`, [token]);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}

module.exports = {
  MOBILE_SCAN_TOKEN_REGEX,
  MOBILE_SCAN_TTL_MS,
  MAX_MOBILE_UPLOAD_DATAURL_LEN,
  validarTokenMobileScan,
  validarUploadMobileScan,
  setupMobileScan
};
