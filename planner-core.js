(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports) module.exports=api;
  else root.PlannerCore=api;
})(typeof window!=='undefined'?window:this,function(){
  'use strict';
  const isObject=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
  const clone=value=>JSON.parse(JSON.stringify(value));
  function validateBackup(payload){
    if(!isObject(payload)||!isObject(payload.data)) throw new Error('This is not a valid planner backup.');
    for(const day of Object.values(payload.data)){
      if(!isObject(day)||('appts' in day&&!Array.isArray(day.appts))||('todos' in day&&!Array.isArray(day.todos))||('noteItems' in day&&!Array.isArray(day.noteItems))) throw new Error('The backup contains invalid planner entries.');
      if((day.appts||[]).some(item=>!isObject(item))) throw new Error('The backup contains an invalid appointment.');
    }
    if(payload.recurring!==undefined&&(!Array.isArray(payload.recurring)||payload.recurring.some(item=>!isObject(item)))) throw new Error('The backup contains invalid recurring items.');
    if(payload.meta!==undefined&&!isObject(payload.meta)) throw new Error('The backup contains invalid planner settings.');
    return {data:clone(payload.data),recurring:clone(payload.recurring||[]),meta:clone(payload.meta||{disabledDefaults:[]})};
  }
  function moveMonth(date,delta){
    const next=new Date(date),day=next.getDate();
    next.setDate(1);next.setMonth(next.getMonth()+delta);
    next.setDate(Math.min(day,new Date(next.getFullYear(),next.getMonth()+1,0).getDate()));
    return next;
  }
  function googleLinkage(appointment){
    if(appointment.googleEventId){
      const calendarId=String(appointment.googleCalendarId||'primary');
      return {googleEventId:String(appointment.googleEventId),googleCalendarId:calendarId,googleEventKey:appointment.googleEventKey||calendarId+'::'+appointment.googleEventId};
    }
    const id=String(appointment.id||'');
    if(!id.startsWith('gcal-')) return null;
    const prefix=id.startsWith('gcal-max-')?'gcal-max-':'gcal-';
    try{
      const raw=decodeURIComponent(Array.from(atob(id.slice(prefix.length)),c=>'%'+c.charCodeAt(0).toString(16).padStart(2,'0')).join(''));
      const split=raw.indexOf('::');
      if(split<1||split===raw.length-2) return null;
      return {googleCalendarId:raw.slice(0,split),googleEventId:raw.slice(split+2),googleEventKey:raw};
    }catch(_){return null;}
  }
  function editedAppointment(original,fields,originalKey,nextKey){
    const next={...original,...fields},linkage=googleLinkage(original);
    for(const field of ['isDefault','defaultId','isRecurring','seriesId','isGeneratedWorkSupport']) delete next[field];
    if(!linkage) return next;
    Object.assign(next,linkage,{source:original.source==='google-calendar-max'||String(original.id||'').startsWith('gcal-max-')?'google-calendar-max':'google-calendar-mum'});
    const overrides={...(original.googleLocalOverrides||{})};
    for(const field of ['title','start','end','notes','who','category','subcategory','colorKey']) if(String(fields[field]??'')!==String(original[field]??'')) overrides[field]=true;
    if(originalKey!==nextKey) overrides.date=true;
    next.googleLocalOverrides=overrides;
    return next;
  }
  function selectMumCalendars(calendars,mumEmail){
    const target=calendars.find(cal=>String(cal.id||'').toLowerCase()===mumEmail.toLowerCase());
    if(!target) throw new Error('Mum’s calendar is not available to this Google account. Connect Mum’s account, or use an account that Mum has shared her calendar with.');
    const primary=calendars.find(cal=>cal.primary);
    return {calendars:String(primary?.id||'').toLowerCase()===mumEmail.toLowerCase()?calendars:[target],primaryId:String(primary?.id||''),targetId:String(target.id)};
  }
  function selectOwnPrimaryCalendar(calendars,expectedId='',excludedId=''){
    const primary=calendars.find(cal=>cal.primary===true && String(cal.accessRole||'')==='owner');
    const id=String(primary?.id||'');
    if(!id) throw new Error('Your primary Google Calendar could not be verified.');
    if(excludedId&&id.toLowerCase()===String(excludedId).toLowerCase()) throw new Error('Mum’s account cannot be connected as your own calendar. Choose your own Google account.');
    if(expectedId&&id.toLowerCase()!==String(expectedId).toLowerCase()) throw new Error('This is a different Google account. Please reconnect the account already selected for your Planner.');
    return primary;
  }
  function mergeGoogleCalendar(data,result,convert,now=new Date().toISOString(),source='google-calendar-mum'){
    if(!['google-calendar-mum','google-calendar-max'].includes(source)) throw new Error('Invalid calendar sync source.');
    const next=clone(data),existing=new Map(),seen=new Set();
    const successful=new Set((result.calendars||[]).map(cal=>String(cal.id)));
    const stats={imported:0,updated:0,removed:0,missing:0};
    for(const [key,day] of Object.entries(next)){
      for(const appointment of day.appts||[]){
        const link=googleLinkage(appointment);
        const inferredSource=String(appointment.id||'').startsWith('gcal-max-')?'google-calendar-max':'google-calendar-mum';
        if(!link||(appointment.source||inferredSource)!==source) continue;
        const legacyEdited=!appointment.source;
        Object.assign(appointment,link,{source});
        if(legacyEdited&&!appointment.googleLocalOverrides) appointment.googleLocalOverrides={title:true,start:true,end:true,notes:true,date:true,who:true,category:true,subcategory:true,colorKey:true};
        const list=existing.get(link.googleEventKey)||[];list.push({key,appointment});existing.set(link.googleEventKey,list);
      }
    }
    for(const event of result.items||[]){
      const calendarId=String(event._calendarId||'primary');
      if(!successful.has(calendarId)||!event.id) continue;
      const stable=calendarId+'::'+event.id;
      if(seen.has(stable)) continue;
      seen.add(stable);
      const found=existing.get(stable)||[];
      if(event.status==='cancelled'){
        for(const entry of found){entry.appointment.googleSyncState='cancelled';entry.appointment.googleMissingAt=now;stats.missing++;}
        continue;
      }
      const converted=convert(event);
      if(!converted||converted.key<result.minKey||converted.key>result.maxKey) continue;
      if(!found.length){
        const day=next[converted.key]||(next[converted.key]={appts:[],todos:[],noteItems:[]});
        (day.appts||(day.appts=[])).push(converted.appt);stats.imported++;continue;
      }
      // Preserve existing distinct copies; never create another copy during sync.
      for(const entry of found){
        const old=entry.appointment,overrides={...(old.googleLocalOverrides||{})};
        // Legacy imports treated even generated blank-title labels as local edits.
        // When authorized details arrive, heal only a known generated placeholder.
        const generatedPlaceholder=['Google Calendar appointment','Google appointment (details unavailable)','Private appointment'].includes(String(old.title||'').trim());
        if(source==='google-calendar-mum'&&generatedPlaceholder&&converted.appt.googleDetailsState==='available'){
          delete overrides.title;
          if(!String(old.notes||'').trim()&&!String(old.googleNotes||'').trim()) delete overrides.notes;
        }
        const merged={...old,...converted.appt,id:old.id||converted.appt.id,status:old.status||'pending',flag:!!old.flag,expenseLink:old.expenseLink||null};
        for(const field of ['who','category','subcategory','colorKey']) if(old[field]!==undefined) merged[field]=old[field];
        if(source==='google-calendar-max'&&converted.appt.googleWorkShift){
          // Upgrade old imports of explicitly marked shifts, but preserve local classification edits.
          for(const field of ['who','category','subcategory']){
            if(!overrides[field]&&(old.googleWorkShift||old[field]===undefined||['mine','general','auto'].includes(old[field]))) merged[field]=converted.appt[field];
          }
          if(converted.appt.googleRosterCancelled){
            if(!old.googleRosterCancelled)merged.googleRosterPreviousStatus=old.status||'pending';
            merged.status='cancelled';
          }else if(old.googleRosterCancelled){
            merged.status=old.googleRosterPreviousStatus||'pending';
            delete merged.googleRosterPreviousStatus;
          }
        }
        for(const field of ['title','start','end','notes']) if(overrides[field]) merged[field]=old[field];
        if(String(old.notes||'')!==String(old.googleNotes??old.notes??'')) merged.notes=old.notes;
        merged.googleLocalOverrides=overrides;delete merged.googleSyncState;delete merged.googleMissingAt;
        const targetKey=overrides.date?entry.key:converted.key,index=next[entry.key].appts.indexOf(old);
        if(targetKey===entry.key) next[entry.key].appts[index]=merged;
        else{
          next[entry.key].appts.splice(index,1);
          const target=next[targetKey]||(next[targetKey]={appts:[],todos:[],noteItems:[]});
          (target.appts||(target.appts=[])).push(merged);
        }
        stats.updated++;
      }
    }
    for(const [stable,entries] of existing){
      if(seen.has(stable)) continue;
      for(const entry of entries){
        const a=entry.appointment;
        if(entry.key<result.minKey||entry.key>result.maxKey||!successful.has(String(a.googleCalendarId))) continue;
        a.googleSyncState='missing';a.googleMissingAt=now;stats.missing++;
      }
    }
    return {data:next,...stats,total:seen.size};
  }

  // Transfer only unfinished tasks from eligible past days. Keep completed history,
  // original task IDs, destination tasks and every non-to-do record intact.
  function rolloverPendingTodos(data,targetKey,sinceKey){
    const validKey=/^\d{4}-\d{2}-\d{2}$/;
    if(!isObject(data)||!validKey.test(targetKey)||!validKey.test(sinceKey)) throw new Error('Invalid automatic to-do rollover date.');
    const sources=Object.keys(data).filter(key=>
      validKey.test(key)&&key>=sinceKey&&key<targetKey&&
      Array.isArray(data[key]?.todos)&&data[key].todos.some(t=>isObject(t)&&t.status!=='completed')
    ).sort();
    if(!sources.length) return {data,moved:0};
    const next=clone(data);
    const destination=next[targetKey]||(next[targetKey]={appts:[],todos:[],noteItems:[]});
    if(!Array.isArray(destination.todos)) throw new Error('Destination to-do list is invalid.');
    const ids=new Set(destination.todos.filter(isObject).map(t=>t.id).filter(Boolean));
    let moved=0;
    for(const key of sources){
      const remaining=[];
      for(const task of next[key].todos){
        if(!isObject(task)||task.status==='completed'){remaining.push(task);continue;}
        if(!task.id||!ids.has(task.id)){
          destination.todos.push(task);
          if(task.id) ids.add(task.id);
        }
        moved++;
      }
      next[key].todos=remaining;
    }
    return {data:next,moved};
  }
  return {validateBackup,moveMonth,googleLinkage,editedAppointment,selectMumCalendars,selectOwnPrimaryCalendar,mergeGoogleCalendar,rolloverPendingTodos};
});
