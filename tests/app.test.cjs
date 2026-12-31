const {test,afterEach}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');const {JSDOM}=require('jsdom');const {IDBFactory}=require('fake-indexeddb');const {webcrypto}=require('node:crypto');
const opened=[];afterEach(()=>{for(const w of opened.splice(0))w.close();});
const html=fs.readFileSync('index.html','utf8').replace(/<script src="[^"]+"><\/script>/g,'');
const sample=()=>({id:'test-1',date:'2026-09-01',type:'income',amount:10,gelAmount:0,desc:'Test',source:'Work',category:'Test'});
async function boot(legacy,configure){const d=new JSDOM(html,{url:'https://finance.test/',runScripts:'dangerously',beforeParse(w){Object.defineProperty(w,'crypto',{value:webcrypto});w.TextEncoder=TextEncoder;w.indexedDB=new IDBFactory();w.alert=msg=>w.lastAlert=msg;w.scrollTo=()=>{};w.confirm=()=>true;if(configure)configure(w);if(legacy!==undefined){w.localStorage.setItem('finance_final_data_v6',typeof legacy==='string'?legacy:JSON.stringify(legacy));w.localStorage.setItem('finance_final_reminders_v6','[]');}}});const w=d.window;opened.push(w);w.eval(fs.readFileSync('storage.js','utf8'));for(const file of ['reminder-core.js','app.js','sync-core.js','device-sync.js','experience.js']){const script=w.document.createElement('script');script.textContent=fs.readFileSync(file,'utf8');w.document.body.append(script);}for(let i=0;i<100&&!w.document.getElementById('storageBanner').textContent.includes('შენახულია')&&w.document.getElementById('setupGate').hidden;i++)await new Promise(r=>setTimeout(r,5));return {w,close:()=>w.close()};}
test('legacy migration preserves records, empty reminders, settings; never injects old bundled history',async()=>{const {w,close}=await boot([sample()]);assert.match(w.document.getElementById('storageBanner').textContent,/შენახულია/);const e=JSON.parse(w.localStorage.getItem('finance_v7_mirror'));const s=JSON.parse(e.payload);assert.equal(s.data[0].id,'test-1');assert.deepEqual(s.reminders,[]);assert.equal(w.localStorage.getItem('finance_final_data_v6'),JSON.stringify([sample()]));close();});
test('corrupt legacy data blocks writes and is never replaced',async()=>{const {w,close}=await boot('{bad');assert.equal(w.document.getElementById('setupGate').hidden,false);assert.equal(w.localStorage.getItem('finance_v7_mirror'),null);assert.equal(w.localStorage.getItem('finance_final_data_v6'),'{bad');close();});
test('backup export uses the verified visible snapshot and distinguishes its file from older versions',async()=>{
 const {w}=await boot([sample()]);
 const before=await w.checkedExport();
 await w.mutate('entry',s=>s.data.push({...sample(),id:'new-export-item'}));
 const after=await w.checkedExport();
 const envelope=JSON.parse(after.content);
 assert.notEqual(before.name,after.name);
 assert.ok(after.name.endsWith('-'+envelope.sha256.slice(0,12)+'.json'));
 assert.ok((await w.FinanceStorage.unpack(envelope)).data.some(entry=>entry.id==='new-export-item'));
 w.FinanceStorage.Store.prototype.read=async()=>JSON.parse(before.content);
 await assert.rejects(w.checkedExport(),/მონაცემები შეიცვალა/);
});
test('one-time recovery link pairs an unconnected phone and previews by reading only',async()=>{
 const backend=require('./mock-backend.cjs')(),storage=require('../storage.js');
 const {w}=await boot([sample()]);
 const old=JSON.parse(w.localStorage.getItem('finance_v7_mirror'));
 const state=await storage.unpack(old);
 state.data.push({...sample(),id:'newer-on-fold'});
 const newest=await storage.pack(state,2,'entry');
 assert.equal(backend.post({backup:newest}).ok,true);
 const {code}=backend.post({action:'sync-pair-create',expectedId:newest.backupId,expectedSha:newest.sha256});
 const link='#recover=FINANCE1:TESTDEPLOYMENTTEST:'+code;
 const actions=[];
 w.AbortSignal=AbortSignal;
 w.fetch=async(_,opts)=>({ok:true,json:async()=>{
  const body=JSON.parse(opts.body);actions.push(body.action);return backend.post(body);
 }});
 w.history.replaceState(null,'',link);
 await w.openRecoveryLink();
 assert.equal(w.location.hash,'');
 assert.match(w.document.getElementById('toolsContent').textContent,/ქლაუდის ასლი.*ამ ტელეფონის ასლი/s);
 assert.equal(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).backupId,old.backupId);
 assert.deepEqual(actions,['sync-pair-claim','sync-read']);
 const token=w.localStorage.getItem('finance_final_cloud_v6_token');
 w.history.replaceState(null,'',link);
 await w.openRecoveryLink();
 assert.equal(w.localStorage.getItem('finance_final_cloud_v6_token'),token);
 assert.deepEqual(actions,['sync-pair-claim','sync-read']);
});
test('empty phone shows connection errors and retries cloud recovery without uploading',async()=>{
 const backend=require('./mock-backend.cjs')();
 const url='https://script.google.com/macros/s/TESTDEPLOYMENTTEST/exec';
 const state={data:[sample()],reminders:[],reminderPaid:{},settings:{creditLimit:4300,creditTarget:30,reminderTrackingStart:'2026-09'},base:{debit:0,credit:0,georgia:0,as_of:'2026-01-01'},trash:[]};
 const token='T'.repeat(32),envelope=await require('../storage.js').pack(state,1,'test');
 await backend.post({token,backup:envelope});
 await backend.post({token,action:'sync-pair-create',expectedId:envelope.backupId,expectedSha:envelope.sha256});
 let reject=true;
 const posts=[];
 const {w}=await boot(undefined,phone=>{
  phone.AbortSignal=AbortSignal;
  phone.localStorage.setItem('finance_final_cloud_v6',url);
  phone.localStorage.setItem('finance_final_cloud_v6_token',token);
  phone.fetch=async(_,options)=>({ok:true,json:async()=>{
   if(options?.method!=='POST')return {protocol:3,deviceSync:1};
   const body=JSON.parse(options.body);posts.push(body.action);
   return reject?{ok:false,error:'unauthorized'}:backend.post(body);
  }});
 });
 const get=id=>w.document.getElementById(id);
 for(let i=0;i<100&&get('gateCloudRestore').disabled;i++)await new Promise(r=>setTimeout(r,5));
 assert.match(get('gateCloudStatus').textContent,/კავშირი აღარ მოქმედებს/);
 assert.equal(get('gateStartEmpty').hidden,true);
 assert.equal(w.localStorage.getItem('finance_v7_mirror'),null);
 reject=false;
 await w.restoreCloudFromGate();
 assert.equal(get('setupGate').hidden,true);
 assert.deepEqual(JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload),state);
 assert.deepEqual(posts,['sync-read','sync-read']);
});
test('an old file cannot replace the other phone, and local recovery verifies the latest cloud copy',async()=>{
 const backend=require('./mock-backend.cjs')();
 const fsStorage=require('../storage.js');
 const url='https://script.google.com/macros/s/TESTDEPLOYMENTTEST/exec';
 const cloudKey='finance_final_cloud_v6',token='T'.repeat(32);
 const {w}=await boot([sample()]);
 const saved=()=>JSON.parse(w.localStorage.getItem('finance_v7_mirror'));
 const older=saved();
 await w.mutate('entry',s=>s.data.push({...sample(),id:'latest-fold',amount:700}));
 const latest=saved();
 assert.ok(backend.post({backup:latest}).ok);
 assert.ok(backend.post({action:'sync-pair-create',expectedId:latest.backupId,expectedSha:latest.sha256}).ok);
 const posts=[];
 w.AbortSignal=AbortSignal;
 w.fetch=async(_,options)=>({ok:true,json:async()=>{
  if(options?.method!=='POST')return {protocol:3,deviceSync:1};
  const body=JSON.parse(options.body);posts.push(body.action);
  return backend.post(body);
 }});
 w.localStorage.setItem(cloudKey,url);w.localStorage.setItem(cloudKey+'_token',token);
 await w.syncCloud(true);
 const doc=w.document;
 await w.restoreBackup({target:{files:[{name:'older.json',size:100,text:async()=>JSON.stringify(older)}]}});
 assert.match(doc.getElementById('toolsContent').textContent,/older\.json.*დებიტი/s);
 await w.applyImport(true);
 await w.mutate('entry',s=>s.data.push({...sample(),id:'local-after-import'}));
 assert.equal(saved().syncReviewRequired,true);
 assert.equal(saved().syncBase,undefined);
 for(let i=0;i<100&&doc.getElementById('cloudRecoveryButton').disabled;i++)await new Promise(r=>setTimeout(r,5));
 await w.syncCloud(true);
 assert.equal(backend.post({action:'sync-read'}).head.backupId,latest.backupId);
 await w.openCloudRecovery();
 assert.match(doc.getElementById('toolsContent').textContent,/ქლაუდის ასლი.*ამ ტელეფონის ასლი/s);
 const newerState=await fsStorage.unpack(latest);
 newerState.data.push({...sample(),id:'next-fold',amount:500});
 const newer=await fsStorage.pack(newerState,latest.revision+1,'entry');
 assert.ok(backend.post({action:'sync-write',expectedId:latest.backupId,expectedSha:latest.sha256,backup:newer}).ok);
 await w.applySyncReview();
 assert.equal(saved().syncReviewRequired,true,'the user must see the newer cloud snapshot first');
 await w.applySyncReview();
 assert.deepEqual(JSON.parse(saved().payload),newerState);
 assert.equal(saved().syncReviewRequired,undefined);
 assert.ok(posts.length>3);
 assert.ok(posts.every(action=>action==='sync-read'));
});
test('save, delete, trash restore, undo and reloadable backups use one store',async()=>{const {w,close}=await boot([sample()]);w.openEntry();w.document.getElementById('entryDate').value='2026-10-01';w.document.getElementById('entryAmount').value='22.55';await w.saveEntry();let s=JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);assert.equal(s.data.length,2);assert.equal(w.document.getElementById('entryModal').style.display,'none');await w.deleteEntry('test-1');s=JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);assert.equal(s.data.length,1);assert.equal(s.trash.length,1);await w.restoreTrash(0);s=JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);assert.equal(s.data.length,2);await w.undoLast();s=JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);assert.equal(s.trash.length,1);assert.equal(s.data.length,1);close();});
test('save failure leaves editor and original data intact',async()=>{const {w,close}=await boot([sample()]);w.openEntry();w.document.getElementById('entryDate').value='2026-10-01';w.document.getElementById('entryAmount').value='50';w.FinanceStorage.Store.prototype.commit=async()=>{throw new DOMException('full','QuotaExceededError')};await w.saveEntry();const s=JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);assert.equal(s.data.length,1);assert.equal(w.document.getElementById('entryModal').style.display,'flex');assert.equal(w.document.getElementById('entryAmount').value,'50');assert.match(w.lastAlert,/საცავი სავსეა/);close();});
test('GEL reminders create GEL expenses once; status reset keeps ledger',async()=>{const {w,close}=await boot([sample()]);w.openReminderEditor();for(const [id,val]of [['reminderName','GEL bill'],['reminderDay','1'],['reminderAmount','30'],['reminderCurrency','GEL']])w.document.getElementById(id).value=val;await w.saveReminderEditor();let s=JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);const id=s.reminders[0].id;await w.markReminderPaid(id);await w.markReminderPaid(id);s=JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);assert.equal(s.data.length,2);assert.equal(s.data[1].type,'georgia_expense');await w.togglePaid(id);s=JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);assert.equal(s.data.length,2);assert.equal(Object.keys(s.reminderPaid).length,0);close();});
test('invalid new date rejected; historical bad date remains visible',async()=>{const bad={...sample(),date:'2026-02-31'};const {w,close}=await boot([bad]);assert.match(w.document.getElementById('overview').textContent,/1 ძველ ჩანაწერს/);w.openEntry();w.document.getElementById('entryDate').value='';w.document.getElementById('entryAmount').value='50';await w.saveEntry();assert.match(w.lastAlert,/სწორი თარიღი/);close();});
test('cloud never treats legacy or opaque responses as verified',async()=>{const {w,close}=await boot([sample()]);w.AbortSignal=AbortSignal;w.localStorage.setItem('finance_final_cloud_v6','https://script.google.com/macros/s/TEST/exec');w.localStorage.setItem('finance_final_cloud_v6_token','test-not-a-secret');let count=0;w.fetch=async()=>{count++;return {ok:true,json:async()=>({ok:true})}};await w.syncCloud(true);assert.equal(count,1);assert.equal(w.localStorage.getItem('finance_v7_cloud_ack'),null);assert.match(w.document.getElementById('protectionCards').textContent,/განახლება/);close();});
test('cloud ack must match backup ID and checksum',async()=>{
 const {w}=await boot([sample()],w=>{w.localStorage.setItem('finance_final_cloud_v6','https://script.google.com/macros/s/TEST/exec');w.localStorage.setItem('finance_v7_cloud_ack','previous-verified-id');});
 w.AbortSignal=AbortSignal;w.localStorage.setItem('finance_final_cloud_v6_token','test-not-a-secret');
 w.fetch=async(url,opts)=>({ok:true,json:async()=>opts?.method==='POST'?{ok:true,protocol:2,backupId:'wrong',sha256:'wrong'}:{protocol:2}});
 await w.syncCloud(true);
 assert.equal(w.localStorage.getItem('finance_v7_cloud_ack'),'previous-verified-id');
 w.fetch=async(url,opts)=>({ok:true,json:async()=>{if(opts?.method==='POST'){const e=JSON.parse(opts.body).backup;return {ok:true,protocol:2,backupId:e.backupId,sha256:e.sha256};}return {protocol:2};}});
 await w.syncCloud(true);
 assert.equal(w.localStorage.getItem('finance_v7_cloud_ack'),JSON.parse(w.localStorage.getItem('finance_v7_mirror')).backupId);
});
test('account shortcuts preselect expense and direct GEL income saves without changing debit',async()=>{const {w}=await boot([sample()]);const doc=w.document;w.openAccountEntry('debit');assert.equal(doc.getElementById('entryType').value,'debit_expense');w.openAccountEntry('credit');assert.equal(doc.getElementById('entryType').value,'credit_expense');w.openAccountEntry('georgia');w.setGeorgiaType('georgia_income',doc.getElementById('accountSwitch').lastElementChild);doc.getElementById('entryDate').value='2026-11-06';doc.getElementById('entryAmount').value='30';const before=w.currentBalances();await w.saveEntry();const after=w.currentBalances();assert.equal(after.debit,before.debit);assert.equal(after.credit,before.credit);assert.equal(after.georgia,before.georgia+30);w.showPage('reports');assert.equal(doc.getElementById('homePage').hidden,true);assert.equal(doc.getElementById('reportsPage').hidden,false);assert.equal(doc.getElementById('bottomNav'),null);w.openEntry();assert.equal(doc.getElementById('accountSwitch'),null);});
test('GEL account transfers preserve the total and round trip through the backup',async()=>{
 const {w}=await boot([sample()]);
 const doc=w.document;
 const before=w.currentBalances();
 assert.equal(before.deposit,0);
 doc.querySelector('.depositAccount').click();
 assert.equal(doc.getElementById('entryType').value,'georgia_deposit_add');
 doc.getElementById('entryAmount').value='500.25';
 await w.saveEntry();
 const after=w.currentBalances();
 assert.deepEqual({...after},{...before,georgia:before.georgia-500.25,deposit:500.25});
 assert.equal(doc.getElementById('mainDeposit').textContent,'₾500.25');
 assert.equal(doc.getElementById('mainGelTotal').textContent,w.money(before.georgia,'GEL'));
 assert.match(doc.getElementById('overview').textContent,/ანაბარზე გადავიდა ₾500.25/);
 const expense=doc.querySelector('#overview .summaryGrid .expense');
 assert.equal(expense.textContent,'$0.00');
 w.openAccountEntry('deposit');
 doc.querySelector('[data-entry-type="georgia_deposit_return"]').click();
 doc.getElementById('entryAmount').value='500.26';
 await w.saveEntry();
 assert.match(w.lastAlert,/ბალანსს აღემატება/);
 assert.equal(w.currentBalances().deposit,500.25);
 doc.getElementById('entryAmount').value='100.10';
 await w.saveEntry();
 assert.deepEqual({...w.currentBalances()},{...before,georgia:before.georgia-400.15,deposit:400.15});
 assert.equal(doc.getElementById('mainGelTotal').textContent,w.money(before.georgia,'GEL'));
 const backup=await w.checkedExport();
 const {w:other}=await boot(undefined);
 await other.restoreBackup({target:{files:[{name:backup.name,size:backup.content.length,text:async()=>backup.content}]}});
 await other.applyImport(true);
 assert.equal(other.document.getElementById('mainDeposit').textContent,'₾400.15');
 assert.deepEqual({...other.currentBalances()},{...w.currentBalances()});
});
test('opening balance edit preserves ledger and creates restorable version',async()=>{const {w}=await boot([sample()]);w.openReconcile();for(const [id,v]of [['baseDate','2026-10-31'],['baseDebit','1000'],['baseCredit','200'],['baseGeorgia','500']])w.document.getElementById(id).value=v;await w.saveBase();const s=JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);assert.equal(s.data.length,1);assert.deepEqual(s.base,{as_of:'2026-10-31',debit:1000,credit:200,georgia:500});assert.equal(w.currentBalances().debit,1000);await w.undoLast();const restored=JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);assert.equal(restored.data.length,1);assert.notDeepEqual(restored.base,s.base);});
test('compact bill details mark-only cannot duplicate an existing expense',async()=>{const {w}=await boot([sample()]);w.openReminderEditor();for(const [id,val]of [['reminderName','Test rent'],['reminderDay','1'],['reminderAmount','30'],['reminderCurrency','USD']])w.document.getElementById(id).value=val;await w.saveReminderEditor();const snapshot=()=>JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);const id=snapshot().reminders[0].id,month=w.todayStr().slice(0,7);w.openReminderDetails(id,month);w.document.getElementById('billAlreadyRecorded').checked=true;w.updateBillAction();assert.equal(w.document.getElementById('billAmount').disabled,true);await w.payReminderDetail(id,month);assert.equal(snapshot().data.length,1);assert.equal(snapshot().reminderPaid[month+'-'+id].manual,true);assert.doesNotMatch(w.document.getElementById('remFeatureNext').textContent,/გადახდილია/);w.openReminderManager('paid');assert.match(w.document.getElementById('reminderManager').textContent,/Test rent/);});
test('cloud save locks credentials while verifying and safely creates a first backup',async()=>{
 const {w}=await boot([sample()]);w.AbortSignal=AbortSignal;const d=w.document;
 d.getElementById('cloudUrl').value='https://script.google.com/macros/s/TEST/exec';
 d.getElementById('cloudToken').value='test-not-a-secret';
 let release;
 w.fetch=(url,opts)=>!opts?.method?new Promise(r=>release=()=>r({ok:true,json:async()=>({protocol:3,deviceSync:1})})):
 Promise.resolve({ok:true,json:async()=>{
  const body=JSON.parse(opts.body);
  if(body.action==='sync-read')return {ok:true,deviceSync:1,enabled:false,hasBackup:false};
  assert.equal(body.initialOnly,true);
  const e=body.backup;
  return {ok:true,protocol:3,backupId:e.backupId,sha256:e.sha256,destinations:{google:{verified:true},dropbox:{verified:true,sha256:e.sha256}}};
 }});
 const pending=w.saveCloudUrl();
 assert.equal(d.getElementById('saveCloudButton').disabled,true);
 assert.equal(d.getElementById('cloudToken').disabled,true);
 assert.match(d.getElementById('cloudInlineStatus').textContent,/დაელოდე/);
 release();
 await pending;
 assert.equal(d.getElementById('saveCloudButton').disabled,false);
 assert.equal(d.getElementById('cloudToken').disabled,false);
 assert.match(d.getElementById('cloudInlineStatus').textContent,/დადასტურებულია/);
 assert.match(d.getElementById('storageBanner').textContent,/3\/3/);
});
test('Dropbox setup rejects untrusted redirects and leaves the ledger untouched',async()=>{const {w}=await boot([sample()]);w.AbortSignal=AbortSignal;const before=w.localStorage.getItem('finance_v7_mirror');w.localStorage.setItem('finance_final_cloud_v6','https://script.google.com/macros/s/TEST/exec');w.localStorage.setItem('finance_final_cloud_v6_token','test-not-a-secret');w.fetch=async()=>({ok:true,json:async()=>({ok:true,authorizeUrl:'https://attacker.test/'})});await w.connectDropbox();assert.match(w.lastAlert,/უსაფრთხო მისამართი/);assert.equal(w.localStorage.getItem('finance_v7_mirror'),before);assert.equal(w.document.getElementById('connectDropboxButton').disabled,false);});


test('foreground checks receive new entries without a manual sync and defer dirty forms until close',async()=>{
 const backend=require('./mock-backend.cjs')();
 const url='https://script.google.com/macros/s/TESTDEPLOYMENTTEST/exec';
 const cloudKey='finance_final_cloud_v6';
 const ownerToken='T'.repeat(32);
 const ledger=w=>JSON.parse(JSON.parse(w.localStorage.getItem('finance_v7_mirror')).payload);
 const hasCloudEntry=id=>JSON.parse(backend.post({action:'sync-read'}).backup.payload).data.some(e=>e.id===id);
 const eventually=async(predicate,message)=>{
  for(let i=0;i<150;i++){
   if(predicate())return;
   await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.fail(message);
 };
 let lastPhoneRead;
 const mockFetch=(url,opts)=>({ok:true,json:async()=>opts?.method==='POST'?
  backend.post(JSON.parse(opts.body)):{protocol:3,deviceSync:1}});
 let failNextPhoneRead=false,retryCallback;
 const phoneFetch=(url,opts)=>{
  const body=opts?.body?JSON.parse(opts.body):null;
  if(body?.action==='sync-read'){
   if(failNextPhoneRead){failNextPhoneRead=false;throw new TypeError('temporary connection error');}
   const response=backend.post(body);
   lastPhoneRead={body,response};
   return {ok:true,json:async()=>response};
  }
  return mockFetch(url,opts);
 };

 const {w:old}=await boot([sample()]);
 const first=JSON.parse(old.localStorage.getItem('finance_v7_mirror'));
 backend.post({backup:first});
 const invite=backend.post({action:'sync-pair-create',expectedId:first.backupId,expectedSha:first.sha256});
 old.AbortSignal=AbortSignal;
 old.fetch=mockFetch;
 old.localStorage.setItem(cloudKey,url);
 old.localStorage.setItem(cloudKey+'_token',ownerToken);
 old.localStorage.setItem('finance_v7_cloud_ack',first.backupId);

 let visible=false,poll;
 const {w:phone}=await boot(undefined,w=>{
  w.AbortSignal=AbortSignal;
  w.fetch=phoneFetch;
  Object.defineProperty(w.document,'visibilityState',{get:()=>visible?'visible':'hidden'});
  const setTimeout=w.setTimeout.bind(w);
  w.setTimeout=(fn,ms,...args)=>{
   if(ms===4000){retryCallback=fn;return 0;}
   return setTimeout(fn,ms,...args);
  };
  const setInterval=w.setInterval.bind(w);
  w.setInterval=(fn,ms,...args)=>{
   if(ms===8000){poll=fn;return 0;}
   return setInterval(fn,ms,...args);
  };
 });
 phone.openSyncJoin();
 phone.document.getElementById('joinCode').value='FINANCE1:TESTDEPLOYMENTTEST:'+invite.code;
 await phone.joinDeviceSync();
 assert.deepEqual(ledger(phone),ledger(old));

 old.openSettings();
 await old.mutate('entry',s=>s.data.push({...sample(),id:'auto-sent'}));
 await eventually(()=>hasCloudEntry('auto-sent'),'committed change did not reach Drive automatically');

 phone.openSettings();
 assert.equal(phone.document.getElementById('financeUpdateLink').href,'https://finance.test/update.html');
 visible=true;
 failNextPhoneRead=true;
 phone.document.dispatchEvent(new phone.Event('visibilitychange'));
 await eventually(()=>!!retryCallback,'a failed automatic read did not schedule a retry');
 assert.equal(ledger(phone).data.length,1);
 let clockOffset=4500;
 phone.Date.now=()=>Date.now()+clockOffset;
 retryCallback();
 await eventually(()=>ledger(phone).data.some(e=>e.id==='auto-sent'),'the automatic retry did not pull while idle Settings is open');

 clockOffset+=8000;
 poll();
 await eventually(()=>lastPhoneRead?.body.knownId===backend.post({action:'sync-read'}).head.backupId,
  'a phone with a verified local copy did not send the shared version ID');
 assert.equal(lastPhoneRead.response.backup,undefined,'unchanged history should not be downloaded again');

 const limit=phone.document.getElementById('creditLimitInput');
 limit.value='4510';
 await old.mutate('entry',s=>s.data.push({...sample(),id:'deferred-pull'}));
 await eventually(()=>hasCloudEntry('deferred-pull'),'second edit did not sync automatically');
 clockOffset+=8000;
 poll();
 await eventually(()=>phone.document.getElementById('deviceSyncStatus').textContent.includes('დაასრულე ფორმის'),'visible polling did not check for changes');
 assert.equal(limit.value,'4510');
 assert.equal(ledger(phone).data.length,2);

 phone.closeModal('settingsModal');
 await eventually(()=>ledger(phone).data.length===3,'closing the dirty form did not resume syncing');
 assert.equal(ledger(phone).settings.creditLimit,4300);
});
test('new phone restores the cloud ledger then both devices sync offline edits and detect collisions',async()=>{
 const backend=require('./mock-backend.cjs')();
 const url='https://script.google.com/macros/s/TESTDEPLOYMENTTEST/exec';
 const cloudKey='finance_final_cloud_v6';
 const envelope=w=>JSON.parse(w.localStorage.getItem('finance_v7_mirror'));
 const ledger=w=>JSON.parse(envelope(w).payload);
 const requests=[];
 // This test manually orders reconnection after both offline edits. The
 // foreground test above exercises the actual timers and retry behavior.
 const freezeAutoSync=w=>{
  const setTimeout=w.setTimeout.bind(w);
  w.setTimeout=(fn,ms,...args)=>[0,200].includes(ms)?0:setTimeout(fn,ms,...args);
 };
 const mockFetch=(url,opts)=>({ok:true,json:async()=>{
  if(opts?.method!=='POST')return {protocol:3,deviceSync:1};
  const body=JSON.parse(opts.body);
  requests.push(body);
  return backend.post(body);
 }});
 const {w:old}=await boot([sample()],w=>{freezeAutoSync(w);w.localStorage.setItem(cloudKey,url);w.localStorage.setItem('finance_v7_cloud_ack','previous-backup');});
 old.AbortSignal=AbortSignal;
 old.fetch=mockFetch;
 old.localStorage.setItem(cloudKey+'_token','T'.repeat(32));
 old.openSettings();
 await old.openSyncInvite();
 const invite=old.document.getElementById('inviteCode').value;
 assert.match(invite,/^FINANCE1:/);
 assert.equal(backend.files.size,1);
 const {w:phone}=await boot(undefined,w=>{freezeAutoSync(w);w.AbortSignal=AbortSignal;w.fetch=mockFetch;});
 assert.equal(phone.document.getElementById('setupGate').hidden,false);
 const beforeJoin=requests.length;
 phone.openSyncJoin();
 phone.document.getElementById('joinCode').value=invite;
 await phone.joinDeviceSync();
 assert.equal(phone.document.getElementById('setupGate').hidden,true);
 assert.deepEqual(ledger(phone),ledger(old));
 assert.ok(phone.localStorage.getItem(cloudKey+'_token').startsWith('device-'));
 assert.ok(!requests.slice(beforeJoin).some(r=>r.backup),'new phone must read first, never upload an empty ledger');
 old.closeModal('toolsModal');
 old.closeModal('settingsModal');
 await old.mutate('entry',s=>s.data.push({...sample(),id:'old-entry'}));
 await phone.mutate('entry',s=>s.data.push({...sample(),id:'new-entry'}));
 await old.syncCloud(true);
 await phone.syncCloud(true);
 await old.syncCloud(true);
 assert.deepEqual(ledger(old).data.map(e=>e.id).sort(),['new-entry','old-entry','test-1']);
 assert.deepEqual(ledger(old),ledger(phone));
 await old.mutate('entry',s=>s.data.find(x=>x.id==='test-1').amount=15);
 await phone.mutate('entry',s=>s.data.find(x=>x.id==='test-1').amount=25);
 await old.syncCloud(true);
 await phone.syncCloud(true);
 assert.equal(ledger(phone).data.find(x=>x.id==='test-1').amount,25);
 assert.equal(ledger(old).data.find(x=>x.id==='test-1').amount,15);
 assert.equal(phone.document.getElementById('syncReviewButton').hidden,false);
 phone.reviewDeviceSync();
 phone.document.getElementById('syncChoice0').value='local';
 // The other phone edits again while the decision is visible.
 const beforeDecision=envelope(phone).backupId;
 await old.mutate('entry',s=>s.data.find(x=>x.id==='test-1').amount=35);
 await old.syncCloud(true);
 await phone.applySyncReview();
 assert.equal(envelope(phone).backupId,beforeDecision,'stale choice must not create a local version');
 assert.equal(phone.document.getElementById('syncChoice0').value,'');
 phone.document.getElementById('syncChoice0').value='local';
 await phone.applySyncReview();
 await old.syncCloud(true);
 assert.equal(ledger(old).data.find(x=>x.id==='test-1').amount,25);
 assert.deepEqual(ledger(old),ledger(phone));
 const beforeDeposit=old.currentBalances();
 phone.openAccountEntry('deposit');
 phone.document.getElementById('entryAmount').value='250.75';
 await phone.saveEntry();
 await phone.syncCloud(true);
 await old.syncCloud(true);
 assert.deepEqual(ledger(old),ledger(phone));
 assert.deepEqual({...old.currentBalances()},{...beforeDeposit,georgia:beforeDeposit.georgia-250.75,deposit:250.75});
 assert.equal(old.document.getElementById('mainDeposit').textContent,'₾250.75');
 assert.match(old.document.getElementById('storageBanner').textContent,/3\/3/);
});

test('failed Drive verification cannot advance sync ancestry',async()=>{
 const {w}=await boot([sample()]);
 const key='finance_device_sync_ack', e=JSON.parse(w.localStorage.getItem('finance_v7_mirror'));
 w.localStorage.setItem(key,'previous');
 assert.throws(()=>w.acknowledgeSync(e,e,{google:{verified:false}}));
 assert.equal(w.localStorage.getItem(key),'previous');
});
test('invalid Drive head with missing hashes is never trusted',async()=>{
 const {w}=await boot([sample()]);
 assert.throws(()=>w.verifiedSyncHead({deviceSync:1,enabled:true,head:{},destinations:{google:{verified:true}}}));
});
test('resize across cover, phone and unfolded widths preserves edits and ledger',async()=>{
 const {w}=await boot([sample()]);
 const original=w.localStorage.getItem('finance_v7_mirror');
 w.openSettings();
 const input=w.document.getElementById('creditLimitInput');
 input.value='7500';
 for(const width of [344,360,412,768,900,344]){
  w.innerWidth=width;
  w.dispatchEvent(new w.Event('resize'));
  assert.equal(w.document.getElementById('creditLimitInput').value,'7500');
  assert.equal(w.localStorage.getItem('finance_v7_mirror'),original);
 }
});
