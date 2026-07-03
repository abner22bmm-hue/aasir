/* dashboard-extras.js
 * Módulo de extras do Dashboard do Doador AASIR.
 *
 * Responsabilidades:
 *   1. Contadores de doadores únicos e recorrentes (janela de 30 dias)
 *   2. Gráfico SVG inline de distribuição percentual dos 4 pilares de impacto
 *
 * Expõe: window.AasirDashboardExtras = { init }
 * Dependências: nenhuma lib externa — SVG puro via document.createElementNS
 * Escopo delimitado: NÃO recalcula total doado (responsabilidade de renderDonations em index.html)
 */
(function () {
  'use strict';

  /* Mapeamento coluna do banco → rótulo exato de exibição dos 4 pilares */
  const PILARES = [
    { coluna: 'porcentagem_acolhimento', rotulo: 'Acolhimento e Assistência Integral' },
    { coluna: 'porcentagem_capacitacao', rotulo: 'Capacitação e Geração de Renda' },
    { coluna: 'porcentagem_comunidade',  rotulo: 'Desenvolvimento Comunitário e Família' },
    { coluna: 'porcentagem_expansao',    rotulo: 'Expansão e Gestão Institucional' },
  ];

  /* Paleta de tons derivados de --accent (#446e4a) — um por pilar */
  const CORES = ['#446e4a', '#345538', '#33bfc9', '#005c64'];

  /* Namespace SVG para createElementNS */
  const SVG_NS = 'http://www.w3.org/2000/svg';

  /* Cria elemento SVG com atributos fornecidos */
  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    }
    return el;
  }

  /* Cria div.empty com mensagem — padrão visual do portal (index.html) */
  function estadoVazio(mensagem) {
    const div = document.createElement('div');
    div.className = 'empty';
    div.textContent = mensagem;
    return div;
  }

  async function carregarContadoresDoadores(sb) {
    const elUnicos      = document.getElementById('donorsUnique');
    const elRecorrentes = document.getElementById('donorsRecurring');

    /* Elementos ainda não criados pelo orquestrador — nada a fazer */
    if (!elUnicos && !elRecorrentes) return;

    /* Fallback visual enquanto carrega */
    if (elUnicos) elUnicos.textContent = '—';
    if (elRecorrentes) elRecorrentes.textContent = '—';

    try {
      const { data, error } = await sb.rpc('obter_metricas_doadores_30_dias');

      if (error || !Array.isArray(data) || data.length === 0) {
        /* Mantém os '—' de fallback — não quebra o portal */
        return;
      }

      const m = data[0];

      /* Contagem de pessoas únicas (bigint vira string no JSON; String() garante) */
      if (elUnicos) {
        elUnicos.textContent = m.doadores_unicos != null ? String(m.doadores_unicos) : '—';
      }
      if (elRecorrentes) {
        elRecorrentes.textContent = m.doadores_recorrentes != null ? String(m.doadores_recorrentes) : '—';
      }
    } catch (_) {
      /* Falha silenciosa — '—' já exibido acima */
    }
  }

  /* ═══════════════════════════════════════════════════════════════════════
   * 2. GRÁFICO SVG DE % DOS 4 PILARES
   *    Renderiza dentro de #impactChart
   *    Exibe somente porcentagens — NUNCA valores monetários (regra AASIR)
   * ═══════════════════════════════════════════════════════════════════════ */
  async function carregarGraficoPilares(sb) {
    const container = document.getElementById('impactChart');
    if (!container) return;

    try {
      const { data, error } = await sb
        .from('distribuicao_impacto')
        .select(
          'porcentagem_acolhimento, porcentagem_capacitacao, porcentagem_comunidade, porcentagem_expansao'
        )
        .order('mes_ano', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error || !data) {
        container.replaceChildren(estadoVazio('Nenhum dado de distribuição de impacto disponível no momento.'));
        return;
      }

      container.replaceChildren(construirGrafico(data));
    } catch (_) {
      container.replaceChildren(estadoVazio('Não foi possível carregar a distribuição de impacto.'));
    }
  }

  /* Constrói o SVG de barras horizontais com as porcentagens dos pilares */
  function construirGrafico(data) {
    /* Normaliza os valores recebidos do banco para [0, 100] */
    const valores = PILARES.map(p => {
      const raw = Math.max(0, Math.min(100, Number(data[p.coluna]) || 0));
      return {
        rotulo: p.rotulo,
        pct: raw,
        /* Exibe inteiro se o banco armazenou sem casas decimais, senão 1 decimal */
        exibicao: Number.isInteger(raw) ? `${raw}%` : `${raw.toFixed(1)}%`
      };
    });

    /* ── Constantes de layout (em unidades do viewBox) ── */
    const VW      = 500;  /* largura total do viewBox */
    const ROW_H   = 52;   /* altura de cada linha: rótulo (14px) + barra (18px) + folga */
    const LBL_Y   = 14;   /* baseline do texto do rótulo dentro do grupo */
    const BAR_Y   = 22;   /* topo da barra dentro do grupo */
    const BAR_H   = 18;   /* altura da barra */
    const BAR_MAX = 400;  /* largura da barra quando pct = 100% */
    const PCT_X   = 408;  /* posição fixa do texto de % — alinha verticalmente todos os valores */
    const VH      = PILARES.length * ROW_H + 6;

    /* SVG raiz — responsivo via width="100%" + viewBox */
    const svg = svgEl('svg', {
      viewBox:  `0 0 ${VW} ${VH}`,
      width:    '100%',
      role:     'img',
      'aria-labelledby': 'aasir-chart-title aasir-chart-desc',
      style:    'display:block'
    });

    /* ── Acessibilidade: <title> e <desc> para leitores de tela ── */
    const tituloEl = svgEl('title');
    tituloEl.setAttribute('id', 'aasir-chart-title');
    tituloEl.textContent = 'Distribuição percentual do impacto AASIR pelos 4 pilares';
    svg.appendChild(tituloEl);

    const descEl = svgEl('desc');
    descEl.setAttribute('id', 'aasir-chart-desc');
    descEl.textContent =
      'Gráfico de barras horizontais com distribuição percentual por pilar: '
      + valores.map(v => `${v.rotulo} ${v.exibicao}`).join('; ')
      + '.';
    svg.appendChild(descEl);

    /* ── Um grupo <g> por pilar ── */
    valores.forEach((v, i) => {
      const g    = svgEl('g', { transform: `translate(0,${i * ROW_H})` });
      const cor  = CORES[i];
      const barW = Math.round((v.pct / 100) * BAR_MAX);

      /* Rótulo do pilar (fonte body do portal) */
      const lbl = svgEl('text', {
        x:            '0',
        y:            String(LBL_Y),
        'font-family': '"Source Sans 3", system-ui, sans-serif',
        'font-size':  '12',
        'font-weight': '700',
        fill:         '#465260'   /* --slate */
      });
      lbl.textContent = v.rotulo;

      /* Trilha de fundo — indica o máximo (100%) */
      const bgBar = svgEl('rect', {
        x:      '0',
        y:      String(BAR_Y),
        width:  String(BAR_MAX),
        height: String(BAR_H),
        rx:     '5',
        fill:   '#dce4ec'   /* --line */
      });

      /* Barra preenchida proporcional à porcentagem */
      const fillBar = svgEl('rect', {
        x:      '0',
        y:      String(BAR_Y),
        width:  String(barW),
        height: String(BAR_H),
        rx:     '5',
        fill:   cor,
        'aria-hidden': 'true'   /* o texto já descreve o valor */
      });

      /* Texto de porcentagem — somente %, jamais R$ (regra de negócio AASIR) */
      const pctTxt = svgEl('text', {
        x:            String(PCT_X),
        /* baseline no centro vertical da barra */
        y:            String(BAR_Y + Math.round(BAR_H * 0.78)),
        'font-family': '"Archivo", system-ui, sans-serif',
        'font-size':  '13',
        'font-weight': '900',
        fill:         '#101317'   /* --ink */
      });
      pctTxt.textContent = v.exibicao;

      g.append(lbl, bgBar, fillBar, pctTxt);
      svg.appendChild(g);
    });

    return svg;
  }

  /* ═══════════════════════════════════════════════════════════════════════
   * INIT — ponto de entrada chamado pelo orquestrador após loadPortal()
   * @param {object} sb  Cliente Supabase já autenticado (state.sb)
   * ═══════════════════════════════════════════════════════════════════════ */
  async function init(sb, user) {
    /* Executa em paralelo: falha em um não bloqueia o outro */
    await Promise.all([
      carregarContadoresDoadores(sb),
      carregarGraficoPilares(sb)
    ]);
  }

  /* Exposição global para o orquestrador */
  window.AasirDashboardExtras = { init };

}());
