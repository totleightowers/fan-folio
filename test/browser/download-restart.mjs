import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA } from '../../app/core/store/schema.js';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const db = new DatabaseSync(':memory:'); db.exec(SCHEMA);
const root = fileURLToPath(new URL('../../app/', import.meta.url));
// The shared parser fixture is shortened to two chapters. Downloads must serve
// a complete response whose posted chapter count agrees with those bodies.
const fixture = (await readFile(new URL('../fixtures/work-page.html', import.meta.url), 'utf8'))
  .replace('<dd class="chapters">18/?</dd>', '<dd class="chapters">2/?</dd>');
const requests = [], errors = [], external = [], ready = [], diagnostics = [], finished = [];
let exportRequests = 0, nativeSerial = 0;
const nativeResponses = new Map();
const postRequests = [];
const status = (id, links = []) => ({type:'status', id, url:'https://x.com/recs/status/' + id, author:{id:'9'},
  raw_text:{facets:links.map(replacement => ({type:'url', replacement}))}});
const thread = (id, replies) => ({status:200, body:JSON.stringify({code:200, status:status(id), thread:[status(id), ...replies]})});
const setQueue = (state, source = null) => {
  db.exec('DELETE FROM chapters; DELETE FROM works; DELETE FROM meta;');
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('queue', JSON.stringify([
    {author:'Synthetic author',part:'works',state,workIds:['1','2'],total:2,open:Boolean(source),source,historyComplete:true},
  ]));
};
const saved = () => JSON.parse(db.prepare("SELECT value FROM meta WHERE key='queue'").get().value);
const server = createServer(async (req,res) => {
  const url = new URL(req.url,'http://localhost');
  const json = value => { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(value)); };
  try {
    if (url.pathname === '/bridge') {
      let body=''; for await (const chunk of req) body+=chunk;
      const {method,args}=JSON.parse(body);
      if (method==='startPostRequest') {
        postRequests.push(args[0]);
        const responses = {
          'thread:123': thread('123', [status('124', ['https://twitter.com/recs/status/125'])]),
          'thread:125': thread('125', [status('126', ['https://t.co/abc', 'https://ao3.org/works/1', 'https://ao3.org/works/2'])]),
          'short:abc': {status:301, body:'https://archiveofourown.org/works/1'},
          'thread:456': {status:404, body:''},
          'post:456': {status:404, body:''},
          'thread:789': thread('789', [status('790', ['https://ao3.org/works/2'])]),
        };
        assert.ok(responses[args[0]]);
        nativeResponses.set(++nativeSerial,responses[args[0]]);
        return json(nativeSerial);
      }
      if (method==='startArchiveRequest') {
        const target=new URL(args[0]);
        assert.equal(target.origin,'https://archiveofourown.org');
        const dashboard = '<a href="/users/reader">My Dashboard</a>';
        if (['/', '/users/reader/subscriptions', '/users/writer/works'].includes(target.pathname)) {
          requests.push(target.pathname + target.search);
          let body = dashboard;
          if (target.pathname === '/users/reader/subscriptions') {
            assert.equal(target.searchParams.get('type'), 'users');
            body += '<dl class="subscription index group"><dt><a href="/users/writer">writer</a></dt></dl>';
          }
          if (target.pathname === '/users/writer/works') {
            body += '<ol class="work index group">' + [1,2,3,4].map(id =>
              `<li id="work_${id}"><h4 class="heading"><a href="/works/${id}">Story ${id}</a></h4>
               <dd class="chapters">2/2</dd><dd class="words">100</dd></li>`).join('') + '</ol>';
          }
          nativeResponses.set(++nativeSerial,{status:200,body});
          return json(nativeSerial);
        }
        if (target.pathname === '/users/reader/bookmarks') {
          const n = Number(target.searchParams.get('page'));
          assert.ok(n === 1 || n === 2);
          requests.push(target.pathname + target.search);
          const body = `<ol class="bookmark index group"><li id="bookmark_${n}" class="bookmark blurb work-${n}">
            <h4 class="heading"><a href="/works/${n}">Saved recommendation ${n}</a>
            by <a rel="author" href="/users/writer/pseuds/writer">writer</a></h4>
            <dl class="stats"><dd class="words">100</dd><dd class="chapters">2/2</dd></dl></li></ol>
            <ol class="pagination"><li class="current">${n}</li><li><a href="?page=2">2</a></li></ol>`;
          nativeResponses.set(++nativeSerial,{status:200,body});
          return json(nativeSerial);
        }
        assert.match(target.pathname,/^\/works\/[12]$/);
        requests.push(target.pathname);
        nativeResponses.set(++nativeSerial,{status:200,body:fixture});
        return json(nativeSerial);
      }
      if (method==='takeArchiveResponse') {
        const result=nativeResponses.get(args[0]); nativeResponses.delete(args[0]);
        return json(result);
      }
      if (method==='query') return json({rows:db.prepare(args[0]).all(...JSON.parse(args[1]))});
      if (method==='saveMeta') db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)').run(...args);
      if (method==='downloadsReady') ready.push(args[0]);
      if (method==='workFinished') finished.push(args[0]);
      if (method==='downloadDiagnostic') diagnostics.push({event:args[0],data:JSON.parse(args[1])});
      if (method==='exportDownloadDiagnostics') exportRequests++;
      if (method==='saveWork') {
        const work=JSON.parse(args[0]);
        db.prepare('INSERT OR REPLACE INTO works(work_id,title,authors,chapter_count,has_text,complete) VALUES(?,?,?, ?,1,1)')
          .run(work.workId,work.title,work.authors,work.chapters.length);
        for (const [i,ch] of work.chapters.entries()) db.prepare('INSERT OR REPLACE INTO chapters(work_id,number,html,text) VALUES(?,?,?,?)')
          .run(work.workId,i+1,ch.html,ch.text);
      }
      return json({ok:true});
    }
    if (url.pathname==='/__net/') {
      const target=new URL(url.searchParams.get('url'));
      assert.match(target.pathname,/^\/works\/[12]$/);
      requests.push(target.pathname); res.setHeader('Content-Type','text/html'); return res.end(fixture);
    }
    if (url.pathname==='/__images/next') return json({done:true});
    if (url.pathname==='/version.txt') return res.end('download-restart-test');
    const path=resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));
    if (!path.startsWith(root)) { res.writeHead(403); return res.end(); }
    res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml'})[extname(path)]||'application/octet-stream');
    res.end(await readFile(path));
  } catch(error) { errors.push(error.message); res.writeHead(500);res.end('Fixture failure'); }
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch();
const context=await browser.newContext();
let page;
async function open(command='',cooldown=0,nativeTransport=false,shares=[],saveMs=0) {
  ready.length=0;
  page=await context.newPage();
  await page.addInitScript(({command,cooldown,nativeTransport,shares,saveMs})=>{
    window.shared = shares;
    window.testTime=Date.parse('2026-10-03T12:00:00Z');
    Date.now=()=>window.testTime;
    Math.random=()=>0;
    if(nativeTransport) localStorage.removeItem('archive.pacing');
    if(cooldown) localStorage.setItem('archive.pacing',JSON.stringify({coolUntil:Date.now()+cooldown,lastArchiveAt:0}));
    const bridge=method=>(...args)=>{const req=new XMLHttpRequest();req.open('POST','/bridge',false);req.send(JSON.stringify({method,args}));return req.responseText;};
    window.ArchiveNative=new Proxy({
      status:()=>JSON.stringify({hasDatabase:true,search:true,nativeArchiveRequests:nativeTransport}),signedIn:()=>true,
      takePendingOpen:()=>'',takePendingLink:()=>'',databaseSize:()=>1,
      sharedPosts:()=>JSON.stringify(window.shared),
      postQueued:id=>{
        const row=JSON.parse(bridge('query')("SELECT value FROM meta WHERE key='queue'",'[]')).rows[0];
        if (!JSON.parse(row.value).some(job=>job.source?.postId===id)) throw new Error('Share acknowledged before queue save');
        window.shared=window.shared.filter(post=>post!==id);
      },
      takeDownloadCommand:()=>command,
      ...Object.fromEntries(['query','saveMeta','saveWork','downloadsReady','workFinished','downloadDiagnostic','exportDownloadDiagnostics','startArchiveRequest','startPostRequest','takeArchiveResponse'].map(method=>[method,bridge(method)])),
    },{get:(target,key)=>target[key]||(()=>'{}')});
    if (saveMs) {
      const save = window.ArchiveNative.saveWork;
      window.ArchiveNative.saveWork = raw => { window.testTime += saveMs; return save(raw); };
    }
    if(nativeTransport) {
      const ordinaryFetch=window.fetch;
      window.fetch=(input,...args)=>{
        if(String(input).includes('/__net/')) throw new Error('Browser archive request dispatch is suspended');
        return ordinaryFetch(input,...args);
      };
    }
  },{command,cooldown,nativeTransport,shares,saveMs});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();external.push(route.request().url());return route.abort();});
  await page.goto(origin);
  await page.waitForFunction(()=>typeof window.__downloadsPending==='function');
  assert.equal(ready.length,1,'runtime gets a readiness response after restoration');
}
async function tick(ms) {
  await page.evaluate(ms=>{window.testTime+=ms;window.__tick();},ms);
  // Let network and synchronous bridge callbacks settle without changing pacing.
  for(let n=0;n<8;n++) await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));
}
try {
  for(const source of [null,{kind:'author',author:'Synthetic author',part:'works'},{kind:'bookmarks-new'},{kind:'bookmarks-all'},{kind:'history',user:'reader'}]) {
  for(const command of ['__pauseAll','__stopAll']) {
    setQueue('running',source);await open(command);await tick(600000);
    assert.deepEqual(requests,[],`${command} on cold start must issue no request`);
    assert.equal(saved()[0].state,command==='__pauseAll'?'paused':'cancelled');
    assert.equal(ready.at(-1),command==='__pauseAll');
    await page.close();
  }
  }
  setQueue('paused');await open();await tick(600000);
  assert.equal(saved()[0].state,'paused');assert.deepEqual(requests,[],'saved pause survives restart');await page.close();

  setQueue('running');await open('',300000);await tick(299999);
  assert.deepEqual(requests,[],'restored cooldown is honoured');
  await tick(1);
  await page.waitForFunction(()=>document.querySelector('#activity-dot').dataset.state==='busy');
  await page.waitForFunction(()=>JSON.parse(window.ArchiveNative.query("SELECT value FROM meta WHERE key='queue'",'[]')).rows.some(row=>JSON.parse(row.value)[0].added===1));
  assert.deepEqual(requests,['/works/1']);
  assert.equal(saved()[0].added,1,JSON.stringify({errors,queue:saved()}));
  assert.deepEqual(saved()[0].workIds,['2']);
  await page.close(); // A killed page must recover from persisted state, not repeat work 1.
  await open();await tick(600000);
  await page.waitForFunction(()=>JSON.parse(window.ArchiveNative.query("SELECT value FROM meta WHERE key='queue'",'[]')).rows.some(row=>JSON.parse(row.value)[0].added===2));
  assert.deepEqual(requests,['/works/1','/works/2']);
  await tick(600000);
  await page.waitForFunction(()=>!window.__downloadsPending());
  assert.equal(saved()[0].state,'done');assert.equal(saved()[0].added,2);
  await page.locator('#tabs [data-tab="activity"]').click();
  await page.locator('#download-diagnostics summary').click();
  await page.getByRole('button',{name:'Export download diagnostics'}).click();
  assert.equal(exportRequests,1,'export opens the native save picker');
  for(const [result,expected] of [[1,'Diagnostics saved'],[0,'Export cancelled'],[-1,'Could not save diagnostics']]) {
    await page.evaluate(result=>window.__diagnosticsExported(result),result);
    assert.match(await page.locator('#downloads-diagnostics-status').textContent(),new RegExp(expected));
  }
  assert.ok(diagnostics.some(d=>d.event==='queue' && d.data.cooldownMs>0),'cooldown is distinguishable from a dead queue');
  assert.ok(diagnostics.some(d=>d.event==='queue_progress' && d.data.added===2),'successful saves leave progress evidence');
  for(const record of diagnostics) for(const value of Object.values(record.data)) {
    assert.ok(typeof value==='number' || typeof value==='boolean','bridge receives no story/account/error text');
  }
  await page.close(); requests.length=0;
  setQueue('running'); await open('',0,true);
  await page.waitForFunction(()=>JSON.parse(window.ArchiveNative.query("SELECT value FROM meta WHERE key='queue'",'[]')).rows.some(row=>JSON.parse(row.value)[0].added===1));
  await tick(600000);
  await page.waitForFunction(()=>!window.__downloadsPending());
  assert.deepEqual(requests,['/works/1','/works/2'],'native downloads progress while browser archive dispatch is unavailable');
  assert.equal(saved()[0].added,2);
  await page.close(); requests.length = 0;
  db.exec('DELETE FROM chapters; DELETE FROM works; DELETE FROM meta;');
  // Imported text is held even if an old flag says otherwise; metadata-only
  // works are missing even if that flag incorrectly says downloaded.
  db.exec(`INSERT INTO works(work_id,title,has_text,hidden) VALUES
    ('1','Missing story',1,0), ('3','Imported story',0,0), ('4','Blocked story',0,1);
    INSERT INTO chapters(work_id,number,html,text) VALUES('3',1,'<p>Imported</p>','Imported');`);
  await open('',300000);
  await page.locator('#tabs [data-tab="activity"]').click();
  const toggle = page.locator('#auto-download-known');
  assert.equal(await toggle.isChecked(),false);
  await toggle.check();
  assert.equal(saved()[0].source.kind,'saved-auto');
  assert.deepEqual(saved()[0].workIds,['1'],'all known missing work, excluding imported and blocked works');
  await toggle.uncheck(); await tick(600000);
  assert.deepEqual(requests,[],'turning off holds the scheduled request');
  await page.close(); await open(); await tick(600000);
  assert.deepEqual(requests,[],'off survives restart');
  await page.locator('#tabs [data-tab="activity"]').click();
  assert.equal(await page.locator('#auto-download-known').isChecked(),false);
  await page.locator('#auto-download-known').check(); await tick(600000);
  await page.waitForFunction(()=>!window.__downloadsPending());
  assert.deepEqual(requests,['/works/1']);
  await page.evaluate(()=>window.__pauseAll());
  db.exec("INSERT INTO works(work_id,title,has_text) VALUES('2','Newly discovered story',0)");
  await page.close(); await open(); await tick(600000);
  assert.deepEqual(requests,['/works/1'],'Pause all also holds new discoveries across restart');
  await page.locator('#tabs [data-tab="activity"]').click();
  assert.equal(await page.locator('#downloads-resume').isVisible(),true);
  // A new fixture page resets its clock; move beyond the persisted last turn.
  await page.locator('#downloads-resume').click(); await tick(1200000);
  await page.waitForFunction(()=>!window.__downloadsPending());
  assert.deepEqual(requests,['/works/1','/works/2'],'newly discovered metadata is picked up automatically');
  await page.close(); requests.length = 0; finished.length = 0;
  setQueue('running');
  db.exec("INSERT INTO works(work_id,title,has_text) VALUES('1','First batch',0),('2','Next batch',0)");
  db.prepare("UPDATE meta SET value=? WHERE key='queue'").run(JSON.stringify([
    {author:'Your library',part:'automatic downloads',source:{kind:'saved-auto'},state:'running',workIds:['1'],total:1,historyComplete:true},
  ]));
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('auto-download-known', JSON.stringify({enabled:true,considered:['1']}));
  await open('',0,true);
  await page.waitForFunction(()=>JSON.parse(window.ArchiveNative.query("SELECT value FROM meta WHERE key='queue'",'[]')).rows.some(row=>JSON.parse(row.value).length===2));
  assert.deepEqual(finished,[],'a batch boundary must not tell Android to stop the foreground service');
  await tick(600000); await page.waitForFunction(()=>!window.__downloadsPending());
  assert.deepEqual(requests,['/works/1','/works/2']);
  assert.equal(finished.length,1,'Android receives completion only after the final batch');
  await page.close(); requests.length = 0;
  db.exec('DELETE FROM chapters; DELETE FROM works; DELETE FROM meta;');
  await open('',0,true);
  await page.locator('#add').click();
  await page.locator('#addwork-url').fill('https://archiveofourown.org/users/reader/bookmarks?page=8');
  await page.locator('#addwork-go').click();
  await page.waitForFunction(()=>JSON.parse(window.ArchiveNative.query("SELECT value FROM meta WHERE key='queue'",'[]')).rows.some(row=>JSON.parse(row.value)[0]?.page===1));
  await page.evaluate(()=>window.__pauseAll());
  const bookmarkSource = {kind:'bookmark-list',user:'reader',pseud:null};
  assert.deepEqual(saved()[0].source,bookmarkSource);
  assert.ok(['paused','pausing'].includes(saved()[0].state));
  const beforeRestart = [...requests];
  await page.close(); await open('',0,true);
  await page.evaluate(()=>window.__openLink('https://archiveofourown.org/users/reader/bookmarks'));
  await tick(600000);
  assert.equal(saved().length,1,'opening the same paused list must not duplicate or resume it');
  assert.equal(saved()[0].state,'paused');
  assert.deepEqual(requests,beforeRestart,'paused bookmark walk survives restart');
  await page.locator('#downloads-resume').click();
  for (let n=0;n<12 && saved()[0].state!=='done';n++) {
    await tick(600000);
    await page.waitForTimeout(100);
  }
  await page.waitForFunction(()=>!window.__downloadsPending());
  assert.deepEqual(saved()[0].source,bookmarkSource);
  assert.equal(saved()[0].added,2);
  assert.deepEqual(requests.filter(path=>path.startsWith('/users/')), [
    '/users/reader/bookmarks?page=1', '/users/reader/bookmarks?page=1', '/users/reader/bookmarks?page=2',
  ],'reads account bookmarks directly, including after restart, without an authored work or profile lookup');
  assert.deepEqual(requests.filter(path=>path.startsWith('/works/')).sort(),['/works/1','/works/2']);
  await page.close(); requests.length = 0;
  db.exec("DELETE FROM chapters WHERE work_id='1'; DELETE FROM works WHERE work_id='1'; DELETE FROM meta;");
  await open('',0,true);
  await page.evaluate(()=>window.__openLink('https://x.com/recs/status/123?s=09'));
  await page.waitForFunction(()=>!window.__downloadsPending());
  assert.deepEqual(postRequests,['thread:123','thread:125','short:abc']);
  assert.deepEqual(requests,['/works/1'],'only the missing work downloads, once');
  assert.deepEqual(saved()[0].source,{kind:'post',postId:'123'});
  assert.equal(saved()[0].added,1);
  await page.locator('#add').click();
  await page.locator('#addwork-url').fill('https://twitter.com/recs/status/123');
  await page.locator('#addwork-go').click();
  await page.waitForFunction(()=>!window.__downloadsPending());
  assert.equal(saved().at(-1).say,'Already in your library');
  assert.deepEqual(requests,['/works/1']);
  await page.evaluate(()=>window.__openLink('https://x.com/recs/status/456'));
  await page.waitForFunction(()=>!window.__downloadsPending());
  assert.match(saved().at(-1).issue,/public/);
  await page.close(); requests.length=0; postRequests.length=0;
  db.exec("DELETE FROM chapters WHERE work_id='1'; DELETE FROM works WHERE work_id='1'; DELETE FROM meta;");
  await open('',0,true);
  await page.locator('#add').click();
  await page.locator('#work-list-file').setInputFiles({name:'works.txt',mimeType:'text/plain',
    buffer:Buffer.from('https://ao3.org/works/1\nhttps://ao3.org/works/1\nhttps://ao3.org/works/2')});
  await page.locator('#work-list-dialog').waitFor();
  assert.match(await page.locator('#work-list-summary').textContent(),/1 of 2/);
  assert.deepEqual(requests,[]);
  await page.locator('#queue-work-list').click();
  await page.waitForFunction(()=>!window.__downloadsPending());
  assert.deepEqual(requests,['/works/1']);
  assert.equal(saved()[0].source.kind,'works');
  await page.close(); requests.length=0;
  db.exec('DELETE FROM chapters; DELETE FROM works; DELETE FROM meta;');
  await open('__pauseAll',0,true,['123','789']);
  assert.deepEqual(await page.evaluate(()=>window.shared),[]);
  assert.deepEqual(saved().map(j=>j.state),['paused','paused']);
  assert.deepEqual(postRequests,[],'cold pause applies before looking up shared posts');
  await page.evaluate(()=>{ window.shared=['123','456']; window.__queueSharedPosts(); });
  assert.deepEqual(saved().map(j=>j.source.postId),['123','789','456'],'new share retained and repeated share deduplicated');
  assert.equal(saved()[0].state,'paused');
  assert.deepEqual(await page.evaluate(()=>window.shared),[]);
  assert.ok(await page.locator('#home').isVisible(),'background shares leave the current view alone');
  await page.evaluate(()=>window.__resumeAll());
  for(let n=0;n<15 && await page.evaluate(()=>window.__downloadsPending());n++) await tick(600000);
  await page.waitForFunction(()=>!window.__downloadsPending());
  assert.deepEqual(requests.sort(),['/works/1','/works/2'],'overlapping recommendations download once');
  assert.equal(saved().find(j=>j.source.postId==='789').added,1);
  await page.close(); requests.length = 0;
  db.exec(`DELETE FROM chapters; DELETE FROM works; DELETE FROM meta;
    INSERT INTO works(work_id,title,complete,hidden,updated,words,has_text) VALUES
      ('1','Saved WIP',0,0,'2026-08-26',58834,0), ('2','Known WIP',0,0,'2026-09-01',100,1),
      ('3','Finished',1,0,'2026-01-01',100,1), ('4','Hidden',0,1,'2026-02-01',100,0),
      ('epub-local','Local only',0,0,NULL,300,1);
    INSERT INTO chapters(work_id,number,html,text) VALUES('1',1,'Original','Original'),('1',2,'Second','Second');`);
  await open('',300000,true);
  await page.locator('#tabs [data-tab="activity"]').click();
  await page.locator('#check-wips').click();
  assert.deepEqual(saved()[0].workIds,['2','1']);
  await page.locator('#downloads-pause').click();
  await page.close(); await open('',0,true); await tick(600000);
  assert.deepEqual(requests,[]);
  await page.evaluate(()=>window.__resumeAll());
  for(let n=0;n<10 && await page.evaluate(()=>window.__downloadsPending());n++) await tick(600000);
  assert.deepEqual(requests,['/works/2','/works/1'],'saved work is still checked after restart');
  assert.equal(saved()[0].added,1);
  assert.equal(saved()[0].items.find(item=>item.workId==='1').state,'unchanged');
  assert.equal(db.prepare("SELECT text FROM chapters WHERE work_id='1' AND number=1").get().text,'Original');
  await page.locator('#tabs [data-tab="activity"]').click();
  assert.match(await page.locator('#job-list').innerText(), /2 of 2 checked · 1 downloaded · 1 unchanged/);
  await page.close(); requests.length = 0;
  db.exec(`DELETE FROM meta; DELETE FROM works WHERE work_id='2'; DELETE FROM chapters WHERE work_id='2';
    UPDATE works SET complete=1, words=100, chapters_planned=2 WHERE work_id IN ('1','3');
    DELETE FROM chapters WHERE work_id='1' AND number=2;
    INSERT INTO chapters(work_id,number,html,text) VALUES('3',1,'A','A'),('3',2,'B','B');`);
  await open('',0,true);
  await page.locator('#tabs [data-tab="activity"]').click();
  await page.locator('#check-subscriptions').click();
  for(let n=0;n<16;n++) {
    await tick(600000);
    if (requests.length && !await page.evaluate(()=>window.__downloadsPending())) break;
  }
  assert.deepEqual(requests.filter(path=>path!=='/'),[
    '/users/reader/subscriptions?type=users&page=1','/users/writer/works?page=1','/works/1','/works/2'
  ],'subscription checks fetch missing and updated works, skipping current and hidden works');
  assert.equal(saved()[0].added,2);
  assert.equal(saved()[0].state,'done');
  await page.close(); requests.length = 0;

  // Restore a large mixed queue. An open subscribed-author scan must not
  // claim any of the WIP job's turns merely because it has a saved cursor.
  setQueue('running');
  const batch = (kind, total, offset) => ({ author: kind, part: 'works', source: {kind},
    state: 'queued', total, historyComplete: true,
    workIds: Array.from({length:total}, (_, i) => String(i + offset)) });
  db.prepare("UPDATE meta SET value=? WHERE key='queue'").run(JSON.stringify([
    { ...batch('wips',1548,1), state:'running' },
    { ...batch('subscriptions',3044,5000), open:true, source:{kind:'subscriptions',user:'reader'},
      cursor:{author:'writer',index:0,page:1} },
    batch('works',765,10000), batch('saved',57,20000),
  ]));
  await open('',0,true,[],5000);
  await page.locator('#tabs [data-tab="activity"]').click();
  await page.waitForFunction(()=>document.querySelector('#download-detail').textContent.includes('Next AO3 request'));
  assert.match(await page.locator('#download-detail').innerText(), /1 running · 3 waiting · Next AO3 request in 8s/);
  assert.match(await page.locator('#job-list').innerText(), /3,?044 pending/);
  assert.deepEqual(requests,['/works/1']);
  await tick(7599);
  assert.deepEqual(requests,['/works/1'],'shared gap still applies');
  await tick(1);
  assert.deepEqual(requests,['/works/1','/works/2'],'five seconds spent saving count towards the 12.6s gap');
  assert.equal(saved()[0].added,2);
  assert.equal(saved()[1].workIds.length,3044);
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log('Cold Pause/Stop, saved pause, cooldown, remaining-only downloads and persistent download-all toggle passed');
} finally { await browser.close();await new Promise(resolve=>server.close(resolve));db.close(); }
