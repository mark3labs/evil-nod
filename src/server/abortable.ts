export async function abortable<T>(operation: Promise<T>, signal: AbortSignal) {
  let aborted: (() => void) | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        aborted = () => reject(signal.reason);
        signal.addEventListener('abort', aborted, { once: true });
        if (signal.aborted) aborted();
      }),
    ]);
  } finally {
    if (aborted) signal.removeEventListener('abort', aborted);
  }
}
