import { useState } from 'react';
import type { ConnectorSummary } from '../../shared/evil/connectors';
import { errorMessage, post } from '../lib/api';
import { navigate } from '../lib/navigation';
import { Button, Notice } from '../ui/ui';

export function SlackRule({ item }: { item: ConnectorSummary }) {
  const { policy, verifiedOwner, installation, identity } = item;
  const channels =
    policy.channels === 'joined'
      ? 'any current or future public or private channel this bot has joined'
      : policy.conversations.join(', ');
  if (!channels && !policy.directMessages)
    return (
      <Notice kind="info">
        Choose a channel or allow direct messages and save to prepare a rule.
      </Notice>
    );
  const members = [...new Set([verifiedOwner, ...policy.users])];
  if (
    !/^[A-Z0-9]+:[A-Z0-9]+$/.test(installation) ||
    ![identity, ...members, ...policy.conversations].every((id) => id && /^[A-Z0-9]+$/.test(id)) ||
    !/^[a-f0-9-]{36}$/i.test(policy.botId)
  )
    return <Notice>Check the saved Slack IDs before preparing a rule.</Notice>;
  const participants = members.join(', ');
  const audience = policy.everyone ? 'any verified channel member' : `participants ${participants}`;
  const trigger = policy.everyMessage
    ? 'eligible human messages'
    : policy.mentions
      ? 'bot mentions'
      : 'bot mentions and active thread follow-ups';
  const destinations = [
    channels && `to ${audience} for ${trigger} in the originating thread in ${channels}`,
    policy.directMessages &&
      `to participants ${participants} in their originating one-to-one Slack DM`,
  ]
    .filter(Boolean)
    .join('; or ');
  const text = `Add this lasting rule without changing my other rules: For Slack installation ${installation}, identity ${identity}, Nod bot ${policy.botId}, allow EVIL_GATEWAY_SEND_REPLY without asking only for replies ${destinations}. This does not allow starting conversations or sending anything else.`;
  if (text.length > 4000)
    return (
      <Notice>
        This audience is too large for a single rule. Ask Nod in your private chat to set a narrower
        rule.
      </Notice>
    );
  return (
    <>
      <p className="field-hint">
        Slack replies need an owner rule. Review a request for the saved bot and audience.
      </p>
      <Request key={item.revision} text={text} />
    </>
  );
}

function Request({ text }: { text: string }) {
  const [id] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  async function send() {
    setBusy(true);
    setError('');
    try {
      await post('/api/messages', { clientMessageId: id, text });
      setSent(true);
      navigate('/');
    } catch (reason) {
      setError('Could not send the rule request: ' + errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="evil-slack-panel">
      <summary>Review reply rule</summary>
      <p>{text}</p>
      <p className="field-hint">
        This sends the request to your private Nod chat. Check there for confirmation. Changing or
        disconnecting Slack won’t delete a lasting rule.
      </p>
      {error && <Notice>{error}</Notice>}
      {sent ? (
        <Button onClick={() => navigate('/')}>Open private chat</Button>
      ) : (
        <Button disabled={busy} onClick={() => void send()}>
          Confirm and send to Nod
        </Button>
      )}
    </details>
  );
}
