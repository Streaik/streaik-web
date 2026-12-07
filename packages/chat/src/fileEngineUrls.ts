declare const __STREAIK_FILE_ENGINES_PATH__: string;

export function fileEngineUrl(path: string) {
  const base = new URL(import.meta.env.BASE_URL, document.baseURI);
  return new URL(`${__STREAIK_FILE_ENGINES_PATH__}${path}`, base).href;
}
