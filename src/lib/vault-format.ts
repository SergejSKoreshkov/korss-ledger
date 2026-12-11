import {defaultCategories,defaultIncomeCategories} from './engine';
import {hash} from './parser';
import {instrumentId} from './price-history';
import {normalize} from './normalize';
import {budgetDirection} from './engine';
import {rebuildRows,type VaultWorkspace} from './vault-workspace';
import type {CategoryDirection} from './category-matching';

type Entity = {id:string;name:string;direction:CategoryDirection};
type WorkspacePayload = Omit<VaultWorkspace,'version'|'rows'|'spendingCategories'|'incomeCategories'|'rules'|'categories'|'quotes'> & {
 version:2;
 categoryEntities: Entity[];
 rules: (Omit<VaultWorkspace['rules'][number],'category'> & {categoryId:string})[];
 categories: {eventId:string;categoryId:string}[];
};

const normalizeName=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
const defaultNames={spending:defaultCategories,income:defaultIncomeCategories};

export function persistWorkspace(workspace:VaultWorkspace):WorkspacePayload {
 const {rows,spendingCategories,incomeCategories,rules,categories,quotes,...facts}=workspace;
 const entities=new Map<string,Entity>();
 function register(name:string,direction:CategoryDirection){
  const id=hash(JSON.stringify([direction,normalizeName(name)]));
  if(!entities.has(id))entities.set(id,{id,name:name.trim(),direction});
  return id;
 }
 for(const name of [...defaultCategories,...spendingCategories??[]])register(name,'spending');
 for(const name of [...defaultIncomeCategories,...incomeCategories??[]])register(name,'income');
 const overrides=new Set(categories.map(item=>item.eventId));
 const reviewMap=Object.fromEntries(workspace.reviews.map(item=>[item.eventId,item]));
 const byId=new Map((overrides.size?[...normalize(rows,reviewMap),...workspace.manual]:[])
  .filter(event=>overrides.has(event.id)).map(event=>[event.id,event]));
 const priorDirections=Object.fromEntries(
  (retainedCatalog.get(workspace)??[]).map(category=>[category.eventId,category.direction])
 );
 const prices=new Map(facts.prices.map(point=>[JSON.stringify([point.instrument,point.day,point.source]),point]));
 function observe(point:VaultWorkspace['prices'][number]){
  prices.set(JSON.stringify([point.instrument,point.day,point.source]),point);
 }
 for(const quote of quotes)observe({instrument:instrumentId(quote.assetKey,'manual',null),day:quote.asOf.slice(0,10),price:quote.priceEur,source:quote.provider});
 for(const asset of facts.assets){
  if(asset.manualPrice&&asset.priceDate)observe({
   instrument:instrumentId(asset.key,'manual',null),day:asset.priceDate,price:asset.manualPrice,source:'Manual'
  });
 }
 const payload:WorkspacePayload={
  ...facts,version:2,
  assets:facts.assets.map(asset=>asset.priceDate?{...asset,manualPrice:null,priceDate:null}:asset),
  prices:[...prices.values()],
  imports:facts.imports.filter(batch=>batch.status==='committed'||Date.now()-Date.parse(batch.createdAt)<7*86_400_000)
   .map(batch=>{
    if(batch.status==='preview')return batch;
    const {sample: _sample,detected: _detected,...facts}=batch.preview;
    return {...batch,preview:facts};
   }),
  history:facts.history.slice(-2000),
  rules:rules.map(({category,...rule})=>({...rule,categoryId:register(category,rule.direction??'spending')})),
  categories:categories.map(({eventId,category})=>{
   const event=byId.get(eventId);
   const direction=(event&&budgetDirection(event))||priorDirections[eventId]||'spending';
   return {eventId,categoryId:register(category,direction)};
  }),
  categoryEntities:[...entities.values()]
 };
 return payload;
}

const retainedCatalog=new WeakMap<VaultWorkspace,{eventId:string;direction:CategoryDirection}[]>();
export function cloneWorkspace(workspace:VaultWorkspace){
 const clone=structuredClone(workspace);
 const catalog=retainedCatalog.get(workspace);
 if(catalog)retainedCatalog.set(clone,catalog);
 return clone;
}

function migrateLegacySwapReviews(workspace:VaultWorkspace){
 if(!workspace.reviews.length)return;
 const conversions=new Map(normalize(workspace.rows).filter(event=>event.kind==='SWAP'&&event.sourceIds.length>1)
  .map(event=>[hash([...event.sourceIds].sort().join('|')),event.id]));
 workspace.reviews=[...new Map(workspace.reviews.map(review=>{
  const eventId=conversions.get(review.eventId)??review.eventId;
  return [eventId,{...review,eventId}];
 })).values()];
}

// Older clients retained one total per account, but recorded dated observations
// in the audit history. Respect explicit removal and the last saved observation.
function restoreDatedValuations(workspace:VaultWorkspace){
 if(workspace.datedValuations)return;
 const observations=new Map<string,NonNullable<VaultWorkspace['accountValuations']>[number]>();
 const current=workspace.accountValuations??[];
 const accounts=new Set(current.map(item=>item.account));
 for(const {action,detail} of workspace.history){
  if(!detail||typeof detail!=='object'||!('account' in detail)||typeof detail.account!=='string'||!accounts.has(detail.account))continue;
  if(action==='account.valuation.remove'){
   for(const [key,item] of observations)if(item.account===detail.account)observations.delete(key);
  }else if(action==='account.valuation'&&'recordedOn' in detail&&typeof detail.recordedOn==='string'&&
   'amountEur' in detail&&typeof detail.amountEur==='string'&&'source' in detail&&typeof detail.source==='string'){
   observations.set(JSON.stringify([detail.account,detail.recordedOn]),{account:detail.account,recordedOn:detail.recordedOn,amountEur:detail.amountEur,source:detail.source});
  }
 }
 for(const item of current)observations.set(JSON.stringify([item.account,item.recordedOn]),item);
 workspace.accountValuations=[...observations.values()];
 workspace.datedValuations=true;
}

export function hydrateWorkspace(payload:unknown):VaultWorkspace {
 if(!payload||typeof payload!=='object'||!('version' in payload))throw Error('This workspace uses an unsupported format.');
 if(payload.version===1){
  const workspace=payload as VaultWorkspace;
  if(workspace.imports.some(batch=>batch.status==='committed'))rebuildRows(workspace);
  migrateLegacySwapReviews(workspace);
  restoreDatedValuations(workspace);
  return workspace;
 }
 if(payload.version!==2)throw Error('This workspace uses an unsupported format.');
 const packed=payload as WorkspacePayload;
 const {categoryEntities,rules,categories,...facts}=packed;
 const entities=new Map(categoryEntities.map(entity=>[entity.id,entity]));
 const names=(direction:CategoryDirection)=>categoryEntities.filter(item=>item.direction===direction&&
  !defaultNames[direction].some(name=>normalizeName(name)===normalizeName(item.name))).map(item=>item.name);
 const workspace:VaultWorkspace={...facts,version:1,rows:[],quotes:[],
  spendingCategories:names('spending'),incomeCategories:names('income'),
  rules:rules.map(({categoryId,...rule})=>({...rule,category:entities.get(categoryId)!.name})),
  categories:categories.map(({eventId,categoryId})=>({eventId,category:entities.get(categoryId)!.name}))
 };
 retainedCatalog.set(workspace,categories.map(({eventId,categoryId})=>({eventId,direction:entities.get(categoryId)!.direction})));
 const manual=new Map<string,VaultWorkspace['prices'][number]>();
 for(const point of workspace.prices){
  if(point.source!=='Manual')continue;
  const previous=manual.get(point.instrument);
  if(!previous||previous.day<point.day)manual.set(point.instrument,point);
 }
 for(const asset of workspace.assets){
  const point=manual.get(instrumentId(asset.key,'manual',null));
  if(point&&asset.manualPrice===null){asset.manualPrice=point.price;asset.priceDate=point.day;}
 }
 rebuildRows(workspace);
 restoreDatedValuations(workspace);
 return workspace;
}
