const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension', 'mano-sisreg-teste');
const CONTENT_JS = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');

function criarElementoMock(tag, opts = {}) {
  const attrs = { ...(opts.attrs || {}) };
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    id: opts.id || '',
    name: opts.name || attrs.name || '',
    type: opts.type || attrs.type || '',
    className: opts.className || '',
    value: opts.value !== undefined ? String(opts.value) : '',
    textContent: opts.textContent !== undefined ? String(opts.textContent) : '',
    disabled: Boolean(opts.disabled),
    readOnly: Boolean(opts.readOnly),
    hidden: Boolean(opts.hidden),
    style: {
      setProperty(k, v) { this[k] = v; }
    },
    children: [],
    parentElement: null,
    parentNode: null,
    _events: {},
    _clicks: 0,
    get firstChild() { return this.children[0] || null; },
    appendChild(child) {
      if (!child) return child;
      child.parentElement = this;
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      return child;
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
    click() {
      this._clicks += 1;
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel.includes('#mano-float-widget') && cur.id === 'mano-float-widget') return cur;
        if (sel.includes('#mano-float-reabrir') && cur.id === 'mano-float-reabrir') return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(sel) {
      const list = this.querySelectorAll(sel);
      return list[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const seletores = String(sel || '').split(',').map(s => s.trim()).filter(Boolean);
      const casa = (node, s) => {
        if (s === 'table.table_listagem') return node.tagName === 'TABLE' && String(node.className).split(/\s+/).includes('table_listagem');
        if (s === 'table') return node.tagName === 'TABLE';
        if (s === 'tr') return node.tagName === 'TR';
        if (s === 'td') return node.tagName === 'TD';
        if (s === 'th') return node.tagName === 'TH';
        if (s === 'select') return node.tagName === 'SELECT';
        if (s === 'textarea') return node.tagName === 'TEXTAREA';
        if (s === 'button') return node.tagName === 'BUTTON';
        if (s === '.mf-stepper-dots') return String(node.className).split(/\s+/).includes('mf-stepper-dots');
        if (s.startsWith('#')) return node.id === s.slice(1);
        const mTagAttr = s.match(/^([a-z]+)?\[name="([^"]+)"\]$/i);
        if (mTagAttr) {
          const okTag = !mTagAttr[1] || node.tagName === mTagAttr[1].toUpperCase();
          return okTag && node.getAttribute('name') === mTagAttr[2];
        }
        const mType = s.match(/^input\[type="([^"]+)"\]$/i);
        if (mType) return node.tagName === 'INPUT' && String(node.getAttribute('type') || 'text').toLowerCase() === mType[1].toLowerCase();
        const mTagType = s.match(/^textarea\[name="([^"]+)"\]$/i);
        if (mTagType) return node.tagName === 'TEXTAREA' && node.getAttribute('name') === mTagType[1];
        return false;
      };
      const visitar = node => {
        for (const ch of node.children) {
          if (seletores.some(s => casa(ch, s))) out.push(ch);
          visitar(ch);
        }
      };
      visitar(this);
      return out;
    }
  };
  return el;
}

function criarContextoSisregAmb({ pathname = '/cgi-bin/gerenciador_solicitacao', cnsInicial = '', comResultados = true, telaFinal = false } = {}) {
  const head = criarElementoMock('head');
  const body = criarElementoMock('body');

  const inpCns = criarElementoMock('input', { name: 'cns_paciente', type: 'text', value: cnsInicial });
  const btnPesq = criarElementoMock('input', { name: 'pesquisar', type: 'button', value: 'PESQUISAR' });
  const btnLimpa = criarElementoMock('input', { name: 'limpa', type: 'button', value: 'LIMPAR' });
  const btnImprimir = criarElementoMock('input', { name: 'imprimir', type: 'button', value: 'IMPRIMIR' });

  // 1a table.table_listagem = formulário de filtro (contém input[name="cns_paciente"] e pesquisar)
  const tblFiltro = criarElementoMock('table', { className: 'table_listagem' });
  const trFiltro = criarElementoMock('tr');
  const tdFiltro1 = criarElementoMock('td');
  tdFiltro1.appendChild(inpCns);
  const tdFiltro2 = criarElementoMock('td');
  tdFiltro2.appendChild(btnPesq);
  tdFiltro2.appendChild(btnLimpa);
  tdFiltro2.appendChild(btnImprimir);
  trFiltro.appendChild(tdFiltro1);
  trFiltro.appendChild(tdFiltro2);
  tblFiltro.appendChild(trFiltro);

  if (telaFinal) {
    const obs = criarElementoMock('textarea', { name: 'observacao' });
    const btnEnviar = criarElementoMock('input', { id: 'btnEnviar', name: 'btnEnviar', type: 'button', value: 'Enviar' });
    body.appendChild(obs);
    body.appendChild(btnEnviar);
  } else {
    body.appendChild(tblFiltro);
  }

  // 2a table.table_listagem = resultados CGI somente com <td> (ZERO <th>)
  const linhasResultado = [];
  if (comResultados && !telaFinal) {
    const tblRes = criarElementoMock('table', { className: 'table_listagem' });
    const mkRow = (cels, cls = '') => {
      const tr = criarElementoMock('tr', { className: cls });
      for (const txt of cels) {
        const td = criarElementoMock('td', { textContent: txt });
        tr.appendChild(td);
      }
      tblRes.appendChild(tr);
      return tr;
    };
    mkRow(['Solicitação', 'Paciente', 'Procedimento', 'Data', 'Situação'], 'cabecalho');
    linhasResultado.push(mkRow(['123456789', 'PACIENTE A', 'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL', '10/12/2026 08:30', 'AGENDADO']));
    linhasResultado.push(mkRow(['987654321', 'PACIENTE A', 'CONSULTA EM CARDIOLOGIA', '15/12/2026', 'PENDENTE']));
    linhasResultado.push(mkRow(['555666777', 'PACIENTE A', 'RESSONANCIA MAGNETICA CRANIO', '05/12/2026', 'DEVOLVIDO / SOLIC. NEGADA']));
    linhasResultado.push(mkRow(['444555666', 'PACIENTE A', 'HEMOGRAMA COMPLETO', '20/12/2026', 'AUTORIZADO']));
    linhasResultado.push(mkRow(['333222111', 'PACIENTE A', 'CONSULTA EM ORTOPEDIA', '01/12/2026', 'CANCELADO']));
    mkRow(['Total de registros: 5', ''], '');
    body.appendChild(tblRes);
  }

  const root = criarElementoMock('html');
  root.appendChild(head);
  root.appendChild(body);

  const document = {
    head,
    body,
    createElement: tag => criarElementoMock(tag),
    getElementById(id) {
      const encontrar = node => {
        for (const ch of node.children) {
          if (ch.id === id) return ch;
          const sub = encontrar(ch);
          if (sub) return sub;
        }
        return null;
      };
      return encontrar(root);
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
    window,
    document,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    RegExp,
    Promise,
    Event: function Event(type) { this.type = type; },
    console,
    chrome: undefined
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(CONTENT_JS, sandbox);

  return { window, document, inpCns, btnPesq, btnLimpa, btnImprimir, linhasResultado };
}

test('RegulaAí Fase 2B: detecta consulta_amb em /cgi-bin/gerenciador_solicitacao e valida CNS 15 digitos', () => {
  const ctx = criarContextoSisregAmb({ comResultados: false });
  assert.equal(ctx.window.__manoDetectarTelaSisreg(), 'consulta_amb');

  // Rejeita CPF de 11 dígitos
  const resCpf = ctx.window.__manoPreencherTelaSisreg({ cpf: '12345678901', nu_cns: '12345678901' });
  assert.equal(resCpf.ok, false);
  assert.equal(ctx.inpCns.value, '');
  assert.equal(resCpf.avisos[0].includes('somente CNS'), true);

  // Aceita CNS de 15 dígitos
  const resCns = ctx.window.__manoPreencherTelaSisreg({ cns: '7000 0000 0000 001' });
  assert.equal(resCns.ok, true);
  assert.equal(resCns.documentoTipo, 'CNS');
  assert.equal(ctx.inpCns.value, '700000000000001');
});

test('RegulaAí Fase 2B: avanco em consulta_amb clica apenas pesquisar e mantem marcar_final bloqueado', () => {
  const ctx = criarContextoSisregAmb({ comResultados: false });
  const resAv = ctx.window.__manoAvancarFaseSisreg();
  assert.equal(resAv.ok, true);
  assert.equal(resAv.tela, 'consulta_amb');
  assert.equal(ctx.btnPesq._clicks, 1);
  assert.equal(ctx.btnLimpa._clicks, 0);
  assert.equal(ctx.btnImprimir._clicks, 0);

  // Trava final permanece intacta
  const ctxFinal = criarContextoSisregAmb({ pathname: '/cgi-bin/marcar', telaFinal: true });
  assert.equal(ctxFinal.window.__manoDetectarTelaSisreg(), 'marcar_final');
  const resFinal = ctxFinal.window.__manoAvancarFaseSisreg();
  assert.equal(resFinal.ok, false);
  assert.equal(resFinal.bloqueado, true);
});

test('RegulaAí Fase 2B: parser local le tabela CGI sem <th>, ignora filtro, classifica status e destaca linhas', () => {
  const ctx = criarContextoSisregAmb({ cnsInicial: '700000000000001', comResultados: true });
  const res = ctx.window.__regulaAiExtrairResultadosAmb();

  assert.equal(res.total, 5);
  assert.equal(res.contadores.agendado, 2);
  assert.equal(res.contadores.pendente, 1);
  assert.equal(res.contadores.devolvido, 2);
  assert.equal(res.contadores.outro, 0);

  assert.equal(res.itens[0].codigo, '123456789');
  assert.equal(res.itens[0].categoria, 'agendado');
  assert.equal(res.itens[0].dataHora, '10/12/2026 08:30');
  assert.equal(res.itens[0].procedimento, 'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL');

  assert.equal(res.itens[2].codigo, '555666777');
  assert.equal(res.itens[2].categoria, 'devolvido');

  assert.equal(res.itens[4].codigo, '333222111');
  assert.equal(res.itens[4].categoria, 'devolvido');

  // Destaque colorido aplicado diretamente na <tr>
  assert.equal(ctx.linhasResultado[0].style.borderLeft, '4px solid #16a34a');
  assert.equal(ctx.linhasResultado[1].style.borderLeft, '4px solid #d97706');
  assert.equal(ctx.linhasResultado[2].style.borderLeft, '4px solid #dc2626');
});

test('RegulaAí Fase 2B: painel flutuante monta em consulta_amb com resumo colorido e sem WhatsApp', () => {
  const ctx = criarContextoSisregAmb({ cnsInicial: '', comResultados: true });
  const widget = ctx.window.__manoMontarPainelFlutuante(null, {
    cns: '700000000000001',
    nome_ref: 'PACIENTE A'
  });

  assert.ok(widget);
  assert.equal(widget.getAttribute('data-mano-tela'), 'consulta_amb');
  // Auto-preencheu CNS vazio com os 15 dígitos enviados pela aba AMB
  assert.equal(ctx.inpCns.value, '700000000000001');

  const ambResumo = ctx.document.getElementById('mano-float-amb-resumo');
  assert.ok(ambResumo);
  assert.equal(ambResumo.hidden, false);

  const stepperLbl = ctx.document.getElementById('mano-float-stepper-label');
  assert.equal(stepperLbl.textContent.includes('Consulta AMB'), true);

  const btnAvLbl = ctx.document.getElementById('mano-float-avancar-lbl');
  assert.equal(btnAvLbl.textContent, 'Pesquisar');

  // Zero WhatsApp no painel flutuante e no popup
  assert.equal(/whatsapp/i.test(CONTENT_JS), false);
  const popupJs = fs.readFileSync(path.join(EXT_DIR, 'popup.js'), 'utf8');
  assert.equal(/whatsapp/i.test(popupJs), false);
  assert.equal(popupJs.includes('consulta_amb'), true);
});

test('RegulaAí v1.7.2: destaca data nao vencida em verde e CAN em vermelho (sem falso positivo em CANCER/CANAL)', () => {
  const ctx = criarContextoSisregAmb({ cnsInicial: '700000000000001', comResultados: false });
  const tblRes = criarElementoMock('table', { className: 'table_listagem' });
  const mkRow = (cels, cls = '') => {
    const tr = criarElementoMock('tr', { className: cls });
    const tds = cels.map(txt => {
      const td = criarElementoMock('td', { textContent: txt });
      tr.appendChild(td);
      return td;
    });
    tblRes.appendChild(tr);
    return { tr, tds };
  };

  mkRow(['Solicitação', 'Paciente', 'Procedimento', 'Dt. Solic.', 'Dt. Agend.', 'Situação'], 'cabecalho');
  // 1) Data igual a hoje -> não vencida -> verde
  const rowHoje = mkRow(['111111101', 'PACIENTE T', 'EXAME LABORATORIAL', '01/12/2026', '28/12/2026', 'AGENDADO']);
  // 2) Linha com duas datas (solicitação passada + agendamento futuro) -> só a futura fica verde
  const rowFutura = mkRow(['111111102', 'PACIENTE T', 'CONSULTA OFTALMOLOGIA', '01/10/2026', '05/01/2027', 'MARCADO']);
  // 3) Data vencida (ontem) -> NÃO fica verde
  const rowVencida = mkRow(['111111103', 'PACIENTE T', 'EXAME RAIO X', '01/12/2026', '27/12/2026', 'PENDENTE']);
  // 4) Sigla CAN mesmo com data futura -> vermelho, e data NÃO fica verde
  const rowCan = mkRow(['111111104', 'PACIENTE T', 'ULTRASSOM ABDOMINAL', '01/12/2026', '10/01/2027', 'CAN']);
  // 5) Sigla CAN/NEG -> vermelho, e data NÃO fica verde
  const rowCanNeg = mkRow(['111111105', 'PACIENTE T', 'ECO CARDIOGRAMA', '01/12/2026', '12/01/2027', 'CAN/NEG']);
  // 6) Palavra CANCER e CANAL com data futura -> NÃO é CAN (verde, não vermelho!)
  const rowCancer = mkRow(['111111106', 'PACIENTE T', 'RASTREAMENTO CANCER DE MAMA E CANAL RADICULAR', '01/12/2026', '15/01/2027', 'AGENDADO']);
  // 7) Outro status sem palavra-chave conhecida, mas com data futura -> linha verde
  const rowOutroFut = mkRow(['111111107', 'PACIENTE T', 'CONSULTA EM DERMATOLOGIA', '01/12/2026', '20/01/2027', 'REGULACAO']);

  ctx.document.body.appendChild(tblRes);

  const refHoje = new Date(2026, 11, 28); // 28/12/2026 local
  const res = ctx.window.__regulaAiExtrairResultadosAmb(refHoje);

  assert.equal(res.total, 7);

  // 1) Hoje -> verde
  assert.equal(res.itens[0].dataHora, '28/12/2026');
  assert.equal(res.itens[0].dataNaoVencida, true);
  assert.equal(rowHoje.tds[4].style.backgroundColor, '#dcfce7');
  assert.equal(rowHoje.tds[4].style.color, '#14532d');
  assert.equal(rowHoje.tds[3].style.backgroundColor, undefined);

  // 2) Futura -> escolhe 05/01/2027, pinta só a célula futura
  assert.equal(res.itens[1].dataHora, '05/01/2027');
  assert.equal(res.itens[1].dataNaoVencida, true);
  assert.equal(rowFutura.tds[4].style.backgroundColor, '#dcfce7');
  assert.equal(rowFutura.tds[3].style.backgroundColor, undefined);

  // 3) Vencida -> não fica verde
  assert.equal(res.itens[2].dataHora, '27/12/2026');
  assert.equal(res.itens[2].dataNaoVencida, false);
  assert.equal(rowVencida.tds[4].style.backgroundColor, undefined);

  // 4) CAN -> vermelho, data NÃO fica verde
  assert.equal(res.itens[3].categoria, 'devolvido');
  assert.equal(res.itens[3].dataNaoVencida, false);
  assert.equal(rowCan.tr.style.borderLeft, '4px solid #dc2626');
  assert.equal(rowCan.tds[5].style.color, '#991b1b');
  assert.equal(rowCan.tds[4].style.backgroundColor, undefined);

  // 5) CAN/NEG -> vermelho, data NÃO fica verde
  assert.equal(res.itens[4].categoria, 'devolvido');
  assert.equal(res.itens[4].dataNaoVencida, false);
  assert.equal(rowCanNeg.tr.style.borderLeft, '4px solid #dc2626');
  assert.equal(rowCanNeg.tds[5].style.color, '#991b1b');
  assert.equal(rowCanNeg.tds[4].style.backgroundColor, undefined);

  // 6) CANCER / CANAL -> sem falso positivo de CAN
  assert.equal(res.itens[5].categoria, 'agendado');
  assert.equal(res.itens[5].dataNaoVencida, true);
  assert.equal(rowCancer.tr.style.borderLeft, '4px solid #16a34a');
  assert.equal(rowCancer.tds[4].style.backgroundColor, '#dcfce7');

  // 7) Outro com data futura -> linha e data em verde
  assert.equal(res.itens[6].categoria, 'outro');
  assert.equal(res.itens[6].dataNaoVencida, true);
  assert.equal(rowOutroFut.tr.style.borderLeft, '4px solid #16a34a');
  assert.equal(rowOutroFut.tds[4].style.backgroundColor, '#dcfce7');

  // Painel flutuante aplica badge .mf-amb-date-ok para data não vencida e .mf-amb-date-vencida para vencida/CAN
  ctx.window.__manoMontarPainelFlutuante(null, { cns: '700000000000001' });
  const ambResumo = ctx.document.getElementById('mano-float-amb-resumo');
  assert.ok(ambResumo);
  const buscarClasse = (node, cls) => {
    let achados = 0;
    if (String(node.className || '').split(/\s+/).includes(cls)) achados += 1;
    for (const ch of node.children || []) achados += buscarClasse(ch, cls);
    return achados;
  };
  assert.ok(buscarClasse(ambResumo, 'mf-amb-date-ok') >= 1);
  assert.ok(buscarClasse(ambResumo, 'mf-amb-date-vencida') >= 1);
});
