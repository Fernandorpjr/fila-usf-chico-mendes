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
        if (s === 'img[alt]') return node.tagName === 'IMG' && Boolean(node.getAttribute('alt'));
        if (s === 'img[title]') return node.tagName === 'IMG' && Boolean(node.getAttribute('title'));
        if (s === '[title]') return Boolean(node.getAttribute('title'));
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

  // Destaque colorido aplicado diretamente na <tr> (agendamento passado -> borda discreta sem cinza pesado; PENDENTE -> âmbar; NEGADA -> vermelho escuro)
  assert.equal(ctx.linhasResultado[0].style.borderLeft, '3px solid #94a3b8');
  assert.equal(ctx.linhasResultado[0].getAttribute('data-mano-amb-row'), 'passado');
  assert.equal(Boolean(ctx.linhasResultado[0].style.backgroundColor), false);
  assert.equal(ctx.linhasResultado[1].style.borderLeft, '4px solid #d97706');
  assert.equal(ctx.linhasResultado[1].style.backgroundColor, '#fffbeb');
  assert.equal(ctx.linhasResultado[2].style.borderLeft, '5px solid #7f1d1d');
  assert.equal(ctx.linhasResultado[2].style.backgroundColor, '#991b1b');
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

test('RegulaAí v1.7.5: exames futuros todo verde, CAN em vermelho e NEG em vermelho escuro (sem falso positivo em CANCER/CANAL/NEGOCIO)', () => {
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
  // 1) Data igual a hoje -> TODO VERDE (todas as td em #dcfce7 e data em #86efac)
  const rowHoje = mkRow(['111111101', 'PACIENTE T', 'EXAME LABORATORIAL', '01/12/2026', '28/12/2026', 'AGENDADO']);
  // 2) Linha com duas datas (solicitação passada + agendamento futuro) -> TODO VERDE com data futura mais forte (#86efac)
  const rowFutura = mkRow(['111111102', 'PACIENTE T', 'CONSULTA OFTALMOLOGIA', '01/10/2026', '05/01/2027', 'MARCADO']);
  // 3) Data vencida (ontem) -> NÃO fica verde
  const rowVencida = mkRow(['111111103', 'PACIENTE T', 'EXAME RAIO X', '01/12/2026', '27/12/2026', 'PENDENTE']);
  // 4) Sigla CAN (sem NEG) mesmo com data futura -> vermelho normal (#fee2e2 / #dc2626), data NÃO fica verde
  const rowCan = mkRow(['111111104', 'PACIENTE T', 'ULTRASSOM ABDOMINAL', '01/12/2026', '10/01/2027', 'CAN']);
  // 5) Sigla CAN/NEG -> BEM VERMELHO ESCURO (#991b1b / #7f1d1d, texto branco), data NÃO fica verde
  const rowCanNeg = mkRow(['111111105', 'PACIENTE T', 'ECO CARDIOGRAMA', '01/12/2026', '12/01/2027', 'CAN/NEG']);
  // 6) Palavras CANCER, CANAL e NEGOCIO com data futura -> NÃO é CAN/NEG (todo verde!)
  const rowCancer = mkRow(['111111106', 'PACIENTE T', 'RASTREAMENTO CANCER DE MAMA CANAL E NEGOCIO', '01/12/2026', '15/01/2027', 'AGENDADO']);
  // 7) Outro status sem palavra-chave conhecida, mas com data futura -> TODO VERDE
  const rowOutroFut = mkRow(['111111107', 'PACIENTE T', 'CONSULTA EM DERMATOLOGIA', '01/12/2026', '20/01/2027', 'REGULACAO']);
  // 8) Sigla NEG isolada -> BEM VERMELHO ESCURO (#991b1b / #7f1d1d, texto branco)
  const rowNeg = mkRow(['111111108', 'PACIENTE T', 'RESSONANCIA JOELHO', '01/12/2026', '25/01/2027', 'NEG']);

  ctx.document.body.appendChild(tblRes);

  const refHoje = new Date(2026, 11, 28); // 28/12/2026 local
  const res = ctx.window.__regulaAiExtrairResultadosAmb(refHoje);

  assert.equal(res.total, 8);

  // 1) Hoje -> TODO VERDE
  assert.equal(res.itens[0].dataHora, '28/12/2026');
  assert.equal(res.itens[0].dataNaoVencida, true);
  assert.equal(rowHoje.tr.style.backgroundColor, '#dcfce7');
  assert.equal(rowHoje.tr.style.borderLeft, '4px solid #16a34a');
  assert.equal(rowHoje.tds[0].style.backgroundColor, '#dcfce7');
  assert.equal(rowHoje.tds[3].style.backgroundColor, '#dcfce7');
  assert.equal(rowHoje.tds[4].style.backgroundColor, '#86efac');
  assert.equal(rowHoje.tds[4].style.color, '#052e16');

  // 2) Futura -> escolhe 05/01/2027, linha toda #dcfce7 e data futura #86efac
  assert.equal(res.itens[1].dataHora, '05/01/2027');
  assert.equal(res.itens[1].dataNaoVencida, true);
  assert.equal(rowFutura.tds[3].style.backgroundColor, '#dcfce7');
  assert.equal(rowFutura.tds[4].style.backgroundColor, '#86efac');

  // 3) Vencida (PENDENTE) -> colorida de âmbar suave (#fffbeb), NÃO fica verde
  assert.equal(res.itens[2].dataHora, '27/12/2026');
  assert.equal(res.itens[2].dataNaoVencida, false);
  assert.equal(res.itens[2].categoria, 'pendente');
  assert.equal(rowVencida.tr.style.borderLeft, '4px solid #d97706');
  assert.equal(rowVencida.tr.style.backgroundColor, '#fffbeb');
  assert.equal(rowVencida.tds[0].style.backgroundColor, '#fffbeb');
  assert.equal(rowVencida.tds[4].style.backgroundColor, '#fffbeb');
  assert.equal(rowVencida.tds[5].style.backgroundColor, '#fde68a');

  // 4) CAN (sem NEG) -> vermelho claro, data NÃO fica verde
  assert.equal(res.itens[3].categoria, 'devolvido');
  assert.equal(res.itens[3].negado, false);
  assert.equal(res.itens[3].dataNaoVencida, false);
  assert.equal(rowCan.tr.style.borderLeft, '4px solid #dc2626');
  assert.equal(rowCan.tr.style.backgroundColor, '#fee2e2');
  assert.equal(rowCan.tds[5].style.color, '#991b1b');
  assert.equal(rowCan.tds[4].style.backgroundColor, '#fee2e2');

  // 5) CAN/NEG -> BEM VERMELHO ESCURO, texto branco, data NÃO fica verde
  assert.equal(res.itens[4].categoria, 'devolvido');
  assert.equal(res.itens[4].negado, true);
  assert.equal(res.itens[4].dataNaoVencida, false);
  assert.equal(rowCanNeg.tr.style.borderLeft, '5px solid #7f1d1d');
  assert.equal(rowCanNeg.tr.style.backgroundColor, '#991b1b');
  assert.equal(rowCanNeg.tds[0].style.backgroundColor, '#991b1b');
  assert.equal(rowCanNeg.tds[0].style.color, '#ffffff');
  assert.equal(rowCanNeg.tds[4].style.backgroundColor, '#991b1b');
  assert.equal(rowCanNeg.tds[5].style.color, '#ffffff');

  // 6) CANCER / CANAL / NEGOCIO -> sem falso positivo de CAN/NEG
  assert.equal(res.itens[5].categoria, 'agendado');
  assert.equal(res.itens[5].negado, false);
  assert.equal(res.itens[5].dataNaoVencida, true);
  assert.equal(rowCancer.tr.style.borderLeft, '4px solid #16a34a');
  assert.equal(rowCancer.tds[0].style.backgroundColor, '#dcfce7');
  assert.equal(rowCancer.tds[4].style.backgroundColor, '#86efac');

  // 7) Outro com data futura -> TODO VERDE
  assert.equal(res.itens[6].categoria, 'outro');
  assert.equal(res.itens[6].dataNaoVencida, true);
  assert.equal(rowOutroFut.tr.style.borderLeft, '4px solid #16a34a');
  assert.equal(rowOutroFut.tds[0].style.backgroundColor, '#dcfce7');
  assert.equal(rowOutroFut.tds[4].style.backgroundColor, '#86efac');

  // 8) NEG isolado -> BEM VERMELHO ESCURO
  assert.equal(res.itens[7].categoria, 'devolvido');
  assert.equal(res.itens[7].negado, true);
  assert.equal(res.itens[7].dataNaoVencida, false);
  assert.equal(rowNeg.tr.style.borderLeft, '5px solid #7f1d1d');
  assert.equal(rowNeg.tr.style.backgroundColor, '#991b1b');
  assert.equal(rowNeg.tds[5].style.color, '#ffffff');

  // Painel flutuante aplica classes is-negado, is-futuro, mf-amb-date-ok e mf-amb-date-vencida
  ctx.window.__manoMontarPainelFlutuante(null, { cns: '700000000000001' });
  const ambResumo = ctx.document.getElementById('mano-float-amb-resumo');
  assert.ok(ambResumo);
  const buscarClasse = (node, cls) => {
    let achados = 0;
    if (String(node.className || '').split(/\s+/).includes(cls)) achados += 1;
    for (const ch of node.children || []) achados += buscarClasse(ch, cls);
    return achados;
  };
  assert.ok(buscarClasse(ambResumo, 'is-negado') >= 2);
  assert.ok(buscarClasse(ambResumo, 'is-futuro') >= 1);
  assert.ok(buscarClasse(ambResumo, 'mf-amb-date-ok') >= 1);
  assert.ok(buscarClasse(ambResumo, 'mf-amb-date-vencida') >= 1);
});

test('RegulaAí v1.7.3: abertura direta AMB via background.js (reusa aba/iframe, respeita login, abre nova aba) e recusa CPF', async () => {
  const bgCode = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');

  const runBg = async ({ tabs = [], docMock = null }) => {
    const state = {
      session: {},
      created: [],
      updated: [],
      focusedWin: [],
      listener: null
    };
    const chromeMock = {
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
        update: async (id, opts) => { state.updated.push({ id, opts }); },
        create: async opts => { state.created.push(opts); return { id: 99 }; }
      },
      windows: {
        update: async (id, opts) => { state.focusedWin.push({ id, opts }); }
      },
      scripting: {
        executeScript: async ({ func, args }) => {
          const prevDoc = sandbox.document;
          const prevWin = sandbox.window;
          sandbox.document = docMock.document;
          sandbox.window = docMock.window;
          try {
            return [{ result: func(...args) }];
          } finally {
            sandbox.document = prevDoc;
            sandbox.window = prevWin;
          }
        }
      },
      runtime: {
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener: fn => { state.listener = fn; } }
      }
    };
    const sandbox = {
      Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise, console,
      chrome: chromeMock
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(bgCode, sandbox);

    const enviarMsg = msg => new Promise(resolve => {
      state.listener(msg, {}, resolve);
    });
    return { state, sandbox, enviarMsg };
  };

  // 1) Aba SISREG existente com iframe f_principal -> foca aba e navega iframe sem criar aba nova
  const iframeMock = { src: '', contentWindow: { location: { pathname: '/cgi-bin/avisos' } } };
  const c1 = await runBg({
    tabs: [{ id: 7, windowId: 1 }],
    docMock: {
      document: { querySelector: sel => (sel.includes('f_principal') ? iframeMock : null) },
      window: { location: { pathname: '/cgi-bin/index', href: '' } }
    }
  });
  const r1 = await c1.enviarMsg({ type: 'REGULAAI_BG_ABRIR_AMB_SISREG', payload: { cns: '700000000000001', nome_ref: 'PAC' } });
  assert.equal(r1.ok, true);
  assert.equal(r1.aberto, true);
  assert.equal(r1.modo, 'iframe_navegado');
  assert.equal(iframeMock.src, 'https://sisregiii.saude.gov.br/cgi-bin/gerenciador_solicitacao');
  assert.equal(c1.state.updated[0].id, 7);
  assert.equal(c1.state.focusedWin[0].id, 1);
  assert.equal(c1.state.created.length, 0);
  assert.equal(c1.state.session.regulaai_amb_cns_ativo.cns, '700000000000001');

  // 2) Aba SISREG na tela de login -> apenas foca e NÃO navega nem mexe em campos
  const c2 = await runBg({
    tabs: [{ id: 8, windowId: 2 }],
    docMock: {
      document: { querySelector: sel => (sel.includes('usuario') ? {} : null) },
      window: { location: { pathname: '/', href: '' } }
    }
  });
  const r2 = await c2.enviarMsg({ type: 'REGULAAI_BG_ABRIR_AMB_SISREG', payload: { cns: '700000000000002' } });
  assert.equal(r2.ok, true);
  assert.equal(r2.modo, 'login_pendente');
  assert.equal(c2.state.created.length, 0);

  // 3) Sem aba SISREG aberta -> abre nova aba diretamente em /cgi-bin/gerenciador_solicitacao
  const c3 = await runBg({ tabs: [], docMock: null });
  const r3 = await c3.enviarMsg({ type: 'REGULAAI_BG_ABRIR_AMB_SISREG', payload: { cns: '700000000000003' } });
  assert.equal(r3.ok, true);
  assert.equal(r3.aberto, true);
  assert.equal(r3.modo, 'nova_aba');
  assert.equal(c3.state.created[0].url, 'https://sisregiii.saude.gov.br/cgi-bin/gerenciador_solicitacao');

  // 4) Recusa CPF (11 dígitos)
  const r4 = await c3.enviarMsg({ type: 'REGULAAI_BG_ABRIR_AMB_SISREG', payload: { cns: '12345678901' } });
  assert.equal(r4.ok, false);
});

test('RegulaAí v1.7.3: auto-preenchimento substitui CNS antigo quando novo CNS chega recentemente e botoes existem na Previa e RegulaAi', () => {
  const ctx = criarContextoSisregAmb({ cnsInicial: '700000000000001', comResultados: false });
  ctx.window.__manoMontarPainelFlutuante(null, {
    cns: '700000000000999',
    nome_ref: 'NOVO PACIENTE',
    enviado_em: Date.now()
  });
  assert.equal(ctx.inpCns.value, '700000000000999');

  const regJs = fs.readFileSync(path.join(ROOT, 'public', 'regulacao-sisreg.js'), 'utf8');
  assert.equal(regJs.includes('id="sisreg-btn-pesquisar-amb"'), true);
  assert.equal(regJs.includes('function pesquisarAmbPreviaNoSisreg()'), true);
  assert.equal(regJs.includes('REGULAAI_EXT_ABRIR_AMB_SISREG'), true);
  assert.equal(regJs.includes('window.pesquisarAmbPreviaNoSisreg = pesquisarAmbPreviaNoSisreg'), true);

  const manoHtml = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'index.html'), 'utf8');
  const manoJs = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'mano.js'), 'utf8');
  assert.equal(manoHtml.includes('id="btn-amb-abrir-sisreg"'), true);
  assert.equal(manoJs.includes('REGULAAI_EXT_ABRIR_AMB_SISREG'), true);
  assert.equal(regJs.includes('auto_pesquisar: true'), true);
  assert.equal(manoJs.includes('auto_pesquisar: true'), true);
});

test('RegulaAí v1.7.4: auto-pesquisa AMB executa 1 unica vez (sem loop), consome token e injeta em aba ja aberta', async () => {
  const ctx = criarContextoSisregAmb({ cnsInicial: '700000000000001', comResultados: false });
  const ambPayload = {
    cns: '700000000000888',
    nome_ref: 'PACIENTE AUTO',
    enviado_em: Date.now(),
    auto_pesquisar: true,
    auto_pesquisar_pendente: true,
    auto_pesquisar_token: '700000000000888_t1'
  };

  // 1a execução: preenche o novo CNS e clica Pesquisar exatamente 1 vez
  const r1 = ctx.window.__regulaAiExecutarBuscaAmb(ambPayload);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(r1.ok, true);
  assert.equal(r1.pesquisando, true);
  assert.equal(ctx.inpCns.value, '700000000000888');
  assert.equal(ctx.btnPesq._clicks, 1);

  // 2a execução com o mesmo token (simulando reload/rechamada): NÃO clica novamente!
  const r2 = ctx.window.__regulaAiExecutarBuscaAmb({
    ...ambPayload,
    auto_pesquisar_pendente: true
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(r2.pesquisando, false);
  assert.equal(ctx.btnPesq._clicks, 1);

  // background.js em modo ja_na_tela_amb injeta content.js + __regulaAiExecutarBuscaAmb e consome token
  const bgCode = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');
  const bgState = { session: {}, execCalls: [], listener: null };
  const iframeMock = { src: '', contentWindow: { location: { pathname: '/cgi-bin/gerenciador_solicitacao' } } };
  const sandbox = {
    Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise, console, setTimeout,
    chrome: {
      storage: {
        session: {
          setAccessLevel: async () => {},
          get: async k => ({ [k]: bgState.session[k] }),
          set: async obj => Object.assign(bgState.session, obj),
          remove: async k => { delete bgState.session[k]; }
        }
      },
      tabs: {
        query: async () => [{ id: 12, windowId: 3 }],
        update: async () => {},
        create: async () => ({ id: 99 })
      },
      windows: { update: async () => {} },
      scripting: {
        executeScript: async opts => {
          bgState.execCalls.push(opts);
          if (opts.files) return [{ result: null }];
          const prevDoc = sandbox.document;
          const prevWin = sandbox.window;
          sandbox.document = { querySelector: sel => (sel.includes('f_principal') ? iframeMock : null) };
          sandbox.window = { location: { pathname: '/cgi-bin/index' } };
          try {
            return [{ result: opts.func(...(opts.args || [])) }];
          } finally {
            sandbox.document = prevDoc;
            sandbox.window = prevWin;
          }
        }
      },
      runtime: {
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener: fn => { bgState.listener = fn; } }
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(bgCode, sandbox);

  const sendBg = msg => new Promise(resolve => bgState.listener(msg, {}, resolve));
  const resOpen = await sendBg({
    type: 'REGULAAI_BG_ABRIR_AMB_SISREG',
    payload: { cns: '700000000000777', auto_pesquisar: true }
  });
  assert.equal(resOpen.ok, true);
  assert.equal(resOpen.modo, 'ja_na_tela_amb');
  assert.equal(bgState.session.regulaai_amb_cns_ativo.auto_pesquisar_pendente, true);
  assert.ok(bgState.execCalls.some(c => Array.isArray(c.files) && c.files.includes('content.js')));
  assert.ok(bgState.execCalls.some(c => c.target && c.target.allFrames === true && Array.isArray(c.args) && c.args[0]?.cns === '700000000000777'));

  // Consumir token desativa auto_pesquisar_pendente mas preserva o CNS
  const token = bgState.session.regulaai_amb_cns_ativo.auto_pesquisar_token;
  const resCons = await sendBg({ type: 'REGULAAI_BG_CONSUMIR_AUTO_PESQUISA_AMB', token });
  assert.equal(resCons.ok, true);
  assert.equal(bgState.session.regulaai_amb_cns_ativo.auto_pesquisar_pendente, false);
  assert.equal(bgState.session.regulaai_amb_cns_ativo.cns, '700000000000777');
});

test('RegulaAí v1.7.6: DEV/DEVOLVIDO em laranja (sem falso positivo em DEVIDO/DEVER) e botao Pesquisar AMB na Etapa 2', async () => {
  // 1) DEV/DEVOLVIDO em laranja na Consulta AMB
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
  mkRow(['Solicitação', 'Paciente', 'Procedimento', 'Dt. Agend.', 'Situação'], 'cabecalho');
  const rowDev = mkRow(['222222201', 'PAC T', 'CONSULTA NEUROLOGIA', '15/01/2027', 'DEV']);
  const rowDevolvido = mkRow(['222222202', 'PAC T', 'USG TIREOIDE', '18/01/2027', 'DEVOLVIDO']);
  const rowDevNeg = mkRow(['222222203', 'PAC T', 'RM CRANIO', '20/01/2027', 'DEV/NEG']);
  const rowDevido = mkRow(['222222204', 'PAC T', 'EXAME DEVIDO DEVER ROTINA', '22/01/2027', 'AGENDADO']);
  ctx.document.body.appendChild(tblRes);

  const res = ctx.window.__regulaAiExtrairResultadosAmb(new Date(2026, 11, 28));
  assert.equal(res.total, 4);

  // DEV -> laranja, data futura NÃO fica verde
  assert.equal(res.itens[0].devolvidaLaranja, true);
  assert.equal(res.itens[0].negado, false);
  assert.equal(rowDev.tr.style.borderLeft, '4px solid #ea580c');
  assert.equal(rowDev.tr.style.backgroundColor, '#ffedd5');
  assert.equal(rowDev.tds[4].style.backgroundColor, '#fed7aa');
  assert.equal(rowDev.tds[4].style.color, '#7c2d12');

  // DEVOLVIDO -> laranja
  assert.equal(res.itens[1].devolvidaLaranja, true);
  assert.equal(rowDevolvido.tr.style.borderLeft, '4px solid #ea580c');

  // DEV/NEG -> prioridade máxima: BEM VERMELHO ESCURO
  assert.equal(res.itens[2].negado, true);
  assert.equal(res.itens[2].devolvidaLaranja, false);
  assert.equal(rowDevNeg.tr.style.borderLeft, '5px solid #7f1d1d');
  assert.equal(rowDevNeg.tr.style.backgroundColor, '#991b1b');

  // DEVIDO / DEVER -> sem falso positivo de DEV (fica todo verde!)
  assert.equal(res.itens[3].devolvidaLaranja, false);
  assert.equal(res.itens[3].negado, false);
  assert.equal(rowDevido.tr.style.borderLeft, '4px solid #16a34a');
  assert.equal(rowDevido.tds[0].style.backgroundColor, '#dcfce7');

  // Painel flutuante aplica .is-devolvida-laranja
  ctx.window.__manoMontarPainelFlutuante(null, { cns: '700000000000001' });
  const ambResumo = ctx.document.getElementById('mano-float-amb-resumo');
  const contarClasse = (node, cls) => {
    let n = String(node.className || '').split(/\s+/).includes(cls) ? 1 : 0;
    for (const ch of node.children || []) n += contarClasse(ch, cls);
    return n;
  };
  assert.ok(contarClasse(ambResumo, 'is-devolvida-laranja') >= 2);

  // 2) Etapa 2/5 (cadweb_confirmacao): extrai CNS formatado e botão Pesquisar AMB abre nova aba
  const head2 = criarElementoMock('head');
  const body2 = criarElementoMock('body');
  const tblCad = criarElementoMock('table');
  const trCns = criarElementoMock('tr');
  const tdLbl = criarElementoMock('td', { textContent: 'CNS:' });
  const tdVal = criarElementoMock('td', { textContent: '700 0000 0000 0001' });
  tdLbl.nextElementSibling = tdVal;
  trCns.appendChild(tdLbl);
  trCns.appendChild(tdVal);
  tblCad.appendChild(trCns);
  const btnCont = criarElementoMock('input', { name: 'btn_continuar', type: 'button', value: 'Continuar' });
  body2.appendChild(tblCad);
  body2.appendChild(btnCont);
  const root2 = criarElementoMock('html');
  root2.appendChild(head2);
  root2.appendChild(body2);
  const msgsEnviadas = [];
  const doc2 = {
    head: head2,
    body: body2,
    createElement: tag => criarElementoMock(tag),
    getElementById(id) {
      const find = node => {
        for (const ch of node.children) {
          if (ch.id === id) return ch;
          const s = find(ch);
          if (s) return s;
        }
        return null;
      };
      return find(root2);
    },
    querySelector: sel => root2.querySelector(sel),
    querySelectorAll: sel => root2.querySelectorAll(sel),
    addEventListener() {}
  };
  const win2 = {
    location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/cadweb50' },
    name: 'f_principal',
    addEventListener() {}
  };
  win2.top = win2;
  const sb2 = {
    window: win2, document: doc2,
    Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise,
    Event: function Event(t) { this.type = t; },
    console,
    chrome: {
      runtime: {
        lastError: null,
        sendMessage: (msg, cb) => {
          msgsEnviadas.push(msg);
          if (cb) cb({ ok: true });
        }
      }
    }
  };
  sb2.globalThis = sb2;
  vm.createContext(sb2);
  vm.runInContext(CONTENT_JS, sb2);

  assert.equal(win2.__manoDetectarTelaSisreg(), 'cadweb_confirmacao');
  assert.equal(win2.__regulaAiExtrairCnsCadweb(), '700000000000001');
  win2.__manoMontarPainelFlutuante(null, null);
  const btnAmb2 = doc2.getElementById('mano-float-btn-amb-etapa2');
  assert.ok(btnAmb2);
  assert.equal(btnAmb2.hidden, false);
  assert.equal(btnAmb2.disabled, false);
  const lblAmb2 = doc2.getElementById('mano-float-amb-etapa2-lbl');
  assert.equal(lblAmb2.textContent.includes('700000000000001'), true);

  // Simular clique no botão Pesquisar AMB da Etapa 2
  (btnAmb2._events.click || []).forEach(fn => fn());
  const msgAmb2 = msgsEnviadas.find(m => m && m.type === 'REGULAAI_BG_ABRIR_AMB_SISREG');
  assert.ok(msgAmb2);
  assert.equal(msgAmb2.payload.cns, '700000000000001');
  assert.equal(msgAmb2.payload.auto_pesquisar, true);
  assert.equal(msgAmb2.payload.forcar_nova_aba, true);

  // 3) background.js respeita forcar_nova_aba mesmo com aba SISREG ja aberta
  const bgCode = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');
  const createdTabs = [];
  const bgState = { session: {}, listener: null };
  const sbBg = {
    Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise, console, setTimeout,
    chrome: {
      storage: {
        session: {
          setAccessLevel: async () => {},
          get: async k => ({ [k]: bgState.session[k] }),
          set: async obj => Object.assign(bgState.session, obj),
          remove: async k => { delete bgState.session[k]; }
        }
      },
      tabs: {
        query: async () => [{ id: 12, windowId: 1 }],
        update: async () => {},
        create: async opts => { createdTabs.push(opts); return { id: 45 }; }
      },
      windows: { update: async () => {} },
      scripting: { executeScript: async () => [{ result: null }] },
      runtime: {
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener: fn => { bgState.listener = fn; } }
      }
    }
  };
  sbBg.globalThis = sbBg;
  vm.createContext(sbBg);
  vm.runInContext(bgCode, sbBg);
  const resBg = await new Promise(resolve => bgState.listener({
    type: 'REGULAAI_BG_ABRIR_AMB_SISREG',
    payload: { cns: '700000000000001', auto_pesquisar: true, forcar_nova_aba: true }
  }, {}, resolve));
  assert.equal(resBg.ok, true);
  assert.equal(resBg.modo, 'nova_aba');
  assert.equal(createdTabs.length, 1);
  assert.equal(createdTabs[0].url, 'https://sisregiii.saude.gov.br/cgi-bin/gerenciador_solicitacao');
});

test('RegulaAí v1.7.9 AMB: reconhece siglas de agendamento/pendência, tabela sem classe, ícone alt, colore pendentes e ordena agendamentos no topo', () => {
  const ctx = criarContextoSisregAmb({ cnsInicial: '700000000000001', comResultados: false });
  const refHoje = new Date(2026, 11, 29); // 29/12/2026

  // Tabela 1: table_listagem vazia (sem resultados)
  const tblVazia = criarElementoMock('table', { className: 'table_listagem' });
  const trV = criarElementoMock('tr');
  trV.appendChild(criarElementoMock('td', { textContent: 'Filtros aplicados' }));
  trV.appendChild(criarElementoMock('td', { textContent: '' }));
  tblVazia.appendChild(trV);
  ctx.document.body.appendChild(tblVazia);

  // Tabela 2: SEM classe table_listagem (simulando layout alternativo do SISREG)
  const tblAlt = criarElementoMock('table');
  const mkRow = (cels, cls = '') => {
    const tr = criarElementoMock('tr', { className: cls });
    const tds = cels.map(item => {
      if (item && typeof item === 'object' && item.tagName) {
        tr.appendChild(item);
        return item;
      }
      const td = criarElementoMock('td', { textContent: String(item) });
      tr.appendChild(td);
      return td;
    });
    tblAlt.appendChild(tr);
    return { tr, tds };
  };

  mkRow(['Solicitação', 'Paciente', 'Procedimento', 'Unidade', 'Dt. Solic.', 'Dt. Agend.', 'Situação'], 'cabecalho');
  // 1) Pendente com sigla SOL/PEN e palavras "UNIDADE" + "CENTRAL", sem data -> NÃO é descartada como cabeçalho e fica âmbar
  const rowPenSigla = mkRow(['888001', 'SARA TESTE', 'CONSULTA EM GINECOLOGIA', 'UNIDADE CENTRAL DE SAUDE', '', '', 'SOL/PEN']);
  // 2) Pendente solicitada HOJE com Dt. Agend. vazia -> fica âmbar (pendente), NÃO vira verde
  const rowPenHoje = mkRow(['888002', 'SARA TESTE', 'CONSULTA EM ENDOCRINOLOGIA', 'USF TESTE', '29/12/2026', '', 'PENDENTE']);
  // 3) Status exibido em ícone <img alt="Agendado"> com textContent vazio
  const tdIcone = criarElementoMock('td');
  const imgAg = criarElementoMock('img', { attrs: { alt: 'Agendado' } });
  tdIcone.appendChild(imgAg);
  const rowIcone = mkRow(['888003', 'SARA TESTE', 'EXAME LABORATORIAL', 'LAB CENTRAL', '10/12/2026', '08/01/2027', tdIcone]);
  // 4) Agendamento com sigla AGD e hora com hífen/segundos
  const rowAgd = mkRow(['888004', 'SARA TESTE', 'ULTRA-SONOGRAFIA PELVICA', 'CLINICA TESTE', '01/12/2026', '15/01/2027 - 09:30:00', 'AGD']);
  // 5) AG/CONF, AGENDAMENTO, ATENDIDO e AUT -> todos reconhecidos como agendado
  const rowAgConf = mkRow(['888005', 'SARA TESTE', 'ELETROCARDIOGRAMA', 'HOSP TESTE', '02/12/2026', '16/01/2027', 'AG/CONF']);
  const rowAgSubst = mkRow(['888006', 'SARA TESTE', 'CONSULTA OFTALMOLOGIA', 'HOSP TESTE', '03/12/2026', '17/01/2027', 'AGENDAMENTO']);
  const rowAtend = mkRow(['888007', 'SARA TESTE', 'CONSULTA PEDIATRIA', 'UBS TESTE', '04/12/2026', '18/01/2027', 'ATENDIDO']);
  const rowAut = mkRow(['888008', 'SARA TESTE', 'RAIO X TORAX', 'CLINICA TESTE', '05/12/2026', '19/01/2027', 'AUT']);
  // 6) AGENDADO com palavra ambígua no procedimento (NÃO pode virar devolvido/negado!)
  const rowAmbProc = mkRow(['888009', 'SARA TESTE', 'REAVALIACAO DE EXAME NEGADO ANTERIOR', 'HOSP TESTE', '06/12/2026', '20/01/2027', 'AGENDADO']);

  ctx.document.body.appendChild(tblAlt);

  const res = ctx.window.__regulaAiExtrairResultadosAmb(refHoje);
  assert.equal(res.total, 9);
  assert.equal(res.contadores.pendente, 2);
  assert.equal(res.contadores.agendado, 7);
  assert.equal(res.contadores.devolvido, 0);

  // Pendente com sigla SOL/PEN + "UNIDADE CENTRAL": lida e colorida em âmbar suave (#fffbeb / #fde68a)
  assert.equal(res.itens[0].codigo, '888001');
  assert.equal(res.itens[0].categoria, 'pendente');
  assert.equal(rowPenSigla.tr.style.backgroundColor, '#fffbeb');
  assert.equal(rowPenSigla.tr.style.borderLeft, '4px solid #d97706');
  assert.equal(rowPenSigla.tds[0].style.backgroundColor, '#fffbeb');
  assert.equal(rowPenSigla.tds[6].style.backgroundColor, '#fde68a');

  // Pendente solicitada hoje sem Dt. Agend.: NÃO fica verde!
  assert.equal(res.itens[1].categoria, 'pendente');
  assert.equal(res.itens[1].dataNaoVencida, false);
  assert.equal(rowPenHoje.tr.style.backgroundColor, '#fffbeb');
  assert.equal(rowPenHoje.tds[4].style.backgroundColor, '#fffbeb');

  // Ícone <img alt="Agendado"> lido como agendado
  assert.equal(res.itens[2].categoria, 'agendado');
  assert.equal(res.itens[2].situacao, 'Agendado');
  assert.equal(res.itens[2].dataNaoVencida, true);

  // Siglas AGD (com hora "- 09:30:00"), AG/CONF, AGENDAMENTO, ATENDIDO e AUT
  assert.equal(res.itens[3].categoria, 'agendado');
  assert.equal(res.itens[3].dataHora, '15/01/2027 09:30');
  assert.equal(res.itens[4].categoria, 'agendado');
  assert.equal(res.itens[5].categoria, 'agendado');
  assert.equal(res.itens[6].categoria, 'agendado');
  assert.equal(res.itens[7].categoria, 'agendado');

  // Procedimento com palavra "NEGADO" mas coluna Situação = "AGENDADO" -> continua AGENDADO (verde)!
  assert.equal(res.itens[8].categoria, 'agendado');
  assert.equal(res.itens[8].negado, false);
  assert.equal(res.itens[8].dataNaoVencida, true);
  assert.equal(rowAmbProc.tr.style.backgroundColor, '#dcfce7');

  // Painel flutuante: agendamentos aparecem no TOPO antes das pendentes e mostra botão Atualizar
  ctx.window.__manoMontarPainelFlutuante(null, { cns: '700000000000001' });
  const ambResumo = ctx.document.getElementById('mano-float-amb-resumo');
  const coletar = (node, cls, out = []) => {
    if (String(node.className || '').split(/\s+/).includes(cls)) out.push(node);
    for (const ch of node.children || []) coletar(ch, cls, out);
    return out;
  };
  const cards = coletar(ambResumo, 'mf-amb-item');
  assert.equal(cards.length, 9);
  // Primeiro card no painel deve ser um agendamento (verde), não a linha pendente que veio primeiro na tabela
  assert.equal(String(cards[0].className).includes('cat-agendado'), true);
  assert.equal(coletar(ambResumo, 'mf-amb-refresh-btn').length, 1);
  assert.ok(coletar(ambResumo, 'mf-amb-item-unidade').length >= 1);
});

test('RegulaAí v1.8.0 AMB: verde somente para agendamento futuro (agendamento passado cinza neutro, pendente futuro âmbar)', () => {
  const ctx = criarContextoSisregAmb({ cnsInicial: '700000000000001', comResultados: false });
  const refHoje = new Date(2026, 11, 29); // 29/12/2026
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
  const rowAgPassado = mkRow(['900001', 'SARA TESTE', 'CONSULTA PASSADA', '01/11/2026', '10/12/2026', 'AGENDADO']);
  const rowAgFuturo = mkRow(['900002', 'SARA TESTE', 'EXAME FUTURO', '01/12/2026', '15/01/2027', 'AGENDADO']);
  const rowPenFuturo = mkRow(['900003', 'SARA TESTE', 'PENDENTE COM DATA', '01/12/2026', '20/01/2027', 'PENDENTE']);
  ctx.document.body.appendChild(tblRes);

  const res = ctx.window.__regulaAiExtrairResultadosAmb(refHoje);
  assert.equal(res.total, 3);

  // Agendamento passado -> borda discreta sem fundo cinza pesado (zebra limpa via CSS, NUNCA verde)
  assert.equal(res.itens[0].categoria, 'agendado');
  assert.equal(res.itens[0].dataNaoVencida, false);
  assert.equal(rowAgPassado.tr.style.borderLeft, '3px solid #94a3b8');
  assert.equal(rowAgPassado.tr.getAttribute('data-mano-amb-row'), 'passado');
  assert.equal(Boolean(rowAgPassado.tds[0].style.backgroundColor), false);
  assert.equal(rowAgPassado.tds[5].style.backgroundColor, '#e2e8f0');

  // Agendamento futuro -> TODO VERDE
  assert.equal(res.itens[1].categoria, 'agendado');
  assert.equal(res.itens[1].dataNaoVencida, true);
  assert.equal(rowAgFuturo.tr.style.backgroundColor, '#dcfce7');
  assert.equal(rowAgFuturo.tds[4].style.backgroundColor, '#86efac');

  // Pendente mesmo com data futura -> continua ÂMBAR suave (NUNCA verde)
  assert.equal(res.itens[2].categoria, 'pendente');
  assert.equal(res.itens[2].dataNaoVencida, false);
  assert.equal(rowPenFuturo.tr.style.borderLeft, '4px solid #d97706');
  assert.equal(rowPenFuturo.tr.style.backgroundColor, '#fffbeb');

  // Painel flutuante renderiza agendamento passado com classe cat-agendado-passado
  ctx.window.__manoMontarPainelFlutuante(null, { cns: '700000000000001' });
  const ambResumo = ctx.document.getElementById('mano-float-amb-resumo');
  const buscarCls = (node, cls, acc = []) => {
    if (String(node.className || '').split(/\s+/).includes(cls)) acc.push(node);
    for (const ch of node.children || []) buscarCls(ch, cls, acc);
    return acc;
  };
  assert.ok(buscarCls(ambResumo, 'cat-agendado-passado').length >= 1);
});

test('RegulaAí v1.8.2 AMB: visual limpo da página, zebra sem bloco cinza, tabelas auxiliares preservadas, recolher filtros e alternar visual original', async () => {
  const ctx = criarContextoSisregAmb({ cnsInicial: '700000000000001', comResultados: false });
  const refHoje = new Date(2026, 11, 29);

  // Tabela principal table_listagem com passado, outro e futuro
  const tblRes = criarElementoMock('table', { className: 'table_listagem' });
  const mkRow = (tbl, cels, cls = '') => {
    const tr = criarElementoMock('tr', { className: cls });
    const tds = cels.map(txt => {
      const td = criarElementoMock('td', { textContent: txt });
      tr.appendChild(td);
      return td;
    });
    tbl.appendChild(tr);
    return { tr, tds };
  };
  const hdrRow = mkRow(tblRes, ['Solicitação', 'Paciente', 'Procedimento', 'Dt. Solic.', 'Dt. Agend.', 'Situação'], 'cabecalho');
  const rowPassado = mkRow(tblRes, ['910001', 'MARIA TESTE', 'CONSULTA ANTIGA', '01/10/2026', '10/11/2026', 'AGENDADO']);
  const rowOutro = mkRow(tblRes, ['910002', 'MARIA TESTE', 'REGISTRO AUXILIAR', '01/12/2026', '', 'PROTOCOLO']);
  const rowFuturo = mkRow(tblRes, ['910003', 'MARIA TESTE', 'USG ABDOMEN TOTAL', '10/12/2026', '20/01/2027', 'AGENDADO']);
  ctx.document.body.appendChild(tblRes);

  // Tabela auxiliar SEM classe table_listagem contendo palavra/data -> NÃO deve ser pintada nem lida
  const tblAux = criarElementoMock('table');
  const auxRow1 = mkRow(tblAux, ['Aviso', 'Data']);
  const auxRow2 = mkRow(tblAux, ['Sistema AGENDADO para manutenção', '30/12/2026']);
  ctx.document.body.appendChild(tblAux);

  const res = ctx.window.__regulaAiExtrairResultadosAmb(refHoje);
  assert.equal(res.total, 3);
  assert.equal(tblRes.getAttribute('data-mano-amb-role'), 'resultado');
  assert.equal(hdrRow.tr.getAttribute('data-mano-amb-row'), 'header');
  assert.equal(tblAux.getAttribute('data-mano-amb-role'), null);
  assert.equal(Boolean(auxRow1.tr.style.borderLeft), false);
  assert.equal(Boolean(auxRow2.tr.style.borderLeft), false);

  // Passado e outro NÃO recebem fundo sólido inline nas <td> (zebra via CSS)
  assert.equal(rowPassado.tr.getAttribute('data-mano-amb-row'), 'passado');
  assert.equal(Boolean(rowPassado.tds[0].style.backgroundColor), false);
  assert.equal(rowOutro.tr.getAttribute('data-mano-amb-row'), 'outro');
  assert.equal(Boolean(rowOutro.tds[0].style.backgroundColor), false);
  assert.equal(rowFuturo.tr.getAttribute('data-mano-amb-row'), 'futuro');
  assert.equal(rowFuturo.tds[0].style.backgroundColor, '#dcfce7');

  // CSS dedicado injetado com sticky header, zebra, hover e recolher filtros
  const styleEl = ctx.document.getElementById('mano-amb-visual-styles');
  assert.ok(styleEl);
  assert.equal(styleEl.textContent.includes('position: sticky'), true);
  assert.equal(styleEl.textContent.includes('nth-child(even)'), true);
  assert.equal(styleEl.textContent.includes(':hover'), true);
  assert.equal(styleEl.textContent.includes('data-mano-amb-filtros="recolhidos"'), true);

  // Barra compacta criada sem PII (sem nome/CNS do paciente) e ignorada no diagnóstico
  const toolbar = ctx.document.getElementById('mano-amb-toolbar');
  assert.ok(toolbar);
  const coletarTexto = n => [n.textContent || '', ...(n.children || []).map(coletarTexto)].join(' ');
  const txtToolbar = coletarTexto(toolbar);
  assert.equal(txtToolbar.includes('MARIA TESTE'), false);
  assert.equal(txtToolbar.includes('700000000000001'), false);
  const diag = ctx.window.__manoColetarDiagnosticoSisreg();
  assert.equal(diag.ok, true);

  // Visual melhorado ativo por padrão; botão da página alterna para off e sincroniza com painel
  ctx.window.__manoMontarPainelFlutuante(null, { cns: '700000000000001' });
  assert.equal(ctx.document.body.getAttribute('data-mano-amb-visual'), 'on');
  const btnVisualPagina = ctx.document.getElementById('mano-amb-btn-visual');
  const btnVisualPainel = ctx.document.getElementById('mano-float-amb-btn-visual');
  const btnFiltrosPagina = ctx.document.getElementById('mano-amb-btn-filtros');
  const btnFiltrosPainel = ctx.document.getElementById('mano-float-amb-btn-filtros');
  assert.ok(btnVisualPagina && btnVisualPainel && btnFiltrosPagina && btnFiltrosPainel);

  (btnVisualPagina._events.click || []).forEach(fn => fn());
  assert.equal(ctx.document.body.getAttribute('data-mano-amb-visual'), 'off');
  assert.equal(btnVisualPainel.textContent.includes('Visual original'), true);

  (btnVisualPainel._events.click || []).forEach(fn => fn());
  assert.equal(ctx.document.body.getAttribute('data-mano-amb-visual'), 'on');
  assert.equal(btnVisualPagina.textContent.includes('Visual melhorado'), true);

  // Recolher filtros esconde tabela de filtro via atributo, mas mantém clique em Pesquisar funcional
  const tblFiltro = ctx.document.querySelectorAll('table.table_listagem')[0];
  assert.equal(tblFiltro.getAttribute('data-mano-amb-role'), 'filtro');
  assert.equal(tblFiltro.getAttribute('data-mano-amb-filtros'), 'visiveis');
  (btnFiltrosPagina._events.click || []).forEach(fn => fn());
  assert.equal(tblFiltro.getAttribute('data-mano-amb-filtros'), 'recolhidos');
  assert.equal(btnFiltrosPainel.textContent.includes('Mostrar filtros'), true);
  const resAv = ctx.window.__manoAvancarFaseSisreg();
  assert.equal(resAv.ok, true);
  assert.equal(ctx.btnPesq._clicks, 1);

  // background.js sanitiza e persiste ambVisualLimpo e ambFiltrosRecolhidos na allowlist
  const bgCode = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');
  const bgState = { session: {}, listener: null };
  const sbBg = {
    Date, Math, Number, String, Boolean, Array, Object, Set, RegExp, Promise, console, setTimeout,
    chrome: {
      storage: {
        session: {
          setAccessLevel: async () => {},
          get: async k => ({ [k]: bgState.session[k] }),
          set: async obj => Object.assign(bgState.session, obj),
          remove: async k => { delete bgState.session[k]; }
        }
      },
      tabs: { query: async () => [], update: async () => {}, create: async () => ({ id: 1 }) },
      windows: { update: async () => {} },
      scripting: { executeScript: async () => [] },
      runtime: {
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener: fn => { bgState.listener = fn; } }
      }
    }
  };
  sbBg.globalThis = sbBg;
  vm.createContext(sbBg);
  vm.runInContext(bgCode, sbBg);

  const sendBg = msg => new Promise(resolve => bgState.listener(msg, {}, resolve));
  const resSet = await sendBg({
    type: 'REGULAAI_BG_UI_PREFS_SET',
    prefs: { opacidade: 75, compacto: false, ambVisualLimpo: false, ambFiltrosRecolhidos: true, nome_paciente: 'IGNORAR' }
  });
  assert.equal(resSet.ok, true);
  assert.equal(resSet.prefs.ambVisualLimpo, false);
  assert.equal(resSet.prefs.ambFiltrosRecolhidos, true);
  assert.equal(Object.prototype.hasOwnProperty.call(resSet.prefs, 'nome_paciente'), false);
  const resGet = await sendBg({ type: 'REGULAAI_BG_UI_PREFS_GET' });
  assert.equal(resGet.prefs.ambVisualLimpo, false);
  assert.equal(resGet.prefs.ambFiltrosRecolhidos, true);
});

test('RegulaAí v1.8.3 AMB: busca rápida por código/exame e chips de status filtram a tabela e sincronizam com o painel flutuante', () => {
  const ctx = criarContextoSisregAmb({ cnsInicial: '700000000000001', comResultados: false });
  const refHoje = new Date(2026, 11, 29);

  const tblRes = criarElementoMock('table', { className: 'table_listagem' });
  const mkRow = (cels, cls = '') => {
    const tr = criarElementoMock('tr', { className: cls });
    for (const txt of cels) tr.appendChild(criarElementoMock('td', { textContent: txt }));
    tblRes.appendChild(tr);
    return tr;
  };
  mkRow(['Solicitação', 'Paciente', 'Procedimento', 'Dt. Solic.', 'Dt. Agend.', 'Situação'], 'cabecalho');
  const trPassado = mkRow(['920001', 'ANA TESTE', 'CONSULTA ANTIGA', '01/10/2026', '10/11/2026', 'AGENDADO']);
  const trFuturo = mkRow(['920002', 'ANA TESTE', 'ULTRA-SONOGRAFIA DE ABDÔMEN TOTAL', '10/12/2026', '20/01/2027', 'AGENDADO']);
  const trPendente = mkRow(['920003', 'ANA TESTE', 'CONSULTA EM CARDIOLOGIA', '12/12/2026', '', 'PENDENTE']);
  const trNegado = mkRow(['920004', 'ANA TESTE', 'RESSONÂNCIA DE CRÂNIO', '05/12/2026', '', 'NEG']);
  ctx.document.body.appendChild(tblRes);

  const res = ctx.window.__regulaAiExtrairResultadosAmb(refHoje);
  assert.equal(res.total, 4);
  ctx.window.__manoMontarPainelFlutuante(null, { cns: '700000000000001' });

  const inpPag = ctx.document.getElementById('mano-amb-busca-input');
  const inpPainel = ctx.document.getElementById('mano-float-amb-busca');
  const countEl = ctx.document.getElementById('mano-amb-busca-count');
  const btnLimpar = ctx.document.getElementById('mano-amb-busca-limpar');
  const chipFuturo = ctx.document.getElementById('mano-amb-chip-futuro');
  const chipAlerta = ctx.document.getElementById('mano-amb-chip-alerta');
  const listContainer = ctx.document.getElementById('mano-float-amb-list-container');
  assert.ok(inpPag && inpPainel && countEl && btnLimpar && chipFuturo && chipAlerta && listContainer);

  // Input da busca é ignorado no diagnóstico
  const diag = ctx.window.__manoColetarDiagnosticoSisreg();
  assert.equal(diag.ok, true);
  assert.equal(diag.estruturaCampos.some(c => c.id === 'mano-amb-busca-input'), false);

  const contarCards = () => {
    const acc = [];
    const vis = n => {
      if (String(n.className || '').split(/\s+/).includes('mf-amb-item')) acc.push(n);
      for (const ch of n.children || []) vis(ch);
    };
    vis(listContainer);
    return acc.length;
  };
  assert.equal(contarCards(), 4);

  // 1) Busca por código parcial -> mostra somente 920002 com destaque e sincroniza painel
  inpPag.value = '920002';
  (inpPag._events.input || []).forEach(fn => fn());
  assert.equal(trFuturo.getAttribute('data-mano-amb-hidden'), '0');
  assert.equal(trFuturo.getAttribute('data-mano-amb-match'), '1');
  assert.equal(trPassado.getAttribute('data-mano-amb-hidden'), '1');
  assert.equal(trPendente.getAttribute('data-mano-amb-hidden'), '1');
  assert.equal(trNegado.getAttribute('data-mano-amb-hidden'), '1');
  assert.equal(countEl.hidden, false);
  assert.equal(countEl.textContent, 'Mostrando 1 de 4');
  assert.equal(btnLimpar.hidden, false);
  assert.equal(inpPainel.value, '920002');
  assert.equal(contarCards(), 1);

  // 2) Busca pelo painel flutuante sem acento e múltiplas palavras ("ultra abdomen")
  inpPainel.value = 'ultra abdomen';
  (inpPainel._events.input || []).forEach(fn => fn());
  assert.equal(inpPag.value, 'ultra abdomen');
  assert.equal(trFuturo.getAttribute('data-mano-amb-hidden'), '0');
  assert.equal(trPassado.getAttribute('data-mano-amb-hidden'), '1');
  assert.equal(contarCards(), 1);

  // 3) Limpar restaura todas as 4 linhas
  (btnLimpar._events.click || []).forEach(fn => fn());
  assert.equal(inpPag.value, '');
  assert.equal(inpPainel.value, '');
  assert.equal(countEl.hidden, true);
  assert.equal(btnLimpar.hidden, true);
  assert.equal(trPassado.getAttribute('data-mano-amb-hidden'), '0');
  assert.equal(trFuturo.getAttribute('data-mano-amb-hidden'), '0');
  assert.equal(trPendente.getAttribute('data-mano-amb-hidden'), '0');
  assert.equal(trNegado.getAttribute('data-mano-amb-hidden'), '0');
  assert.equal(contarCards(), 4);

  // 4) Chip Futuros -> só agendamento futuro
  (chipFuturo._events.click || []).forEach(fn => fn());
  assert.equal(trFuturo.getAttribute('data-mano-amb-hidden'), '0');
  assert.equal(trPassado.getAttribute('data-mano-amb-hidden'), '1');
  assert.equal(trPendente.getAttribute('data-mano-amb-hidden'), '1');
  assert.equal(trNegado.getAttribute('data-mano-amb-hidden'), '1');
  assert.equal(countEl.textContent, 'Mostrando 1 de 4');

  // 5) Chip Alertas -> só NEG/DEV/CAN
  (chipAlerta._events.click || []).forEach(fn => fn());
  assert.equal(trNegado.getAttribute('data-mano-amb-hidden'), '0');
  assert.equal(trFuturo.getAttribute('data-mano-amb-hidden'), '1');
  assert.equal(trPassado.getAttribute('data-mano-amb-hidden'), '1');
  assert.equal(trPendente.getAttribute('data-mano-amb-hidden'), '1');

  // 6) Escape no input limpa busca
  (btnLimpar._events.click || []).forEach(fn => fn());
  inpPag.value = '920003';
  (inpPag._events.input || []).forEach(fn => fn());
  assert.equal(trPendente.getAttribute('data-mano-amb-hidden'), '0');
  assert.equal(trFuturo.getAttribute('data-mano-amb-hidden'), '1');
  (inpPag._events.keydown || []).forEach(fn => fn({ key: 'Escape' }));
  assert.equal(inpPag.value, '');
  assert.equal(trFuturo.getAttribute('data-mano-amb-hidden'), '0');
});
