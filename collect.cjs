const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const root = process.argv[2];
if (!root) throw Error('Usage: node collect.cjs PATH_TO_PRICIFY_CHECKOUT');
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const fail = m => { throw Error(m); };
const date = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s+'T00:00:00Z')) && new Date(s+'T00:00:00Z').toISOString().slice(0,10) === s;
const weekStart = w => { const [y,n] = w.split('-W').map(Number); const jan4 = new Date(Date.UTC(y,0,4)); const mon = new Date(jan4.getTime()-((jan4.getUTCDay()+6)%7)*86400000+(n-1)*7*86400000); const th = new Date(mon.getTime()+3*86400000); if(n<1 || n>53 || th.getUTCFullYear()!==y) fail('Invalid ISO week '+w); return mon.toISOString().slice(0,10); };
const endOf = d => new Date(Date.parse(d+'T00:00:00Z')+6*86400000).toISOString().slice(0,10);
const types = {'cpu.live':'Processor','rtx.live':'Graphics card','vga.live':'Graphics card','ssd.live':'SSD','hdd.live':'Hard drive','rams.live':'Memory','ecc.live':'Memory','psu.live':'Power supply','motherboards.live':'Motherboard','pccase.live':'Case'};
const base = ['cpu.live','rtx.live','vga.live','ssd.live','hdd.live','rams.live','psu.live'];
const snapshot = read('data.json');
if (!Array.isArray(snapshot.products) || !snapshot.products.length || !Array.isArray(snapshot.weeks)) fail('Invalid archive');
const products = new Map(), ids = new Set();
for (const p of snapshot.products) {
 if (!types[p.source] || !Number.isSafeInteger(p.productId) || p.productId<=0 || typeof p.id!=='string' || !p.id || typeof p.sku!=='string' || !p.sku.trim() || !Array.isArray(p.observations)) fail('Invalid archived product');
 const key = p.source+'/'+p.productId; if(products.has(key)||ids.has(p.id)) fail('Duplicate archived identity'); products.set(key,p); ids.add(p.id);
 const dates=new Set(); for(const o of p.observations) { if(!date(o.date)||!Number.isFinite(o.price)||o.price<=0||typeof o.store!=='string'||!o.store.trim()||!Number.isInteger(o.retailers)||o.retailers<0||!/^\d{4}-W\d{2}$/.test(o.sourceWeek)||o.date<weekStart(o.sourceWeek)||o.date>endOf(weekStart(o.sourceWeek))||dates.has(o.date)) fail('Invalid archived observation '+p.id); dates.add(o.date); }
}
const releases=[]; const dataDir=path.join(root,'data');
for(const y of fs.readdirSync(dataDir).filter(x=>/^\d{4}$/.test(x)).sort()) for(const w of fs.readdirSync(path.join(dataDir,y)).filter(x=>/^W\d{2}$/.test(x)).sort()) releases.push({week:y+'-'+w,dir:path.join(dataDir,y,w)});
if(!releases.length) fail('No source releases');
const knownWeeks=new Set(snapshot.products.flatMap(p=>p.observations.map(o=>o.sourceWeek))); for(const w of knownWeeks) if(!releases.some(r=>r.week===w)) fail('Previously observed release is missing: '+w);
const existingKeys=new Set(products.keys()), variants=new Map();
for(const {dir} of releases) { const m=read(path.join(dir,'manifest.json')); for(const [site,rel] of Object.entries(m.files.json)) { if(!types[site] || rel!==`json/${site}.json`) fail('Invalid source path'); for(const row of read(path.join(dir,rel)).products) if(typeof row.part_number==='string' && row.part_number.trim()) { const k=site+'/'+row.product_id; if(!variants.has(k)) variants.set(k,new Set()); variants.get(k).add(row.part_number); } } }
const changes=[]; let skipped=0, added=0;
for(const {week,dir} of releases) {
 const start=weekStart(week), end=endOf(start), manifest=read(path.join(dir,'manifest.json'));
 if(manifest.week!==week||manifest.from!==start||manifest.to!==end||manifest.license!=='CC BY 4.0'||!manifest.files?.json||!manifest.sites) fail('Invalid manifest '+week);
 for(const site of base) if(!manifest.files.json[site]) fail('Missing required source '+week+' '+site);
 for(const [site,relative] of Object.entries(manifest.files.json)) {
  if(!types[site] || relative!==`json/${site}.json`) fail('Unknown or invalid source '+site);
  const doc=read(path.join(dir,relative));
  if(doc.week!==week||doc.site!==site||doc.from!==start||doc.to!==end||doc.currency!=='USD'||doc.timezone!=='America/New_York'||doc.license!=='CC BY 4.0'||!Array.isArray(doc.products)||!doc.products.length||doc.products.length!==manifest.sites[site]?.products) fail('Invalid or incomplete document '+week+' '+site);
  const seen=new Set();
  for(const row of doc.products) {
   if(!Number.isSafeInteger(row.product_id)||row.product_id<=0||seen.has(row.product_id)||typeof row.name!=='string'||!row.name.trim()||typeof row.url!=='string'||!row.url.startsWith('https://'+site+'/')||!Array.isArray(row.daily)) fail('Invalid product '+week+' '+site); seen.add(row.product_id);
   const key=site+'/'+row.product_id; if(!existingKeys.has(key) && variants.get(key)?.size>1) { skipped++; continue; } let p=products.get(key);
   if(typeof row.part_number!=='string'||!row.part_number.trim()) { if(p) fail('Missing part number for archived '+key); skipped++; continue; }
   if(p && p.sku!==row.part_number) fail('Part number conflict '+key);
   if(!p) { const id=site.replace('.live','')+'-'+row.product_id; if(ids.has(id)) fail('ID collision '+id); p={id,source:site,productId:row.product_id,sku:row.part_number,type:types[site],observations:[],name:row.name,url:row.url}; products.set(key,p);ids.add(id);added++; }
   const rowDates=new Set();
   for(const d of row.daily) {
    if(d.low===null && d.low_store===null && d.retailers_in_stock===0) { if(!date(d.date)||d.date<start||d.date>end||rowDates.has(d.date)) fail('Invalid gap '+key); rowDates.add(d.date); continue; }
    if(!date(d.date)||d.date<start||d.date>end||rowDates.has(d.date)||!Number.isFinite(d.low)||d.low<=0||typeof d.low_store!=='string'||!d.low_store.trim()||!Number.isInteger(d.retailers_in_stock)||d.retailers_in_stock<0) fail('Invalid daily observation '+key+' '+d.date); rowDates.add(d.date);
    const next={date:d.date,price:d.low,store:d.low_store,retailers:d.retailers_in_stock,sourceWeek:week}; const index=p.observations.findIndex(o=>o.date===d.date);
    if(index<0) p.observations.push(next); else { const old=p.observations[index]; if(old.sourceWeek!==week) fail('Overlapping releases '+key); if(JSON.stringify(old)!==JSON.stringify(next)) { changes.push({productId:p.id,source:site,sourceProductId:p.productId,date:d.date,week,before:old,after:next}); p.observations[index]=next; } }
   }
   p.name=row.name;p.url=row.url;
  }
 }
}
for(const p of products.values()) p.observations.sort((a,b)=>a.date.localeCompare(b.date));
const weeks=releases.map(x=>x.week); snapshot.weeks=weeks; snapshot.products=[...products.values()]; snapshot.attribution='Pricify (pricify.ai), CC BY 4.0'; snapshot.source='https://github.com/pricify-ai/pc-hardware-prices';
const sourceCommit=cp.execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
const statePath='collector-state.json'; const oldState=fs.existsSync(statePath)?read(statePath):null;
const currentHash=crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
if(oldState && oldState.contentHash===currentHash && oldState.sourceCommit===sourceCommit) { console.log('No changes'); process.exit(0); }
const now=new Date().toISOString(); snapshot.refreshedAt=now;
const history=fs.existsSync('corrections.json')?read('corrections.json'):[]; if(!Array.isArray(history)) fail('Invalid corrections history');
if(changes.length) history.push({recordedAt:now,sourceCommit,changes});
// Stage every output first; Git commits only after this process succeeds.
for(const [name,value] of [['data.json',snapshot],['corrections.json',history],['collector-state.json',{sourceCommit,contentHash:crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'),updatedAt:now,skippedMissingPartNumbers:skipped}]]) fs.writeFileSync(name+'.tmp',JSON.stringify(value,null,2)+'\n');
for(const name of ['data.json','corrections.json','collector-state.json']) fs.renameSync(name+'.tmp',name);
console.log(JSON.stringify({sourceCommit,weeks:weeks.length,products:products.size,added,corrections:changes.length,skippedMissingPartNumbers:skipped}));


