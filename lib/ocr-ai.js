// Motor centralizado de IA híbrida: OCR multimodal via SDK oficial @google/genai (Gemini)
// e tarefas em texto puro via Groq com fallback cruzado para Gemini (mascaramento LGPD e logs sem PII).
const crypto = require('crypto');
const { GoogleGenAI } = require('@google/genai');

const DEFAULT_GEMINI_PRIMARY_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_GEMINI_FALLBACK_MODEL = 'gemini-3.8-flash';
const DEFAULT_GEMINI_MODELS = [
  DEFAULT_GEMINI_PRIMARY_MODEL,
  DEFAULT_GEMINI_FALLBACK_MODEL
];

// Opção 1: OCR de imagens e PDFs exclusivamente no Gemini (sem Groq Vision)
const DEFAULT_GROQ_VISION_MODELS = [];
const DEFAULT_GROQ_TEXT_MODEL = 'openai/gpt-oss-20b';

const MODEL_COOLDOWN_MS = 90 * 1000;
const MODEL_NOT_FOUND_COOLDOWN_MS = 10 * 60 * 1000;
const OCR_CACHE_TTL_MS = 5 * 60 * 1000;
const OCR_CACHE_MAX_ITEMS = 30;
const OCR_PRIMARY_TIMEOUT_MS = 9000;
const OCR_FALLBACK_TIMEOUT_MS = 12000;
const OCR_TOTAL_BUDGET_MS = 22000;

const STRINGS_NULAS_CLINICAS = new Set([
  '',
  'null',
  'undefined',
  'n/a',
  'na',
  'nao informado',
  'não informado',
  'desconhecido',
  'ilegivel',
  'ilegível',
  '?',
  '-',
  '--'
]);

const _modelCooldownUntil = new Map();
const _ocrCache = new Map();
const _geminiClients = new Map();

function isOcrIaDesativado(env = process.env) {
  const val = String(env?.OCR_IA_DESATIVADO || '').trim().toLowerCase();
  return ['1', 'true', 'sim', 'yes'].includes(val);
}

function getGeminiClient(apiKey) {
  const key = String(apiKey || '').trim();
  if (!_geminiClients.has(key)) {
    _geminiClients.set(key, new GoogleGenAI({ apiKey: key }));
  }
  return _geminiClients.get(key);
}

function buildGeminiModelList(
  primaryEnv = process.env.GEMINI_OCR_MODEL || process.env.GEMINI_MODEL,
  fallbackEnv = process.env.GEMINI_OCR_FALLBACK_MODEL
) {
  const primary = primaryEnv ? String(primaryEnv).trim() : DEFAULT_GEMINI_PRIMARY_MODEL;
  const fallback = fallbackEnv ? String(fallbackEnv).trim() : DEFAULT_GEMINI_FALLBACK_MODEL;
  return [...new Set([primary, fallback, ...DEFAULT_GEMINI_MODELS].filter(Boolean))].slice(0, 2);
}

function buildGroqTextModel(envModel = process.env.GROQ_TEXT_MODEL) {
  const m = envModel ? String(envModel).trim() : '';
  return m || DEFAULT_GROQ_TEXT_MODEL;
}

function resolverThinkingLevel(model) {
  const m = String(model || '').trim();
  // Nunca usar "minimal" no gemini-3.8-flash nem na família 4; usar "low".
  if (/gemini-(3\.8|4)/i.test(m)) return 'low';
  if (/gemini-(3|flash-lite-latest|flash-latest)/i.test(m)) return 'minimal';
  return null;
}

function buildGenerationConfig(model, maxOutputTokens = 1800, includeThinking = true) {
  const baseTokens = Number(maxOutputTokens) || 1800;
  const thinkingLevel = includeThinking ? resolverThinkingLevel(model) : null;
  const cfg = {
    temperature: 0.1,
    maxOutputTokens: thinkingLevel === 'low' ? Math.max(baseTokens, 2600) : baseTokens,
    responseMimeType: 'application/json'
  };
  if (includeThinking) {
    if (/gemini-2\.5/i.test(model)) {
      cfg.thinkingConfig = { thinkingBudget: 0 };
    } else if (thinkingLevel) {
      cfg.thinkingConfig = { thinkingLevel };
    }
  }
  return cfg;
}

function ordenarModelosPorSaude(models, nowMs = Date.now(), keyPrefix = '') {
  const saudaveis = [];
  const emCooldown = [];
  for (const m of models || []) {
    const key = keyPrefix ? `${keyPrefix}${m}` : m;
    const until = _modelCooldownUntil.get(key) || 0;
    if (until > nowMs) {
      emCooldown.push({ model: m, until });
    } else {
      if (until) _modelCooldownUntil.delete(key);
      saudaveis.push(m);
    }
  }
  emCooldown.sort((a, b) => a.until - b.until);
  return [...saudaveis, ...emCooldown.map(x => x.model)];
}

function marcarModeloEmCooldown(model, status, nowMs = Date.now()) {
  if (!model) return;
  const duracao = status === 404 ? MODEL_NOT_FOUND_COOLDOWN_MS : MODEL_COOLDOWN_MS;
  _modelCooldownUntil.set(model, nowMs + duracao);
}

function limparCooldownModelo(model) {
  if (model) _modelCooldownUntil.delete(model);
}

function resetarEstadoOcrTeste() {
  _modelCooldownUntil.clear();
  _ocrCache.clear();
}

function formatarErroOcrAmigavel(rawMsg, status = 0) {
  const s = String(rawMsg || '').toLowerCase();
  if (status === 401 || status === 403 || s.includes('api key') || s.includes('permission')) {
    return 'Chave de IA inválida ou sem permissão no servidor.';
  }
  if (
    status === 503 ||
    s.includes('high demand') ||
    s.includes('overloaded') ||
    s.includes('unavailable')
  ) {
    return 'Servidor de IA temporariamente congestionado. O arquivo foi mantido — clique em "Tentar ler novamente" em alguns segundos ou preencha manualmente.';
  }
  if (status === 429 || s.includes('quota') || s.includes('rate limit') || s.includes('resource exhausted')) {
    return 'Limite momentâneo da API de IA atingido. Aguarde alguns segundos ou preencha os campos manualmente.';
  }
  if (s.includes('timeout') || s.includes('aborted') || s.includes('abort')) {
    return 'A leitura demorou mais que o esperado. O arquivo foi mantido — clique em "Tentar ler novamente" ou preencha manualmente.';
  }
  return 'Não foi possível concluir a leitura automática agora. O arquivo foi mantido — você pode tentar novamente ou preencher manualmente.';
}

function gerarChaveCacheOcr(cacheNamespace, mimeType, dataStr) {
  return crypto
    .createHash('sha256')
    .update(`${cacheNamespace || 'default'}|${mimeType || ''}|${dataStr || ''}`)
    .digest('hex');
}

function lerCacheOcr(key, nowMs = Date.now()) {
  const entry = _ocrCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= nowMs) {
    _ocrCache.delete(key);
    return null;
  }
  return entry;
}

function gravarCacheOcr(key, value, nowMs = Date.now()) {
  if (_ocrCache.size >= OCR_CACHE_MAX_ITEMS) {
    const oldestKey = _ocrCache.keys().next().value;
    if (oldestKey) _ocrCache.delete(oldestKey);
  }
  _ocrCache.set(key, {
    ...value,
    expiresAt: nowMs + OCR_CACHE_TTL_MS
  });
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function sanitizarValorClinico(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (STRINGS_NULAS_CLINICAS.has(trimmed.toLowerCase())) return null;
    return trimmed;
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'boolean') return val;
  if (Array.isArray(val)) {
    return val
      .map(item => sanitizarValorClinico(item))
      .filter(item => item !== null);
  }
  if (isPlainObject(val)) {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = sanitizarValorClinico(v);
    }
    return out;
  }
  return null;
}

function normalizarConfianca(rawConfianca) {
  if (rawConfianca === null || rawConfianca === undefined || rawConfianca === '') return 0;
  const num = Number(rawConfianca);
  if (!Number.isFinite(num)) return 0;
  const scaled = num > 0 && num < 1 ? num * 100 : num;
  return Math.max(0, Math.min(100, Math.round(scaled)));
}

function validarRespostaEstruturadaOcr(parsed, cacheNamespace = 'ocr') {
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Resposta da IA não é um objeto JSON válido.' };
  }

  const limpo = sanitizarValorClinico(parsed);
  if ('confianca' in limpo || cacheNamespace === 'receita' || cacheNamespace === 'sisreg') {
    limpo.confianca = normalizarConfianca(limpo.confianca);
  }

  const temNome = Boolean(limpo.paciente_nome);
  const temMed = Boolean(limpo.medicamento || limpo.medicamentos);
  const temSisreg = Boolean(limpo.especialidade_ou_exame || limpo.especialidade || limpo.codigo_solicitacao);
  const todosCriticosNulos = !temNome && !temMed && !temSisreg;

  let alertaIlegibilidade = null;
  if (todosCriticosNulos || (typeof limpo.confianca === 'number' && limpo.confianca < 60)) {
    alertaIlegibilidade = 'Documento ilegível ou com baixa nitidez — confira todos os campos manualmente antes de salvar.';
  } else if (limpo.data_emissao_ilegivel === true) {
    alertaIlegibilidade = 'Data de emissão ilegível ou ausente — confira a data no documento físico antes de salvar.';
  }

  return {
    ok: true,
    parsed: limpo,
    alerta_ilegibilidade: alertaIlegibilidade
  };
}

/**
 * Mascara dados pessoais (LGPD) exclusivamente em payloads de texto puro
 * enviados a provedores de IA. Não altera pixels de imagens.
 */
function mascararDadosPessoaisTexto(texto) {
  let out = String(texto || '');
  if (!out) return '';

  // CPF formatado (000.000.000-00)
  out = out.replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '[CPF_OMITIDO]');
  // CPF rotulado com 11 dígitos seguidos
  out = out.replace(/((?:cpf)\s*[:#=-]?\s*)\d{11}\b/gi, '$1[CPF_OMITIDO]');
  // CNS (15 dígitos iniciando por 1, 2, 7, 8 ou 9, com ou sem separadores)
  out = out.replace(/\b[12789]\d{2}[\s.-]?\d{4}[\s.-]?\d{4}[\s.-]?\d{4}\b/g, '[CNS_OMITIDO]');
  // CEP (00000-000)
  out = out.replace(/\b\d{5}-\d{3}\b/g, '[CEP_OMITIDO]');
  // Telefones / WhatsApp brasileiros com DDD
  out = out.replace(/(?:\+?55\s*)?(?:\(\d{2}\)\s*|\b\d{2}\s+)(?:9?\d{4})[-.\s]?\d{4}\b/g, '[TELEFONE_OMITIDO]');
  out = out.replace(/((?:tel(?:efone)?|cel(?:ular)?|whatsapp|fone)\s*[:#=-]?\s*)\d{10,11}\b/gi, '$1[TELEFONE_OMITIDO]');
  // Logradouros / endereços residenciais
  out = out.replace(
    /\b(?:Rua|R\.|Avenida|Av\.|Travessa|Tv\.|Estrada|Alameda|Rodovia|Praça|Praca)\s+[^\r\n;]{2,80}/gi,
    '[ENDERECO_OMITIDO]'
  );

  return out;
}

function extrairJsonDeTexto(rawText) {
  const cleaned = String(rawText || '').replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  return JSON.parse(jsonMatch ? jsonMatch[0] : cleaned);
}

function classificarMotivoTecnico(status, rawError) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return '429';
  if (status === 503) return '503';
  if (status === 404) return '404';
  const s = String(rawError || '').toLowerCase();
  if (s.includes('timeout') || s.includes('abort')) return 'timeout';
  if (s.includes('json')) return 'json_invalid';
  return status ? `http_${status}` : 'network_or_sdk';
}

function logTecnicoOcr({ ns, provider, model, status, ms, cached = false, fallback = false, reason = '' }) {
  const line = `[ocr-ai] ns=${ns} provider=${provider} model=${model} status=${status} ms=${ms} cached=${Boolean(cached)} fallback=${Boolean(fallback)}`;
  if (status >= 200 && status < 300) {
    console.info(line);
  } else {
    console.warn(`${line}${reason ? ` reason=${reason}` : ''}`);
  }
}

async function chamarGeminiSdk({
  apiKey,
  model,
  prompt,
  mimeType,
  base64Data,
  maxOutputTokens,
  includeThinking = true,
  timeoutMs,
  geminiCallImpl
}) {
  const config = buildGenerationConfig(model, maxOutputTokens, includeThinking);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout Gemini (${timeoutMs}ms)`)), timeoutMs);

  const execPromise = (async () => {
    if (typeof geminiCallImpl === 'function') {
      return geminiCallImpl({
        apiKey,
        model,
        prompt,
        mimeType,
        base64Data,
        config,
        timeoutMs,
        signal: controller.signal
      });
    }
    const ai = getGeminiClient(apiKey);
    const parts = [{ text: prompt }];
    if (mimeType && base64Data) {
      parts.push({ inlineData: { mimeType, data: base64Data } });
    }
    const resp = await ai.models.generateContent({
      model,
      contents: [{ role: 'user', parts }],
      config: { ...config, abortSignal: controller.signal }
    });
    return {
      ok: true,
      status: 200,
      text: resp?.text || ''
    };
  })();

  const timeoutPromise = new Promise((_, reject) => {
    controller.signal.addEventListener('abort', () => {
      reject(new Error(`Timeout Gemini (${timeoutMs}ms)`));
    }, { once: true });
  });

  try {
    const res = await Promise.race([execPromise, timeoutPromise]);
    if (!res || !res.ok) {
      return {
        ok: false,
        status: Number(res?.status || 500),
        rawError: res?.rawError || res?.error || 'Erro ao consultar Gemini'
      };
    }
    const text = res.text !== undefined ? res.text : JSON.stringify(res.parsed || {});
    try {
      const parsed = isPlainObject(res.parsed) ? res.parsed : extrairJsonDeTexto(text);
      return { ok: true, status: 200, parsed };
    } catch (jsonErr) {
      return { ok: false, status: 422, rawError: `JSON inválido: ${jsonErr.message}` };
    }
  } catch (err) {
    const status = Number(err?.status || err?.code || 0);
    return {
      ok: false,
      status,
      rawError: err?.message || 'Falha na chamada Gemini'
    };
  } finally {
    clearTimeout(timer);
  }
}

async function chamarGroqTextoSdk({
  apiKey,
  model,
  prompt,
  textoMascarado,
  maxOutputTokens = 800,
  timeoutMs = 6000,
  fetchImpl = globalThis.fetch
}) {
  const url = 'https://api.groq.com/openai/v1/chat/completions';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout Groq (${timeoutMs}ms)`)), timeoutMs);
  try {
    const apiRes = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_completion_tokens: maxOutputTokens,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: 'Você é um assistente clínico do SUS (Recife/PE). Responda exclusivamente com um objeto JSON válido seguindo o esquema solicitado. Campos incertos ou ausentes devem ser null.'
          },
          {
            role: 'user',
            content: `${prompt}\n\nDados:\n${textoMascarado}`
          }
        ]
      })
    });

    if (!apiRes.ok) {
      const errJson = await apiRes.json().catch(() => ({}));
      const msg = errJson?.error?.message || `Erro Groq HTTP ${apiRes.status}`;
      return { ok: false, status: apiRes.status, rawError: msg };
    }

    const payload = await apiRes.json();
    const rawText = payload?.choices?.[0]?.message?.content || '';
    try {
      const parsed = extrairJsonDeTexto(rawText);
      return { ok: true, status: 200, parsed };
    } catch (jsonErr) {
      return { ok: false, status: 422, rawError: `JSON inválido Groq: ${jsonErr.message}` };
    }
  } catch (err) {
    return {
      ok: false,
      status: Number(err?.status || 0),
      rawError: err?.message || 'Falha na chamada Groq'
    };
  } finally {
    clearTimeout(timer);
  }
}

async function executarOcrGeminiJson({
  apiKey,
  prompt,
  mimeType,
  base64Data,
  maxOutputTokens = 1800,
  cacheNamespace = 'ocr',
  geminiCallImpl,
  budgetMs = OCR_TOTAL_BUDGET_MS,
  primaryTimeoutMs = OCR_PRIMARY_TIMEOUT_MS,
  fallbackTimeoutMs = OCR_FALLBACK_TIMEOUT_MS
}) {
  if (isOcrIaDesativado()) {
    return {
      ok: false,
      fallback_manual: true,
      disabled: true,
      error: 'Leitura automática por IA está temporariamente pausada. Preencha os campos manualmente.'
    };
  }

  const geminiKeyTrimmed = String(apiKey || '').trim();
  if (!geminiKeyTrimmed) {
    return {
      ok: false,
      fallback_manual: true,
      error: 'Chave GEMINI_API_KEY não configurada no servidor. Preencha os campos manualmente.'
    };
  }

  const cacheKey = gerarChaveCacheOcr(cacheNamespace, mimeType, base64Data);
  const cached = lerCacheOcr(cacheKey);
  if (cached) {
    logTecnicoOcr({
      ns: cacheNamespace,
      provider: 'gemini',
      model: cached.model,
      status: 200,
      ms: 0,
      cached: true,
      fallback: false
    });
    return {
      ok: true,
      provider: 'gemini',
      model: cached.model,
      parsed: cached.parsed,
      alerta_ilegibilidade: cached.alerta_ilegibilidade || null,
      fallbackUsed: false,
      elapsedMs: 0,
      fromCache: true
    };
  }

  const startedAt = Date.now();
  const deadline = startedAt + budgetMs;
  const candidatos = ordenarModelosPorSaude(buildGeminiModelList()).slice(0, 2);

  let lastStatus = 0;
  let lastRawError = 'Não foi possível ler o documento automaticamente.';

  for (let idx = 0; idx < candidatos.length; idx++) {
    const model = candidatos[idx];
    const isFallback = idx > 0;
    const restanteMs = deadline - Date.now();
    if (restanteMs < 1500) break;

    const timeoutMs = Math.min(isFallback ? fallbackTimeoutMs : primaryTimeoutMs, restanteMs);
    const tAttempt = Date.now();

    let resp = await chamarGeminiSdk({
      apiKey: geminiKeyTrimmed,
      model,
      prompt,
      mimeType,
      base64Data,
      maxOutputTokens,
      includeThinking: true,
      timeoutMs,
      geminiCallImpl
    });

    if (!resp.ok && resp.status === 400 && /thinking/i.test(resp.rawError || '')) {
      const restRetry = deadline - Date.now();
      if (restRetry >= 1500) {
        resp = await chamarGeminiSdk({
          apiKey: geminiKeyTrimmed,
          model,
          prompt,
          mimeType,
          base64Data,
          maxOutputTokens,
          includeThinking: false,
          timeoutMs: Math.min(fallbackTimeoutMs, restRetry),
          geminiCallImpl
        });
      }
    }

    const attemptMs = Date.now() - tAttempt;

    if (resp.ok) {
      const valid = validarRespostaEstruturadaOcr(resp.parsed, cacheNamespace);
      if (valid.ok) {
        limparCooldownModelo(model);
        gravarCacheOcr(cacheKey, {
          model,
          provider: 'gemini',
          parsed: valid.parsed,
          alerta_ilegibilidade: valid.alerta_ilegibilidade
        });
        logTecnicoOcr({
          ns: cacheNamespace,
          provider: 'gemini',
          model,
          status: 200,
          ms: attemptMs,
          cached: false,
          fallback: isFallback
        });
        return {
          ok: true,
          provider: 'gemini',
          model,
          parsed: valid.parsed,
          alerta_ilegibilidade: valid.alerta_ilegibilidade,
          fallbackUsed: isFallback,
          elapsedMs: Date.now() - startedAt,
          fromCache: false
        };
      }
      lastStatus = 422;
      lastRawError = valid.error;
    } else {
      lastStatus = resp.status || 0;
      lastRawError = resp.rawError || lastRawError;
    }

    logTecnicoOcr({
      ns: cacheNamespace,
      provider: 'gemini',
      model,
      status: lastStatus || 0,
      ms: attemptMs,
      cached: false,
      fallback: isFallback,
      reason: classificarMotivoTecnico(lastStatus, lastRawError)
    });

    if (lastStatus === 401 || lastStatus === 403) {
      break;
    }
    if (lastStatus === 503 || lastStatus === 429 || lastStatus === 404 || lastStatus === 0 || lastStatus >= 500) {
      marcarModeloEmCooldown(model, lastStatus);
    }
  }

  return {
    ok: false,
    fallback_manual: true,
    error: formatarErroOcrAmigavel(lastRawError, lastStatus),
    lastStatus
  };
}

/**
 * Executa tarefas rápidas em texto puro: Groq como principal e fallback cruzado
 * para Gemini, aplicando mascaramento LGPD antes de qualquer envio externo.
 */
async function executarTextoEstruturadoJson({
  prompt,
  textoUsuario,
  groqApiKey = (process.env.GROQ_API_KEY || '').trim(),
  geminiApiKey = (process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY || '').trim(),
  maxOutputTokens = 800,
  cacheNamespace = 'texto',
  fetchImpl = globalThis.fetch,
  geminiCallImpl,
  groqTimeoutMs = 6000,
  geminiTimeoutMs = 8000
}) {
  if (isOcrIaDesativado()) {
    return {
      ok: false,
      fallback_manual: true,
      disabled: true,
      error: 'Leitura automática por IA está temporariamente pausada.'
    };
  }

  const textoMascarado = mascararDadosPessoaisTexto(textoUsuario);
  const groqKeyTrimmed = String(groqApiKey || '').trim();
  const geminiKeyTrimmed = String(geminiApiKey || '').trim();

  if (!groqKeyTrimmed && !geminiKeyTrimmed) {
    return {
      ok: false,
      fallback_manual: true,
      error: 'Nenhuma chave de IA configurada no servidor.'
    };
  }

  const cacheKey = gerarChaveCacheOcr(`texto:${cacheNamespace}`, 'text/plain', `${prompt}|${textoMascarado}`);
  const cached = lerCacheOcr(cacheKey);
  if (cached) {
    logTecnicoOcr({
      ns: cacheNamespace,
      provider: cached.provider,
      model: cached.model,
      status: 200,
      ms: 0,
      cached: true,
      fallback: false
    });
    return {
      ok: true,
      provider: cached.provider,
      model: cached.model,
      parsed: cached.parsed,
      fallbackUsed: false,
      elapsedMs: 0,
      fromCache: true
    };
  }

  const startedAt = Date.now();
  let lastStatus = 0;
  let lastRawError = 'Falha ao processar texto estruturado.';

  // 1) Principal: Groq texto puro
  if (groqKeyTrimmed) {
    const groqModel = buildGroqTextModel();
    const t0 = Date.now();
    const resp = await chamarGroqTextoSdk({
      apiKey: groqKeyTrimmed,
      model: groqModel,
      prompt,
      textoMascarado,
      maxOutputTokens,
      timeoutMs: groqTimeoutMs,
      fetchImpl
    });
    const elapsed = Date.now() - t0;

    if (resp.ok && isPlainObject(resp.parsed)) {
      const limpo = sanitizarValorClinico(resp.parsed);
      gravarCacheOcr(cacheKey, { provider: 'groq', model: groqModel, parsed: limpo });
      logTecnicoOcr({
        ns: cacheNamespace,
        provider: 'groq',
        model: groqModel,
        status: 200,
        ms: elapsed,
        cached: false,
        fallback: false
      });
      return {
        ok: true,
        provider: 'groq',
        model: groqModel,
        parsed: limpo,
        fallbackUsed: false,
        elapsedMs: Date.now() - startedAt,
        fromCache: false
      };
    }

    lastStatus = resp.status || 0;
    lastRawError = resp.rawError || lastRawError;
    logTecnicoOcr({
      ns: cacheNamespace,
      provider: 'groq',
      model: groqModel,
      status: lastStatus || 0,
      ms: elapsed,
      cached: false,
      fallback: false,
      reason: classificarMotivoTecnico(lastStatus, lastRawError)
    });
  }

  // 2) Fallback cruzado único: Gemini rápido
  if (geminiKeyTrimmed) {
    const geminiModel = buildGeminiModelList()[0];
    const t0 = Date.now();
    const resp = await chamarGeminiSdk({
      apiKey: geminiKeyTrimmed,
      model: geminiModel,
      prompt: `${prompt}\n\nDados:\n${textoMascarado}`,
      maxOutputTokens,
      includeThinking: true,
      timeoutMs: geminiTimeoutMs,
      geminiCallImpl
    });
    const elapsed = Date.now() - t0;

    if (resp.ok && isPlainObject(resp.parsed)) {
      const limpo = sanitizarValorClinico(resp.parsed);
      gravarCacheOcr(cacheKey, { provider: 'gemini', model: geminiModel, parsed: limpo });
      logTecnicoOcr({
        ns: cacheNamespace,
        provider: 'gemini',
        model: geminiModel,
        status: 200,
        ms: elapsed,
        cached: false,
        fallback: Boolean(groqKeyTrimmed)
      });
      return {
        ok: true,
        provider: 'gemini',
        model: geminiModel,
        parsed: limpo,
        fallbackUsed: Boolean(groqKeyTrimmed),
        elapsedMs: Date.now() - startedAt,
        fromCache: false
      };
    }

    lastStatus = resp.status || lastStatus;
    lastRawError = resp.rawError || lastRawError;
    logTecnicoOcr({
      ns: cacheNamespace,
      provider: 'gemini',
      model: geminiModel,
      status: resp.status || 0,
      ms: elapsed,
      cached: false,
      fallback: Boolean(groqKeyTrimmed),
      reason: classificarMotivoTecnico(resp.status || 0, lastRawError)
    });
  }

  return {
    ok: false,
    fallback_manual: true,
    error: formatarErroOcrAmigavel(lastRawError, lastStatus),
    lastStatus
  };
}

module.exports = {
  DEFAULT_GEMINI_PRIMARY_MODEL,
  DEFAULT_GEMINI_FALLBACK_MODEL,
  DEFAULT_GEMINI_MODELS,
  DEFAULT_GROQ_VISION_MODELS,
  DEFAULT_GROQ_TEXT_MODEL,
  MODEL_COOLDOWN_MS,
  OCR_CACHE_TTL_MS,
  OCR_TOTAL_BUDGET_MS,
  isOcrIaDesativado,
  resolverThinkingLevel,
  buildGeminiModelList,
  buildGroqTextModel,
  buildGenerationConfig,
  ordenarModelosPorSaude,
  marcarModeloEmCooldown,
  limparCooldownModelo,
  resetarEstadoOcrTeste,
  formatarErroOcrAmigavel,
  mascararDadosPessoaisTexto,
  validarRespostaEstruturadaOcr,
  executarOcrGeminiJson,
  executarTextoEstruturadoJson
};
