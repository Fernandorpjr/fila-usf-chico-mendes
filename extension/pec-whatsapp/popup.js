// Popup do coletor estrutural PEC → Fila & WhatsApp (v0.1.0)
// Somente leitura em https://esus.recife.pe.gov.br/* — zero dados de pacientes.
const PEC_ORIGIN_PREFIX = 'https://esus.recife.pe.gov.br/';
const PEC_WA_VERSION = '0.1.0';

let _ultimoJsonTexto = '';

function definirStatus(texto, tipo) {
  const el = document.getElementById('status-msg');
  if (!el) return;
  el.textContent = texto;
  el.className = tipo === 'ok' ? 'ok' : (tipo === 'err' ? 'err' : '');
}

function escolherTelaPrincipal(frames) {
  const lista = Array.isArray(frames) ? frames : [];
  const prioridade = ['agenda', 'atendimento', 'login', 'pec_outra'];
  for (const tela of prioridade) {
    if (lista.some(f => f && f.telaDetectada === tela)) return tela;
  }
  return 'pec_outra';
}

async function coletarViaScripting(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    files: ['content.js']
  });
  const res = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => (typeof window.__pecWaColetarDiagnostico === 'function' ? window.__pecWaColetarDiagnostico() : null)
  });
  return (Array.isArray(res) ? res : [])
    .map(item => item && item.result)
    .filter(Boolean);
}

function coletarViaMensagem(tabId) {
  return new Promise(resolve => {
    try {
      chrome.tabs.sendMessage(tabId, { type: 'PEC_WA_PING_DIAGNOSTICO' }, resp => {
        if (chrome.runtime.lastError || !resp) {
          resolve([]);
          return;
        }
        resolve([resp]);
      });
    } catch (_) {
      resolve([]);
    }
  });
}

async function executarColeta() {
  const btnColetar = document.getElementById('btn-coletar');
  const btnCopiar = document.getElementById('btn-copiar');
  const preview = document.getElementById('json-preview');
  if (btnColetar) btnColetar.disabled = true;
  if (btnCopiar) btnCopiar.disabled = true;
  definirStatus('Coletando estrutura da página (somente leitura)...', '');

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = Array.isArray(tabs) ? tabs[0] : null;
    if (!tab || !tab.id || !String(tab.url || '').startsWith(PEC_ORIGIN_PREFIX)) {
      definirStatus('Abra uma aba do e-SUS PEC (esus.recife.pe.gov.br) antes de coletar.', 'err');
      return;
    }

    let frames = [];
    try {
      frames = await coletarViaScripting(tab.id);
    } catch (_) {
      frames = [];
    }
    if (!frames.length) {
      frames = await coletarViaMensagem(tab.id);
    }
    if (!frames.length) {
      definirStatus('Não foi possível ler a aba. Recarregue o PEC (F5) e tente novamente.', 'err');
      return;
    }

    const telaPrincipal = escolherTelaPrincipal(frames);
    const diag = {
      extensao: 'pec-whatsapp',
      versao: PEC_WA_VERSION,
      coletadoEm: new Date().toISOString(),
      telaPrincipal,
      totalFrames: frames.length,
      frames
    };

    _ultimoJsonTexto = JSON.stringify(diag, null, 2);
    if (preview) {
      preview.hidden = false;
      preview.textContent = _ultimoJsonTexto;
    }
    if (btnCopiar) btnCopiar.disabled = false;
    definirStatus(`✅ Estrutura coletada (${telaPrincipal}, ${frames.length} frame(s)). Clique em Copiar JSON.`, 'ok');
  } catch (_) {
    definirStatus('Falha inesperada ao coletar estrutura. Tente novamente.', 'err');
  } finally {
    if (btnColetar) btnColetar.disabled = false;
  }
}

async function copiarJson() {
  if (!_ultimoJsonTexto) return;
  try {
    await navigator.clipboard.writeText(_ultimoJsonTexto);
    definirStatus('✅ JSON copiado! Agora cole aqui no chat.', 'ok');
  } catch (_) {
    definirStatus('Não foi possível copiar automaticamente. Selecione o texto abaixo e use Ctrl+C.', 'err');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const btnColetar = document.getElementById('btn-coletar');
  const btnCopiar = document.getElementById('btn-copiar');
  if (btnColetar) btnColetar.addEventListener('click', () => { void executarColeta(); });
  if (btnCopiar) btnCopiar.addEventListener('click', () => { void copiarJson(); });
});
