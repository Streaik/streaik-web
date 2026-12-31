// Only inspect structured fields. Public token counts, pricing and ordinary
// provider headers are data, not authentication settings.
function credential(name: string) {
  return /(?:^|[-_])(?:authorization|cookie|credentials?|password|secret|token|api[-_]?keys?|private[-_]?key|client[-_]?secret|(?:access|refresh|auth|bearer|session|id)[-_]?token)$/i
    .test(name.replace(/([a-z])([A-Z])/g, '$1-$2'));
}

export function portableJson(value: unknown, indent?: number) {
  return JSON.stringify(value, (name, field) => {
    if (/^(?:headers|providerHeaders|env)$/i.test(name) && field && typeof field === 'object' && !Array.isArray(field)) {
      return Object.fromEntries(Object.entries(field).filter(([key, text]) =>
        !credential(key) && !(typeof text === 'string' && /^(?:Bearer|Basic)\s/i.test(text))));
    }
    if (credential(name) && (typeof field === 'string' || /credentials?|api[-_]?keys?/i.test(name))) return undefined;
    if (typeof field !== 'string' || !/^https?:\/\//i.test(field)) return field;
    let url: URL;
    try { url = new URL(field); } catch { return field; }
    const keys = [...url.searchParams.keys()].filter(key => credential(key) || /^(key|sig|signature|x-amz-signature)$/i.test(key));
    if (!url.username && !url.password && !keys.length) return field;
    url.username = url.password = '';
    for (const key of keys) url.searchParams.delete(key);
    return url.href;
  }, indent);
}

export function catalogCsv(records: readonly object[]) {
  const rows: Record<string, unknown>[] = JSON.parse(portableJson(records));
  const columns = [...new Set(rows.flatMap(Object.keys))];
  const cell = (value: unknown) => {
    const text = value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [columns.map(cell).join(',')];
  for (const row of rows) lines.push(columns.map(key => Object.hasOwn(row, key) ? cell(row[key]) : '').join(','));
  return new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
}
