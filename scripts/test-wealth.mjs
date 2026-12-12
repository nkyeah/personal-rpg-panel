import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
await esbuild.build({entryPoints:['src/wealth.ts'],bundle:true,format:'esm',platform:'node',outfile:'.tmp-resolution/wealth.mjs'});
const w=await import(pathToFileURL(resolve('.tmp-resolution/wealth.mjs')));
const day=(date,finance)=>w.parseWealthDay(JSON.stringify({schema_version:'1.2',date,finance}),`${date}.json`);
const a=day('2026-09-01',[{type:'expense',amount:0.1},{type:'expense',amount:0.2},{type:'income',amount:100}]);
const b=day('2026-09-03',[]);
assert.equal(a.expense,30);assert.equal(a.income,10000);
const s=w.wealthSummary([a,b],'2026-09-01','2026-09-03');assert.equal(s.average,15);assert.equal(s.missingDays,1);assert.equal(s.recordedDays,2);
await esbuild.build({stdin:{contents:"export * from './src/wealthTimeline'; export * from './src/wealthChartRange'; export {smoothWealthPath} from './src/wealthChart';",resolveDir:process.cwd(),loader:'ts'},bundle:true,format:'esm',platform:'node',outfile:'.tmp-resolution/wealth-timeline.mjs'});
const timeline=await import(pathToFileURL(resolve('.tmp-resolution/wealth-timeline.mjs')));
const lifetime=timeline.lifetimeSpending([a,b,day('2026-09-04',[{type:'expense',amount:999}])],'2026-09-03');
assert.equal(lifetime.calendarDays,3);assert.equal(lifetime.recordedDays,2);assert.equal(lifetime.average,10);
assert.equal(timeline.lifetimeSpending([],'2026-09-03').average,null);
const periods=timeline.cashFlowPeriods([a,b],'2026-09-01','2026-09-03','day');
assert.equal(periods[1].recordedDays,0);assert.equal(periods[2].recordedDays,1);
assert.equal(periods[1].income,0);assert.equal(periods[1].expense,0);
assert.deepEqual(timeline.normalizeWealthViewState(),{assetInterval:'month',cashFlowInterval:'day',activityYear:'',categoryMonth:''});
assert.deepEqual(timeline.normalizeWealthViewState({assetInterval:'year',cashFlowInterval:'week',activityYear:'2024',categoryMonth:'2025-12'}),{assetInterval:'year',cashFlowInterval:'week',activityYear:'2024',categoryMonth:'2025-12'});
assert.deepEqual(timeline.normalizeWealthViewState({assetInterval:'invalid',cashFlowInterval:'toString',activityYear:2024,categoryMonth:'2025-13'}),timeline.normalizeWealthViewState());
const sparseBalances=[{date:'2026-09-01',minor:10000,missingDays:0},{date:'2026-09-03',minor:9000,missingDays:1}];
const fullBalances=timeline.carryBalanceDays(sparseBalances,'2026-09-05');
assert.deepEqual(fullBalances.map(point=>point.minor),[10000,10000,9000,9000,9000]);
assert.equal(fullBalances.length,5);assert.equal(sparseBalances.length,2);assert.deepEqual(timeline.carryBalanceDays([],'2026-09-05'),[]);
assert.deepEqual(timeline.carryBalanceDays(sparseBalances,'2026-08-31'),[]);
assert.equal(timeline.periodStart('2026-09-06','week'),'2026-08-31');assert.equal(timeline.periodStart('2026-09-07','week'),'2026-09-07');
assert.equal(timeline.periodStart('2026-02-28','month'),'2026-02-01');assert.equal(timeline.addDays('2024-02-28',1),'2024-02-29');
assert.deepEqual(timeline.monthsBetween('2026-11','2027-02'),['2026-11','2026-12','2027-01','2027-02']);
assert.deepEqual(timeline.balancePeriods([{date:'2026-09-01',minor:200},{date:'2026-09-03',minor:150},{date:'2026-10-01',minor:300}],'month').map(point=>point.minor),[150,300]);
assert.equal(timeline.heatIntensity(0,0),0);assert.equal(timeline.heatIntensity(9900,999900),0.5);
assert.equal(timeline.heatIntensity(-9900,999900),0.5);assert.equal(timeline.heatIntensity(999900,999900),1);
assert.equal(timeline.heatLightness(9900,999900),52);assert.equal(timeline.heatLightness(999900,999900),76);
assert(timeline.heatLightness(100,100000)<timeline.heatLightness(101,100000));
for (const interval of ['day','week','month','year']) {
 const view={interval,end:'',count:30};
 const range=timeline.chartRange(view,'2024-09-01','2026-11-12');
 assert.equal(range.count,30);
 assert.equal(timeline.periodDistance(range.start,range.end,interval),29);
 assert.equal(range.end,timeline.periodStart('2026-11-12',interval));
 const zoomed=timeline.chartRange(timeline.zoomChartRange(range,interval,-120,0.5),'2024-09-01','2026-11-12');
 assert.equal(zoomed.count,24);
 const earliest=timeline.chartRange({...view,count:5,end:'1900-01-01'},'2024-09-01','2026-11-12');
 assert(earliest.end>=earliest.minimumEnd);
 const latest=timeline.chartRange({...view,end:'2100-01-01'},'2024-09-01','2026-11-12');
 assert.equal(latest.end,latest.latest);
}
assert.equal(timeline.shiftPeriod('2026-01-31','month',-1),'2025-12-01');
assert.equal(timeline.shiftPeriod('2024-03-01','day',-1),'2024-02-29');
assert.equal(timeline.shiftPeriod('2024-02-29','year',1),'2025-01-01');
const anchored=timeline.chartRange({interval:'day',end:'2026-08-31',count:30},'2024-09-01','2026-11-12');
for (const fraction of [0,0.25,0.5,0.75,1]) {
 const zoomed=timeline.chartRange(timeline.zoomChartRange(anchored,'day',-120,fraction),'2024-09-01','2026-11-12');
 const before=timeline.shiftPeriod(anchored.start,'day',Math.round((anchored.count-1)*fraction));
 const after=timeline.shiftPeriod(zoomed.start,'day',Math.round((zoomed.count-1)*fraction));
 assert(Math.abs(timeline.periodDistance(before,after,'day'))<=1);
}
const sparse=timeline.chartRange({interval:'year',end:'',count:30},'2026-09-01','2026-09-01');
assert.equal(sparse.count,30);assert.equal(sparse.total,1);assert.equal(sparse.start,'1997-01-01');
const minZoom=timeline.chartRange({interval:'day',end:'',count:-100},'2024-09-01','2026-11-12');assert.equal(minZoom.count,5);
const maxZoom=timeline.chartRange({interval:'day',end:'',count:100000},'2024-09-01','2026-11-12');assert.equal(maxZoom.count,803);
for(const points of [[],[{x:0,y:5}],[{x:0,y:0},{x:10,y:10},{x:11,y:-5},{x:100,y:0}],[{x:0,y:5},{x:2,y:5},{x:8,y:5}]]){
 const path=timeline.smoothWealthPath(points);assert(!/NaN|Infinity/.test(path));
 for(const [index,segment] of path.split(' C').slice(1).entries()){
  const coordinates=segment.split(/[ ,]/).map(Number),low=Math.min(points[index].y,points[index+1].y),high=Math.max(points[index].y,points[index+1].y);
  for(const y of [coordinates[1],coordinates[3],coordinates[5]])assert(y>=low-1e-8&&y<=high+1e-8,'smooth curve must preserve value bounds');
 }
}
console.log('PASS calendar-day lifetime spending, missing-day heatmap, week/month/year boundaries, closing balances and monotone smooth curves');
assert.deepEqual(w.wealthBalances([b,a],'2026-09-01','1000'),[{date:'2026-09-01',minor:109970,missingDays:0},{date:'2026-09-03',minor:109970,missingDays:1}]);
assert.deepEqual(w.wealthBalances([a],'',''),[]);assert.deepEqual(w.wealthBalances([a],'2026-09-02','100'),[]);
for(const amount of [-1,NaN,Infinity,'1e3','1.234',null])assert.throws(()=>day('2026-09-01',[{type:'expense',amount}]));
assert.throws(()=>day('2026-02-30',[]));assert.throws(()=>day('2026-09-01',[{type:'transfer',amount:5}]));assert.throws(()=>day('2026-09-01',[{type:'income',amount:5,currency:'USD'}]));
assert.throws(()=>w.parseWealthDay('{bad','2026-09-01.json'));assert.throws(()=>w.parseWealthDay('{"schema_version":"2"}','2026-09-01.json'));
assert.throws(()=>w.parseWealthDay('{"schema_version":"1.2","date":"2026-09-01"}','2026-09-01.json'));
assert.throws(()=>w.wealthSummary([],'2026-09-02','2026-09-01'));
const note='# Account balance\n\n## Current balance\n- Balance: **200 CNY**\n- Updated: 2026-09-03 12:04 (GMT+8)\n\n## Expected income\n- **Scholarship: 12000 CNY**\n';
const snapshot=w.parseBalanceNote(note,'Account balance.md');assert.equal(snapshot.minor,20000);
const history=w.snapshotBalances([a,b,day('2026-09-04',[{type:'expense',amount:10}])],snapshot);
assert.equal(history.find(p=>p.date==='2026-09-03').minor,20000);assert.equal(history.at(-1).minor,19000);assert(history.find(p=>p.date==='2026-09-01').missingDays>0);
assert.equal(w.parseBalanceNote('# 账户余额\n## 当前余额\n- 余额：**234.56 元**\n- 更新时间：2026-09-19 12:04 (GMT+8)\n## 预计进账\n- 12000 元','账户余额.md').minor,23456);
assert.throws(()=>w.parseBalanceNote('## Expected income\n- Balance: **12000 CNY**\n- Updated: 2026-09-03','bad.md'));
const settled=w.snapshotBalances([day('2026-09-03',[{type:'expense',amount:25}])],snapshot);assert.equal(settled[0].minor,20000,'same-day settled expense is not deducted twice');
await esbuild.build({entryPoints:['src/wealthService.ts'],bundle:true,format:'esm',platform:'node',outfile:'.tmp-resolution/wealth-service.mjs',alias:{obsidian:resolve('scripts/obsidian-test-adapter.mjs')}});
const {WealthService}=await import(pathToFileURL(resolve('.tmp-resolution/wealth-service.mjs')));
const records=new Map(),listeners=new Map();let removed=0,changed=0;
const add=(path,raw)=>records.set(path,{path,extension:path.split('.').at(-1),stat:{size:raw.length},raw});
const body=JSON.stringify({schema_version:'1.2',date:'2026-09-01',finance:[]});
add('daily/2026/09/2026-09-01.json',body);add('elsewhere/2026-09-01.json',body);
const vault={getFiles:()=>[...records.values()],read:async file=>file.raw,on:(event,callback)=>{listeners.set(event,callback);return event;},offref:ref=>{listeners.delete(ref);removed++;}};
const service=new WealthService({vault},()=>({wealthRecordsFolder:'daily'}),async()=>{});
assert.equal((await service.load()).days.length,1);
add('daily/duplicate/2026-09-01.json',body);let loaded=await service.load();assert.equal(loaded.days.length,0);assert.equal(loaded.issues.length,1);
records.delete('daily/duplicate/2026-09-01.json');add('daily/broken.json','{broken');loaded=await service.load();assert.equal(loaded.days.length,1);assert.equal(loaded.issues.length,1);
add('daily/Account balance.md',note);loaded=await service.load();assert.equal(loaded.snapshot.minor,20000);assert.equal(loaded.snapshot.date,'2026-09-03');
add('daily/账户余额.md',note);loaded=await service.load();assert.equal(loaded.snapshot,undefined);assert(loaded.issues.some(issue=>issue.includes('Multiple balance notes')));records.delete('daily/账户余额.md');
records.delete('daily/Account balance.md');add('daily/account-balance.md',note);assert.equal((await service.load()).snapshot.minor,20000);
records.delete('daily/account-balance.md');add('daily/custom-balance.md',note);
const custom=new WealthService({vault},()=>({wealthRecordsFolder:'daily',wealthBalanceNote:'daily/custom-balance.md'}),async()=>{});
assert.equal((await custom.load()).snapshot.minor,20000);
const stop=service.subscribe(()=>changed++);listeners.get('modify')({path:'elsewhere/note.md'});assert.equal(changed,0);listeners.get('create')({path:'daily/2026/09/new.json'});listeners.get('rename')({path:'elsewhere/moved.json'},'daily/2026/09/old.json');assert.equal(changed,2);stop();assert.equal(removed,4);assert.equal(listeners.size,0);

{
	const files = new Map(), callbacks = new Map(), reads = [], unreadable = new Set();
	const settings = { wealthRecordsFolder: 'ledger' };
	let active = 0, peak = 0, enumerations = 0, gate;
	const addFile = (path, raw) => {
		const file = { path, raw, extension: path.split('.').at(-1), stat: { size: raw.length, mtime: 1 } };
		files.set(path, file);
		return file;
	};
	const dayBody = (date, amount) => JSON.stringify({ schema_version: '1.2', date, finance: [{ type: 'expense', amount }] });
	const edit = (file, raw) => {
		file.raw = raw;
		file.stat = { mtime: file.stat.mtime + 1, size: raw.length };
	};
	const cacheVault = {
		getFiles: () => { enumerations++; return [...files.values()]; },
		read: async file => {
			reads.push(file.path); peak = Math.max(peak, ++active);
			try {
				const raw = file.raw;
				if (gate?.path === file.path) {
					const pending = gate; gate = undefined; pending.started(); await pending.until;
				}
				await Promise.resolve();
				if (unreadable.has(file.path)) throw new Error('Temporarily unavailable');
				return raw;
			} finally { active--; }
		},
		on: (event, callback) => { callbacks.set(event, callback); return event; },
		offref: event => callbacks.delete(event),
	};
	const holdRead = path => {
		let started, release;
		const ready = new Promise(resolve => { started = resolve; });
		const until = new Promise(resolve => { release = resolve; });
		gate = { path, started, until };
		return { ready, release };
	};
	const shared = new WealthService({ vault: cacheVault }, () => settings, async () => {});
	for (let day = 1; day <= 12; day++) {
		const date = `2026-10-${String(day).padStart(2, '0')}`;
		addFile(`ledger/2026/${date}.json`, dayBody(date, 1));
	}
	addFile('ledger/Account balance.md', note);
	const startLoad = shared.load();
	assert.equal(shared.load(), startLoad);
	const first = await startLoad;
	assert.equal(enumerations, 1);
	assert.equal(reads.length, 13);
	assert.ok(peak > 1 && peak <= 8, `peak was ${peak}`);
	assert.equal(shared.cached(), first);
	assert.equal(await shared.load(), first);
	assert.equal(reads.length, 13);

	const unsubscribe = shared.subscribe(() => {});
	const changedFile = files.get('ledger/2026/2026-10-01.json');
	// Vault events can invalidate a file even when the filesystem's stat is unchanged.
	changedFile.raw = dayBody('2026-10-01', 2);
	callbacks.get('modify')(changedFile);
	const updated = await shared.load();
	assert.equal(updated.days[0].expense, 200);
	assert.deepEqual(reads.splice(13), [changedFile.path]);
	callbacks.get('modify')({ path: 'ledger' });
	assert.equal(await shared.load(), updated);
	assert.equal(reads.length, 13);
	edit(changedFile, changedFile.raw);
	assert.equal(await shared.load(), updated);
	assert.deepEqual(reads.splice(13), [changedFile.path]);

	edit(changedFile, dayBody('2026-10-01', 3));
	unreadable.add(changedFile.path);
	const retry = await shared.load();
	assert.equal(retry.days[0], updated.days[0]);
	assert.match(retry.issues[0], /Temporarily unavailable/);
	assert.equal(shared.needsReadRetry(retry), true);
	assert.equal(await shared.load(), retry, 'a persistent lock must retain the snapshot and chart data');
	unreadable.clear();
	const recovered = await shared.load();
	assert.equal(recovered.days[0].expense, 300);
	assert.equal(shared.needsReadRetry(recovered), false);
	assert.equal(shared.needsReadRetry(retry), false, 'the prior snapshot no longer needs a retry');
	edit(changedFile, '{invalid');
	const malformed = await shared.load();
	assert.equal(malformed.issues.length, 1);
	assert.equal(shared.needsReadRetry(malformed), false, 'invalid JSON requires an edit, not a retry');
	const balance = files.get('ledger/Account balance.md');
	unreadable.add(balance.path); callbacks.get('modify')(balance);
	const lockedBalance = await shared.load();
	assert.equal(lockedBalance.snapshot, recovered.snapshot);
	assert.equal(shared.needsReadRetry(lockedBalance), true);
	unreadable.clear();
	assert.equal(shared.needsReadRetry(await shared.load()), false);

	edit(changedFile, dayBody('2026-10-01', 4));
	const during = holdRead(changedFile.path);
	const racingLoad = shared.load(); await during.ready;
	edit(changedFile, dayBody('2026-10-01', 5)); during.release();
	assert.equal((await racingLoad).days[0].expense, 500);
	const beforeRename = reads.length;
	const oldPath = changedFile.path;
	files.delete(oldPath); changedFile.path = 'ledger/archive/2026-10-01.json'; files.set(changedFile.path, changedFile);
	callbacks.get('rename')(changedFile, oldPath);
	assert.equal((await shared.load()).days[0].path, changedFile.path);
	assert.deepEqual(reads.slice(beforeRename), [changedFile.path]);
	files.delete(changedFile.path); callbacks.get('delete')(changedFile);
	assert.equal((await shared.load()).days.length, 11);
	assert.equal(reads.length, beforeRename + 1);

	const newDate = '2026-10-13';
	const newFile = addFile(`ledger/${newDate}.json`, dayBody(newDate, 6)); callbacks.get('create')(newFile);
	assert.equal((await shared.load()).days.at(-1).expense, 600);
	assert.deepEqual(reads.slice(beforeRename + 1), [newFile.path]);
	edit(newFile, dayBody(newDate, 7));
	const oldRead = holdRead(newFile.path);
	const switchLoad = shared.load(); await oldRead.ready;
	settings.wealthRecordsFolder = 'other';
	assert.equal(shared.cached(), undefined);
	addFile(`other/${newDate}.json`, dayBody(newDate, 8)); oldRead.release();
	assert.deepEqual((await switchLoad).days.map(day => day.expense), [800]);
	unsubscribe(); assert.equal(callbacks.size, 0);
}
console.log('PASS wealth cache: bounded reads, single-flight, unchanged snapshots, incremental mutations, cold scope switches, and transient read recovery');

// Optional private real-data test; financial records never enter Git.
const folder=process.argv[2];if(folder){const days=[];let independent=0;for(const name of await readdir(folder)){if(!name.endsWith('.json'))continue;const raw=await readFile(resolve(folder,name),'utf8');const parsed=w.parseWealthDay(raw,name);days.push(parsed);independent+=JSON.parse(raw).finance.filter(t=>t.type==='expense').reduce((sum,t)=>sum+Math.round(t.amount*100),0);}assert.equal(days.reduce((sum,d)=>sum+d.expense,0),independent);assert.equal(days.find(d=>d.date==='2026-09-19').expense,1950);console.log(`PASS ${days.length} private real daily records: parsed and reconciled; no source writes`);}
console.log('PASS wealth: exact cents, income/expenses, missing dates, recorded-day averages, baseline, gaps, validation and unsupported currencies');
if(process.argv[3]){const raw=await readFile(process.argv[3],'utf8'),snapshot=w.parseBalanceNote(raw,process.argv[3]);assert.equal(snapshot.minor,Math.round(Number(raw.match(/Balance:\s*\*\*([\d.]+)/)[1])*100));console.log('PASS private balance note: current balance decoded; forecast income excluded');}
