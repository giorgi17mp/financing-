/* Synchronize the existing local ledger against the same private Drive backups. */
'use strict';
const SYNC_ACK='finance_device_sync_ack', URL_PATTERN=/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;
const PAIR_PATTERN=/^FINANCE1:([A-Za-z0-9_-]{10,200}):([a-f0-9]{32})$/;
const GOOGLE_ACK='finance_v7_cloud_ack', DROPBOX_ACK='finance_v8_dropbox_ack', DROPBOX_ERROR='finance_v8_dropbox_error';
let syncConnectionUrl=safeGet(CLOUD_KEY), syncStatus='', syncEnabled=false, syncReview=null;
const SYNC_POLL_MS=8000, SYNC_RETRY_MIN_MS=4000, SYNC_RETRY_MAX_MS=24000;
let syncTimer, syncTimerAt=0, syncLastCheck=0, syncDraftInvite=null, syncPhysicalBusy=false;
let syncDeferred=false, lastForegroundCheck=0;
let legacyConnectionProven=!!(syncConnectionUrl&&safeGet(GOOGLE_ACK));
const syncEndpointId=url=>url.split('/')[5];

function clearSyncAcknowledgements(){
 for(const key of [SYNC_ACK,GOOGLE_ACK,DROPBOX_ACK,DROPBOX_ERROR])localStorage.removeItem(key);
 legacyConnectionProven=false;
 syncEnabled=false;
 syncCapability=null;
 syncReview=null;
 syncDeferred=false;
 syncLastCheck=0;
}
async function cloudRequest(body,connection={}){
 const url=connection.url??safeGet(CLOUD_KEY),token=connection.token??safeGet(CLOUD_KEY+'_token');
 if(!URL_PATTERN.test(url)||(!token&&body.action!=='sync-pair-claim'))
  throw Error('ჯერ დააკავშირე ტელეფონი პარამეტრებიდან.');
 const res=await fetch(url,{
  method:'POST',credentials:'omit',headers:{'Content-Type':'text/plain;charset=utf-8'},
  body:JSON.stringify({...body,token}),signal:AbortSignal.timeout(45000)
 });
 if(!res.ok)throw Error('სერვერთან კავშირი ვერ შესრულდა');
 const out=await res.json();
 if(!out.ok)throw Error(out.error==='unauthorized'?'კავშირი აღარ მოქმედებს. ხელახლა დააკავშირე ტელეფონი.':out.error||'სერვერმა ოპერაცია ვერ დაადასტურა');
 return out;
}
function queueDeviceSync(delay=0){
 const due=Date.now()+delay;
 if(syncTimer!==undefined&&syncTimerAt<=due)return;
 clearTimeout(syncTimer);
 syncTimerAt=due;
 syncTimer=setTimeout(()=>{
  syncTimer=undefined;
  void syncCloud(false,true);
 },delay);
}
function checkSyncOnReturn(){
 if(document.visibilityState!=='visible'||Date.now()-lastForegroundCheck<750)return;
 lastForegroundCheck=Date.now();
 queueDeviceSync(0);
}
window.addEventListener('focus',checkSyncOnReturn);
window.addEventListener('pageshow',event=>{if(event.persisted)checkSyncOnReturn();});
document.addEventListener('visibilitychange',checkSyncOnReturn);
document.addEventListener('resume',checkSyncOnReturn);
window.addEventListener('online',()=>{
 backupRetryAt=0;
 backupFailures=0;
 if(document.visibilityState==='visible')queueDeviceSync(0);
});
setInterval(()=>{
 if(document.visibilityState!=='visible')return;
 // A supported server must recover promptly even if its first check failed.
 if(syncEnabled||syncCapability?.deviceSync===1||Date.now()-syncLastCheck>=60000)void syncCloud();
},SYNC_POLL_MS);
function ackCopies(local,sha,destinations){
 if(destinations?.google?.verified!==true||destinations.google.sha256!==sha)
  throw Error('Google Drive ასლი ვერ დადასტურდა');
 localStorage.setItem(GOOGLE_ACK,local.backupId);
 localStorage.setItem('finance_v7_cloud_at',new Date().toISOString());
 if(destinations.dropbox?.verified===true&&destinations.dropbox.sha256===sha){
  localStorage.setItem(DROPBOX_ACK,local.backupId);
  localStorage.removeItem(DROPBOX_ERROR);
 }else{
  localStorage.removeItem(DROPBOX_ACK);
  localStorage.setItem(DROPBOX_ERROR,destinations.dropbox?.error||'Dropbox-ის ასლი ჯერ შესამოწმებელია');
 }
 cloudMessage='Google Drive ასლი დადასტურებულია';
}
function acknowledgeSync(local,head,destinations){
 ackCopies(local,head.sha256,destinations);
 localStorage.setItem(SYNC_ACK,JSON.stringify({url:syncConnectionUrl,id:head.backupId,sha:head.sha256,revision:local.revision}));
 syncStatus='სინქრონიზებულია · '+data.length+' ჩანაწერი';
 backupRetryAt=0;
 backupFailures=0;
 syncDeferred=false;
 syncReview=null;
}
function readSyncAck(){
 try{
  const ack=JSON.parse(safeGet(SYNC_ACK));
  return ack?.url===syncConnectionUrl?ack:null;
 }catch{return null;}
}
async function findSyncBase(local,ack){
 if(!local)return null;
 const saved=local.syncBase;
 if(ack&&ack.revision<=local.revision&&ack.revision>=(saved?.revision||0))
  return {id:ack.id,sha:ack.sha};
 if(saved)return {id:saved.id,sha:saved.sha};
 const legacy=safeGet(GOOGLE_ACK);
 if(!legacy)return null;
 const row=legacy===local.backupId?local:(await store.history()).find(e=>e.backupId===legacy);
 return row?{id:row.backupId,sha:row.sha256}:null;
}
function unchangedLocal(snapshot){return !saving&&store.current?.backupId===snapshot?.backupId;}
function verifiedSyncHead(response){
 if(response.deviceSync!==1||!response.enabled||!response.head)throw Error('ქლაუდის სინქრონიზებული ასლი ვერ მოიძებნა.');
 const {head,destinations}=response;
 if(typeof head.backupId!=='string'||!head.backupId.trim()||
    typeof head.sha256!=='string'||!/^[a-f0-9]{64}$/i.test(head.sha256))
  throw Error('ქლაუდის ასლის მონაცემები არასრულია.');
 if(destinations?.google?.verified!==true||destinations.google.sha256!==head.sha256)
  throw Error('Google Drive ასლი ვერ დადასტურდა');
 return head;
}
async function verifiedSyncState(response,head){
 if(response.backup?.backupId!==head.backupId||response.backup.sha256!==head.sha256)
  throw Error('ქლაუდის ასლი ვერ დადასტურდა');
 return F.unpack(response.backup);
}
function hasOpenSyncEditor(){
 const shown=Array.from(document.querySelectorAll('.modal')).filter(modal=>modal.style.display==='flex');
 return shown.some(modal=>{
  if(modal.id==='settingsModal'){
   return $('creditLimitInput').value!==String(settings.creditLimit)||
    $('creditTargetInput').value!==String(settings.creditTarget);
  }
  return modal.id!=='reminderManagerModal';
 });
}
function deferIncomingSync(){
 syncDeferred=hasOpenSyncEditor();
 if(syncDeferred)syncStatus='ქლაუდში ახალი ცვლილებებია. დაასრულე ფორმის შევსება და აპი მათ ავტომატურად ჩამოტვირთავს.';
 return syncDeferred;
}
function resumeDeferredSync(){
 if(syncDeferred&&!hasOpenSyncEditor())queueDeviceSync(0);
}

async function savePulledState(state,head,reason){
 saving=true;
 const wasInert=document.body.inert;
 document.body.inert=true;
 try{
  const saved=await store.commit(state,reason,{id:head.backupId,sha:head.sha256});
  adopt(saved);
  ready=true;
  $('setupGate').hidden=true;
  $('creditLimitInput').value=settings.creditLimit;
  $('creditTargetInput').value=settings.creditTarget;
  render();
  void store.prune().catch(()=>{});
  return store.current;
 }finally{document.body.inert=wasInert;saving=false;}
}
async function legacyCloudBackup(info,local,force,initialOnly=false){
 if(F.needsSyncReview(local)){
  syncStatus='შემოტანილი ასლის გასაგზავნად ჯერ საჭიროა სინქრონიზებული ისტორიის შემოწმება.';
  return;
 }
 if(!local||!ready||(!legacyConnectionProven&&!initialOnly)){
  syncStatus='ძველ ტელეფონზე აირჩიე „სხვა ტელეფონის დამატება“.';
  return;
 }
 syncStatus=info.deviceSync===1?'სხვა ტელეფონის დასაკავშირებლად შექმენი კოდი.':'სინქრონიზაციისთვის Google-ის სკრიპტის განახლებაა საჭირო.';
 const p=protectionState();
 if(!force&&p.google&&(p.dropbox||info.protocol===2))return;
 const ack=await cloudRequest({backup:local,...(initialOnly?{initialOnly:true}:{})});
 if(![2,3].includes(ack.protocol)||ack.backupId!==local.backupId||ack.sha256!==local.sha256)
  throw Error('ასლის ID ან საკონტროლო ჯამი არ ემთხვევა');
 const destinations=ack.protocol===2?{google:{verified:true,sha256:local.sha256}}:ack.destinations;
 // v3 from before device sync confirms Drive by the top-level checksum.
 if(destinations?.google?.verified&&destinations.google.sha256==null)
  destinations.google.sha256=ack.sha256;
 ackCopies(local,local.sha256,destinations);
 legacyConnectionProven=true;
 backupFailures=0;
 backupRetryAt=0;
 if(!destinations.dropbox?.verified)backupRetryAt=Date.now()+60000;
}

async function syncCloud(force=false,urgent=false,manualSetup=false){
 if(!store?.db||(!ready&&!initialSyncAllowed))return;
 if(syncReview&&$('toolsModal').style.display==='flex')return;
 if(cloudBusy||saving){if(urgent)queueDeviceSync(750);return;}
 if(!safeGet(CLOUD_KEY)||!safeGet(CLOUD_KEY+'_token'))return;
 if(!navigator.onLine){syncStatus='ინტერნეტის დაბრუნებას ელოდება';updateBackupStatus();return;}
 if(!force&&Date.now()<backupRetryAt){
  if(urgent&&document.visibilityState==='visible')queueDeviceSync(backupRetryAt-Date.now());
  return;
 }
 if(!force&&!urgent&&Date.now()-syncLastCheck<1000)return;
 cloudBusy=true;
 syncLastCheck=Date.now();
 updateBackupStatus();
 try{
  const local=store.current;
  const reviewRequired=F.needsSyncReview(local);
  // Probe older deployments once per page so they can continue backup-only operation.
  if(!syncCapability){
   const response=await fetch(safeGet(CLOUD_KEY),{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(15000)});
   if(!response.ok)throw Error('კავშირი ვერ დადასტურდა');
   const info=await response.json();
   if(![2,3].includes(info.protocol))throw Error('საჭიროა სკრიპტის განახლება');
   syncCapability=info;
  }
  if(syncCapability.deviceSync!==1){await legacyCloudBackup(syncCapability,local,force);return;}
  const ack=readSyncAck();
  const ancestor=reviewRequired?null:await findSyncBase(local,ack);
  // A pulled snapshot gets a local ID. Check the shared ID when the payload
  // is already verified against it, so an idle phone need not download it again.
  const hasSharedCopy=!force&&local&&ack?.revision===local.revision&&
   ack.sha===local.sha256&&safeGet(GOOGLE_ACK)===local.backupId;
  const knownId=reviewRequired?undefined:hasSharedCopy?ack.id:local?.backupId;
  const knownSha=reviewRequired?undefined:local?.sha256;
  const response=await cloudRequest({action:'sync-read',knownId,knownSha,baseId:ancestor?.id});
  if(response.deviceSync!==1)throw Error('სინქრონიზაციის პასუხი ვერ დადასტურდა');
  syncEnabled=response.enabled===true;
  if(!syncEnabled){await legacyCloudBackup(syncCapability,local,force,manualSetup&&response.hasBackup===false&&!legacyConnectionProven);return;}
  if(!unchangedLocal(local)){queueDeviceSync();return;}
  const head=verifiedSyncHead(response);
  if(head.backupId===knownId&&head.sha256===knownSha){
   // Retry the third copy on request; routine reads do not create any files.
   if(force&&!response.destinations?.dropbox?.verified)await sendSync(local,head);
   else acknowledgeSync(local,head,response.destinations);
   return;
  }
  const remote=await verifiedSyncState(response,head);
  backupRetryAt=0;
  backupFailures=0;
  if(!unchangedLocal(local)){queueDeviceSync();return;}
  const fresh=!local||(local.reason==='initialize'&&!committed?.data.length&&!committed?.trash?.length);
  const same=local&&FinanceSync.equal(committed,remote);
  if(same){
   if(reviewRequired){
    if(deferIncomingSync())return;
    acknowledgeSync(await savePulledState(remote,head,'sync-resolution'),head,response.destinations);
   }else if(force&&!response.destinations?.dropbox?.verified)await sendSync(response.backup,head,local);
   else acknowledgeSync(local,head,response.destinations);
   return;
  }
  if(fresh&&!reviewRequired){
   if(deferIncomingSync())return;
   acknowledgeSync(await savePulledState(remote,head,'sync-import'),head,response.destinations);
   return;
  }
  let baseBackup;
  if(ancestor?.id===head.backupId)baseBackup=response.backup;
  else if(ancestor?.id===knownId)baseBackup=local;
  else baseBackup=response.base;
  const verifiedBase=baseBackup&&ancestor?.sha&&baseBackup.sha256===ancestor.sha&&
   (baseBackup.backupId===ancestor.id||(hasSharedCopy&&baseBackup===local&&ancestor.id===knownId));
  const base=verifiedBase?await F.unpack(baseBackup):null;
  if(!unchangedLocal(local)){queueDeviceSync();return;}
  if(!base){
   syncReview={kind:'restore',local,head,remote,destinations:response.destinations};
   syncStatus='ქლაუდის ასლი მზადაა სანახავად. ამ ტელეფონის ჩანაწერები შენარჩუნებულია.';
   return;
  }
  // Uploading a committed edit does not touch the currently open form.
  if(FinanceSync.equal(base,remote)){await sendSync(local,head);return;}
  if(deferIncomingSync())return;
  if(FinanceSync.equal(base,committed)){
   acknowledgeSync(await savePulledState(remote,head,'sync-pull'),head,response.destinations);
   return;
  }
  const merged=FinanceSync.merge(base,committed,remote);
  if(merged.conflicts.length){
   syncReview={kind:'merge',local,head,remote,base,conflicts:merged.conflicts,destinations:response.destinations};
   syncStatus='ზოგი ჩანაწერი ან პარამეტრი ორივე ტელეფონზე შეიცვალა. გადაამოწმე განსხვავებები.';
   return;
  }
  const next=await savePulledState(merged.state,head,'sync-merge');
  if(FinanceSync.equal(merged.state,remote))acknowledgeSync(next,head,response.destinations);
  else await sendSync(next,head);
 }catch(e){
  syncStatus=errorMessage(e);
  cloudMessage=syncStatus;
  const retryDelay=Math.min(SYNC_RETRY_MAX_MS,SYNC_RETRY_MIN_MS*2**backupFailures++);
  backupRetryAt=Date.now()+retryDelay;
  if(document.visibilityState==='visible'&&navigator.onLine)queueDeviceSync(retryDelay);
 }finally{
  cloudBusy=false;
  updateBackupStatus();
 }
}
let syncCapability=null,initialSyncAllowed=false;

async function sendSync(backup,head,local=backup){
 syncStatus='ცვლილებები იგზავნება…';
 const ack=await cloudRequest({action:'sync-write',expectedId:head.backupId,expectedSha:head.sha256,backup});
 if(ack.deviceSync!==1)throw Error('სინქრონიზაციის პასუხი ვერ დადასტურდა');
 if(ack.retry){syncStatus='სხვა ტელეფონზე ჩაიწერა ცვლილება. ვამოწმებთ თავიდან…';queueDeviceSync();return;}
 if(ack.backupId!==backup.backupId||ack.sha256!==backup.sha256)throw Error('სერვერის ასლი არ ემთხვევა');
 backupFailures=0;
 backupRetryAt=0;
 acknowledgeSync(local,ack,ack.destinations);
 if(!unchangedLocal(local)){syncStatus='ახალი ცვლილება გადასაგზავნია';queueDeviceSync();}
}

function updateDeviceSyncControls(){
 const configured=!!(safeGet(CLOUD_KEY)&&safeGet(CLOUD_KEY+'_token'));
 const gate=$('gateCloudStatus');
 if(gate){
  gate.textContent=cloudBusy?'ქლაუდის ასლი მოწმდება…':configured?syncStatus||'შეგიძლია შეამოწმო ქლაუდში შენახული ასლი.':'ქლაუდიდან აღსადგენად დააკავშირე არსებული ანგარიში ან შემოიტანე JSON ასლი.';
  $('gateCloudRestore').disabled=cloudBusy;
  $('gateStartEmpty').hidden=configured;
 }
 const note=$('deviceSyncStatus');
 if(!note)return;
 note.textContent=cloudBusy?'მოწმდება…':syncStatus||(F.needsSyncReview(store?.current)?
  'ფაილიდან აღდგენილი ისტორია ამ ტელეფონშია. ქლაუდთან შეერთებისას ჯერ მოხდება ასლების შედარება.':configured?
  'აქ შეგიძლია მეორე ტელეფონის დამატება.':'ძველ ტელეფონზე შექმენი კოდი და აქ შეიყვანე.');
 $('syncNowButton').disabled=cloudBusy||!configured;
 $('cloudRecoveryButton').disabled=cloudBusy||saving||!ready;
 $('invitePhoneButton').hidden=!ready||!configured||safeGet(CLOUD_KEY+'_token').startsWith('device-');
 $('invitePhoneButton').disabled=cloudBusy||syncPhysicalBusy;
 $('joinPhoneButton').hidden=configured&&ready&&syncEnabled;
 $('joinPhoneButton').disabled=syncPhysicalBusy||cloudBusy;
 $('revokePhonesButton').hidden=!configured||safeGet(CLOUD_KEY+'_token').startsWith('device-');
 $('syncReviewButton').hidden=!syncReview;
 $('syncReviewButton').disabled=cloudBusy||saving;
}

async function openSyncInvite(){
 if(syncPhysicalBusy||cloudBusy)return;
 const token=safeGet(CLOUD_KEY+'_token'),url=safeGet(CLOUD_KEY);
 if(!ready||!URL_PATTERN.test(url)||!token||token.startsWith('device-'))return;
 syncPhysicalBusy=true;
 syncDraftInvite=null;
 try{
  updateDeviceSyncControls();
  // The server checks the exact snapshot again under its lock before issuing a code.
  await syncCloud(true);
  if(!store.current||!protectionState().google)throw Error(syncStatus||'ჯერ გადაამოწმე Google Drive-ის ასლი');
  const current=store.current;
  if(syncCapability?.deviceSync!==1)throw Error('სინქრონიზაციისთვის Google-ის სკრიპტის განახლებაა საჭირო.');
  let head;
  try{head=JSON.parse(safeGet(SYNC_ACK));}catch{}
  const expectedId=syncEnabled&&head?.revision===current.revision?head.id:current.backupId;
  const expectedSha=syncEnabled&&head?.revision===current.revision?head.sha:current.sha256;
  const invite=await cloudRequest({action:'sync-pair-create',expectedId,expectedSha});
  if(invite.deviceSync!==1||!/^[a-f0-9]{32}$/.test(invite.code))throw Error('კოდი ვერ დადასტურდა');
  syncDraftInvite='FINANCE1:'+syncEndpointId(url)+':'+invite.code;
  let code=syncDraftInvite;
  setTimeout(()=>{if(syncDraftInvite===code){syncDraftInvite=null;if($('inviteCode'))$('inviteCode').value='';}},600000);
  tool('სხვა ტელეფონის დამატება',`
   <p>კოდი 10 წუთით მოქმედებს და ერთხელ გამოიყენება. გააზიარე მხოლოდ შენს ახალ ტელეფონზე.</p>
   <div class="form"><label>დაკავშირების კოდი<textarea id="inviteCode" rows="3" readonly></textarea></label></div>
   <div class="inlineButtons"><button class="pill" onclick="shareSyncInvite()">კოდის გაზიარება</button>
   <button class="pill" onclick="copySyncInvite()">კოპირება</button></div>
   <p class="hint">ახალ ტელეფონზე Finance-ში დააჭირე „ძველი ტელეფონის დაკავშირება“ და ჩასვი კოდი.</p>`);
  $('inviteCode').value=code;
  syncStatus='სინქრონიზაცია ჩართულია. დააკავშირე ახალი ტელეფონი კოდით.';
  queueDeviceSync(200);
 }catch(e){
  tool('სხვა ტელეფონის დამატება','<p role="alert">'+esc(errorMessage(e))+'</p>');
 }finally{
  syncPhysicalBusy=false;
  updateBackupStatus();
 }
}
async function shareSyncInvite(){
 if(!syncDraftInvite)return toast('კოდის ვადა ამოიწურა');
 try{
  if(!navigator.share){await copySyncInvite();return;}
  await navigator.share({text:syncDraftInvite});
 }catch(e){if(e.name!=='AbortError')await copySyncInvite();}
}
async function copySyncInvite(){
 if(!syncDraftInvite)return toast('კოდის ვადა ამოიწურა');
 try{await navigator.clipboard.writeText(syncDraftInvite);toast('კოდი დაკოპირდა');}
 catch{$('inviteCode').select();}
}
function openSyncJoin(recoveryCode){
 if(syncPhysicalBusy)return;
 tool(recoveryCode?'ამ ტელეფონის ქლაუდთან დაკავშირება':'ძველი ტელეფონის დაკავშირება',`
  <p>${recoveryCode?'ერთჯერადი ბმულით მიიღებ ქლაუდში დადასტურებულ ისტორიას.':'ძველ ტელეფონზე გახსენი პარამეტრები და აირჩიე „სხვა ტელეფონის დამატება“. ჩასვი იქ შექმნილი კოდი.'}</p>
  <div class="form"><label ${recoveryCode?'hidden':''}>დაკავშირების კოდი<textarea id="joinCode" rows="3"
      autocapitalize="off" autocomplete="off" spellcheck="false"></textarea></label>
    <button id="joinSyncAction" class="save" onclick="joinDeviceSync(${!!recoveryCode})">დაკავშირება და მონაცემების მიღება</button>
  </div><p id="joinSyncStatus" role="status" aria-live="polite"></p>`);
 if(recoveryCode)$('joinCode').value=recoveryCode;
}
async function openRecoveryLink(){
 const code=location.hash.slice('#recover='.length);
 if(!location.hash.startsWith('#recover=')||!PAIR_PATTERN.test(code))return;
 history.replaceState(history.state,'',location.pathname+location.search);
 if(safeGet(CLOUD_KEY)||safeGet(CLOUD_KEY+'_token')){
  tool('ეს მოწყობილობა უკვე დაკავშირებულია','<p>გახსენი აღდგენის ბმული იმ ტელეფონზე და ბრაუზერში, სადაც ქლაუდის კავშირი გაქრა.</p>');
  return;
 }
 openSyncJoin(code);
 await joinDeviceSync(true);
}
async function joinDeviceSync(recoveryLink=false){
 if(syncPhysicalBusy||cloudBusy||saving)return;
 const note=$('joinSyncStatus'),button=$('joinSyncAction');
 const match=PAIR_PATTERN.exec($('joinCode').value.trim());
 if(!match){note.textContent='ჩასვი სრული კოდი ძველი ტელეფონიდან.';return;}
 if(!store?.db||(!ready&&!initialSyncAllowed)){note.textContent='ამ ტელეფონის საცავს ჯერ შემოწმება სჭირდება.';return;}
 const url='https://script.google.com/macros/s/'+match[1]+'/exec';
 syncPhysicalBusy=true;
 button.disabled=true;
 note.textContent='კავშირი მოწმდება…';
 try{
  const result=await cloudRequest({action:'sync-pair-claim',code:match[2]},{url,token:''});
  if(result.deviceSync!==1||!/^device-[a-f0-9]{64}$/.test(result.deviceToken))
   throw Error('დაკავშირება ვერ დადასტურდა');
  clearSyncAcknowledgements();
  localStorage.setItem(CLOUD_KEY,url);
  localStorage.setItem(CLOUD_KEY+'_token',result.deviceToken);
  syncConnectionUrl=url;
  syncCapability={protocol:3,deviceSync:1};
  backupRetryAt=0;
  if($('joinCode'))$('joinCode').value='';
  closeModal('toolsModal');
  if(recoveryLink&&ready){await openCloudRecovery();return;}
  await syncCloud(true);
  if(syncReview){reviewDeviceSync();return;}
  if(ready&&protectionState().google){
   closeModal('settingsModal');
   toast(syncStatus);
  }else {
   openSettings();
   $('deviceSyncStatus').scrollIntoView?.({block:'center'});
  }
 }catch(e){note.textContent=errorMessage(e);}
 finally{syncPhysicalBusy=false;button.disabled=false;updateBackupStatus();}
}
function syncConflictLabel(item){
 const row=item.local?.active||item.cloud?.active||item.local?.deleted?.entry||item.cloud?.deleted?.entry;
 if(item.group==='entry')return row?.desc||row?.date||'ჩანაწერი';
 if(item.group==='reminder')return item.local?.name||item.cloud?.name||'რემაინდერი';
 if(item.group==='paid')return 'გადახდის სტატუსი · '+item.key.slice(0,7);
 if(item.group==='base')return 'საწყისი ბალანსები';
 return ({creditLimit:'საკრედიტო ლიმიტი',creditTarget:'საკრედიტო მიზანი',budgets:'ბიუჯეტი',
  notifications:'შეტყობინებები',reminderTrackingStart:'რემაინდერების საწყისი თვე'})[item.key]||'პარამეტრი';
}
function syncConflictValue(item,value){
 if(value===undefined)return 'ამოღებულია';
 if(item.group==='entry'){
  const row=value.active;
  if(!row)return 'წაშლილებშია';
  return [row.date,row.desc,money(row.amount,row.type.startsWith('georgia_')?'GEL':'USD')].filter(Boolean).join(' · ');
 }
 if(item.group==='reminder')return value.name+' · '+value.day+' რიცხვი'+(value.amount?(' · '+money(value.amount,value.currency)):'');
 if(item.group==='paid'){
  const state=value===item.local?committed:syncReview.remote;
  const row=state.data.find(e=>e.id===value?.entryId);
  return row?'გადახდილია · '+money(row.amount,row.type.startsWith('georgia_')?'GEL':'USD')+' · '+row.date:'გადახდილად მონიშნულია';
 }
 if(item.group==='base')return value.as_of+' · '+money(value.debit)+' / '+money(value.credit)+' / '+money(value.georgia,'GEL')+' · ანაბარი '+money(value.deposit??0,'GEL');
 return typeof value==='object'?JSON.stringify(value):String(value);
}
function reviewDeviceSync(){
 const review=syncReview;
 if(!review)return;
 if(review.kind==='restore'){
  tool('ქლაუდის ასლის ნახვა',`<h3>ქლაუდის ასლი</h3>${snapshotPreview(review.remote,review.head)}
   <h3>ამ ტელეფონის ასლი</h3>${snapshotPreview(committed,review.local)}
   <p>აღდგენა მხოლოდ ამ ტელეფონზე ჩაიწერება. მისი წინა ვერსია ისტორიაში დარჩება.</p>
   <div class="actions"><button class="save" onclick="applySyncReview()">ამ ტელეფონზე აღდგენა</button></div>`);
  return;
 }
 tool('ორივე ტელეფონზე შეცვლილია',`
  <p>აირჩიე რომელი ვარიანტი გამოიყენო თითოეული განსხვავებისთვის. დანარჩენი ცვლილებები გაერთიანდება.</p>
  <div class="form">${review.conflicts.map((item,index)=>`
   <label>${esc(syncConflictLabel(item))}<select id="syncChoice${index}">
    <option value="">აირჩიე</option>
    <option value="local">ამ ტელეფონში · ${esc(syncConflictValue(item,item.local))}</option>
    <option value="cloud">ქლაუდში · ${esc(syncConflictValue(item,item.cloud))}</option>
   </select></label>`).join('')}</div>
  <p id="syncReviewStatus" role="status"></p>
  <div class="actions"><button class="save" onclick="applySyncReview()">არჩევანის შენახვა</button></div>`);
}
async function openCloudRecovery(){
 if(!ready||cloudBusy||saving)return;
 if(!safeGet(CLOUD_KEY)||!safeGet(CLOUD_KEY+'_token')){restoreCloudFromGate();return;}
 cloudBusy=true;
 updateBackupStatus();
 try{
  const local=store.current;
  const response=await cloudRequest({action:'sync-read'}),head=verifiedSyncHead(response);
  const remote=await verifiedSyncState(response,head);
  if(!unchangedLocal(local))throw Error('ამ ტელეფონში მონაცემები შეიცვალა. თავიდან შეამოწმე ქლაუდის ასლი.');
  syncReview={kind:'restore',local,head,remote};
  reviewDeviceSync();
 }catch(e){fail(e);}finally{cloudBusy=false;updateBackupStatus();}
}
async function applySyncReview(){
 const review=syncReview;
 if(!review||cloudBusy||saving)return;
 if(review.kind==='restore'){
  if(!unchangedLocal(review.local)){closeModal('toolsModal');await openCloudRecovery();return;}
  if(!confirm('ქლაუდის ისტორია აღდგეს ამ ტელეფონზე? მიმდინარე ვერსია ისტორიაში დარჩება.'))return;
  cloudBusy=true;
  updateBackupStatus();
  try{
   const response=await cloudRequest({action:'sync-read',knownId:review.head.backupId,knownSha:review.head.sha256});
   const head=verifiedSyncHead(response);
   if(head.backupId!==review.head.backupId||head.sha256!==review.head.sha256){
    const remote=await verifiedSyncState(response,head);
    syncReview={kind:'restore',local:store.current,head,remote};
    reviewDeviceSync();
    return;
   }
   if(!unchangedLocal(review.local))throw Error('ამ ტელეფონში მონაცემები შეიცვალა. თავიდან შეამოწმე ქლაუდის ასლი.');
   acknowledgeSync(await savePulledState(review.remote,head,'sync-resolution'),head,response.destinations);
   closeModal('toolsModal');
  }catch(e){fail(e);}finally{cloudBusy=false;updateBackupStatus();}
  return;
 }
 if(!unchangedLocal(review.local)){
  closeModal('toolsModal');
  await syncCloud(true);
  if(syncReview&&unchangedLocal(syncReview.local))reviewDeviceSync();
  return;
 }
 const choices=Object.create(null);
 for(const [i,item] of (review.conflicts||[]).entries()){
  const value=$('syncChoice'+i).value;
  if(!value){$('syncReviewStatus').textContent='აირჩიე ვარიანტი თითოეულ განსხვავებაზე.';return;}
  choices[item.id]=value;
 }
 // Never apply a decision to a different version than the one shown.
 cloudBusy=true;
 updateBackupStatus();
 try{
  const response=await cloudRequest({action:'sync-read',knownId:review.head.backupId,knownSha:review.head.sha256});
  const head=verifiedSyncHead(response);
  if(!unchangedLocal(review.local)||head.backupId!==review.head.backupId||head.sha256!==review.head.sha256){
   syncReview=null;
   closeModal('toolsModal');
   toast('ჩანაწერები შეიცვალა. ხელახლა ვამოწმებთ განსხვავებებს.');
  }else{
   const {state,conflicts}=FinanceSync.merge(review.base,committed,review.remote,choices);
   if(conflicts.length)throw Error('გადაამოწმე დარჩენილი განსხვავებები.');
   const local=await savePulledState(state,review.head,'sync-resolution');
   if(FinanceSync.equal(state,review.remote))acknowledgeSync(local,head,response.destinations);
   syncReview=null;
   closeModal('toolsModal');
  }
 }catch(e){fail(e);return;}
 finally{cloudBusy=false;updateBackupStatus();}
 await syncCloud(true);
 if(syncReview&&unchangedLocal(syncReview.local))reviewDeviceSync();
}
async function revokePairedPhones(){
 if(cloudBusy||!confirm('გაითიშოს კოდით დაკავშირებული ტელეფონები? თითოეულზე შენახული ჩანაწერები დარჩება.'))return;
 try{await cloudRequest({action:'sync-revoke-all'});toast('კოდით დაკავშირებული ტელეფონები გაითიშა');}
 catch(e){fail(e);}
}
