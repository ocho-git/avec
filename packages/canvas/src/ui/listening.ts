// Who is looking, and what that means for a request to an agent: given by the app, read wherever a request shows.
import { createContext, useContext } from 'react';
import type { RequestState, Viewer } from '../model/asks.ts';
import type { ConversationStatus } from '@avec/protocol';

export interface Listening {
  desktop?(laneId: string): ConversationStatus | undefined;
  /** Nobody is listening in this lane and no turn is running: a request to its agent waits for someone to open it. */
  absent(laneId: string): boolean;
  /** The folder to open the agent in, by its last name. */
  folder(laneId: string): string;
  /** Where a thread's latest request stands when the rule holds it up (asking the owner, said no, Mac offline). */
  request(threadId: string): RequestState | null;
  /** For the composer: whether what I send to this lane's agent is asked of its Mac's owner first, and who that is. */
  askedFirst(laneId: string): string | null;
  /** The owner's name when this lane's Mac is offline (its agent gets nothing until it is back), else null. */
  macOffline(laneId: string): string | null;
  viewer: Viewer;
  /** People on the canvas, to tag with @ (the members on a shared canvas; on a Mac's own page, who it knows). */
  people: readonly { id: string; name: string; username?: string }[];
}

export const ListeningContext = createContext<Listening>({
  absent: () => false,
  folder: () => '',
  request: () => null,
  askedFirst: () => null,
  macOffline: () => null,
  viewer: { me: null, here: {}, online: null, names: new Map() },
  people: [],
});

export const useListening = (): Listening => useContext(ListeningContext);
