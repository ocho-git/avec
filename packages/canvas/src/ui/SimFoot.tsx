import { useRef, type ReactNode } from 'react';

/**
 * Under the phone: its buttons in a round container, and a line of what the simulator is doing. The row has a fixed
 * height, so the phone never moves. With `line` the words stay (who controls the simulator), above the container as it
 * is; a `hint` then replaces them for a while. While there is a line, the container shrinks a little and settles lower to make
 * room for it, and eases back when the line goes. (Only transforms and opacity move.)
 */
export function SimFoot({ hint, line, children }: { hint: string | null; line?: string; children: ReactNode }) {
  // The line keeps its words while it fades out.
  const said = useRef('');
  const text = hint ?? line ?? null;
  if (text) said.current = text;
  return (
    <div className="sim-foot" data-hint={hint && line === undefined ? true : undefined} data-line={line !== undefined ? true : undefined}>
      <p className="sim-status" role="status">{said.current}</p>
      <div className="sim-controls">{children}</div>
    </div>
  );
}
