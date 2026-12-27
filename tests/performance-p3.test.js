const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function carregarHelpersLazy(onAppend) {
  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const start = appSrc.indexOf('const LAZY_LIB_URLS = {');
  const endToken = 'window.garantirQrCode = garantirQrCode;';
  const end = appSrc.indexOf(endToken, start);
  assert.ok(start >= 0 && end > start, 'Bloco lazy loader com garantirQrCode não encontrado em public/app.js');
  const code = appSrc.slice(start, end + endToken.length);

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

test('Performance P3: SortableJS hospedado localmente com cache imutavel em vercel.json e server.js', () => {
  const sortablePath = path.join(ROOT, 'public', 'vendor', 'sortable', 'Sortable.min.js');
  assert.equal(fs.existsSync(sortablePath), true, 'Sortable.min.js local não encontrado');
  assert.ok(fs.statSync(sortablePath).size > 30 * 1024, 'Sortable.min.js parece truncado');

  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const rule = (cfg.headers || []).find(h => h.source === '/vendor/sortable/(.*)');
  assert.ok(rule, 'Regra de cache para /vendor/sortable/(.*) ausente em vercel.json');
  const cc = (rule.headers || []).find(h => String(h.key).toLowerCase() === 'cache-control');
  assert.equal(cc?.value, 'public, max-age=31536000, immutable');

  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.equal(serverSrc.includes("normPath.includes('/vendor/sortable/')"), true);
});

test('Performance P3: index.html nao possui scripts de CDN externa na abertura inicial', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.equal(/<script[^>]+src="https?:\/\//i.test(html), false, 'index.html não deve ter <script src="https://...">');
  assert.equal(html.includes('<script src="/vendor/sortable/Sortable.min.js" defer></script>'), true);
  assert.equal(html.includes('qrcode.min.js'), false);
});

test('Performance P3: garantirQrCode carrega sob demanda, deduplica e faz retry apos erro', async () => {
  const { sandbox, appended } = carregarHelpersLazy((el, win) => {
    setImmediate(() => {
      if (el.src.includes('qrcode.min.js')) {
        win.QRCode = function QRCode() {};
        el.onload();
      }
    });
  });

  const [r1, r2] = await Promise.all([sandbox.garantirQrCode(), sandbox.garantirQrCode()]);
  assert.equal(r1, true);
  assert.equal(r2, true);
  assert.equal(appended.filter(s => s.src.includes('qrcode.min.js')).length, 1);

  let tentativas = 0;
  const retryCtx = carregarHelpersLazy((el, win) => {
    tentativas += 1;
    setImmediate(() => {
      if (tentativas === 1) el.onerror();
      else {
        win.QRCode = function QRCode() {};
        el.onload();
      }
    });
  });
  assert.equal(await retryCtx.sandbox.garantirQrCode(), false);
  assert.equal(await retryCtx.sandbox.garantirQrCode(), true);
  assert.equal(tentativas, 2);

  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const wcSrc = fs.readFileSync(path.join(ROOT, 'public', 'webcam-scanner.js'), 'utf8');
  assert.equal(appSrc.includes('garantirQrCode().then(() => renderizarQr())'), true);
  assert.equal(wcSrc.includes('await window.garantirQrCode()'), true);
});
