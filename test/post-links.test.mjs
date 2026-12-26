import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workListIds } from '../app/core/ao3/urls.js';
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

test('a thread of threads follows self-replies, quotes and short links and stops at unverified authors after level four', async () => {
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
  assert.deepEqual(progress,[[1,[]],[2,['1']],[3,[]],[4,['4','6']]]);
  assert.deepEqual(result,{workIds:['1','4','6'],failed:0,incomplete:false});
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
  assert.deepEqual(result,{workIds:['4','3'],failed:1,incomplete:true});
});

test('a wide index checks every linked thread once, including work beyond the first hundred', async () => {
  const links = Array.from({length:250},(_,i) => url(20+i));
  const calls = [];
  const result = await postWorks('10',{request:async key => {
    calls.push(key);
    if (key === 'thread:10') return thread(post('10',[...links,...links]));
    const id = key.slice(7);
    return thread(post(id,[work(id),url('10')]));
  }});
  assert.equal(calls.length,251);
  assert.equal(new Set(calls).size,251);
  assert.deepEqual(result,{workIds:links.map(postIdFrom),failed:0,incomplete:false});
});

const conversation = (status, replies, bottom) => reply(200, JSON.stringify({
  code:200, status, replies, cursor:{bottom},
}));

test('a fourth-level list collects quotes across sibling pages and skips bystanders and repeats', async () => {
  const list = post('4', [], {replies:3});
  const rec = (id, workId) => post(id, [], {quote:post('9'+id, [work(workId)], {replies:0})});
  const data = {
    'thread:1':thread(post('1',[url('2')])),
    'thread:2':thread(post('2',[url('3')])),
    'thread:3':thread(post('3',[],{quote:list})),
    'thread:4':thread(list,rec('5','10')),
    'conversation:4':conversation(list,[rec('5','10'),rec('6','11'),
      {...rec('7','12'),author:{id:'88'}}, {...rec('8','13'),author:{id:'9',protected:true}}], 'Ab-_9'),
    'conversation:4:Ab-_9':conversation(list,[rec('6','11'),rec('9','14')],'unused'),
  };
  const calls = [], progress = [];
  const result = await postWorks('1', {
    request:async key => { calls.push(key); return data[key]; },
    onProgress:step => progress.push([step.level,step.workIds]),
  });
  assert.deepEqual(calls,Object.keys(data));
  assert.deepEqual(progress.slice(-3),[[4,['10']],[4,['11']],[4,['14']]]);
  assert.deepEqual(result,{workIds:['10','11','14'],failed:0,incomplete:false});
});

test('a bad conversation response keeps the chain and cannot substitute another author or cursor', async () => {
  const list = post('1',[],{replies:3});
  for (const [response, expected] of [
    [conversation({...list,author:{id:'88'}},[post('3',[work('2')])]),['1']],
    [conversation(post('4'),[post('3',[work('2')])]),['1']],
    [conversation(list,[post('3',[work('2')])],'bad&cursor'),['1','2']],
    [reply(503,''),['1']],
  ]) {
    const calls = [];
    const result = await postWorks('1',{request:async key => {
      calls.push(key);
      return key === 'thread:1' ? thread(list,post('2',[work('1')])) : response;
    }});
    assert.deepEqual(calls,['thread:1','conversation:1']);
    assert.deepEqual(result,{workIds:expected,failed:0,incomplete:true});
  }
});

test('conversation links keep their depth and a repeating cursor cannot loop', async () => {
  const list = post('1',[],{replies:5});
  const data = {
    'thread:1':thread(list,post('2',[url('3')])),
    'conversation:1':conversation(list,[post('4',[url('5')])],'next'),
    'conversation:1:next':conversation(list,[post('6',[work('1')])],'next'),
    'thread:3':thread(post('3',[work('2')])),
    'thread:5':thread(post('5',[work('3')])),
  };
  const calls = [], levels = [];
  const result = await postWorks('1', {
    request:async key => { calls.push(key); return data[key]; },
    onProgress:step => levels.push(step.level),
  });
  assert.deepEqual(calls,Object.keys(data));
  assert.deepEqual(levels,[1,1,1,2,2]);
  assert.deepEqual(result,{workIds:['1','2','3'],failed:0,incomplete:true});
});

test('work list import accepts one AO3 work URL per line and rejects mixed or ambiguous files', () => {
  assert.deepEqual(workListIds(work('1')+'\r\n\n'+work('1')+'/chapters/5\nhttps://ao3.org/works/2?x=4'),['1','2']);
  for (const invalid of ['', '123', 'https://evil.org/works/5', 'https://ao3.org/chapters/1',
    work('1')+'\nnot a link',work('1')+' '+work('2')]) assert.throws(() => workListIds(invalid));
});

test('a thread with no visible chain can still have sibling replies, and all FxEmbed pages share a rate limit', async () => {
  const calls = [];
  const root = post('1',[url('3')],{replies:10});
  const data = {
    'thread:1':thread(root),
    'conversation:1':conversation(root,[post('2',[work('4')])],'more'),
    'conversation:1:more':reply(429,''),
    'post:3':reply(200,JSON.stringify({url:url('3'),html:''})),
  };
  const result = await postWorks('1',{request:async key => { calls.push(key); return data[key]; }});
  assert.deepEqual(calls,Object.keys(data));
  assert.deepEqual(result,{workIds:['4'],failed:0,incomplete:true});
});

test('over a hundred conversation pages keep their level, report only new works and stop at the end', async () => {
  const root = post('1',[],{replies:123});
  const progress = [], calls = [];
  const result = await postWorks('1',{
    request:async key => {
      calls.push(key);
      if (key === 'thread:1') return thread(root);
      const n = Number(key.split(':')[2] ?? 0);
      if (n >= 123) throw new Error('Read beyond the final reply');
      return conversation(root,[post(String(1000+n),[work('1'),work(n+1)])],String(n+1));
    },
    onProgress:step => progress.push(step),
  });
  assert.equal(calls.length,124);
  assert.deepEqual(progress.at(-1),{level:1,checked:124,workIds:['123']});
  assert.deepEqual(progress.flatMap(step => step.workIds),result.workIds);
  assert.deepEqual(result,{workIds:Array.from({length:123},(_,i) => String(i+1)),failed:0,incomplete:false});
});

test('a nested author index reaches six levels, verifies linked authors and ignores third-party branches', async () => {
  const author = {id:'9',screen_name:'NaMe'};
  const other = {id:'12',screen_name:'other'};
  const calls = [];
  const pages = {
    'thread:1':thread(post('1',[url('2')],{author})),
    'thread:2':thread(post('2',[url('3')])),
    'thread:3':thread(post('3',[url('4')])),
    'thread:4':thread(post('4',[],{quote:post('5',[work('6')],{author,replies:2})}),
      post('41',['https://x.com/other/status/88'],{quote:post('88',[work('7')],{author:other})}),
      post('42',[url('89')])),
    'thread:5':reply(503,''),
    'conversation:5':conversation(post('5'),[post('51',[url('6')]),post('52',[url('1')])]),
    'thread:89':thread(post('89',[work('999')],{author:other})),
    'thread:6':thread(post('6',[work('8'),url('9')])),
  };
  const result = await postWorks('1',{request:async key => { calls.push(key); return pages[key]; }});
  assert.deepEqual(calls,Object.keys(pages));
  assert.deepEqual(result,{workIds:['6','7','8'],failed:0,incomplete:true});
});

test('a page of bystanders cannot hide a later author reply', async () => {
  const root = post('1',[],{replies:2});
  const pages = {
    'thread:1':thread(root),
    'conversation:1':conversation(root,[post('2',[work('999')],{author:{id:'77'}})],'more'),
    'conversation:1:more':conversation(root,[post('3',[work('10')])]),
  };
  const result = await postWorks('1',{request:async key => pages[key]});
  assert.deepEqual(result,{workIds:['10'],failed:0,incomplete:false});
});
