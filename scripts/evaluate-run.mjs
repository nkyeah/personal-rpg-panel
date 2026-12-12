import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const args=Object.fromEntries(process.argv.slice(2).map(arg=>{const i=arg.indexOf('=');return [arg.slice(2,i),arg.slice(i+1)];}));
const run=resolve(args.run||'../../work/benchmark-full');
const old=resolve(args.baseline||'../../work/existing-dataset');
const dest=resolve(args.output||'../validation');
await mkdir(dest,{recursive:true});
const readJSON=async path=>JSON.parse(await readFile(path,'utf8'));
const readLines=async path=>(await readFile(path,'utf8')).split(/\r?\n/).filter(Boolean).map(JSON.parse);
const graph=await readJSON(resolve(run,'graph.json'));
const mentions=await readLines(resolve(run,'vault/dataset/mentions.jsonl'));
const files=await readJSON(resolve(run,'vault/dataset/files.json'));
const oldConcepts=await readJSON(resolve(old,'concepts.json'));
const oldMentions=(await readLines(resolve(old,'mentions.jsonl'))).filter(m=>m.filePath.startsWith('MachineLearning/'));
const oldIds=new Set(oldMentions.map(m=>m.conceptId));
const baseline=oldConcepts.filter(c=>oldIds.has(c.id));
const byId=new Map(graph.concepts.map(c=>[c.id,c]));
assert.equal(byId.size,graph.concepts.length,'unique entity IDs');
assert.ok(mentions.every(m=>byId.has(m.conceptId)),'every mention maps to a retained entity');
assert.ok(graph.edges.every(e=>byId.has(e.source)&&byId.has(e.target)),'all edge endpoints exist');
assert.ok(files.every(f=>f.status==='analyzed'),'every selected file processed');
const key=s=>s.toLowerCase().replace(/[\s_-]+/g,'');
const find=name=>graph.concepts.filter(c=>[c.name,...c.aliases].some(n=>key(n)===key(name)));
const required=['LoRA','QLoRA','DoRA','Self-Attention','Cross-Attention','Multi-Head Attention','Channel Attention','Convolutional Neural Network','U-Net','Transformer','Object Detection','Semantic Segmentation','Instance Segmentation','World Model','Diffusion Model','PyTorch','Python','CLIP','RLinf'];
const preservation=required.map(name=>({name,present:find(name).length>0}));
const pairs=[['LoRA','QLoRA'],['LoRA','DoRA'],['Image Segmentation','Semantic Segmentation'],['Semantic Segmentation','Instance Segmentation'],['YOLO','U-Net'],['Stable Diffusion','Stable Diffusion 1.5'],['Python','Python 3.10'],['PyTorch','PyTorch 2.3.1'],['Self-Attention','Cross-Attention'],['Convolution','Convolutional Neural Network']];
const separation=pairs.map(([a,b])=>{const left=find(a),right=find(b);return {a,b,observed:left.length>0&&right.length>0,separate:!left.some(x=>right.some(y=>x.id===y.id))};});
const duplicateGroups=new Map();
for(const c of graph.concepts){const k=key(c.name);const values=duplicateGroups.get(k)||[];values.push(c);duplicateGroups.set(k,values);}
const conflicts=[...duplicateGroups.values()].filter(group=>group.length>1).map(group=>group.map(({id,name,type})=>({id,name,type})));
const report={
  scope:'MachineLearning markdown files only; historical baseline is not a controlled same-model A/B trial',
  baseline:{all_vault_entities:oldConcepts.length,all_vault_type_labels:new Set(oldConcepts.map(c=>c.type)).size,scoped_entities:baseline.length,scoped_mentions:oldMentions.length,files_with_mentions:new Set(oldMentions.map(m=>m.filePath)).size},
  current:{scanned_files:files.length,files_with_mentions:new Set(mentions.map(m=>m.filePath)).size,mentions:mentions.length,entities:graph.concepts.length,relations:graph.edges.length,type_labels:[...new Set(graph.concepts.map(c=>c.type))].sort(),
    core_entities:graph.concepts.filter(c=>c.displayTier==='core').length,detail_entities:graph.concepts.filter(c=>c.displayTier==='detail').length,
    default_visible_entities:graph.concepts.filter(c=>c.displayTier!=='detail'&&((c.primaryEvidenceCount||0)>0||c.type==='domain'||c.type==='task')).length},
  manual_preservation_checklist:preservation,negative_pair_checks:separation,remaining_same_name_groups:conflicts,
  limitations:['Checklist checks are not an exhaustive precision/recall benchmark.','Evidence matching validates provenance, not semantic truth or user proficiency.','Images/OCR and real Obsidian GUI loading were not exercised by this runner.','Different-name synonyms can remain even with zero same-name groups.'],
};
await writeFile(resolve(dest,'evaluation.json'),JSON.stringify(report,null,2));
await writeFile(resolve(dest,'technology-graph.json'),JSON.stringify(graph,null,2));
await writeFile(resolve(dest,'mentions.jsonl'),mentions.map(m=>JSON.stringify(m)).join('\n')+'\n');
for(const filename of ['normalization-audit.json','concept-redirects.json','files.json'])await writeFile(resolve(dest,filename),await readFile(resolve(run,'vault/dataset',filename)));
console.log(JSON.stringify(report,null,2));
if(preservation.some(p=>!p.present)||separation.some(p=>p.observed&&!p.separate))process.exitCode=1;
