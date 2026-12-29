const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension', 'mano-sisreg-teste');

test('Extensão RegulaAí · SISREG III v1.8.2 (Manifest V3): permissões mínimas, escopo restrito, RAM-only e trava estrita na última fase', () => {
  const manifestPath = path.join(EXT_DIR, 'manifest.json');
  assert.equal(fs.existsSync(manifestPath), true);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '1.8.2');
  assert.deepEqual(manifest.host_permissions, ['https://sisregiii.saude.gov.br/*']);
  assert.equal(manifest.background?.service_worker, 'background.js');

  const perms = manifest.permissions || [];
  assert.equal(perms.includes('cookies'), false);
  assert.equal(perms.includes('webRequest'), false);
  assert.equal(perms.includes('<all_urls>'), false);
  assert.equal(perms.includes('activeTab'), true);
  assert.equal(perms.includes('scripting'), true);
  assert.equal(perms.includes('storage'), true);

  assert.equal(Array.isArray(manifest.content_scripts), true);
  assert.equal(manifest.content_scripts.length, 2);
  assert.deepEqual(manifest.content_scripts[0].matches, ['https://sisregiii.saude.gov.br/*']);
  assert.equal(manifest.content_scripts[0].all_frames, true);

  const bridgeCs = manifest.content_scripts[1];
  assert.deepEqual(bridgeCs.js, ['mano-bridge.js']);
  assert.equal(bridgeCs.all_frames, false);
  assert.equal(bridgeCs.run_at, 'document_end');
  assert.ok(bridgeCs.matches.every(m => (
    m.startsWith('https://fila-usf-chico-mendes.vercel.app/') ||
    m.startsWith('https://*.vercel.app/') ||
    m.startsWith('http://localhost:3000/') ||
    m.startsWith('http://127.0.0.1:3000/')
  )));

  for (const size of [16, 48, 128]) {
    const iconFile = path.join(EXT_DIR, 'icons', `icon${size}.png`);
    assert.equal(fs.existsSync(iconFile), true, `Faltando icon${size}.png`);
    assert.ok(fs.statSync(iconFile).size > 50);
  }

  for (const jsName of ['content.js', 'popup.js', 'background.js', 'mano-bridge.js']) {
    const code = fs.readFileSync(path.join(EXT_DIR, jsName), 'utf8');
    new vm.Script(code, { filename: jsName });
    if (jsName === 'content.js') {
      const clickMatches = code.match(/\.click\s*\(/g) || [];
      assert.equal(clickMatches.length, 1, 'content.js só pode ter 1 .click() dentro de acionarElementoIntermediarioSeguro');
      const idxFn = code.indexOf('function acionarElementoIntermediarioSeguro(');
      assert.ok(idxFn > 0);
      const idxClick = code.indexOf('.click(');
      assert.ok(idxClick > idxFn && idxClick < idxFn + 400, '.click() deve estar isolado em acionarElementoIntermediarioSeguro');
    } else {
      assert.equal(code.includes('.click('), false, `${jsName} não pode clicar em elementos`);
    }
    assert.equal(code.includes('.submit('), false, `${jsName} não pode submeter formulários`);
    assert.equal(/\bfetch\s*\(/.test(code), false, `${jsName} não pode fazer requisições externas`);
    assert.equal(code.includes('XMLHttpRequest'), false, `${jsName} não pode usar XMLHttpRequest`);
    assert.equal(code.includes('storage.local'), false, `${jsName} não pode persistir em storage.local`);
    assert.equal(code.includes('localStorage'), false, `${jsName} não pode persistir em localStorage`);
    assert.equal(code.includes('.innerText'), false, `${jsName} não pode ler .innerText`);
    assert.equal(code.includes('generativelanguage'), false, `${jsName} não pode chamar Gemini`);
    assert.equal(code.includes('api.groq.com'), false, `${jsName} não pode chamar Groq`);
    assert.equal(code.includes('btnEnviar'), false, `${jsName} nunca deve referenciar btnEnviar`);
  }

  const bgCode = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');
  assert.equal(bgCode.includes('chrome.storage.session'), true);
  assert.equal(bgCode.includes('onInstalled'), true);
  assert.equal(bgCode.includes('setAccessLevel'), true);

  const html = fs.readFileSync(path.join(EXT_DIR, 'popup.html'), 'utf8');
  assert.equal(html.includes('popup.js'), true);
  assert.equal(html.includes('passo2-exames-box'), true);
  assert.equal(html.includes('popup-exames-passo2'), true);
  assert.equal(html.includes('btn-preencher'), true);
  assert.equal(html.includes('btn-voltar'), true);
  assert.equal(html.includes('btn-avancar'), true);
  assert.equal(html.includes('popup-trava-final'), true);
  assert.equal(html.includes('btn-limpar-memoria'), true);
  assert.equal(html.includes('btn-testar'), true);
  assert.equal(html.includes('btn-copiar'), true);
});

test('background.js sanitiza payload com allowlist estrita e descarta campos proibidos (senha/imagem)', () => {
  const bgCode = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');
  const ctx = vm.createContext({
    Date,
    Number,
    String,
    Boolean,
    Math,
    Object,
    chrome: undefined,
    globalThis: {}
  });
  ctx.globalThis = ctx;
  vm.runInContext(bgCode, ctx);

  const sanitizar = ctx.__manoSanitizarPayload;
  assert.equal(typeof sanitizar, 'function');

  const out = sanitizar({
    patient_id: 42,
    nu_cns: ' 700000000000001 ',
    cpf: ' 123.456.789-01 ',
    nome_paciente: ' PACIENTE FICTICIO ',
    pa: ' Cardiologia ',
    procedimento_nome: ' Hemograma completo, Glicose, Creatinina ',
    ret: 'true',
    cid10: ' I10 ',
    cpfprofsol: ' 12345678909 ',
    senha: 'segredo_nunca_guardar',
    imagem_base64: 'data:image/jpeg;base64,ABC'
  });

  assert.equal(out.patient_id, 42);
  assert.equal(out.nu_cns, '700000000000001');
  assert.equal(out.cpf, '123.456.789-01');
  assert.equal(out.nome_paciente, 'PACIENTE FICTICIO');
  assert.equal(out.pa, 'Cardiologia');
  assert.equal(out.procedimento_nome, 'Hemograma completo, Glicose, Creatinina');
  assert.equal(out.ret, true);
  assert.equal(out.cid10, 'I10');
  assert.equal(out.cpfprofsol, '12345678909');
  assert.equal(out.senha, undefined);
  assert.equal(out.imagem_base64, undefined);
  assert.ok(out.expira_em > out.enviado_em);
  const soCpf = sanitizar({ cpf: '12345678901' });
  assert.ok(soCpf);
  assert.equal(soCpf.cpf, '12345678901');
  const listaLonga = Array.from({ length: 15 }, (_, i) => `EXAME LABORATORIAL COMPLETO NUMERO ${i + 1} (02020100${String(10 + i).padStart(2, '0')})`).join('\n');
  assert.ok(listaLonga.length > 500);
  const comListaLonga = sanitizar({ cpf: '12345678901', procedimento_nome: listaLonga });
  assert.equal(comListaLonga.procedimento_nome, listaLonga);
  assert.equal(sanitizar({}), null);
});

test('content.js detecta telas reais do SISREG III, protege login/assinatura e preenche visivelmente sem clicar', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');

  function makeEl(tag, attrs = {}, extra = {}) {
    const eventos = [];
    const el = {
      tagName: tag.toUpperCase(),
      id: attrs.id || '',
      disabled: Boolean(extra.disabled),
      readOnly: Boolean(extra.readOnly),
      value: extra.value || '',
      checked: Boolean(extra.checked),
      options: extra.options || [],
      style: {},
      scrollCalled: false,
      eventos,
      getAttribute(k) {
        if (k === 'name') return attrs.name || null;
        if (k === 'type') return attrs.type || null;
        if (k === 'role') return attrs.role || null;
        return null;
      },
      scrollIntoView() { this.scrollCalled = true; },
      dispatchEvent(ev) { eventos.push(ev.type); }
    };
    return el;
  }

  function montarSandbox({ host, pathname, elementsMap, allMap = {} }) {
    const win = {
      location: { host, pathname },
      name: 'f_principal',
      HTMLInputElement: function () {},
      HTMLTextAreaElement: function () {},
      HTMLSelectElement: function () {},
      get top() { return {}; }
    };
    win.HTMLInputElement.prototype = {};
    win.HTMLTextAreaElement.prototype = {};
    win.HTMLSelectElement.prototype = {};

    const doc = {
      readyState: 'complete',
      querySelector(sel) {
        for (const parte of String(sel).split(',').map(s => s.trim())) {
          if (elementsMap[parte]) return elementsMap[parte];
        }
        return null;
      },
      querySelectorAll(sel) {
        return allMap[sel] || [];
      }
    };

    const ctx = vm.createContext({
      window: win,
      document: doc,
      Set,
      Array,
      Boolean,
      String,
      Number,
      Object,
      Math,
      RegExp,
      parseInt,
      Event: class FakeEvent {
        constructor(type, opts) { this.type = type; this.opts = opts; }
      },
      chrome: undefined
    });

    vm.runInContext(code, ctx);
    return { win };
  }

  // 1) Tela de login (/cgi-bin/index) -> NUNCA preenche
  const userEl = makeEl('input', { id: 'usuario', name: 'usuario', type: 'text' });
  const passEl = makeEl('input', { id: 'senha', name: 'senha', type: 'password' });
  const loginBox = montarSandbox({
    host: 'sisregiii.saude.gov.br',
    pathname: '/cgi-bin/index',
    elementsMap: { 'input#usuario': userEl, 'input#senha': passEl }
  });
  assert.equal(loginBox.win.__manoDetectarTelaSisreg(), 'login');
  const resLogin = loginBox.win.__manoPreencherTelaSisreg({ nome_paciente: 'TESTE', nu_cns: '700000000000001' });
  assert.equal(resLogin.ok, false);
  assert.equal(userEl.value, '');
  assert.equal(passEl.value, '');

  // 2a) Busca CADWEB (/cgi-bin/cadweb50) COM CNS -> preenche apenas nu_cns (somente dígitos)
  const cnsEl = makeEl('input', { name: 'nu_cns', type: 'text' });
  const nomeEl = makeEl('input', { name: 'nome_paciente', type: 'text' });
  const maeEl = makeEl('input', { name: 'nome_mae', type: 'text' });
  const dnEl = makeEl('input', { id: 'dataNasc', name: 'dt_nascimento', type: 'text' });
  const cadComCns = montarSandbox({
    host: 'sisregiii.saude.gov.br',
    pathname: '/cgi-bin/cadweb50',
    elementsMap: {
      'input[name="nu_cns"]': cnsEl,
      'input[name="nome_paciente"]': nomeEl,
      'input[name="nome_mae"]': maeEl,
      'input[name="dt_nascimento"]': dnEl
    }
  });
  assert.equal(cadComCns.win.__manoDetectarTelaSisreg(), 'cadweb_busca');
  const rCad1 = cadComCns.win.__manoPreencherTelaSisreg({
    nu_cns: '700 0000 0000 0001',
    nome_paciente: 'PACIENTE FICTICIO',
    nome_mae: 'MAE FICTICIA',
    dt_nascimento: '01/02/1980'
  });
  assert.equal(rCad1.ok, true);
  assert.deepEqual(Array.from(rCad1.preenchidos), ['nu_cns']);
  assert.equal(cnsEl.value, '700000000000001');
  assert.equal(nomeEl.value, '');

  // 2b) Busca CADWEB SEM CNS/CPF -> preenche nome, mãe e nascimento + aviso explícito
  cnsEl.value = '';
  const rCad2 = cadComCns.win.__manoPreencherTelaSisreg({
    nu_cns: '',
    nome_paciente: 'PACIENTE FICTICIO',
    nome_mae: 'MAE FICTICIA',
    dt_nascimento: '01/02/1980'
  });
  assert.equal(rCad2.ok, true);
  assert.deepEqual(Array.from(rCad2.preenchidos), ['nome_paciente', 'nome_mae', 'dt_nascimento']);
  assert.equal(nomeEl.value, 'PACIENTE FICTICIO');
  assert.equal(maeEl.value, 'MAE FICTICIA');
  assert.equal(dnEl.value, '01/02/1980');
  assert.match(rCad2.avisos.join(' '), /Sem CPF\/CNS carregados/i);

  // 2c) Busca CADWEB apenas com CPF (11 dígitos) -> preenche nu_cns, limpa nome residual e dispara input/change/blur
  cnsEl.value = '';
  cnsEl.eventos.length = 0;
  nomeEl.value = 'NOME RESIDUAL ANTIGO';
  maeEl.value = 'MAE RESIDUAL';
  dnEl.value = '01/02/1980';
  const rCadCpf = cadComCns.win.__manoPreencherTelaSisreg({
    nu_cns: '',
    cpf: '12345678901',
    nome_paciente: 'PACIENTE FICTICIO',
    nome_mae: 'MAE FICTICIA',
    dt_nascimento: '01/02/1980'
  });
  assert.equal(rCadCpf.ok, true);
  assert.equal(rCadCpf.documentoTipo, 'CPF');
  assert.deepEqual(Array.from(rCadCpf.preenchidos), ['nu_cns']);
  assert.equal(cnsEl.value, '12345678901');
  assert.equal(nomeEl.value, '');
  assert.equal(maeEl.value, '');
  assert.equal(dnEl.value, '');
  assert.deepEqual(Array.from(cnsEl.eventos), ['input', 'change', 'blur']);

  // 2d) Busca CADWEB com CNS e CPF -> prioriza CNS de 15 dígitos em nu_cns
  cnsEl.value = '';
  const rCadAmbos = cadComCns.win.__manoPreencherTelaSisreg({
    nu_cns: '700 0000 0000 0001',
    cpf: '123.456.789-01',
    nome_paciente: 'PACIENTE FICTICIO'
  });
  assert.equal(rCadAmbos.ok, true);
  assert.deepEqual(Array.from(rCadAmbos.preenchidos), ['nu_cns']);
  assert.equal(cnsEl.value, '700000000000001');

  // 2e) Busca CADWEB com CPF digitado dentro de nu_cns -> reconhece 11 dígitos e preenche nu_cns
  cnsEl.value = '';
  const rCadCpfNoCns = cadComCns.win.__manoPreencherTelaSisreg({
    nu_cns: '123.456.789-01',
    cpf: '',
    nome_paciente: 'PACIENTE FICTICIO'
  });
  assert.equal(rCadCpfNoCns.ok, true);
  assert.deepEqual(Array.from(rCadCpfNoCns.preenchidos), ['nu_cns']);
  assert.equal(cnsEl.value, '12345678901');

  // 3) Passo 1 de Marcação (/cgi-bin/marcar) -> pa (com sinônimos reais do SISREG Recife), ret, cid10, cpfprofsol e nomeprofsol
  const paEl = makeEl('select', { name: 'pa' }, {
    options: [
      { value: '', text: 'Selecione...' },
      { value: '101', text: 'CONSULTA EM CARDIOLOGIA - ADULTO' },
      { value: '202', text: 'GRUPO - EXAMES ULTRA-SONOGRAFICOS (DOPPLER) E ECOGRAFIAS' },
      { value: '303', text: 'GRUPO - PATOLOGIA CLINICA (EXAMES DE LABORATORIO)' },
      { value: '404', text: 'COLETA DE MATERIAL P/ EXAME LABORATORIAL' },
      { value: '505', text: 'DIAGNOSTICO POR RADIOLOGIA' }
    ]
  });
  const retEl = makeEl('input', { name: 'ret', type: 'checkbox' });
  const cidEl = makeEl('input', { name: 'cid10', type: 'text' });
  const cpfProfEl = makeEl('select', { name: 'cpfprofsol' }, {
    options: [
      { value: '', text: 'Selecione o profissional' },
      { value: '11122233344', text: 'JOAO CARLOS SILVA' },
      { value: '55566677788', text: 'MARIA SOUZA' }
    ]
  });
  const profEl = makeEl('input', { name: 'nomeprofsol', type: 'text' });
  const passo1 = montarSandbox({
    host: 'sisregiii.saude.gov.br',
    pathname: '/cgi-bin/marcar',
    elementsMap: {
      'select[name="pa"]': paEl,
      'input[name="ret"]': retEl,
      'input[name="cid10"]': cidEl,
      'select[name="cpfprofsol"]': cpfProfEl,
      'input[name="nomeprofsol"]': profEl
    }
  });
  assert.equal(passo1.win.__manoDetectarTelaSisreg(), 'marcar_passo1');
  const rP1 = passo1.win.__manoPreencherTelaSisreg({
    pa: 'Cardiologia',
    ret: true,
    cid10: 'I10',
    nomeprofsol: 'Dr. João Carlos Silva · CRM 12345'
  });
  assert.equal(rP1.ok, true);
  assert.deepEqual(Array.from(rP1.preenchidos), ['pa', 'ret', 'cid10', 'cpfprofsol', 'nomeprofsol']);
  assert.equal(paEl.value, '101');
  assert.equal(paEl.selectedIndex, 1);
  assert.equal(paEl.options[1].selected, true);
  assert.equal(retEl.checked, true);
  assert.equal(cidEl.value, 'I10');
  assert.equal(cpfProfEl.value, '11122233344');
  assert.equal(profEl.value, 'João Carlos Silva');

  // 3a-bis) Regressão: "exame laboratorial", "coleta de exame laboratorial", "Ultrassonografia Doppler" e "Raio X"
  paEl.value = '';
  paEl.selectedIndex = 0;
  paEl.eventos.length = 0;
  passo1.win.__manoPreencherTelaSisreg({ pa: 'exame laboratorial' });
  assert.equal(paEl.value, '303');
  assert.equal(paEl.selectedIndex, 3);
  assert.equal(paEl.options[3].selected, true);
  assert.equal(paEl.eventos.includes('change'), true);

  passo1.win.__manoPreencherTelaSisreg({ pa: 'coleta de exame laboratorial' });
  assert.equal(paEl.value, '404');

  passo1.win.__manoPreencherTelaSisreg({ pa: 'Ultrassonografia Doppler' });
  assert.equal(paEl.value, '202');

  passo1.win.__manoPreencherTelaSisreg({ pa: 'Raio X' });
  assert.equal(paEl.value, '505');

  // 3b) Quando o procedimento `pa` não existe na lista, não adivinha e registra aviso
  paEl.value = '';
  const rP1Miss = passo1.win.__manoPreencherTelaSisreg({
    pa: 'ESPECIALIDADE INEXISTENTE XYZ',
    cid10: 'I10'
  });
  assert.equal(paEl.value, '');
  assert.ok(rP1Miss.avisos.some(a => a.includes('Procedimento Ambulatorial')));

  // 3c) Médico com nome do meio abreviado em cpfprofsol (primeiro + último nome)
  const cpfAbrevEl = makeEl('select', { name: 'cpfprofsol' }, {
    options: [
      { value: '', text: 'Selecione' },
      { value: '99988877766', text: 'FERNANDO R. P. JUNIOR' },
      { value: 'OUTRO', text: 'OUTRO PROFISSIONAL (NAO CADASTRADO)' }
    ]
  });
  const profOutroEl = makeEl('input', { name: 'nomeprofsol', type: 'text' }, { disabled: true });
  cpfAbrevEl.dispatchEvent = function (ev) {
    this.eventos.push(ev.type);
    if (ev.type === 'change' && this.value === 'OUTRO') {
      profOutroEl.disabled = false;
      profOutroEl.style.display = 'inline-block';
    }
  };
  const boxProf = montarSandbox({
    host: 'sisregiii.saude.gov.br',
    pathname: '/cgi-bin/marcar',
    elementsMap: {
      'select[name="cpfprofsol"]': cpfAbrevEl,
      'input[name="nomeprofsol"]': profOutroEl
    }
  });
  const rAbrev = boxProf.win.__manoPreencherTelaSisreg({ nomeprofsol: 'Fernando Rocha Pereira Junior' });
  assert.equal(cpfAbrevEl.value, '99988877766');
  assert.equal(rAbrev.preenchidos.includes('cpfprofsol'), true);

  // 3d) Médico NÃO listado em cpfprofsol -> seleciona OUTRO, destrava nomeprofsol e escreve com input/change/keyup
  cpfAbrevEl.value = '';
  profOutroEl.disabled = true;
  profOutroEl.value = '';
  profOutroEl.eventos.length = 0;
  const rOutro = boxProf.win.__manoPreencherTelaSisreg({ nomeprofsol: 'Dra. Carla Mendes' });
  assert.equal(cpfAbrevEl.value, 'OUTRO');
  assert.equal(profOutroEl.disabled, false);
  assert.equal(profOutroEl.value, 'Carla Mendes');
  assert.deepEqual(profOutroEl.eventos, ['input', 'change', 'blur', 'keyup']);
  assert.equal(rOutro.preenchidos.includes('nomeprofsol'), true);

  // 3e) Passo 2 — Seleção de Exames / Procedimentos (/cgi-bin/marcar com cid10 hidden + checkboxes pa*)
  function makeCb(name, rowText) {
    const el = makeEl('input', { name, type: 'checkbox' });
    const row = { textContent: rowText, style: {} };
    el.closest = (sel) => (sel && sel.includes('tr') ? row : null);
    el.parentElement = { textContent: rowText };
    el._row = row;
    return el;
  }
  const cidHiddenEl = makeEl('input', { name: 'cid10', type: 'hidden' });
  const cbHemo = makeCb('pa1101001', 'HEMOGRAMA COMPLETO');
  const cbGlic = makeCb('pa1101002', 'DOSAGEM DE GLICOSE');
  const cbCreat = makeCb('pa1101003', 'DOSAGEM DE CREATININA');
  const cbUsg = makeCb('pa1670012', 'ULTRA-SONOGRAFIA DOPPLER DE ABDOMEN SUPERIOR');
  const cbExtra = makeCb('pa1101004', 'DOSAGEM DE UREIA');
  const maxEl = makeEl('input', { name: 'max_count', type: 'text' }, { value: '4' });
  const countEl = makeEl('input', { name: 'count', type: 'text' }, { value: '0' });
  const passo2Box = montarSandbox({
    host: 'sisregiii.saude.gov.br',
    pathname: '/cgi-bin/marcar',
    elementsMap: {
      'input[name="cid10"]': cidHiddenEl,
      'input[type="checkbox"][name^="pa"]': cbHemo,
      'input[name="max_count"]': maxEl,
      'input[name="count"]': countEl
    },
    allMap: {
      'input[type="checkbox"][name^="pa"]': [cbHemo, cbGlic, cbCreat, cbUsg, cbExtra]
    }
  });
  assert.equal(passo2Box.win.__manoDetectarTelaSisreg(), 'marcar_procedimentos');
  const rP2 = passo2Box.win.__manoPreencherTelaSisreg({
    procedimento_nome: 'Hemograma completo, Glicose, Creatinina, Exame Inexistente XYZ'
  });
  assert.equal(rP2.ok, true);
  assert.equal(cbHemo.checked, true);
  assert.equal(cbGlic.checked, true);
  assert.equal(cbCreat.checked, true);
  assert.equal(cbExtra.checked, false);
  assert.equal(countEl.value, '3');
  assert.deepEqual(cbHemo.eventos, ['input', 'change']);
  assert.equal(cbHemo._row.style.outline, '3px solid #16a34a');
  assert.ok(rP2.avisos.some(a => a.includes('Exame Inexistente XYZ')));

  // Doppler USG passo 2
  const rP2Usg = passo2Box.win.__manoPreencherTelaSisreg({
    procedimento_nome: 'Ultrassonografia Doppler de Abdomen Superior'
  });
  assert.equal(cbUsg.checked, true);
  assert.equal(countEl.value, '4');
  assert.equal(rP2Usg.preenchidos.length, 1);

  // Respeita max_count = 4 (já tem 4 marcados, não marca o 5º)
  const rP2Max = passo2Box.win.__manoPreencherTelaSisreg({
    procedimento_nome: 'Ureia'
  });
  assert.equal(cbExtra.checked, false);
  assert.ok(rP2Max.avisos.some(a => a.includes('Limite máximo (4)')));

  // Colagem multilinha (1 por linha) com nomes idênticos aos enviados pelo usuário
  const cbCeto = makeCb('pa1101957', '17-CETOSTEROIDES TOTAIS ( 17-CTS ) (0202060055)');
  const cbAsc = makeCb('pa1101935', 'ACIDO ASCORBICO (0202010112)');
  const countMultiEl = makeEl('input', { name: 'count', type: 'text' }, { value: '0' });
  const multiBox = montarSandbox({
    host: 'sisregiii.saude.gov.br',
    pathname: '/cgi-bin/marcar',
    elementsMap: {
      'input[type="checkbox"][name^="pa"]': cbCeto,
      'input[name="count"]': countMultiEl
    },
    allMap: {
      'input[type="checkbox"][name^="pa"]': [cbCeto, cbAsc]
    }
  });
  const rMulti = multiBox.win.__manoPreencherTelaSisreg({
    procedimento_nome: '17-CETOSTEROIDES TOTAIS ( 17-CTS ) (0202060055)\nACIDO ASCORBICO (0202010112)'
  });
  assert.equal(rMulti.ok, true);
  assert.equal(cbCeto.checked, true);
  assert.equal(cbAsc.checked, true);
  assert.equal(countMultiEl.value, '2');

  // Regressão v1.0.8 Layout A: múltiplos checkboxes dentro do mesmo <tr>/<td> separados por <br>
  // Nunca pode ler o texto completo do <tr> e marcar 17-CETOSTEROIDES / ACIDO ASCORBICO no lugar de Hemograma/Glicose
  const sharedRowText = '17-CETOSTEROIDES TOTAIS ( 17-CTS ) (0202060055) ACIDO ASCORBICO (0202010112) HEMOGRAMA COMPLETO DOSAGEM DE GLICOSE';
  function makeSharedCellCb(name, labelText, sharedContainer) {
    const el = makeEl('input', { name, type: 'checkbox' });
    const txtNode = { nodeType: 3, textContent: ` ${labelText} `, nextSibling: { nodeType: 1, tagName: 'BR', nextSibling: null } };
    el.nextSibling = txtNode;
    el.closest = (sel) => (sel && (sel.includes('tr') || sel.includes('td')) ? sharedContainer : null);
    el.parentElement = sharedContainer;
    return el;
  }
  const sharedCbs = [];
  const sharedContainer = {
    textContent: sharedRowText,
    style: {},
    querySelectorAll(sel) {
      return sel && sel.includes('checkbox') ? sharedCbs : [];
    }
  };
  const cbA1 = makeSharedCellCb('pa1101957', '17-CETOSTEROIDES TOTAIS ( 17-CTS ) (0202060055)', sharedContainer);
  const cbA2 = makeSharedCellCb('pa1101935', 'ACIDO ASCORBICO (0202010112)', sharedContainer);
  const cbA3 = makeSharedCellCb('pa1101001', 'HEMOGRAMA COMPLETO', sharedContainer);
  const cbA4 = makeSharedCellCb('pa1101002', 'DOSAGEM DE GLICOSE', sharedContainer);
  sharedCbs.push(cbA1, cbA2, cbA3, cbA4);
  const countLayoutA = makeEl('input', { name: 'count', type: 'text' }, { value: '0' });
  const layoutABox = montarSandbox({
    host: 'sisregiii.saude.gov.br',
    pathname: '/cgi-bin/marcar',
    elementsMap: {
      'input[type="checkbox"][name^="pa"]': cbA1,
      'input[name="count"]': countLayoutA
    },
    allMap: {
      'input[type="checkbox"][name^="pa"]': [cbA1, cbA2, cbA3, cbA4]
    }
  });
  const rLayoutA = layoutABox.win.__manoPreencherTelaSisreg({
    procedimento_nome: 'Hemograma completo, Glicose'
  });
  assert.equal(rLayoutA.ok, true);
  assert.equal(cbA1.checked, false);
  assert.equal(cbA2.checked, false);
  assert.equal(cbA3.checked, true);
  assert.equal(cbA4.checked, true);
  assert.equal(countLayoutA.value, '2');
  assert.equal(sharedContainer.style.outline, undefined);
  assert.equal(cbA3.style.outline, '3px solid #16a34a');

  // Regressão v1.0.8 Layout B: <tr> compartilhado com células separadas <td>[cb1]</td><td>NOME1</td><td>[cb2]</td><td>NOME2</td>
  const trSharedB = {
    textContent: '17-CETOSTEROIDES TOTAIS ( 17-CTS ) HEMOGRAMA COMPLETO',
    style: {},
    querySelectorAll(sel) {
      return sel && sel.includes('checkbox') ? [cbB1, cbB2] : [];
    }
  };
  function makePairCellCb(name, nextTdText) {
    const el = makeEl('input', { name, type: 'checkbox' });
    const nextTd = {
      nodeType: 1,
      tagName: 'TD',
      textContent: nextTdText,
      querySelectorAll() { return []; }
    };
    const ownTd = {
      nodeType: 1,
      tagName: 'TD',
      textContent: ' ',
      nextElementSibling: nextTd,
      style: {},
      querySelectorAll(sel) { return sel && sel.includes('checkbox') ? [el] : []; }
    };
    el.closest = (sel) => {
      if (!sel) return null;
      if (sel.includes('td')) return ownTd;
      if (sel.includes('tr')) return trSharedB;
      return null;
    };
    el.parentElement = ownTd;
    el._ownTd = ownTd;
    return el;
  }
  const cbB1 = makePairCellCb('pa1101957', '17-CETOSTEROIDES TOTAIS ( 17-CTS ) (0202060055)');
  const cbB2 = makePairCellCb('pa1101001', 'HEMOGRAMA COMPLETO');
  const countLayoutB = makeEl('input', { name: 'count', type: 'text' }, { value: '0' });
  const layoutBBox = montarSandbox({
    host: 'sisregiii.saude.gov.br',
    pathname: '/cgi-bin/marcar',
    elementsMap: {
      'input[type="checkbox"][name^="pa"]': cbB1,
      'input[name="count"]': countLayoutB
    },
    allMap: {
      'input[type="checkbox"][name^="pa"]': [cbB1, cbB2]
    }
  });
  const rLayoutB = layoutBBox.win.__manoPreencherTelaSisreg({
    procedimento_nome: 'Hemograma completo'
  });
  assert.equal(rLayoutB.ok, true);
  assert.equal(cbB1.checked, false);
  assert.equal(cbB2.checked, true);
  assert.equal(countLayoutB.value, '1');
  assert.equal(cbB2._ownTd.style.outline, '3px solid #16a34a');

  // 4) Formulário final (/cgi-bin/marcar) -> dt_desejada (por name), carater (normalizado), crm, observacao; assinatura readOnly intacta
  const dtEl = makeEl('input', { id: 'dp1797503957264', name: 'dt_desejada', type: 'text' });
  const caraterEl = makeEl('select', { name: 'carater' }, {
    options: [
      { value: '', text: 'Selecione' },
      { value: '1', text: 'Eletivo' },
      { value: '2', text: 'Urgência' }
    ]
  });
  const crmEl = makeEl('input', { name: 'crm', type: 'text' });
  const obsEl = makeEl('textarea', { name: 'observacao' });
  const assEl = makeEl('input', { name: 'assinatura', type: 'text' }, { readOnly: true, value: 'ASSINATURA_SISREG' });
  const finalBox = montarSandbox({
    host: 'sisregiii.saude.gov.br',
    pathname: '/cgi-bin/marcar',
    elementsMap: {
      'input[name="dt_desejada"]': dtEl,
      'select[name="carater"]': caraterEl,
      'input[name="crm"]': crmEl,
      'textarea[name="observacao"]': obsEl,
      'input[name="assinatura"]': assEl
    }
  });
  assert.equal(finalBox.win.__manoDetectarTelaSisreg(), 'marcar_final');
  const rFin = finalBox.win.__manoPreencherTelaSisreg({
    dt_desejada: '20/12/2026',
    carater: 'Urgência',
    crm: '12345-PE',
    observacao: 'Avaliação cardiológica fictícia'
  });
  assert.equal(rFin.ok, true);
  assert.deepEqual(Array.from(rFin.preenchidos), ['dt_desejada', 'carater', 'crm', 'observacao']);
  assert.equal(dtEl.value, '20/12/2026');
  assert.equal(caraterEl.value, '2');
  assert.equal(crmEl.value, '12345-PE');
  assert.equal(obsEl.value, 'Avaliação cardiológica fictícia');
  assert.deepEqual(obsEl.eventos, ['input', 'change', 'blur']);
  assert.equal(obsEl.style.outline, '3px solid #16a34a');
  assert.equal(assEl.value, 'ASSINATURA_SISREG');
});

test('mano-bridge.js conecta em /admin/mano quando SW responde, acusa serviceWorkerOff se worker falhar e ignora hosts externos', async () => {
  const bridgeCode = fs.readFileSync(path.join(EXT_DIR, 'mano-bridge.js'), 'utf8');

  async function executarBridge({ hostname, pathname, chromeMock }) {
    const attrs = {};
    const posted = [];
    let messageHandler = null;
    const win = {
      location: {
        hostname,
        pathname,
        origin: `https://${hostname}`
      },
      postMessage(msg, targetOrigin) {
        posted.push({ msg, targetOrigin });
      },
      addEventListener(ev, fn) {
        if (ev === 'message') messageHandler = fn;
      }
    };
    const doc = {
      documentElement: {
        setAttribute(k, v) { attrs[k] = v; }
      }
    };
    const ctx = vm.createContext({
      window: win,
      document: doc,
      Boolean,
      String,
      Number,
      Object,
      Date,
      Math,
      Promise,
      setTimeout: (fn) => { fn(); return 0; },
      chrome: chromeMock
    });
    vm.runInContext(bridgeCode, ctx);
    await new Promise(r => setImmediate(r));
    return { attrs, posted, messageHandler, win };
  }

  // 1) Host autorizado + SW ativo -> anuncia MANO_EXT_READY v1.0.2
  const okRes = await executarBridge({
    hostname: 'fila-usf-chico-mendes-teste.vercel.app',
    pathname: '/admin/mano',
    chromeMock: {
      runtime: {
        lastError: null,
        sendMessage(msg, cb) {
          cb({ ok: true, payload: null, resumo: null });
        }
      }
    }
  });
  assert.equal(okRes.attrs['data-mano-ext-version'], '1.8.2');
  assert.equal(okRes.posted.length, 1);
  assert.equal(okRes.posted[0].msg.type, 'MANO_EXT_READY');
  assert.equal(okRes.posted[0].msg.version, '1.8.2');

  // 1b) Também conecta na raiz '/' (Prévia Regulação) no domínio oficial
  const raizRes = await executarBridge({
    hostname: 'fila-usf-chico-mendes.vercel.app',
    pathname: '/',
    chromeMock: {
      runtime: {
        lastError: null,
        sendMessage(_msg, cb) {
          cb({ ok: true, payload: { nome_paciente: 'PACIENTE TESTE' }, resumo: { nome_paciente: 'PACIENTE TESTE' } });
        }
      }
    }
  });
  assert.equal(raizRes.attrs['data-mano-ext-version'], '1.8.2');
  assert.equal(raizRes.posted.length, 1);
  assert.equal(raizRes.posted[0].msg.type, 'MANO_EXT_READY');
  assert.equal(raizRes.posted[0].msg.temDados, true);

  // 2) Receiving end does not exist (SW inativo após reload de v0.2.0) -> NÃO finge ok; retorna serviceWorkerOff=true ao ping
  const offRes = await executarBridge({
    hostname: 'fila-usf-chico-mendes-teste.vercel.app',
    pathname: '/admin/mano',
    chromeMock: {
      runtime: {
        lastError: { message: 'Could not establish connection. Receiving end does not exist.' },
        sendMessage(_msg, cb) { cb(undefined); }
      }
    }
  });
  assert.equal(offRes.posted.length, 0);
  offRes.messageHandler({
    source: offRes.win,
    origin: 'https://fila-usf-chico-mendes-teste.vercel.app',
    data: { source: 'MANO_PAGE', type: 'MANO_EXT_PING', requestId: 'req_1' }
  });
  await new Promise(r => setImmediate(r));
  const pingReply = offRes.posted.find(p => p.msg.requestId === 'req_1');
  assert.ok(pingReply);
  assert.equal(pingReply.msg.ok, false);
  assert.equal(pingReply.msg.serviceWorkerOff, true);
  assert.match(pingReply.msg.error, /REMOVER/i);

  // 3) Host externo não autorizado -> não injeta atributo nem envia mensagem
  const badRes = await executarBridge({
    hostname: 'site-externo-qualquer.vercel.app',
    pathname: '/admin/mano',
    chromeMock: undefined
  });
  assert.equal(badRes.attrs['data-mano-ext-version'], undefined);
  assert.equal(badRes.posted.length, 0);
});

test('content.js (v1.0.9): sinaliza bairro permitido (Areias, Estância, Caçote) e alerta bairro fora da área em cadweb_confirmacao sem vazar PII no diagnóstico', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');

  function rodarCadwebBairro({ setupDom }) {
    const bodyChildren = [];
    const byId = new Map();
    const btnContinuar = { tagName: 'INPUT', style: {}, getAttribute: k => (k === 'name' ? 'btn_continuar' : (k === 'type' ? 'button' : null)) };
    const btnEditar = { tagName: 'INPUT', style: {}, getAttribute: k => (k === 'name' ? 'btn_editar' : (k === 'type' ? 'button' : null)) };

    function criarNo(tagName) {
      const no = {
        tagName: String(tagName || '').toUpperCase(),
        id: '',
        textContent: '',
        style: {},
        children: [],
        setAttribute() {},
        appendChild(ch) {
          this.children.push(ch);
          if (ch && ch.id) byId.set(ch.id, ch);
          return ch;
        },
        remove() {
          if (this.id) byId.delete(this.id);
          const idx = bodyChildren.indexOf(this);
          if (idx >= 0) bodyChildren.splice(idx, 1);
          for (const td of (candidatos || [])) {
            if (Array.isArray(td.children)) {
              const ci = td.children.indexOf(this);
              if (ci >= 0) td.children.splice(ci, 1);
            }
          }
        }
      };
      return no;
    }

    const candidatos = setupDom(criarNo) || [];

    const doc = {
      readyState: 'complete',
      body: {
        children: bodyChildren,
        prepend(el) {
          bodyChildren.unshift(el);
          if (el && el.id) byId.set(el.id, el);
        }
      },
      createElement(tag) {
        return criarNo(tag);
      },
      getElementById(id) {
        if (byId.has(id)) return byId.get(id);
        return bodyChildren.find(c => c.id === id) || null;
      },
      querySelector(sel) {
        const s = String(sel || '');
        if (s.includes('btn_continuar')) return btnContinuar;
        if (s.includes('btn_editar')) return btnEditar;
        return null;
      },
      querySelectorAll(sel) {
        const s = String(sel || '');
        if (s.includes('td')) return candidatos;
        if (s.includes('button')) return [btnContinuar, btnEditar];
        return [];
      }
    };

    const win = {
      location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/cadweb50' },
      name: 'f_principal',
      get top() { return {}; }
    };

    const ctx = vm.createContext({
      window: win,
      document: doc,
      Set,
      Array,
      Boolean,
      String,
      Number,
      Object,
      Math,
      RegExp,
      parseInt,
      Event: class FakeEvent { constructor(t) { this.type = t; } },
      chrome: undefined
    });

    vm.runInContext(code, ctx);
    return { win, doc, btnEditar, bodyChildren, candidatos };
  }

  // 1) <td>Bairro:</td><td>AREIAS</td> -> verde permitido
  const r1 = rodarCadwebBairro({
    setupDom(criarNo) {
      const tdLbl = Object.assign(criarNo('TD'), { textContent: 'Bairro:' });
      const tdVal = Object.assign(criarNo('TD'), { textContent: 'AREIAS' });
      tdLbl.nextElementSibling = tdVal;
      return [tdLbl, tdVal];
    }
  });
  const diag1 = r1.win.__manoColetarDiagnosticoSisreg();
  assert.equal(diag1.telaDetectada, 'cadweb_confirmacao');
  assert.equal(diag1.verificacaoBairro.status, 'permitido');
  assert.equal(diag1.verificacaoBairro.bairroPermitido, 'Areias');
  assert.equal(r1.candidatos[1].style.backgroundColor, '#dcfce7');
  assert.equal(r1.doc.getElementById('mano-alerta-bairro').style.backgroundColor, '#dcfce7');

  // 2) Mesma célula <td>Bairro: ESTÂNCIA</td> -> verde permitido
  const r2 = rodarCadwebBairro({
    setupDom(criarNo) {
      return [Object.assign(criarNo('TD'), { textContent: 'Bairro: ESTÂNCIA' })];
    }
  });
  const res2 = r2.win.__manoVerificarBairroSisreg();
  assert.equal(res2.status, 'permitido');
  assert.equal(res2.bairroPermitido, 'Estância');

  // 3) Cabeçalho <th>Bairro</th> linha 1 + <td>CAÇOTE</td> linha 2 -> verde permitido
  const r3 = rodarCadwebBairro({
    setupDom(criarNo) {
      const thLbl = Object.assign(criarNo('TH'), { textContent: 'Bairro', cellIndex: 1 });
      const tdVal = Object.assign(criarNo('TD'), { textContent: 'CAÇOTE' });
      const tr2 = { cells: [Object.assign(criarNo('TD'), { textContent: 'RECIFE' }), tdVal] };
      const tr1 = { nextElementSibling: tr2 };
      thLbl.closest = (s) => (s && s.includes('tr') ? tr1 : null);
      return [thLbl, tdVal];
    }
  });
  const res3 = r3.win.__manoVerificarBairroSisreg();
  assert.equal(res3.status, 'permitido');
  assert.equal(res3.bairroPermitido, 'Caçote');

  // 4) Bairro fora da área (IBURA) -> vermelho, outline âmbar em btn_editar, zero PII no diagnóstico
  const r4 = rodarCadwebBairro({
    setupDom(criarNo) {
      const tdLbl = Object.assign(criarNo('TD'), { textContent: 'Bairro:' });
      const tdVal = Object.assign(criarNo('TD'), { textContent: 'IBURA' });
      tdLbl.nextElementSibling = tdVal;
      return [tdLbl, tdVal];
    }
  });
  const diag4 = r4.win.__manoColetarDiagnosticoSisreg();
  assert.equal(diag4.verificacaoBairro.status, 'fora_area');
  assert.equal(diag4.verificacaoBairro.bairroPermitido, null);
  assert.equal(r4.candidatos[1].style.backgroundColor, '#fee2e2');
  assert.equal(r4.btnEditar.style.outline, '2px solid #d97706');
  assert.equal(JSON.stringify(diag4).includes('IBURA'), false);

  // 5) Bairro vazio -> vermelho
  const r5 = rodarCadwebBairro({
    setupDom(criarNo) {
      const tdLbl = Object.assign(criarNo('TD'), { textContent: 'Bairro:' });
      const tdVal = Object.assign(criarNo('TD'), { textContent: ' ' });
      tdLbl.nextElementSibling = tdVal;
      return [tdLbl, tdVal];
    }
  });
  const res5 = r5.win.__manoVerificarBairroSisreg();
  assert.equal(res5.status, 'vazio');
  assert.equal(r5.doc.getElementById('mano-alerta-bairro').style.backgroundColor, '#fee2e2');

  // 6) Sem célula de bairro -> nao_identificado, banner âmbar
  const r6 = rodarCadwebBairro({ setupDom: () => [] });
  const res6 = r6.win.__manoVerificarBairroSisreg();
  assert.equal(res6.status, 'nao_identificado');
  assert.equal(r6.doc.getElementById('mano-alerta-bairro').style.backgroundColor, '#fef3c7');

  // 7) Idempotência: chamar 2x mantém apenas 1 banner e 1 badge
  r1.win.__manoVerificarBairroSisreg();
  assert.equal(r1.bodyChildren.filter(el => el.id === 'mano-alerta-bairro').length, 1);
  assert.equal(r1.candidatos[1].children.filter(el => el.id === 'mano-badge-bairro').length, 1);
});

test('content.js (v1.1.0): painel flutuante suspenso monta nas telas preenchíveis/CADWEB, fica oculto no login e preenche Passo 2', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');

  function rodarComPainel({ pathname, elements = {}, all = {} }) {
    const byId = new Map();
    const bodyChildren = [];
    function makeNode(tag) {
      const listeners = {};
      const node = {
        tagName: String(tag || 'DIV').toUpperCase(),
        id: '',
        value: '',
        textContent: '',
        checked: false,
        disabled: false,
        hidden: false,
        style: {},
        children: [],
        _listeners: listeners,
        setAttribute() {},
        getAttribute(k) { return k === 'id' ? this.id : null; },
        addEventListener(ev, fn) {
          if (!listeners[ev]) listeners[ev] = [];
          listeners[ev].push(fn);
        },
        dispatchEvent(ev) {
          const list = listeners[ev?.type] || [];
          for (const fn of list) fn(ev);
        },
        appendChild(ch) {
          this.children.push(ch);
          if (ch && ch.id) byId.set(ch.id, ch);
          return ch;
        },
        prepend(ch) {
          this.children.unshift(ch);
          if (ch && ch.id) byId.set(ch.id, ch);
          return ch;
        },
        remove() {
          if (this.id) byId.delete(this.id);
          const idx = bodyChildren.indexOf(this);
          if (idx >= 0) bodyChildren.splice(idx, 1);
        }
      };
      return node;
    }

    const doc = {
      readyState: 'complete',
      body: {
        children: bodyChildren,
        appendChild(ch) {
          bodyChildren.push(ch);
          if (ch && ch.id) byId.set(ch.id, ch);
          return ch;
        },
        prepend(ch) {
          bodyChildren.unshift(ch);
          if (ch && ch.id) byId.set(ch.id, ch);
          return ch;
        }
      },
      createElement: makeNode,
      getElementById(id) { return byId.get(id) || null; },
      addEventListener() {},
      querySelector(sel) {
        for (const p of String(sel).split(',').map(s => s.trim())) {
          if (elements[p]) return elements[p];
        }
        return null;
      },
      querySelectorAll(sel) {
        return all[sel] || [];
      }
    };

    const win = {
      location: { host: 'sisregiii.saude.gov.br', pathname },
      name: 'f_principal',
      get top() { return {}; }
    };

    const ctx = vm.createContext({
      window: win,
      document: doc,
      Set,
      Array,
      Boolean,
      String,
      Number,
      Object,
      Math,
      RegExp,
      parseInt,
      Event: class FakeEvent { constructor(t) { this.type = t; } },
      chrome: undefined
    });
    vm.runInContext(code, ctx);
    return { win, doc, bodyChildren };
  }

  // 1) Tela de login -> NÃO monta painel flutuante
  const loginRes = rodarComPainel({
    pathname: '/cgi-bin/index',
    elements: { 'input#usuario': { tagName: 'INPUT', getAttribute: () => 'usuario' } }
  });
  assert.equal(loginRes.win.__manoDetectarTelaSisreg(), 'login');
  assert.equal(loginRes.win.__manoMontarPainelFlutuante({ nome_paciente: 'TESTE' }), null);
  assert.equal(loginRes.doc.getElementById('mano-float-widget'), null);

  // 2) Passo 2 (marcar_procedimentos) -> monta painel flutuante idempotente, preenche textarea e marca exame ao clicar
  const cidHid = { tagName: 'INPUT', getAttribute: k => (k === 'type' ? 'hidden' : 'cid10') };
  const txtHemo = { nodeType: 3, textContent: ' HEMOGRAMA COMPLETO ', nextSibling: { nodeType: 1, tagName: 'BR', nextSibling: null } };
  const cbHemo = {
    tagName: 'INPUT',
    checked: false,
    disabled: false,
    readOnly: false,
    style: {},
    nextSibling: txtHemo,
    getAttribute: k => (k === 'name' ? 'pa1101001' : (k === 'type' ? 'checkbox' : null)),
    dispatchEvent() {}
  };
  const passo2Res = rodarComPainel({
    pathname: '/cgi-bin/marcar',
    elements: {
      'input[name="cid10"]': cidHid,
      'input[type="checkbox"][name^="pa"]': cbHemo
    },
    all: {
      'input[type="checkbox"][name^="pa"]': [cbHemo]
    }
  });
  const w1 = passo2Res.win.__manoMontarPainelFlutuante({
    nome_paciente: 'MARIA FLUTUANTE',
    nu_cns: '700000000000999',
    procedimento_nome: 'Hemograma completo'
  });
  const w2 = passo2Res.win.__manoMontarPainelFlutuante();
  assert.ok(w1);
  assert.equal(w1, w2);
  assert.equal(passo2Res.bodyChildren.filter(el => el.id === 'mano-float-widget').length, 1);
  assert.equal(passo2Res.doc.getElementById('mano-float-exames').value, 'Hemograma completo');
  assert.equal(passo2Res.doc.getElementById('mano-float-btn-preencher').disabled, false);
  // Dispara evento click no botão flutuante para validar preenchimento
  const listenersBtn = passo2Res.doc.getElementById('mano-float-btn-preencher')._listeners.click || [];
  assert.equal(listenersBtn.length, 1);
  listenersBtn[0]();
  assert.equal(cbHemo.checked, true);

  // 3) Confirmação CADWEB -> mostra status de bairro no painel flutuante
  const tdLbl = { tagName: 'TD', textContent: 'Bairro:', style: {}, setAttribute() {}, querySelectorAll() { return []; } };
  const tdVal = { tagName: 'TD', textContent: 'AREIAS', style: {}, setAttribute() {}, children: [], appendChild(c) { this.children.push(c); } };
  tdLbl.nextElementSibling = tdVal;
  const cadwebRes = rodarComPainel({
    pathname: '/cgi-bin/cadweb50',
    elements: {
      'input[name="btn_continuar"]': { tagName: 'INPUT', style: {}, getAttribute: () => 'btn_continuar' }
    },
    all: {
      'td, th, dt, label, b, strong': [tdLbl, tdVal]
    }
  });
  cadwebRes.win.__manoMontarPainelFlutuante({ nome_paciente: 'MARIA FLUTUANTE' });
  const bairroFloat = cadwebRes.doc.getElementById('mano-float-bairro-status');
  assert.equal(bairroFloat.hidden, false);
  assert.match(bairroFloat.textContent, /Areias/i);
});

test('content.js (v1.2.0): botão Passar de Fase avança nas 4 telas intermediárias e BLOQUEIA estritamente a última fase (marcar_final), login e bairro fora da área', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');

  function rodarTelaAvanco({ pathname, elements = {}, all = {} }) {
    const byId = new Map();
    const bodyChildren = [];
    function makeNode(tag) {
      const listeners = {};
      return {
        tagName: String(tag || 'DIV').toUpperCase(),
        id: '',
        value: '',
        textContent: '',
        hidden: false,
        disabled: false,
        style: {},
        children: [],
        _listeners: listeners,
        setAttribute() {},
        getAttribute(k) { return k === 'id' ? this.id : null; },
        addEventListener(ev, fn) {
          if (!listeners[ev]) listeners[ev] = [];
          listeners[ev].push(fn);
        },
        appendChild(ch) {
          this.children.push(ch);
          if (ch && ch.id) byId.set(ch.id, ch);
          return ch;
        },
        prepend(ch) {
          bodyChildren.unshift(ch);
          if (ch && ch.id) byId.set(ch.id, ch);
          return ch;
        },
        remove() {
          if (this.id) byId.delete(this.id);
        }
      };
    }

    const doc = {
      readyState: 'complete',
      body: {
        children: bodyChildren,
        appendChild(ch) {
          bodyChildren.push(ch);
          if (ch && ch.id) byId.set(ch.id, ch);
          return ch;
        },
        prepend(ch) {
          bodyChildren.unshift(ch);
          if (ch && ch.id) byId.set(ch.id, ch);
          return ch;
        }
      },
      createElement: makeNode,
      getElementById(id) { return byId.get(id) || null; },
      addEventListener() {},
      querySelector(sel) {
        for (const p of String(sel).split(',').map(s => s.trim())) {
          if (elements[p]) return elements[p];
        }
        return null;
      },
      querySelectorAll(sel) {
        return all[sel] || [];
      }
    };

    const win = {
      location: { host: 'sisregiii.saude.gov.br', pathname },
      name: 'f_principal',
      get top() { return {}; }
    };

    const ctx = vm.createContext({
      window: win,
      document: doc,
      Set,
      Array,
      Boolean,
      String,
      Number,
      Object,
      Math,
      RegExp,
      parseInt,
      Event: class FakeEvent { constructor(t) { this.type = t; } },
      chrome: undefined
    });
    vm.runInContext(code, ctx);
    return { win, doc };
  }

  function makeBtn({ id = null, name = null, value = '', textContent = '' }) {
    let clicked = 0;
    return {
      tagName: 'INPUT',
      id,
      value,
      textContent,
      disabled: false,
      style: {},
      getAttribute(k) {
        if (k === 'type') return 'button';
        if (k === 'name') return name;
        return null;
      },
      click() { clicked++; },
      get clicked() { return clicked; }
    };
  }

  // 1) cadweb_busca -> aciona btn_pesquisar
  const btnPesq = makeBtn({ name: 'btn_pesquisar', value: 'Pesquisar' });
  const rBusca = rodarTelaAvanco({
    pathname: '/cgi-bin/cadweb50',
    elements: {
      'input[name="nu_cns"]': { tagName: 'INPUT', getAttribute: () => 'nu_cns' },
      'input[name="btn_pesquisar"]': btnPesq
    }
  });
  const av1 = rBusca.win.__manoAvancarFaseSisreg();
  assert.equal(av1.ok, true);
  assert.equal(btnPesq.clicked, 1);

  // 2) cadweb_confirmacao com AREIAS -> aciona btn_continuar
  const btnContOk = makeBtn({ name: 'btn_continuar', value: 'Continuar' });
  const tdLblOk = { tagName: 'TD', textContent: 'Bairro:', style: {}, setAttribute() {}, querySelectorAll() { return []; } };
  const tdValOk = { tagName: 'TD', textContent: 'AREIAS', style: {}, setAttribute() {}, children: [], appendChild(c) { this.children.push(c); } };
  tdLblOk.nextElementSibling = tdValOk;
  const rConfOk = rodarTelaAvanco({
    pathname: '/cgi-bin/cadweb50',
    elements: { 'input[name="btn_continuar"]': btnContOk },
    all: { 'td, th, dt, label, b, strong': [tdLblOk, tdValOk] }
  });
  const av2 = rConfOk.win.__manoAvancarFaseSisreg();
  assert.equal(av2.ok, true);
  assert.equal(btnContOk.clicked, 1);

  // 3) cadweb_confirmacao com IBURA -> BLOQUEIA e NÃO clica em btn_continuar
  const btnContBad = makeBtn({ name: 'btn_continuar', value: 'Continuar' });
  const tdLblBad = { tagName: 'TD', textContent: 'Bairro:', style: {}, setAttribute() {}, querySelectorAll() { return []; } };
  const tdValBad = { tagName: 'TD', textContent: 'IBURA', style: {}, setAttribute() {}, children: [], appendChild(c) { this.children.push(c); } };
  tdLblBad.nextElementSibling = tdValBad;
  const rConfBad = rodarTelaAvanco({
    pathname: '/cgi-bin/cadweb50',
    elements: { 'input[name="btn_continuar"]': btnContBad },
    all: { 'td, th, dt, label, b, strong': [tdLblBad, tdValBad] }
  });
  const av3 = rConfBad.win.__manoAvancarFaseSisreg();
  assert.equal(av3.ok, false);
  assert.equal(av3.bloqueado, true);
  assert.equal(btnContBad.clicked, 0);

  // 4) marcar_passo1 (Procurar e Confirmar) -> avança corretamente
  const btnPasso1 = makeBtn({ value: 'Procurar' });
  const rPasso1 = rodarTelaAvanco({
    pathname: '/cgi-bin/marcar',
    elements: { 'select[name="pa"]': { tagName: 'SELECT', getAttribute: () => 'pa' } },
    all: { 'input[type="button"], button, input[type="submit"]': [btnPasso1] }
  });
  const av4 = rPasso1.win.__manoAvancarFaseSisreg();
  assert.equal(av4.ok, true);
  assert.equal(btnPasso1.clicked, 1);

  const btnPasso1Conf = makeBtn({ value: 'Confirmar' });
  const rPasso1Conf = rodarTelaAvanco({
    pathname: '/cgi-bin/marcar',
    elements: { 'select[name="pa"]': { tagName: 'SELECT', getAttribute: () => 'pa' } },
    all: { 'input[type="button"], button, input[type="submit"]': [btnPasso1Conf] }
  });
  assert.equal(rPasso1Conf.win.__manoAvancarFaseSisreg().ok, true);
  assert.equal(btnPasso1Conf.clicked, 1);

  // 5) marcar_procedimentos (Voltar + Confirmar Procedimentos) -> aciona apenas avançar, nunca Voltar
  const btnVoltar = makeBtn({ name: 'btnVoltar', value: 'Voltar' });
  const btnAvProc = makeBtn({ name: 'btnConfirmar', value: 'Confirmar Procedimentos' });
  const rProc = rodarTelaAvanco({
    pathname: '/cgi-bin/marcar',
    elements: {
      'input[name="cid10"]': { tagName: 'INPUT', getAttribute: () => 'hidden' },
      'input[type="checkbox"][name^="pa"]': { tagName: 'INPUT', getAttribute: () => 'checkbox' }
    },
    all: {
      'input[type="button"], button, input[type="submit"]': [btnVoltar, btnAvProc]
    }
  });
  const av5 = rProc.win.__manoAvancarFaseSisreg();
  assert.equal(av5.ok, true);
  assert.equal(btnVoltar.clicked, 0);
  assert.equal(btnAvProc.clicked, 1);

  // 5b) Botão Fechar (#mano-float-close) oculta o painel e mostra #mano-float-reabrir; clicar reabre
  const closeListeners = rProc.doc.getElementById('mano-float-close')._listeners.click || [];
  assert.equal(closeListeners.length, 1);
  closeListeners[0]();
  assert.equal(rProc.doc.getElementById('mano-float-widget').hidden, true);
  assert.equal(rProc.doc.getElementById('mano-float-reabrir').hidden, false);
  const reabrirListeners = rProc.doc.getElementById('mano-float-reabrir')._listeners.click || [];
  reabrirListeners[0]();
  assert.equal(rProc.doc.getElementById('mano-float-widget').hidden, false);
  assert.equal(rProc.doc.getElementById('mano-float-reabrir').hidden, true);

  // 6) marcar_final (última fase) -> BLOQUEIA estritamente, botão Passar oculto/desabilitado e selo de trava visível
  const btnFinal = makeBtn({ id: 'btn_final_envio', name: 'btn_final_envio', value: 'Enviar Solicitação' });
  const rFinal = rodarTelaAvanco({
    pathname: '/cgi-bin/marcar',
    elements: {
      'textarea[name="observacao"]': { tagName: 'TEXTAREA', getAttribute: () => 'observacao' },
      'input[name="dt_desejada"]': { tagName: 'INPUT', getAttribute: () => 'dt_desejada' }
    },
    all: { 'input[type="button"], button, input[type="submit"]': [btnFinal] }
  });
  assert.equal(rFinal.win.__manoDetectarTelaSisreg(), 'marcar_final');
  const av6 = rFinal.win.__manoAvancarFaseSisreg();
  assert.equal(av6.ok, false);
  assert.equal(av6.bloqueado, true);
  assert.equal(btnFinal.clicked, 0);
  assert.equal(rFinal.doc.getElementById('mano-float-btn-avancar').hidden, true);
  assert.equal(rFinal.doc.getElementById('mano-float-btn-avancar').disabled, true);
  assert.equal(rFinal.doc.getElementById('mano-float-trava-final').hidden, false);

  // 7) marcar_resumo e login -> BLOQUEIA estritamente
  const btnSolic = makeBtn({ id: 'btnSolicitar', name: 'btnSolicitar', value: 'Solicitar' });
  const rResumo = rodarTelaAvanco({
    pathname: '/cgi-bin/marcar',
    elements: { 'input#btnSolicitar': btnSolic },
    all: { 'input[type="button"], button, input[type="submit"]': [btnSolic] }
  });
  const av7 = rResumo.win.__manoAvancarFaseSisreg();
  assert.equal(av7.ok, false);
  assert.equal(av7.bloqueado, true);
  assert.equal(btnSolic.clicked, 0);

  const btnEntrar = makeBtn({ name: 'entrar', value: 'Entrar' });
  const rLogin = rodarTelaAvanco({
    pathname: '/cgi-bin/index',
    elements: { 'input#usuario': { tagName: 'INPUT', getAttribute: () => 'usuario' } },
    all: { 'input[type="button"], button, input[type="submit"]': [btnEntrar] }
  });
  const av8 = rLogin.win.__manoAvancarFaseSisreg();
  assert.equal(av8.ok, false);
  assert.equal(av8.bloqueado, true);
  assert.equal(btnEntrar.clicked, 0);
});

test('content.js (v1.4.0): avança com botão OK nas etapas 3/5 e 4/5 ignorando botões do próprio Mano e suporta Voltar Etapa', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');

  function makeBtn({ id = null, name = null, value = '', textContent = '', parentElement = null }) {
    let clicked = 0;
    return {
      tagName: 'INPUT',
      id,
      value,
      textContent,
      parentElement,
      disabled: false,
      style: {},
      getAttribute(k) {
        if (k === 'type') return 'button';
        if (k === 'name') return name;
        if (k === 'value') return value;
        return null;
      },
      click() { clicked++; },
      get clicked() { return clicked; }
    };
  }

  function rodarTela({ pathname, elements = {}, all = {} }) {
    let historyBackCalls = 0;
    const byId = new Map();
    function makeNode(tag) {
      const listeners = {};
      return {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        style: {},
        hidden: false,
        disabled: false,
        value: '',
        textContent: '',
        children: [],
        _listeners: listeners,
        setAttribute(k, v) { if (k === 'id') this.id = v; },
        getAttribute(k) { return k === 'id' ? this.id : null; },
        appendChild(ch) {
          this.children.push(ch);
          ch.parentElement = this;
          if (ch.id) byId.set(ch.id, ch);
          return ch;
        },
        addEventListener(ev, fn) {
          if (!listeners[ev]) listeners[ev] = [];
          listeners[ev].push(fn);
        },
        remove() { byId.delete(this.id); }
      };
    }

    const body = {
      appendChild(el) {
        if (el && el.id) byId.set(el.id, el);
        const stack = [...(el?.children || [])];
        while (stack.length > 0) {
          const cur = stack.shift();
          if (cur && cur.id) byId.set(cur.id, cur);
          if (cur && cur.children) stack.push(...cur.children);
        }
        return el;
      }
    };

    const doc = {
      body,
      createElement: makeNode,
      getElementById(id) { return byId.get(id) || null; },
      querySelector(sel) {
        for (const p of String(sel).split(',').map(s => s.trim())) {
          if (elements[p]) return elements[p];
        }
        return null;
      },
      querySelectorAll(sel) { return all[sel] || []; }
    };

    const win = {
      location: { host: 'sisregiii.saude.gov.br', pathname },
      name: 'f_principal',
      history: { back() { historyBackCalls++; } },
      get top() { return {}; }
    };

    const ctx = vm.createContext({
      window: win,
      document: doc,
      Set,
      Array,
      Boolean,
      String,
      Number,
      Object,
      Math,
      RegExp,
      parseInt,
      Event: class FakeEvent { constructor(t) { this.type = t; } },
      chrome: undefined
    });
    vm.runInContext(code, ctx);
    return { win, doc, getHistoryBackCalls: () => historyBackCalls };
  }

  // Botões falsos simulando elementos filhos dentro do #mano-float-widget
  const fakeManoWrap = { id: 'mano-float-widget', parentElement: null };
  const btnManoFill = makeBtn({ id: 'mano-float-btn-preencher', textContent: 'Preencher Passo 1', parentElement: fakeManoWrap });
  const btnManoNext = makeBtn({ id: 'mano-float-btn-avancar', textContent: 'Avançar (OK)', parentElement: fakeManoWrap });

  // 1) Etapa 3/5 (marcar_passo1): botão unnamed com value="OK" + botões do Mano no DOM -> clica só no OK do SISREG
  const btnOkPasso1 = makeBtn({ value: 'OK' });
  const r3 = rodarTela({
    pathname: '/cgi-bin/marcar',
    elements: { 'select[name="pa"]': { tagName: 'SELECT', getAttribute: () => 'pa' } },
    all: {
      'input[type="button"], button, input[type="submit"]': [btnManoFill, btnManoNext, btnOkPasso1]
    }
  });
  const av3 = r3.win.__manoAvancarFaseSisreg();
  assert.equal(av3.ok, true);
  assert.equal(btnOkPasso1.clicked, 1);
  assert.equal(btnManoFill.clicked, 0);
  assert.equal(btnManoNext.clicked, 0);
  // Voltar na Etapa 3/5 sem botão Voltar no DOM usa history.back()
  const vol3 = r3.win.__manoVoltarFaseSisreg();
  assert.equal(vol3.ok, true);
  assert.equal(r3.getHistoryBackCalls(), 1);
  assert.equal(r3.doc.getElementById('mano-float-btn-voltar').hidden, false);

  // 2) Etapa 4/5 (marcar_procedimentos): botão "Voltar" + botão "OK" + botões do Mano
  const btnSisregVoltar = makeBtn({ value: 'Voltar' });
  const btnOkProc = makeBtn({ value: 'OK' });
  const r4 = rodarTela({
    pathname: '/cgi-bin/marcar',
    elements: {
      'input[name="cid10"]': { tagName: 'INPUT', getAttribute: () => 'hidden' },
      'input[type="checkbox"][name^="pa"]': { tagName: 'INPUT', getAttribute: () => 'checkbox' }
    },
    all: {
      'input[type="button"], button, input[type="submit"]': [btnManoFill, btnManoNext, btnSisregVoltar, btnOkProc]
    }
  });
  const av4 = r4.win.__manoAvancarFaseSisreg();
  assert.equal(av4.ok, true);
  assert.equal(btnOkProc.clicked, 1);
  assert.equal(btnSisregVoltar.clicked, 0);
  // Clicar em Voltar na Etapa 4/5 aciona apenas btnSisregVoltar
  const vol4 = r4.win.__manoVoltarFaseSisreg();
  assert.equal(vol4.ok, true);
  assert.equal(btnSisregVoltar.clicked, 1);
  assert.equal(btnOkProc.clicked, 1);

  // 3) Etapa 5/5 (marcar_final): Passar bloqueado, Voltar permitido (clica só em btnVoltar, nunca em Enviar!)
  const btnFinalVoltar = makeBtn({ name: 'btnVoltar', value: 'Voltar' });
  const btnFinalEnviar = makeBtn({ id: 'btn_final_envio', value: 'Enviar Solicitação' });
  const r5 = rodarTela({
    pathname: '/cgi-bin/marcar',
    elements: {
      'textarea[name="observacao"]': { tagName: 'TEXTAREA', getAttribute: () => 'observacao' },
      'input[name="dt_desejada"]': { tagName: 'INPUT', getAttribute: () => 'dt_desejada' }
    },
    all: {
      'input[type="button"], button, input[type="submit"]': [btnFinalVoltar, btnFinalEnviar]
    }
  });
  assert.equal(r5.doc.getElementById('mano-float-btn-voltar').hidden, false);
  assert.equal(r5.doc.getElementById('mano-float-btn-avancar').hidden, true);
  const av5 = r5.win.__manoAvancarFaseSisreg();
  assert.equal(av5.bloqueado, true);
  const vol5 = r5.win.__manoVoltarFaseSisreg();
  assert.equal(vol5.ok, true);
  assert.equal(btnFinalVoltar.clicked, 1);
  assert.equal(btnFinalEnviar.clicked, 0);

  // 4) Login: Voltar e Passar estritamente bloqueados
  const rLogin2 = rodarTela({
    pathname: '/cgi-bin/index',
    elements: { 'input#usuario': { tagName: 'INPUT', getAttribute: () => 'usuario' } }
  });
  assert.equal(rLogin2.win.__manoVoltarFaseSisreg().bloqueado, true);
});

test('content.js (v1.5.0): marcação inteligente por Nome Completo e/ou Código SISREG (10 dígitos) sem usar código interno e com trava anti-chute', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');

  function makeCbLinha(name, labelText) {
    const el = {
      tagName: 'INPUT',
      checked: false,
      disabled: false,
      readOnly: false,
      style: {},
      labels: [{ textContent: labelText, querySelectorAll: () => [] }],
      getAttribute(k) {
        if (k === 'name') return name;
        if (k === 'type') return 'checkbox';
        return null;
      },
      dispatchEvent() {},
      scrollIntoView() {}
    };
    return el;
  }

  function makeMultiColCb(name, cols) {
    const el = {
      tagName: 'INPUT',
      checked: false,
      disabled: false,
      readOnly: false,
      style: {},
      getAttribute(k) {
        if (k === 'name') return name;
        if (k === 'type') return 'checkbox';
        return null;
      },
      dispatchEvent() {},
      scrollIntoView() {}
    };
    const nodes = cols.map(txt => ({
      nodeType: 1,
      tagName: 'TD',
      textContent: txt,
      querySelectorAll: () => [],
      nextElementSibling: null
    }));
    for (let i = 0; i < nodes.length - 1; i++) {
      nodes[i].nextElementSibling = nodes[i + 1];
    }
    const ownTd = {
      nodeType: 1,
      tagName: 'TD',
      textContent: ' ',
      style: {},
      nextElementSibling: nodes[0] || null,
      querySelectorAll: sel => (sel && sel.includes('checkbox') ? [el] : [])
    };
    el.closest = sel => (sel && sel.includes('td') ? ownTd : null);
    el.parentElement = ownTd;
    return el;
  }

  function rodarPasso2(checkboxes) {
    const cidHid = { tagName: 'INPUT', getAttribute: k => (k === 'type' ? 'hidden' : 'cid10') };
    const countEl = { tagName: 'INPUT', value: '0', style: {}, getAttribute: () => 'count', dispatchEvent() {} };
    const doc = {
      body: null,
      querySelector(sel) {
        if (sel === 'input[name="cid10"]') return cidHid;
        if (sel === 'input[name="count"]') return countEl;
        if (sel === 'input[type="checkbox"][name^="pa"]') return checkboxes[0] || null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === 'input[type="checkbox"][name^="pa"]') return checkboxes;
        return [];
      }
    };
    const win = {
      location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/marcar' },
      name: 'f_principal',
      get top() { return {}; }
    };
    const ctx = vm.createContext({
      window: win,
      document: doc,
      Set,
      Array,
      Boolean,
      String,
      Number,
      Object,
      Math,
      RegExp,
      parseInt,
      Event: class FakeEvent { constructor(t) { this.type = t; } },
      chrome: undefined
    });
    vm.runInContext(code, ctx);
    return { win, countEl };
  }

  const criarListaPadrao = () => [
    makeCbLinha('pa1401979', 'ULTRA-SONOGRAFIA DE PAREDE ABDOMINAL 0205020046 1401979'),
    makeCbLinha('pa1401998', 'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL 0205020046 1401998'),
    makeCbLinha('pa1401999', 'ULTRA-SONOGRAFIA DOPPLER DE ABDOMEN TOTAL 0205020046 1401999'),
    makeCbLinha('pa1401950', 'ULTRA-SONOGRAFIA DE ABDOMEN SUPERIOR 0205020038 1401950'),
    makeCbLinha('pa1402010', 'ULTRA-SONOGRAFIA DO APARELHO URINARIO (RINS, BEXIGA) 0205020054 1402010'),
    makeCbLinha('pa1402020', 'ULTRA-SONOGRAFIA DE ARTICULACAO OMBRO DIREITO 0205020062 1402020'),
    makeCbLinha('pa1402021', 'ULTRA-SONOGRAFIA DE ARTICULACAO OMBRO ESQUERDO 0205020062 1402021'),
    makeCbLinha('pa1102030', 'TIREOGLOBULINA (TG) 0202060365 1102030'),
    makeCbLinha('pa1102031', 'ANTI TIREOGLOBULINA (ATG) 0202060365 1102031')
  ];

  // 1) "USG de Abdome Total" -> marca SOMENTE ABDOMEN TOTAL (nunca Parede Abdominal, Doppler ou Superior)
  {
    const cbs = criarListaPadrao();
    const { win, countEl } = rodarPasso2(cbs);
    const r = win.__manoPreencherTelaSisreg({ procedimento_nome: 'USG de Abdome Total' });
    assert.equal(r.ok, true);
    assert.equal(cbs.filter(c => c.checked).map(c => c.getAttribute('name')).join(','), 'pa1401998');
    assert.equal(countEl.value, '1');
  }

  // 2) "USG Parede Abdominal" -> marca SOMENTE PAREDE ABDOMINAL
  {
    const cbs = criarListaPadrao();
    const { win } = rodarPasso2(cbs);
    const r = win.__manoPreencherTelaSisreg({ procedimento_nome: 'USG Parede Abdominal' });
    assert.equal(r.ok, true);
    assert.equal(cbs.filter(c => c.checked).map(c => c.getAttribute('name')).join(','), 'pa1401979');
  }

  // 3) Nome + código SISREG repetido 0205020046 -> marca SOMENTE ABDOMEN TOTAL
  {
    const cbs = criarListaPadrao();
    const { win } = rodarPasso2(cbs);
    const r = win.__manoPreencherTelaSisreg({ procedimento_nome: 'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL (0205020046)' });
    assert.equal(r.ok, true);
    assert.equal(cbs.filter(c => c.checked).map(c => c.getAttribute('name')).join(','), 'pa1401998');
  }

  // 4) Somente código SISREG único na tela (0205020038) -> marca ABDOMEN SUPERIOR
  {
    const cbs = criarListaPadrao();
    const { win } = rodarPasso2(cbs);
    const r = win.__manoPreencherTelaSisreg({ procedimento_nome: '0205020038' });
    assert.equal(r.ok, true);
    assert.equal(cbs.filter(c => c.checked).map(c => c.getAttribute('name')).join(','), 'pa1401950');
  }

  // 5) Somente código SISREG repetido (0205020046) -> NÃO chuta, avisa ambiguidade
  {
    const cbs = criarListaPadrao();
    const { win } = rodarPasso2(cbs);
    const r = win.__manoPreencherTelaSisreg({ procedimento_nome: '0205020046' });
    assert.equal(r.preenchidos.length, 0);
    assert.equal(cbs.filter(c => c.checked).length, 0);
    assert.match(r.avisos.join(' '), /0205020046.*3 exames/i);
  }

  // 6) Código interno de 7 dígitos (1401998) -> IGNORADO (não marca nada)
  {
    const cbs = criarListaPadrao();
    const { win } = rodarPasso2(cbs);
    const r = win.__manoPreencherTelaSisreg({ procedimento_nome: '1401998' });
    assert.equal(r.preenchidos.length, 0);
    assert.equal(cbs.filter(c => c.checked).length, 0);
  }

  // 7) Vírgula dentro de parênteses (RINS, BEXIGA) + Tireoglobulina (nunca Anti Tireoglobulina)
  {
    const cbs = criarListaPadrao();
    const { win, countEl } = rodarPasso2(cbs);
    const r = win.__manoPreencherTelaSisreg({
      procedimento_nome: 'ULTRA-SONOGRAFIA DO APARELHO URINARIO (RINS, BEXIGA), Tireoglobulina'
    });
    assert.equal(r.preenchidos.length, 2);
    assert.deepEqual(cbs.filter(c => c.checked).map(c => c.getAttribute('name')), ['pa1402010', 'pa1102030']);
    assert.equal(countEl.value, '2');
  }

  // 8) Lateralidade: "USG de Ombro Direito" marca só Direito; "USG de Ombro" trava por ambiguidade
  {
    const cbsDir = criarListaPadrao();
    const { win: wDir } = rodarPasso2(cbsDir);
    wDir.__manoPreencherTelaSisreg({ procedimento_nome: 'USG de Ombro Direito' });
    assert.deepEqual(cbsDir.filter(c => c.checked).map(c => c.getAttribute('name')), ['pa1402020']);

    const cbsAmb = criarListaPadrao();
    const { win: wAmb } = rodarPasso2(cbsAmb);
    const rAmb = wAmb.__manoPreencherTelaSisreg({ procedimento_nome: 'USG de Ombro' });
    assert.equal(rAmb.preenchidos.length, 0);
    assert.equal(cbsAmb.filter(c => c.checked).length, 0);
    assert.match(rAmb.avisos.join(' '), /amb[ií]guo/i);
  }

  // 9) Tabela multi-coluna: <td>[cb]</td><td>NOME</td><td>0205020046</td><td>1401998</td>
  {
    const cbM1 = makeMultiColCb('pa1401979', ['ULTRA-SONOGRAFIA DE PAREDE ABDOMINAL', '0205020046', '1401979']);
    const cbM2 = makeMultiColCb('pa1401998', ['ULTRA-SONOGRAFIA DE ABDOMEN TOTAL', '0205020046', '1401998']);
    const { win } = rodarPasso2([cbM1, cbM2]);
    const r = win.__manoPreencherTelaSisreg({ procedimento_nome: 'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL (0205020046)' });
    assert.equal(r.preenchidos.length, 1);
    assert.equal(cbM1.checked, false);
    assert.equal(cbM2.checked, true);
  }
});

test('content.js (v1.6.0): preenchimento automático na Etapa 1 sem botões CNS/CPF na tela + resumo limpo nas demais etapas', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');
  const byId = new Map();
  const makeNode = (tag) => {
    const node = {
      tagName: String(tag || '').toUpperCase(),
      id: '',
      className: '',
      type: '',
      value: '',
      textContent: '',
      hidden: false,
      disabled: false,
      style: {},
      children: [],
      listeners: {},
      setAttribute(k, v) { this[k] = v; },
      getAttribute(k) { return this[k] ?? null; },
      addEventListener(ev, fn) { this.listeners[ev] = fn; },
      dispatchEvent() {},
      appendChild(ch) {
        this.children.push(ch);
        if (ch && ch.id) byId.set(ch.id, ch);
        return ch;
      },
      remove() {}
    };
    return node;
  };
  const body = makeNode('body');
  const head = makeNode('head');
  const elCns = makeNode('input');
  elCns.name = 'nu_cns';
  elCns.getAttribute = k => (k === 'name' ? 'nu_cns' : (k === 'type' ? 'text' : null));
  const elNome = makeNode('input');
  elNome.name = 'nome_paciente';
  elNome.value = 'RESIDUAL ANTIGO';
  elNome.getAttribute = k => (k === 'name' ? 'nome_paciente' : (k === 'type' ? 'text' : null));
  const doc = {
    body,
    head,
    createElement: makeNode,
    getElementById: id => byId.get(id) || null,
    querySelector: sel => {
      if (String(sel || '').includes('nu_cns')) return elCns;
      if (String(sel || '').includes('nome_paciente')) return elNome;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener() {}
  };
  const win = {
    location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/cadweb50' },
    name: 'f_principal',
    get top() { return {}; }
  };
  const ctx = vm.createContext({
    window: win,
    document: doc,
    Set,
    Array,
    Boolean,
    String,
    Number,
    Object,
    Math,
    RegExp,
    parseInt,
    Event: class FakeEvent { constructor(t) { this.type = t; } },
    chrome: undefined
  });
  vm.runInContext(code, ctx);

  // Ao montar na Etapa 1, preenche automaticamente CPF sem clicar e sem poluir a tela com botões Usar CNS / Usar CPF
  win.__manoMontarPainelFlutuante({
    patient_id: 101,
    enviado_em: 1000,
    nome_paciente: 'PACIENTE FICTICIO',
    cpf: '12345678901'
  });

  assert.equal(byId.get('mano-float-doc-box'), undefined);
  assert.equal(byId.get('mano-float-use-cns'), undefined);
  assert.equal(byId.get('mano-float-use-cpf'), undefined);
  assert.equal(elCns.value, '12345678901');
  assert.equal(elNome.value, '');
  assert.match(byId.get('mano-float-resumo-text').textContent, /CPF 12345678901/);
  assert.match(byId.get('mano-float-feedback').textContent, /Automático:.*CPF/);
});

test('content.js (v1.6.0): Passo 2 lê código de 10 dígitos em célula vizinha, remove siglas curtas entre parênteses e bloqueia código inexistente', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');

  function makeCbNomeECodigoSeparados(name, nomeTexto, codSisreg, codInterno) {
    const cb = {
      tagName: 'INPUT',
      checked: false,
      disabled: false,
      readOnly: false,
      style: {},
      labels: [{ textContent: nomeTexto, querySelectorAll: () => [] }],
      getAttribute(k) {
        if (k === 'name') return name;
        if (k === 'type') return 'checkbox';
        return null;
      },
      dispatchEvent() {},
      scrollIntoView() {}
    };
    const tdCodInt = { nodeType: 1, tagName: 'TD', textContent: codInterno, nextElementSibling: null, querySelectorAll: () => [] };
    const tdCod = { nodeType: 1, tagName: 'TD', textContent: codSisreg, nextElementSibling: tdCodInt, querySelectorAll: () => [] };
    const ownTd = {
      nodeType: 1,
      tagName: 'TD',
      textContent: nomeTexto,
      nextElementSibling: tdCod,
      querySelectorAll: sel => (sel && sel.includes('checkbox') ? [cb] : [])
    };
    cb.closest = sel => (sel && sel.includes('td') ? ownTd : null);
    return cb;
  }

  function rodarPasso2(checkboxes) {
    const cidHid = { tagName: 'INPUT', getAttribute: k => (k === 'type' ? 'hidden' : 'cid10') };
    const countEl = { tagName: 'INPUT', value: '0', style: {}, getAttribute: () => 'count', dispatchEvent() {} };
    const doc = {
      body: null,
      querySelector(sel) {
        if (sel === 'input[name="cid10"]') return cidHid;
        if (sel === 'input[name="count"]') return countEl;
        if (sel === 'input[type="checkbox"][name^="pa"]') return checkboxes[0] || null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === 'input[type="checkbox"][name^="pa"]') return checkboxes;
        return [];
      }
    };
    const win = {
      location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/marcar' },
      name: 'f_principal',
      get top() { return {}; }
    };
    const ctx = vm.createContext({
      window: win, document: doc,
      Set, Array, Boolean, String, Number, Object, Math, RegExp, parseInt,
      Event: class FakeEvent { constructor(t) { this.type = t; } },
      chrome: undefined
    });
    vm.runInContext(code, ctx);
    return { win, countEl };
  }

  const cbs = [
    makeCbNomeECodigoSeparados('pa1', 'HEMOGRAMA COMPLETO', '0202020380', '1101001'),
    makeCbNomeECodigoSeparados('pa2', 'DOSAGEM DE GLICOSE', '0202010473', '1101002'),
    makeCbNomeECodigoSeparados('pa3', 'CREATININA', '0202010317', '1101003'),
    makeCbNomeECodigoSeparados('pa4', 'CLEARANCE DE CREATININA', '0202050025', '1101004'),
    makeCbNomeECodigoSeparados('pa5', 'ULTRA-SONOGRAFIA DE PAREDE ABDOMINAL', '0205020046', '1401979'),
    makeCbNomeECodigoSeparados('pa6', 'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL', '0205020046', '1401998')
  ];

  const { win, countEl } = rodarPasso2(cbs);
  const res = win.__manoPreencherTelaSisreg({
    procedimento_nome: [
      'HEMOGRAMA COMPLETO (HGCOM) (0202020380)',
      'GLICEMIA DE JEJUM (GLC) (0202010473)',
      'CREATININA (CN) (0202010317)',
      'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL (0205020046)',
      'EXAME COM CODIGO INEXISTENTE CREATININA (0202999999)'
    ].join('\n')
  });

  // Marca exatamente os 4 exames certos pelo código+palavra; NÃO marca Clearance nem o código inexistente
  assert.deepEqual(
    cbs.filter(c => c.checked).map(c => c.getAttribute('name')),
    ['pa1', 'pa2', 'pa3', 'pa6']
  );
  assert.equal(countEl.value, '4');
  assert.equal(res.preenchidos.length, 4);
  assert.match(res.avisos.join(' '), /0202999999/);
});

test('content.js (v1.6.0): painel flutuante no Passo 2 atualiza #mano-float-exames ao trocar de paciente e oculta CPF/CNS do resumo', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');
  const byId = new Map();
  const makeNode = (tag) => ({
    tagName: String(tag || '').toUpperCase(),
    id: '',
    className: '',
    type: '',
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    style: {},
    children: [],
    listeners: {},
    setAttribute(k, v) { this[k] = v; },
    getAttribute(k) { return this[k] ?? null; },
    addEventListener(ev, fn) { this.listeners[ev] = fn; },
    dispatchEvent() {},
    appendChild(ch) {
      this.children.push(ch);
      if (ch && ch.id) byId.set(ch.id, ch);
      return ch;
    },
    remove() {}
  });
  const cidHid = makeNode('input');
  cidHid.getAttribute = k => (k === 'type' ? 'hidden' : 'cid10');
  const cbPa = makeNode('input');
  cbPa.getAttribute = k => (k === 'type' ? 'checkbox' : 'pa1101');
  const doc = {
    body: makeNode('body'),
    head: makeNode('head'),
    createElement: makeNode,
    getElementById: id => byId.get(id) || null,
    querySelector: sel => {
      if (sel === 'input[name="cid10"]') return cidHid;
      if (sel === 'input[type="checkbox"][name^="pa"]') return cbPa;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener() {}
  };
  const win = {
    location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/marcar' },
    name: 'f_principal',
    get top() { return {}; }
  };
  const ctx = vm.createContext({
    window: win,
    document: doc,
    Set, Array, Boolean, String, Number, Object, Math, RegExp, parseInt,
    Event: class FakeEvent { constructor(t) { this.type = t; } },
    chrome: undefined
  });
  vm.runInContext(code, ctx);

  win.__manoMontarPainelFlutuante({
    patient_id: 1,
    enviado_em: 100,
    nome_paciente: 'PACIENTE UM',
    nu_cns: '700000000000001',
    procedimento_nome: 'HEMOGRAMA COMPLETO (HGCOM) (0202020380)'
  });
  const ex = byId.get('mano-float-exames');
  assert.equal(ex.value, 'HEMOGRAMA COMPLETO (HGCOM) (0202020380)');
  assert.equal(byId.get('mano-float-resumo-text').textContent, 'PACIENTE UM');

  win.__manoMontarPainelFlutuante({
    patient_id: 2,
    enviado_em: 200,
    nome_paciente: 'PACIENTE DOIS',
    procedimento_nome: 'CREATININA (CN) (0202010317)\nUREIA (UREA) (0202010694)'
  });
  assert.equal(ex.value, 'CREATININA (CN) (0202010317)\nUREIA (UREA) (0202010694)');
});

test('content.js (v1.6.1): Passo 2 deduplica checkboxes já marcados, ignora cabeçalho genérico e expande abreviações diretas', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');
  function makeCb(name, texto, codSisreg) {
    const cb = {
      tagName: 'INPUT',
      checked: false,
      disabled: false,
      readOnly: false,
      style: {},
      labels: [{ textContent: `${texto} ${codSisreg}`, querySelectorAll: () => [] }],
      getAttribute(k) {
        if (k === 'name') return name;
        if (k === 'type') return 'checkbox';
        return null;
      },
      dispatchEvent() {},
      scrollIntoView() {}
    };
    const ownTd = {
      nodeType: 1,
      tagName: 'TD',
      textContent: `${texto} ${codSisreg}`,
      nextElementSibling: null,
      querySelectorAll: sel => (sel && sel.includes('checkbox') ? [cb] : [])
    };
    cb.closest = sel => (sel && sel.includes('td') ? ownTd : null);
    return cb;
  }

  const cbs = [
    makeCb('pa1', 'VITAMINA B12 (B12)', '0202010708'),
    makeCb('pa2', 'TGO', '0202010643'),
    makeCb('pa3', 'TGP', '0202010651'),
    makeCb('pa4', 'DOSAGEM DE FOLATO (FOL)', '0202010406'),
    makeCb('pa5', 'HEMOGRAMA COMPLETO (HGCOM)', '0202020380'),
    makeCb('pa6', 'CULTURA PARA IDENTIFICACAO DE BACTERIAS (URINA)', '0202080080'),
    makeCb('pa7', 'ANTIPEROXIDASE /ANTI TPO (ATPO)', '0202030555'),
    makeCb('pa8', 'RUBEOLA , ANTICORPOS IGG (RUBG)', '0202030814')
  ];
  const cidHid = { tagName: 'INPUT', getAttribute: k => (k === 'type' ? 'hidden' : 'cid10') };
  const countEl = { tagName: 'INPUT', value: '0', style: {}, getAttribute: () => 'count', dispatchEvent() {} };
  const doc = {
    body: null,
    querySelector(sel) {
      if (sel === 'input[name="cid10"]') return cidHid;
      if (sel === 'input[name="count"]') return countEl;
      if (sel === 'input[type="checkbox"][name^="pa"]') return cbs[0];
      return null;
    },
    querySelectorAll(sel) {
      if (sel === 'input[type="checkbox"][name^="pa"]') return cbs;
      return [];
    }
  };
  const win = {
    location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/marcar' },
    name: 'f_principal',
    get top() { return {}; }
  };
  const ctx = vm.createContext({
    window: win,
    document: doc,
    Event: class Event { constructor(t) { this.type = t; } },
    chrome: undefined,
    console,
    setTimeout,
    clearTimeout,
    Array, Object, String, Number, Boolean, RegExp, Set, Math, Date, parseInt, isNaN
  });
  vm.runInContext(code, ctx, { filename: 'content.js' });

  const res = win.__manoPreencherTelaSisreg({
    procedimento_nome: [
      'Exames laboratoriais diversos',
      'VITAMINA B12',
      'VITAMINA B12 (0202010708)',
      'TGO',
      'AST',
      'TGP',
      'ALT',
      'Ac. Fol.',
      'Hemog.',
      'Urocul',
      'Atpo',
      'Rubeolag'
    ].join('\n')
  });

  assert.equal(res.ok, true);
  assert.equal(cbs.every(c => c.checked), true);
  assert.equal(res.preenchidos.filter(p => /VITAMINA B12/i.test(p)).length, 1);
  assert.equal(res.preenchidos.filter(p => /\bTGO\b/i.test(p)).length, 1);
  assert.equal(res.preenchidos.filter(p => /\bTGP\b/i.test(p)).length, 1);
  assert.equal(res.avisos.some(a => /diversos/i.test(a)), false);
  assert.equal(res.avisos.length, 0);
});

test('content.js (v1.6.2): select[name="pa"] analisa todas as opções com discriminadores clínicos (Cirurgia vs Clínica, Diagnose vs Consulta, Pediatria/Retorno/Pré-natal)', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');
  const opcoesSisreg = [
    { value: '', text: 'Selecione...' },
    { value: '1', text: '46. CONSULTAS EM GINECOLOGIA' },
    { value: '2', text: '40. CONSULTAS EM CIRURGIA GINECOLOGICA' },
    { value: '3', text: '18. CONSULTA EM PEDIATRIA (0301010072)' },
    { value: '4', text: '41. CONSULTAS EM CIRURGIA PEDIATRICA' },
    { value: '5', text: '39. CONSULTAS EM CIRURGIA GERAL' },
    { value: '6', text: '53. CONSULTAS EM PEQUENAS CIRURGIAS' },
    { value: '7', text: '42. CONSULTAS EM CIRURGIA VASCULAR (ANGIOLOGIA)' },
    { value: '8', text: '38. CONSULTAS EM CIRURGIA CABECA E PESCOCO' },
    { value: '9', text: '37. CONSULTAS EM CARDIOLOGIA' },
    { value: '10', text: '1.5 GRUPO - DIAGNOSE EM CARDIOLOGIA' },
    { value: '11', text: '1.6 GRUPO - CONSULTAS EM NEUROLOGIA' },
    { value: '12', text: '63. DIAGNOSE EM NEUROLOGIA' },
    { value: '13', text: '43. CONSULTAS EM DERMATOLOGIA' },
    { value: '14', text: '9. CONSULTA EM DERMATOLOGIA - PROGRAMA HANSENIASE (0301010072)' },
    { value: '15', text: '14. CONSULTA EM OFTALMOLOGIA >14 ANOS (0301010072)' },
    { value: '16', text: '15. CONSULTA EM OFTALMOLOGIA - PEDIATRIA (0301010072)' },
    { value: '17', text: '17. CONSULTA EM OFTALMOLOGIA - RETORNO (0301010072)' },
    { value: '18', text: '33. ATENDIMENTO FISIOTERAPEUTICO' },
    { value: '19', text: '71. PATOLOGIA CLINICA (EXAMES DE LABORATORIO)' },
    { value: '20', text: '4. COLETA DE MATERIAL P/ EXAME LABORATORIAL (0201020041)' },
    { value: '21', text: '5. COLETA DE MATERIAL P/ EXAME LABORATORIAL - PRE-NATAL (0201020041)' },
    { value: '22', text: '1.11 GRUPO - CONSULTAS EM PRE-NATAL DE ALTO RISCO' },
    { value: '23', text: '35. CIRURGIA BUCO MAXILO / DIAGNOSTICO ORAL' },
    { value: '24', text: '30. ATENDIMENTO EM ODONTOLOGIA' }
  ];

  function testarPa(payload) {
    const opts = opcoesSisreg.map(o => ({ value: o.value, text: o.text, textContent: o.text, selected: false, disabled: false }));
    const paEl = {
      tagName: 'SELECT',
      options: opts,
      value: '',
      selectedIndex: 0,
      disabled: false,
      readOnly: false,
      style: {},
      getAttribute: k => (k === 'name' ? 'pa' : null),
      dispatchEvent() {},
      scrollIntoView() {}
    };
    const cidEl = { tagName: 'INPUT', disabled: false, readOnly: false, style: {}, getAttribute: k => (k === 'name' ? 'cid10' : 'text'), dispatchEvent() {}, scrollIntoView() {} };
    const doc = {
      body: null,
      querySelector(sel) {
        if (sel === 'select[name="pa"]') return paEl;
        if (sel === 'input[name="cid10"]') return cidEl;
        return null;
      },
      querySelectorAll: () => []
    };
    const win = {
      location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/marcar' },
      name: 'f_principal',
      get top() { return {}; }
    };
    const ctx = vm.createContext({
      window: win,
      document: doc,
      Event: class Event { constructor(t) { this.type = t; } },
      chrome: undefined,
      console,
      setTimeout,
      clearTimeout,
      Array, Object, String, Number, Boolean, RegExp, Set, Math, Date, parseInt, isNaN
    });
    vm.runInContext(code, ctx, { filename: 'content.js' });
    const res = win.__manoPreencherTelaSisreg(payload);
    return { value: paEl.value, texto: opts[paEl.selectedIndex]?.text || '', res };
  }

  const casos = [
    [{ pa: 'Consulta em cirurgia ginecológica' }, '2'],
    [{ pa: 'CONSULTAS EM CIRURGIA GINECOLOGICA' }, '2'],
    [{ pa: 'Consulta em ginecologia' }, '1'],
    [{ pa: 'GINECOLOGIA', procedimento_nome: 'CONSULTA EM CIRURGIA GINECOLOGICA - MIOMECTOMIA' }, '2'],
    [{ pa: 'Consulta em cirurgia pediátrica' }, '4'],
    [{ pa: 'Consulta em pediatria' }, '3'],
    [{ pa: 'Diagnose em cardiologia' }, '10'],
    [{ pa: 'Cardiologia' }, '9'],
    [{ pa: 'Dermatologia' }, '13'],
    [{ pa: 'Oftalmologia pediatria' }, '16'],
    [{ pa: 'Oftalmologia retorno' }, '17'],
    [{ pa: 'Fisioterapia uroginecológica' }, '18'],
    [{ pa: 'Coleta de exame laboratorial pré-natal' }, '21'],
    [{ pa: 'Angiologia' }, '7']
  ];

  for (const [payload, esperado] of casos) {
    const out = testarPa(payload);
    assert.equal(out.value, esperado, `Para ${JSON.stringify(payload)} esperava value=${esperado}, obteve value=${out.value} ("${out.texto}") avisos=${JSON.stringify(out.res.avisos)}`);
  }
});

test('content.js (v1.6.3): infere PA bidirecionalmente a partir dos exames (USG sem vs com Doppler, Lab) e corrige painel flutuante arrastável + selo dinâmico', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');
  const popupHtml = fs.readFileSync(path.join(EXT_DIR, 'popup.html'), 'utf8');

  // 1) Sem versão antiga hardcoded no cabeçalho do painel flutuante nem no popup.html
  assert.equal(code.includes("hdrBadge.textContent = 'v1.6.0'"), false);
  assert.equal(code.includes('hdrBadge.textContent = `v${MANO_EXT_VERSION}`'), true);
  assert.equal(popupHtml.includes('v1.6.0'), false);
  assert.equal(popupHtml.includes('v1.8.2'), true);

  // 2) CSS do #mano-float-widget não trava right/bottom com !important (evita painel esticado/agarrado embaixo ao arrastar)
  const mWidgetCss = code.match(/#mano-float-widget\s*\{([\s\S]*?)\}/);
  assert.ok(mWidgetCss, 'Bloco CSS #mano-float-widget deve existir');
  assert.equal(/right:\s*16px\s*!important/.test(mWidgetCss[1]), false);
  assert.equal(/bottom:\s*16px\s*!important/.test(mWidgetCss[1]), false);
  assert.equal(/setEstilo(?:Box)?Imp\((?:box,\s*)?'bottom',\s*'auto'\)/.test(code), true);
  assert.equal(/setEstilo(?:Box)?Imp\((?:box,\s*)?'right',\s*'auto'\)/.test(code), true);

  // 3) Inferência bidirecional Exames <-> PA (sem Doppler vs com Doppler vs Lab)
  const opcoesUsg = [
    { value: '', text: 'Selecione...' },
    { value: '68', text: '68. EXAMES ULTRA-SONOGRAFICOS' },
    { value: '115', text: '1.15 GRUPO - EXAMES ULTRA-SONOGRAFICOS (DOPPLER) E ECOGRAFIAS' },
    { value: '71', text: '71. PATOLOGIA CLINICA (EXAMES DE LABORATORIO)' },
    { value: '46', text: '46. CONSULTAS EM GINECOLOGIA' },
    { value: '40', text: '40. CONSULTAS EM CIRURGIA GINECOLOGICA' }
  ];

  function testarPaUsg(payload) {
    const opts = opcoesUsg.map(o => ({ value: o.value, text: o.text, textContent: o.text, selected: false, disabled: false }));
    const paEl = {
      tagName: 'SELECT',
      options: opts,
      value: '',
      selectedIndex: 0,
      disabled: false,
      readOnly: false,
      style: {},
      getAttribute: k => (k === 'name' ? 'pa' : null),
      dispatchEvent() {},
      scrollIntoView() {}
    };
    const cidEl = { tagName: 'INPUT', disabled: false, readOnly: false, style: {}, getAttribute: k => (k === 'name' ? 'cid10' : 'text'), dispatchEvent() {}, scrollIntoView() {} };
    const doc = {
      body: null,
      querySelector: sel => (sel === 'select[name="pa"]' ? paEl : (sel === 'input[name="cid10"]' ? cidEl : null)),
      querySelectorAll: () => []
    };
    const win = {
      location: { host: 'sisregiii.saude.gov.br', pathname: '/cgi-bin/marcar' },
      name: 'f_principal',
      get top() { return {}; }
    };
    const ctx = vm.createContext({
      window: win,
      document: doc,
      Event: class Event { constructor(t) { this.type = t; } },
      chrome: undefined,
      console,
      setTimeout,
      clearTimeout,
      Array, Object, String, Number, Boolean, RegExp, Set, Math, Date, parseInt, isNaN
    });
    vm.runInContext(code, ctx, { filename: 'content.js' });
    const res = win.__manoPreencherTelaSisreg(payload);
    return { value: paEl.value, texto: opts[paEl.selectedIndex]?.text || '', res };
  }

  const procsSemDoppler = 'ULTRA-SONOGRAFIA DE PAREDE ABDOMINAL (0205020046)\nULTRA-SONOGRAFIA DE ABDOMEN TOTAL (0205020046)';
  assert.equal(testarPaUsg({ pa: '', procedimento_nome: procsSemDoppler }).value, '68');
  assert.equal(testarPaUsg({ pa: 'EXAMES ULTRA-SONOGRAFICOS', procedimento_nome: procsSemDoppler }).value, '68');
  assert.equal(testarPaUsg({ pa: 'EXAMES ULTRA-SONOGRAFICOS (DOPPLER) E ECOGRAFIAS', procedimento_nome: procsSemDoppler }).value, '68');
  assert.equal(testarPaUsg({ pa: 'ULTRA-SONOGRAFIA DE PAREDE ABDOMINAL (0205020046)', procedimento_nome: '' }).value, '68');
  assert.equal(testarPaUsg({ pa: '', procedimento_nome: 'ULTRA-SONOGRAFIA DOPPLER DE ABDOMEN TOTAL (0205020046)' }).value, '115');
  assert.equal(testarPaUsg({ pa: '', procedimento_nome: 'HEMOGRAMA COMPLETO (0202020380)' }).value, '71');
  const outRes = testarPaUsg({ pa: '', procedimento_nome: procsSemDoppler });
  assert.equal(outRes.res.paSelecionado, '68. EXAMES ULTRA-SONOGRAFICOS');
});
