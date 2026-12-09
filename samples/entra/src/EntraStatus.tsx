import { useAppTranslation } from '@streaik/chat';

export const signedOutMessage = 'You’re signed out. Reload the app to sign in again.';

export function EntraStatus({ appName, message, alert = false }: { appName: string; message: string; alert?: boolean }) {
  const { t } = useAppTranslation();
  return <main className="chat-start">
    <h1>{appName}</h1>
    <p role={alert ? 'alert' : 'status'}>{t(message)}</p>
  </main>;
}
