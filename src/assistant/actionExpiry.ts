import { ApiError } from '../api';

// Other conflicts may still be cancelled or retried.
export function isActionExpiry(error: unknown) {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    (error.message === 'This change expired. Ask again.' ||
      error.message === 'This draft expired. Ask again.')
  );
}
