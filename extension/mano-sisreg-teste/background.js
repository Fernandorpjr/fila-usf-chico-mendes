// Service Worker da Extensão Mano SISREG III (v1.0.2)
// Armazena o payload ativo SOMENTE em memória RAM (chrome.storage.session),
// com expiração automática de 30 minutos e allowlist estrita de campos.
const EXT_VERSION = '1.8.2';
const STORAGE_KEY = 'mano_payload_ativo';
const AMB_STORAGE_KEY = 'regulaai_amb_cns_ativo';
const TURBO_STORAGE_KEY = 'regulaai_turbo_ativo';
const UI_PREFS_STORAGE_KEY = 'regulaai_ui_prefs';
const MONITOR_STORAGE_KEY = 'regulaai_sisreg_monitor';
const SISREG_AMB_URL = 'https://sisregiii.saude.gov.br/cgi-bin/gerenciador_solicitacao';
const PAYLOAD_TTL_MS = 30 * 60 * 1000;
const TURBO_TTL_MS = 2 * 60 * 1000;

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
  await pararEstadoTurboSessao('Paciente atualizado.').catch(() => {});
  return payload;
}

async function limparPayloadSessao() {
  const store = getSessionStore();
  if (!store) return;
  await store.remove(STORAGE_KEY);
  await pararEstadoTurboSessao('Paciente descartado.').catch(() => {});
}

function sanitizarEstadoTurbo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const now = Date.now();
  const iniciadoRaw = Number(raw.iniciado_em);
  const iniciado_em = Number.isFinite(iniciadoRaw) && iniciadoRaw > 0 ? iniciadoRaw : now;
  const expiraRaw = Number(raw.expira_em);
  const expira_em = Number.isFinite(expiraRaw) && expiraRaw > iniciado_em
    ? Math.min(expiraRaw, now + TURBO_TTL_MS)
    : now + TURBO_TTL_MS;
  const etapasRaw = Array.isArray(raw.etapas_avancadas) ? raw.etapas_avancadas : [];
  const etapasPermitidas = new Set(['cadweb_busca', 'cadweb_confirmacao', 'marcar_passo1', 'marcar_procedimentos']);
  const etapas_avancadas = [];
  for (const et of etapasRaw) {
    const s = limparStr(et, 30);
    if (etapasPermitidas.has(s) && !etapas_avancadas.includes(s)) {
      etapas_avancadas.push(s);
    }
    if (etapas_avancadas.length >= 8) break;
  }
  return {
    ativo: Boolean(raw.ativo),
    iniciado_em,
    expira_em,
    payload_key: limparStr(raw.payload_key, 60),
    etapa_atual: limparStr(raw.etapa_atual, 30),
    etapas_avancadas,
    ultimo_motivo: limparStr(raw.ultimo_motivo, 160)
  };
}

async function lerEstadoTurboSessao() {
  const store = getSessionStore();
  if (!store) return null;
  const res = await store.get(TURBO_STORAGE_KEY);
  const atual = res ? res[TURBO_STORAGE_KEY] : null;
  if (!atual || !atual.ativo) return null;
  if (!atual.expira_em || Date.now() > Number(atual.expira_em)) {
    await store.remove(TURBO_STORAGE_KEY).catch(() => {});
    return null;
  }
  return atual;
}

async function salvarEstadoTurboSessao(raw) {
  habilitarAcessoSessao();
  const store = getSessionStore();
  if (!store) return null;
  const turbo = sanitizarEstadoTurbo(raw);
  if (!turbo || !turbo.ativo) {
    await store.remove(TURBO_STORAGE_KEY).catch(() => {});
    return null;
  }
  await store.set({ [TURBO_STORAGE_KEY]: turbo });
  return turbo;
}

async function pararEstadoTurboSessao() {
  const store = getSessionStore();
  if (!store) return;
  await store.remove(TURBO_STORAGE_KEY).catch(() => {});
}

function sanitizarUiPrefs(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      opacidade: 86,
      compacto: false,
      posLeft: null,
      posTop: null,
      dock: '',
      ambVisualLimpo: true,
      ambFiltrosRecolhidos: false
    };
  }
  const opRaw = Number(raw.opacidade);
  const opacidade = Number.isFinite(opRaw) ? Math.max(35, Math.min(100, Math.round(opRaw))) : 86;
  const posL = raw.posLeft !== null && raw.posLeft !== undefined && raw.posLeft !== '' ? Number(raw.posLeft) : NaN;
  const posT = raw.posTop !== null && raw.posTop !== undefined && raw.posTop !== '' ? Number(raw.posTop) : NaN;
  const dockRaw = limparStr(raw.dock, 12);
  const dock = (dockRaw === 'right' || dockRaw === 'left' || dockRaw === 'bottom') ? dockRaw : '';
  return {
    opacidade,
    compacto: Boolean(raw.compacto),
    posLeft: Number.isFinite(posL) && posL >= 0 && posL <= 8000 ? Math.round(posL) : null,
    posTop: Number.isFinite(posT) && posT >= 0 && posT <= 8000 ? Math.round(posT) : null,
    dock,
    ambVisualLimpo: raw.ambVisualLimpo === false ? false : true,
    ambFiltrosRecolhidos: Boolean(raw.ambFiltrosRecolhidos)
  };
}

async function lerUiPrefsSessao() {
  const store = getSessionStore();
  if (!store) {
    return {
      opacidade: 86,
      compacto: false,
      posLeft: null,
      posTop: null,
      dock: '',
      ambVisualLimpo: true,
      ambFiltrosRecolhidos: false
    };
  }
  const res = await store.get(UI_PREFS_STORAGE_KEY);
  return sanitizarUiPrefs(res ? res[UI_PREFS_STORAGE_KEY] : null);
}

async function salvarUiPrefsSessao(raw) {
  habilitarAcessoSessao();
  const store = getSessionStore();
  const prefs = sanitizarUiPrefs(raw);
  if (!store) return prefs;
  await store.set({ [UI_PREFS_STORAGE_KEY]: prefs });
  return prefs;
}

function sanitizarDataBrCurta(raw) {
  const s = limparStr(raw, 12);
  return /^\d{2}\/\d{2}\/\d{4}$/.test(s) ? s : '';
}

function sanitizarMonitorSisreg(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      dataAvisoSisreg: '',
      docModificado: '',
      ultimoCheckEm: 0,
      alterado: false,
      telaAlterada: '',
      camposAusentes: [],
      assinaturas: {}
    };
  }
  const camposRaw = Array.isArray(raw.camposAusentes) ? raw.camposAusentes : [];
  const camposAusentes = [];
  for (const c of camposRaw) {
    const s = limparStr(c, 30);
    if (s && /^[a-zA-Z0-9_-]+$/.test(s) && !camposAusentes.includes(s)) {
      camposAusentes.push(s);
    }
    if (camposAusentes.length >= 10) break;
  }
  const telasPermitidas = new Set([
    'cadweb_busca',
    'cadweb_confirmacao',
    'marcar_passo1',
    'marcar_procedimentos',
    'marcar_final',
    'consulta_amb',
    'avisos',
    'index'
  ]);
  const assinaturas = {};
  if (raw.assinaturas && typeof raw.assinaturas === 'object') {
    let cnt = 0;
    for (const k of Object.keys(raw.assinaturas)) {
      if (cnt >= 8) break;
      if (!telasPermitidas.has(k)) continue;
      const val = limparStr(raw.assinaturas[k], 24);
      if (val && /^[a-zA-Z0-9_-]+$/.test(val)) {
        assinaturas[k] = val;
        cnt += 1;
      }
    }
  }
  const checkRaw = Number(raw.ultimoCheckEm);
  const telaAlt = limparStr(raw.telaAlterada, 30);
  return {
    dataAvisoSisreg: sanitizarDataBrCurta(raw.dataAvisoSisreg),
    docModificado: sanitizarDataBrCurta(raw.docModificado),
    ultimoCheckEm: Number.isFinite(checkRaw) && checkRaw > 0 ? Math.round(checkRaw) : 0,
    alterado: Boolean(raw.alterado),
    telaAlterada: telasPermitidas.has(telaAlt) ? telaAlt : '',
    camposAusentes,
    assinaturas
  };
}

async function lerMonitorSisregSessao() {
  const store = getSessionStore();
  if (!store) return sanitizarMonitorSisreg(null);
  const res = await store.get(MONITOR_STORAGE_KEY);
  return sanitizarMonitorSisreg(res ? res[MONITOR_STORAGE_KEY] : null);
}

async function salvarMonitorSisregSessao(raw) {
  habilitarAcessoSessao();
  const store = getSessionStore();
  const prev = await lerMonitorSisregSessao().catch(() => sanitizarMonitorSisreg(null));
  const incoming = sanitizarMonitorSisreg(raw);
  const merged = sanitizarMonitorSisreg({
    dataAvisoSisreg: incoming.dataAvisoSisreg || prev.dataAvisoSisreg,
    docModificado: incoming.docModificado || prev.docModificado,
    ultimoCheckEm: incoming.ultimoCheckEm || Date.now(),
    alterado: incoming.alterado,
    telaAlterada: incoming.telaAlterada,
    camposAusentes: incoming.camposAusentes,
    assinaturas: { ...(prev.assinaturas || {}), ...(incoming.assinaturas || {}) }
  });
  if (!store) return merged;
  await store.set({ [MONITOR_STORAGE_KEY]: merged });
  return merged;
}

function sanitizarConsultaAmb(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const cnsDig = String(raw.cns || raw.nu_cns || '').replace(/\D/g, '');
  if (!/^\d{15}$/.test(cnsDig)) return null;
  const now = Date.now();
  const patientIdNum = Number(raw.patient_id);
  const patient_id = Number.isInteger(patientIdNum) && patientIdNum > 0 ? patientIdNum : null;
  const autoPesquisar = Boolean(raw.auto_pesquisar);
  return {
    cns: cnsDig,
    nome_ref: limparStr(raw.nome_ref || raw.nome_paciente, 80),
    patient_id,
    enviado_em: now,
    expira_em: now + PAYLOAD_TTL_MS,
    auto_pesquisar: autoPesquisar,
    auto_pesquisar_pendente: autoPesquisar,
    auto_pesquisar_token: autoPesquisar ? `${cnsDig}_${now}` : ''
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
  habilitarAcessoSessao();
  const store = getSessionStore();
  if (!store) throw new Error('Armazenamento em sessão indisponível no navegador.');
  const amb = sanitizarConsultaAmb(raw);
  if (!amb) {
    throw new Error('Informe exatamente 15 dígitos numéricos do CNS para consultar AMB.');
  }
  await store.set({ [AMB_STORAGE_KEY]: amb });
  return amb;
}

async function consumirAutoPesquisaAmbSessao(token) {
  const store = getSessionStore();
  if (!store) return null;
  const res = await store.get(AMB_STORAGE_KEY);
  const atual = res ? res[AMB_STORAGE_KEY] : null;
  if (!atual) return null;
  if (!token || String(atual.auto_pesquisar_token || '') === String(token)) {
    const atualizado = { ...atual, auto_pesquisar_pendente: false };
    await store.set({ [AMB_STORAGE_KEY]: atualizado });
    return atualizado;
  }
  return atual;
}

async function limparConsultaAmbSessao() {
  const store = getSessionStore();
  if (!store) return;
  await store.remove(AMB_STORAGE_KEY);
}

async function injetarEDispararAmbNaAba(tabId, amb) {
  if (typeof tabId !== 'number' || !amb) return false;
  if (typeof chrome === 'undefined' || !chrome.scripting || typeof chrome.scripting.executeScript !== 'function') {
    return false;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['content.js']
    });
  } catch {}
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: dados => (typeof window.__regulaAiExecutarBuscaAmb === 'function'
        ? window.__regulaAiExecutarBuscaAmb(dados)
        : null),
      args: [amb]
    });
    return true;
  } catch {
    return false;
  }
}

async function abrirOuFocarSisregAmb(amb, opcoes = {}) {
  const forcarNovaAba = Boolean(opcoes && opcoes.forcarNovaAba);
  const hasTabs = typeof chrome !== 'undefined' && chrome.tabs &&
    typeof chrome.tabs.query === 'function' &&
    typeof chrome.tabs.create === 'function';
  if (!hasTabs) {
    return { aberto: false, modo: 'sem_tabs_api', tabId: null, url: SISREG_AMB_URL };
  }

  let abas = [];
  if (!forcarNovaAba) {
    try {
      abas = await chrome.tabs.query({ url: 'https://sisregiii.saude.gov.br/*' });
    } catch {
      abas = [];
    }
  }

  const agendarFallbackAutoPesquisa = (tabId, ambRef) => {
    if (!ambRef || !ambRef.auto_pesquisar_pendente || typeof tabId !== 'number' || typeof setTimeout !== 'function') {
      return;
    }
    const tokenEsperado = String(ambRef.auto_pesquisar_token || '');
    setTimeout(() => {
      void lerConsultaAmbSessao()
        .then(atual => {
          if (atual && atual.auto_pesquisar_pendente &&
              String(atual.auto_pesquisar_token || '') === tokenEsperado) {
            return injetarEDispararAmbNaAba(tabId, atual);
          }
          return false;
        })
        .catch(() => {});
    }, 1400);
  };

  const tabExistente = !forcarNovaAba && Array.isArray(abas)
    ? abas.find(t => t && typeof t.id === 'number')
    : null;
  if (tabExistente) {
    try {
      if (typeof chrome.tabs.update === 'function') {
        await chrome.tabs.update(tabExistente.id, { active: true });
      }
      if (chrome.windows && typeof chrome.windows.update === 'function' && typeof tabExistente.windowId === 'number') {
        await chrome.windows.update(tabExistente.windowId, { focused: true });
      }
    } catch {}

    let modo = 'aba_focada';
    if (chrome.scripting && typeof chrome.scripting.executeScript === 'function') {
      try {
        const resExec = await chrome.scripting.executeScript({
          target: { tabId: tabExistente.id, allFrames: false },
          func: targetUrl => {
            const temLogin = Boolean(
              document.querySelector('input#usuario, input[name="usuario"], input#senha, input[name="senha"]')
            );
            if (temLogin) return 'login_pendente';
            const iframe = document.querySelector('iframe[name="f_principal"]');
            if (iframe) {
              try {
                if (iframe.contentWindow && iframe.contentWindow.location &&
                    iframe.contentWindow.location.pathname === '/cgi-bin/gerenciador_solicitacao') {
                  return 'ja_na_tela_amb';
                }
              } catch {}
              iframe.src = targetUrl;
              return 'iframe_navegado';
            }
            if (window.location.pathname === '/cgi-bin/gerenciador_solicitacao') {
              return 'ja_na_tela_amb';
            }
            window.location.href = targetUrl;
            return 'aba_navegada';
          },
          args: [SISREG_AMB_URL]
        });
        const ret = resExec && resExec[0] ? resExec[0].result : null;
        if (ret) modo = ret;
      } catch {
        modo = 'aba_focada';
      }
    }
    if (modo === 'ja_na_tela_amb' && amb) {
      await injetarEDispararAmbNaAba(tabExistente.id, amb);
    } else if (modo === 'iframe_navegado' || modo === 'aba_navegada') {
      agendarFallbackAutoPesquisa(tabExistente.id, amb);
    }
    return { aberto: true, modo, tabId: tabExistente.id, url: SISREG_AMB_URL };
  }

  try {
    const novaTab = await chrome.tabs.create({ url: SISREG_AMB_URL, active: true });
    const novoTabId = novaTab && typeof novaTab.id === 'number' ? novaTab.id : null;
    if (novoTabId !== null) {
      agendarFallbackAutoPesquisa(novoTabId, amb);
    }
    return {
      aberto: Boolean(novaTab),
      modo: 'nova_aba',
      tabId: novoTabId,
      url: SISREG_AMB_URL
    };
  } catch {
    return { aberto: false, modo: 'erro_abrir', tabId: null, url: SISREG_AMB_URL };
  }
}

globalThis.__manoSanitizarPayload = sanitizarPayloadMano;
globalThis.__manoCriarResumoPayload = criarResumoPayload;
globalThis.__regulaAiSanitizarAmb = sanitizarConsultaAmb;
globalThis.__regulaAiSanitizarTurbo = sanitizarEstadoTurbo;
globalThis.__regulaAiSanitizarUiPrefs = sanitizarUiPrefs;
globalThis.__regulaAiSanitizarMonitor = sanitizarMonitorSisreg;
globalThis.__regulaAiAbrirOuFocarSisregAmb = abrirOuFocarSisregAmb;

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

    if (msg.type === 'REGULAAI_BG_ABRIR_AMB_SISREG') {
      const forcarNovaAba = Boolean(msg.payload && msg.payload.forcar_nova_aba);
      salvarConsultaAmbSessao(msg.payload)
        .then(async amb => {
          const nav = await abrirOuFocarSisregAmb(amb, { forcarNovaAba });
          sendResponse({
            ok: true,
            version: EXT_VERSION,
            amb,
            aberto: Boolean(nav && nav.aberto),
            modo: nav ? nav.modo : 'erro_abrir',
            url: nav ? nav.url : SISREG_AMB_URL
          });
        })
        .catch(err => sendResponse({ ok: false, error: err?.message || 'CNS inválido para consulta AMB.' }));
      return true;
    }

    if (msg.type === 'REGULAAI_BG_CONSUMIR_AUTO_PESQUISA_AMB') {
      consumirAutoPesquisaAmbSessao(msg.token)
        .then(amb => sendResponse({ ok: true, amb }))
        .catch(err => sendResponse({ ok: false, amb: null, error: err?.message || 'Erro ao consumir flag AMB.' }));
      return true;
    }

    if (msg.type === 'REGULAAI_BG_TURBO_GET') {
      lerEstadoTurboSessao()
        .then(turbo => sendResponse({ ok: true, turbo }))
        .catch(() => sendResponse({ ok: true, turbo: null }));
      return true;
    }

    if (msg.type === 'REGULAAI_BG_TURBO_SET') {
      salvarEstadoTurboSessao(msg.turbo)
        .then(turbo => sendResponse({ ok: true, turbo }))
        .catch(err => sendResponse({ ok: false, turbo: null, error: err?.message || 'Falha ao iniciar Turbo.' }));
      return true;
    }

    if (msg.type === 'REGULAAI_BG_TURBO_STOP') {
      pararEstadoTurboSessao(msg.motivo)
        .then(() => sendResponse({ ok: true, turbo: null }))
        .catch(() => sendResponse({ ok: true, turbo: null }));
      return true;
    }

    if (msg.type === 'REGULAAI_BG_UI_PREFS_GET') {
      lerUiPrefsSessao()
        .then(prefs => sendResponse({ ok: true, prefs }))
        .catch(() => sendResponse({ ok: true, prefs: { opacidade: 86, compacto: false, posLeft: null, posTop: null, dock: '' } }));
      return true;
    }

    if (msg.type === 'REGULAAI_BG_UI_PREFS_SET') {
      salvarUiPrefsSessao(msg.prefs)
        .then(prefs => sendResponse({ ok: true, prefs }))
        .catch(() => sendResponse({ ok: false, prefs: { opacidade: 86, compacto: false, posLeft: null, posTop: null, dock: '' } }));
      return true;
    }

    if (msg.type === 'REGULAAI_BG_SISREG_MONITOR_GET') {
      lerMonitorSisregSessao()
        .then(monitor => sendResponse({ ok: true, monitor }))
        .catch(() => sendResponse({ ok: true, monitor: sanitizarMonitorSisreg(null) }));
      return true;
    }

    if (msg.type === 'REGULAAI_BG_SISREG_MONITOR_SET') {
      salvarMonitorSisregSessao(msg.monitor)
        .then(monitor => sendResponse({ ok: true, monitor }))
        .catch(() => sendResponse({ ok: false, monitor: sanitizarMonitorSisreg(null) }));
      return true;
    }

    return false;
  });
}
