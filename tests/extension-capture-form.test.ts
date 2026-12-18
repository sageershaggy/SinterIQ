import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Children, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Capture } from '../src/extensionCaptureForm';

test('Switching capture mode remounts the form so Lead inputs cannot replace the post URL and title', () => {
  const post = {
    url: 'https://fourbridge.example.com/careers',
    title: 'Fourbridge is hiring',
    text: 'We need help redesigning our website.',
  };
  const noop = () => {};
  const keys = new Set();
  for (const mode of ['lead', 'signal', 'dna', 'contact'] as const) {
    const props = {
      post,
      projects: [{ id: 1, name: 'Example' }],
      projectId: '1',
      mode,
      companyName: 'Fourbridge',
      companyWebsite: 'https://fourbridge.example.com',
      duplicateLead: null,
      checkingDup: false,
      dnaMatch: null,
      dnaMatching: false,
      dnaSelectedLead: null,
      dnaSearchQuery: '',
      dnaSearchResults: [],
      dnaSearching: false,
      contact: {
        companyName: '',
        companyWebsite: '',
        name: '',
        role: '',
        email: '',
        phone: '',
        profileUrl: '',
      },
      busy: false,
      onProjectChange: noop,
      onModeChange: noop,
      onCompanyNameChange: noop,
      onCompanyWebsiteChange: noop,
      onDnaSearchChange: noop,
      onDnaSelectLead: noop,
      onContactChange: noop,
      onSaveSignal: noop,
      onSaveDna: noop,
      onSaveLead: noop,
      onSaveContact: noop,
    };
    const tree = Capture(props);
    if (mode === 'lead') {
      const sales = renderToStaticMarkup(Capture({ ...props, sales: true }));
      assert.match(sales, /Save as company/);
      assert.doesNotMatch(sales, /qualify|Save as Signal|Save as Contact|Save to company DNA/);
      assert.match(renderToStaticMarkup(tree), /Save &amp; qualify/);
    }
    const form = Children.toArray(tree.props.children).find(
      (node) => isValidElement(node) && node.type === 'form',
    );
    assert.ok(isValidElement(form));
    keys.add(form.key);
    if (mode === 'signal' || mode === 'dna') {
      const html = renderToStaticMarkup(form);
      assert.ok(html.includes('name="url" value="' + post.url + '"'));
      assert.ok(html.includes('name="title" value="' + post.title + '"'));
      assert.ok(html.includes(post.text));
    }
  }
  assert.equal(keys.size, 4);
});
