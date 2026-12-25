import type { GatewayIngress, GatewayMessage } from '../../shared/evil/gateway.ts';
export type { GatewayIngress } from '../../shared/evil/gateway.ts';

export type GatewayCapabilities = {
  messages: boolean;
  shared: boolean;
  directMessages: boolean;
  threads: boolean;
  mentions: boolean;
  discovery: boolean;
};

export interface GatewayProvider {
  readonly id: string;
  readonly capabilities: GatewayCapabilities;
  authenticate(input: {
    headers: Readonly<Record<string, string>>;
    body: Uint8Array;
  }): Promise<GatewayIngress | null>;
  verifyRecipient?(event: GatewayIngress, signal: AbortSignal): Promise<void>;
  prepareDelivery(input: {
    installation: string;
    identity: string;
    kind: 'shared' | 'direct';
    conversation: string;
    thread: string | null;
    participant: string | null;
    text: string;
    signal: AbortSignal;
  }): Promise<() => Promise<void | 'not-started'>>;
}

export interface GatewayRuntime {
  respond(input: {
    publicPersona?: string;
    checkWebSearch?(): Promise<void>;
    text: string;
    transcript: readonly GatewayMessage[];
    sessionId: string;
    turnId: string;
    signal: AbortSignal;
  }): Promise<string>;
}

export interface GatewayListener extends GatewayProvider {
  start(): Promise<void>;
  stop(): Promise<void>;
}
export type GatewayFactory = (options: {
  credentials: Readonly<Record<string, string>>;
  onIngress(event: GatewayIngress): Promise<void>;
  onError(error: Error): void;
}) => GatewayListener;
