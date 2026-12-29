const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension', 'pec-whatsapp');
const CONTENT_JS = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');
const POPUP_JS = fs.readFileSync(path.join(EXT_DIR, 'popup.js'), 'utf8');
const POPUP_HTML = fs.readFileSync(path.join(EXT_DIR, 'popup.html'), 'utf8');

function criarElMock(tag, opts = {}) {
  const attrs = { ...(opts.attrs || {}) };
  if (opts.id) attrs.id = opts.id;
  if (opts.name) attrs.name = opts.name;
  if (opts.type) attrs.type = opts.type;
  if (opts.className) attrs.class = opts.className;

  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    id: opts.id || attrs.id || '',
    name: opts.name || attrs.name || '',
    type: opts.type || attrs.type || '',
    className: opts.className || attrs.class || '',
    value: opts.value !== undefined ? String(opts.value) : '',
    _textContent: opts.textContent !== undefined ? String(opts.textContent) : '',
    get textContent() {
      if (this._textContent) return this._textContent;
      return (this.children || []).map(c => c.textContent || '').join(' ').trim();
    },
    set textContent(v) {
      this._textContent = v !== undefined ? String(v) : '';
    },
    disabled: Boolean(opts.disabled),
    readOnly: Boolean(opts.readOnly),
    hidden: Boolean(opts.hidden),
    style: { ...(opts.style || {}) },
    children: [],
    parentElement: null,
    parentNode: null,
    _events: {},
    addEventListener(ev, fn) {
      if (!this._events[ev]) this._events[ev] = [];
      this._events[ev].push(fn);
    },
    remove() {
      if (this.parentNode && Array.isArray(this.parentNode.children)) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
      }
    },
    appendChild(child) {
      if (!child) return child;
      child.parentElement = this;
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    getAttribute(k) {
      if (k === 'class') return this.className || null;
      return Object.prototype.hasOwnProperty.call(attrs, k) ? String(attrs[k]) : null;
    },
    closest(sel) {
      let cur = this;
      const tokens = String(sel || '').split(',').map(s => s.trim()).filter(Boolean);
      while (cur) {
        if (tokens.some(t => casaSeletor(cur, t))) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const tokens = String(sel || '').split(',').map(s => s.trim()).filter(Boolean);
      const visitar = node => {
        for (const ch of node.children || []) {
          if (tokens.some(t => casaSeletor(ch, t))) out.push(ch);
          visitar(ch);
        }
      };
      visitar(this);
      return out;
    }
  };
  return el;
}

function casaSeletor(node, rawSel) {
  const s = String(rawSel || '').trim();
  if (!s || !node) return false;
  if (s === '[class]') return Boolean(node.className);
  if (s === '[data-testid]') return Boolean(node.getAttribute('data-testid'));
  if (s === '[data-cy]') return Boolean(node.getAttribute('data-cy'));
  if (s === 'tbody tr') return node.tagName === 'TR' && node.parentElement && node.parentElement.tagName === 'TBODY';
  if (s === 'dialog[open]') return node.tagName === 'DIALOG' && node.getAttribute('open') !== null;

  const mAttr = s.match(/^([a-z0-9]+)?\[([a-z-]+)(?:(\*)?="([^"]+)")?\]$/i);
  if (mAttr) {
    const [, tag, attr, isContains, val] = mAttr;
    if (tag && node.tagName !== tag.toUpperCase()) return false;
    const got = node.getAttribute(attr);
    if (got === null) return false;
    if (val === undefined) return true;
    return isContains ? String(got).toLowerCase().includes(val.toLowerCase()) : String(got) === val;
  }
  if (s.startsWith('.')) {
    return String(node.className || '').split(/\s+/).includes(s.slice(1));
  }
  return node.tagName === s.toUpperCase();
}

function criarContextoPec(pathname, montarDom) {
  const body = criarElMock('body');
  montarDom(body);
  const document = {
    body,
    readyState: 'complete',
    createElement: tag => criarElMock(tag),
    getElementById(id) {
      const find = node => {
        for (const ch of node.children || []) {
          if (ch.id === id) return ch;
          const sub = find(ch);
          if (sub) return sub;
        }
        return null;
      };
      return find(body);
    },
    querySelector: sel => body.querySelector(sel),
    querySelectorAll: sel => body.querySelectorAll(sel)
  };
  const window = {
    location: { host: 'esus.recife.pe.gov.br', pathname },
    name: '',
    addEventListener() {}
  };
  window.top = window;

  const sandbox = {
    window,
    document,
    Array, Object, String, Number, Boolean, RegExp, Set, Date, JSON,
    console,
    chrome: undefined
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(CONTENT_JS, sandbox);
  return window;
}

test('Extensão PEC → Fila & WhatsApp v0.1.2: permissões mínimas e trava estática de privacidade', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '0.1.2');
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting']);
  assert.deepEqual(manifest.host_permissions, ['https://esus.recife.pe.gov.br/*']);
  assert.equal(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0].matches, ['https://esus.recife.pe.gov.br/*']);
  assert.equal(manifest.content_scripts[0].all_frames, true);

  for (const [nome, src] of [['content.js', CONTENT_JS], ['popup.js', POPUP_JS]]) {
    assert.equal(/\.click\s*\(/.test(src), false, `${nome} não pode ter .click(`);
    assert.equal(/\.submit\s*\(/.test(src), false, `${nome} não pode ter .submit(`);
    assert.equal(/\.innerText\b/.test(src), false, `${nome} não pode usar .innerText`);
    assert.equal(/\bfetch\s*\(/.test(src), false, `${nome} não pode fazer fetch(`);
    assert.equal(/XMLHttpRequest/.test(src), false, `${nome} não pode usar XMLHttpRequest`);
    assert.equal(/localStorage|storage\.local/.test(src), false, `${nome} não pode usar storage persistente`);
  }
  assert.equal(POPUP_HTML.includes('v0.1.2'), true);
  assert.equal(POPUP_HTML.includes('Zero dados de pacientes'), true);
  const contentSemComentarios = CONTENT_JS.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/\.value\b/.test(contentSemComentarios), false, 'content.js não pode ler .value');
});

test('Extensão PEC → Fila & WhatsApp v0.1.0: coleta estrutura de /agenda/:num/:num com modal sem vazar PII', () => {
  const PII_NOME = 'MARIA APARECIDA DA SILVA';
  const PII_TEL = '(81) 98765-4321';
  const PII_CNS = '700501575645750';
  const PII_CPF = '123.456.789-01';
  const PII_OBS = 'Paciente com dor torácica há 3 dias';

  const win = criarContextoPec('/agenda/733631/29122026', body => {
    const tbl = criarElMock('table', { className: 'agenda-table', attrs: { 'data-testid': 'agenda-listagem' } });
    const thead = criarElMock('thead');
    const trH = criarElMock('tr');
    trH.appendChild(criarElMock('th', { textContent: 'Horário' }));
    trH.appendChild(criarElMock('th', { textContent: 'Cidadão' }));
    trH.appendChild(criarElMock('th', { textContent: 'Telefone' }));
    thead.appendChild(trH);
    const tbody = criarElMock('tbody');
    const trD = criarElMock('tr', { className: 'agenda-slot-row', attrs: { 'data-testid': 'agenda-item-1234' } });
    trD.appendChild(criarElMock('td', { textContent: '08:30' }));
    trD.appendChild(criarElMock('td', { textContent: PII_NOME }));
    trD.appendChild(criarElMock('td', { textContent: PII_TEL }));
    tbody.appendChild(trD);
    tbl.appendChild(thead);
    tbl.appendChild(tbody);
    body.appendChild(tbl);

    const dlg = criarElMock('div', {
      className: 'MuiDialog-root modal-agendamento',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'data-testid': 'modal-agendamento' }
    });
    dlg.appendChild(criarElMock('h2', { textContent: `Agendamento ${PII_TEL}` }));
    const lblTel = criarElMock('label', { textContent: 'Telefone', attrs: { for: 'campo-tel' } });
    const inpTel = criarElMock('input', {
      id: 'campo-tel',
      name: 'telefone',
      type: 'text',
      value: PII_TEL,
      attrs: { placeholder: '(81) 99999-0000', 'data-testid': 'input-telefone' }
    });
    const inpCns = criarElMock('input', {
      id: 'campo-cns',
      name: 'cns',
      type: 'text',
      value: PII_CNS,
      attrs: { 'aria-label': 'Cartão SUS' }
    });
    const inpCpf = criarElMock('input', {
      id: 'campo-cpf',
      name: 'cpf',
      type: 'text',
      value: PII_CPF
    });
    const taObs = criarElMock('textarea', {
      id: 'campo-obs',
      name: 'observacao',
      value: PII_OBS,
      attrs: { placeholder: 'Observações' }
    });
    const btnSalvar = criarElMock('button', {
      textContent: 'Agendar',
      attrs: { 'data-testid': 'btn-confirmar-agendamento' }
    });
    const btnNomeLongo = criarElMock('button', {
      textContent: `${PII_NOME} ${PII_CPF}`,
      attrs: { 'aria-label': 'Detalhes do agendamento' }
    });
    dlg.appendChild(lblTel);
    dlg.appendChild(inpTel);
    dlg.appendChild(inpCns);
    dlg.appendChild(inpCpf);
    dlg.appendChild(taObs);
    dlg.appendChild(btnSalvar);
    dlg.appendChild(btnNomeLongo);
    body.appendChild(dlg);
  });

  const diag = win.__pecWaColetarDiagnostico();
  assert.equal(diag.ok, true);
  assert.equal(diag.telaDetectada, 'agenda');
  assert.equal(diag.rotaPadrao, '/agenda/:num/:num');
  assert.equal(diag.counts.dialogs, 1);
  assert.equal(diag.estruturaModais.length, 1);
  assert.equal(diag.estruturaModais[0].dataTestId, 'modal-agendamento');
  assert.ok(diag.estruturaCampos.some(c => c.dataTestId === 'input-telefone' && c.inDialog === true && c.labelTexto === 'Telefone'));
  assert.ok(diag.estruturaAgenda.testIdsAgenda.includes('agenda-listagem'));
  assert.ok(diag.estruturaAgenda.headersTabela.includes('Horário'));
  assert.equal(diag.estruturaAgenda.amostraEstruturaItem.dataTestId, 'agenda-item-1234');
  assert.ok(diag.estruturaBotoes.some(b => b.textoCurto === 'Agendar' && b.inDialog === true));

  const json = JSON.stringify(diag);
  assert.equal(json.includes(PII_NOME), false);
  assert.equal(json.includes(PII_TEL), false);
  assert.equal(json.includes(PII_CNS), false);
  assert.equal(json.includes(PII_CPF), false);
  assert.equal(json.includes(PII_OBS), false);
  assert.equal(json.includes('733631'), false);
  assert.equal(json.includes('29122026'), false);
});

test('Extensão PEC → Fila & WhatsApp v0.1.0: tela /login retorna listas vazias e nunca expõe senha', () => {
  const win = criarContextoPec('/login', body => {
    body.appendChild(criarElMock('input', { id: 'usuario', name: 'usuario', type: 'text', value: 'operador.teste' }));
    body.appendChild(criarElMock('input', { id: 'senha', name: 'senha', type: 'password', value: 'Segredo@123' }));
    body.appendChild(criarElMock('button', { textContent: 'Entrar' }));
  });
  const diag = win.__pecWaColetarDiagnostico();
  assert.equal(diag.ok, true);
  assert.equal(diag.telaDetectada, 'login');
  assert.equal(diag.estruturaCampos.length, 0);
  assert.equal(diag.estruturaBotoes.length, 0);
  assert.equal(diag.estruturaModais.length, 0);
  assert.equal(diag.estruturaAgenda, null);
  const json = JSON.stringify(diag);
  assert.equal(json.includes('operador.teste'), false);
  assert.equal(json.includes('Segredo@123'), false);
});

test('Extensão PEC → Fila & WhatsApp v0.1.1: login real com type=text/name=password é bloqueado e popper detecta flags booleanas sem PII', () => {
  // 1) Login real do e-SUS PEC Recife usa type="text" em name="password" + LoginForm.access-button
  const winLogin = criarContextoPec('/', body => {
    body.appendChild(criarElMock('input', { name: 'username', type: 'text', value: 'user.pec' }));
    body.appendChild(criarElMock('input', { name: 'password', type: 'text', value: 'SenhaPEC99' }));
    body.appendChild(criarElMock('button', { type: 'submit', attrs: { 'data-testid': 'LoginForm.access-button' } }));
  });
  const dLogin = winLogin.__pecWaColetarDiagnostico();
  assert.equal(dLogin.telaDetectada, 'login');
  assert.equal(dLogin.estruturaCampos.length, 0);
  assert.equal(JSON.stringify(dLogin).includes('SenhaPEC99'), false);

  // 2) Agenda com Barra Brasil + ContainerAgendamentoConsulta.container + popper aberto
  const PII_TEL = '(81) 98888-7777';
  const PII_NOME = 'JOAO PEDRO TESTE';
  const winAg = criarContextoPec('/agenda/733631/29122026', body => {
    const bb = criarElMock('ul', { className: 'lista-barra-brasil' });
    bb.appendChild(criarElMock('li', { className: 'list-item', textContent: 'Barra Brasil' }));
    body.appendChild(bb);

    const card = criarElMock('div', {
      className: 'rbc-event-content',
      attrs: { 'data-testid': 'ContainerAgendamentoConsulta.container' }
    });
    card.appendChild(criarElMock('span', { textContent: `09:15 ${PII_NOME}` }));
    body.appendChild(card);

    const popper = criarElMock('div', {
      className: 'popper-detalhes',
      attrs: { 'data-popper-placement': 'bottom' }
    });
    popper.appendChild(criarElMock('div', { textContent: `${PII_NOME} · ${PII_TEL} · 29/12/2026 09:15` }));
    body.appendChild(popper);

    const toolbarData = criarElMock('div', { attrs: { 'data-testid': 'AgendaToolbar.data' } });
    toolbarData.appendChild(criarElMock('span', { textContent: '29/12/2026' }));
    body.appendChild(toolbarData);

    const lotPai = criarElMock('div', { attrs: { 'data-testid': 'Lotacao.Wrapper' } });
    lotPai.appendChild(criarElMock('input', { attrs: { 'data-testid': 'Combobox.LotacaoAgendaSelect' } }));
    body.appendChild(lotPai);
  });

  const dAg = winAg.__pecWaColetarDiagnostico();
  assert.equal(dAg.versao, '0.1.2');
  assert.equal(dAg.telaDetectada, 'agenda');
  assert.equal(dAg.estruturaAgenda.amostraContainerAgendamento.dataTestId, 'ContainerAgendamentoConsulta.container');
  assert.equal(dAg.estruturaAgenda.amostraContainerAgendamento.temPadraoHorario, true);
  assert.equal(dAg.estruturaAgenda.amostrasPopperOuForm.length, 1);
  assert.equal(dAg.estruturaAgenda.amostrasPopperOuForm[0].temPadraoTelefone, true);
  assert.equal(dAg.estruturaAgenda.amostrasPopperOuForm[0].temPadraoHorario, true);
  assert.equal(dAg.estruturaAgenda.amostrasPopperOuForm[0].temPadraoData, true);
  assert.equal(dAg.estruturaAgenda.amostraToolbarData.temPadraoData, true);
  assert.equal(dAg.estruturaAgenda.amostraLotacaoSelect.paiDataTestId, 'Lotacao.Wrapper');
  assert.equal(dAg.estruturaAgenda.classesContainerAgenda.includes('lista-barra-brasil'), false);

  const jsonAg = JSON.stringify(dAg);
  assert.equal(jsonAg.includes(PII_TEL), false);
  assert.equal(jsonAg.includes(PII_NOME), false);
  assert.equal(jsonAg.includes('09:15'), false);
  assert.equal(jsonAg.includes('29/12/2026'), false);
});

test('Extensão PEC → Fila & WhatsApp v0.1.2: botão flutuante não fecha popper, captura portal body>div z-index>=100 e some no login', () => {
  // Login NÃO monta FAB
  const winLogin = criarContextoPec('/', body => {
    body.appendChild(criarElMock('input', { name: 'password', type: 'text' }));
    body.appendChild(criarElMock('button', { attrs: { 'data-testid': 'LoginForm.access-button' } }));
  });
  assert.equal(winLogin.__pecWaMontarFabColeta(), null);

  // Agenda monta FAB, ignora o próprio FAB na coleta e captura portal body > div sem role/data-testid
  const PII_TEL = '(81) 97777-6666';
  const PII_NOME = 'CARLA MENDES TESTE';
  let bodyRef = null;
  const winAg = criarContextoPec('/agenda/733631/29122026', body => {
    bodyRef = body;
    const portalSemAttr = criarElMock('div', {
      className: 'overlay-sem-testid',
      style: { position: 'absolute', zIndex: '1300' }
    });
    portalSemAttr.appendChild(criarElMock('span', { textContent: `${PII_NOME} ${PII_TEL}` }));
    body.appendChild(portalSemAttr);
  });

  const fab = bodyRef.children.find(c => c.id === 'pec-wa-diag-fab');
  assert.ok(fab);
  let prevented = false;
  let stopped = false;
  (fab._events.mousedown || []).forEach(fn => fn({
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; }
  }));
  assert.equal(prevented, true);
  assert.equal(stopped, true);

  const diag = winAg.__pecWaColetarDiagnostico();
  assert.equal(diag.estruturaBotoes.some(b => b.id === 'pec-wa-diag-fab'), false);
  assert.equal(diag.estruturaAgenda.amostrasPopperOuForm.length, 1);
  assert.equal(diag.estruturaAgenda.amostrasPopperOuForm[0].classes[0], 'overlay-sem-testid');
  assert.equal(diag.estruturaAgenda.amostrasPopperOuForm[0].temPadraoTelefone, true);
  const json = JSON.stringify(diag);
  assert.equal(json.includes(PII_TEL), false);
  assert.equal(json.includes(PII_NOME), false);
});
