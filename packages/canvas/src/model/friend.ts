// What a friend is told on a shared canvas: once, on their first look, what they can do here at their level, in plain
// words; and again only when the owner changes it. Pure, so each level's words can be tested.
import type { AgentKind } from '@avec/protocol';

export interface FriendWords {
  /** The person whose Mac hosts the project. */
  owner: string;
  project: string;
  agent?: AgentKind;
  /** 1 comment, 2 ask the agent, 3 wake it too. 0: no access any more (said without who did it). */
  level: 0 | 1 | 2 | 3;
  coarse?: boolean;
}

function what({ owner, project, agent, level }: FriendWords): string {
  const name = agent === 'codex' ? 'Codex' : 'Claude';
  const tag = agent === 'codex' ? '@codex' : '@claude';
  if (level === 0) return `You no longer have access to ${project}.`;
  if (level === 1) return `Your comments go to ${owner}, who decides what changes.`;
  if (level === 2) return `Tag ${tag} in a comment to ask ${name} for a change in ${project}.`;
  return `Tag ${tag} in a comment to ask ${name} for a change in ${project}, and wake ${name} when it isn’t listening.`;
}

/** The first look: how to start, then what they can do. */
export function friendFirstLook(words: FriendWords): string {
  if (words.level === 0) return what(words);
  return `${words.coarse ? 'Tap' : 'Click'} a screen to comment. ${what(words)}`;
}

/** The owner changed what they can do: said once, as news. */
export function friendLevelChanged(words: FriendWords, before: number): string | undefined {
  if (words.level === before) return undefined;
  if (words.level === 0) return what(words);
  if (words.level > before) return `${words.owner} now lets you do more. ${what(words)}`;
  return `${words.owner} changed what you can do here. ${what(words)}`;
}
