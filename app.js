/* Existing Finance UI: all writes go through the transactional store. */
'use strict';
const F=FinanceStorage, $=id=>document.getElementById(id);
let store, committed=null, saving=false, ready=false, cloudBusy=false, cloudMessage='', listLimit=60, reportMonth=todayStr().slice(0,7), importCandidate=null;
const safeGet=k=>{try{return localStorage.getItem(k)||'';}catch{return '';}};
function previousDay(){const d=new Date();d.setDate(d.getDate()-1);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
function blankState(){return {data:[],reminders:defaultReminders(),reminderPaid:{},settings:{creditLimit:4300,creditTarget:30,budgets:{},reminderTrackingStart:todayStr().slice(0,7)},base:{debit:0,credit:0,georgia:0,as_of:previousDay()},trash:[]};}
function adopt(s){committed=F.clone(s);data=committed.data;reminders=committed.reminders;reminderPaid=committed.reminderPaid;settings=committed.settings;}
function tool(title,html){$('toolsTitle').textContent=title;$('toolsContent').innerHTML=html;$('toolsModal').style.display='flex';}
function errorMessage(e){return e?.name==='QuotaExceededError'?'საცავი სავსეა. ცვლილება არ შენახულა. ჩამოტვირთე Backup; ბრაუზერის მონაცემები არ გაასუფთავო.':e?.message||'შენახვა ვერ შესრულდა';}
function fail(e){const msg=errorMessage(e);$('storageBanner').className='storageBanner error';$('storageBanner').textContent=msg;alert(msg);}
async function mutate(reason,fn){if(!ready||!committed){alert('საცავი ჯერ მზად არ არის. გამოიყენე შემოწმება / ექსპორტი.');return false;}if(saving)return false;saving=true;document.querySelectorAll('button.save').forEach(b=>b.disabled=true);try{const next=F.clone(committed);fn(next);F.validate(next);const result=await store.commit(next,reason);adopt(result);try{render();}catch(uiError){console.error('Finance render failed',uiError);$('storageBanner').textContent='მონაცემები შენახულია. ეკრანის განახლება ვერ შესრულდა — განაახლე გვერდი.';}toast('შენახულია ✓');void store.prune().catch(()=>{});backupRetryAt=0;queueDeviceSync();return true;}catch(e){fail(e);return false;}finally{saving=false;document.querySelectorAll('button.save').forEach(b=>b.disabled=false);}}
async function initialize(){
 try{store=new F.Store();let state=await store.start();if(!state){const raw=localStorage.getItem(DATA_KEY);if(raw!==null){const parse=(k,def)=>{const v=localStorage.getItem(k);return v===null?def:JSON.parse(v);};state={data:JSON.parse(raw),reminders:parse(REM_KEY,defaultReminders()),reminderPaid:parse(PAID_KEY,{}),settings:{creditLimit:4300,creditTarget:30,...parse(SETTINGS_KEY,{})},base:{...BASE_SNAPSHOT},trash:[]};F.validate(state);await store.commit(state,'migration');}else{showGate('ამ ბრაუზერში Finance-ის ჩანაწერები ვერ მოიძებნა. აღადგინე ქლაუდიდან ან სხვა ტელეფონის ასლიდან.',false);void syncCloud();return;}}
 if(!state.settings.reminderTrackingStart){state.settings.reminderTrackingStart=todayStr().slice(0,7);await store.commit(state,'reminder-tracking');}adopt(state);ready=true;$('setupGate').hidden=true;render();void syncCloud();
 }catch(e){showGate(errorMessage(e),true);}
}
function showGate(message,broken){
 ready=false;initialSyncAllowed=!broken;
 for(const id of ['mainDebit','mainCredit','mainGeorgia','mainDeposit','mainGelTotal'])$(id).textContent='—';
 $('storageBanner').className='storageBanner warn';
 $('storageBanner').textContent='ჩაწერა შეჩერებულია — მონაცემების დასაცავად';
 const local=store?.recovery;
 const gate=$('setupGate');
 gate.hidden=false;
 gate.innerHTML=`<h3>საცავის შემოწმება</h3><p>${esc(message)}</p><div class="inlineButtons">
  ${local?`<button class="pill" onclick="recoverLocal()">ადგილობრივი ასლის აღდგენა · ${local.count} ჩანაწერი</button>`:''}
  ${!broken?`<button id="gateCloudRestore" class="pill" onclick="restoreCloudFromGate()">ქლაუდიდან აღდგენა</button>
  <button class="pill" onclick="document.getElementById('backupFile').click()">JSON შემოტანა</button>
  <button class="pill" onclick="openSyncJoin()">სხვა ტელეფონის დაკავშირება</button>`:''}
  <button class="pill" onclick="location.reload()">ხელახლა შემოწმება</button>
  <button class="pill" onclick="exportRescue()">არსებული ასლების ექსპორტი</button></div>
  ${!broken?`<p class="hint" id="gateCloudStatus" role="status"></p>
  <details id="gateStartEmpty"><summary>პირველი გამოყენება</summary><button class="pill" onclick="startEmpty()">ცარიელი ისტორიით დაწყება</button></details>`:''}`;
 updateDeviceSyncControls();
}
async function recoverLocal(){
 if(ready||saving||!store?.recovery||!confirm('ამ ტელეფონში ნაპოვნი ასლი აღვადგინოთ?'))return;
 saving=true;
 try{const state=await store.restoreLocal();adopt(state);ready=true;$('setupGate').hidden=true;render();queueDeviceSync();}
 catch(e){fail(e);}finally{saving=false;}
}
function restoreCloudFromGate(){
 if(safeGet(CLOUD_KEY)&&safeGet(CLOUD_KEY+'_token'))return syncCloud(true);
 openSettings();
 $('cloudUrl').closest('details').open=true;
 $('cloudUrl').scrollIntoView?.({block:'center'});
}
async function startEmpty(){if(ready||saving||!initialSyncAllowed||$('gateStartEmpty').hidden||!confirm('ეს ბრაუზერის საცავი ცარიელია. გინდა ცარიელი ისტორიით დაწყება? საწყის ბალანსებს შემდეგ მიუთითებ.'))return;try{const s=blankState();await store.commit(s,'initialize');adopt(s);ready=true;$('setupGate').hidden=true;render();openReconcile();}catch(e){fail(e);}}
function currentBalances(){return committed?F.balances(committed,todayStr()):{debit:0,credit:0,georgia:0,deposit:0};}
function render(){renderBalances();renderHomeReminders();renderReminderFeature();renderPayShortcut();renderCalendar();renderList();renderOverview();renderHomeExperience();updateBackupStatus();if($('reminderManagerModal').style.display==='flex')renderReminderManager();}
function positive(v){const n=Number(v);if(!Number.isFinite(n)||n<=0||n>1e10||Math.abs(n*100-Math.round(n*100))>.0001)throw Error('მიუთითე დადებითი თანხა, მაქსიმუმ 2 ათწილადით.');return n;}
function checkedDate(id){const d=$(id).value;if(!F.validDate(d))throw Error('მიუთითე სწორი თარიღი.');return d;}
async function saveEntry(){
 try{
  const editId=$('editId').value,type=$('entryType').value,amount=positive($('entryAmount').value),date=checkedDate('entryDate');
  const old=data.find(x=>x.id===editId);
  if(F.isDepositTransfer(type)&&date>todayStr())throw Error('ანაბრის მოძრაობის თარიღი მომავალში ვერ იქნება.');
  if(committed&&date<=committed.base.as_of&&!confirm('ეს თარიღი საწყის ბალანსამდეა ან იმავე დღეა. ჩანაწერი ისტორიაში შეინახება, მაგრამ მიმდინარე ბალანსს არ შეცვლის. გავაგრძელოთ?'))return;
  const source=type==='income'?(old?.source||'Work'):type==='credit_expense'?'Credit Card':
   type==='georgia_deposit_return'?'Deposit GEL':type.startsWith('georgia_')?'Georgia':'Debit Card';
  const entry={...(old||{}),id:editId||uid(),date,type,category:$('entryCategory').value,amount,
   gelAmount:type==='transfer_georgia'?positive($('entryGel').value):0,desc:$('entryDesc').value.trim()||typeLabel(type),source};
  if(await mutate('entry',state=>{
   const i=state.data.findIndex(x=>x.id===editId);
   if(editId&&i<0)throw Error('ჩანაწერი აღარ არსებობს');
   if(F.isDepositTransfer(type)&&date>state.base.as_of){
    const before=F.balances({...state,data:state.data.filter(x=>x.id!==editId)},date);
    const available=type==='georgia_deposit_add'?before.georgia:before.deposit;
    if(F.cents(amount)>F.cents(available))throw Error('ამ თარიღზე გადასატანი თანხა ანგარიშზე არსებულ ბალანსს აღემატება.');
   }
   if(editId)state.data[i]=entry;
   else state.data.push(entry);
  })){
   selectedDate=date;
   closeEntry();
   renderCalendar();
  }
 }catch(e){fail(e);}
}
async function deleteEntry(id){if(!confirm('ჩანაწერი გადავიტანოთ წაშლილებში? დაბრუნება შესაძლებელი იქნება.'))return false;return mutate('delete',s=>{const e=s.data.find(x=>x.id===id);if(!e)throw Error('ჩანაწერი ვერ მოიძებნა');s.trash=s.trash||[];const paidLinks=Object.fromEntries(Object.entries(s.reminderPaid).filter(([k,v])=>v?.entryId===id));s.trash.push({entry:e,paidLinks,deletedAt:new Date().toISOString()});s.data=s.data.filter(x=>x.id!==id);for(const [k,v] of Object.entries(s.reminderPaid))if(v?.entryId===id)delete s.reminderPaid[k];});}
async function deleteEditing(){if(await deleteEntry($('editId').value))closeEntry();}
function openTrash(){const rows=committed?.trash||[];tool('წაშლილი ჩანაწერები',rows.length?rows.map((r,i)=>'<div class="toolRow"><b>'+esc(r.entry.desc)+'</b><div class="meta">'+esc(r.entry.date)+' • '+amountDisplay(r.entry)+'</div><button class="pill" onclick="restoreTrash('+i+')">დაბრუნება</button></div>').join(''):'<p>წაშლილი ჩანაწერები არ არის.</p>');}
async function restoreTrash(i){if(await mutate('trash-restore',s=>{const r=s.trash[i];if(!r||s.data.some(x=>x.id===r.entry.id))throw Error('ჩანაწერი უკვე არსებობს');s.data.push(r.entry);for(const [k,v] of Object.entries(r.paidLinks||{}))if(!s.reminderPaid[k])s.reminderPaid[k]=v;s.trash.splice(i,1);})){openTrash();}}
function nextDueDate(day){const n=new Date();return new Date(n.getFullYear(),n.getMonth(),Math.min(Number(day),new Date(n.getFullYear(),n.getMonth()+1,0).getDate()));}
function remStatus(r){if(isPaid(r))return {text:'გადახდილია ✓',cl:'okDue'};const n=daysUntil(r.day);return {text:n<0?`${-n} დღით ვადაგადაცილებული`:n===0?'დღეს':`${n} დღეში`,cl:n<=0?'dueToday':n<=3?'dueSoon':'okDue'};}
async function markReminderPaid(id){const r=reminders.find(x=>x.id===id);if(!r||isPaid(r)||saving)return;try{let amount=Number(r.amount);if(!amount){const input=prompt('გადახდილი თანხა — '+r.currency);if(input===null)return;amount=positive(input);}if(!confirm(r.name+': '+money(amount,r.currency)+' დაემატება ხარჯებში. თუ ეს ხარჯი უკვე ჩაწერილი გაქვს, გამოიყენე „მხოლოდ მონიშვნა“ პარამეტრი.'))return;const obj={id:uid(),date:todayStr(),type:r.currency==='GEL'?'georgia_expense':'debit_expense',amount:positive(amount),gelAmount:0,category:reminderCategory(r),desc:r.name+' — გადახდილია',source:r.currency==='GEL'?'Georgia':'Debit Card'};await mutate('reminder-payment',s=>{if(s.reminderPaid[remMonthKey(r)])throw Error('უკვე გადახდილია');s.data.push(obj);s.reminderPaid[remMonthKey(r)]={entryId:obj.id,at:new Date().toISOString()};});}catch(e){fail(e);}}
async function togglePaid(id){const r=reminders.find(x=>x.id===id);if(!r)return;if(!confirm('შეიცვლება მხოლოდ მიმდინარე თვის სტატუსი. ხარჯები უცვლელი დარჩება.'))return;await mutate('reminder-status',s=>{const k=remMonthKey(r);if(s.reminderPaid[k])delete s.reminderPaid[k];else s.reminderPaid[k]={manual:true,at:new Date().toISOString()};});}
function renderReminderManager(){ $('reminderManager').innerHTML=reminders.slice().sort((a,b)=>Number(isPaid(a))-Number(isPaid(b))||a.day-b.day).map(r=>{const st=remStatus(r);return '<div class="toolRow"><b>'+esc(r.name)+'</b><div class="meta">ყოველი თვის '+r.day+' • '+(r.amount?money(r.amount,r.currency):'თანხა ცვლადია')+'</div><p class="'+st.cl+'">'+st.text+'</p><div class="inlineButtons">'+(!isPaid(r)?'<button class="pill" onclick="markReminderPaid(\''+r.id+'\')">ხარჯის ჩაწერა და მონიშვნა</button>':'')+'<button class="pill" onclick="togglePaid(\''+r.id+'\')">'+(isPaid(r)?'მონიშვნის მოხსნა':'მხოლოდ მონიშვნა')+'</button><button class="pill" onclick="openReminderEditor(\''+r.id+'\')">რედაქტირება</button></div></div>';}).join('')+'<p class="hint">ვადები ჩანს აპში. დახურული აპიდან ტელეფონის შეტყობინებები ამ ვერსიას არ ეგზავნება.</p>';}
async function saveReminderEditor(){try{const name=$('reminderName').value.trim(),day=Number($('reminderDay').value),rid=$('reminderId').value,raw=$('reminderAmount').value;if(!name||!Number.isInteger(day)||day<1||day>31)throw Error('სახელი და 1–31 მთელი რიცხვი აუცილებელია');const obj={...(reminders.find(r=>r.id===rid)||{startMonth:todayStr().slice(0,7)}),id:rid||uid(),name,day,amount:raw===''?'':positive(raw),currency:$('reminderCurrency').value,note:$('reminderNote').value.trim(),fixed:!!reminders.find(r=>r.id===rid)?.fixed};if(await mutate('reminder-edit',s=>{const i=s.reminders.findIndex(r=>r.id===rid);if(i>=0)s.reminders[i]=obj;else s.reminders.push(obj);})){closeModal('reminderEditModal');}}catch(e){fail(e);}}
async function deleteReminderEditing(){const id=$('reminderId').value;if(id&&confirm('რემაინდერი წავშალოთ? ისტორიის ასლში შენარჩუნდება.'))if(await mutate('reminder-delete',s=>{s.reminders=s.reminders.filter(r=>r.id!==id);})){closeModal('reminderEditModal');}}
function changeMonth(n){calDate=new Date(calDate.getFullYear(),calDate.getMonth()+n,1);renderCalendar();}
async function payCard(){try{const amount=positive($('payAmount').value),date=checkedDate('payDate');if(amount>currentBalances().credit)throw Error('თანხა აღემატება მიმდინარე საკრედიტო დავალიანებას.');const e={id:uid(),date,type:'credit_payment',amount,gelAmount:0,category:'საკრედიტო ბარათის დაფარვა',desc:$('payNote').value.trim()||'საკრედიტო ბარათის დაფარვა',source:'Debit Card'};if(await mutate('credit-payment',s=>s.data.push(e)))closeModal('payModal');}catch(e){fail(e);}}
async function saveSettings(){const limit=Number($('creditLimitInput').value),target=Number($('creditTargetInput').value);await mutate('settings',s=>{s.settings.creditLimit=limit;s.settings.creditTarget=target;});}
function filteredRows(){const q=($('historySearch').value||'').toLowerCase().trim(),from=$('filterFrom').value,to=$('filterTo').value,t=$('filterType').value;return data.filter(e=>(!q||[e.desc,e.category,e.source,e.date,e.amount].join(' ').toLowerCase().includes(q))&&(!from||e.date.slice(0,7)>=from)&&(!to||e.date.slice(0,7)<=to)&&(!t||e.type===t)).sort((a,b)=>b.date.localeCompare(a.date)||b.id.localeCompare(a.id));}
function inspectEntry(id){closeModal('toolsModal');closeModal('searchModal');openEntry(id);}
function entryRow(e){return '<div class="row" role="button" tabindex="0" onclick="inspectEntry(\''+e.id+'\')" onkeydown="if(event.key===\'Enter\')inspectEntry(\''+e.id+'\')"><div><div class="desc">'+esc(e.desc||typeLabel(e.type))+'</div><div class="meta">'+esc(e.date)+' • '+esc(F.isDepositTransfer(e.type)&&e.desc&&e.desc!==typeLabel(e.type)?typeLabel(e.type):e.category||'')+(F.validDate(e.date)?'':' • თარიღი შესამოწმებელია')+'</div></div><div class="amt '+cls(e)+'">'+amountDisplay(e)+'</div></div>';}
function renderList(){const arr=filteredRows();$('listCount').textContent='ნაჩვენებია '+Math.min(listLimit,arr.length)+' / '+arr.length+' ჩანაწერი';$('list').innerHTML=arr.slice(0,listLimit).map(entryRow).join('')||'<div class="empty">ჩანაწერები ვერ მოიძებნა</div>';$('moreRows').hidden=arr.length<=listLimit;}
function resetList(){listLimit=60;renderList();}function showMore(){listLimit+=60;renderList();}function clearSearch(){for(const id of ['historySearch','filterFrom','filterTo','filterType'])$(id).value='';resetList();}
function renderGlobalSearch(){const q=$('globalSearch').value.trim().toLowerCase(),arr=q?data.filter(e=>[e.desc,e.category,e.date,e.amount].join(' ').toLowerCase().includes(q)).sort((a,b)=>b.date.localeCompare(a.date)):[];$('globalSearchResults').innerHTML=q?'<p class="meta">ნაპოვნია '+arr.length+' • ნაჩვენებია '+Math.min(100,arr.length)+'. სრული სია მთავარ გვერდზეა.</p>'+arr.slice(0,100).map(entryRow).join(''):'<p>მიუთითე საძიებო სიტყვა.</p>';}
function sums(rows){const s={income:0,debit_expense:0,credit_expense:0,credit_payment:0,transfer_georgia:0,georgia_expense:0,georgia_income:0,georgia_deposit_add:0,georgia_deposit_return:0};for(const e of rows)s[e.type]+=F.cents(e.amount);return Object.fromEntries(Object.entries(s).map(([k,v])=>[k,v/100]));}
function setReportMonth(v){if(/^\d{4}-\d{2}$/.test(v)){reportMonth=v;renderOverview();}}
function renderOverview(){if(!committed)return;const rows=data.filter(e=>F.validDate(e.date)&&e.date.slice(0,7)===reportMonth),s=sums(rows),expense=s.debit_expense+s.credit_expense,remaining=reminders.filter(r=>!isPaid(r)),due=remaining.filter(r=>r.currency==='USD').reduce((n,r)=>n+F.cents(r.amount||0),0)/100,unknown=remaining.filter(r=>r.amount==='').length,invalid=data.filter(e=>!F.validDate(e.date)).length;
 const cats={};for(const e of rows.filter(e=>['debit_expense','credit_expense'].includes(e.type)))cats[e.category||'სხვა']=(cats[e.category||'სხვა']||0)+F.cents(e.amount);
 const depositFlow=(s.georgia_deposit_add||s.georgia_deposit_return)
  ?'<p class="mutedNote">ანაბარზე გადავიდა '+money(s.georgia_deposit_add,'GEL')+' · ანაბრიდან დაბრუნდა '+money(s.georgia_deposit_return,'GEL')+'</p>'
  :'';
 const budgets=settings.budgets||{},keys=[...new Set([...Object.keys(cats),...Object.keys(budgets)])].sort((a,b)=>(cats[b]||0)-(cats[a]||0));
 $('overview').innerHTML='<div class="overviewHead"><h2>თვის მიმოხილვა</h2><input aria-label="ანგარიშის თვე" type="month" value="'+reportMonth+'" onchange="setReportMonth(this.value)"></div><div class="summaryGrid"><div><span>შემოსავალი USD</span><b class="income">'+money(s.income)+'</b></div><div><span>ხარჯი USD</span><b class="expense">'+money(expense)+'</b></div><div><span>სხვაობა USD</span><b>'+money(s.income-expense)+'</b></div></div><p class="mutedNote">საქართველოში ჩარიცხვა: '+money(s.georgia_income,'GEL')+' • ხარჯი: '+money(s.georgia_expense,'GEL')+' • გადარიცხვა: '+money(s.transfer_georgia)+' • კრედიტის დაფარვა: '+money(s.credit_payment)+'</p>'+depositFlow+'<details class="hint"><summary>როგორ ითვლება თანხები</summary><p>ხარჯებში შედის დებიტით და კრედიტით შესყიდვები. გადარიცხვები და ბარათის დაფარვა ცალკეა, რომ ხარჯი ორჯერ არ ჩაითვალოს. მოცემულია მხოლოდ ჩაწერილი ოპერაციები.</p></details><div class="pendingNote">მიმდინარე თვეში მოუნიშნავი გადასახადები: '+money(due)+(unknown?' + '+unknown+' უცნობი თანხა':'')+'<br>დებიტზე დარჩება ცნობილი USD გადასახადების შემდეგ: <b>'+money(currentBalances().debit-due)+'</b> (საკრედიტოს დაფარვის გარეშე)</div>'+keys.slice(0,6).map(k=>{const spent=(cats[k]||0)/100,budget=Number(budgets[k]||0);return '<div class="budgetLine"><div><span>'+esc(k)+'</span><b class="'+(budget&&spent>budget?'dangerText':'')+'">'+money(spent)+(budget?' / '+money(budget):'')+'</b></div>'+(budget?'<progress value="'+Math.min(spent,budget)+'" max="'+budget+'"></progress>':'')+'</div>';}).join('')+'<div class="inlineButtons"><button class="pill" onclick="openBudgets()">ბიუჯეტის ლიმიტები</button><button class="pill" onclick="openMonthlyExpenses()">სრული ანგარიში</button></div><p class="meta">ბალანსების საწყისი თარიღი: '+esc(committed.base.as_of)+' (დღის ბოლოს). მის შემდეგ ჩაწერილი ოპერაციები ემატება დღევანდელ ბალანსს.</p>'+(invalid?'<p class="dangerText">'+invalid+' ძველ ჩანაწერს არასწორი კალენდარული თარიღი აქვს. ჩანაწერები შენარჩუნებულია; ბალანსსა და ანგარიშებში არ ითვლება გასწორებამდე.</p>':'');
}
function openBudgets(){const cats=[...new Set([...categories('debit_expense'),...Object.keys(settings.budgets||{})])];tool('თვიური ბიუჯეტი · USD','<p class="hint">ერთი და იგივე კატეგორიის დებიტისა და კრედიტის ხარჯები ერთიანდება. ლიმიტები ყველა თვეზე ვრცელდება; ცარიელი ველი ნიშნავს ლიმიტის გარეშე.</p><div class="form">'+cats.map((c,i)=>'<label>'+esc(c)+'<input type="number" min="0" step="0.01" data-budget="'+esc(c)+'" value="'+(settings.budgets?.[c]||'')+'"></label>').join('')+'</div><div class="actions"><button class="save" onclick="saveBudgets()">შენახვა</button></div>');}
async function saveBudgets(){try{const budgets={};document.querySelectorAll('[data-budget]').forEach(x=>{if(x.value)budgets[x.dataset.budget]=positive(x.value);});if(await mutate('budgets',s=>s.settings.budgets=budgets))closeModal('toolsModal');}catch(e){fail(e);}}
function openMonthlyExpenses(){const rows=data.filter(e=>F.validDate(e.date)&&e.date.slice(0,7)===reportMonth),s=sums(rows);tool(reportMonth+' · სრული ანგარიში',Object.entries(s).map(([k,v])=>'<div class="row"><span>'+typeLabel(k)+'</span><b>'+money(v,k.startsWith('georgia_')?'GEL':'USD')+'</b></div>').join('')+'<p class="hint">შეჯამება ჩანაწერებს არ შლის და ბალანსებს არ ანულებს.</p><div class="inlineButtons"><button class="pill" onclick="downloadBackup()">სრული JSON ასლი</button></div>'+rows.sort((a,b)=>b.date.localeCompare(a.date)).map(entryRow).join(''));}
function openMonthClose(){openMonthlyExpenses();}function openMoneyMovement(){openMonthlyExpenses();}
function openReconcile(){if(!committed)return;const b=committed.base;tool('საწყისი ბალანსების შემოწმება','<p class="hint">მიუთითე არჩეული დღის ბოლოს არსებული ბალანსები. ამ დღის და უფრო ძველი ოპერაციები ისტორიაში დარჩება, მაგრამ ბალანსს მეორედ არ დაემატება. ცვლილების წინ ძველი ვერსია შენარჩუნდება.</p><div class="form"><label>თარიღი<input id="baseDate" type="date" value="'+b.as_of+'"></label><label>დებიტი USD<input id="baseDebit" type="number" step="0.01" value="'+b.debit+'"></label><label>საკრედიტო დავალიანება USD<input id="baseCredit" type="number" step="0.01" value="'+b.credit+'"></label><label>საქართველოს ბალანსი GEL<input id="baseGeorgia" type="number" step="0.01" value="'+b.georgia+'"></label><label>ანაბარი GEL<input id="baseDeposit" type="number" step="0.01" min="0" max="10000000000" value="'+(b.deposit??0)+'"></label></div><div class="actions"><button class="save" onclick="saveBase()">ბალანსების შენახვა</button></div>');}
async function saveBase(){try{const date=checkedDate('baseDate');if(date>todayStr())throw Error('საწყისი თარიღი მომავალში ვერ იქნება');const b={as_of:date};for(const [k,id] of [['debit','baseDebit'],['credit','baseCredit'],['georgia','baseGeorgia']]){if($(id).value==='')throw Error('ყველა ბალანსი აუცილებელია');b[k]=Number($(id).value);if(!Number.isFinite(b[k])||Math.abs(b[k]*100-Math.round(b[k]*100))>.0001)throw Error('არასწორი თანხა');}if($('baseDeposit').value==='')throw Error('მიუთითე ანაბრის საწყისი ბალანსი.');const deposit=Number($('baseDeposit').value);if(deposit!==0)b.deposit=positive(deposit);if(!confirm('ბალანსები გადაითვლება '+date+' დღის ბოლოს მითითებული თანხებიდან. გავაგრძელოთ?'))return;if(await mutate('reconcile',s=>s.base=b))closeModal('toolsModal');}catch(e){fail(e);}}
function downloadText(text,name,type='application/json'){const blob=new Blob([text],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
async function checkedExport(){
 if(saving)throw Error('დაელოდე მიმდინარე შენახვას და ისევ სცადე.');
 const envelope=await store.read();
 const state=await F.unpack(envelope);
 if(saving||envelope.backupId!==store.current?.backupId||!FinanceSync.equal(state,committed))
  throw Error('მონაცემები შეიცვალა. განაახლე გვერდი და თავიდან ჩამოტვირთე ასლი.');
 const stamp=new Date(envelope.at).toISOString().replace(/[:.]/g,'-');
 return {content:JSON.stringify(envelope,null,2),name:`finance-${stamp}-r${envelope.revision}-${envelope.sha256.slice(0,12)}.json`};
}
async function downloadBackup(){
 if(!store?.current)return exportRescue();
 try{
  const {content,name}=await checkedExport();downloadText(content,name);
  try{localStorage.setItem('finance_v7_exported',new Date().toISOString());}catch{}
  toast('ასლი ჩამოიტვირთება ფაილად '+name);updateBackupStatus();
 }catch(e){fail(e);}
}
async function exportRescue(){const raw={format:'finance-rescue-raw',at:new Date().toISOString(),local:{}};for(const k of [DATA_KEY,REM_KEY,PAID_KEY,SETTINGS_KEY,BACKUP_KEY,F.KEY]){try{raw.local[k]=localStorage.getItem(k);}catch(e){raw.local[k]='UNREADABLE';}}try{raw.primary=await store?.read();raw.history=await store?.history();}catch{}downloadText(JSON.stringify(raw,null,2),'finance-diagnostic-copies-'+todayStr()+'.json');}
function exportCSV(){const quote=v=>'"'+String(v??'').replace(/^[=+@\-\t\r]/,"'$&").replace(/"/g,'""')+'"',rows=[['id','date','type','category','amount','currency','received_GEL','description','source'],...filteredRows().map(e=>[e.id,e.date,e.type,e.category,e.amount,e.type.startsWith('georgia_')?'GEL':'USD',e.gelAmount||0,e.desc,e.source])];downloadText('\ufeff'+rows.map(r=>r.map(quote).join(',')).join('\r\n'),'finance-filtered-'+todayStr()+'.csv','text/csv;charset=utf-8');}
async function restoreBackup(ev){
 const file=ev.target.files?.[0];
 ev.target.value='';
 if(!file)return;
 try{
  if(file.size>30*1024*1024)throw Error('ფაილი მეტისმეტად დიდია (მაქსიმუმ 30 MB)');
  const snapshot=JSON.parse(await file.text());
  const legacy=snapshot.format!=='finance-v7';
  const state=legacy
   ?F.validate({...snapshot,base:snapshot.base||committed?.base||{...BASE_SNAPSHOT},trash:snapshot.trash||[]})
   :await F.unpack(snapshot);
  importCandidate={state:F.clone(state),expectedId:store?.current?.backupId};
  const validEntries=state.data.filter(entry=>F.validDate(entry.date));
  const newest=validEntries.reduce((latest,entry)=>entry.date>latest?entry.date:latest,'');
  const invalid=state.data.length-validEntries.length;
  const existing=new Map((committed?.data||[]).map(entry=>[entry.id,JSON.stringify(entry)]));
  const conflicts=state.data.filter(entry=>existing.has(entry.id)&&existing.get(entry.id)!==JSON.stringify(entry)).length;
  tool('ასლის შემოტანის შემოწმება',
   '<p class="hint">'+esc(file.name||'JSON ასლი')+'</p><h3>ფაილში შენახული მონაცემები</h3>'+snapshotPreview(state,legacy?null:snapshot)+
   (newest?'<p>უახლესი ჩანაწერის თარიღი · '+esc(newest)+'</p>':'')+
   '<p>'+invalid+' არასწორი კალენდარული თარიღი • '+conflicts+' განსხვავებული ჩანაწერი იგივე ID-ით</p>'+
   (legacy?'<p class="pendingNote">ძველი ფორმატი: საკონტროლო ჯამი არ აქვს. თუ ფაილში საწყისი ბალანსი არ იყო, გამოიყენება '+esc(state.base.as_of)+' დღის საწყისი ბალანსი. შემოტანის შემდეგ გადაამოწმე.</p>':'<p>ფაილის SHA-256 მთლიანობა დადასტურებულია.</p>')+
   (committed?'<h3>ამ ტელეფონში შენახული მონაცემები</h3>'+snapshotPreview(committed,store.current):'')+
   '<p class="hint">გაერთიანება დაამატებს მხოლოდ ახალ ID-ებს; იგივე ID-ზე არსებული ჩანაწერი დარჩება. რემაინდერები და პარამეტრები გაერთიანებისას უცვლელია. სრული ჩანაცვლება შეცვლის მიმდინარე მდგომარეობას და შეინარჩუნებს წინა ვერსიას.</p>'+
   '<div class="actions">'+(committed?'<button class="cancel" onclick="applyImport(false)">მხოლოდ ახალი ჩანაწერების დამატება</button>':'')+
   '<button class="save" onclick="applyImport(true)">სრული ასლის შემოტანა</button></div>');
 }catch(e){importCandidate=null;fail(e);}
}
function snapshotPreview(state,envelope){
 const balances=F.balances(state,todayStr());
 const timestamp=envelope?.at&&Number.isFinite(Date.parse(envelope.at))?new Date(envelope.at).toLocaleString('ka-GE'):'';
 return '<p><b>'+state.data.length+'</b> ჩანაწერი • '+state.reminders.length+' რემაინდერი'+(timestamp?' • '+esc(timestamp):'')+'</p>'+
  '<p>დებიტი '+money(balances.debit)+' · საკრედიტო '+money(balances.credit)+' · საქართველო '+money(balances.georgia,'GEL')+' · ანაბარი '+money(balances.deposit,'GEL')+'</p>';
}
async function applyImport(replace){
 if(!importCandidate||saving)return;
 if(importCandidate.expectedId!==store?.current?.backupId){fail(Error('ამ ტელეფონში მონაცემები შეიცვალა. ფაილი ხელახლა გახსენი შესამოწმებლად.'));return;}
 if(replace&&!confirm('ამ ტელეფონში გაიხსნას შერჩეული ასლი? მიმდინარე ვერსია ისტორიაში დარჩება.'))return;
 const candidate=F.clone(importCandidate.state);
 let ok=false;
 if(!committed){
  try{saving=true;await store.commit(candidate,'import');adopt(candidate);ready=true;$('setupGate').hidden=true;render();ok=true;}
  catch(e){fail(e);}finally{saving=false;}
 }else ok=await mutate(replace?'import':'import-additions',s=>{
  if(replace){for(const k of Object.keys(s))delete s[k];Object.assign(s,candidate);return;}
  const ids=new Set([...s.data,...(s.trash||[]).map(row=>row.entry)].map(e=>e.id));
  for(const e of candidate.data)if(!ids.has(e.id)){s.data.push(e);ids.add(e.id);}
 });
 if(ok){importCandidate=null;closeModal('toolsModal');void syncCloud();}
}
let versionRows=[];
async function openVersions(){if(!store?.db)return;try{versionRows=await store.history();tool('შენახული ვერსიები','<p class="hint">ინახება ბოლო 80 ცვლილება, 60 დღის საკონტროლო ასლები და შემოტანის/ბალანსის ცვლილების ვერსიები. დაბრუნებაც ახალი ვერსიაა.</p>'+versionRows.map((e,i)=>'<div class="toolRow"><b>ვერსია '+e.revision+'</b> • '+esc(new Date(e.at).toLocaleString('ka-GE'))+'<div class="meta">'+esc(e.reason)+'</div><div class="inlineButtons"><button class="pill" onclick="exportVersion('+i+')">ჩამოტვირთვა</button>'+(e.backupId!==store.current?.backupId?'<button class="pill" onclick="restoreVersion('+i+')">ამ ვერსიაზე დაბრუნება</button>':'<span class="meta">მიმდინარე</span>')+'</div></div>').join(''));}catch(e){fail(e);}}
function exportVersion(i){const e=versionRows[i];if(e)downloadText(JSON.stringify(e,null,2),'finance-version-'+e.revision+'.json');}
async function restoreVersion(i){const e=versionRows[i];if(!e||!confirm('დავბრუნდეთ ვერსია '+e.revision+'-ზე? მიმდინარე ვერსიაც შენარჩუნდება.'))return;try{const s=await F.unpack(e);if(await mutate('version-restore',n=>{for(const k of Object.keys(n))delete n[k];Object.assign(n,s);})){await openVersions();}}catch(e){fail(e);}}
async function undoLast(){if(!ready)return;try{const rows=await store.history(),previous=rows.find(e=>e.revision<store.current.revision);if(!previous)return toast('წინა ვერსია არ არის');versionRows=[previous];await restoreVersion(0);}catch(e){fail(e);}}
async function protectStorage(){try{if(!navigator.storage?.persist)return alert('ეს ბრაუზერი მუდმივი საცავის მოთხოვნას არ უჭერს მხარს. გამოიყენე გარე ასლი.');const granted=await navigator.storage.persist();alert(granted?'ბრაუზერმა მიანიჭა მუდმივი საცავი. მომხმარებლის მიერ ბრაუზერის მონაცემების წაშლისგან ეს არ იცავს.':'ბრაუზერმა მუდმივი საცავი არ მიანიჭა. JSON / ონლაინ ასლი აუცილებელია.');}catch(e){fail(e);}}
function updateBackupStatus(){if(!store?.current)return;const e=store.current,ack=safeGet('finance_v7_cloud_ack'),cloudSet=!!(safeGet(CLOUD_KEY)&&safeGet(CLOUD_KEY+'_token')),synced=ack===e.backupId;let msg='ამ მოწყობილობაზე შენახულია • '+data.length+' ჩანაწერი • ვერსია '+e.revision+' • '+new Date(e.at).toLocaleString('ka-GE');msg+='\n'+(store.mirrorWarning||'ძირითადი საცავი + მეორე ადგილობრივი ასლი');msg+='\n'+(cloudSet?(synced?'ონლაინ ასლი დადასტურებულია':cloudMessage||'ონლაინ ასლი დასადასტურებელია'):'ონლაინ ასლი არ არის დაკავშირებული');$('backupStatus').textContent=msg;$('backupStatus').style.whiteSpace='pre-line';$('storageBanner').className='storageBanner'+(store.mirrorWarning||!synced?' warn':'');$('storageBanner').textContent=store.mirrorWarning||('შენახულია ამ მოწყობილობაზე • '+data.length+' ჩანაწერი. '+(synced?'ონლაინ ასლიც დადასტურებულია.':cloudSet?'ონლაინ ასლი დასადასტურებელია.':'გარე ასლი ჯერ არ არის დაკავშირებული.'));const btn=document.createElement('button');btn.className='pill';btn.textContent='ასლები / სტატუსი';btn.onclick=openSettings;$('storageBanner').append(btn);}
async function saveCloudUrl(){if(cloudBusy)return;const u=$('cloudUrl').value.trim(),t=$('cloudToken').value.trim();try{const changed=u!==safeGet(CLOUD_KEY)||t!==safeGet(CLOUD_KEY+'_token');if(u&&(!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(u)))throw Error('მიუთითე Google Apps Script Web App-ის სრული HTTPS /exec მისამართი');if(u&&!t)throw Error('მიუთითე პირადი ტოკენი');localStorage.setItem(CLOUD_KEY,u);localStorage.setItem(CLOUD_KEY+'_token',t);if(changed){if(u!==syncConnectionUrl)clearSyncAcknowledgements();syncConnectionUrl=u;}backupRetryAt=0;cloudMessage='კავშირის შემოწმება…';updateBackupStatus();await syncCloud(true,false,true);}catch(e){fail(e);}}
window.addEventListener('beforeunload',e=>{if(saving){e.preventDefault();e.returnValue='';}});
window.addEventListener('storage',e=>{if(e.key===F.KEY&&ready){$('storageBanner').className='storageBanner warn';$('storageBanner').textContent='სხვა ფანჯარაში მონაცემები შეიცვალა. ახალი ცვლილების შენახვამდე განაახლე ეს გვერდი.';}});
// Never reload a page automatically: an editor may contain unsaved input.
if('serviceWorker' in navigator){window.addEventListener('load',async()=>{try{const reg=await registerFinanceWorker();await reg.update();const announce=()=>{const box=document.createElement('div');box.className='storageBanner warn';box.textContent='განახლება მზადაა. შეინახე ღია ფორმა, შემდეგ ხელახლა გახსენი აპი.';$('storageBanner').after(box);};if(reg.waiting)announce();reg.addEventListener('updatefound',()=>reg.installing?.addEventListener('statechange',()=>{if(reg.waiting&&navigator.serviceWorker.controller)announce();}));}catch{}});}
// Bootstrap is called by experience.js once all features are registered.
