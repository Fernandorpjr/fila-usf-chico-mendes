const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_ANEXOS_PREVIA,
  calcularDataVencimento,
  adicionarDiasDataBR,
  calcularDuracaoComprimidos,
  calcularSaldoComprimidos,
  identificarPerfilClinicoReceita,
  calcularDiasRestantes,
  classificarUrgencia,
  classificarReceita,
  classificarDocumentoPrevia,
  normalizarCategoriaAnexo,
  normalizarAnexosPrevia,
  resumirAnexosSemImagem,
  normalizarDadosExtras,
  formatarCpfBR,
  formatarCnsBR,
  separarCnsECpf,
  formatarCepBR,
  formatarTelefoneBR,
  normalizarBairroUsf,
  decomporEnderecoPaciente,
  formatarPrescricaoParaFormulario
} = require('../lib/receitas');

test('calcularDataVencimento adds 2 or 6 months cleanly', () => {
  assert.equal(calcularDataVencimento('10/01/2026', 6), '10/07/2026');
  assert.equal(calcularDataVencimento('10/10/2026', 2), '10/12/2026');
  assert.equal(calcularDataVencimento('invalid', 6), null);
});

test('classificarUrgencia classifies expired, urgent <=7d, and normal', () => {
  assert.equal(classificarUrgencia(-1), 'vencida');
  assert.equal(classificarUrgencia(0), 'urgente');
  assert.equal(classificarUrgencia(7), 'urgente');
  assert.equal(classificarUrgencia(8), 'normal');
  assert.equal(classificarUrgencia(null), 'normal');
});

test('classificarReceita routes azul (Notificação B) to Medico with 30d 1st-pickup deadline and 60d legal cap', () => {
  const r = classificarReceita('azul', 'Clonazepam 2mg', '10/08/2026', new Date('2026-11-20T12:00:00Z'));
  assert.equal(r.fila_destino, 'Médico');
  assert.equal(r.pode_enfermeiro, false);
  assert.equal(r.tipo_receita_canonico, 'notificacao_b');
  assert.ok(r.motivo_profissional.includes('Notificação de Receita B'));
  assert.equal(r.urgencia, 'vencida');
  assert.equal(r.data_limite_primeira_retirada, '09/09/2026');
});

test('classificarReceita routes Hiperdia branca allowed meds to Enfermagem (uso contínuo 6 meses vs definido sem regra fixa)', () => {
  // Uso contínuo explícito -> 6 meses com ciclos de 30 em 30 dias
  const rCont = classificarReceita(
    'branca',
    'Losartana 50mg, Metformina 850mg, Hidroclorotiazida 25mg',
    '20/10/2026',
    new Date('2026-11-20T12:00:00Z'),
    { texto_posologia: 'Uso contínuo (período indeterminado) — 30 cp/mês cada' }
  );
  assert.equal(rCont.fila_destino, 'Enfermagem');
  assert.equal(rCont.pode_enfermeiro, true);
  assert.ok(rCont.motivo_profissional.includes('Enfermeiro'));
  assert.equal(rCont.data_vencimento, '20/04/2027');
  assert.equal(rCont.urgencia, 'normal');

  // Sem quantidade/posologia e sem uso contínuo: NÃO aplica 6 meses genérico
  const rSemRegra = classificarReceita(
    'branca',
    'Losartana 50mg',
    '20/10/2026',
    new Date('2026-11-20T12:00:00Z')
  );
  assert.equal(rSemRegra.fila_destino, 'Enfermagem');
  assert.equal(rSemRegra.data_vencimento, null);
  assert.equal(rSemRegra.urgencia, 'pendente');
});

test('classificarReceita routes branca with Sinvastatina or unknown med to Medico', () => {
  const rSinv = classificarReceita('branca', 'Losartana 50mg, Sinvastatina 20mg', '20/10/2026', new Date('2026-11-20T12:00:00Z'));
  assert.equal(rSinv.fila_destino, 'Médico');
  assert.equal(rSinv.pode_enfermeiro, false);
  assert.ok(rSinv.restritos_medico.includes('Sinvastatina'));

  const rUnk = classificarReceita('branca', 'Medicamento Xpto 10mg', '20/10/2026', new Date('2026-11-20T12:00:00Z'));
  assert.equal(rUnk.fila_destino, 'Médico');
  assert.equal(rUnk.pode_enfermeiro, false);
  assert.equal(rUnk.medicamento_desconhecido, true);
});

test('calcularDiasRestantes computes day difference properly', () => {
  const dias = calcularDiasRestantes('25/11/2026', new Date('2026-11-20T13:00:00Z'));
  assert.equal(dias, 5);
});

test('normalizarDadosExtras sanitizes optional OCR fields and normalizes sex', () => {
  assert.equal(normalizarDadosExtras(null), null);
  assert.equal(normalizarDadosExtras({ paciente_endereco: 'null', paciente_sexo: 'não informado' }), null);
  const ext = normalizarDadosExtras({
    medicamentos_posologia: '1) Losartana 50mg - 1 cp 12/12h',
    paciente_endereco: 'Rua X, 123 - Varzea',
    paciente_data_nascimento: '01/05/1970',
    paciente_sexo: 'masculino',
    paciente_telefone: '(81) 99999-0000',
    paciente_mae: 'Maria da Silva',
    especialidade: 'Cardiologia',
    cid10: 'I10'
  });
  assert.deepEqual(ext, {
    medicamentos_posologia: '1) Losartana 50mg - 1 cp 12/12h',
    paciente_endereco: 'Rua X, 123 - Varzea',
    paciente_data_nascimento: '01/05/1970',
    paciente_sexo: 'M',
    paciente_telefone: '(81) 99999-0000',
    paciente_mae: 'Maria da Silva',
    especialidade: 'Cardiologia',
    hipotese_diagnostica: null,
    cid10: 'I10',
    justificativa: null
  });
});

test('formatarPrescricaoParaFormulario prefers posologia, falls back cleanly, and handles empty', () => {
  assert.equal(formatarPrescricaoParaFormulario(null), '');
  assert.equal(
    formatarPrescricaoParaFormulario({
      medicamentos: 'Losartana 50mg',
      dados_extras: { medicamentos_posologia: '1) Losartana 50mg - 1 cp pela manhã' }
    }),
    '1) Losartana 50mg - 1 cp pela manhã'
  );
  assert.equal(
    formatarPrescricaoParaFormulario({
      medicamentos: 'Losartana 50mg, Metformina 850mg',
      observacoes: 'Uso contínuo'
    }),
    '1) Losartana 50mg\n2) Metformina 850mg\nObs: Uso contínuo'
  );
});

test('normalizarAnexosPrevia enforces max 6 limit, legacy fallback, categories, and resumirAnexosSemImagem omits base64', () => {
  assert.equal(normalizarCategoriaAnexo('Receita Azul Controlada'), 'receita_azul');
  assert.equal(normalizarCategoriaAnexo('Encaminhamento Cardiologia'), 'encaminhamento');
  assert.equal(normalizarCategoriaAnexo('Exame laboratorial'), 'exame');

  const fakeImg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAA==';
  const legacy = normalizarAnexosPrevia(null, fakeImg, 'azul');
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].categoria, 'receita_azul');
  assert.equal(legacy[0].imagem_base64, fakeImg);

  const many = Array.from({ length: 9 }, (_, i) => ({
    id: `f_${i}`,
    categoria: i === 2 ? 'encaminhamento' : 'branca',
    rotulo: `Doc ${i + 1}`,
    imagem_base64: fakeImg
  }));
  const norm = normalizarAnexosPrevia(many);
  assert.equal(norm.length, MAX_ANEXOS_PREVIA);
  assert.equal(norm[2].categoria, 'encaminhamento');

  const resumo = resumirAnexosSemImagem(norm);
  assert.equal(resumo.length, MAX_ANEXOS_PREVIA);
  assert.equal(resumo[0].imagem_base64, undefined);
  assert.deepEqual(resumo[2], { id: 'f_2', categoria: 'encaminhamento', rotulo: 'Doc 3' });
});

test('classificarDocumentoPrevia routes SISREG docs to Regulacao and recipes to clinical sectors, and supports PDF attachments', () => {
  const sisregDoc = classificarDocumentoPrevia({
    destino_ia: 'sisreg',
    tipo_documento: 'ficha_ambulatorial',
    especialidade: 'Cardiologia > 14 anos',
    codigo_solicitacao: '684348188'
  });
  assert.equal(sisregDoc.categoria_destino, 'sisreg');
  assert.equal(sisregDoc.fila_destino, 'Regulação');
  assert.equal(sisregDoc.tipo_receita, 'sisreg');

  const recEnf = classificarDocumentoPrevia({
    destino_ia: 'receita',
    tipo_documento: 'receita_branca',
    tipo_receita: 'branca',
    medicamento: 'Losartana 50mg',
    data_emissao: '20/10/2026'
  }, new Date('2026-11-20T12:00:00Z'));
  assert.equal(recEnf.categoria_destino, 'receita');
  assert.equal(recEnf.fila_destino, 'Enfermagem');

  const fakePdf = 'data:application/pdf;base64,JVBERi0xLjQK';
  const normPdf = normalizarAnexosPrevia([{ id: 'p1', categoria: 'encaminhamento', nome_arquivo: 'ficha.pdf', imagem_base64: fakePdf }]);
  assert.equal(normPdf.length, 1);
  assert.equal(normPdf[0].mime_type, 'application/pdf');
  assert.equal(normPdf[0].nome_arquivo, 'ficha.pdf');
  const resumoPdf = resumirAnexosSemImagem(normPdf);
  assert.equal(resumoPdf[0].mime_type, 'application/pdf');
  assert.equal(resumoPdf[0].nome_arquivo, 'ficha.pdf');
});

test('classificarReceita aplica prazo definido exato (sem 6 meses genérico) e teto legal apenas quando uso contínuo', () => {
  assert.equal(adicionarDiasDataBR('01/11/2026', 30), '01/12/2026');

  // Caso 1: 60 cp com 2/dia = 30 dias -> vence em 30 dias (01/12/2026)
  const r30 = classificarReceita(
    'comum',
    'Losartana 50mg',
    '01/11/2026',
    new Date('2026-11-23T12:00:00Z'),
    { itens_posologia: [{ medicamento: 'Losartana 50mg', tipo_uso: 'definido', quantidade_total: 60, doses_por_dia: 2 }] }
  );
  assert.equal(r30.dias_tratamento, 30);
  assert.equal(r30.data_vencimento, '01/12/2026');
  assert.ok(r30.regra_validade.includes('30 dias'));

  // Caso 2: Uso contínuo (período indeterminado / 30 cp/mês) -> validade de 6 meses (01/05/2027) e 6 ciclos
  const rCont = classificarReceita(
    'comum',
    'Losartana 50mg',
    '01/11/2026',
    new Date('2026-11-23T12:00:00Z'),
    { itens_posologia: [{ medicamento: 'Losartana 50mg', tipo_uso: 'continuo', cota_mensal: 30, doses_por_dia: 1 }] }
  );
  assert.equal(rCont.data_vencimento, '01/05/2027');
  assert.equal(rCont.itens_avaliados[0].ciclos_totais, 6);
  assert.equal(rCont.itens_avaliados[0].saldo_a_retirar, 180);

  // Caso 3: Multiplos medicamentos (30 dias e 60 dias) -> receita reflete o que vence primeiro (30 dias)
  const rMulti = classificarReceita(
    'comum',
    'Losartana 50mg, Metformina 850mg',
    '01/11/2026',
    new Date('2026-11-23T12:00:00Z'),
    {
      itens_posologia: [
        { medicamento: 'Metformina 850mg', quantidade_total: 120, doses_por_dia: 2 },
        { medicamento: 'Losartana 50mg', quantidade_total: 30, doses_por_dia: 1 }
      ]
    }
  );
  assert.equal(rMulti.dias_tratamento, 30);
  assert.equal(rMulti.data_vencimento, '01/12/2026');

  // Caso 4: Fallback por texto sem itens_posologia estruturados
  const rTexto = classificarReceita(
    'comum',
    'Losartana 50mg',
    '01/11/2026',
    new Date('2026-11-23T12:00:00Z'),
    { texto_posologia: 'Losartana 50mg - 60 comprimidos, tomar 1 cp 12/12h' }
  );
  assert.equal(rTexto.dias_tratamento, 30);
  assert.equal(rTexto.data_vencimento, '01/12/2026');
});

test('calcularSaldoComprimidos calcula Saldo a Retirar na Rede e Em Casa Hoje respeitando vencimento', () => {
  const ref = new Date('2026-11-23T12:00:00Z'); // 22 dias após 01/11/2026

  // Retirou 60 cp em 01/11/2026 (2/dia -> após 22 dias restam 16 cp em casa, 8 dias restantes)
  const tem = calcularSaldoComprimidos(
    [{
      medicamento: 'Losartana',
      tipo_uso: 'definido',
      quantidade_total: 60,
      doses_por_dia: 2,
      eventos: [{ id: 'e1', tipo: 'retirada', data: '01/11/2026', quantidade: 60, unidade: 'USF Chico Mendes' }]
    }],
    '',
    '01/11/2026',
    ref
  );
  assert.equal(tem.ainda_tem, true);
  assert.equal(tem.comprimidos_restantes_est, 16);
  assert.equal(tem.dias_restantes_est, 8);
  assert.equal(tem.falta_receber, 0);
  assert.ok(tem.resumo.includes('16 cp'));

  // Caso reportado: receita vencida bloqueia retirada restante
  const vencidaComRetirada = calcularSaldoComprimidos(
    [{ medicamento: 'Losartana', tipo_uso: 'continuo', cota_mensal: 30, doses_por_dia: 1, quantidade_ja_retirada: 60 }],
    '',
    '07/05/2026',
    ref,
    true
  );
  assert.equal(vencidaComRetirada.ainda_tem, false);
  assert.equal(vencidaComRetirada.comprimidos_restantes_est, 0);
  assert.equal(vencidaComRetirada.falta_receber, 0);
  assert.ok(vencidaComRetirada.resumo.includes('Receita vencida'));

  // Uso contínuo válida emitida em 01/05/2026 (ref 09/08/2026): retirou 60 em 01/05, cota 30/mês x 6 = 180 -> ainda pode retirar 120 na rede
  const ref100d = new Date('2026-08-09T12:00:00Z');
  const parcialValida = calcularSaldoComprimidos(
    [{ medicamento: 'Losartana', tipo_uso: 'continuo', cota_mensal: 30, doses_por_dia: 1, quantidade_ja_retirada: 60 }],
    '',
    '01/05/2026',
    ref100d,
    false
  );
  assert.equal(parcialValida.ainda_tem, true);
  assert.equal(parcialValida.falta_receber, 120);
  assert.ok(parcialValida.resumo.includes('120 cp'));
});

test('identificarPerfilClinicoReceita classifica Hipertenso, Diabetico, Ambos (Hiperdia) e Prevencao', () => {
  const hip = identificarPerfilClinicoReceita('Losartana 50mg, Hidroclorotiazida 25mg');
  assert.equal(hip.codigo, 'hipertenso');
  assert.equal(hip.hiperdia, true);
  assert.ok(hip.label.includes('Hipertenso'));

  const diab = identificarPerfilClinicoReceita('Metformina 850mg, Insulina NPH');
  assert.equal(diab.codigo, 'diabetico');
  assert.equal(diab.hiperdia, true);
  assert.ok(diab.label.includes('Diabético'));

  const ambos = identificarPerfilClinicoReceita('Losartana 50mg, Metformina 850mg');
  assert.equal(ambos.codigo, 'hipertenso_diabetico');
  assert.equal(ambos.hiperdia, true);
  assert.ok(ambos.label.includes('Hipertenso e Diabético'));

  const prev = identificarPerfilClinicoReceita('Sinvastatina 20mg, AAS 100mg');
  assert.equal(prev.codigo, 'prevencao');
  assert.equal(prev.hiperdia, false);
  assert.ok(prev.label.includes('prevenção'));

  assert.equal(identificarPerfilClinicoReceita('Dipirona 500mg'), null);
});

test('separarCnsECpf, formatadores e normalizarBairroUsf (Cacote/Areias/Estancia) funcionam corretamente', () => {
  assert.equal(formatarCpfBR('12345678901'), '123.456.789-01');
  assert.equal(formatarCnsBR('898001234567890'), '898 0012 3456 7890');
  assert.equal(formatarCepBR('50890120'), '50890-120');
  assert.equal(formatarTelefoneBR('81987654321'), '(81) 98765-4321');
  assert.equal(formatarTelefoneBR('987654321'), '(81) 98765-4321');

  // Quando OCR coloca CPF de 11 digitos dentro de paciente_cns
  const sep1 = separarCnsECpf('12345678901', null);
  assert.equal(sep1.paciente_cns, null);
  assert.equal(sep1.paciente_cpf, '123.456.789-01');

  // Quando ambos existem
  const sep2 = separarCnsECpf('898001234567890', '12345678901');
  assert.equal(sep2.paciente_cns, '898 0012 3456 7890');
  assert.equal(sep2.paciente_cpf, '123.456.789-01');

  // Normalizacao dos 3 bairros da USF Chico Mendes
  assert.equal(normalizarBairroUsf('cacote'), 'Caçote');
  assert.equal(normalizarBairroUsf('Bairro Cacot'), 'Caçote');
  assert.equal(normalizarBairroUsf('areia'), 'Areias');
  assert.equal(normalizarBairroUsf('AREIAS'), 'Areias');
  assert.equal(normalizarBairroUsf('estancia'), 'Estância');
  assert.equal(normalizarBairroUsf('', 'Rua São José, 45 - Estancia'), 'Estância');
  assert.equal(normalizarBairroUsf('Jardim São Paulo'), 'Jardim São Paulo');

  // Decomposicao completa de endereco sem duplicar rua/numero/bairro/cep
  const end = decomporEnderecoPaciente({
    endereco: 'Rua João da Silva, 145, Casa B, Cacote, 50890-120 - Recife/PE'
  });
  assert.equal(end.logradouro, 'Rua João da Silva');
  assert.equal(end.numero, '145');
  assert.equal(end.complemento, 'Casa B');
  assert.equal(end.bairro, 'Caçote');
  assert.equal(end.cep, '50890-120');

  const ext = normalizarDadosExtras({
    paciente_cns: '12345678901',
    paciente_endereco: 'Av. Recife, 300, Areias, CEP 50860-000',
    paciente_numero: '300',
    paciente_telefone: '81999998888'
  });
  assert.equal(ext.paciente_cpf, '123.456.789-01');
  assert.equal(ext.paciente_numero, '300');
  assert.equal(ext.paciente_bairro, 'Areias');
  assert.equal(ext.paciente_cep, '50860-000');
  assert.equal(ext.paciente_telefone, '(81) 99999-8888');
});

test('Refatoração SUS Recife: parsers de turnos e frações, C1/B1 (30d 1ª retirada + teto 60d), Falta ("F") na rede e dois saldos por medicamento', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const receitasLib = require('../lib/receitas');
  const calculoUmd = require('../public/receitas-calculo');

  // 1. Parsers clínicos: turnos médicos e quantidades fracionadas
  assert.equal(calculoUmd.parsePosologiaTurnos('0 + 0 + 1'), 1);
  assert.equal(calculoUmd.parsePosologiaTurnos('1 + 0 + 1'), 2);
  assert.equal(calculoUmd.parsePosologiaTurnos('1 + 1 + 1'), 3);
  assert.deepEqual(calculoUmd.parseQuantidadeFracionada('30 + 30'), { quantidade_total: 60, cota_mensal: 30, ciclos_prescritos: 2 });

  // Detecção automática pelo cabeçalho do documento
  assert.equal(calculoUmd.normalizarTipoReceita('', 'RECEITUÁRIO DE CONTROLE ESPECIAL').canonico, 'controle_especial');
  assert.equal(calculoUmd.normalizarTipoReceita('', 'NOTIFICAÇÃO DE RECEITA B').canonico, 'notificacao_b');

  // 2. Controle Especial C1: se NÃO retirou em 30 dias, vence automaticamente no 31º dia
  const c1Vencida = receitasLib.classificarReceita(
    'controle_especial',
    'Amitriptilina 25mg',
    '01/10/2026',
    new Date('2026-11-05T12:00:00Z'), // 35 dias sem retirada
    { itens_posologia: [{ medicamento: 'Amitriptilina 25mg', posologia_texto: '30 + 30 | 0 + 0 + 1', quantidade_total: 60, cota_mensal: 30, doses_por_dia: 1 }] }
  );
  assert.equal(c1Vencida.urgencia, 'vencida');
  assert.equal(c1Vencida.itens_avaliados[0].vencida_sem_primeira_retirada, true);

  // 3. Controle Especial C1 com 1ª retirada dentro de 30 dias -> teto 60 dias e 2º ciclo programado para +30 dias
  const c1Com1aRet = receitasLib.classificarReceita(
    'controle_especial',
    'Amitriptilina 25mg',
    '01/10/2026',
    new Date('2026-10-15T12:00:00Z'),
    {
      itens_posologia: [{
        medicamento: 'Amitriptilina 25mg',
        quantidade_total: 60,
        cota_mensal: 30,
        doses_por_dia: 1,
        eventos: [{ id: 'e1', tipo: 'retirada', data: '05/10/2026', quantidade: 30, unidade: 'USF Chico Mendes' }]
      }]
    }
  );
  const medC1 = c1Com1aRet.itens_avaliados[0];
  assert.equal(c1Com1aRet.urgencia, 'normal');
  assert.equal(c1Com1aRet.data_vencimento, '30/11/2026'); // 60 dias da emissão
  assert.equal(medC1.saldo_a_retirar, 30); // 60 - 30
  assert.equal(medC1.saldo_em_casa_hoje, 20); // 30 - (15/10 - 05/10) * 1
  assert.equal(medC1.data_termino_em_casa, '04/11/2026');
  assert.equal(medC1.proxima_data_retirada, '04/11/2026'); // 05/10 + 30d
  assert.equal(medC1.status_dispensacao, 'aguardando_ciclo');
  assert.equal(medC1.badge_label, 'Aguardando Ciclo (30 dias)');

  // 4. Evento Falta ("F") NÃO abate saldo, NÃO inicia 30 dias e libera retirada na rede do Recife
  const faltaF = receitasLib.classificarReceita(
    'comum',
    'Losartana 50mg, Fluoxetina 20mg',
    '01/11/2026',
    new Date('2026-11-15T12:00:00Z'),
    {
      itens_posologia: [
        {
          medicamento: 'Losartana 50mg',
          tipo_uso: 'continuo',
          cota_mensal: 30,
          doses_por_dia: 1,
          eventos: [{ id: 'f1', tipo: 'falta_f', data: '10/11/2026', quantidade: 0, unidade: 'USF Chico Mendes' }]
        },
        {
          medicamento: 'Fluoxetina 20mg',
          tipo_uso: 'definido',
          quantidade_total: 30,
          doses_por_dia: 1,
          eventos: [{ id: 'r1', tipo: 'retirada', data: '10/11/2026', quantidade: 30, unidade: 'USF Chico Mendes' }]
        }
      ]
    }
  );
  const medLos = faltaF.itens_avaliados[0];
  const medFlu = faltaF.itens_avaliados[1];
  assert.equal(faltaF.tem_falta_f, true);
  assert.equal(medLos.total_entregue, 0);
  assert.equal(medLos.saldo_a_retirar, 180); // 30 * 6 sem abater "F"
  assert.equal(medLos.saldo_em_casa_hoje, 0);
  assert.equal(medLos.proxima_data_retirada, null); // "F" não inicia ciclo de 30d
  assert.equal(medLos.status_dispensacao, 'falta_f');
  assert.equal(medLos.badge_label, 'Falta ("F") - Retirar na Rede');
  assert.ok(medLos.alerta_rede.includes('outra farmácia da rede do Recife'));
  assert.equal(medFlu.saldo_a_retirar, 0);
  assert.equal(medFlu.saldo_em_casa_hoje, 25); // 30 - 5 dias em casa
  assert.equal(medFlu.status_dispensacao, 'entregue_ciclo_ativo');

  // 5. Unificação Scanner vs Fila (mesmo cálculo centralizado) + UI de eventos e validação de data
  const previaHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const previaJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'receitas-previa.js'), 'utf8');
  const libJs = fs.readFileSync(path.join(__dirname, '..', 'lib', 'receitas.js'), 'utf8');
  assert.equal(previaHtml.includes('src="receitas-calculo.js?v=1.2"'), true);
  assert.equal(previaHtml.includes('id="pr-data-alerta"'), true);
  assert.equal(previaHtml.includes('id="vp-medicamentos-controle"'), true);
  assert.equal(previaJs.includes('window.ReceitasCalculo.avaliarReceitaUnificada'), true);
  assert.equal(previaJs.includes('sugerirFormularioPecPrevia'), true);
  assert.equal(previaJs.includes('Registrar Retirada'), false);
  assert.equal(previaJs.includes('Registrar Falta (F)'), false);
  assert.equal(libJs.includes('/api/patients/:id/previa-receita/medicamentos/:medId/evento'), true);
});

test('Sugestão automática de Formulário PEC (Controle Especial C1/B1) e cálculo automático sem botões manuais', () => {
  const { normalizarCategoriaAnexo } = require('../lib/receitas');
  const calculoUmd = require('../public/receitas-calculo');

  assert.equal(normalizarCategoriaAnexo('controle_especial'), 'controle_especial');
  assert.equal(normalizarCategoriaAnexo('notificacao_b'), 'receita_azul');

  // (a) tipo_receita controle_especial mesmo com anexo legado marcado como receita_branca
  assert.equal(
    calculoUmd.sugerirFormularioPecPrevia(
      { tipo_receita: 'controle_especial', medicamentos: 'Amitriptilina 25mg' },
      { categoria: 'receita_branca', ocr: null }
    ).formKey,
    'controle-especial'
  );

  // (b) Notificação B / Azul
  assert.equal(
    calculoUmd.sugerirFormularioPecPrevia({ tipo_receita: 'notificacao_b', medicamentos: 'Clonazepam 2mg' }).formKey,
    'controle-especial'
  );
  assert.equal(
    calculoUmd.sugerirFormularioPecPrevia({ tipo_receita: 'azul', medicamentos: 'Diazepam 10mg' }).formKey,
    'controle-especial'
  );

  // (c) Cabeçalho RECEITUÁRIO DE CONTROLE ESPECIAL mesmo se tipo_receita veio como comum
  assert.equal(
    calculoUmd.sugerirFormularioPecPrevia({
      tipo_receita: 'comum',
      dados_extras: { cabecalho_documento: 'RECEITUÁRIO DE CONTROLE ESPECIAL' }
    }).formKey,
    'controle-especial'
  );

  // (d) Medicamentos controlados detectados mesmo sem cabeçalho explícito
  for (const med of ['Amitriptilina 25mg', 'Clonazepam 2mg', 'Fluoxetina 20mg']) {
    assert.equal(
      calculoUmd.sugerirFormularioPecPrevia({ tipo_receita: 'comum', medicamentos: med }).formKey,
      'controle-especial'
    );
  }

  // (e) Demais formulários: comum -> receituario, SISREG -> ficha-ambulatorial, exame -> exames-laboratoriais, citopatologico -> citopatologico
  assert.equal(
    calculoUmd.sugerirFormularioPecPrevia({ tipo_receita: 'comum', medicamentos: 'Losartana 50mg' }).formKey,
    'receituario'
  );
  assert.equal(
    calculoUmd.sugerirFormularioPecPrevia({ tipo_receita: 'sisreg', dados_extras: { especialidade: 'Cardiologia' } }).formKey,
    'ficha-ambulatorial'
  );
  assert.equal(
    calculoUmd.sugerirFormularioPecPrevia({ tipo_receita: 'comum' }, { categoria: 'exame', ocr: { tipo_documento: 'exame' } }).formKey,
    'exames-laboratoriais'
  );
  assert.equal(
    calculoUmd.sugerirFormularioPecPrevia({ tipo_receita: 'comum', dados_extras: { especialidade: 'Exame Citopatológico / Preventivo' } }).formKey,
    'citopatologico'
  );
  assert.equal(
    calculoUmd.sugerirFormularioPecPrevia({ tipo_receita: 'comum', dados_extras: { especialidade: 'Mamografia bilateral / Rastreamento BI-RADS' } }).formKey,
    'mamografia'
  );

  // Estimativa automática em calcularEstadoMedicamento sem eventos manuais (uso contínuo 6m emitido há 10 dias)
  const est = calculoUmd.calcularEstadoMedicamento(
    { medicamento: 'Losartana 50mg', tipo_uso: 'continuo', cota_mensal: 30, doses_por_dia: 1 },
    { tipo_receita_canonico: 'comum', data_emissao: '01/11/2026', refDate: new Date('2026-11-11T12:00:00Z') }
  );
  assert.equal(est.estimativa_automatica, true);
  assert.equal(est.saldo_em_casa_auto, 20);
  assert.equal(est.ciclos_restantes_auto, 5);
  assert.equal(est.saldo_a_retirar_auto, 150);
  assert.equal(est.proxima_retirada_auto, '01/12/2026');
  assert.equal(est.data_termino_auto, '01/12/2026');

  // Normalização de Cor/Raça em dados_extras (SUS: Branca, Preta, Parda, Amarela, Indígena; null se ausente)
  const { normalizarDadosExtras } = require('../lib/receitas');
  assert.equal(normalizarDadosExtras({ paciente_raca: 'parda' }).paciente_raca, 'Parda');
  assert.equal(normalizarDadosExtras({ raca: 'negra' }).paciente_raca, 'Preta');
  assert.equal(normalizarDadosExtras({ cor_raca: 'indigena', paciente_etnia: 'Xukuru' }).paciente_raca, 'Indígena');
  assert.equal(normalizarDadosExtras({ cor_raca: 'indigena', paciente_etnia: 'Xukuru' }).paciente_etnia, 'Xukuru');
  assert.equal(normalizarDadosExtras({ paciente_sexo: 'F' }).paciente_raca, undefined);
});
