/** Reads a string field from a tRPC client error's `data`, without asserting its shape. */
export function readTrpcErrorField(error: unknown, field: 'appCode' | 'code'): string | undefined {
  if (typeof error !== 'object' || error === null || !('data' in error)) return undefined;
  const data: unknown = error.data;
  if (typeof data !== 'object' || data === null || !(field in data)) return undefined;
  const value: unknown = Reflect.get(data, field);
  return typeof value === 'string' ? value : undefined;
}

export function readTrpcHttpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('data' in error)) return undefined;
  const data: unknown = error.data;
  if (typeof data !== 'object' || data === null || !('httpStatus' in data)) return undefined;
  const value: unknown = Reflect.get(data, 'httpStatus');
  return typeof value === 'number' ? value : undefined;
}
