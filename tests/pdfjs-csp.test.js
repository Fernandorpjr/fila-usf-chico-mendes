const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildCspHeader } = require('../lib/seguranca');

const ROOT = path.resolve(__dirname, '..');

test('CSP: inclui worker-src self sem relaxar connect-src nem script-src com blob:', () => {
  const csp = buildCspHeader();
  assert.equal(csp.includes("worker-src 'self'"), true, 'CSP deve declarar worker-src \'self\'');
  assert.equal(/connect-src 'self'(?!\s+https?:\/\/cdnjs)/.test(csp), true, 'connect-src não deve liberar cdnjs');
  const scriptSrc = csp.split(';').map(s => s.trim()).find(s => s.startsWith('script-src ')) || '';
  assert.equal(scriptSrc.includes('blob:'), false, 'script-src não deve permitir blob:');
});

test('Mano PDF.js: hospeda pdf.min.js e pdf.worker.min.js localmente em /vendor/pdfjs/', () => {
  const pdfJsPath = path.join(ROOT, 'public', 'vendor', 'pdfjs', 'pdf.min.js');
  const workerPath = path.join(ROOT, 'public', 'vendor', 'pdfjs', 'pdf.worker.min.js');
  assert.equal(fs.existsSync(pdfJsPath), true, 'pdf.min.js local não encontrado');
  assert.equal(fs.existsSync(workerPath), true, 'pdf.worker.min.js local não encontrado');
  assert.ok(fs.statSync(pdfJsPath).size > 100 * 1024, 'pdf.min.js parece truncado');
  assert.ok(fs.statSync(workerPath).size > 100 * 1024, 'pdf.worker.min.js parece truncado');

  const manoHtml = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'index.html'), 'utf8');
  const manoJs = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'mano.js'), 'utf8');
  assert.equal(manoHtml.includes('/vendor/pdfjs/pdf.min.js'), true);
  assert.equal(manoHtml.includes('cdnjs.cloudflare.com/ajax/libs/pdf.js'), false);
  assert.equal(manoJs.includes("'/vendor/pdfjs/pdf.worker.min.js'"), true);
  assert.equal(manoJs.includes('cdnjs.cloudflare.com/ajax/libs/pdf.js'), false);
});
