const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension', 'mano-sisreg-teste');

test('Extensão mínima Mano SISREG v0.2 (Manifest V3): permissões mínimas, escopo restrito e zero leitura/envio de dados', () => {
  const manifestPath = path.join(EXT_DIR, 'manifest.json');
  assert.equal(fs.existsSync(manifestPath), true);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '0.2.0');
  assert.deepEqual(manifest.host_permissions, ['https://sisregiii.saude.gov.br/*']);

  // Menor privilégio possível: sem cookies, sem storage, sem <all_urls>
  const perms = manifest.permissions || [];
  assert.equal(perms.includes('cookies'), false);
  assert.equal(perms.includes('storage'), false);
  assert.equal(perms.includes('webRequest'), false);
  assert.equal(perms.includes('<all_urls>'), false);
  assert.equal(perms.includes('activeTab'), true);
  assert.equal(perms.includes('scripting'), true);

  // Content script restrito ao SISREG III em todos os frames
  assert.equal(Array.isArray(manifest.content_scripts), true);
  assert.equal(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0].matches, ['https://sisregiii.saude.gov.br/*']);
  assert.equal(manifest.content_scripts[0].all_frames, true);

  for (const size of [16, 48, 128]) {
    const iconFile = path.join(EXT_DIR, 'icons', `icon${size}.png`);
    assert.equal(fs.existsSync(iconFile), true, `Faltando icon${size}.png`);
    assert.ok(fs.statSync(iconFile).size > 50);
  }

  for (const jsName of ['content.js', 'popup.js']) {
    const code = fs.readFileSync(path.join(EXT_DIR, jsName), 'utf8');
    new vm.Script(code, { filename: jsName });
    assert.equal(code.includes('.click('), false, `${jsName} não pode clicar em elementos`);
    assert.equal(code.includes('.submit('), false, `${jsName} não pode submeter formulários`);
    assert.equal(/\bfetch\s*\(/.test(code), false, `${jsName} não pode fazer requisições externas`);
    assert.equal(code.includes('XMLHttpRequest'), false, `${jsName} não pode usar XMLHttpRequest`);
    assert.equal(code.includes('.innerText'), false, `${jsName} não pode ler .innerText`);
    assert.equal(code.includes('btnEnviar'), false, `${jsName} nunca deve referenciar btnEnviar`);
  }

  const html = fs.readFileSync(path.join(EXT_DIR, 'popup.html'), 'utf8');
  assert.equal(html.includes('popup.js'), true);
  assert.equal(html.includes('btn-escrever-teste'), true);
  assert.equal(html.includes('btn-testar'), true);
  assert.equal(html.includes('btn-copiar'), true);
});

test('content.js escreve TESTE apenas em textarea[name="observacao"] na rota /cgi-bin/marcar e ignora outras telas', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');

  function montarSandbox({ host, pathname, hasObservacao }) {
    const eventos = [];
    const textareaMock = hasObservacao ? {
      tagName: 'TEXTAREA',
      disabled: false,
      readOnly: false,
      value: '',
      style: {},
      scrollCalled: false,
      scrollIntoView() { this.scrollCalled = true; },
      dispatchEvent(ev) { eventos.push(ev.type); }
    } : null;

    const win = {
      location: { host, pathname },
      name: 'f_principal',
      HTMLTextAreaElement: function () {},
      get top() { return {}; }
    };
    win.HTMLTextAreaElement.prototype = {};

    const doc = {
      readyState: 'complete',
      querySelector(sel) {
        if (sel === 'textarea[name="observacao"]') return textareaMock;
        return null;
      },
      querySelectorAll() { return []; }
    };

    const ctx = vm.createContext({
      window: win,
      document: doc,
      Set,
      Array,
      Boolean,
      String,
      Object,
      Event: class FakeEvent {
        constructor(type, opts) { this.type = type; this.opts = opts; }
      },
      chrome: undefined
    });

    vm.runInContext(code, ctx);
    return { win, textareaMock, eventos };
  }

  // 1) Tela errada (/cgi-bin/cadweb50) -> não faz nada e retorna found=false
  const cad = montarSandbox({ host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/cadweb50', hasObservacao: true });
  const resCad = cad.win.__manoTestarObservacaoSisreg();
  assert.equal(resCad.ok, false);
  assert.equal(resCad.found, false);
  assert.equal(cad.textareaMock.value, '');

  // 2) Formulário final (/cgi-bin/marcar) com textarea[name="observacao"] -> escreve "TESTE", dispara input/change e destaca em verde
  const marcar = montarSandbox({ host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/marcar', hasObservacao: true });
  const resMarcar = marcar.win.__manoTestarObservacaoSisreg();
  assert.equal(resMarcar.ok, true);
  assert.equal(resMarcar.found, true);
  assert.equal(resMarcar.written, 'TESTE');
  assert.equal(marcar.textareaMock.value, 'TESTE');
  assert.deepEqual(marcar.eventos, ['input', 'change']);
  assert.equal(marcar.textareaMock.style.outline, '3px solid #16a34a');
  assert.equal(marcar.textareaMock.scrollCalled, true);
});
