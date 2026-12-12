/** Recheck the context of a human-selected excerpt; never used to discover a new event. */
export async function anchorId(body:string,quote:string):Promise<string> {
	if (!quote.trim() || /[\r\n]/u.test(quote)) throw new Error('Select a nonempty excerpt from one diary line.');
	const text=body.replace(/\r\n?/gu,'\n'), offset=text.indexOf(quote);
	if(offset<0 || text.indexOf(quote,offset+1)>=0) throw new Error('The excerpt must occur exactly once in the source diary.');
	const paragraph=text.split(/\n[\t ]*\n(?:[\t ]*\n)*/u).find(part=>part.includes(quote))?.replace(/^\n+|\n+$/gu,'');
	if (!paragraph) throw new Error('No paragraph matches the excerpt.');
	const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([paragraph,quote])));
	return 'ref-v1-'+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}

export async function evidenceChanged(sources:readonly {id:string;quote:string}[],body:string,allowed:ReadonlyMap<string,unknown>):Promise<boolean>{
	for(const source of sources){
		if(!source.id.startsWith('ref-v1-')) { if(!allowed.has(source.quote))return true; continue; }
		try { if(await anchorId(body,source.quote)!==source.id)return true; } catch { return true; }
	}
	return false;
}
