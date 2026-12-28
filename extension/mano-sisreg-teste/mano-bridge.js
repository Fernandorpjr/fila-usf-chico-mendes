// Ponte segura entre a página /admin/mano e o Service Worker da extensão (v1.0.2).
// Aceita mensagens exclusivamente da mesma origem e do próprio projeto FILA.
(function () {
  const EXT_VERSION = '1.7.6';
  const STORAGE_KEY = 'mano_payload_ativo';
  const AMB_STORAGE_KEY = 'regulaai_amb_cns_ativo';
  const PAYLOAD_TTL_MS = 30 * 60 * 1000;
  const MSG_REINSTALAR =
    'O serviço em segundo plano da extensão não iniciou no Chrome. Abra chrome://extensions, clique em REMOVER no Mano SISREG III, clique em "Carregar sem compactação" apontando para extension/mano-sisreg-teste e depois dê F5 nesta página.';

  function isHostPermitidoMano(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h) return false;
    if (h === 'fila-usf-chico-mendes.vercel.app') return true;
    if (h.startsWith('fila-usf-chico-mendes-') && h.endsWith('.vercel.app')) return true;
    if (h === 'localhost' || h === '127.0.0.1') return true;
    return false;
  }

  function isPathPermitidoMano(pathname) {
    const p = String(pathname || '');
    return p === '/' || p === '/index.html' || p.startsWith('/admin/mano') || p.startsWith('/admin/regulaai');
  }

  if (!isHostPermitidoMano(window.location.hostname) || !isPathPermitidoMano(window.location.pathname)) {
    return;
  }

  if (document && document.documentElement && typeof document.documentElement.setAttribute === 'function') {
    document.documentElement.setAttribute('data-mano-ext-version', EXT_VERSION);
  }

  function limparStr(v, maxLen) {
    if (v === undefined || v === null) return '';
    return String(v).trim().slice(0, maxLen);
  }

  function sanitizarPayloadFallback(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const now = Date.now();
    const patientIdNum = Number(raw.patient_id);
    const patient_id = Number.isInteger(patientIdNum) && patientIdNum > 0 ? patientIdNum : null;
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
      enviado_em: now,
      expira_em: now + PAYLOAD_TTL_MS
    };
    const temDado = Boolean(sanitizado.nu_cns || sanitizado.cpf || sanitizado.nome_paciente || sanitizado.pa || sanitizado.procedimento_nome || sanitizado.nomeprofsol || sanitizado.cid10 || sanitizado.observacao);
    return temDado ? sanitizado : null;
  }

  function criarResumo(payload) {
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

  function emitirReady(temDados = false, resumo = null) {
    window.postMessage(
      {
        source: 'MANO_EXT_BRIDGE',
        type: 'MANO_EXT_READY',
        version: EXT_VERSION,
        temDados: Boolean(temDados),
        resumo: resumo || null
      },
      window.location.origin
    );
  }

  function postarResultado(payloadObj) {
    window.postMessage(
      {
        source: 'MANO_EXT_BRIDGE',
        type: 'MANO_EXT_RESULT',
        version: EXT_VERSION,
        ...payloadObj
      },
      window.location.origin
    );
  }

  function enviarUmaVezRuntime(msg) {
    return new Promise(resolve => {
      if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
        resolve({ ok: false, noRuntime: true, error: MSG_REINSTALAR });
        return;
      }
      try {
        chrome.runtime.sendMessage(msg, resp => {
          const lastErr = chrome.runtime.lastError ? chrome.runtime.lastError.message : '';
          if (lastErr) {
            resolve({ ok: false, lastError: lastErr });
            return;
          }
          resolve(resp || { ok: false, error: 'Resposta vazia do serviço da extensão.' });
        });
      } catch (err) {
        resolve({ ok: false, lastError: err?.message || 'Exceção ao enviar mensagem.' });
      }
    });
  }

  async function tentarFallbackSession(msg) {
    try {
      const store = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.session : null;
      if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
        return null;
      }
      if (msg.type === 'MANO_BG_GET_PAYLOAD' || msg.type === 'MANO_BG_PING') {
        const res = await store.get(STORAGE_KEY);
        const atual = res ? res[STORAGE_KEY] : null;
        if (atual && (!atual.expira_em || Date.now() > Number(atual.expira_em))) {
          await store.remove(STORAGE_KEY).catch(() => {});
          return { ok: true, version: EXT_VERSION, payload: null, temDados: false, resumo: null };
        }
        return {
          ok: true,
          version: EXT_VERSION,
          payload: atual || null,
          temDados: Boolean(atual),
          resumo: criarResumo(atual)
        };
      }
      if (msg.type === 'MANO_BG_SET_PAYLOAD') {
        const limpo = sanitizarPayloadFallback(msg.payload);
        if (!limpo) {
          return { ok: false, error: 'Preencha ao menos CNS, Nome, CID-10 ou Observação antes de enviar para a extensão.' };
        }
        await store.set({ [STORAGE_KEY]: limpo });
        return { ok: true, temDados: true, resumo: criarResumo(limpo) };
      }
      if (msg.type === 'MANO_BG_CLEAR_PAYLOAD') {
        await store.remove(STORAGE_KEY);
        return { ok: true, temDados: false };
      }
      if (msg.type === 'REGULAAI_BG_SET_AMB_CNS' || msg.type === 'REGULAAI_BG_ABRIR_AMB_SISREG') {
        const raw = msg.payload || {};
        const cnsDig = String(raw.cns || raw.nu_cns || '').replace(/\D/g, '');
        if (!/^\d{15}$/.test(cnsDig)) {
          return { ok: false, error: 'Informe exatamente 15 dígitos numéricos do CNS para consultar AMB.' };
        }
        const now = Date.now();
        const patientIdNum = Number(raw.patient_id);
        const autoPesquisar = Boolean(raw.auto_pesquisar);
        const amb = {
          cns: cnsDig,
          nome_ref: limparStr(raw.nome_ref || raw.nome_paciente, 80),
          patient_id: Number.isInteger(patientIdNum) && patientIdNum > 0 ? patientIdNum : null,
          enviado_em: now,
          expira_em: now + PAYLOAD_TTL_MS,
          auto_pesquisar: autoPesquisar,
          auto_pesquisar_pendente: autoPesquisar,
          auto_pesquisar_token: autoPesquisar ? `${cnsDig}_${now}` : ''
        };
        await store.set({ [AMB_STORAGE_KEY]: amb });
        return {
          ok: true,
          version: EXT_VERSION,
          amb,
          aberto: false,
          modo: 'fallback_session'
        };
      }
      if (msg.type === 'REGULAAI_BG_CLEAR_AMB_CNS') {
        await store.remove(AMB_STORAGE_KEY);
        return { ok: true, amb: null };
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  async function enviarParaBackgroundComRetry(msg) {
    let resp = await enviarUmaVezRuntime(msg);
    const errTxt = String(resp && resp.lastError ? resp.lastError : '');
    const ehFalhaConexao = /receiving end does not exist|could not establish connection|context invalidated/i.test(errTxt);

    if (ehFalhaConexao) {
      await new Promise(r => setTimeout(r, 250));
      resp = await enviarUmaVezRuntime(msg);
    }

    if (resp && !resp.lastError && !resp.noRuntime) {
      return resp;
    }

    const fb = await tentarFallbackSession(msg);
    if (fb) return fb;

    return {
      ok: false,
      serviceWorkerOff: true,
      error: MSG_REINSTALAR
    };
  }

  async function consultarStatusInicial() {
    const resp = await enviarParaBackgroundComRetry({ type: 'MANO_BG_GET_PAYLOAD' });
    if (resp && resp.ok) {
      emitirReady(Boolean(resp.payload || resp.temDados), resp.resumo || null);
    }
  }

  if (!window.__manoBridgeListenerAtivo) {
    window.__manoBridgeListenerAtivo = true;
    window.addEventListener('message', event => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object' || msg.source !== 'MANO_PAGE') return;

      const requestId = msg.requestId || null;

      if (msg.type === 'MANO_EXT_PING') {
        void enviarParaBackgroundComRetry({ type: 'MANO_BG_GET_PAYLOAD' }).then(resp => {
          if (resp && resp.ok) {
            const temDados = Boolean(resp.payload || resp.temDados);
            const resumo = resp.resumo || null;
            emitirReady(temDados, resumo);
            postarResultado({ requestId, ok: true, temDados, resumo });
          } else {
            postarResultado({
              requestId,
              ok: false,
              serviceWorkerOff: Boolean(resp && resp.serviceWorkerOff),
              error: (resp && resp.error) || MSG_REINSTALAR
            });
          }
        });
        return;
      }

      if (msg.type === 'MANO_EXT_ENVIAR_PAYLOAD') {
        void enviarParaBackgroundComRetry({ type: 'MANO_BG_SET_PAYLOAD', payload: msg.payload }).then(resp => {
          postarResultado({
            requestId,
            ok: Boolean(resp && resp.ok),
            temDados: Boolean(resp && resp.ok),
            resumo: resp ? resp.resumo : null,
            serviceWorkerOff: Boolean(resp && resp.serviceWorkerOff),
            error: resp && !resp.ok ? (resp.error || MSG_REINSTALAR) : null
          });
        });
        return;
      }

      if (msg.type === 'MANO_EXT_LIMPAR_PAYLOAD') {
        void enviarParaBackgroundComRetry({ type: 'MANO_BG_CLEAR_PAYLOAD' }).then(resp => {
          postarResultado({
            requestId,
            ok: Boolean(resp && resp.ok),
            temDados: false,
            serviceWorkerOff: Boolean(resp && resp.serviceWorkerOff),
            error: resp && !resp.ok ? (resp.error || MSG_REINSTALAR) : null
          });
        });
        return;
      }

      if (msg.type === 'REGULAAI_EXT_ENVIAR_AMB_CNS') {
        void enviarParaBackgroundComRetry({ type: 'REGULAAI_BG_SET_AMB_CNS', payload: msg.payload }).then(resp => {
          postarResultado({
            requestId,
            ok: Boolean(resp && resp.ok),
            amb: resp ? resp.amb : null,
            serviceWorkerOff: Boolean(resp && resp.serviceWorkerOff),
            error: resp && !resp.ok ? (resp.error || MSG_REINSTALAR) : null
          });
        });
        return;
      }

      if (msg.type === 'REGULAAI_EXT_LIMPAR_AMB_CNS') {
        void enviarParaBackgroundComRetry({ type: 'REGULAAI_BG_CLEAR_AMB_CNS' }).then(resp => {
          postarResultado({
            requestId,
            ok: Boolean(resp && resp.ok),
            amb: null,
            serviceWorkerOff: Boolean(resp && resp.serviceWorkerOff),
            error: resp && !resp.ok ? (resp.error || MSG_REINSTALAR) : null
          });
        });
        return;
      }

      if (msg.type === 'REGULAAI_EXT_ABRIR_AMB_SISREG') {
        void enviarParaBackgroundComRetry({ type: 'REGULAAI_BG_ABRIR_AMB_SISREG', payload: msg.payload }).then(resp => {
          postarResultado({
            requestId,
            ok: Boolean(resp && resp.ok),
            amb: resp ? resp.amb : null,
            aberto: Boolean(resp && resp.aberto),
            modo: resp ? resp.modo : null,
            url: resp ? resp.url : null,
            serviceWorkerOff: Boolean(resp && resp.serviceWorkerOff),
            error: resp && !resp.ok ? (resp.error || MSG_REINSTALAR) : null
          });
        });
      }
    });
  }

  void consultarStatusInicial();
})();
