export type ProviderEndpointMetadata = {
  apiBaseUrl?: string;
  endpoints?: Readonly<Record<string, readonly string[] | undefined>>;
  /** Legacy directory and caller compatibility. */
  chatEndpoints?: readonly string[];
};

export function providerLanguageEndpoints(provider?: ProviderEndpointMetadata): readonly string[] {
  return provider?.endpoints?.language ?? provider?.chatEndpoints ?? [];
}
