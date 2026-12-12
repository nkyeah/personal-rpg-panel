import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
globalThis.window=globalThis;
await mkdir('.tmp-resolution',{recursive:true});
await esbuild.build({stdin:{contents:"export * from './src/requestQueue';export * from './src/llmClient';",resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',outfile:'.tmp-resolution/queue.mjs'});
const {AdaptiveRequestQueue,RequestFailure,WorkPaused,OutputTruncated,JsonLlmClient,mapConcurrent,retryAfter}=await import(pathToFileURL(resolve('.tmp-resolution/queue.mjs')));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let passed=0;
const test=async(name,fn)=>{await fn();passed++;console.log(`PASS ${name}`);};
const endpoint={id:'test',url:'https://example.invalid/chat/completions',name:'test',apiKey:'not-a-real-key',model:'mock',enabled:true,priority:1};
const answer={status:200,json:{choices:[{finish_reason:'stop',message:{content:'{"ok":true}'}}]}};

await test('global cap + ordered results across 256 tasks',async()=>{
  const q=new AdaptiveRequestQueue(32);let active=0,peak=0;
  const output=await Promise.all(Array.from({length:256},(_,i)=>q.run(async()=>{active++;peak=Math.max(peak,active);await sleep(2+i%3);active--;return i;})));
  assert.deepEqual(output,Array.from({length:256},(_,i)=>i));assert.ok(peak<=32&&peak>8);assert.equal(q.metrics.succeeded,256);
});
await test('64 concurrent physical requests supported when fully opened',async()=>{
  const q=new AdaptiveRequestQueue(64,false);let peak=0,active=0;
  await Promise.all(Array.from({length:128},()=>q.run(async()=>{peak=Math.max(peak,++active);await sleep(3);active--;})));
  assert.equal(peak,64);
});
await test('429 respects Retry-After, reduces concurrency, retries once then succeeds',async()=>{
  const q=new AdaptiveRequestQueue(8);let calls=0;const times=[];
  const client=new JsonLlmClient(q,async()=>{times.push(Date.now());return ++calls===1?{status:429,headers:{'Retry-After':'1'},json:{}}:answer;},[endpoint],'mock',1000,async()=>{});
  assert.deepEqual(await client.chat('x'),{ok:true});assert.equal(calls,2);assert.ok(times[1]-times[0]>=950);assert.equal(q.metrics.rateLimited,1);assert.equal(q.metrics.limit,4);
});
await test('503 and network errors recover with bounded retries',async()=>{
  for(const mode of ['503','network']){const q=new AdaptiveRequestQueue(2);let calls=0;
    const client=new JsonLlmClient(q,async()=>{if(++calls===1){if(mode==='network')throw Error('secret transport details');return {status:503,json:{}};}return answer;},[endpoint],'mock',1000,async()=>{});
    assert.deepEqual(await client.chat('x'),{ok:true});assert.equal(calls,2);assert.equal(q.metrics.retries,1);
  }
});
await test('401/402 fail fast; queued jobs do not keep calling disabled endpoint',async()=>{
  for(const status of [401,402]){let calls=0;const q=new AdaptiveRequestQueue(1);
    const client=new JsonLlmClient(q,async()=>{calls++;return {status,json:{}};},[endpoint],'mock',1000,async()=>{});
    const result=await Promise.allSettled(Array.from({length:20},()=>client.chat('x')));
    assert.ok(result.every(r=>r.status==='rejected'));assert.equal(calls,1);assert.equal(q.metrics.retries,0);
  }
});
await test('configured endpoint failover works',async()=>{
  const q=new AdaptiveRequestQueue(2);let calls=0;
  const client=new JsonLlmClient(q,async request=>{calls++;return request.url.includes('backup')?answer:{status:401,json:{}};},[endpoint,{...endpoint,id:'backup',url:'https://backup.invalid',priority:2}],'mock',1000,async()=>{});
  assert.deepEqual(await client.chat('x'),{ok:true});assert.equal(calls,2);
});
await test('malformed JSON retries three times maximum; truncation is not blindly retried',async()=>{
  for(const truncated of [false,true]){const q=new AdaptiveRequestQueue(2);let calls=0;
    const client=new JsonLlmClient(q,async()=>{calls++;return {status:200,json:{choices:[{finish_reason:truncated?'length':'stop',message:{content:'{bad'}}]}};},[endpoint],'mock',1000,async()=>{});
    if(truncated) await assert.rejects(client.chat('x'),OutputTruncated);
    else await assert.rejects(client.chat('x'),error=>{
      assert(error instanceof RequestFailure);assert.equal(error.message,'Model returned invalid JSON.');
      assert.equal(error.retryable,true);assert.equal(error.status,200);return true;
    });
    assert.equal(calls,truncated?1:3);assert.equal(q.metrics.retries,truncated?0:2);
  }
});
await test('timeout retains physical slot, opens circuit, rejects queue; late result cannot restart work',async()=>{
  const q=new AdaptiveRequestQueue(1);let finish,started=0;
  const pending=q.run(()=>{started++;return new Promise(r=>{finish=r;});},20);
  const queued=q.run(async()=>{started++;return 2;},200);
  const settled=await Promise.allSettled([pending,queued]);
  assert.ok(settled.every(r=>r.status==='rejected'));assert.equal(started,1);assert.equal(q.metrics.active,1);
  assert.throws(()=>q.begin(4),/still running/);finish(123);await sleep(5);
  assert.equal(q.metrics.active,0);assert.equal(q.metrics.succeeded,0);assert.equal(started,1);
  q.begin(4);assert.equal(await q.run(async()=>42),42);
});
await test('sustained outage opens circuit after 8 transient failures',async()=>{
  const q=new AdaptiveRequestQueue(16);let calls=0;
  const result=await Promise.allSettled(Array.from({length:40},()=>q.run(async()=>{calls++;throw new RequestFailure('outage',true,503);})));
  assert.ok(result.every(r=>r.status==='rejected'));assert.equal(calls,8);assert.equal(q.isOpen,true);
});
await test('bounded mapper drains inflight work on failure; no late writes',async()=>{
  let active=0;
  await assert.rejects(mapConcurrent([0,1,2,3,4],3,async i=>{active++;await sleep(i===0?1:20);active--;if(i===0)throw Error('fail');return i;}));
  assert.equal(active,0);
});
await test('Retry-After date/seconds parsing and external cancellation',async()=>{
  assert.equal(retryAfter({'retry-after':'2'}),2000);assert.equal(retryAfter({'Retry-After':'invalid'}),0);
  assert.ok(retryAfter({'Retry-After':new Date(Date.now()+5000).toUTCString()})>3000);
  const q=new AdaptiveRequestQueue(1);q.open(new Error('unloaded'));await assert.rejects(q.run(async()=>1),/unloaded/);
});
await test('paused client preserves actual reason; never reports no enabled endpoint',async()=>{
  const q=new AdaptiveRequestQueue(2);q.open(new WorkPaused('timed out while extracting',true));let calls=0;
  const client=new JsonLlmClient(q,async()=>{calls++;return answer;},[endpoint],'mock');
  await assert.rejects(client.chat('x'),e=>e instanceof WorkPaused && /timed out/.test(e.message));assert.equal(calls,0);
});
await test('recovery waits for physical completion, halves concurrency, retains metrics and is capped',async()=>{
  const q=new AdaptiveRequestQueue(8);let finish;
  await assert.rejects(q.run(()=>new Promise(r=>{finish=r;}),10),WorkPaused);
  assert.equal(await q.recover(5,0),false,'a hung transport cannot be abandoned');
  const recovery=q.recover(500,0);setTimeout(()=>finish(answer),10);
  assert.equal(await recovery,true);assert.equal(q.metrics.limit,4);assert.equal(q.metrics.recoveries,1);
  assert.equal(q.metrics.timedOut,1);assert.equal(q.metrics.succeeded,0);
  assert.equal(await q.run(async()=>42),42);
  q.open(new WorkPaused('outage',true));assert.equal(await q.recover(5,0),true);
  q.open(new WorkPaused('outage',true));assert.equal(await q.recover(5,0),false);
  q.begin(8);q.open(new Error('plugin unloaded'));assert.equal(await q.recover(5,0),false);
});
await test('unload during recovery never reopens the queue',async()=>{
  const q=new AdaptiveRequestQueue(2);q.open(new WorkPaused('timeout',true));
  const recovery=q.recover(5,20);q.open(new Error('unloaded'));
  assert.equal(await recovery,false);assert.equal(q.isOpen,true);
});
await test('valid JSON with wrong schema retries rather than silently succeeding',async()=>{
  let calls=0,validations=0;const q=new AdaptiveRequestQueue(2),sent=[];
  const client=new JsonLlmClient(q,async request=>{calls++;sent.push(JSON.parse(request.body));return answer;},[endpoint],'mock',1000,async()=>{});
  await assert.rejects(client.chat('x',v=>{validations++;return Array.isArray(v.mentions);}),error=>{
    assert(error instanceof RequestFailure);assert.equal(error.message,'Model returned JSON with an invalid schema.');
    assert.equal(error.retryable,true);assert.equal(error.status,200);return true;
  });
  assert.equal(calls,3);assert.equal(validations,3);assert.equal(q.metrics.retries,2);
  assert(sent.every(request=>request.messages.length===2));
  assert.deepEqual(sent[1].messages,sent[0].messages);assert.deepEqual(sent[2].messages,sent[0].messages);
});
await test('schema retry returns only the subsequently validated structured response',async()=>{
  let calls=0;const q=new AdaptiveRequestQueue(2);
  const client=new JsonLlmClient(q,async()=>{
    calls++;return calls===1?answer:{status:200,json:{choices:[{finish_reason:'stop',message:{content:'{"mentions":[]}'}}]}};
  },[endpoint],'mock',1000,async()=>{});
  assert.deepEqual(await client.chat('x',value=>Array.isArray(value.mentions)),{mentions:[]});
  assert.equal(calls,2);assert.equal(q.metrics.retries,1);
});
await test('schema feedback retries include rejected JSON and the exact unknown-parent validation reason',async()=>{
  const invalid={assignments:[{id:'unet',parents:['missing-topic']}]};
  const valid={assignments:[{id:'unet',parents:['segmentation-topic']}]};
  const prompt='Place observed technologies in the existing segmentation-topic.';
  let calls=0,feedbackCalls=0,reason='';const sent=[],q=new AdaptiveRequestQueue(2);
  const client=new JsonLlmClient(q,async request=>{
    calls++;const body=JSON.parse(request.body);sent.push(body);
    if(calls===1) assert.equal(body.messages.length,2);
    else {
      assert.deepEqual(body.messages.slice(0,2),sent[0].messages);
      assert.deepEqual(body.messages[2],{role:'assistant',content:JSON.stringify(invalid)});
      assert.equal(body.messages[3].role,'user');
      assert(body.messages[3].content.includes('Unknown parent missing-topic for unet.'));
      assert.equal(body.messages.length,4);
    }
    return {status:200,json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(calls===1?invalid:valid)}}]}};
  },[endpoint],'mock',1000,async()=>{});
  const result=await client.chat(prompt,value=>{
    const parent=value.assignments?.[0]?.parents?.[0];
    reason=parent==='segmentation-topic'?'':`Unknown parent ${parent} for unet.`;
    return !reason;
  },{validationError:()=>{feedbackCalls++;return reason;}});
  assert.deepEqual(result,valid);assert.equal(calls,2);assert.equal(feedbackCalls,1);assert.equal(q.metrics.retries,1);
});
await test('DeepSeek hybrid models keep thinking controls through configured proxy URLs and default-model fallback',async()=>{
  for(const model of ['deepseek-flash','deepseek-v4-flash-0731','DeepSeek-V4.1-Flash','deepseek-v4-pro','']){
    const sent=[],q=new AdaptiveRequestQueue(2);
    const client=new JsonLlmClient(q,async request=>{sent.push(JSON.parse(request.body));return answer;},[{...endpoint,model}],'deepseek-flash');
    await client.chat('Extract a real note');
    await client.chat('Verify proposed merges using source evidence');
    await client.chat('Review component placements',undefined,{thinking:'enabled'});
    await client.chat('Verify proposed merges using source evidence',undefined,{thinking:'disabled'});
    assert.deepEqual(sent.map(body=>body.thinking),[{type:'disabled'},{type:'enabled'},{type:'enabled'},{type:'disabled'}]);
    assert(sent.every(body=>body.model===(model||'deepseek-flash')));
  }
});
await test('unrelated models and legacy proxy models keep their existing request bodies',async()=>{
  for(const model of ['mock','gpt-5','claude-sonnet-4','deepseek-r1','deepseek-chat','deepseek-v3']){
    let sent;const q=new AdaptiveRequestQueue(2);
    const client=new JsonLlmClient(q,async request=>{sent=JSON.parse(request.body);return answer;},[{...endpoint,model}],'mock');
    await client.chat('Extract a note',undefined,{thinking:'disabled'});
    assert.equal(Object.hasOwn(sent,'thinking'),false,model);
    assert.equal(sent.model,model);
  }
});
await test('official DeepSeek endpoint retains its existing explicit thinking control',async()=>{
  const sent=[],q=new AdaptiveRequestQueue(2);
  const client=new JsonLlmClient(q,async request=>{sent.push(JSON.parse(request.body));return answer;},[{...endpoint,url:'https://api.deepseek.com/chat/completions',model:'deepseek-chat'}],'mock');
  await client.chat('Extract a note');
  await client.chat('Verify proposed merges with source evidence');
  assert.deepEqual(sent.map(body=>body.thinking),[{type:'disabled'},{type:'enabled'}]);
});
await test('a new workload warms concurrency again while preserving active requests, queued work and metrics',async()=>{
  const q=new AdaptiveRequestQueue(32);
  await Promise.all(Array.from({length:128},()=>q.run(async()=>{await sleep(1);})));await sleep(0);
  assert(q.metrics.limit>8);
  const before=q.metrics;
  let finish;const gate=new Promise(resolve=>{finish=resolve;});
  const work=Array.from({length:64},(_,index)=>q.run(async()=>{await gate;return index;}));
  const active=q.metrics.active;
  q.resetAdaptiveWindow();
  assert.equal(q.metrics.limit,8);
  assert.equal(q.metrics.active,active);
  assert.equal(q.metrics.started,before.started+active);
  assert.equal(q.metrics.succeeded,before.succeeded);
  finish();
  assert.deepEqual(await Promise.all(work),Array.from({length:64},(_,index)=>index));await sleep(0);
  assert.equal(q.metrics.started,before.started+64);
  assert.equal(q.metrics.active,0);
  assert(q.metrics.peakActive<=32);
});
await test('window resets retain fixed concurrency and a paused circuit',async()=>{
  const fixed=new AdaptiveRequestQueue(64,false);fixed.resetAdaptiveWindow();assert.equal(fixed.metrics.limit,64);
  const paused=new AdaptiveRequestQueue(8);paused.open(new Error('service paused'));paused.resetAdaptiveWindow();
  assert.equal(paused.isOpen,true);await assert.rejects(paused.run(async()=>1),/service paused/);
});
await test('slow successful requests stop aggressive concurrency growth without losing results or counts',async()=>{
  const q=new AdaptiveRequestQueue(32);
  await Promise.all(Array.from({length:128},()=>q.run(async()=>{await sleep(1);})));await sleep(0);
  assert(q.metrics.limit>8);
  const before=q.metrics,originalNow=Date.now;let now=originalNow();
  Date.now=()=>now;
  try {assert.equal(await q.run(async()=>{now+=31000;return 'complete';},60000),'complete');}
  finally {Date.now=originalNow;}
  assert(q.metrics.limit<=8);
  assert.equal(q.metrics.succeeded,before.succeeded+1);
  assert.equal(q.metrics.failed,0);
});
await test('thinking and output-budget changes reset the adaptive window once per workload',async()=>{
  const q=new AdaptiveRequestQueue(32),reset=q.resetAdaptiveWindow.bind(q);let resets=0;
  q.resetAdaptiveWindow=()=>{resets++;reset();};
  const client=new JsonLlmClient(q,async()=>answer,[{...endpoint,model:'deepseek-flash'}],'deepseek-flash');
  await client.chat('Extract one');await client.chat('Extract two');assert.equal(resets,1);
  await client.chat('Large catalog',undefined,{maxTokens:16384});assert.equal(resets,2);
  await client.chat('Verify proposed merges A');await client.chat('Verify proposed merges B');assert.equal(resets,3);
  await client.chat('Discover relations');assert.equal(resets,4);
  assert.equal(q.metrics.succeeded,6);
});
await test('truncated output can use the configured fallback without repeating the same endpoint',async()=>{
  const sent=[],q=new AdaptiveRequestQueue(2);
  const client=new JsonLlmClient(q,async request=>{
    sent.push(request.url);
    return request.url.includes('backup')?answer:{status:200,json:{choices:[{finish_reason:'length',message:{content:'{partial'}}]}};
  },[endpoint,{...endpoint,id:'backup',url:'https://backup.invalid',priority:2}],'mock',1000,async()=>{});
  assert.deepEqual(await client.chat('Large catalog'),{ok:true});
  assert.deepEqual(sent,[endpoint.url,'https://backup.invalid']);assert.equal(q.metrics.retries,0);
});
await test('exhausted fallbacks preserve truncation so extraction can subdivide its input',async()=>{
  for(const backupStatus of [200,401]){
    let calls=0;const q=new AdaptiveRequestQueue(2);
    const client=new JsonLlmClient(q,async request=>{
      calls++;
      if(request.url.includes('backup')&&backupStatus===401)return {status:401,json:{}};
      return {status:200,json:{choices:[{finish_reason:'length',message:{content:'{partial'}}]}};
    },[endpoint,{...endpoint,id:'backup',url:'https://backup.invalid',priority:2}],'mock',1000,async()=>{});
    await assert.rejects(client.chat('Extract a long file'),OutputTruncated);
    assert.equal(calls,2);assert.equal(q.metrics.retries,0);
  }
});
console.log(`${passed} request robustness tests passed`);
