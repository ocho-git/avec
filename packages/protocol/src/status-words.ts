// Where a Claude chat stands with Avec, in the words both the chat's status line and the canvas chip use, so the two
// never say different things. The status line adds the one thing to type; the chip says the same words.

export interface ChatStatus {
  /** A chat in this project is linked to Avec and has been heard from lately. */
  linked: boolean;
  /** Not linked because another chat is. */
  otherChat?: boolean;
  waiting: number;
  /** The owner paused delivery from the chat. */
  held: boolean;
  updating: boolean;
  firstBuildWaits?: boolean;
}

export const commentsWaiting = (n: number): string => (n === 1 ? '1 comment waiting' : `${n} comments waiting`);

/** The words, in order, lower case: "linked", "paused", "2 comments waiting", ... */
export function chatStatusWords(s: ChatStatus): string[] {
  if (!s.linked) return [s.otherChat ? 'in use by another chat' : 'not linked'];
  return [
    'linked',
    ...(s.held ? ['paused'] : []),
    ...(s.held || s.waiting ? [commentsWaiting(s.waiting)] : []),
    ...(s.firstBuildWaits ? ['first build waits for your yes on the canvas'] : []),
    ...(s.updating ? ['screens updating'] : []),
  ];
}

/** The same words as one line for the canvas: "Linked · 2 comments waiting". */
export function chatStatusLine(words: readonly string[]): string {
  const line = words.join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}
