import {CargoError,draftOf,proof,requireCargo} from './schema.js';

export function initialCargo(spec) {
  return new Map([...spec.shipments].map(([id,row])=>[id,{
    id,index:0,phase:'waiting',custodian:spec.legs.get(row.legs[0]).from,
    revision:0,at:null,held:null,label:row.barcode,retired:[],
  }]));
}

export function effectiveLeg(spec,row) {
  return spec.legs.get(spec.shipments.get(row.id).legs[row.index]);
}

function exactStation(station,desired) {
  requireCargo(station===desired,'OTHER_STATION','需要在下一负责站点办理',409,{required:desired});
}

function inWindow(at,first,last) {
  requireCargo(at>=first && at<=last,'WINDOW','超出该段办理时间',409,{first,last});
}

// 全部已启用或曾启用的标签，新号不得与任何货件的标签历史冲突。
function allKnownLabels(current) {
  const labels=new Set();
  for (const row of current.values()) {
    labels.add(row.label);
    for (const item of row.retired) labels.add(item.barcode);
  }
  return labels;
}

function claimNewLabel(current,row,next) {
  requireCargo(next!==row.label,'LABEL_TAKEN','新标签与当前标签相同，无需换标',409,
    {id:row.id,label:row.label});
  requireCargo(!allKnownLabels(current).has(next),'LABEL_TAKEN','新标签已被其他货件或换标记录占用',409,
    {id:row.id,label:row.label});
}

// 扫码身份解析：当前标签直接命中；已停用标签仅在记录的交接范围内可指认同一票。
export function resolveLabel(spec,current,barcode) {
  for (const [id,row] of current) {
    if (row.label===barcode) return {id,row,status:'active'};
    const old=row.retired.find(item=>item.barcode===barcode);
    if (old) return {id,row,status:old.scope==='none'?'retired':'retained',old};
  }
  // 静态目录中的原始标签（未发生换标时）仍可直接指认货件。
  const direct=spec.scans.get(barcode);
  if (direct && current.has(direct)) return {id:direct,status:'active',row:current.get(direct)};
  return {id:undefined,status:'unknown'};
}

function replaceLabel(next,legId,scope,line,station) {
  const retired=[...next.retired,{
    barcode:next.label,replacement:line.replacement,reason:line.reason,scope,
    leg:legId,at:next.at,station,
  }];
  return {...next,label:line.replacement,retired};
}

export function advance(spec,row,work,line) {
  const {station,at}=work;
  const {action,reason}=line;
  const leg=effectiveLeg(spec,row);
  requireCargo(row.at===null || at>=row.at,'PAST_ACTION','不能早于上一交接时刻',409);
  const next={...row,revision:row.revision+1,at};
  if (action==='load') {
    requireCargo(row.phase==='waiting' || row.phase==='arrived','PHASE','货件当前不可装机',409);
    exactStation(station,leg.from);
    inWindow(at,leg.open,leg.closes);
    return {...next,phase:'airborne',custodian:leg.id};
  }
  if (action==='receive') {
    requireCargo(row.phase==='airborne','PHASE','只有已交运货件可接收',409);
    exactStation(station,leg.to);
    inWindow(at,leg.arrival,leg.lastReceive);
    const further=spec.shipments.get(row.id).legs.length>row.index+1;
    return {...next,phase:further?'arrived':'finished',custodian:station,index:row.index+Number(further)};
  }
  if (action==='hold') {
    requireCargo(['waiting','arrived'].includes(row.phase),'PHASE','该货件不能在当前状态暂停',409);
    exactStation(station,row.custodian);
    return {...next,phase:'held',held:{from:row.phase,reason,at}};
  }
  if (action==='relabel') {
    if (row.phase==='airborne') {
      // 已出站航段在途中补标：原标签仍可在本航段到站窗口完成约定接收。
      exactStation(station,leg.from);
      inWindow(at,leg.open,leg.closes);
      return replaceLabel(next,leg.id,'leg',line,station);
    }
    // 未出站时换标：旧标签随换标办理停用，后续交接只认新号。
    requireCargo(['waiting','arrived'].includes(row.phase),'PHASE','该货件不能在当前状态换标',409);
    exactStation(station,row.custodian);
    return replaceLabel(next,leg.id,'none',line,station);
  }
  requireCargo(row.phase==='held','PHASE','该货件没有待解除的暂停',409);
  exactStation(station,row.custodian);
  return {...next,phase:row.held.from,held:null};
}

function labelDetail(found,line) {
  return {
    id:found.id,scanned:line.barcode,label:found.row.label,
    ...(found.old ? {scope:found.old.scope,leg:found.old.leg,replacement:found.old.replacement}:{}),
  };
}

function assessOne(spec,current,work,line,seen) {
  const found=resolveLabel(spec,current,line.barcode);
  requireCargo(found.id,'UNKNOWN_LABEL','找不到该扫码标签',404);
  const key=found.id;
  if (found.status==='retired') {
    throw new CargoError('LABEL_RETIRED','旧标签已停用，不在本次交接允许范围内，请改用新标签',409,
      labelDetail(found,line));
  }
  if (found.status==='retained') {
    // 出站货件的旧号仅允许在记录航段的接收站、接收窗口内做接收。
    const retainedLeg=spec.legs.get(found.old.leg);
    if (line.action!=='receive' || work.station!==retainedLeg.to ||
      effectiveLeg(spec,found.row).id!==found.old.leg) {
      throw new CargoError('LABEL_SCOPE','旧标签仅限约定航段的到站接收，本次交接不接受该标签',409,
        labelDetail(found,line));
    }
  }
  requireCargo(!seen.has(key),'DUPLICATE_DRAFT','同一货件在本组重复扫描（旧号与新号指同一票）',409,
    {id:key,scanned:line.barcode,label:found.row.label});
  if (line.action==='relabel') claimNewLabel(current,found.row,line.replacement);
  seen.add(key);
  const row=current.get(key);
  const next=advance(spec,row,work,line);
  const record=line.action==='relabel'
    ? next.retired.find(item=>item.replacement===line.replacement && item.at===work.at):null;
  return {
    id:key,barcode:line.barcode,label:next.label,action:line.action,reason:line.reason,
    replacement:line.replacement,scope:record?.scope ?? null,station:work.station,
    leg:effectiveLeg(spec,row).id,at:work.at,before:row,after:next,
  };
}

export function inspectDraft(spec,current,input) {
  const draft=draftOf(input);
  requireCargo(spec.stations.has(draft.station),'STATION','站点不存在',404);
  const seen=new Set();
  const events=[];
  const failures=[];
  for (const [index,line] of draft.lines.entries()) {
    try {
      events.push(assessOne(spec,current,draft,line,seen));
    } catch (error) {
      if (!(error instanceof CargoError)) throw error;
      failures.push({index,barcode:line.barcode,code:error.code,message:error.message,
        ...(error.detail ? {detail:error.detail}: {})});
    }
  }
  const ready=failures.length===0;
  return {draft,events,failures,ready,proof:ready ? proof({station:draft.station,events}):null};
}
