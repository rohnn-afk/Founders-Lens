const terminal = new Map([
  ['event: generation.completed', 'COMPLETED'],
  ['event: generation.failed', 'FAILED'],
  ['event: generation.cancelled', 'CANCELLED']
]);
const frameBytes = new TextEncoder();

function matchesTerminal(value: unknown, generationId: string, expected: string) {
  if (!value || typeof value !== 'object' || !('schemaVersion' in value) || value.schemaVersion !== 1 ||
    !('generationId' in value) || value.generationId !== generationId || !('status' in value) || value.status !== expected ||
    !('emittedAt' in value) || typeof value.emittedAt !== 'string' || !Number.isFinite(Date.parse(value.emittedAt))) return false;
  if (expected === 'COMPLETED') {
    return 'outputMessageId' in value && typeof value.outputMessageId === 'string' &&
      'selected' in value && typeof value.selected === 'boolean';
  }
  if (expected === 'FAILED') {
    const error = 'error' in value ? value.error : undefined;
    return Boolean(error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' &&
      'retryable' in error && typeof error.retryable === 'boolean');
  }
  return true;
}

/** A terminal notification requests canonical status. Stream data never updates the transcript. */
export async function waitForTerminalEvent(body: ReadableStream<Uint8Array>, generationId: string, signal?: AbortSignal) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  let pending = '';
  try {
    while (!signal?.aborted) {
      const chunk = await reader.read();
      if (chunk.done) return false;
      if (chunk.value.byteLength > 65_536) return false;
      pending += decoder.decode(Uint8Array.from(chunk.value), { stream: true });
      let boundary = pending.indexOf('\n\n');
      while (boundary !== -1) {
        if (boundary > 16_384) return false;
        const frame = pending.slice(0, boundary);
        if (frameBytes.encode(frame).byteLength + 2 > 16_384) return false;
        const [event, data, extra] = frame.split('\n');
        pending = pending.slice(boundary + 2);
        if (event === 'event: stream.error') return false;
        const expected = event && terminal.get(event);
        if (expected && data?.startsWith('data: ') && extra === undefined) {
          const value: unknown = JSON.parse(data.slice(6));
          if (!signal?.aborted && matchesTerminal(value, generationId, expected)) return true;
        }
        boundary = pending.indexOf('\n\n');
      }
      if (pending.length > 16_384) return false;
    }
    return false;
  } catch {
    return false;
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
