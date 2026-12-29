const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension', 'mano-sisreg-teste');
const CONTENT_JS = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');
const BG_JS = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');

function criarEl(tag, opts = {}) {
  const attrs = { ...(opts.attrs || {}) };
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    id: opts.id || '',
    name: opts.name || attrs.name || '',
    type: opts.type || attrs.type || '',
    className: opts.className || '',
    value: opts.value !== undefined ? String(opts.value) : '',
    _text: opts.textContent !== undefined ? String(opts.textContent) : '',
    get textContent() {
      if (this._text) return this._text;
      if (this.children && this.children.length > 0) {
        return this.children.map(c => c.textContent || '').join(' ').trim();
      }
      return '';
    },
    set textContent(v) { this._text = String(v !== undefined && v !== null ? v : ''); },
    disabled: Boolean(opts.disabled),
    readOnly: Boolean(opts.readOnly),
    checked: Boolean(opts.checked),
    hidden: Boolean(opts.hidden),
    options: opts.options || [],
    selectedIndex: opts.selectedIndex !== undefined ? opts.selectedIndex : 0,
    style: {
      setProperty(k, v) { this[k] = v; }
    },
    children: [],
    parentElement: null,
    parentNode: null,
    _events: {},
    _clicks: 0,
    get firstChild() { return this.children[0] || null; },
    appendChild(ch) {
      if (!ch) return ch;
      ch.parentElement = this;
      ch.parentNode = this;
      this.children.push(ch);
      return ch;
    },
    prepend(ch) {
      if (!ch) return ch;
      ch.parentElement = this;
      ch.parentNode = this;
      this.children.unshift(ch);
      return ch;
    },
    removeChild(ch) {
      const i = this.children.indexOf(ch);
      if (i >= 0) this.children.splice(i, 1);
      return ch;
    },
    remove() {
      if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
        this.parentNode.removeChild(this);
      }
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
      if (k === 'id') this.id = String(v);
      if (k === 'name') this.name = String(v);
      if (k === 'type') this.type = String(v);
      if (k === 'class') this.className = String(v);
    },
    getAttribute(k) {
      if (k === 'name') return this.name || null;
      if (k === 'type') return this.type || null;
      if (k === 'value') return this.value || null;
      if (k === 'class') return this.className || null;
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    addEventListener(ev, fn) {
      if (!this._events[ev]) this._events[ev] = [];
      this._events[ev].push(fn);
    },
    dispatchEvent() {},
    click() { this._clicks += 1; },
    scrollIntoView() {},
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel.includes('#mano-float-widget') && cur.id === 'mano-float-widget') return cur;
        if (sel.includes('tr') && cur.tagName === 'TR') return cur;
        if (sel.includes('td') && cur.tagName === 'TD') return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const sels = String(sel || '').split(',').map(s => s.trim()).filter(Boolean);
      const match = (n, s) => {
        if (s === 'input') return n.tagName === 'INPUT';
        if (s === 'select') return n.tagName === 'SELECT';
        if (s === 'textarea') return n.tagName === 'TEXTAREA';
        if (s === 'button') return n.tagName === 'BUTTON';
        if (s === 'tr') return n.tagName === 'TR';
        if (s === 'td') return n.tagName === 'TD';
        if (s === 'th') return n.tagName === 'TH';
        if (s === '.mf-stepper-dots') return String(n.className).split(/\s+/).includes('mf-stepper-dots');
        if (s === 'input[type="checkbox"][name^="pa"]') {
          return n.tagName === 'INPUT' && String(n.getAttribute('type') || '').toLowerCase() === 'checkbox' && /^pa/.test(n.getAttribute('name') || '');
        }
        const mId = s.match(/^[a-z]*#([a-z0-9_-]+)$/i);
        if (mId) return n.id === mId[1];
        const mAttr = s.match(/^([a-z]+)?\[name="([^"]+)"\]$/i);
        if (mAttr) return (!mAttr[1] || n.tagName === mAttr[1].toUpperCase()) && n.getAttribute('name') === mAttr[2];
        const mType = s.match(/^input\[type="([^"]+)"\]$/i);
        if (mType) return n.tagName === 'INPUT' && String(n.getAttribute('type') || 'text').toLowerCase() === mType[1].toLowerCase();
        return false;
      };
      const walk = n => {
        for (const ch of n.children || []) {
          if (sels.some(s => match(ch, s))) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
  };
  return el;
}

function criarTelaSisreg(pathname, bodyElements = [], chromeMock = undefined) {
  const head = criarEl('head');
  const body = criarEl('body');
  for (const e of bodyElements) body.appendChild(e);
  const root = criarEl('html');
  root.appendChild(head);
  root.appendChild(body);
  const document = {
    head,
    body,
    createElement: tag => criarEl(tag),
    getElementById(id) {
      const find = n => {
        for (const ch of n.children || []) {
          if (ch.id === id) return ch;
          const r = find(ch);
          if (r) return r;
        }
        return null;
      };
      return find(root);
    },
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    addEventListener() {}
  };
  const window = {
    location: { host: 'sisregiii.saude.gov.br', pathname },
    name: 'f_principal',
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {}
  };
  window.top = window;
  const sandbox = {
    window, document,
    Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise,
    parseInt,
    Event: function Event(t) { this.type = t; },
    console,
    chrome: chromeMock
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(CONTENT_JS, sandbox);
  return { window, document, body };
}

test('RegulaAí v1.7.7: layout translúcido com slider, CNS em blocos, modo compacto, recolhido e botão Turbo', () => {
  const inpCns = criarEl('input', { name: 'nu_cns', type: 'text' });
  const btnPesq = criarEl('input', { name: 'btn_pesquisar', type: 'button', value: 'Pesquisar' });
  const ctx = criarTelaSisreg('/cgi-bin/cadweb50', [inpCns, btnPesq]);

  assert.equal(ctx.window.__regulaAiFormatarCnsBlocos('700501575645750'), '700 5015 7564 5750');

  ctx.window.__manoMontarPainelFlutuante({
    patient_id: 1,
    enviado_em: 1000,
    nome_paciente: 'MARIA TESTE DA SILVA',
    nu_cns: '700501575645750'
  });

  // Slider de transparência
  const slider = ctx.document.getElementById('mano-float-opacity-slider');
  const opVal = ctx.document.getElementById('mano-float-opacity-val');
  assert.ok(slider);
  slider.value = '60';
  (slider._events.input || []).forEach(fn => fn());
  assert.equal(opVal.textContent, '60%');

  // CNS em blocos
  assert.equal(ctx.document.getElementById('mano-float-resumo-doc').textContent, 'CNS 700 5015 7564 5750');

  // Stepper numerado 1..5
  assert.equal(ctx.document.getElementById('mano-float-step-bar-1').textContent, '1');
  assert.equal(ctx.document.getElementById('mano-float-step-bar-5').textContent, '5');

  // Botão Turbo visível e amarelo
  const btnTurbo = ctx.document.getElementById('mano-float-btn-turbo');
  assert.ok(btnTurbo);
  assert.equal(btnTurbo.hidden, false);
  assert.equal(ctx.document.getElementById('mano-float-turbo-lbl').textContent.includes('Turbo'), true);

  // Modo compacto ao minimizar: exibe barra compacta + mini-bolinhas
  const btnMin = ctx.document.getElementById('mano-float-min');
  (btnMin._events.click || []).forEach(fn => fn());
  assert.equal(ctx.document.getElementById('mano-float-body').hidden, true);
  assert.equal(ctx.document.getElementById('mano-float-compact-bar').hidden, false);
  assert.equal(ctx.document.getElementById('mano-float-hdr-mini-steps').hidden, false);

  // Modo recolhido ao fechar: pílula mostra "RegulaAí · 1/5"
  const btnClose = ctx.document.getElementById('mano-float-close');
  (btnClose._events.click || []).forEach(fn => fn());
  assert.equal(ctx.document.getElementById('mano-float-widget').hidden, true);
  assert.equal(ctx.document.getElementById('mano-float-reabrir').hidden, false);
  assert.equal(ctx.document.getElementById('mano-float-reabrir-lbl').textContent, 'RegulaAí · 1/5 ›');
});

test('RegulaAí v1.7.7 Turbo: avança Etapas 1→2→3→4 e para na Etapa 5 sem clicar em Enviar', () => {
  const payload = {
    patient_id: 42,
    enviado_em: 5000,
    nome_paciente: 'PACIENTE FICTICIO',
    nu_cns: '700000000000001',
    pa: 'EXAMES ULTRA-SONOGRAFICOS',
    procedimento_nome: 'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL',
    nomeprofsol: 'DRA MARIA FICTICIA',
    cid10: 'R10',
    observacao: 'Obs ficticia'
  };

  // Etapa 1: avança clicando btn_pesquisar
  const e1Cns = criarEl('input', { name: 'nu_cns', type: 'text' });
  const e1Btn = criarEl('input', { name: 'btn_pesquisar', type: 'button', value: 'Pesquisar' });
  const c1 = criarTelaSisreg('/cgi-bin/cadweb50', [e1Cns, e1Btn]);
  c1.window.__manoMontarPainelFlutuante(payload);
  const r1 = c1.window.__regulaAiIniciarTurbo({ imediato: true });
  assert.equal(r1.ok, true);
  assert.equal(e1Cns.value, '700000000000001');
  assert.equal(e1Btn._clicks, 1);

  // Etapa 2 (bairro Areias -> permitido): avança clicando btn_continuar
  const tblB = criarEl('table');
  const trB = criarEl('tr');
  const tdBLbl = criarEl('td', { textContent: 'Bairro:' });
  const tdBVal = criarEl('td', { textContent: 'AREIAS' });
  tdBLbl.nextElementSibling = tdBVal;
  trB.appendChild(tdBLbl);
  trB.appendChild(tdBVal);
  tblB.appendChild(trB);
  const e2Btn = criarEl('input', { name: 'btn_continuar', type: 'button', value: 'Continuar' });
  const c2 = criarTelaSisreg('/cgi-bin/cadweb50', [tblB, e2Btn]);
  c2.window.__manoMontarPainelFlutuante(payload);
  const r2 = c2.window.__regulaAiIniciarTurbo({ imediato: true });
  assert.equal(r2.ok, true);
  assert.equal(e2Btn._clicks, 1);

  // Etapa 3 (PA + médico preenchidos): avança clicando OK
  const selPa = criarEl('select', {
    name: 'pa',
    options: [
      { value: '', textContent: 'Selecione' },
      { value: '123', textContent: 'EXAMES ULTRA-SONOGRAFICOS' }
    ]
  });
  const inpCid = criarEl('input', { name: 'cid10', type: 'text' });
  const inpProf = criarEl('input', { name: 'nomeprofsol', type: 'text' });
  const btnOk = criarEl('input', { type: 'button', value: 'OK' });
  const c3 = criarTelaSisreg('/cgi-bin/marcar', [selPa, inpCid, inpProf, btnOk]);
  c3.window.__manoMontarPainelFlutuante(payload);
  const r3 = c3.window.__regulaAiIniciarTurbo({ imediato: true });
  assert.equal(r3.ok, true);
  assert.equal(btnOk._clicks, 1);

  // Etapa 4 (exame encontrado sem aviso): avança clicando Avançar
  const trCb = criarEl('tr');
  const tdCb = criarEl('td');
  const cb1 = criarEl('input', { name: 'pa1401998', type: 'checkbox' });
  tdCb.appendChild(cb1);
  const tdNm = criarEl('td', { textContent: 'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL' });
  trCb.appendChild(tdCb);
  trCb.appendChild(tdNm);
  const tblCb = criarEl('table');
  tblCb.appendChild(trCb);
  const btnAv4 = criarEl('input', { type: 'button', value: 'Continuar' });
  const c4 = criarTelaSisreg('/cgi-bin/marcar', [tblCb, btnAv4]);
  c4.window.__manoMontarPainelFlutuante(payload);
  const r4 = c4.window.__regulaAiIniciarTurbo({ imediato: true });
  assert.equal(r4.ok, true);
  assert.equal(cb1.checked, true);
  assert.equal(btnAv4._clicks, 1);

  // Etapa 5 (marcar_final): preenche observacao, DESLIGA Turbo e NUNCA clica em btnEnviar
  const taObs = criarEl('textarea', { name: 'observacao' });
  const btnEnviar = criarEl('input', { id: 'btnEnviar', name: 'btnEnviar', type: 'button', value: 'Enviar' });
  const c5 = criarTelaSisreg('/cgi-bin/marcar', [taObs, btnEnviar]);
  c5.window.__manoMontarPainelFlutuante(payload);
  c5.window.__manoFloatUiState.turbo = {
    ativo: true,
    iniciado_em: Date.now(),
    expira_em: Date.now() + 60000,
    payload_key: '42|5000',
    etapa_atual: 'marcar_procedimentos',
    etapas_avancadas: ['cadweb_busca', 'cadweb_confirmacao', 'marcar_passo1', 'marcar_procedimentos']
  };
  const r5 = c5.window.__regulaAiExecutarPassoTurbo({ imediato: true });
  assert.equal(r5.ativo, false);
  assert.equal(taObs.value, 'Obs ficticia');
  assert.equal(btnEnviar._clicks, 0);
  assert.equal(r5.motivo.includes('Etapa 5/5'), true);
});

test('RegulaAí v1.7.7 Turbo: para imediatamente em bairro fora da área, unidade pendente, exame não encontrado e anti-loop', () => {
  // 1) Bairro fora da área (BOA VIAGEM)
  const tblB = criarEl('table');
  const trB = criarEl('tr');
  const tdBLbl = criarEl('td', { textContent: 'Bairro:' });
  const tdBVal = criarEl('td', { textContent: 'BOA VIAGEM' });
  tdBLbl.nextElementSibling = tdBVal;
  trB.appendChild(tdBLbl);
  trB.appendChild(tdBVal);
  tblB.appendChild(trB);
  const btnCont = criarEl('input', { name: 'btn_continuar', type: 'button', value: 'Continuar' });
  const cB = criarTelaSisreg('/cgi-bin/cadweb50', [tblB, btnCont]);
  cB.window.__manoMontarPainelFlutuante({ patient_id: 1, enviado_em: 1 });
  const rB = cB.window.__regulaAiIniciarTurbo({ imediato: true });
  assert.equal(rB.ativo, false);
  assert.equal(btnCont._clicks, 0);
  assert.equal(rB.motivo.includes('bairro'), true);

  // 2) Etapa 3: upsexec obrigatório sem escolha -> PARA
  const selPa = criarEl('select', { name: 'pa', options: [{ value: '1', textContent: 'CARDIOLOGIA' }] });
  const selUps = criarEl('select', {
    name: 'upsexec',
    value: '',
    options: [
      { value: '', textContent: 'Selecione' },
      { value: 'u1', textContent: 'UNIDADE A' },
      { value: 'u2', textContent: 'UNIDADE B' }
    ]
  });
  const inpProf = criarEl('input', { name: 'nomeprofsol', type: 'text' });
  const btnOk = criarEl('input', { type: 'button', value: 'OK' });
  const c3 = criarTelaSisreg('/cgi-bin/marcar', [selPa, selUps, inpProf, btnOk]);
  c3.window.__manoMontarPainelFlutuante({
    patient_id: 2, enviado_em: 2, pa: 'CARDIOLOGIA', nomeprofsol: 'DR TESTE'
  });
  const r3 = c3.window.__regulaAiIniciarTurbo({ imediato: true });
  assert.equal(r3.ativo, false);
  assert.equal(btnOk._clicks, 0);
  assert.equal(r3.motivo.includes('unidade'), true);

  // 3) Etapa 4: exame não encontrado -> PARA
  const trCb = criarEl('tr');
  const tdCb = criarEl('td');
  const cb1 = criarEl('input', { name: 'pa111', type: 'checkbox' });
  tdCb.appendChild(cb1);
  trCb.appendChild(tdCb);
  trCb.appendChild(criarEl('td', { textContent: 'HEMOGRAMA COMPLETO' }));
  const btnAv4 = criarEl('input', { type: 'button', value: 'Continuar' });
  const c4 = criarTelaSisreg('/cgi-bin/marcar', [trCb, btnAv4]);
  c4.window.__manoMontarPainelFlutuante({
    patient_id: 3, enviado_em: 3, procedimento_nome: 'EXAME INEXISTENTE XYZ'
  });
  const r4 = c4.window.__regulaAiIniciarTurbo({ imediato: true });
  assert.equal(r4.ativo, false);
  assert.equal(btnAv4._clicks, 0);

  // 4) Anti-loop: se a mesma etapa já foi avançada, PARA
  const inpCns = criarEl('input', { name: 'nu_cns', type: 'text' });
  const btnPesq = criarEl('input', { name: 'btn_pesquisar', type: 'button', value: 'Pesquisar' });
  const cLoop = criarTelaSisreg('/cgi-bin/cadweb50', [inpCns, btnPesq]);
  cLoop.window.__manoMontarPainelFlutuante({ patient_id: 4, enviado_em: 4, nu_cns: '700000000000001' });
  cLoop.window.__manoFloatUiState.turbo = {
    ativo: true,
    iniciado_em: Date.now(),
    expira_em: Date.now() + 60000,
    payload_key: '4|4',
    etapa_atual: 'cadweb_busca',
    etapas_avancadas: ['cadweb_busca']
  };
  const rLoop = cLoop.window.__regulaAiExecutarPassoTurbo({ imediato: true });
  assert.equal(rLoop.ativo, false);
  assert.equal(btnPesq._clicks, 0);
  assert.equal(rLoop.motivo.includes('mesma tela'), true);
});

test('RegulaAí v1.7.7 background.js: sanitizarEstadoTurbo nunca grava dados de paciente', () => {
  const sandbox = {
    Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise, console,
    chrome: undefined
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(BG_JS, sandbox);

  const out = sandbox.__regulaAiSanitizarTurbo({
    ativo: true,
    payload_key: '42|5000',
    etapa_atual: 'cadweb_busca',
    etapas_avancadas: ['cadweb_busca', 'invalida_xyz'],
    nome_paciente: 'SEGREDO',
    nu_cns: '700000000000001',
    cpf: '12345678901'
  });
  assert.equal(out.ativo, true);
  assert.equal(out.payload_key, '42|5000');
  assert.equal(JSON.stringify(out.etapas_avancadas), JSON.stringify(['cadweb_busca']));
  assert.equal('nome_paciente' in out, false);
  assert.equal('nu_cns' in out, false);
  assert.equal('cpf' in out, false);
});
