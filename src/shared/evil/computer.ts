export type ComputerEvent = {
  key: string;
  kind: 'browser' | 'terminal' | 'files' | 'app' | 'task' | 'approval' | 'tool';
  call?: import('./computer-call.ts').ComputerCall;
  command?: string;
  output?: string;
  status: string;
  at: string;
  durationMs?: number;
};
