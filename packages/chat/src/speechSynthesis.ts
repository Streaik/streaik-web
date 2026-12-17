import { GatewayError, supportsRealtimeSpeech } from '@streaik/gateway';
import type { CatalogModel, Gateway } from '@streaik/gateway';
import { googleSingleSpeechConfig, googleSpeakerConfig, parseGoogleTranscript, transcriptSpeakers } from './googleSpeech';
import { speechOptionsForModel } from './speechPreferences';
import type { SpeechPreferences, SpeechRoute } from './speechPreferences';

export function synthesizeSpeech(gateway: Gateway, route: SpeechRoute, model: CatalogModel, text: string,
  settings: SpeechPreferences, signal: AbortSignal, callbacks?: {
    audio?: Parameters<Gateway['generateSpeech']>[3];
    pcm?: Parameters<Gateway['generateRealtimeSpeech']>[2];
  }) {
  const request = { ...speechOptionsForModel(route, model.id, settings), model: model.id, text };
  const transcript = parseGoogleTranscript(text);
  if (transcript) {
    if (!model.id.startsWith('google/') || route === 'websocket')
      throw new GatewayError('Choose a Google speech model and a Gateway route for this transcript.');
    const names = transcriptSpeakers(transcript[0].content);
    const speakers = settings.googleSpeakers ?? [];
    if (names.length !== 2) throw new GatewayError('The transcript must contain turns for two speakers.');
    if (speakers.length !== 2 || !names.every(name => speakers.some(row => row.speaker === name)))
      throw new GatewayError('In Google speech settings, assign a voice to each speaker using the exact names in the transcript.');
    request.providerOptions = { google: googleSpeakerConfig(speakers) };
    // Structured turns carry their own style and speak using the configured speakers.
    delete request.instructions;
    delete request.voice;
  } else if ((settings.googleSpeech?.voice || settings.googleSpeech?.language) && model.id.startsWith('google/') && !model.id.startsWith('google/lyria') && route !== 'websocket') {
    const speech_config = googleSingleSpeechConfig({ voice: settings.googleSpeech?.voice || request.voice, language: settings.googleSpeech?.language });
    if (speech_config) request.providerOptions = { ...request.providerOptions, google: { generation_config: { speech_config } } };
  }
  if (route !== 'websocket') return gateway.generateSpeech(route, request, signal, callbacks?.audio);
  if (!supportsRealtimeSpeech(model)) throw new GatewayError('This speech model does not support Direct WebSocket. Choose a Gateway route or a compatible model.');
  return gateway.generateRealtimeSpeech(request, signal, callbacks?.pcm);
}
