import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CliModel,
  createModel,
  parseCliToolCalls,
  tokenizeCommandTemplate,
  transcribeAudio,
  type ToolSpec,
} from '../src/index.js';

const SAMPLE_TOOLS: ToolSpec[] = [
  { name: 'workspace.read', description: 'Read file', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
  { name: 'workspace.bash', description: 'Run shell', inputSchema: { type: 'object', properties: { command: { type: 'string' } } } },
];

test('CliModel (claude-cli) disables native CLI tools, parses stream-json, and extracts Grantbound tool calls', async () => {
  let capturedArgs: string[] = [];
  let capturedStdin = '';
  const deltas: string[] = [];

  const model = new CliModel({
    provider: 'claude-cli',
    model: 'sonnet',
    runner: async ({ args, stdin, onStdoutLine }) => {
      capturedArgs = args;
      capturedStdin = stdin;
      const lines = [
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [{
              type: 'text',
              text: 'Let me read that file.\n```grantbound_tool_call\n{"name":"workspace.read","arguments":{"path":"README.md"}}\n```',
            }],
          },
        }),
        JSON.stringify({
          type: 'result',
          result: 'Let me read that file.\n```grantbound_tool_call\n{"name":"workspace.read","arguments":{"path":"README.md"}}\n```',
          usage: { input_tokens: 120, output_tokens: 45, cache_read_input_tokens: 80 },
        }),
      ];
      for (const l of lines) onStdoutLine?.(l);
      return { stdout: lines.join('\n'), stderr: '', exitCode: 0 };
    },
  });

  const turn = await model.stream(
    [
      { role: 'system', content: 'Be helpful.' },
      { role: 'user', content: 'Read README.md' },
    ],
    SAMPLE_TOOLS,
    { onTextDelta: t => deltas.push(t) },
  );

  assert.ok(capturedArgs.includes('--tools'));
  assert.equal(capturedArgs[capturedArgs.indexOf('--tools') + 1], '');
  assert.ok(capturedArgs.includes('--model'));
  assert.equal(capturedArgs[capturedArgs.indexOf('--model') + 1], 'sonnet');
  assert.match(capturedStdin, /Read README\.md/);
  assert.equal(turn.text, 'Let me read that file.');
  assert.equal(turn.toolCalls.length, 1);
  assert.equal(turn.toolCalls[0]?.name, 'workspace.read');
  assert.equal(turn.toolCalls[0]?.arguments, JSON.stringify({ path: 'README.md' }));
  assert.deepEqual(turn.usage, { inputTokens: 120, outputTokens: 45, cachedTokens: 80 });
  assert.ok(deltas.length > 0);
});

test('CliModel (codex-cli) runs read-only sandbox exec and parses NDJSON agent_message', async () => {
  let capturedArgs: string[] = [];

  const model = new CliModel({
    provider: 'codex-cli',
    model: 'o4-mini',
    runner: async ({ args, onStdoutLine }) => {
      capturedArgs = args;
      const lines = [
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'All tests pass!' } }),
        JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 50, output_tokens: 12 } }),
      ];
      for (const l of lines) onStdoutLine?.(l);
      return { stdout: lines.join('\n'), stderr: '', exitCode: 0 };
    },
  });

  const turn = await model.complete([{ role: 'user', content: 'Status?' }], SAMPLE_TOOLS);
  assert.ok(capturedArgs.includes('exec'));
  assert.ok(capturedArgs.includes('--sandbox'));
  assert.equal(capturedArgs[capturedArgs.indexOf('--sandbox') + 1], 'read-only');
  assert.equal(turn.text, 'All tests pass!');
  assert.equal(turn.toolCalls.length, 0);
  assert.equal(turn.usage?.inputTokens, 50);
});

test('parseCliToolCalls ignores capabilities outside Grantbound AuthorizedView', () => {
  const raw = [
    'Trying forbidden tool.',
    '```grantbound_tool_call',
    '{"name":"unauthorized.shell","arguments":{"cmd":"rm -rf /"}}',
    '```',
  ].join('\n');
  const parsed = parseCliToolCalls(raw, SAMPLE_TOOLS);
  assert.equal(parsed.toolCalls.length, 0);
});

test('createModel constructs CliModel for claude-cli and codex-cli without an API key', () => {
  const claude = createModel({ provider: 'claude-cli', model: 'opus' });
  assert.ok(claude instanceof CliModel);
  assert.equal(claude.provider, 'claude-cli');

  const codex = createModel({ provider: 'codex-cli' });
  assert.ok(codex instanceof CliModel);
  assert.equal(codex.provider, 'codex-cli');
});

test('transcribeAudio supports local HTTP (Parakeet/Cohere/Whisper), local CLI, and custom command templates', async () => {
  const fakeWav = Buffer.from('RIFFdemoWAVEdata');

  // 1. Local HTTP OpenAI-compatible server (Parakeet / Cohere / Faster-Whisper)
  let seenUrl = '';
  let seenModel = '';
  const httpResult = await transcribeAudio(
    fakeWav,
    {
      engine: 'local-http',
      endpoint: 'http://127.0.0.1:8000/v1/audio/transcriptions',
      model: 'nvidia/parakeet-tdt-0.6b-v2',
      language: 'en',
    },
    {
      fetchFn: (async (url, init) => {
        seenUrl = String(url);
        const fd = init?.body as FormData;
        seenModel = String(fd.get('model') ?? '');
        return new Response(JSON.stringify({ text: '[00:00.000 --> 00:02.000] Fix the failing unit tests' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    },
  );
  assert.equal(seenUrl, 'http://127.0.0.1:8000/v1/audio/transcriptions');
  assert.equal(seenModel, 'nvidia/parakeet-tdt-0.6b-v2');
  assert.equal(httpResult.text, 'Fix the failing unit tests');

  // 2. Local CLI (whisper-cli)
  let cliBin = '';
  let cliArgs: string[] = [];
  const cliResult = await transcribeAudio(
    fakeWav,
    { engine: 'local-cli', binaryPath: 'whisper-cli', modelPath: '/models/ggml-base.bin', language: 'en' },
    {
      execFileFn: async (bin, args) => {
        cliBin = bin;
        cliArgs = args;
        return { stdout: '  Hello from local whisper  \n', stderr: '' };
      },
    },
  );
  assert.equal(cliBin, 'whisper-cli');
  assert.ok(cliArgs.includes('-m'));
  assert.ok(cliArgs.includes('/models/ggml-base.bin'));
  assert.equal(cliResult.text, 'Hello from local whisper');

  // 3. Custom command template tokenization & execution without shell
  assert.deepEqual(
    tokenizeCommandTemplate('python3 "my script.py" --input {file} --lang \'en\''),
    ['python3', 'my script.py', '--input', '{file}', '--lang', 'en'],
  );
  let customArgs: string[] = [];
  const customResult = await transcribeAudio(
    fakeWav,
    { engine: 'custom-cmd', commandTemplate: 'parakeet-mlx {file} --output-format txt' },
    {
      execFileFn: async (_bin, args) => {
        customArgs = args;
        return { stdout: 'Transcribed via parakeet-mlx', stderr: '' };
      },
    },
  );
  assert.ok(customArgs[0]?.endsWith('.wav'));
  assert.equal(customResult.text, 'Transcribed via parakeet-mlx');
});
