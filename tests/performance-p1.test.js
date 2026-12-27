const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('Performance P1: vercel.json configura cache imutavel somente para /vendor/pdfjs/*', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.ok(Array.isArray(cfg.crons) && cfg.crons.some(c => c.path === '/api/cron/limpeza'), 'cron de limpeza deve ser preservado');
  assert.ok(Array.isArray(cfg.headers), 'vercel.json deve definir headers');
  const pdfRule = cfg.headers.find(h => h.source === '/vendor/pdfjs/(.*)');
  assert.ok(pdfRule, 'Regra de cache para /vendor/pdfjs/(.*) ausente em vercel.json');
  const cc = (pdfRule.headers || []).find(h => String(h.key).toLowerCase() === 'cache-control');
  assert.equal(cc?.value, 'public, max-age=31536000, immutable');
});

test('Performance P1: server.js aplica immutable para /vendor/pdfjs/ e mantem no-cache nos demais estaticos', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.equal(serverSrc.includes("normPath.includes('/vendor/pdfjs/')"), true);
  assert.equal(serverSrc.includes("res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');"), true);
  assert.equal(serverSrc.includes("res.setHeader('Cache-Control', 'no-cache, must-revalidate');"), true);
});

test('Performance P1: index.html tem preconnect para Google Fonts e defer em todos os 14 scripts finais na mesma ordem', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.equal(html.includes('<link rel="preconnect" href="https://fonts.googleapis.com">'), true);
  assert.equal(html.includes('<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>'), true);

  const expectedSrcs = [
    'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.5.28/jspdf.plugin.autotable.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js',
    'https://cdn.jsdelivr.net/npm/sortablejs@1.15.2/Sortable.min.js',
    'exames-tubos.js?v=1.0',
    'historico.js?v=5.2',
    'dispositivos.js?v=5.5',
    'receitas-calculo.js?v=1.2',
    'webcam-scanner.js?v=3.1',
    'receitas-previa.js?v=3.3',
    'formularios-pec.js?v=2.8',
    'regulacao-sisreg.js?v=2.9',
    'app.js?v=9.14'
  ];

  let lastIdx = -1;
  for (const src of expectedSrcs) {
    const tag = `<script src="${src}" defer></script>`;
    const idx = html.indexOf(tag);
    assert.ok(idx > lastIdx, `Tag esperada não encontrada ou fora de ordem: ${tag}`);
    lastIdx = idx;
  }
});
