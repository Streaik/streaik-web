export function googleLiveVideo(send: (data: string) => void, available: () => boolean) {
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
      const frame = canvas.toDataURL('image/jpeg', .7);
      if (frame.length <= 240_000 && frame.startsWith('data:image/jpeg;base64,') && available()) {
        send(frame.slice('data:image/jpeg;base64,'.length));
        last = performance.now();
      }
    } finally { encoding = false; }
  };
}
