import { broadcastResponseToMainFrame } from '@azure/msal-browser/redirect-bridge';

void broadcastResponseToMainFrame().catch(() => {
  document.body.textContent = 'Microsoft sign-in could not return to Streaik. Reopen the app to try again.';
});
