import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('Android post shares finish without opening the reader and persist before service startup', t => {
  if (spawnSync('javac', ['-version']).error) { t.skip('JDK unavailable'); return; }
  const source = readFileSync(new URL('../android/src/org/fanfolio/ShareActivity.java', import.meta.url), 'utf8')
    .replace(/^package .*;|^import android\..*;/gm, '');
  const java = source + `
class Context {
  static final int MODE_PRIVATE=0;
  static final SharedPreferences prefs=new SharedPreferences();
  SharedPreferences getSharedPreferences(String key,int mode){return prefs;}
}
class SharedPreferences {
  final LinkedHashSet<String> ids=new LinkedHashSet<>();
  Editor edit(){return new Editor();}
  class Editor {
    void putLong(String id,long at){ids.add(id);}
    boolean commit(){return true;}
  }
}
class Bundle {}
class MainActivity {}
class Build { static class VERSION { static int SDK_INT=34; } }
class Toast {
  static int LENGTH_SHORT;
  static Toast makeText(Context context,String label,int duration){return new Toast();}
  void show(){}
}
class DownloadService {static String ACTION_START="run", EXTRA_TEXT="summary";}
class Intent {
  static String ACTION_SEND="share", EXTRA_TEXT="text";
  static int FLAG_ACTIVITY_NEW_TASK=1;
  String action,extra; Class<?> target;
  Intent(Context context,Class<?> type){target=type;}
  Intent setAction(String value){action=value;return this;}
  Intent setType(String value){return this;}
  Intent putExtra(String key,String value){extra=value;return this;}
  Intent addFlags(int value){return this;}
  String getAction(){return action;}
  CharSequence getCharSequenceExtra(String key){return extra;}
}
class Activity extends Context {
  Intent intent; boolean finished,opened,started,refuse;
  Intent getIntent(){return intent;}
  java.io.File getFilesDir(){return new java.io.File(".");}
  void onCreate(Bundle state){}
  void finish(){finished=true;}
  void startActivity(Intent i){opened=i.target==MainActivity.class;}
  void startService(Intent i){throw new AssertionError();}
  void startForegroundService(Intent i){
    if(prefs.ids.isEmpty() || i.target!=DownloadService.class) throw new AssertionError();
    if(refuse) throw new IllegalStateException();
    started=true;
  }
  static void share(String text,boolean post,boolean refused){
    ShareActivity screen=new ShareActivity();
    screen.intent=new Intent(screen,ShareActivity.class).setAction(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT,text);
    screen.refuse=refused;
    screen.onCreate(null);
    if(!screen.finished || screen.opened==post || screen.started!=(post&&!refused)) throw new AssertionError(text);
  }
  public static void main(String[] args){
    share("Read this https://x.com/recs/status/123?t=tracking",true,false);
    share("https://mobile.twitter.com/i/web/status/456 https://x.com/a/status/123",true,false);
    share("https://x.com/user/status/789/photo/1",true,true);
    share("https://archiveofourown.org/works/10",false,false);
    share("https://x.com.other.example/user/status/999",false,false);
    if(!prefs.ids.toString().equals("[123, 456, 789]")) throw new AssertionError(prefs.ids);
  }
}`;
  const dir = mkdtempSync(join(tmpdir(), 'folio-share-'));
  try {
    writeFileSync(join(dir, 'ShareActivity.java'), java);
    writeFileSync(join(dir, 'archive.db'), '');
    const built = spawnSync('javac', ['ShareActivity.java'], {cwd:dir,encoding:'utf8'});
    assert.equal(built.status, 0, built.stderr);
    const run = spawnSync('java', ['-cp', dir, 'Activity'], {cwd:dir,encoding:'utf8'});
    assert.equal(run.status, 0, run.stderr);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

// Execute the real lifetime/ownership methods. Android rendering is not mocked
// into a claim about device scheduling; those checks still need a device.
test('closing and recreating a screen retains one runtime and queue; cold service needs no screen', t => {
  if (spawnSync('javac', ['-version']).error) { t.skip('JDK unavailable'); return; }
  const source = readFileSync(new URL('../android/src/org/fanfolio/FolioRuntime.java', import.meta.url), 'utf8');
  const method = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const methods = [
    method('    static FolioRuntime get(', '    private FolioRuntime('),
    method('    private void load()', '    void resized()'),
    method('    static void startWorker(', '    private void deliverCommand()'),
  ].join('\n').replaceAll('android.content.Context', 'Context');
  const java = `
import java.lang.ref.WeakReference;
import java.util.concurrent.atomic.AtomicReference;
public class FolioRuntime {
  static class DownloadDiagnostics { static void event(String event, Object... values) {} }
  static FolioRuntime instance;
  static int creates;
  final Context application;
  Context viewContext;
  WeakReference<MainActivity> activity=new WeakReference<>(null);
  final Root root=new Root(); final Web web=new Web();
  Object signInView; boolean loaded, opening, ready; int delivered, closed;
  final AtomicReference<String> pendingCommand=new AtomicReference<>();
  static final String ORIGIN="https://test";
  FolioRuntime(Context app){creates++; application=app; viewContext=new Context(app);}
  Context getApplicationContext(){return application;}
  void resized(){} void toPage(String js){}
  boolean isSignedIn(){return true;} void closeSignIn(boolean signed){signInView=null;}
  void acceptIntent(Intent intent){} void deliverCommand(){delivered++;}
  static class Intent {}
  static class Context {
    Context base; Context(Context value){base=value;}
    Context getApplicationContext(){return base==null?this:base.getApplicationContext();}
    void setBaseContext(Context value){base=value;}
  }
  static class MainActivity extends Context {
    MainActivity(Context app){super(app);}
    void setContentView(Root root){root.parent=new ViewGroup();}
  }
  static class Root { ViewGroup parent; Object getParent(){return parent;} }
  static class ViewGroup { void removeView(Root root){root.parent=null;} }
  static class Web { int loads; void loadUrl(String url){loads++;} }
  ${methods}
  static void check(boolean ok,String message){if(!ok)throw new AssertionError(message);}
  public static void main(String[] args){
    Context app=new Context(null); MainActivity first=new MainActivity(app);
    FolioRuntime runtime=get(first); runtime.attach(first,new Intent());
    check(runtime.application==app,"application owns runtime");
    runtime.detach(first);
    check(runtime.activity.get()==null && runtime.viewContext.base==app && runtime.root.parent==null,"destroyed Activity released");
    check(runtime.closed==0 && runtime.web.loads==1,"work survives screen destruction");
    startWorker(app,null);
    MainActivity second=new MainActivity(app); get(second).attach(second,new Intent());
    check(get(app)==runtime && creates==1 && runtime.web.loads==1,"one database/page/queue after reopening");
    runtime.detach(first);
    check(runtime.activity.get()==second && runtime.viewContext.base==second,"late old destruction cannot detach new window");
    runtime.detach(second);
    instance=null; startWorker(app,"__stopAll");
    check(instance.activity.get()==null && instance.loaded && instance.web.loads==1,"service cold start needs no Activity");
    check("__stopAll".equals(instance.pendingCommand.get()) && instance.delivered==0,"cold command waits for restored queue");
    instance.ready=true; startWorker(app,"__resumeAll");
    check(instance.delivered==1 && instance.web.loads==1,"ready worker accepts command without reload");
  }
}`;
  const dir=mkdtempSync(join(tmpdir(),'folio-runtime-test-'));
  try {
    writeFileSync(join(dir,'FolioRuntime.java'),java);
    const build=spawnSync('javac',[join(dir,'FolioRuntime.java')],{encoding:'utf8'});
    assert.equal(build.status,0,build.stderr);
    const run=spawnSync('java',['-cp',dir,'FolioRuntime'],{encoding:'utf8'});
    assert.equal(run.status,0,run.stderr);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('the page and the shell declare one content security policy, and it allows no foreign script', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
  const java = readFileSync(new URL('../android/src/org/fanfolio/FolioRuntime.java', import.meta.url), 'utf8');
  const inPage = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1];
  const inShell = /CONTENT_SECURITY_POLICY = "([^"]+)";/.exec(java)?.[1];
  assert.ok(inPage, 'index.html declares a policy');
  assert.equal(inShell, inPage);
  const policy = Object.fromEntries(inPage.split(';').map(d => d.trim().split(/\s+/)).map(([name, ...v]) => [name, v]));
  assert.deepEqual(policy['default-src'], ["'none'"]);
  assert.deepEqual(policy['script-src'], ["'self'"]);
  assert.deepEqual(policy['connect-src'], ["'self'"]);
  assert.deepEqual(policy['object-src'], ["'none'"]);
  // A reading face that is not bundled comes from Google Fonts: its stylesheet, then its files.
  assert.deepEqual(policy['style-src'], ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com']);
  assert.deepEqual(policy['font-src'], ["'self'", 'https://fonts.gstatic.com']);
  assert.deepEqual(policy['base-uri'], ["'none'"]);
  assert.match(java, /name\.endsWith\("\.html"\)\) h\.put\("Content-Security-Policy", CONTENT_SECURITY_POLICY\)/);
  // The policy must come before anything it governs.
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<link'));
  assert.equal(/<script(?![^>]*\bsrc=)/.test(html), false, 'no inline script');
  assert.equal(/\son[a-z]+="/.test(html), false, 'no inline handlers');
});

test('renderer loss replaces only the page and keeps an active library transfer intact', t => {
  if (spawnSync('javac', ['-version']).error) { t.skip('JDK unavailable'); return; }
  const source = readFileSync(new URL('../android/src/org/fanfolio/FolioRuntime.java', import.meta.url), 'utf8');
  const recover = source.slice(source.indexOf('    private boolean replacedWhileHidden;'), source.indexOf('    void saveReadingPlace('))
    .replace('android.os.SystemClock.elapsedRealtime()', 'clock')
    .replace('android.view.accessibility.AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED', '2048');
  const java = `
public class Recovery {
  static class MainActivity {}
  final MainActivity screen=new MainActivity();
  final java.lang.ref.WeakReference<MainActivity> activity=new java.lang.ref.WeakReference<>(screen);
  int layouts;
  void resized() { layouts++; }
  static class WebView {
    String url;
    boolean removed, destroyed;
    int redraws, notices;
    void invalidate() { redraws++; }
    void sendAccessibilityEvent(int event) { assert event==2048; notices++; }
    void loadUrl(String address) { if (destroyed) throw new AssertionError(); url = address; }
    void destroy() { if (!removed) throw new AssertionError(); destroyed = true; }
  }
  static class Root {
    boolean focused;
    boolean hasWindowFocus() { return focused; }
    void removeView(WebView view) { view.removed = true; }
  }
  static class Bridge {
    Bridge queryThread = this;
    boolean stopped;
    void shutdownNow() { stopped = true; }
  }
  static class Progress {
    Runnable reopen;
    void retry(String title, String message, Runnable action) { reopen = action; }
  }
  final String ORIGIN="https://test";
  boolean loaded=true, ready=true, pageTrusted=true, opening, waitingForPage;
  long lastRendererLoss, clock=50000;
  Object coverResult=new Object(), pageTimeout;
  Recovery ui=this, archiveRequests=this;
  Root root=new Root();
  WebView web=new WebView();
  Bridge bridge=new Bridge();
  Progress progress;
  void createReaderView(){ web=new WebView(); bridge=new Bridge(); }
  void showProgress(String title,String detail){ progress=new Progress(); }
  void waitForPage(){ waitingForPage=true; }
  void hideProgress(){ progress=null; waitingForPage=false; }
  void removeCallbacks(Object timeout){}
  void discard(){}
  ${recover}
  void run() {
    WebView old=web;
    Bridge previous=bridge;
    recoverRenderer(old,false);
    assert old.destroyed && previous.stopped && !ready && !pageTrusted && coverResult==null;
    assert waitingForPage && web.url.equals(ORIGIN+"/index.html");
    WebView replacement=web;
    windowVisible(new MainActivity());
    assert layouts==0;
    root.focused=true;
    windowVisible(screen);
    windowVisible(screen);
    assert layouts==1 && web.redraws==1 && web.notices==1;
    assert replacement==web && web.url.equals(ORIGIN+"/index.html");
    recoverRenderer(old,false);
    assert replacement==web;
    recoverRenderer(web,true);
    assert web.url==null && !waitingForPage && progress.reopen!=null;
    progress.reopen.run();
    assert progress==null && web.url.endsWith("?recovery=home");
    clock+=60000;
    Progress transfer=progress=new Progress();
    recoverRenderer(web,true);
    assert progress==transfer && !waitingForPage && web.url.endsWith("?recovery=home");
    opening=true; loaded=false;
    recoverRenderer(web,false);
    assert progress==transfer && web.url==null;
    windowVisible(screen);
    assert layouts==1 && web.redraws==0 && web.notices==0;
  }
  public static void main(String[] args){ new Recovery().run(); }
}`;
  const dir = mkdtempSync(join(tmpdir(), 'folio-renderer-'));
  try {
    writeFileSync(join(dir,'Recovery.java'),java);
    const build = spawnSync('javac',[join(dir,'Recovery.java')],{encoding:'utf8'});
    assert.equal(build.status,0,build.stderr);
    const run = spawnSync('java',['-ea','-cp',dir,'Recovery'],{encoding:'utf8'});
    assert.equal(run.status,0,run.stderr);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
