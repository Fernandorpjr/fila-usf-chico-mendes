const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { setupMano, extrairAnexoMaisRecentePrevia } = require('../lib/mano');

const ROOT = path.resolve(__dirname, '..');

test('RegulaAí Fase 1: /admin/regulaai protegido (401/403/200) e /admin/mano mantido compatível', async () => {
  const app = express();
  app.use(express.json());
  const mockPool = { query: async () => ({ rows: [] }) };
  setupMano(app, mockPool, {
    getSessionFromRequest: (req) => {
      const role = req.headers['x-test-role'];
      return role ? { role, usuario: role } : null;
    },
    isValidAdminPass: () => false,
    isValidReguladorPass: () => false
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Sem sessão -> 401
    assert.equal((await fetch(`${base}/admin/regulaai`)).status, 401);
    assert.equal((await fetch(`${base}/admin/regulaai/assets/mano.js`)).status, 401);

    // Equipe e Gerente -> 403
    for (const role of ['staff', 'gerente']) {
      assert.equal((await fetch(`${base}/admin/regulaai`, { headers: { 'x-test-role': role } })).status, 403);
      assert.equal((await fetch(`${base}/admin/regulaai/assets/mano.css`, { headers: { 'x-test-role': role } })).status, 403);
    }

    // Admin e Regulador -> 200 com no-store
    for (const role of ['admin', 'regulador']) {
      const rNew = await fetch(`${base}/admin/regulaai`, { headers: { 'x-test-role': role } });
      assert.equal(rNew.status, 200);
      assert.ok(String(rNew.headers.get('cache-control')).includes('no-store'));
      assert.ok((await rNew.text()).includes('<h1>RegulaAí</h1>'));

      const rOld = await fetch(`${base}/admin/mano`, { headers: { 'x-test-role': role } });
      assert.equal(rOld.status, 200);
    }

    const rStatus = await fetch(`${base}/api/admin/mano/status`, { headers: { 'x-test-role': 'admin' } });
    const statusJson = await rStatus.json();
    assert.equal(statusJson.modulo, 'mano');
    assert.equal(statusJson.nome_exibicao, 'RegulaAí');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('RegulaAí Fase 1: extrairAnexoMaisRecentePrevia suporta navegação por índice e mantém mais recente por padrão', () => {
  const row = {
    tipo_receita: 'encaminhamento',
    anexos: [
      { mime_type: 'image/jpeg', imagem_base64: 'data:image/jpeg;base64,' + 'A'.repeat(40) },
      { mime_type: 'application/pdf', imagem_base64: 'data:application/pdf;base64,' + 'B'.repeat(40) }
    ]
  };
  const def = extrairAnexoMaisRecentePrevia(row);
  assert.equal(def.indice, 1);
  assert.equal(def.qtd_anexos, 2);
  assert.equal(def.tipo, 'pdf');

  const first = extrairAnexoMaisRecentePrevia(row, 0);
  assert.equal(first.indice, 0);
  assert.equal(first.qtd_anexos, 2);
  assert.equal(first.tipo, 'image');
});

test('RegulaAí Fase 1: UI guiada preserva IDs originais e atualiza rótulos visíveis + mano-bridge', () => {
  const html = fs.readFileSync(path.join(ROOT, 'private', 'mano', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const regJs = fs.readFileSync(path.join(ROOT, 'public', 'regulacao-sisreg.js'), 'utf8');
  const bridgeJs = fs.readFileSync(path.join(ROOT, 'extension', 'mano-sisreg-teste', 'mano-bridge.js'), 'utf8');

  // Novos elementos guiados RegulaAí
  for (const id of [
    'regulaai-ordenacao',
    'btn-viewer-expand',
    'viewer-anexo-nav',
    'btn-anexo-prev',
    'btn-anexo-next',
    'regulaai-readiness',
    'regulaai-bairro-alerta',
    'regulaai-exames-chips',
    'btn-copiar-cns',
    'btn-copiar-cpf',
    'chk-concluir-proximo'
  ]) {
    assert.equal(html.includes(`id="${id}"`), true, `Novo ID ausente: ${id}`);
  }

  // Todos os IDs originais preservados
  for (const id of [
    'mano-aviso-bairros', 'mano-ext-pill', 'mano-db-pill', 'mano-role-label',
    'btn-atualizar-lista', 'btn-fechar-pagina', 'btn-fechar-editor',
    'btn-excluir-atendimento', 'btn-limpar-concluidos', 'btn-ler-ia-mano',
    'btn-salvar-rascunho', 'btn-enviar-extensao', 'btn-limpar-extensao',
    'btn-concluir', 'btn-mapear-exames-ia-mano', 'f-nu_cns', 'f-cpf',
    'f-nome_paciente', 'f-dt_nascimento', 'f-nome_mae', 'f-pa',
    'f-procedimento_nome', 'f-cid10', 'f-ret', 'f-nomeprofsol', 'f-crm',
    'f-dt_desejada', 'f-carater', 'f-observacao', 'f-codigo_solicitacao',
    'viewer-stage', 'viewer-img', 'viewer-pdf-pages', 'viewer-pdf',
    'mano-feedback', 'mano-aviso-ativo'
  ]) {
    assert.equal(html.includes(`id="${id}"`), true, `ID original perdido: ${id}`);
  }

  assert.equal(appJs.includes('📋 RegulaAí'), true);
  assert.equal(regJs.includes('📋 Abrir no RegulaAí'), true);
  assert.equal(bridgeJs.includes("p.startsWith('/admin/regulaai')"), true);
});
