import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';

export const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id);

async function steps(root, id, name) {
  const result = new Map();
  let text;
  try {
    const file = join(await realpath(root), 'antigravity', 'brain', id, '.system_generated', 'logs', name);
    if (await realpath(file) !== file) throw new Error('Unexpected transcript link');
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return result;
    throw error;
  }
  for (const line of text.split('\n')) {
    try {
      const row = JSON.parse(line);
      if (Number.isSafeInteger(row?.step_index)) result.set(row.step_index, row);
    } catch { /* a partial tail will be reread on the next poll */ }
  }
  return result;
}

export async function transcript(root, id) {
  if (!validId(id)) throw new Error('Invalid conversation_id');
  const rows = await steps(root, id, 'transcript.jsonl');
  let full;
  for (const row of rows.values()) {
    if (!row.truncated_fields?.includes('content')) continue;
    full ??= await steps(root, id, 'transcript_full.jsonl');
    const other = full.get(row.step_index);
    if (other?.type === row.type && typeof other.content === 'string') row.content = other.content;
  }
  return [...rows.values()].sort((a, b) => a.step_index - b.step_index);
}

// AGY wraps a user's message in <USER_REQUEST>…</USER_REQUEST> plus metadata.
export function userText(content) {
  if (typeof content !== 'string') return '';
  const match = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(content);
  return (match ? match[1] : content).trim();
}

export function messages(rows) {
  return rows.flatMap(({ step_index, type, content }) => {
    const who = type === 'USER_INPUT' ? 'asked' : type === 'PLANNER_RESPONSE' ? 'said' : undefined;
    const text = type === 'USER_INPUT' ? userText(content) : content;
    return who && typeof text === 'string' && text.trim() ? [{ id: String(step_index), who, text }] : [];
  });
}
