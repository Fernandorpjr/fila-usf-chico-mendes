// Popup do RegulaAí · SISREG III (v1.8.1)
// Lê o payload temporário em RAM (chrome.storage.session), detecta a tela atual
// do SISREG III e preenche visivelmente apenas os campos da tela aberta.
const SISREG_ORIGIN_PREFIX = 'https://sisregiii.saude.gov.br/';
const TELAS_PREENCHIVEIS = new Set(['cadweb_busca', 'marcar_passo1', 'marcar_procedimentos', 'marcar_final', 'consulta_amb']);
const TELAS_AVANCO_PERMITIDO = new Set(['cadweb_busca', 'cadweb_confirmacao', 'marcar_passo1', 'marcar_procedimentos', 'consulta_amb']);
const TELAS_VOLTAR_PERMITIDO = new Set(['cadweb_confirmacao', 'marcar_passo1', 'marcar_procedimentos', 'marcar_final', 'marcar_resumo']);
const ROTULOS_TELA = {
  login: '🔐 Tela de Login (preenchimento manual obrigatório)',
  moldura_sisreg: '🧭 SISREG conectado (entre em Marcação / Cadastro para preencher)',
  avisos: '📢 Tela de Avisos do SISREG',
  cadweb_busca: '🪪 Busca do Paciente (CADWEB)',
  cadweb_confirmacao: '👤 Confirmação do Paciente (CADWEB)',
  marcar_passo1: '📋 Solicitação — Passo 1 (CID-10 e Solicitante)',
  marcar_procedimentos: '☑️ Seleção de Exames / Procedimentos (Passo 2)',
  marcar_resumo: '📄 Resumo da Solicitação',
  marcar_final: '📝 Formulário Final (Data desejada, Caráter, CRM e Observação)',
  consulta_amb: '🔎 Consulta AMB (Gerenciador de Solicitações)',
  sisreg_outra: '🌐 Outra tela do SISREG III'
};

let _ultimoDiagnostico = null;
let _tabIdAtual = null;
let _payloadAtivo = null;
let _ambAtivo = null;
let _telaPrincipal = null;
let _statusBairroAtual = null;
let _ultimoExamesPopupKey = '';

function definirFeedback(texto, isErro = false) {
  const el = document.getElementById('feedback');
  if (!el) return;
  el.className = isErro ? 'feedback erro' : 'feedback';
  el.textContent = texto || '';
}

function definirCardTela(classeExtra, texto) {
  const box = document.getElementById('status-box');
  if (!box) return;
  const parent = box.parentElement;
  if (parent) parent.className = `card ${classeExtra || ''}`.trim();
  box.textContent = texto;
}

function atualizarBoxPasso2() {
  const box = document.getElementById('passo2-exames-box');
  const txt = document.getElementById('popup-exames-passo2');
  if (!box) return;
  const ehPasso2 = _telaPrincipal === 'marcar_procedimentos';
  box.hidden = !ehPasso2;
  if (ehPasso2 && txt) {
    const p = _payloadAtivo;
    const chaveEx = p ? `${p.patient_id || ''}|${p.enviado_em || ''}|${p.procedimento_nome || ''}` : '__vazio__';
    if (_ultimoExamesPopupKey !== chaveEx) {
      _ultimoExamesPopupKey = chaveEx;
      txt.value = (p && p.procedimento_nome) || '';
    }
  }
}

function obterCnsAmbPopup() {
  const cnsAmb = String(_ambAtivo?.cns || '').replace(/\D/g, '');
  if (/^\d{15}$/.test(cnsAmb)) return cnsAmb;
  const cnsMain = String(_payloadAtivo?.nu_cns || '').replace(/\D/g, '');
  if (/^\d{15}$/.test(cnsMain)) return cnsMain;
  const cpfMain = String(_payloadAtivo?.cpf || '').replace(/\D/g, '');
  if (/^\d{15}$/.test(cpfMain)) return cpfMain;
  return '';
}

function atualizarBotaoPreencher() {
  const btn = document.getElementById('btn-preencher');
  if (btn) {
    const txtPasso2 = String(document.getElementById('popup-exames-passo2')?.value || '').trim();
    const temPasso2 = _telaPrincipal === 'marcar_procedimentos' && Boolean(txtPasso2 || _payloadAtivo?.procedimento_nome);
    const temAmb = _telaPrincipal === 'consulta_amb' && Boolean(obterCnsAmbPopup());
    const pode = Boolean(_tabIdAtual && TELAS_PREENCHIVEIS.has(_telaPrincipal) && (_telaPrincipal === 'consulta_amb' ? temAmb : (_payloadAtivo || temPasso2)));
    btn.disabled = !pode;
  }
  atualizarBotaoAvancar();
}

function atualizarBotaoVoltar(podeAvancarTela) {
  const btnVoltar = document.getElementById('btn-voltar');
  const podeVoltar = Boolean(_tabIdAtual && TELAS_VOLTAR_PERMITIDO.has(_telaPrincipal));
  if (btnVoltar) {
    btnVoltar.hidden = !podeVoltar;
    btnVoltar.disabled = !podeVoltar;
    btnVoltar.className = `btn-back${!podeAvancarTela ? ' span-2' : ''}`;
  }
  return podeVoltar;
}

function atualizarBotaoAvancar() {
  const navRow = document.getElementById('popup-nav-row');
  const btnAv = document.getElementById('btn-avancar');
  const btnAvLbl = document.getElementById('btn-avancar-lbl');
  const travaEl = document.getElementById('popup-trava-final');
  const ehFinal = _telaPrincipal === 'marcar_final' || _telaPrincipal === 'marcar_resumo';
  if (travaEl) {
    travaEl.hidden = !ehFinal;
  }

  const podeAvancarTela = Boolean(_tabIdAtual && TELAS_AVANCO_PERMITIDO.has(_telaPrincipal));
  const podeVoltar = atualizarBotaoVoltar(podeAvancarTela);

  if (navRow) {
    navRow.hidden = !podeVoltar && !podeAvancarTela;
  }

  if (!btnAv) return;
  if (!podeAvancarTela) {
    btnAv.hidden = true;
    btnAv.disabled = true;
    return;
  }
  btnAv.hidden = false;
  btnAv.className = `btn-next${!podeVoltar ? ' span-2' : ''}`;
  const bairroBloqueado = _telaPrincipal === 'cadweb_confirmacao' &&
    (_statusBairroAtual === 'fora_area' || _statusBairroAtual === 'vazio');
  btnAv.disabled = bairroBloqueado;
  const rotulos = {
    cadweb_busca: 'Pesquisar',
    cadweb_confirmacao: bairroBloqueado ? 'Bairro fora da área' : 'Continuar',
    marcar_passo1: 'Avançar (OK)',
    marcar_procedimentos: 'Avançar para Final',
    consulta_amb: 'Pesquisar no SISREG'
  };
  const txt = rotulos[_telaPrincipal] || 'Passar de Fase';
  if (btnAvLbl) btnAvLbl.textContent = txt;
}

async function lerPayloadFallbackPopup() {
  try {
    const store = chrome?.storage?.session;
    if (!store || typeof store.get !== 'function') return null;
    const res = await store.get('mano_payload_ativo');
    const atual = res ? res.mano_payload_ativo : null;
    if (!atual) return null;
    if (!atual.expira_em || Date.now() > Number(atual.expira_em)) {
      await store.remove('mano_payload_ativo').catch(() => {});
      return null;
    }
    return atual;
  } catch {
    return null;
  }
}

async function lerAmbFallbackPopup() {
  try {
    const store = chrome?.storage?.session;
    if (!store || typeof store.get !== 'function') return null;
    const res = await store.get('regulaai_amb_cns_ativo');
    const atual = res ? res.regulaai_amb_cns_ativo : null;
    if (!atual) return null;
    if (!atual.expira_em || Date.now() > Number(atual.expira_em)) {
      await store.remove('regulaai_amb_cns_ativo').catch(() => {});
      return null;
    }
    return atual;
  } catch {
    return null;
  }
}

function carregarConsultaAmbMemoria() {
  return new Promise(resolve => {
    if (!chrome?.runtime?.sendMessage) {
      void lerAmbFallbackPopup().then(a => {
        _ambAtivo = a || null;
        if (_payloadAtivo === null && _ambAtivo) renderizarCardPayload(null);
        resolve(_ambAtivo);
      });
      return;
    }
    chrome.runtime.sendMessage({ type: 'REGULAAI_BG_GET_AMB_CNS' }, resp => {
      const lastErr = chrome.runtime.lastError;
      if (lastErr || !resp) {
        void lerAmbFallbackPopup().then(a => {
          _ambAtivo = a || null;
          if (_payloadAtivo === null && _ambAtivo) renderizarCardPayload(null);
          resolve(_ambAtivo);
        });
        return;
      }
      _ambAtivo = resp.ok && resp.amb ? resp.amb : null;
      if (_payloadAtivo === null && _ambAtivo) renderizarCardPayload(null);
      resolve(_ambAtivo);
    });
  });
}

function renderizarCardPayload(payload) {
  const card = document.getElementById('payload-card');
  const texto = document.getElementById('payload-texto');
  const meta = document.getElementById('payload-meta');
  const btnLimpar = document.getElementById('btn-limpar-memoria');

  _payloadAtivo = payload || null;

  if (_payloadAtivo) {
    if (card) card.className = 'card status-ok';
    const nome = _payloadAtivo.nome_paciente || '(Sem nome)';
    const cnsDig = String(_payloadAtivo.nu_cns || '').replace(/\D/g, '');
    const cpfDig = String(_payloadAtivo.cpf || '').replace(/\D/g, '');
    const cns15 = cnsDig.length === 15 ? cnsDig : (cpfDig.length === 15 ? cpfDig : '');
    const cpf11 = cpfDig.length === 11 ? cpfDig : (cnsDig.length === 11 ? cnsDig : '');
    const docsPartes = [];
    if (cns15) docsPartes.push(`CNS ${cns15}`);
    if (cpf11) docsPartes.push(`CPF ${cpf11}`);
    if (!docsPartes.length && (cnsDig || cpfDig)) docsPartes.push(`Doc ${cnsDig || cpfDig}`);
    const docTxt = docsPartes.length ? docsPartes.join(' · ') : 'Sem CPF/CNS';
    const paTxt = _payloadAtivo.pa ? ` · PA ${ _payloadAtivo.pa }` : '';
    const procBruto = String(_payloadAtivo.procedimento_nome || '').trim();
    const procTxt = procBruto
      ? ` · Proc. ${procBruto.length > 45 ? procBruto.slice(0, 45) + '...' : procBruto}`
      : '';
    const medTxt = _payloadAtivo.nomeprofsol ? ` · Méd. ${ _payloadAtivo.nomeprofsol }` : '';
    const cid = _payloadAtivo.cid10 ? ` · CID ${ _payloadAtivo.cid10 }` : '';
    if (texto) texto.textContent = `${nome} (${docTxt}${paTxt}${procTxt}${medTxt}${cid})`;
    const hora = _payloadAtivo.enviado_em
      ? new Date(_payloadAtivo.enviado_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      : '';
    if (meta) meta.textContent = hora ? `Na memória RAM desde ${hora} (expira em 30 min)` : 'Pronto para preencher';
    if (btnLimpar) btnLimpar.hidden = false;
  } else if (_ambAtivo && _ambAtivo.cns) {
    if (card) card.className = 'card status-ok';
    const refTxt = _ambAtivo.nome_ref ? ` · ${_ambAtivo.nome_ref}` : '';
    if (texto) texto.textContent = `Consulta AMB — CNS ${_ambAtivo.cns}${refTxt}`;
    const hora = _ambAtivo.enviado_em
      ? new Date(_ambAtivo.enviado_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      : '';
    if (meta) meta.textContent = hora ? `CNS na memória RAM desde ${hora} (expira em 30 min)` : 'Pronto para consultar AMB';
    if (btnLimpar) btnLimpar.hidden = false;
  } else {
    if (card) card.className = 'card status-warn';
    if (texto) texto.textContent = 'Nenhum paciente carregado na memória.';
    if (meta) meta.textContent = 'Abra /admin/mano (ou /admin/regulaai), escolha um encaminhamento ou CNS AMB e envie para a extensão.';
    if (btnLimpar) btnLimpar.hidden = true;
  }

  atualizarBotaoPreencher();
}

function carregarPayloadMemoria() {
  return new Promise(resolve => {
    if (!chrome?.runtime?.sendMessage) {
      void lerPayloadFallbackPopup().then(p => {
        renderizarCardPayload(p);
        resolve(_payloadAtivo);
      });
      return;
    }
    chrome.runtime.sendMessage({ type: 'MANO_BG_GET_PAYLOAD' }, resp => {
      const lastErr = chrome.runtime.lastError;
      if (lastErr || !resp) {
        void lerPayloadFallbackPopup().then(p => {
          renderizarCardPayload(p);
          resolve(_payloadAtivo);
        });
        return;
      }
      renderizarCardPayload(resp.ok && resp.payload ? resp.payload : null);
      resolve(_payloadAtivo);
    });
  });
}

function escolherTelaPrincipal(frames) {
  const fPrincipal = frames.find(f => f.frameName === 'f_principal');
  if (fPrincipal && fPrincipal.telaDetectada) return fPrincipal.telaDetectada;
  const preenchivel = frames.find(f => TELAS_PREENCHIVEIS.has(f.telaDetectada));
  if (preenchivel) return preenchivel.telaDetectada;
  const naoBarra = frames.find(f => f.pathname && !f.pathname.includes('barra-brasil'));
  return (naoBarra && naoBarra.telaDetectada) || 'sisreg_outra';
}

function isUrlPainelMano(urlStr) {
  try {
    const u = new URL(String(urlStr || ''));
    const h = u.hostname.toLowerCase();
    const hostOk = h === 'fila-usf-chico-mendes.vercel.app' ||
      (h.startsWith('fila-usf-chico-mendes-') && h.endsWith('.vercel.app')) ||
      h === 'localhost' ||
      h === '127.0.0.1';
    return hostOk && (
      u.pathname === '/' ||
      u.pathname === '/index.html' ||
      u.pathname.startsWith('/admin/mano') ||
      u.pathname.startsWith('/admin/regulaai')
    );
  } catch {
    return false;
  }
}

async function inspecionarTabSisreg() {
  const btnCopiar = document.getElementById('btn-copiar');
  if (btnCopiar) btnCopiar.disabled = true;
  definirFeedback('');
  _ultimoDiagnostico = null;
  _tabIdAtual = null;
  _telaPrincipal = null;
  _statusBairroAtual = null;
  atualizarBotaoPreencher();

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    const url = tab && tab.url ? String(tab.url) : '';

    if (!tab || !url.startsWith(SISREG_ORIGIN_PREFIX)) {
      if (tab && isUrlPainelMano(url)) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['mano-bridge.js']
          });
          definirCardTela(
            'status-ok',
            '✅ Conectado ao painel /admin/mano! Agora clique em "🚀 Enviar para Extensão SISREG" na página.'
          );
          definirFeedback('Ponte com /admin/mano reconectada.');
        } catch (errBridge) {
          definirCardTela(
            'status-warn',
            `Não foi possível reconectar ao /admin/mano (${errBridge?.message || 'atualize a página'}).`
          );
        }
        return;
      }
      definirCardTela(
        'status-warn',
        'Abra a aba do SISREG III (https://sisregiii.saude.gov.br/) ou o painel /admin/mano e clique aqui de novo.'
      );
      return;
    }

    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: ['content.js']
    });

    const execResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => (typeof window.__manoColetarDiagnosticoSisreg === 'function'
        ? window.__manoColetarDiagnosticoSisreg()
        : null)
    });

    const frames = (execResults || []).map(r => r && r.result).filter(r => r && r.ok);
    if (frames.length === 0) {
      definirCardTela('status-err', 'Conectou à aba do SISREG, mas nenhum frame respondeu.');
      return;
    }

    _tabIdAtual = tab.id;
    _telaPrincipal = escolherTelaPrincipal(frames);
    _ultimoDiagnostico = {
      extensao: 'regulaai-sisreg',
      versao: '1.8.1',
      coletadoEm: new Date().toISOString(),
      telaPrincipal: _telaPrincipal,
      totalFrames: frames.length,
      frames
    };
    if (btnCopiar) btnCopiar.disabled = false;

    const fPrincipalBairro = frames.find(f => f.frameName === 'f_principal') ||
      frames.find(f => f.telaDetectada === 'cadweb_confirmacao');
    _statusBairroAtual = fPrincipalBairro?.verificacaoBairro?.status || null;

    atualizarBoxPasso2();
    const rotulo = ROTULOS_TELA[_telaPrincipal] || _telaPrincipal;
    if (TELAS_PREENCHIVEIS.has(_telaPrincipal)) {
      const temTxtPasso2 = Boolean(String(document.getElementById('popup-exames-passo2')?.value || '').trim());
      const temAmb = Boolean(obterCnsAmbPopup());
      const pronto = _telaPrincipal === 'consulta_amb'
        ? temAmb
        : (_payloadAtivo || (_telaPrincipal === 'marcar_procedimentos' && temTxtPasso2));
      const msgSemDados = _telaPrincipal === 'consulta_amb'
        ? 'Envie um CNS de 15 dígitos pela aba Consultar AMB do RegulaAí.'
        : (_telaPrincipal === 'marcar_procedimentos'
            ? 'Digite/cole os exames abaixo ou envie pelo /admin/mano.'
            : 'Envie os dados pelo /admin/mano primeiro.');
      definirCardTela(
        'status-ok',
        `${rotulo}. ${pronto ? 'Clique no botão verde abaixo para preencher.' : msgSemDados}`
      );
    } else if (_telaPrincipal === 'login') {
      definirCardTela('status-warn', rotulo);
    } else if (_telaPrincipal === 'cadweb_confirmacao') {
      const fPrincipal = frames.find(f => f.frameName === 'f_principal') ||
        frames.find(f => f.telaDetectada === 'cadweb_confirmacao');
      const vb = fPrincipal ? fPrincipal.verificacaoBairro : null;
      if (vb && vb.status === 'permitido') {
        definirCardTela(
          'status-ok',
          `✅ Bairro correto (${vb.bairroPermitido}) — Área da USF Chico Mendes (Areias, Estância e Caçote). Pode continuar no SISREG.`
        );
      } else if (vb && vb.status === 'fora_area') {
        definirCardTela(
          'status-err',
          '⛔ BAIRRO FORA DA ÁREA! Somente Areias, Estância ou Caçote podem ser regulados pela USF Chico Mendes, senão a regulação volta. Clique em Editar no SISREG.'
        );
      } else if (vb && vb.status === 'vazio') {
        definirCardTela(
          'status-err',
          '⛔ BAIRRO EM BRANCO no cadastro! Somente Areias, Estância ou Caçote podem ser regulados. Clique em Editar no SISREG.'
        );
      } else {
        definirCardTela(
          'status-warn',
          '⚠️ Confirmação do Paciente (CADWEB): confira se o bairro é Areias, Estância ou Caçote (outros bairros voltam da regulação).'
        );
      }
    } else {
      definirCardTela('', `${rotulo}. Avance até Busca (CADWEB), Solicitação Passo 1 ou Formulário Final para preencher.`);
    }

    atualizarBotaoPreencher();
  } catch (err) {
    definirCardTela('status-err', `Erro ao ler aba do SISREG: ${err?.message || 'erro desconhecido'}`);
  }
}

async function executarPreenchimentoTela() {
  const txtPasso2 = String(document.getElementById('popup-exames-passo2')?.value || '').trim();
  const payload = _telaPrincipal === 'consulta_amb'
    ? (obterCnsAmbPopup() ? { cns: obterCnsAmbPopup(), nome_ref: _ambAtivo?.nome_ref || _payloadAtivo?.nome_paciente || '' } : null)
    : (_telaPrincipal === 'marcar_procedimentos'
        ? {
            ...(_payloadAtivo || {}),
            procedimento_nome: txtPasso2 || _payloadAtivo?.procedimento_nome || ''
          }
        : _payloadAtivo);

  if (!_tabIdAtual || !payload) return;
  definirFeedback('Preenchendo tela...');

  try {
    await chrome.scripting.executeScript({
      target: { tabId: _tabIdAtual, allFrames: true },
      files: ['content.js']
    });

    const execResults = await chrome.scripting.executeScript({
      target: { tabId: _tabIdAtual, allFrames: true },
      func: dados => (typeof window.__manoPreencherTelaSisreg === 'function'
        ? window.__manoPreencherTelaSisreg(dados)
        : null),
      args: [payload]
    });

    const resultados = (execResults || []).map(r => r && r.result).filter(Boolean);
    const sucesso = resultados.find(r => r.ok && Array.isArray(r.preenchidos) && r.preenchidos.length > 0);
    const avisos = resultados.flatMap(r => Array.isArray(r.avisos) ? r.avisos : []);

    if (sucesso) {
      const listaCampos = sucesso.preenchidos.join(', ');
      const extraAviso = avisos.length > 0 ? ` (${avisos.join('; ')})` : '';
      definirFeedback(
        `✅ Preenchido (${listaCampos}). Confira os dados na tela e clique manualmente no botão do SISREG.${extraAviso}`
      );
      return;
    }

    const erroMsg = avisos.length > 0 ? avisos.join('; ') : 'Nenhum campo preenchível encontrado nesta tela para os dados enviados.';
    definirFeedback(`⚠️ ${erroMsg}`, true);
  } catch (err) {
    definirFeedback(`Falha ao preencher: ${err?.message || 'erro desconhecido'}`, true);
  }
}

async function executarAvancoFase() {
  if (!_tabIdAtual || !TELAS_AVANCO_PERMITIDO.has(_telaPrincipal)) {
    definirFeedback('🔒 A última fase é bloqueada: confira e finalize manualmente no SISREG.', true);
    return;
  }
  definirFeedback('Avançando fase...');
  try {
    await chrome.scripting.executeScript({
      target: { tabId: _tabIdAtual, allFrames: true },
      files: ['content.js']
    });
    const execResults = await chrome.scripting.executeScript({
      target: { tabId: _tabIdAtual, allFrames: true },
      func: () => (typeof window.__manoAvancarFaseSisreg === 'function'
        ? window.__manoAvancarFaseSisreg()
        : null)
    });
    const resultados = (execResults || []).map(r => r && r.result).filter(Boolean);
    const sucesso = resultados.find(r => r.ok);
    if (sucesso) {
      definirFeedback(`➡️ Fase avançada (${sucesso.acao || 'Continuar'}). Aguarde carregar a próxima tela.`);
      return;
    }
    const bloq = resultados.find(r => r.motivo);
    definirFeedback(`⚠️ ${bloq ? bloq.motivo : 'Não foi possível avançar nesta tela.'}`, true);
  } catch (err) {
    definirFeedback(`Falha ao passar de fase: ${err?.message || 'erro desconhecido'}`, true);
  }
}

async function executarVoltarFase() {
  if (!_tabIdAtual || !TELAS_VOLTAR_PERMITIDO.has(_telaPrincipal)) {
    definirFeedback('Voltar etapa não está disponível nesta tela.', true);
    return;
  }
  definirFeedback('Voltando etapa...');
  try {
    await chrome.scripting.executeScript({
      target: { tabId: _tabIdAtual, allFrames: true },
      files: ['content.js']
    });
    const execResults = await chrome.scripting.executeScript({
      target: { tabId: _tabIdAtual, allFrames: true },
      func: () => (typeof window.__manoVoltarFaseSisreg === 'function'
        ? window.__manoVoltarFaseSisreg()
        : null)
    });
    const resultados = (execResults || []).map(r => r && r.result).filter(Boolean);
    const sucesso = resultados.find(r => r.ok);
    if (sucesso) {
      definirFeedback(`Voltando (${sucesso.acao || 'Voltar'}). Aguarde carregar a tela anterior.`);
      return;
    }
    const bloq = resultados.find(r => r.motivo);
    definirFeedback(bloq ? bloq.motivo : 'Botão Voltar não encontrado nesta tela.', true);
  } catch (err) {
    definirFeedback(`Falha ao voltar etapa: ${err?.message || 'erro desconhecido'}`, true);
  }
}

async function limparMemoriaExtensao() {
  const limparSession = async () => {
    try {
      await chrome?.storage?.session?.remove('mano_payload_ativo');
      await chrome?.storage?.session?.remove('regulaai_amb_cns_ativo');
    } catch {}
  };
  chrome.runtime.sendMessage({ type: 'MANO_BG_CLEAR_PAYLOAD' }, () => {
    const err1 = chrome.runtime.lastError;
    chrome.runtime.sendMessage({ type: 'REGULAAI_BG_CLEAR_AMB_CNS' }, async () => {
      if (err1 || chrome.runtime.lastError) {
        await limparSession();
      }
      _ambAtivo = null;
      await carregarPayloadMemoria();
      definirFeedback('🧹 Memória da extensão limpa.');
    });
  });
}

async function copiarDiagnostico() {
  if (!_ultimoDiagnostico) return;
  try {
    await navigator.clipboard.writeText(JSON.stringify(_ultimoDiagnostico, null, 2));
    definirFeedback('✅ Diagnóstico técnico copiado (sem nenhum dado de paciente).');
  } catch {
    definirFeedback('Não foi possível copiar automaticamente.', true);
  }
}

function renderizarMonitorSisregPopup(monitor) {
  const el = document.getElementById('popup-sisreg-monitor');
  if (!el) return;
  const m = monitor && typeof monitor === 'object' ? monitor : null;
  if (m && m.alterado) {
    el.style.color = '#92400e';
    const det = Array.isArray(m.camposAusentes) && m.camposAusentes.length > 0
      ? ` (${m.camposAusentes.join(', ')})`
      : '';
    el.textContent = `⚠️ Possível atualização detectada no SISREG${det}`;
    return;
  }
  el.style.color = '#14532d';
  const ref = (m && (m.dataAvisoSisreg || m.docModificado)) || '';
  el.textContent = ref
    ? `🟢 SISREG III: Compatível · Último aviso/ref.: ${ref}`
    : '🟢 SISREG III: Compatível';
}

function carregarMonitorSisregPopup() {
  return new Promise(resolve => {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        chrome.runtime.sendMessage({ type: 'REGULAAI_BG_SISREG_MONITOR_GET' }, resp => {
          if (!chrome.runtime.lastError && resp && resp.ok) {
            renderizarMonitorSisregPopup(resp.monitor);
          } else {
            renderizarMonitorSisregPopup(null);
          }
          resolve();
        });
        return;
      }
    } catch {}
    renderizarMonitorSisregPopup(null);
    resolve();
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  document.getElementById('btn-preencher')?.addEventListener('click', executarPreenchimentoTela);
  document.getElementById('btn-voltar')?.addEventListener('click', executarVoltarFase);
  document.getElementById('btn-avancar')?.addEventListener('click', executarAvancoFase);
  document.getElementById('btn-testar')?.addEventListener('click', async () => {
    await carregarPayloadMemoria();
    await carregarConsultaAmbMemoria();
    await carregarMonitorSisregPopup();
    await inspecionarTabSisreg();
  });
  document.getElementById('btn-limpar-memoria')?.addEventListener('click', limparMemoriaExtensao);
  document.getElementById('btn-copiar')?.addEventListener('click', copiarDiagnostico);
  document.getElementById('popup-exames-passo2')?.addEventListener('input', atualizarBotaoPreencher);

  await carregarPayloadMemoria();
  await carregarConsultaAmbMemoria();
  await carregarMonitorSisregPopup();
  await inspecionarTabSisreg();
});
