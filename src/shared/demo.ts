export const demoScenarios = [
  {
    id: 'overview',
    name: 'Pipeline overview',
    guidance:
      'Explore work across stages, switch roles, and inspect promotion history.',
  },
  {
    id: 'selective',
    name: 'Select two, hold one',
    guidance:
      'Select WI-201 and WI-202 in Integration, then Promote selected. In Promotions, choose Merge & promote. WI-203 stays in Integration.',
  },
  {
    id: 'grouped',
    name: 'Inseparable promotion group',
    guidance:
      'Select WI-301 in Integration: WI-302 is selected too because they share a squash commit. Promote the pair together; WI-303 stays behind.',
  },
  {
    id: 'conflict',
    name: 'Conflict assigned to owner',
    guidance:
      'Open Promotions to inspect the simulated UAT conflict. View as developer, return to Pipeline board, and Submit resolution. View as admin, then Merge & promote in Promotions. No real Git commands are needed.',
  },
] as const;
export type DemoScenario = (typeof demoScenarios)[number]['id'];
