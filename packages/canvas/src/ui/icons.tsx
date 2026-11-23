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

/** A panel on the left: the navigator. */
export const SidebarIcon = () => (
  <Icon>
    <rect x="2.25" y="3" width="11.5" height="10" rx="2" />
    <path d="M6.25 3v10" />
  </Icon>
);

/** A row of moments: the versions strip. */
export const TimelineIcon = () => (
  <Icon>
    <path d="M2.5 11.5h11" />
    <circle cx="4.5" cy="11.5" r="1.25" />
    <circle cx="8" cy="11.5" r="1.25" />
    <circle cx="11.5" cy="11.5" r="1.25" />
    <path d="M4.5 9V5.5M8 9V4M11.5 9V6.5" />
  </Icon>
);

/** Two speech bubbles: the comments list. */
export const CommentsIcon = () => (
  <Icon>
    <path d="M2.75 10.75V4.5a1.5 1.5 0 0 1 1.5-1.5h5.5a1.5 1.5 0 0 1 1.5 1.5v3.25a1.5 1.5 0 0 1-1.5 1.5H5z" />
    <path d="M11.25 6h.5a1.5 1.5 0 0 1 1.5 1.5v5.25l-2.25-1.5H8a1.5 1.5 0 0 1-1.5-1.5" />
  </Icon>
);

/** A phone: the simulator panel. */
export const PhoneIcon = () => (
  <Icon>
    <rect x="4.25" y="1.75" width="7.5" height="12.5" rx="2" />
    <path d="M7 12h2" />
  </Icon>
);

/** A phone with a play mark: open this screen live in the simulator. */
export const LiveIcon = () => (
  <Icon>
    <rect x="4.25" y="1.75" width="7.5" height="12.5" rx="2" />
    <path d="M7 6.1v3.8L10 8z" fill="currentColor" strokeWidth="1" />
  </Icon>
);

/** Home: back to the app itself. */
export const HomeIcon = () => (
  <Icon>
    <path d="M2.75 7.25L8 2.75l5.25 4.5" />
    <path d="M4.25 6.25v6.25a.75.75 0 0 0 .75.75h6a.75.75 0 0 0 .75-.75V6.25" />
  </Icon>
);

/** An app: open the lane's app itself. */
export const AppIcon = () => (
  <Icon>
    <rect x="2.75" y="2.75" width="10.5" height="10.5" rx="3" />
    <path d="M6.25 8h3.5M8 6.25v3.5" />
  </Icon>
);

/** A picture with a plus: keep what is on screen as a picture on the canvas. */
export const KeepIcon = () => (
  <Icon>
    <path d="M13.25 8.5v3.25a1.5 1.5 0 0 1-1.5 1.5h-7.5a1.5 1.5 0 0 1-1.5-1.5v-7.5a1.5 1.5 0 0 1 1.5-1.5H7.5" />
    <path d="M2.75 11l3-3 2.5 2.5 1.5-1.5 3.5 3.5" />
    <path d="M11.5 1.75v4.5M9.25 4h4.5" />
  </Icon>
);

/** Two people: who is on this canvas. */
export const PeopleIcon = () => (
  <Icon>
    <circle cx="6" cy="5.75" r="2.25" />
    <path d="M2.25 13c.4-2.1 1.9-3.25 3.75-3.25S9.35 10.9 9.75 13" />
    <path d="M10.25 3.6a2.25 2.25 0 0 1 0 4.3M11.75 9.9c1.1.4 1.8 1.4 2 3.1" />
  </Icon>
);

/** A mark in a circle: requests that wait on my answer. */
export const AskIcon = () => (
  <Icon>
    <path d="M8 2.75a5.25 5.25 0 1 1 0 10.5 5.25 5.25 0 0 1 0-10.5z" />
    <path d="M8 5.25v3.25M8 10.75v.01" />
  </Icon>
);
