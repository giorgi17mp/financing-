const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto');const R=require('../reminder-core.js');
const backend=require('./mock-backend.cjs');
const state=()=>({data:[],base:{as_of:'2026-11-01',debit:0,credit:0,georgia:0},reminders:[{id:'bill',day:1,amount:50,currency:'USD',name:'Private bill'}],reminderPaid:{},settings:{reminderTrackingStart:'2026-11',notifications:{enabled:true,leadDays:[3,1,0],hour:9,timezone:'America/New_York'}}});
const backup=(s=state(),id='test-backup-001',at='2026-11-06T13:00:00Z')=>{const payload=JSON.stringify(s);return {format:'finance-v7',revision:1,backupId:id,at,payload,sha256:crypto.createHash('sha256').update(payload).digest('hex')};};
test('backend confirms Drive and Dropbox independently and retries idempotently',()=>{const b=backend(),x=backup();let r=b.post({backup:x});assert.equal(r.destinations.google.verified,true);assert.equal(r.destinations.dropbox.verified,true);assert.equal(b.files.size,1);assert.equal(b.dbfiles.size,1);r=b.post({backup:x});assert.equal(r.destinations.dropbox.verified,true);assert.equal(b.files.size,1);assert.equal(b.dbfiles.size,1);});
test('Dropbox failure or readback mismatch never loses or falsely confirms Drive copy',()=>{for(const opts of [{dbFail:true},{dbCorrupt:true},{dropbox:false}]){const b=backend(opts),r=b.post({backup:backup()});assert.equal(r.ok,true);assert.equal(r.destinations.google.verified,true);assert.equal(r.destinations.dropbox.verified,false);assert.equal(b.files.size,1);}});
test('wrong auth, tampering and conflicting ID cannot overwrite a saved backup',()=>{const b=backend();assert.equal(b.post({token:'wrong',backup:backup()}).ok,false);const x=backup();x.payload+=' ';assert.equal(b.post({backup:x}).ok,false);b.post({backup:backup()});const s=state();s.base.debit=99;const r=b.post({backup:backup(s)});assert.equal(r.ok,false);assert.equal(JSON.parse([...b.files.values()][0].text).payload,backup().payload);});
test('delayed older snapshot never becomes latest schedule',()=>{const b=backend();b.post({backup:backup(state(),'new-backup-001','2026-11-06T14:00:00Z')});const latest=b.map.get('FINANCE_LATEST_FILE');b.post({backup:backup(state(),'old-backup-001','2026-11-05T14:00:00Z')});assert.equal(b.map.get('FINANCE_LATEST_FILE'),latest);assert.equal(b.files.size,2);});
test('hourly alerts deduplicate accepted sends, omit private bill name and amount',()=>{const b=backend();b.map.set('FINANCE_DEVICES',JSON.stringify({phone:{token:'test-device-token'}}));b.post({backup:backup()});b.c.financeHourly();b.c.financeHourly();const sends=b.requests.filter(r=>r.url.includes('fcm.googleapis.com'));assert.equal(sends.length,1);const text=sends[0].options.payload;assert.ok(!text.includes('Private bill'));assert.ok(!text.includes('50'));});
test('paid or disabled notifications produce no push',()=>{for(const disabled of [true,false]){const b=backend(),s=state();b.map.set('FINANCE_DEVICES',JSON.stringify({phone:{token:'test-device-token'}}));if(disabled)s.settings.notifications.enabled=false;else s.reminderPaid['2026-11-bill']=true;b.post({backup:backup(s)});b.c.financeHourly();assert.equal(b.requests.filter(r=>r.url.includes('fcm.googleapis.com')).length,0);}});
test('server and UI calendar agree across rollover and clamped February dates',()=>{const b=backend(),s=state();s.reminders[0].day=31;s.settings.reminderTrackingStart='2026-01';for(const today of ['2026-01-30','2026-02-01','2026-02-27','2026-03-02']){const client=R.alerts(s,today).map(i=>[i.key,i.due,i.days]);const server=JSON.parse(JSON.stringify(b.c.alertItems_(s,today))).map(i=>[i.key,i.due,i.days]);assert.deepEqual(server,client);}});
test('device pairing is explicit, private, one-time and revocable',()=>{
 const b=backend(),first=backup();
 b.post({backup:first});
 assert.equal(b.post({action:'sync-read'}).enabled,false);
 assert.equal(b.post({action:'sync-pair-create',expectedId:'stale',expectedSha:first.sha256}).ok,false);
 const activation=b.post({action:'sync-pair-create',expectedId:first.backupId,expectedSha:first.sha256});
 assert.match(activation.code,/^[0-9a-f]{32}$/);
 assert.ok(!JSON.stringify([...b.map.values()]).includes(activation.code));
 assert.equal(b.post({action:'sync-read',token:'invalid'}).backup,undefined);
 const join=b.post({action:'sync-pair-claim',token:'',code:activation.code});
 assert.match(join.deviceToken,/^device-[0-9a-f]{64}$/);
 assert.equal(b.post({action:'sync-pair-claim',token:'',code:activation.code}).ok,false);
 assert.equal(b.post({action:'dropbox-connect',token:join.deviceToken}).error,'unauthorized');
 assert.equal(b.post({action:'sync-pair-create',token:join.deviceToken}).error,'unauthorized');
 assert.deepEqual(b.post({action:'sync-read',token:join.deviceToken}).backup,first);
 b.post({action:'sync-revoke-all'});
 assert.equal(b.post({action:'sync-read',token:join.deviceToken}).error,'unauthorized');
});
test('concurrent stale or legacy writes cannot move the shared Drive head',()=>{
 const b=backend(),first=backup();
 b.post({backup:first});
 b.post({action:'sync-pair-create',expectedId:first.backupId,expectedSha:first.sha256});
 const newState=state();newState.base.debit=42;
 const next=backup(newState,'test-backup-002','2026-11-05T13:00:00Z');
 const ahead=backup(state(),'test-backup-003','2026-12-05T13:00:00Z');
 const write=x=>b.post({action:'sync-write',expectedId:first.backupId,expectedSha:first.sha256,backup:x});
 assert.equal(write(next).destinations.dropbox.verified,true);
 assert.equal(write(next).backupId,next.backupId);
 assert.equal(write(ahead).retry,true);
 assert.equal(b.post({backup:ahead}).ok,false);
 assert.equal(b.files.size,3);
 assert.equal(b.dbfiles.size,2);
 const read=b.post({action:'sync-read',baseId:first.backupId});
 assert.deepEqual(read.backup,next);
 assert.deepEqual(read.base,first);
 const unchanged=b.post({action:'sync-read',knownId:next.backupId,knownSha:next.sha256});
 assert.equal(unchanged.backup,undefined);
 assert.equal(unchanged.destinations.dropbox.verified,true);
});

test('paired phones can read the verified Drive version during another backup',()=>{
 const b=backend(),first=backup();
 b.post({backup:first});
 const {code}=b.post({action:'sync-pair-create',expectedId:first.backupId,expectedSha:first.sha256});
 const {deviceToken}=b.post({action:'sync-pair-claim',token:'',code});
 b.c.LockService.getScriptLock=()=>({
  waitLock(){throw Error('writer still uploading to Dropbox');},
  hasLock:()=>false
 });
 const response=b.post({action:'sync-read',token:deviceToken});
 assert.deepEqual(response.backup,first);
 assert.equal(response.destinations.google.verified,true);
 assert.equal(b.post({action:'sync-read',token:'invalid'}).error,'unauthorized');
 assert.equal(b.post({action:'sync-write',token:deviceToken,backup:first}).ok,false);
});
