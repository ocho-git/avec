import { useEffect } from 'react';

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const CMD = MAC ? '⌘' : 'Ctrl';

interface Group {
  title: string;
  rows: readonly (readonly [string, string])[];
}

const groups = (room: boolean): Group[] => [
  {
    title: 'Move around',
    rows: [
      ['1', 'Fit everything'],
      ['2', 'Zoom to the selected still'],
      ['0', 'Actual size'],
      ['+  −', 'Zoom in, out'],
      ['Space', 'Hold and drag to pan'],
      ['Arrow keys', 'Pan (Shift for more)'],
      ['Tab  ⇧Tab', 'Next, previous still'],
      ['G  F', 'Grid, Flows'],
      ['O', 'Overview or all screens; ↩ opens a stack, Esc goes back'],
    ],
  },
  {
    title: 'Comments',
    rows: [
      ['D', 'Diff: what changed on every screen'],
      ['N', 'Comment'],
      ['P', 'Annotate'],
      ['↩', 'Write on the selected still'],
      ['.  ,', 'Next, previous comment'],
      ['R', 'Resolve, reopen the open comment'],
      ['C', 'Before and after on the selected screen; a variant against its base'],
      ['⇧C', 'A variant side by side with its base'],
      [`${CMD}Z`, 'Undo the last stroke'],
      ['Esc', 'Let go, back to the cursor'],
    ],
  },
  {
    title: 'Panels',
    rows: [
      ['[', 'Screens'],
      [']', 'Comments'],
      ['V', 'Versions'],
      ['S', 'Simulator'],
      [`${CMD}\\`, 'Put every panel away'],
      [`⇧${CMD}\\`, 'Bring them back'],
      [`${CMD}/  ?`, 'This list'],
    ],
  },
  ...(room
    ? [
        {
          title: 'Huddle',
          rows: [
            ['H', 'Join, leave'],
            ['M', 'Mute, unmute'],
            [`⇧${CMD}S`, 'Share your screen'],
            ['/', 'Say something at your cursor'],
          ],
        } as Group,
      ]
    : []),
];

/** Every shortcut on one sheet. Opens with cmd and / (or ?), closes with Esc or a press outside it. */
export function ShortcutSheet({ onClose, room }: { onClose(): void; room: boolean }) {
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape') onClose();
    };
    window.addEventListener('keydown', onDown);
    return () => window.removeEventListener('keydown', onDown);
  }, [onClose]);
  return (
    <div className="shortcuts-backdrop" onPointerDown={onClose}>
      <section className="shortcuts" role="dialog" aria-label="Keyboard shortcuts" onPointerDown={(e) => e.stopPropagation()}>
        <h2>Keyboard shortcuts</h2>
        <div className="shortcuts-groups">
          {groups(room).map((g) => (
            <div key={g.title} className="shortcuts-group">
              <h3>{g.title}</h3>
              <dl>
                {g.rows.map(([keys, what]) => (
                  <div key={keys}>
                    <dt>
                      {keys.split(/\s{2,}|(?<=\S) \+ (?=\S)/).map((k, i) => (
                        <kbd key={i}>{k}</kbd>
                      ))}
                    </dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
