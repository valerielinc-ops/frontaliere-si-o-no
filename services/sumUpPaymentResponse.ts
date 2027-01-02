/**
 * SumUp's form answers `success` whenever its endpoint replied, a refused payment included: the checkout in the
 * body says which of the two it was.
 */
export function isSumUpPaymentRefused(type: string, body: unknown): boolean {
  return (type === 'success' || type === 'fail')
    && String((body as { status?: unknown } | null | undefined)?.status ?? '').toUpperCase() === 'FAILED';
}
