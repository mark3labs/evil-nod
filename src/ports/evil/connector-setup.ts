export type ConnectorCredentials = Readonly<Record<string, string>>;

export interface ConnectorSetupProvider {
  readonly id: string;
  listenerKey?(installation: string): string;
  readonly capabilities: { messages: boolean; directMessages: boolean; mentions: boolean };
  test(credentials: ConnectorCredentials): Promise<{ installation: string; identity?: string }>;
  conversations(credentials: ConnectorCredentials): Promise<Array<{ id: string; name: string }>>;
  user(credentials: ConnectorCredentials, userId: string): Promise<{ id: string; name: string }>;
}

export class ConnectorSetupError extends Error {
  readonly operation: string;
  readonly code: string;
  readonly status: number | null;
  constructor(operation: string, code: string, status?: number) {
    const safe = (value: string) => (/^[a-z][a-z0-9_.-]{0,63}$/.test(value) ? value : 'unknown');
    const op = safe(operation);
    const reason = safe(code);
    const httpStatus =
      Number.isInteger(status) && status! >= 100 && status! <= 599 ? status! : null;
    super(
      'Connector ' +
        op +
        ' failed: ' +
        reason +
        (httpStatus === null ? '' : ' (HTTP ' + httpStatus + ')'),
    );
    this.name = 'ConnectorSetupError';
    this.operation = op;
    this.code = reason;
    this.status = httpStatus;
  }
}
