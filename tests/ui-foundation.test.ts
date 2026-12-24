import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement as h, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ActivityTimeline,
  Avatar,
  Badge,
  daysInStage,
  DataTable,
  EmptyState,
  FormField,
  Kanban,
  ListViewPicker,
  Menu,
  Modal,
  PageHeader,
  Path,
  RecordHeader,
  RecordLayout,
  RelatedList,
  Spinner,
  Tabs,
  Toast,
  UtilityBar,
} from '../src/ui';
import { isPaletteShortcut, moveFocus, trapFocus } from '../src/ui/keyboard';

test('the palette leaves Ctrl+K and Cmd+K to editors that claimed the shortcut', () => {
  for (const ctrlKey of [true, false]) {
    const event = Object.assign(new Event('keydown', { cancelable: true }), {
      ctrlKey,
      metaKey: !ctrlKey,
      key: 'k',
    });
    assert.equal(isPaletteShortcut(event), true);
    event.preventDefault();
    assert.equal(isPaletteShortcut(event), false);
  }
});

function check(element: ReactElement, ...matches: RegExp[]) {
  const html = renderToStaticMarkup(element);
  for (const match of matches) assert.match(html, match);
}
const noop = () => {};
test('list header, ownership views, table and row actions have names', () => {
  check(
    h(PageHeader, { icon: '★', object: 'Companies', title: 'All companies', meta: '20 items' }),
    /<h1>All companies/,
    /20 items/,
  );
  check(
    h(ListViewPicker, { value: 'mine', onChange: noop }),
    /aria-label="Company view"/,
    /selected="">Mine/,
    /Unassigned/,
  );
  check(
    h(DataTable, {
      label: 'Companies',
      head: h('th', { 'aria-sort': 'ascending' }, 'Name'),
      children: h('tr', null, h('td', null, 'A')),
    }),
    /<table aria-label="Companies"/,
    /aria-sort="ascending"/,
    /<tbody>/,
  );
  check(
    h(Menu, { label: 'Actions for A', children: h('button', { role: 'menuitem' }, 'Open') }),
    /aria-label="Actions for A"/,
    /aria-haspopup="menu"/,
    /aria-expanded="false"/,
  );
});
test('record landmarks and current step', () => {
  check(
    h(RecordHeader, {
      icon: '★',
      object: 'Company',
      title: 'Acme',
      fields: [{ label: 'Owner', value: 'Kim' }],
    }),
    /<h1>Acme/,
    /<dt>Owner/,
    /<dd>Kim/,
  );
  check(
    h(Path, {
      steps: [
        { stage: 'NEW', label: 'New', state: 'done' },
        { stage: 'ASSIGNED', label: 'Assigned', state: 'current' },
      ],
      guidance: 'Step 3 of 7',
    }),
    /aria-current="step">Assigned/,
    /Guidance/,
    /Step 3 of 7/,
  );
  check(
    h(RecordLayout, { children: 'Details', activity: 'Calls' }),
    /<aside aria-label="Activity"/,
    /Calls/,
  );
  check(
    h(RelatedList, {
      title: 'Contacts',
      rows: [1, 2, 3, 4, 5, 6].map((n) => h('tr', { key: n }, h('td', null, 'Person ' + n))),
      head: h('th', null, 'Name'),
      onAll: noop,
      onNew: noop,
    }),
    /Contacts/,
    /View all/,
    />New</,
    /Person 5/,
  );
});
test('RelatedList loading omits zero count and keeps rows during refresh', () => {
  const loadingHtml = renderToStaticMarkup(
    h(RelatedList, {
      title: 'Contacts',
      rows: [],
      head: h('th', null, 'Name'),
      onAll: noop,
      loading: true,
    } as Parameters<typeof RelatedList>[0] & { loading?: boolean }),
  );
  assert.match(loadingHtml, /<h2>Contacts<\/h2>/);
  assert.match(loadingHtml, /Loading contacts…/);
  assert.doesNotMatch(loadingHtml, /\(0\)/);
  assert.doesNotMatch(loadingHtml, /View all/);

  const emptyHtml = renderToStaticMarkup(
    h(RelatedList, {
      title: 'Contacts',
      rows: [],
      head: h('th', null, 'Name'),
      onAll: noop,
      loading: false,
    } as Parameters<typeof RelatedList>[0] & { loading?: boolean }),
  );
  assert.match(emptyHtml, /Contacts \(0\)/);

  const refreshHtml = renderToStaticMarkup(
    h(RelatedList, {
      title: 'Contacts',
      rows: [1, 2].map((n) => h('tr', { key: n }, h('td', null, 'Person ' + n))),
      head: h('th', null, 'Name'),
      onAll: noop,
      loading: true,
    } as Parameters<typeof RelatedList>[0] & { loading?: boolean }),
  );
  assert.match(refreshHtml, /Contacts \(2\)/);
  assert.match(refreshHtml, /Person 1/);
  assert.doesNotMatch(refreshHtml, /Loading contacts…/);
});
test('board, timeline, and dock expose structure', () => {
  check(
    h(Kanban, { columns: [{ id: 'NEW', label: 'New', count: 7, children: 'Acme' }] }),
    /aria-label="New"/,
    /Acme/,
    />7</,
  );
  check(
    h(ActivityTimeline, {
      items: [
        {
          id: '1',
          title: 'Call',
          actor: 'Lee',
          time: '2026-01-11T12:00:00Z',
          body: 'Notes',
          icon: '☎',
          upcoming: true,
        },
      ],
    }),
    /Upcoming &amp; overdue/,
    /<details/,
    /Lee/,
    /datetime=/i,
  );
  check(h(UtilityBar, { children: 'Assistant' }), /aria-label="Utilities"/, /Assistant/);
});
test('dialog, tabs, field, status, identity, badge and empty state', () => {
  check(
    h(Modal, { wide: true, title: 'Create', onClose: noop, children: 'Details' }),
    /<dialog[^>]+modal-wide/,
    /aria-labelledby=/,
    /Close dialog/,
  );
  check(
    h(Tabs, {
      label: 'Layout',
      tabs: [{ id: 'a', label: 'Table', content: 'Rows' }],
      value: 'a',
      onChange: noop,
    }),
    /role="tablist"/,
    /aria-selected="true"/,
    /role="tabpanel"/,
  );
  check(
    h(FormField, { label: 'Name', error: 'Required', children: h('input') }),
    /<label/,
    /aria-invalid="true"/,
    /aria-describedby=/,
    /Required/,
  );
  check(
    h(Toast, { children: 'Saved', onDismiss: noop }),
    /role="status"/,
    /Dismiss notification/,
    /Saved/,
  );
  check(h(Spinner, { text: 'Waiting' }), /role="status"/, /Waiting/);
  check(h(Avatar, { name: 'Kim Lee' }), /aria-label="Kim Lee"/, />KL</);
  check(h(Badge, { value: 'NEEDS_REVIEW' }), /badge-needs_review/, /Review with client/);
  check(h(Badge, { children: 'Won' }), />Won</);
  check(
    h(EmptyState, { title: 'No records', action: h('button', null, 'Add') }),
    /No records/,
    />Add</,
  );
});
test('menu and tab keyboard navigation wraps, skips disabled controls and dismisses on Escape', () => {
  let focused = -1;
  const targets = [0, 1, 2].map((i) => ({
    focus: () => {
      focused = i;
    },
    disabled: i === 1,
  }));
  const key = (key: string, i: number) =>
    moveFocus(key, targets, targets[i], () => {
      focused = -2;
    });
  assert.ok(key('ArrowDown', 0));
  assert.equal(focused, 2);
  key('ArrowRight', 2);
  assert.equal(focused, 0);
  key('ArrowUp', 0);
  assert.equal(focused, 2);
  key('Home', 2);
  assert.equal(focused, 0);
  key('End', 0);
  assert.equal(focused, 2);
  key('Escape', 2);
  assert.equal(focused, -2);
  assert.equal(key('Tab', 0), false);
});
test('modal traps forward and reverse Tab', () => {
  let focused = -1;
  const targets = [0, 1, 2].map((i) => ({
    focus: () => {
      focused = i;
    },
  }));
  assert.ok(trapFocus(targets, targets[2], false));
  assert.equal(focused, 0);
  assert.ok(trapFocus(targets, targets[0], true));
  assert.equal(focused, 2);
  assert.equal(trapFocus(targets, targets[1], false), false);
});
test('age counts whole days from the board timestamp', () => {
  const now = Date.parse('2026-12-18T13:00:00Z');
  assert.equal(daysInStage('2026-12-17T14:00:00Z', now), 0);
  assert.equal(daysInStage('2026-12-09T12:00:00Z', now), 9);
  assert.equal(daysInStage('invalid', now), null);
});
