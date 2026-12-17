export function googleLiveVideo(send: (data: string) => void, available: () => boolean, maxBase64 = 240_000) {
  let last = -Infinity;
  let encoding = false;
  const canvas = document.createElement('canvas');
  const pixels = canvas.getContext('2d');
  return async (video: HTMLVideoElement) => {
    if (!pixels || !video.videoWidth || !video.videoHeight || encoding || !available() || performance.now() - last < 1000) return;
    encoding = true;
    try {
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      pixels.drawImage(video, 0, 0, canvas.width, canvas.height);
      const prefix = 'data:image/jpeg;base64,';
      let frame = canvas.toDataURL('image/jpeg', .7);
      if (frame.length > maxBase64 + prefix.length && maxBase64 < 240_000) frame = canvas.toDataURL('image/jpeg', .45);
      if (frame.length <= maxBase64 + prefix.length && frame.startsWith(prefix) && available()) {
        send(frame.slice(prefix.length));
        last = performance.now();
      }
    } finally { encoding = false; }
  };
}
