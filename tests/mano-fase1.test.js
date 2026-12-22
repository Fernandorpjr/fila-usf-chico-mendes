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
  PROMPT_OCR_MANO_SISREG,
  separarDigitosCnsCpfMano,
  normalizarCamposOcrMano,
  enriquecerProcedimentosComCatalogo,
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
              fila_cpf: p.cpf || null,
              fila_cartao_sus: p.cartao_sus || null,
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
            fila_cpf: p.cpf || null,
            fila_cartao_sus: p.cartao_sus || null,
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
  assert.equal(libManoSrc.includes('api.groq.com'), false);
  assert.equal(libManoSrc.includes('mapearExamesComIaNoCatalogo'), true);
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
  assert.equal(frontHtml.includes('id="btn-excluir-atendimento"'), true);
  assert.equal(frontHtml.includes('id="btn-limpar-concluidos"'), true);
  assert.equal(frontHtml.includes('id="mano-role-badge"'), true);
  assert.equal(frontHtml.includes('id="mano-catalogo-busca"'), true);
  assert.equal(frontHtml.includes('class="mano-filter-chip active" data-filtro="pendente"'), true);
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
    assert.equal(bodyOk.campos.procedimento_nome, 'HEMOGRAMA COMPLETO (HGCOM) (0202020380)\nDosagem de Glicose');
    assert.ok(bodyOk.total_exames_resolvidos >= 1);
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

test('Mano v1.5 (Perfil Regulador, Exclusão Individual, Limpar Concluídos e Limpeza Automática)', async () => {
  const seg = require('../lib/seguranca');
  const prevRegPlain = process.env.REGULADOR_PASSWORDS;
  const prevRegHash = process.env.REGULADOR_HASHES;
  const prevAdminPlain = process.env.ADMIN_PASSWORDS;
  const prevMgrPlain = process.env.MANAGER_PASSWORDS;

  try {
    delete process.env.REGULADOR_PASSWORDS;
    delete process.env.REGULADOR_HASHES;
    process.env.ADMIN_PASSWORDS = 'admin-fake-test-999';
    process.env.MANAGER_PASSWORDS = 'mgr-fake-test-888';

    // Sem variável configurada, ninguém entra como regulador
    assert.equal(seg.isValidReguladorPass('reg-teste-xyz'), false);

    // Via REGULADOR_PASSWORDS
    process.env.REGULADOR_PASSWORDS = 'reg-teste-xyz';
    assert.equal(seg.isValidReguladorPass('reg-teste-xyz'), true);
    assert.equal(seg.isValidReguladorPass('senha-errada'), false);
    assert.equal(seg.isValidReguladorPass('admin-fake-test-999'), false);
    assert.equal(seg.isValidReguladorPass('mgr-fake-test-888'), false);
    // Regulador NUNCA é resolvido como admin/gerente
    assert.equal(seg.resolvePrivilegedRole('reg-teste-xyz'), null);

    // Via REGULADOR_HASHES
    delete process.env.REGULADOR_PASSWORDS;
    process.env.REGULADOR_HASHES = seg.sha256Hex('reg-hash-fake-777');
    assert.equal(seg.isValidReguladorPass('reg-hash-fake-777'), true);
    assert.equal(seg.isValidReguladorPass('reg-teste-xyz'), false);

    // Verifica sessão assinada preservando role='regulador'
    const tokReg = seg.createSessionToken('regulador');
    const verified = seg.verifySessionToken(tokReg);
    assert.equal(verified?.role, 'regulador');
  } finally {
    if (prevRegPlain === undefined) delete process.env.REGULADOR_PASSWORDS;
    else process.env.REGULADOR_PASSWORDS = prevRegPlain;
    if (prevRegHash === undefined) delete process.env.REGULADOR_HASHES;
    else process.env.REGULADOR_HASHES = prevRegHash;
    if (prevAdminPlain === undefined) delete process.env.ADMIN_PASSWORDS;
    else process.env.ADMIN_PASSWORDS = prevAdminPlain;
    if (prevMgrPlain === undefined) delete process.env.MANAGER_PASSWORDS;
    else process.env.MANAGER_PASSWORDS = prevMgrPlain;
  }

  // Simula banco para rotas de acesso do regulador + DELETE individual + DELETE concluídos + limpeza expirada
  const state = {
    patients: [
      { id: 10, nome: 'PACIENTE PENDENTE', status: 'aguardando' },
      { id: 20, nome: 'PACIENTE CONCLUIDO', status: 'atendido' },
      { id: 30, nome: 'PACIENTE RECEITA COMUM', status: 'aguardando' }
    ],
    previas: [
      { patient_id: 10, tipo: 'sisreg' },
      { patient_id: 20, tipo: 'sisreg' },
      { patient_id: 30, tipo: 'comum' }
    ],
    mano: [
      { patient_id: 10, status: 'pendente' },
      { patient_id: 20, status: 'concluido' },
      { patient_id: 99, status: 'pendente', expira_dias: -1 }
    ]
  };
  let limpezaExpiradasChamada = 0;

  const mockPool = {
    async query(sqlRaw, params = []) {
      const sql = String(sqlRaw).replace(/\s+/g, ' ').trim();
      if (sql.includes("to_regclass('public.mano_solicitacoes')")) {
        return { rows: [{ tbl: 'mano_solicitacoes' }], rowCount: 1 };
      }
      if (sql.includes("to_regclass('public.receitas_previas')")) {
        return { rows: [{ tbl: 'receitas_previas' }], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM mano_solicitacoes WHERE expira_em < CURRENT_TIMESTAMP')) {
        limpezaExpiradasChamada++;
        const before = state.mano.length;
        state.mano = state.mano.filter(m => !(m.expira_dias < 0));
        return { rows: [], rowCount: before - state.mano.length };
      }
      if (sql.startsWith('SELECT rp.id AS previa_id')) {
        return { rows: state.previas.filter(p => p.tipo === 'sisreg'), rowCount: 2 };
      }
      if (sql.startsWith("SELECT patient_id FROM mano_solicitacoes WHERE status = 'concluido'")) {
        const rows = state.mano.filter(m => m.status === 'concluido').map(m => ({ patient_id: m.patient_id }));
        return { rows, rowCount: rows.length };
      }
      if (sql.startsWith('DELETE FROM receitas_previas WHERE patient_id = ANY($1::int[])')) {
        const ids = params[0] || [];
        const before = state.previas.length;
        state.previas = state.previas.filter(p => !(ids.includes(p.patient_id) && p.tipo === 'sisreg'));
        return { rows: [], rowCount: before - state.previas.length };
      }
      if (sql.startsWith("DELETE FROM mano_solicitacoes WHERE status = 'concluido'")) {
        const before = state.mano.length;
        state.mano = state.mano.filter(m => m.status !== 'concluido');
        return { rows: [], rowCount: before - state.mano.length };
      }
      if (sql.startsWith('DELETE FROM receitas_previas WHERE patient_id = $1')) {
        const pid = Number(params[0]);
        const matched = state.previas.filter(p => p.patient_id === pid && p.tipo === 'sisreg');
        state.previas = state.previas.filter(p => !(p.patient_id === pid && p.tipo === 'sisreg'));
        return { rows: matched.map(m => ({ id: m.patient_id })), rowCount: matched.length };
      }
      if (sql.startsWith('DELETE FROM mano_solicitacoes WHERE patient_id = $1')) {
        const pid = Number(params[0]);
        const matched = state.mano.filter(m => m.patient_id === pid);
        state.mano = state.mano.filter(m => m.patient_id !== pid);
        return { rows: matched.map(m => ({ id: m.patient_id })), rowCount: matched.length };
      }
      return { rows: [], rowCount: 0 };
    }
  };

  const app = express();
  app.use(express.json());
  setupMano(app, mockPool, {
    getSessionFromRequest(req) {
      const r = req.headers['x-test-role'];
      return r ? { role: r, usuario: r } : null;
    },
    isValidAdminPass: pass => pass === 'admin-fake-test-999',
    isValidReguladorPass: pass => pass === 'reg-teste-xyz'
  });

  const server = await new Promise(resolve => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // Anônimo -> 401; gerente e staff -> 403 em DELETE, catalogo-busca e status
    assert.equal((await fetch(`${baseUrl}/api/admin/mano/atendimentos/10`, { method: 'DELETE' })).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/admin/mano/atendimentos/10`, { method: 'DELETE', headers: { 'x-test-role': 'gerente' } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/admin/mano/atendimentos-concluidos`, { method: 'DELETE', headers: { 'x-test-role': 'staff' } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/admin/mano/catalogo-busca?q=0205020046`, { headers: { 'x-test-role': 'gerente' } })).status, 403);

    // Regulador -> 200 em catalogo-busca retornando todos os exames com código 0205020046
    const regHdr = { 'x-test-role': 'regulador' };
    const catRes = await fetch(`${baseUrl}/api/admin/mano/catalogo-busca?q=0205020046`, { headers: regHdr });
    assert.equal(catRes.status, 200);
    const catBody = await catRes.json();
    assert.equal(catBody.ok, true);
    assert.ok(Array.isArray(catBody.resultados));
    assert.ok(catBody.resultados.some(r => /ABDOMEN TOTAL/i.test(r.name)));
    assert.ok(catBody.resultados.some(r => /PAREDE ABDOMINAL/i.test(r.name)));

    // Regulador -> 200 em página, status, listagem (dispara limpeza expirada!)
    assert.equal((await fetch(`${baseUrl}/admin/mano`, { headers: regHdr })).status, 200);
    const stRes = await fetch(`${baseUrl}/api/admin/mano/status`, { headers: regHdr });
    assert.equal(stRes.status, 200);
    assert.equal((await stRes.json()).role, 'regulador');

    const listRes = await fetch(`${baseUrl}/api/admin/mano/atendimentos`, { headers: regHdr });
    assert.equal(listRes.status, 200);
    assert.ok(limpezaExpiradasChamada >= 1);
    assert.equal(state.mano.some(m => m.patient_id === 99), false);

    // Header direto de regulador também funciona
    const stHdr = await fetch(`${baseUrl}/api/admin/mano/status`, {
      headers: { 'x-admin-password': 'reg-teste-xyz' }
    });
    assert.equal(stHdr.status, 200);
    assert.equal((await stHdr.json()).role, 'regulador');

    // Limpar concluídos remove somente id 20 e preserva id 10 (pendente) e patients intactos
    const rBatch = await fetch(`${baseUrl}/api/admin/mano/atendimentos-concluidos`, {
      method: 'DELETE',
      headers: regHdr
    });
    assert.equal(rBatch.status, 200);
    assert.equal((await rBatch.json()).total_excluidos, 1);
    assert.equal(state.mano.some(m => m.patient_id === 20), false);
    assert.equal(state.mano.some(m => m.patient_id === 10), true);
    assert.equal(state.patients.length, 3);

    // Receita comum (30) nunca é excluída pelo DELETE do Mano
    const rComum = await fetch(`${baseUrl}/api/admin/mano/atendimentos/30`, {
      method: 'DELETE',
      headers: regHdr
    });
    assert.equal(rComum.status, 404);
    assert.equal(state.previas.some(p => p.patient_id === 30), true);

    // Excluir individual pendente (10) remove do Mano e de receitas_previas, mantendo patients!
    const rDel = await fetch(`${baseUrl}/api/admin/mano/atendimentos/10`, {
      method: 'DELETE',
      headers: regHdr
    });
    assert.equal(rDel.status, 200);
    assert.equal(state.previas.some(p => p.patient_id === 10), false);
    assert.equal(state.mano.some(m => m.patient_id === 10), false);
    assert.equal(state.patients.length, 3);
  } finally {
    server.close();
  }

  // Botão do Regulador é injetado dinamicamente em .header-right sem expor /admin/mano em public/index.html
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.equal(indexHtml.includes('/admin/mano'), false);
  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.equal(appSrc.includes('function syncReguladorManoMenuButton('), true);
  assert.equal(appSrc.includes('permitir_regulador: true'), true);
});

test('Mano v1.5.1: suporte completo a CPF (11 dígitos) e Cartão SUS/CNS (15 dígitos) no backend, SQL e UI', async () => {
  // 1) Prompt OCR pede explicitamente CPF e CNS
  assert.equal(PROMPT_OCR_MANO_SISREG.includes('"cpf"'), true);
  assert.equal(PROMPT_OCR_MANO_SISREG.includes('"nu_cns"'), true);

  // 2) sanitizarCamposMano preserva cpf
  const san = sanitizarCamposMano({ cpf: '123.456.789-01', nu_cns: '700000000000001' });
  assert.equal(san.cpf, '123.456.789-01');
  assert.equal(san.nu_cns, '700000000000001');

  // 3) separarDigitosCnsCpfMano e normalizarCamposOcrMano separam CPF e CNS corretamente
  assert.deepEqual(separarDigitosCnsCpfMano('123.456.789-01', ''), { nu_cns: null, cpf: '12345678901' });
  assert.deepEqual(separarDigitosCnsCpfMano('700 0000 0000 0001', '123.456.789-01'), {
    nu_cns: '700000000000001',
    cpf: '12345678901'
  });
  const normSoCpf = normalizarCamposOcrMano({ cpf: '123.456.789-01', nu_cns: null, paciente_nome: 'PACIENTE FICTICIO' });
  assert.equal(normSoCpf.cpf, '12345678901');
  assert.equal(normSoCpf.nu_cns, undefined);
  const normCpfNoCns = normalizarCamposOcrMano({ nu_cns: '123.456.789-01' });
  assert.equal(normCpfNoCns.cpf, '12345678901');
  assert.equal(normCpfNoCns.nu_cns, undefined);

  // 4) UI do Mano contém #f-cpf e #f-nu_cns
  const manoHtml = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'index.html'), 'utf8');
  assert.equal(manoHtml.includes('id="f-cpf"'), true);
  assert.equal(manoHtml.includes('id="f-nu_cns"'), true);

  // 5) GET /api/admin/mano/atendimentos retorna fila_cpf e fila_cartao_sus
  const mockPool = criarMockPoolMano({
    patients: [{ id: 77, nome: 'PACIENTE FICTICIO CPF', cpf: '123.456.789-01', cartao_sus: '700000000000001', setor: 'Médico', status: 'aguardando' }],
    receitas_previas: [{
      id: 770,
      patient_id: 77,
      tipo_receita: 'encaminhamento',
      fila_sugerida: 'Regulação',
      paciente_nome_ocr: 'PACIENTE FICTICIO CPF',
      paciente_cns: null,
      tem_imagem: true,
      qtd_anexos: 1
    }]
  });
  const app = express();
  app.use(express.json());
  setupMano(app, mockPool, {
    getSessionFromRequest: () => ({ role: 'admin', usuario: 'admin' }),
    isValidAdminPass: () => true
  });
  const server = await new Promise(resolve => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/mano/atendimentos`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.atendimentos.length, 1);
    assert.equal(body.atendimentos[0].fila_cpf, '123.456.789-01');
    assert.equal(body.atendimentos[0].fila_cartao_sus, '700000000000001');
    assert.equal(mockPool.queries.some(q => q.sql.includes('p.cpf AS fila_cpf') && q.sql.includes('p.cartao_sus AS fila_cartao_sus')), true);
  } finally {
    server.close();
  }
});

test('Mano v1.5.2: enriquecimento de múltiplos exames com código SISREG, prompts CPF-no-CNS e sincronização Prévia → Mano', () => {
  // 1) enriquecerProcedimentosComCatalogo resolve múltiplos exames com códigos de 10 dígitos e PA sem chutar ambíguos
  const catFake = [
    {
      code: '0202010200',
      name: 'HEMOGRAMA COMPLETO',
      type: 'Exame',
      hierarchy: 'Procedimento Ambulatorial > GRUPO - PATOLOGIA CLINICA (EXAMES DE LABORATORIO)'
    },
    {
      code: '0202010473',
      name: 'DOSAGEM DE GLICOSE',
      type: 'Exame',
      hierarchy: 'Procedimento Ambulatorial > GRUPO - PATOLOGIA CLINICA (EXAMES DE LABORATORIO)'
    },
    {
      code: '0205020046',
      name: 'ULTRA-SONOGRAFIA DE ABDOMEN TOTAL',
      type: 'Exame',
      hierarchy: 'Procedimento Ambulatorial > GRUPO - EXAMES ULTRA-SONOGRAFICOS (DOPPLER) E ECOGRAFIAS'
    },
    {
      code: '0205020046',
      name: 'ULTRA-SONOGRAFIA DE PAREDE ABDOMINAL',
      type: 'Exame',
      hierarchy: 'Procedimento Ambulatorial > GRUPO - EXAMES ULTRA-SONOGRAFICOS (DOPPLER) E ECOGRAFIAS'
    },
    {
      code: '0205020062',
      name: 'ULTRA-SONOGRAFIA DE ARTICULACAO OMBRO DIREITO',
      type: 'Exame',
      hierarchy: 'Procedimento Ambulatorial > GRUPO - EXAMES ULTRA-SONOGRAFICOS (DOPPLER) E ECOGRAFIAS'
    },
    {
      code: '0205020062',
      name: 'ULTRA-SONOGRAFIA DE ARTICULACAO OMBRO ESQUERDO',
      type: 'Exame',
      hierarchy: 'Procedimento Ambulatorial > GRUPO - EXAMES ULTRA-SONOGRAFICOS (DOPPLER) E ECOGRAFIAS'
    }
  ];
  const enriq = enriquecerProcedimentosComCatalogo(catFake, [
    'Hemograma completo',
    'Glicose',
    'Ultrassonografia de Abdomen Total'
  ]);
  assert.equal(enriq.total_resolvidos, 3);
  assert.match(enriq.procedimento_nome, /HEMOGRAMA COMPLETO \(0202010200\)/);
  assert.match(enriq.procedimento_nome, /DOSAGEM DE GLICOSE \(0202010473\)/);
  assert.match(enriq.procedimento_nome, /ULTRA-SONOGRAFIA DE ABDOMEN TOTAL \(0205020046\)/);
  assert.equal(enriq.pa_sugerido, 'GRUPO - PATOLOGIA CLINICA (EXAMES DE LABORATORIO)');

  // 2) Os 3 prompts de OCR alertam explicitamente sobre CPF de 11 dígitos dentro do campo impresso CNS
  const sisregSrc = fs.readFileSync(path.join(ROOT, 'lib', 'sisreg.js'), 'utf8');
  const receitasSrc = fs.readFileSync(path.join(ROOT, 'lib', 'receitas.js'), 'utf8');
  assert.match(PROMPT_OCR_MANO_SISREG, /11 d[ií]gitos.*CNS/i);
  assert.match(sisregSrc, /11 d[ií]gitos dentro do campo.*CNS/i);
  assert.match(receitasSrc, /11 d[ií]gitos dentro do campo.*CNS/i);
  assert.equal(receitasSrc.includes('"procedimentos_pedidos"'), true);

  // 3) UI do Mano possui resumo da Prévia, contador de exames e maxlength="2500"
  const manoHtml = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'index.html'), 'utf8');
  assert.equal(manoHtml.includes('id="mano-previa-resumo"'), true);
  assert.equal(manoHtml.includes('id="mano-exames-count"'), true);
  assert.equal(manoHtml.includes('maxlength="2500"'), true);

  // 4) regulacao-sisreg.js possui resolverProcedimentosComCodigosPrevia e sincroniza rascunho no abrir/salvar
  const regJs = fs.readFileSync(path.join(ROOT, 'public', 'regulacao-sisreg.js'), 'utf8');
  assert.equal(regJs.includes('function resolverProcedimentosComCodigosPrevia('), true);
  assert.equal(regJs.includes('procedimentos_sisreg: resolvido.lista'), true);
  assert.equal(regJs.includes('keepalive: true'), true);
  assert.equal(regJs.includes('function selecionarSugestaoPreviaParaMano('), true);
  assert.equal(regJs.includes('sisreg-mano-resumo-envio'), true);
  assert.equal(regJs.includes('nu_cns: payload.nu_cns || payload.cpf ||'), true);
});

test('Mano v1.5.3: ranking e desambiguação no catálogo real (777 procedimentos) resolvem exames comuns com código SISREG sem erro clínico', async () => {
  const { carregarCatalogoSisregAtivo } = require('../lib/sisreg');
  const cat = await carregarCatalogoSisregAtivo(null);
  const lista = cat.procedimentos || [];
  assert.ok(lista.length > 500);

  const casos = [
    ['Hemograma', '0202020380'],
    ['Glicose', '0202010473'],
    ['Glicemia em jejum', '0202010473'],
    ['Creatinina', '0202010317'],
    ['Ureia', '0202010694'],
    ['Colesterol total', '0202010295'],
    ['Triglicerideos', '0202010678'],
    ['USG abdomen total', '0205020046'],
    ['Ultrassonografia de parede abdominal', '0205020046']
  ];
  for (const [termo, codEsperado] of casos) {
    const enr = enriquecerProcedimentosComCatalogo(lista, [termo]);
    assert.equal(enr.total_resolvidos, 1, `Esperado resolver "${termo}", obteve: ${enr.procedimento_nome}`);
    assert.ok(enr.procedimento_nome.includes(`(${codEsperado})`), `Esperado código ${codEsperado} para "${termo}", obteve: ${enr.procedimento_nome}`);
    if (termo === 'Glicose') assert.equal(/G6PD|DESIDROGENASE/i.test(enr.procedimento_nome), false);
    if (termo === 'Creatinina' || termo === 'Ureia') assert.equal(/CLEARANCE/i.test(enr.procedimento_nome), false);
    if (termo === 'USG abdomen total') assert.equal(/DOPPLER|PAREDE/i.test(enr.procedimento_nome), false);
    if (termo === 'Ultrassonografia de parede abdominal') assert.equal(/PAREDE ABDOMINAL/i.test(enr.procedimento_nome), true);
  }
});

test('POST /api/admin/mano/mapear-exames-ia protege 401/403 e mapeia abreviações sem PII usando IA mockada', async () => {
  const express = require('express');
  const http = require('node:http');
  const app = express();
  app.use(express.json());
  const mockPool = { query: async () => ({ rows: [] }) };
  let iaChamada = false;
  setupMano(app, mockPool, {
    getSessionFromRequest: req => {
      if (req.headers['x-role'] === 'admin') return { role: 'admin', usuario: 'adm' };
      if (req.headers['x-role'] === 'regulador') return { role: 'regulador', usuario: 'reg' };
      if (req.headers['x-role'] === 'gerente') return { role: 'gerente', usuario: 'ger' };
      return null;
    },
    isValidAdminPass: () => false,
    isValidReguladorPass: () => false,
    textoIaImpl: async ({ textoUsuario }) => {
      iaChamada = true;
      assert.equal(/JOAO|MARIA|CPF|CNS/i.test(textoUsuario), false);
      return {
        ok: true,
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        parsed: {
          mapeamentos: [
            { termo: 'HIV', itens: [{ code: '0301010072', name: 'CONSULTA EM HEPATOLOGIA - HEPATITE COM INFECCAO POR HIV' }] }
          ]
        }
      };
    }
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const rAnon = await fetch(`${baseUrl}/api/admin/mano/mapear-exames-ia`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ procedimento_nome: 'Hemog.' })
    });
    assert.equal(rAnon.status, 401);

    const rGer = await fetch(`${baseUrl}/api/admin/mano/mapear-exames-ia`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-role': 'gerente' },
      body: JSON.stringify({ procedimento_nome: 'Hemog.' })
    });
    assert.equal(rGer.status, 403);

    const rReg = await fetch(`${baseUrl}/api/admin/mano/mapear-exames-ia`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-role': 'regulador' },
      body: JSON.stringify({
        pa: 'Exames laboratoriais diversos',
        procedimento_nome: 'Exames laboratoriais diversos\nAc. Fol.\nUrocul\nAtpo\nRubeolag\nHIV\nVITAMINA B12\nVITAMINA B12'
      })
    });
    assert.equal(rReg.status, 200);
    const data = await rReg.json();
    assert.equal(data.ok, true);
    assert.equal(iaChamada, true);
    assert.ok(data.procedimento_nome.includes('0202010406'));
    assert.ok(data.procedimento_nome.includes('0202080080'));
    assert.ok(data.procedimento_nome.includes('0202030555'));
    assert.ok(data.procedimento_nome.includes('0202030814'));
    assert.equal(data.procedimento_nome.includes('0301010072'), false);
    assert.equal(data.procedimento_nome.split(/\r?\n/).filter(l => /VITAMINA B12/i.test(l)).length, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('GET /api/admin/mano/pa-opcoes exige admin/regulador e lista todos os grupos PA oficiais incluindo cirurgia ginecológica', async () => {
  const express = require('express');
  const http = require('node:http');
  const app = express();
  const mockPool = { query: async () => ({ rows: [] }) };
  setupMano(app, mockPool, {
    getSessionFromRequest: req => {
      if (req.headers['x-role'] === 'admin') return { role: 'admin', usuario: 'adm' };
      if (req.headers['x-role'] === 'gerente') return { role: 'gerente', usuario: 'ger' };
      return null;
    },
    isValidAdminPass: () => false,
    isValidReguladorPass: () => false
  });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const rAnon = await fetch(`${baseUrl}/api/admin/mano/pa-opcoes`);
    assert.equal(rAnon.status, 401);
    const rGer = await fetch(`${baseUrl}/api/admin/mano/pa-opcoes`, { headers: { 'x-role': 'gerente' } });
    assert.equal(rGer.status, 403);
    const rAdm = await fetch(`${baseUrl}/api/admin/mano/pa-opcoes`, { headers: { 'x-role': 'admin' } });
    assert.equal(rAdm.status, 200);
    const data = await rAdm.json();
    assert.equal(data.ok, true);
    assert.ok(data.total >= 70, `Esperado >= 70 grupos PA, obteve ${data.total}`);
    assert.ok(data.opcoes.some(o => /CONSULTAS EM CIRURGIA GINECOLOGICA/i.test(o)));
    assert.ok(data.opcoes.some(o => /^.*CONSULTAS EM GINECOLOGIA$/i.test(o)));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  // enriquecerProcedimentosComCatalogo também devolve pa_sugerido mesmo quando subtipo empata
  const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sisreg-catalogo-padrao.json'), 'utf8'));
  const enr = enriquecerProcedimentosComCatalogo(cat.procedimentos, ['Consulta em cirurgia ginecológica']);
  assert.equal(enr.pa_sugerido, 'CONSULTAS EM CIRURGIA GINECOLOGICA');
  assert.equal(enr.total_resolvidos, 0, 'Não deve auto-escolher subtipo arbitrário em empate de código 0301010072');
});

test('Mano & Prévia Regulação: botões sem texto "IA" e visualizador de PDF com zoom e rotação via PDF.js + fallback', () => {
  const manoHtml = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'index.html'), 'utf8');
  const manoJs = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'mano.js'), 'utf8');
  const regJs = fs.readFileSync(path.join(ROOT, 'public', 'regulacao-sisreg.js'), 'utf8');

  // Rótulos visíveis sem "IA"
  assert.ok(manoHtml.includes('id="btn-ler-ia-mano"'));
  assert.ok(manoHtml.includes('<span>Ler documento</span>'));
  assert.equal(manoHtml.includes('Ler com IA'), false);

  assert.ok(manoHtml.includes('id="btn-mapear-exames-ia-mano"'));
  assert.ok(manoHtml.includes('✨ Resolver códigos</button>'));
  assert.equal(manoHtml.includes('Resolver códigos c/ IA'), false);

  assert.ok(regJs.includes('id="sisreg-btn-mapear-ia"'));
  assert.ok(regJs.includes('✨ Mapear exames</button>'));
  assert.equal(regJs.includes('Mapear exames c/ IA'), false);

  // Visualizador de PDF com zoom e rotação real + fallback iframe Blob URL
  assert.ok(manoHtml.includes('id="viewer-pdf-pages"'));
  assert.ok(manoHtml.includes('id="btn-zoom-reset-lbl"'));
  assert.ok(manoHtml.includes('pdf.min.js'));
  assert.ok(manoJs.includes('renderizarPaginasPdfViewer'));
  assert.ok(manoJs.includes('carregarPdfNoViewer'));
  assert.ok(manoJs.includes('limparRecursosPdfViewer'));
  assert.ok(manoJs.includes('disableWorker: true'));
});
