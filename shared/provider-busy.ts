export function providerBusyMessage(reset: number) {
  return (
    'AI is busy at the provider. Try again after ' +
    new Date(reset).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' }) +
    '.'
  );
}
