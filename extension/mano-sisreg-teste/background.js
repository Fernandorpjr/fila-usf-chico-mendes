// Service Worker da Extensão Mano SISREG III (v1.0.2)
// Armazena o payload ativo SOMENTE em memória RAM (chrome.storage.session),
// com expiração automática de 30 minutos e allowlist estrita de campos.
const EXT_VERSION = '1.7.0';
const STORAGE_KEY = 'mano_payload_ativo';
const AMB_STORAGE_KEY = 'regulaai_amb_cns_ativo';
const PAYLOAD_TTL_MS = 30 * 60 * 1000;

function habilitarAcessoSessao() {
  try {
    if (
      typeof chrome !== 'undefined' &&
      chrome.storage &&
      chrome.storage.session &&
      typeof chrome.storage.session.setAccessLevel === 'function'
    ) {
      Promise.resolve(
        chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })
      ).catch(() => {});
    }
  } catch (_) {}
}

habilitarAcessoSessao();

function limparStr(v, maxLen) {
  if (v === undefined || v === null) return '';
  return String(v).trim().slice(0, maxLen);
}

function sanitizarPayloadMano(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const now = Date.now();
  const patientIdNum = Number(raw.patient_id);
  const patient_id = Number.isInteger(patientIdNum) && patientIdNum > 0 ? patientIdNum : null;

  const enviadoEmRaw = Number(raw.enviado_em);
  const enviado_em = Number.isFinite(enviadoEmRaw) && enviadoEmRaw > 0 ? enviadoEmRaw : now;
  const expiraEmRaw = Number(raw.expira_em);
  const expira_em = Number.isFinite(expiraEmRaw) && expiraEmRaw > enviado_em
    ? Math.min(expiraEmRaw, now + PAYLOAD_TTL_MS)
    : now + PAYLOAD_TTL_MS;

  const sanitizado = {
    patient_id,
    nu_cns: limparStr(raw.nu_cns, 25),
    cpf: limparStr(raw.cpf, 20),
    nome_paciente: limparStr(raw.nome_paciente, 180),
    nome_mae: limparStr(raw.nome_mae, 180),
    dt_nascimento: limparStr(raw.dt_nascimento, 15),
    pa: limparStr(raw.pa, 180),
    procedimento_nome: limparStr(raw.procedimento_nome, 2500),
    ret: Boolean(raw.ret === true || raw.ret === 'true' || raw.ret === 1 || raw.ret === '1'),
    cid10: limparStr(raw.cid10, 20),
    nomeprofsol: limparStr(raw.nomeprofsol, 150),
    cpfprofsol: limparStr(raw.cpfprofsol, 40),
    crm: limparStr(raw.crm, 40),
    dt_desejada: limparStr(raw.dt_desejada, 20),
    carater: limparStr(raw.carater, 40),
    observacao: limparStr(raw.observacao, 2000),
    enviado_em,
    expira_em
  };

  const temAlgumDado = Boolean(
    sanitizado.nu_cns ||
    sanitizado.cpf ||
    sanitizado.nome_paciente ||
    sanitizado.pa ||
    sanitizado.procedimento_nome ||
    sanitizado.nomeprofsol ||
    sanitizado.cid10 ||
    sanitizado.observacao
  );
  if (!temAlgumDado) return null;
  return sanitizado;
}

function criarResumoPayload(payload) {
  if (!payload) return null;
  return {
    patient_id: payload.patient_id || null,
    nome_paciente: payload.nome_paciente || '',
    nu_cns: payload.nu_cns || '',
    cpf: payload.cpf || '',
    pa: payload.pa || '',
    procedimento_nome: payload.procedimento_nome || '',
    nomeprofsol: payload.nomeprofsol || '',
    cid10: payload.cid10 || '',
    enviado_em: payload.enviado_em,
    expira_em: payload.expira_em
  };
}

function getSessionStore() {
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.session) {
    return chrome.storage.session;
  }
  return null;
}

async function lerPayloadSessao() {
  const store = getSessionStore();
  if (!store) return null;
  const res = await store.get(STORAGE_KEY);
  const atual = res ? res[STORAGE_KEY] : null;
  if (!atual) return null;
  if (!atual.expira_em || Date.now() > Number(atual.expira_em)) {
    await store.remove(STORAGE_KEY).catch(() => {});
    return null;
  }
  return atual;
}

async function salvarPayloadSessao(raw) {
  const store = getSessionStore();
  if (!store) throw new Error('Armazenamento em sessão indisponível no navegador.');
  const payload = sanitizarPayloadMano(raw);
  if (!payload) {
    throw new Error('Preencha ao menos CPF, CNS, Nome, CID-10 ou Observação antes de enviar para a extensão.');
  }
  await store.set({ [STORAGE_KEY]: payload });
  return payload;
}

async function limparPayloadSessao() {
  const store = getSessionStore();
  if (!store) return;
  await store.remove(STORAGE_KEY);
}

function sanitizarConsultaAmb(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const cnsDig = String(raw.cns || raw.nu_cns || '').replace(/\D/g, '');
  if (!/^\d{15}$/.test(cnsDig)) return null;
  const now = Date.now();
  const patientIdNum = Number(raw.patient_id);
  const patient_id = Number.isInteger(patientIdNum) && patientIdNum > 0 ? patientIdNum : null;
  return {
    cns: cnsDig,
    nome_ref: limparStr(raw.nome_ref || raw.nome_paciente, 80),
    patient_id,
    enviado_em: now,
    expira_em: now + PAYLOAD_TTL_MS
  };
}

async function lerConsultaAmbSessao() {
  const store = getSessionStore();
  if (!store) return null;
  const res = await store.get(AMB_STORAGE_KEY);
  const atual = res ? res[AMB_STORAGE_KEY] : null;
  if (!atual) return null;
  if (!atual.expira_em || Date.now() > Number(atual.expira_em)) {
    await store.remove(AMB_STORAGE_KEY).catch(() => {});
    return null;
  }
  return atual;
}

async function salvarConsultaAmbSessao(raw) {
  const store = getSessionStore();
  if (!store) throw new Error('Armazenamento em sessão indisponível no navegador.');
  const amb = sanitizarConsultaAmb(raw);
  if (!amb) {
    throw new Error('Informe exatamente 15 dígitos numéricos do CNS para consultar AMB.');
  }
  await store.set({ [AMB_STORAGE_KEY]: amb });
  return amb;
}

async function limparConsultaAmbSessao() {
  const store = getSessionStore();
  if (!store) return;
  await store.remove(AMB_STORAGE_KEY);
}

globalThis.__manoSanitizarPayload = sanitizarPayloadMano;
globalThis.__manoCriarResumoPayload = criarResumoPayload;
globalThis.__regulaAiSanitizarAmb = sanitizarConsultaAmb;

if (typeof chrome !== 'undefined' && chrome.runtime) {
  if (chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener(() => habilitarAcessoSessao());
  }
  if (chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(() => habilitarAcessoSessao());
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string') return false;

    if (msg.type === 'MANO_BG_PING') {
      habilitarAcessoSessao();
      lerPayloadSessao()
        .then(payload => sendResponse({
          ok: true,
          version: EXT_VERSION,
          temDados: Boolean(payload),
          resumo: criarResumoPayload(payload)
        }))
        .catch(() => sendResponse({ ok: true, version: EXT_VERSION, temDados: false, resumo: null }));
      return true;
    }

    if (msg.type === 'MANO_BG_SET_PAYLOAD') {
      salvarPayloadSessao(msg.payload)
        .then(payload => sendResponse({ ok: true, resumo: criarResumoPayload(payload) }))
        .catch(err => sendResponse({ ok: false, error: err?.message || 'Falha ao guardar dados na memória.' }));
      return true;
    }

    if (msg.type === 'MANO_BG_GET_PAYLOAD') {
      lerPayloadSessao()
        .then(payload => sendResponse({
          ok: true,
          payload,
          resumo: criarResumoPayload(payload)
        }))
        .catch(err => sendResponse({ ok: false, payload: null, error: err?.message || 'Erro ao ler sessão.' }));
      return true;
    }

    if (msg.type === 'MANO_BG_CLEAR_PAYLOAD') {
      limparPayloadSessao()
        .then(() => sendResponse({ ok: true }))
        .catch(err => sendResponse({ ok: false, error: err?.message || 'Erro ao limpar memória.' }));
      return true;
    }

    if (msg.type === 'REGULAAI_BG_SET_AMB_CNS') {
      salvarConsultaAmbSessao(msg.payload)
        .then(amb => sendResponse({ ok: true, amb }))
        .catch(err => sendResponse({ ok: false, error: err?.message || 'CNS inválido para consulta AMB.' }));
      return true;
    }

    if (msg.type === 'REGULAAI_BG_GET_AMB_CNS') {
      lerConsultaAmbSessao()
        .then(amb => sendResponse({ ok: true, amb }))
        .catch(err => sendResponse({ ok: false, amb: null, error: err?.message || 'Erro ao ler CNS AMB.' }));
      return true;
    }

    if (msg.type === 'REGULAAI_BG_CLEAR_AMB_CNS') {
      limparConsultaAmbSessao()
        .then(() => sendResponse({ ok: true }))
        .catch(err => sendResponse({ ok: false, error: err?.message || 'Erro ao limpar CNS AMB.' }));
      return true;
    }

    return false;
  });
}
