import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ChecklistSnapshot, FirstRunChecklist } from '../src/web/onboarding';
import { onboarding } from '../src/server/onboarding';
import type { Config } from '../src/server/config';
it('explains incomplete provider verification, simulation, callback origins and action effects', () => {
  const data = onboarding({} as Config, null, 'http://localhost:5173', true);
  const html = renderToStaticMarkup(React.createElement(ChecklistSnapshot, { data }));
  expect(html).toContain('SIMULATED');
  expect(html).toContain('0 of 7 steps recorded');
  expect(html).toContain('do not verify live provider settings or webhook delivery');
  expect(html).toContain('AWS Git worker');
  expect(html).toContain('branch protections');
  expect(html).toContain('http://localhost:5173/api/auth/callback/github');
  expect(html).toContain('Simulated only in this demo');
  expect(html).toContain('not a deployed application');
});
it('offers the guide, example and downloadable workflow and keeps both workflow copies identical', () => {
  const html = renderToStaticMarkup(React.createElement(FirstRunChecklist, { pipelineId: '', onCreatePipeline() {}, onCreateItem() {}, onPromotions() {} }));
  expect(html).toContain('Disposable example repository');
  expect(html).toContain('First release guide');
  expect(html).toContain('href="/examples/first-release-ci.yml"');
  const example = readFileSync(new URL('../examples/first-release/.github/workflows/ci.yml', import.meta.url), 'utf8');
  expect(readFileSync(new URL('../docs/public/examples/first-release-ci.yml', import.meta.url), 'utf8')).toBe(example);
});
