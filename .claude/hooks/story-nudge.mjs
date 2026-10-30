#!/usr/bin/env node
/**
 * UserPromptSubmit hook: when a short, free-text request names a work item and asks to deliver it,
 * remind Claude to go through the /story skill instead of improvising a lifecycle.
 *
 * It never blocks. Its output becomes context, so the worst case is a reminder that was not needed,
 * which is why it stays quiet unless the prompt really looks like an instruction to deliver an item:
 * not a question, not a slash command, not a long pasted document, and not a message relayed by another
 * agent. An id mentioned in passing ("what does US-3 do?") is not a request.
 */
import { pathToFileURL } from 'node:url';
import { readPayload, addContext, guard, ROOT } from './lib.mjs';

// Verbs that mean "deliver this item". Deliberately not "do", "plan", "review" or "complete", which are
// ordinary words that appear in prompts about an item without being a request to work on it.
const VERBS = /\b(implement|build|start|work(?:ing)? on|fix|ship|pick up|finish|close|deliver|resume|continue)\b/i;
const QUESTION = /\?\s*$|^\s*(what|how|why|who|when|where|which|explain|show|list|summari[sz]e|describe|tell me|is|are|does|did|can you explain)\b/i;
const RELAYED = /\[subagent|<agent-message|<task-notification|another claude session|subagent hand-back|<system-reminder|<ci-monitor-event/i;
const MAX_LENGTH = 600;

/** Returns the reminder text, or null when the prompt needs none. */
export function decide({ prompt, prefixes }) {
  const text = String(prompt || '').trim();
  if (!text || text.startsWith('/') || text.length > MAX_LENGTH) return null;
  if (RELAYED.test(text) || QUESTION.test(text)) return null;
  const id = text.match(new RegExp(`\\b((?:${prefixes.join('|')})-\\d+)\\b`, 'i'));
  if (!id || !VERBS.test(text)) return null;
  const itemId = id[1].toUpperCase();
  return `This prompt names work item ${itemId} and asks to deliver it. Use the story skill (/story ${itemId}): it reads the item's folder and stage and runs the next lifecycle step through the transition script, so the folder, stage and dates cannot drift. Do not move the file or edit its status by hand.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  guard(async () => {
    const { loadConfig } = await import('../../scripts/lib/config.mjs');
    const payload = readPayload();
    const cfg = loadConfig(ROOT);
    const prefixes = Object.values(cfg.items.types).map((t) => t.prefix);
    const text = decide({ prompt: payload.prompt, prefixes });
    if (text) addContext('UserPromptSubmit', text);
  });
}
