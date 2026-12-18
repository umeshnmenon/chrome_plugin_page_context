export const RESPONSE_FIELDS = [
  'answer',
  'grounded',
  'confidence',
  'citedNodeIds',
  'followUpQuestions',
];

export const CONFIDENCE_VALUES = ['high', 'medium', 'low'];

export const RESPONSE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: RESPONSE_FIELDS,
  propertyOrdering: RESPONSE_FIELDS,
  properties: {
    answer: {
      type: 'string',
      description: 'Concise, direct answer grounded strictly in the provided page context.',
    },
    grounded: {
      type: 'boolean',
      description: 'True if the answer is supported by the page context; false if missing from the page.',
    },
    confidence: {
      type: 'string',
      enum: CONFIDENCE_VALUES,
      description: 'Confidence level based strictly on the available page context.',
    },
    citedNodeIds: {
      type: 'array',
      description: 'Exact integer node IDs from accessibilityTree.nodes that support the answer.',
      items: { type: 'integer' },
    },
    followUpQuestions: {
      type: 'array',
      description: 'Up to 3 short suggested follow-up questions answerable from this page.',
      items: { type: 'string' },
    },
  },
};

export const RESPONSE_SCHEMA_TEXT = `{
  "answer": string (non-empty, direct answer grounded in the page context),
  "grounded": boolean (true if supported by page context, false otherwise),
  "confidence": "high" | "medium" | "low",
  "citedNodeIds": integer[] (each must exist in accessibilityTree.nodes[].id; empty array if ungrounded),
  "followUpQuestions": string[] (0 to 3 short non-empty strings)
}`;

/**
 * Strictly validates a model JSON response against RESPONSE_JSON_SCHEMA
 * and optionally verifies citedNodeIds against the captured page nodes.
 */
export function validateResponse(rawText, validNodeIds = null) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, error: 'Response is empty; expected a JSON object.' };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON syntax: ${err.message}. Return raw JSON only with no markdown fences.`,
    };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Root value must be a JSON object.' };
  }

  const keys = Object.keys(parsed);
  const missing = RESPONSE_FIELDS.filter(field => !(field in parsed));
  if (missing.length) {
    return { ok: false, error: `Missing required field(s): ${missing.join(', ')}.` };
  }

  const extra = keys.filter(key => !RESPONSE_FIELDS.includes(key));
  if (extra.length) {
    return { ok: false, error: `Unexpected extra field(s): ${extra.join(', ')}.` };
  }

  if (typeof parsed.answer !== 'string' || !parsed.answer.trim()) {
    return { ok: false, error: 'Field "answer" must be a non-empty string.' };
  }

  if (typeof parsed.grounded !== 'boolean') {
    return { ok: false, error: 'Field "grounded" must be a boolean (true or false).' };
  }

  if (!CONFIDENCE_VALUES.includes(parsed.confidence)) {
    return {
      ok: false,
      error: `Field "confidence" must be one of: ${CONFIDENCE_VALUES.join(', ')}.`,
    };
  }

  if (!Array.isArray(parsed.citedNodeIds)) {
    return { ok: false, error: 'Field "citedNodeIds" must be an array of integers.' };
  }

  const allowedIds = validNodeIds instanceof Set
    ? validNodeIds
    : Array.isArray(validNodeIds)
      ? new Set(validNodeIds)
      : null;

  for (const id of parsed.citedNodeIds) {
    if (!Number.isInteger(id) || id < 1) {
      return {
        ok: false,
        error: `Field "citedNodeIds" contains invalid ID (${JSON.stringify(id)}); must be positive integers.`,
      };
    }
    if (allowedIds && !allowedIds.has(id)) {
      return {
        ok: false,
        error: `Field "citedNodeIds" contains node ID ${id} which does not exist in accessibilityTree.nodes.`,
      };
    }
  }

  if (!Array.isArray(parsed.followUpQuestions)) {
    return { ok: false, error: 'Field "followUpQuestions" must be an array of strings.' };
  }

  if (parsed.followUpQuestions.length > 3) {
    return {
      ok: false,
      error: `Field "followUpQuestions" must have at most 3 items (got ${parsed.followUpQuestions.length}).`,
    };
  }

  for (const item of parsed.followUpQuestions) {
    if (typeof item !== 'string' || !item.trim()) {
      return {
        ok: false,
        error: 'Every entry in "followUpQuestions" must be a non-empty string.',
      };
    }
  }

  return { ok: true, data: parsed };
}

/**
 * Incrementally extracts and unescapes the "answer" string from a partially
 * streamed JSON response so the UI can show smooth live text while streaming.
 */
export function extractStreamingAnswer(partialJson) {
  const match = /"answer"\s*:\s*"/.exec(partialJson);
  if (!match) return { found: false, text: '', complete: false };

  let i = match.index + match[0].length;
  let out = '';
  while (i < partialJson.length) {
    const ch = partialJson[i];
    if (ch === '"') {
      return { found: true, text: out, complete: true };
    }
    if (ch === '\\') {
      if (i + 1 >= partialJson.length) break;
      const next = partialJson[i + 1];
      if (next === 'u') {
        if (i + 5 >= partialJson.length) break;
        const hex = partialJson.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
          continue;
        }
        break;
      }
      const escapes = {
        '"': '"',
        '\\': '\\',
        '/': '/',
        b: '\b',
        f: '\f',
        n: '\n',
        r: '\r',
        t: '\t',
      };
      out += escapes[next] ?? next;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }

  return { found: true, text: out, complete: false };
}
