const SECRET_ASSIGNMENT = /\b(password|passwd|secret|token|authorization|api[_-]?key)\b\s*[:=]\s*[^\s,;]+/gi;

export function sanitizeOperationalImportErrorMessage(value: unknown): string {
  return String(value || 'Unknown database error')
    .replace(/(?:postgres(?:ql)?|mysql):\/\/[^\s"'`]+/gi, '[database connection redacted]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(SECRET_ASSIGNMENT, '$1=[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .slice(0, 4000);
}

export function operationalImportTransactionFailure(error: any, stage: string, requestId: string) {
  const code = typeof error?.code === 'string' && /^P\d{4}$/.test(error.code) ? error.code : undefined;
  const errorType = String(error?.constructor?.name || error?.name || 'Error').slice(0, 80);
  const message = sanitizeOperationalImportErrorMessage(error?.message);
  const diagnostic = { code, errorType, message };

  if (code === 'P2021' || code === 'P2022') {
    return { diagnostic, status: 503, publicMessage: `Calendar storage schema is missing or incompatible during ${stage}. Check the guarded migration status before retrying. Request ID: ${requestId}.` };
  }
  if (code === 'P2003') {
    return { diagnostic, status: 400, publicMessage: `Calendar import references an organization or import batch relation that is unavailable during ${stage}. Verify the active organization and retry. Request ID: ${requestId}.` };
  }
  if (code === 'P2002') {
    return { diagnostic, status: 409, publicMessage: `Calendar import conflicts with an existing unique record during ${stage}. Retry is safe; review the date and import history. Request ID: ${requestId}.` };
  }
  return { diagnostic, status: 400, publicMessage: `Calendar import could not be committed during ${stage}. Please retry or provide request ID ${requestId} to support.` };
}
