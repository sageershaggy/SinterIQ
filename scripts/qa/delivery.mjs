export async function delivery(
  {
    instance,
    inbox,
    sent,
    manager,
    owner,
    sales,
    other,
    project,
    base,
    id,
    email,
    origin,
    go,
    check,
    out,
    randomPassword,
  },
  withEvidence,
) {
  const { db } = instance;
  const leadPath = base + '/leads/' + id;
  // The SMTP and IMAP hosts must pass public-IP validation, but only the injected
  // transports are ever called. A numeric host also avoids a real DNS lookup.
  await manager.req('PUT', base + '/mailbox/email', {
    host: '8.8.8.8',
    port: 465,
    username: 'sender@imt.example',
    password: randomPassword(),
    from_email: 'sender@imt.example',
    from_name: 'IMT',
    reply_to: 'sender@imt.example',
    copy_to: 'copy@imt.example',
    signature: 'IMT',
  });
  const fn = base + '/funnels',
    page = await go(manager, 'funnels', 'New funnel');
  await page.getByRole('button', { name: 'New funnel', exact: true }).click();
  await page.getByPlaceholder('UAE engineering introduction').fill('Day 4 workflow');
  const boxes = page.getByLabel('Attach company image');
  await boxes.first().waitFor();
  check('Only the two follow-up emails have image controls', (await boxes.count()) === 2);
  await boxes.first().check();
  const editors = page.locator('[contenteditable=true]');
  check(
    'First message lacks image token',
    !(await editors.first().innerText()).includes('{{company_image}}'),
  );
  check(
    'Second message has one image token',
    (await editors.nth(1).innerText()).split('{{company_image}}').length === 2,
  );
  await boxes.first().uncheck();
  check(
    'Unticking clears token',
    !(await editors.nth(1).innerText()).includes('{{company_image}}'),
  );
  await boxes.first().check();
  await boxes
    .first()
    .locator('xpath=ancestor::fieldset')
    .screenshot({ path: out + '/editor.png' });
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url() === origin + '/api' + fn && r.request().method() === 'POST',
    ),
    page.getByRole('button', { name: 'Save draft', exact: true }).click(),
  ]);
  const draft = await response.json();
  if (!response.ok()) throw Error('Save draft returned ' + response.status());
  check(
    'Saved Day 4 uses an image and a three-day delay',
    draft.steps[1].attach_company_image &&
      draft.steps[1].delay_days === 3 &&
      !draft.steps[0].attach_company_image &&
      !draft.steps[2].attach_company_image,
  );
  const api = fn + '/' + draft.id;
  const queue = async () => (await manager.req('GET', api + '/enrollments')).enrollments[0];
  const enrolled = await manager.req(
    'POST',
    api + '/enrollments',
    { lead_ids: [id] },
    201,
    'Manager queues the qualified company',
  );
  if (enrolled.enrolled !== 1) throw Error('Expected one enrollment');
  await manager.req(
    'PATCH',
    api,
    { status: 'ACTIVE', revision: draft.revision },
    200,
    'Manager activates over local TLS',
  );
  const tick = async (time) => {
    await instance.funnels.tick(time);
    return queue();
  };
  const first = (await queue()).next_send_at;
  const afterFirst = await tick(first + 1);
  check(
    'First message has no inline attachment',
    sent.length === 1 && sent[0].plainTextOnly === true && !sent[0].attachments?.length,
  );

  const due = afterFirst.next_send_at;
  await tick(due - 1);
  check('Follow-up waits until scheduled time', sent.length === 1);
  const followup = await tick(due);
  if (!withEvidence) {
    check(
      'No verified fact blocks follow-up',
      followup.status === 'BLOCKED' && followup.reason.includes('No verified fact'),
    );
    check('Blocked follow-up sends nothing', sent.length === 1);
    check(
      'No image persisted',
      (await manager.req('GET', leadPath + '/image')).history.length === 0,
    );
    return;
  }
  check('Worker captured image follow-up', sent.length === 2);

  // The transport captures the final message after the send reservation.
  const pic = sent[1].attachments?.find((x) => x.cid);
  check(
    'One valid full-size PNG',
    !sent[1].plainTextOnly &&
      sent[1].attachments.length === 1 &&
      pic?.contentType === 'image/png' &&
      pic.content.readUInt32BE(16) === 1120 &&
      pic.content.readUInt32BE(20) === 630,
  );
  check('Plain-text part omits token', !sent[1].text.includes('{{company_image}}'));
  const linked = db
    .prepare(
      "SELECT files.file_id FROM email_message_files files JOIN email_messages e ON e.id=files.message_id JOIN company_images ci ON ci.file_id=files.file_id AND ci.project_id=e.project_id AND ci.lead_id=e.lead_id WHERE e.project_id=? AND e.lead_id=? AND files.disposition='inline' AND e.status='SENT'",
    )
    .all(project.id, id);
  check('Sent message ledger records company image as inline', linked.length === 1);
  check(
    'Inline PNG linked by CID',
    !!pic && sent[1].html.includes('cid:' + pic.cid) && !sent[1].html.includes('{{company_image}}'),
  );
  check(
    'Company image stored once',
    (await owner.req('GET', leadPath + '/image')).history.length === 1,
  );
  await manager.req(
    'PUT',
    base + '/mailbox/settings',
    {
      revision: 0,
      host: '8.8.8.8',
      username: 'sender@imt.example',
      folder: 'INBOX',
      password: randomPassword(),
      enabled: true,
    },
    200,
    'Mailbox receives using IMAP fixture',
  );
  inbox.last_uid = 2;
  inbox.messages = [email, 'unknown@other.example'].map((addr, i) => ({
    uid: i + 1,
    message_id: '<reply-' + i + '@kestrel.example>',
    references: [sent[1].messageId],
    from_email: addr,
    from_name: 'QA visitor',
    to_email: 'sender@imt.example',
    subject: 'Re: Follow up',
    body: 'Please share more details.',
    received_at: new Date(Date.now() + 500).toISOString(),
    attachment_count: 0,
    notice: '',
  }));
  // Two replies cite the same message ID. Only one comes from the recipient.
  const sync = await manager.req(
    'POST',
    base + '/mailbox/sync',
    {},
    200,
    'Manager polls fixture inbox',
  );
  check('Both fixture messages ingested', sync.received === 2);
  const emails = (u) => u.req('GET', base + '/inbox');
  for (const [u, expected] of [
    [manager, 1],
    [owner, 1],
    [other, 0],
  ]) {
    const res = await emails(u);
    if (expected)
      check(
        u.name + ' sees reply from matching sender only',
        res.items.length === 1 && res.items[0].lead_id === id && res.items[0].from_email === email,
      );
    check(
      u.name + ' sees only permitted matches',
      res.counts.waiting === expected,
      res.counts.waiting,
    );
  }
  await sales.req('GET', base + '/inbox', undefined, 403, 'Sales cannot open inbox');
  const replied = await queue();

  await tick(followup.next_send_at + 100);
  check('Reply stops third step', sent.length === 2 && replied.status === 'REPLIED');
  const bp = await go(owner, 'inbox', 'Refresh');
  await bp.locator('.inbox-row-snippet').first().click();
  await bp.getByText('Mark as handled', { exact: true }).click();
  await bp.getByText('0 waiting', { exact: true }).waitFor();
  check(
    'BDA marks handled and Manager sees zero waiting',
    (await emails(manager)).counts.waiting === 0,
  );
}
