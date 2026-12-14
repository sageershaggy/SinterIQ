# Task 6.7 · AI cost planner

**Optional Phase 6 backlog item.** Implemented for sandbox testing. Deferring it does not block onboarding or the phase review.

Let a Manager compare projected monthly AI costs before choosing a provider or changing the team's workload. Use the standalone IMT AI Cost Calculator as the design reference and the [Phase 4 cost tracker](../phase-4/task-05-ai-cost.md) for recorded usage and rates.

## Acceptance criteria

- [ ] Start with 25 team leads per day, 22 workdays per month and five candidates per lead. Allow changes to all three.
- [ ] Compare Gemini 3.1 Flash-Lite, GPT-4.1 mini and Claude Haiku 4.5 directly and through OpenRouter. Verify available models, pricing and fees at implementation time.
- [ ] Show costs by feature, with every feature checked initially. Unchecking a row removes its amount from the display, totals, charts and export immediately. Provide select all, clear all and reset.
- [ ] Keep workload controls and live estimates visible while scrolling. Use a compact comparison on small screens.
- [ ] Allow edits to usage frequency, token counts and rates. Distinguish measured usage, assumptions, proposed features and unpriced services. Avoid counting research twice or charging a card fee per feature.
- [ ] Support CSV export and printing. Simulations make no paid calls and never change provider settings or actual spend records.
- [ ] Verify 550 leads and 2,750 candidates at defaults, zero total with all features off, and live updates while scrolling on desktop and mobile. Include in task 6.6 guides if shipped.
