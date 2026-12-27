export function supportsChoiceDecision(model: string) {
  return model !== 'decisionsapi/respan/span-01' && model !== 'decisionsapi/respan/span-01-lite'
    && model !== 'decisionsapi/respan/span-01-lite:free';
}
