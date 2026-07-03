/**
 * pdf-generator.js — Agente C: Gerador de Recibo Fiscal em PDF
 * Portal do Doador AASIR
 *
 * Dependência externa (adicionar ANTES deste arquivo):
 *   <script src="https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js"></script>
 *
 * Global exposto:  window.AasirReceipt = { generate }
 * Assinatura:      async generate(sb, user, donation) → void
 *
 *   sb       — cliente Supabase (state.sb)
 *   user     — objeto do usuário autenticado (state.user)
 *   donation — linha de donor_donations (requer status === 'paid')
 */

(function () {
  'use strict';

  /* ─────────────────────────────────────────────────────────────────────────
   * PALETA (espelha as variáveis CSS do portal para coerência visual)
   * ───────────────────────────────────────────────────────────────────────── */
  var ACCENT     = '#446e4a';
  var LINE       = '#dce4ec';
  var SURFACE    = '#ffffff';
  var INK        = '#101317';
  var SLATE      = '#465260';
  var SUBTLE_BG  = '#eef6f7';

  // Mesmos valores em RGB para jsPDF
  var RGB_ACCENT = [68, 110, 74];
  var RGB_INK    = [16, 19, 23];
  var RGB_SLATE  = [70, 82, 96];
  var RGB_MUTED  = [107, 119, 134];
  var RGB_LINE   = [220, 228, 236];
  var RGB_SUBTLE = [238, 246, 247];
  var RGB_WHITE  = [255, 255, 255];

  /* ─────────────────────────────────────────────────────────────────────────
   * FORMATADORES (reutilizados do padrão do portal)
   * ───────────────────────────────────────────────────────────────────────── */
  var money   = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  var dateFmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });

  function formatarData(valor) {
    if (!valor) return '—';
    var d = new Date(valor);
    return Number.isNaN(d.getTime()) ? '—' : dateFmt.format(d);
  }

  /** Remove tudo que não seja dígito */
  function apenasDigitos(valor) {
    return String(valor || '').replace(/\D/g, '');
  }

  /** CPF = 11 dígitos, CNPJ = 14 dígitos */
  function documentoValido(valor) {
    var d = apenasDigitos(valor);
    return d.length === 11 || d.length === 14;
  }

  /** Detecta o padrão mascarado gravado pelo trigger do banco (ex.: *******1234) */
  function isMascarado(valor) {
    return /^\*{7}\d{4}$/.test(valor) || /^\*{10}\d{4}$/.test(valor);
  }

  /** Formata CPF ou CNPJ com pontuação para exibição no PDF */
  function formatarDocumento(valor) {
    var d = apenasDigitos(valor);
    if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
    if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
    return valor;
  }

  /** Traduz códigos de método de pagamento para PT-BR legível no recibo */
  function traduzirMetodo(metodo) {
    var mapa = {
      pix:           'Pix',
      credit_card:   'Cartão de Crédito',
      debit_card:    'Cartão de Débito',
      boleto:        'Boleto Bancário',
      bank_transfer: 'Transferência Bancária',
      ted:           'TED',
      doc:           'DOC',
      cash:          'Dinheiro',
    };
    var chave = String(metodo || '').toLowerCase();
    return mapa[chave] || metodo || 'Não informado';
  }

  /* ─────────────────────────────────────────────────────────────────────────
   * NÚMERO POR EXTENSO — PT-BR (reais e centavos)
   *
   * Casos confirmados:
   *   1.00      → "um real"
   *   1.50      → "um real e cinquenta centavos"
   *   1234.56   → "mil duzentos e trinta e quatro reais e cinquenta e seis centavos"
   *   0.01      → "um centavo"
   *   0.50      → "cinquenta centavos"
   *   100.00    → "cem reais"
   *   101.00    → "cento e um reais"
   *   1001.00   → "mil e um reais"
   *   1100.00   → "mil cem reais"
   *   2000.00   → "dois mil reais"
   *   1000001   → "um milhão e um reais"
   * ───────────────────────────────────────────────────────────────────────── */

  var UNIDADES = [
    '', 'um', 'dois', 'três', 'quatro', 'cinco',
    'seis', 'sete', 'oito', 'nove', 'dez', 'onze',
    'doze', 'treze', 'quatorze', 'quinze', 'dezesseis',
    'dezessete', 'dezoito', 'dezenove',
  ];

  var DEZENAS = [
    '', '', 'vinte', 'trinta', 'quarenta', 'cinquenta',
    'sessenta', 'setenta', 'oitenta', 'noventa',
  ];

  var CENTENAS = [
    '', 'cento', 'duzentos', 'trezentos', 'quatrocentos',
    'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos',
  ];

  /**
   * Converte inteiro não-negativo para palavras em PT-BR.
   * Regra do conector "e":
   *   - dentro de 0-999: sempre "e" entre subgrupos não-nulos
   *   - entre grupos maiores: "e" somente quando o restante < 100 (sem centenas)
   *
   * @param {number} n — inteiro >= 0
   * @returns {string}
   */
  function inteiroParaExtenso(n) {
    if (n === 0)   return '';
    if (n < 20)    return UNIDADES[n];

    if (n < 100) {
      var d = Math.floor(n / 10);
      var u = n % 10;
      return u === 0 ? DEZENAS[d] : DEZENAS[d] + ' e ' + UNIDADES[u];
    }

    if (n < 1000) {
      if (n === 100) return 'cem';
      var c = Math.floor(n / 100);
      var r = n % 100;
      return r === 0 ? CENTENAS[c] : CENTENAS[c] + ' e ' + inteiroParaExtenso(r);
    }

    if (n < 1000000) {
      var k = Math.floor(n / 1000);
      var r = n % 1000;
      var prefixo = k === 1 ? 'mil' : inteiroParaExtenso(k) + ' mil';
      if (r === 0) return prefixo;
      // "e" somente quando o restante não tem casa das centenas (< 100)
      return r < 100
        ? prefixo + ' e ' + inteiroParaExtenso(r)
        : prefixo + ' '  + inteiroParaExtenso(r);
    }

    if (n < 1000000000) {
      var m = Math.floor(n / 1000000);
      var r = n % 1000000;
      var prefixo = m === 1 ? 'um milhão' : inteiroParaExtenso(m) + ' milhões';
      if (r === 0) return prefixo;
      return r < 100
        ? prefixo + ' e ' + inteiroParaExtenso(r)
        : prefixo + ' '  + inteiroParaExtenso(r);
    }

    // Bilhões (improvável para doações individuais, incluso por completude)
    var b = Math.floor(n / 1000000000);
    var r = n % 1000000000;
    var prefixo = b === 1 ? 'um bilhão' : inteiroParaExtenso(b) + ' bilhões';
    if (r === 0) return prefixo;
    return r < 100
      ? prefixo + ' e ' + inteiroParaExtenso(r)
      : prefixo + ' '  + inteiroParaExtenso(r);
  }

  /**
   * Converte valor monetário (float) em extenso PT-BR: reais e centavos.
   *
   * @param {number} valor — valor em reais (ex.: 1234.56)
   * @returns {string}
   */
  function numeroPorExtenso(valor) {
    if (typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0) {
      return 'valor inválido';
    }
    if (valor === 0) return 'zero reais';

    // Converte para centavos inteiros para evitar imprecisão de ponto flutuante
    var totalCentavos = Math.round(valor * 100);
    var reais         = Math.floor(totalCentavos / 100);
    var centavos      = totalCentavos % 100;

    var textoReais = '';
    if (reais > 0) {
      if (reais >= 1000000 && reais % 1000000 === 0) {
        textoReais = inteiroParaExtenso(reais) + ' de reais';
      } else {
        textoReais = inteiroParaExtenso(reais) + (reais === 1 ? ' real' : ' reais');
      }
    }

    var textoCentavos = '';
    if (centavos > 0) {
      textoCentavos = inteiroParaExtenso(centavos) + (centavos === 1 ? ' centavo' : ' centavos');
    }

    if (textoReais && textoCentavos) return textoReais + ' e ' + textoCentavos;
    if (textoReais)                   return textoReais;
    if (textoCentavos)                return textoCentavos;
    return 'zero reais';
  }

  /* ─────────────────────────────────────────────────────────────────────────
   * MODAL NATIVO DE ATUALIZAÇÃO CADASTRAL
   *
   * Aberto quando document (CPF/CNPJ) ou endereco_completo estão ausentes
   * ou mascarados. Segue a paleta e o padrão de elementos do portal.
   *
   * @param {object} perfilAtual — dados atuais de donor_profiles
   * @returns {Promise<{document: string, endereco_completo: string}|null>}
   *          null = usuário cancelou; objeto = dados confirmados para salvar
   * ───────────────────────────────────────────────────────────────────────── */
  function abrirModalCadastro(perfilAtual) {
    return new Promise(function (resolve) {

      /* Overlay escuro de fundo */
      var overlay = document.createElement('div');
      Object.assign(overlay.style, {
        position:       'fixed',
        inset:          '0',
        zIndex:         '9999',
        background:     'rgba(16,19,23,0.55)',
        display:        'flex',
        alignItems:     'center',
        justifyContent: 'center',
        padding:        '20px',
        fontFamily:     '"Source Sans 3", system-ui, sans-serif',
        boxSizing:      'border-box',
      });

      /* Caixa do modal */
      var box = document.createElement('div');
      Object.assign(box.style, {
        background:   SURFACE,
        borderRadius: '12px',
        boxShadow:    '0 20px 60px rgba(16,19,23,0.22)',
        padding:      '28px 26px 24px',
        width:        '100%',
        maxWidth:     '480px',
        display:      'grid',
        gap:          '16px',
        boxSizing:    'border-box',
      });

      /* Título */
      var titulo = document.createElement('h2');
      titulo.textContent = 'Atualização Cadastral Necessária para Emissão de Recibo Fiscal';
      Object.assign(titulo.style, {
        fontFamily: '"Archivo", system-ui, sans-serif',
        fontSize:   '1.05rem',
        lineHeight: '1.35',
        color:      INK,
        margin:     '0',
      });

      /* Descrição */
      var desc = document.createElement('p');
      desc.textContent = 'Para emitir o recibo fiscal com validade legal, CPF/CNPJ e endereço completo são obrigatórios. Os dados são salvos com segurança no Supabase.';
      Object.assign(desc.style, {
        fontSize:   '0.92rem',
        color:      SLATE,
        lineHeight: '1.5',
        margin:     '0',
      });

      /* Aviso de erro inline */
      var erroEl = document.createElement('p');
      Object.assign(erroEl.style, {
        display:      'none',
        borderRadius: '8px',
        padding:      '10px 12px',
        fontSize:     '0.9rem',
        fontWeight:   '700',
        color:        '#b42318',
        background:   '#fff1f0',
        border:       '1px solid #fecaca',
        margin:       '0',
      });

      /* ── Helpers de campo ── */
      function criarCampo(labelTxt, inputEl) {
        var wrapper = document.createElement('div');
        wrapper.style.display = 'grid';
        wrapper.style.gap = '6px';

        var lbl = document.createElement('label');
        lbl.textContent = labelTxt;
        Object.assign(lbl.style, {
          fontSize:   '0.88rem',
          fontWeight: '800',
          color:      INK,
        });

        Object.assign(inputEl.style, {
          width:        '100%',
          minHeight:    '42px',
          border:       '1px solid ' + LINE,
          borderRadius: '8px',
          padding:      '0 12px',
          fontSize:     '1rem',
          outline:      'none',
          color:        INK,
          boxSizing:    'border-box',
          fontFamily:   '"Source Sans 3", system-ui, sans-serif',
        });

        inputEl.addEventListener('focus', function () {
          inputEl.style.borderColor = ACCENT;
          inputEl.style.boxShadow   = '0 0 0 3px rgba(68, 110, 74,0.1)';
        });
        inputEl.addEventListener('blur', function () {
          inputEl.style.borderColor = LINE;
          inputEl.style.boxShadow   = '';
        });

        wrapper.append(lbl, inputEl);
        return wrapper;
      }

      /* Campo CPF/CNPJ */
      var inputDoc = document.createElement('input');
      inputDoc.type        = 'text';
      inputDoc.autocomplete = 'off';
      inputDoc.maxLength   = 20;
      inputDoc.placeholder = 'Ex.: 000.000.000-00 ou 00.000.000/0001-00';
      // Não preenche automaticamente com valor mascarado (ilegível para o usuário)
      var docSalvo = String(perfilAtual.document || '');
      inputDoc.value = isMascarado(docSalvo) ? '' : docSalvo;
      var fieldDoc = criarCampo('CPF ou CNPJ (somente números ou formatado)', inputDoc);

      /* Campo endereço completo */
      var inputEnder = document.createElement('input');
      inputEnder.type        = 'text';
      inputEnder.autocomplete = 'street-address';
      inputEnder.maxLength   = 200;
      inputEnder.placeholder = 'Ex.: Rua das Flores, 123 – Centro, São Paulo – SP, 01310-000';
      inputEnder.value       = String(perfilAtual.endereco_completo || '');
      var fieldEnder = criarCampo('Endereço completo (Rua, número, bairro, cidade – UF, CEP)', inputEnder);

      /* Botões */
      var botoesRow = document.createElement('div');
      Object.assign(botoesRow.style, {
        display:        'flex',
        gap:            '10px',
        justifyContent: 'flex-end',
        marginTop:      '4px',
      });

      var btnCancelar = document.createElement('button');
      btnCancelar.type        = 'button';
      btnCancelar.textContent = 'Cancelar';
      Object.assign(btnCancelar.style, {
        minHeight:    '40px',
        borderRadius: '8px',
        padding:      '0 16px',
        border:       '1px solid ' + LINE,
        background:   SURFACE,
        color:        SLATE,
        fontWeight:   '800',
        cursor:       'pointer',
        fontSize:     '0.95rem',
        fontFamily:   '"Source Sans 3", system-ui, sans-serif',
      });

      var btnSalvar = document.createElement('button');
      btnSalvar.type        = 'button';
      btnSalvar.textContent = 'Salvar e Emitir Recibo';
      Object.assign(btnSalvar.style, {
        minHeight:    '40px',
        borderRadius: '8px',
        padding:      '0 18px',
        border:       '0',
        background:   ACCENT,
        color:        '#fff',
        fontWeight:   '800',
        cursor:       'pointer',
        fontSize:     '0.95rem',
        fontFamily:   '"Source Sans 3", system-ui, sans-serif',
      });

      botoesRow.append(btnCancelar, btnSalvar);

      /* Monta modal */
      box.append(titulo, desc, erroEl, fieldDoc, fieldEnder, botoesRow);
      overlay.append(box);
      document.body.append(overlay);

      // Foco no primeiro campo em branco
      setTimeout(function () {
        (inputDoc.value ? inputEnder : inputDoc).focus();
      }, 50);

      /* ── Fechamento ── */
      function fecharModal(resultado) {
        document.removeEventListener('keydown', onKeydown);
        overlay.remove();
        resolve(resultado);
      }

      function mostrarErro(msg, campoFoco) {
        erroEl.textContent    = msg;
        erroEl.style.display  = 'block';
        if (campoFoco) campoFoco.focus();
      }

      /* Fecha ao clicar fora da caixa */
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) fecharModal(null);
      });

      /* Escape cancela */
      function onKeydown(e) {
        if (e.key === 'Escape') fecharModal(null);
      }
      document.addEventListener('keydown', onKeydown);

      btnCancelar.addEventListener('click', function () { fecharModal(null); });

      btnSalvar.addEventListener('click', function () {
        erroEl.style.display = 'none';

        var docVal   = inputDoc.value.trim();
        var enderVal = inputEnder.value.trim();

        if (!docVal) {
          mostrarErro('Informe o CPF (11 dígitos) ou CNPJ (14 dígitos).', inputDoc);
          return;
        }
        if (!documentoValido(docVal)) {
          mostrarErro('CPF deve ter 11 dígitos e CNPJ deve ter 14 dígitos. Informe apenas números (ou com pontuação).', inputDoc);
          return;
        }
        if (!enderVal || enderVal.length < 8) {
          mostrarErro('Informe um endereço completo para constar no recibo fiscal.', inputEnder);
          return;
        }

        fecharModal({ document: docVal, endereco_completo: enderVal });
      });
    });
  }

  /* ─────────────────────────────────────────────────────────────────────────
   * GERAÇÃO DO PDF (jsPDF A4)
   *
   * Layout de uma página:
   *   [Cabeçalho colorido]  razão social + CNPJ da ONG (do banco, jamais hardcoded)
   *   [Título]              RECIBO DE DOAÇÃO + ref. ID
   *   [Box doador]          nome, CPF/CNPJ, endereço
   *   [Dados da doação]     valor numérico, valor por extenso, data, método
   *   [Declaração]          uso institucional
   *   [Endereço ONG]        se disponível
   *   [Assinatura]          imagem base64 se disponível em configuracoes_ong
   *   [Rodapé]              faixa colorida com data de emissão
   *
   * @param {object} ong      — linha de configuracoes_ong (id=1)
   * @param {object} donor    — { full_name, document (plain text), endereco_completo }
   * @param {object} donation — linha de donor_donations
   * ───────────────────────────────────────────────────────────────────────── */
  function gerarPDF(ong, donor, donation) {
    if (!window.jspdf || !window.jspdf.jsPDF) {
      throw new Error(
        'jsPDF não encontrado. Adicione antes deste arquivo:\n' +
        '<script src="https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js"></script>'
      );
    }

    var jsPDF = window.jspdf.jsPDF;
    var doc   = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });

    var W   = 210; // largura A4 mm
    var H   = 297; // altura A4 mm
    var MAR = 20;  // margens laterais
    var CW  = W - MAR * 2; // largura de conteúdo

    var y = 0; // cursor vertical

    /* ── Helpers internos de renderização ── */

    /** Define cor de preenchimento */
    function fillRgb(rgb) { doc.setFillColor(rgb[0], rgb[1], rgb[2]); }

    /** Define cor de texto */
    function textRgb(rgb) { doc.setTextColor(rgb[0], rgb[1], rgb[2]); }

    /** Define cor de borda */
    function drawRgb(rgb) { doc.setDrawColor(rgb[0], rgb[1], rgb[2]); }

    /**
     * Adiciona linha de texto simples e avança o cursor y.
     * @param {string} txt
     * @param {number} x
     * @param {object} opts — { size, style, rgb, align, maxWidth, lineAdvance }
     * @returns {number} novo y após o texto
     */
    function txt(texto, x, opts) {
      opts = opts || {};
      doc.setFontSize(opts.size || 10);
      doc.setFont('helvetica', opts.style || 'normal');
      textRgb(opts.rgb || RGB_INK);
      var textOpts = {};
      if (opts.align)    textOpts.align    = opts.align;
      if (opts.maxWidth) textOpts.maxWidth = opts.maxWidth;
      doc.text(texto, x, y, textOpts);
      y += opts.lineAdvance !== undefined ? opts.lineAdvance : (opts.size || 10) * 0.42 + 1;
      return y;
    }

    /* ── 1. CABEÇALHO ── */
    fillRgb(RGB_ACCENT);
    doc.rect(0, 0, W, 30, 'F');

    y = 12;
    // Razão social da ONG — vem do banco, layout imune a mudanças futuras de nome/CNPJ
    txt(String(ong.razao_social || 'AASIR'), MAR, {
      size: 14, style: 'bold', rgb: RGB_WHITE, lineAdvance: 6,
    });
    txt('CNPJ: ' + String(ong.cnpj || ''), MAR, {
      size: 8.5, style: 'normal', rgb: RGB_WHITE, lineAdvance: 5,
    });
    if (ong.email_contato) {
      txt('Contato: ' + String(ong.email_contato), MAR, {
        size: 8, rgb: RGB_WHITE, lineAdvance: 0,
      });
    }

    /* ── 2. SEPARADOR E TÍTULO ── */
    y = 38;
    drawRgb(RGB_ACCENT);
    doc.setLineWidth(0.7);
    doc.line(MAR, y, W - MAR, y);
    y += 7;

    txt('RECIBO DE DOAÇÃO', W / 2, {
      size: 17, style: 'bold', rgb: RGB_INK, align: 'center', lineAdvance: 5,
    });

    // Referência — ID truncado para rastreabilidade
    var refId = String(donation.id || '').replace(/-/g, '').substring(0, 12).toUpperCase();
    txt('Ref.: ' + refId, W / 2, {
      size: 8, rgb: RGB_MUTED, align: 'center', lineAdvance: 10,
    });

    /* ── 3. BOX DADOS DO DOADOR ── */
    // Pré-computa linhas de endereço para calcular altura do box
    doc.setFontSize(9);
    var endLines = doc.splitTextToSize(String(donor.endereco_completo || '—'), CW - 8);
    var boxH = 8 + 5 + 5.5 + 5 + endLines.length * 4.5 + 6; // empiricamente ajustado

    fillRgb(RGB_SUBTLE);
    doc.roundedRect(MAR, y, CW, boxH, 3, 3, 'F');
    y += 7;

    txt('DADOS DO DOADOR', MAR + 4, {
      size: 7.5, style: 'bold', rgb: RGB_MUTED, lineAdvance: 5,
    });
    txt(String(donor.full_name || '—'), MAR + 4, {
      size: 10.5, style: 'bold', rgb: RGB_INK, lineAdvance: 5.5,
    });
    txt('CPF/CNPJ: ' + formatarDocumento(donor.document), MAR + 4, {
      size: 9.5, rgb: RGB_SLATE, lineAdvance: 5,
    });

    // Endereço (pode ocupar mais de uma linha)
    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    textRgb(RGB_SLATE);
    doc.text(endLines, MAR + 4, y);
    y += endLines.length * 4.5 + 10;

    /* ── 4. SEPARADOR ── */
    drawRgb(RGB_LINE);
    doc.setLineWidth(0.3);
    doc.line(MAR, y, W - MAR, y);
    y += 8;

    /* ── 5. DADOS DA DOAÇÃO ── */
    txt('DADOS DA DOAÇÃO', MAR, {
      size: 7.5, style: 'bold', rgb: RGB_MUTED, lineAdvance: 6,
    });

    var valorNum     = Number(donation.amount) || 0;
    var valorFmt     = money.format(valorNum);
    var valorExtenso = numeroPorExtenso(valorNum);

    // Valor em destaque
    txt(valorFmt, MAR, {
      size: 22, style: 'bold', rgb: RGB_ACCENT, lineAdvance: 8,
    });

    // Valor por extenso em itálico
    doc.setFontSize(9);
    doc.setFont('helvetica', 'italic');
    textRgb(RGB_MUTED);
    var extLines = doc.splitTextToSize('(' + valorExtenso + ')', CW);
    doc.text(extLines, MAR, y);
    y += extLines.length * 4.5 + 7;

    // Linha: data + método lado a lado
    var dataLabel   = 'Data da doação: ';
    var dataVal     = formatarData(donation.donated_at);
    var metodoLabel = 'Método: ';
    var metodoVal   = traduzirMetodo(String(donation.payment_method || ''));

    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'bold');
    textRgb(RGB_SLATE);
    doc.text(dataLabel, MAR, y);
    var wDataLabel = doc.getTextWidth(dataLabel);
    doc.setFont('helvetica', 'normal');
    doc.text(dataVal, MAR + wDataLabel, y);

    var colDir = MAR + CW / 2;
    doc.setFont('helvetica', 'bold');
    doc.text(metodoLabel, colDir, y);
    var wMetodoLabel = doc.getTextWidth(metodoLabel);
    doc.setFont('helvetica', 'normal');
    doc.text(metodoVal, colDir + wMetodoLabel, y);
    y += 11;

    /* ── 6. SEPARADOR ── */
    drawRgb(RGB_LINE);
    doc.setLineWidth(0.3);
    doc.line(MAR, y, W - MAR, y);
    y += 8;

    /* ── 7. DECLARAÇÃO DE USO INSTITUCIONAL ── */
    txt('DECLARAÇÃO DE USO INSTITUCIONAL', MAR, {
      size: 7.5, style: 'bold', rgb: RGB_MUTED, lineAdvance: 6,
    });

    var razaoSocialOng = String(ong.razao_social || 'AASIR');
    var cnpjOng        = String(ong.cnpj || '');

    var declaracao =
      'A ' + razaoSocialOng + ', inscrita no CNPJ sob o n.º ' + cnpjOng + ', ' +
      'declara que a doação acima identificada será integralmente aplicada na consecução ' +
      'das suas finalidades estatutárias, em conformidade com o respectivo objeto social, ' +
      'que compreende atividades de assistência social, educação e promoção humana. ' +
      'Esta declaração é emitida para fins de comprovação fiscal e poderá ser utilizada ' +
      'como documento de suporte para deduções no Imposto de Renda Pessoa Física, ' +
      'conforme legislação vigente (Lei n.º 9.249/1995 e normativas da Receita Federal).';

    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    textRgb(RGB_SLATE);
    var decLines = doc.splitTextToSize(declaracao, CW);
    doc.text(decLines, MAR, y);
    y += decLines.length * 4.5 + 10;

    /* ── 8. ENDEREÇO DA ONG (se disponível) ── */
    if (ong.endereco_ong) {
      doc.setFontSize(8.5);
      doc.setFont('helvetica', 'normal');
      textRgb(RGB_MUTED);
      var ongEndLines = doc.splitTextToSize(String(ong.endereco_ong), CW);
      doc.text(ongEndLines, MAR, y);
      y += ongEndLines.length * 4 + 8;
    }

    /* ── 9. ASSINATURA (base64) ── */
    if (ong.assinatura_base64) {
      try {
        var b64 = String(ong.assinatura_base64).trim();
        var fmt = 'PNG';
        if (/^data:image\/(png|jpeg|jpg);base64,/i.test(b64)) {
          var match = b64.match(/^data:image\/(png|jpeg|jpg);base64,(.*)$/i);
          if (match) {
            var tipo = match[1].toLowerCase();
            fmt = (tipo === 'jpeg' || tipo === 'jpg') ? 'JPEG' : 'PNG';
            b64 = match[2];
          }
        } else {
          fmt = b64.startsWith('/9j/') ? 'JPEG' : 'PNG';
        }
        doc.addImage(b64, fmt, MAR, y, 52, 18);
        y += 22;
        doc.setFontSize(8);
        doc.setFont('helvetica', 'normal');
        textRgb(RGB_MUTED);
        doc.text('Assinatura autorizada — ' + razaoSocialOng, MAR, y);
        y += 7;
      } catch (e) {
        // Assinatura inválida não impede a emissão do recibo
        console.warn('[AasirReceipt] Assinatura não pôde ser inserida no PDF:', e.message);
      }
    }

    /* ── 10. RODAPÉ ── */
    fillRgb(RGB_ACCENT);
    doc.rect(0, H - 13, W, 13, 'F');
    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'normal');
    textRgb(RGB_WHITE);
    var dataEmissao = new Date().toLocaleDateString('pt-BR');
    doc.text('Emitido em ' + dataEmissao + ' — ' + razaoSocialOng, MAR, H - 5);
    if (ong.email_contato) {
      doc.text(String(ong.email_contato), W - MAR, H - 5, { align: 'right' });
    }

    /* ── 11. SALVAR ── */
    var dataDoacao = new Date(donation.donated_at || Date.now())
      .toISOString()
      .slice(0, 10); // YYYY-MM-DD
    doc.save('recibo-aasir-' + dataDoacao + '.pdf');
  }

  /* ─────────────────────────────────────────────────────────────────────────
   * FUNÇÃO PRINCIPAL EXPORTADA
   * ───────────────────────────────────────────────────────────────────────── */

  /**
   * Gera e baixa o recibo fiscal PDF para uma doação confirmada.
   *
   * Fluxo:
   *   1. Carrega donor_profiles + configuracoes_ong em paralelo
   *   2. Se document ou endereco_completo estiverem faltando/mascarados,
   *      abre modal de atualização cadastral e salva no Supabase
   *   3. Gera PDF com jsPDF e aciona o download
   *
   * @param {object} sb       — cliente Supabase (state.sb)
   * @param {object} user     — objeto do usuário autenticado (state.user)
   * @param {object} donation — linha de donor_donations (deve ter status === 'paid')
   */
  async function generate(sb, user, donation) {
    if (!sb || !user || !donation) {
      console.error('[AasirReceipt] Parâmetros obrigatórios ausentes em generate().');
      return;
    }

    // Guarda de segurança: recibos só para doações confirmadas
    if (donation.status !== 'paid') {
      alert('O recibo fiscal só pode ser emitido para doações com pagamento confirmado (status: paid).');
      return;
    }

    /* 1. Carrega dados em paralelo */
    var resultados = await Promise.all([
      sb.from('donor_profiles')
        .select('full_name, document, endereco_completo')
        .eq('user_id', user.id)
        .maybeSingle(),

      sb.from('configuracoes_ong')
        .select('*')
        .eq('id', 1)
        .maybeSingle(),
    ]);

    var perfilResult = resultados[0];
    var ongResult    = resultados[1];

    if (perfilResult.error) {
      alert('Não foi possível carregar seu perfil. Tente novamente.');
      console.error('[AasirReceipt] Erro ao carregar donor_profiles:', perfilResult.error);
      return;
    }

    if (ongResult.error || !ongResult.data) {
      alert('Não foi possível carregar os dados da organização. Contate o suporte.');
      console.error('[AasirReceipt] Erro ao carregar configuracoes_ong:', ongResult.error);
      return;
    }

    var ong    = ongResult.data;
    var perfil = perfilResult.data || {};

    /* 2. Bloqueio cadastral com cache em sessão para evitar loops */
    var cacheKey = 'aasir_temp_doc_' + user.id;
    var cachedDoc = '';
    try {
      cachedDoc = sessionStorage.getItem(cacheKey) || '';
    } catch (e) {
      console.warn('[AasirReceipt] sessionStorage indisponível:', e);
    }

    var docAtual          = String(perfil.document || '');
    var docFaltando       = !docAtual || isMascarado(docAtual);

    if (docFaltando && cachedDoc && documentoValido(cachedDoc)) {
      docAtual = cachedDoc;
      docFaltando = false;
    }

    var enderFaltando     = !perfil.endereco_completo || String(perfil.endereco_completo).trim().length < 4;

    // documentoParaRecibo = valor em plain text (não mascarado) para constar no PDF
    var documentoParaRecibo = docFaltando ? '' : docAtual;

    if (docFaltando || enderFaltando) {
      var dadosModal = await abrirModalCadastro(perfil);

      // Usuário cancelou — aborta sem gerar PDF
      if (!dadosModal) return;

      // Salva no Supabase; o trigger mascarará document na coluna,
      // mas usamos o valor do modal (plain text) para o PDF nesta sessão
      var saveResult = await sb
        .from('donor_profiles')
        .update({
          document:          dadosModal.document,
          endereco_completo: dadosModal.endereco_completo,
        })
        .eq('user_id', user.id)
        .select('full_name, document, endereco_completo')
        .maybeSingle();

      if (saveResult.error) {
        alert('Não foi possível salvar seus dados cadastrais. Verifique as permissões RLS e tente novamente.');
        console.error('[AasirReceipt] Erro ao salvar perfil:', saveResult.error);
        return;
      }

      if (dadosModal.document && documentoValido(dadosModal.document)) {
        try {
          sessionStorage.setItem(cacheKey, dadosModal.document);
        } catch (e) {
          console.warn('[AasirReceipt] Falha ao gravar no sessionStorage:', e);
        }
      }

      // Usa o valor digitado no modal (plain text), NÃO o retornado pelo banco (mascarado)
      documentoParaRecibo = dadosModal.document;
      perfil = Object.assign({}, perfil, saveResult.data || {}, {
        document:          dadosModal.document,
        endereco_completo: dadosModal.endereco_completo,
      });
    }

    /* 3. Monta objeto donor e gera o PDF */
    var donor = {
      full_name:         String(perfil.full_name || (user.user_metadata && user.user_metadata.full_name) || 'Doador'),
      document:          documentoParaRecibo,
      endereco_completo: String(perfil.endereco_completo || ''),
    };

    try {
      gerarPDF(ong, donor, donation);
    } catch (err) {
      alert('Erro ao gerar o PDF: ' + err.message);
      console.error('[AasirReceipt] Erro no gerarPDF():', err);
    }
  }

  /* ─────────────────────────────────────────────────────────────────────────
   * EXPORTA GLOBAL (browser)
   * ───────────────────────────────────────────────────────────────────────── */
  if (typeof window !== 'undefined') {
    window.AasirReceipt = { generate: generate };
  }

  /* ─────────────────────────────────────────────────────────────────────────
   * EXPORTA PARA NODE.JS / TESTES UNITÁRIOS
   *
   * Para rodar os testes no terminal:
   *   node -e "const { numeroPorExtenso } = require('./pdf-generator.js'); console.log(numeroPorExtenso(1234.56))"
   *
   * Casos de teste e resultados esperados:
   *   numeroPorExtenso(0)         → "zero reais"
   *   numeroPorExtenso(0.01)      → "um centavo"
   *   numeroPorExtenso(0.50)      → "cinquenta centavos"
   *   numeroPorExtenso(1)         → "um real"
   *   numeroPorExtenso(1.00)      → "um real"
   *   numeroPorExtenso(1.50)      → "um real e cinquenta centavos"
   *   numeroPorExtenso(100)       → "cem reais"
   *   numeroPorExtenso(101)       → "cento e um reais"
   *   numeroPorExtenso(200)       → "duzentos reais"
   *   numeroPorExtenso(1000)      → "mil reais"
   *   numeroPorExtenso(1001)      → "mil e um reais"
   *   numeroPorExtenso(1100)      → "mil cem reais"
   *   numeroPorExtenso(1234.56)   → "mil duzentos e trinta e quatro reais e cinquenta e seis centavos"
   *   numeroPorExtenso(2000)      → "dois mil reais"
   *   numeroPorExtenso(10000)     → "dez mil reais"
   *   numeroPorExtenso(1000000)   → "um milhão de reais"
   * ───────────────────────────────────────────────────────────────────────── */
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      numeroPorExtenso:  numeroPorExtenso,
      inteiroParaExtenso: inteiroParaExtenso,
      documentoValido:   documentoValido,
      formatarDocumento: formatarDocumento,
    };

    // Auto-testes executados somente em Node.js
    var TESTES = [
      [0,        'zero reais'],
      [0.01,     'um centavo'],
      [0.50,     'cinquenta centavos'],
      [1,        'um real'],
      [1.50,     'um real e cinquenta centavos'],
      [100,      'cem reais'],
      [101,      'cento e um reais'],
      [1000,     'mil reais'],
      [1001,     'mil e um reais'],
      [1100,     'mil cem reais'],
      [1234.56,  'mil duzentos e trinta e quatro reais e cinquenta e seis centavos'],
      [2000,     'dois mil reais'],
      [1000000,  'um milhão de reais'],
    ];

    var passou = true;
    TESTES.forEach(function (caso) {
      var val = caso[0], esperado = caso[1];
      var obtido = numeroPorExtenso(val);
      if (obtido !== esperado) {
        console.error('[AasirReceipt] FALHA numeroPorExtenso(' + val + '): esperado "' + esperado + '" | obtido "' + obtido + '"');
        passou = false;
      }
    });
    if (passou) {
      console.log('[AasirReceipt] OK — todos os ' + TESTES.length + ' testes de numeroPorExtenso passaram.');
    }
  }

})();
