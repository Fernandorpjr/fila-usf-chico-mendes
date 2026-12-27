const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function carregarHelpersLazy(onAppend) {
  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const start = appSrc.indexOf('const LAZY_LIB_URLS = {');
  const end = appSrc.indexOf('window.garantirJsPdf = garantirJsPdf;', start);
  assert.ok(start >= 0 && end > start, 'Bloco lazy loader não encontrado em public/app.js');
  const code = appSrc.slice(start, end + 'window.garantirJsPdf = garantirJsPdf;'.length);

  const appended = [];
  const scriptsBySrc = new Map();
  const sandbox = {
    console: { warn: () => {}, log: () => {}, error: () => {} },
    Map,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
    showToast: () => {},
    document: {
      querySelector: (sel) => {
        const m = /script\[src="([^"]+)"\]/.exec(sel);
        return m ? (scriptsBySrc.get(m[1]) || null) : null;
      },
      createElement: () => ({
        src: '',
        async: false,
        dataset: {},
        onload: null,
        onerror: null,
        remove() {}
      }),
      head: {
        appendChild(el) {
          appended.push(el);
          scriptsBySrc.set(el.src, el);
          if (typeof onAppend === 'function') onAppend(el, sandbox);
        }
      }
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { sandbox, appended };
}

test('Performance P2: index.html não carrega Chart.js, jsPDF nem autotable na abertura inicial', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.equal(html.includes('chart.umd.min.js'), false);
  assert.equal(html.includes('jspdf.umd.min.js'), false);
  assert.equal(html.includes('jspdf.plugin.autotable.min.js'), false);
});

test('Performance P2: garantirChartJs e garantirJsPdf carregam sob demanda, deduplicam e fazem retry apos erro', async () => {
  // 1) Sucesso + deduplicação + ordem jspdf -> autotable
  const { sandbox, appended } = carregarHelpersLazy((el, win) => {
    setImmediate(() => {
      if (el.src.includes('chart.umd.min.js')) {
        win.Chart = function Chart() {};
        el.onload();
      } else if (el.src.includes('jspdf.umd.min.js')) {
        win.jspdf = { jsPDF: { API: {} } };
        el.onload();
      } else if (el.src.includes('autotable')) {
        win.jspdf.jsPDF.API.autoTable = function () {};
        el.onload();
      }
    });
  });

  const [c1, c2] = await Promise.all([sandbox.garantirChartJs(), sandbox.garantirChartJs()]);
  assert.equal(c1, true);
  assert.equal(c2, true);
  assert.equal(appended.filter(s => s.src.includes('chart.umd.min.js')).length, 1);

  const okPdf = await sandbox.garantirJsPdf();
  assert.equal(okPdf, true);
  const pdfUrls = appended.filter(s => s.src.includes('jspdf')).map(s => s.src);
  assert.equal(pdfUrls.length, 2);
  assert.equal(pdfUrls[0].includes('jspdf.umd.min.js'), true);
  assert.equal(pdfUrls[1].includes('autotable'), true);

  // 2) Erro seguido de retry
  let tentativas = 0;
  const retryCtx = carregarHelpersLazy((el, win) => {
    tentativas += 1;
    setImmediate(() => {
      if (tentativas === 1) {
        el.onerror();
      } else {
        win.Chart = function Chart() {};
        el.onload();
      }
    });
  });
  const falha = await retryCtx.sandbox.garantirChartJs();
  assert.equal(falha, false);
  const sucessoRetry = await retryCtx.sandbox.garantirChartJs();
  assert.equal(sucessoRetry, true);
  assert.equal(tentativas, 2);
});

test('Performance P2: modulos chamam garantirChartJs e garantirJsPdf nos pontos de grafico e PDF', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const histSrc = fs.readFileSync(path.join(ROOT, 'public', 'historico.js'), 'utf8');
  const dispSrc = fs.readFileSync(path.join(ROOT, 'public', 'dispositivos.js'), 'utf8');
  const regSrc = fs.readFileSync(path.join(ROOT, 'public', 'regulacao-sisreg.js'), 'utf8');

  assert.equal((appSrc.match(/await garantirJsPdf\(\)/g) || []).length, 5, 'Os 5 fluxos de PDF em app.js devem aguardar garantirJsPdf()');
  assert.equal(histSrc.includes('await window.garantirChartJs()'), true);
  assert.equal(histSrc.includes('await window.garantirJsPdf()'), true);
  assert.equal(dispSrc.includes('await window.garantirJsPdf()'), true);
  assert.equal(regSrc.includes('await window.garantirJsPdf()'), true);
});
