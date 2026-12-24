import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PipelineForm } from '../src/web/pipeline-setup';

it('offers read-only installation discovery and manual entry before pipeline creation', () => {
  const html = renderToStaticMarkup(React.createElement(PipelineForm, { busy: false, onSubmit() {} }));
  expect(html).toContain('Find App installation');
  expect(html).toContain('name="installationId"');
  expect(html).toContain('does not install the App or change repository access');
  expect(html).toContain('GitHub sign-in is separate');
  expect(html).toContain('The final branch must already exist');
  expect(html).toContain('type="button" class="button" disabled=""');
});
