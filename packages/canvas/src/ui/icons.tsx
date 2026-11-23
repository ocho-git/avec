// Drawn here, so there is no icon set to load. One weight, one size.
import type { ReactNode } from 'react';

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const PlusIcon = () => (
  <Icon>
    <path d="M8 3.5v9M3.5 8h9" />
  </Icon>
);

export const MinusIcon = () => (
  <Icon>
    <path d="M3.5 8h9" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
);

/** Four corners: show everything. */
export const FitIcon = () => (
  <Icon>
    <path d="M2.75 6V3.75a1 1 0 0 1 1-1H6M10 2.75h2.25a1 1 0 0 1 1 1V6M13.25 10v2.25a1 1 0 0 1-1 1H10M6 13.25H3.75a1 1 0 0 1-1-1V10" />
  </Icon>
);

export const SendIcon = () => (
  <Icon>
    <path d="M8 13V3.5M4 7.5l4-4 4 4" />
  </Icon>
);

/** A speech bubble: leave a note. */
export const NoteIcon = () => (
  <Icon>
    <path d="M3 12.5V4.75a1.75 1.75 0 0 1 1.75-1.75h6.5A1.75 1.75 0 0 1 13 4.75v4.5A1.75 1.75 0 0 1 11.25 11H5.5z" />
  </Icon>
);

export const ChevronDown = () => (
  <Icon>
    <path d="M4.5 6.5L8 10l3.5-3.5" />
  </Icon>
);

export const ChevronLeft = () => (
  <Icon>
    <path d="M9.5 4L5.5 8l4 4" />
  </Icon>
);

export const CheckIcon = () => (
  <Icon>
    <path d="M3.5 8.5l3 3 6-7" />
  </Icon>
);

/** Two halves: compare before and after. */
export const CompareIcon = () => (
  <Icon>
    <rect x="2.75" y="2.75" width="10.5" height="10.5" rx="2" />
    <path d="M8 1.5v13" />
  </Icon>
);

/** A pen nib. */
export const PenIcon = () => (
  <Icon>
    <path d="M10.25 2.75l3 3-7.5 7.5H2.75v-3z" />
    <path d="M8.75 4.25l3 3" />
  </Icon>
);

/** An eraser block. */
export const EraserIcon = () => (
  <Icon>
    <path d="M6.25 13.25h7M2.9 9.9l6.6-6.6a1.4 1.4 0 0 1 2 0l2.2 2.2a1.4 1.4 0 0 1 0 2l-5.75 5.75H5.8L2.9 11.9a1.4 1.4 0 0 1 0-2z" />
    <path d="M5.75 7.05l4.2 4.2" />
  </Icon>
);

export const UndoIcon = () => (
  <Icon>
    <path d="M5.5 3.5L2.75 6.25 5.5 9" />
    <path d="M2.75 6.25h6.5a3.5 3.5 0 0 1 0 7H6.5" />
  </Icon>
);

export const TrashIcon = () => (
  <Icon>
    <path d="M2.75 4.25h10.5M6.25 4.25v-1.5h3.5v1.5M4.25 4.25l.6 8.6a1 1 0 0 0 1 .9h4.3a1 1 0 0 0 1-.9l.6-8.6" />
  </Icon>
);

/** Two links of a chain: copy a link. */
export const LinkIcon = () => (
  <Icon>
    <path d="M6.75 9.25a2.75 2.75 0 0 0 3.9.1l2-2a2.75 2.75 0 0 0-3.9-3.9l-.75.75" />
    <path d="M9.25 6.75a2.75 2.75 0 0 0-3.9-.1l-2 2a2.75 2.75 0 0 0 3.9 3.9l.75-.75" />
  </Icon>
);
