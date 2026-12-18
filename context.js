import { Tiktoken } from './vendor/tiktoken.js';
import ranks from './vendor/ranks/o200k_base.js';

const tokenizer = new Tiktoken(ranks);
const LIMIT = 2000;
const genericRoles = new Set([
  'generic', 'none', 'presentation', 'paragraph', 'group', 'Section',
  'LabelText', 'listitem', 'ListMarker',
]);
const privateRoles = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
const textRoles = new Set(['StaticText', 'heading', 'link', 'button', 'image', 'img', 'label']);

export function countTokens(text) {
  return tokenizer.encode(text, [], []).length;
}

export function cleanText(input) {
  return String(input ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, '')
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, '[email]')
    .replace(/\bBearer\s+[\w.+/=-]+/gi, '[redacted]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{12,}\b|\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, '[redacted]')
    .replace(/https?:\/\/[^\s<>"']+/gi, address => cleanUrl(address) ?? '[URL]')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function cleanUrl(input) {
  try {
    const url = new URL(input);
    if (!['https:', 'http:'].includes(url.protocol)) return null;
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

function* semanticNodes(nodes) {
  const byId = new Map(nodes.map(node => [node.nodeId, node]));
  const childIds = new Set(nodes.flatMap(node => node.childIds ?? []));
  const stack = nodes.filter(node => !childIds.has(node.nodeId)).reverse()
    .map(node => ({ node, parent: null, parentLabel: '' }));
  const visited = new Set();

  while (stack.length) {
    const { node, parent, parentLabel } = stack.pop();
    if (visited.has(node.nodeId)) continue;
    visited.add(node.nodeId);

    const role = node.role?.value ?? 'unknown';
    const label = cleanText(node.name?.value);
    const privateNode = privateRoles.has(role) || node.properties?.some(
      property => property.name === 'editable' && property.value?.value !== false,
    );
    const duplicate = role === 'StaticText' && label === parentLabel;
    const keep = !node.ignored && role !== 'InlineTextBox' && !duplicate &&
      !(genericRoles.has(role) && !label) && !(role === 'StaticText' && !label);
    const nextParent = keep ? node.nodeId : parent;
    const nextLabel = keep && textRoles.has(role) ? label : parentLabel;

    if (keep) yield { key: node.nodeId, parent, role, label: privateNode ? '' : label };
    if (privateNode) continue;

    const children = node.childIds ?? [];
    for (let i = children.length - 1; i >= 0; i--) {
      const child = byId.get(children[i]);
      if (child) stack.push({ node: child, parent: nextParent, parentLabel: nextLabel });
    }
  }
}

export function buildContext(tab, nodes) {
  const title = cleanText(tab.title) || 'Untitled page';
  const url = cleanUrl(tab.url);
  const context = {
    schemaVersion: 1,
    page: {
      name: countTokens(title) <= 160 ? title : 'Page title omitted',
      url: url && countTokens(url) <= 220 ? url : null,
    },
    accessibilityTree: { scope: 'top-document', nodes: [], omittedNodes: 0 },
  };
  const tree = context.accessibilityTree;
  const included = new Map();
  const serialize = () => JSON.stringify(context);
  // Reserve space for the final omitted-node count, then verify the exact payload.
  const budget = LIMIT - 16;
  const locale = /^([a-z]{2,3})(?:-|$)/i.exec(navigator.language ?? '')?.[1];
  const sentences = new Intl.Segmenter(locale, { granularity: 'sentence' });
  let consecutiveOmissions = 0;

  for (const candidate of semanticNodes(nodes)) {
    if (consecutiveOmissions >= 24) {
      tree.omittedNodes++;
      continue;
    }
    const entry = {
      id: tree.nodes.length + 1,
      parent: included.get(candidate.parent) ?? null,
      role: candidate.role,
    };
    tree.nodes.push(entry);

    let label = candidate.label;
    if (label && countTokens(label) > 260) {
      label = [...sentences.segment(label)].find(
        part => countTokens(part.segment) <= 220,
      )?.segment.trim() ?? '';
      entry.partial = true;
    }
    if (candidate.label && !label && candidate.role === 'StaticText') {
      tree.nodes.pop();
      tree.omittedNodes++;
      consecutiveOmissions++;
      continue;
    }
    if (label) entry.name = label;
    if (countTokens(serialize()) > budget) {
      tree.nodes.pop();
      tree.omittedNodes++;
      consecutiveOmissions++;
      continue;
    }
    consecutiveOmissions = 0;
    included.set(candidate.key, entry.id);
  }

  const json = serialize();
  const tokenCount = countTokens(json);
  if (tokenCount > LIMIT) throw new Error('The context exceeded its token budget.');
  return { context, json, tokenCount };
}
