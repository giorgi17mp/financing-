/* Three-way merge of independent ledger changes. Conflicting choices require review. */
(function(root){
'use strict';
function equal(a,b){
 if(a===b)return true;
 if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
 const keys=Object.keys(a);
 return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&equal(a[k],b[k]));
}
function ledger(state){
 const rows=new Map();
 for(const entry of state.data)rows.set(entry.id,{active:entry});
 for(const item of state.trash||[]){
  const row=rows.get(item.entry.id)||{};
  rows.set(item.entry.id,{...row,deleted:item});
 }
 return rows;
}
function merge(base,local,cloud,choices={}){
 const conflicts=[];
 const discardedPayments=new Set();
 const prior=ledger(base), here=ledger(local), there=ledger(cloud);
 function choose(group,key,b,l,r){
  if(equal(l,r)||equal(r,b))return l;
  if(equal(l,b))return r;
  const id=group+':'+key;
  const choice=Object.hasOwn(choices,id)?choices[id]:undefined;
  if(!['local','cloud'].includes(choice))conflicts.push({id,group,key,local:l,cloud:r});
  if(group==='paid'&&l?.entryId&&r?.entryId&&l.entryId!==r.entryId&&
     !prior.has(l.entryId)&&!prior.has(r.entryId)&&!there.has(l.entryId)&&!here.has(r.entryId)){
   // Both phones separately recorded payment of the same bill. The choice includes
   // the generated payment entry, so it is never silently counted twice.
   discardedPayments.add(choice==='cloud'?l.entryId:r.entryId);
  }
  return choice==='cloud'?r:l;
 }
 function mergeMap(group,b,l,r){
  const keys=new Set([...r.keys(),...l.keys(),...b.keys()]);
  const result=new Map();
  for(const k of keys){const v=choose(group,k,b.get(k),l.get(k),r.get(k));if(v!==undefined)result.set(k,v);}
  return result;
 }
 function mergeObject(group,b,l,r){
  return Object.fromEntries(mergeMap(group,...[b,l,r].map(x=>new Map(Object.entries(x||{})))));
 }
 const entries=mergeMap('entry',prior,here,there);
 const hidden=new Set(['data','trash','reminders','reminderPaid','settings','base']);
 const other=s=>Object.fromEntries(Object.entries(s).filter(([k])=>!hidden.has(k)));
 const reminderMap=s=>new Map(s.reminders.map(r=>[r.id,r]));
 const paid=mergeObject('paid',base.reminderPaid,local.reminderPaid,cloud.reminderPaid);
 const stillLinked=new Set(Object.values(paid).map(p=>p?.entryId));
 for(const id of discardedPayments)if(!stillLinked.has(id))entries.delete(id);
 const rows=[...entries.values()];
 return {conflicts,state:{
  ...mergeObject('other',other(base),other(local),other(cloud)),
  data:rows.flatMap(x=>x.active?[x.active]:[]),
  trash:rows.flatMap(x=>x.deleted?[x.deleted]:[]),
  reminders:[...mergeMap('reminder',...[base,local,cloud].map(reminderMap)).values()],
  reminderPaid:paid,
  settings:mergeObject('settings',base.settings,local.settings,cloud.settings),
  base:choose('base','balance',base.base,local.base,cloud.base)
 }};
}
root.FinanceSync={equal,merge};
if(typeof module!=='undefined')module.exports=root.FinanceSync;
})(globalThis);
