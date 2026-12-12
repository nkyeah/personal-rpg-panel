import type { DiaryCandidate } from './diaryExtract';
import { vaultRelativePath } from './equipmentAi';

export type DiaryEdit = Partial<Pick<DiaryCandidate, 'date' | 'title' | 'importance' | 'category'>>;
export type DiarySource = { id: string; path: string; quote: string };
export type DiaryEvent = DiaryCandidate & { sources: DiarySource[] };
export const ID = /^[a-zA-Z0-9_-]{1,100}$/;
export const journalHeader = '<!-- personal-rpg:mainline v1 -->';
const intro = '# Mainline\n\n' + journalHeader + '\n\nConfirmed diary events. You can edit the title, date, category and importance here. Keep the block markers intact.\n';
const end = '<!-- mainline:/event -->';
const broken = (): never => { throw new Error('Mainline.md contains an unrecognized or damaged event block. No changes were written. Check the event markers and fields.'); };
const reserved = /<!--\s*(?:personal-rpg:mainline|mainline:)/;
const clean = (value: unknown): value is string => typeof value === 'string' && !Array.from(value).some(c=>c.charCodeAt(0)<32 && c!=='\t') && !reserved.test(value);
const escaped = (s: string) => s.replace(/([\\`*_[\]<>!#|])/g, '\\$1');
const unescapeMd = (s: string) => s.replace(/\\([\\`*_[\]<>!#|])/g, '$1');

const datePrefix = 'Date: ';

function validDate(date: string | undefined): boolean {
	if (typeof date !== 'string' || date !== date.trim()) return false;
	if (date && (!/^\d{4}(?:-(?:0[1-9]|1[012])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/.test(date) || +date.slice(0,4) < 1)) return false;
	return date.length !== 10 || new Date(date + 'T12:00:00Z').toISOString().slice(0, 10) === date;
}

export function validFields(e: DiaryEdit): boolean {
	return validDate(e.date) && clean(e.title) && e.title.trim().length > 0 && e.title.length <= 500 &&
		['experience','achievement','breakthrough','turning-point'].includes(e.category ?? '') &&
		['ordinary','notable','milestone'].includes(e.importance ?? '');
}
function relative(folder: string, path: string): string {
	const from=folder.split('/'), to=path.split('/');
	while (from.length && to.length && from[0]===to[0]) { from.shift(); to.shift(); }
	return '../'.repeat(from.length) + to.map(part => encodeURIComponent(part).replace(/[()]/g, c => c==='('? '%28':'%29')).join('/');
}
function resolveSource(folder: string, url: string): string {
	const stack=folder.split('/');
	for (const part of url.split('/')) {
		if (part==='..') { if (!stack.length) return broken(); stack.pop(); }
		else { const decoded=decodeURIComponent(part); if (!decoded || decoded==='..' || decoded.includes('/') || decoded.includes('\\')) return broken(); stack.push(decoded); }
	}
	const path=vaultRelativePath(stack.join('/'));
	if (!path.toLowerCase().endsWith('.md')) return broken();
	return path;
}
// Obsidian may remove the optional angle brackets when updating links on rename.
function sourcePath(folder:string,line:string):string {
	const link=/^Source: \[Diary note\]\((?:<([^<>]+)>|(.+))\)$/.exec(line);
	if(link)return resolveSource(folder,(link[1]??link[2])!);
	const wiki=/^Source: \[\[([^|\]]+)(?:\|[^\]]*)?\]\]$/.exec(line)?.[1];
	if(wiki){const path=vaultRelativePath(wiki);return path.toLowerCase().endsWith('.md')?path:path+'.md';}
	return broken();
}
type TextRange = {start: number; end: number};
type Block = {event: DiaryEvent; endOffset: number; dateRange: TextRange};
function blocks(raw: string | null, folder: string): Block[] {
	if (raw === null) return [];
	let header = 0, offset=0, block: {id:string;lines:string[];dateRange?:TextRange} | null=null;
	const out: Block[] = [], ids=new Set<string>(), sourceIds=new Set<string>();
	for (const full of raw.match(/[^\n]*(?:\n|$)/g) ?? []) {
		const line=full.replace(/\r?\n$/, '');
		if (line===journalHeader && !block) header++;
		else if (line.startsWith('<!-- mainline:event ') && !block) {
			const id=/^<!-- mainline:event ([\w-]+) -->$/.exec(line)?.[1]; if (!id || !ID.test(id) || ids.has(id)) return broken(); ids.add(id); block={id,lines:[]};
		} else if (block && line===end) {
			const lines=block.lines; const heading=lines.filter(l=>l.startsWith('## '));
			const field=(prefix:string) => {const matches=lines.filter(l=>l.startsWith(prefix)); if(matches.length!==1)return broken(); return matches[0]!.slice(prefix.length).trim();};
			const sources:DiarySource[]=[];
			for(let i=0;i<lines.length;i++) {
				const l=lines[i]!;
				if (!reserved.test(l)) continue;
				const id=/^<!-- mainline:source ([\w-]+) -->$/.exec(l)?.[1];
				const path=sourcePath(folder,lines[++i]??'');
				const quote=lines[++i];
				if (!id || !ID.test(id) || sourceIds.has(id) || !quote?.startsWith('> ') || !quote.slice(2).trim()) return broken();
				sourceIds.add(id); sources.push({id,path,quote:unescapeMd(quote.slice(2))});
			}
			if(heading.length!==1 || !sources.length || !block.dateRange)return broken();
			const date=field(datePrefix), first=sources[0]!;
			const event:DiaryEvent={id:block.id,title:unescapeMd(heading[0]!.slice(3)),date:date==='Unknown'?'':date,category:field('Category: ') as DiaryEvent['category'],
				importance:field('Importance: ') as DiaryEvent['importance'],path:first.path,quote:first.quote,sources};
			if(!validFields(event))return broken();
			out.push({event,endOffset:offset,dateRange:block.dateRange});block=null;
		} else if (block) {
			block.lines.push(line);
			if (line.startsWith(datePrefix)) {
				const value = line.slice(datePrefix.length);
				const start = offset + datePrefix.length + value.length - value.trimStart().length;
				block.dateRange = { start, end: start + value.trim().length };
			}
		}
		else if (reserved.test(line)) return broken();
		offset+=full.length;
	}
	if (header!==1 || block) return broken();
	return out;
}
export function readJournal(raw:string|null, folder:string):DiaryEvent[] { return blocks(raw,folder).map(b=>b.event); }

export function applyEventDate(raw: string | null, folder: string, id: string, date: string): string {
	if (!date || !validDate(date)) throw new Error('Enter a valid date as YYYY, YYYY-MM or YYYY-MM-DD.');
	const block = blocks(raw, folder).find(entry => entry.event.id === id);
	if (!block || raw === null) throw new Error('This event no longer exists. Reload the timeline.');
	if (block.event.date === date) return raw;
	if (block.event.date) throw new Error('This event already has a date. Reload the timeline.');
	const { start, end } = block.dateRange;
	return raw.slice(0, start) + date + raw.slice(end);
}

function sourceText(c:DiaryCandidate,folder:string):string {
	if (!ID.test(c.id) || !clean(c.quote) || !c.quote.trim() || !clean(c.path)) return broken();
	return `<!-- mainline:source ${c.id} -->\nSource: [Diary note](<${relative(folder,vaultRelativePath(c.path))}>)\n> ${escaped(c.quote)}\n`;
}
const normalizeTitle=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,'').trim();
export function applyConfirmation(raw:string|null,folder:string,c:DiaryCandidate,edits:DiaryEdit={},mergeId?:string):string {
	const list=blocks(raw,folder), source=sourceText(c,folder);
	if(list.some(b=>b.event.sources.some(s=>s.id===c.id)))return raw!;
	const e={...c,...edits}; if(!validFields(e))throw new Error('Check the event title, date, category and importance.');
	const target = mergeId ? list.find(b=>b.event.id===mergeId) : list.find(b=>e.date && b.event.date===e.date && normalizeTitle(b.event.title)===normalizeTitle(e.title));
	if(mergeId && !target)throw new Error('That event no longer exists. Reload the timeline.');
	if(target)return raw!.slice(0,target.endOffset)+source+raw!.slice(target.endOffset);
	if(list.some(b=>b.event.id===c.id))return broken();
	return (raw??intro) + '\n' + `<!-- mainline:event ${c.id} -->\n## ${escaped(e.title.trim())}\nDate: ${e.date||'Unknown'}\nCategory: ${e.category}\nImportance: ${e.importance}\n\n${source}${end}\n`;
}
