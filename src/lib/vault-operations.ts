import {transferEntry} from './transfers';
import {compatibleAmounts} from './transfer-evidence';
import {z} from 'zod';
import {csv} from './csv';
import {budgetCategory,budgetDirection,categoryMatchText} from './engine';
import {canConfirmCashTransfer} from './transfer-routes';
import {merchantIdentity,reusableMerchant,validLearnedAlias,type CategoryDirection} from './category-matching';
import {openAiApiKey} from './category-ai';
import {evolution, investmentAccounts, portfolioAction, priceGrowth} from './evolution';
import {D,taxDate} from './money';
import {instrumentId, shiftDay} from './price-history';
import {exportDk} from './vid';
import {allowedGroupTreatments,groupTreatments,reviewGroupVersion,reviewGroups,type GroupTreatment} from './review-groups';
import type {Event} from './types';
import type {ClientVault} from './vault-client';
import {commitImport, defaultAccount, defaultAsset, deleteImport, record, replaceRecord, state, type VaultWorkspace} from './vault-workspace';

const decimal = z.string().regex(/^\d+(\.\d{1,30})?$/);
const accountName = z.string().trim().min(1).max(100);
const reviewDigest=z.string().regex(/^[a-f0-9]{64}$/);

function saveGroupReviews(workspace:VaultWorkspace,year:number,decisions:{
 group:ReturnType<typeof reviewGroups>[number];treatment:GroupTreatment;note:string;
}[],fromAi=false){
 const updatedAt=new Date().toISOString();
 const reviews=new Map(workspace.reviews.map(item=>[item.eventId,item]));
 for(const {group,treatment,note} of decisions){
  for(const {eventId} of group.items){
   const prior=reviews.get(eventId);
   reviews.set(eventId,{...prior,eventId,treatment,note:fromAi&&prior?.note?prior.note:note,updatedAt});
  }
  record(workspace,'review.group',{key:group.key,count:group.items.length,year,treatment,note,...(fromAi?{approvedAi:true}:{})});
 }
 workspace.reviews=[...reviews.values()];
}

function learnCategoryRule(workspace:VaultWorkspace,direction:CategoryDirection,category:string,identity:string,alias?:string|null){
  const existingRule=(contains:string)=>workspace.rules.find(item=>(item.direction??'spending')===direction&&
    categoryMatchText(item.contains)===contains);
  const choice=alias&&alias!==identity?{contains:alias,matchMode:'merchant' as const}:{contains:identity,matchMode:'identity' as const};
  const existingChoice=existingRule(choice.contains);
  const rule=existingChoice&&existingChoice.category!==category?{contains:identity,matchMode:'identity' as const}:choice;
  const prior=existingRule(rule.contains);
  if(!prior)workspace.rules.push({id:crypto.randomUUID(),...rule,category,direction});
  else if(prior.matchMode==='identity')prior.category=category;
}

export function rejectSuggestions(workspace:VaultWorkspace,keys:string[]){
  for(const key of keys){
    const suggestion=workspace.categorySuggestions?.[key];
    if(suggestion)workspace.categorySuggestions![key]={...suggestion,rejected:true};
  }
}

function clearTransferDecision(workspace:VaultWorkspace,eventId:string){
  const decisions=workspace.transferDecisions??={};
  decisions.links=(decisions.links??[]).filter(link=>link.from!==eventId&&link.to!==eventId);
  if(decisions.targets)delete decisions.targets[eventId];
  decisions.dismissed=(decisions.dismissed??[]).filter(id=>id!==eventId);
}

const movementOf=(event:Event|undefined)=>event?.legs.length===1?D(event.legs[0].quantity):D(0);

// A confirmed pair always names both sides: the outgoing entry is the source, the incoming one the destination.
function saveTransferLink(workspace:VaultWorkspace,events:Event[],eventId:string,peerId:string){
  const event=events.find(item=>item.id===eventId),peer=events.find(item=>item.id===peerId);
  if(!event||!peer||event.account===peer.account||!transferEntry(event)||!transferEntry(peer))throw Error('Choose a matching entry on another account.');
  const amount=movementOf(event),other=movementOf(peer);
  const a=event.legs[0]?.asset,b=peer.legs[0]?.asset;
  if(a!==b&&!(a?.startsWith('cash:')&&b?.startsWith('cash:')))throw Error('Choose a matching asset or two cash accounts.');
  if(amount.isZero()||other.isZero()||amount.isNegative()===other.isNegative())throw Error('A transfer needs one outgoing and one incoming entry.');
  const [out,into]=amount.isNegative()?[event,peer]:[peer,event];
  if(!compatibleAmounts(out,into,new Map(workspace.rows.map(row=>[row.fingerprint,row]))))
    throw Error('Transfer amounts or transaction IDs do not agree. Check the original entries and any documented fee.');
  for(const id of [eventId,peerId]){
    if(events.find(item=>item.id===id)?.transfer?.peerId&&!(workspace.transferDecisions?.links??[]).some(link=>link.from===id||link.to===id))
      throw Error('One of these entries is already matched to another transfer.');
  }
  for(const id of [eventId,peerId])clearTransferDecision(workspace,id);
  const decisions=workspace.transferDecisions??={};
  decisions.links=[...decisions.links??[],amount.isNegative()?{from:eventId,to:peerId}:{from:peerId,to:eventId}];
}

function saveTransferTarget(workspace:VaultWorkspace,events:Event[],eventId:string,account:string){
  const event=events.find(item=>item.id===eventId);
  if(!event||!transferEntry(event)||event.transfer?.peerId)throw Error('Choose an unmatched transfer entry.');
  if(event.account===account)throw Error('Choose a different account for the other side.');
  clearTransferDecision(workspace,eventId);
  const decisions=workspace.transferDecisions??={};
  decisions.targets={...decisions.targets,[eventId]:{account}};
}

export function workspaceActions(vault: Pick<ClientVault,'read'|'update'>) {
  return async function api(route: string, input?: unknown, method = 'POST') {
    const [path, query] = route.split('?');
    const params = new URLSearchParams(query);
    const year = z.coerce.number().int().min(2018).max(2100).parse(params.get('year') || new Date().getFullYear());
    if (path === 'source' && method === 'GET') {
      const ids = new Set((params.get('id') || '').split(',').slice(0, 100));
      return vault.read(workspace => workspace.rows.filter(row => ids.has(row.fingerprint)).map(row => ({
        line: row.line, data: row.data, batch: {filename: workspace.imports.find(item => item.id === row.batchId)?.filename}
      })));
    }

    return vault.update(async workspace => {
      if (path === 'imports/commit' && method === 'POST') {
        return commitImport(workspace, z.object({ids: z.array(z.string()).min(1).max(30)}).parse(input).ids);
      }
      if (path.startsWith('imports/') && method === 'DELETE') return deleteImport(workspace, path.slice(8));
      if (path === 'account/display') {
        const data = z.object({account: accountName, displayName: z.string().trim().min(1).max(80), color: z.string().regex(/^#[0-9a-f]{6}$/i)}).parse(input);
        const previous = workspace.accounts.find(item => item.account === data.account) ?? defaultAccount(data.account);
        replaceRecord(workspace.accounts, item => item.account === data.account, {...previous, ...data});
      } else if (path === 'account') {
        const data = z.object({account: accountName, regime: z.enum(['ordinary','investment']), effectiveOn: z.iso.date().nullable(), evidence: z.string().nullable(), openingContributionEur: decimal.nullable()}).parse(input);
        if (data.regime === 'investment' && (!data.effectiveOn || !data.evidence || data.openingContributionEur === null)) throw Error('Registration date, evidence and opening contribution balance are required.');
        const previous = workspace.accounts.find(item => item.account === data.account) ?? defaultAccount(data.account);
        replaceRecord(workspace.accounts, item => item.account === data.account, {...previous, ...data});
        record(workspace, 'account.regime', data);
      } else if (path === 'daily') {
        const data = z.object({kind: z.enum(['EXPENSE','INCOME','INTERNAL']), account: accountName, destination: accountName.optional().or(z.literal('')), date: z.iso.date(), amount: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/), description: z.string().trim().min(1).max(200), category: z.string().max(60).optional()}).parse(input);
        if (Number(data.amount) <= 0) throw Error('Enter a positive amount.');
        if (data.kind === 'INTERNAL' && (!data.destination || data.destination === data.account)) throw Error('Choose a different destination account.');
        const group = crypto.randomUUID();
        const entries = [{account: data.account, sign: data.kind === 'INCOME' ? '' : '-'}];
        if (data.kind === 'INTERNAL' && data.destination) entries.push({account: data.destination, sign: ''});
        for (const {account, sign} of entries) {
          const id = crypto.randomUUID();
          workspace.manual.push({
            id, account, date: data.date + 'T12:00:00Z', kind: data.kind, description: data.description,
            symbol: 'EUR', assetClass: 'cash', currency: 'EUR', gross: data.amount, quantity: data.amount,
            valueEur: data.amount, fee: '0', legs: [{asset: 'cash:EUR', quantity: sign + data.amount}],
            warnings: [], sourceIds: [], rawKind: 'manual', group
          });
          if (data.kind !== 'INTERNAL' && data.category) workspace.categories.push({eventId: id, category: data.category});
        }
        record(workspace, 'daily.create', {group, kind: data.kind});
      } else if (path === 'manual') {
        const data = z.object({date: z.iso.date(), description: z.string().min(1).max(200), kind: z.enum(['EXPENSE','REFUND','TRANSFER_IN']), account: accountName, symbol: z.string().regex(/^[A-Z0-9._-]{1,30}$/), assetClass: z.enum(['stock','fund','bond','metal','crypto','cash']), quantity: decimal, gross: decimal, basisEur: decimal.optional()}).parse(input);
        const expense = data.kind !== 'TRANSFER_IN';
        const asset = expense ? 'cash:EUR' : data.assetClass + ':' + data.symbol;
        const quantity = expense ? data.gross : data.quantity;
        const id = crypto.randomUUID();
        workspace.manual.push({
          ...data, id, date: data.date + 'T12:00:00.000Z', currency: 'EUR', fee: '0', valueEur: data.gross,
          legs: [{asset, quantity: data.kind === 'EXPENSE' ? '-' + quantity : quantity}], sourceIds: [],
          warnings: !expense && !data.basisEur ? ['Manual holding needs documented acquisition cost before disposal.'] : [], rawKind: 'manual'
        });
        return {id};
      } else if (path.startsWith('manual/') && method === 'DELETE') {
        const id = path.slice(7);
        const entry = workspace.manual.find(item => item.id === id);
        if (!entry) throw Error('Entry was not found.');
        const removed = new Set(workspace.manual.filter(item => item.id === id || entry.group && item.group === entry.group).map(item => item.id));
        workspace.manual = workspace.manual.filter(item => !removed.has(item.id));
        workspace.categories = workspace.categories.filter(item => !removed.has(item.eventId));
        workspace.reviews=workspace.reviews.filter(item=>!removed.has(item.eventId));
        for(const eventId of removed)clearTransferDecision(workspace,eventId);
        for(const view of workspace.customViews??[]){
          view.assignments=view.assignments.filter(item=>!removed.has(item.eventId));
          view.suggestions=view.suggestions.filter(item=>!removed.has(item.eventId));
          view.refunds=view.refunds.filter(item=>!removed.has(item.purchaseId)&&!removed.has(item.refundId));
          view.reviewed=view.reviewed.filter(id=>!removed.has(id));
          if(view.undo?.kind==='assign'&&view.undo.ids.some(id=>removed.has(id)))delete view.undo;
        }
        record(workspace, 'daily.delete', {id, group: entry.group ?? null});
      } else if (path === 'account/vid') {
        const {id, account} = z.object({id: z.string().regex(/^[a-f0-9]{64}$/), account: accountName}).parse(input);
        const current = state(workspace, year);
        if (!current.vidAccounts.some(item => item.id === id) || !current.accounts.some(item => item.account === account)) throw Error('Choose an imported VID record and a tracked account.');
        workspace.vidLinks = {...workspace.vidLinks, [id]:account};
      } else if(path==='account/cash-balance'){
        const inputData=z.object({account:accountName.optional(),displayName:z.string().trim().min(1).max(120).optional(),
          amountEur:z.string().regex(/^-?\d{1,15}(?:[.]\d{1,2})?$/),recordedOn:z.iso.date()}).parse(input);
        if(inputData.recordedOn>taxDate(new Date().toISOString()))throw Error('Choose today or an earlier date.');
        const current=state(workspace,year);
        let account=inputData.account;
        if(account){
          if(!current.accounts.some(item=>item.account===account))throw Error('Choose a tracked account.');
        }else{
          if(!inputData.displayName)throw Error('Enter an account name.');
          if(current.accounts.some(item=>(item.displayName??item.account).toLowerCase()===inputData.displayName?.toLowerCase()))throw Error('This account name is already in use.');
          account='manual-'+crypto.randomUUID();
          workspace.accounts.push({...defaultAccount(account),displayName:inputData.displayName});
        }
        const {amountEur,recordedOn}=inputData;
        const includedManualEntries=workspace.manual.filter(event=>event.account===account&&taxDate(event.date)===recordedOn).map(event=>event.id);
        const balances=workspace.cashBalances??[];
        const old=balances.find(item=>item.account===account);
        if(old&&old.recordedOn>recordedOn)throw Error('Choose a date on or after the latest cash balance.');
        if(old&&old.recordedOn<recordedOn)(workspace.previousCashBalances??=[]).push(old);
        replaceRecord(balances,item=>item.account===account,{account,amountEur,recordedOn,includedManualEntries});
        workspace.cashBalances=balances;
        record(workspace,'account.cash-balance',{account,amountEur,recordedOn});
        return {ok:true,account};
      } else if(path==='account/cash-balance/remove'){
        const {account}=z.object({account:accountName}).parse(input);
        workspace.cashBalances=workspace.cashBalances?.filter(item=>item.account!==account);
        const prior=workspace.previousCashBalances?.filter(b=>b.account===account).at(-1);
        if(prior){
          (workspace.cashBalances??=[]).push(prior);
          workspace.previousCashBalances=workspace.previousCashBalances?.filter(b=>b!==prior);
        }
        record(workspace,'account.cash-balance.remove',{account});
      } else if (path === 'account/valuation') {
        const data=z.object({account:accountName,amountEur:z.string().regex(/^-?\d{1,15}(?:[.]\d{1,2})?$/),recordedOn:z.iso.date(),source:z.string().trim().min(2).max(100)}).parse(input);
        if (!state(workspace,year).accounts.some(item=>item.account===data.account)) throw Error('Choose a tracked account.');
        const valuations=workspace.accountValuations??[];
        if(data.recordedOn>taxDate(new Date().toISOString()))throw Error('Choose today or an earlier date.');
        replaceRecord(valuations,item=>item.account===data.account&&item.recordedOn===data.recordedOn,data);
        workspace.accountValuations=valuations;
        record(workspace,'account.valuation',data);
      } else if (path === 'account/valuation/remove') {
        const {account}=z.object({account:accountName}).parse(input);
        const latest=state(workspace,year).accountValues.find(item=>item.account===account)?.savedReport;
        workspace.accountValuations=workspace.accountValuations?.filter(item=>item!==latest);
        record(workspace,'account.valuation.remove',{account});
      } else if (path === 'review/group') {
        const data = z.object({key:z.string().max(1000),count:z.number().int().positive(),version:reviewDigest.optional(),
          treatment:z.enum(groupTreatments),note:z.string().trim().min(5).max(2000)}).parse(input);
        const group=state(workspace,year).groups.find(item=>item.key===data.key);
        if(!group||group.items.length!==data.count||data.version&&data.version!==reviewGroupVersion(group)){
          throw Error('This review group changed. Reload it and check the matching records.');
        }
        if(!allowedGroupTreatments(group).includes(data.treatment))throw Error('This treatment does not apply to the selected records.');
        saveGroupReviews(workspace,year,[{group,treatment:data.treatment,note:data.note}]);
      } else if (path === 'review/ai-approve'||path === 'review/ai-dismiss') {
        const {id,ids,version}=z.strictObject({id:reviewDigest.optional(),ids:z.array(reviewDigest).min(1).max(5000).optional(),version:reviewDigest}).parse(input);
        const data=state(workspace,year);
        const requested=ids??(id?[id]:null);
        const selected=requested?data.taxAiReviewed.filter(item=>requested.includes(item.id)):data.taxAiReviewed;
        if(ids&&selected.length!==ids.length)throw Error('Tax suggestions changed. Check the refreshed list.');
        const dismissible=id&&[...data.taxAiReviewed,...data.taxAiEvidence].some(item=>item.id===id);
        if(version!==data.taxAiVersion||!(path==='review/ai-dismiss'?dismissible:selected.length)){
          throw Error('AI-reviewed tax records changed. Check the refreshed list and try again.');
        }
        if(path==='review/ai-dismiss'){
          if(!id)throw Error('Choose a group to review manually.');
          workspace.taxAiSuggestions![id]=null;
        }else saveGroupReviews(workspace,year,selected,true);
      } else if (path === 'review') {
        const data = z.object({eventId: z.string(), kind: z.enum(['BUY','SELL','SWAP','REWARD','CASHBACK','DIVIDEND','FEE','DEPOSIT','WITHDRAWAL','TRANSFER_IN','TRANSFER_OUT','INTERNAL','EXPENSE','REFUND','CORPORATE','OTHER']).optional(), basisEur: decimal.nullable().optional(), receivedAt: z.iso.date().nullable().optional(), treatment: z.enum(['unresolved','income','exempt','rebate','zero-basis','reviewed']).optional(), note: z.string().min(5).max(2000)}).parse(input);
        const previous = workspace.reviews.find(item => item.eventId === data.eventId);
        replaceRecord(workspace.reviews, item => item.eventId === data.eventId, {...previous, ...data, updatedAt: new Date().toISOString()});
        record(workspace, 'review.save', data);
      } else if (path==='category/transfer') {
        const {eventId,matching,peerId,account}=z.strictObject({eventId:z.string().min(1),matching:z.boolean().default(false),
          peerId:z.string().min(1).optional(),account:accountName.optional()}).parse(input);
        const {events}=state(workspace,year);
        const event=events.find(item=>item.id===eventId);
        if(!event||!canConfirmCashTransfer(event)||!taxDate(event.date).startsWith(String(year)))throw Error('Choose an imported cash entry in this year.');
        const sameDescription=(value:string)=>value.normalize('NFC').trim().replace(/\s+/gu,' ').toLowerCase();
        const description=sameDescription(event.description);
        const reviewed=new Map(workspace.reviews.map(review=>[review.eventId,review]));
        const matches=matching&&description?events.filter(item=>item.id!==eventId&&item.account===event.account&&item.rawKind===event.rawKind&&
          item.kind===event.kind&&item.legs[0]?.asset===event.legs[0].asset&&canConfirmCashTransfer(item)&&
          taxDate(item.date).startsWith(String(year))&&sameDescription(item.description)===description&&!reviewed.get(item.id)?.kind):[];
        const ids=new Set([eventId,...matches.map(item=>item.id)]);
        const updatedAt=new Date().toISOString();
        workspace.reviews=[
          ...workspace.reviews.filter(item=>!ids.has(item.eventId)),
          ...[...ids].map(id=>({...reviewed.get(id),eventId:id,kind:'INTERNAL',note:reviewed.get(id)?.note??'Confirmed as a transfer between own accounts',updatedAt}))
        ];
        if(peerId)saveTransferLink(workspace,events,eventId,peerId);
        else if(account)for(const id of ids)saveTransferTarget(workspace,events,id,account);
        record(workspace,'category.transfer',{eventId,count:ids.size,peerId:peerId??null,account:account??null});
        return {count:ids.size};
      } else if (path==='transfers/link') {
        const {eventId,peerId}=z.strictObject({eventId:z.string().min(1),peerId:z.string().min(1)}).parse(input);
        saveTransferLink(workspace,state(workspace,year).events,eventId,peerId);
        record(workspace,'transfer.link',{eventId,peerId});
      } else if (path==='transfers/remember'||path==='transfers/apply-ai') {
        const data=state(workspace,year);
        const choices=path==='transfers/remember'?[z.strictObject({id:reviewDigest,account:accountName}).parse(input)]:
          z.strictObject({ids:z.array(reviewDigest).min(1).max(5000)}).parse(input).ids.map(id=>{
            const draft=data.transferAiReviewed.find(group=>group.id===id);
            if(!draft?.target)throw Error('Transfer suggestions changed. Check the refreshed list.');
            return {id,account:draft.target};
          });
        const rules=choices.map(({id,account})=>{
          const group=data.transferGroups.find(item=>item.id===id);
          if(!group?.canRemember||account===group.items[0].account||!data.accounts.some(item=>item.account===account)){
            throw Error('Choose a tracked account for this transfer group.');
          }
          return {key:group.key,account:group.items[0].account,target:account,label:group.label};
        });
        workspace.transferRules??={};
        for(const {key,...rule} of rules)workspace.transferRules[key]=rule;
        record(workspace,'transfer.rules.save',{count:rules.length,year});
      } else if(path==='transfers/remove-rule'){
        const {id}=z.strictObject({id:reviewDigest}).parse(input);
        if(workspace.transferRules)delete workspace.transferRules[id];
        record(workspace,'transfer.rules.remove',{id});
      } else if(path==='transfers/reject-ai'){
        const {id}=z.strictObject({id:reviewDigest}).parse(input);
        if(!state(workspace,year).transferAiReviewed.some(group=>group.id===id))throw Error('The transfer suggestion changed.');
        workspace.transferAiAccepted![id]=false;
      } else if (path==='transfers/target') {
        const {eventId,account}=z.strictObject({eventId:z.string().min(1),account:accountName}).parse(input);
        saveTransferTarget(workspace,state(workspace,year).events,eventId,account);
        record(workspace,'transfer.target',{eventId,account});
      } else if (path==='transfers/dismiss') {
        const {eventId}=z.strictObject({eventId:z.string().min(1)}).parse(input);
        const event=state(workspace,year).events.find(item=>item.id===eventId);
        if(!event)throw Error('Choose a transfer entry.');
        clearTransferDecision(workspace,eventId);
        if(event.kind==='INTERNAL'&&event.legs.length===1&&event.legs[0].asset.startsWith('cash:')&&event.sourceIds.length){
          // An imported cash movement that is not a transfer goes back to everyday spending or income.
          const previous=workspace.reviews.find(item=>item.eventId===eventId);
          replaceRecord(workspace.reviews,item=>item.eventId===eventId,{...previous,eventId,
            kind:movementOf(event).isNegative()?'EXPENSE':'INCOME',note:'Not a transfer between own accounts',updatedAt:new Date().toISOString()});
        }else{
          const decisions=workspace.transferDecisions??={};
          decisions.dismissed=[...new Set([...decisions.dismissed??[],eventId])];
        }
        record(workspace,'transfer.dismiss',{eventId});
      } else if (path==='transfers/clear') {
        const {eventId}=z.strictObject({eventId:z.string().min(1)}).parse(input);
        clearTransferDecision(workspace,eventId);
        record(workspace,'transfer.clear',{eventId});
      } else if (path==='category/apply-ai') {
        const {version,exclude,include}=z.strictObject({version:reviewDigest,exclude:z.array(z.string()).max(5000).default([]),
          include:z.array(z.string()).min(1).max(5000).optional()}).parse(input);
        const data=state(workspace,year);
        if(version!==data.aiReviewVersion)throw Error('AI-reviewed categories changed. Check the refreshed list and try again.');
        const wanted=include&&new Set(include);
        const skipped=new Set(exclude);
        if(wanted)for(const row of data.aiReviewedCategories)if(!wanted.has(row.eventIds[0]))skipped.add(row.eventIds[0]);
        const rows=data.aiReviewedCategories.filter(row=>!row.eventIds.some(id=>skipped.has(id))).map(row=>{
          const field=row.direction==='income'?'incomeCategories':'spendingCategories';
          const category=[...data[field],...workspace[field]??[]].find(name=>name.toLowerCase()===row.category.toLowerCase())??row.category;
          if(![...data[field],...workspace[field]??[]].includes(category))workspace[field]=[...(workspace[field]??[]),category];
          return {...row,category};
        });
        if(wanted&&rows.length!==wanted.size)throw Error('Choose current AI-reviewed categories.');
        const identities=new Map<string,string|null>();
        for(const row of rows){
          const identity=reusableMerchant(row.description);
          if(!identity)continue;
          const key=row.direction+'|'+identity;
          identities.set(key,identities.has(key)?null:row.category);
        }
        // A provider can put the same payment processor in Description for many merchants.
        // Never learn a rule that would also classify an unselected or unresolved entry.
        const chosen=new Set(rows.flatMap(row=>row.eventIds));
        const overrides=Object.fromEntries(workspace.categories.map(item=>[item.eventId,item.category]));
        for(const event of data.events){
          const direction=budgetDirection(event);
          if(!direction||chosen.has(event.id)||overrides[event.id])continue;
          for(const name of [reusableMerchant(event.description),merchantIdentity(event.description)]){
            const key=direction+'|'+name;
            if(identities.has(key))identities.set(key,null);
          }
        }
        // Only confident answers become reusable rules. Low confidence applies to these entries alone.
        for(const row of rows){
          const identity=reusableMerchant(row.description);
          if(row.confidence==='high'&&identity&&identities.get(row.direction+'|'+identity)===row.category){
            learnCategoryRule(workspace,row.direction,row.category,identity);
          }
        }
        const events=new Map(data.events.map(event=>[event.id,event]));
        let applied=0;
        for(const row of rows){
          for(const eventId of row.eventIds){
            const event=events.get(eventId)!;
            if(budgetCategory(event,{},workspace.rules)!==row.category)replaceRecord(workspace.categories,item=>item.eventId===eventId,{eventId,category:row.category});
            applied++;
          }
        }
        if(applied||skipped.size)record(workspace,'category.apply-ai',{count:applied,excluded:skipped.size});
        return {applied};
      } else if (path==='category/reject-ai') {
        const {eventId}=z.strictObject({eventId:z.string().min(1)}).parse(input);
        const row=state(workspace,year).aiReviewedCategories.find(item=>item.eventIds.includes(eventId));
        if(!row)throw Error('This AI suggestion is no longer pending.');
        rejectSuggestions(workspace,row.suggestionKeys);
        record(workspace,'category.reject-ai',{eventId});
      } else if (path==='category/confirm') {
        const {eventId,category,newCategory,alias,learn}=z.strictObject({
          eventId:z.string().min(1),category:z.string().trim().min(1).max(60).optional(),
          newCategory:z.string().trim().min(1).max(60).optional(),alias:z.string().max(80).nullable().optional(),learn:z.boolean().default(true)
        }).refine(data=>!!data.category!==!!data.newCategory).parse(input);
        const data=state(workspace,year);
        const event=data.events.find(item=>item.id===eventId);
        if(!event)throw Error('Transaction not found.');
        const direction=budgetDirection(event);
        if(!direction)throw Error('Choose a spending or income transaction.');
        const field=direction==='income'?'incomeCategories':'spendingCategories';
        const name=newCategory??category!;
        const existing=data[field].find(item=>item.toLowerCase()===name.toLowerCase());
        if(!newCategory&&!existing)throw Error('Choose an existing category.');
        const selected=existing??name;
        if(!existing)workspace[field]=[...(workspace[field]??[]),selected];
        const identity=reusableMerchant(event.description);
        const lowConfidence=data.aiReviewedCategories.some(row=>row.confidence==='low'&&row.category===selected&&row.eventIds.includes(eventId));
        if(identity&&learn&&!lowConfidence){
          const hint=data.categoryHints[eventId];
          const phrase=alias&&hint&&validLearnedAlias(hint,alias)&&(' '+merchantIdentity(event.description)+' ').includes(' '+alias+' ')?alias:null;
          learnCategoryRule(workspace,direction,selected,identity,phrase);
        }
        if(identity&&learn&&!lowConfidence&&budgetCategory(event,{},workspace.rules)===selected){
          workspace.categories=workspace.categories.filter(item=>item.eventId!==eventId);
        }else replaceRecord(workspace.categories,item=>item.eventId===eventId,{eventId,category:selected});
      } else if(path==='market/background-preference'){
        workspace.backgroundMarketPrices=z.strictObject({enabled:z.boolean()}).parse(input).enabled;
      } else if(path==='categories/ai-preference'){
        workspace.categoryAiEnabled=z.strictObject({enabled:z.boolean()}).parse(input).enabled;
      } else if(path==='categories/ai-key'){
        const {key}=z.strictObject({key:openAiApiKey.nullable()}).parse(input);
        if(key===null)delete workspace.categoryOpenAiKey;
        else workspace.categoryOpenAiKey=key;
      } else if (path === 'category') {
        const {eventId, category, contains} = z.object({eventId: z.string(), category: z.string().min(1).max(60), contains: z.string().max(100).optional()}).parse(input);
        replaceRecord(workspace.categories, item => item.eventId === eventId, {eventId, category});
        if (contains) {
          const match = contains.toLowerCase();
          const prior = workspace.rules.find(item => (item.direction??'spending')==='spending'&&item.contains === match);
          replaceRecord(workspace.rules, item => (item.direction??'spending')==='spending'&&item.contains === match, {id: prior?.id ?? crypto.randomUUID(), contains: match, category,matchMode:'phrase'});
        }
      } else if (path === 'categories/create') {
        const {name,direction} = z.object({name:z.string().trim().min(1).max(60),direction:z.enum(['spending','income']).default('spending')}).parse(input);
        const field=direction==='income'?'incomeCategories':'spendingCategories';
        if (state(workspace,year)[field].some(category=>category.toLowerCase()===name.toLowerCase())) throw Error('This category already exists.');
        workspace[field]=[...(workspace[field]??[]),name];
      } else if (path === 'categories/rule') {
        const {contains, category, direction, matchMode} = z.object({contains:z.string().trim().min(2).max(3000),category:z.string().trim().min(1).max(60),
          direction:z.enum(['spending','income']).default('spending'),matchMode:z.enum(['phrase','merchant','identity','legacy']).default('phrase')}).parse(input);
        const aliases = [...new Set(contains.split(/\r?\n/).map(line=>line.trim()).filter(Boolean))];
        if (!aliases.length || aliases.length>30 || aliases.some(alias=>alias.length>100||categoryMatchText(alias).length<2)) {
          throw Error('Enter up to 30 matching names, one per line, with 2 to 100 characters each.');
        }
        for (const alias of aliases) {
          const match=categoryMatchText(alias);
          const same=(item:typeof workspace.rules[number])=>(item.direction??'spending')===direction&&categoryMatchText(item.contains)===match;
          const prior=workspace.rules.find(same);
          replaceRecord(workspace.rules,same,{id:prior?.id??crypto.randomUUID(),contains:alias,category,direction,matchMode:matchMode==='legacy'?undefined:matchMode});
        }
      } else if (path.startsWith('categories/rule/') && method==='DELETE') {
        workspace.rules = workspace.rules.filter(item=>item.id!==path.slice('categories/rule/'.length));
      } else if (path === 'bank/classify') {
        const {eventId,kind} = z.object({eventId:z.string(),kind:z.enum(['EXPENSE','INCOME','INTERNAL','REFUND'])}).parse(input);
        const event = state(workspace,year).events.find(item=>item.id===eventId&&item.rawKind.startsWith('bank-'));
        const signed = event?.legs[0]?.quantity;
        if (!signed || kind==='EXPENSE' && !signed.startsWith('-') || ['INCOME','REFUND'].includes(kind) && signed.startsWith('-')) throw Error('Choose a transaction type that matches the amount sign.');
        if(kind!=='INTERNAL'&&budgetDirection(event)!==budgetDirection({...event,kind})){
          workspace.categories=workspace.categories.filter(item=>item.eventId!==eventId);
        }
        if(kind!=='INTERNAL')clearTransferDecision(workspace,eventId);
        else if(workspace.transferDecisions?.dismissed)workspace.transferDecisions.dismissed=workspace.transferDecisions.dismissed.filter(id=>id!==eventId);
        const old = workspace.reviews.find(item=>item.eventId===eventId);
        replaceRecord(workspace.reviews,item=>item.eventId===eventId,{...old,eventId,kind,note:old?.note??'Bank transaction classification',updatedAt:new Date().toISOString()});
      } else if (path === 'settings') {
        const data = z.object({personalCode: z.string().regex(/^(\d{11})?$/), name: z.string().max(120), email: z.string().max(120), phone: z.string().max(30), costMethod: z.enum(['FIFO','AVERAGE']), costMethodSince: z.number().int().min(2000).max(2100)}).parse(input);
        const previous = workspace.settings;
        if (previous.costMethod !== data.costMethod && new Date().getFullYear() - previous.costMethodSince < 10 && workspace.rows.length) throw Error('The saved cost method is within its ten-year commitment. Review the historical method before changing it.');
        workspace.settings = {...previous, ...data};
      } else if (path === 'holdings/link') {
        const {account,target}=z.strictObject({account:z.string(),target:z.string().nullable()}).parse(input);
        if(!workspace.accounts.some(item=>item.account===account&&account.includes(':holdings-')))throw Error('Choose a holdings snapshot account.');
        const links=workspace.holdingsLinks??={};
        if(target===null)delete links[account];
        else{
          if(target.includes(':holdings-')||!workspace.accounts.some(item=>item.account===target))throw Error('Choose an existing transaction account.');
          if(Object.entries(links).some(([source,destination])=>source!==account&&destination===target))throw Error('This account already has a linked snapshot history.');
          links[account]=target;
        }
        record(workspace,'holdings.link',{account,target});
      } else if (path === 'asset') {
        const data = z.object({key: z.string(), name: z.string().max(120).optional(), provider: z.literal('manual'), manualPrice: decimal.nullable(), priceDate: z.iso.date().nullable(), marketSymbol:z.string().regex(/^[A-Za-z0-9.^=-]{1,48}$/).nullable().optional(), marketCurrency:z.string().regex(/^[A-Z]{3}$/).nullable().optional()}).parse(input);
        if(data.manualPrice!==null&&(!data.priceDate||Number(data.manualPrice)<=0))throw Error('Enter a positive price and its valuation date.');
        const prior = workspace.assets.find(item => item.key === data.key) ?? defaultAsset(data.key);
        replaceRecord(workspace.assets, item => item.key === data.key, {...prior, ...data, providerId: null});
        if(workspace.marketSeries&&(data.marketSymbol!==undefined&&data.marketSymbol!==prior.marketSymbol
          ||data.marketCurrency!==undefined&&data.marketCurrency!==prior.marketCurrency))delete workspace.marketSeries[data.key];
        if (data.priceDate && data.manualPrice) {
          const instrument = instrumentId(data.key, 'manual', null);
          replaceRecord(workspace.prices, p => p.instrument === instrument && p.day === data.priceDate, {
            instrument, day: data.priceDate, price: data.manualPrice, source: 'Manual'
          });
        }
      } else if (path === 'fx') {
        const rate = z.object({date: z.iso.date(), currency: z.string().regex(/^[A-Z]{3}$/), unitsPerEur: decimal, source: z.string().min(5).max(1000), verified: z.boolean()}).parse(input);
        if (Number(rate.unitsPerEur) <= 0) throw Error('Rate must be positive.');
        replaceRecord(workspace.rates, item => item.date === rate.date && item.currency === rate.currency, rate);
      } else if (path === 'fx/sync') {
        return syncPublicFx(workspace, state(workspace, year).events, params.get('all')==='1' ? 2100 : year);
      } else {
        throw Error('Unknown workspace action.');
      }
      return {ok: true};
    });
  };
}

async function syncPublicFx(workspace: VaultWorkspace, events: Event[], year: number) {
  const needs = new Map<string, {date: string; currency: string}>();
  for (const event of events) {
    const date = taxDate(event.date);
    if (Number(date.slice(0, 4)) <= year && event.currency !== 'EUR' && ['BUY','SELL','DIVIDEND','DEPOSIT','WITHDRAWAL','REWARD','CASHBACK','EXPENSE','REFUND'].includes(event.kind)) {
      needs.set(date + '|' + event.currency, {date, currency: event.currency});
    }
    const observation=event.execution??event.statementValuation;
    if(observation&&observation.currency!=='EUR'){
      const observationDay=taxDate(observation.at);
      const currency=observation.currency;
      if(Number(observationDay.slice(0,4))<=year)needs.set(observationDay+'|'+currency,{date:observationDay,currency});
    }
  }
  for(const row of workspace.rows){
    if(row.format!=='market-prices')continue;
    const {Date:date,Currency:currency}=row.data;
    if(currency!=='EUR'&&Number(date.slice(0,4))<=year)needs.set(date+'|'+currency,{date,currency});
  }
  const known = new Set(workspace.rates.filter(rate=>rate.verified).map(rate=>rate.date+'|'+rate.currency));
  const missing = [...needs.values()].filter(item => !known.has(item.date+'|'+item.currency));
  if (!missing.length) return {saved: 0, remaining: 0, errors: []};
  const response = await fetch('https://api.frankfurter.dev/v1/2017-01-01..?base=EUR', {
    credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) throw Error('The public Frankfurter / ECB rates could not be downloaded.');
  const body: {rates: Record<string, Record<string, number>>} = await response.json();
  const errors: string[] = [];
  let saved = 0;
  const oldest = '2017-01-01';
  const latest = new Date().toISOString().slice(0, 10);
  for (const item of missing) {
    let published = shiftDay(item.date, -1);
    let value = body.rates[published]?.[item.currency];
    for (let offset = 1; !(value > 0) && offset <= 7 && published > oldest && published <= latest; offset++) {
      published = shiftDay(published, -1);
      value = body.rates[published]?.[item.currency];
    }
    if (!(value > 0)) {
      errors.push(item.date + ' ' + item.currency + ': rate unavailable');
      continue;
    }
    replaceRecord(workspace.rates, rate => rate.date === item.date && rate.currency === item.currency, {
      ...item, unitsPerEur: String(value), verified: true, source: 'Frankfurter / ECB; published ' + published + '; retrieved ' + new Date().toISOString()
    });
    saved++;
  }
  return {saved, remaining: missing.length - saved, errors: errors.slice(0, 10)};
}

export function portfolioHistory(workspace: VaultWorkspace, account: string, range: number | 'all', end=taxDate(new Date().toISOString())) {
  const current = state(workspace, Number(end.slice(0, 4)));
  const included=investmentAccounts(current.events,current.accounts);
  const inPortfolio=(name:string)=>account?name===account:included.has(name);
  const reported=(workspace.accountValuations??[]).filter(item=>inPortfolio(item.account)&&
    ![...workspace.cashBalances??[],...workspace.previousCashBalances??[]].some(b=>b.account===item.account&&b.recordedOn===item.recordedOn)&&
    !(current.statementAccounts.some(b=>b.account===item.account&&b.date===item.recordedOn&&b.position==='closing')&&
      !current.holdings.some(h=>h.account===item.account&&!h.key.startsWith('cash:'))))
    .map(item=>({account:item.account,day:item.recordedOn,amountEur:item.amountEur}));
  const earliest = current.valuationEvents.find(event=>inPortfolio(event.account)&&(event.legs.length||portfolioAction(event)));
  const started = [earliest ? taxDate(earliest.date) : end,...reported.map(item=>item.day),end].sort()[0];
  const days = range==='all' ? Math.round((Date.parse(end)-Date.parse(started))/86400000)+1 : range;
  const first=shiftDay(end,1-days);
  const points = current.referencePrices.filter(point=>point.day<=end);
  const held = new Set(current.holdings.filter(item => inPortfolio(item.account)).map(item => item.key));
  return {
    history: evolution(current.valuationEvents, points, end, days, account, reported, included,true),
    growth: [...held].sort().map(key => {
      const instrument=points.filter(point=>point.key===key);
      const closes=instrument.filter(point=>!point.source.startsWith('Statement '));
      return {key,firstObservation:instrument.reduce<string|null>((first,point)=>!first||point.day<first?point.day:first,null),change:priceGrowth(closes,first,end)??priceGrowth(instrument,first,end)};
    })
  };
}

export function createExport(workspace: VaultWorkspace, path: string, year: number, quarter: number | null) {
  const current = state(workspace, year);
  if (path === 'export/dk') return {
    text: exportDk(current.tax, current.settings, quarter),
    name: 'VID-DK-' + year + (quarter ? '-Q' + quarter : '') + '.xml', type: 'application/xml'
  };
  if (path === 'export/tax') return {
    text: csv(current.tax.lines.map(line => ({...line, warnings: line.warnings.join(' | ')}))),
    name: 'tax-workings-' + year + '.csv', type: 'text/csv'
  };
  if (path === 'export/income') return {text: csv(current.tax.income), name: 'D2-income-worksheet-' + year + '.csv', type: 'text/csv'};
  if (path === 'export/expenses') return {text: csv(current.expenses.rows), name: 'expenses-' + year + '.csv', type: 'text/csv'};
  if (path === 'export/holdings') return {
    text: csv(current.holdings.map(holding=>({
      account:holding.account,instrument:holding.name,quantity:holding.quantity,priceEur:holding.price,
      valueEur:holding.value,priceSource:holding.provider,priceDate:holding.asOf??null
    }))), name:'holdings-'+taxDate(new Date().toISOString())+'.csv', type:'text/csv'
  };
  if (path === 'export/cash-flow') {
    const months=Array.from({length:12},(_,index)=>{
      const month=year+'-'+String(index+1).padStart(2,'0');
      const expenses=current.expenses.rows.filter(row=>row.date.startsWith(month));
      const income=current.income.rows.filter(row=>row.date.startsWith(month));
      const spent=expenses.reduce((total,row)=>row.missingFx?total:total.plus(row.amount??0),D(0));
      const received=income.reduce((total,row)=>row.missingFx?total:total.plus(row.amount??0),D(0));
      return {month,incomeEur:received.toFixed(2),spendingEur:spent.toFixed(2),netCashFlowEur:received.minus(spent).toFixed(2),
        missingExchangeRates:[...income,...expenses].filter(row=>row.missingFx).length};
    });
    return {text:csv(months),name:'cash-flow-'+year+'.csv',type:'text/csv'};
  }
  if (path === 'export/evidence') {
    const report=current.tax;
    const relevantIds=new Set([...report.lines,...report.income,...report.warnings].map(row=>row.eventId));
    const selected=current.events.filter(event=>relevantIds.has(event.id)||(event.receiptDay??taxDate(event.date)).startsWith(String(year)));
    const ids=new Set(selected.map(event=>event.id));
    const instruments=new Set(selected.filter(event=>event.kind==='SELL').map(event=>JSON.stringify([event.account,event.assetClass,event.symbol])));
    const events=current.events.filter(event=>ids.has(event.id)||(taxDate(event.date)<String(year)&&
      instruments.has(JSON.stringify([event.account,event.assetClass,event.symbol]))));
    const sources=new Set(events.flatMap(event=>event.sourceIds));
    const batchIds=new Set(workspace.rows.filter(row=>sources.has(row.fingerprint)).map(row=>row.batchId));
    const files=workspace.imports.filter(batch=>batchIds.has(batch.id)).map(({filename,sha256,scope})=>({filename,sha256,scope}));
    const eventIds=new Set(events.map(event=>event.id));
    const accountsUsed=new Set([...events.map(event=>event.account),...report.accounts.map(item=>item.account)]);
    const accounts=current.accounts.filter(item=>accountsUsed.has(item.account));
    const decisions=workspace.reviews.filter(item=>eventIds.has(item.eventId));
    const ratesUsed=new Set(events.map(event=>(event.receiptDay??taxDate(event.date))+'|'+event.currency));
    const rates=current.rates.filter(rate=>ratesUsed.has(rate.date+'|'+rate.currency));
    return {
      text: JSON.stringify({generated:new Date().toISOString(),year,report,accounts,rates,decisions,files,events},null,2),
      name: 'tax-evidence-' + year + '.json', type: 'application/json'
    };
  }
  throw Error('Unknown export.');
}
