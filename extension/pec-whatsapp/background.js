// Service Worker da Extensão PEC → Fila & WhatsApp (v0.3.1)
// Armazena os dados transferidos SOMENTE em memória RAM (chrome.storage.session),
// com TTL de 5 minutos, allowlist estrita e consumo único pela página da Fila.
const PEC_WA_VERSION = '0.3.1';
const STORAGE_KEY = 'pec_wa_payload_ativo';
const PAYLOAD_TTL_MS = 5 * 60 * 1000;
const FILA_URL_PADRAO = 'https://fila-usf-chico-mendes.vercel.app/';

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
  return String(v).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function sanitizarItemUnicoPec(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const nome = limparStr(raw.nome, 160);
  if (!nome) return null;
  const telefone = limparStr(raw.telefone, 30);
  const dataRaw = limparStr(raw.data, 12);
  const data = /^\d{4}-\d{2}-\d{2}$/.test(dataRaw) ? dataRaw : '';
  const horaRaw = limparStr(raw.horario, 8);
  const horario = /^\d{2}:\d{2}$/.test(horaRaw) ? horaRaw : '';
  const profissional = limparStr(raw.profissional, 140);
  const equipe = limparStr(raw.equipe, 60);
  return { nome, telefone, data, horario, profissional, equipe };
}

function sanitizarPayloadPec(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const destinoRaw = limparStr(raw.destino, 24).toLowerCase();
  const now = Date.now();
  const enviadoEmRaw = Number(raw.enviado_em);
  const enviado_em = Number.isFinite(enviadoEmRaw) && enviadoEmRaw > 0 ? enviadoEmRaw : now;
  const expiraEmRaw = Number(raw.expira_em);
  const expira_em = Number.isFinite(expiraEmRaw) && expiraEmRaw > enviado_em
    ? Math.min(expiraEmRaw, now + PAYLOAD_TTL_MS)
    : now + PAYLOAD_TTL_MS;

  if (destinoRaw === 'lote_agendamento') {
    if (!Array.isArray(raw.itens)) return null;
    const itens = raw.itens
      .slice(0, 80)
      .map(sanitizarItemUnicoPec)
      .filter(Boolean);
    if (!itens.length) return null;
    const dataRaw = limparStr(raw.data, 12);
    const data = /^\d{4}-\d{2}-\d{2}$/.test(dataRaw) ? dataRaw : (itens[0].data || '');
    const profissional = limparStr(raw.profissional, 140) || itens[0].profissional || '';
    const equipe = limparStr(raw.equipe, 60) || itens[0].equipe || '';
    return {
      destino: 'lote_agendamento',
      itens,
      data,
      profissional,
      equipe,
      enviado_em,
      expira_em
    };
  }

  const item = sanitizarItemUnicoPec(raw);
  if (!item) return null;
  const destino = destinoRaw === 'fila' ? 'fila' : 'agendamento';

  return {
    destino,
    nome: item.nome,
    telefone: item.telefone,
    data: item.data,
    horario: item.horario,
    profissional: item.profissional,
    equipe: item.equipe,
    enviado_em,
    expira_em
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

async function consumirPayloadSessao() {
  const store = getSessionStore();
  if (!store) return null;
  const atual = await lerPayloadSessao();
  if (atual) {
    await store.remove(STORAGE_KEY).catch(() => {});
  }
  return atual;
}

async function enviarParaAbaFila(rawPayload) {
  const payload = sanitizarPayloadPec(rawPayload);
  if (!payload) {
    return { ok: false, error: 'Nome do paciente não encontrado neste card.' };
  }
  const store = getSessionStore();
  if (store) {
    await store.set({ [STORAGE_KEY]: payload });
  }

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({
      url: [
        'https://fila-usf-chico-mendes.vercel.app/*',
        'http://localhost/*',
        'http://127.0.0.1/*'
      ]
    });
  } catch (_) {
    tabs = [];
  }

  const tabAlvo = Array.isArray(tabs) && tabs.length > 0 ? tabs[0] : null;
  if (tabAlvo && tabAlvo.id) {
    try {
      await chrome.tabs.update(tabAlvo.id, { active: true });
      if (tabAlvo.windowId && chrome.windows && typeof chrome.windows.update === 'function') {
        await chrome.windows.update(tabAlvo.windowId, { focused: true }).catch(() => {});
      }
    } catch (_) {}

    let entregue = false;
    try {
      const respTab = await chrome.tabs.sendMessage(tabAlvo.id, {
        type: 'PEC_WA_APLICAR_NA_FILA',
        payload
      });
      entregue = Boolean(respTab && respTab.ok);
    } catch (_) {
      entregue = false;
    }

    if (!entregue && chrome.scripting && typeof chrome.scripting.executeScript === 'function') {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tabAlvo.id },
          files: ['fila-bridge.js']
        });
        await chrome.tabs.sendMessage(tabAlvo.id, {
          type: 'PEC_WA_APLICAR_NA_FILA',
          payload
        }).catch(() => {});
      } catch (_) {}
    }

    return { ok: true, modo: 'aba_existente', version: PEC_WA_VERSION };
  }

  await chrome.tabs.create({ url: FILA_URL_PADRAO });
  return { ok: true, modo: 'nova_aba', version: PEC_WA_VERSION };
}

globalThis.__pecWaSanitizarPayload = sanitizarPayloadPec;

if (typeof chrome !== 'undefined' && chrome.runtime) {
  if (chrome.runtime.onInstalled && typeof chrome.runtime.onInstalled.addListener === 'function') {
    chrome.runtime.onInstalled.addListener(habilitarAcessoSessao);
  }
  if (chrome.runtime.onStartup && typeof chrome.runtime.onStartup.addListener === 'function') {
    chrome.runtime.onStartup.addListener(habilitarAcessoSessao);
  }
  if (chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return false;
      if (msg.type === 'PEC_WA_BG_ENVIAR_FILA') {
        enviarParaAbaFila(msg.payload)
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false, error: 'Falha ao enviar para a aba da Fila.' }));
        return true;
      }
      if (msg.type === 'PEC_WA_BG_CONSUMIR_PAYLOAD') {
        consumirPayloadSessao()
          .then(payload => sendResponse({ ok: true, payload, version: PEC_WA_VERSION }))
          .catch(() => sendResponse({ ok: true, payload: null, version: PEC_WA_VERSION }));
        return true;
      }
      if (msg.type === 'PEC_WA_BG_STATUS') {
        lerPayloadSessao()
          .then(p => sendResponse({ ok: true, version: PEC_WA_VERSION, temPendente: Boolean(p) }))
          .catch(() => sendResponse({ ok: true, version: PEC_WA_VERSION, temPendente: false }));
        return true;
      }
      return false;
    });
  }
}
