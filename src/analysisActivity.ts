/** Fired after a server job is started or stopped, so every view of it reads it again at once. */
export const analysisChangedEvent = 'innovista:analysis-changed';
export const analysisChanged = () => window.dispatchEvent(new Event(analysisChangedEvent));
