const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {spawnSync}=require('node:child_process');
const config=path.resolve(__dirname,'../config');
function load(file,globals){
 const source=fs.readFileSync(path.join(config,file),'utf8').replace(/^import .*;\n/gm,'').replace(/export default class (\w+)/,'globalThis.Subject = class $1').replace(/^export /gm,'');
 const context=vm.createContext({View:class {},...globals});
 vm.runInContext(source,context);return context.Subject;
}
function git(cwd,args){const r=spawnSync('git',args,{cwd,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();}
test('open existing checkout, attach existing branch, create from master, reject collisions',async()=>{
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'zro-worktrees-')));
 try{
 const repo=path.join(dir,'repo');fs.mkdirSync(repo);
 git(repo,['init','-b','master']);git(repo,['config','user.email','test@example.invalid']);git(repo,['config','user.name','Test']);
 git(repo,['commit','--allow-empty','-m','initial']);
 const initial=git(repo,['rev-parse','HEAD']);
 const existing=path.join(dir,'checkout with spaces');git(repo,['worktree','add','-b','existing',existing]);
 git(repo,['branch','available']);
 let events=[],actions=[],spaceList=[],paneList=[];
 const Worktree=load('mods/zro-worktree/main.js',{
  exec:async(cmd,args,{cwd})=>{const r=spawnSync(cmd,args,{cwd,encoding:'utf8'});return {code:r.status,stdout:r.stdout,stderr:r.stderr};},
  run:(...args)=>{events.push(args);actions.push('run');},props:()=>({overlay:'test'}),closeOverlay:()=>actions.push('close'),spaces:()=>spaceList,panes:()=>paneList,
  appHome:()=>dir,fs:{mkdir:async()=>{},unlink:async()=>{}},readTextFile:async()=>null,writeTextFile:async()=>{}
 });
 const w=new Worktree();w.repo={main:repo,top:repo,name:'repo'};w.root=path.join(dir,'worktrees');w.on=null;
 w.text='existing';assert.equal(await w.create(),'');assert.equal(events.at(-1)[1].folder,existing);
 spaceList=[{id:'already-open',folder:existing,tabs:[]}];events=[];
 assert.equal(await w.create(),'');assert.equal(events[0][0],'space.select');assert.equal(events[0][1].id,'already-open');
 w.text='available';events=[];assert.equal(await w.create(),'');assert.equal(git(events[0][1].folder,['branch','--show-current']),'available');
 w.text='new/feature';w.closed=false;events=[];actions=[];assert.equal(await w.create(),'');assert.equal(git(events[0][1].folder,['rev-parse','HEAD']),initial);
 assert.deepEqual(actions.slice(-2),['close','run']);
 const created=events[0][1].folder;
 w.text='bad branch';events=[];assert.notEqual(await w.create(),'');assert.equal(events.length,0);
 w.text='new-feature';events=[];assert.notEqual(await w.create(),'');assert.equal(events.length,0);assert.equal(git(repo,['rev-parse','master']),initial);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('repository containers wrap open and unopened worktrees without moving Herdr spaces',()=>{
 const sp=[{id:'main',folder:'/repo',machine:null,tabs:[]},{id:'open',folder:'/trees/open',machine:null,tabs:[]}];
 const calls=[];
 const state={};
 const Spaces=load('mods/zro-spaces/main.js',{spaces:()=>sp,panes:()=>[],machines:()=>[],shared:key=>state[key],run:(...args)=>calls.push(args)});
 const s=new Spaces();s.shown=new Set(sp.map(w=>w.id));s.born={};
 const repo=JSON.stringify([null,'/repo/.git']);
 s.git={ [JSON.stringify([null,'/repo'])]:{repo,top:'/repo',linked:false},[JSON.stringify([null,'/trees/open'])]:{repo,top:'/trees/open',linked:true}};
 s.worktrees={[repo]:[{path:'/repo',branch:'master'},{path:'/trees/open',branch:'open'},{path:'/trees/closed',branch:'closed'},{path:'/trees/detached',branch:'(detached)'}]};
 s.git[JSON.stringify([null,'/trees/open'])].branch='feature/readable';
 const rows=s.ordered();assert.equal(rows.length,1);
 assert.equal(rows[0].container,true);
 assert.equal(rows[0].children.length,4);
 assert.equal(rows[0].children.find(r=>r.w.id==='open').w.name,'feature/readable');
 sp[1].named=true;sp[1].name='My custom label';
 assert.equal(s.ordered()[0].children.find(r=>r.w.id==='open').w.name,'My custom label');
 assert.deepEqual(Array.from(rows[0].children.filter(r=>r.unopened),r=>r.checkout.path),['/trees/closed','/trees/detached']);
 assert.equal(calls.length,0);
 state['zro.spaces.containers']={[repo]:{name:'Product',folder:'/repo',machine:null}};
 assert.equal(s.ordered()[0].name,'Product');
 state['zro.spaces.hidden']={[repo]:true};assert.equal(s.ordered().length,0);
 delete state['zro.spaces.hidden'];
 s.worktrees[repo]=s.worktrees[repo].filter(c=>c.branch!=='closed');assert.equal(s.ordered()[0].children.length,3);
});

test('agent ordering moves siblings and persists their display order',()=>{
 const sp=[{id:'space'}];
 const aa=[{address:'a',space:'space'},{address:'b',space:'space'},{address:'c',space:'space'},{address:'child',space:'space'}];
 const tt=[{address:'a'},{address:'b'},{address:'c'},{address:'child',parent:'a'}];
 const saved=[];
 const Spaces=load('mods/zro-spaces/main.js',{agents:()=>aa,terminals:()=>tt,localStorage:{setItem:(...args)=>saved.push(args)}});
 const s=new Spaces();s.agentOrders={};
 const group={space:'space',parent:null,key:JSON.stringify(['space',null])};
 s.moveAgent(group,'c','a');
 assert.deepEqual(Array.from(s.orderedAgents(aa.filter(a=>a.address!=='child'),group.key),a=>a.address),['c','a','b']);
 assert.equal(saved.length,1);
 s.moveAgent(group,'child','a');
 assert.equal(saved.length,1);
});

test('space dragging stays within its machine',()=>{
 const sp=[{id:'one',machine:null},{id:'two',machine:null},{id:'remote',machine:'server'}];
 const calls=[];
 const Spaces=load('mods/zro-spaces/main.js',{spaces:()=>sp,run:(...args)=>calls.push(args)});
 const s=new Spaces();s.pressed='one';s.over='two';s.finishSpaceDrag();
 assert.equal(calls[0][0],'space.move');
 assert.equal(calls[0][1].index,2);
 s.pressed='one';s.over='remote';s.finishSpaceDrag();
 assert.equal(calls.length,1);
});
