import { pipeline, Transform } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { CsvError, parse } from 'csv-parse';
import { header } from './lead-library-catalog';
import { LibraryError, type LibraryDrive } from './lead-library-drive';

export interface LibraryFile {
  drive_file_id: string;
  drive_modified_at: string;
  service: string;
  country: string;
  file_name: string;
  has_contact: number;
  rows: number;
  bytes: number;
  sha256: string;
}
export type LibraryRow = Record<(typeof header)[number], string>;
export type Position = { byte_offset: number; rows_read: number };
const unreadable = 'The Lead Library CSV could not be parsed. Check the file and refresh.';

async function verify(
  drive: LibraryDrive,
  file: LibraryFile,
  signal: AbortSignal,
  deadline: number,
) {
  const meta = await drive.getMetadata(file.drive_file_id, { signal, deadline });
  if (
    meta.trashed ||
    meta.id !== file.drive_file_id ||
    meta.name !== file.file_name ||
    Number(meta.size) !== file.bytes ||
    meta.modifiedTime !== file.drive_modified_at ||
    meta.sha256Checksum?.toLowerCase() !== file.sha256
  )
    throw new LibraryError('A Lead Library file changed. Ask a Manager to refresh the library.');
}

// The parser can read ahead by a whole network chunk. Only advance the position when
// handing a complete record to Find, including its actual UTF-8 bytes and line ending.
export async function* libraryRows(
  drive: LibraryDrive,
  file: LibraryFile,
  position: Position,
  clock: () => number,
  signal: AbortSignal,
  check: () => void,
): AsyncGenerator<LibraryRow | null> {
  const deadline = clock() + 120_000 + Math.ceil(file.bytes / 262144) * 1000;
  let valid = false;
  for (let attempt = 0; ; attempt++) {
    check();
    await verify(drive, file, signal, deadline);
    check();
    const start = position.byte_offset;
    if (start === file.bytes) return;
    const controller = new AbortController();
    const body = await drive.streamFile(file.drive_file_id, {
      signal: AbortSignal.any([signal, controller.signal]),
      deadline,
      offset: start || undefined,
      maxBytes: file.bytes - start,
    });
    let bytes = start;
    let headerPending = !start;
    const parser = parse({
      bom: headerPending,
      columns: [...header],
      info: true,
      relax_column_count: true,
      max_record_size: 64 * 1024,
      skip_records_with_error: true,
      on_skip(error) {
        // Continuing after the size limit can lose synchronization with the input.
        if (error?.code === 'CSV_MAX_RECORD_SIZE') throw error;
        parser.push({ record: null });
      },
    });
    // If the connection ends cleanly but early, never let the parser flush the
    // truncated last line as a complete record (and advance the resume point).
    const lengthCheck = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        done(null, chunk);
      },
      flush(done) {
        done(bytes === file.bytes ? null : new Error('Incomplete download'));
      },
    });
    pipeline(body, lengthCheck, parser, () => {});
    let interrupted = false;
    try {
      for await (const { record, info } of parser) {
        if (headerPending) {
          if (!record || info.error || header.some((key) => record[key] !== key))
            throw new LibraryError(unreadable);
          headerPending = false;
          position.byte_offset = start + info.bytes;
          continue;
        }
        if (info) position.byte_offset = start + info.bytes;
        position.rows_read++;
        if (!record || info.error || !record.company_id.trim() || !record.company_name.trim()) {
          yield null;
          continue;
        }
        valid = true;
        yield record;
      }
    } catch (error) {
      if (error instanceof LibraryError) throw error;
      if (error instanceof CsvError) throw new LibraryError(unreadable);
      interrupted = true;
    } finally {
      controller.abort();
      body.destroy();
    }
    if (!interrupted) {
      if (headerPending || (!valid && file.rows > 0)) throw new LibraryError(unreadable);
      position.byte_offset = file.bytes;
      return;
    }
    check();
    const wait = 500 * 2 ** attempt;
    if (attempt >= 3 || clock() + wait >= deadline)
      throw new LibraryError('The Lead Library download was interrupted. Try again later.');
    await delay(wait, undefined, { signal });
  }
}
