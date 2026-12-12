import type { ChatMessage, ToolCall } from './context.js';
import {
  createToolNameCodec,
  type AssistantTurn,
  type LanguageModel,
  type StreamOptions,
  type TokenUsage,
  type ToolSpec,
} from './provider.js';

export interface AnthropicConfig {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  maxTokens?: number;
}

/**
 * Native Anthropic Messages API provider with:
 * - Prefix-stable prompt caching (`cache_control: { type: 'ephemeral' }` on system prompt & last tool)
 * - Full SSE streaming (`text_delta`, `thinking_delta`, `input_json_delta` tool calls)
 * - Accurate token & cache-read usage reporting
 */
export class AnthropicModel implements LanguageModel {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly maxTokens: number;

  constructor(private readonly options: AnthropicConfig) {
    this.baseUrl = (options.baseUrl ?? 'https://api.anthropic.com').replace(/\/$/, '');
    this.model = options.model ?? 'claude-sonnet-4-20250514';
    this.maxTokens = options.maxTokens ?? 8192;
  }

  private buildBody(messages: ChatMessage[], tools: ToolSpec[], stream: boolean) {
    const originalNames = new Set<string>();
    for (const t of tools) originalNames.add(t.name);
    for (const m of messages) {
      if (m.role === 'assistant' && m.toolCalls) {
        for (const c of m.toolCalls) originalNames.add(c.name);
      }
    }
    const codec = createToolNameCodec(originalNames);

    const systemParts = messages.filter(m => m.role === 'system').map(m => m.content).filter(Boolean);
    const system = systemParts.length
      ? [{ type: 'text', text: systemParts.join('\n\n'), cache_control: { type: 'ephemeral' } }]
      : undefined;

    const nonSystem: Array<{ role: 'user' | 'assistant'; content: unknown[] }> = [];
    const pushBlocks = (role: 'user' | 'assistant', blocks: unknown[]) => {
      const prev = nonSystem[nonSystem.length - 1];
      if (prev && prev.role === role) {
        prev.content.push(...blocks);
      } else {
        nonSystem.push({ role, content: [...blocks] });
      }
    };
    for (const msg of messages) {
      if (msg.role === 'system') continue;
      if (msg.role === 'tool') {
        pushBlocks('user', [{ type: 'tool_result', tool_use_id: msg.toolCallId ?? 'unknown', content: msg.content }]);
      } else if (msg.role === 'assistant') {
        const blocks: unknown[] = [];
        if (msg.content) blocks.push({ type: 'text', text: msg.content });
        for (const tc of msg.toolCalls ?? []) {
          let parsed: unknown = {};
          try { parsed = JSON.parse(tc.arguments); } catch { parsed = {}; }
          blocks.push({ type: 'tool_use', id: tc.id, name: codec.toWire(tc.name), input: parsed });
        }
        pushBlocks('assistant', blocks.length ? blocks : [{ type: 'text', text: '' }]);
      } else {
        pushBlocks('user', [{ type: 'text', text: msg.content }]);
      }
    }

    const wireTools = tools.map((tool, idx) => ({
      name: codec.toWire(tool.name),
      description: tool.description,
      input_schema: tool.inputSchema,
      ...(idx === tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
    }));

    return {
      codec,
      body: {
        model: this.model,
        max_tokens: this.maxTokens,
        ...(system ? { system } : {}),
        messages: nonSystem,
        ...(wireTools.length ? { tools: wireTools } : {}),
        stream,
      },
    };
  }

  async complete(messages: ChatMessage[], tools: ToolSpec[]): Promise<AssistantTurn> {
    const { codec, body } = this.buildBody(messages, tools, false);
    const res = await fetch(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.options.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`ANTHROPIC_HTTP_${res.status}: ${(await res.text()).slice(0, 500)}`);
    }
    const json = (await res.json()) as {
      content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: unknown }>;
      usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
    };
    const textParts: string[] = [];
    const toolCalls: ToolCall[] = [];
    for (const block of json.content ?? []) {
      if (block.type === 'text' && block.text) textParts.push(block.text);
      if (block.type === 'tool_use' && block.name) {
        toolCalls.push({
          id: block.id ?? `tool_${toolCalls.length}`,
          name: codec.fromWire(block.name),
          arguments: JSON.stringify(block.input ?? {}),
        });
      }
    }
    const usage: TokenUsage | undefined = json.usage
      ? {
          inputTokens: json.usage.input_tokens ?? 0,
          outputTokens: json.usage.output_tokens ?? 0,
          cachedTokens: json.usage.cache_read_input_tokens ?? 0,
        }
      : undefined;
    return { text: textParts.join(''), toolCalls, usage };
  }

  async stream(messages: ChatMessage[], tools: ToolSpec[], options?: StreamOptions): Promise<AssistantTurn> {
    const { codec, body } = this.buildBody(messages, tools, true);
    const res = await fetch(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.options.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: options?.signal,
    });
    if (!res.ok || !res.body) {
      throw new Error(`ANTHROPIC_HTTP_${res.status}: ${(await res.text()).slice(0, 500)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    const toolAcc = new Map<number, { id: string; name: string; json: string }>();
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let ev: Record<string, unknown>;
        try { ev = JSON.parse(payload) as Record<string, unknown>; } catch { continue; }
        const type = String(ev.type ?? '');
        if (type === 'message_start') {
          const u = (ev.message as { usage?: { input_tokens?: number; cache_read_input_tokens?: number } } | undefined)?.usage;
          if (u) {
            usage.inputTokens += u.input_tokens ?? 0;
            usage.cachedTokens = (usage.cachedTokens ?? 0) + (u.cache_read_input_tokens ?? 0);
          }
        } else if (type === 'message_delta') {
          const u = ev.usage as { output_tokens?: number } | undefined;
          if (u?.output_tokens) usage.outputTokens += u.output_tokens;
        } else if (type === 'content_block_start') {
          const idx = Number(ev.index ?? 0);
          const block = ev.content_block as { type?: string; id?: string; name?: string } | undefined;
          if (block?.type === 'tool_use') {
            toolAcc.set(idx, { id: block.id ?? `tool_${idx}`, name: codec.fromWire(block.name ?? ''), json: '' });
          }
        } else if (type === 'content_block_delta') {
          const idx = Number(ev.index ?? 0);
          const delta = ev.delta as { type?: string; text?: string; thinking?: string; partial_json?: string } | undefined;
          if (delta?.type === 'text_delta' && delta.text) {
            text += delta.text;
            options?.onTextDelta?.(delta.text);
          } else if (delta?.type === 'thinking_delta' && delta.thinking) {
            options?.onReasoningDelta?.(delta.thinking);
          } else if (delta?.type === 'input_json_delta' && delta.partial_json) {
            const entry = toolAcc.get(idx);
            if (entry) entry.json += delta.partial_json;
          }
        }
      }
    }

    const toolCalls: ToolCall[] = [...toolAcc.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, entry]) => ({ id: entry.id, name: entry.name, arguments: entry.json || '{}' }));

    return { text, toolCalls, usage };
  }
}
