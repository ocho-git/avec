import { useRef, type ReactNode } from 'react';

/**
 * Under the phone: its buttons in a round container, and a line of what the simulator is doing. The row has a fixed
 * height, so the phone never moves. While there is a line, the container shrinks a little and settles lower to make
 * room for it, and eases back when the line goes. (Only transforms and opacity move.)
 */
export function SimFoot({ hint, children }: { hint: string | null; children: ReactNode }) {
  // The line keeps its words while it fades out.
  const said = useRef('');
  if (hint) said.current = hint;
  return (
    <div className="sim-foot" data-hint={hint ? true : undefined}>
      <p className="sim-status" role="status">{said.current}</p>
      <div className="sim-controls">{children}</div>
    </div>
  );
}
