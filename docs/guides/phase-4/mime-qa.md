# Checking the delivered email format

On 14 December 2026 the local sequence worker produced two messages for a synthetic company. A capture transport took the MIME message immediately before SMTP, using the same message options as the live mailer. The test decoded both messages in memory. No mailbox was contacted.

| Check | Result |
| --- | --- |
| First email | The introduction arrived as plain text with no HTML alternative, image, tracking pixel or attachment. |
| Follow-up | One inline PNG matched the saved company image byte for byte. Its content ID appeared once in the HTML. The open counter appeared once. No unresolved image field or project API address appeared in the HTML. |
| Sender and copy | The sender had a display name. The delivery envelope included the recipient and copy address. Neither message exposed a Bcc header, the copy address or the SMTP password. |
| Opt-out | The plain-text footer and List-Unsubscribe header carried the same unsubscribe address. Both messages included the one-click header. |

The first-email content rules apply to the subject and body written by the sender. IMT still adds the sender signature and opt-out footer. The first email previously had an HTML alternative even for a plain draft. The mailer now omits that alternative for first outreach. Reply threading does not exempt the first outbound message. Later replies keep their existing format.

Run the regression from the repository root with dependencies installed.

```sh
node --import tsx --import ./tests/env.ts --test --test-name-pattern="Day 4 image" tests/first-email-guards.test.ts
```

The test checks the encoded email. Inbox placement and rendering in individual mail clients still need a controlled test mailbox.
