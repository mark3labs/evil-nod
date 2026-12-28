import { useEffect, useState } from 'react';
import type { ApiSecret } from '../../shared/evil/secrets';
import { usePageData } from '../hooks/use-page-data';
import { api, ApiError, errorMessage } from '../lib/api';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import { Field } from '../ui/field';
import { Input } from '../ui/input';
import { Loading } from '../ui/loading';
import { Notice } from '../ui/notice';
import './secrets.css';

const endpoint = '/api/evil/secrets';
type Inventory = { secrets: ApiSecret[]; history: { name: string; event: string; at: string }[] };

export function ApiSecrets() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)}>
        API secrets
      </Button>
      {open && <SecretsDialog close={() => setOpen(false)} />}
    </>
  );
}

function SecretsDialog({ close }: { close(): void }) {
  const { data, loading, error, status, refresh } = usePageData<Inventory>(endpoint);
  const [editing, setEditing] = useState<ApiSecret | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (busy) details.cancel();
        else if (!open) close();
      }}
    >
      <DialogContent className="evil-secrets" data-analytics-private>
        <DialogTitle>
          {editing === 'new' ? 'Add API secret' : editing ? 'Edit API secret' : 'API secrets'}
        </DialogTitle>
        <DialogDescription>
          Nod adds the key only on the server. Approve each request or allow specific methods in
          Evil Settings → Apps. Each method covers every path on the saved HTTPS origin.
        </DialogDescription>
        {editing ? (
          <SecretEditor
            item={editing === 'new' ? undefined : editing}
            busy={busy}
            setBusy={setBusy}
            back={() => {
              setEditing(null);
              void refresh();
            }}
          />
        ) : (
          <>
            {loading && <Loading />}
            {error && (
              <Notice>
                Could not load API secrets{status && ` (HTTP ${status})`}: {error}{' '}
                <Button size="sm" variant="secondary" onClick={() => void refresh()}>
                  Retry
                </Button>
              </Notice>
            )}
            {data && (
              <>
                <Button size="sm" onClick={() => setEditing('new')}>
                  Add API secret
                </Button>
                {data.secrets.map((item) => (
                  <div className="evil-secret-row" key={item.id}>
                    <div>
                      <strong>{item.name}</strong>
                      <div>{item.origin}</div>
                      {item.header}
                      {item.bearer && ' · Bearer'}
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={`Edit ${item.name}`}
                      onClick={() => setEditing(item)}
                    >
                      Edit
                    </Button>
                  </div>
                ))}
                {!!data.history.length && (
                  <section>
                    <h3>Recent activity</h3>
                    {data.history.map(({ name, event, at }, index) => (
                      <div className="evil-secret-row" key={index}>
                        <span>
                          {name} · {event}
                        </span>
                        <time dateTime={at}>{new Date(at).toLocaleString()}</time>
                      </div>
                    ))}
                  </section>
                )}
              </>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SecretEditor({
  item,
  busy,
  setBusy,
  back,
}: {
  item?: ApiSecret;
  busy: boolean;
  setBusy(value: boolean): void;
  back(): void;
}) {
  const [origin, setOrigin] = useState(item?.origin ?? '');
  const [header, setHeader] = useState(item?.header ?? 'Authorization');
  const [bearer, setBearer] = useState(item?.bearer ?? true);
  const [revealed, setRevealed] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const authorization = header.trim().toLowerCase() === 'authorization';
  const destination = origin.trim().replace(/\/$/, '');
  const required = !item || destination !== item.origin || header.trim() !== item.header;
  const path = item ? `${endpoint}/${encodeURIComponent(item.id)}` : endpoint;

  useEffect(() => {
    if (!revealed) return;
    const hide = () => setRevealed('');
    const timer = window.setTimeout(hide, 30000);
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('blur', hide);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [revealed]);

  async function run(action: 'save' | 'delete' | 'reveal', fields?: FormData) {
    setError('');
    setRevealed('');
    setBusy(true);
    const value = fields?.get('value');
    try {
      const version = item?.version;
      if (action === 'reveal') {
        const result = await api<{ value: string }>(`${path}/reveal`, {
          method: 'POST',
          cache: 'no-store',
          body: JSON.stringify({ version }),
        });
        if (document.hasFocus()) setRevealed(result.value);
        return;
      }
      await api(path, {
        method: action === 'delete' ? 'DELETE' : item ? 'PUT' : 'POST',
        body: JSON.stringify(
          action === 'delete'
            ? { version }
            : {
                version,
                name: String(fields?.get('name')).trim(),
                origin: destination,
                header: header.trim(),
                bearer: authorization && bearer,
                value: value || undefined,
              },
        ),
      });
      back();
    } catch (cause) {
      const status = cause instanceof ApiError ? ` (HTTP ${cause.status})` : '';
      const reason = errorMessage(cause);
      setError(
        `Could not ${action} API secret${status}: ${value ? reason.replaceAll(String(value), '[redacted]') : reason}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !deleting) void run('save', new FormData(event.currentTarget));
      }}
    >
      <Field label="Name">
        <Input name="name" defaultValue={item?.name} required disabled={busy} />
      </Field>
      <Field label="HTTPS origin" hint="Enter a public HTTPS address on port 443, without a path.">
        <Input
          type="url"
          pattern="https://[^\/@?#\s\\]+/?"
          placeholder="https://api.example.com"
          value={origin}
          onChange={(event) => setOrigin(event.target.value)}
          required
          disabled={busy}
        />
      </Field>
      <Field label="Header" hint="For example, Authorization, X-API-Key or X-Auth-Token.">
        <Input
          value={header}
          onChange={(event) => setHeader(event.target.value)}
          required
          disabled={busy}
        />
      </Field>
      {authorization && (
        <label>
          <input
            type="checkbox"
            checked={bearer}
            onChange={(event) => setBearer(event.target.checked)}
            disabled={busy}
          />{' '}
          Add the Bearer prefix
        </label>
      )}
      <Field
        label={item ? 'New secret value' : 'Secret value'}
        hint={
          item
            ? required
              ? 'Enter a value for the changed origin or header.'
              : 'Leave blank to keep the saved value.'
            : undefined
        }
      >
        <Input
          type="password"
          name="value"
          autoComplete="new-password"
          required={required}
          disabled={busy}
        />
      </Field>
      {item && (
        <>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => (revealed ? setRevealed('') : void run('reveal'))}
          >
            {revealed ? 'Hide saved value' : 'Reveal saved value'}
          </Button>
          {revealed && (
            <>
              <code>{revealed}</code>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(revealed);
                    setRevealed('');
                  } catch {
                    setError('Could not copy the API secret. Check clipboard permissions.');
                  }
                }}
              >
                Copy saved value
              </Button>
            </>
          )}
        </>
      )}
      {error && <Notice>{error}</Notice>}
      {deleting && <strong>Delete “{item?.name}” from Vault?</strong>}
      <footer>
        {item && !deleting && (
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setRevealed('');
              setDeleting(true);
            }}
          >
            Delete
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() => (deleting ? setDeleting(false) : back())}
        >
          Cancel
        </Button>
        {deleting ? (
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() => void run('delete')}
          >
            Confirm delete
          </Button>
        ) : (
          <Button type="submit" disabled={busy}>
            Save
          </Button>
        )}
      </footer>
    </form>
  );
}
