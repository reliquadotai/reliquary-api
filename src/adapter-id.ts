/** The id of a LoRA adapter of a workspace. */
export const ADAPTER_ID = /^adp-[0-9a-f-]{36}$/;
export const isAdapterId = (v: unknown): v is string => typeof v === 'string' && ADAPTER_ID.test(v);

/** The adapter a quote or an order runs on; no field when it runs on the base model alone. */
export function adapterField(value: Record<string, unknown>): { adapter?: string } {
  const adapter = value['adapter'];
  if (adapter === undefined || adapter === null) return {};
  if (!isAdapterId(adapter)) throw new Error('Invalid adapter response.');
  return { adapter };
}
