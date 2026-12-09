import {api,workspacePath,type Schema} from './api';
import type {LocationState} from '../components/workspace-app';

export type LastReview={schema_version:'mvp.last-review.v1';board_id:string;board_revision_id:string;paper_id:string;field_id:string};
export const lastReviewPath=(workspace:string)=>workspacePath(workspace)+'/drafts/last-review';

/** Reject malformed hints, including unexpected text or credential fields. */
export function lastReview(value:unknown):LastReview|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const data=value as Record<string,unknown>,limits={board_id:200,board_revision_id:200,paper_id:1000,field_id:100};
  if(data.schema_version!=='mvp.last-review.v1'||Object.keys(data).length!==5)return null;
  for(const [key,limit] of Object.entries(limits))if(typeof data[key]!=='string'||!data[key].length||data[key].length>limit)return null;
  return data as LastReview;
}
export function reviewDestination(workspace:string,value:LastReview):LocationState {
  return {page:'compare',workspace,board:value.board_id,revision:value.board_revision_id,paper:value.paper_id,field:value.field_id};
}
export async function readLastReview(workspace:string):Promise<LastReview|null> {
  const record=await api<Schema<'DraftRecord'>>(lastReviewPath(workspace));
  if(!record.version)return null;
  const value=lastReview(record.data);
  if(!value)throw new Error('The saved review location is invalid. Open all comparisons to choose another location.');
  return value;
}

/** Per-workspace in-tab order; competing tabs use server CAS, with no stale retry. */
export class LastReviewWriter {
  private workspaces=new Map<string,{generation:number;pending:Promise<void>}>();
  save(workspace:string,value:LastReview):Promise<void> {
    let state=this.workspaces.get(workspace);
    if(!state){state={generation:0,pending:Promise.resolve()};this.workspaces.set(workspace,state);}
    const current=state,generation=++current.generation;
    const task=current.pending.catch(()=>{}).then(async()=>{
      if(generation!==current.generation)return;
      const path=lastReviewPath(workspace),prior=await api<Schema<'DraftRecord'>>(path);
      if(generation!==current.generation)return;
      const retained=lastReview(prior.data);
      if(retained&&Object.keys(value).every(key=>retained[key as keyof LastReview]===value[key as keyof LastReview]))return;
      await api(path,'PUT',{version:prior.version,data:value,expected_assessment_head:null});
    }).finally(()=>{
      if(current.pending===task)this.workspaces.delete(workspace);
    });
    current.pending=task;
    return task;
  }
}
