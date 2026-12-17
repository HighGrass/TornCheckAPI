// ÚNICO sítio onde se define o que cada plano vê. Para mudar uma regra, edita só esta tabela.
//   cheapest     quantas das 5 listagens mais baratas aparecem
//   sellers      mostra o nome do vendedor dos bazaars
//   links        mostra o link direto para a listagem
//   sales        'label' = só a etiqueta (ex.: "Sells fast") · 'numbers' = + unidades/dia, stock, totais · 'full' = + gráfico dos 7 dias
//   historyDays  máximo de dias no histórico de preços (0 = sem histórico)
//   watch        alertas (watch mode) permitidos
//   minRefreshS  intervalo mínimo (segundos) entre atualizações
const ORDER = ['free', 'economy', 'prime'];
const SALES_RANK = { label: 0, numbers: 1, full: 2 };

const FEATURES = {
  free:    { cheapest: 2, sellers: false, links: false, sales: 'label',   historyDays: 0,  watch: false, minRefreshS: 90 },
  economy: { cheapest: 5, sellers: false, links: true,  sales: 'numbers', historyDays: 14, watch: true,  minRefreshS: 90 },
  prime:   { cheapest: 5, sellers: true,  links: true,  sales: 'full',    historyDays: 30, watch: true,  minRefreshS: 45 },
};

// Plano desconhecido = free (nunca dá mais do que o mínimo).
const featuresOf = (plan) => FEATURES[plan] || FEATURES.free;
const planOf = (plan) => (FEATURES[plan] ? plan : 'free');
const firstPlanWith = (test) => ORDER.find((p) => test(FEATURES[p])) || null;

/** O que este plano NÃO vê e qual o plano mais baixo que desbloqueia: [{ label, plan }] */
function lockedFor(plan, total) {
  const f = featuresOf(plan), out = [];
  const add = (label, test) => { const p = firstPlanWith(test); if (p) out.push({ label, plan: p }); };
  if (total > f.cheapest) add((total - f.cheapest) + ' more listing' + (total - f.cheapest > 1 ? 's' : ''), (x) => x.cheapest >= total);
  if (!f.sellers) add('Seller names', (x) => x.sellers);
  if (!f.links) add('Direct links', (x) => x.links);
  if (SALES_RANK[f.sales] < SALES_RANK.numbers) add('Sales numbers', (x) => SALES_RANK[x.sales] >= SALES_RANK.numbers);
  if (SALES_RANK[f.sales] < SALES_RANK.full) add('Daily sales chart', (x) => SALES_RANK[x.sales] >= SALES_RANK.full);
  if (!f.historyDays) add('Price history', (x) => x.historyDays > 0);
  else if (f.historyDays < 30) add('History up to 30 days', (x) => x.historyDays >= 30);
  if (!f.watch) add('Watch mode alerts', (x) => x.watch);
  if (f.minRefreshS > 45) add('Faster refresh (45s)', (x) => x.minRefreshS <= 45);
  return out;
}

module.exports = { ORDER, FEATURES, SALES_RANK, featuresOf, planOf, firstPlanWith, lockedFor };
