import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {demoNetwork} from '../journey/demo.js';
import {draftOf} from '../journey/schema.js';
import {initialCargo,inspectDraft,resolveLabel} from '../journey/handoff.js';
import {cargoDetail,queue} from '../journey/board.js';
import {custody} from '../desk/ledger.js';

const spec=demoNetwork();
const scan=(barcode,action,reason='',replacement='')=>({barcode,action,reason,replacement});
const work=(at,station,...lines)=>({station,at,lines});

function follow(rows,at,station,...items) {
  const view=inspectDraft(spec,rows,work(at,station,...items));
  assert.equal(view.ready,true,JSON.stringify(view.failures));
  const next=new Map(rows);
  for (const event of view.events) next.set(event.id,event.after);
  return {rows:next,view};
}

test('换标输入层要求原因与新号，新号须是合法标签且不得随其他动作提交',()=>{
  const valid=draftOf(work(40,'cgo',scan('C10006','relabel','damage',' c10043 ')));
  assert.deepEqual(valid.lines[0],{barcode:'C10006',action:'relabel',reason:'damage',replacement:'C10043'});
  const bad=[
    work(40,'cgo',scan('C10006','relabel','damage','')),
    work(40,'cgo',scan('C10006','relabel','cleared','C10043')),
    work(40,'cgo',scan('C10006','load','','C10043')),
    work(40,'cgo',scan('C10006','relabel','damage','BAD')),
    work(40,'cgo',{barcode:'C10006',action:'relabel',reason:'damage'}),
  ];
  for (const input of bad) assert.throws(()=>draftOf(input),{code:'INPUT'});
});

test('出站后途中补标：旧号与新号指同一票，旧号仅在约定航段到站接收有效',()=>{
  let rows=initialCargo(spec);
  ({rows}=follow(rows,60,'cgo',scan('C10003','load')));
  const relabel=follow(rows,100,'cgo',scan('C10003','relabel','damage','C10042'));
  rows=relabel.rows;
  const event=relabel.view.events[0];
  assert.equal(event.scope,'leg');
  assert.equal(event.replacement,'C10042');
  assert.equal(event.label,'C10042');
  const row=rows.get('lot-003');
  assert.equal(row.label,'C10042');
  assert.deepEqual(row.retired[0],{
    barcode:'C10003',replacement:'C10042',reason:'damage',scope:'leg',
    leg:'west-21',at:100,station:'cgo',
  });
  assert.equal(resolveLabel(spec,rows,'C10003').status,'retained');
  assert.equal(resolveLabel(spec,rows,'C10042').status,'active');
  // 旧号可在 lux 接收窗口完成约定接收
  assert.equal(inspectDraft(spec,rows,work(600,'lux',scan('C10003','receive'))).ready,true);
  assert.equal(inspectDraft(spec,rows,work(600,'lux',scan('C10042','receive'))).ready,true);
  // 旧号不能用于接收以外的动作，也不能在非接收站使用
  assert.equal(inspectDraft(spec,rows,work(600,'lux',scan('C10003','hold','document'))).failures[0].code,
    'LABEL_SCOPE');
  assert.equal(inspectDraft(spec,rows,work(600,'cgo',scan('C10003','receive'))).failures[0].code,
    'LABEL_SCOPE');
  // 同组扫旧号和新号只能对应一个货件
  const duplicate=inspectDraft(spec,rows,work(600,'lux',
    scan('C10003','receive'),scan('C10042','receive')));
  assert.equal(duplicate.ready,false);
  assert.equal(duplicate.failures[0].code,'DUPLICATE_DRAFT');
  assert.equal(duplicate.failures[0].detail.id,'lot-003');
  // 接收完成后旧号的航段范围耗尽
  ({rows}=follow(rows,600,'lux',scan('C10003','receive')));
  assert.equal(rows.get('lot-003').phase,'finished');
  assert.equal(inspectDraft(spec,rows,work(640,'lux',scan('C10003','hold','document'))).failures[0].code,
    'LABEL_SCOPE');
});

test('未出站换标即停用旧号，范围外旧号给出原因，后续只认新号',()=>{
  let rows=initialCargo(spec);
  const relabel=follow(rows,40,'cgo',scan('C10006','relabel','document','C10043'));
  rows=relabel.rows;
  assert.equal(relabel.view.events[0].scope,'none');
  const failed=inspectDraft(spec,rows,work(50,'cgo',scan('C10006','load')));
  assert.equal(failed.failures[0].code,'LABEL_RETIRED');
  assert.deepEqual(failed.failures[0].detail,{
    id:'lot-006',scanned:'C10006',label:'C10043',scope:'none',leg:'west-21',replacement:'C10043',
  });
  assert.equal(inspectDraft(spec,rows,work(50,'cgo',scan('C10043','load'))).ready,true);
  // 新号不得与任何在用或历史标签冲突
  const taken=inspectDraft(spec,rows,work(55,'cgo',scan('C10002','relabel','damage','C10043')));
  assert.equal(taken.failures[0].code,'LABEL_TAKEN');
  const same=inspectDraft(spec,rows,work(56,'cgo',scan('C10043','relabel','damage','C10043')));
  assert.equal(same.failures[0].code,'LABEL_TAKEN');
  // 暂停中的货件不能换标
  let held=initialCargo(spec);
  ({rows:held}=follow(held,70,'cgo',scan('C10002','hold','damage')));
  assert.equal(inspectDraft(spec,held,work(80,'cgo',scan('C10002','relabel','damage','C10044')))
    .failures[0].code,'PHASE');
});

test('途中换标受办理站点与窗口约束，未知标签与静态目录保持原有错误',()=>{
  let rows=initialCargo(spec);
  ({rows}=follow(rows,60,'cgo',scan('C10003','load')));
  assert.equal(inspectDraft(spec,rows,work(100,'lux',scan('C10003','relabel','damage','C10042')))
    .failures[0].code,'OTHER_STATION');
  assert.equal(inspectDraft(spec,rows,work(161,'cgo',scan('C10003','relabel','damage','C10042')))
    .failures[0].code,'WINDOW');
  assert.equal(inspectDraft(spec,rows,work(100,'cgo',scan('C19999','relabel','damage','C10042')))
    .failures[0].code,'UNKNOWN_LABEL');
});

test('队列保留旧号快速检索但不下发别名历史，详情与凭证保留完整归属',()=>{
  let rows=initialCargo(spec);
  ({rows}=follow(rows,60,'cgo',scan('C10003','load')));
  ({rows}=follow(rows,100,'cgo',scan('C10003','relabel','damage','C10042')));
  const state={rows,revision:2,editions:new Map()};
  const byOld=queue(spec,state,{term:' ｃ１０００３ '});
  assert.deepEqual(byOld.rows.map(row=>[row.id,row.barcode]),[['lot-003','C10042']]);
  assert.equal(byOld.rows[0].relabeled,true);
  assert.ok(!('retired' in byOld.rows[0]) && !('aliases' in byOld.rows[0]));
  assert.equal(queue(spec,state,{term:'C10042'}).rows[0].id,'lot-003');
  const detail=cargoDetail(spec,state,'lot-003');
  assert.equal(detail.activeLabel,'C10042');
  assert.equal(detail.shipment.barcode,'C10003');
  assert.equal(detail.aliases[0].barcode,'C10003');
  assert.equal(detail.aliases[0].replacement,'C10042');
});

test('换标正式凭证、旧号接收与重启读档核对同一货件和件数',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cargo-relabel-ledger-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const filename=join(dir,'custody.json');
  const desk=await custody(demoNetwork(),{filename});
  const command=(requestId,draft)=>{
    const view=desk.preview(draft);
    assert.equal(view.ready,true,JSON.stringify(view.failures));
    return {requestId,draft,proof:view.proof};
  };
  await desk.commit(command('ship',work(60,'cgo',scan('C10003','load'))));
  const relabel=await desk.commit(command('mark',work(100,'cgo',
    scan('C10003','relabel','damage','C10042'))));
  const csv=desk.download(relabel.number);
  assert.match(csv,/lot-003.*C10003.*换标办理.*C10042.*本航段到站接收有效/);
  const receipt=await desk.commit(command('arrive',work(600,'lux',scan('C10003','receive'))));
  assert.equal(receipt.events[0].id,'lot-003');
  assert.equal(receipt.events[0].after.phase,'finished');
  assert.equal(desk.cargo('lot-003').shipment.pieces,7);
  const archived=await readFile(filename,'utf8');
  const restored=await custody(demoNetwork(),{filename});
  assert.equal(await readFile(filename,'utf8'),archived);
  const replayed=restored.receipt(relabel.number);
  assert.equal(replayed.events[0].label,'C10042');
  assert.equal(replayed.events[0].scope,'leg');
  assert.equal(restored.cargo('lot-003').position.phase,'finished');
  assert.equal(restored.cargo('lot-003').activeLabel,'C10042');
  assert.equal(restored.queue({term:'C10003'}).rows[0].barcode,'C10042');
});
