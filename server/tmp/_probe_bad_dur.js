const fs=require('fs');
const src=fs.readFileSync('D:\\拾谱\\web\\app.js','utf8');
function seg(a,b){const i=src.indexOf(a),j=src.indexOf(b);if(i<0||j<0)throw new Error(a);return src.slice(i,j)}
const api=new Function(seg('/* ---------- 0. 全局状态与工具','/* ---------- 1. 载入 abcjs')+seg('/* ---------- 2. MIDI 解析','/* ---------- 3. 音频识别')+'\nreturn {parseMidi,detectTriplet,detectFineGrid,midiToUnitNotes,markTriplets,markTuplets};')();
const b=fs.readFileSync(process.argv[2]);
const p=api.parseMidi(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength));
const sub=api.detectTriplet(p.raw,p.division)?12:(api.detectFineGrid(p.raw,p.division)?8:4);
const notes=api.midiToUnitNotes(p.raw,p.division,sub);
api.markTriplets(notes,sub); api.markTuplets(notes,sub);
const legal=new Set([1,2,3,4,6,8,12,16,24,32,48,64,96]);
const bad={};
notes.forEach(function(n){ if(!legal.has(n.dur)){ bad[n.dur]=(bad[n.dur]||0)+1 } });
const ks=Object.keys(bad).map(Number).sort(function(a,b){return a-b});
console.log('网格',sub,'总',notes.length,'非法',ks.reduce(function(s,k){return s+bad[k]},0));
ks.forEach(function(k){ console.log('  dur='+k+'  x'+bad[k]) });
if(ks.length){
  console.log('  样例:');
  notes.filter(function(n){return !legal.has(n.dur)}).slice(0,6).forEach(function(n){
    console.log('    start='+n.start+' dur='+n.dur+' midi='+n.midi);
  });
}
