(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.ReceitasCalculo = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  function normText(v) {
    return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  }

  function parseDataBR(dataStr) {
    const m = String(dataStr || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!m) return null;
    const d = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10);
    const y = parseInt(m[3], 10);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
    const probe = new Date(Date.UTC(y, mo - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) {
      return null;
    }
    return { d, mo, y };
  }

  function formatarDataBRDeUTC(dt) {
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = dt.getUTCFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }

  function getDataHojeRecifeBR(refDate = new Date()) {
    const hojeStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Recife', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(refDate instanceof Date ? refDate : new Date(refDate));
    const [y, m, d] = hojeStr.split('-');
    return `${d}/${m}/${y}`;
  }

  function dataBRParaUtcMs(dataBR) {
    const p = parseDataBR(dataBR);
    if (!p) return null;
    return Date.UTC(p.y, p.mo - 1, p.d);
  }

  function calcularDataVencimento(dataEmissao, meses) {
    const p = parseDataBR(dataEmissao);
    if (!p) return null;
    const dt = new Date(Date.UTC(p.y, p.mo - 1, p.d));
    dt.setUTCMonth(dt.getUTCMonth() + (Number(meses) || 6));
    return formatarDataBRDeUTC(dt);
  }

  function adicionarDiasDataBR(dataEmissao, dias) {
    const p = parseDataBR(dataEmissao);
    const d = Math.floor(Number(dias));
    if (!p || !Number.isFinite(d) || d < 0) return null;
    const dt = new Date(Date.UTC(p.y, p.mo - 1, p.d + d));
    return formatarDataBRDeUTC(dt);
  }

  function compararDataBR(dataA, dataB) {
    const ta = dataBRParaUtcMs(dataA);
    const tb = dataBRParaUtcMs(dataB);
    if (ta === null || tb === null) return 0;
    return ta - tb;
  }

  function diferencaDiasBR(dataInicioBR, dataFimBR) {
    const tIni = dataBRParaUtcMs(dataInicioBR);
    const tFim = dataBRParaUtcMs(dataFimBR);
    if (tIni === null || tFim === null) return null;
    return Math.round((tFim - tIni) / (1000 * 60 * 60 * 24));
  }

  function calcularDiasDecorridos(dataEmissao, refDate = new Date()) {
    const p = parseDataBR(dataEmissao);
    if (!p) return null;
    const hojeBR = getDataHojeRecifeBR(refDate);
    const diff = diferencaDiasBR(dataEmissao, hojeBR);
    return diff === null ? null : Math.max(0, diff);
  }

  function calcularDiasRestantes(dataVencimento, refDate = new Date()) {
    const p = parseDataBR(dataVencimento);
    if (!p) return null;
    const hojeBR = getDataHojeRecifeBR(refDate);
    return diferencaDiasBR(hojeBR, dataVencimento);
  }

  function classificarUrgencia(diasRestantes) {
    if (diasRestantes === null || diasRestantes === undefined) return 'normal';
    if (diasRestantes < 0) return 'vencida';
    if (diasRestantes <= 7) return 'urgente';
    return 'normal';
  }

  // ====== NORMALIZAÇÃO DE TIPO DE RECEITA (SUS RECIFE) ======
  function normalizarTipoReceita(tipoRaw, cabecalhoRaw = '', textoExtra = '') {
    const combinado = normText(`${tipoRaw || ''} ${cabecalhoRaw || ''} ${textoExtra || ''}`);
    const tNorm = normText(tipoRaw);

    if (
      tNorm === 'sisreg' ||
      tNorm === 'encaminhamento' ||
      tNorm.includes('ambulatorial') ||
      tNorm.includes('sisreg')
    ) {
      return {
        canonico: 'sisreg',
        legado: 'sisreg',
        eh_odonto: false,
        eh_controlado: false,
        lista: null,
        rotulo: 'SISREG / Encaminhamento'
      };
    }

    if (
      tNorm === 'notificacao_b' ||
      tNorm === 'azul' ||
      tNorm === 'receita_azul' ||
      combinado.includes('notificacao de receita b') ||
      combinado.includes('lista b1') ||
      combinado.includes('receita b1') ||
      combinado.includes('receita azul')
    ) {
      return {
        canonico: 'notificacao_b',
        legado: 'azul',
        eh_odonto: false,
        eh_controlado: true,
        lista: 'B1',
        rotulo: 'Notificação de Receita B (Lista B1)'
      };
    }

    if (
      tNorm === 'controle_especial' ||
      tNorm === 'receita_c1' ||
      combinado.includes('receituario de controle especial') ||
      combinado.includes('controle especial') ||
      combinado.includes('lista c1') ||
      combinado.includes('identificacao do comprador') ||
      combinado.includes('retencao da farmacia') ||
      combinado.includes('1a via retencao')
    ) {
      return {
        canonico: 'controle_especial',
        legado: 'controle_especial',
        eh_odonto: false,
        eh_controlado: true,
        lista: 'C1',
        rotulo: 'Receituário de Controle Especial (Lista C1)'
      };
    }

    const ehOdonto = tNorm === 'odonto' || tNorm.includes('odonto');
    return {
      canonico: 'comum',
      legado: ehOdonto ? 'odonto' : 'branca',
      eh_odonto: ehOdonto,
      eh_controlado: false,
      lista: null,
      rotulo: ehOdonto ? 'Receita Odontológica' : 'Receita Comum (Branca / e-SUS)'
    };
  }

  const RX_MEDS_CONTROLADOS = /\b(?:fluoxetina|sertralina|amitriptilina|nortriptilina|imipramina|clomipramina|paroxetina|citalopram|escitalopram|venlafaxina|desvenlafaxina|duloxetina|trazodona|mirtazapina|bupropiona|carbamazepina|oxcarbazepina|fenobarbital|fenitoina|acido valproico|valproato|divalproato|topiramato|lamotrigina|levetiracetam|gabapentina|pregabalina|haloperidol|risperidona|clorpromazina|levomepromazina|quetiapina|olanzapina|clozapina|sulpirida|aripiprazol|biperideno|carbonato de litio|clonazepam|diazepam|alprazolam|bromazepam|lorazepam|midazolam|nitrazepam|zolpidem|tramadol|codeina|morfina|metadona|metilfenidato|lisdexanfetamina)\b/;

  function contemMedicamentoControlado(texto) {
    const s = normText(texto);
    if (!s) return false;
    return RX_MEDS_CONTROLADOS.test(s);
  }

  function sugerirFormularioPecPrevia(previa, anexoAtivo = null) {
    const pr = previa && typeof previa === 'object' ? previa : {};
    const ext = pr.dados_extras && typeof pr.dados_extras === 'object' ? pr.dados_extras : {};
    const ocrAnx = anexoAtivo?.ocr && typeof anexoAtivo.ocr === 'object' ? anexoAtivo.ocr : null;
    const catAnx = normText(anexoAtivo?.categoria || '');
    const tipoAnxOcr = normText(ocrAnx?.tipo_documento || ocrAnx?.tipo_receita_canonico || ocrAnx?.tipo_receita || '');

    const medsAnx = String(ocrAnx?.medicamento || ocrAnx?.medicamentos_posologia || '').trim();
    const medsPrevia = String(pr.medicamentos || ext.medicamentos_posologia || '').trim();
    const medsTexto = medsAnx || medsPrevia;

    const textoContexto = normText([
      anexoAtivo?.rotulo,
      ocrAnx?.especialidade,
      ocrAnx?.tipo_documento,
      ocrAnx?.cabecalho_documento,
      ocrAnx?.observacoes,
      ocrAnx?.justificativa,
      !anexoAtivo ? ext.especialidade : '',
      !anexoAtivo ? pr.observacoes : '',
      !anexoAtivo ? ext.justificativa : ''
    ].filter(Boolean).join(' '));

    // 1. Citopatológico
    if (/citopatologic|papanicolau|preventivo|colo do utero/.test(textoContexto) ||
        /citopatologic|papanicolau|preventivo|colo do utero/.test(normText(ext.especialidade || ''))) {
      return { formKey: 'citopatologico', label: 'Citopatológico' };
    }

    // 1b. Mamografia (SISCAN)
    if (/mamografia|bi-?rads|rastreamento.*mama/.test(textoContexto) ||
        /mamografia|bi-?rads|rastreamento.*mama/.test(normText(ext.especialidade || ''))) {
      return { formKey: 'mamografia', label: 'Mamografia' };
    }

    // 2. Exames Laboratoriais
    const ehCatExame = catAnx === 'exame' || tipoAnxOcr === 'exame';
    const rxExameLab = /\b(?:exame laboratorial|exames laboratoriais|patologia clinica|hemograma|glicemia|colesterol|triglicerideos|sumario de urina|tsh|creatinina|ureia)\b/;
    if (ehCatExame || (!medsTexto && (rxExameLab.test(textoContexto) || rxExameLab.test(normText(ext.especialidade || ''))))) {
      return { formKey: 'exames-laboratoriais', label: 'Exames Lab.' };
    }

    // 3. Ficha Ambulatorial / SISREG
    const ehCatEnc = catAnx === 'encaminhamento' || catAnx === 'sisreg' || tipoAnxOcr === 'encaminhamento' || tipoAnxOcr === 'sisreg';
    const ehPrevSisreg = normText(pr.tipo_receita_canonico || pr.tipo_receita) === 'sisreg' ||
      normText(ext.destino_ia) === 'sisreg' ||
      normText(pr.classificacao?.categoria_destino) === 'sisreg' ||
      Boolean(ext.codigo_solicitacao) ||
      (!medsTexto && Boolean(ext.especialidade));
    if (ehCatEnc || (!anexoAtivo && ehPrevSisreg) || (ehPrevSisreg && catAnx !== 'controle_especial' && catAnx !== 'receita_azul' && !medsAnx)) {
      return { formKey: 'ficha-ambulatorial', label: 'Ficha Ambulatorial' };
    }

    // 4. Receituário de Controle Especial (C1 / B1 / Azul / cabeçalho ou substância controlada)
    const tipoAnxInfo = ocrAnx
      ? normalizarTipoReceita(
          ocrAnx.tipo_receita_canonico || ocrAnx.tipo_receita || ocrAnx.tipo_documento,
          ocrAnx.cabecalho_documento || '',
          `${ocrAnx.observacoes || ''} ${ocrAnx.medicamentos_posologia || ''}`
        )
      : null;
    const tipoPrevInfo = normalizarTipoReceita(
      pr.tipo_receita_canonico || pr.tipo_receita,
      ext.cabecalho_documento || '',
      `${pr.observacoes || ''} ${ext.medicamentos_posologia || ''}`
    );

    const ehCatControlado = catAnx === 'controle_especial' || catAnx === 'receita_azul' || catAnx === 'azul' || catAnx === 'notificacao_b';
    const ehOcrAnxControlado = Boolean(tipoAnxInfo && tipoAnxInfo.eh_controlado);
    const ehPrevControlada = !ehCatExame && !ehCatEnc && Boolean(pr.classificacao?.eh_controlado || tipoPrevInfo.eh_controlado);
    const medsAvaliarCtrl = medsAnx || medsPrevia;
    const ehMedControlado = contemMedicamentoControlado(medsAvaliarCtrl);

    if (ehCatControlado || ehOcrAnxControlado || ehPrevControlada || ehMedControlado) {
      return { formKey: 'controle-especial', label: 'Controle Especial' };
    }

    return { formKey: 'receituario', label: 'Receituário' };
  }

  // ====== PARSERS CLÍNICOS (TURNOS MÉDICOS E QUANTIDADES FRACIONADAS) ======
  function parsePosologiaTurnos(texto) {
    const s = String(texto || '').replace(/,/g, '.');
    // Padrão clássico SUS/e-SUS de turnos: "0 + 0 + 1", "1 + 0 + 1", "1 + 1 + 1", "1-0-1", "0,5 + 0 + 0,5"
    const m = s.match(/(?:^|[\s:(])(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)(?=$|[\s).,;a-zA-Z])/);
    if (m) {
      const n1 = Number(m[1]);
      const n2 = Number(m[2]);
      const n3 = Number(m[3]);
      const soma = n1 + n2 + n3;
      if (Number.isFinite(soma) && soma > 0 && soma <= 24) {
        return Number(soma.toFixed(2));
      }
    }
    const mHifen = s.match(/(?:^|[\s:(])([0-4](?:\.5)?)\s*-\s*([0-4](?:\.5)?)\s*-\s*([0-4](?:\.5)?)(?=$|[\s).,;a-zA-Z])/);
    if (mHifen) {
      const soma = Number(mHifen[1]) + Number(mHifen[2]) + Number(mHifen[3]);
      if (Number.isFinite(soma) && soma > 0 && soma <= 12) {
        return Number(soma.toFixed(2));
      }
    }
    return null;
  }

  function extrairDoseDiariaDeTrecho(trecho) {
    const turnos = parsePosologiaTurnos(trecho);
    if (turnos !== null && turnos > 0) return turnos;

    const s = normText(trecho);
    if (!s) return null;

    const mIntervalo = s.match(/(?:(\d+(?:[.,]\d+)?)\s*(?:cp|comp|comprimidos?|caps?|capsulas?|drageas?|unid(?:ades?)?)?\s*(?:de\s*)?)?(\d+)\s*\/\s*(\d+)\s*h/);
    if (mIntervalo) {
      const qtdTomada = mIntervalo[1] ? Number(mIntervalo[1].replace(',', '.')) : 1;
      const horas = Number(mIntervalo[2]);
      const horas2 = Number(mIntervalo[3]);
      const interval = horas > 0 && horas === horas2 ? horas : (horas > 0 ? horas : 0);
      if (interval > 0 && interval <= 24 && qtdTomada > 0) {
        return Number((qtdTomada * (24 / interval)).toFixed(2));
      }
    }

    const mVezes = s.match(/(?:(\d+(?:[.,]\d+)?)\s*(?:cp|comp|comprimidos?|caps?|capsulas?)?\s*)?(\d+)\s*x\s*(?:ao|por|\/)?\s*dia/);
    if (mVezes) {
      const qtdTomada = mVezes[1] ? Number(mVezes[1].replace(',', '.')) : 1;
      const vezes = Number(mVezes[2]);
      if (qtdTomada > 0 && vezes > 0 && vezes <= 12) {
        return Number((qtdTomada * vezes).toFixed(2));
      }
    }

    const mAoDia = s.match(/(\d+(?:[.,]\d+)?)\s*(?:cp|comp|comprimidos?|caps?|capsulas?)?\s*(?:ao|por)\s*dia/);
    if (mAoDia) {
      const dose = Number(mAoDia[1].replace(',', '.'));
      if (dose > 0 && dose <= 24) return dose;
    }

    if (/manha\s+e\s+noite|almoco\s+e\s+jantar/.test(s)) {
      return 2;
    }

    if (/uma vez ao dia|1x\s*(?:ao)?\s*dia|dose unica|1\s*x\s*dia|ao deitar|a noite|pela manha/.test(s)) {
      return 1;
    }

    return null;
  }

  function parseQuantidadeFracionada(trecho) {
    const raw = String(trecho || '');
    const s = normText(raw);
    if (!s) return null;

    // Ex.: "30 + 30", "30+30", "60 + 60", "30 + 30 + 30" (evitando turnos 1+0+1 / 0+0+1 onde valores <= 5)
    const mSoma = s.match(/(?:^|[\s:\-(])(\d{2,3}(?:\s*\+\s*\d{2,3}){1,5})(?:\s*(?:cp|comp|comprimidos?|caps?|capsulas?|unid(?:ades?)?))?(?=$|[\s).,;\/])/);
    if (mSoma) {
      const partes = mSoma[1].split('+').map(x => parseInt(x.trim(), 10)).filter(n => Number.isFinite(n) && n >= 10);
      if (partes.length >= 2) {
        const total = partes.reduce((a, b) => a + b, 0);
        const cota = partes[0];
        return {
          quantidade_total: total,
          cota_mensal: cota,
          ciclos_prescritos: partes.length
        };
      }
    }

    // Ex.: "2 caixas de 30 cp", "2 cx com 30", "2x 30 cp"
    const mCaixas = s.match(/(\d+)\s*(?:cx|caixas?|frascos?|cartelas?|x)\s*(?:de|com)?\s*(\d{2,3})\s*(?:cp|comp|comprimidos?|caps?|capsulas?)?/);
    if (mCaixas) {
      const mult = parseInt(mCaixas[1], 10);
      const porCx = parseInt(mCaixas[2], 10);
      if (mult >= 1 && mult <= 12 && porCx >= 5) {
        return {
          quantidade_total: mult * porCx,
          cota_mensal: porCx,
          ciclos_prescritos: mult
        };
      }
    }

    // Ex.: "30 cp/mês", "60 comprimidos por mês"
    const mMensal = s.match(/(\d{1,3})\s*(?:cp|comp|comprimidos?|caps?|capsulas?|unid(?:ades?)?)\s*(?:\/|\s*por\s*|\s*ao\s*)mes/);
    if (mMensal) {
      const cota = parseInt(mMensal[1], 10);
      if (cota > 0) {
        return {
          quantidade_total: null,
          cota_mensal: cota,
          ciclos_prescritos: null,
          indica_continuo: true
        };
      }
    }

    // Quantidade simples: "30 cp", "60 comprimidos"
    const mSimples = s.match(/(?:^|\s|\-|quant(?:idade)?[:\s]*)(\d{1,4})\s*(?:cp|comp|comprimidos?|caps?|capsulas?|drageas?|unid(?:ades?)?)(?=$|[\s).,;\/])/);
    if (mSimples) {
      const qtd = parseInt(mSimples[1], 10);
      if (qtd > 0 && qtd <= 2000) {
        return {
          quantidade_total: qtd,
          cota_mensal: null,
          ciclos_prescritos: null
        };
      }
    }

    return null;
  }

  function detectarUsoContinuo(trecho) {
    const s = normText(trecho);
    if (!s) return false;
    return /uso\s+continuo|tratamento\s+continuo|periodo\s+indeterminado|tempo\s+indeterminado|uso\s+cronico|(?:\d+\s*(?:cp|comp|comprimidos?)\s*(?:\/|por|ao)\s*mes)|\bmensalmente\b/.test(s);
  }

  function extrairDuracaoDiasTexto(trecho) {
    const s = normText(trecho);
    if (!s) return null;
    const mDias = s.match(/(?:por|durante|uso\s+por)\s+(\d+)\s*dias?/);
    if (mDias) {
      const d = parseInt(mDias[1], 10);
      if (d >= 1 && d <= 3650) return d;
    }
    const mMeses = s.match(/(?:por|durante)\s+(\d+)\s*mes(?:es)?/);
    if (mMeses) {
      const m = parseInt(mMeses[1], 10);
      if (m >= 1 && m <= 24) return m * 30;
    }
    return null;
  }

  function normalizarEventosItem(eventosRaw, quantidadeJaRetirada = null, dataUltimaRetirada = null, dataEmissaoFallback = null) {
    const lista = Array.isArray(eventosRaw) ? eventosRaw : [];
    const out = [];
    for (let i = 0; i < lista.length; i++) {
      const ev = lista[i];
      if (!ev || typeof ev !== 'object') continue;
      const tipoNorm = normText(ev.tipo || ev.acao);
      const isFalta = tipoNorm === 'falta_f' || tipoNorm === 'falta' || tipoNorm === 'f';
      const tipo = isFalta ? 'falta_f' : 'retirada';
      const dataStr = parseDataBR(ev.data) ? String(ev.data).trim() : null;
      if (!dataStr) continue;
      const qtd = tipo === 'falta_f' ? 0 : Math.max(0, Number(ev.quantidade) || 0);
      if (tipo === 'retirada' && qtd <= 0) continue;
      out.push({
        id: String(ev.id || `ev_${i + 1}`),
        tipo,
        data: dataStr,
        quantidade: qtd,
        unidade: String(ev.unidade || (tipo === 'falta_f' ? 'USF Chico Mendes' : 'Farmácia SUS')).trim().slice(0, 100),
        observacao: ev.observacao ? String(ev.observacao).trim().slice(0, 200) : null,
        criado_em: ev.criado_em || null
      });
    }

    if (out.length === 0 && quantidadeJaRetirada !== null && quantidadeJaRetirada !== undefined && quantidadeJaRetirada !== '') {
      const qtdLeg = Number(quantidadeJaRetirada);
      if (Number.isFinite(qtdLeg) && qtdLeg > 0) {
        const dataRet = parseDataBR(dataUltimaRetirada) ? dataUltimaRetirada : (parseDataBR(dataEmissaoFallback) ? dataEmissaoFallback : null);
        if (dataRet) {
          out.push({
            id: 'ev_legado_1',
            tipo: 'retirada',
            data: dataRet,
            quantidade: qtdLeg,
            unidade: 'Farmácia (informado na receita)',
            observacao: 'Importado da leitura/cadastro inicial',
            criado_em: null
          });
        }
      }
    }

    out.sort((a, b) => {
      const cmp = compararDataBR(a.data, b.data);
      if (cmp !== 0) return cmp;
      return String(a.criado_em || a.id).localeCompare(String(b.criado_em || b.id));
    });
    return out;
  }

  function gerarIdMedicamento(nome, idx) {
    const slug = normText(nome).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
    return `med_${idx + 1}${slug ? '_' + slug : ''}`;
  }

  function parseLinhaParaMedicamento(linha, idx, observacoesGlobais = '') {
    const clean = String(linha || '').replace(/^\s*\d+\s*[\)\.\-]\s*/, '').trim();
    if (!clean) return null;
    const trechoCompleto = `${clean} ${observacoesGlobais || ''}`;
    const fracao = parseQuantidadeFracionada(clean);
    const dose = extrairDoseDiariaDeTrecho(clean);
    const duracaoDias = extrairDuracaoDiasTexto(clean) || extrairDuracaoDiasTexto(observacoesGlobais);
    const ehContinuo = detectarUsoContinuo(trechoCompleto) || Boolean(fracao?.indica_continuo);

    // Extrair nome limpo até o separador de posologia (- / : / qtd)
    let nomeMed = clean
      .split(/\s+[-–:]\s+/)[0]
      .replace(/\s+\d+(?:\s*\+\s*\d+)*\s*(?:cp|comp|comprimidos?|caps?|capsulas?|drageas?|unid(?:ades?)?).*$/i, '')
      .replace(/\s*\([^)]*(?:uso|tomar|cp|comp|dia|h)\b[^)]*\)/gi, '')
      .trim();
    if (!nomeMed) nomeMed = clean.slice(0, 80);

    const qtdTotal = fracao?.quantidade_total || (fracao?.cota_mensal && ehContinuo ? fracao.cota_mensal : null);
    let cotaMensal = fracao?.cota_mensal || null;
    if (!cotaMensal && ehContinuo) {
      if (dose && dose > 0) cotaMensal = Math.round(dose * 30);
      else if (qtdTotal && qtdTotal <= 180) cotaMensal = qtdTotal;
    }

    return {
      id: gerarIdMedicamento(nomeMed, idx),
      medicamento: nomeMed,
      tipo_uso: ehContinuo ? 'continuo' : 'definido',
      doses_por_dia: dose || null,
      quantidade_total: qtdTotal || null,
      cota_mensal: cotaMensal || null,
      duracao_dias: duracaoDias || null,
      posologia_texto: clean,
      eventos: []
    };
  }

  function normalizarItensMedicamentos(itensRaw, {
    medicamentosTexto = '',
    textoPosologia = '',
    observacoes = '',
    dataEmissao = null
  } = {}) {
    const out = [];
    const rawArr = Array.isArray(itensRaw) ? itensRaw : [];

    for (let i = 0; i < rawArr.length; i++) {
      const it = rawArr[i];
      if (!it || typeof it !== 'object') continue;
      const nome = String(it.medicamento || it.nome || '').trim();
      if (!nome && !it.posologia_texto) continue;

      const textoIt = `${nome} ${it.posologia_texto || ''} ${it.regime || ''} ${observacoes || ''}`;
      const fracao = parseQuantidadeFracionada(`${it.quantidade_texto || ''} ${it.posologia_texto || ''}`);
      const doseParsed = extrairDoseDiariaDeTrecho(it.posologia_texto || textoIt);

      const doseNum = Number(it.doses_por_dia ?? it.dose_diaria);
      const doses_por_dia = (Number.isFinite(doseNum) && doseNum > 0) ? doseNum : (doseParsed || null);

      const qtdNum = Number(it.quantidade_total);
      let quantidade_total = (Number.isFinite(qtdNum) && qtdNum > 0) ? qtdNum : (fracao?.quantidade_total || null);

      const cotaNum = Number(it.cota_mensal);
      let cota_mensal = (Number.isFinite(cotaNum) && cotaNum > 0) ? cotaNum : (fracao?.cota_mensal || null);

      const tipoUsoRaw = normText(it.tipo_uso || it.regime);
      const ehContinuo = tipoUsoRaw === 'continuo' ||
        detectarUsoContinuo(textoIt) ||
        Boolean(fracao?.indica_continuo) ||
        (!quantidade_total && Boolean(cota_mensal));

      if (ehContinuo && !cota_mensal) {
        if (doses_por_dia && doses_por_dia > 0) cota_mensal = Math.round(doses_por_dia * 30);
        else if (quantidade_total && quantidade_total <= 180) cota_mensal = quantidade_total;
      }
      if (ehContinuo && !quantidade_total && cota_mensal) {
        quantidade_total = cota_mensal * 6;
      }

      const durNum = Number(it.duracao_dias);
      const duracao_dias = (Number.isFinite(durNum) && durNum > 0)
        ? Math.floor(durNum)
        : (extrairDuracaoDiasTexto(it.posologia_texto || '') || null);

      const eventos = normalizarEventosItem(
        it.eventos,
        it.quantidade_ja_retirada,
        it.data_ultima_retirada,
        dataEmissao
      );

      out.push({
        id: String(it.id || gerarIdMedicamento(nome || `Item ${i + 1}`, i)),
        medicamento: nome || `Medicamento ${i + 1}`,
        tipo_uso: ehContinuo ? 'continuo' : 'definido',
        doses_por_dia,
        quantidade_total,
        cota_mensal,
        duracao_dias,
        posologia_texto: it.posologia_texto ? String(it.posologia_texto).trim() : null,
        eventos
      });
    }

    if (out.length > 0) return out;

    const linhasPos = String(textoPosologia || '')
      .split(/\n+/)
      .map(s => s.trim())
      .filter(Boolean);
    if (linhasPos.length > 0) {
      linhasPos.forEach((linha, idx) => {
        const parsed = parseLinhaParaMedicamento(linha, idx, observacoes);
        if (parsed) out.push(parsed);
      });
      if (out.length > 0) return out;
    }

    const itensMeds = String(medicamentosTexto || '')
      .split(/[,;\n]+/)
      .map(s => s.trim())
      .filter(Boolean);
    itensMeds.forEach((linha, idx) => {
      const parsed = parseLinhaParaMedicamento(linha, idx, observacoes);
      if (parsed) out.push(parsed);
    });

    return out;
  }

  // ====== MOTOR CENTRAL DE CÁLCULO POR MEDICAMENTO ======
  function calcularEstadoMedicamento(itemRaw, {
    tipo_receita_canonico = 'comum',
    data_emissao = null,
    refDate = new Date()
  } = {}) {
    const item = normalizarItensMedicamentos([itemRaw], { dataEmissao: data_emissao })[0] || {
      id: 'med_1',
      medicamento: 'Medicamento',
      tipo_uso: 'definido',
      doses_por_dia: null,
      quantidade_total: null,
      cota_mensal: null,
      duracao_dias: null,
      posologia_texto: null,
      eventos: []
    };

    const hojeBR = getDataHojeRecifeBR(refDate);
    const dataValida = Boolean(parseDataBR(data_emissao));
    const eventos = item.eventos || [];
    const retiradas = eventos.filter(e => e.tipo === 'retirada' && e.quantidade > 0);
    const faltas = eventos.filter(e => e.tipo === 'falta_f');
    const ultimaRetirada = retiradas.length > 0 ? retiradas[retiradas.length - 1] : null;
    const ultimoEvento = eventos.length > 0 ? eventos[eventos.length - 1] : null;

    // Evento "F" NUNCA abate saldo nem inicia ciclo de 30 dias
    const total_entregue = retiradas.reduce((acc, r) => acc + Number(r.quantidade || 0), 0);

    const ehControlado = tipo_receita_canonico === 'controle_especial' || tipo_receita_canonico === 'notificacao_b';
    const dosesDia = Number(item.doses_por_dia) > 0 ? Number(item.doses_por_dia) : null;
    const qtdPrescrita = Number(item.quantidade_total) > 0 ? Number(item.quantidade_total) : null;
    const cotaMensal = Number(item.cota_mensal) > 0 ? Number(item.cota_mensal) : null;

    let tipoUsoEfetivo = item.tipo_uso === 'continuo' ? 'continuo' : 'definido';
    let dias_validade_total = null;
    let data_limite_primeira_retirada = null;
    let data_validade_maxima = null;
    let data_vencimento = null;
    let vencida_sem_primeira_retirada = false;
    let total_autorizado = null;
    let cota_mensal_efetiva = cotaMensal;
    let ciclos_totais = null;
    let ciclos_utilizados = retiradas.length;
    let ciclos_restantes = null;
    let regra_validade = '';

    if (ehControlado) {
      // C1 / B1: 30 dias corridos para 1ª dispensação; teto legal de 60 dias com ciclos 30/30
      let diasCalc = null;
      if (item.duracao_dias > 0) {
        diasCalc = Math.min(60, item.duracao_dias);
      } else if (qtdPrescrita && dosesDia) {
        diasCalc = Math.min(60, Math.max(1, Math.floor(qtdPrescrita / dosesDia)));
      } else if (cotaMensal && qtdPrescrita && qtdPrescrita > cotaMensal) {
        diasCalc = 60;
      } else {
        diasCalc = 60;
      }
      dias_validade_total = diasCalc;

      if (!cota_mensal_efetiva) {
        if (dosesDia) cota_mensal_efetiva = Math.round(dosesDia * 30);
        else if (qtdPrescrita && dias_validade_total > 30) cota_mensal_efetiva = Math.ceil(qtdPrescrita / 2);
        else if (qtdPrescrita) cota_mensal_efetiva = qtdPrescrita;
      }

      if (qtdPrescrita && dosesDia) {
        total_autorizado = Math.min(qtdPrescrita, Math.round(dosesDia * 60));
      } else if (qtdPrescrita) {
        total_autorizado = qtdPrescrita;
      } else if (cota_mensal_efetiva) {
        total_autorizado = cota_mensal_efetiva * Math.max(1, Math.min(2, Math.ceil(dias_validade_total / 30)));
      }

      ciclos_totais = dias_validade_total > 30 ? 2 : 1;
      ciclos_restantes = Math.max(0, ciclos_totais - ciclos_utilizados);

      if (dataValida) {
        data_limite_primeira_retirada = adicionarDiasDataBR(data_emissao, 30);
        data_validade_maxima = adicionarDiasDataBR(data_emissao, dias_validade_total);
        if (retiradas.length === 0 && compararDataBR(hojeBR, data_limite_primeira_retirada) > 0) {
          vencida_sem_primeira_retirada = true;
          data_vencimento = data_limite_primeira_retirada;
          regra_validade = 'Vencida — sem 1ª retirada em 30 dias corridos da emissão';
        } else {
          data_vencimento = data_validade_maxima;
          regra_validade = dias_validade_total > 30
            ? `Controlado (teto ${dias_validade_total}d · ciclos 30/30 · 1ª retirada até ${data_limite_primeira_retirada})`
            : `Controlado (${dias_validade_total}d · prazo 30d para 1ª retirada)`;
        }
      } else {
        regra_validade = `Controlado (1ª retirada em até 30d · teto ${dias_validade_total}d)`;
      }
    } else if (tipoUsoEfetivo === 'continuo') {
      // Receita Comum (Branca / e-SUS) — Uso Contínuo (6 meses, ciclos de 30 em 30 dias)
      ciclos_totais = 6;
      ciclos_restantes = Math.max(0, 6 - ciclos_utilizados);
      if (!cota_mensal_efetiva) {
        if (dosesDia) cota_mensal_efetiva = Math.round(dosesDia * 30);
        else if (qtdPrescrita) cota_mensal_efetiva = qtdPrescrita;
      }
      if (cota_mensal_efetiva) {
        total_autorizado = cota_mensal_efetiva * 6;
      } else if (qtdPrescrita) {
        total_autorizado = qtdPrescrita;
      }
      if (dataValida) {
        data_validade_maxima = calcularDataVencimento(data_emissao, 6);
        data_vencimento = data_validade_maxima;
        dias_validade_total = diferencaDiasBR(data_emissao, data_vencimento);
      } else {
        dias_validade_total = 180;
      }
      regra_validade = cota_mensal_efetiva
        ? `Uso contínuo (6 meses · 6 ciclos de ${cota_mensal_efetiva} cp/mês)`
        : 'Uso contínuo (validade total de 6 meses · retiradas 30/30d)';
    } else {
      // Receita Comum (Branca) — Tratamento com Prazo Definido (Quantidade Fechada)
      let diasTrat = null;
      if (qtdPrescrita && dosesDia) {
        diasTrat = Math.max(1, Math.floor(qtdPrescrita / dosesDia));
      } else if (item.duracao_dias > 0) {
        diasTrat = item.duracao_dias;
      }
      dias_validade_total = diasTrat;
      total_autorizado = qtdPrescrita || (diasTrat && dosesDia ? Math.round(diasTrat * dosesDia) : null);

      if (diasTrat && dataValida) {
        data_vencimento = adicionarDiasDataBR(data_emissao, diasTrat);
        data_validade_maxima = data_vencimento;
        const doseFmt = dosesDia ? (Number.isInteger(dosesDia) ? String(dosesDia) : String(Number(dosesDia.toFixed(1)))) : null;
        regra_validade = (qtdPrescrita && doseFmt)
          ? `Prazo definido: ${diasTrat} dias (${qtdPrescrita} ÷ ${doseFmt}/dia)`
          : `Prazo definido: ${diasTrat} dias`;
      } else if (diasTrat) {
        regra_validade = `Prazo definido: ${diasTrat} dias (informe a Data de Emissão)`;
      } else {
        regra_validade = 'Informe quantidade total + doses/dia (ou marque Uso Contínuo)';
      }
    }

    const dias_restantes = data_vencimento ? calcularDiasRestantes(data_vencimento, refDate) : null;
    const dias_para_primeira_retirada = (ehControlado && data_limite_primeira_retirada && retiradas.length === 0)
      ? calcularDiasRestantes(data_limite_primeira_retirada, refDate)
      : null;

    const vencidaPorData = Boolean(
      vencida_sem_primeira_retirada ||
      (dias_restantes !== null && dias_restantes < 0)
    );

    // Saldo 1: Saldo a Retirar na Rede (Farmácia)
    const saldo_a_retirar_bruto = total_autorizado !== null
      ? Math.max(0, total_autorizado - total_entregue)
      : null;
    const saldo_a_retirar = vencidaPorData ? 0 : saldo_a_retirar_bruto;

    // Saldo 2: Comprimidos Restantes de Uso (Saldo Estimado em Casa Hoje)
    // Calculado EXCLUSIVAMENTE com base na última retirada efetiva (ignorando "F")
    let saldo_em_casa_hoje = 0;
    let dias_em_casa_restantes = 0;
    let data_termino_em_casa = null;
    let proxima_data_retirada = null;
    let dias_para_proxima_retirada = null;

    if (ultimaRetirada) {
      if (dosesDia) {
        const diasDesdeUltima = Math.max(0, diferencaDiasBR(ultimaRetirada.data, hojeBR) || 0);
        saldo_em_casa_hoje = Math.max(0, Math.round(ultimaRetirada.quantidade - (diasDesdeUltima * dosesDia)));
        const duracaoUltimaDias = Math.floor(ultimaRetirada.quantidade / dosesDia);
        data_termino_em_casa = duracaoUltimaDias > 0 ? adicionarDiasDataBR(ultimaRetirada.data, duracaoUltimaDias) : ultimaRetirada.data;
        dias_em_casa_restantes = saldo_em_casa_hoje > 0 ? Math.ceil(saldo_em_casa_hoje / dosesDia) : 0;
      } else {
        saldo_em_casa_hoje = null;
      }

      if (!vencidaPorData && (saldo_a_retirar === null || saldo_a_retirar > 0)) {
        proxima_data_retirada = adicionarDiasDataBR(ultimaRetirada.data, 30);
        dias_para_proxima_retirada = proxima_data_retirada ? diferencaDiasBR(hojeBR, proxima_data_retirada) : null;
      }
    }

    const concluidaSemSaldo = Boolean(
      total_entregue > 0 &&
      saldo_a_retirar !== null &&
      saldo_a_retirar <= 0 &&
      (saldo_em_casa_hoje === 0 || saldo_em_casa_hoje === null)
    );

    const emFaltaAtiva = Boolean(
      !vencidaPorData &&
      ultimoEvento &&
      ultimoEvento.tipo === 'falta_f' &&
      (saldo_a_retirar === null || saldo_a_retirar > 0)
    );

    const aguardandoCiclo30 = Boolean(
      !vencidaPorData &&
      !emFaltaAtiva &&
      ultimaRetirada &&
      dias_para_proxima_retirada !== null &&
      dias_para_proxima_retirada > 0 &&
      (saldo_a_retirar === null || saldo_a_retirar > 0)
    );

    const entregueCicloAtivo = Boolean(
      !vencidaPorData &&
      !emFaltaAtiva &&
      ultimaRetirada &&
      ((saldo_em_casa_hoje !== null && saldo_em_casa_hoje > 0) || (saldo_a_retirar !== null && saldo_a_retirar <= 0))
    );

    let status_dispensacao = 'pronto_retirada';
    let badge_label = 'Disponível p/ Retirada';
    let alerta_rede = null;

    if (vencidaPorData || concluidaSemSaldo) {
      status_dispensacao = 'vencida_concluida';
      badge_label = vencidaPorData ? 'Vencida / Concluída' : 'Concluída (Saldo Entregue)';
    } else if (emFaltaAtiva) {
      status_dispensacao = 'falta_f';
      badge_label = 'Falta ("F") - Retirar na Rede';
      alerta_rede = 'Falta na Unidade ("F") — Liberado para retirada em outra farmácia da rede do Recife';
    } else if (aguardandoCiclo30) {
      status_dispensacao = 'aguardando_ciclo';
      badge_label = 'Aguardando Ciclo (30 dias)';
    } else if (entregueCicloAtivo) {
      status_dispensacao = 'entregue_ciclo_ativo';
      badge_label = 'Entregue (Ciclo Ativo)';
    }

    const urgencia = (vencidaPorData || concluidaSemSaldo)
      ? 'vencida'
      : (dias_para_primeira_retirada !== null && dias_para_primeira_retirada <= 7)
        ? 'urgente'
        : classificarUrgencia(dias_restantes);

    let estimativa_automatica = false;
    let saldo_em_casa_auto = null;
    let ciclos_restantes_auto = null;
    let saldo_a_retirar_auto = null;
    let proxima_retirada_auto = null;
    let data_termino_auto = null;

    if (retiradas.length === 0 && dataValida && !vencidaPorData) {
      estimativa_automatica = true;
      const diasDesdeEmissao = Math.max(0, diferencaDiasBR(data_emissao, hojeBR) || 0);
      if (ciclos_totais && ciclos_totais > 1) {
        const cicloAtual = Math.min(ciclos_totais, Math.floor(diasDesdeEmissao / 30) + 1);
        const diasNoCiclo = diasDesdeEmissao % 30;
        const cotaCiclo = cota_mensal_efetiva || (dosesDia ? Math.round(dosesDia * 30) : null);
        saldo_em_casa_auto = (cotaCiclo && dosesDia) ? Math.max(0, Math.round(cotaCiclo - diasNoCiclo * dosesDia)) : null;
        ciclos_restantes_auto = Math.max(0, ciclos_totais - cicloAtual);
        saldo_a_retirar_auto = cotaCiclo ? cotaCiclo * ciclos_restantes_auto : null;
        proxima_retirada_auto = ciclos_restantes_auto > 0 ? adicionarDiasDataBR(data_emissao, cicloAtual * 30) : null;
        const terminoCalc = adicionarDiasDataBR(data_emissao, cicloAtual * 30);
        data_termino_auto = (terminoCalc && data_vencimento && compararDataBR(terminoCalc, data_vencimento) > 0)
          ? data_vencimento
          : terminoCalc;
      } else {
        saldo_em_casa_auto = (total_autorizado && dosesDia) ? Math.max(0, Math.round(total_autorizado - diasDesdeEmissao * dosesDia)) : null;
        ciclos_restantes_auto = 0;
        saldo_a_retirar_auto = 0;
        proxima_retirada_auto = null;
        data_termino_auto = data_vencimento;
      }
    }

    return {
      ...item,
      tipo_uso: tipoUsoEfetivo,
      doses_por_dia: dosesDia,
      quantidade_total: qtdPrescrita,
      cota_mensal: cota_mensal_efetiva,
      total_autorizado,
      total_entregue,
      qtd_faltas_f: faltas.length,
      dias_validade_total,
      data_limite_primeira_retirada,
      dias_para_primeira_retirada,
      data_vencimento,
      dias_restantes,
      vencida: vencidaPorData,
      vencida_sem_primeira_retirada,
      urgencia,
      regra_validade,
      saldo_a_retirar,
      ciclos_totais,
      ciclos_utilizados,
      ciclos_restantes,
      saldo_em_casa_hoje,
      dias_em_casa_restantes,
      data_termino_em_casa,
      ultima_retirada: ultimaRetirada,
      ultimo_evento: ultimoEvento,
      proxima_data_retirada,
      dias_para_proxima_retirada,
      status_dispensacao,
      badge_label,
      alerta_rede,
      estimativa_automatica,
      saldo_em_casa_auto,
      ciclos_restantes_auto,
      saldo_a_retirar_auto,
      proxima_retirada_auto,
      data_termino_auto
    };
  }

  // ====== AVALIAÇÃO UNIFICADA DA RECEITA (SCANNER == FILA == MODAL) ======
  function avaliarReceitaUnificada({
    tipo_receita = 'branca',
    cabecalho_documento = '',
    medicamentos = '',
    texto_posologia = '',
    observacoes = '',
    data_emissao = null,
    data_emissao_ilegivel = false,
    itens_medicamentos = null,
    refDate = new Date()
  } = {}) {
    const tipoInfo = normalizarTipoReceita(
      tipo_receita,
      cabecalho_documento,
      `${observacoes || ''} ${texto_posologia || ''}`
    );

    if (tipoInfo.canonico === 'sisreg') {
      return {
        tipo_receita_canonico: 'sisreg',
        tipo_receita: 'sisreg',
        tipo_rotulo: tipoInfo.rotulo,
        data_emissao: data_emissao || null,
        data_emissao_valida: Boolean(parseDataBR(data_emissao)),
        exige_confirmacao_data: false,
        data_vencimento: null,
        dias_restantes: null,
        urgencia: 'normal',
        status_validade_label: 'Regulação (SISREG)',
        regra_validade: 'Encaminhamento / Regulação Ambulatorial',
        itens_avaliados: [],
        tem_falta_f: false,
        saldo_comprimidos: null
      };
    }

    const itensNorm = normalizarItensMedicamentos(itens_medicamentos, {
      medicamentosTexto: medicamentos,
      textoPosologia: texto_posologia,
      observacoes,
      dataEmissao: data_emissao
    });

    const dataEmissaoValida = Boolean(parseDataBR(data_emissao));
    const exige_confirmacao_data = Boolean(data_emissao_ilegivel || !dataEmissaoValida);

    // Avaliar cada medicamento individualmente; se ainda não houver itens informados mas tipo for controlado/continuo, avaliar item sintético de documento
    const baseParaAvaliar = itensNorm.length > 0
      ? itensNorm
      : [{
          id: 'med_1',
          medicamento: String(medicamentos || '').trim() || 'Item da Receita',
          tipo_uso: detectarUsoContinuo(`${texto_posologia || ''} ${observacoes || ''}`) ? 'continuo' : 'definido',
          doses_por_dia: extrairDoseDiariaDeTrecho(`${texto_posologia || ''} ${observacoes || ''}`),
          quantidade_total: parseQuantidadeFracionada(`${texto_posologia || ''} ${observacoes || ''}`)?.quantidade_total || null,
          cota_mensal: parseQuantidadeFracionada(`${texto_posologia || ''} ${observacoes || ''}`)?.cota_mensal || null,
          duracao_dias: extrairDuracaoDiasTexto(`${texto_posologia || ''} ${observacoes || ''}`),
          eventos: []
        }];

    const itens_avaliados = baseParaAvaliar.map(it =>
      calcularEstadoMedicamento(it, {
        tipo_receita_canonico: tipoInfo.canonico,
        data_emissao,
        refDate
      })
    );

    const comVencimento = itens_avaliados.filter(it => it.data_vencimento);
    comVencimento.sort((a, b) => compararDataBR(a.data_vencimento, b.data_vencimento));
    const refValidade = comVencimento[0] || itens_avaliados[0] || null;

    const todosVencidosOuConcluidos = itens_avaliados.length > 0 &&
      itens_avaliados.every(it => it.status_dispensacao === 'vencida_concluida');
    const algumUrgente = itens_avaliados.some(it => it.urgencia === 'urgente');
    const algumVencido = itens_avaliados.some(it => it.vencida);

    const data_vencimento = refValidade?.data_vencimento || null;
    const dias_restantes = refValidade?.dias_restantes ?? null;

    let urgencia = 'normal';
    let status_validade_label = 'Válida';
    if (exige_confirmacao_data) {
      urgencia = 'pendente';
      status_validade_label = 'Confirmar Data de Emissão';
    } else if (todosVencidosOuConcluidos || algumVencido) {
      urgencia = 'vencida';
      status_validade_label = 'Vencida / Concluída';
    } else if (algumUrgente || (dias_restantes !== null && dias_restantes <= 7)) {
      urgencia = 'urgente';
      status_validade_label = dias_restantes !== null
        ? `Próxima do Vencimento (${dias_restantes}d)`
        : 'Próxima do Vencimento';
    } else if (!data_vencimento) {
      urgencia = 'pendente';
      status_validade_label = 'Informe Posologia / Regime';
    } else {
      urgencia = 'normal';
      status_validade_label = `Válida (${dias_restantes}d)`;
    }

    const tem_falta_f = itens_avaliados.some(it => it.status_dispensacao === 'falta_f');
    const tem_aguardando_ciclo = itens_avaliados.some(it => it.status_dispensacao === 'aguardando_ciclo');

    // Compatibilidade com cards de saldo existentes + detalhamento por item
    const principalSaldo = itens_avaliados.find(it => it.saldo_a_retirar !== null || it.total_entregue > 0 || it.quantidade_total > 0) || null;
    let saldo_comprimidos = null;
    if (principalSaldo) {
      const partesResumo = [];
      if (principalSaldo.status_dispensacao === 'falta_f') {
        partesResumo.push('Falta ("F") - Retirar na Rede');
      }
      if (principalSaldo.saldo_a_retirar !== null) {
        partesResumo.push(`A retirar na rede: ${principalSaldo.saldo_a_retirar} cp`);
      }
      if (principalSaldo.ultima_retirada && principalSaldo.saldo_em_casa_hoje !== null) {
        partesResumo.push(`Em casa hoje: ${principalSaldo.saldo_em_casa_hoje} cp`);
      }
      if (principalSaldo.proxima_data_retirada) {
        partesResumo.push(`Próx. ciclo: ${principalSaldo.proxima_data_retirada}`);
      }
      saldo_comprimidos = {
        ainda_tem: Boolean((principalSaldo.saldo_a_retirar !== null && principalSaldo.saldo_a_retirar > 0) || (principalSaldo.saldo_em_casa_hoje > 0)),
        comprimidos_restantes_est: principalSaldo.saldo_em_casa_hoje ?? 0,
        dias_restantes_est: principalSaldo.dias_em_casa_restantes ?? principalSaldo.dias_restantes ?? 0,
        falta_receber: principalSaldo.saldo_a_retirar,
        itens: itens_avaliados,
        resumo: partesResumo.join(' · ') || principalSaldo.regra_validade
      };
    }

    return {
      tipo_receita_canonico: tipoInfo.canonico,
      tipo_receita: tipoInfo.legado,
      eh_odonto: tipoInfo.eh_odonto,
      eh_controlado: tipoInfo.eh_controlado,
      tipo_rotulo: tipoInfo.rotulo,
      lista_controlado: tipoInfo.lista,
      data_emissao: data_emissao || null,
      data_emissao_valida: dataEmissaoValida,
      exige_confirmacao_data,
      data_vencimento,
      dias_restantes,
      dias_tratamento: refValidade?.dias_validade_total || null,
      data_limite_legal: refValidade?.data_validade_maxima || data_vencimento,
      data_limite_primeira_retirada: refValidade?.data_limite_primeira_retirada || null,
      urgencia,
      status_validade_label,
      regra_validade: refValidade?.regra_validade || 'Informe posologia e data de emissão',
      itens_medicamentos: itensNorm,
      itens_avaliados,
      tem_falta_f,
      tem_aguardando_ciclo,
      saldo_comprimidos
    };
  }

  return {
    normText,
    parseDataBR,
    formatarDataBRDeUTC,
    getDataHojeRecifeBR,
    calcularDataVencimento,
    adicionarDiasDataBR,
    compararDataBR,
    diferencaDiasBR,
    calcularDiasDecorridos,
    calcularDiasRestantes,
    classificarUrgencia,
    normalizarTipoReceita,
    contemMedicamentoControlado,
    sugerirFormularioPecPrevia,
    parsePosologiaTurnos,
    extrairDoseDiariaDeTrecho,
    parseQuantidadeFracionada,
    detectarUsoContinuo,
    extrairDuracaoDiasTexto,
    normalizarEventosItem,
    normalizarItensMedicamentos,
    calcularEstadoMedicamento,
    avaliarReceitaUnificada
  };
});
