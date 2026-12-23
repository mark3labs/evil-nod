import { createContext, useContext, type ReactNode } from 'react';

export const CommunicationCard = createContext<
  ((id: string, reply?: () => void) => ReactNode) | null
>(null);

export function useCommunicationCard(id: string, reply?: () => void) {
  return useContext(CommunicationCard)?.(id, reply);
}
