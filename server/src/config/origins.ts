/**
 * Parsea y normaliza una lista de orígenes HTTP/HTTPS separados por coma.
 * No admite comodines ni entradas inválidas; deduplica conservando el orden.
 */
export function parseAllowedOrigins(raw: string): string[] {
  if (typeof raw !== 'string') {
    throw new Error('CLIENT_ORIGIN debe ser una cadena de texto');
  }

  const entries = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (entries.length === 0) {
    throw new Error(
      'CLIENT_ORIGIN no puede estar vacío: debe incluir al menos un origen http o https válido'
    );
  }

  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const entry of entries) {
    if (entry.includes('*')) {
      throw new Error(`CLIENT_ORIGIN no admite comodines ("*"): "${entry}"`);
    }

    let parsed: URL;
    try {
      parsed = new URL(entry);
    } catch {
      throw new Error(`CLIENT_ORIGIN contiene una URL inválida: "${entry}"`);
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`CLIENT_ORIGIN solo admite protocolos http o https: "${entry}"`);
    }

    if (!parsed.hostname || parsed.origin === 'null') {
      throw new Error(`CLIENT_ORIGIN contiene un origen inválido: "${entry}"`);
    }

    if (!seen.has(parsed.origin)) {
      seen.add(parsed.origin);
      normalized.push(parsed.origin);
    }
  }

  return normalized;
}
