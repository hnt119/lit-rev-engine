"use client";
import {useEffect,useRef,useState} from 'react';
import {api,workspacePath,type Schema} from '../lib/api';
import {readLastReview,reviewDestination,type LastReview} from '../lib/last-review';
import {Failure,Time} from './ui';
import type {Navigate} from './workspace-app';

export function latestComparison(boards:readonly Schema<'BoardSummary'>[]):Schema<'BoardSummary'>|undefined {
  return [...boards].sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)||a.board_id.localeCompare(b.board_id))[0];
}

/** Reopening only reads saved metadata; it never prepares sources or runs a model. */
export default function WorkspaceEntry({workspace,navigate}:{workspace:Schema<'WorkspaceSummary'>;navigate:Navigate}) {
  const continuationAttempt=useRef(0);
  const [review,setReview]=useState<LastReview|null>(null),[reviewError,setReviewError]=useState(''),[opening,setOpening]=useState(false);
  const [listing,setListing]=useState<{workspace:string;boards:Schema<'BoardSummary'>[]}|null>(null);
  const [error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let active=true;setListing(null);setError('');setReview(null);setReviewError('');
    readLastReview(workspace.id).then(value=>{if(active)setReview(value);}).catch(()=>{if(active)setReviewError('The last review location is unavailable. Open all comparisons or the latest saved definition.');});
    api<Schema<'BoardListing'>>(workspacePath(workspace.id)+'/boards').then(value=>{
      if(active)setListing({workspace:workspace.id,boards:value.boards});
    }).catch(error=>{if(active)setError((error as Error).message);});
    return()=>{active=false;continuationAttempt.current++;};
  },[workspace.id,attempt]);
  const boards=listing?.workspace===workspace.id?listing.boards:null;
  const latest=boards?latestComparison(boards):undefined;
  async function continueReview(){
    const attempt=++continuationAttempt.current;
    setOpening(true);setReviewError('');
    try{
      // Re-read through the owned API so an already open card honors other tabs.
      const latestReview=await readLastReview(workspace.id);
      if(attempt!==continuationAttempt.current)return;
      if(!latestReview){setReview(null);setReviewError('No saved review location is available. Open all comparisons or the latest saved definition.');return;}
      await api<Schema<'BoardView'>>(workspacePath(workspace.id)+'/boards/'+encodeURIComponent(latestReview.board_id)+'?revision_id='+encodeURIComponent(latestReview.board_revision_id));
      if(attempt!==continuationAttempt.current)return;
      await navigate(reviewDestination(workspace.id,latestReview));
    }catch{if(attempt===continuationAttempt.current)setReviewError('The last review location is unavailable to this session. Open all comparisons or the latest saved definition.');}
    finally{if(attempt===continuationAttempt.current)setOpening(false);}
  }
  function open(destination:Parameters<Navigate>[0]){continuationAttempt.current++;setOpening(false);void navigate(destination);}
  return <article className="workspace-entry">
    <h3>{workspace.question||'Untitled research workspace'}</h3>
    <p className="meta">{workspace.mode==='saved_example'?'Saved example · offline':'Research workspace'} · Created <Time value={workspace.created_at}/></p>
    <p className="workspace-artifacts">{boards?`${boards.length} saved comparison${boards.length===1?'':'s'} · `:''}{workspace.preparations.length} saved source preparation{workspace.preparations.length===1?'':'s'} · {workspace.runs.length} passage run{workspace.runs.length===1?'':'s'}</p>
    {review&&<div className="workspace-continuation"><p>Return to the exact paper and field last opened successfully. The saved definition may now be historical and read-only.</p><button className="primary" disabled={opening} onClick={()=>continueReview()}>{opening?'Checking last review…':'Continue last review'}</button></div>}
    {reviewError&&<p role="status" className="muted">{reviewError}</p>}
    {latest?<div className="workspace-continuation"><p>Open the latest saved comparison definition. {latest.question}</p><button onClick={()=>open({page:'compare',workspace:workspace.id,board:latest.board_id,revision:latest.revision_id})}>Open latest comparison</button></div>:error?<div><Failure message={error}/><button onClick={()=>setAttempt(value=>value+1)}>Retry saved comparisons</button></div>:boards?<p className="muted">No saved comparison yet. Find or import papers, prepare their sources, then choose the fields to compare.</p>:<p className="muted" role="status">Checking saved comparisons…</p>}
    <div className="actions workspace-entry-actions">
      <button onClick={()=>open({page:'discover',workspace:workspace.id})}>Find or import papers</button>
      <button onClick={()=>open({page:'compare',workspace:workspace.id})}>All comparisons</button>
      <button onClick={()=>open({page:'history',workspace:workspace.id})}>History &amp; export</button>
    </div>
  </article>;
}
