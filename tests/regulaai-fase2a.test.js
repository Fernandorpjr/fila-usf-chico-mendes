const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension', 'mano-sisreg-teste');

test('RegulaAí Fase 2A: extensao v1.7.7 com identidade RegulaAí e diagnostico de tabelas sem PII', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  const bg = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');
  const content = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');
  const bridge = fs.readFileSync(path.join(EXT_DIR, 'mano-bridge.js'), 'utf8');
  const popupHtml = fs.readFileSync(path.join(EXT_DIR, 'popup.html'), 'utf8');
  const popupJs = fs.readFileSync(path.join(EXT_DIR, 'popup.js'), 'utf8');

  assert.equal(manifest.version, '1.7.7');
  assert.equal(manifest.name.includes('RegulaAí'), true);
  assert.equal(bg.includes("const EXT_VERSION = '1.7.7'"), true);
  assert.equal(content.includes("const MANO_EXT_VERSION = '1.7.7'"), true);
  assert.equal(content.includes("hdrName.textContent = 'RegulaAí SISREG'"), true);
  assert.equal(bridge.includes("const EXT_VERSION = '1.7.7'"), true);
  assert.equal(popupHtml.includes('RegulaAí · SISREG III'), true);
  assert.equal(popupHtml.includes('v1.7.7'), true);
  assert.equal(popupJs.includes("versao: '1.7.7'"), true);

  // Coleta estrutural de tabelas lê apenas <th>, nunca <td>
  const idxTab = content.indexOf('const estruturaTabelas =');
  assert.ok(idxTab > 0, 'estruturaTabelas deve existir no diagnóstico do content.js');
  const sliceTab = content.slice(idxTab, idxTab + 600);
  assert.equal(sliceTab.includes("querySelectorAll('th')"), true);
  assert.equal(sliceTab.includes("querySelectorAll('td')"), false);
});

test('RegulaAí Fase 2A: sanitizarConsultaAmb exige exatamente 15 digitos de CNS (rejeita CPF)', () => {
  const bgCode = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');
  const sandbox = {
    Date,
    Math,
    Number,
    String,
    Boolean,
    Promise,
    console,
    chrome: undefined
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(bgCode, sandbox);

  const ok = sandbox.__regulaAiSanitizarAmb({ cns: '7000 0000 0000 001', nome_ref: 'Paciente Teste', patient_id: 12 });
  assert.equal(ok.cns, '700000000000001');
  assert.equal(ok.patient_id, 12);

  // Rejeita CPF (11 dígitos), string curta e vazio
  assert.equal(sandbox.__regulaAiSanitizarAmb({ cns: '123.456.789-01' }), null);
  assert.equal(sandbox.__regulaAiSanitizarAmb({ cns: '12345' }), null);
  assert.equal(sandbox.__regulaAiSanitizarAmb({ cns: '' }), null);
});

test('RegulaAí Fase 2A: aba Consultar AMB (somente CNS, sem WhatsApp) e atalho na ficha', () => {
  const html = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'mano.js'), 'utf8');

  for (const id of [
    'regulaai-mode-tabs',
    'tab-modo-solicitar',
    'tab-modo-amb',
    'regulaai-solicitar-view',
    'regulaai-amb-panel',
    'amb-cns-input',
    'amb-cns-status',
    'btn-amb-copiar-cns',
    'btn-amb-enviar-ext',
    'amb-busca-lista',
    'amb-lista-cns',
    'btn-abrir-amb-cns'
  ]) {
    assert.equal(html.includes(`id="${id}"`), true, `ID ausente na UI AMB: ${id}`);
  }

  // Sem botão/envio de WhatsApp conforme decisão do usuário
  assert.equal(/whatsapp/i.test(html), false, 'RegulaAí AMB não deve incluir aviso via WhatsApp');
  assert.equal(js.includes('REGULAAI_EXT_ENVIAR_AMB_CNS'), true);
});
