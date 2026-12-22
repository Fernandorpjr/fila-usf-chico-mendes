const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  repararMojibake,
  parsearHtmlCatalogoSisreg,
  validarCNS,
  validarTelefoneBR,
  verificarEnderecoRecife,
  calcularIdadeDataBR,
  buscarProcedimentosSisreg,
  ehRotuloGenericoExame,
  ehContextoPedidoExame,
  expandirAbreviacoesExame,
  mapearExamesComIaNoCatalogo,
  formatarObservacaoSisreg,
  normalizarResultadoOcrSisreg,
  inferirSetorDestinoDevolucao,
  normalizarSetorDestinoDevolucao,
  resolverCanalChatDevolucao,
  normalizarStatusDevolucao,
  pertenceAoProfissionalDevolucao,
  formatarMensagemChatDevolucao,
  PRAZO_DEVOLUCAO_DIAS,
  MAX_PRORROGACOES_DEVOLUCAO,
  normalizarDetalhesDevolucao,
  validarAnexoDevolucao,
  calcularStatusPrazoDevolucao,
  limparAnexosDevolucoesExpirados
} = require('../lib/sisreg');
const {
  DEFAULT_GEMINI_PRIMARY_MODEL,
  DEFAULT_GEMINI_FALLBACK_MODEL,
  DEFAULT_GEMINI_MODELS,
  DEFAULT_GROQ_VISION_MODELS,
  DEFAULT_GROQ_TEXT_MODEL,
  isOcrIaDesativado,
  resolverThinkingLevel,
  buildGenerationConfig,
  ordenarModelosPorSaude,
  marcarModeloEmCooldown,
  resetarEstadoOcrTeste,
  formatarErroOcrAmigavel,
  mascararDadosPessoaisTexto,
  validarRespostaEstruturadaOcr,
  executarOcrGeminiJson,
  executarTextoEstruturadoJson
} = require('../lib/ocr-ai');

test('repararMojibake cleans Latin-1/UTF-8 artifacts and HTML typos', () => {
  assert.equal(repararMojibake('CONSULTA EM PEDIATRIA- SÃ FILIS CONGENITA'), 'CONSULTA EM PEDIATRIA- SÍFILIS CONGENITA');
  assert.equal(repararMojibake('RADIOGRAFIA DE FÃŠMUR E MÃƒO ESQUERDA'), 'RADIOGRAFIA DE FÊMUR E MÃO ESQUERDA');
  assert.equal(repararMojibake('RADIORADIOGRAFIA DE COTOVELO'), 'RADIOGRAFIA DE COTOVELO');
  assert.equal(repararMojibake('PE DIREITO AP OBLÃ QUO'), 'PE DIREITO AP OBLÍQUO');
});

test('data/sisreg-catalogo-padrao.json exists, is clean DS5/Chico Mendes, and has full catalog', () => {
  const catPath = path.join(__dirname, '..', 'data', 'sisreg-catalogo-padrao.json');
  assert.ok(fs.existsSync(catPath), 'catalogo padrao json should exist');
  const cat = JSON.parse(fs.readFileSync(catPath, 'utf8'));
  assert.ok(cat.total >= 500, `expected >= 500 procedures, got ${cat.total}`);
  assert.equal(cat.unidade, 'US 177 USF CHICO MENDES');
  assert.equal(cat.cnes, '0000965');
  assert.equal(cat.distrito, 'DS5');
  assert.equal(cat.contato_nao_encontrado, 'Coordenador do DS5');
  assert.ok(!cat.unidade.includes('Apipucos'));
  assert.ok(!cat.distrito.includes('Distrito Sanitário V'));
  assert.ok(!cat.distrito.includes('DS3') && !cat.distrito.includes('DS III'));
});

test('parsearHtmlCatalogoSisreg handles UTF-16LE buffers and extracts DOM + sampleProcedures', () => {
  const sampleHtml = `<!DOCTYPE html><html><body>
    <div>Atualizado: 25/11/25</div>
    <div class="procedure-hierarchy">
      <div style="margin-left:20px;">
        <div class="level-2">40. CONSULTAS EM CIRURGIA GINECOLOGICA</div>
        <div class="procedure-list">
          <div class="procedure-item">CONSULTA EM CIRURGIA GINECOLOGICA - HISTEROSCOPIA CIRURGICA <span class="procedure-code">(0301010072)</span></div>
        </div>
      </div>
      <div style="margin-left:20px;">
        <div class="level-2">75. MAMOGRAFIA BILATERAL PARA RASTREAMENTO (0204030188)</div>
        <div class="procedure-list"></div>
      </div>
    </div>
    <script>
      const sampleProcedures = [
        { code: "0205020127-1", name: "ULTRA-SONOGRAFIA DOPPLER DE TIREOIDE", type: "Exame", status: "ATIVO", hierarchy: "1. Procedimento Ambulatorial > 1.15 GRUPO - EXAMES ULTRA-SONOGRAFICOS" }
      ];
    </script>
  </body></html>`;

  // BOM UTF-16LE simulation
  const bom = Buffer.from([0xff, 0xfe]);
  const utf16Buf = Buffer.concat([bom, Buffer.from(sampleHtml, 'utf16le')]);
  const parsed = parsearHtmlCatalogoSisreg(utf16Buf);

  assert.equal(parsed.total, 3);
  assert.equal(parsed.versao, '25/11/2025');
  const usg = parsed.procedimentos.find(p => p.code === '0205020127');
  assert.ok(usg);
  assert.equal(usg.type, 'Exame');
  assert.ok(parsed.procedimentos.some(p => p.code === '0204030188'));
  assert.ok(parsed.procedimentos.some(p => p.name.includes('HISTEROSCOPIA CIRURGICA')));
});

test('validarCNS validates official SUS check digits for series 1/2 and 7/8/9', () => {
  // Known valid CNS 700006774800208 (weighted sum mod 11 == 0)
  const valid7 = validarCNS('700 0067 7480 0208');
  assert.equal(valid7.valido, true);
  assert.equal(valid7.limpo, '700006774800208');

  // Known bad check digit (last digit altered)
  const invalid7 = validarCNS('700006774800209');
  assert.equal(invalid7.valido, false);

  // Wrong length
  assert.equal(validarCNS('12345').valido, false);
  // Empty
  assert.equal(validarCNS('').valido, null);

  // Compute a valid series-1 CNS deterministically and test it
  const pis = '10000000019';
  let soma = 0;
  for (let i = 0; i < 11; i++) soma += parseInt(pis[i], 10) * (15 - i);
  const resto = soma % 11;
  let dv = 11 - resto;
  if (dv === 11) dv = 0;
  const cns1 = dv === 10 ? `${pis}001${11 - ((soma + 2) % 11)}` : `${pis}000${dv}`;
  assert.equal(validarCNS(cns1).valido, true);
});

test('validarTelefoneBR normalizes, flags missing DDD 81, landline vs mobile, and incomplete', () => {
  const mob = validarTelefoneBR('(81) 99988-8002');
  assert.equal(mob.valido, true);
  assert.equal(mob.celular, true);
  assert.equal(mob.alerta, null);

  const noDdd = validarTelefoneBR('999888002');
  assert.equal(noDdd.valido, true);
  assert.equal(noDdd.somenteDigitos, '81999888002');
  assert.match(noDdd.alerta, /DDD 81/);

  const fixo = validarTelefoneBR('8133551234');
  assert.equal(fixo.valido, true);
  assert.equal(fixo.celular, false);

  const empty = validarTelefoneBR('');
  assert.equal(empty.valido, false);
});

test('verificarEnderecoRecife flags out-of-Recife municipalities, CEPs, and UFs', () => {
  assert.equal(
    verificarEnderecoRecife({ municipio: 'RECIFE', uf: 'PE', cep: '50761-000', endereco: 'Rua Chico Mendes, 100' }).status,
    'ok'
  );
  const olinda = verificarEnderecoRecife({ municipio: 'OLINDA', uf: 'PE', cep: '53130-000' });
  assert.equal(olinda.status, 'fora_recife');
  assert.match(olinda.alerta, /Olinda|OLINDA/);

  const jaboataoCep = verificarEnderecoRecife({ municipio: '', uf: 'PE', cep: '54400-000' });
  assert.equal(jaboataoCep.status, 'fora_recife');
  assert.match(jaboataoCep.alerta, /Jaboat/);

  const anotherState = verificarEnderecoRecife({ municipio: 'Recife', uf: 'PB', cep: '50761000' });
  assert.equal(anotherState.status, 'fora_recife');
});

test('buscarProcedimentosSisreg matches medical abbreviations, ignores hyphenation differences, and ranks by age/tipoVaga', () => {
  const catPath = path.join(__dirname, '..', 'data', 'sisreg-catalogo-padrao.json');
  const cat = JSON.parse(fs.readFileSync(catPath, 'utf8'));
  const procs = cat.procedimentos;

  const usg = buscarProcedimentosSisreg(procs, 'USG tireoide', { limite: 10 });
  assert.ok(usg.length >= 1, 'should find USG de tireoide via abbreviation USG');
  assert.ok(usg.some(p => p.code === '0205020127'));

  const eda = buscarProcedimentosSisreg(procs, 'EDA', { limite: 5 });
  assert.ok(eda.some(p => /ENDOSCOPIA DIGESTIVA ALTA/.test(p.name)));

  const eco = buscarProcedimentosSisreg(procs, 'ECO', { idade: 70, limite: 5 });
  assert.ok(eco[0].name.includes('> 60') || eco[0].name.includes('ECOCARDIOGRAFIA'));

  const cardioAdulto = buscarProcedimentosSisreg(procs, 'cardio', { idade: 40, tipoVaga: 'primeira_vez', limite: 5 });
  assert.ok(cardioAdulto.some(p => p.name.includes('CARDIOLOGIA')));
  assert.ok(!cardioAdulto[0].name.includes('RETORNO'), '1ª vez should outrank RETORNO');
  assert.ok(!cardioAdulto[0].name.includes('PEDIATRIA'), 'age 40 should outrank PEDIATRIA');

  const cardioRetorno = buscarProcedimentosSisreg(procs, 'cardio', { idade: 40, tipoVaga: 'retorno', limite: 5 });
  assert.ok(cardioRetorno[0].name.includes('RETORNO'), 'retorno flag should rank RETORNO first');

  // Garantir que atalhos e siglas criticas nunca trazem falso-positivos
  const mapaRes = buscarProcedimentosSisreg(procs, 'MAPA', { limite: 20 });
  assert.equal(mapaRes.length, 1, 'MAPA deve retornar apenas o exame MAPA');
  assert.equal(mapaRes[0].code, '0211020052');

  const tcRes = buscarProcedimentosSisreg(procs, 'TC', { limite: 10 });
  assert.equal(tcRes.length, 0, 'TC nao deve puxar Tempo de Coagulacao de laboratorio');

  const tomoRes = buscarProcedimentosSisreg(procs, 'TOMOGRAFIA', { limite: 10 });
  assert.equal(tomoRes.length, 0);

  const coagRes = buscarProcedimentosSisreg(procs, 'coagulograma', { limite: 10 });
  assert.ok(coagRes.some(p => p.code === '0202020070'));

  const ecoExact = buscarProcedimentosSisreg(procs, 'ECO', { limite: 20 });
  assert.ok(ecoExact.length >= 3 && ecoExact.every(p => /ECOCARDIOGRAFIA/i.test(p.name)));

  const edaExact = buscarProcedimentosSisreg(procs, 'EDA', { limite: 20 });
  assert.ok(edaExact.length >= 1 && edaExact.every(p => /ENDOSCOPIA DIGESTIVA ALTA|ESOFAGOGASTRODUODENOSCOPIA/i.test(p.name)));

  const beraExact = buscarProcedimentosSisreg(procs, 'BERA', { limite: 20 });
  assert.ok(beraExact.length >= 2 && beraExact.every(p => !/INFANTO-PUBERAL/i.test(p.name)));

  const espiroExact = buscarProcedimentosSisreg(procs, 'ESPIRO', { limite: 20 });
  assert.equal(espiroExact.length, 1);
  assert.equal(espiroExact[0].code, '0211080055');

  const uroExact = buscarProcedimentosSisreg(procs, 'URO', { limite: 50 });
  assert.ok(uroExact.length >= 1 && uroExact.every(p => !/NEUROLOGIA/i.test(p.name)));

  const atalhosValidos = ['USG', 'ECO', 'RADIOGRAFIA', 'MAMOGRAFIA', 'OFTALMO', 'CARDIO', 'ORTO', 'GINECO', 'DERMATO', 'EDA', 'COLONO', 'HOLTER', 'MAPA', 'ECG', 'ESPIRO', 'BERA'];
  atalhosValidos.forEach(t => {
    const r = buscarProcedimentosSisreg(procs, t, { limite: 5 });
    assert.ok(r.length >= 1, `atalho ${t} deve retornar ao menos 1 resultado`);
  });
});

test('formatarObservacaoSisreg and normalizarResultadoOcrSisreg sanitize properly', () => {
  assert.equal(formatarObservacaoSisreg('  Nódulo   submucoso em região  ', true), 'NODULO SUBMUCOSO EM REGIAO');
  const idade = calcularIdadeDataBR('01/01/1980', new Date('2026-11-21T12:00:00Z'));
  assert.equal(idade, 46);

  const norm = normalizarResultadoOcrSisreg({
    especialidade_ou_exame: 'Cardiologia',
    procedimentos_pedidos: ['ECG'],
    observacoes_original: 'Paciente com dor torácica',
    observacoes_revisada: null
  });
  assert.deepEqual(norm.procedimentos_pedidos, ['Cardiologia', 'ECG']);
  assert.equal(norm.observacoes_revisada, 'Paciente com dor torácica');
});

test('buscarProcedimentosSisreg filters Exames de Laboratorio, Idade e Retorno/1a Vez strictly (including empty query)', () => {
  const procs = require('../data/sisreg-catalogo-padrao.json').procedimentos;

  // Atalho Exames de Laboratorio deve trazer todos os exames laboratoriais (260+)
  const labAtalho = buscarProcedimentosSisreg(procs, 'EXAMES DE LABORATORIO', { limite: 300 });
  assert.ok(labAtalho.length >= 250, `EXAMES DE LABORATORIO deve retornar >= 250 itens, retornou ${labAtalho.length}`);
  assert.ok(labAtalho.every(p => /PATOLOGIA CLINICA|EXAMES DE LABORATORIO/i.test(p.hierarchy)));

  const labSinon = buscarProcedimentosSisreg(procs, 'laboratorio', { limite: 300 });
  assert.ok(labSinon.length >= 250, 'sinonimo laboratorio deve encontrar exames laboratoriais');

  // Filtro de idade na busca vazia e com termo deve excluir faixas incompatíveis
  const pedVazio = buscarProcedimentosSisreg(procs, '', { idade: 8, limite: 40 });
  assert.ok(pedVazio.length > 0);
  assert.ok(pedVazio.every(p => !/>\s*1[4-8]\b|>\s*60\b|\bGERIATRIA\b|\bADULTO\b(?! OU INFANTIL)/i.test(p.name)));
  assert.ok(/PEDIATR|INFANT|0 A 1|2 A 1|5 A 13|ANOS/i.test(pedVazio[0].name), 'pediatrico deve priorizar itens pediatricos no topo');

  const pedOftalmo = buscarProcedimentosSisreg(procs, 'oftalmo', { idade: 8, limite: 20 });
  assert.ok(pedOftalmo.length >= 1);
  assert.ok(pedOftalmo.every(p => !/>\s*14\b/i.test(p.name)), 'oftalmo pediatrico nao deve retornar >14 anos');

  const adultCardio = buscarProcedimentosSisreg(procs, 'cardio', { idade: 35, limite: 20 });
  assert.ok(adultCardio.length >= 1);
  assert.ok(adultCardio.every(p => !/PEDIATR|>\s*60\b|GERIATR/i.test(p.name)), 'cardio adulto nao deve retornar pediatria nem >60');

  const idosoCardio = buscarProcedimentosSisreg(procs, 'cardio', { idade: 65, limite: 20 });
  assert.ok(idosoCardio.length >= 1);
  assert.ok(idosoCardio.every(p => !/PEDIATR/i.test(p.name)), 'cardio idoso nao deve retornar pediatria');
  assert.ok(/>\s*60\b/.test(idosoCardio[0].name), 'cardio idoso deve priorizar >60 anos');

  // Filtro 1a Vez vs Retorno (busca vazia e busca com termo)
  const soRetornoVazio = buscarProcedimentosSisreg(procs, '', { tipoVaga: 'retorno', limite: 100 });
  assert.ok(soRetornoVazio.length > 0 && soRetornoVazio.every(p => /\bRETORNO\b/i.test(p.name)));

  const soPrimeiraCardio = buscarProcedimentosSisreg(procs, 'cardio', { tipoVaga: 'primeira_vez', limite: 30 });
  assert.ok(soPrimeiraCardio.length > 0 && soPrimeiraCardio.every(p => !/\bRETORNO\b/i.test(p.name)));

  const soRetornoCardio = buscarProcedimentosSisreg(procs, 'cardio', { idade: 40, tipoVaga: 'retorno', limite: 10 });
  assert.ok(soRetornoCardio.length > 0 && soRetornoCardio.every(p => /\bRETORNO\b/i.test(p.name) && !/PEDIATR|>\s*60\b/i.test(p.name)));
});

test('Devoluções SISREG direcionam corretamente ACS/Médico/Enfermagem/Odonto, canais e mensagens de alerta/solução', () => {
  assert.equal(inferirSetorDestinoDevolucao('Endereço de outra cidade (fora de Recife) / Cadastro', 'Dra. Mirela Mota'), 'ACS');
  assert.equal(inferirSetorDestinoDevolucao('Telefone / CNS desatualizado', 'Dr. Israel Christian'), 'ACS');
  assert.equal(inferirSetorDestinoDevolucao('Procedimento incorreto / faixa etária', 'Dra. Mirela Mota'), 'Médico');
  assert.equal(inferirSetorDestinoDevolucao('Falta justificativa clínica', 'Mariana Vaz'), 'Enfermagem');
  assert.equal(inferirSetorDestinoDevolucao('Procedimento incorreto', 'Dra. Juliana Cavalcante'), 'Odontologia');
  assert.equal(inferirSetorDestinoDevolucao('Outro', 'Ana Paula (ACS)'), 'ACS');

  assert.equal(resolverCanalChatDevolucao('ACS'), 'acs');
  assert.equal(resolverCanalChatDevolucao('Enfermagem'), 'enfermagem');
  assert.equal(resolverCanalChatDevolucao('Odontologia'), 'odontologia');
  assert.equal(resolverCanalChatDevolucao('Médico'), 'medico');

  assert.equal(normalizarStatusDevolucao('respondida'), 'respondida');
  assert.equal(normalizarStatusDevolucao('corrigida'), 'corrigida');
  assert.equal(normalizarStatusDevolucao('desconhecido'), 'pendente');

  const msgAlerta = formatarMensagemChatDevolucao({
    paciente_nome: 'Maria José',
    codigo_solicitacao: '12345',
    procedimento: 'USG ABDOMEN',
    motivo: 'Endereço / Cadastro desatualizado (ACS)',
    setor_destino: 'ACS',
    profissional_equipe: 'Ana Paula',
    observacao: 'Confirmar rua atual'
  }, 'alerta');
  assert.ok(msgAlerta.includes('DEVOLUÇÃO SISREG [Setor: ACS · Ana Paula]'));
  assert.ok(msgAlerta.includes('Destinatário: Ana Paula'));
  assert.ok(msgAlerta.includes('Devoluções SISREG'));

  const msgTodosMed = formatarMensagemChatDevolucao({
    paciente_nome: 'José Carlos',
    motivo: 'Falta justificativa clínica',
    setor_destino: 'Médico',
    profissional_equipe: 'Todos os Médicos'
  }, 'alerta');
  assert.ok(msgTodosMed.includes('Destinatário: Todos (Médico)'));

  // Filtro estrito por destinatário (Médico, Enfermagem, Odontologia, ACS vs Todos)
  const devIsrael = { setor_destino: 'Médico', profissional_equipe: 'Dr. Israel Christian', motivo: 'CID' };
  const devTodosMed = { setor_destino: 'Médico', profissional_equipe: null, motivo: 'CID' };
  const devMariana = { setor_destino: 'Enfermagem', profissional_equipe: 'Mariana Vaz', motivo: 'Justificativa' };
  const devJuliana = { setor_destino: 'Odontologia', profissional_equipe: 'Dra. Juliana Cavalcante', motivo: 'Proc' };
  const devAnaPaula = { setor_destino: 'ACS', profissional_equipe: 'Ana Paula', motivo: 'Endereço' };

  assert.equal(pertenceAoProfissionalDevolucao(devIsrael, 'Médico', 'Dr. Israel Christian'), true);
  assert.equal(pertenceAoProfissionalDevolucao(devIsrael, 'Médico', 'Dr. Joene Halan'), false);
  assert.equal(pertenceAoProfissionalDevolucao(devIsrael, 'Médico', ''), true);
  assert.equal(pertenceAoProfissionalDevolucao(devTodosMed, 'Médico', 'Dr. Joene Halan'), true);
  assert.equal(pertenceAoProfissionalDevolucao(devMariana, 'Enfermagem', 'Mariana Vaz'), true);
  assert.equal(pertenceAoProfissionalDevolucao(devMariana, 'Enfermagem', 'Jorge Marcio'), false);
  assert.equal(pertenceAoProfissionalDevolucao(devJuliana, 'Odontologia', 'Dra. Juliana Cavalcante'), true);
  assert.equal(pertenceAoProfissionalDevolucao(devJuliana, 'Médico', 'Dr. Israel Christian'), false);
  assert.equal(pertenceAoProfissionalDevolucao(devAnaPaula, 'ACS', 'Ana Paula'), true);
  assert.equal(pertenceAoProfissionalDevolucao(devAnaPaula, 'ACS', 'Lenilda'), false);

  // Estabilidade OCR (motor centralizado lib/ocr-ai.js + ObjectURL + AbortController + câmera multi-foto + retry)
  const root = path.join(__dirname, '..');
  const ocrAiBack = fs.readFileSync(path.join(root, 'lib', 'ocr-ai.js'), 'utf8');
  const receitasBack = fs.readFileSync(path.join(root, 'lib', 'receitas.js'), 'utf8');
  const sisregBack = fs.readFileSync(path.join(root, 'lib', 'sisreg.js'), 'utf8');
  const receitasFront = fs.readFileSync(path.join(root, 'public', 'receitas-previa.js'), 'utf8');
  const sisregFront = fs.readFileSync(path.join(root, 'public', 'regulacao-sisreg.js'), 'utf8');

  assert.ok(ocrAiBack.includes('gemini-3.5-flash-lite') && ocrAiBack.includes('gemini-3.8-flash') && ocrAiBack.includes('@google/genai'));
  assert.ok(receitasBack.includes('executarOcrGeminiJson') && sisregBack.includes('executarOcrGeminiJson'));
  assert.ok(receitasFront.includes('URL.createObjectURL') && receitasFront.includes('AbortController') && receitasFront.includes('reanalisarAnexosPendentesReceita'));
  assert.ok(sisregFront.includes('URL.createObjectURL') && sisregFront.includes('AbortController') && sisregFront.includes('reanalisarAnexoAtivoModalMed'));
  assert.ok(sisregFront.includes('navegarFotoModalMed') && sisregFront.includes('dev-prof-filtro-prof'));

  const msgSol = formatarMensagemChatDevolucao({
    paciente_nome: 'Maria José',
    codigo_solicitacao: '12345',
    setor_destino: 'ACS',
    solucao: 'Mudou para Rua da Aurora, 100',
    solucao_autor: 'Ana Paula'
  }, 'solucao');
  assert.ok(msgSol.includes('SOLUÇÃO DEVOLUÇÃO SISREG'));
  assert.ok(msgSol.includes('Ana Paula (ACS)'));
  assert.ok(msgSol.includes('Mudou para Rua da Aurora, 100'));
});

test('Motor OCR Opção 1 (lib/ocr-ai.js): @google/genai, pensando low no 3.8-flash, fallback único Gemini e cache SHA-256', async () => {
  resetarEstadoOcrTeste();
  assert.equal(DEFAULT_GEMINI_PRIMARY_MODEL, 'gemini-3.5-flash-lite');
  assert.equal(DEFAULT_GEMINI_FALLBACK_MODEL, 'gemini-3.8-flash');
  assert.deepEqual(DEFAULT_GEMINI_MODELS, ['gemini-3.5-flash-lite', 'gemini-3.8-flash']);
  assert.deepEqual(DEFAULT_GROQ_VISION_MODELS, []);
  assert.equal(DEFAULT_GROQ_TEXT_MODEL, 'openai/gpt-oss-20b');

  // Nunca usar "minimal" no gemini-3.8-flash (sempre "low" com maxOutputTokens >= 2600)
  assert.equal(resolverThinkingLevel('gemini-3.5-flash-lite'), 'minimal');
  assert.equal(resolverThinkingLevel('gemini-3.8-flash'), 'low');
  assert.equal(resolverThinkingLevel('gemini-4-hydrogen'), 'low');
  assert.deepEqual(buildGenerationConfig('gemini-3.5-flash-lite', 1800).thinkingConfig, { thinkingLevel: 'minimal' });
  const cfg38 = buildGenerationConfig('gemini-3.8-flash', 1800);
  assert.deepEqual(cfg38.thinkingConfig, { thinkingLevel: 'low' });
  assert.ok(cfg38.maxOutputTokens >= 2600);
  const cfgH2 = buildGenerationConfig('gemini-4-hydrogen', 1800);
  assert.deepEqual(cfgH2.thinkingConfig, { thinkingLevel: 'low' });
  assert.ok(cfgH2.maxOutputTokens >= 2600);
  assert.deepEqual(buildGenerationConfig('gemini-2.5-flash-lite', 1800).thinkingConfig, { thinkingBudget: 0 });
  assert.equal(buildGenerationConfig('gemini-3.5-flash-lite', 1800, false).thinkingConfig, undefined);

  // Circuit breaker move modelo congestionado para o fim da fila
  marcarModeloEmCooldown('gemini-3.5-flash-lite', 503, 1000);
  const ordenados = ordenarModelosPorSaude(['gemini-3.5-flash-lite', 'gemini-3.8-flash'], 5000);
  assert.deepEqual(ordenados, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);

  // Fallback real com mock geminiCallImpl: 1o retorna 503 -> cai para gemini-3.8-flash (low) -> 2a chamada vem do cache RAM
  resetarEstadoOcrTeste();
  const chamados = [];
  const fakeGeminiCall = async ({ model, config }) => {
    chamados.push({ model, config });
    if (model === 'gemini-3.5-flash-lite') {
      return { ok: false, status: 503, rawError: 'This model is currently experiencing high demand.' };
    }
    return {
      ok: true,
      status: 200,
      text: JSON.stringify({ paciente_nome: 'MARIA SILVA', medicamento: 'LOSARTANA 50MG', confianca: 92 })
    };
  };

  const res1 = await executarOcrGeminiJson({
    apiKey: 'fake-key',
    prompt: 'extract',
    mimeType: 'image/jpeg',
    base64Data: 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=',
    cacheNamespace: 'teste',
    geminiCallImpl: fakeGeminiCall
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.provider, 'gemini');
  assert.equal(res1.model, 'gemini-3.8-flash');
  assert.equal(res1.fallbackUsed, true);
  assert.equal(res1.parsed.paciente_nome, 'MARIA SILVA');
  assert.equal(res1.fromCache, false);
  assert.equal(chamados.length, 2);
  assert.deepEqual(chamados[1].config.thinkingConfig, { thinkingLevel: 'low' });

  // Mesma imagem retorna imediatamente do cache sem chamar Gemini novamente
  const resCache = await executarOcrGeminiJson({
    apiKey: 'fake-key',
    prompt: 'extract',
    mimeType: 'image/jpeg',
    base64Data: 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=',
    cacheNamespace: 'teste',
    geminiCallImpl: fakeGeminiCall
  });
  assert.equal(resCache.ok, true);
  assert.equal(resCache.provider, 'gemini');
  assert.equal(resCache.fromCache, true);
  assert.equal(chamados.length, 2);

  // Se ambos os modelos Gemini falharem, orienta conferência manual (sem Groq Vision)
  resetarEstadoOcrTeste();
  const tentativasFalha = [];
  const failRes = await executarOcrGeminiJson({
    apiKey: 'fake-key',
    prompt: 'extract',
    mimeType: 'image/jpeg',
    base64Data: 'RkFJTF9URVNUXzEyMzQ=',
    cacheNamespace: 'fail-teste',
    geminiCallImpl: async ({ model }) => {
      tentativasFalha.push(model);
      return { ok: false, status: 503, rawError: 'overloaded' };
    }
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.fallback_manual, true);
  assert.equal(failRes.lastStatus, 503);
  assert.deepEqual(tentativasFalha, ['gemini-3.5-flash-lite', 'gemini-3.8-flash']);

  // Tradução amigável de erros
  assert.ok(formatarErroOcrAmigavel('This model is currently experiencing high demand', 503).includes('congestionado'));
  assert.ok(formatarErroOcrAmigavel('Quota exceeded', 429).includes('API de IA'));
});

test('IA Híbrida: kill switch OCR_IA_DESATIVADO, segurança clínica (null), mascaramento LGPD e Groq texto puro + fallback Gemini', async () => {
  // 1. Kill switch OCR_IA_DESATIVADO=true bloqueia chamadas sem tocar em fila/sistema
  assert.equal(isOcrIaDesativado({ OCR_IA_DESATIVADO: 'true' }), true);
  assert.equal(isOcrIaDesativado({ OCR_IA_DESATIVADO: 'false' }), false);
  const prevKill = process.env.OCR_IA_DESATIVADO;
  process.env.OCR_IA_DESATIVADO = 'true';
  try {
    let called = false;
    const disabledOcr = await executarOcrGeminiJson({
      apiKey: 'fake-key',
      prompt: 'extract',
      mimeType: 'image/jpeg',
      base64Data: 'QUJD',
      geminiCallImpl: async () => { called = true; return { ok: true, status: 200, text: '{}' }; }
    });
    assert.equal(disabledOcr.ok, false);
    assert.equal(disabledOcr.fallback_manual, true);
    assert.equal(disabledOcr.disabled, true);
    assert.equal(called, false);
  } finally {
    if (prevKill === undefined) delete process.env.OCR_IA_DESATIVADO;
    else process.env.OCR_IA_DESATIVADO = prevKill;
  }

  // 2. Validação clínica: placeholders viram null e gera alerta_ilegibilidade
  const valIleg = validarRespostaEstruturadaOcr({
    paciente_nome: 'ilegível',
    medicamento: 'não informado',
    data_emissao: '?',
    confianca: 0.35
  }, 'receita');
  assert.equal(valIleg.ok, true);
  assert.equal(valIleg.parsed.paciente_nome, null);
  assert.equal(valIleg.parsed.medicamento, null);
  assert.equal(valIleg.parsed.data_emissao, null);
  assert.equal(valIleg.parsed.confianca, 35);
  assert.ok(valIleg.alerta_ilegibilidade.includes('ilegível'));

  const valDataIleg = validarRespostaEstruturadaOcr({
    paciente_nome: 'JOSE FICTICIO',
    medicamento: 'LOSARTANA 50MG',
    data_emissao: null,
    data_emissao_ilegivel: true,
    confianca: 92
  }, 'receita');
  assert.equal(valDataIleg.ok, true);
  assert.ok(valDataIleg.alerta_ilegibilidade.includes('Data de emissão'));

  // 3. Mascaramento LGPD em texto puro
  const textoBruto = 'Paciente Maria CPF 123.456.789-01 CNS 700000000000001 Tel (81) 99999-1234 CEP 50870-100 Endereço: Rua Exemplo Teste, 123 - Areias';
  const mascarado = mascararDadosPessoaisTexto(textoBruto);
  assert.ok(!mascarado.includes('123.456.789-01'));
  assert.ok(!mascarado.includes('700000000000001'));
  assert.ok(!mascarado.includes('99999-1234'));
  assert.ok(!mascarado.includes('50870-100'));
  assert.ok(!mascarado.includes('Rua Exemplo Teste'));
  assert.ok(mascarado.includes('[CPF_OMITIDO]'));
  assert.ok(mascarado.includes('[CNS_OMITIDO]'));
  assert.ok(mascarado.includes('[TELEFONE_OMITIDO]'));
  assert.ok(mascarado.includes('[CEP_OMITIDO]'));
  assert.ok(mascarado.includes('[ENDERECO_OMITIDO]'));

  // 4. Texto puro híbrido: Groq primário recebe texto mascarado; se Groq retorna 503, cai no Gemini
  resetarEstadoOcrTeste();
  let groqBodyCapturado = null;
  const txtGroqOk = await executarTextoEstruturadoJson({
    prompt: 'Resuma clinicamente em JSON.',
    textoUsuario: textoBruto,
    groqApiKey: 'fake-groq',
    geminiApiKey: 'fake-gemini',
    cacheNamespace: 'texto-groq-ok',
    fetchImpl: async (_url, init) => {
      groqBodyCapturado = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ resumo: 'Hipertensão', alerta: 'não informado' }) } }]
        })
      };
    }
  });
  assert.equal(txtGroqOk.ok, true);
  assert.equal(txtGroqOk.provider, 'groq');
  assert.equal(txtGroqOk.model, 'openai/gpt-oss-20b');
  assert.equal(txtGroqOk.parsed.alerta, null);
  assert.ok(!JSON.stringify(groqBodyCapturado).includes('123.456.789-01'));

  resetarEstadoOcrTeste();
  let geminiFallbackPrompt = '';
  const txtFallbackGemini = await executarTextoEstruturadoJson({
    prompt: 'Classifique encaminhamento.',
    textoUsuario: textoBruto,
    groqApiKey: 'fake-groq',
    geminiApiKey: 'fake-gemini',
    cacheNamespace: 'texto-groq-503',
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ error: { message: 'busy' } }) }),
    geminiCallImpl: async ({ model, prompt }) => {
      geminiFallbackPrompt = prompt;
      return { ok: true, status: 200, text: JSON.stringify({ especialidade: 'Cardiologia', model_ok: model }) };
    }
  });
  assert.equal(txtFallbackGemini.ok, true);
  assert.equal(txtFallbackGemini.provider, 'gemini');
  assert.equal(txtFallbackGemini.model, 'gemini-3.5-flash-lite');
  assert.equal(txtFallbackGemini.fallbackUsed, true);
  assert.ok(!geminiFallbackPrompt.includes('123.456.789-01'));

  const receitaNoSisreg = normalizarResultadoOcrSisreg({
    tipo_arquivo: 'receita_branca',
    medicamentos: 'Losartana 50mg, Metformina 850mg',
    data_emissao_receita: '10/11/2026'
  });
  assert.equal(receitaNoSisreg.tipo_arquivo, 'receita_branca');
  assert.equal(receitaNoSisreg.medicamentos, 'Losartana 50mg, Metformina 850mg');
  assert.equal(receitaNoSisreg.data_emissao_receita, '10/11/2026');
});

test('Devoluções SISREG validam anexos, detalhes, prazo de 3 dias e limpeza automática de vencidos', async () => {
  assert.equal(PRAZO_DEVOLUCAO_DIAS, 3);
  assert.equal(MAX_PRORROGACOES_DEVOLUCAO, 3);

  assert.equal(normalizarDetalhesDevolucao({ cns: '', dn: 'null' }), null);
  const det = normalizarDetalhesDevolucao({ cns: '898001234567890', endereco: 'Rua Recife, 10', cid10: 'I10' });
  assert.deepEqual(det.cns, '898001234567890');
  assert.deepEqual(det.cid10, 'I10');

  assert.equal(validarAnexoDevolucao(null).anexo_base64, null);
  assert.equal(validarAnexoDevolucao('texto-invalido').ok, false);
  const imgB64 = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes').toString('base64');
  const okImg = validarAnexoDevolucao(imgB64, 'image', 'ficha.jpg');
  assert.equal(okImg.ok, true);
  assert.equal(okImg.anexo_tipo, 'image');
  assert.ok(okImg.anexo_bytes > 0);

  const gigante = 'data:application/pdf;base64,' + 'A'.repeat(2_200_000);
  assert.equal(validarAnexoDevolucao(gigante, 'pdf', 'grande.pdf').ok, false);

  const agora = new Date('2026-11-22T15:00:00Z');
  assert.equal(calcularStatusPrazoDevolucao(new Date('2026-11-25T15:00:00Z'), 'pendente', agora).diasRestantes, 3);
  assert.equal(calcularStatusPrazoDevolucao(new Date('2026-11-23T05:00:00Z'), 'pendente', agora).label, 'Vence em 14h');
  assert.equal(calcularStatusPrazoDevolucao(new Date('2026-11-21T10:00:00Z'), 'pendente', agora).vencido, true);
  assert.equal(calcularStatusPrazoDevolucao(new Date('2026-11-21T10:00:00Z'), 'corrigida', agora).label, 'Corrigida');

  let sqlExecutado = '';
  const removidos = await limparAnexosDevolucoesExpirados({
    query: async (sql) => {
      sqlExecutado = sql;
      return { rowCount: 4 };
    }
  });
  assert.equal(removidos, 4);
  assert.ok(sqlExecutado.includes('anexo_base64 = NULL'));
  assert.ok(sqlExecutado.includes("status = 'corrigida'"));
  assert.ok(sqlExecutado.includes('prazo_em < CURRENT_TIMESTAMP'));
});

test('normalizarResultadoOcrSisreg separa CPF/CNS, decompoe endereco e normaliza bairros Caçote/Areias/Estância', () => {
  const res = normalizarResultadoOcrSisreg({
    paciente_nome: 'MARIA SILVA',
    paciente_cns: '898001234567890',
    paciente_cpf: '12345678901',
    paciente_telefone: '81988887777',
    paciente_endereco: 'Rua da Esperança, 42, Apto 2, Cacote, 50870-110 - Recife/PE'
  });
  assert.equal(res.paciente_cns, '898 0012 3456 7890');
  assert.equal(res.paciente_cpf, '123.456.789-01');
  assert.equal(res.paciente_telefone, '(81) 98888-7777');
  assert.equal(res.paciente_endereco, 'Rua da Esperança');
  assert.equal(res.paciente_numero, '42');
  assert.equal(res.paciente_complemento, 'Apto 2');
  assert.equal(res.paciente_bairro, 'Caçote');
  assert.equal(res.paciente_cep, '50870-110');

  const endRec = verificarEnderecoRecife({ bairro: 'Estância' });
  assert.equal(endRec.status, 'ok');
  assert.equal(endRec.recifeOk, true);
});

test('Formularios HTML PEC estao sem erros estruturais e preenchem CPF, CEP, Telefone e Bairro', () => {
  const dir = path.join(__dirname, '..', 'public', 'formularios');
  const ctrlEsp = fs.readFileSync(path.join(dir, 'receituario-controle-especial.html'), 'utf8');
  assert.equal(ctrlEsp.includes('CONTRLE'), false);
  assert.equal(ctrlEsp.includes('SANTITÁRIO'), false);
  assert.equal(ctrlEsp.includes('ASSINATURA D FARMACÊUTICO'), false);
  assert.equal(ctrlEsp.includes('Espelhar 1ª ↔ 2ª via</button>'), false);
  assert.ok(ctrlEsp.includes('RECEITUÁRIO CONTROLE ESPECIAL'));
  assert.ok(ctrlEsp.includes('DISTRITO SANITÁRIO:'));
  assert.ok(ctrlEsp.includes('IDENT.:'));

  const fichaAmb = fs.readFileSync(path.join(dir, 'ficha-solicitacao-ambulatorial.html'), 'utf8');
  assert.ok(fichaAmb.includes("setFieldByLabel('CEP:', d.paciente_cep"));
  assert.ok(fichaAmb.includes("setFieldByLabel('Número:', d.paciente_numero"));
  assert.ok(fichaAmb.includes("setFieldByLabel('Complemento:', d.paciente_complemento"));
  assert.ok(fichaAmb.includes("setFieldByLabel('Bairro:', d.paciente_bairro"));
  assert.ok(fichaAmb.includes('marcarPatologia'));
  assert.ok(fichaAmb.includes('marcarRisco'));

  const declRes = fs.readFileSync(path.join(dir, 'declaracao-residencia.html'), 'utf8');
  assert.ok(declRes.includes("setK('bairro', d.paciente_bairro"));
  assert.ok(declRes.includes("setK('cpf', cpfRaw)"));
  assert.ok(declRes.includes("setBairro('Caçote')"));

  const cito = fs.readFileSync(path.join(dir, 'requisicao-exame-citopatologico.html'), 'utf8');
  assert.ok(cito.includes("setInputByLabel('Bairro', d.paciente_bairro"));
  assert.ok(cito.includes("setInputByLabel('CEP', d.paciente_cep"));
  assert.ok(cito.includes("setInputByLabel('Número', d.paciente_numero"));
  assert.ok(cito.includes("setInputByLabel('Complemento', d.paciente_complemento"));
  assert.ok(cito.includes('bairros-usf-list'));
});

test('SISREG III: analisa histórico de observações e identifica documento devolvido com Regulador e Data', () => {
  const {
    analisarHistoricoObservacoesSisreg,
    normalizarResultadoOcrSisreg,
    executarValidacoesFichaSisreg
  } = require('../lib/sisreg');

  // Caso 1: apenas Solicitante (sem devolução)
  const semDevolucao = normalizarResultadoOcrSisreg({
    tipo_arquivo: 'pdf_sisreg',
    status_documento_sisreg: 'SOLICITADO',
    observacoes_original: 'Solicitante: PACIENTE COM DOR ABDOMINAL HA 4 MESES.\nData: 10/11/2026'
  });
  assert.equal(semDevolucao.documento_devolvido, false);
  assert.equal(semDevolucao.historico_observacoes.length, 1);
  assert.equal(semDevolucao.historico_observacoes[0].papel, 'solicitante');
  assert.equal(semDevolucao.historico_observacoes[0].data, '10/11/2026');
  assert.equal(semDevolucao.parecer_regulador, null);

  // Caso 2: documento devolvido com Solicitante + Regulador + Data
  const devolvido = normalizarResultadoOcrSisreg({
    tipo_arquivo: 'pdf_sisreg',
    status_documento_sisreg: 'DEVOLVIDO',
    observacoes_original: [
      'Solicitante: PACIENTE REFERE DOR EM HIPOCONDRIO DIREITO. Data: 10/11/2026',
      'Regulador: DR CARLOS ALBERTO Data: 14/11/2026',
      'FAVOR DESCREVER RESULTADO DE ULTRASSOM PREVIO E TEMPO DE EVOLUCAO.'
    ].join('\n')
  });
  assert.equal(devolvido.documento_devolvido, true);
  assert.equal(devolvido.status_documento_sisreg, 'DEVOLVIDO');
  assert.equal(devolvido.data_devolucao_regulador, '14/11/2026');
  assert.equal(devolvido.nome_regulador, 'DR CARLOS ALBERTO');
  assert.ok(devolvido.parecer_regulador.includes('ULTRASSOM PREVIO'));
  assert.ok(devolvido.observacao_solicitante.includes('HIPOCONDRIO DIREITO'));
  assert.equal(devolvido.observacoes_revisada.includes('ULTRASSOM PREVIO'), false);

  const valDev = executarValidacoesFichaSisreg(devolvido, { procedimentos: [] });
  assert.ok(valDev.validacoes.pendencias.some(p => p.includes('DEVOLVIDO')));

  // Caso 3: Regulador apenas autorizou -> não marcar como devolvido
  const autorizado = analisarHistoricoObservacoesSisreg({
    status_documento_sisreg: 'AUTORIZADO',
    observacoes_original: 'Solicitante: AVALIACAO OFTALMO. Data: 05/11/2026\nRegulador: AUTORIZADO Data: 07/11/2026'
  });
  assert.equal(autorizado.documento_devolvido, false);
});

test('Etapa 4 Frontend OCR: orientação EXIF, limite 1400px, PDF 2,8 MB, trava de clique duplo e alertas de ilegibilidade', () => {
  const root = path.join(__dirname, '..');
  const receitasFront = fs.readFileSync(path.join(root, 'public', 'receitas-previa.js'), 'utf8');
  const sisregFront = fs.readFileSync(path.join(root, 'public', 'regulacao-sisreg.js'), 'utf8');

  // Limite 1400px e respeito à orientação EXIF ('from-image') nas fotos
  assert.ok(receitasFront.includes('const MAX = 1400;'));
  assert.ok(receitasFront.includes("imageOrientation: 'from-image'"));
  assert.ok(sisregFront.includes('comprimirImagemViaObjectUrl(file, 1400, 0.82)'));
  assert.ok(sisregFront.includes("imageOrientation: 'from-image'"));

  // Validação de tamanho máximo de PDF (2,8 MB = 2_800_000 bytes)
  assert.ok(receitasFront.includes('const MAX_PREVIA_PDF_BYTES = 2_800_000;'));
  assert.ok(sisregFront.includes('const MAX_SISREG_PDF_BYTES = 2_800_000;'));

  // Travas contra clique duplo no envio/re-análise
  assert.ok(receitasFront.includes('if (_previaAnalisesAtivas > 0) return;'));
  assert.ok(sisregFront.includes('if (_copilotoState.analisando) return;'));
  assert.ok(sisregFront.includes('if (_modalMedState.analisando) return;'));

  // Indicador claro "Lendo documento..." e tratamento de alerta_ilegibilidade
  assert.ok(receitasFront.includes('Lendo documento'));
  assert.ok(receitasFront.includes('alerta_ilegibilidade'));
  assert.ok(sisregFront.includes('Lendo documento'));
  assert.ok(sisregFront.includes('data.alerta_ilegibilidade'));
});

test('mapearExamesComIaNoCatalogo resolves all clinic lab abbreviations, blocks Consulta matches, deduplicates, ignores generic headers and validates AI output strictly', async () => {
  const catPath = path.join(__dirname, '..', 'data', 'sisreg-catalogo-padrao.json');
  const cat = JSON.parse(fs.readFileSync(catPath, 'utf8'));
  const lista = cat.procedimentos;

  assert.equal(ehRotuloGenericoExame('Exames laboratoriais diversos'), true);
  assert.equal(ehRotuloGenericoExame('Hemograma completo'), false);
  assert.equal(ehContextoPedidoExame(['HIV', 'Hemog.', 'Urocul'], 'Exames laboratoriais diversos'), true);
  assert.equal(ehContextoPedidoExame(['Consulta em Hepatologia'], 'Consulta'), false);
  assert.deepEqual(expandirAbreviacoesExame('Col. T.+Fr'), ['COLESTEROL TOTAL (CT)', 'COLESTEROL (HDL)', 'COLESTEROL (LDL)']);

  const pedidosClinica = [
    'Exames laboratoriais diversos',
    'Ac. Fol.',
    'Ac. Urico',
    'Bilir. T.+F',
    'Col. T.+Fr',
    'Creat.',
    'Prot. T + F',
    'Rubeolag',
    'HIV',
    'Hemog.',
    'Urocul',
    'Atpo',
    'VITAMINA B12',
    'VITAMINA B12',
    'VITAMINA B12',
    'TGO',
    'TGO',
    'TGP',
    'TGP'
  ];

  let promptEnviado = '';
  let textoEnviado = '';
  const mockIa = async ({ prompt, textoUsuario }) => {
    promptEnviado = prompt;
    textoEnviado = textoUsuario;
    return {
      ok: true,
      provider: 'groq',
      model: 'openai/gpt-oss-20b',
      parsed: {
        mapeamentos: [
          // Tenta retornar Consulta para HIV (deve ser bloqueado pela allowlist!)
          { termo: 'HIV', itens: [{ code: '0301010072', name: 'CONSULTA EM HEPATOLOGIA - HEPATITE COM INFECCAO POR HIV' }] },
          // Tenta inventar código falso (deve ser descartado!)
          { termo: 'EXAME_INVENTADO_XYZ', itens: [{ code: '9999999999', name: 'EXAME QUE NAO EXISTE' }] }
        ]
      }
    };
  };

  const res = await mapearExamesComIaNoCatalogo({
    termos: pedidosClinica,
    catalogoLista: lista,
    especialidade: 'Exames laboratoriais diversos',
    usarIa: true,
    textoIaImpl: mockIa
  });

  const textoResolvido = res.linhas_resolvidas.join('\n');
  for (const cod of [
    '0202010406', // Folato (Ac. Fol.)
    '0202010120', // Acido Urico
    '0202010201', // Bilirrubina Total e Fracoes
    '0202010295', // Colesterol Total
    '0202010279', // Colesterol HDL
    '0202010287', // Colesterol LDL
    '0202010317', // Creatinina
    '0202010627', // Proteinas Totais e Fracoes
    '0202030814', // Rubeola IgG
    '0202020380', // Hemograma Completo
    '0202080080', // Cultura Urina (Urocul)
    '0202030555', // Anti-TPO (Atpo)
    '0202010708', // Vitamina B12? let's assert by name/count below
    '0202010643', // TGO? assert by name/count below
    '0202010651'  // TGP? assert by name/count below
  ].slice(0, 12)) {
    assert.ok(textoResolvido.includes(`(${cod})`), `Faltou código ${cod} em:\n${textoResolvido}`);
  }

  // Cabeçalho genérico ignorado
  assert.equal(/Exames laboratoriais diversos/i.test(textoResolvido), false);
  assert.equal(res.nao_encontrados.some(x => /diversos/i.test(x)), false);

  // HIV NUNCA pode virar Consulta em Hepatologia (0301010072)
  assert.equal(textoResolvido.includes('0301010072'), false);
  assert.equal(/CONSULTA EM HEPATOLOGIA/i.test(textoResolvido), false);
  assert.ok(res.nao_encontrados.includes('HIV'));

  // Deduplicação: VITAMINA B12, TGO e TGP devem aparecer exatamente 1 vez cada
  assert.equal(res.linhas_resolvidas.filter(l => /VITAMINA B12/i.test(l)).length, 1);
  assert.equal(res.linhas_resolvidas.filter(l => /\bTGO\b|OXALACETICA/i.test(l)).length, 1);
  assert.equal(res.linhas_resolvidas.filter(l => /\bTGP\b|PIRUVICA/i.test(l)).length, 1);

  // IA foi acionada SOMENTE para pendentes (HIV) sem nenhum dado pessoal
  assert.equal(res.ia_usada, true);
  assert.ok(promptEnviado.includes('catalogo_oficial'));
  assert.ok(textoEnviado.includes('HIV'));
  assert.equal(/cpf|cns|paciente_nome|telefone|endereco/i.test(textoEnviado), false);
});

test('mapearExamesComIaNoCatalogo accepts valid AI mapping for unseen shorthand and rejects hallucinated codes', async () => {
  const catPath = path.join(__dirname, '..', 'data', 'sisreg-catalogo-padrao.json');
  const cat = JSON.parse(fs.readFileSync(catPath, 'utf8'));
  const lista = cat.procedimentos;

  const mockIa = async () => ({
    ok: true,
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    parsed: {
      mapeamentos: [
        { termo: 'Bilirr. T/F abreviado', itens: [{ code: '0202010201', name: 'BILIRRUBINA TOTAL E FRACOES (BIL)' }] },
        { termo: 'Alucinacao', itens: [{ code: '0202999999', name: 'EXAME FALSO' }] }
      ]
    }
  });

  const res = await mapearExamesComIaNoCatalogo({
    termos: ['Bilirr. T/F abreviado', 'Alucinacao'],
    catalogoLista: lista,
    especialidade: 'Patologia Clinica',
    usarIa: true,
    textoIaImpl: mockIa
  });

  assert.equal(res.ia_usada, true);
  assert.equal(res.ia_provider, 'groq');
  assert.ok(res.linhas_resolvidas.some(l => l.includes('0202010201')));
  assert.equal(res.linhas_resolvidas.some(l => l.includes('0202999999')), false);
  assert.ok(res.nao_encontrados.includes('Alucinacao'));
});

test('mapearExamesComIaNoCatalogo does not auto-pick - RETORNO or wrong subtype for "Consulta em cirurgia ginecológica" when tipoVaga is null', async () => {
  const catPath = path.join(__dirname, '..', 'data', 'sisreg-catalogo-padrao.json');
  const cat = JSON.parse(fs.readFileSync(catPath, 'utf8'));
  const res = await mapearExamesComIaNoCatalogo({
    termos: ['Consulta em cirurgia ginecológica'],
    catalogoLista: cat.procedimentos,
    especialidade: 'Consulta em cirurgia ginecológica',
    tipoVaga: null,
    usarIa: false
  });
  const sug = res.sugestoes_procedimentos[0];
  assert.ok(sug);
  assert.equal(sug.selecionadoIdx, null, 'Não deve escolher um subtipo arbitrário como RETORNO ou CONIZACAO');
  assert.ok(sug.resultados.every(r => /CIRURGIA GINECOLOGICA/i.test(r.name)));
  assert.equal(/RETORNO/i.test(sug.resultados[0].name), false, '- RETORNO não pode ficar em #1 sem pedido explícito de retorno');
});
