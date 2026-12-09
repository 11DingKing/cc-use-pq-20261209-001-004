import {strict as assert} from 'node:assert';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {launch} from '../desk/http.js';
import {analyze,collectTrace,setupTrace} from './resources.js';

export async function browser() {
  return chromium.launch({
    executablePath:process.env.CARGO_CHROMIUM ?? '/ms-playwright/chromium-1194/chrome-linux/chrome',
    headless:true,timeout:15000,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking'],
  });
}

export async function openPage(engine,url,load='desktop',errors=[]) {
  const slow=load==='slow';
  const context=await engine.newContext({
    viewport:slow ? {width:390,height:844}:{width:1280,height:900},
    acceptDownloads:true,serviceWorkers:'block',
  });
  try {
    const page=await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(setupTrace);
    const cdp=await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
    await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:slow?95:15,
      downloadThroughput:slow?115000:700000,uploadThroughput:slow?55000:350000});
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:slow?4:1});
    const response=await page.goto(url,{waitUntil:'domcontentloaded'});
    assert.equal(response.status(),200);
    await page.locator('body[data-ready=true]').waitFor();
    return {context,page,cdp,release:await response.headerValue('x-cargo-release')};
  } catch (error) {
    await context.close();
    throw error;
  }
}

export async function draft(page,lines,{station='cgo',at=60,open=true}={}) {
  if (open && !(await page.locator('#side[data-mode="work"]').count())) {
    await page.locator('#scan-open').click();
  }
  await page.locator('#side[data-mode="work"]').waitFor();
  await page.locator('#work-station').selectOption(station);
  await page.locator('#work-minute').fill(String(at));
  for (const row of lines) {
    await page.locator('#work-action').selectOption(row.action);
    if (row.reason) await page.locator('#work-reason').selectOption(row.reason);
    await page.locator('#barcode').fill(row.barcode);
    if (row.replacement) await page.locator('#replacement').fill(row.replacement);
    await page.locator('#scan-add').click();
  }
}

export async function preview(page,ready=true) {
  const answer=page.waitForResponse(response=>response.url().endsWith('/api/preview'));
  await page.locator('#preview').click();
  const result=await answer;
  assert.equal(result.status(),200);
  await page.locator('#scan-preview[data-ready="'+ready+'"]').waitFor();
  const data=await result.json();
  assert.equal(data.ready,ready);
  return data;
}

export async function confirm(page,code=201) {
  const answer=page.waitForResponse(response=>response.url().endsWith('/api/confirm'));
  await page.locator('#confirm').click();
  const response=await answer;
  assert.equal(response.status(),code);
  const result=await response.json();
  if (response.ok()) await page.locator('#completed[data-receipt="'+result.number+'"]').waitFor();
  else await page.locator('#scan-status').getByText(/货态已有变化/).waitFor();
  return result;
}

export async function exercise(engine,directory,load) {
  const work=await mkdtemp(join(tmpdir(),'cargo-browser-'));
  const filename=join(work,'custody.json');
  const extra=load==='slow'?90:0;
  const service=await launch(directory,{extra,filename});
  const errors=[];
  const active=[];
  let restored;
  try {
    const receiver=await openPage(engine,service.url,load,errors);
    active.push(receiver.context);
    assert.equal(receiver.release,service.manifest.id);
    const {page}=receiver;
    assert.equal(await page.locator('[data-cargo]').count(),extra+7);
    await page.locator('[data-detail="lot-001"]').click();
    await page.locator('#detail-current[data-phase=waiting]').waitFor();
    await page.locator('#dismiss').click();
    const competitor=await openPage(engine,service.url,load,errors);
    active.push(competitor.context);
    await draft(competitor.page,[{barcode:'C10001',action:'load'}]);
    await preview(competitor.page);
    await draft(page,[{barcode:'C10001',action:'load'},{barcode:'C10002',action:'load'}]);
    const whole=await preview(page);
    assert.equal(whole.events.length,2);
    await confirm(page);
    await page.locator('#queue[data-revision="1"]').waitFor();
    await page.waitForFunction(()=>performance.getEntriesByName('confirm-ready').length===1);
    const rejected=await confirm(competitor.page,409);
    assert.equal(rejected.detail.failures[0].code,'PHASE');
    const link=page.waitForEvent('download');
    await page.locator('#download').click();
    const file=await link;
    assert.equal(file.suggestedFilename(),'handoff-1.csv');
    const csv=await readFile(await file.path(),'utf8');
    assert.match(csv,/C10001/);
    assert.match(csv,/C10002/);

    // 工况一：货件已出站（airborne），途中补打新号，旧号在约定航段到站仍可接收。
    await page.locator('#dismiss').click();
    await draft(page,[{barcode:'C10003',action:'load'}],{at:60});
    await preview(page);
    await confirm(page);
    await draft(page,[{barcode:'C10003',action:'relabel',reason:'damage',replacement:'C10042'}],{at:100});
    const retained=await preview(page);
    assert.equal(retained.events[0].scope,'leg');
    assert.equal(retained.events[0].label,'C10042');
    assert.equal(retained.events[0].id,'lot-003');
    const retainedReceipt=await confirm(page);
    const retainedCsv=await (await fetch(service.url+'/api/custody/'+retainedReceipt.number+'.csv')).text();
    assert.match(retainedCsv,/lot-003.*C10003.*换标办理.*C10042.*本航段到站接收有效/);
    // 下一站扫旧号可以完成约定接收；同票不会因号码不同被发出两次。
    const duplicate=await (await fetch(service.url+'/api/preview',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({station:'lux',at:600,lines:[
        {barcode:'C10003',action:'receive',reason:'',replacement:''},
        {barcode:'C10042',action:'receive',reason:'',replacement:''}]}),
    })).json();
    assert.equal(duplicate.failures[0].code,'DUPLICATE_DRAFT');
    assert.equal(duplicate.failures[0].detail.id,'lot-003');
    await draft(page,[{barcode:'C10003',action:'receive'}],{station:'lux',at:600});
    const oldReceive=await preview(page);
    assert.equal(oldReceive.events[0].id,'lot-003');
    assert.equal(oldReceive.events[0].barcode,'C10003');
    await confirm(page);
    // 班组在面板上核对扫描号码、长期编号与本次标签接收结论。
    await page.locator('#dismiss').click();
    await page.locator('[data-detail="lot-003"]').click();
    await page.locator('#detail-identity[data-active="C10042"]').waitFor();
    const identity=await page.locator('#detail-identity').textContent();
    assert.match(identity,/货单 lot-003/);
    assert.match(identity,/原始标签 C10003/);
    await page.locator('#dismiss').click();

    // 工况二：未出站换标即停用旧号，范围外旧号必须给出原因，后续只认新号。
    await draft(page,[{barcode:'C10006',action:'relabel',reason:'document',replacement:'C10043'}],{at:40});
    const stopped=await preview(page);
    assert.equal(stopped.events[0].scope,'none');
    const stopReceipt=await confirm(page);
    const retiredPreview=await (await fetch(service.url+'/api/preview',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({station:'cgo',at:50,lines:[
        {barcode:'C10006',action:'load',reason:'',replacement:''}]}),
    })).json();
    assert.equal(retiredPreview.failures[0].code,'LABEL_RETIRED');
    assert.deepEqual(retiredPreview.failures[0].detail,{
      id:'lot-006',scanned:'C10006',label:'C10043',scope:'none',leg:'west-21',replacement:'C10043',
    });
    await page.locator('#dismiss').click();
    // 队列用旧号仍可快速检索到同一票，普通队列响应不携带别名历史。
    await page.locator('#term').fill('C10006');
    await page.locator('#filters button').click();
    await page.locator('[data-cargo="lot-006"][data-phase="waiting"]').waitFor();
    const leanQueue=await (await fetch(service.url+'/api/queue?term=C10006')).json();
    assert.equal(leanQueue.rows[0].barcode,'C10043');
    assert.equal(leanQueue.rows[0].relabeled,true);
    assert.ok(!('retired' in leanQueue.rows[0]) && !('aliases' in leanQueue.rows[0]));
    // 新号正常装机，件数归属不变。
    await draft(page,[{barcode:'C10043',action:'load'}],{at:55});
    await preview(page);
    await confirm(page);
    const pieces=await (await fetch(service.url+'/api/cargo/lot-006')).json();
    assert.equal(pieces.shipment.pieces,5);
    assert.equal(pieces.activeLabel,'C10043');
    assert.equal(pieces.aliases[0].barcode,'C10006');
    await page.locator('#dismiss').click();

    await page.locator('#records-open').click();
    await page.locator('[data-evidence="handoff-1"]').click();
    await page.locator('#evidence-result[data-receipt="handoff-1"]').waitFor();
    assert.match(await page.locator('#evidence-result').textContent(),/C10001.*C10002/);
    const evidence=analyze(await page.evaluate(collectTrace),service.manifest);
    restored=await launch(directory,{filename,extra});
    const reloaded=await fetch(restored.url+'/api/custody/handoff-1');
    assert.equal(reloaded.status,200);
    const history=await reloaded.json();
    assert.equal(history.events[0].after.phase,'airborne');
    assert.equal(history.events.length,2);
    // 重启读档仍能核对换标办理时的号码、归属与旧号接收范围。
    const reloadedMark=await (await fetch(restored.url+'/api/custody/'+retainedReceipt.number)).json();
    assert.equal(reloadedMark.events[0].label,'C10042');
    assert.equal(reloadedMark.events[0].scope,'leg');
    const reloadedStop=await (await fetch(restored.url+'/api/custody/'+stopReceipt.number)).json();
    assert.equal(reloadedStop.events[0].scope,'none');
    const reloadedDetail=await (await fetch(restored.url+'/api/cargo/lot-003')).json();
    assert.equal(reloadedDetail.position.phase,'finished');
    assert.equal(reloadedDetail.activeLabel,'C10042');
    assert.deepEqual(errors,[]);
    return {load,mode:service.manifest.mode,browser:engine.version(),rows:extra+7,evidence,
      api:service.traffic.filter(row=>row.path.startsWith('/api/')),recovered:history.number,
      result:{confirmed:2,laterRejected:rejected.code,downloaded:csv.includes('C10002'),
        retainedScope:retained.events[0].scope,retiredScope:stopped.events[0].scope,
        oldLabelReceipt:oldReceive.events[0].id,duplicateBlocked:duplicate.failures[0].code,
        piecesHeld:pieces.shipment.pieces}};
  } finally {
    for (const context of active) await context.close();
    await restored?.close();
    await service.close();
    await rm(work,{recursive:true,force:true});
  }
}
