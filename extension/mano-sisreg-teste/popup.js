// Popup da extensão de teste v0.2 — inspeciona estrutura e testa escrita segura em observacao.
const SISREG_ORIGIN_PREFIX = 'https://sisregiii.saude.gov.br/';
let _ultimoDiagnostico = null;
let _tabIdAtual = null;

function definirStatus(classe, texto) {
  const box = document.getElementById('status-box');
  if (!box) return;
  box.className = `card ${classe}`;
  box.textContent = texto;
}

function definirDicaObs(texto) {
  const el = document.getElementById('obs-hint');
  if (!el) return;
  if (!texto) {
    el.style.display = 'none';
    el.textContent = '';
    return;
  }
  el.style.display = 'block';
  el.textContent = texto;
}

function temCampoObservacao(framesInfo) {
  return (framesInfo || []).some(fr => {
    if (fr.pathname !== '/cgi-bin/marcar') return false;
    return Array.isArray(fr.estruturaCampos) &&
      fr.estruturaCampos.some(c => c.tag === 'textarea' && c.name === 'observacao');
  });
}

function atualizarMetricas(framesInfo) {
  const metricsBox = document.getElementById('metrics-box');
  if (!metricsBox) return;

  const totais = framesInfo.reduce((acc, fr) => {
    const c = fr.counts || {};
    acc.forms += Number(c.forms || 0);
    acc.campos += Number(c.inputsVisiveis || 0) + Number(c.selects || 0) + Number(c.textareas || 0);
    acc.botoes += Number(c.buttons || 0);
    return acc;
  }, { forms: 0, campos: 0, botoes: 0 });

  document.getElementById('m-frames').textContent = String(framesInfo.length);
  document.getElementById('m-forms').textContent = String(totais.forms);
  document.getElementById('m-campos').textContent = String(totais.campos);
  document.getElementById('m-botoes').textContent = String(totais.botoes);
  metricsBox.style.display = 'grid';
}

async function inspecionarTabSisreg() {
  const btnCopiar = document.getElementById('btn-copiar');
  const btnEscrever = document.getElementById('btn-escrever-teste');
  const feedback = document.getElementById('copy-feedback');
  if (feedback) feedback.textContent = '';
  if (btnCopiar) btnCopiar.disabled = true;
  if (btnEscrever) btnEscrever.disabled = true;
  definirDicaObs('');
  _ultimoDiagnostico = null;
  _tabIdAtual = null;

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    const url = tab && tab.url ? String(tab.url) : '';

    if (!tab || !url.startsWith(SISREG_ORIGIN_PREFIX)) {
      document.getElementById('metrics-box').style.display = 'none';
      definirStatus(
        'status-warn',
        'Abra primeiro a aba do SISREG III (https://sisregiii.saude.gov.br/), faça login normalmente e clique aqui de novo.'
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

    const frames = (execResults || [])
      .map(r => r && r.result)
      .filter(r => r && r.ok);

    if (frames.length === 0) {
      definirStatus('status-err', 'Conectou à aba do SISREG, mas nenhum frame respondeu ao teste.');
      return;
    }

    _tabIdAtual = tab.id;
    atualizarMetricas(frames);
    _ultimoDiagnostico = {
      extensao: 'mano-sisreg-teste',
      versao: '0.2.0',
      coletadoEm: new Date().toISOString(),
      totalFrames: frames.length,
      frames
    };

    if (btnCopiar) btnCopiar.disabled = false;

    const prontoParaObservacao = temCampoObservacao(frames);
    if (btnEscrever) btnEscrever.disabled = !prontoParaObservacao;

    if (prontoParaObservacao) {
      definirStatus(
        'status-ok',
        '✅ Formulário final detectado! Clique em "Escrever TESTE em Observação" abaixo.'
      );
      definirDicaObs('Campo observacao encontrado em /cgi-bin/marcar (frame f_principal). Nenhum botão será clicado.');
    } else {
      definirStatus(
        'status-ok',
        '✅ Extensão conectada ao SISREG III!'
      );
      definirDicaObs('Para habilitar o botão verde, avance no SISREG até a tela final da solicitação (onde aparece a caixa Observação) e clique em "Testar novamente".');
    }
  } catch (err) {
    definirStatus(
      'status-err',
      `Erro ao testar conexão com a aba do SISREG: ${err?.message || 'erro desconhecido'}`
    );
  }
}

async function executarTesteObservacao() {
  const feedback = document.getElementById('copy-feedback');
  if (feedback) feedback.textContent = '';
  if (!_tabIdAtual) return;

  try {
    await chrome.scripting.executeScript({
      target: { tabId: _tabIdAtual, allFrames: true },
      files: ['content.js']
    });

    const execResults = await chrome.scripting.executeScript({
      target: { tabId: _tabIdAtual, allFrames: true },
      func: () => (typeof window.__manoTestarObservacaoSisreg === 'function'
        ? window.__manoTestarObservacaoSisreg()
        : null)
    });

    const resultados = (execResults || []).map(r => r && r.result).filter(Boolean);
    const sucesso = resultados.find(r => r.ok);
    if (sucesso) {
      definirStatus(
        'status-ok',
        '✅ "TESTE" escrito no campo Observação (nenhum botão foi clicado). Confira na tela e feche sem enviar.'
      );
      if (feedback) feedback.textContent = 'Teste concluído com segurança.';
      return;
    }

    const erro = resultados.find(r => r.found && r.error);
    if (erro) {
      definirStatus('status-err', `⚠️ ${erro.error}`);
      return;
    }

    definirStatus(
      'status-warn',
      'Campo Observação não encontrado nesta tela. Avance até o formulário final (/cgi-bin/marcar) e teste de novo.'
    );
  } catch (err) {
    definirStatus(
      'status-err',
      `Falha ao escrever no campo Observação: ${err?.message || 'erro desconhecido'}`
    );
  }
}

async function copiarDiagnostico() {
  const feedback = document.getElementById('copy-feedback');
  if (!_ultimoDiagnostico) return;
  try {
    await navigator.clipboard.writeText(JSON.stringify(_ultimoDiagnostico, null, 2));
    if (feedback) feedback.textContent = '✅ Diagnóstico copiado (sem nenhum dado de paciente).';
  } catch {
    if (feedback) feedback.textContent = 'Não foi possível copiar automaticamente.';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const btnEscrever = document.getElementById('btn-escrever-teste');
  const btnTestar = document.getElementById('btn-testar');
  const btnCopiar = document.getElementById('btn-copiar');
  if (btnEscrever) btnEscrever.addEventListener('click', executarTesteObservacao);
  if (btnTestar) btnTestar.addEventListener('click', inspecionarTabSisreg);
  if (btnCopiar) btnCopiar.addEventListener('click', copiarDiagnostico);
  void inspecionarTabSisreg();
});
