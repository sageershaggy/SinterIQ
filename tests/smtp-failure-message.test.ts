import assert from 'node:assert/strict';
import test from 'node:test';
import { smtpFailureMessage } from '../server/email';

test('a failed send explains the cause from the error code only', () => {
  assert.match(smtpFailureMessage({ code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: 'Host: mail.x.com secret' }), /certificate does not match/);
  assert.match(smtpFailureMessage({ code: 'EAUTH', response: '535 user@x.com pass' }), /username or password/);
  assert.match(smtpFailureMessage({ code: 'ETIMEDOUT' }), /Could not connect/);
  assert.match(smtpFailureMessage({ code: 'ENOTFOUND' }), /could not be found/);
  assert.match(smtpFailureMessage(new Error('boom')), /rejected the message/);
  // Nothing from the transport's own text reaches the message.
  assert.doesNotMatch(smtpFailureMessage({ code: 'EAUTH', response: 'pass=hunter2' }), /hunter2/);
});
