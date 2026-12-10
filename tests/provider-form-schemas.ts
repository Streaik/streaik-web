import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type FormContext = { provider: string; type: string; model: string; route?: string; tags?: string[] };
const require = createRequire(import.meta.url);

export function assertFormOutput(context: FormContext, output: unknown) {
  const catalog = process.env.STREAIK_CATALOG_DIR ?? fileURLToPath(new URL('../../streaik-catalog/', import.meta.url));
  const script = resolve(catalog, 'metadata/tools/validate-form-output.cjs');
  const { assertFormOutput: verify } = require(script) as { assertFormOutput(context: FormContext, output: unknown): string };
  return verify(context, output);
}
