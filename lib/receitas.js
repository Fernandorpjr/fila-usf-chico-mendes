// Módulo de Prévia de Receitas (Hiperdia & Renovação de Receita) — Integrado à Fila USF Chico Mendes
const { checkRateLimit, getClientIp } = require('./seguranca');
const { executarOcrGeminiJson, isOcrIaDesativado } = require('./ocr-ai');
const {
  normText,
  parseDataBR,
  getDataHojeRecifeBR,
  calcularDataVencimento,
  adicionarDiasDataBR,
  compararDataBR,
  diferencaDiasBR,
  calcularDiasDecorridos,
  calcularDiasRestantes,
  classificarUrgencia,
  normalizarTipoReceita,
  parsePosologiaTurnos,
  extrairDoseDiariaDeTrecho,
  parseQuantidadeFracionada,
  detectarUsoContinuo,
  extrairDuracaoDiasTexto,
  normalizarEventosItem,
  normalizarItensMedicamentos,
  calcularEstadoMedicamento,
  avaliarReceitaUnificada
} = require('../public/receitas-calculo');

const MEDICAMENTOS_PADRAO = {
  losartana: { nome: 'Losartana', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  hidroclorotiazida: { nome: 'Hidroclorotiazida', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  captopril: { nome: 'Captopril', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  enalapril: { nome: 'Enalapril', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  anlodipino: { nome: 'Anlodipino', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  nifedipino: { nome: 'Nifedipino', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  atenolol: { nome: 'Atenolol', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  propranolol: { nome: 'Propranolol', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  metildopa: { nome: 'Metildopa', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  espironolactona: { nome: 'Espironolactona', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  furosemida: { nome: 'Furosemida', pode_enfermeiro: true, categoria: 'anti-hipertensivo/diurético' },
  verapamil: { nome: 'Verapamil', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  carvedilol: { nome: 'Carvedilol', pode_enfermeiro: true, categoria: 'anti-hipertensivo' },
  metformina: { nome: 'Metformina', pode_enfermeiro: true, categoria: 'hipoglicemiante' },
  glibenclamida: { nome: 'Glibenclamida', pode_enfermeiro: true, categoria: 'hipoglicemiante' },
  gliclazida: { nome: 'Gliclazida', pode_enfermeiro: true, categoria: 'hipoglicemiante' },
  'insulina nph': { nome: 'Insulina NPH', pode_enfermeiro: true, categoria: 'hipoglicemiante' },
  'insulina regular': { nome: 'Insulina Regular', pode_enfermeiro: true, categoria: 'hipoglicemiante' },
  albendazol: { nome: 'Albendazol', pode_enfermeiro: true, categoria: 'antiparasitário' },
  mebendazol: { nome: 'Mebendazol', pode_enfermeiro: true, categoria: 'antiparasitário' },
  metronidazol: { nome: 'Metronidazol', pode_enfermeiro: true, categoria: 'antiparasitário' },
  permetrina: { nome: 'Permetrina', pode_enfermeiro: true, categoria: 'escabiose' },
  ivermectina: { nome: 'Ivermectina', pode_enfermeiro: true, categoria: 'escabiose' },
  'acido folico': { nome: 'Ácido Fólico', pode_enfermeiro: true, categoria: 'pré-natal' },
  'sulfato ferroso': { nome: 'Sulfato Ferroso', pode_enfermeiro: true, categoria: 'pré-natal' },
  'carbonato de calcio': { nome: 'Carbonato de Cálcio', pode_enfermeiro: true, categoria: 'pré-natal' },
  nistatina: { nome: 'Nistatina', pode_enfermeiro: true, categoria: 'antifúngico' },
  miconazol: { nome: 'Miconazol', pode_enfermeiro: true, categoria: 'antifúngico' },
  fluconazol: { nome: 'Fluconazol', pode_enfermeiro: true, categoria: 'antifúngico' },
  cetoconazol: { nome: 'Cetoconazol', pode_enfermeiro: true, categoria: 'antifúngico' },
  levonorgestrel: { nome: 'Levonorgestrel', pode_enfermeiro: true, categoria: 'contraceptivo' },
  noretisterona: { nome: 'Noretisterona', pode_enfermeiro: true, categoria: 'contraceptivo' },
  paracetamol: { nome: 'Paracetamol', pode_enfermeiro: true, categoria: 'analgésico' },
  dipirona: { nome: 'Dipirona', pode_enfermeiro: true, categoria: 'analgésico' },
  ibuprofeno: { nome: 'Ibuprofeno', pode_enfermeiro: true, categoria: 'analgésico' },
  'benzilpenicilina benzatina': { nome: 'Benzilpenicilina Benzatina', pode_enfermeiro: true, categoria: 'IST' },
  dolutegravir: { nome: 'Dolutegravir', pode_enfermeiro: true, categoria: 'HIV' },
  sinvastatina: { nome: 'Sinvastatina', pode_enfermeiro: false, categoria: 'cardiovascular' },
  atorvastatina: { nome: 'Atorvastatina', pode_enfermeiro: false, categoria: 'cardiovascular' },
  aas: { nome: 'AAS (Ácido Acetilsalicílico)', pode_enfermeiro: false, categoria: 'cardiovascular' },
  'acido acetilsalicilico': { nome: 'AAS (Ácido Acetilsalicílico)', pode_enfermeiro: false, categoria: 'cardiovascular' },
  levotiroxina: { nome: 'Levotiroxina', pode_enfermeiro: false, categoria: 'endócrino' },
  omeprazol: { nome: 'Omeprazol', pode_enfermeiro: false, categoria: 'gastro' },
  varfarina: { nome: 'Varfarina', pode_enfermeiro: false, categoria: 'anticoagulante' },
  alopurinol: { nome: 'Alopurinol', pode_enfermeiro: false, categoria: 'outros' },
  fluoxetina: { nome: 'Fluoxetina', pode_enfermeiro: false, categoria: 'saúde mental' },
  sertralina: { nome: 'Sertralina', pode_enfermeiro: false, categoria: 'saúde mental' },
  amitriptilina: { nome: 'Amitriptilina', pode_enfermeiro: false, categoria: 'saúde mental' },
  salbutamol: { nome: 'Salbutamol', pode_enfermeiro: false, categoria: 'respiratório' },
  beclometasona: { nome: 'Beclometasona', pode_enfermeiro: false, categoria: 'respiratório' },
  clonazepam: { nome: 'Clonazepam', pode_enfermeiro: false, categoria: 'benzodiazepínico' },
  diazepam: { nome: 'Diazepam', pode_enfermeiro: false, categoria: 'benzodiazepínico' },
  fenobarbital: { nome: 'Fenobarbital', pode_enfermeiro: false, categoria: 'anticonvulsivante' },
  carbamazepina: { nome: 'Carbamazepina', pode_enfermeiro: false, categoria: 'anticonvulsivante' },
  metilfenidato: { nome: 'Metilfenidato', pode_enfermeiro: false, categoria: 'psicoestimulante' },
  haloperidol: { nome: 'Haloperidol', pode_enfermeiro: false, categoria: 'antipsicótico' },
  risperidona: { nome: 'Risperidona', pode_enfermeiro: false, categoria: 'antipsicótico' },
  tramadol: { nome: 'Tramadol', pode_enfermeiro: false, categoria: 'analgésico opioide' },
  codeina: { nome: 'Codeína', pode_enfermeiro: false, categoria: 'analgésico opioide' },
  clortalidona: { nome: 'Clortalidona', pode_enfermeiro: false, categoria: 'anti-hipertensivo' },
  hidralazina: { nome: 'Hidralazona/Hidralazina', pode_enfermeiro: false, categoria: 'anti-hipertensivo' },
  valsartana: { nome: 'Valsartana', pode_enfermeiro: false, categoria: 'anti-hipertensivo' },
  olmesartana: { nome: 'Olmesartana', pode_enfermeiro: false, categoria: 'anti-hipertensivo' },
  ramipril: { nome: 'Ramipril', pode_enfermeiro: false, categoria: 'anti-hipertensivo' },
  metoprolol: { nome: 'Metoprolol', pode_enfermeiro: false, categoria: 'anti-hipertensivo' },
  bisoprolol: { nome: 'Bisoprolol', pode_enfermeiro: false, categoria: 'anti-hipertensivo' },
  indapamida: { nome: 'Indapamida', pode_enfermeiro: false, categoria: 'anti-hipertensivo' },
  clonidina: { nome: 'Clonidina', pode_enfermeiro: false, categoria: 'anti-hipertensivo' },
  glimepirida: { nome: 'Glimepirida', pode_enfermeiro: false, categoria: 'hipoglicemiante' },
  dapagliflozina: { nome: 'Dapagliflozina', pode_enfermeiro: false, categoria: 'hipoglicemiante' },
  empagliflozina: { nome: 'Empagliflozina', pode_enfermeiro: false, categoria: 'hipoglicemiante' },
  vildagliptina: { nome: 'Vildagliptina', pode_enfermeiro: false, categoria: 'hipoglicemiante' },
  sitagliptina: { nome: 'Sitagliptina', pode_enfermeiro: false, categoria: 'hipoglicemiante' },
  'insulina glargina': { nome: 'Insulina Glargina', pode_enfermeiro: false, categoria: 'hipoglicemiante' },
  'insulina aspart': { nome: 'Insulina Aspart', pode_enfermeiro: false, categoria: 'hipoglicemiante' },
  'insulina lispro': { nome: 'Insulina Lispro', pode_enfermeiro: false, categoria: 'hipoglicemiante' },
  rosuvastatina: { nome: 'Rosuvastatina', pode_enfermeiro: false, categoria: 'cardiovascular' },
  clopidogrel: { nome: 'Clopidogrel', pode_enfermeiro: false, categoria: 'cardiovascular' },
  medroxiprogesterona: { nome: 'Medroxiprogesterona', pode_enfermeiro: false, categoria: 'contraceptivo' },
  etinilestradiol: { nome: 'Etinilestradiol', pode_enfermeiro: false, categoria: 'contraceptivo' },
  'vitamina d': { nome: 'Vitamina D', pode_enfermeiro: false, categoria: 'prevencao' },
  colecalciferol: { nome: 'Colecalciferol', pode_enfermeiro: false, categoria: 'prevencao' },
  tenofovir: { nome: 'Tenofovir', pode_enfermeiro: false, categoria: 'prevencao' },
  emtricitabina: { nome: 'Emtricitabina', pode_enfermeiro: false, categoria: 'prevencao' }
};

function calcularDuracaoComprimidos(itensPosologia, textoPosologia = '') {
  const av = avaliarReceitaUnificada({
    tipo_receita: 'comum',
    texto_posologia: textoPosologia,
    itens_medicamentos: Array.isArray(itensPosologia) ? itensPosologia : null
  });
  const comDias = (av.itens_avaliados || []).filter(it => Number(it.dias_validade_total) > 0);
  if (comDias.length === 0) return null;
  comDias.sort((a, b) => a.dias_validade_total - b.dias_validade_total);
  const p = comDias[0];
  return {
    dias: p.dias_validade_total,
    quantidade_total: p.quantidade_total || null,
    dose_diaria: p.doses_por_dia || null,
    medicamento: p.medicamento || null,
    detalhe: p.regra_validade || `${p.dias_validade_total} dias`
  };
}

function calcularSaldoComprimidos(itensPosologia, textoPosologia = '', dataEmissao = '', refDate = new Date(), receitaVencida = false, tipoReceita = 'comum') {
  const av = avaliarReceitaUnificada({
    tipo_receita: tipoReceita,
    texto_posologia: textoPosologia,
    data_emissao: dataEmissao,
    itens_medicamentos: Array.isArray(itensPosologia) ? itensPosologia : null,
    refDate
  });
  if (!av.itens_avaliados || av.itens_avaliados.length === 0) return null;

  const itens = av.itens_avaliados.map(it => {
    const venc = Boolean(receitaVencida || it.vencida);
    const saldoCasa = venc ? 0 : (it.saldo_em_casa_hoje ?? 0);
    const diasCasa = venc ? 0 : (it.dias_em_casa_restantes ?? it.dias_restantes ?? 0);
    const faltaRet = venc ? 0 : it.saldo_a_retirar;
    return {
      ...it,
      dose_diaria: it.doses_por_dia,
      dias_duracao: it.dias_validade_total,
      comprimidos_restantes_est: saldoCasa,
      dias_restantes_est: diasCasa,
      falta_receber: faltaRet
    };
  });

  const principal = itens[0];
  if (receitaVencida || principal.vencida) {
    return {
      ainda_tem: false,
      comprimidos_restantes_est: 0,
      dias_restantes_est: 0,
      falta_receber: 0,
      itens: itens.map(it => ({
        ...it,
        comprimidos_restantes_est: 0,
        dias_restantes_est: 0,
        falta_receber: 0
      })),
      resumo: 'Receita vencida — nenhum comprimido disponível para retirada (prazo encerrado)'
    };
  }

  return av.saldo_comprimidos || {
    ainda_tem: Boolean((principal.falta_receber !== null && principal.falta_receber > 0) || principal.comprimidos_restantes_est > 0),
    comprimidos_restantes_est: principal.comprimidos_restantes_est,
    dias_restantes_est: principal.dias_restantes_est,
    falta_receber: principal.falta_receber,
    itens,
    resumo: principal.regra_validade || ''
  };
}

function identificarPerfilClinicoReceita(medicamento, observacoes = '', cid10 = '') {
  const meds = String(medicamento || '')
    .split(/[,;\n]+/)
    .map(s => s.trim())
    .filter(Boolean);

  let ehHipertenso = false;
  let ehDiabetico = false;
  let ehPrevencao = false;
  const medsHipertensivos = [];
  const medsDiabeticos = [];
  const medsPrevencao = [];

  for (const m of meds) {
    const mNorm = normText(m);
    for (const [key, info] of Object.entries(MEDICAMENTOS_PADRAO)) {
      if (mNorm.includes(key) || key.includes(mNorm)) {
        const cat = String(info.categoria || '').toLowerCase();
        if (cat.includes('anti-hipertensivo')) {
          ehHipertenso = true;
          medsHipertensivos.push(info.nome);
        } else if (cat === 'hipoglicemiante') {
          ehDiabetico = true;
          medsDiabeticos.push(info.nome);
        } else if (['cardiovascular', 'pré-natal', 'contraceptivo', 'antiparasitário', 'prevencao'].includes(cat)) {
          ehPrevencao = true;
          medsPrevencao.push(info.nome);
        }
        break;
      }
    }
  }

  const textoCid = `${cid10 || ''} ${observacoes || ''}`.toUpperCase();
  if (/\bI1[0-5]\b/.test(textoCid)) ehHipertenso = true;
  if (/\bE1[0-4]\b/.test(textoCid)) ehDiabetico = true;

  if (ehHipertenso && ehDiabetico) {
    return {
      codigo: 'hipertenso_diabetico',
      label: 'Usuário Hipertenso e Diabético (Hiperdia)',
      hiperdia: true,
      medicamentos_base: [...new Set([...medsHipertensivos, ...medsDiabeticos])]
    };
  }
  if (ehHipertenso) {
    return {
      codigo: 'hipertenso',
      label: 'Usuário Hipertenso (Hiperdia)',
      hiperdia: true,
      medicamentos_base: [...new Set(medsHipertensivos)]
    };
  }
  if (ehDiabetico) {
    return {
      codigo: 'diabetico',
      label: 'Usuário Diabético (Hiperdia)',
      hiperdia: true,
      medicamentos_base: [...new Set(medsDiabeticos)]
    };
  }
  if (ehPrevencao) {
    return {
      codigo: 'prevencao',
      label: 'Usuário receita para prevenção',
      hiperdia: false,
      medicamentos_base: [...new Set(medsPrevencao)]
    };
  }
  return null;
}

function classificarReceita(tipo_receita, medicamento, data_emissao, refDate = new Date(), posologiaInfo = null) {
  const info = posologiaInfo && typeof posologiaInfo === 'object' ? posologiaInfo : {};
  const unificada = avaliarReceitaUnificada({
    tipo_receita,
    cabecalho_documento: info.cabecalho_documento || '',
    medicamentos: medicamento || '',
    texto_posologia: info.texto_posologia || '',
    observacoes: info.observacoes || '',
    data_emissao: data_emissao || '',
    data_emissao_ilegivel: Boolean(info.data_emissao_ilegivel),
    itens_medicamentos: info.itens_medicamentos || info.itens_posologia || null,
    refDate
  });

  const tipoCanon = unificada.tipo_receita_canonico;
  let fila_destino = 'Médico';
  let medicamento_desconhecido = false;
  const desconhecidos = [];
  const restritos_medico = [];

  if (unificada.eh_controlado) {
    fila_destino = 'Médico';
  } else if (unificada.eh_odonto) {
    fila_destino = 'Odontologia';
  } else {
    const meds = String(medicamento || '')
      .split(/[,;\n]+/)
      .map(s => s.trim())
      .filter(Boolean);

    if (meds.length === 0) {
      fila_destino = 'Médico';
      medicamento_desconhecido = true;
    } else {
      let todosEnfermeiro = true;
      for (const m of meds) {
        const mNorm = normText(m);
        let match = null;
        for (const [key, infoMed] of Object.entries(MEDICAMENTOS_PADRAO)) {
          if (mNorm.includes(key) || key.includes(mNorm)) {
            match = infoMed;
            break;
          }
        }
        if (!match) {
          medicamento_desconhecido = true;
          desconhecidos.push(m);
          todosEnfermeiro = false;
        } else if (!match.pode_enfermeiro) {
          restritos_medico.push(match.nome || m);
          todosEnfermeiro = false;
        }
      }
      fila_destino = todosEnfermeiro ? 'Enfermagem' : 'Médico';
    }
  }

  const perfil_clinico = identificarPerfilClinicoReceita(
    medicamento,
    info.texto_posologia || info.observacoes || '',
    info.cid10 || ''
  );
  const pode_enfermeiro = fila_destino === 'Enfermagem';

  let motivo_profissional = '';
  if (tipoCanon === 'notificacao_b') {
    motivo_profissional = 'Notificação de Receita B (Lista B1 / Azul) — exclusiva do Médico';
  } else if (tipoCanon === 'controle_especial') {
    motivo_profissional = 'Receituário de Controle Especial (Lista C1) — exclusivo do Médico';
  } else if (unificada.eh_odonto) {
    motivo_profissional = 'Receita Odontológica — atendimento com Dentista (Odontologia)';
  } else if (pode_enfermeiro) {
    motivo_profissional = 'Todos os medicamentos estão liberados para renovação pelo Enfermeiro';
  } else if (restritos_medico.length > 0) {
    motivo_profissional = `Restrito ao Médico (contém: ${[...new Set(restritos_medico)].join(', ')})`;
  } else if (desconhecidos.length > 0) {
    motivo_profissional = `Exige avaliação do Médico (medicamento fora da lista de Enfermagem: ${desconhecidos.join(', ')})`;
  } else {
    motivo_profissional = 'Medicamento não identificado — encaminhar ao Médico';
  }

  return {
    tipo_receita: unificada.tipo_receita,
    tipo_receita_canonico: unificada.tipo_receita_canonico,
    tipo_rotulo: unificada.tipo_rotulo,
    lista_controlado: unificada.lista_controlado,
    eh_controlado: unificada.eh_controlado,
    eh_odonto: unificada.eh_odonto,
    fila_destino,
    pode_enfermeiro,
    restritos_medico,
    motivo_profissional,
    data_emissao_valida: unificada.data_emissao_valida,
    exige_confirmacao_data: unificada.exige_confirmacao_data,
    data_limite_legal: unificada.data_limite_legal,
    data_limite_primeira_retirada: unificada.data_limite_primeira_retirada,
    dias_tratamento: unificada.dias_tratamento,
    regra_validade: unificada.regra_validade,
    status_validade_label: unificada.status_validade_label,
    itens_medicamentos: unificada.itens_medicamentos,
    itens_avaliados: unificada.itens_avaliados,
    tem_falta_f: unificada.tem_falta_f,
    tem_aguardando_ciclo: unificada.tem_aguardando_ciclo,
    saldo_comprimidos: unificada.saldo_comprimidos,
    perfil_clinico,
    data_vencimento: unificada.data_vencimento,
    dias_restantes: unificada.dias_restantes,
    urgencia: unificada.urgencia,
    medicamento_desconhecido,
    desconhecidos
  };
}

const MAX_ANEXOS_PREVIA = 6;
const MAX_CHAR_POR_ANEXO = 2_900_000;
const MAX_CHAR_TOTAL_ANEXOS = 3_400_000;

function normalizarCategoriaAnexo(v) {
  const s = normText(v);
  if (s === 'controle_especial' || s === 'receita_c1' || s.includes('controle especial') || s.includes('lista c1')) {
    return 'controle_especial';
  }
  if (
    s === 'receita_azul' ||
    s === 'azul' ||
    s === 'notificacao_b' ||
    s === 'receita_b1' ||
    s.includes('notificacao de receita b') ||
    s.includes('lista b1') ||
    s.includes('azul') ||
    s.includes('controlad')
  ) {
    return 'receita_azul';
  }
  if (s === 'odonto' || s.includes('odonto')) return 'odonto';
  if (
    s === 'encaminhamento' ||
    s === 'sisreg' ||
    s.includes('encaminha') ||
    s.includes('ambulatorial') ||
    s.includes('referencia') ||
    s.includes('sisreg')
  ) {
    return 'encaminhamento';
  }
  if (s === 'exame' || s.includes('exame') || s.includes('laudo') || s.includes('solicitacao')) return 'exame';
  return 'receita_branca';
}

function limparCampoExtra(v, maxLen = 200) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (!s || /^null$/i.test(s) || /^n[ãa]o informado$/i.test(s)) return null;
  return s.slice(0, maxLen);
}

function formatarCpfBR(v) {
  const s = limparCampoExtra(v, 40);
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
  }
  return null;
}

function formatarCnsBR(v) {
  const s = limparCampoExtra(v, 40);
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (digits.length === 15) {
    return `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7, 11)} ${digits.slice(11)}`;
  }
  return s;
}

function separarCnsECpf(cnsRaw, cpfRaw) {
  const cStr = limparCampoExtra(cnsRaw, 50);
  const pStr = limparCampoExtra(cpfRaw, 50);
  const cDigits = cStr ? cStr.replace(/\D/g, '') : '';
  const pDigits = pStr ? pStr.replace(/\D/g, '') : '';

  let cnsFinal = null;
  let cpfFinal = null;

  if (pDigits.length === 11) {
    cpfFinal = formatarCpfBR(pDigits);
  } else if (pDigits.length === 15) {
    cnsFinal = formatarCnsBR(pDigits);
  }

  if (cDigits.length === 15) {
    cnsFinal = formatarCnsBR(cDigits);
  } else if (cDigits.length === 11) {
    if (!cpfFinal) cpfFinal = formatarCpfBR(cDigits);
  } else if (cStr && !cnsFinal && cDigits.length > 0 && cDigits.length !== 11) {
    cnsFinal = cStr;
  }

  if (!cpfFinal && pStr && pDigits.length > 0 && pDigits.length !== 15) {
    cpfFinal = pStr;
  }

  return { paciente_cns: cnsFinal, paciente_cpf: cpfFinal };
}

function formatarCepBR(v) {
  const s = limparCampoExtra(v, 30);
  if (!s) return null;
  const m = s.match(/(\d{5})[-.\s]?(\d{3})/);
  if (m) return `${m[1]}-${m[2]}`;
  const digits = s.replace(/\D/g, '');
  if (digits.length === 8) return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  return null;
}

function formatarTelefoneBR(v) {
  const s = limparCampoExtra(v, 40);
  if (!s) return null;
  let digits = s.replace(/\D/g, '');
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    digits = digits.slice(2);
  }
  if (digits.length === 9 && digits.startsWith('9')) digits = `81${digits}`;
  else if (digits.length === 8) digits = `81${digits}`;

  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return s;
}

function normalizarBairroUsf(bairroRaw, enderecoRaw = '') {
  const detectar = (txt) => {
    const clean = normText(txt)
      .replace(/^bairro\s*[:\-]?\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return null;
    if (/(?:^|[\s,;\-\/])(?:cacote|cacot|casote|cassote|cac0te|cocote|cacoti)(?:$|[\s,;\-\/])/.test(clean)) {
      return 'Caçote';
    }
    if (/(?:^|[\s,;\-\/])(?:areias?|areia\s*do\s*recife|areis|ari[ae]s)(?:$|[\s,;\-\/])/.test(clean)) {
      return 'Areias';
    }
    if (/(?:^|[\s,;\-\/])(?:estancias?|estansia|estanc1a|extancia)(?:$|[\s,;\-\/])/.test(clean)) {
      return 'Estância';
    }
    return null;
  };

  const bStr = limparCampoExtra(bairroRaw, 120);
  if (bStr) {
    const matched = detectar(bStr);
    if (matched) return matched;
    return bStr.replace(/^bairro\s*[:\-]?\s*/i, '').trim() || null;
  }

  const eStr = limparCampoExtra(enderecoRaw, 300);
  if (eStr) {
    const matchedEnd = detectar(eStr);
    if (matchedEnd) return matchedEnd;
  }

  return null;
}

function decomporEnderecoPaciente({
  endereco = '',
  numero = '',
  complemento = '',
  bairro = '',
  cep = '',
  municipio = '',
  uf = ''
} = {}) {
  let log = limparCampoExtra(endereco, 300) || '';
  let num = limparCampoExtra(numero, 30);
  let comp = limparCampoExtra(complemento, 80);
  let cepFmt = formatarCepBR(cep);
  let bairroNorm = normalizarBairroUsf(bairro, log);
  const mun = limparCampoExtra(municipio, 100);
  const ufClean = limparCampoExtra(uf, 10);

  if (log) {
    // 1) Extrair CEP embutido no endereço e remover do logradouro
    const cepMatch = log.match(/(?:CEP\s*[:\-]?\s*)?(\d{5})[-.\s]?(\d{3})\b/i);
    if (cepMatch) {
      if (!cepFmt) cepFmt = `${cepMatch[1]}-${cepMatch[2]}`;
      log = log.replace(cepMatch[0], ' ');
    }

    // 2) Remover sufixo Recife / PE se repetido no logradouro
    log = log.replace(/[\s,\-–]+Recife(?:\s*[\/\-]\s*PE)?\s*$/i, ' ');

    // 3) Remover bairro conhecido no final/meio se bairroNorm estiver identificado
    if (bairroNorm) {
      const rxBairroEnd = new RegExp(`(?:,|\\s[-–]\\s|\\s+bairro\\s+)\\s*(?:${bairroNorm}|cac[o0]t[eé]?|areias?|est[aâ]ncias?)\\s*(?=$|,)`, 'gi');
      log = log.replace(rxBairroEnd, ' ');
    }

    // 4) Extrair complemento comum (Casa, Apto, Bloco, Fundos, Quadra, Lote) se não vier separado
    const compMatch = log.match(/(?:^|[,\s\-]+)((?:casa|cs|ap(?:to)?|apartamento|bl(?:oco)?|fundos|frente|t[ée]rreo|andar|quadra|qd|lote|lt)\b[^,]*?)(?=,|$)/i);
    if (compMatch) {
      if (!comp) comp = compMatch[1].replace(/\s+/g, ' ').trim();
      log = log.replace(compMatch[0], ' ');
    }

    // 5) Extrair número (ex: "Rua X, 145", "Rua X nº 145A", "Rua X, S/N")
    if (!num) {
      const numMatch = log.match(/(?:,\s*|\s+)(?:n[º°o.]*\s*)?(\d+[A-Za-z]?|s\s*\/\s*n|sem\s+n[uú]mero)\s*(?=$|,|\s+-)/i);
      if (numMatch) {
        num = numMatch[1].replace(/\s+/g, '').toUpperCase();
        log = log.replace(numMatch[0], ' ');
      }
    } else {
      const numEsc = String(num).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      log = log.replace(new RegExp(`(?:,\\s*|\\s+)(?:n[º°o.]*\\s*)?${numEsc}\\s*(?=$|,|\\s+-)`, 'i'), ' ');
    }

    log = log
      .replace(/\bCEP\s*[:\-]?\s*$/i, '')
      .replace(/^[\s,\-–]+|[\s,\-–]+$/g, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/\s*,\s*,+/g, ',')
      .trim();
  }

  const partesCompletas = [];
  if (log) partesCompletas.push(log);
  if (num) partesCompletas.push(`nº ${num}`);
  if (comp) partesCompletas.push(comp);
  const tail = [bairroNorm, cepFmt ? `CEP ${cepFmt}` : null].filter(Boolean).join(' - ');
  if (tail) partesCompletas.push(tail);

  return {
    logradouro: log || null,
    numero: num || null,
    complemento: comp || null,
    bairro: bairroNorm || null,
    cep: cepFmt || null,
    municipio: mun || null,
    uf: ufClean ? ufClean.toUpperCase() : null,
    endereco_completo: partesCompletas.join(', ') || null
  };
}

function normalizarRacaCor(raw) {
  const s = limparCampoExtra(raw, 40);
  if (!s) return null;
  const u = normText(s).toLowerCase();
  if (u.startsWith('branc')) return 'Branca';
  if (u.startsWith('pret') || u.startsWith('negr')) return 'Preta';
  if (u.startsWith('pard') || u.includes('mestic') || u.includes('moren')) return 'Parda';
  if (u.startsWith('amarel')) return 'Amarela';
  if (u.startsWith('indig')) return 'Indígena';
  return null;
}

function normalizarDadosExtras(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw.dados_extras && typeof raw.dados_extras === 'object' ? raw.dados_extras : raw;
  const { paciente_cpf } = separarCnsECpf(src.paciente_cns || raw.paciente_cns, src.paciente_cpf || raw.paciente_cpf);
  const endStr = limparCampoExtra(src.paciente_endereco || src.endereco, 300);
  const cepMatchEnd = endStr ? endStr.match(/(?:CEP\s*[:\-]?\s*)?(\d{5})[-.\s]?(\d{3})\b/i) : null;
  const cepFmt = formatarCepBR(src.paciente_cep || src.cep) || (cepMatchEnd ? `${cepMatchEnd[1]}-${cepMatchEnd[2]}` : null);
  const bairroNorm = normalizarBairroUsf(src.paciente_bairro || src.bairro, endStr || '');

  const out = {
    medicamentos_posologia: limparCampoExtra(src.medicamentos_posologia, 2500),
    paciente_endereco: endStr,
    paciente_data_nascimento: limparCampoExtra(src.paciente_data_nascimento || src.data_nascimento, 30),
    paciente_sexo: (() => {
      const s = limparCampoExtra(src.paciente_sexo || src.sexo, 20);
      if (!s) return null;
      const u = normText(s).toUpperCase();
      if (u.startsWith('M')) return 'M';
      if (u.startsWith('F')) return 'F';
      return null;
    })(),
    paciente_telefone: formatarTelefoneBR(src.paciente_telefone || src.telefone),
    paciente_mae: limparCampoExtra(src.paciente_mae || src.nome_mae, 180),
    especialidade: limparCampoExtra(src.especialidade, 120),
    hipotese_diagnostica: limparCampoExtra(src.hipotese_diagnostica, 240),
    cid10: limparCampoExtra(src.cid10, 20),
    justificativa: limparCampoExtra(src.justificativa, 800)
  };
  const extrasReg = {
    paciente_cpf: paciente_cpf || null,
    paciente_rg: limparCampoExtra(src.paciente_rg || src.rg, 30),
    paciente_raca: normalizarRacaCor(src.paciente_raca || src.raca || src.cor_raca || src.raca_cor),
    paciente_etnia: limparCampoExtra(src.paciente_etnia || src.etnia, 60),
    paciente_numero: limparCampoExtra(src.paciente_numero || src.numero, 30),
    paciente_complemento: limparCampoExtra(src.paciente_complemento || src.complemento, 80),
    paciente_municipio: limparCampoExtra(src.paciente_municipio || src.municipio, 100),
    paciente_uf: limparCampoExtra(src.paciente_uf || src.uf, 10),
    paciente_cep: cepFmt,
    paciente_bairro: bairroNorm,
    tipo_vaga: limparCampoExtra(src.tipo_vaga, 30),
    risco: limparCampoExtra(src.risco, 20),
    codigo_solicitacao: limparCampoExtra(src.codigo_solicitacao, 60),
    pa_sisreg: limparCampoExtra(src.pa_sisreg, 180),
    observacoes_revisada: limparCampoExtra(src.observacoes_revisada, 2500),
    destino_ia: limparCampoExtra(src.destino_ia, 20),
    cabecalho_documento: limparCampoExtra(src.cabecalho_documento || raw.cabecalho_documento, 160),
    tipo_receita_canonico: limparCampoExtra(src.tipo_receita_canonico || raw.tipo_receita_canonico, 40),
    data_emissao_ilegivel: (src.data_emissao_ilegivel === true || raw.data_emissao_ilegivel === true) ? true : null,
    tem_hipertensao: typeof src.tem_hipertensao === 'boolean' ? src.tem_hipertensao : null,
    tem_diabetes: typeof src.tem_diabetes === 'boolean' ? src.tem_diabetes : null
  };
  for (const [k, v] of Object.entries(extrasReg)) {
    if (v !== null && v !== undefined && v !== '') out[k] = v;
  }
  const itensPosRaw = Array.isArray(src.itens_posologia) ? src.itens_posologia : (Array.isArray(raw.itens_posologia) ? raw.itens_posologia : null);
  if (itensPosRaw && itensPosRaw.length > 0) {
    out.itens_posologia = itensPosRaw;
  }
  if (Array.isArray(src.alertas_digitacao) && src.alertas_digitacao.length > 0) {
    const arr = src.alertas_digitacao.map(x => limparCampoExtra(x, 220)).filter(Boolean);
    if (arr.length > 0) out.alertas_digitacao = arr;
  }
  const procsRaw = Array.isArray(src.procedimentos_pedidos)
    ? src.procedimentos_pedidos
    : (Array.isArray(raw.procedimentos_pedidos) ? raw.procedimentos_pedidos : null);
  if (procsRaw && procsRaw.length > 0) {
    const arrProc = procsRaw.map(x => limparCampoExtra(x, 220)).filter(Boolean).slice(0, 30);
    if (arrProc.length > 0) out.procedimentos_pedidos = arrProc;
  }
  const procsSisregRaw = Array.isArray(src.procedimentos_sisreg)
    ? src.procedimentos_sisreg
    : (Array.isArray(raw.procedimentos_sisreg) ? raw.procedimentos_sisreg : null);
  if (procsSisregRaw && procsSisregRaw.length > 0) {
    const arrSisreg = procsSisregRaw.map(x => limparCampoExtra(x, 220)).filter(Boolean).slice(0, 30);
    if (arrSisreg.length > 0) out.procedimentos_sisreg = arrSisreg;
  }
  return Object.values(out).some(v => v !== null && v !== undefined && v !== '') ? out : null;
}

function limparOcrAnexo(ocr) {
  if (!ocr || typeof ocr !== 'object') return null;
  const { paciente_cns, paciente_cpf } = separarCnsECpf(ocr.paciente_cns, ocr.paciente_cpf);
  const endDecomp = decomporEnderecoPaciente({
    endereco: ocr.paciente_endereco,
    numero: ocr.paciente_numero,
    complemento: ocr.paciente_complemento,
    bairro: ocr.paciente_bairro,
    cep: ocr.paciente_cep,
    municipio: ocr.paciente_municipio,
    uf: ocr.paciente_uf
  });
  const out = {
    tipo_receita: limparCampoExtra(ocr.tipo_receita, 30),
    tipo_receita_canonico: limparCampoExtra(ocr.tipo_receita_canonico, 40),
    cabecalho_documento: limparCampoExtra(ocr.cabecalho_documento, 160),
    tipo_documento: ocr.tipo_documento ? normalizarCategoriaAnexo(ocr.tipo_documento) : null,
    medicamento: limparCampoExtra(ocr.medicamento, 1200),
    medicamentos_posologia: limparCampoExtra(ocr.medicamentos_posologia, 2000),
    data_emissao: limparCampoExtra(ocr.data_emissao, 20),
    observacoes: limparCampoExtra(ocr.observacoes, 600),
    especialidade: limparCampoExtra(ocr.especialidade, 120),
    hipotese_diagnostica: limparCampoExtra(ocr.hipotese_diagnostica, 240),
    cid10: limparCampoExtra(ocr.cid10, 20),
    justificativa: limparCampoExtra(ocr.justificativa, 800)
  };
  const extrasReg = {
    paciente_cns: paciente_cns || null,
    paciente_cpf: paciente_cpf || null,
    paciente_rg: limparCampoExtra(ocr.paciente_rg, 30),
    paciente_telefone: formatarTelefoneBR(ocr.paciente_telefone),
    paciente_endereco: endDecomp.logradouro || limparCampoExtra(ocr.paciente_endereco, 300),
    paciente_numero: endDecomp.numero,
    paciente_complemento: endDecomp.complemento,
    paciente_municipio: endDecomp.municipio,
    paciente_uf: endDecomp.uf,
    paciente_cep: endDecomp.cep,
    paciente_bairro: endDecomp.bairro,
    tipo_vaga: limparCampoExtra(ocr.tipo_vaga, 30),
    risco: limparCampoExtra(ocr.risco, 20),
    codigo_solicitacao: limparCampoExtra(ocr.codigo_solicitacao, 60),
    observacoes_revisada: limparCampoExtra(ocr.observacoes_revisada, 2500),
    destino_ia: limparCampoExtra(ocr.destino_ia, 20)
  };
  for (const [k, v] of Object.entries(extrasReg)) {
    if (v) out[k] = v;
  }
  if (Array.isArray(ocr.alertas_digitacao) && ocr.alertas_digitacao.length > 0) {
    const arr = ocr.alertas_digitacao.map(x => limparCampoExtra(x, 220)).filter(Boolean);
    if (arr.length > 0) out.alertas_digitacao = arr;
  }
  if (Array.isArray(ocr.procedimentos_pedidos) && ocr.procedimentos_pedidos.length > 0) {
    const arrProc = ocr.procedimentos_pedidos.map(x => limparCampoExtra(x, 220)).filter(Boolean).slice(0, 25);
    if (arrProc.length > 0) out.procedimentos_pedidos = arrProc;
  }
  return Object.values(out).some(Boolean) ? out : null;
}

function normalizarAnexosPrevia(rawAnexos, fallbackImg, fallbackTipo) {
  const candidatos = Array.isArray(rawAnexos) ? rawAnexos : [];
  const out = [];
  let totalChars = 0;

  for (let i = 0; i < candidatos.length && out.length < MAX_ANEXOS_PREVIA; i++) {
    const item = candidatos[i];
    if (!item || typeof item !== 'object') continue;
    const imgStr = typeof item.imagem_base64 === 'string' ? item.imagem_base64.trim() : '';
    if (imgStr.length < 20 || imgStr.length > MAX_CHAR_POR_ANEXO) continue;
    if (totalChars + imgStr.length > MAX_CHAR_TOTAL_ANEXOS) continue;
    totalChars += imgStr.length;
    const obj = {
      id: limparCampoExtra(item.id, 40) || `anx_${out.length + 1}`,
      categoria: normalizarCategoriaAnexo(item.categoria || item.tipo_documento || item.tipo_receita || fallbackTipo),
      rotulo: limparCampoExtra(item.rotulo, 60),
      imagem_base64: imgStr,
      ocr: limparOcrAnexo(item.ocr)
    };
    const isPdf = item.mime_type === 'application/pdf' || imgStr.startsWith('data:application/pdf');
    if (isPdf) obj.mime_type = 'application/pdf';
    else if (item.mime_type) obj.mime_type = limparCampoExtra(item.mime_type, 60);
    const nomeArq = limparCampoExtra(item.nome_arquivo, 120);
    if (nomeArq) obj.nome_arquivo = nomeArq;
    out.push(obj);
  }

  if (out.length === 0 && typeof fallbackImg === 'string') {
    const fb = fallbackImg.trim();
    if (fb.length >= 20 && fb.length <= MAX_CHAR_TOTAL_ANEXOS) {
      const obj = {
        id: 'anx_1',
        categoria: normalizarCategoriaAnexo(fallbackTipo),
        rotulo: null,
        imagem_base64: fb,
        ocr: null
      };
      if (fb.startsWith('data:application/pdf')) obj.mime_type = 'application/pdf';
      out.push(obj);
    }
  }

  return out;
}

function resumirAnexosSemImagem(anexos) {
  if (!Array.isArray(anexos)) return [];
  return anexos
    .filter(a => a && typeof a === 'object')
    .slice(0, MAX_ANEXOS_PREVIA)
    .map((a, idx) => {
      const res = {
        id: limparCampoExtra(a.id, 40) || `anx_${idx + 1}`,
        categoria: normalizarCategoriaAnexo(a.categoria),
        rotulo: limparCampoExtra(a.rotulo, 60)
      };
      const isPdf = a.mime_type === 'application/pdf' ||
        (typeof a.imagem_base64 === 'string' && a.imagem_base64.startsWith('data:application/pdf'));
      if (isPdf) res.mime_type = 'application/pdf';
      else if (a.mime_type) res.mime_type = limparCampoExtra(a.mime_type, 60);
      const nomeArq = limparCampoExtra(a.nome_arquivo, 120);
      if (nomeArq) res.nome_arquivo = nomeArq;
      return res;
    });
}

function classificarDocumentoPrevia(ocr, refDate = new Date()) {
  const o = ocr && typeof ocr === 'object' ? ocr : {};
  const dest = normText(o.destino_ia);
  const docNorm = normText(o.tipo_documento || o.tipo_receita);
  const temMed = Boolean(limparCampoExtra(o.medicamento, 1200));
  const temCodSisreg = Boolean(limparCampoExtra(o.codigo_solicitacao, 60));
  const temEsp = Boolean(limparCampoExtra(o.especialidade, 120));

  const ehSisreg = dest === 'sisreg' ||
    docNorm === 'sisreg' ||
    docNorm === 'encaminhamento' ||
    docNorm.includes('ambulatorial') ||
    docNorm.includes('sisreg') ||
    temCodSisreg ||
    (!temMed && temEsp && !docNorm.includes('azul') && !docNorm.includes('odonto'));

  if (ehSisreg) {
    return {
      categoria_destino: 'sisreg',
      tipo_receita: 'sisreg',
      fila_destino: 'Regulação',
      validade_meses: null,
      data_vencimento: null,
      dias_restantes: null,
      urgencia: 'normal',
      medicamento_desconhecido: false,
      desconhecidos: []
    };
  }

  const clf = classificarReceita(
    o.tipo_receita || o.tipo_documento || 'comum',
    o.medicamento || o.medicamentos || '',
    o.data_emissao || '',
    refDate,
    {
      cabecalho_documento: o.cabecalho_documento || '',
      data_emissao_ilegivel: Boolean(o.data_emissao_ilegivel),
      itens_medicamentos: o.itens_medicamentos || o.itens_posologia || null,
      itens_posologia: o.itens_posologia || o.itens_medicamentos || null,
      texto_posologia: o.medicamentos_posologia || o.observacoes || '',
      observacoes: o.observacoes || '',
      cid10: o.cid10 || ''
    }
  );
  return {
    ...clf,
    categoria_destino: 'receita'
  };
}

function formatarPrescricaoParaFormulario(previa) {
  if (!previa || typeof previa !== 'object') return '';
  const extras = normalizarDadosExtras(previa);
  if (extras && extras.medicamentos_posologia) {
    return extras.medicamentos_posologia;
  }
  const medsRaw = String(previa.medicamentos || previa.medicamento || '').trim();
  const obsRaw = String(previa.observacoes || '').trim();
  const linhas = [];
  if (medsRaw) {
    const itens = medsRaw.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
    itens.forEach((item, idx) => {
      linhas.push(`${idx + 1}) ${item}`);
    });
  }
  if (obsRaw && (!medsRaw || !normText(medsRaw).includes(normText(obsRaw)))) {
    linhas.push(`Obs: ${obsRaw}`);
  }
  return linhas.join('\n');
}

let _tabelaReceitasCriada = false;
async function garantirTabelaReceitas(db) {
  if (_tabelaReceitasCriada) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS receitas_previas (
      id SERIAL PRIMARY KEY,
      patient_id INTEGER UNIQUE,
      tipo_receita TEXT DEFAULT 'branca',
      medicamentos TEXT,
      data_emissao TEXT,
      data_vencimento TEXT,
      dias_restantes INTEGER,
      urgencia TEXT DEFAULT 'normal',
      paciente_nome_ocr TEXT,
      paciente_cns TEXT,
      medico_emitente TEXT,
      confianca INTEGER,
      fila_sugerida TEXT,
      observacoes TEXT,
      imagem_base64 TEXT,
      dados_extras JSONB,
      anexos JSONB,
      tem_imagem BOOLEAN DEFAULT false,
      qtd_anexos INTEGER DEFAULT 0,
      anexos_meta JSONB,
      status_revisao TEXT DEFAULT 'pendente',
      revisado_por TEXT,
      revisado_em TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await db.query('ALTER TABLE receitas_previas ADD COLUMN IF NOT EXISTS dados_extras JSONB');
  await db.query('ALTER TABLE receitas_previas ADD COLUMN IF NOT EXISTS anexos JSONB');
  await db.query('ALTER TABLE receitas_previas ADD COLUMN IF NOT EXISTS itens_medicamentos JSONB');
  await db.query('ALTER TABLE receitas_previas ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP');
  await db.query('ALTER TABLE receitas_previas ADD COLUMN IF NOT EXISTS tem_imagem BOOLEAN DEFAULT false');
  await db.query('ALTER TABLE receitas_previas ADD COLUMN IF NOT EXISTS qtd_anexos INTEGER DEFAULT 0');
  await db.query('ALTER TABLE receitas_previas ADD COLUMN IF NOT EXISTS anexos_meta JSONB');
  _tabelaReceitasCriada = true;
}

const PREVIA_RETENCAO_HORAS = 24;
const ENCAMINHAMENTO_RETENCAO_HORAS = 168; // 7 dias apenas para encaminhamentos/SISREG
const SQL_EH_ENCAMINHAMENTO_PREVIA = `(
  LOWER(COALESCE(tipo_receita, '')) = 'sisreg'
  OR LOWER(COALESCE(fila_sugerida, '')) IN ('regulação', 'regulacao')
  OR LOWER(COALESCE(dados_extras->>'destino_ia', '')) = 'sisreg'
  OR LOWER(COALESCE(dados_extras->>'tipo_documento', '')) IN ('encaminhamento', 'pdf_sisreg')
  OR (
    LOWER(COALESCE(dados_extras->>'tipo_documento', '')) = 'exame'
    AND (
      LOWER(COALESCE(tipo_receita, '')) = 'sisreg'
      OR LOWER(COALESCE(fila_sugerida, '')) IN ('regulação', 'regulacao')
      OR LOWER(COALESCE(dados_extras->>'destino_ia', '')) = 'sisreg'
      OR NULLIF(TRIM(COALESCE(dados_extras->>'codigo_solicitacao', '')), '') IS NOT NULL
    )
  )
)`;

function isPreviaEncaminhamentoSisreg(row) {
  if (!row || typeof row !== 'object') return false;
  const tipo = normText(row.tipo_receita);
  const fila = normText(row.fila_sugerida);
  const extras = (row.dados_extras && typeof row.dados_extras === 'object') ? row.dados_extras : {};
  const destino = normText(extras.destino_ia);
  const tipoDoc = normText(extras.tipo_documento);
  const temCodigo = Boolean(String(extras.codigo_solicitacao || '').trim());

  const temVinculoSisreg = (
    tipo === 'sisreg' ||
    fila === 'regulacao' ||
    destino === 'sisreg'
  );
  if (temVinculoSisreg) return true;
  if (tipoDoc === 'encaminhamento' || tipoDoc === 'pdf_sisreg') return true;
  if (tipoDoc === 'exame' && temCodigo) return true;
  return false;
}
let _lastPreviaCleanupAt = 0;
const PREVIA_CLEANUP_THROTTLE_MS = 30 * 60 * 1000;

async function limparPreviasExpiradas(
  db,
  horas = PREVIA_RETENCAO_HORAS,
  horasEncaminhamentos = ENCAMINHAMENTO_RETENCAO_HORAS
) {
  if (!db || typeof db.query !== 'function') return 0;
  const horasInt = Number.isFinite(Number(horas)) && Number(horas) > 0 ? Math.floor(Number(horas)) : PREVIA_RETENCAO_HORAS;
  const horasEncInt = Number.isFinite(Number(horasEncaminhamentos)) && Number(horasEncaminhamentos) > 0
    ? Math.floor(Number(horasEncaminhamentos))
    : ENCAMINHAMENTO_RETENCAO_HORAS;
  try {
    const tblRes = await db.query("SELECT to_regclass('public.receitas_previas') AS tbl");
    if (!tblRes?.rows?.[0]?.tbl) return 0;
    await db.query('ALTER TABLE receitas_previas ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP');
    const delRes = await db.query(
      `DELETE FROM receitas_previas
       WHERE (
         NOT ${SQL_EH_ENCAMINHAMENTO_PREVIA}
         AND COALESCE(updated_at, created_at) < (CURRENT_TIMESTAMP - ($1 || ' hours')::interval)
       ) OR (
         ${SQL_EH_ENCAMINHAMENTO_PREVIA}
         AND COALESCE(updated_at, created_at) < (CURRENT_TIMESTAMP - ($2 || ' hours')::interval)
       )`,
      [horasInt, horasEncInt]
    );
    return delRes?.rowCount || 0;
  } catch (err) {
    console.warn('[receitas] Aviso ao limpar prévias expiradas:', err.message);
    return 0;
  }
}

function limparPreviasExpiradasThrottled(
  db,
  horas = PREVIA_RETENCAO_HORAS,
  horasEncaminhamentos = ENCAMINHAMENTO_RETENCAO_HORAS
) {
  const now = Date.now();
  if (now - _lastPreviaCleanupAt < PREVIA_CLEANUP_THROTTLE_MS) return Promise.resolve(0);
  _lastPreviaCleanupAt = now;
  return limparPreviasExpiradas(db, horas, horasEncaminhamentos).catch(() => 0);
}

async function salvarPreviaReceita(db, patientId, previa) {
  if (!previa || typeof previa !== 'object') return null;
  await garantirTabelaReceitas(db);

  let tipoIn = previa.tipo_receita || 'comum';
  const meds = previa.medicamentos || previa.medicamento || null;
  const dataEmissao = previa.data_emissao || null;
  const anexos = normalizarAnexosPrevia(previa.anexos, previa.imagem_base64, tipoIn);
  if (anexos.some(a => a.categoria === 'controle_especial') && !['notificacao_b', 'controle_especial', 'azul'].includes(normText(tipoIn))) {
    tipoIn = 'controle_especial';
  } else if (anexos.some(a => a.categoria === 'receita_azul') && !['notificacao_b', 'controle_especial', 'azul'].includes(normText(tipoIn))) {
    tipoIn = 'notificacao_b';
  }
  const dadosExtras = normalizarDadosExtras(previa);
  const cabecalhoDoc = previa.cabecalho_documento || dadosExtras?.cabecalho_documento || '';
  const ehSisreg = normText(tipoIn) === 'sisreg' ||
    normText(dadosExtras?.destino_ia) === 'sisreg' ||
    normText(previa.fila_sugerida) === 'regulacao' ||
    (!meds && anexos.length > 0 && anexos.every(a => a.categoria === 'encaminhamento'));

  const itensRaw = Array.isArray(previa.itens_medicamentos)
    ? previa.itens_medicamentos
    : (Array.isArray(dadosExtras?.itens_posologia) ? dadosExtras.itens_posologia : null);
  const itensNorm = ehSisreg
    ? []
    : normalizarItensMedicamentos(itensRaw, {
        medicamentosTexto: meds || '',
        textoPosologia: dadosExtras?.medicamentos_posologia || '',
        observacoes: previa.observacoes || '',
        dataEmissao
      });

  const clf = ehSisreg
    ? classificarDocumentoPrevia({
        destino_ia: 'sisreg',
        tipo_documento: 'encaminhamento',
        codigo_solicitacao: dadosExtras?.codigo_solicitacao,
        especialidade: dadosExtras?.especialidade
      })
    : classificarDocumentoPrevia({
        destino_ia: 'receita',
        tipo_receita: tipoIn,
        cabecalho_documento: cabecalhoDoc,
        medicamento: meds || '',
        data_emissao: dataEmissao || '',
        data_emissao_ilegivel: Boolean(previa.data_emissao_ilegivel || dadosExtras?.data_emissao_ilegivel),
        itens_medicamentos: itensNorm,
        medicamentos_posologia: dadosExtras?.medicamentos_posologia || '',
        observacoes: previa.observacoes || '',
        cid10: dadosExtras?.cid10 || ''
      });

  const img = anexos[0]?.imagem_base64 || (
    previa.imagem_base64 && String(previa.imagem_base64).length <= 3_500_000
      ? String(previa.imagem_base64)
      : null
  );
  const tipoArmazenado = ehSisreg
    ? 'sisreg'
    : (clf.tipo_receita_canonico || clf.tipo_receita || tipoIn);
  const temImagem = Boolean((img && img.length > 20) || anexos.length > 0);
  const qtdAnexos = anexos.length > 0 ? anexos.length : (temImagem ? 1 : 0);
  const anexosMeta = anexos.length > 0 ? resumirAnexosSemImagem(anexos) : null;

  const res = await db.query(
    `INSERT INTO receitas_previas (
       patient_id, tipo_receita, medicamentos, data_emissao, data_vencimento,
       dias_restantes, urgencia, paciente_nome_ocr, paciente_cns, medico_emitente,
       confianca, fila_sugerida, observacoes, imagem_base64, dados_extras, anexos, itens_medicamentos,
       status_revisao, tem_imagem, qtd_anexos, anexos_meta
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16::jsonb, $17::jsonb, 'pendente', $18, $19, $20::jsonb)
     ON CONFLICT (patient_id) DO UPDATE SET
       tipo_receita = EXCLUDED.tipo_receita,
       medicamentos = EXCLUDED.medicamentos,
       data_emissao = EXCLUDED.data_emissao,
       data_vencimento = EXCLUDED.data_vencimento,
       dias_restantes = EXCLUDED.dias_restantes,
       urgencia = EXCLUDED.urgencia,
       paciente_nome_ocr = EXCLUDED.paciente_nome_ocr,
       paciente_cns = EXCLUDED.paciente_cns,
       medico_emitente = EXCLUDED.medico_emitente,
       confianca = EXCLUDED.confianca,
       fila_sugerida = EXCLUDED.fila_sugerida,
       observacoes = EXCLUDED.observacoes,
       imagem_base64 = COALESCE(EXCLUDED.imagem_base64, receitas_previas.imagem_base64),
       dados_extras = COALESCE(EXCLUDED.dados_extras, receitas_previas.dados_extras),
       anexos = COALESCE(EXCLUDED.anexos, receitas_previas.anexos),
       itens_medicamentos = COALESCE(EXCLUDED.itens_medicamentos, receitas_previas.itens_medicamentos),
       tem_imagem = CASE
         WHEN EXCLUDED.imagem_base64 IS NOT NULL OR EXCLUDED.anexos IS NOT NULL THEN EXCLUDED.tem_imagem
         ELSE receitas_previas.tem_imagem
       END,
       qtd_anexos = CASE
         WHEN EXCLUDED.imagem_base64 IS NOT NULL OR EXCLUDED.anexos IS NOT NULL THEN EXCLUDED.qtd_anexos
         ELSE receitas_previas.qtd_anexos
       END,
       anexos_meta = COALESCE(EXCLUDED.anexos_meta, receitas_previas.anexos_meta),
       status_revisao = 'pendente',
       updated_at = CURRENT_TIMESTAMP
     RETURNING id, patient_id, tipo_receita, medicamentos, data_emissao, data_vencimento,
               dias_restantes, urgencia, paciente_nome_ocr, paciente_cns, medico_emitente,
               confianca, fila_sugerida, observacoes, dados_extras, itens_medicamentos, status_revisao, revisado_por,
               COALESCE(tem_imagem, false) AS tem_imagem,
               COALESCE(qtd_anexos, 0) AS qtd_anexos,
               anexos_meta`,
    [
      patientId,
      tipoArmazenado,
      meds ? String(meds).trim().slice(0, 1500) : null,
      dataEmissao ? String(dataEmissao).trim().slice(0, 20) : null,
      clf.data_vencimento || previa.data_vencimento || null,
      clf.dias_restantes !== null ? clf.dias_restantes : (previa.dias_restantes ?? null),
      clf.urgencia || previa.urgencia || 'normal',
      previa.paciente_nome_ocr ? String(previa.paciente_nome_ocr).trim().slice(0, 180) : null,
      previa.paciente_cns ? String(previa.paciente_cns).trim().slice(0, 40) : null,
      previa.medico_emitente ? String(previa.medico_emitente).trim().slice(0, 180) : null,
      Number.isFinite(Number(previa.confianca)) ? Math.round(Number(previa.confianca)) : null,
      previa.fila_sugerida || clf.fila_destino,
      previa.observacoes ? String(previa.observacoes).trim().slice(0, 1000) : null,
      img,
      dadosExtras ? JSON.stringify(dadosExtras) : null,
      anexos.length > 0 ? JSON.stringify(anexos) : null,
      itensNorm.length > 0 ? JSON.stringify(itensNorm) : null,
      temImagem,
      qtdAnexos,
      anexosMeta ? JSON.stringify(anexosMeta) : null
    ]
  );
  const savedRow = res.rows[0] || null;
  if (savedRow && !ehSisreg) {
    Object.assign(savedRow, {
      tipo_receita_canonico: clf.tipo_receita_canonico,
      tipo_rotulo: clf.tipo_rotulo,
      regra_validade: clf.regra_validade,
      status_validade_label: clf.status_validade_label,
      itens_avaliados: clf.itens_avaliados,
      tem_falta_f: clf.tem_falta_f,
      saldo_comprimidos: clf.saldo_comprimidos
    });
  }
  return savedRow;
}

function enriquecerItemResumoPrevia(item, refDate = new Date()) {
  if (!item || typeof item !== 'object') return item;
  const extras = normalizarDadosExtras(item) || {};
  const meta = Array.isArray(item.anexos_meta) ? item.anexos_meta : [];
  const temEnc = meta.some(m => m?.categoria === 'encaminhamento');
  const ehSisreg = normText(item.tipo_receita) === 'sisreg' ||
    normText(extras.destino_ia) === 'sisreg' ||
    (!item.medicamentos && temEnc);
  if (ehSisreg) return item;

  const clf = classificarDocumentoPrevia({
    destino_ia: 'receita',
    tipo_documento: extras.tipo_documento || item.tipo_receita,
    tipo_receita: item.tipo_receita,
    cabecalho_documento: extras.cabecalho_documento || '',
    medicamento: item.medicamentos || '',
    data_emissao: item.data_emissao || '',
    data_emissao_ilegivel: Boolean(extras.data_emissao_ilegivel),
    itens_medicamentos: Array.isArray(item.itens_medicamentos) ? item.itens_medicamentos : (extras.itens_posologia || null),
    medicamentos_posologia: extras.medicamentos_posologia || '',
    observacoes: item.observacoes || '',
    cid10: extras.cid10 || ''
  }, refDate);

  return {
    ...item,
    tipo_receita_canonico: clf.tipo_receita_canonico,
    tipo_rotulo: clf.tipo_rotulo,
    data_vencimento: clf.data_vencimento,
    dias_restantes: clf.dias_restantes,
    urgencia: clf.urgencia,
    status_validade_label: clf.status_validade_label,
    regra_validade: clf.regra_validade,
    exige_confirmacao_data: clf.exige_confirmacao_data,
    itens_medicamentos: clf.itens_medicamentos,
    itens_avaliados: clf.itens_avaliados,
    tem_falta_f: clf.tem_falta_f,
    tem_aguardando_ciclo: clf.tem_aguardando_ciclo,
    saldo_comprimidos: clf.saldo_comprimidos
  };
}

async function anexarResumoPrevias(rows, db) {
  if (!Array.isArray(rows) || rows.length === 0) return;
  try {
    await garantirTabelaReceitas(db);
    limparPreviasExpiradasThrottled(db, PREVIA_RETENCAO_HORAS);
    const ids = rows.map(r => Number(r.id)).filter(n => Number.isInteger(n) && n > 0);
    if (ids.length === 0) return;

    const r = await db.query(
      `SELECT id, patient_id, tipo_receita, medicamentos, data_emissao, data_vencimento,
              dias_restantes, urgencia, paciente_nome_ocr, paciente_cns, medico_emitente, fila_sugerida,
              observacoes, dados_extras, itens_medicamentos, status_revisao, revisado_por,
              COALESCE(tem_imagem, false) AS tem_imagem,
              COALESCE(qtd_anexos, 0) AS qtd_anexos,
              anexos_meta
       FROM receitas_previas
       WHERE patient_id = ANY($1::int[])`,
      [ids]
    );

    const map = new Map();
    const agora = new Date();
    r.rows.forEach(item => map.set(Number(item.patient_id), enriquecerItemResumoPrevia(item, agora)));
    rows.forEach(p => {
      p.previa_receita = map.get(Number(p.id)) || null;
    });
  } catch (err) {
    console.warn('[receitas] Aviso ao anexar prévias:', err.message);
    rows.forEach(p => { p.previa_receita = p.previa_receita || null; });
  }
}

const PROMPT_OCR_RECEITA = `Você é um assistente especializado em leitura de documentos do SUS (Recife/PE):
- Receitas médicas e odontológicas (Receituário Comum Branca / e-SUS PEC, Receituário de Controle Especial Lista C1, Notificação de Receita B Lista B1 / Azul)
- Documentos de Regulação / SISREG III (Ficha de Solicitação Ambulatorial, Guia de Encaminhamento, Pedido de Exame ou Comprovante PDF do SISREG III).

Analise o arquivo (imagem ou PDF) e extraia os dados em JSON estrito:
{
  "destino_ia": "sisreg" se for Ficha de Solicitação Ambulatorial, Guia/Encaminhamento para especialidade/exame regulado ou PDF do SISREG III; "receita" se for prescrição/renovação de receita medicamentosa,
  "cabecalho_documento": "texto exato do cabeçalho impresso (ex: 'RECEITUÁRIO DE CONTROLE ESPECIAL', 'NOTIFICAÇÃO DE RECEITA B', 'RECEITUÁRIO', 'SOLICITAÇÃO AMBULATORIAL')" | null,
  "tipo_documento": "receita_branca" | "receita_azul" | "controle_especial" | "notificacao_b" | "odonto" | "encaminhamento" | "exame" | "pdf_sisreg" (ATENÇÃO: se houver cabeçalho 'RECEITUÁRIO DE CONTROLE ESPECIAL', 'IDENTIFICAÇÃO DO COMPRADOR / FORNECEDOR', '1ª VIA RETENÇÃO DA FARMÁCIA' ou medicamentos psicotrópicos/anticonvulsivantes/antidepressivos Lista C1 como Amitriptilina, Fluoxetina, Sertralina, Carbamazepina, Risperidona, Haloperidol, Fenobarbital etc., retorne SEMPRE "controle_especial"),
  "tipo_receita": "comum" | "controle_especial" | "notificacao_b" | "odonto" | "sisreg" | "azul" | "branca" | "incerto" (use "controle_especial" para Lista C1 e "notificacao_b" para Receita Azul Lista B1),
  "codigo_solicitacao": "código da solicitação SISREG se for PDF do SISREG, senão null",
  "medicamento": "nome completo dos medicamentos com dosagem separados por vírgula (null se for apenas encaminhamento SISREG)" | null,
  "medicamentos_posologia": "lista numerada com cada medicamento, dosagem, quantidade (ex: 30+30 ou 60 cp) e posologia completa por linha" | null,
  "itens_posologia": [
    {
      "medicamento": "nome e dosagem do remédio (ex: Losartana 50mg)",
      "tipo_uso": "continuo" se indicar uso contínuo / período indeterminado / cota mensal, senão "definido",
      "posologia_texto": "posologia literal (ex: 1 + 0 + 1, 0 + 0 + 1, 1 cp 12/12h, durante 30 dias)",
      "quantidade_total": número total de comprimidos/cápsulas (se vier '30 + 30' some 60; se vier '30 cp/mês' contínuo informe 180 ou null com cota_mensal=30),
      "cota_mensal": cota mensal se fracionado/contínuo (ex: 30 se vier '30 + 30' ou '30 cp/mês') ou null,
      "doses_por_dia": número de comprimidos por dia (turnos 0+0+1 = 1, 1+0+1 = 2, 1+1+1 = 3, 12/12h = 2, 8/8h = 3, 1x/dia = 1) ou null,
      "dose_diaria": mesmo número de doses_por_dia,
      "duracao_dias": dias prescritos se explicitado (ex: "durante 60 dias" -> 60) ou null,
      "quantidade_ja_retirada": número de comprimidos já entregues/carimbados pela farmácia se anotado na receita ou null,
      "data_ultima_retirada": "DD/MM/AAAA do carimbo/dispensação anterior na receita" | null
    }
  ],
  "data_emissao": "DD/MM/AAAA" | null,
  "data_emissao_ilegivel": true se a data estiver em branco, cortada, borrada ou ilegível na receita manuscrita, senão false,
  "paciente_nome": "nome completo do paciente" | null,
  "paciente_cns": "Cartão Nacional de Saúde (15 dígitos). ATENÇÃO: na Ficha de Solicitação Ambulatorial frequentemente escrevem o CPF de 11 dígitos dentro do campo 'Número do Cartão Nacional de Saúde - CNS'; se o número lá tiver 11 dígitos, coloque-o em paciente_cpf e deixe paciente_cns como null" | null,
  "paciente_cpf": "CPF do paciente (11 dígitos, ex: 12345678901 ou 000.000.000-00) — extraia OBRIGATORIAMENTE mesmo quando os 11 dígitos estiverem escritos dentro do campo impresso de CNS!" | null,
  "paciente_rg": "RG do paciente se visível" | null,
  "paciente_endereco": "apenas logradouro (Rua, Avenida, Travessa, Estrada) sem repetir bairro, município, UF ou CEP" | null,
  "paciente_numero": "número da residência (ex: 123, S/N) se visível" | null,
  "paciente_complemento": "complemento (Casa, Apto, Bloco, Fundos, Quadra, Lote) se visível" | null,
  "paciente_bairro": "bairro do paciente (a unidade atende os bairros Caçote, Areias e Estância em Recife/PE; corrija grafias manuscritas próximas para Caçote, Areias ou Estância quando for claramente um deles)" | null,
  "paciente_cep": "CEP (8 dígitos, ex: 50000-000) se visível" | null,
  "paciente_municipio": "município de residência se visível" | null,
  "paciente_uf": "UF se visível" | null,
  "paciente_data_nascimento": "DD/MM/AAAA se visível" | null,
  "paciente_sexo": "M" | "F" | null,
  "paciente_raca": "Branca" | "Preta" | "Parda" | "Amarela" | "Indígena" | null,
  "paciente_etnia": "etnia indígena se informada" | null,
  "paciente_telefone": "telefone/WhatsApp com DDD se visível" | null,
  "paciente_mae": "nome da mãe se visível" | null,
  "medico_emitente": "nome do prescritor/solicitante e CRM/COREN/CRO se visível" | null,
  "especialidade": "especialidade médica ou procedimento/exame solicitado se for SISREG/encaminhamento/pedido" | null,
  "procedimentos_pedidos": ["se for encaminhamento/pedido de exame/SISREG, lista com CADA exame ou procedimento solicitado separadamente; senão []"],
  "tipo_vaga": "primeira_vez" | "retorno" | null,
  "risco": "azul" | "verde" | "amarelo" | "vermelho" | null,
  "hipotese_diagnostica": "hipótese diagnóstica ou diagnóstico inicial se visível" | null,
  "cid10": "código CID-10 se visível" | null,
  "justificativa": "transcrição fiel de Condições Clínicas / Justificativa / Histórico de Observações" | null,
  "observacoes_revisada": "para encaminhamentos/SISREG: versão limpa e corrigida ortograficamente sem inventar dados clínicos (marque trechos ilegíveis com [CONFERIR: ...])" | null,
  "alertas_digitacao": ["avisos curtos sobre correções ortográficas ou palavras ilegíveis, ou []"],
  "confianca": número de 0 a 100,
  "observacoes": "posologia resumida, especialidade ou observações relevantes" | null
}
Se não tiver certeza, ou se qualquer campo (medicamento, dose, nome ou data) estiver ilegível/ambíguo, retorne null nesse campo. Nunca adivinhe medicamento, dose ou nome.`;

function setupReceitas(app, pool) {
  // Analisar foto ou PDF da prévia via Gemini Vision no backend (sem expor API key no frontend)
  app.post('/api/receita-previa/analisar', async (req, res) => {
    const rl = checkRateLimit('ocr_ai', getClientIp(req), 60, 60 * 1000);
    if (!rl.allowed) {
      return res.status(429).json({
        error: `Limite momentâneo de análises atingido. Aguarde ${rl.retryAfterSec}s e tente novamente.`
      });
    }
    if (isOcrIaDesativado()) {
      return res.json({
        ok: false,
        fallback_manual: true,
        disabled: true,
        error: 'Leitura automática por IA está temporariamente pausada. Preencha os campos manualmente e anexe o arquivo.'
      });
    }
    const apiKey = (process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY || '').trim();
    const raw = req.body?.arquivo_base64 || req.body?.imagem_base64;
    if (!raw || typeof raw !== 'string') {
      return res.status(400).json({ error: 'Arquivo (imagem ou PDF) é obrigatório.' });
    }
    if (raw.length > 4_400_000) {
      return res.status(400).json({ error: 'Arquivo muito grande. Envie foto ou PDF até 3 MB.' });
    }

    const mimeMatch = raw.match(/^data:([^;]+);base64,/i);
    const mimeType = mimeMatch ? mimeMatch[1].toLowerCase() : 'image/jpeg';
    if (!mimeType.startsWith('image/') && mimeType !== 'application/pdf') {
      return res.status(400).json({ error: 'Formato não suportado. Envie uma imagem (JPG/PNG) ou arquivo PDF.' });
    }

    if (!apiKey) {
      return res.json({
        ok: false,
        fallback_manual: true,
        error: 'Chave GEMINI_API_KEY não configurada no servidor. Preencha os campos manualmente e anexe o arquivo.'
      });
    }

    const base64Data = raw.includes(',') ? raw.split(',')[1] : raw;

    const ocrRes = await executarOcrGeminiJson({
      apiKey,
      prompt: PROMPT_OCR_RECEITA,
      mimeType,
      base64Data,
      maxOutputTokens: 1800,
      cacheNamespace: 'receita_v2'
    });

    if (ocrRes.ok && ocrRes.parsed) {
      const parsed = ocrRes.parsed;
      const catInicial = normalizarCategoriaAnexo(parsed.tipo_documento || parsed.tipo_receita);
      const classificacao = classificarDocumentoPrevia({
        ...parsed,
        tipo_documento: parsed.tipo_documento || catInicial
      });
      const catDetectada = classificacao.categoria_destino === 'sisreg'
        ? (catInicial === 'exame' ? 'exame' : 'encaminhamento')
        : classificacao.tipo_receita_canonico === 'controle_especial'
          ? 'controle_especial'
          : classificacao.tipo_receita_canonico === 'notificacao_b'
            ? 'receita_azul'
            : catInicial;
      const tipoParaClassificacao = classificacao.categoria_destino === 'sisreg'
        ? 'sisreg'
        : (classificacao.tipo_receita_canonico || (catDetectada === 'receita_azul' ? 'notificacao_b' : catDetectada === 'odonto' ? 'odonto' : 'comum'));
      const docsSep = separarCnsECpf(parsed.paciente_cns, parsed.paciente_cpf);
      const perfilCod = classificacao?.perfil_clinico?.codigo || null;
      const temHipertensao = perfilCod === 'hipertenso' || perfilCod === 'hipertenso_diabetico' ? true : undefined;
      const temDiabetes = perfilCod === 'diabetico' || perfilCod === 'hipertenso_diabetico' ? true : undefined;
      const dataIlegivel = Boolean(parsed.data_emissao_ilegivel || !parseDataBR(parsed.data_emissao));
      const dadosExtrasNorm = normalizarDadosExtras({
        ...parsed,
        tipo_receita_canonico: classificacao.tipo_receita_canonico || null,
        data_emissao_ilegivel: dataIlegivel || null,
        itens_posologia: Array.isArray(classificacao.itens_medicamentos) && classificacao.itens_medicamentos.length > 0
          ? classificacao.itens_medicamentos
          : parsed.itens_posologia,
        paciente_cns: docsSep.paciente_cns,
        paciente_cpf: docsSep.paciente_cpf,
        tem_hipertensao: temHipertensao,
        tem_diabetes: temDiabetes,
        destino_ia: classificacao.categoria_destino
      });

      return res.json({
        ok: true,
        provider: ocrRes.provider || 'gemini',
        model: ocrRes.model,
        cached: Boolean(ocrRes.fromCache),
        alerta_ilegibilidade: ocrRes.alerta_ilegibilidade || null,
        ocr: {
          destino_ia: classificacao.categoria_destino,
          tipo_documento: catDetectada,
          tipo_receita: tipoParaClassificacao,
          tipo_receita_canonico: classificacao.tipo_receita_canonico || null,
          cabecalho_documento: parsed.cabecalho_documento || null,
          medicamento: parsed.medicamento || null,
          data_emissao: parsed.data_emissao || null,
          data_emissao_ilegivel: dataIlegivel,
          alerta_ilegibilidade: ocrRes.alerta_ilegibilidade || null,
          itens_medicamentos: classificacao.itens_medicamentos || [],
          paciente_nome: parsed.paciente_nome || null,
          paciente_cns: docsSep.paciente_cns || null,
          paciente_cpf: docsSep.paciente_cpf || null,
          paciente_raca: dadosExtrasNorm?.paciente_raca || null,
          paciente_etnia: dadosExtrasNorm?.paciente_etnia || null,
          medico_emitente: parsed.medico_emitente || null,
          confianca: Number.isFinite(Number(parsed.confianca)) ? Number(parsed.confianca) : 70,
          observacoes: parsed.observacoes || null,
          dados_extras: dadosExtrasNorm
        },
        classificacao
      });
    }

    return res.json({
      ok: false,
      fallback_manual: true,
      error: ocrRes.error || 'Não foi possível ler o arquivo automaticamente. A foto foi mantida na prévia.'
    });
  });

  function hidratarPreviaRow(row, refDate = new Date()) {
    const anexosNorm = normalizarAnexosPrevia(row.anexos, row.imagem_base64, row.tipo_receita);
    row.anexos = anexosNorm;
    row.qtd_anexos = anexosNorm.length;
    row.anexos_meta = resumirAnexosSemImagem(anexosNorm);
    const extras = normalizarDadosExtras(row) || {};
    const itensNorm = normalizarItensMedicamentos(
      Array.isArray(row.itens_medicamentos) ? row.itens_medicamentos : extras.itens_posologia,
      {
        medicamentosTexto: row.medicamentos || '',
        textoPosologia: extras.medicamentos_posologia || '',
        observacoes: row.observacoes || '',
        dataEmissao: row.data_emissao || ''
      }
    );
    row.itens_medicamentos = itensNorm;
    row.classificacao = classificarDocumentoPrevia({
      destino_ia: extras.destino_ia || (row.tipo_receita === 'sisreg' ? 'sisreg' : 'receita'),
      tipo_documento: extras.tipo_documento || row.tipo_receita,
      tipo_receita: row.tipo_receita,
      cabecalho_documento: extras.cabecalho_documento || '',
      medicamento: row.medicamentos || '',
      data_emissao: row.data_emissao || '',
      data_emissao_ilegivel: Boolean(extras.data_emissao_ilegivel),
      codigo_solicitacao: extras.codigo_solicitacao || '',
      especialidade: extras.especialidade || '',
      itens_medicamentos: itensNorm,
      itens_posologia: itensNorm,
      medicamentos_posologia: extras.medicamentos_posologia || '',
      observacoes: row.observacoes || '',
      cid10: extras.cid10 || ''
    }, refDate);
    if (row.classificacao && row.classificacao.categoria_destino !== 'sisreg') {
      row.data_vencimento = row.classificacao.data_vencimento;
      row.dias_restantes = row.classificacao.dias_restantes;
      row.urgencia = row.classificacao.urgencia;
      row.tipo_receita_canonico = row.classificacao.tipo_receita_canonico;
      row.status_validade_label = row.classificacao.status_validade_label;
    }
    return row;
  }

  // Buscar prévia completa (com imagem_base64 e anexos) sob demanda apenas ao clicar no consultório
  app.get('/api/patients/:id/previa-receita', async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    try {
      await garantirTabelaReceitas(pool);
      const patientId = parseInt(req.params.id, 10);
      const r = await pool.query(
        `SELECT rp.*, p.cpf AS fila_cpf, p.cartao_sus AS fila_cartao_sus
         FROM receitas_previas rp
         LEFT JOIN patients p ON p.id = rp.patient_id
         WHERE rp.patient_id = $1`,
        [patientId]
      );
      if (r.rows.length === 0) {
        return res.status(404).json({ error: 'Prévia de receita não encontrada para este paciente.' });
      }
      res.json(hidratarPreviaRow(r.rows[0]));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Salvar ou atualizar prévia para um paciente já na fila
  app.post('/api/patients/:id/previa-receita', async (req, res) => {
    try {
      limparPreviasExpiradasThrottled(pool, PREVIA_RETENCAO_HORAS);
      const patientId = parseInt(req.params.id, 10);
      const saved = await salvarPreviaReceita(pool, patientId, req.body);
      res.json({ ok: true, previa: saved });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Registrar evento individualizado por medicamento: Retirada ou Falta ("F") na Rede do Recife
  app.post('/api/patients/:id/previa-receita/medicamentos/:medId/evento', async (req, res) => {
    try {
      await garantirTabelaReceitas(pool);
      const patientId = parseInt(req.params.id, 10);
      const medId = String(req.params.medId || '').trim();
      const r = await pool.query(
        `SELECT rp.*, p.cpf AS fila_cpf, p.cartao_sus AS fila_cartao_sus
         FROM receitas_previas rp
         LEFT JOIN patients p ON p.id = rp.patient_id
         WHERE rp.patient_id = $1`,
        [patientId]
      );
      if (r.rows.length === 0) {
        return res.status(404).json({ error: 'Prévia de receita não encontrada para este paciente.' });
      }

      const row = hidratarPreviaRow(r.rows[0]);
      const itens = Array.isArray(row.itens_medicamentos) ? row.itens_medicamentos.map(it => ({ ...it, eventos: [...(it.eventos || [])] })) : [];
      let idxAlvo = itens.findIndex(it => String(it.id) === medId);
      if (idxAlvo < 0 && /^med_(\d+)$/.test(medId)) {
        const n = parseInt(medId.split('_')[1], 10) - 1;
        if (n >= 0 && n < itens.length) idxAlvo = n;
      }
      if (idxAlvo < 0) {
        return res.status(404).json({ error: 'Medicamento não localizado nesta receita.' });
      }

      const tipoNorm = normText(req.body?.tipo);
      const tipoEvento = (tipoNorm === 'falta_f' || tipoNorm === 'falta' || tipoNorm === 'f') ? 'falta_f' : 'retirada';
      const dataStr = req.body?.data ? String(req.body.data).trim() : getDataHojeRecifeBR();
      if (!parseDataBR(dataStr)) {
        return res.status(400).json({ error: 'Data do evento inválida. Use o formato DD/MM/AAAA.' });
      }

      const qtdNum = tipoEvento === 'falta_f' ? 0 : Number(req.body?.quantidade);
      if (tipoEvento === 'retirada' && (!Number.isFinite(qtdNum) || qtdNum <= 0)) {
        return res.status(400).json({ error: 'Informe uma quantidade válida maior que zero para registrar a retirada.' });
      }

      const estadoAtual = calcularEstadoMedicamento(itens[idxAlvo], {
        tipo_receita_canonico: row.classificacao?.tipo_receita_canonico || 'comum',
        data_emissao: row.data_emissao || ''
      });
      if (tipoEvento === 'retirada' && estadoAtual.vencida) {
        return res.status(400).json({ error: 'Não é possível registrar retirada: este medicamento/receita está vencido.' });
      }

      const unidade = limparCampoExtra(req.body?.unidade, 100) || (tipoEvento === 'falta_f' ? 'USF Chico Mendes' : 'Farmácia da Rede Recife');
      const observacao = limparCampoExtra(req.body?.observacao, 200);
      const novoEvento = {
        id: `ev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        tipo: tipoEvento,
        data: dataStr,
        quantidade: tipoEvento === 'falta_f' ? 0 : qtdNum,
        unidade,
        observacao: observacao || null,
        criado_em: new Date().toISOString()
      };
      itens[idxAlvo].eventos = [...(itens[idxAlvo].eventos || []), novoEvento];

      const rowPreview = { ...row, itens_medicamentos: itens };
      const hidratado = hidratarPreviaRow(rowPreview);

      await pool.query(
        `UPDATE receitas_previas
         SET itens_medicamentos = $2::jsonb,
             data_vencimento = $3,
             dias_restantes = $4,
             urgencia = $5,
             updated_at = CURRENT_TIMESTAMP
         WHERE patient_id = $1`,
        [
          patientId,
          JSON.stringify(hidratado.itens_medicamentos),
          hidratado.data_vencimento || null,
          hidratado.dias_restantes ?? null,
          hidratado.urgencia || 'normal'
        ]
      );

      res.json({ ok: true, evento: novoEvento, previa: hidratado });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Remover evento de retirada ou Falta ("F") lançado por engano
  app.delete('/api/patients/:id/previa-receita/medicamentos/:medId/evento/:eventoId', async (req, res) => {
    try {
      await garantirTabelaReceitas(pool);
      const patientId = parseInt(req.params.id, 10);
      const medId = String(req.params.medId || '').trim();
      const eventoId = String(req.params.eventoId || '').trim();
      const r = await pool.query(
        `SELECT rp.*, p.cpf AS fila_cpf, p.cartao_sus AS fila_cartao_sus
         FROM receitas_previas rp
         LEFT JOIN patients p ON p.id = rp.patient_id
         WHERE rp.patient_id = $1`,
        [patientId]
      );
      if (r.rows.length === 0) {
        return res.status(404).json({ error: 'Prévia de receita não encontrada.' });
      }

      const row = hidratarPreviaRow(r.rows[0]);
      const itens = Array.isArray(row.itens_medicamentos) ? row.itens_medicamentos.map(it => ({ ...it, eventos: [...(it.eventos || [])] })) : [];
      const idxAlvo = itens.findIndex(it => String(it.id) === medId);
      if (idxAlvo < 0) {
        return res.status(404).json({ error: 'Medicamento não localizado.' });
      }
      itens[idxAlvo].eventos = (itens[idxAlvo].eventos || []).filter(ev => String(ev.id) !== eventoId);

      const hidratado = hidratarPreviaRow({ ...row, itens_medicamentos: itens });
      await pool.query(
        `UPDATE receitas_previas
         SET itens_medicamentos = $2::jsonb,
             data_vencimento = $3,
             dias_restantes = $4,
             urgencia = $5,
             updated_at = CURRENT_TIMESTAMP
         WHERE patient_id = $1`,
        [
          patientId,
          JSON.stringify(hidratado.itens_medicamentos),
          hidratado.data_vencimento || null,
          hidratado.dias_restantes ?? null,
          hidratado.urgencia || 'normal'
        ]
      );
      res.json({ ok: true, previa: hidratado });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Marcar receita como revisada/pronta ou voltar para pendente no consultório
  app.put('/api/patients/:id/previa-receita/revisar', async (req, res) => {
    try {
      await garantirTabelaReceitas(pool);
      const patientId = parseInt(req.params.id, 10);
      const status = req.body?.status_revisao === 'pendente' ? 'pendente' : 'revisada';
      const revisadoPor = req.body?.revisado_por ? String(req.body.revisado_por).trim().slice(0, 100) : null;
      const r = await pool.query(
        `UPDATE receitas_previas
         SET status_revisao = $2,
             revisado_por = $3,
             revisado_em = CURRENT_TIMESTAMP
         WHERE patient_id = $1
         RETURNING id, patient_id, status_revisao, revisado_por, revisado_em`,
        [patientId, status, revisadoPor]
      );
      if (r.rows.length === 0) {
        return res.status(404).json({ error: 'Prévia não encontrada.' });
      }
      res.json({ ok: true, previa: r.rows[0] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Remover prévia de receita
  app.delete('/api/patients/:id/previa-receita', async (req, res) => {
    try {
      await garantirTabelaReceitas(pool);
      const patientId = parseInt(req.params.id, 10);
      await pool.query('DELETE FROM receitas_previas WHERE patient_id = $1', [patientId]);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}

module.exports = {
  MEDICAMENTOS_PADRAO,
  MAX_ANEXOS_PREVIA,
  getDataHojeRecifeBR,
  calcularDataVencimento,
  adicionarDiasDataBR,
  compararDataBR,
  diferencaDiasBR,
  calcularDiasRestantes,
  classificarUrgencia,
  normalizarTipoReceita,
  parsePosologiaTurnos,
  extrairDoseDiariaDeTrecho,
  parseQuantidadeFracionada,
  detectarUsoContinuo,
  normalizarEventosItem,
  normalizarItensMedicamentos,
  calcularEstadoMedicamento,
  avaliarReceitaUnificada,
  calcularDuracaoComprimidos,
  calcularSaldoComprimidos,
  identificarPerfilClinicoReceita,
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
  formatarPrescricaoParaFormulario,
  garantirTabelaReceitas,
  PREVIA_RETENCAO_HORAS,
  ENCAMINHAMENTO_RETENCAO_HORAS,
  SQL_EH_ENCAMINHAMENTO_PREVIA,
  isPreviaEncaminhamentoSisreg,
  limparPreviasExpiradas,
  limparPreviasExpiradasThrottled,
  salvarPreviaReceita,
  anexarResumoPrevias,
  setupReceitas
};
