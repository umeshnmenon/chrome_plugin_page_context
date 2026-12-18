import {
  RESPONSE_JSON_SCHEMA,
  RESPONSE_SCHEMA_TEXT,
  validateResponse,
  extractStreamingAnswer,
} from './schema.js';

export const GEMINI_MODELS = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite (free tier)',
    inputPer1M: 0.30,
    outputPer1M: 2.50,
  },
  {
    id: 'gemini-3-flash-preview',
    label: 'Gemini 3 Flash Preview (free tier)',
    inputPer1M: 0.50,
    outputPer1M: 3.00,
  },
];

export const DEFAULT_MODEL = GEMINI_MODELS[0].id;

export function getModelInfo(modelId) {
  return GEMINI_MODELS.find(m => m.id === modelId) ?? GEMINI_MODELS[0];
}

export function estimatePaidEquivalentUsd(modelId, inputTokens = 0, outputTokens = 0) {
  const info = getModelInfo(modelId);
  return (inputTokens / 1_000_000) * info.inputPer1M + (outputTokens / 1_000_000) * info.outputPer1M;
}

export function buildSystemInstruction(contextJson) {
  return [
    'You are a helpful, accurate page-context assistant for a Chrome extension.',
    'Answer the user question ONLY using the Accessibility Tree JSON page context provided below.',
    'Do not invent facts, prices, links, dates, or names not present in the page context.',
    'If the answer is not in the page context, set "grounded" to false, "confidence" to "low", "citedNodeIds" to [], and briefly explain that the information is not present on the captured page.',
    'Always cite the exact integer node "id" values from accessibilityTree.nodes that support your answer.',
    'Always output keys in order starting with "answer" so streaming works smoothly.',
    'Return ONLY a single raw JSON object matching this exact schema (no markdown fences, no extra keys):',
    RESPONSE_SCHEMA_TEXT,
    '',
    'PAGE CONTEXT JSON:',
    contextJson,
  ].join('\n');
}

function addUsage(total, chunkUsage) {
  if (!chunkUsage) return total;
  return {
    promptTokenCount: total.promptTokenCount + (chunkUsage.promptTokenCount ?? 0),
    candidatesTokenCount: total.candidatesTokenCount + (chunkUsage.candidatesTokenCount ?? 0),
    thoughtsTokenCount: total.thoughtsTokenCount + (chunkUsage.thoughtsTokenCount ?? 0),
    totalTokenCount: total.totalTokenCount + (chunkUsage.totalTokenCount ?? 0),
  };
}

function makeDeltaUsage(prev, curr) {
  if (!curr) return null;
  return {
    promptTokenCount: curr.promptTokenCount ?? prev.promptTokenCount ?? 0,
    candidatesTokenCount: curr.candidatesTokenCount ?? prev.candidatesTokenCount ?? 0,
    thoughtsTokenCount: curr.thoughtsTokenCount ?? prev.thoughtsTokenCount ?? 0,
    totalTokenCount: curr.totalTokenCount ?? prev.totalTokenCount ?? 0,
  };
}

async function streamOnce({ apiKey, model, systemInstruction, contents, signal, onRawDelta, onAnswerDelta }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const startedAt = performance.now();
  let firstChunkAt = null;
  let lastAnswerLen = 0;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
        responseJsonSchema: RESPONSE_JSON_SCHEMA,
      },
    }),
    signal,
  });

  if (!response.ok) {
    let message = `Gemini API error (${response.status})`;
    try {
      const errBody = await response.json();
      if (errBody?.error?.message) message = `${message}: ${errBody.error.message}`;
    } catch {
      const txt = await response.text().catch(() => '');
      if (txt) message = `${message}: ${txt.slice(0, 300)}`;
    }
    throw new Error(message);
  }

  if (!response.body) {
    throw new Error('Streaming response body unavailable in this browser.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let rawText = '';
  let attemptUsage = { promptTokenCount: 0, candidatesTokenCount: 0, thoughtsTokenCount: 0, totalTokenCount: 0 };

  const processEventLine = line => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;

    let chunk;
    try {
      chunk = JSON.parse(payload);
    } catch {
      return;
    }

    if (chunk.error?.message) {
      throw new Error(`Gemini stream error: ${chunk.error.message}`);
    }

    if (chunk.usageMetadata) {
      attemptUsage = makeDeltaUsage(attemptUsage, chunk.usageMetadata);
    }

    const parts = chunk.candidates?.[0]?.content?.parts ?? [];
    for (const part of parts) {
      if (part.thought) continue;
      if (typeof part.text !== 'string' || !part.text) continue;
      rawText += part.text;
      onRawDelta?.(part.text, rawText);

      const extracted = extractStreamingAnswer(rawText);
      if (extracted.found && extracted.text.length > lastAnswerLen) {
        if (firstChunkAt === null) firstChunkAt = performance.now();
        lastAnswerLen = extracted.text.length;
        onAnswerDelta?.(extracted.text, extracted.complete);
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      processEventLine(line);
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const line of buffer.split(/\r?\n/)) {
      processEventLine(line);
    }
  }

  const endedAt = performance.now();
  return {
    rawText,
    latencyMs: Math.round(endedAt - startedAt),
    ttftMs: firstChunkAt === null ? null : Math.round(firstChunkAt - startedAt),
    usage: attemptUsage,
  };
}

/**
 * Streams a grounded JSON answer from Gemini, validates it against the schema,
 * and retries once with the validation error message if validation fails.
 */
export async function askPageContext({
  apiKey,
  model = DEFAULT_MODEL,
  contextJson,
  validNodeIds = null,
  history = [],
  question,
  onStreamText,
  onRawText,
  onStatus,
  signal,
}) {
  if (!apiKey) {
    throw new Error('Missing Gemini API key. Add GEMINI_API_KEY to .env and run .\\sync-env.ps1.');
  }

  const overallStart = performance.now();
  const systemInstruction = buildSystemInstruction(contextJson);
  const baseContents = [
    ...history.map(turn => ({
      role: turn.role,
      parts: [{ text: turn.text }],
    })),
    { role: 'user', parts: [{ text: question }] },
  ];

  let totalUsage = { promptTokenCount: 0, candidatesTokenCount: 0, thoughtsTokenCount: 0, totalTokenCount: 0 };

  onStatus?.(`Streaming from ${model}…`);
  const first = await streamOnce({
    apiKey,
    model,
    systemInstruction,
    contents: baseContents,
    signal,
    onRawDelta: (_delta, full) => onRawText?.(full, 1),
    onAnswerDelta: text => onStreamText?.(text, 1),
  });
  totalUsage = addUsage(totalUsage, first.usage);

  const firstCheck = validateResponse(first.rawText, validNodeIds);
  if (firstCheck.ok) {
    return {
      ok: true,
      data: firstCheck.data,
      rawText: first.rawText,
      validJson: true,
      firstAttemptValid: true,
      retried: false,
      firstAttemptError: null,
      validationError: null,
      attempts: 1,
      model,
      ttftMs: first.ttftMs,
      latencyMs: Math.round(performance.now() - overallStart),
      usage: totalUsage,
    };
  }

  // Validation failed — retry once with the exact validation error message.
  onStatus?.(`Validation failed (${firstCheck.error}) — retrying once…`);
  onStreamText?.('', 2);

  const retryContents = [
    ...baseContents,
    { role: 'model', parts: [{ text: first.rawText || '{}' }] },
    {
      role: 'user',
      parts: [
        {
          text: [
            `Your previous response failed schema validation with this error: ${firstCheck.error}`,
            'Please fix the error and return ONLY a valid raw JSON object matching the exact schema:',
            RESPONSE_SCHEMA_TEXT,
            `Original question: ${question}`,
          ].join('\n'),
        },
      ],
    },
  ];

  const second = await streamOnce({
    apiKey,
    model,
    systemInstruction,
    contents: retryContents,
    signal,
    onRawDelta: (_delta, full) => onRawText?.(full, 2),
    onAnswerDelta: text => onStreamText?.(text, 2),
  });
  totalUsage = addUsage(totalUsage, second.usage);

  const secondCheck = validateResponse(second.rawText, validNodeIds);
  return {
    ok: secondCheck.ok,
    data: secondCheck.ok ? secondCheck.data : null,
    rawText: second.rawText,
    validJson: secondCheck.ok,
    firstAttemptValid: false,
    retried: true,
    firstAttemptError: firstCheck.error,
    validationError: secondCheck.ok ? null : secondCheck.error,
    attempts: 2,
    model,
    ttftMs: second.ttftMs ?? first.ttftMs,
    latencyMs: Math.round(performance.now() - overallStart),
    usage: totalUsage,
  };
}
