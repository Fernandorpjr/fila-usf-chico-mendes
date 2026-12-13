const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SETORES_HORARIO_MARCADO,
  normalizarHorarioMarcado,
  calcularOrdemPrioridadeOdonto,
  sortQueueRows,
  deduplicarAtendimentosPorSetor,
  isPacienteIntercorrenciaClinica,
  agruparEtapaAcolhimento,
  resolverEstadoTransferenciaAcolhimento
} = require('../lib/prioridade');

test('normalizarHorarioMarcado formats HH:MM cleanly', () => {
  assert.equal(normalizarHorarioMarcado('9:5'), '09:05');
  assert.equal(normalizarHorarioMarcado('14:30'), '14:30');
  assert.equal(normalizarHorarioMarcado('  '), null);
  assert.equal(normalizarHorarioMarcado(null), null);
});

test('calcularOrdemPrioridadeOdonto respects strict 1 to 10 hierarchy', () => {
  assert.equal(calcularOrdemPrioridadeOdonto(82, 'geral', null, null).ordem_prioridade_odonto, 1);
  assert.equal(calcularOrdemPrioridadeOdonto(null, 'prioritario', '2. Pessoa com Deficiência (PCD)', null).ordem_prioridade_odonto, 2);
  assert.equal(calcularOrdemPrioridadeOdonto(null, 'prioritario', '3. Pessoa com TEA', null).ordem_prioridade_odonto, 3);
  assert.equal(calcularOrdemPrioridadeOdonto(null, 'prioritario', '4. Gestante', null).ordem_prioridade_odonto, 4);
  assert.equal(calcularOrdemPrioridadeOdonto(null, 'prioritario', '5. Lactante', null).ordem_prioridade_odonto, 5);
  assert.equal(calcularOrdemPrioridadeOdonto(null, 'prioritario', '6. Criança de Colo (< 2 anos)', null).ordem_prioridade_odonto, 6);
  assert.equal(calcularOrdemPrioridadeOdonto(null, 'prioritario', '7. Mobilidade Reduzida', null).ordem_prioridade_odonto, 7);
  assert.equal(calcularOrdemPrioridadeOdonto(null, 'prioritario', '8. Obesidade', null).ordem_prioridade_odonto, 8);
  assert.equal(calcularOrdemPrioridadeOdonto(65, 'geral', null, null).ordem_prioridade_odonto, 9);
  assert.equal(calcularOrdemPrioridadeOdonto(null, 'prioritario', '10. Doador de Sangue', null).ordem_prioridade_odonto, 10);
  assert.equal(calcularOrdemPrioridadeOdonto(30, 'geral', null, null).ordem_prioridade_odonto, 99);
});

test('sortQueueRows uses Horario Marcado for Medico/Odontologia/Enfermagem', () => {
  for (const setor of SETORES_HORARIO_MARCADO) {
    const sorted = sortQueueRows([
      { id: 1, nome: 'Carlos', prioridade: 'geral', horario_marcado: '10:00', created_at: '2026-11-14T07:00:00Z' },
      { id: 2, nome: 'Andreia', prioridade: 'geral', horario_marcado: '09:00', created_at: '2026-11-14T09:20:00Z' },
      { id: 3, nome: 'Fernando', prioridade: 'geral', horario_marcado: '09:00', created_at: '2026-11-14T09:00:00Z' },
      { id: 4, nome: 'Dona Maria', prioridade: 'prioritario', tipo_prioridade: '1. Idoso 80+ (Prioridade Especial)', horario_marcado: '11:00', created_at: '2026-11-14T10:00:00Z' }
    ], setor);
    assert.deepEqual(sorted.map(r => r.nome), ['Dona Maria', 'Fernando', 'Andreia', 'Carlos']);
  }
});

test('sortQueueRows ignores Horario Marcado for spontaneous demand sectors', () => {
  const sorted = sortQueueRows([
    { id: 1, nome: 'Chegou Primeiro', prioridade: 'geral', horario_marcado: '11:00', created_at: '2026-11-14T07:00:00Z' },
    { id: 2, nome: 'Chegou Depois', prioridade: 'geral', horario_marcado: '08:00', created_at: '2026-11-14T08:00:00Z' },
    { id: 3, nome: 'Gestante', prioridade: 'prioritario', tipo_prioridade: '4. Gestante', created_at: '2026-11-14T09:00:00Z' }
  ], 'Farmácia');
  assert.deepEqual(sorted.map(r => r.nome), ['Gestante', 'Chegou Primeiro', 'Chegou Depois']);
});

test('deduplicarAtendimentosPorSetor ignores rechamar/transfers and counts once per sector', () => {
  const records = [
    { id: 10, patient_id: 1, nome: 'Maria', setor: 'Médico', profissional: '🔊 Rechamar · Dr. Israel' },
    { id: 9, patient_id: 1, nome: 'Maria', setor: 'Médico', profissional: '➡️ Encaminhado p/ Farmácia' },
    { id: 8, patient_id: 1, nome: 'Maria', setor: 'Farmácia', profissional: 'Leandra' },
    { id: 7, patient_id: 1, nome: 'Maria', setor: 'Médico', profissional: 'Dr. Israel' },
    { id: 6, patient_id: 1, nome: 'Maria', setor: 'Acolhimento', profissional: 'Ana Paula' }
  ];
  const dedup = deduplicarAtendimentosPorSetor(records);
  assert.equal(dedup.length, 3);
  assert.deepEqual(dedup.map(r => r.setor), ['Farmácia', 'Médico', 'Acolhimento']);
});

test('isPacienteIntercorrenciaClinica counts only explicit intercorrencia/acolhimento intercorrencia', () => {
  assert.equal(isPacienteIntercorrenciaClinica({ horario_marcado: '09:00', tipo_atendimento: 'Consulta' }), false);
  assert.equal(isPacienteIntercorrenciaClinica({ horario_marcado: null, tipo_atendimento: 'Consulta Agendada (Conecta Recife)' }), false);
  assert.equal(isPacienteIntercorrenciaClinica({ horario_marcado: null, tipo_atendimento: 'Consulta' }), false);
  assert.equal(isPacienteIntercorrenciaClinica({ horario_marcado: '10:00', tipo_atendimento: 'Urgência' }), false);
  assert.equal(isPacienteIntercorrenciaClinica({ horario_marcado: '09:00', is_intercorrencia_acolhimento: true }), true);
  assert.equal(isPacienteIntercorrenciaClinica({ horario_marcado: null, tipo_atendimento: 'Intercorrência' }), true);
  assert.equal(isPacienteIntercorrenciaClinica({ horario_marcado: null, tipo_atendimento: 'Intercorrência (Acolhimento)' }), true);
});

test('Transferencia para Acolhimento reseta etapa_fluxo para recepcao e recupera etapas orfas', () => {
  // Caso real: paciente veio do Acolhimento -> Enfermagem ('encaminhado_intercorrencia') -> volta ao Acolhimento
  const estadoRetornoAcol = resolverEstadoTransferenciaAcolhimento(
    { setor: 'Enfermagem', etapa_fluxo: 'encaminhado_intercorrencia', is_intercorrencia_acolhimento: true },
    'Acolhimento',
    false
  );
  assert.deepEqual(estadoRetornoAcol, {
    indoParaAcolhimento: true,
    veioDoAcolhimento: false,
    isIntercFinal: false,
    novaEtapaFluxo: 'recepcao',
    limparCamposAcolhimento: true
  });

  // Fluxo normal de Acolhimento -> Médico preserva marcação de intercorrência
  const estadoSaidaAcol = resolverEstadoTransferenciaAcolhimento(
    { setor: 'Acolhimento', etapa_fluxo: 'primeira_escuta', is_intercorrencia_acolhimento: false },
    'Médico',
    false
  );
  assert.equal(estadoSaidaAcol.indoParaAcolhimento, false);
  assert.equal(estadoSaidaAcol.veioDoAcolhimento, true);
  assert.equal(estadoSaidaAcol.isIntercFinal, true);
  assert.equal(estadoSaidaAcol.novaEtapaFluxo, 'encaminhado_intercorrencia');
  assert.equal(estadoSaidaAcol.limparCamposAcolhimento, false);

  // Agrupamento defensivo do fluxo do Acolhimento nunca deixa paciente ativo sumir
  assert.equal(agruparEtapaAcolhimento('recepcao'), 'recepcao');
  assert.equal(agruparEtapaAcolhimento('primeira_escuta'), 'primeira_escuta');
  assert.equal(agruparEtapaAcolhimento('segunda_escuta'), 'segunda_escuta');
  assert.equal(agruparEtapaAcolhimento('encaminhado_intercorrencia'), 'recepcao');
  assert.equal(agruparEtapaAcolhimento('finalizado'), 'recepcao');
  assert.equal(agruparEtapaAcolhimento(null), 'recepcao');
});

test('deduplicarAtendimentosPorDiaSetor keeps distinct attendance days separated and strips rechamadas', () => {
  const { deduplicarAtendimentosPorDiaSetor } = require('../lib/prioridade');
  const rows = [
    { id: 10, patient_id: 1, nome: 'Maria', setor: 'Médico', profissional: 'Dra. Mirela Mota', created_at: '2026-11-22T14:00:00Z' },
    { id: 9, patient_id: 1, nome: 'Maria', setor: 'Médico', profissional: '🔊 Rechamar (1ª)', created_at: '2026-11-22T13:55:00Z' },
    { id: 8, patient_id: 1, nome: 'Maria', setor: 'Médico', profissional: 'Dra. Mirela Mota', created_at: '2026-11-22T13:50:00Z' },
    { id: 5, patient_id: 1, nome: 'Maria', setor: 'Médico', profissional: 'Dra. Mirela Mota', created_at: '2026-11-21T14:00:00Z' }
  ];
  const dedup = deduplicarAtendimentosPorDiaSetor(rows);
  assert.equal(dedup.length, 2, 'must preserve one attendance per (day, patient, sector)');
  assert.deepEqual(dedup.map(r => r.id), [10, 5]);
});

test('Fase 3 (#5 Alternância 2:1, anti-espera 60min e superprioridade 80+/PCD/TEA/Gestante)', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');

  const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.equal(serverSrc.includes('PROPORCAO_PRIORITARIOS: 2'), true);
  assert.equal(serverSrc.includes('LIMITE_ESPERA_NORMAL_MIN: 60'), true);
  assert.equal(serverSrc.includes('SUPERPRIORIDADE_MAX_RANK: 4'), true);

  const idxCallNext = serverSrc.indexOf("app.post('/api/call-next/:setor'");
  const idxMulti = serverSrc.indexOf('// POST /api/patients/:id/rechamar');
  assert.ok(idxCallNext > 0 && idxMulti > idxCallNext);
  const callNextCode = serverSrc.slice(idxCallNext, idxMulti);

  let dbPatients = [];
  let dbPriorityLog = [];
  let nowFakeMs = Date.now();

  function getRank(p) {
    if (Number.isInteger(p.ordem_prioridade_odonto)) return p.ordem_prioridade_odonto;
    return Number(p.nivel_prioridade) === 1 ? 1 : Number(p.nivel_prioridade) === 2 ? 9 : 99;
  }

  function getNivel(p) {
    if ([1, 2].includes(Number(p.nivel_prioridade))) return Number(p.nivel_prioridade);
    return p.prioridade === 'prioritario' ? 2 : 3;
  }

  function sortCandidates(list) {
    return [...list].sort((a, b) => {
      const sa = a.sort_order != null ? 0 : 1;
      const sb = b.sort_order != null ? 0 : 1;
      if (sa !== sb) return sa - sb;
      if (sa === 0 && a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      const ra = getRank(a);
      const rb = getRank(b);
      if (ra !== rb) return ra - rb;
      const na = getNivel(a);
      const nb = getNivel(b);
      if (na !== nb) return na - nb;
      return a.created_at_ms - b.created_at_ms || a.id - b.id;
    });
  }

  async function execMockSql(sql, params = []) {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
    if (s.startsWith('SELECT pg_advisory_xact_lock')) return { rows: [] };
    if (s.includes("chamado_em >= NOW() - INTERVAL '2500 milliseconds'")) return { rows: [] };

    if (s.startsWith('SELECT nivel_calculado FROM log_prioridade')) {
      const [setor, filtroProf, lim] = params;
      const matching = dbPriorityLog
        .filter(r => r.setor === setor && (r.filtro_profissional || '') === (filtroProf || ''))
        .slice(-Number(lim))
        .reverse();
      return { rows: matching };
    }

    if (s.includes('FROM patients WHERE') && s.includes('FOR UPDATE SKIP LOCKED')) {
      const setor = params[0];
      let poolList = dbPatients.filter(p => p.setor === setor && p.status === 'aguardando' && !p.ausente_temporario);

      if (s.includes('AND sort_order IS NOT NULL')) {
        poolList = poolList.filter(p => p.sort_order != null);
        poolList.sort((a, b) => a.sort_order - b.sort_order || a.created_at_ms - b.created_at_ms);
      } else if (s.includes('SQL_RANK_MARKER <=')) {
        const maxRank = Number(params[params.length - 1]);
        poolList = sortCandidates(poolList.filter(p => getRank(p) <= maxRank));
      } else if (s.includes('SQL_NIVEL_MARKER = 3') && s.includes('>= $')) {
        const minWait = Number(params[params.length - 1]);
        poolList = poolList
          .filter(p => getNivel(p) === 3 && ((nowFakeMs - p.created_at_ms) / 60000) >= minWait)
          .sort((a, b) => a.created_at_ms - b.created_at_ms);
      } else if (s.includes('SQL_NIVEL_MARKER = 3')) {
        poolList = sortCandidates(poolList.filter(p => getNivel(p) === 3));
      } else if (s.includes('SQL_NIVEL_MARKER IN (1, 2)')) {
        poolList = sortCandidates(poolList.filter(p => [1, 2].includes(getNivel(p))));
      } else {
        poolList = sortCandidates(poolList);
      }

      return {
        rows: poolList.slice(0, 1).map(p => ({
          ...p,
          espera_calc_min: (nowFakeMs - p.created_at_ms) / 60000
        }))
      };
    }

    if (s.startsWith("UPDATE patients SET status = 'chamado'")) {
      const idNum = Number(params[0]);
      const p = dbPatients.find(x => x.id === idNum);
      if (p) {
        p.status = 'chamado';
        p.sort_order = null;
      }
      return { rows: p ? [p] : [] };
    }
    if (s.startsWith("UPDATE patients SET status = 'atendido'")) return { rows: [] };
    if (s.startsWith('SELECT * FROM patients WHERE id = $1')) {
      const p = dbPatients.find(x => x.id === Number(params[0]));
      return { rows: p ? [{ ...p }] : [] };
    }
    if (s.includes("SELECT id FROM call_history WHERE patient_id = $1")) return { rows: [] };
    if (s.startsWith('INSERT INTO log_prioridade')) {
      dbPriorityLog.push({
        id: dbPriorityLog.length + 1,
        paciente_id: params[0],
        setor: params[1],
        filtro_profissional: params[2] || '',
        nivel_calculado: params[4],
        regra_aplicada: params[5]
      });
      return { rows: [] };
    }
    return { rows: [] };
  }

  const routes = {};
  const routeCtx = {
    app: { post: (p, h) => { routes[p] = h; } },
    pool: {
      query: execMockSql,
      connect: async () => ({ query: execMockSql, release() {} })
    },
    io: { emit: () => {} },
    CONFIG_PRIORIDADE: {
      PROPORCAO_PRIORITARIOS: 2,
      LIMITE_ESPERA_NORMAL_MIN: 60,
      SUPERPRIORIDADE_MAX_RANK: 4
    },
    SETORES_HORARIO_MARCADO: ['Médico', 'Odontologia', 'Enfermagem'],
    SQL_ORDEM_FILA: 'SQL_ORDEM_FILA',
    SQL_NIVEL_EFETIVO: 'SQL_NIVEL_MARKER',
    SQL_ODONTO_PRIO_RANK: 'SQL_RANK_MARKER',
    garantirColunasEscuta: async () => {},
    limparCacheCallNextReqId: () => {},
    _recentCallNextByReqId: new Map(),
    fecharAtendimentoAnteriorNoHistorico: async () => {},
    obterUsuarioDispositivo: async () => 'PC Teste',
    anexarBuscaAtivaDetalhes: async rows => rows,
    sanitizarPacientePublico: p => p,
    Map,
    Set,
    Date,
    Number,
    String,
    Boolean,
    Promise,
    Error,
    setTimeout,
    console
  };

  vm.createContext(routeCtx);
  vm.runInContext(callNextCode, routeCtx);

  const chamar = () => new Promise((resolve, reject) => {
    let sc = 200;
    const req = { params: { setor: 'Recepção' }, body: { profissional: 'Atendente 1' }, headers: {} };
    const res = {
      status(c) { sc = c; return this; },
      json(b) { resolve({ status: sc, body: b }); }
    };
    Promise.resolve(routes['/api/call-next/:setor'](req, res)).catch(reject);
  });

  // Cenário 1: Alternância 2 prioritários : 1 normal (3 Idosos 60+ e 2 Normais com 10 min de espera)
  dbPriorityLog = [];
  dbPatients = [
    { id: 1, nome: 'Idoso 1', setor: 'Recepção', status: 'aguardando', prioridade: 'prioritario', nivel_prioridade: 2, ordem_prioridade_odonto: 9, created_at_ms: nowFakeMs - 5 * 60000 },
    { id: 2, nome: 'Idoso 2', setor: 'Recepção', status: 'aguardando', prioridade: 'prioritario', nivel_prioridade: 2, ordem_prioridade_odonto: 9, created_at_ms: nowFakeMs - 4 * 60000 },
    { id: 3, nome: 'Idoso 3', setor: 'Recepção', status: 'aguardando', prioridade: 'prioritario', nivel_prioridade: 2, ordem_prioridade_odonto: 9, created_at_ms: nowFakeMs - 3 * 60000 },
    { id: 4, nome: 'Normal 1', setor: 'Recepção', status: 'aguardando', prioridade: 'geral', nivel_prioridade: 3, ordem_prioridade_odonto: 99, created_at_ms: nowFakeMs - 10 * 60000 },
    { id: 5, nome: 'Normal 2', setor: 'Recepção', status: 'aguardando', prioridade: 'geral', nivel_prioridade: 3, ordem_prioridade_odonto: 99, created_at_ms: nowFakeMs - 9 * 60000 }
  ];
  const seq1 = [];
  for (let i = 0; i < 5; i++) {
    const r = await chamar();
    assert.equal(r.status, 200);
    seq1.push(`${r.body.nome}:${r.body.regra_aplicada}`);
  }
  assert.deepEqual(seq1, ['Idoso 1:c', 'Idoso 2:c', 'Normal 1:b', 'Idoso 3:c', 'Normal 2:d']);

  // Cenário 2: Superprioridade absoluta (80+, PCD, TEA, Gestante) fura até 2:1 e normal >= 60min
  dbPriorityLog = [
    { id: 1, setor: 'Recepção', filtro_profissional: '', nivel_calculado: 2 },
    { id: 2, setor: 'Recepção', filtro_profissional: '', nivel_calculado: 2 }
  ];
  dbPatients = [
    { id: 10, nome: 'Normal 75m', setor: 'Recepção', status: 'aguardando', prioridade: 'geral', nivel_prioridade: 3, ordem_prioridade_odonto: 99, created_at_ms: nowFakeMs - 75 * 60000 },
    { id: 11, nome: 'Idoso 80+', setor: 'Recepção', status: 'aguardando', prioridade: 'prioritario', nivel_prioridade: 1, ordem_prioridade_odonto: 1, created_at_ms: nowFakeMs - 2 * 60000 },
    { id: 12, nome: 'PCD', setor: 'Recepção', status: 'aguardando', prioridade: 'prioritario', nivel_prioridade: 2, ordem_prioridade_odonto: 2, created_at_ms: nowFakeMs - 2 * 60000 },
    { id: 13, nome: 'TEA', setor: 'Recepção', status: 'aguardando', prioridade: 'prioritario', nivel_prioridade: 2, ordem_prioridade_odonto: 3, created_at_ms: nowFakeMs - 2 * 60000 },
    { id: 14, nome: 'Gestante', setor: 'Recepção', status: 'aguardando', prioridade: 'prioritario', nivel_prioridade: 2, ordem_prioridade_odonto: 4, created_at_ms: nowFakeMs - 2 * 60000 }
  ];
  const seq2 = [];
  for (let i = 0; i < 5; i++) {
    const r = await chamar();
    seq2.push(`${r.body.nome}:${r.body.regra_aplicada}`);
  }
  assert.deepEqual(seq2, ['Idoso 80+:c', 'PCD:c', 'TEA:c', 'Gestante:c', 'Normal 75m:a']);

  // Cenário 3: Limite anti-espera (60 min) com 0 chamadas anteriores garante Normal antes de Idoso 60+
  dbPriorityLog = [];
  dbPatients = [
    { id: 20, nome: 'Idoso 60+ Novo', setor: 'Recepção', status: 'aguardando', prioridade: 'prioritario', nivel_prioridade: 2, ordem_prioridade_odonto: 9, created_at_ms: nowFakeMs - 5 * 60000 },
    { id: 21, nome: 'Normal 65m', setor: 'Recepção', status: 'aguardando', prioridade: 'geral', nivel_prioridade: 3, ordem_prioridade_odonto: 99, created_at_ms: nowFakeMs - 65 * 60000 }
  ];
  const s3a = await chamar();
  const s3b = await chamar();
  assert.equal(`${s3a.body.nome}:${s3a.body.regra_aplicada}`, 'Normal 65m:a');
  assert.equal(`${s3b.body.nome}:${s3b.body.regra_aplicada}`, 'Idoso 60+ Novo:c');

  // Cenário 4: Posição manual fixada (sort_order) tem precedência máxima
  dbPriorityLog = [];
  dbPatients = [
    { id: 30, nome: 'Idoso 80+', setor: 'Recepção', status: 'aguardando', prioridade: 'prioritario', nivel_prioridade: 1, ordem_prioridade_odonto: 1, sort_order: null, created_at_ms: nowFakeMs - 20 * 60000 },
    { id: 31, nome: 'Fixado Manual', setor: 'Recepção', status: 'aguardando', prioridade: 'geral', nivel_prioridade: 3, ordem_prioridade_odonto: 99, sort_order: 1, created_at_ms: nowFakeMs - 1 * 60000 }
  ];
  const s4 = await chamar();
  assert.equal(`${s4.body.nome}:${s4.body.regra_aplicada}`, 'Fixado Manual:d');

  // Cenário 5: Somente prioritários na fila nunca trava após 2 chamadas consecutivas
  dbPriorityLog = [
    { id: 1, setor: 'Recepção', filtro_profissional: '', nivel_calculado: 2 },
    { id: 2, setor: 'Recepção', filtro_profissional: '', nivel_calculado: 2 }
  ];
  dbPatients = [
    { id: 40, nome: 'Idoso 60+ Unico', setor: 'Recepção', status: 'aguardando', prioridade: 'prioritario', nivel_prioridade: 2, ordem_prioridade_odonto: 9, created_at_ms: nowFakeMs - 5 * 60000 }
  ];
  const s5 = await chamar();
  assert.equal(`${s5.body.nome}:${s5.body.regra_aplicada}`, 'Idoso 60+ Unico:c');
});
