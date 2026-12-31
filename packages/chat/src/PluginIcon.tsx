import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

// Bound decoding before allocating pixels. Only render a locally decoded raster thumbnail.
export async function pngThumbnail(data: Blob) {
  if (data.size < 33 || data.size > 4 * 1024 * 1024) return;
  const header = new DataView(await data.slice(0, 24).arrayBuffer());
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
    header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return;
  const width = header.getUint32(16), height = header.getUint32(20);
  if (!width || !height || width > 4096 || height > 4096) return;
  const bitmap = await createImageBitmap(data.slice(0, data.size, 'image/png'));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 96;
    const scale = 96 / Math.max(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(bitmap, (96 - width * scale) / 2, (96 - height * scale) / 2, width * scale, height * scale);
    return canvas.toDataURL();
  } finally { bitmap.close(); }
}

export function PluginIcon({ data, fallback }: { data?: Blob; fallback: ReactNode }) {
  const [preview, setPreview] = useState<{ data: Blob; src: string }>();
  useEffect(() => {
    let active = true;
    setPreview(undefined);
    if (data) void pngThumbnail(data).then(src => {
      if (active && src) setPreview({ data, src });
    }).catch(() => { /* An unreadable icon never affects package loading. */ });
    return () => { active = false; };
  }, [data]);
  return preview && preview.data === data ? <img alt="" width={36} height={36} src={preview.src} onError={() => setPreview(undefined)} /> : fallback;
}
