import React from 'react';
import { render } from 'ink';
import type { ApprovalMode } from '@grantbound/harness-engine';
import { HarnessSessionController } from '@grantbound/harness-server';
import { TuiApp } from './App.js';

export { TuiApp, type TuiAppProps } from './App.js';
export { inkAuthorizedViewRenderer } from './renderer.js';

export async function runHarnessTui(options: {
  workspaceDir: string;
  approvalMode?: ApprovalMode;
}): Promise<void> {
  const controller = await HarnessSessionController.create({
    workspaceDir: options.workspaceDir,
    approvalMode: options.approvalMode ?? 'ask',
  });
  const app = render(React.createElement(TuiApp, { controller }));
  await app.waitUntilExit();
  controller.close();
}
