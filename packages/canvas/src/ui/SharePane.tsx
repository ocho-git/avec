import { useState } from 'react';

const COMMAND = 'avec share';

/**
 * Sharing starts on the Mac, not in the page: the daemon links this Mac to a canvas on avec.dev once its owner agrees.
 * Until the daemon can start that from here, this says what to run.
 */
export function SharePane() {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(COMMAND);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="dock-pane share-pane" aria-label="Share">
      <div className="dock-body share-body">
        <p>Sharing starts from this Mac. In the lane’s folder, run:</p>
        <div className="share-command">
          <code>{COMMAND}</code>
          <button type="button" className="text-button" onClick={() => void copy()}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <p>Agree to the link it shows and pick a canvas. The people you invite open it at avec.dev, and their faces and the huddle appear here.</p>
        <p className="share-note">
          <code>avec unshare</code> stops it.
        </p>
      </div>
    </div>
  );
}
