import { useState } from 'react';
import { SettingRow } from '../ui/setting-row';
import { Button } from '../ui/button';
import { Notice } from '../ui/notice';

function manifest(bot: string) {
  const name = Array.from(bot.trim().replace(/\s+/g, ' ')).slice(0, 35).join('') || 'Nod bot';
  const username = name.toLowerCase();
  const displayName = [
    'general',
    'everyone',
    'channel',
    'here',
    'all',
    'slackbot',
    'slack',
  ].includes(username)
    ? `nod-${username}`
    : name;
  return JSON.stringify(
    {
      display_information: { name },
      features: {
        bot_user: { display_name: displayName, always_online: false },
        app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      },
      oauth_config: {
        scopes: {
          bot: [
            'chat:write',
            'users:read',
            'app_mentions:read',
            'channels:read',
            'groups:read',
            'im:read',
            'im:history',
            'channels:history',
            'groups:history',
          ],
        },
      },
      settings: {
        socket_mode_enabled: true,
        event_subscriptions: {
          bot_events: ['app_mention', 'message.im', 'message.channels', 'message.groups'],
        },
      },
    },
    null,
    2,
  );
}

export function SlackManifest({ name }: { name: string }) {
  const json = manifest(name);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  async function copyManifest() {
    try {
      await navigator.clipboard.writeText(json);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  }
  return (
    <div className="evil-slack-panel">
      <SettingRow
        label="Create a dedicated Slack app"
        description={
          <>
            In{' '}
            <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">
              Slack apps
            </a>
            , choose Create New App → From a manifest. Select your workspace and paste the JSON.
          </>
        }
      >
        <Button variant="secondary" onClick={copyManifest} aria-live="polite">
          {copy === 'copied' ? 'Copied' : 'Copy manifest'}
        </Button>
      </SettingRow>
      {copy === 'failed' && <Notice>Clipboard unavailable. Select and copy the JSON below.</Notice>}
      <details open={copy === 'failed' || undefined}>
        <summary>Preview JSON manifest</summary>
        <pre tabIndex={0}>{json}</pre>
      </details>
      <p className="field-hint">
        Includes Socket Mode, direct messages and channel history for thread replies. You control
        who can use the bot below.
      </p>
    </div>
  );
}
