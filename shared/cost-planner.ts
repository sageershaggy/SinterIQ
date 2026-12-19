export const qualificationSample = { input: 23387, output: 2748 } as const;
export const plannerModels = ['Gemini 3.1 Flash-Lite', 'GPT-4.1 mini', 'Claude Haiku 4.5'] as const;
export const plannerGroups = [
  'Discovery and intake',
  'Training and company checks',
  'Outreach and replies',
  'Specialist tools and external costs',
];
export const plannerBases = ['day', 'lead', 'candidate', 'month'] as const;
type Basis = (typeof plannerBases)[number];
type Kind = 'model' | 'jev' | 'tavily' | 'web' | 'external' | 'local';
export type Rate = { input: number | null; output: number | null };
export type PlannerFeature = {
  group: number;
  name: string;
  uses: number;
  basis: Basis;
  input: number;
  output: number;
  kind: Kind;
  source: 'Assumption' | 'Measured sample' | 'Proposed' | 'Local' | 'Edited';
  price: number | null;
  enabled: boolean;
};
function feature(
  group: number,
  name: string,
  uses: number,
  basis: Basis,
  input: number,
  output: number,
  kind: Kind = 'model',
  source: PlannerFeature['source'] = 'Assumption',
  price: number | null = null,
): PlannerFeature {
  return { group, name, uses, basis, input, output, kind, source, price, enabled: true };
}
export function plannerDefaults() {
  return {
    leads: 25,
    days: 22,
    ratio: 5,
    cardFee: true,
    feePercent: 5.5,
    minimumFee: 0.8,
    credits: 1000,
    rates: [
      { input: 0.25, output: 1.5 },
      { input: 0.4, output: 1.6 },
      { input: 1, output: 5 },
      { input: 0.042, output: 0 },
    ] as Rate[],
    features: [
      feature(
        0,
        'Search templates at publication',
        2,
        'month',
        1522,
        1241,
        'model',
        'Measured sample',
      ),
      feature(0, 'Candidate screening', 1, 'candidate', 1500, 150),
      feature(0, 'Additional daily query generation', 0, 'day', 1000, 120, 'model', 'Proposed'),
      feature(0, 'Import quick screen', 2, 'month', 5500, 800),
      feature(0, 'Signal extraction', 2, 'day', 1800, 350),
      feature(0, 'Signal proposals', 0.5, 'day', 2700, 450),
      feature(1, 'Training analysis', 2, 'month', 18000, 2200),
      feature(1, 'Company DNA', 1, 'lead', 6251.5, 704.5, 'model', 'Measured sample'),
      feature(1, 'Research + qualification', 1, 'lead', qualificationSample.input, qualificationSample.output, 'model', 'Measured sample'),
      feature(1, 'Extra research', 0.1, 'lead', 8000, 750),
      feature(1, 'DNA refresh', 0.1, 'lead', 6251.5, 704.5),
      feature(1, 'Requalification', 0.05, 'lead', qualificationSample.input, qualificationSample.output),
      feature(2, 'Email drafts', 0.6, 'lead', 3000, 250),
      feature(2, 'Email improvements', 0.15, 'lead', 2600, 250),
      feature(2, 'Funnel copy', 4, 'month', 4500, 1100),
      feature(2, 'Reply classification', 0.1, 'lead', 1400, 120),
      feature(2, 'Suggested replies', 0.1, 'lead', 2500, 300),
      feature(2, 'Video scripts', 0.05, 'lead', 3500, 400),
      feature(2, 'Day 4 company image', 0.35, 'lead', 0, 0, 'local', 'Local', 0),
      feature(3, 'Tavily basic searches', 5, 'day', 0, 0, 'tavily', 'Assumption', 0.008),
      feature(3, 'Jev fast decisions', 1, 'lead', 10000, 0, 'jev'),
      feature(3, 'OpenRouter web lookup', 0.1, 'lead', 0, 0, 'web'),
      feature(3, 'Google Places requests', 1, 'day', 0, 0, 'external'),
      feature(3, 'External video production', 0.05, 'lead', 0, 0, 'external'),
      feature(3, 'Other AI usage', 1, 'month', 0, 0, 'external'),
    ],
  };
}
export type PlannerState = ReturnType<typeof plannerDefaults>;
export const scenarios = ['Direct', 'OpenRouter'].flatMap((route) =>
  plannerModels.map((model, index) => ({ model, route, index })),
);

function amount(row: PlannerFeature, uses: number, rate: Rate, credits: number) {
  if (row.kind === 'model' || row.kind === 'jev') {
    if (uses && ((row.input && rate.input === null) || (row.output && rate.output === null)))
      return null;
    return (uses * (row.input * (rate.input ?? 0) + row.output * (rate.output ?? 0))) / 1e6;
  }
  const paid = row.kind === 'tavily' ? Math.max(0, uses - credits) : uses;
  if (!paid || row.kind === 'local') return 0;
  return row.price === null ? null : paid * row.price;
}
export function projectCosts(state: PlannerState) {
  const day = Math.max(0, Math.min(31, state.days));
  const lead = day * Math.max(0, state.leads);
  const candidate = lead * Math.max(1, state.ratio);
  const volume = { day, lead, candidate, month: 1 };
  const rows = state.features.map((feature) => {
    const uses = volume[feature.basis] * feature.uses;
    const costs = scenarios.map(({ index }) =>
      feature.enabled
        ? amount(feature, uses, state.rates[feature.kind === 'jev' ? 3 : index], state.credits)
        : null,
    );
    return { feature, uses, costs };
  });
  const selected = rows.filter((row) => row.feature.enabled);
  const unpriced = selected.filter((row) => row.costs.includes(null));
  const totals = scenarios.map(({ route }, index) => {
    let subtotal = 0,
      creditSpend = 0;
    for (const { feature, costs } of selected) {
      const cost = costs[index] ?? 0;
      subtotal += cost;
      if (
        feature.kind === 'web' ||
        feature.kind === 'jev' ||
        (feature.kind === 'model' && route === 'OpenRouter')
      )
        creditSpend += cost;
    }
    // A single monthly purchase covers all OpenRouter usage, including Jev on direct plans.
    const fee =
      state.cardFee && creditSpend > 0
        ? Math.max(state.minimumFee, (creditSpend * state.feePercent) / 100)
        : 0;
    return { subtotal, fee, total: subtotal + fee, creditSpend };
  });
  return { volume, rows, selected, unpriced, totals };
}
export type PlannerResult = ReturnType<typeof projectCosts>;
export function plannerCsv(state: PlannerState, result = projectCosts(state)) {
  const number = (value: number | null) =>
    value === null ? 'Unpriced' : String(Number(value.toFixed(10)));
  const data = [
    [
      'Feature',
      'Source',
      'Frequency',
      'Basis',
      'Uses/month',
      'Input/use',
      'Output/use',
      'Unit USD',
      ...scenarios.map((s) => s.route + ' ' + s.model + ' USD'),
    ],
    ...result.selected.map(({ feature: f, uses, costs }) => [
      f.name,
      f.source,
      f.uses,
      f.basis,
      uses,
      f.input,
      f.output,
      f.kind === 'model' || f.kind === 'jev' ? '' : number(f.price),
      ...costs.map(number),
    ]),
    ...(['subtotal', 'fee', 'total'] as const).map((key, i) => [
      ['Priced subtotal', 'OpenRouter card fee', 'Monthly estimate (priced items)'][i],
      ...Array(7).fill(''),
      ...result.totals.map((t) => number(t[key])),
    ]),
    [],
    [
      'Leads/day',
      'Workdays/month',
      'Candidates/lead',
      'Leads/month',
      'Candidates/month',
      'Card fee enabled',
      'Fee percent',
      'Minimum USD',
      'Remaining Tavily credits',
    ],
    [
      state.leads,
      state.days,
      state.ratio,
      result.volume.lead,
      result.volume.candidate,
      state.cardFee,
      state.feePercent,
      state.minimumFee,
      state.credits,
    ],
    [],
    ['Model', 'Input USD/million', 'Output USD/million'],
    ...state.rates.flatMap((rate, i) =>
      result.selected.some(({ feature }) => feature.kind === (i === 3 ? 'jev' : 'model'))
        ? [[plannerModels[i] ?? 'Jev', number(rate.input), number(rate.output)]]
        : [],
    ),
  ];
  return data.map((row) => row.join(',')).join('\r\n');
}
