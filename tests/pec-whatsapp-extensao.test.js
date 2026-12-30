const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension', 'pec-whatsapp');
const CONTENT_JS = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');
const BG_JS = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');
const BRIDGE_JS = fs.readFileSync(path.join(EXT_DIR, 'fila-bridge.js'), 'utf8');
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
    insertBefore(newChild, refChild) {
      if (!newChild) return newChild;
      newChild.parentElement = this;
      newChild.parentNode = this;
      const idx = this.children.indexOf(refChild);
      if (idx >= 0) this.children.splice(idx, 0, newChild);
      else this.children.push(newChild);
      return newChild;
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
      if (k === 'id') this.id = String(v);
      if (k === 'class') this.className = String(v);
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
  const mAttr = s.match(/^([a-z0-9]+)?\[([a-z-]+)(?:([*^])?="([^"]+)")?\]$/i);
  if (mAttr) {
    const [, tag, attr, op, val] = mAttr;
    if (tag && node.tagName !== tag.toUpperCase()) return false;
    const got = node.getAttribute(attr);
    if (got === null) return false;
    if (val === undefined) return true;
    if (op === '*') return String(got).toLowerCase().includes(val.toLowerCase());
    if (op === '^') return String(got).startsWith(val);
    return String(got) === val;
  }
  if (/\s/.test(s)) {
    const parts = s.split(/\s+/).filter(Boolean);
    const tail = parts.pop();
    if (!casaSeletor(node, tail)) return false;
    let cur = node.parentElement;
    while (parts.length > 0 && cur) {
      if (casaSeletor(cur, parts[parts.length - 1])) parts.pop();
      cur = cur.parentElement;
    }
    return parts.length === 0;
  }
  if (s.startsWith('.')) {
    return String(node.className || '').split(/\s+/).includes(s.slice(1));
  }
  return node.tagName === s.toUpperCase();
}

function criarContextoPec(pathname, montarDom, chromeMock) {
  const head = criarElMock('head');
  const body = criarElMock('body');
  montarDom(body);
  const document = {
    head,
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
      return find(head) || find(body);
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
    Array, Object, String, Number, Boolean, RegExp, Set, Date, JSON, Promise, Infinity, Math,
    console,
    chrome: chromeMock
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(CONTENT_JS, sandbox);
  return { window, document, head, body };
}

test('Extensão PEC → Fila & WhatsApp v0.3.0: manifesto restrito e trava estática de segurança', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '0.3.1');
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage']);
  assert.deepEqual(manifest.host_permissions, [
    'https://esus.recife.pe.gov.br/*',
    'https://fila-usf-chico-mendes.vercel.app/*'
  ]);
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.content_scripts.length, 2);

  for (const [nome, src] of [['content.js', CONTENT_JS], ['background.js', BG_JS], ['fila-bridge.js', BRIDGE_JS], ['popup.js', POPUP_JS]]) {
    assert.equal(/\.click\s*\(/.test(src), false, `${nome} não pode ter .click(`);
    assert.equal(/\.submit\s*\(/.test(src), false, `${nome} não pode ter .submit(`);
    assert.equal(/\.innerText\b/.test(src), false, `${nome} não pode usar .innerText`);
    assert.equal(/\bfetch\s*\(/.test(src), false, `${nome} não pode fazer fetch(`);
    assert.equal(/XMLHttpRequest/.test(src), false, `${nome} não pode usar XMLHttpRequest`);
    assert.equal(/localStorage|storage\.local/.test(src), false, `${nome} não pode usar storage persistente`);
  }
  assert.equal(POPUP_HTML.includes('v0.3.1'), true);
  assert.equal(POPUP_HTML.includes('Somente RAM'), true);

  // coletarDiagnosticoPecSomenteLeitura continua sem ler .value
  const idxDiag = CONTENT_JS.indexOf('function coletarDiagnosticoPecSomenteLeitura()');
  const idxFimDiag = CONTENT_JS.indexOf('const PEC_WA_CARD_CSS');
  assert.ok(idxDiag > 0 && idxFimDiag > idxDiag);
  const trechoDiag = CONTENT_JS.slice(idxDiag, idxFimDiag);
  assert.equal(/\.value\b/.test(trechoDiag), false, 'coletarDiagnosticoPecSomenteLeitura não pode ler .value');
});

test('Extensão PEC → Fila & WhatsApp v0.3.0: diagnóstico bloqueia login e nunca vaza PII', () => {
  const { window: winLogin } = criarContextoPec('/', body => {
    body.appendChild(criarElMock('input', { name: 'username', type: 'text', value: 'user.pec' }));
    body.appendChild(criarElMock('input', { name: 'password', type: 'text', value: 'SenhaPEC99' }));
    body.appendChild(criarElMock('button', { type: 'submit', attrs: { 'data-testid': 'LoginForm.access-button' } }));
  });
  const dLogin = winLogin.__pecWaColetarDiagnostico();
  assert.equal(dLogin.telaDetectada, 'login');
  assert.equal(dLogin.estruturaCampos.length, 0);
  assert.equal(JSON.stringify(dLogin).includes('SenhaPEC99'), false);

  const PII_NOME = 'MARIA APARECIDA DA SILVA';
  const PII_TEL = '(81) 98765-4321';
  const { window: winAg } = criarContextoPec('/agenda/733631/29122026', body => {
    const card = criarElMock('div', {
      className: 'css-1cfojmp',
      attrs: { 'data-testid': 'ContainerAgendamentoConsulta.container' }
    });
    const btn = criarElMock('button', {
      className: 'css-1unji93',
      attrs: { 'data-testid': 'EventoAgendamentoPopperButton.button' }
    });
    btn.appendChild(criarElMock('div', { textContent: `${PII_NOME} ${PII_TEL} 08:30` }));
    card.appendChild(btn);
    body.appendChild(card);
  });
  const diag = winAg.__pecWaColetarDiagnostico();
  assert.equal(diag.versao, '0.3.1');
  assert.equal(diag.estruturaAgenda.amostraContainerAgendamento.temPadraoTelefone, true);
  assert.equal(diag.estruturaAgenda.amostraContainerAgendamento.temPadraoHorario, true);
  const json = JSON.stringify(diag);
  assert.equal(json.includes(PII_NOME), false);
  assert.equal(json.includes(PII_TEL), false);
  assert.equal(json.includes('08:30'), false);
  assert.equal(diag.estruturaBotoes.some(b => String(b.className || '').includes('pec-wa-btn')), false);
});

test('Extensão PEC → Fila & WhatsApp v0.3.0: injeta botões ➕ Fila e 📲 WhatsApp, extrai dados do card e envia mensagem ao background', () => {
  const msgs = [];
  const chromeMock = {
    runtime: {
      lastError: null,
      sendMessage(msg, cb) {
        msgs.push(msg);
        if (cb) cb({ ok: true, modo: 'aba_existente' });
      }
    }
  };

  let cardRef = null;
  const { window, head } = criarContextoPec('/agenda/733631/29122026', body => {
    const lot = criarElMock('input', {
      id: 'downshift-1-input',
      value: 'Dr. Israel Christian - Médico da Estratégia de Saúde da Família',
      attrs: { 'data-testid': 'Combobox.LotacaoAgendaSelect' }
    });
    body.appendChild(lot);

    const evWrap = criarElMock('div', { className: 'rbc-event' });
    evWrap.appendChild(criarElMock('div', { className: 'rbc-event-label', textContent: '09:20 - 09:40' }));

    const card = criarElMock('div', {
      className: 'css-1cfojmp',
      attrs: { 'data-testid': 'ContainerAgendamentoConsulta.container' }
    });
    const btnPopper = criarElMock('button', {
      className: 'css-1unji93',
      attrs: { 'data-testid': 'EventoAgendamentoPopperButton.button' }
    });
    btnPopper.appendChild(criarElMock('div', { textContent: 'Ana Beatriz Costa · (81) 98765-4321 · 32a · Consulta' }));
    const menu = criarElMock('div', { attrs: { 'data-testid': 'MenuAcoesAgendamento.button' } });
    card.appendChild(btnPopper);
    card.appendChild(menu);
    evWrap.appendChild(card);
    body.appendChild(evWrap);
    cardRef = card;
  }, chromeMock);

  // CSS circular nativo PEC + cor oficial WhatsApp e barra de 2 botões SVG injetados
  const styleEl = head.children.find(c => c.id === 'pec-wa-styles');
  assert.ok(styleEl);
  assert.equal(styleEl.textContent.includes('#25D366'), true);
  assert.equal(styleEl.textContent.includes('width: 22px'), true);
  const bar = cardRef.querySelector('.pec-wa-card-bar');
  assert.ok(bar);
  assert.equal(cardRef.children.indexOf(bar) < cardRef.children.findIndex(c => c.getAttribute('data-testid') === 'MenuAcoesAgendamento.button'), true);
  assert.equal(bar.children.length, 2);
  assert.equal(String(bar.children[0].innerHTML || '').includes('<svg'), true);
  assert.equal(String(bar.children[1].innerHTML || '').includes('<svg'), true);
  assert.equal(bar.children[0].getAttribute('aria-label').includes('Fila'), true);
  assert.equal(bar.children[1].getAttribute('aria-label').includes('WhatsApp'), true);

  // Extração exata
  const extraido = window.__pecWaExtrairDadosCard(cardRef);
  assert.equal(extraido.nome, 'Ana Beatriz Costa');
  assert.equal(extraido.telefone, '+55 81 98765-4321');
  assert.equal(extraido.data, '2026-12-29');
  assert.equal(extraido.horario, '09:20');
  assert.equal(extraido.profissional, 'Dr. Israel Christian');

  // Clique em ➕ Fila não propaga para o popper e envia destino 'fila'
  let prev = false;
  let stop = false;
  const btnFila = bar.children[0];
  (btnFila._events.click || []).forEach(fn => fn({
    preventDefault() { prev = true; },
    stopPropagation() { stop = true; }
  }));
  assert.equal(prev, true);
  assert.equal(stop, true);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].type, 'PEC_WA_BG_ENVIAR_FILA');
  assert.equal(msgs[0].payload.destino, 'fila');
  assert.equal(msgs[0].payload.nome, 'Ana Beatriz Costa');
  assert.equal(btnFila.className.includes('is-ok'), true);
  assert.equal(btnFila.title.includes('já enviado nesta sessão'), true);

  // Clique em 📲 WhatsApp envia destino 'agendamento'
  const btnWa = bar.children[1];
  (btnWa._events.click || []).forEach(fn => fn({ preventDefault() {}, stopPropagation() {} }));
  assert.equal(msgs.length, 2);
  assert.equal(msgs[1].payload.destino, 'agendamento');
  assert.equal(msgs[1].payload.telefone, '+55 81 98765-4321');

  // Re-executar injeção não duplica botões
  assert.equal(window.__pecWaInjetarBotoesAgenda(), 0);
});

test('Extensão PEC → Fila & WhatsApp v0.3.0: background.js sanitiza payload, consome em RAM e foca/abre aba da Fila', async () => {
  const mkBg = ({ tabs = [], sendOk = true } = {}) => {
    const state = { session: {}, created: [], focused: [], sent: [], listener: null };
    const sb = {
      Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise, console,
      chrome: {
        storage: {
          session: {
            setAccessLevel: async () => {},
            get: async k => ({ [k]: state.session[k] }),
            set: async obj => Object.assign(state.session, obj),
            remove: async k => { delete state.session[k]; }
          }
        },
        tabs: {
          query: async () => tabs,
          update: async (id, opts) => { state.focused.push({ id, opts }); },
          create: async opts => { state.created.push(opts); return { id: 99 }; },
          sendMessage: async (id, msg) => {
            state.sent.push({ id, msg });
            if (!sendOk) throw new Error('no receiver');
            return { ok: true };
          }
        },
        windows: { update: async () => {} },
        scripting: { executeScript: async () => [{ result: null }] },
        runtime: {
          onInstalled: { addListener() {} },
          onStartup: { addListener() {} },
          onMessage: { addListener: fn => { state.listener = fn; } }
        }
      }
    };
    sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(BG_JS, sb);
    const enviar = msg => new Promise(resolve => state.listener(msg, {}, resolve));
    return { sb, state, enviar };
  };

  // 1) Aba da Fila já aberta -> foca e envia
  const c1 = mkBg({ tabs: [{ id: 7, windowId: 2 }] });
  assert.equal(c1.sb.__pecWaSanitizarPayload({ nome: '' }), null);
  const san = c1.sb.__pecWaSanitizarPayload({
    destino: 'agendamento',
    nome: 'Carlos Silva',
    telefone: '+55 81 99999-1111',
    data: '2026-12-29',
    horario: '10:20',
    profissional: 'Dra. Mirela Mota',
    extra_lixo: 'IGNORAR'
  });
  assert.equal(Object.prototype.hasOwnProperty.call(san, 'extra_lixo'), false);

  const r1 = await c1.enviar({
    type: 'PEC_WA_BG_ENVIAR_FILA',
    payload: { destino: 'agendamento', nome: 'Carlos Silva', telefone: '+55 81 99999-1111', data: '2026-12-29', horario: '10:20', profissional: 'Dra. Mirela Mota' }
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.modo, 'aba_existente');
  assert.equal(c1.state.focused[0].id, 7);
  assert.equal(c1.state.sent[0].msg.type, 'PEC_WA_APLICAR_NA_FILA');

  // Consumo único limpa da RAM
  const cA = await c1.enviar({ type: 'PEC_WA_BG_CONSUMIR_PAYLOAD' });
  assert.equal(cA.ok, true);
  assert.equal(cA.payload.nome, 'Carlos Silva');
  const cB = await c1.enviar({ type: 'PEC_WA_BG_CONSUMIR_PAYLOAD' });
  assert.equal(cB.payload, null);

  // 2) Nenhuma aba da Fila aberta -> abre nova aba
  const c2 = mkBg({ tabs: [] });
  const r2 = await c2.enviar({
    type: 'PEC_WA_BG_ENVIAR_FILA',
    payload: { destino: 'fila', nome: 'Joana Souza', horario: '08:00', profissional: 'Mariana Vaz' }
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.modo, 'nova_aba');
  assert.equal(c2.state.created[0].url, 'https://fila-usf-chico-mendes.vercel.app/');
});

test('Integração public/app.js: receptor PEC_WA_EXT_BRIDGE casa profissional e setor corretamente', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.equal(appJs.includes('PEC_WA_EXT_BRIDGE'), true);
  assert.equal(appJs.includes('window.aplicarDadosPecNaFila = aplicarDadosPecNaFila'), true);
  assert.equal(appJs.includes('PEC_WA_APLICAR_DADOS'), true);
  assert.equal(appJs.includes("destacarCampoPec(elTipo || elNome)"), true);

  // Testa helper isolado de casamento de profissional
  const idxInicio = appJs.indexOf('// ====== INTEGRAÇÃO EXTENSÃO PEC → FILA & WHATSAPP');
  assert.ok(idxInicio > 0);
  const trecho = appJs.slice(idxInicio);
  const windowMock = {
    location: { origin: 'https://fila-usf-chico-mendes.vercel.app' },
    addEventListener() {}
  };
  const sb = {
    window: windowMock,
    document: { getElementById: () => null },
    SECTOR_CONFIG: {
      'Médico': { profissionais: ['Dr. Israel Christian', 'Dr. Joene Halan', 'Dra. Mirela Mota'] },
      'Enfermagem': { profissionais: ['Mariana Vaz', 'Jorge Marcio'] },
      'Odontologia': { profissionais: ['Dra. Juliana Cavalcante'] },
      'Téc. Enfermagem': { profissionais: ['Viviane', 'Fernando'] }
    },
    isGateAuthenticated: true,
    Array, Object, String, Number, Boolean, RegExp, Set, Promise, console
  };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(trecho, sb);

  assert.equal(windowMock.__pecWaCasarProfissional('ISRAEL CHRISTIAN SILVA', ['Dr. Israel Christian', 'Dr. Joene Halan']), 'Dr. Israel Christian');
  assert.equal(windowMock.__pecWaDescobrirSetor('Mariana Vaz Enfermeira').setor, 'Enfermagem');
  assert.equal(windowMock.__pecWaDescobrirSetor('Dra Juliana Cavalcante').setor, 'Odontologia');
  assert.equal(windowMock.__pecWaDescobrirSetor('Profissional Desconhecido'), null);
});

test('Extensão PEC → Fila & WhatsApp v0.3.0: extrai somente o nome limpo sem status, observações ou aviso de e-mail', () => {
  const { window } = criarContextoPec('/agenda/733631/30122026', () => {});

  // 1) Caso real relatado (texto corrido em um único nó)
  const cardCorrido = criarElMock('div', {
    className: 'css-1cfojmp',
    attrs: { 'data-testid': 'ContainerAgendamentoConsulta.container' }
  });
  const btn1 = criarElMock('button', {
    attrs: { 'data-testid': 'EventoAgendamentoPopperButton.button' }
  });
  btn1.appendChild(criarElMock('div', {
    textContent: 'Allana Adriene Lima de Souza Batista Atendimento realizado Observações: PRE-NATAL/ PATRICIA E-mail não enviado ao cidadão'
  }));
  cardCorrido.appendChild(btn1);
  const d1 = window.__pecWaExtrairDadosCard(cardCorrido);
  assert.equal(d1.nome, 'Allana Adriene Lima de Souza Batista');

  // 2) Card multi-bloco com nome, telefone, status e observação em divs separados
  const cardBlocos = criarElMock('div', {
    className: 'css-1cfojmp',
    attrs: { 'data-testid': 'ContainerAgendamentoConsulta.container' }
  });
  const btn2 = criarElMock('button', {
    attrs: { 'data-testid': 'EventoAgendamentoPopperButton.button' }
  });
  btn2.appendChild(criarElMock('div', { textContent: '08:20' }));
  btn2.appendChild(criarElMock('div', { textContent: 'Maria Conceição Assunção Mota Silva' }));
  btn2.appendChild(criarElMock('div', { textContent: '(81) 98888-1234' }));
  btn2.appendChild(criarElMock('div', { textContent: 'Aguardando atendimento' }));
  btn2.appendChild(criarElMock('div', { textContent: 'Observações: PUERICULTURA' }));
  btn2.appendChild(criarElMock('div', { textContent: 'E-mail enviado ao cidadão' }));
  cardBlocos.appendChild(btn2);
  const d2 = window.__pecWaExtrairDadosCard(cardBlocos);
  assert.equal(d2.nome, 'Maria Conceição Assunção Mota Silva');
  assert.equal(d2.telefone, '+55 81 98888-1234');
  assert.equal(d2.horario, '08:20');

  // 3) Mesmo com telefone e observação logo após o nome na mesma string
  const cardMisto = criarElMock('div', {
    attrs: { 'data-testid': 'ContainerAgendamentoConsulta.container' }
  });
  cardMisto.appendChild(criarElMock('div', {
    textContent: 'Lucas Gabriel Santos - (81) 97777-4321 · Obs: Retorno exames'
  }));
  const d3 = window.__pecWaExtrairDadosCard(cardMisto);
  assert.equal(d3.nome, 'Lucas Gabriel Santos');
  assert.equal(d3.telefone, '+55 81 97777-4321');
});

test('Extensão PEC → Fila & WhatsApp v0.3.0: extrai equipe, injeta botão de lote D-1 e sanitiza lote_agendamento em RAM', async () => {
  const msgs = [];
  const chromeMock = {
    runtime: {
      lastError: null,
      sendMessage(msg, cb) {
        msgs.push(msg);
        if (cb) cb({ ok: true, modo: 'aba_existente' });
      }
    }
  };
  const { window, document } = criarContextoPec('/agenda/733631/30122026', body => {
    body.appendChild(criarElMock('input', {
      value: 'Dr. Israel Christian - Médico - Eq 2 Ximboré',
      attrs: { 'data-testid': 'Combobox.LotacaoAgendaSelect' }
    }));
    const toolbar = criarElMock('div', { className: 'rbc-toolbar' });
    toolbar.appendChild(criarElMock('button', { attrs: { title: 'Imprimir agendamentos' } }));
    body.appendChild(toolbar);

    const makeCard = (hora, nome, tel) => {
      const ev = criarElMock('div', { className: 'rbc-event' });
      ev.appendChild(criarElMock('div', { className: 'rbc-event-label', textContent: `${hora} - 10:00` }));
      const card = criarElMock('div', { attrs: { 'data-testid': 'ContainerAgendamentoConsulta.container' } });
      const btn = criarElMock('button', { attrs: { 'data-testid': 'EventoAgendamentoPopperButton.button' } });
      btn.appendChild(criarElMock('div', { textContent: `${nome} · ${tel}` }));
      card.appendChild(btn);
      ev.appendChild(card);
      body.appendChild(ev);
    };
    makeCard('08:00', 'João Pedro Lima', '(81) 99111-2222');
    makeCard('08:00', 'João Pedro Lima', '(81) 99111-2222'); // duplicado
    makeCard('09:00', 'Clara Mendes', '(81) 99333-4444');
  }, chromeMock);

  assert.equal(window.__pecWaExtrairEquipe(), 'Eq 2 Ximboré');
  const todos = window.__pecWaExtrairTodosCards();
  assert.equal(todos.length, 2);
  assert.equal(todos[0].equipe, 'Eq 2 Ximboré');

  const btnLote = document.getElementById('pec-wa-toolbar-lote-btn');
  assert.ok(btnLote, 'Botão de envio em lote deve ser injetado na toolbar');
  assert.equal(btnLote.className, 'pec-wa-toolbar-btn');
  // Re-injetar não duplica
  assert.equal(window.__pecWaInjetarBotaoLote(), false);

  // Diagnóstico ignora o botão de lote e não vaza nomes
  const diag = window.__pecWaColetarDiagnostico();
  assert.equal(JSON.stringify(diag).includes('pec-wa-toolbar-lote-btn'), false);
  assert.equal(JSON.stringify(diag).includes('João Pedro Lima'), false);

  // Clique envia lote_agendamento ao background
  (btnLote._events.click || []).forEach(fn => fn({ preventDefault() {}, stopPropagation() {} }));
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].payload.destino, 'lote_agendamento');
  assert.equal(msgs[0].payload.itens.length, 2);
  assert.equal(msgs[0].payload.equipe, 'Eq 2 Ximboré');

  // Sanitização no background aceita lote_agendamento e descarta itens sem nome/extras
  const sb = {
    Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise, console,
    chrome: {
      storage: { session: { setAccessLevel: async () => {}, get: async () => ({}), set: async () => {}, remove: async () => {} } },
      runtime: { onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onMessage: { addListener() {} } }
    }
  };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(BG_JS, sb);
  const sanLote = sb.__pecWaSanitizarPayload({
    destino: 'lote_agendamento',
    data: '2026-12-30',
    equipe: 'Eq 3 Aurora',
    itens: [
      { nome: 'Paciente Teste', telefone: '+55 81 98888-0000', data: '2026-12-30', horario: '08:30', profissional: 'Dra. Mirela Mota', equipe: 'Eq 3 Aurora', lixo: 'nao' },
      { nome: '', telefone: '+55 81 90000-0000' }
    ]
  });
  assert.equal(sanLote.destino, 'lote_agendamento');
  assert.equal(sanLote.itens.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(sanLote.itens[0], 'lixo'), false);
  assert.equal(sanLote.itens[0].equipe, 'Eq 3 Aurora');

  // fila-bridge.js aceita lote_agendamento
  assert.equal(BRIDGE_JS.includes("payload.destino === 'lote_agendamento'"), true);
});

test('Ponte public/app.js v0.3.0: suporta equipe automática e destino lote_agendamento', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.equal(appJs.includes('selecionarEquipeNoSelect(elEquipe, equipe)'), true);
  assert.equal(appJs.includes('selecionarEquipeRecepcao(equipe)'), true);
  assert.equal(appJs.includes("payload.destino === 'lote_agendamento'"), true);
  assert.equal(appJs.includes('verificarHistoricoEReagendamentoPec'), true);
});

test('Extensão PEC → Fila & WhatsApp v0.3.1: infere horário exato de cards ocupados pela régua .rbc-time-gutter e ordena cronologicamente', () => {
  const { window } = criarContextoPec('/agenda/733631/30122026', body => {
    const gutter = criarElMock('div', { className: 'rbc-time-gutter' });
    const mkLbl = (txt, top) => {
      const l = criarElMock('div', { className: 'rbc-label', textContent: txt });
      l.getBoundingClientRect = () => ({ top, height: 60 });
      gutter.appendChild(l);
    };
    // 60 px por hora => 1 px por minuto
    mkLbl('08:00', 100);
    mkLbl('09:00', 160);
    mkLbl('10:00', 220);
    body.appendChild(gutter);

    const mkCardOcupado = (nome, topPx) => {
      const ev = criarElMock('div', { className: 'rbc-event' });
      ev.getBoundingClientRect = () => ({ top: topPx, height: 20 });
      const card = criarElMock('div', { attrs: { 'data-testid': 'ContainerAgendamentoConsulta.container' } });
      card.getBoundingClientRect = () => ({ top: topPx, height: 20 });
      const btn = criarElMock('button', { attrs: { 'data-testid': 'EventoAgendamentoPopperButton.button' } });
      btn.appendChild(criarElMock('div', { textContent: nome }));
      card.appendChild(btn);
      ev.appendChild(card);
      body.appendChild(ev);
    };

    // Inseridos propositalmente fora de ordem para testar ordenação cronológica
    mkCardOcupado('Paciente Nove e Meia', 190); // 09:30
    mkCardOcupado('Paciente Oito', 100);         // 08:00
    mkCardOcupado('Paciente Oito e Quarenta', 140); // 08:40
    mkCardOcupado('Paciente Oito e Vinte', 120); // 08:20
  });

  const lista = window.__pecWaExtrairTodosCards();
  assert.equal(
    JSON.stringify(lista.map(x => [x.horario, x.nome])),
    JSON.stringify([
      ['08:00', 'Paciente Oito'],
      ['08:20', 'Paciente Oito e Vinte'],
      ['08:40', 'Paciente Oito e Quarenta'],
      ['09:30', 'Paciente Nove e Meia']
    ])
  );
});
