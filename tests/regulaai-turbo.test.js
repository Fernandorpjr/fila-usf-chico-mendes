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
    classList: {
      add(c) {
        const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        set.add(c);
        el.className = Array.from(set).join(' ');
      },
      remove(c) {
        const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        set.delete(c);
        el.className = Array.from(set).join(' ');
      },
      contains(c) {
        return String(el.className || '').split(/\s+/).filter(Boolean).includes(c);
      }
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

test('RegulaAí v1.8.3: layout translúcido com slider, CNS em blocos, modo compacto, recolhido e botão Turbo', () => {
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

test('RegulaAí v1.8.3 Turbo: avança Etapas 1→2→3→4 e para na Etapa 5 sem clicar em Enviar', () => {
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

test('RegulaAí v1.8.3 Turbo: para imediatamente em bairro fora da área, unidade pendente, exame não encontrado e anti-loop', () => {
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

test('RegulaAí v1.8.3 background.js: sanitizarEstadoTurbo nunca grava dados de paciente', () => {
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

test('RegulaAí v1.8.3 regressão: cabeçalho compacto sem sobreposição, transparência real em todas as partes e feedback visível no compacto', () => {
  const inpCns = criarEl('input', { name: 'nu_cns', type: 'text' });
  const btnPesq = criarEl('input', { name: 'btn_pesquisar', type: 'button', value: 'Pesquisar' });
  const ctx = criarTelaSisreg('/cgi-bin/cadweb50', [inpCns, btnPesq]);

  ctx.window.__manoMontarPainelFlutuante({
    patient_id: 7,
    enviado_em: 7000,
    nome_paciente: 'PACIENTE COMPACTO TESTE',
    nu_cns: '700501575645750'
  });

  const box = ctx.document.getElementById('mano-float-widget');
  const miniSteps = ctx.document.getElementById('mano-float-hdr-mini-steps');
  const fb = ctx.document.getElementById('mano-float-feedback');
  const corpo = ctx.document.getElementById('mano-float-body');

  // Mini-etapas e feedback devem ser filhos diretos do widget (nunca dentro de .mf-hdr-brand ou #mano-float-body)
  assert.equal(miniSteps.parentElement, box);
  assert.equal(fb.parentElement, box);
  assert.equal(box.style.width, '336px');

  // Minimiza para modo compacto: largura continua 336px e feedback continua visível fora do corpo oculto
  const btnMin = ctx.document.getElementById('mano-float-min');
  (btnMin._events.click || []).forEach(fn => fn());
  assert.equal(corpo.hidden, true);
  assert.equal(miniSteps.hidden, false);
  assert.equal(box.style.width, '336px');

  // Ajusta slider para 50%: todas as variáveis de transparência são atualizadas
  const slider = ctx.document.getElementById('mano-float-opacity-slider');
  (slider._events.mousedown || []).forEach(fn => fn());
  assert.equal(box.classList.contains('is-adjusting-opacity'), true);
  slider.value = '50';
  (slider._events.input || []).forEach(fn => fn());
  (slider._events.mouseup || []).forEach(fn => fn());
  assert.equal(box.classList.contains('is-adjusting-opacity'), false);
  assert.equal(box.style['--mf-bg-alpha'], '0.5');
  assert.equal(box.style['--mf-card-alpha'], '0.4');
  assert.equal(box.style['--mf-hdr-alpha'], '0.64');
  assert.equal(box.style['--mf-hover-alpha'], '0.64');
  assert.equal(box.style['--mf-hover-card-alpha'], '0.56');
  assert.equal(box.style['--mf-mini-alpha'], '0.07');

  // CSS usa as variáveis em cards e cabeçalho, e evita hover forçado durante ajuste do slider
  assert.equal(CONTENT_JS.includes('var(--mf-card-alpha'), true);
  assert.equal(CONTENT_JS.includes('var(--mf-hdr-alpha'), true);
  assert.equal(CONTENT_JS.includes('#mano-float-widget:hover:not(.is-adjusting-opacity)'), true);
});

test('RegulaAí v1.8.3 regressão Turbo: Etapa 4 com max_count=1 após auto-preenchimento avança sem falso limite', () => {
  const payload = {
    patient_id: 99,
    enviado_em: 9900,
    nome_paciente: 'PACIENTE MAX COUNT',
    procedimento_nome: 'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL'
  };
  const trCb = criarEl('tr');
  const tdCb = criarEl('td');
  const cb1 = criarEl('input', { name: 'pa1401998', type: 'checkbox' });
  tdCb.appendChild(cb1);
  trCb.appendChild(tdCb);
  trCb.appendChild(criarEl('td', { textContent: 'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL' }));
  const tblCb = criarEl('table');
  tblCb.appendChild(trCb);
  const maxEl = criarEl('input', { name: 'max_count', type: 'text', value: '1' });
  const countEl = criarEl('input', { name: 'count', type: 'text', value: '0' });
  const btnAv4 = criarEl('input', { type: 'button', value: 'Continuar' });

  const c4 = criarTelaSisreg('/cgi-bin/marcar', [tblCb, maxEl, countEl, btnAv4]);
  // Auto-preenchimento inicial marca o único exame (totalMarcados === max_count === 1)
  c4.window.__manoMontarPainelFlutuante(payload);
  assert.equal(cb1.checked, true);
  assert.equal(countEl.value, '1');

  // Acionar Turbo na sequência NÃO pode acusar falso "Limite máximo (1)"
  const r4 = c4.window.__regulaAiIniciarTurbo({ imediato: true });
  assert.equal(r4.ok, true);
  assert.equal(btnAv4._clicks, 1);
});

test('RegulaAí v1.8.3 regressão Turbo: Etapa 3 com "TODAS" em upsexec/centralexec avança, mas "Selecione" bloqueia', () => {
  const payload = {
    patient_id: 100,
    enviado_em: 10000,
    pa: 'CARDIOLOGIA',
    nomeprofsol: 'DRA TESTE'
  };

  // Caso 1: padrão "TODAS" (filtro opcional do SISREG) -> DEVE avançar
  const selPa1 = criarEl('select', { name: 'pa', options: [{ value: '1', textContent: 'CARDIOLOGIA' }] });
  const selUps1 = criarEl('select', {
    name: 'upsexec',
    value: '',
    selectedIndex: 0,
    options: [
      { value: '', textContent: 'TODAS' },
      { value: 'u1', textContent: 'UNIDADE A' },
      { value: 'u2', textContent: 'UNIDADE B' }
    ]
  });
  const selCentral1 = criarEl('select', {
    name: 'centralexec',
    value: '',
    selectedIndex: 0,
    options: [
      { value: '', textContent: 'TODAS AS CENTRAIS' },
      { value: 'c1', textContent: 'CENTRAL 1' },
      { value: 'c2', textContent: 'CENTRAL 2' }
    ]
  });
  const inpProf1 = criarEl('input', { name: 'nomeprofsol', type: 'text' });
  const btnOk1 = criarEl('input', { type: 'button', value: 'OK' });
  const cTodas = criarTelaSisreg('/cgi-bin/marcar', [selPa1, selUps1, selCentral1, inpProf1, btnOk1]);
  cTodas.window.__manoMontarPainelFlutuante(payload);
  const rTodas = cTodas.window.__regulaAiIniciarTurbo({ imediato: true });
  assert.equal(rTodas.ok, true);
  assert.equal(btnOk1._clicks, 1);

  // Caso 2: padrão "Selecione" -> DEVE bloquear
  const selPa2 = criarEl('select', { name: 'pa', options: [{ value: '1', textContent: 'CARDIOLOGIA' }] });
  const selUps2 = criarEl('select', {
    name: 'upsexec',
    value: '',
    selectedIndex: 0,
    options: [
      { value: '', textContent: 'Selecione' },
      { value: 'u1', textContent: 'UNIDADE A' },
      { value: 'u2', textContent: 'UNIDADE B' }
    ]
  });
  const inpProf2 = criarEl('input', { name: 'nomeprofsol', type: 'text' });
  const btnOk2 = criarEl('input', { type: 'button', value: 'OK' });
  const cSel = criarTelaSisreg('/cgi-bin/marcar', [selPa2, selUps2, inpProf2, btnOk2]);
  cSel.window.__manoMontarPainelFlutuante(payload);
  const rSel = cSel.window.__regulaAiIniciarTurbo({ imediato: true });
  assert.equal(rSel.ativo, false);
  assert.equal(btnOk2._clicks, 0);
});

test('RegulaAí v1.7.9 regressão Turbo: feedback de parada aparece no modo compacto fora do corpo oculto', () => {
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

  // Minimiza para modo compacto antes de acionar Turbo
  const btnMin = cB.document.getElementById('mano-float-min');
  (btnMin._events.click || []).forEach(fn => fn());
  assert.equal(cB.document.getElementById('mano-float-body').hidden, true);

  const cmpTurbo = cB.document.getElementById('mano-float-cmp-turbo');
  (cmpTurbo._events.click || []).forEach(fn => fn());

  const fb = cB.document.getElementById('mano-float-feedback');
  assert.equal(fb.parentElement, cB.document.getElementById('mano-float-widget'));
  assert.equal(fb.hidden, false);
  assert.equal(fb.textContent.includes('bairro'), true);
  assert.equal(btnCont._clicks, 0);
});

test('RegulaAí v1.8.0: painel na margem externa (window.top.document) substitui widget antigo e preserva posLeft/posTop', () => {
  const mkDoc = () => {
    const head = criarEl('head');
    const body = criarEl('body');
    const root = criarEl('html');
    root.appendChild(head);
    root.appendChild(body);
    return {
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
      addEventListener() {},
      removeEventListener() {}
    };
  };

  const topDoc = mkDoc();
  const topWin = {
    location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/index' },
    document: topDoc,
    innerWidth: 1600,
    innerHeight: 900,
    addEventListener() {},
    removeEventListener() {}
  };

  const montarIframe = (pathname, els) => {
    const iframeDoc = mkDoc();
    for (const e of els) iframeDoc.body.appendChild(e);
    const iframeWin = {
      location: { host: 'sisregiii.saude.gov.br', pathname },
      name: 'f_principal',
      top: topWin,
      innerWidth: 980,
      innerHeight: 700,
      addEventListener() {},
      removeEventListener() {}
    };
    const sb = {
      window: iframeWin,
      document: iframeDoc,
      Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise,
      parseInt,
      Event: function Event(t) { this.type = t; },
      console,
      chrome: undefined
    };
    sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(CONTENT_JS, sb);
    return { iframeWin, iframeDoc };
  };

  // Widget antigo pertencente a outro iframe
  const oldWidget = criarEl('div', { id: 'mano-float-widget' });
  oldWidget.__manoOwnerWin = { outro: true };
  topDoc.body.appendChild(oldWidget);

  const inpCns = criarEl('input', { name: 'nu_cns', type: 'text' });
  const btnPesq = criarEl('input', { name: 'btn_pesquisar', type: 'button', value: 'Pesquisar' });
  const f1 = montarIframe('/cgi-bin/cadweb50', [inpCns, btnPesq]);
  assert.equal(f1.iframeWin.__regulaAiObterHostUi().externo, true);
  f1.iframeWin.__manoMontarPainelFlutuante({ patient_id: 1, enviado_em: 1, nu_cns: '700501575645750' });

  // Widget deve estar no topDoc.body (margem externa), não no iframeDoc.body, e ter substituído o antigo
  assert.equal(f1.iframeDoc.getElementById('mano-float-widget'), null);
  const wTop = topDoc.getElementById('mano-float-widget');
  assert.ok(wTop);
  assert.notEqual(wTop, oldWidget);
  assert.equal(wTop.__manoOwnerWin, f1.iframeWin);

  // background.js sanitizarUiPrefs preserva posLeft/posTop válidos e rejeita lixo
  const bgSb = {
    Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise, console, chrome: undefined
  };
  bgSb.globalThis = bgSb;
  vm.createContext(bgSb);
  vm.runInContext(BG_JS, bgSb);
  const prefsOk = bgSb.__regulaAiSanitizarUiPrefs({ opacidade: 70, compacto: true, posLeft: 1210, posTop: 140 });
  assert.deepEqual(JSON.parse(JSON.stringify(prefsOk)), { opacidade: 70, compacto: true, posLeft: 1210, posTop: 140, dock: '', ambVisualLimpo: true, ambFiltrosRecolhidos: false });
  const prefsBad = bgSb.__regulaAiSanitizarUiPrefs({ opacidade: 10, compacto: false, posLeft: -5, posTop: 99999 });
  assert.equal(prefsBad.opacidade, 35);
  assert.equal(prefsBad.posLeft, null);
  assert.equal(prefsBad.posTop, null);
});

test('RegulaAí v1.8.0 Monitor SISREG (Opção A): detecta compatibilidade, ausência de campo, data de avisos e sanitiza sem PII', () => {
  // 1) Tela íntegra (Etapa 1) -> alterado: false e selo SISREG OK
  const inpCns = criarEl('input', { name: 'nu_cns', type: 'text' });
  const btnPesq = criarEl('input', { name: 'btn_pesquisar', type: 'button', value: 'Pesquisar' });
  const ctxOk = criarTelaSisreg('/cgi-bin/cadweb50', [inpCns, btnPesq]);
  const monOk = ctxOk.window.__regulaAiVerificarSisregMonitor(null);
  assert.equal(monOk.alterado, false);
  assert.equal(monOk.camposAusentes.length, 0);
  ctxOk.window.__manoMontarPainelFlutuante(null, null);
  const btnStOk = ctxOk.document.getElementById('mano-float-sisreg-status');
  assert.ok(btnStOk);
  assert.equal(btnStOk.textContent.includes('SISREG'), true);
  assert.equal(String(btnStOk.className).includes('is-alert'), false);

  // 2) Tela com campo esperado ausente (Etapa 3 sem select[name="pa"]) -> alterado: true e selo alerta
  const inpCid = criarEl('input', { name: 'cid10', type: 'text' });
  const inpProf = criarEl('input', { name: 'nomeprofsol', type: 'text' });
  const ctxAlt = criarTelaSisreg('/cgi-bin/marcar', [inpCid, inpProf]);
  const monAlt = ctxAlt.window.__regulaAiVerificarSisregMonitor(null);
  assert.equal(monAlt.alterado, true);
  assert.equal(monAlt.camposAusentes.includes('pa'), true);
  ctxAlt.window.__manoFloatUiState.monitor = monAlt;
  ctxAlt.window.__manoMontarPainelFlutuante(null, null);
  const btnStAlt = ctxAlt.document.getElementById('mano-float-sisreg-status');
  assert.equal(btnStAlt.textContent.includes('SISREG mudou'), true);
  assert.equal(String(btnStAlt.className).includes('is-alert'), true);

  // 3) Tela /cgi-bin/avisos extrai data mais recente
  const pAviso = criarEl('p', { textContent: 'Aviso de 10/11/2026 e nova nota em 28/12/2026.' });
  const ctxAv = criarTelaSisreg('/cgi-bin/avisos', [pAviso]);
  assert.equal(ctxAv.window.__regulaAiExtrairDataAvisos(), '28/12/2026');

  // 4) background.js sanitizarMonitorSisreg bloqueia PII e campos inválidos
  const bgSb = {
    Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise, console, chrome: undefined
  };
  bgSb.globalThis = bgSb;
  vm.createContext(bgSb);
  vm.runInContext(BG_JS, bgSb);
  const mSan = bgSb.__regulaAiSanitizarMonitor({
    dataAvisoSisreg: '28/12/2026',
    docModificado: 'invalido',
    alterado: true,
    telaAlterada: 'marcar_passo1',
    camposAusentes: ['pa', 'campo com espaco'],
    assinaturas: { marcar_passo1: 'abc123', tela_falsa: 'xyz' },
    nome_paciente: 'SEGREDO',
    nu_cns: '700000000000001'
  });
  assert.equal(mSan.dataAvisoSisreg, '28/12/2026');
  assert.equal(mSan.docModificado, '');
  assert.equal(JSON.stringify(mSan.camposAusentes), JSON.stringify(['pa']));
  assert.equal(mSan.assinaturas.marcar_passo1, 'abc123');
  assert.equal(mSan.assinaturas.tela_falsa, undefined);
  assert.equal('nome_paciente' in mSan, false);
  assert.equal('nu_cns' in mSan, false);
});

test('RegulaAí v1.8.3 regressão bordas: montagem em <html>, z-index máximo, dock 1 clique, drag blindado contra iframe e limpeza no pagehide', () => {
  // CSS blindado contra overlay/pointer-events
  assert.equal(CONTENT_JS.includes('z-index: 2147483647 !important;'), true);
  assert.equal(CONTENT_JS.includes('#mano-float-widget button *, #mano-float-reabrir *'), true);
  assert.equal(CONTENT_JS.includes('pointer-events: none !important;'), true);

  const iframePrincipal = criarEl('iframe', { name: 'f_principal' });
  iframePrincipal.style.pointerEvents = 'auto';

  const mkDoc = (withIframe = false) => {
    const head = criarEl('head');
    const body = criarEl('body');
    if (withIframe) body.appendChild(iframePrincipal);
    const root = criarEl('html');
    root.appendChild(head);
    root.appendChild(body);
    const listeners = {};
    return {
      head,
      body,
      documentElement: root,
      _listeners: listeners,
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
      querySelectorAll(sel) {
        if (sel === 'iframe') {
          const out = [];
          const w = n => {
            for (const ch of n.children || []) {
              if (ch.tagName === 'IFRAME') out.push(ch);
              w(ch);
            }
          };
          w(root);
          return out;
        }
        return root.querySelectorAll(sel);
      },
      addEventListener(ev, fn) {
        if (!listeners[ev]) listeners[ev] = [];
        listeners[ev].push(fn);
      },
      removeEventListener(ev, fn) {
        if (!listeners[ev]) return;
        listeners[ev] = listeners[ev].filter(f => f !== fn);
      }
    };
  };

  const topDoc = mkDoc(true);
  const topWinListeners = {};
  const topWin = {
    location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/index' },
    document: topDoc,
    innerWidth: 1600,
    innerHeight: 900,
    addEventListener(ev, fn) {
      if (!topWinListeners[ev]) topWinListeners[ev] = [];
      topWinListeners[ev].push(fn);
    },
    removeEventListener(ev, fn) {
      if (!topWinListeners[ev]) return;
      topWinListeners[ev] = topWinListeners[ev].filter(f => f !== fn);
    }
  };

  const iframeDoc = mkDoc(false);
  const iframeListeners = {};
  const iframeWin = {
    location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/cadweb50' },
    name: 'f_principal',
    top: topWin,
    innerWidth: 980,
    innerHeight: 700,
    addEventListener(ev, fn) {
      if (!iframeListeners[ev]) iframeListeners[ev] = [];
      iframeListeners[ev].push(fn);
    },
    removeEventListener() {}
  };
  iframeDoc.body.appendChild(criarEl('input', { name: 'nu_cns', type: 'text' }));
  iframeDoc.body.appendChild(criarEl('input', { name: 'btn_pesquisar', type: 'button', value: 'Pesquisar' }));

  const sb = {
    window: iframeWin,
    document: iframeDoc,
    Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise,
    parseInt,
    Event: function Event(t) { this.type = t; },
    console,
    chrome: undefined
  };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(CONTENT_JS, sb);

  const box = topDoc.getElementById('mano-float-widget');
  assert.ok(box);
  // Montado em <html> (documentElement), escapando de overflow/z-index do <body>
  assert.equal(box.parentElement, topDoc.documentElement);

  // Botão dock cicla right -> left -> bottom sem travar minimizar/fechar
  const btnDock = topDoc.getElementById('mano-float-dock');
  assert.ok(btnDock);
  (btnDock._events.click || []).forEach(fn => fn());
  assert.equal(box.style.right, '12px');
  assert.equal(box.style.top, '88px');
  (btnDock._events.click || []).forEach(fn => fn());
  assert.equal(box.style.left, '12px');
  assert.equal(box.style.top, '88px');
  (btnDock._events.click || []).forEach(fn => fn());
  assert.equal(box.style.right, '16px');
  assert.equal(box.style.bottom, '16px');

  // Minimizar continua funcionando normalmente após encaixar nas bordas
  const btnMin = topDoc.getElementById('mano-float-min');
  (btnMin._events.click || []).forEach(fn => fn());
  assert.equal(topDoc.getElementById('mano-float-body').hidden, true);

  // Arraste desabilita pointer-events do iframe e restaura quando buttons===0
  const hdr = topDoc.getElementById('mano-float-hdr');
  box.getBoundingClientRect = () => ({ left: 100, top: 100 });
  (hdr._events.mousedown || []).forEach(fn => fn({ target: hdr, clientX: 120, clientY: 120 }));
  assert.equal(iframePrincipal.style.pointerEvents, 'none');
  (topDoc._listeners.mousemove || []).forEach(fn => fn({ clientX: 300, clientY: 180, buttons: 0 }));
  assert.equal(iframePrincipal.style.pointerEvents, 'auto');

  // pagehide do iframe remove o painel órfão (zero painel zumbi)
  (iframeListeners.pagehide || []).forEach(fn => fn());
  assert.equal(topDoc.getElementById('mano-float-widget'), null);

  // background.js sanitizarUiPrefs valida dock
  const bgSb = {
    Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise, console, chrome: undefined
  };
  bgSb.globalThis = bgSb;
  vm.createContext(bgSb);
  vm.runInContext(BG_JS, bgSb);
  assert.equal(bgSb.__regulaAiSanitizarUiPrefs({ dock: 'right' }).dock, 'right');
  assert.equal(bgSb.__regulaAiSanitizarUiPrefs({ dock: 'left' }).dock, 'left');
  assert.equal(bgSb.__regulaAiSanitizarUiPrefs({ dock: 'bottom' }).dock, 'bottom');
  assert.equal(bgSb.__regulaAiSanitizarUiPrefs({ dock: 'invalido' }).dock, '');
});
