import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { build } from 'esbuild';

const {outputFiles} = await build({entryPoints:['src/diaryExtract.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {extractDiary,diaryEvidence} = await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const path = 'Daily/2026-01-01 review.md', today='2026-11-22';
const extract=(body,p=path)=>extractDiary(p,body,today);
const outcomes = [
	['昨天我收到了论文的正式录用通知。','achievement','2025-12-31'],
	['我终于拿到了全国创新竞赛一等奖！','achievement','2026-01-01'],
	['前阵子我完成了第一个声控原型。','breakthrough',''],
	['我在2025年10月加入了学校的机器人实验室。','experience','2025-10'],
	['我在2024年加入了实验室。','experience','2024'],
	['我于2024-02-29正式转向机器人研究。','turning-point','2024-02-29'],
	['我在2025-02-29完成了实验报告。','breakthrough',''],
	['昨天我提交了第一篇论文。','experience','2025-12-31'],
	['前天我完成了第一版可用的演示原型。','breakthrough','2025-12-30'],
	['我去年获得了学院奖学金。','achievement','2025'],
	['我上个月完成了第一个完整原型。','breakthrough','2025-12'],
	['我今年完成了第一个完整原型。','breakthrough','2026'],
	['今年我完成了第一版研究原型。','breakthrough','2026'],
	['本月我正式加入机器人实验室。','experience','2026-01'],
	['I submitted my first paper this year.','experience','2026'],
	['This month I submitted my first paper.','experience','2026-01'],
	['我在2023年至2025年完成了整套平台。','breakthrough',''],
	['我在周三写完了我的第一篇论文。','breakthrough',''],
	['2025年10月我加入了创新实验室。','experience','2025-10'],
	['On October 15, 2025 I finished a prototype.','breakthrough','2025-10-15'],
	['我第一次独立完成了一次公开演讲。','experience','2026-01-01'],
	['Yesterday my paper was accepted.','achievement','2025-12-31'],
	['I finally won a research scholarship.','achievement','2026-01-01'],
	['I submitted my first conference paper.','experience','2026-01-01'],
	['A while ago I completed a working prototype.','breakthrough',''],
	['2025年3月8日我完成了机器人原型。','breakthrough','2025-03-08'],
	['# 复盘\n- [x] 我完成了第一个研究原型。','breakthrough','2026-01-01']
];
for(const [text,category,date] of outcomes){
	const a=extract(text); assert.equal(a.length,1,text); assert.equal(a[0].category,category,text);assert.equal(a[0].date,date,text);assert.ok(text.includes(a[0].quote));assert.match(a[0].id,/^[a-z0-9-]+$/);
}
const negatives = [
	'我准备投稿论文。','希望论文被录用。','如果论文被录用，我就能毕业了。','昨天我尚未完成这个研究项目。','我朋友获得了国际大奖。',
	'老板说他获得了创新奖。','我听说同事论文已经被录用。','I hope my paper was accepted.','My roommate received an award.',
	'I did not finish my prototype.','We may have won the award.','今天吃饭了。','> 我获得了竞赛奖。','- [ ] 我获得了竞赛奖。',
	'---\nsummary: 我获得了一个奖\n---\n无事。','---\n我获得了竞赛奖。\n','<!-- 我获得了竞赛奖。 -->','%% 我获得了竞赛奖。 %%',
	'~~~md\n我获得了奖学金。\n~~~','## 明日计划\n### 学业\n我完成论文答辩。','## 从书里摘录\n我获得了竞赛奖。',
	'我于2027年5月获得了研究奖。','我是否获得了实验室的奖学金？','去年老王获得了竞赛大奖。',
	'摘录：\n我获得了竞赛奖。','明天的目标：\n我获得了竞赛奖。','作者写道：“回首过去。我的论文被录用。后来我离开了。”','一本书里写：“过去。\n我获得了奖学金。\n”',
	'我要提交一篇论文。','我在等待论文的录用通知。','我梦到自己获得了奖学金。','我想完成这个研究项目。'
];
for(const text of negatives) assert.deepEqual(extract(text),[],text);
assert.equal(extract('我已提交论文。','Daily/no date.md')[0]?.date,'');
assert.equal(extract('我获得了竞赛奖。','Daily/2027-01-01.md').length,0);
const raw='我获得了校级设计竞赛奖。', formatted='- **我获得了校级设计竞赛奖**！';
assert.equal(extract(raw)[0].id,extract(formatted)[0].id);
assert.notEqual(extract(raw)[0].id,extract(raw,'Daily/2026-01-02.md')[0].id);
assert.equal(extract(raw+'\n'+formatted).length,1);
assert.equal(extract('## 明日计划\n### 工作\n我获得了竞赛奖。\n## 今日回顾\n'+raw).length,1);
assert.equal(extract('---\r\naliases: []\r\n---\r\n'+raw).length,1);
assert.equal(extract('---\nexcalidraw-plugin: parsed\n---\n# Excalidraw Data\n## Text Elements\n'+raw+' ^tx7hds9\n## Drawing\n我获得了另一个奖。').length,1);
assert.equal(extract('我准备投稿论文。昨天我提交了另一篇论文。').length,1);
console.log('PASS diary extraction: '+(outcomes.length+negatives.length+8)+' curated factuality, date, identity, structure and evidence checks.');

// Optional local QA: print totals only, never raw content, personal titles or paths.
if(process.argv[2]) {
	const base=process.argv[2], files=[];
	async function walk(dir){for(const item of await readdir(dir,{withFileTypes:true})){if(item.name.startsWith('.'))continue;const name=join(dir,item.name);if(item.isDirectory())await walk(name);else if(item.isFile()&&item.name.toLowerCase().endsWith('.md'))files.push(name);}}
	await walk(base);
	const counts={notes:files.length,withCandidates:0,total:0,undated:0,categories:{},negativeCueFlags:0,explicitActor:0,nonExactEvidence:0,notesWithEligiblePassages:0};
	for(const file of files){
		const body=await readFile(file,'utf8'), path=relative(base,file).replaceAll('\\','/');
		const result=extractDiary(path,body,process.argv[3]); if(result.length)counts.withCandidates++;
		if(diaryEvidence(path,body,process.argv[3]).size) counts.notesWithEligiblePassages++;
		for(const e of result){counts.total++;counts.undated+=Number(!e.date);counts.categories[e.category]=(counts.categories[e.category]??0)+1;counts.nonExactEvidence+=Number(!body.includes(e.quote));
			counts.explicitActor+=Number(/我|\b(?:I|we|our|my)\b/i.test(e.quote));counts.negativeCueFlags+=Number(/要去|想要|想去|会不会|待完成|待提交|愿景|假设|明年|预计|预期|期待|计划|拟于|算是|感觉像|没做|往后|之后要|还要|明天|想做|将会|不应该|从未|一点也不|想办法|需要|得先|自己的目标/.test(e.quote));}
	}
	assert.equal(counts.nonExactEvidence,0);console.log('Local diary diagnostics (NOT a human accuracy score): '+JSON.stringify(counts));
}
