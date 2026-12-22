import type { Readable } from 'node:stream';
export function toLine(value: unknown): string;
export function onLines(stream: Readable, receive: (value: Record<string, unknown>) => unknown): void;
