const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function carregarFuncoesBadges(bars, queues) {
  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const start = appSrc.indexOf('function contarAguardandoProfissionalFiltro(');
  const end = appSrc.indexOf('function updateBadges()', start);
  assert.ok(start >= 0 && end > start, 'Funções de badge de profissionais não encontradas em public/app.js');
  const code = appSrc.slice(start, end);

  const sandbox = {
    Array,
    String,
    SECTOR_CONFIG: {
      'Médico': { key: 'medico' },
      'Enfermagem': { key: 'enfermagem' },
      'Téc. Enfermagem': { key: 'tec_enfermagem' }
    },
    queues,
    document: {
      getElementById: (id) => bars[id] || null,
      createElement: () => ({ className: '', textContent: '', style: {}, title: '' })
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox;
}

function criarBtnMock(prof) {
  const badge = { className: 'prof-filter-badge', textContent: '0', style: { display: 'none' }, title: '' };
  return {
    getAttribute: (name) => (name === 'data-prof' ? prof : null),
    querySelector: (sel) => (sel === '.prof-filter-badge' ? badge : null),
    appendChild: () => {},
    _badge: badge
  };
}

test('CSS: define .prof-filter-badge discreto com cores das abas Medico, Enfermagem e Tec. Enfermagem', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.equal(html.includes('.prof-filter-badge'), true);
  assert.equal(html.includes('#filter-bar-medico { --prof-badge-bg: var(--orange); }'), true);
  assert.equal(html.includes('#filter-bar-enfermagem { --prof-badge-bg: var(--teal); }'), true);
  assert.equal(html.includes('#filter-bar-tec_enfermagem { --prof-badge-bg: #0097a7; }'), true);
});

test('Logica: conta somente aguardando, soma fila geral sem profissional e oculta quando zero', () => {
  const btnTodosMed = criarBtnMock('');
  const btnMedA = criarBtnMock('Dr. A');
  const btnMedB = criarBtnMock('Dra. B');
  const btnMedC = criarBtnMock('Dr. C');

  const btnTodosEnf = criarBtnMock('');
  const btnEnf1 = criarBtnMock('Enf. 1');

  const btnTodosTec = criarBtnMock('');
  const btnTec1 = criarBtnMock('Tec. 1');

  const bars = {
    'filter-bar-medico': { querySelectorAll: () => [btnTodosMed, btnMedA, btnMedB, btnMedC] },
    'filter-bar-enfermagem': { querySelectorAll: () => [btnTodosEnf, btnEnf1] },
    'filter-bar-tec_enfermagem': { querySelectorAll: () => [btnTodosTec, btnTec1] }
  };

  const queues = {
    'Médico': [
      { status: 'aguardando', profissional: 'Dr. A' },
      { status: 'aguardando', profissional: 'Dr. A' },
      { status: 'aguardando', profissional: 'Dra. B' },
      { status: 'aguardando', profissional: '' }, // fila geral entra em todos os filtros
      { status: 'chamado', profissional: 'Dr. A' },
      { status: 'atendido', profissional: 'Dr. A' },
      { status: 'desistencia', profissional: 'Dra. B' }
    ],
    'Enfermagem': [
      { status: 'aguardando', profissional: 'Enf. 1' }
    ],
    'Téc. Enfermagem': []
  };

  const ctx = carregarFuncoesBadges(bars, queues);
  ctx.atualizarBadgesProfissionaisFiltro();

  // Médico: 4 aguardando no total (2 Dr. A + 1 Dra. B + 1 geral)
  assert.equal(btnTodosMed._badge.textContent, '4');
  assert.equal(btnTodosMed._badge.style.display, 'inline-flex');
  assert.equal(btnMedA._badge.textContent, '3'); // 2 Dr. A + 1 geral
  assert.equal(btnMedA._badge.style.display, 'inline-flex');
  assert.equal(btnMedB._badge.textContent, '2'); // 1 Dra. B + 1 geral
  assert.equal(btnMedB._badge.style.display, 'inline-flex');
  assert.equal(btnMedC._badge.textContent, '1'); // apenas 1 geral
  assert.equal(btnMedC._badge.style.display, 'inline-flex');

  // Enfermagem: 1 aguardando
  assert.equal(btnTodosEnf._badge.textContent, '1');
  assert.equal(btnEnf1._badge.textContent, '1');
  assert.equal(btnEnf1._badge.style.display, 'inline-flex');

  // Téc. Enfermagem: 0 aguardando -> badge oculto
  assert.equal(btnTodosTec._badge.textContent, '0');
  assert.equal(btnTodosTec._badge.style.display, 'none');
  assert.equal(btnTec1._badge.textContent, '0');
  assert.equal(btnTec1._badge.style.display, 'none');
});

test('Integracao: updateBadges e aplicarProfissionaisDinamicosNoSistema atualizam os badges', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const qtdChamadas = (appSrc.match(/atualizarBadgesProfissionaisFiltro\(\);/g) || []).length;
  assert.ok(qtdChamadas >= 2, 'Esperado atualizarBadgesProfissionaisFiltro() em updateBadges e aplicarProfissionaisDinamicosNoSistema');
  assert.equal((appSrc.match(/class="prof-filter-badge"/g) || []).length >= 4, true);
});
