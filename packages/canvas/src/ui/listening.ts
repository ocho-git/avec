// Whether an agent will pick up a comment in a lane now. Given by the app, read where a request to an agent shows.
import { createContext, useContext } from 'react';

export interface Listening {
  /** Nobody is listening in this lane and no turn is running: a request to its agent waits for someone to open it. */
  absent(laneId: string): boolean;
  /** The folder to open the agent in, by its last name. */
  folder(laneId: string): string;
}

export const ListeningContext = createContext<Listening>({ absent: () => false, folder: () => '' });

export const useListening = (): Listening => useContext(ListeningContext);
