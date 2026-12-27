const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const regulacaoPath = path.join(ROOT, 'public', 'regulacao-sisreg.js');
const appPath = path.join(ROOT, 'public', 'app.js');

function criarSandboxRegulacao(autenticadoInicial) {
  const fetchCalls = [];
  const noop = () => {};
  const makeEl = () => ({
    innerHTML: '',
    textContent: '',
    value: '',
    dataset: {},
    style: {},
    hidden: false,
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    addEventListener: noop,
    removeEventListener: noop,
    setAttribute: noop,
    getAttribute: () => null,
    appendChild: noop,
    querySelector: () => null,
    querySelectorAll: () => []
  });

  const documentStub = {
    getElementById: () => makeEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => makeEl(),
    addEventListener: noop,
    body: makeEl(),
    documentElement: makeEl()
  };

  const sandbox = {
    console: { log: noop, warn: noop, error: noop },
    isGateAuthenticated: autenticadoInicial,
    API_URL: '/api',
    document: documentStub,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: {},
    location: { hostname: 'fila-usf-chico-mendes.vercel.app', origin: 'https://fila-usf-chico-mendes.vercel.app', pathname: '/' },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    Date,
    Intl,
    Math,
    RegExp,
    JSON,
    Promise,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Error,
    TextDecoder,
    fetch: async (url) => {
      fetchCalls.push(String(url));
      if (String(url).includes('/sisreg/catalogo')) {
        return { ok: true, json: async () => ({ versao: 'teste', procedimentos: [], total: 0 }) };
      }
      return { ok: true, json: async () => [] };
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  const src = fs.readFileSync(regulacaoPath, 'utf8');
  vm.runInContext(src, sandbox, { filename: 'public/regulacao-sisreg.js' });
  return { sandbox, fetchCalls };
}

test('SISREG startup: não dispara fetch antes do login (evita 401)', async () => {
  const { sandbox, fetchCalls } = criarSandboxRegulacao(false);

  sandbox.window.initCopilotoRegulacao();
  const cat = await sandbox.window.garantirCatalogoSisregCarregado();
  await sandbox.window.carregarDevolucoesSisreg();

  assert.equal(fetchCalls.length, 0, `Não deveria chamar fetch sem login, mas chamou: ${fetchCalls.join(', ')}`);
  assert.equal(Array.isArray(cat.procedimentos) ? cat.procedimentos.length : cat.procedimentos?.length, 0);
  assert.equal(JSON.stringify(cat.procedimentos), '[]');
});

test('SISREG startup: carrega catálogo e devoluções após login', async () => {
  const { sandbox, fetchCalls } = criarSandboxRegulacao(true);

  await sandbox.window.garantirCatalogoSisregCarregado();
  await sandbox.window.carregarDevolucoesSisreg();

  assert.equal(fetchCalls.some(u => u.includes('/sisreg/catalogo')), true);
  assert.equal(fetchCalls.some(u => u.includes('/sisreg/devolucoes?status=todas')), true);
});

test('app.js: aciona carregamento SISREG em iniciarCarregamentoAutenticado e protege initSectors', () => {
  const appSrc = fs.readFileSync(appPath, 'utf8');

  const fnStart = appSrc.indexOf('function iniciarCarregamentoAutenticado()');
  assert.ok(fnStart >= 0, 'iniciarCarregamentoAutenticado não encontrada');
  const fnBlock = appSrc.slice(fnStart, fnStart + 1600);
  assert.equal(fnBlock.includes('garantirCatalogoSisregCarregado()'), true);
  assert.equal(fnBlock.includes('carregarDevolucoesSisreg()'), true);

  assert.equal(
    appSrc.includes("if (isGateAuthenticated && typeof carregarDevolucoesSisreg === 'function')"),
    true,
    'initSectors deve verificar isGateAuthenticated antes de chamar carregarDevolucoesSisreg'
  );
});
