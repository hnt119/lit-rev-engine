"use client";
import {useCallback,useEffect,useLayoutEffect,useRef,useState,type FocusEvent} from "react";
import {api,requestId,acknowledgeRequest,workspacePath,type Schema} from "../lib/api";
import {DraftStatus,flushDrafts,navigationBarrier,registerDraftFlusher,registerDraftRecovery,registerUnloadGuard,useDraft} from "../lib/drafts";
import {emptyCell,useBoardDraft,type CellData} from "../lib/board-drafts";
import {cellGuidance} from "../lib/board-guidance";
import {canonical,highlightParts} from "../lib/helpers";
import {assertHandoffPreparation,type ComparisonHandoff} from "../lib/comparison-handoff";
import {comparisonTablePosition} from "../lib/comparison-passage";
import {matchesPaperOrigin} from "../lib/paper-origin";
import {ExternalLink,Failure,Notice,Time} from "./ui";
import {CellProposals,ProposalControls} from "./cell-proposals";
import {BoardRetrievalProfile,retainedExplicitRequirements,type BoardProfile,type ComponentRequirements} from "./board-retrieval-profile";
import {BoardCandidates,type BoardCandidateResult} from "./board-candidates";
import type {LastReview} from "../lib/last-review";
import type {Navigate} from "./workspace-app";
import {cellReviewSteps,derivedCellStep,sameExcerpt,type CellReviewStep} from "../lib/cell-review";
import RetainedExcerpt from "./retained-excerpt";
import ComparisonLineage from "./comparison-lineage";
import InvestigationNavigator from "./investigation-navigator";
import {unresolvedCell,unresolvedInvestigationDraft} from "../lib/investigations";
import {PollingHybridJobStatus} from "./hybrid-job-progress";

type View=Schema<"BoardView">;
type Definition=View["definition"];
type Reference=Schema<"BoardReference">;
type ReferenceInput=Schema<"BoardReferenceInput">;
type Field=Schema<"BoardFieldInput">;
type Cell=Schema<"BoardCellRevision">;
type CellHead=Schema<"BoardCellHead">;
type RefSummary=Schema<"BoardReferenceSummary">;
type EditorView={schema_version:"mvp.board-editor-view.v1";board_id:string;board_revision_id:string;cells:{paper_id:string;field_id:string;step:CellReviewStep}[]};
const defaults:Field[]=[
  {id:"population",label:"Population",subquestion:"What population, location, sample size and age range were studied?"},
  {id:"design",label:"Study design",subquestion:"What study design and methods were used?"},
  {id:"exposure",label:"Exposure or intervention",subquestion:"What dietary or other exposures or interventions were measured?"}
];
const encoded=encodeURIComponent;
function input(reference:Reference|RefSummary):ReferenceInput {const {source_id,source_version,source_sha256,blocks_sha256,block_id,start,end}=reference;return {source_id,source_version,source_sha256,blocks_sha256,block_id,start,end};}
function fromHead(head:CellHead|null):CellData {return head?{value:head.value,references:head.references.map(input),inspected_ranges:head.inspected_ranges.map(input),semantic_assessment:head.semantic_assessment,scope_result:head.scope_result,missing_information:head.missing_information,reason:head.reason,producer:"manual"}:emptyCell();}
function sameRange(a:ReferenceInput,b:ReferenceInput){return canonical(a)===canonical(b);}
function sourceLabel(source:{source_type:string}|undefined){return source?.source_type==="full_text"?"Full text":source?.source_type==="abstract"?"Abstract only":"Unavailable";}
function words(value:string){return value.replaceAll("_"," ");}

/** Reveal keyboard focus inside the compact table without moving the page. */
export function revealComparisonKeyboardFocus(scroller:HTMLDivElement,target:HTMLElement){
  if(!target.matches(".board-cell:focus-visible, .board-investigate-action:focus-visible"))return;
  const frame=scroller.getBoundingClientRect();
  const cell=target.getBoundingClientRect();
  const left=frame.left+scroller.clientLeft+12;
  const right=frame.left+scroller.clientLeft+scroller.clientWidth-12;
  if(cell.left<left){
    scroller.scrollLeft+=cell.left-left;
  }else if(cell.right>right){
    scroller.scrollLeft+=Math.min(cell.right-right,cell.left-left);
  }
}

export default function Compare({workspace,requestedBoard,requestedRevision,requestedPaper,requestedField,requestedRun,requestedPassage,requestedReturn,requestedPreparation,requestedHandoff,requestedSetup,navigate,onOriginChange,onReviewOpened,retrievalCapability}:{workspace:Schema<"WorkspaceSummary">;requestedBoard?:string;requestedRevision?:string;requestedPaper?:string;requestedField?:string;requestedRun?:string;requestedPassage?:string;requestedReturn?:"cell"|"comparison";requestedPreparation?:string;requestedHandoff?:string;requestedSetup?:"new";navigate:Navigate;onOriginChange?:(collection:boolean)=>void;onReviewOpened?:(workspace:string,value:LastReview)=>void;retrievalCapability?:Schema<"BoardSpanCapability">}) {
  const endpoint=workspacePath(workspace.id)+"/boards";
  const [listing,setListing]=useState<Schema<"BoardListing">|null>(null),[view,setView]=useState<View|null>(null),[error,setError]=useState("");
  const [creating,setCreating]=useState(requestedSetup==="new"),loadGeneration=useRef(0);
  useEffect(()=>{if(requestedSetup==="new")setCreating(true);},[requestedSetup,requestedPreparation,requestedHandoff]);
  const load=useCallback(async()=>{
    const generation=++loadGeneration.current;
    try{const [nextListing,nextView]=await Promise.all([api<Schema<"BoardListing">>(endpoint),requestedBoard?api<View>(endpoint+"/"+encoded(requestedBoard)+(requestedRevision?"?revision_id="+encoded(requestedRevision):"")):Promise.resolve(null)]);
      if(generation===loadGeneration.current){setListing(nextListing);setView(nextView);}
    }catch(error){if(generation===loadGeneration.current)throw error;}
  },[endpoint,requestedBoard,requestedRevision]);
  useEffect(()=>{setError("");void load().catch(error=>setError(error.message));return()=>{loadGeneration.current++;};},[load]);
  const visibleView=view&&view.definition.board_id===requestedBoard&&(!requestedRevision||view.definition.revision_id===requestedRevision)?view:null;
  useEffect(()=>{if(visibleView)onOriginChange?.("collection_ref" in visibleView.definition);},[onOriginChange,visibleView?.definition.revision_id]);
  const validCell=!!visibleView&&!!requestedPaper&&!!requestedField&&visibleView.definition.paper_ids.includes(requestedPaper)&&visibleView.definition.fields.some(field=>field.id===requestedField);
  useEffect(()=>{
    if(validCell&&visibleView&&requestedPaper&&requestedField)onReviewOpened?.(workspace.id,{schema_version:"mvp.last-review.v1",board_id:visibleView.definition.board_id,board_revision_id:visibleView.definition.revision_id,paper_id:requestedPaper,field_id:requestedField});
  },[workspace.id,visibleView?.definition.revision_id,requestedPaper,requestedField,validCell,onReviewOpened]);
  return <><h1>Compare retained papers</h1><p>Build a question-linked table from prepared sources. Candidates, declared inspection and submitted human judgments remain separate.</p><Failure message={error}/>
    <div className="actions"><button onClick={async()=>{try{await flushDrafts();setCreating(!creating);}catch(error){setError((error as Error).message);}}}>{creating?"Close new board form":"Create comparison board"}</button>{requestedBoard&&<button onClick={()=>navigate({page:"compare",workspace:workspace.id})}>All saved boards</button>}</div>
    {creating&&<DefinitionForm key={(requestedPreparation??"default")+":"+(requestedHandoff??"manual")} workspace={workspace} endpoint={endpoint} requestedPreparation={requestedPreparation} requestedHandoff={requestedHandoff} boards={listing?.boards} openExisting={async id=>{await navigate({page:"compare",workspace:workspace.id,board:id});}} retrievalCapability={retrievalCapability} done={async result=>{setCreating(false);await navigate({page:"compare",workspace:workspace.id,board:result.definition.board_id});}}/>}
    {!requestedBoard&&!creating&&<section><h2>Saved comparison boards</h2>{!listing?<p role="status">Loading saved boards…</p>:!listing.boards.length?<Notice>No board yet. Add papers, select and prepare sources, then create a comparison board.</Notice>:listing.boards.map(board=><article key={board.board_id} className="history-item"><h3>{board.question}</h3><p className="meta">{board.paper_count} reports × {board.field_count} fields · <Time value={board.created_at}/></p><button onClick={()=>navigate({page:"compare",workspace:workspace.id,board:board.board_id})}>Open comparison board</button></article>)}</section>}
    {requestedBoard&&!visibleView&&!error&&<p role="status">Loading saved comparison board…</p>}
    {visibleView&&(requestedPaper||requestedField)&&!validCell&&<Notice>The saved paper or field is unavailable in this exact definition. Choose another cell in the comparison below or open All saved boards.</Notice>}
    {visibleView&&<BoardWorkspace key={visibleView.definition.revision_id} workspace={workspace} view={visibleView} retrievalCapability={retrievalCapability} requestedPaper={requestedPaper} requestedField={requestedField} requestedRun={requestedRun} requestedPassage={requestedPassage} requestedReturn={requestedReturn} reload={load} navigate={navigate}/>}
  </>;
}

function DefinitionForm({workspace,endpoint,original,done,retrievalCapability,requestedPreparation,requestedHandoff,boards,openExisting}:{workspace:Schema<"WorkspaceSummary">;endpoint:string;original?:Definition;requestedPreparation?:string;requestedHandoff?:string;boards?:Schema<"BoardSummary">[];openExisting?:(id:string)=>Promise<void>;done:(view:View)=>Promise<void>;retrievalCapability?:Schema<"BoardSpanCapability">}) {
  const [preparationId,setPreparationId]=useState(original?.preparation_id??requestedPreparation??workspace.current_preparation_id??workspace.preparations.at(-1)?.id??"");
  const [preparation,setPreparation]=useState<Schema<"PreparationView">|Schema<"CollectionPreparationView">|null>(null),[papers,setPapers]=useState<Schema<"BoardPaper">[]>([]);
  const [selected,setSelected]=useState<string[]>(original?.paper_ids??[]),[question,setQuestion]=useState(original?.question??workspace.question),[fields,setFields]=useState<Field[]>(original?.fields.map(({id,label,subquestion})=>({id,label,subquestion}))??defaults);
  const [profile,setProfile]=useState<BoardProfile|"">(()=>{const pinned=original?.retrieval_profile.profile_id;if(original)return pinned==="lexical_spans_v1"||pinned==="legacy_block_prefix_v1"||pinned==="hybrid_qwen3_06b_rrf_rerank_v1"||pinned==="hybrid_medcpt_passage_rrf_rerank_v1"?pinned:"";return retrievalCapability?.profile_ids.includes("lexical_spans_v1")?"lexical_spans_v1":retrievalCapability?.profile_ids[0]??"";}),[requirements,setRequirements]=useState<ComponentRequirements>(()=>retainedExplicitRequirements(original?.retrieval_profile??{}));
  const profiled=retrievalCapability?.enabled===true,unsupported=!!original&&original.retrieval_profile.profile_id!=="legacy_block_prefix_v1"&&!profiled;
  const explicit=fields.filter(field=>requirements[field.id]?.length).map(field=>({field_id:field.id,requirements:requirements[field.id]}));
  const invalidProfile=profiled&&(!profile||profile==="legacy_block_prefix_v1"&&explicit.length>0);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const [handoff,setHandoff]=useState<ComparisonHandoff|null>(null);
  const definitionEdit={preparationId,selected,question,fields,profile,requirements};
  const baseline=useRef(definitionEdit),baselineLoaded=useRef(false),initializedPreparation=useRef<string|null>(null);
  const dirty=canonical(definitionEdit)!==canonical(baseline.current);
  const localEdit=useRef({dirty,saving:false,restore:()=>{}});localEdit.current.dirty=dirty;
  localEdit.current.restore=()=>{
    const saved=baseline.current;
    setPreparationId(saved.preparationId);setSelected(saved.selected);setQuestion(saved.question);setFields(saved.fields);setProfile(saved.profile);setRequirements(saved.requirements);
    localEdit.current.dirty=false;setError("");
  };
  const guardDefinition=useCallback(async()=>{
    if(localEdit.current.saving)throw new Error("The comparison definition is being saved. Wait for the save to finish before leaving.");
    if(localEdit.current.dirty)throw new Error("This comparison definition has unsaved edits. Create the board or save its revision, or explicitly discard the definition edits before leaving.");
  },[]);
  useEffect(()=>registerDraftFlusher(guardDefinition),[guardDefinition]);
  useEffect(()=>registerUnloadGuard(()=>localEdit.current.dirty||localEdit.current.saving),[]);
  useEffect(()=>registerDraftRecovery({retry:guardDefinition,restore:async()=>{if(localEdit.current.saving)throw new Error("The comparison definition is being saved. Wait for the save to finish before leaving.");localEdit.current.restore();}}),[guardDefinition]);
  function discardDefinition(){if(window.confirm("Discard the unsaved comparison definition edits and restore this form's starting values? Saved boards and judgments are retained."))localEdit.current.restore();}
  useEffect(()=>{let disposed=false;setPreparation(null);setPapers([]);setError("");if(!preparationId)return;
    void (async()=>{try{
      const [result,bibliography]=await Promise.all([api<Schema<"PreparationView">|Schema<"CollectionPreparationView">>(workspacePath(workspace.id)+"/source-preparations/"+encoded(preparationId)),api<Schema<"PreparationPapers">>(workspacePath(workspace.id)+"/source-preparations/"+encoded(preparationId)+"/papers")]);
      if(disposed)return;
      if(result.id!==preparationId||bibliography.preparation_id!==preparationId||!matchesPaperOrigin(bibliography.origin,result)||bibliography.papers.some(paper=>!result.selected_paper_ids.includes(paper.id)))throw new Error("The bibliography does not match this retained source preparation.");
      let captured:ComparisonHandoff|null=null;
      if(requestedHandoff){
        const record=await api<Schema<"DraftRecord">>(workspacePath(workspace.id)+"/drafts/"+encoded(requestedHandoff.startsWith("comparison-handoff:")?requestedHandoff:"comparison-handoff:"+requestedHandoff));
        if(disposed)return;captured=record.data as ComparisonHandoff;
        if(!record.version||captured.preparation_id!==preparationId)throw new Error("The comparison handoff is not acknowledged for this preparation. Return to the preparation and choose Continue to comparison.");
        assertHandoffPreparation(captured,result);
        if(workspace.current_preparation_id!==result.id||workspace.source_revision!==result.source_revision)throw new Error("This handoff is historical because the current preparation changed. Its captured sources remain retained. Return to source selection and explicitly choose the preparation to compare.");
      }
      const nextSelected=original?.preparation_id===preparationId?original.paper_ids:captured?.selected_paper_ids??result.selected_paper_ids;
      if(!baselineLoaded.current&&baseline.current.preparationId===preparationId){baseline.current={...baseline.current,selected:nextSelected,question:captured?.question??baseline.current.question};baselineLoaded.current=true;}
      setHandoff(captured);
      if(initializedPreparation.current!==preparationId){if(captured)setQuestion(captured.question);setSelected(nextSelected);initializedPreparation.current=preparationId;}
      setPreparation(result);setPapers(bibliography.papers);
    }catch(error){if(!disposed)setError((error as Error).message);}})();return()=>{disposed=true;};
  },[preparationId,workspace.id,original,requestedHandoff,workspace.current_preparation_id,workspace.source_revision]);
  const matching=(boards??[]).filter(board=>board.preparation_id===preparationId&&board.question===question&&canonical(board.paper_ids)===canonical(selected));
  async function submit(){if(localEdit.current.saving)return;localEdit.current.saving=true;setBusy(true);setError("");try{if(!preparation||preparation.id!==preparationId)throw new Error("Wait for the retained preparation to load before saving this definition.");if(unsupported||invalidProfile)throw new Error("Choose an explicit available retrieval profile. Legacy retrieval requires explicit component queries to be removed deliberately.");await flushDrafts(guardDefinition);
    const payload={preparation_id:preparationId,question,paper_ids:selected,fields,...(profiled?{schema_version:"mvp.board-profile-request.v2",retrieval_profile_id:profile,field_requirements:explicit}:{}),...(original?{expected_revision_id:original.revision_id}:{})};
    let next!:View;
    await navigationBarrier(async()=>{
      next=await api<View>(endpoint+(original?"/revisions":""),"POST",{...payload,request_id:await requestId(endpoint+":definition",payload)});acknowledgeRequest(endpoint+":definition");
      baseline.current=definitionEdit;localEdit.current.dirty=false;localEdit.current.saving=false;
    });
    await done(next);
  }catch(error){setError((error as Error).message);}finally{localEdit.current.saving=false;setBusy(false);}}
  return <section aria-label={original?"Revise board definition":"New comparison board"}><h2>{original?"Revise board definition":"Create a manual board"}</h2><p className="muted">Your selected reports are preselected. Start with three editable fields and adjust the table to your question. A definition revision keeps old cells historical and starts new cells unassessed.</p><Failure message={error}/>
    <p className="muted">Definition edits stay in this open form until you create the board or save a revision. They are not an autosaved draft.</p>{dirty&&<div className="actions"><p role="status">Unsaved definition edits</p><button type="button" disabled={busy} onClick={discardDefinition}>Discard definition edits…</button></div>}
    {!workspace.preparations.length?<Notice>No prepared sources yet. Open Discover & explore and prepare selected papers first.</Notice>:<form onSubmit={async event=>{event.preventDefault();await submit();}}>
      <label>Retained source preparation<select disabled={busy||!!requestedHandoff} value={preparationId} onChange={event=>setPreparationId(event.target.value)}>{[...workspace.preparations].reverse().map(item=><option key={item.id} value={item.id}>{item.selected_paper_ids.length} prepared reports · source revision {item.source_revision} · {new Date(item.prepared_at).toLocaleString()}</option>)}</select></label>
      {!preparation&&!error&&<p role="status">Loading the retained preparation before editing this definition…</p>}<fieldset disabled={busy||!preparation||preparation.id!==preparationId}>
      <label>Board research question<textarea rows={3} required maxLength={10000} value={question} onChange={event=>setQuestion(event.target.value)}/></label>
      <fieldset><legend>Reports from this preparation · choose up to 30</legend>{papers.map(paper=><label className="check board-paper-choice" key={paper.id}><input type="checkbox" checked={selected.includes(paper.id)} disabled={!selected.includes(paper.id)&&selected.length>=30} onChange={event=>setSelected(ids=>event.target.checked?[...ids,paper.id]:ids.filter(id=>id!==paper.id))}/><span>{paper.title}<span className="meta"> · {sourceLabel(preparation?.sources.find(source=>source.paper_id===paper.id))} · PMID {paper.pmid??"unavailable"}</span></span></label>)}</fieldset>
      {unsupported&&<Notice>Span-profile revision is unavailable in this session. Existing source bindings and judgments remain readable; reconnect to a service that supports this profile before revising.</Notice>}
      <p className="meta">{selected.length} papers × {fields.length} fields = {selected.length*fields.length} cells. Abstract-only and unavailable sources stay explicit.</p>{!!matching.length&&<Notice>A saved board already uses this question and these sources. {matching.map(board=><button type="button" key={board.board_id} onClick={()=>openExisting?.(board.board_id)}>Open existing board · {board.field_count} fields</button>)}</Notice>}<h3>Editable comparison fields</h3>{fields.map((field,index)=><div className="board-field-editor" key={field.id}><label>Field {index+1} label<input required maxLength={200} value={field.label} onChange={event=>setFields(previous=>previous.map((item,i)=>i===index?{...item,label:event.target.value}:item))}/></label><label>Field {index+1} retrieval subquestion<textarea required rows={2} maxLength={2000} value={field.subquestion} onChange={event=>setFields(previous=>previous.map((item,i)=>i===index?{...item,subquestion:event.target.value}:item))}/></label>{fields.length>1&&<button type="button" onClick={()=>setFields(previous=>previous.filter((_,i)=>i!==index))}>Remove field {index+1}</button>}</div>)}
      {profiled&&<><p className="muted">Retrieval for this definition: {profile==="lexical_spans_v1"?"B1 · query-aligned exact lexical spans":profile==="hybrid_qwen3_06b_rrf_rerank_v1"?"Qwen hybrid + reranking · experimental":profile==="hybrid_medcpt_passage_rrf_rerank_v1"?"Biomedical hybrid + reranking · experimental passage adaptation":"B0 · legacy block ranking and prefix"}. This profile is pinned when you create the board.</p><details><summary>Advanced · retrieval profile and component queries</summary><BoardRetrievalProfile profile={profile} onProfile={setProfile} requirements={requirements} onRequirements={setRequirements} fields={fields} original={original} capability={retrievalCapability!}/></details></>}
      <div className="actions"><button type="button" disabled={fields.length>=6} onClick={()=>setFields(previous=>[...previous,{id:"field-"+crypto.randomUUID(),label:"",subquestion:""}])}>Add field</button><button className="primary" disabled={unsupported||invalidProfile||!preparation||!selected.length||!question.trim()||fields.some(field=>!field.label.trim()||!field.subquestion.trim())}>{busy?"Saving definition…":original?"Save new definition revision":"Create comparison board"}</button></div>
    </fieldset></form>}
  </section>;
}

function BoardWorkspace({workspace,view,requestedPaper,requestedField,requestedRun,requestedPassage,requestedReturn,reload,navigate,retrievalCapability}:{workspace:Schema<"WorkspaceSummary">;view:View;requestedPaper?:string;requestedField?:string;requestedRun?:string;requestedPassage?:string;requestedReturn?:"cell"|"comparison";reload:()=>Promise<void>;navigate:Navigate;retrievalCapability?:Schema<"BoardSpanCapability">}) {
  const definition=view.definition,endpoint=workspacePath(workspace.id)+"/boards/"+encoded(definition.board_id);
  const editorView=useDraft<EditorView>(workspace.id,"board-editor:"+definition.board_id+":"+definition.revision_id,{schema_version:"mvp.board-editor-view.v1",board_id:definition.board_id,board_revision_id:definition.revision_id,cells:[]});
  async function saveStep(paper_id:string,field_id:string,step:CellReviewStep){
    if(view.freshness!=="current")return;
    if(!editorView.ready)throw new Error("The saved editor view is still loading. Your research draft remains here.");
    editorView.setData(previous=>({...previous,cells:[...previous.cells.filter(cell=>cell.paper_id!==paper_id||cell.field_id!==field_id),{paper_id,field_id,step}]}));await editorView.save();
  }
  const [selection,setSelection]=useState<{paper:string;field:string}|null>(requestedPaper&&requestedField&&definition.paper_ids.includes(requestedPaper)&&definition.fields.some(field=>field.id===requestedField)?{paper:requestedPaper,field:requestedField}:null),[error,setError]=useState(""),[revising,setRevising]=useState(false);
  const [needsReview,setNeedsReview]=useState(false),[investigateSelected,setInvestigateSelected]=useState(false);
  const [includeHistory,setIncludeHistory]=useState(false),[proposalRefresh,setProposalRefresh]=useState(0);
  const editor=useRef<HTMLDivElement>(null),table=useRef<HTMLDivElement>(null);
  const restoringTableFocus=useRef(false);
  const returnCell=useRef<{paper:string;field:string}|null>(null);const [tableReturn,setTableReturn]=useState(0);
  function revealFocusedCell(event:FocusEvent<HTMLDivElement>){
    if(restoringTableFocus.current||!window.matchMedia("(max-width: 520px)").matches)return;
    const scroller=event.currentTarget;
    const target=event.target as HTMLElement;
    window.requestAnimationFrame(()=>{
      if(scroller.isConnected&&document.activeElement===target){
        revealComparisonKeyboardFocus(scroller,target);
      }
    });
  }
  useLayoutEffect(()=>{
    if(selection||!tableReturn||!returnCell.current)return;
    const restored=returnCell.current;
    const position=typeof window!=="undefined"?comparisonTablePosition(window.history?.state?.comparisonPosition,workspace.id,definition.board_id,definition.revision_id):null;
    if(position&&table.current)table.current.scrollLeft=position.left;
    const button=Array.from(table.current?.querySelectorAll<HTMLButtonElement>("[data-board-cell]")??[]).find(item=>item.dataset.boardCell===restored.paper+":"+restored.field);
    restoringTableFocus.current=true;
    try{
      button?.focus({preventScroll:true});
    }finally{
      restoringTableFocus.current=false;
    }
    if(position)window.scrollTo({top:position.top,behavior:"instant"});
    else button?.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});
  },[selection,tableReturn,workspace.id,definition.board_id,definition.revision_id]);
  const [editorFocus,setEditorFocus]=useState(0);
  useLayoutEffect(()=>{if(editorFocus&&editor.current){editor.current.focus({preventScroll:true});editor.current.scrollIntoView({block:"nearest",behavior:"instant"});}},[editorFocus,selection]);
  useEffect(()=>{setSelection(requestedPaper&&requestedField&&definition.paper_ids.includes(requestedPaper)&&definition.fields.some(field=>field.id===requestedField)?{paper:requestedPaper,field:requestedField}:null);},[requestedPaper,requestedField,definition.revision_id]);
  async function choose(paper:string,field:string,investigate=false){try{
    if(typeof window!=="undefined"&&table.current&&window.history?.replaceState)window.history.replaceState({...window.history.state,comparisonPosition:{workspace:workspace.id,board:definition.board_id,revision:definition.revision_id,left:table.current.scrollLeft,top:window.scrollY}},"",window.location.href);
    const outcome=await navigate({page:"compare",workspace:workspace.id,board:definition.board_id,revision:definition.revision_id,paper,field});
    if(outcome&&outcome.status==="blocked"){setError(outcome.message);return;}
    setInvestigateSelected(investigate);setSelection({paper,field});setEditorFocus(value=>value+1);setError("");
  }catch(error){setError((error as Error).message);}}
  async function backToTable(){if(!selection)return;const target=selection;const outcome=await navigate({page:"compare",workspace:workspace.id,board:definition.board_id,revision:definition.revision_id});if(outcome&&outcome.status==="blocked"){setError(outcome.message);return;}returnCell.current=target;setSelection(null);setTableReturn(value=>value+1);}
  useLayoutEffect(()=>{
    const position=typeof window!=="undefined"?comparisonTablePosition(window.history?.state?.comparisonPosition,workspace.id,definition.board_id,definition.revision_id):null;
    if(position&&table.current)table.current.scrollLeft=position.left;
    if(requestedPaper&&requestedField&&!requestedPassage){
      editor.current?.focus({preventScroll:true});if(!position)editor.current?.scrollIntoView({block:"start",behavior:"instant"});
    }else if(requestedReturn==="comparison")table.current?.focus({preventScroll:true});
    if(position&&!requestedPassage)window.scrollTo({top:position.top,behavior:"instant"});
  },[workspace.id,definition.revision_id,requestedPaper,requestedField,requestedPassage,requestedReturn]);
  async function openPassageSearch(paper?:string,field?:string){
    if(typeof window!=="undefined"&&window.history?.replaceState&&table.current)window.history.replaceState({...window.history.state,comparisonPosition:{workspace:workspace.id,board:definition.board_id,revision:definition.revision_id,left:Math.max(0,Math.min(10000000,table.current.scrollLeft)),top:Math.max(0,Math.min(10000000,window.scrollY))}},"",window.location.href);
    const outcome=await navigate({page:"evidence",workspace:workspace.id,board:definition.board_id,revision:definition.revision_id,preparation:definition.preparation_id,paper,field});
    if(outcome&&outcome.status==="blocked")setError(outcome.message);
  }
  const pairs=definition.paper_ids.flatMap(paper=>definition.fields.map(field=>({paper,field:field.id})));
  const submitted=view.cells.filter(cell=>!!cell.head).length,supported=view.cells.filter(cell=>cell.head?.semantic_assessment==="human_supported").length;
  const position=pairs.findIndex(pair=>pair.paper===selection?.paper&&pair.field===selection?.field);
  const nextIncomplete=[...pairs.slice(position+1),...pairs.slice(0,position+1)].find(pair=>!view.cells.find(cell=>cell.paper_id===pair.paper&&cell.field_id===pair.field)?.head);
  const visiblePapers=needsReview?definition.papers.filter(paper=>definition.fields.some(field=>unresolvedCell(view,paper.id,field.id))):definition.papers;
  const nextPaper=nextIncomplete&&definition.papers.find(paper=>paper.id===nextIncomplete.paper),nextField=nextIncomplete&&definition.fields.find(field=>field.id===nextIncomplete.field);
  const nextCell=nextPaper&&nextField?{paperId:nextPaper.id,paperTitle:nextPaper.title,fieldLabel:nextField.label}:undefined;
  return <><section><p className="eyebrow">{view.freshness==="current"?"CURRENT BOARD DEFINITION":"HISTORICAL OR CHANGED DEPENDENCIES · READ ONLY"}</p><h2>{definition.question}</h2><p className="meta">{definition.paper_ids.length} reports × {definition.fields.length} fields · <Time value={definition.created_at}/></p>
    {view.freshness!=="current"&&<Notice>{view.freshness_reasons.join(" ")} This comparison is read-only. Original source bindings and judgments remain inspectable. To work with changed dependencies, open Comparison tools and revision history, then choose Revise board definition.</Notice>}
    <ComparisonLineage definition={definition} navigate={navigate}/><details className="comparison-secondary-tools"><summary>Comparison tools and revision history</summary><div className="actions"><button onClick={()=>void openPassageSearch()}>Search passages for this comparison</button></div><p className="muted">Open passage search with this question and the exact retained papers and sources. No search runs until you request it.</p>
    <Failure message={error}/><div className="control-row"><label>Definition revision<select value={definition.revision_id} onChange={event=>void navigate({page:"compare",workspace:workspace.id,board:definition.board_id,revision:event.target.value})}>{view.definitions.map(item=><option key={item.revision_id} value={item.revision_id}>{item.revision_id===view.current_revision_id?"Latest":"Historical"} · {new Date(item.created_at).toLocaleString()} · {item.paper_count} × {item.field_count}</option>)}</select></label><button onClick={async()=>{try{await flushDrafts();setRevising(!revising);}catch(error){setError((error as Error).message);}}}>{revising?"Close definition form":"Revise board definition"}</button></div>
    <details><summary>Original citation set, preparation and retrieval bindings</summary><pre>{JSON.stringify({board_id:definition.board_id,revision_id:definition.revision_id,parent_revision_id:definition.parent_revision_id,search_id:definition.search_id,search_sha256:definition.search_sha256,...("collection_ref" in definition?{collection_ref:definition.collection_ref,member_snapshot_sha256:definition.member_snapshot_sha256}:{}),preparation_id:definition.preparation_id,source_revision:definition.source_revision,source_manifest_sha256:definition.source_manifest_sha256,retrieval_profile:definition.retrieval_profile},null,2)}</pre></details></details>
  </section>
  {revising&&<DefinitionForm workspace={workspace} endpoint={endpoint} original={definition} retrievalCapability={retrievalCapability} done={async next=>{setRevising(false);await navigate({page:"compare",workspace:workspace.id,board:definition.board_id,revision:next.definition.revision_id});}}/>}
  <p className="board-guide">Open a cell, select an exact excerpt, then comment and save. Draft notes stay separate from entries saved to the table.</p>{(editorView.state==="error"||editorView.state==="conflict")&&<aside className="notice error" role="alert"><p>The editor view changed or could not be saved. {editorView.error} Your research text and evidence remain in their separate cell draft.</p><button onClick={()=>void editorView.restore().catch(error=>setError(error.message))}>Restore latest editor view — keep research draft</button></aside>}<p className="meta" role="status">{submitted} / {pairs.length} cells saved to the table · {supported} human-supported · drafts and unreviewed values are counted separately.</p><div className={"comparison-layout"+(selection?" has-editor":"")}><section className="comparison-table-pane" hidden={!!selection}><h2 id="comparison-table" data-workspace-section="Comparison table" tabIndex={-1}>Paper × field comparison</h2><p className="muted">Reports are not assumed to be independent studies. Opening the board does not retrieve evidence.</p>
    <div className="actions" aria-label="Comparison views"><button aria-pressed={!needsReview} onClick={()=>setNeedsReview(false)}>Overview</button><button aria-pressed={needsReview} onClick={()=>setNeedsReview(true)}>Needs review</button></div>{needsReview&&<p className="muted">Showing reports with unsubmitted, unresolved, missing-information or outdated cells, or unavailable sources. This view does not establish a research gap.</p>}{!visiblePapers.length&&<p>No reports match this view.</p>}
    <div ref={table} className="board-table-scroll" onFocusCapture={revealFocusedCell} tabIndex={0} role="region" aria-label="Comparison table · scroll horizontally on small screens"><table className="board-table" style={{minWidth:210+definition.fields.length*180}}><thead><tr><th scope="col">Retained report</th>{definition.fields.map(field=><th scope="col" key={field.id}><span>{field.label}</span><span className="meta">{field.subquestion}</span></th>)}</tr></thead><tbody>{visiblePapers.map(paper=>{const source=definition.sources.find(source=>source.paper_id===paper.id);return <tr key={paper.id}><th scope="row"><span>{paper.title}</span><span className="meta">PMID {paper.pmid??"unavailable"} · {sourceLabel(source)} · {source?.status??"unavailable"}</span></th>{definition.fields.map(field=>{const cell=view.cells.find(cell=>cell.paper_id===paper.id&&cell.field_id===field.id);return <td key={field.id}><button className="board-cell" data-board-cell={paper.id+":"+field.id} aria-label={`${field.label} for ${paper.title}`} aria-pressed={selection?.paper===paper.id&&selection.field===field.id} onClick={()=>choose(paper.id,field.id)}><span className="board-cell-value">{!cell?.head?"Not yet submitted":cell.head.value??(cell.head.scope_result==="not_found_in_inspected_material"?"Not found in inspected material":"No value recorded")}</span><span className="meta">JUDGMENT · {words(cell?.head?.semantic_assessment??"unassessed")}</span><span className="meta">SCOPE · {words(cell?.head?.scope_result??"not_assessed")}</span><span className="meta">{cell?.head?.reference_integrity==="checked"?"EXACT REFERENCES CHECKED":"NO CHECKED REFERENCES"} · {view.freshness.toUpperCase()}</span>{!!cell?.draft_version&&<span className="meta">SAVED DRAFT · v{cell.draft_version}</span>}</button>{unresolvedCell(view,paper.id,field.id)&&<button className="board-investigate-action" onClick={()=>choose(paper.id,field.id,true)}>Investigate related literature<span className="visually-hidden"> · {field.label} · {paper.title}</span></button>}</td>;})}</tr>;})}</tbody></table></div>
  </section>
  {selection&&<div className="board-editor-anchor" ref={editor} tabIndex={-1}><div className="actions board-editor-navigation"><button onClick={()=>backToTable()}>Back to table</button></div><CellEditor consumeInvestigationLaunch={()=>setInvestigateSelected(false)} initiallyInvestigating={investigateSelected} navigate={navigate} key={definition.revision_id+":"+selection.paper+":"+selection.field} endpoint={endpoint} view={view} paperId={selection.paper} fieldId={selection.field} requestedRun={requestedRun} requestedPassage={requestedPassage} openPassageSearch={()=>openPassageSearch(selection.paper,selection.field)} reload={reload} proposalRefresh={proposalRefresh} savedStep={editorView.ready&&editorView.state==="saved"?editorView.data.cells.find(cell=>cell.paper_id===selection.paper&&cell.field_id===selection.field)?.step:undefined} navigationReady={editorView.ready} saveStep={step=>saveStep(selection.paper,selection.field,step)} backToTable={backToTable} nextIncomplete={nextIncomplete?()=>choose(nextIncomplete.paper,nextIncomplete.field):undefined} nextCell={nextCell}/></div>}
  </div><details className="comparison-secondary-tools"><summary>Optional AI proposals for this comparison</summary><ProposalControls endpoint={endpoint} view={view} changed={()=>setProposalRefresh(value=>value+1)}/></details><section><h2 id="comparison-export" data-workspace-section="Export comparison" tabIndex={-1}>Export this board</h2><p className="muted">Audit JSON always includes the selected definition’s immutable cell history and candidate retrieval audit. The history option includes every saved board definition, including revisions after the one shown.</p><p className="muted">Board exports use separate schemas and retain null values, inspected scope, source anchors and human judgment states. Private source-linked exports stay local unless you choose to share them.</p><label className="check"><input type="checkbox" checked={includeHistory} onChange={event=>setIncludeHistory(event.target.checked)}/>Include all saved board definitions in audit JSON</label><div className="actions"><a className="button primary" download href={`/api/v1/${endpoint}/exports?format=csv&history=${includeHistory}&revision_id=${encoded(definition.revision_id)}`}>Download board CSV</a><a className="button" download href={`/api/v1/${endpoint}/exports?format=json&history=${includeHistory}&revision_id=${encoded(definition.revision_id)}`}>Download board audit JSON</a></div></section>
  </>;
}

function CellEditor({consumeInvestigationLaunch,initiallyInvestigating,navigate,endpoint,view,paperId,fieldId,requestedRun,requestedPassage,openPassageSearch,reload,proposalRefresh,savedStep,navigationReady,saveStep,backToTable,nextIncomplete,nextCell}:{endpoint:string;view:View;paperId:string;fieldId:string;requestedRun?:string;requestedPassage?:string;openPassageSearch:()=>Promise<void>;reload:()=>Promise<void>;proposalRefresh:number;savedStep?:CellReviewStep;navigationReady:boolean;saveStep:(step:CellReviewStep)=>Promise<void>;backToTable:()=>Promise<void>;nextIncomplete?:()=>Promise<void>;nextCell?:{paperId:string;paperTitle:string;fieldLabel:string};initiallyInvestigating:boolean;consumeInvestigationLaunch:()=>void;navigate:Navigate}) {
  const definition=view.definition,paper=definition.papers.find(paper=>paper.id===paperId)!,field=definition.fields.find(field=>field.id===fieldId)!,source=definition.sources.find(source=>source.paper_id===paperId);
  const paperPosition=definition.paper_ids.indexOf(paperId)+1,fieldPosition=definition.fields.findIndex(item=>item.id===fieldId)+1;
  const head=view.cells.find(cell=>cell.paper_id===paperId&&cell.field_id===fieldId)?.head??null;
  const readOnly=view.freshness!=="current";
  const [investigating,setInvestigating]=useState(initiallyInvestigating),[investigationReturn,setInvestigationReturn]=useState(0);
  const investigationTrigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{if(initiallyInvestigating){setInvestigating(true);consumeInvestigationLaunch();}},[initiallyInvestigating,consumeInvestigationLaunch]);
  useLayoutEffect(()=>{if(investigationReturn){investigationTrigger.current?.focus({preventScroll:true});investigationTrigger.current?.scrollIntoView({block:"nearest",behavior:"instant"});}},[investigationReturn]);
  const draft=useBoardDraft(endpoint+"/drafts/"+encoded(paperId)+"/"+encoded(fieldId),definition.revision_id,head?.id??null,readOnly);
  const [editing,setEditing]=useState(!head),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [savedRevision,setSavedRevision]=useState<Cell|null>(null),[attempted,setAttempted]=useState(false);
  const [step,setStep]=useState<CellReviewStep>(requestedPassage?"evidence":"evidence"),[commentFocus,setCommentFocus]=useState(0);
  const commentInput=useRef<HTMLTextAreaElement>(null),initializedStep=useRef(false),actionPending=useRef(false);
  const sourceHeading=useRef<HTMLHeadingElement>(null),[sourceFocus,setSourceFocus]=useState(0);
  useEffect(()=>{if(!draft.ready||!navigationReady||initializedStep.current)return;initializedStep.current=true;setStep(requestedPassage?"evidence":savedStep??derivedCellStep(readOnly||(!editing&&head)?fromHead(head):draft.data,!!head&&!editing));},[draft.ready,navigationReady,savedStep,requestedPassage,readOnly,editing,head,draft.data]);
  useLayoutEffect(()=>{if(commentFocus&&step==="comment"){commentInput.current?.focus({preventScroll:true});commentInput.current?.scrollIntoView({block:"nearest",behavior:"instant"});}},[commentFocus,step]);
  async function moveTo(next:CellReviewStep,focusComment=false){
    if(!readOnly){await draft.save();await saveStep(next);}setStep(next);if(focusComment)setCommentFocus(value=>value+1);
  }
  useLayoutEffect(()=>{if(sourceFocus){sourceHeading.current?.focus({preventScroll:true});sourceHeading.current?.scrollIntoView({block:"nearest",behavior:"instant"});}},[sourceFocus]);
  const [candidates,setCandidates]=useState<BoardCandidateResult|null>(null),[inspection,setInspection]=useState<Schema<"BoardSourceInspection">|null>(null),[context,setContext]=useState<Schema<"BoardReferenceContext">|null>(null);
  const [returnedOmitted,setReturnedOmitted]=useState(0);
  const [history,setHistory]=useState<Schema<"BoardCellHistory">|null>(null),[activeReference,setActiveReference]=useState<ReferenceInput|null>(null);
  const [rangeStart,setRangeStart]=useState(0),[rangeEnd,setRangeEnd]=useState(0),[referenceLabels,setReferenceLabels]=useState<Map<string,string>>(new Map());
  useEffect(()=>{if(draft.ready&&head&&draft.expectedHead===head.id&&draft.version>0)setEditing(true);},[draft.ready,draft.version,draft.expectedHead,head]);
  const editable=!readOnly&&editing&&draft.ready;
  async function action(operation:()=>Promise<void>){if(actionPending.current)return;actionPending.current=true;setBusy(true);setError("");try{await operation();}catch(error){setError((error as Error).message);}finally{actionPending.current=false;setBusy(false);}}
  const hybrid=String(definition.retrieval_profile.profile_id??"").startsWith("hybrid_");
  const [indexMessage,setIndexMessage]=useState("Index not checked for this exact cell source.");
  const [retrievalJob,setRetrievalJob]=useState(""),[retrievalActive,setRetrievalActive]=useState(false),[retrievalFailed,setRetrievalFailed]=useState(false);
  async function retrieve(){await action(async()=>{
    await draft.save();
    const payload={expected_revision_id:definition.revision_id,paper_id:paperId,field_id:fieldId,top_k:3};
    const jobId=await requestId(endpoint+":"+paperId+":"+fieldId+":candidates",payload,hybrid&&retrievalFailed);
    if(hybrid){setRetrievalJob(jobId);setRetrievalActive(true);}
    try{
      const result=await api<BoardCandidateResult>(endpoint+"/candidates","POST",{...payload,request_id:jobId});
      if((result.schema_version==="mvp.board-candidates.spans.v2"||result.schema_version==="mvp.board-candidates.hybrid.v1")&&(result.board_id!==definition.board_id||result.board_revision_id!==definition.revision_id||result.paper_id!==paperId||result.field_id!==fieldId||result.field_revision_id!==field.revision_id||result.preparation_id!==definition.preparation_id||result.source_manifest_sha256!==definition.source_manifest_sha256||result.retrieval_profile_sha256!==definition.retrieval_profile_sha256))throw new Error("The span candidates do not match this exact cell, source preparation and retrieval profile.");
      setCandidates(result);setRetrievalFailed(false);
    }catch(error){if(hybrid)setRetrievalFailed(true);throw error;}finally{setRetrievalActive(false);}
  });}
  async function indexCell(){await action(async()=>{
    await draft.save();const jobId=crypto.randomUUID();setRetrievalJob(jobId);setRetrievalActive(true);
    try{
      const value=await api<{state:string}>(workspacePath(definition.workspace_id)+"/hybrid-index","POST",{request_id:jobId,profile_id:definition.retrieval_profile.profile_id,device:definition.retrieval_profile.device??"cpu",expected_preparation_id:definition.preparation_id,expected_source_revision:definition.source_revision,board_context:{board_id:definition.board_id,board_revision_id:definition.revision_id,paper_id:paperId,field_id:fieldId}});
      setIndexMessage("Exact cell source index: "+value.state);
    }catch(error){setIndexMessage("Index attempt failed or was cancelled. Inspect its status; retry explicitly.");throw error;}finally{setRetrievalActive(false);}
  });}
  function retainLabel(reference:Reference){setReferenceLabels(previous=>new Map(previous).set(canonical(input(reference)),reference.quote));}
  async function inspect(reference?:ReferenceInput,offset=0,start=0,blockId?:string){if(!source)return;await action(async()=>{
    const params=new URLSearchParams({revision_id:definition.revision_id,offset:String(offset),limit:"3",start:String(start)});if(reference||blockId)params.set("block_id",reference?.block_id??blockId!);if(reference)params.set("start",String(reference.start));
    const value=await api<Schema<"BoardSourceInspection">>(endpoint+"/sources/"+encoded(source.source_id)+"/blocks?"+params);setInspection(value);setContext(null);setStep("evidence");setSourceFocus(count=>count+1);
    const block=reference?value.blocks.find(block=>block.block_id===reference.block_id):value.blocks[0];
    if(block){setActiveReference(reference??block.reference);setRangeStart(Math.max(reference?.start??block.start,block.start));setRangeEnd(Math.min(reference?.end??block.end,block.end));const range=reference?{...reference,start:Math.max(reference.start,block.start),end:Math.min(reference.end,block.end)}:input(block.reference);setReferenceLabels(previous=>new Map(previous).set(canonical(range),Array.from(block.text).slice(range.start-block.start,range.end-block.start).join("")));}
  });}
  async function inspectSaved(reference:Reference|RefSummary){await action(async()=>{const result=await api<Schema<"BoardReferenceContext">>(endpoint+"/references/"+encoded(reference.id)+"/context?revision_id="+encoded(definition.revision_id));setContext(result);setInspection(null);setStep("evidence");setSourceFocus(count=>count+1);setActiveReference(result.reference);setRangeStart(Math.max(result.reference.start,result.block.start));setRangeEnd(Math.min(result.reference.end,result.block.end));retainLabel(result.reference);});}
  async function inspectProposal(proposal:Schema<"CellProposal">,reference:Reference){await action(async()=>{const result=await api<Schema<"BoardReferenceContext">>(endpoint+"/proposals/"+encoded(proposal.id)+"/references/"+encoded(reference.id)+"/context");setContext(result);setInspection(null);setStep("evidence");setSourceFocus(count=>count+1);setActiveReference(result.reference);setRangeStart(Math.max(result.reference.start,result.block.start));setRangeEnd(Math.min(result.reference.end,result.block.end));retainLabel(result.reference);});}
  useEffect(()=>{
    if(!requestedPassage&&!requestedRun)return;
    let active=true;setContext(null);setInspection(null);setActiveReference(null);setError("");
    if(!requestedRun||!requestedPassage){setError("A returned passage needs both its saved run and passage identifiers. No evidence was attached.");return;}
    setBusy(true);
    const params=new URLSearchParams({revision_id:definition.revision_id,paper_id:paperId,field_id:fieldId,run_id:requestedRun,passage_id:requestedPassage});
    void api<Schema<"BoardPassageSourceContext">>(endpoint+"/passage-source-context?"+params).then(result=>{
      if(!source||result.paper.id!==paperId||result.source.paper_id!==paperId||result.reference.paper_id!==paperId||result.source.source_id!==source.source_id||result.reference.source_id!==source.source_id||result.reference.source_version!==source.version||result.reference.source_sha256!==source.source_sha256||result.reference.blocks_sha256!==source.blocks_sha256)throw new Error("The returned passage does not match this exact cell’s retained paper and source binding. No evidence was attached.");
      if(!active)return;
      setContext(result);setStep("evidence");setReturnedOmitted(result.passage_omitted_after);setSourceFocus(count=>count+1);setActiveReference(result.reference);setRangeStart(result.reference.start);setRangeEnd(result.reference.end);retainLabel(result.reference);
    }).catch(error=>{if(active)setError(error.message);}).finally(()=>{if(active)setBusy(false);});
    return()=>{active=false;};
  },[endpoint,definition.revision_id,paperId,fieldId,requestedRun,requestedPassage]);
  const activeBlock=context?.block??inspection?.blocks.find(block=>block.block_id===activeReference?.block_id)??inspection?.blocks[0];
  function selectedInput():ReferenceInput|null {if(!activeBlock)return null;return {...input(activeBlock.reference),start:rangeStart,end:rangeEnd};}
  const rangeValid=!!activeBlock&&Number.isInteger(rangeStart)&&Number.isInteger(rangeEnd)&&rangeStart>=activeBlock.start&&rangeEnd<=activeBlock.end&&rangeEnd>rangeStart;
  function addRange(kind:"references"|"inspected_ranges"){
    const range=selectedInput();if(!range||!rangeValid)return;
    const quote=Array.from(activeBlock!.text).slice(range.start-activeBlock!.start,range.end-activeBlock!.start).join("");
    setReferenceLabels(previous=>new Map(previous).set(canonical(range),quote));
    draft.setData(previous=>({...previous,[kind]:previous[kind].some(existing=>sameRange(existing,range))?previous[kind]:[...previous[kind],range]}));
  }
  async function attachEvidence(){
    const range=selectedInput();if(!range||!rangeValid)return;
    await action(async()=>navigationBarrier(async()=>{
      setReferenceLabels(previous=>new Map(previous).set(canonical(range),Array.from(activeBlock!.text).slice(range.start-activeBlock!.start,range.end-activeBlock!.start).join("")));
      draft.setData(previous=>({...previous,references:previous.references.some(existing=>sameExcerpt(existing,range))?previous.references:[...previous.references,range],inspected_ranges:previous.inspected_ranges.some(existing=>sameExcerpt(existing,range))?previous.inspected_ranges:[...previous.inspected_ranges,range]}));
      await draft.save();const acknowledged=draft.snapshot();
      if(!acknowledged.version||!acknowledged.data.references.some(existing=>sameExcerpt(existing,range))||!acknowledged.data.inspected_ranges.some(existing=>sameExcerpt(existing,range)))throw new Error("The excerpt draft was not acknowledged. Your existing text remains here; retry before continuing.");
      await moveTo("comment",true);
    }));
  }
  async function revise(keep=false){await action(async()=>{await reload();const latest=await api<View>(endpoint);if(latest.definition.revision_id!==definition.revision_id||latest.freshness!=="current")throw new Error("Board dependencies changed. Reopen the latest definition; your edits remain retained.");const latestHead=latest.cells.find(cell=>cell.paper_id===paperId&&cell.field_id===fieldId)?.head??null;await draft.rebase(keep?draft.data:fromHead(latestHead),latestHead?.id??null);setEditing(true);setSavedRevision(null);setAttempted(false);await moveTo("comment",true);});}
  async function submit(){setAttempted(true);if(validation.length)return;await action(async()=>{await navigationBarrier(async()=>{
    await draft.save();const snapshot=draft.snapshot();const payload={expected_revision_id:definition.revision_id,paper_id:paperId,field_id:fieldId,draft_version:snapshot.version,supersedes_id:snapshot.expectedHead};
    const saved=await api<Cell>(endpoint+"/cell-revisions","POST",{...payload,request_id:await requestId(endpoint+":"+paperId+":"+fieldId+":submit",payload)});
    if(saved.board_revision_id!==definition.revision_id||saved.paper_id!==paperId||saved.field_id!==fieldId||saved.supersedes_id!==snapshot.expectedHead)throw new Error("The save acknowledgment does not belong to this exact cell revision. Your draft is retained; reopen the saved cell before retrying.");
    setSavedRevision(saved);await draft.reload();setEditing(false);setStep("review");await saveStep("review");await reload();
  });});}
  async function loadHistory(offset=0){await action(async()=>{const value=await api<Schema<"BoardCellHistory">>(endpoint+"/cells/"+encoded(paperId)+"/"+encoded(fieldId)+"/history?revision_id="+encoded(definition.revision_id)+"&offset="+offset+"&limit=10");setHistory(previous=>offset&&previous?{...value,items:[...previous.items,...value.items]}:value);});}
  const displayed=readOnly||(!editing&&head)?fromHead(head):draft.data;
  const investigationAvailable=unresolvedCell(view,paperId,fieldId)||unresolvedInvestigationDraft(draft.data);
  const noteOnly=!head&&displayed.value!==null&&!!displayed.value.trim()&&!displayed.references.length&&displayed.semantic_assessment==="unassessed"&&displayed.scope_result==="not_assessed";
  const validation=[...cellGuidance(displayed),...(noteOnly?["This is an autosaved note, not a reviewed entry. Select evidence and record your judgment, or explicitly record missing information with an empty value."]:[])];
  const citation=[paper.authors.slice(0,2).join(", "),paper.year,paper.pmid?"PMID "+paper.pmid:paper.title,sourceLabel(source)].filter(Boolean).join(" · ");
  const selectedExcerpts=<><h3>Selected evidence</h3>{!displayed.references.length?<p className="muted">No excerpt selected. Your notes can still be saved as a draft. Missing information must be stated explicitly.</p>:displayed.references.map((reference,index)=>{const saved=head?.references.find(item=>sameRange(input(item),reference));return <RetainedExcerpt key={canonical(reference)} range={reference} quote={referenceLabels.get(canonical(reference))} index={index} endpoint={endpoint} revisionId={definition.revision_id} paperId={paperId} citation={citation} disabled={busy} canRemove={editable} onInspect={()=>saved?inspectSaved(saved):inspect(reference)} onRemove={()=>draft.setData(previous=>({...previous,references:previous.references.filter((_,i)=>i!==index)}))}/>;})}<p className="meta">{displayed.references.length}/5 references · {displayed.inspected_ranges.length} declared inspected ranges. Exact source matching does not establish support.</p>{editable&&<button type="button" disabled={busy} onClick={()=>void action(()=>moveTo("evidence"))}>Add or change evidence</button>}</>;
  return <>{investigating&&draft.ready&&<InvestigationNavigator navigate={navigate} workspaceId={definition.workspace_id} originalContext={{paperTitle:paper.title,fieldLabel:field.label,fieldQuestion:field.subquestion}} context={{board_id:definition.board_id,expected_board_revision_id:definition.revision_id,paper_id:paperId,field_id:fieldId,expected_cell_head_id:head?.id??null,expected_draft_version:draft.version,local_draft:draft.data}} canCreate={!readOnly&&investigationAvailable&&draft.state!=="conflict"&&draft.state!=="error"} onReturn={async origin=>{
    if(origin&&origin.board.revision_id!==definition.revision_id){const result=await navigate({page:"compare",workspace:definition.workspace_id,board:origin.board.board_id,revision:origin.board.revision_id,paper:origin.paper_id,field:origin.field_id});if(result?.status==="blocked")throw new Error(result.message);}
    await reload();setInvestigating(false);setInvestigationReturn(value=>value+1);
  }}/>}{investigating&&!draft.ready&&<p role="status">Loading the original cell draft…</p>}<section hidden={investigating} className="board-cell-editor" aria-label={`${field.label} cell editor`}><header className="cell-editor-identity"><p className="eyebrow">MANUAL CELL · {sourceLabel(source)} · {view.freshness.toUpperCase()}</p><p className="meta" aria-label="Current paper and field">Paper {paperPosition} of {definition.paper_ids.length} · Field {fieldPosition} of {definition.fields.length}</p><h2>{field.label}</h2><h3>{paper.title}</h3><p className="muted">{definition.paper_ids.length===1?`This comparison contains one paper. ${definition.fields.length===1?"This field describes":"All "+definition.fields.length+" fields describe"} this same report.`:"Each field describes the paper named above. Other papers have their own fields."}</p><p>{field.subquestion}</p><p className="meta">{citation} · {source?.status??"unavailable"}</p></header>

    <Failure message={error}/>{error&&<p className="muted">Your entered values and references remain here. A connection timeout may follow a completed save; reopen or retry the same save to reconcile its retained request ID.</p>}
    {savedRevision&&<aside role="status" className="notice"><p>Saved to comparison.</p><p className="meta">{savedRevision.semantic_assessment==="unassessed"?"Saved without a human support judgment.":"Your declared judgment is retained."}</p>{!busy&&<p className="muted" aria-label="Next unfinished cell destination">{nextCell?<>{nextCell.paperId===paperId?"Next: another field in the same paper":"Next: a different paper"} — {nextCell.fieldLabel} for {nextCell.paperTitle}.</>:"No unfinished cells remain."}</p>}<div className="actions"><button disabled={!nextIncomplete||busy} onClick={()=>void nextIncomplete?.()}>Next unfinished cell</button><button disabled={busy} onClick={()=>void backToTable()}>Back to table</button></div></aside>}
    {readOnly&&<Notice>This retained definition is read-only. Original evidence and judgments remain inspectable; no editor navigation is written to it.</Notice>}
    {readOnly&&draft.ready&&(draft.version>0||canonical(draft.data)!==canonical(emptyCell()))&&<details className="board-historical-draft"><summary>Retained historical draft · not submitted</summary><p className="muted">These retained edits belong to this original definition. They are read-only and remain separate from submitted cell values and judgments.</p><p className="meta">DRAFT VERSION {draft.version} · EXPECTED CELL HEAD {draft.expectedHead??"none"}</p><pre>{JSON.stringify(draft.data,null,2)}</pre></details>}
    {!readOnly&&<DraftStatus draft={draft}/>}{!readOnly&&(head||draft.state==="conflict")&&<div className="actions">{head&&!editing&&draft.state!=="conflict"&&<button disabled={busy||!draft.ready} onClick={()=>void revise()}>Edit saved cell</button>}{draft.state==="conflict"&&<button disabled={busy} onClick={()=>void revise(true)}>Rebase retained edits on latest saved cell</button>}</div>}
    {source?.source_type==="abstract"&&<Notice>Only the retained abstract is available. A missing detail here does not establish absence from the full paper.</Notice>}{(!source||source.source_type==="none")&&<Notice>No inspectable source was retained. Record missing information explicitly; do not infer a value from a citation.</Notice>}
    <nav id="comparison-assessment" data-workspace-section="Evidence assessment" tabIndex={-1} className="cell-review-steps" aria-label="Cell review steps">{cellReviewSteps.map(item=><button key={item.id} aria-current={step===item.id?"step":undefined} disabled={busy||!draft.ready||!navigationReady} onClick={()=>void action(()=>moveTo(item.id,item.id==="comment"))}>{item.label}</button>)}</nav>
    <div className="cell-review-panels">
    <section className="cell-evidence-stage" hidden={step!=="evidence"} aria-label="Select evidence"><h3>1. Select evidence</h3><p className="muted">Find candidate excerpts, read their exact source, then explicitly choose what to use. Finding or opening an excerpt does not mark it inspected or supported.</p>
      {hybrid&&<details><summary>Optional source index</summary><p role="status">{indexMessage}</p><button disabled={busy||readOnly||!source||source.source_type==="none"} onClick={()=>void indexCell()}>Index this cell’s source</button><p className="muted">Install and check the optional pack in Research &amp; AI Settings first. A failed hybrid run does not fall back to another profile.</p></details>}
      <div className="actions"><button className="primary" disabled={busy||readOnly||!source||source.source_type==="none"} onClick={()=>void retrieve()}>{hybrid&&retrievalFailed?"Retry excerpts in this paper":"Find excerpts in this paper"}</button><button disabled={busy||!source||source.source_type==="none"} onClick={()=>void inspect()}>Browse this source</button></div>
      {hybrid&&<PollingHybridJobStatus endpoint={workspacePath(definition.workspace_id)} jobId={retrievalJob} active={retrievalActive}/>}
      {candidates&&<BoardCandidates result={candidates} busy={busy} onInspect={reference=>inspect(reference)}/>}
      <h3 id="comparison-source" data-workspace-section={inspection||context?"Source inspection":undefined} ref={sourceHeading} tabIndex={-1} className="board-inspector-heading">Exact retained source</h3>{requestedPassage&&context&&<p role="status" className="notice">Returned passage opened for inspection only. Use it explicitly after reading; your cell value and judgments are unchanged.</p>}{requestedPassage&&context&&returnedOmitted>0&&<Notice>This saved passage exceeds the displayed excerpt by {returnedOmitted} code points. Only the displayed range may be used; inspect subsequent ranges to read the rest.</Notice>}
      {activeBlock?<><p className="meta">{citation}</p><div className="source-text">{rangeValid?(()=>{const parts=highlightParts(activeBlock.text,rangeStart-activeBlock.start,rangeEnd-activeBlock.start);return <>{parts[0]}<mark>{parts[1]}</mark>{parts[2]}</>;})():activeBlock.text}</div>
        {(activeBlock.omitted_before>0||activeBlock.omitted_after>0)&&<p className="muted">This range omits {activeBlock.omitted_before} earlier and {activeBlock.omitted_after} later code points in the same block.</p>}
        <div className="actions">{activeBlock.start>0&&<button disabled={busy} onClick={()=>void inspect(undefined,0,Math.max(0,activeBlock.start-4000),activeBlock.block_id)}>Previous block range</button>}{activeBlock.end<activeBlock.total_characters&&<button disabled={busy} onClick={()=>void inspect(undefined,0,activeBlock.end,activeBlock.block_id)}>Next block range</button>}</div>
        {inspection&&<><div className="actions">{inspection.blocks.map(block=><button key={block.block_id} disabled={busy} aria-pressed={activeBlock.block_id===block.block_id} onClick={()=>{setActiveReference(block.reference);setRangeStart(block.start);setRangeEnd(block.end);retainLabel(block.reference);}}>Block {block.ordinal}</button>)}</div><div className="actions">{inspection.offset>0&&<button disabled={busy} onClick={()=>void inspect(undefined,Math.max(0,inspection.offset-3))}>Previous 3 source blocks</button>}{inspection.offset+inspection.blocks.length<inspection.total_blocks&&<button disabled={busy} onClick={()=>void inspect(undefined,inspection.offset+inspection.blocks.length)}>Next 3 source blocks</button>}</div></>}
        <fieldset disabled={!editable||busy}><details><summary>Advanced · exact locator and excerpt range</summary><p className="meta">BLOCK {activeBlock.ordinal} · {JSON.stringify(activeBlock.locator)} · CODE POINTS {activeBlock.start}–{activeBlock.end} OF {activeBlock.total_characters}</p><div className="control-row"><label>Reference start · Unicode code point<input type="number" min={activeBlock.start} max={activeBlock.end-1} value={rangeStart} onChange={event=>setRangeStart(Number(event.target.value))}/></label><label>Reference end · exclusive<input type="number" min={rangeStart+1} max={activeBlock.end} value={rangeEnd} onChange={event=>setRangeEnd(Number(event.target.value))}/></label></div></details><div className="actions"><button className="primary" disabled={!rangeValid||draft.data.references.length>=5||draft.data.inspected_ranges.length>=30||!navigationReady} onClick={()=>void attachEvidence()}>I have read this excerpt — use it</button><button disabled={!rangeValid||draft.data.inspected_ranges.length>=30} onClick={()=>addRange("inspected_ranges")}>Mark inspected without attaching</button></div></fieldset>
      </>:<p className="muted">Choose a candidate or browse this source to inspect canonical text.</p>}
      <div className="actions"><button disabled={busy||!draft.ready||!navigationReady} onClick={()=>void action(()=>moveTo("comment",true))}>Continue with notes or missing information</button>{displayed.references.length>0&&<button disabled={busy} onClick={()=>void action(()=>moveTo("comment",true))}>Return to comment</button>}</div>
    </section>
    <div className="cell-comment-stage" hidden={step!=="comment"}><aside className="cell-retained-evidence">{step==="comment"&&selectedExcerpts}</aside><section><h3>2. Comment &amp; judge</h3><fieldset disabled={!editable||busy}>
      <label>Manual cell value<textarea ref={commentInput} rows={5} maxLength={10000} value={displayed.value??""} onChange={event=>draft.setData(previous=>({...previous,value:event.target.value.trim()?event.target.value:null}))}/></label><p className="muted">Write your comment on the selected evidence. Notes autosave as drafts. An empty value is stored as null.</p>
      <label>Human support judgment<select value={displayed.semantic_assessment} onChange={event=>draft.setData(previous=>({...previous,semantic_assessment:event.target.value as CellData["semantic_assessment"]}))}><option value="unassessed">Unassessed</option><option value="human_supported">Human-supported · self-declared</option><option value="partial">Partial</option><option value="unsupported">Unsupported</option></select></label>
      <label>Inspected scope result<select value={displayed.scope_result} onChange={event=>draft.setData(previous=>({...previous,scope_result:event.target.value as CellData["scope_result"]}))}><option value="not_assessed">Not assessed</option><option value="value_found">Value found in inspected material</option><option value="not_found_in_inspected_material">Not found in inspected material</option></select></label>
      <label>Reason<textarea rows={3} maxLength={10000} value={displayed.reason} onChange={event=>draft.setData(previous=>({...previous,reason:event.target.value}))}/></label><label>Missing information<textarea rows={3} maxLength={10000} value={displayed.missing_information} onChange={event=>draft.setData(previous=>({...previous,missing_information:event.target.value}))}/></label>
      </fieldset><p className="meta">SINGLE HUMAN · SELF-DECLARED · NOT INDEPENDENTLY VERIFIED</p><div className="actions"><button className="primary" disabled={busy||!draft.ready||!navigationReady} onClick={()=>void action(()=>moveTo("review"))}>Review entry before saving</button></div></section></div>
    <div className="cell-final-stage" hidden={step!=="review"}><aside className="cell-retained-evidence">{step==="review"&&selectedExcerpts}</aside><section><h3>3. Review &amp; save</h3><dl className="cell-review-summary"><dt>Cell value</dt><dd>{displayed.value??"No value recorded · null"}</dd><dt>Human support judgment</dt><dd>{words(displayed.semantic_assessment)}</dd><dt>Inspected scope result</dt><dd>{words(displayed.scope_result)}</dd><dt>Reason</dt><dd>{displayed.reason||"Not recorded"}</dd><dt>Missing information</dt><dd>{displayed.missing_information||"Not recorded"}</dd></dl><p className="muted">Only an explicit save updates the comparison table and its exports. Source matching does not independently verify your research judgment.</p>
      {!!validation.length&&<div className={attempted?"notice error":"notice"} aria-live="polite"><p>Before saving:</p><ul>{validation.map(message=><li key={message}>{message}</li>)}</ul></div>}
      <div className="actions">{!readOnly&&<button className="primary" disabled={!editable||busy||!draft.ready||!!validation.length||draft.state==="conflict"||draft.state==="error"} onClick={()=>void submit()}>{busy?"Saving…":head?"Save revision":"Save reviewed entry"}</button>}<button disabled={busy} onClick={()=>void action(()=>moveTo("comment",true))}>Back to comment</button></div>{head&&<p className="meta">SUBMITTED <Time value={head.created_at}/></p>}</section></div>
    </div>
    <section aria-label="Continue this evidence assessment" className="cell-follow-up"><h3>Continue investigating</h3>
      <p>{displayed.semantic_assessment==="partial"||displayed.semantic_assessment==="unsupported"||displayed.scope_result==="not_found_in_inspected_material"||displayed.missing_information.trim()?"Your assessment records insufficient support or missing information in the inspected material. Inspect more of this paper, or investigate other reports for the broader question.":"You can inspect more of this paper or investigate related literature while keeping this cell’s evidence and judgments."} This does not establish a gap in published research.</p>
      <div className="actions"><button ref={investigationTrigger} className={investigationAvailable?"primary":undefined} disabled={busy||!draft.ready} onClick={()=>setInvestigating(true)}>{investigationAvailable?"Investigate related literature":"Reopen cell investigations"}</button>{source&&source.source_type!=="none"&&<button disabled={busy||!draft.ready} onClick={()=>void inspect()}>Inspect more context in this paper</button>}</div>
      <p className="muted">Opening either path does not submit this cell. Related-paper evidence belongs to a separate research evaluation.</p>
    </section>
    <details className="comparison-secondary-tools"><summary>More evidence tools, proposals and history</summary><div className="actions"><button disabled={busy} onClick={()=>void openPassageSearch()}>Open passage search for this field</button></div><p className="muted">This optional broader view keeps the exact cell’s paper and source scope. Opening it does not run a search.</p><CellProposals endpoint={endpoint} view={view} paperId={paperId} fieldId={fieldId} draft={draft} editable={editable&&!busy} refresh={proposalRefresh} busyChanged={setBusy} inspect={inspectProposal} adopted={async()=>{setEditing(true);await moveTo("comment",true);await reload();}}/>
      <details><summary>Declared inspected ranges and source binding</summary><p className="meta">{displayed.inspected_ranges.length} declared ranges</p>{displayed.inspected_ranges.map((reference,index)=><p className="board-range" key={canonical(reference)}><span className="meta">{reference.block_id} · {reference.start}–{reference.end}</span>{editable&&<button type="button" onClick={()=>draft.setData(previous=>({...previous,inspected_ranges:previous.inspected_ranges.filter((_,i)=>i!==index)}))}>Remove inspected range {index+1}</button>}</p>)}<pre>{JSON.stringify(source,null,2)}</pre></details>
      <button disabled={busy} onClick={()=>void loadHistory()}>Load immutable cell history</button>{history&&<div aria-label="Immutable cell history"><p className="meta">{history.items.length} of {history.total} revisions</p>{history.items.map(item=><article className="history-item" key={item.id}><p>{item.value??"No value"}</p><p className="meta">{words(item.semantic_assessment)} · {words(item.scope_result)} · <Time value={item.created_at}/></p><p>{item.reason}</p>{item.missing_information&&<p>Missing: {item.missing_information}</p>}{item.references.map((reference,index)=><button key={reference.id} disabled={busy} onClick={()=>void inspectSaved(reference)}>Inspect historical reference {index+1}</button>)}<details><summary>Exact original revision record</summary><pre>{JSON.stringify(item,null,2)}</pre></details></article>)}{history.items.length<history.total&&<button disabled={busy} onClick={()=>void loadHistory(history.items.length)}>Load earlier cell revisions</button>}</div>}
    </details>
  </section></>;
}
