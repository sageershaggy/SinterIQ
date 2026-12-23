import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting, outwardText, shortCompanyName } from '../server/outward-text';

test('evidence codes and internal remarks never reach a customer', () => {
  assert.equal(
    outwardText(
      "Enquiries arrive by phone and form (E3, E5). The company is outside this project's UAE scope. A booking assistant could answer them [E4].",
    ),
    'Enquiries arrive by phone and form. A booking assistant could answer them.',
  );
  for (const note of [
    'Manual handling is not evidenced.',
    'The site does not show how requests are processed.',
    'The contact page could not be read in this run.',
    'It scores well on the criteria.',
    'As E7 says, they are hiring.',
  ])
    assert.equal(outwardText(note), '', note);
  assert.equal(outwardText('The home page has no social links.'), 'The home page has no social links.');
});

test('a company is called what a person would call it', () => {
  for (const [name, short] of [
    ['Al Noor Trading Co. (L.L.C)', 'Al Noor Trading'],
    ['Kestrel Pumps - L L C', 'Kestrel Pumps'],
    ['Kestrel Fz Llc', 'Kestrel'],
    ['Kestrel Media Pvt Ltd', 'Kestrel Media'],
    ['"Kestrel Homes "', 'Kestrel Homes'],
    ['Smith & Co', 'Smith & Co'],
    ['Smith & Co. Ltd', 'Smith & Co.'],
    ['Costa Coffee', 'Costa Coffee'],
    ['Kestrel International (Arabia) Ltd', 'Kestrel International (Arabia)'],
    ['LLC', 'LLC'],
  ])
    assert.equal(shortCompanyName(name), short, name);
});

test('a greeting uses the name only when there is one', () => {
  assert.equal(greeting('Dana Example'), 'Hello Dana');
  assert.equal(greeting('Dr. Dana Example'), 'Hello Dr. Dana');
  for (const name of ['', 'Dr.', 'info@example.com', '1234']) assert.equal(greeting(name), 'Hello', name);
});
