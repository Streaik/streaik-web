import { relayMcpOAuthCallback } from '../../packages/chat/src/mcpOAuth';

const query = new URLSearchParams(location.search);
history.replaceState(null, '', location.pathname);
relayMcpOAuthCallback(query);
