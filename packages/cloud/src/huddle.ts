// The huddle: voice, faces and screen share on a canvas, carried by Cloudflare RealtimeKit.
// One meeting per canvas, made the first time someone joins. The Worker holds the API token; a browser only
// ever gets a pass for one person in one meeting.
import type { Person } from './core.ts';
import type { Directory } from './directory.ts';

export interface HuddleConfig {
  accountId: string;
  appId: string;
  /** A Cloudflare API token with the Realtime permission. A secret. */
  token: string;
  /** The preset every participant joins with: it must allow audio, video and screen share. */
  preset: string;
  fetcher?: typeof fetch;
}

/** A pass for this person to join the canvas's huddle. They must already be known to be on the canvas. */
export async function joinHuddle(dir: Directory, config: HuddleConfig, canvasId: string, person: Person): Promise<{ token: string } | string> {
  const call = config.fetcher ?? fetch;
  const base = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/realtime/kit/${config.appId}`;
  const ask = async (path: string, body: unknown): Promise<Record<string, any> | undefined> => {
    const response = await call(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${config.token}` }, body: JSON.stringify(body) });
    const answer = (await response.json().catch(() => null)) as { success?: boolean; data?: Record<string, any> } | null;
    return response.ok && answer?.success ? answer.data : undefined;
  };
  let meeting = await dir.meeting(canvasId);
  if (!meeting) {
    const made = await ask('/meetings', { title: `Avec ${canvasId}` });
    if (typeof made?.id !== 'string') return 'The huddle could not be started.';
    // Two people joining at the same moment: the first meeting kept wins, and both use it.
    meeting = await dir.keepMeeting(canvasId, made.id);
  }
  const pass = await ask(`/meetings/${meeting}/participants`, { name: person.name, preset_name: config.preset, custom_participant_id: person.id });
  return typeof pass?.token === 'string' ? { token: pass.token } : 'You could not be let into the huddle.';
}
