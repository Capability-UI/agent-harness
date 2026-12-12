import React from 'react';
import { Box, Text } from 'ink';
import type { AuthorizedView, RendererAdapter } from '@grantbound/core';
import type { AgentGeneratedView } from '@grantbound/harness-engine';

/**
 * Grantbound RendererAdapter for Ink (Terminal UI): renders an AuthorizedView
 * (authorized capabilities, resources, and agent-generated `view` resources)
 * as terminal components.
 */
export const inkAuthorizedViewRenderer: RendererAdapter<{ compact?: boolean }> = {
  render(view: AuthorizedView, target: { compact?: boolean }) {
    const viewResources = view.resources.filter(r => r.type === 'view');
    return (
      <Box flexDirection="column" gap={1}>
        <Box justifyContent="space-between">
          <Text bold color="cyan">Grantbound AuthorizedView ({view.subjectId})</Text>
          <Text dimColor>policy={view.policyVersion}</Text>
        </Box>

        <Box flexDirection="column">
          <Text bold>Capabilities ({view.capabilities.length})</Text>
          {view.capabilities.slice(0, target.compact ? 8 : 20).map(cap => (
            <Box key={cap.id} gap={1}>
              <Text color={cap.risk === 'high' || cap.risk === 'critical' ? 'red' : cap.risk === 'medium' ? 'yellow' : 'green'}>
                • {cap.id}
              </Text>
              <Text dimColor>[{cap.risk}]</Text>
              {cap.obligations.length > 0 && (
                <Text color="magenta">({cap.obligations.map(o => o.type).join(',')})</Text>
              )}
            </Box>
          ))}
        </Box>

        {viewResources.length > 0 && (
          <Box flexDirection="column">
            <Text bold color="blue">Agent Views ({viewResources.length})</Text>
            {viewResources.map(res => {
              const meta = (res.metadata ?? {}) as Partial<AgentGeneratedView>;
              return (
                <Box key={res.ref.id} flexDirection="column" borderStyle="round" borderColor="blue" paddingX={1}>
                  <Text bold>{meta.title ?? res.ref.id} ({meta.kind ?? 'view'})</Text>
                  {meta.description && <Text dimColor>{meta.description}</Text>}
                  {meta.data !== undefined && (
                    <Text>{JSON.stringify(meta.data, null, 2).slice(0, 300)}</Text>
                  )}
                </Box>
              );
            })}
          </Box>
        )}
      </Box>
    );
  },
};
