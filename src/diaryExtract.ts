import { preprocessSourceContent } from './technologyGraph';

export type DiaryCandidate = {
	id: string; date: string; title: string;
	category: 'achievement' | 'experience' | 'breakthrough' | 'turning-point';
	importance: 'ordinary' | 'notable' | 'milestone';
	path: string; quote: string;
};

const intentions = /(?:计划|打算|准备|希望|应该|需要|尚未|还没|并未|没能|未能|未曾|无法|没[有法]|不曾|并没有|未(?:完成|获得|获奖|提交|通过|加入|上线|发表|发布|录用)|不(?:会|能|确定)|如果|假如|假设|可能|争取|有望|有机会|目标|待办|将要|即将|将于|明天|后天|下周|下个月|将来|只要|要是|是否|据说|听说|例如|比如|举例|力争|无缘|落选|谣言|还差|并非|不是|[?？]|\b(?:plan(?:s|ned|ning)?|hop(?:e|ed|ing)|intend(?:ed)?|if|wish|want(?:ed)?|aim(?:ed)?|goal|could|would|should|may|might|will|not|never|without|no longer|to[- ]?do|tomorrow|next (?:month|week|year)|going to|example|almost|nearly|failed to)\b|n['’]t\b)/iu;
const thirdParty = /(?:朋友|同学|同事|室友|师兄|师姐|学长|学姐|导师|同桌|队友|对手|别人|他人|他们|她们|他说|她说|公司的|隔壁|听到|看到|看见|得知|听闻|读到|报道|新闻|转述|原话|讲述|记得他|记得她|(?:^|[，,：:\s])(?:他|她)(?:也|已经|刚刚|终于|今天|昨天|拿|获|顺利|加入|提交|完成|通过|收到)|(?:说|写道|提到|声称|表示|提醒)[道过了]?[：“"']|[“”「」『』"]|\b(?:friend|colleague|roommate|advisor|supervisor|classmate|he|she|they|said|says|heard|advertised|according to|news|read that)\b)/iu;
const skippedSection = /(?:计划|待办|明日|明天|下周|目标|愿望|展望|摘抄|摘录|引用|模板|示例|样例|旁人|新闻|to[- ]?do|plans?|tomorrow|next steps|goals?|wishlist|examples?|template|quotes?|reading list|agenda)/iu;
const output = /(?:作品|原型|系统|平台|应用|插件|产品|项目|网站|版本|开源库|工具|演示|比赛|竞赛|答辩|毕业设计|论文|报告|课题|实验|数据集|模型|首场|首个|首篇|首版|第一(?:场|个|版|篇)|里程碑|难题|瓶颈|故障|关键问题|长期问题)/u;
const enObject = /\b(?:award|scholarship|prize|paper|thesis|project|prototype|platform|product|app|plugin|dataset|model|release|tool|website|tournament|competition|defen[cs]e|dissertation|experiment|breakthrough|conference|team|lab|university|company|position|degree|internship|job|offer|fellowship|business|research|career|major)\b/iu;

function ineligible(text: string): boolean {
	return intentions.test(text) || thirdParty.test(text) || /(?:将会|将(?:于|提交|获得|加入|启动|开始|完成|发布|上线)|能够|才能|能否|想要|想(?:知道|完成|通过|试试|把|去|做|申请)|我(?:们)?要|要(?:完成|提交|实现|加入|发布|拿到|获得|解决)|拟定|预计|期待|明年|明晚|下次|差点|差一点|(?:学习|讨论|了解|研究)如何|(?:等待|等着|等候).{0,12}(?:录用|录取|接收)|申请.{0,10}(?:获奖|奖项)|梦想|梦到|假装|以为|盼望|(?:祝|恭喜).*(?:获|完成)|(?:我|我们)(?:将|想|会|想过)|还要|为了|据称|想象|仍未|暂未|未获|没获|没拿|没通过|未被|拒绝了我|未中|没有|难以|^["'“]|^我(?:爸|妈|哥|姐|弟|妹|儿子|女儿|老婆|老公)|\b(?:imagine|imagined|dreamt|dreamed|pretend|wanted|considering|considered|thinking of|someone else's|my (?:son|daughter|father|mother|boss))\b|^(?:[a-z]+:\/\/|!\[|\[!))/iu.test(text);
}
function classify(text: string): DiaryCandidate['category'] | undefined {
	const cn = text.replace(/^(?:(?:\d{4}[-/.年]\d{1,2}(?:[-/.月]\d{1,2}日?|月)?|\d{4}年|\d{1,2}月\d{1,2}[日号]?|(?:前阵子|前段时间|前些日子|不久前|前天|昨天|昨日|今天|今日|去年|今年|上个月|上月|本月|这个月|这周|最近|当时|上午|下午|晚上|凌晨|早上|早晨|然后|此外|还有就是|另外|也算是|总之)|[\s,:：，、])+)/u,'');
	// Personal milestones and concrete transitions; spare the user "read an article" etc.
	if (/^(?:我(?:们)?(?:也|终于|已经|正式|刚|刚刚|顺利|首次|第一次|今天)?|终于|成功|正式|顺利|第一次|首次)?(?:收到了?|拿到了?|获得了?).{0,24}(?:实习offer|录取书|offer|录取通知书|一等奖|二等奖|三等奖|奖学金|冠军|学位证)/iu.test(cn)) return 'achievement';
	if (/^(?:我(?:们)?(?:也|终于|已经|正式|刚|刚刚|顺利|首次|第一次|今天)?|终于|成功|正式|顺利|第一次|首次)?(?:考完了?|通过了|考过了|结束了|完成了).{0,18}(?:资格考|期末考试|结业考试|面试|实习|毕业答辩)|^(?:我(?:们)?(?:的)?|这场|这次|这段)?(?:.{0,8})(?:比赛|实习|答辩|面试)(?:也|终于|顺利|正式)?(?:结束了|通过了|落幕了)/u.test(cn)) return 'experience';
	if (/^(?:我(?:们)?(?:也|终于|已经|正式|顺利|刚刚|今天|成功)?|终于|成功|正式|顺利|第一次|首次)?(?:跑通了|打通了|部署了|复现了|实现了|做出了|交付了|搭建了|写完了|发布了).{0,75}(?:代码|流程|实验|算法|插件|工具|方案|数据集|论文|系统|平台|模型|游戏|原型|视频|版本|网站|应用|项目)/u.test(cn)) return 'breakthrough';
	if (/^(?:我(?:们)?(?:也|终于|已经|正式|刚|刚刚|顺利|今天)?|终于|成功|正式|顺利)?(?:第一次|首次)(?:现场)?(?:主持|参赛|参展|发表|演讲|作报告|分享|登台|独立完成|主讲|带队|展示|出差)/u.test(cn)) return 'experience';
	const actor = /^(?:我|本人|(?:论文|作品|投稿|项目|产品|插件|团队|网站)(?:已经|正式|终于|成功|顺利|最终|被|获|于|已|上线|发布)|(?:已|终于|成功|正式|顺利|最终|独立|首次|第一次|刚刚|刚|亲自|也|拿到|拿下|获得|获评|荣获|获奖|完成|解决|提交|投出|投稿|通过|收到|加入|入职|入学|毕业|决定|转向|转到|创办|开启|启动|发布|上线|被录取|被录用|被接收|参加|登上|入选|做出|做完|写完|开发|实现|跑通|做了))/u;
	if (actor.test(cn)) {
		if (/(?:录用通知|录取通知|接收通知|获奖通知|(?:正式|已|被)(?:录用|录取|接收)|(?:获评|荣获|入选|拿下|拿到|获得).{0,25}(?:奖|冠军|学位|证书|资助|offer)|(?:产品|网站|插件|应用|平台|新版本).{0,12}(?:正式|成功|已)[经]?(?:发布|上线)|(?:发布|上线)了?.{0,22}(?:首版|第一版|正式版)|通过.{0,12}(?:答辩|资格考试)|毕业了)/iu.test(cn)) return 'achievement';
		if (/(?:决定|正式|已经|最终).{0,12}(?:转向|更换.{0,4}方向|转专业|转行|辞职|离开.{0,4}团队|转到)/u.test(cn)) return 'turning-point';
		if (/(?:提交|投出|投稿|参加)[了过]?.{0,32}(?:论文|稿件|会议|竞赛|比赛|答辩|申请)|(?:论文|稿件|申请).{0,12}(?:已提交|已投出)|(?:加入|入职|入学|创办|启动|开启)[了过]?.{0,30}(?:团队|实验室|学校|大学|公司|项目|实习|课题组|工作室|研究组)/u.test(cn)) return 'experience';
		if (/(?:完成|解决|做出|做完|写完|开发出|实现|跑通|发布|上线|攻克|突破)/u.test(cn) && output.test(cn)) return 'breakthrough';
	}
	if (!/\b(?:I|we|my|our)\b/iu.test(text) || !enObject.test(text)) return;
	if (/\b(?:I|we)\s+(?:(?:finally|successfully|officially|also)\s+)*(?:won|earned|received|secured|graduated|passed)\b/iu.test(text) && /\b(?:award|scholarship|prize|degree|acceptance|admission|fellowship|offer|defen[cs]e)\b/iu.test(text) ||
		/\b(?:my|our)\s+(?:\w+\s+){0,3}(?:paper|project|application|submission) (?:has been |was )(?:officially )?accepted\b/iu.test(text)) return 'achievement';
	if (/\b(?:I|we)\s+(?:finally |officially )?(?:switched|changed|pivoted|left)\b/iu.test(text)) return 'turning-point';
	if (/\b(?:I|we)\s+(?:finally |officially )?(?:joined|started|submitted|entered|launched|defended|presented)\b/iu.test(text)) return 'experience';
	if (/\b(?:I|we)\s+(?:finally |successfully |independently )*(?:built|completed|released|published|shipped|solved|finished)\b/iu.test(text)) return 'breakthrough';
	return undefined;
}

const pad = (n: number) => String(n).padStart(2, '0');
function normalized(y: number, m?: number, d?: number): string {
	if (y < 1900 || y > 2200) return '';
	if (m === undefined) return String(y);
	if (m < 1 || m > 12) return '';
	const month = y + '-' + pad(m);
	if (d === undefined) return month;
	const iso = month + '-' + pad(d);
	const value = new Date(iso + 'T12:00:00Z');
	return Number.isFinite(value.getTime()) && value.toISOString().startsWith(iso) ? iso : '';
}
function dateIn(text: string, diary: string): string {
	if (/(?:\d{4}(?:年|\b)|\d{1,2}(?:月|日|号))\s*(?:到|至|[–—~～]|to|through)\s*\d/iu.test(text) ||
		/(?:这几天|这段时间|前一阵|某年|几年前|某个月|over the years|in recent years)/iu.test(text)) return '';
	const months='january february march april may june july august september october november december'.split(' ');
	const named=text.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(?:(\d{1,2})(?:st|nd|rd|th)?(?:,\s*|\s+))?((?:19|20|21)\d{2})\b/i);
	if(named) return normalized(+named[3]!,months.indexOf(named[1]!.toLowerCase())+1,named[2]?+named[2]:undefined);
	const full = [...text.matchAll(/(?:^|[^\d])((?:19|20|21)\d{2})(?:年|[-/.])\s*(\d{1,2})(?:(?:月|[-/.])\s*(\d{1,2})(?!\d)[日号]?|月)?(?!\d)/gu)];
	if (full.length > 1 || /(?:至|到)\s*\d{1,2}月/u.test(text)) return '';
	if (full[0]) return normalized(+full[0][1]!, +full[0][2]!, full[0][3] ? +full[0][3] : undefined);
	const ref = diary ? new Date(diary + 'T12:00:00Z') : null;
	const md = text.match(/(?:^|[^\d])(\d{1,2})月(?:\s*(\d{1,2})[日号])?/u);
	if (md && ref) {
		if (/(?:去年|前年)/u.test(text)) return normalized(ref.getUTCFullYear() - (/前年/u.test(text) ? 2 : 1), +md[1]!, md[2] ? +md[2] : undefined);
		const guess = normalized(ref.getUTCFullYear(), +md[1]!, md[2] ? +md[2] : undefined);
		return guess > diary ? '' : guess;
	}
	const year = text.match(/(?:^|[^\d])((?:19|20|21)\d{2})(?:年|\b)/u);
	if (year) return normalized(+year[1]!);
	if (/(?:前阵子|前段时间|前些日子|很久以前|以前|过去|当年|之前|曾经|不久前|先前|当时|后来|最近|上周|上星期|上学期|上半年|去年.{0,3}(?:春天|夏天|秋天|冬天)|(?:\d+|[一二两三四五六七八九十几]+)\s*(?:天|年|月|周)前|a while ago|some time ago|in the past|last week|last (?:january|february|march|april|may|june|july|august|september|october|november|december)|previously|recently)/iu.test(text)) return '';
	if (!ref) return '';
	if (/前天|day before yesterday|昨[天日夜晚]|yesterday/iu.test(text)) {
		ref.setUTCDate(ref.getUTCDate() - (/前天|day before yesterday/iu.test(text) ? 2 : 1));return ref.toISOString().slice(0,10);
	}
	if (/今天|今日|今早|\btoday\b/iu.test(text)) return diary;
	if (/前年|去年|last year/iu.test(text)) return String(ref.getUTCFullYear() - (/前年/u.test(text) ? 2 : 1));
	if (/上个月|上月|last month/iu.test(text)) return new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth()-1, 1)).toISOString().slice(0,7);
	if (/本月|这个月|本月份|this month/iu.test(text)) return diary.slice(0,7);
	if (/今年|本年|this year/iu.test(text)) return diary.slice(0,4);
	if (/星期[一二三四五六日天]|周[一二三四五六日天]|这周|本周|last (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|this week/iu.test(text)) return '';
	return ref.toISOString().slice(0,10);
}

function plain(s: string): string {
	return s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[[\]*_~]/g,'').replace(/\s+/g,' ').trim();
}
function hash(s: string): string {
	let a=0x811c9dc5, b=5381;
	for (let i=0;i<s.length;i++){a=Math.imul(a^s.charCodeAt(i),16777619);b=Math.imul(b,33)^s.charCodeAt(i);}
	return (a>>>0).toString(36)+'-'+(b>>>0).toString(36);
}
/** Offers full evidence sentences. No excerpt can drop a negative prefix to manufacture a result. */
export function diaryEvidence(path: string, body: string, today?: string): Map<string, {candidate: DiaryCandidate; local: boolean}> {
	const evidence = new Map<string, {candidate: DiaryCandidate; local: boolean}>();
	const now = new Date(), cutoff = today ?? normalized(now.getFullYear(), now.getMonth()+1, now.getDate());
	const stem = path.split('/').pop() ?? '', parts = stem.match(/^(\d{4})[-.](\d{1,2})[-.](\d{1,2})(?!\d)/);
	const diary = parts ? normalized(+parts[1]!, +parts[2]!, +parts[3]!) : '';
	if (diary && diary > cutoff) return evidence;
	// Evidence must be findable in the unmodified Markdown, not just the readable prefix.
	const content = preprocessSourceContent(path, body).replace(/^\uFEFF/,'').replace(/^---[ \t]*\r?\n[\s\S]*?(?:\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)|$)/, '')
		.replace(/<!--[^]*?(?:-->|$)|%%[^]*?(?:%%|$)/g,'\n');
	let fence = '', excluded = 0, quoted = false, subsectionExcluded = false, speechEnd = '';
	for (const raw of content.split(/\r?\n/)) {
		const line = raw.trim(), f = line.match(/^(\x60{3,}|~{3,})/);
		if (f) { if (!fence) fence=f[1]!; else if (f[1]!.startsWith(fence) && line === f[1]) fence=''; continue; }
		if (fence) continue;
		const heading = line.match(/^(#{1,6})\s+(.+)/);
		if (heading) {
			subsectionExcluded = false; speechEnd = '';
			if (excluded && heading[1]!.length<=excluded) excluded=0;
			if (!excluded && skippedSection.test(heading[2]!)) excluded=heading[1]!.length;
			quoted=false; continue;
		}
		if (!line) {quoted=false;continue;}
		if (line.startsWith('>')) { quoted=true;continue; }
		if (line.length <= 50 && /[:：]\s*$/.test(line)) {
			subsectionExcluded=skippedSection.test(line)||/引用|说|写道|原话|提醒|转发/.test(line); continue;
		}
		if (excluded || subsectionExcluded || quoted || /^(?: {4}|\t)/.test(raw) || /^(?:[-*+]\s*)?\[\s\]|^\||\{\{|<%/.test(line)) continue;
		let unquoted = speechEnd ? '¤' : '';
		if (speechEnd || /[“「『"]/.test(line)) {
			for (const ch of line) {
				if (speechEnd) {if (ch===speechEnd) speechEnd='';}
				else if (ch==='“' || ch==='「' || ch==='『' || ch==='"') {speechEnd=ch==='“'?'”':ch==='「'?'」':ch==='『'?'』':'"';unquoted+='¤';}
				else unquoted+=ch;
			}
		} else unquoted=line;
		const entry = unquoted.replace(/^(?:[-*+]\s+|\d+[.)、]\s*)(?:\[[xX]\]\s*)?/, '').replace(/\s+\^[\w-]+$/,'');
		// Do not split at commas: the conclusion of a hypothetical sentence is not an event.
		for (const segment of entry.match(/[^。！？!?；;]+(?:[。！？!?；;]+|$)/gu) ?? []) {
			for (const piece of segment.replace(/\.(\s+)(?=[A-Z])/gu,'.\n').split('\n')) {
				const quote=piece.trim(), text=plain(quote);
				if (text.length<4 || text.length>320 || quote.includes('¤') || quote.includes(String.fromCharCode(96))) continue;
				if (ineligible(text)) continue;
				const category=classify(text);
				// Discovery can widen event vocabulary, not the scope of whose life this is.
				if (!category && !/^(?:(?:昨天|前天|今天|当天|前阵子|当时|最近|然后|终于|刚刚|上午|下午|晚上|早上|\d{4}[-/年]\d{1,2}(?:[-/月]\d{1,2}日?)?)[，,\s]*)*(?:我(?:们)?|本人)|^(?:(?:today|yesterday|recently|last month|finally|a while ago)[,\s]+)*(?:I|we|my|our)\b/iu.test(text)) continue;
				if (!category && !/(?:了|首次|第一次|最终|终于|已经|刚刚|已于|今早|昨日|昨天|前天|亲历|入围|\b(?:[a-z]+ed|won|went|met|took|gave|spoke|ran|made|got|became|first|was|were|had|have|has)\b)/iu.test(text)) continue;
				const date=dateIn(text,diary);if(date && date>cutoff)continue;
				const title=text.replace(/[。.!！;；]+$/u,'').slice(0,140);
				const id='e-'+hash(path+'\n'+text.normalize('NFKC').toLowerCase().replace(/[\s。.!！?？;；,，、]/gu,''));
				if (!body.includes(quote)) continue;
				const timed = /(?:[12]\d{3}|昨|今天|今日|当天|前天|今年|去年|前年|上月|上个月|本月|这个月|今早|today|yesterday|(?:last|this) (?:month|year))/iu.test(text);
				evidence.set(quote,{local:!!category,candidate:{id,date:category||timed?date:'',title,category:category??'experience',importance:category==='achievement'?'milestone':category==='experience'?'ordinary':'notable',path,quote}});
			}
		}
	}
	return evidence;
}
export function extractDiary(path:string, body:string, today?:string): DiaryCandidate[] {
	const result=new Map<string,DiaryCandidate>();
	for (const {local,candidate} of diaryEvidence(path,body,today).values()) if(local&&!result.has(candidate.id)) result.set(candidate.id,candidate);
	return [...result.values()];
}
