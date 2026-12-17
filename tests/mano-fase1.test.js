const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const {
  setupMano,
  extrairAnexoMaisRecentePrevia,
  sanitizarCamposMano,
  validarCodigoSolicitacaoMano,
  limparSolicitacoesManoExpiradas
} = require('../lib/mano');
const {
  isPreviaEncaminhamentoSisreg,
  SQL_EH_ENCAMINHAMENTO_PREVIA
} = require('../lib/receitas');

const ROOT = path.join(__dirname, '..');

function criarMockPoolMano(initialState = {}) {
  const state = {
    patients: initialState.patients || [],
    receitas_previas: initialState.receitas_previas || [],
    mano_solicitacoes: initialState.mano_solicitacoes || []
  };
  const queries = [];

  const pool = {
    state,
    queries,
    async query(sqlRaw, params = []) {
      const sql = String(sqlRaw).replace(/\s+/g, ' ').trim();
      queries.push({ sql, params });

      if (sql.includes("to_regclass('public.mano_solicitacoes')")) {
        return { rows: [{ tbl: 'mano_solicitacoes' }] };
      }
      if (sql.includes("to_regclass('public.receitas_previas')")) {
        return { rows: [{ tbl: 'receitas_previas' }] };
      }
      if (sql.startsWith('CREATE TABLE IF NOT EXISTS mano_solicitacoes') ||
          sql.startsWith('CREATE INDEX IF NOT EXISTS idx_mano_solicitacoes') ||
          sql.startsWith('ALTER TABLE receitas_previas')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.startsWith('DELETE FROM mano_solicitacoes')) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM receitas_previas')) {
        return { rows: [], rowCount: 0 };
      }

      if (sql.includes('FROM receitas_previas rp') && sql.includes('ORDER BY COALESCE')) {
        const rows = state.receitas_previas
          .filter(rp => isPreviaEncaminhamentoSisreg(rp))
          .map(rp => {
            const p = state.patients.find(x => x.id === rp.patient_id) || {};
            const m = state.mano_solicitacoes.find(x => x.patient_id === rp.patient_id) || {};
            return {
              previa_id: rp.id,
              patient_id: rp.patient_id,
              tipo_receita: rp.tipo_receita,
              fila_sugerida: rp.fila_sugerida,
              paciente_nome_ocr: rp.paciente_nome_ocr,
              paciente_cns: rp.paciente_cns,
              medico_emitente: rp.medico_emitente,
              observacoes: rp.observacoes,
              dados_extras: rp.dados_extras,
              tem_imagem: rp.tem_imagem,
              qtd_anexos: rp.qtd_anexos,
              anexos_meta: rp.anexos_meta,
              fila_nome: p.nome || null,
              fila_setor: p.setor || null,
              fila_status: p.status || null,
              mano_status: m.status || 'pendente',
              campos_json: m.campos_json || null,
              codigo_solicitacao: m.codigo_solicitacao || null,
              anexo_apagado: Boolean(m.anexo_apagado)
            };
          });
        return { rows };
      }

      if (sql.includes('FROM receitas_previas rp') && sql.includes('WHERE rp.patient_id = $1')) {
        const pid = Number(params[0]);
        const rp = state.receitas_previas.find(x => x.patient_id === pid);
        if (!rp || !isPreviaEncaminhamentoSisreg(rp)) return { rows: [] };
        const p = state.patients.find(x => x.id === pid) || {};
        const m = state.mano_solicitacoes.find(x => x.patient_id === pid) || {};
        return {
          rows: [{
            ...rp,
            fila_nome: p.nome || null,
            fila_setor: p.setor || null,
            fila_status: p.status || null,
            mano_status: m.status || null,
            campos_json: m.campos_json || null,
            codigo_solicitacao: m.codigo_solicitacao || null,
            anexo_apagado: Boolean(m.anexo_apagado)
          }]
        };
      }

      if (sql === 'SELECT id FROM receitas_previas WHERE patient_id = $1') {
        const rp = state.receitas_previas.find(x => x.patient_id === Number(params[0]));
        return { rows: rp ? [{ id: rp.id }] : [] };
      }

      if (sql === 'SELECT id, status, setor FROM patients WHERE id = $1') {
        const p = state.patients.find(x => x.id === Number(params[0]));
        return { rows: p ? [{ id: p.id, status: p.status, setor: p.setor }] : [] };
      }

      if (sql.startsWith('UPDATE receitas_previas SET imagem_base64 = NULL')) {
        const pid = Number(params[0]);
        const rp = state.receitas_previas.find(x => x.patient_id === pid);
        if (!rp) return { rows: [], rowCount: 0 };
        rp.imagem_base64 = null;
        rp.anexos = null;
        rp.tem_imagem = false;
        rp.qtd_anexos = 0;
        rp.anexos_meta = [];
        return { rows: [{ id: rp.id, patient_id: pid }], rowCount: 1 };
      }

      if (sql.startsWith('INSERT INTO mano_solicitacoes') && sql.includes("'em_revisao'")) {
        const [pid, previaId, camposStr, user] = params;
        let m = state.mano_solicitacoes.find(x => x.patient_id === Number(pid));
        if (!m) {
          m = {
            id: state.mano_solicitacoes.length + 1,
            patient_id: Number(pid),
            previa_id: previaId,
            status: 'em_revisao',
            campos_json: JSON.parse(camposStr),
            codigo_solicitacao: null,
            anexo_apagado: false,
            criado_por: user
          };
          state.mano_solicitacoes.push(m);
        } else {
          m.campos_json = JSON.parse(camposStr);
          if (m.status !== 'concluido') m.status = 'em_revisao';
        }
        return { rows: [m] };
      }

      if (sql.startsWith('INSERT INTO mano_solicitacoes') && sql.includes("'concluido'")) {
        const [pid, previaId, camposStr, codigo, apagado, user] = params;
        let m = state.mano_solicitacoes.find(x => x.patient_id === Number(pid));
        if (!m) {
          m = {
            id: state.mano_solicitacoes.length + 1,
            patient_id: Number(pid),
            previa_id: previaId,
            status: 'concluido',
            campos_json: camposStr ? JSON.parse(camposStr) : {},
            codigo_solicitacao: codigo,
            anexo_apagado: Boolean(apagado),
            concluido_por: user
          };
          state.mano_solicitacoes.push(m);
        } else {
          m.status = 'concluido';
          if (camposStr) m.campos_json = JSON.parse(camposStr);
          m.codigo_solicitacao = codigo;
          m.anexo_apagado = Boolean(m.anexo_apagado || apagado);
          m.concluido_por = user;
        }
        return { rows: [m] };
      }

      if (sql.startsWith('UPDATE mano_solicitacoes SET anexo_apagado = TRUE')) {
        const pid = Number(params[0]);
        const m = state.mano_solicitacoes.find(x => x.patient_id === pid);
        if (m) m.anexo_apagado = true;
        return { rows: [], rowCount: m ? 1 : 0 };
      }

      return { rows: [], rowCount: 0 };
    }
  };
  return pool;
}

test('Mano Fase 1 (Segurança Admin & Privacidade): bloqueia 401/403 para não-admin e mantém zero arquivos em public/ e zero IA externa', async () => {
  // 1. Nenhuma pasta ou arquivo do Mano em public/
  assert.equal(fs.existsSync(path.join(ROOT, 'public', 'mano')), false);
  const libManoSrc = fs.readFileSync(path.join(ROOT, 'lib', 'mano.js'), 'utf8');
  const frontHtml = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'index.html'), 'utf8');
  const frontJs = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'mano.js'), 'utf8');
  assert.equal(libManoSrc.includes('ocr-ai'), true);
  assert.equal(libManoSrc.includes('groq'), false);
  assert.equal(libManoSrc.includes('multer'), false);
  assert.equal(frontHtml.includes('type="file"'), false);
  assert.equal(frontHtml.includes('id="btn-ler-ia-mano"'), true);
  assert.equal(frontHtml.includes('id="mano-busca"'), true);
  assert.equal(frontHtml.includes('id="mano-filtros-status"'), true);
  assert.equal(frontHtml.includes('class="mano-section"'), true);
  assert.equal(frontHtml.includes('id="btn-zoom-reset"'), true);
  const regSisregSrc = fs.readFileSync(path.join(ROOT, 'public', 'regulacao-sisreg.js'), 'utf8');
  assert.equal(regSisregSrc.includes('enviarPreviaParaExtensaoMano'), true);
  assert.equal(regSisregSrc.includes('isAdminManoPermitido'), true);
  assert.equal(regSisregSrc.includes('extrairPaLimpoDaHierarquia'), true);
  assert.equal(frontHtml.includes('id="btn-fechar-pagina"'), true);
  assert.equal(frontHtml.includes('id="btn-fechar-editor"'), true);
  assert.equal(frontHtml.includes('class="mano-empty-steps"'), true);
  assert.equal(frontHtml.includes('id="f-pa"'), true);
  assert.equal(frontHtml.includes('id="f-procedimento_nome"'), true);
  assert.equal(frontHtml.includes('id="f-ret"'), true);
  assert.equal(frontHtml.includes('id="btn-enviar-extensao"'), true);
  assert.equal(frontHtml.includes('id="mano-ext-pill"'), true);
  assert.equal(frontHtml.includes('id="mano-aviso-bairros"'), true);
  assert.equal(frontHtml.includes('Areias'), true);
  assert.equal(frontHtml.includes('Estância'), true);
  assert.equal(frontHtml.includes('Caçote'), true);
  assert.equal(frontHtml.includes('Custo Zero'), false);
  assert.equal(frontHtml.includes('sem IA externa'), false);
  assert.equal(frontHtml.includes('IAs externas'), false);
  assert.equal(frontJs.includes('MANO_EXT_ENVIAR_PAYLOAD'), true);
  assert.equal(frontJs.includes('MANO_EXT_LIMPAR_PAYLOAD'), true);
  assert.equal(frontJs.includes('generativelanguage'), false);
  assert.equal(frontJs.includes('api.groq.com'), false);

  const mockPool = criarMockPoolMano({
    patients: [
      { id: 101, nome: 'MARIA FICTICIA ATIVA', setor: 'Médico', status: 'aguardando' },
      { id: 202, nome: 'JOSE FICTICIO CONCLUIDO', setor: 'Enfermagem', status: 'atendido' },
      { id: 303, nome: 'ANA FICTICIA EXAME LOCAL', setor: 'Médico', status: 'aguardando' }
    ],
    receitas_previas: [
      {
        id: 1,
        patient_id: 101,
        tipo_receita: 'sisreg',
        fila_sugerida: 'Regulação',
        paciente_nome_ocr: 'MARIA FICTICIA ATIVA',
        paciente_cns: '700000000000001',
        observacoes: 'Encaminhamento cardiologia ficticio',
        dados_extras: { destino_ia: 'sisreg', cid10: 'I10' },
        imagem_base64: 'data:image/jpeg;base64,QU5USUdPX0FORVhPXzE=',
        anexos: [
          { categoria: 'encaminhamento', imagem_base64: 'data:image/jpeg;base64,QU5FWElPXzFfQU5USUdP' },
          { categoria: 'encaminhamento', imagem_base64: 'data:image/jpeg;base64,QU5FWElPXzJfTUFJU19SRUNFTlRF' }
        ],
        tem_imagem: true,
        qtd_anexos: 2,
        anexos_meta: []
      },
      {
        id: 2,
        patient_id: 202,
        tipo_receita: 'sisreg',
        fila_sugerida: 'Regulação',
        paciente_nome_ocr: 'JOSE FICTICIO CONCLUIDO',
        paciente_cns: '700000000000002',
        observacoes: 'Pedido exame ficticio SISREG',
        dados_extras: { destino_ia: 'sisreg', tipo_documento: 'exame' },
        imagem_base64: 'data:image/jpeg;base64,Sk9TRV9GSUNUSUNJT18yMDI=',
        anexos: null,
        tem_imagem: true,
        qtd_anexos: 1,
        anexos_meta: []
      },
      {
        id: 3,
        patient_id: 303,
        tipo_receita: 'comum',
        fila_sugerida: 'Médico',
        paciente_nome_ocr: 'ANA FICTICIA EXAME LOCAL',
        paciente_cns: '700000000000003',
        observacoes: 'Hemograma laboratorio local (fora do SISREG)',
        dados_extras: { destino_ia: 'receita', tipo_documento: 'exame' },
        imagem_base64: 'data:image/jpeg;base64,RVhBTUVfTE9DQUxfMjRI',
        anexos: null,
        tem_imagem: true,
        qtd_anexos: 1,
        anexos_meta: []
      }
    ]
  });

  const app = express();
  app.use(express.json());
  setupMano(app, mockPool, {
    getSessionFromRequest(req) {
      const role = req.headers['x-test-role'];
      if (!role) return null;
      return { role, usuario: `user_${role}` };
    },
    isValidAdminPass(pass) {
      return pass === 'admin-secret-test';
    }
  });

  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const rotasProtegidas = [
      '/admin/mano',
      '/admin/mano/assets/mano.js',
      '/admin/mano/assets/mano.css',
      '/api/admin/mano/status',
      '/api/admin/mano/atendimentos',
      '/api/admin/mano/atendimentos/101/anexo'
    ];

    // Anônimo -> 401 + no-store
    for (const r of rotasProtegidas) {
      const res = await fetch(`${base}${r}`);
      assert.equal(res.status, 401, `Esperado 401 para anônimo em ${r}`);
      assert.ok(String(res.headers.get('cache-control')).includes('no-store'));
    }

    // Staff e Gerente -> 403 em páginas, assets e APIs
    for (const role of ['staff', 'gerente']) {
      for (const r of rotasProtegidas) {
        const res = await fetch(`${base}${r}`, { headers: { 'x-test-role': role } });
        assert.equal(res.status, 403, `Esperado 403 para role=${role} em ${r}`);
      }
      const rMut = await fetch(`${base}/api/admin/mano/atendimentos/101/concluir`, {
        method: 'POST',
        headers: { 'x-test-role': role, 'content-type': 'application/json' },
        body: JSON.stringify({ codigo_solicitacao: '12345678' })
      });
      assert.equal(rMut.status, 403);
    }

    // Admin -> 200 e bloqueio de path traversal em assets
    const adminHdr = { 'x-test-role': 'admin' };
    const rHtml = await fetch(`${base}/admin/mano`, { headers: adminHdr });
    assert.equal(rHtml.status, 200);
    assert.ok((await rHtml.text()).includes('Mano · Regulação Assistida SISREG III'));

    const rJs = await fetch(`${base}/admin/mano/assets/mano.js`, { headers: adminHdr });
    assert.equal(rJs.status, 200);

    const rTrav = await fetch(`${base}/admin/mano/assets/..%2Fserver.js`, { headers: adminHdr });
    assert.equal(rTrav.status, 404);

    // Status confirma prazos 24h (receitas/exame local) e 168h (7 dias encaminhamento/exame SISREG)
    const rStatus = await fetch(`${base}/api/admin/mano/status`, { headers: adminHdr });
    assert.equal(rStatus.status, 200);
    const dStatus = await rStatus.json();
    assert.equal(dStatus.retencao_receita_horas, 24);
    assert.equal(dStatus.retencao_encaminhamento_horas, 168);

    // Listagem inclui apenas encaminhamento e exame SISREG (101 e 202), deixando exame não-SISREG (303) de fora
    const rLista = await fetch(`${base}/api/admin/mano/atendimentos`, { headers: adminHdr });
    assert.equal(rLista.status, 200);
    const dLista = await rLista.json();
    const idsLista = (dLista.atendimentos || []).map(a => Number(a.patient_id)).sort((a, b) => a - b);
    assert.deepEqual(idsLista, [101, 202]);

    // Exame não-SISREG (303) também retorna 404 ao tentar abrir anexo direto no Mano
    const rExameLocal = await fetch(`${base}/api/admin/mano/atendimentos/303/anexo`, { headers: adminHdr });
    assert.equal(rExameLocal.status, 404);

    // Anexo vem direto de receitas_previas (mais recente = índice 1)
    const rAnexo = await fetch(`${base}/api/admin/mano/atendimentos/101/anexo`, { headers: adminHdr });
    assert.equal(rAnexo.status, 200);
    const dAnexo = await rAnexo.json();
    assert.equal(dAnexo.anexo.origem, 'receitas_previas');
    assert.equal(dAnexo.anexo.indice, 1);
    assert.equal(dAnexo.anexo.imagem_base64, 'data:image/jpeg;base64,QU5FWElPXzJfTUFJU19SRUNFTlRF');
    assert.equal(dAnexo.paciente_ativo_fila, true);

    // Concluir exige Código da Solicitação válido
    const rSemCod = await fetch(`${base}/api/admin/mano/atendimentos/101/concluir`, {
      method: 'POST',
      headers: { ...adminHdr, 'content-type': 'application/json' },
      body: JSON.stringify({ codigo_solicitacao: '12' })
    });
    assert.equal(rSemCod.status, 400);

    // Opção 1: paciente ATIVO na fila (101) conclui com código, mas NÃO apaga o anexo ainda e avisa quem usa
    const rConcAtivo = await fetch(`${base}/api/admin/mano/atendimentos/101/concluir`, {
      method: 'POST',
      headers: { ...adminHdr, 'content-type': 'application/json' },
      body: JSON.stringify({ codigo_solicitacao: '999888777' })
    });
    assert.equal(rConcAtivo.status, 200);
    const dConcAtivo = await rConcAtivo.json();
    assert.equal(dConcAtivo.anexo_apagado, false);
    assert.equal(dConcAtivo.paciente_ativo_fila, true);
    assert.ok(dConcAtivo.aviso_anexo_ativo);
    assert.ok(dConcAtivo.quem_usa.some(x => x.includes('Fila ativa')));
    assert.ok(mockPool.state.receitas_previas[0].imagem_base64); // preservado até decisão

    // Confirmação explícita do admin apaga binário mantendo observacoes/dados_extras para Formulários PEC
    const rApagar = await fetch(`${base}/api/admin/mano/atendimentos/101/apagar-anexo`, {
      method: 'POST',
      headers: adminHdr
    });
    assert.equal(rApagar.status, 200);
    assert.equal(mockPool.state.receitas_previas[0].imagem_base64, null);
    assert.equal(mockPool.state.receitas_previas[0].anexos, null);
    assert.equal(mockPool.state.receitas_previas[0].tem_imagem, false);
    assert.equal(mockPool.state.receitas_previas[0].observacoes, 'Encaminhamento cardiologia ficticio');

    // Paciente NÃO ativo na fila (202 = 'atendido') apaga o binário imediatamente ao concluir
    const rConcAtendido = await fetch(`${base}/api/admin/mano/atendimentos/202/concluir`, {
      method: 'POST',
      headers: { ...adminHdr, 'content-type': 'application/json' },
      body: JSON.stringify({ codigo_solicitacao: '555444333' })
    });
    assert.equal(rConcAtendido.status, 200);
    const dConcAtendido = await rConcAtendido.json();
    assert.equal(dConcAtendido.anexo_apagado, true);
    assert.equal(dConcAtendido.paciente_ativo_fila, false);
    assert.equal(mockPool.state.receitas_previas[1].imagem_base64, null);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Mano Fase 1 helpers: extração mais recente, sanitização de campos, validação de código e retenção 7d/24h', async () => {
  const ult = extrairAnexoMaisRecentePrevia({
    imagem_base64: 'data:image/jpeg;base64,QU5USUdP',
    anexos: [
      { categoria: 'encaminhamento', imagem_base64: 'data:image/jpeg;base64,UFJJTUVJUkFfRk9UT19URVNU' },
      { categoria: 'encaminhamento', imagem_base64: 'data:image/jpeg;base64,VUxUSU1BX0ZPVE9fVEVTVEU=' }
    ]
  });
  assert.equal(ult.indice, 1);
  assert.equal(ult.imagem_base64, 'data:image/jpeg;base64,VUxUSU1BX0ZPVE9fVEVTVEU=');

  const campos = sanitizarCamposMano({
    nu_cns: ' 700000000000001 ',
    cid10: ' I10 ',
    ret: 1,
    campo_proibido: 'ignorar'
  });
  assert.equal(campos.nu_cns, '700000000000001');
  assert.equal(campos.cid10, 'I10');
  assert.equal(campos.ret, true);
  assert.equal(campos.campo_proibido, undefined);

  assert.equal(validarCodigoSolicitacaoMano('999888777').valid, true);
  assert.equal(validarCodigoSolicitacaoMano('123').valid, false);
  assert.equal(validarCodigoSolicitacaoMano('---').valid, false);

  const delCount = await limparSolicitacoesManoExpiradas(criarMockPoolMano());
  assert.equal(delCount, 1);

  // Confirma que POST /api/reset em server.js preserva encaminhamentos < 7 dias e limpa receitas
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(serverSrc.includes('SQL_EH_ENCAMINHAMENTO_PREVIA'));
  assert.ok(serverSrc.includes("INTERVAL '7 days'"));
  assert.ok(serverSrc.includes('setupMano(app, pool'));

  // Confirma que lib/historico.js chama limpeza 24h receitas / 168h encaminhamentos + mano_solicitacoes
  const histSrc = fs.readFileSync(path.join(ROOT, 'lib', 'historico.js'), 'utf8');
  assert.ok(histSrc.includes('limparPreviasExpiradas(pool, 24, 168)'));
  assert.ok(histSrc.includes('limparSolicitacoesManoExpiradas(pool)'));
});

test('Mano Fase 1 regra de exame SISREG vs exame não-SISREG e botão sigiloso só para Admin', () => {
  // Exame enviado ao SISREG entra na regra de 7 dias / Mano
  assert.equal(isPreviaEncaminhamentoSisreg({
    tipo_receita: 'sisreg',
    fila_sugerida: 'Médico',
    dados_extras: { tipo_documento: 'exame' }
  }), true);
  assert.equal(isPreviaEncaminhamentoSisreg({
    tipo_receita: 'comum',
    fila_sugerida: 'Regulação',
    dados_extras: { tipo_documento: 'exame' }
  }), true);
  assert.equal(isPreviaEncaminhamentoSisreg({
    tipo_receita: 'comum',
    fila_sugerida: 'Médico',
    dados_extras: { tipo_documento: 'exame', destino_ia: 'sisreg' }
  }), true);
  assert.equal(isPreviaEncaminhamentoSisreg({
    tipo_receita: 'comum',
    fila_sugerida: 'Médico',
    dados_extras: { tipo_documento: 'exame', codigo_solicitacao: '123456' }
  }), true);

  // Exame comum que NÃO vai para o SISREG fica fora (expira em 24h e não aparece no Mano)
  assert.equal(isPreviaEncaminhamentoSisreg({
    tipo_receita: 'comum',
    fila_sugerida: 'Médico',
    dados_extras: { tipo_documento: 'exame', destino_ia: 'receita' }
  }), false);
  assert.equal(isPreviaEncaminhamentoSisreg({
    tipo_receita: 'branca',
    fila_sugerida: 'Farmácia',
    dados_extras: { tipo_documento: 'exame' }
  }), false);
  assert.match(SQL_EH_ENCAMINHAMENTO_PREVIA, /tipo_documento.*= 'exame'\s*AND/i);

  // Botão /admin/mano NÃO existe estaticamente em public/index.html; é injetado no DOM somente quando isAdmin === true
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.equal(indexHtml.includes('/admin/mano'), false);
  assert.ok(indexHtml.includes('id="admin-system-pod"'));

  const vm = require('node:vm');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const start = appSrc.indexOf('function syncAdminManoMenuButton(');
  const end = appSrc.indexOf('function updateAdminUI(');
  assert.ok(start > 0 && end > start);
  const fnSrc = appSrc.slice(start, end);

  const btnResetMock = { tag: 'button' };
  const children = [btnResetMock];
  let insertedLink = null;
  const podMock = {
    querySelector(sel) { return sel.includes('resetData') ? btnResetMock : null; },
    insertBefore(node, ref) {
      insertedLink = node;
      const idx = children.indexOf(ref);
      children.splice(idx >= 0 ? idx : children.length, 0, node);
    },
    appendChild(node) {
      insertedLink = node;
      children.push(node);
    }
  };
  let removed = false;
  const ctx = {
    document: {
      getElementById(id) {
        if (id === 'admin-system-pod') return podMock;
        if (id === 'btn-admin-mano') return insertedLink;
        return null;
      },
      createElement(tag) {
        return {
          tag,
          remove() {
            removed = true;
            insertedLink = null;
          }
        };
      }
    }
  };
  vm.runInNewContext(`${fnSrc}\nthis.syncAdminManoMenuButton = syncAdminManoMenuButton;`, ctx);

  // Sem admin (gerente / equipe) não cria botão
  ctx.syncAdminManoMenuButton(false);
  assert.equal(insertedLink, null);

  // Com admin cria o link /admin/mano com classe admin-strict-only
  ctx.syncAdminManoMenuButton(true);
  assert.ok(insertedLink);
  assert.equal(insertedLink.href, '/admin/mano');
  assert.ok(insertedLink.className.includes('admin-strict-only'));

  // Ao sair do admin (ou trocar para gerente/equipe), remove do DOM imediatamente
  ctx.syncAdminManoMenuButton(false);
  assert.equal(removed, true);
  assert.equal(insertedLink, null);
});

test('Mano Melhoria 2 (POST /ler-ia sob demanda): protege 401/403, usa Gemini pago mockado, preserva campos ilegíveis como null e respeita OCR_IA_DESATIVADO', async () => {
  const mockPool = criarMockPoolMano({
    patients: [
      { id: 501, nome: 'JOAO FICTICIO IA', setor: 'Médico', status: 'aguardando' }
    ],
    receitas_previas: [
      {
        id: 10,
        patient_id: 501,
        tipo_receita: 'sisreg',
        fila_sugerida: 'Regulação',
        paciente_nome_ocr: 'JOAO FICTICIO IA',
        dados_extras: { destino_ia: 'sisreg', tipo_documento: 'encaminhamento' },
        imagem_base64: 'data:image/jpeg;base64,RkFLRV9FTkNBTUlOSEFNRU5UT19JQQ==',
        anexos: [{ categoria: 'encaminhamento', imagem_base64: 'data:image/jpeg;base64,RkFLRV9FTkNBTUlOSEFNRU5UT19JQQ==' }],
        tem_imagem: true,
        qtd_anexos: 1
      }
    ]
  });

  let geminiChamadas = 0;
  const app = express();
  app.use(express.json());
  setupMano(app, mockPool, {
    geminiApiKey: 'fake-gemini-key-test',
    geminiCallImpl: async ({ model }) => {
      geminiChamadas++;
      return {
        ok: true,
        parsed: {
          paciente_nome: 'JOAO FICTICIO IA',
          nu_cns: '700000000000501',
          nome_mae: null,
          dt_nascimento: '10/05/1970',
          especialidade: 'EXAME LABORATORIAL',
          procedimento_nome: 'Hemograma completo\nDosagem de Glicose',
          ret: false,
          cid10: 'E11.9',
          nomeprofsol: 'Dra. Ana Ficticia',
          crm: 'CRM-PE 99999',
          carater: 'Prioritário',
          observacao: 'Investigação metabólica fictícia',
          confianca: 92,
          alerta_ilegibilidade: null
        },
        model
      };
    },
    getSessionFromRequest: req => {
      const role = req.headers['x-test-role'];
      return role ? { usuario: `user_${role}`, role } : null;
    },
    isValidAdminPass: pass => pass === 'admin-pass-teste'
  });

  const server = app.listen(0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const prevDesativado = process.env.OCR_IA_DESATIVADO;

  try {
    // Bloqueia sem sessão e para não-admin
    const rAnon = await fetch(`${baseUrl}/api/admin/mano/atendimentos/501/ler-ia`, { method: 'POST' });
    assert.equal(rAnon.status, 401);
    const rGer = await fetch(`${baseUrl}/api/admin/mano/atendimentos/501/ler-ia`, {
      method: 'POST',
      headers: { 'x-test-role': 'gerente' }
    });
    assert.equal(rGer.status, 403);
    assert.equal(geminiChamadas, 0);

    // Admin aciona leitura sob demanda com sucesso e campo ilegível (nome_mae) não é inventado
    process.env.OCR_IA_DESATIVADO = 'false';
    const rOk = await fetch(`${baseUrl}/api/admin/mano/atendimentos/501/ler-ia`, {
      method: 'POST',
      headers: { 'x-test-role': 'admin' }
    });
    assert.equal(rOk.status, 200);
    const bodyOk = await rOk.json();
    assert.equal(bodyOk.ok, true);
    assert.equal(bodyOk.campos.nome_paciente, 'JOAO FICTICIO IA');
    assert.equal(bodyOk.campos.nu_cns, '700000000000501');
    assert.equal(bodyOk.campos.nome_mae, undefined);
    assert.equal(bodyOk.campos.pa, 'EXAME LABORATORIAL');
    assert.equal(bodyOk.campos.procedimento_nome, 'Hemograma completo\nDosagem de Glicose');
    assert.equal(bodyOk.campos.ret, false);
    assert.equal(bodyOk.campos.carater, 'Prioritário');
    assert.equal(geminiChamadas, 1);

    // Respeita OCR_IA_DESATIVADO=true sem quebrar
    process.env.OCR_IA_DESATIVADO = 'true';
    const rOff = await fetch(`${baseUrl}/api/admin/mano/atendimentos/501/ler-ia`, {
      method: 'POST',
      headers: { 'x-test-role': 'admin' }
    });
    assert.equal(rOff.status, 503);
    const bodyOff = await rOff.json();
    assert.equal(bodyOff.fallback_manual, true);
  } finally {
    if (prevDesativado === undefined) delete process.env.OCR_IA_DESATIVADO;
    else process.env.OCR_IA_DESATIVADO = prevDesativado;
    server.close();
  }
});
