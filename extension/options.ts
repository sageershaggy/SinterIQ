import { isToken, saveToken } from './chrome';

const form = document.querySelector<HTMLFormElement>('#connection')!;
const input = document.querySelector<HTMLInputElement>('#token')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const token = input.value.trim();
  if (!isToken(token)) {
    status.textContent = 'Paste a valid extension token from Innovista Settings.';
    return;
  }
  try {
    await saveToken(token);
    form.reset();
    status.textContent = 'Token saved. Open Send to Innovista to choose a project.';
  } catch {
    status.textContent = 'Chrome could not save the token. Try again.';
  }
});
