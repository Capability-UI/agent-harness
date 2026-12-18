import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  basenamePath,
  describeAllowlistRule,
  eventsToFeed,
  suggestCommandPrefix,
  summarizeToolAction,
} from '../src/api';
import { MarkdownContent } from '../src/components/Markdown';
import { GenerativeViewCard, type AgentViewDto, type AuthorizedViewDto } from '../src/grantbound-renderer';

test('GUI api helpers format rules, command prefixes, paths, and event feeds accurately', () => {
  assert.equal(suggestCommandPrefix('npm test -- --watch'), 'npm test');
  assert.equal(suggestCommandPrefix('git status -sb'), 'git status');
  assert.equal(suggestCommandPrefix('pytest -q'), 'pytest');
  assert.equal(basenamePath('/home/user/projects/demo/'), 'demo');
  assert.equal(
    describeAllowlistRule({
      id: 'r1',
      capabilityId: 'workspace.edit',
      pathPrefix: 'src/',
      scope: 'workspace',
      priority: 25,
      persisted: true,
    }),
    'Always allow Edit file when path starts with "src/"',
  );
  assert.equal(
    summarizeToolAction('workspace.write', JSON.stringify({ path: 'src/app.ts' })),
    'Write file src/app.ts',
  );

  const feed = eventsToFeed(
    [
      { kind: 'user', at: '2026-01-01T00:00:00Z', text: 'Hello' },
      { kind: 'tool', at: '2026-01-01T00:00:01Z', name: 'workspace.edit', input: { path: 'a.ts' }, status: 'succeeded', receiptId: 'rcpt-1' },
      { kind: 'assistant', at: '2026-01-01T00:00:02Z', text: 'Done!' },
    ],
    new Set(['rcpt-1']),
  );
  assert.equal(feed.length, 3);
  assert.equal(feed[1]?.reversible, true);
  assert.equal(feed[2]?.text, 'Done!');
});

test('MarkdownContent renders GFM tables, blockquotes, horizontal rules, h4, strikethrough, nested lists, and balanced-paren URLs', () => {
  const md = [
    '#### Deep Heading',
    '',
    'See [Wiki](https://en.wikipedia.org/wiki/Grant_(security)) and ~~old~~ **new** text.',
    '',
    '> Important security note',
    '',
    '---',
    '',
    '| Column A | Column B |',
    '| --- | --- |',
    '| alpha | `beta` |',
    '',
    '- Parent item',
    '  - Nested item',
  ].join('\n');

  const html = renderToStaticMarkup(React.createElement(MarkdownContent, { text: md }));
  assert.match(html, /<h6 class="md-h4">Deep Heading<\/h6>/);
  assert.match(html, /href="https:\/\/en\.wikipedia\.org\/wiki\/Grant_\(security\)"/);
  assert.match(html, /<del>old<\/del>/);
  assert.match(html, /<blockquote class="md-blockquote">/);
  assert.match(html, /<hr class="md-hr"\/>/);
  assert.match(html, /<table class="data-table md-table">/);
  assert.match(html, /<td>alpha<\/td><td><code class="inline-code">beta<\/code><\/td>/);
  assert.match(html, /margin-left:18px/);
});

test('GenerativeViewCard renders table, card, checklist, diff, form views and dismiss button', () => {
  const authView: AuthorizedViewDto = {
    viewId: 'v-1',
    subjectId: 'human:local',
    policyVersion: 'p-1',
    resources: [],
    capabilities: [
      {
        id: 'workspace.bash',
        operation: 'execute',
        inputSchema: {},
        risk: 'high',
        sideEffects: ['shell_execution'],
        confirmation: 'explicit',
        obligations: [],
        actionToken: 'tok-bash',
      },
    ],
  };

  const views: AgentViewDto[] = [
    { id: 'v-card', title: 'Summary', kind: 'card', data: { Owner: 'Alice', Status: 'Green' }, createdAt: '2026-01-01T00:00:00Z' },
    { id: 'v-check', title: 'Checklist', kind: 'checklist', data: [{ label: 'Run tests', checked: true }, { label: 'Deploy', checked: false }], createdAt: '2026-01-01T00:00:00Z' },
    { id: 'v-diff', title: 'Patch', kind: 'diff', data: { path: 'a.ts', oldString: 'const x = 1;', newString: 'const x = 2;' }, createdAt: '2026-01-01T00:00:00Z' },
    {
      id: 'v-form',
      title: 'Run Command',
      kind: 'form',
      data: { fields: [{ name: 'command', label: 'Command', defaultValue: 'npm test' }] },
      actions: [{ label: 'Run', capabilityId: 'workspace.bash', presetInput: { command: 'npm test' } }],
      createdAt: '2026-01-01T00:00:00Z',
    },
  ];

  const cardHtml = renderToStaticMarkup(
    React.createElement(GenerativeViewCard, {
      view: views[0]!,
      authorizedView: authView,
      onRunAction: () => {},
      onDismiss: () => {},
    }),
  );
  assert.match(cardHtml, /view-card-grid/);
  assert.match(cardHtml, /Alice/);
  assert.match(cardHtml, /aria-label="Dismiss Summary"/);

  const checkHtml = renderToStaticMarkup(
    React.createElement(GenerativeViewCard, { view: views[1]!, authorizedView: authView, onRunAction: () => {} }),
  );
  assert.match(checkHtml, /view-checklist/);
  assert.match(checkHtml, /Run tests/);

  const diffHtml = renderToStaticMarkup(
    React.createElement(GenerativeViewCard, { view: views[2]!, authorizedView: authView, onRunAction: () => {} }),
  );
  assert.match(diffHtml, /diff-preview/);
  assert.match(diffHtml, /const x = 2;/);

  const formHtml = renderToStaticMarkup(
    React.createElement(GenerativeViewCard, { view: views[3]!, authorizedView: authView, onRunAction: () => {} }),
  );
  assert.match(formHtml, /view-form-fields/);
  assert.match(formHtml, /Review &amp; Run/);
});
