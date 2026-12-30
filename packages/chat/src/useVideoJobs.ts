import { GatewayError } from '@streaik/gateway';
import type { Gateway, VideoRequest } from '@streaik/gateway';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DraftAttachment } from './chatAttachments';
import { videoMedia } from './videoDraft';
import type { VideoFrameFiles } from './videoDraft';
import { contentStorageMessage } from './contentStorage';
import type { ContentStorage } from './contentStorage';
import type { FinishedVideoJob, VideoJob } from './videoLibrary';
import { videoBatchSizes } from './videoPreferences';

// Lives under the gateway/account history key, independent of the active chat
// or view. Leaving Videos does not lose a submission that is being accepted.
export function useVideoJobs(gateway: Gateway, library: ContentStorage['videos'] | undefined, open: boolean) {
  const [jobs, setJobs] = useState<VideoJob[]>([]);
  const [loading, setLoading] = useState(!!library);
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState('');
  const [partialStart, setPartialStart] = useState<{ started: number; total: number }>();
  const [storageError, setStorageError] = useState('');
  const submitting = useRef<AbortController>(null);

  useEffect(() => {
    if (!library || !open || !loading) return;
    let live = true;
    const controller = new AbortController();
    void library.list(controller.signal).then(saved => {
      if (!live) return;
      setJobs(saved.sort((a, b) => b.startedAt - a.startedAt));
      setLoading(false);
    }, (error: unknown) => {
      if (!live) return;
      setStorageError(contentStorageMessage(error, 'Could not load saved videos.'));
      setLoading(false);
    });
    return () => { live = false; controller.abort(); };
  }, [library, open, loading]);

  useEffect(() => () => { submitting.current?.abort(); }, []);

  async function start(request: VideoRequest, attachments: readonly DraftAttachment[], frames: VideoFrameFiles, cap?: number) {
    if (submitting.current || loading) return false;
    const controller = new AbortController();
    submitting.current = controller;
    setBusy(true);
    setStartError('');
    setPartialStart(undefined);
    const batches = videoBatchSizes(request.n, cap);
    let started = 0;
    try {
      const media = await videoMedia(attachments, frames, controller.signal);
      for (const n of batches) {
        controller.signal.throwIfAborted();
        let pollAfterMs: number | undefined;
        const operation = await gateway.startVideo({ ...request, ...media, n }, controller.signal, ms => { pollAfterMs = ms; });
        // Persist accepted operations, never request settings, input blobs, or reference URLs.
        const job = { model: request.model, prompt: request.prompt, id: crypto.randomUUID(), status: 'pending' as const, operation, startedAt: Date.now(), pollAfterMs };
        if (library) try { await library.save(job); } catch (error) {
          if (!controller.signal.aborted) setStorageError(contentStorageMessage(error, 'Could not save the video job. It may not resume after reload.'));
        }
        controller.signal.throwIfAborted();
        setJobs(items => [job, ...items]);
        started++;
      }
      return true;
    } catch (error) {
      if (!controller.signal.aborted) {
        setStartError(error instanceof GatewayError ? error.message : 'Could not start video generation.');
        if (started) setPartialStart({ started, total: batches.length });
      }
      return false;
    } finally {
      submitting.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const finish = useCallback(async (job: FinishedVideoJob) => {
    if (library) try { await library.save(job); } catch (error) { setStorageError(contentStorageMessage(error, 'Could not save the video result.')); }
    setJobs(items => items.map(item => item.id === job.id ? job : item));
  }, [library]);

  return { jobs, loading, busy, start, finish, startError, partialStart, storageError };
}
