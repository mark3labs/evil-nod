export type ComputerEvent = {
  kind: 'browser' | 'terminal' | 'files' | 'app' | 'task' | 'approval' | 'tool';
  status: string;
  at: string;
  durationMs?: number;
};
