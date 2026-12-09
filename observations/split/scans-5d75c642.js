import {s as select,n as node,m as minuteText,a as actionLabel,b as button,l as label,c as listTable,d as api,p as phaseLabel,e as scopeLabel}from'./overview-fd0b34c3.js';const key='cargo-handoff-draft-v1';

function readPending(storage) {
  try {
    const raw=JSON.parse(storage.getItem(key));
    if (!raw || !Array.isArray(raw.lines) || raw.lines.length>16) return null;
    const valid=raw.lines.every(line=>/^C\d{5}$/.test(line.barcode) &&
      ['load','receive','hold','relabel','release'].includes(line.action) && typeof line.reason==='string' &&
      typeof line.replacement==='string' &&
      (line.action==='relabel' ? /^C\d{5}$/.test(line.replacement) : line.replacement===''));
    if (!valid || !Number.isInteger(raw.at) || raw.at<0 || raw.at>10080) return null;
    return {station:raw.station,at:raw.at,lines:raw.lines,pending:raw.pending ?? null};
  } catch {
    return null;
  }
}

function savePending(storage,draft,pending) {
  try {
    if (draft.lines.length || pending) storage.setItem(key,JSON.stringify({...draft,pending}));
    else storage.removeItem(key);
  } catch {
    // The active workspace remains usable with a blocked storage area.
  }
}

function localStore() {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}function resultRows(report) {
  const rows=report.events.map(item=>[
    item.barcode,item.id,item.replacement||'—',actionLabel[item.action],
    phaseLabel[item.before.phase]+' → '+phaseLabel[item.after.phase],
    item.scope ? scopeLabel[item.scope] : '本次接受',item.leg]);
  if (report.failures?.length) {
    for (const item of report.failures) {
      rows.push([item.barcode,item.detail?.id ?? '—',item.detail?.replacement ?? '—','待核对',
        item.message,item.detail?.scope ? scopeLabel[item.detail.scope] : '本次不接受','—']);
    }
  }
  return listTable(['扫描号码','货单长期编号','换标新号','动作','业务结果','标签接收','航段'],rows);
}

function receipt(view) {
  const piece=node('section','',{id:'completed','data-receipt':view.number});
  piece.append(node('h3','交接已保存 · '+view.number),resultRows(view),
    node('a','下载凭证',{href:'/api/custody/'+view.number+'.csv',download:'',id:'download'}));
  return piece;
}

function openScans(host,context) {
  const storage=localStore();
  const saved=readPending(storage);
  const station=select('work-station',context.filters.stations);
  if ([...station.options].some(item=>item.value===(saved?.station ?? context.station))) {
    station.value=saved?.station ?? context.station;
  }
  const clock=node('input','',{id:'work-minute',type:'number',min:0,max:10080,value:saved?.at ?? 60});
  const stamp=node('span',minuteText(Number(clock.value)),{id:'work-time'});
  const barcode=node('input','',{id:'barcode',maxlength:24,autocomplete:'off',placeholder:'例如 C10001'});
  const action=select('work-action',Object.entries(actionLabel).map(([id,label])=>({id,label})));
  const reason=select('work-reason',[{id:'damage',label:'包装破损/标签污损'},{id:'document',label:'单据待查'}]);
  const replacement=node('input','',{id:'replacement',maxlength:24,autocomplete:'off',placeholder:'换标新号，例如 C10042'});
  const add=button('加入草稿',addItem,{id:'scan-add'});
  const preview=button('核对交接',review,{id:'preview',class:'primary'});
  const confirm=button('确认整组交接',submit,{id:'confirm',class:'primary'});
  const feedback=node('p','请扫描货件并核对',{id:'scan-status',role:'status'});
  const selection=node('div','',{id:'scanned'});
  const panel=node('div');
  const holder=node('div');
  const controller=new AbortController();
  let lines=saved?.lines ?? [];
  let ready=saved?.pending ?? null;
  let busy=false;
  let ended=false;
  let invalid=false;

  function snapshot() {
    return {station:station.value,at:clock.valueAsNumber,lines:structuredClone(lines)};
  }

  function relabelMode() {
    return action.value==='relabel';
  }

  function buttons() {
    if (ended) return;
    for (const input of [station,clock,barcode,action,add,replacement,...selection.querySelectorAll('button')]) {
      input.disabled=busy;
    }
    reason.disabled=busy || !(action.value==='hold' || relabelMode());
    replacement.disabled=busy || !relabelMode();
    preview.disabled=busy || !lines.length || invalid;
    confirm.disabled=busy || !ready || invalid;
  }

  function edit() {
    ready=null;
    const at=clock.valueAsNumber;
    invalid=!Number.isInteger(at) || at<0 || at>10080;
    stamp.textContent=invalid?'请输入有效的分钟数':minuteText(at);
    panel.replaceChildren();
    feedback.textContent='草稿已变动，请重新核对';
    savePending(storage,snapshot(),ready);
    render();
  }

  function render() {
    selection.replaceChildren();
    if (lines.length) {
      selection.append(listTable(['标签','动作','新号','操作'],lines.map((item,index)=>{
        const cell=node('td');
        cell.append(button('移除',()=>{lines.splice(index,1);edit();},{'aria-label':'移除 '+item.barcode}));
        return [item.barcode,actionLabel[item.action],item.replacement||'—',cell];
      })));
    }
    buttons();
  }

  function addItem() {
    const normalized=barcode.value.normalize('NFKC').trim().toUpperCase();
    if (!/^C\d{5}$/.test(normalized)) {
      feedback.textContent='请扫描形如 C10001 的标签';
      return;
    }
    const isRelabel=relabelMode();
    const next=isRelabel ? replacement.value.normalize('NFKC').trim().toUpperCase():'';
    if (isRelabel && !/^C\d{5}$/.test(next)) {
      feedback.textContent='换标办理须填写有效的新标签号';
      return;
    }
    if (lines.length>=16 || lines.some(row=>row.barcode===normalized || (isRelabel && row.replacement===next))) {
      feedback.textContent=lines.length>=16?'同组最多十六票':'该标签或新号已在草稿中';
      return;
    }
    const value=action.value==='hold' || isRelabel ? reason.value : action.value==='release' ? 'cleared' : '';
    lines.push({barcode:normalized,action:action.value,reason:value,replacement:isRelabel?next:''});
    barcode.value='';
    replacement.value='';
    edit();
    barcode.focus();
  }

  function explain(view) {
    const result=node('section','',{id:'scan-preview','data-ready':view.ready});
    result.append(resultRows(view));
    panel.replaceChildren(result);
  }

  async function review() {
    busy=true;
    ready=null;
    buttons();
    feedback.textContent='正在核对';
    performance.mark('preview-request');
    try {
      const view=await api('/api/preview',{data:snapshot(),signal:controller.signal});
      if (ended) return;
      explain(view);
      if (view.ready) ready={requestId:'op-'+crypto.randomUUID(),draft:view.draft,proof:view.proof};
      feedback.textContent=view.ready?'已核对，可确认':'有货件暂不能交接';
      savePending(storage,snapshot(),ready);
      performance.mark('preview-ready');
    } catch (error) {
      if (!ended) feedback.textContent=error.message;
    } finally {
      busy=false;
      buttons();
    }
  }

  async function submit() {
    if (!ready) return;
    busy=true;
    buttons();
    feedback.textContent='正在保存整组';
    performance.mark('confirm-request');
    try {
      const view=await api('/api/confirm',{data:ready,signal:controller.signal});
      if (ended) return;
      panel.replaceChildren(receipt(view));
      ready=null;
      lines=[];
      savePending(storage,snapshot(),ready);
      feedback.textContent=view.repeated?'已找回此前保存的凭证':'本组交接已确认';
      render();
      await context.refresh();
      performance.mark('confirm-ready');
    } catch (error) {
      if (ended) return;
      if (error.code==='DRAFT_CHANGED') {
        ready=null;
        explain(error.detail);
        feedback.textContent='货态已有变化，请核对后重新确认';
        savePending(storage,snapshot(),null);
      } else feedback.textContent=error.message;
    } finally {
      busy=false;
      buttons();
    }
  }

  holder.append(label('负责站点',station),label('UTC 业务分钟',clock),stamp);
  host.replaceChildren(holder,label('货件扫码',barcode),label('动作',action),label('暂停/换标原因',reason),
    label('换标新号（仅换标办理）',replacement),add,
    selection,preview,confirm,feedback,panel);
  station.addEventListener('change',edit);
  clock.addEventListener('input',edit);
  action.addEventListener('change',buttons);
  barcode.addEventListener('keydown',event=>{if (event.key==='Enter') addItem();});
  replacement.addEventListener('keydown',event=>{if (event.key==='Enter') addItem();});
  if (ready) feedback.textContent='已恢复核对请求，可按原编号确认或找回结果';
  render();
  return ()=>{ended=true;controller.abort();};
}export{openScans};