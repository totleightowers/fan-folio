import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postIdFrom, postWorks } from '../app/core/post-links.js';

const reply = (status, body) => ({status, ok: status === 200, text: async () => body});
const embed = html => reply(200, JSON.stringify({url:'https://x.com/name/status/123', html}));

test('X and Twitter share links keep the full post ID and discard tracking', () => {
  const id = '1922334455667788991';
  for (const url of ['https://x.com/name/status/', 'mobile.twitter.com/i/web/status/', 'www.x.com/i/status/']) {
    assert.equal(postIdFrom(url + id + '?s=09&t=private'), id);
  }
  for (const url of ['https://x.com/name', 'https://twitter.com.evil.org/a/status/1',
    'https://user@x.com/a/status/1', 'https://x.com/a/status/1/other']) assert.equal(postIdFrom(url), null);
});

test('post imports deduplicate links and ignore unrelated hosts even with an AO3 path', async () => {
  const calls = [];
  const html = ['https://t.co/AA', 'https://t.co/AA', 'https://ao3.org/works/1/chapters/5',
    'https://example.com/works/123', 'https://t.co/BB', 'https://archiveofourown.org/chapters/3',
    'https://archiveofourown.org/series/4', 'https://t.co/CC', 'https://t.co/DD']
    .map(link => '<a href="' + link + '">link</a>').join('');
  const result = await postWorks('123', {
    request: async key => {
      calls.push(key);
      return {'post:123':embed(html), 'short:AA':reply(301,'https://archiveofourown.org/works/1'),
        'short:BB':reply(302,'https://example.com/works/2'), 'short:CC':reply(429,'')}[key];
    },
    resolveChapter: async id => { assert.equal(id, '3'); return '11'; },
    resolveSeries: async id => { assert.equal(id, '4'); return ['11','12']; },
  });
  assert.deepEqual(result, {workIds:['1','11','12'],failed:2});
  assert.deepEqual(calls, ['post:123','short:AA','short:BB','short:CC']);
});

test('unavailable and mismatched posts are distinct from a readable post without works', async () => {
  await assert.rejects(postWorks('123', { request: async () => reply(404,'') }), /public/);
  await assert.rejects(postWorks('234', { request: async () => embed('') }), /requested post/);
  assert.deepEqual(await postWorks('123', {request: async () => embed('<p>No links</p>')}), {workIds:[],failed:0});
});
