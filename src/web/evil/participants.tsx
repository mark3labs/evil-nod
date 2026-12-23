import { useContext } from 'react';
import type { CollaborationEvent } from '../../shared/evil/collaboration';
import { BotAvatar } from '../components/bot-avatar';
import { ChatBots, focusMessage } from '../lib/bots';

export function Participants({
  event,
  navigate = false,
}: {
  event: CollaborationEvent;
  navigate?: boolean;
}) {
  const bots = useContext(ChatBots);
  function person(id: string, messageId: string) {
    const bot = bots.find((entry) => entry.id === id);
    if (!bot) return <span>Removed bot</span>;
    const label = (
      <>
        <BotAvatar name={bot.name} avatar={bot.avatar} size="sm" paused />
        <span>{bot.name}</span>
      </>
    );
    return navigate ? (
      <button
        type="button"
        aria-label={`Open ${bot.name}’s chat`}
        onClick={() => focusMessage(messageId, id)}
      >
        {label}
      </button>
    ) : (
      <span>{label}</span>
    );
  }
  return (
    <span className="evil-participants">
      {person(event.from, event.sentId)}
      <span>→</span>
      {person(event.to, event.receivedId)}
    </span>
  );
}
