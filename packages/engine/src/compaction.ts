import type { ChatMessage } from './context.js';
import { maskObservations } from './context.js';

/** Fast heuristic token estimate (~4 chars per token). */
export function estimateTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += m.content.length;
    if (m.toolCalls) {
      for (const tc of m.toolCalls) {
        chars += tc.name.length + tc.arguments.length;
      }
    }
  }
  return Math.ceil(chars / 4);
}

export interface CompactionOptions {
  /** Target token ceiling before folding older turns (default: 48_000). */
  maxTokens?: number;
  /** Number of recent non-system messages to keep verbatim (default: 10). */
  keepRecentMessages?: number;
  /** Optional model-backed summarizer; falls back to deterministic extractive fold. */
  summarize?: (older: ChatMessage[]) => Promise<string>;
}

export interface CompactionResult {
  messages: ChatMessage[];
  compacted: boolean;
  estimatedTokens: number;
  droppedCount: number;
}

/**
 * Multi-stage context compaction preserving prefix stability:
 *   Stage 1: Observation masking (replaces older tool outputs with short stubs).
 *   Stage 2: Structured fold of older middle turns when still above maxTokens.
 * Always keeps message[0] (system prompt) and message[1] (initial goal) intact
 * so provider prompt caches remain warm.
 */
export async function compactMessages(
  messages: ChatMessage[],
  options: CompactionOptions = {},
): Promise<CompactionResult> {
  const maxTokens = options.maxTokens ?? 48_000;
  const keepRecent = options.keepRecentMessages ?? 10;

  // Stage 1: observation masking
  const masked = maskObservations(messages);
  const est1 = estimateTokens(masked);
  if (est1 <= maxTokens || masked.length <= keepRecent + 2) {
    return { messages: masked, compacted: false, estimatedTokens: est1, droppedCount: 0 };
  }

  // Stage 2: fold middle messages between [system, initialGoal] and recent tail
  const head = masked.slice(0, 2);
  let splitIdx = Math.max(2, masked.length - keepRecent);
  // Never start `tail` on a `tool` message (which would orphan its parent assistant toolCalls)
  while (splitIdx > 2 && masked[splitIdx]?.role === 'tool') {
    splitIdx--;
  }
  // If backing up landed on index 2, try advancing forward past any leading tool block instead
  if (splitIdx <= 2) {
    splitIdx = Math.max(2, masked.length - keepRecent);
    while (splitIdx < masked.length && masked[splitIdx]?.role === 'tool') {
      splitIdx++;
    }
  }
  const middle = masked.slice(2, splitIdx);
  const tail = masked.slice(splitIdx);
  if (middle.length === 0) {
    return { messages: masked, compacted: false, estimatedTokens: est1, droppedCount: 0 };
  }

  const summaryText = options.summarize
    ? await options.summarize(middle)
    : deterministicFold(middle);

  const summaryBlock = `[Compacted history: ${middle.length} earlier messages summarized]\n${summaryText}`;
  // Preserve head[0] (system) and head[1] (initial goal) verbatim for prompt-cache prefix stability,
  // and emit the summary as assistant when head[1] is user so user messages never repeat back-to-back.
  const summaryRole: ChatMessage['role'] = head[1]?.role === 'user' ? 'assistant' : 'user';
  const folded: ChatMessage[] = [
    ...head,
    { role: summaryRole, content: summaryBlock },
    ...tail,
  ];
  return {
    messages: folded,
    compacted: true,
    estimatedTokens: estimateTokens(folded),
    droppedCount: middle.length,
  };
}

function deterministicFold(messages: ChatMessage[]): string {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === 'assistant' && m.toolCalls?.length) {
      lines.push(`- assistant called: ${m.toolCalls.map(t => t.name).join(', ')}`);
    } else if (m.role === 'assistant' && m.content.trim()) {
      lines.push(`- assistant: ${m.content.trim().slice(0, 200)}`);
    } else if (m.role === 'user' && m.content.trim()) {
      lines.push(`- user: ${m.content.trim().slice(0, 200)}`);
    }
  }
  return lines.slice(-30).join('\n') || '(no significant prior turns)';
}
