import { ModelRequestError } from '../../ports/agent.ts';
import type { RuntimeContext, RuntimeResult } from '../../ports/agent.ts';
import type { GatewayRuntime } from '../../ports/evil/gateway.ts';

export function createGatewayRuntime(dependencies: {
  runTurn(context: RuntimeContext): Promise<RuntimeResult>;
}): GatewayRuntime {
  return {
    async respond(input): Promise<string> {
      input.signal.throwIfAborted();
      const replies: string[] = [];
      const unavailable = async (): Promise<never> => {
        throw new Error('This action is unavailable in a shared conversation.');
      };
      const result = await dependencies.runTurn({
        sharedConversation: true,
        publicPersona: input.publicPersona,
        checkWebSearch: input.checkWebSearch,
        threadId: input.sessionId,
        turnId: input.turnId,
        sessionId: input.sessionId,
        prompt: input.text,
        background: true,
        history: input.transcript.map((message) => ({
          role: message.role === 'assistant' ? 'assistant' : 'user',
          text: message.text,
        })),
        workspacePath: '',
        signal: input.signal,
        attachments: [],
        emit: async () => {},
        reply: async (text) => {
          input.signal.throwIfAborted();
          replies.push(text);
        },
        delta: () => {},
        publish: unavailable,
        requestCredential: unavailable,
        integration: unavailable,
        manage: unavailable,
      });
      input.signal.throwIfAborted();
      if (result.status !== 'succeeded') {
        if (result.cause instanceof ModelRequestError) throw result.cause;
        throw new Error('Gateway model turn failed.');
      }
      const text = replies.join('\n').trim();
      if (!text || text.length > 100_000)
        throw new Error('Gateway model returned an invalid reply.');
      return text;
    },
  };
}
