import { gatewayTranscriptionEndpoints, isLiveTranscriptionModel, isSpeechCatalogModel, isVoiceCatalogModel, pickChatCatalogModels, realtimeProtocolForModel, supportsFileTranscription } from '@streaik/gateway';
import type { CatalogModel } from '@streaik/gateway';
import { matchRoutes } from 'react-router';
import type { ChatView } from './ChatNavigation';

type PageView = Exclude<ChatView, 'chat'>;
export const pagePaths = {
  providers: '/providers',
  models: '/models',
  images: '/images',
  videos: '/videos',
  transcriptions: '/transcriptions',
  speech: '/speech',
  agents: '/agents',
  skills: '/skills',
  plugins: '/plugins',
  structure: '/structure',
  mcp: '/model-context',
  files: '/files',
} as const satisfies Record<PageView, string>;

const home = { kind: 'home' } as const;
const unavailable = { kind: 'unavailable' } as const;
const routes = [
  { path: '/', handle: home },
  { path: '/c/:id', handle: { kind: 'conversation' } as const },
  ...Object.entries(pagePaths).map(([view, path]) => ({ path, handle: { kind: 'page', view: view as PageView } as const })),
].map(route => ({ ...route, caseSensitive: true }));

export function chatLocation(pathname: string) {
  const match = matchRoutes(routes, { pathname })?.[0];
  if (match?.route.handle.kind === 'conversation') {
    return match.params.id ? { kind: 'conversation' as const, id: match.params.id } : unavailable;
  }
  return match?.route.handle ?? unavailable;
}

export function conversationPath(id: string) {
  return `/c/${encodeURIComponent(id)}`;
}

const modelPages = ['images', 'videos', 'speech', 'transcriptions'] as const;

export function launchQuery(target: ReturnType<typeof chatLocation>, search: string) {
  if (target.kind !== 'home' && !(target.kind === 'page' && modelPages.some(view => view === target.view))) return;
  const params = new URLSearchParams(search);
  const modelId = params.get('model')?.trim() || undefined;
  const prompt = params.get('q')?.trim() || undefined;
  return modelId || prompt ? { modelId, prompt } : undefined;
}

export function agentLaunchKey(target: ReturnType<typeof chatLocation>, search: string) {
  if (target.kind === 'home') return new URLSearchParams(search).get('agent') || undefined;
}

export function agentLaunchHref(key: string) {
  return `/?${new URLSearchParams({ agent: key })}`;
}

export function withoutLaunchPrompt(search: string) {
  const params = new URLSearchParams(search);
  params.delete('q');
  return params.toString();
}

export function modelLaunchPath(model: CatalogModel, directChat = false) {
  if (model.type === 'image') return pagePaths.images;
  if (model.type === 'video') return pagePaths.videos;
  if (model.type === 'transcription') {
    if (model.tags.includes('realtime') && isLiveTranscriptionModel(model.id) ||
        gatewayTranscriptionEndpoints.some(route => supportsFileTranscription(route, model.id))) return pagePaths.transcriptions;
    return;
  }
  if (model.type === 'speech') return pagePaths.speech;
  if (realtimeProtocolForModel(model) === 'google' || isVoiceCatalogModel(model) || pickChatCatalogModels([model]).length || directChat && (!model.type || model.type === 'language')) return '/';
  if (isSpeechCatalogModel(model)) return pagePaths.speech;
}

export function rootModelPath(models: readonly CatalogModel[], id: string, directChat = false) {
  const paths = models.filter(model => model.id === id).map(model => modelLaunchPath(model, directChat));
  // A single ID can have entries for multiple capabilities. Prefer chat at the root.
  return paths.includes('/') ? '/' : paths.find(Boolean);
}

export function modelLaunchHref(model: CatalogModel, directChat = false) {
  const path = modelLaunchPath(model, directChat);
  return path && `${path}?${new URLSearchParams({ model: model.id })}`;
}
