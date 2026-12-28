import { GatewayError, supportsRealtimeSpeech } from '@streaik/gateway';
import type { CatalogModel, Gateway } from '@streaik/gateway';
import { googleSingleSpeechConfig, googleSpeakerConfig, parseGoogleTranscript, transcriptSpeakers } from './googleSpeech';
import { speechOptionsForModel } from './speechPreferences';
import type { SpeechPreferences, SpeechRoute } from './speechPreferences';
import { nativeObject } from './providerChat/settings';

export function synthesizeSpeech(gateway: Gateway, route: SpeechRoute, model: CatalogModel, text: string,
  settings: SpeechPreferences, signal: AbortSignal, callbacks?: {
    audio?: Parameters<Gateway['generateSpeech']>[3];
    pcm?: Parameters<Gateway['generateRealtimeSpeech']>[2];
    automatic?: boolean;
  }) {
  const request = { ...speechOptionsForModel(route, model.id, settings), model: model.id, text };
  const transcript = parseGoogleTranscript(text);
  if (transcript) {
    if (!model.id.startsWith('google/') || route === 'websocket')
      throw new GatewayError('Choose a Google speech model and an HTTP speech route for this transcript.');
    const names = transcriptSpeakers(transcript[0].content);
    const speakers = settings.googleSpeakers ?? [];
    if (names.length !== 2) throw new GatewayError('The transcript must contain turns for two speakers.');
    if (speakers.length !== 2 || !names.every(name => speakers.some(row => row.speaker === name)))
      throw new GatewayError('In Google speech settings, assign a voice to each speaker using the exact names in the transcript.');
    putGoogleSpeech(googleSpeakerConfig(speakers).generation_config.speech_config);
    // Structured turns carry their own style and speak using the configured speakers.
    delete request.instructions;
    delete request.voice;
  } else if ((settings.googleSpeech?.voice || settings.googleSpeech?.language) && model.id.startsWith('google/') && !model.id.startsWith('google/lyria') && route !== 'websocket') {
    const speech_config = googleSingleSpeechConfig({ voice: settings.googleSpeech?.voice || request.voice, language: settings.googleSpeech?.language });
    if (speech_config) putGoogleSpeech(speech_config);
  }
  if (route !== 'websocket') return gateway.generateSpeech(route, request, signal, callbacks?.audio);
  if (!supportsRealtimeSpeech(model)) throw new GatewayError('This speech model does not support WebSocket. Choose an HTTP speech route or a compatible model.');
  if (!callbacks?.automatic || !['evomlabs', 'zeligate', 'addisai'].includes(model.provider))
    return gateway.generateRealtimeSpeech(request, signal, callbacks?.pcm);
  return (async () => {
    let receivedAudio = false;
    try {
      return await gateway.generateRealtimeSpeech(request, signal, (bytes, rate) => {
        receivedAudio = true;
        callbacks.pcm?.(bytes, rate);
      });
    } catch (error) {
      signal.throwIfAborted();
      if (receivedAudio || error instanceof Error && 'billableSpeechAttempt' in error) throw error;
      return gateway.generateSpeech('/api/speech', request, signal, callbacks.audio);
    }
  })();

  function putGoogleSpeech(speech_config: NonNullable<ReturnType<typeof googleSingleSpeechConfig>> | ReturnType<typeof googleSpeakerConfig>['generation_config']['speech_config']) {
    const options = request.providerOptions?.google;
    const generation = nativeObject(options?.generation_config);
    request.providerOptions = { ...request.providerOptions, google: { ...options, generation_config: { ...generation, speech_config } } };
  }
}
