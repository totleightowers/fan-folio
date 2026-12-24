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
      return {'thread:123':reply(503,''), 'post:123':embed(html), 'short:AA':reply(301,'https://archiveofourown.org/works/1'),
        'short:BB':reply(302,'https://example.com/works/2'), 'short:CC':reply(429,'')}[key];
    },
    resolveChapter: async id => { assert.equal(id, '3'); return '11'; },
    resolveSeries: async id => { assert.equal(id, '4'); return ['11','12']; },
  });
  assert.deepEqual(result, {workIds:['1','11','12'],failed:2,incomplete:true});
  assert.deepEqual(calls, ['thread:123','post:123','short:AA','short:BB','short:CC']);
});

test('unavailable and mismatched posts are distinct from a readable post without works', async () => {
  await assert.rejects(postWorks('123', { request: async () => reply(404,'') }), /public/);
  await assert.rejects(postWorks('234', { request: async () => embed('') }), /requested post/);
  assert.deepEqual(await postWorks('123', {request: async () => embed('<p>No links</p>')}), {workIds:[],failed:0,incomplete:true});
});

const url = id => 'https://x.com/name/status/' + id;
const work = id => 'https://archiveofourown.org/works/' + id;
const post = (id, links = [], extra = {}) => ({
  id, type:'status', url:url(id), author:{id:'9'}, replies:1,
  raw_text:{facets:links.map(replacement => ({type:'url', replacement}))}, ...extra,
});
const thread = (status, ...rest) => reply(200, JSON.stringify({code:200, status, thread:[status, ...rest]}));

test('a thread of threads follows self-replies, quotes and short links through level four only', async () => {
  const root = '1437577007462764546';
  const calls = [], progress = [];
  const data = {
    ['thread:' + root]:thread(post(root, [], {raw_text:{facets:[{type:'media',replacement:url('99')}]}}),
      post('11', [], {quote:post('20')}),
      post('12', ['https://twitter.com/name/status/20?s=19',url('11'),url(root)]),
      post('13', [work('999')], {author:{id:'77'}})),
    'thread:20':thread(post('20',[work('1'),url(root)]), post('21',['https://t.co/next'])),
    'short:next':reply(302, 'https://mobile.twitter.com/i/web/status/30?s=09'),
    'thread:30':thread(post('30',[work('1') + '/chapters/2',url('40'),'https://t.co/next'])),
    'thread:40':thread(post('40',[work('4'),url('50')], {quote:post('60',[work('6')],{replies:0})})),
  };
  const result = await postWorks(root, {
    request:async key => { calls.push(key); return data[key]; },
    onProgress:step => progress.push([step.level,step.workIds]),
  });
  assert.deepEqual(calls,['thread:' + root,'thread:20','short:next','thread:30','thread:40']);
  assert.deepEqual(progress,[[1,[]],[2,['1']],[3,[]],[4,['4']]]);
  assert.deepEqual(result,{workIds:['1','4'],failed:0,incomplete:false});
});

test('long threads resume at the last post without spending another level or scanning the prefix twice', async () => {
  const posts = Array.from({length:31}, (_, i) => post(String(100+i),['https://ao3.org/series/9']));
  const calls = [];
  const result = await postWorks('100', {
    request:async key => {
      calls.push(key);
      if (key === 'thread:100') return thread(...posts);
      return thread(posts[30],...posts.slice(0,30),post('131',[work('2')],{replies:0}));
    },
    resolveSeries:async id => { calls.push(id); return ['1']; },
  });
  assert.deepEqual(calls,['thread:100','9','thread:130']);
  assert.deepEqual(result,{workIds:['1','2'],failed:0,incomplete:false});
});

test('a failed branch does not hide sibling links, and a cached quote survives a rate limit', async () => {
  const calls = [];
  const data = {
    'thread:10':thread(post('10',[url('20'),url('30')]), post('11',[],{quote:post('40',[work('4')])})),
    'thread:20':thread(post('999',[work('99')])),
    'post:20':reply(404,''),
    'thread:30':reply(429,''),
    'post:30':reply(200,JSON.stringify({url:url('30'),html:'<a href="https://ao3.org/works/3">work</a>'})),
  };
  const result = await postWorks('10',{request:async key => { calls.push(key); return data[key]; }});
  assert.deepEqual(calls,['thread:10','thread:20','post:20','thread:30','post:30']);
  assert.deepEqual(result,{workIds:['3','4'],failed:1,incomplete:true});
});

test('a wide collection is bounded and marked incomplete', async () => {
  let calls = 0;
  const result = await postWorks('10',{request:async key => {
    calls++;
    return key === 'thread:10' ? thread(post('10',Array.from({length:110},(_,i) => url(20+i))))
      : thread(post(key.slice(7),[work('12')]));
  }});
  assert.equal(calls,100);
  assert.deepEqual(result,{workIds:['12'],failed:0,incomplete:true});
});
