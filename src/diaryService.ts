import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import { ensureVaultFolder, moduleDataFolder } from './dataFolders';
import { vaultRelativePath } from './equipmentAi';
import { diaryEvidence } from './diaryExtract';
import { evidenceChanged } from './diaryAnchor';
import type { DiaryCandidate } from './diaryExtract';
import { applyConfirmation, applyEventDate, ID, readJournal, validFields } from './diaryMarkdown';
import type { DiaryEdit, DiaryEvent, DiarySource } from './diaryMarkdown';

type Settings = {dataFolder:string;mainlineDiaryFolders:string[]};
type ReviewCandidate=DiaryCandidate & {origin?:'passage'};
export type DiarySnapshot={events:DiaryEvent[];pending:ReviewCandidate[];missing:string[];files:number;errors:string[];passageReport?:{added:number;more:boolean}};
type Scope = {folder:string; root:string; inputs:string[]; md:string; cache:string};
type RecordCache = {hash:string; items:ReviewCandidate[]; proof?:string};
type Index = {version:1; inputs?:string[]; files:Record<string,RecordCache>; dismissed:string[]; stale:string[]; errors:Record<string,string>};
const blank=():Index=>({version:1,files:{},dismissed:[],stale:[],errors:{}});
const digest=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,'0')).join('');
const within=(file:string,folder:string)=>file.toLowerCase().startsWith(folder.toLowerCase()+'/');
const eligible=(file:string,ctx:Scope)=>file.toLowerCase().endsWith('.md')&&!file.split('/').some(p=>p.startsWith('.'))&&!within(file,ctx.root)&&ctx.inputs.some(p=>file.startsWith(p+'/'));
const object=(x:unknown):x is Record<string,unknown>=>!!x && typeof x==='object'&&!Array.isArray(x);
const safePath=(x:unknown):x is string=>typeof x==='string'&&vaultRelativePath(x)===x&&x.toLowerCase().endsWith('.md');
const stamp=(p:string)=>p.split('/').pop()?.match(/^\d{4}[-.]\d{1,2}[-.]\d{1,2}/)?.[0].replace(/\./g,'-').split('-').map(s=>s.padStart(2,'0')).join('-')??'';

function assertDateNotFuture(date: string): void {
	const now = new Date();
	const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
	if (date > today) throw new Error('Mainline records past events. Choose a date that is not in the future.');
}

function refreshed(allowed:ReturnType<typeof diaryEvidence>,prior?:RecordCache):ReviewCandidate[]{
	const byId=new Map<string,ReviewCandidate>();
	for(const {local,candidate} of allowed.values())if(local&&!byId.has(candidate.id))byId.set(candidate.id,candidate);
	for(const prev of prior?.items??[]){
		const hit=allowed.get(prev.quote);
		if(hit && !hit.local && hit.candidate.id===prev.id && !byId.has(prev.id))
			byId.set(prev.id,{...hit.candidate,category:prev.category,importance:prev.importance,...(prev.origin==='passage'?{origin:'passage'}:{})});
	}
	return [...byId.values()];
}
function decode(raw:string|null):Index{
	if(raw===null)return blank();
	try{
		const j=JSON.parse(raw) as Index;
		if(!j||j.version!==1||!object(j.files)||!object(j.errors)||!Array.isArray(j.dismissed)||!j.dismissed.every(id=>typeof id==='string'&&ID.test(id))||
			!Array.isArray(j.stale)||!j.stale.every(safePath)||!Object.entries(j.errors).every(([p,v])=>safePath(p)&&typeof v==='string'))throw Error();
		if(j.inputs!==undefined&&(!Array.isArray(j.inputs)||!j.inputs.every(p=>typeof p==='string'&&vaultRelativePath(p)===p)))throw Error();
		for(const [path,r] of Object.entries(j.files)) {
			if(!safePath(path)||!r||!/^[0-9a-f]{64}$/.test(r.hash)||!Array.isArray(r.items)||
				!r.items.every(c=>c&&validFields(c)&&c.path===path&&typeof c.quote==='string'&&!!c.quote.trim()&&typeof c.id==='string'&&ID.test(c.id)))throw Error();
		}
		return j;
	}catch{throw new Error('The diary review cache is damaged or unsupported. No changes were written; check diary-review-v1.json.');}
}

/** Local diary storage. Confirmations and date edits update Mainline.md. */
export class DiaryService {
	private queue:Promise<unknown>=Promise.resolve();
	private running=0;
	constructor(private app:App, private settings:()=>Settings){}
	get busy():boolean{return this.running>0;}
	private scope():Scope{
		const s=this.settings(),root=vaultRelativePath(s.dataFolder),folder=moduleDataFolder(root,'mainline');
		return {root,folder,inputs:[...new Set(s.mainlineDiaryFolders.map(vaultRelativePath))],md:folder+'/Mainline.md',cache:folder+'/diary-review-v1.json'};
	}
	private run<T>(fn:(ctx:Scope)=>Promise<T>):Promise<T>{
		const ctx=this.scope();
		this.running++;
		const task=this.queue.catch(()=>{}).then(()=>fn(ctx)).finally(()=>{this.running--;});
		this.queue=task;return task;
	}
	private file(path:string):TFile|null {
		const file=this.app.vault.getAbstractFileByPath(path);if(!file)return null;
		if(!(file instanceof TFile))throw new Error('A folder occupies the expected file: '+path);
		return file;
	}
	private read(path:string):Promise<string|null>{const file=this.file(path);return file?this.app.vault.read(file):Promise.resolve(null);}
	private async write(ctx:Scope,path:string,expected:string|null,next:string):Promise<void>{
		if(expected===next)return;
		this.assertScope(ctx);
		await ensureVaultFolder(this.app.vault,ctx.folder);
		this.assertScope(ctx);
		const file=this.file(path);
		if(file) await this.app.vault.process(file,raw=>{
			this.assertScope(ctx);
			if(raw!==expected) throw new Error('Mainline changed in another view. Reload before retrying.');
			return next;
		});
		else if(expected===null) await this.app.vault.create(path,next);
		else throw new Error('The file moved or was deleted. Reload before retrying.');
	}
	private assertScope(ctx:Scope):void{
		const s=this.settings();
		if(vaultRelativePath(s.dataFolder)!==ctx.root || JSON.stringify([...new Set(s.mainlineDiaryFolders.map(vaultRelativePath))])!==JSON.stringify(ctx.inputs))
			throw new Error('The diary settings changed. Start the operation again.');
	}
	private snapshot(ctx:Scope,idx:Index,events:DiaryEvent[]):DiarySnapshot{
		const missing=new Set<string>(), consumed=new Set(idx.dismissed),stale=new Set(idx.stale);
		for(const e of events)for(const src of e.sources) {
			consumed.add(src.id);
			if(!eligible(src.path,ctx)||!(this.app.vault.getAbstractFileByPath(src.path) instanceof TFile)||stale.has(src.path))missing.add(src.path);
		}
		const entries=Object.entries(idx.files).filter(([p])=>eligible(p,ctx)&&this.app.vault.getAbstractFileByPath(p) instanceof TFile);
		const pending=entries.filter(([p])=>!idx.errors[p]).flatMap(([,r])=>r.items).filter(c=>!consumed.has(c.id));
		events.sort((a,b)=>(a.date||'z').localeCompare(b.date||'z')||a.id.localeCompare(b.id));
		pending.sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
		return {events,pending,files:entries.length,missing:[...missing],errors:Object.entries(idx.errors).filter(([p])=>eligible(p,ctx)).map(([p,reason])=>p+': '+reason)};
	}
	private async state(ctx:Scope) {
		const [raw,md]=await Promise.all([this.read(ctx.cache),this.read(ctx.md)]);
		return {raw,md,idx:decode(raw),events:readJournal(md,ctx.folder)};
	}
	load():Promise<DiarySnapshot>{return this.run(async ctx=>{const {idx,events}=await this.state(ctx);return this.snapshot(ctx,idx,events);});}
	listDiaries():string[]{
		const ctx=this.scope();
		return this.app.vault.getMarkdownFiles().map(f=>f.path).filter(p=>eligible(p,ctx)).sort((a,b)=>stamp(b).localeCompare(stamp(a))||b.localeCompare(a));
	}
	/** An explicit single-note request. Proposals, including manually selected quotes, still require review. */
	discover(path:string,propose:(path:string,body:string)=>Promise<DiaryCandidate[]>):Promise<DiarySnapshot>{return this.run(async ctx=>{
		path=vaultRelativePath(path);if(!eligible(path,ctx))throw new Error('Select a Markdown note inside the configured diary folders.');
		const {idx,raw,events}=await this.state(ctx),file=this.file(path);
		if(!file)throw new Error('The diary note is no longer available.');
		const body=await this.app.vault.read(file),hash=await digest(body);
		this.assertScope(ctx);const proposed=await propose(path,body);this.assertScope(ctx);
		if(await this.read(path)!==body)throw new Error('The diary changed during review. Scan again and retry.');
		if(!Array.isArray(proposed)||proposed.length>60)throw new Error('Invalid diary suggestions.');
		const allowed=diaryEvidence(path,body),base=idx.files[path]?.hash===hash ? [...idx.files[path]!.items] : refreshed(allowed,idx.files[path]);
		const byId=new Set(base.map(c=>c.id)),quotes=new Set(base.map(c=>c.quote.trim()));
		const consumed=new Set([...idx.dismissed,...events.flatMap(e=>e.sources.map(s=>s.id))]);
		for(const e of events)for(const s of e.sources)if(s.path===path)quotes.add(s.quote.trim());
		for(const prior of idx.files[path]?.items??[])if(consumed.has(prior.id))quotes.add(prior.quote.trim());
		const foreignIds=new Set(Object.entries(idx.files).filter(([p])=>p!==path).flatMap(([,r])=>r.items.map(c=>c.id)));
		for(const c of proposed){
			if(!c||!validFields(c)||c.path!==path||typeof c.id!=='string'||!ID.test(c.id)||foreignIds.has(c.id)||
				typeof c.quote!=='string'||!c.quote.trim()||c.quote.length>1600||/[\r\n]/.test(c.quote)||!body.includes(c.quote))throw new Error('A suggestion does not match valid evidence in the selected diary. Nothing was saved.');
			const canonical=allowed.get(c.quote)?.candidate;
			if(!canonical)throw new Error('A suggestion does not match an eligible complete evidence sentence. Nothing was saved.');
			if(!byId.has(canonical.id)&&!quotes.has(c.quote.trim())&&!consumed.has(canonical.id)){
				base.push({...canonical,category:c.category,importance:c.importance});byId.add(canonical.id);quotes.add(c.quote.trim());
			}
		}
		idx.files[path]={hash,items:base};delete idx.errors[path];
		idx.stale=idx.stale.filter(p=>p!==path);
		if(await evidenceChanged(events.flatMap(e=>e.sources.filter(s=>s.path===path)),body,allowed))idx.stale.push(path);
		idx.stale.sort();
		await this.write(ctx,ctx.cache,raw,JSON.stringify(idx));
		return this.snapshot(ctx,idx,events);
	});}
	scan(changedPaths?:readonly string[]):Promise<DiarySnapshot>{return this.run(ctx=>this.scanLocal(ctx,changedPaths,false));}
	scanPassages():Promise<DiarySnapshot>{return this.run(ctx=>this.scanLocal(ctx,undefined,true));}
	private async scanLocal(ctx:Scope,changedPaths:readonly string[]|undefined,wide:boolean):Promise<DiarySnapshot>{
		const {idx,raw,events}=await this.state(ctx),current=new Set<string>(),stale=new Set(idx.stale);
		const changes=changedPaths && JSON.stringify(idx.inputs)===JSON.stringify(ctx.inputs) ? new Set(changedPaths) : null;
		idx.inputs=ctx.inputs;
		const evidence=new Map<string,DiarySource[]>();
		for(const e of events)for(const s of e.sources){const list=evidence.get(s.path)??[];list.push(s);evidence.set(s.path,list);}
		const consumed=new Set([...idx.dismissed,...events.flatMap(e=>e.sources.map(s=>s.id))]),report={added:0,more:false};
		let count=0;const files=this.app.vault.getMarkdownFiles();
		if(wide)files.sort((a,b)=>stamp(b.path).localeCompare(stamp(a.path))||b.path.localeCompare(a.path));
		for(const file of files) {
			const p=file.path;if(!eligible(p,ctx))continue;current.add(p);
			if(changes && idx.files[p] && !changes.has(p) && ![...changes].some(parent=>within(p,parent)))continue;
			try{
				const body=await this.app.vault.read(file),hash=await digest(body);
				if(file.path!==p)throw new Error('File moved');
				const prior=idx.files[p],sources=evidence.get(p),proof=sources?await digest(JSON.stringify(sources)):undefined;
				if(wide || prior?.hash!==hash || idx.errors[p] || prior?.proof!==proof){
					const allowed=diaryEvidence(p,body);
					const items=refreshed(allowed,prior);
					if(wide) {
						const known=new Set(items.map(c=>c.id));let addedHere=0;
						for(const {candidate:c,local} of allowed.values()) {
							if(local||known.has(c.id)||consumed.has(c.id)||sources?.some(s=>s.quote===c.quote))continue;
							if(addedHere>=6||report.added>=60){report.more=true;break;}
							items.push({...c,origin:'passage'});known.add(c.id);report.added++;addedHere++;
						}
					}
					idx.files[p]={hash,items,...(proof ? {proof} : {})};
					stale.delete(p);if(sources && await evidenceChanged(sources,body,allowed))stale.add(p);
				}
				delete idx.errors[p];
			}catch{idx.errors[p]='Could not read or extract this diary. Scan again to retry.';if(evidence.has(p))stale.add(p);}
			if(++count%16===0)await new Promise(resolve=>window.setTimeout(resolve,0));
		}
		for(const p of Object.keys(idx.files))if(!current.has(p))delete idx.files[p];
		for(const p of Object.keys(idx.errors))if(!current.has(p))delete idx.errors[p];
		for(const p of stale)if(!current.has(p)||!evidence.has(p))stale.delete(p);
		idx.stale=[...stale].sort();
		const next=JSON.stringify(idx); if(raw!==null||current.size)await this.write(ctx,ctx.cache,raw,next);
		const snap=this.snapshot(ctx,idx,events);if(wide)snap.passageReport=report;
		return snap;
	}
	confirm(id:string,edits:DiaryEdit={},mergeId?:string):Promise<DiarySnapshot>{return this.run(async ctx=>{
		const {idx,events,md}=await this.state(ctx), snap=this.snapshot(ctx,idx,events);
		// Retrying a confirmation whose response was lost is safe.
		if(events.some(e=>e.sources.some(s=>s.id===id)))return snap;
		const c=snap.pending.find(p=>p.id===id);
		if(!c)throw new Error('This candidate is no longer pending. Rescan the diary folders.');
		const file=this.file(c.path),body=file?await this.app.vault.read(file):null;
		if(body===null||!body.includes(c.quote)||await digest(body)!==idx.files[c.path]?.hash)
			throw new Error('The source diary changed. Scan again before confirming this evidence.');
		if (!mergeId) assertDateNotFuture(edits.date ?? c.date);
		const next=applyConfirmation(md,ctx.folder,c,edits,mergeId);
		const verified=readJournal(next,ctx.folder);
		await this.write(ctx,ctx.md,md,next);
		return this.snapshot(ctx,idx,verified);
	});}

	setDate(id: string, date: string): Promise<DiarySnapshot> {
		return this.run(async ctx => {
			const { idx, md } = await this.state(ctx);
			const next = applyEventDate(md, ctx.folder, id, date);
			assertDateNotFuture(date);
			const events = readJournal(next, ctx.folder);
			await this.write(ctx, ctx.md, md, next);
			return this.snapshot(ctx, idx, events);
		});
	}

	dismiss(id:string):Promise<DiarySnapshot>{return this.run(async ctx=>{
		const {idx,events,raw}=await this.state(ctx),snap=this.snapshot(ctx,idx,events);
		if(!snap.pending.some(c=>c.id===id))return snap;
		idx.dismissed.push(id);await this.write(ctx,ctx.cache,raw,JSON.stringify(idx));
		return this.snapshot(ctx,idx,events);
	});}
	sourceExists(path:string):boolean{
		try{return !!this.file(vaultRelativePath(path))&&path.toLowerCase().endsWith('.md');}catch{return false;}
	}
	openChronicle():Promise<void>{return this.open(this.scope().md);}
	async open(path:string):Promise<void>{
		path=vaultRelativePath(path);const file=this.file(path);
		if(!file||file.extension.toLowerCase()!=='md')throw new Error('The source note is missing or no longer a Markdown file.');
		await this.app.workspace.getLeaf(false).openFile(file);
	}
}
