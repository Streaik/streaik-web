const officePrefix = 'application/vnd.openxmlformats-officedocument.';
export const documentMediaTypes = {
  docx: `${officePrefix}wordprocessingml.document`,
  xlsx: `${officePrefix}spreadsheetml.sheet`,
  pptx: `${officePrefix}presentationml.presentation`,
  msg: 'application/vnd.ms-outlook',
} as const;

export const zipMediaType = 'application/zip';
const documents = new Set<string>(Object.values(documentMediaTypes));
const rasterImages = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/x-icon']);

const mediaTypes: Readonly<Record<string, string>> = {
  txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown', log: 'text/plain', csv: 'text/csv',
  tsv: 'text/tab-separated-values', json: 'application/json', jsonl: 'application/jsonl', xml: 'application/xml',
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', ts: 'text/plain',
  yml: 'application/yaml', yaml: 'application/yaml', pdf: 'application/pdf',
  doc: 'application/msword', ...documentMediaTypes, zip: zipMediaType,
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mpeg: 'video/mpeg',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg',
};

export function inferMediaType(name: string) {
  const extension = name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  return extension && Object.hasOwn(mediaTypes, extension) ? mediaTypes[extension] : undefined;
}

export function mediaTypeForFile(mediaType: string, name?: string) {
  const type = mediaType.split(';', 1)[0].trim().toLowerCase();
  const inferred = name && inferMediaType(name);
  if (type === 'application/zip' || type === 'application/x-zip-compressed') {
    return inferred?.startsWith(officePrefix) ? inferred : zipMediaType;
  }
  if (type === 'application/x-msg' || type === 'application/x-msmsg') return documentMediaTypes.msg;
  if (type === 'application/x-ole-storage' && inferred === documentMediaTypes.msg) return inferred;
  if (type === 'application/octet-stream' || type === 'binary/octet-stream' || !/^[\w.+-]+\/[\w.+-]+$/.test(type)) {
    return inferred || 'application/octet-stream';
  }
  return type;
}

export function isDocumentMediaType(mediaType: string) {
  return documents.has(mediaType);
}

export function isRasterImage(mediaType: string) {
  return rasterImages.has(mediaType);
}

export function isTextAttachment(mediaType: string) {
  return mediaType.startsWith('text/') || /^application\/(?:jsonl?|x-ndjson|xml|y(?:a)?ml|[\w.-]+\+(?:json|xml))$/.test(mediaType);
}
