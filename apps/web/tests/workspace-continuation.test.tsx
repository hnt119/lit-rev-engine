import assert from 'node:assert/strict';
import test from 'node:test';
import {act,create,type ReactTestInstance,type ReactTestRenderer} from 'react-test-renderer';
import WorkspaceEntry,{latestComparison} from '../components/workspace-entry';
import {WorkspaceNavigationMemory} from '../lib/workspace-navigation-memory';
import type {LocationState} from '../components/workspace-app';
import type {Schema} from '../lib/api';

Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
const text=(node:ReactTestInstance):string=>node.children.map(child=>typeof child==='string'?child:text(child)).join('');
const response=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const workspace=(id='w'):Schema<'WorkspaceSummary'>=>({id,question:'A question about imported papers',mode:'live',created_at:'2026-11-21T00:00:00Z',source_revision:0,current_preparation_id:null,selected_paper_ids:[],current_run_id:null,current_assessment_ids:{},searches:[],preparations:[],runs:[],assessments:[]});
const board=(id='b',created_at='2026-11-21T00:00:00Z'):Schema<'BoardSummary'>=>({board_id:id,revision_id:'r/'+id,question:'Saved comparison '+id,paper_count:3,field_count:3,created_at,preparation_id:'prep',paper_ids:['p1','p2','p3']});
function button(renderer:ReactTestRenderer,label:string){const found=renderer.root.findAllByType('button').find(node=>text(node)===label);assert.ok(found,'Missing '+label);return found;}

test('page switching keeps exact historical comparison and passage scope in this session',()=>{
  const memory=new WorkspaceNavigationMemory();
  const comparison:LocationState={page:'compare',workspace:'w',board:'b',revision:'historic-r',paper:'p',field:'f'};
  memory.remember(comparison);
  memory.remember({page:'history',workspace:'w'});
  memory.remember({...comparison,page:'settings',settingsReturn:'compare'});
  assert.deepEqual(memory.destination('compare','w'),comparison);
  const destination=memory.destination('compare','w');destination.paper='changed';
  assert.equal(memory.destination('compare','w').paper,'p','caller cannot mutate remembered context');
  memory.remember({page:'evidence',workspace:'w',run:'run',board:'b',revision:'r',paper:'p',field:'f'});
  assert.equal(memory.destination('evidence','w').run,'run');
  assert.deepEqual(memory.destination('compare','other'),{page:'compare',workspace:'other'});
  memory.retain(['other']);assert.deepEqual(memory.destination('compare','w'),{page:'compare',workspace:'w'});
});

test('returning to a page never replays preparation, board creation or source attachment handoffs',()=>{
  const memory=new WorkspaceNavigationMemory();
  memory.remember({page:'compare',workspace:'w',board:'b',revision:'r',paper:'p',field:'f',setup:'new',preparation:'prep',handoff:'handoff',run:'run',passage:'passage',returnTo:'cell',settingsReturn:'compare',settingsSection:'ai'});
  assert.deepEqual(memory.destination('compare','w'),{page:'compare',workspace:'w',board:'b',revision:'r',paper:'p',field:'f'});
  memory.remember({page:'discover',workspace:'w',collection:'imported',intake:'collections',plan:'plan',planRevision:'pr',focusResult:'one-shot'});
  assert.deepEqual(memory.destination('discover','w'),{page:'discover',workspace:'w',collection:'imported',plan:'plan',planRevision:'pr',intake:'collections'});
  assert.deepEqual(new WorkspaceNavigationMemory().destination('compare','w'),{page:'compare',workspace:'w'},'a new app session has no false last-visited claim');
});

test('latest comparison is selected by definition time without mutating the API list',()=>{
  const old=board('older','2026-11-20T00:00:00Z'),latest=board('newer');
  const listing=[old,latest];assert.equal(latestComparison(listing),latest);assert.deepEqual(listing,[old,latest]);assert.equal(latestComparison([]),undefined);
});

test('an import-only workspace reopens a pinned saved comparison through guarded navigation using only metadata reads',async()=>{
  const originalFetch=globalThis.fetch,requests:{path:string;method:string}[]=[],routes:LocationState[]=[];let renderer!:ReactTestRenderer;
  globalThis.fetch=async(url,options)=>{const path=String(url);requests.push({path,method:options?.method??'GET'});if(path.endsWith('/drafts/last-review'))return response({version:0,data:{}});if(path.endsWith('/session'))return response({csrf_token:'fixture'});assert.equal(path,'/api/v1/workspaces/w/boards');return response({boards:[board('old','2026-11-20T00:00:00Z'),board()],limits:{max_fields:6}});};
  try{
    await act(async()=>{renderer=create(<WorkspaceEntry workspace={workspace()} navigate={async next=>{routes.push(next);return {status:'blocked',message:'Keep unsaved edits'};}}/>);});
    assert.ok(text(renderer.root).includes('2 saved comparisons'));
    await act(async()=>button(renderer,'Open latest comparison').props.onClick());
    assert.deepEqual(routes,[{page:'compare',workspace:'w',board:'b',revision:'r/b'}]);
    assert.ok(renderer.root.findAllByType('button').some(node=>text(node)==='Open latest comparison'),'blocked navigation does not remove the card');
    assert.ok(requests.every(request=>request.method==='GET'));assert.equal(requests.filter(request=>request.path.endsWith('/boards')).length,1);
  }finally{if(renderer)await act(async()=>renderer.unmount());globalThis.fetch=originalFetch;}
});

test('a fresh-session continuation keeps the chosen historical revision and cell alongside latest',async()=>{
  const originalFetch=globalThis.fetch,routes:LocationState[]=[];let renderer!:ReactTestRenderer;
  globalThis.fetch=async url=>String(url).endsWith('/drafts/last-review')?response({version:2,data:{schema_version:'mvp.last-review.v1',board_id:'b',board_revision_id:'old-revision',paper_id:'p2',field_id:'design'}}):response({boards:[board()]});
  const remembered:LocationState={page:'compare',workspace:'w',board:'b',revision:'old-revision',paper:'p2',field:'design'};
  try{
    await act(async()=>{renderer=create(<WorkspaceEntry workspace={workspace()} navigate={async next=>{routes.push(next);}}/>);});
    await act(async()=>button(renderer,'Continue last review').props.onClick());assert.deepEqual(routes,[remembered]);
  }finally{if(renderer)await act(async()=>renderer.unmount());globalThis.fetch=originalFetch;}
});

test('failed metadata loading keeps manual routes usable and an explicit retry does not infer an empty workspace',async()=>{
  const originalFetch=globalThis.fetch;let renderer!:ReactTestRenderer,calls=0;
  globalThis.fetch=async url=>String(url).endsWith('/drafts/last-review')?response({version:0,data:{}}):++calls===1?response({detail:{code:'unavailable',message:'Saved comparisons unavailable'}},503):response({boards:[]});
  try{
    await act(async()=>{renderer=create(<WorkspaceEntry workspace={workspace()} navigate={async()=>{}}/>);});
    assert.ok(!text(renderer.root).includes('No saved comparison yet'));
    assert.equal(button(renderer,'Find or import papers').props.disabled,undefined);
    await act(async()=>button(renderer,'Retry saved comparisons').props.onClick());
    assert.ok(text(renderer.root).includes('No saved comparison yet'));assert.equal(calls,2);
  }finally{if(renderer)await act(async()=>renderer.unmount());globalThis.fetch=originalFetch;}
});

test('late workspace metadata cannot expose another workspace comparison after navigation',async()=>{
  const originalFetch=globalThis.fetch;let renderer!:ReactTestRenderer,release!:(value:Response)=>void;
  globalThis.fetch=async url=>String(url).endsWith('/drafts/last-review')?response({version:0,data:{}}):String(url).includes('/workspaces/first/')?new Promise(resolve=>{release=resolve;}):response({boards:[board('second')]});
  const props={navigate:async()=>{}};
  try{
    await act(async()=>{renderer=create(<WorkspaceEntry {...props} workspace={workspace('first')}/>);});
    await act(async()=>renderer.update(<WorkspaceEntry {...props} workspace={workspace('second')}/>));
    await act(async()=>release(response({boards:[board('wrong-workspace')]})));
    assert.ok(text(renderer.root).includes('Saved comparison second'));assert.ok(!text(renderer.root).includes('wrong-workspace'));
  }finally{if(renderer)await act(async()=>renderer.unmount());globalThis.fetch=originalFetch;}
});

for(const failure of ['unavailable','malformed'])test(`${failure} continuation metadata leaves accessible manual fallback`,async()=>{
  const originalFetch=globalThis.fetch,routes:LocationState[]=[];let renderer!:ReactTestRenderer,reads=0;
  const hint={schema_version:'mvp.last-review.v1',board_id:'b',board_revision_id:'historic',paper_id:'p2',field_id:'design'};
  globalThis.fetch=async url=>{
    if(String(url).endsWith('/drafts/last-review')){
      if(failure==='malformed')return response({version:2,data:{...hint,secret:'must reject'}});
      return ++reads===1?response({version:1,data:hint}):response({detail:{code:'unknown_board',message:'Unavailable'}},404);
    }
    return response({boards:[board()]});
  };
  try{
    await act(async()=>{renderer=create(<WorkspaceEntry workspace={workspace()} navigate={async next=>{routes.push(next);}}/>);});
    if(failure==='unavailable')await act(async()=>button(renderer,'Continue last review').props.onClick());
    assert.match(text(renderer.root),/last review location is unavailable/i);
    await act(async()=>button(renderer,'All comparisons').props.onClick());
    assert.deepEqual(routes,[{page:'compare',workspace:'w'}]);
    assert.ok(button(renderer,'Open latest comparison'));
  }finally{if(renderer)await act(async()=>renderer.unmount());globalThis.fetch=originalFetch;}
});

test('Continue rereads a competing tab location instead of replaying the old card',async()=>{
  const originalFetch=globalThis.fetch,routes:LocationState[]=[];let renderer!:ReactTestRenderer,reads=0;
  globalThis.fetch=async url=>String(url).endsWith('/drafts/last-review')?response({version:++reads,data:{schema_version:'mvp.last-review.v1',board_id:'b',board_revision_id:reads===1?'old':'new-from-other-tab',paper_id:reads===1?'p1':'p2',field_id:'design'}}):response({boards:[board()]});
  try{
    await act(async()=>{renderer=create(<WorkspaceEntry workspace={workspace()} navigate={async next=>{routes.push(next);}}/>);});
    await act(async()=>button(renderer,'Continue last review').props.onClick());
    assert.equal(routes[0].revision,'new-from-other-tab');assert.equal(routes[0].paper,'p2');
  }finally{if(renderer)await act(async()=>renderer.unmount());globalThis.fetch=originalFetch;}
});

test('a late Continue check cannot override a newer manual destination',async()=>{
  const originalFetch=globalThis.fetch,routes:LocationState[]=[];let renderer!:ReactTestRenderer,reads=0,release!:(value:Response)=>void;
  const record={version:1,data:{schema_version:'mvp.last-review.v1',board_id:'b',board_revision_id:'old',paper_id:'p2',field_id:'design'}};
  globalThis.fetch=async url=>{
    if(String(url).endsWith('/drafts/last-review'))return ++reads===1?response(record):new Promise(resolve=>{release=resolve;});
    return response({boards:[board()]});
  };
  try{
    await act(async()=>{renderer=create(<WorkspaceEntry workspace={workspace()} navigate={async next=>{routes.push(next);}}/>);});
    let pending!:Promise<void>;
    await act(async()=>{pending=button(renderer,'Continue last review').props.onClick();});
    await act(async()=>button(renderer,'All comparisons').props.onClick());
    await act(async()=>{release(response(record));await pending;});
    assert.deepEqual(routes,[{page:'compare',workspace:'w'}]);
  }finally{if(renderer)await act(async()=>renderer.unmount());globalThis.fetch=originalFetch;}
});
