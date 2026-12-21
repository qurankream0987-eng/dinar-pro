/** Operator-owned declarations, not a claim of provider/live quality verification. No secrets. */
import {z} from 'zod';
const Name=z.string().regex(/^[A-Za-z0-9@._:/-]{1,120}$/);
const Tag=z.string().regex(/^[A-Za-z0-9._:-]{1,40}$/);
/** Spec §6 registry fields: all optional, all operator-declared and NOT live-verified (verification stays DECLARED_NOT_LIVE_VERIFIED). */
const Benchmark=z.object({task:Tag,score:z.number().min(0).max(100),source:z.string().min(1).max(120),date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)}).strict();
const Cost=z.object({input:z.number().min(0).max(1000),output:z.number().min(0).max(1000),currency:z.literal('USD')}).strict();
const Profile=z.object({id:Name,revision:z.number().int().min(1),provider:Name,model:Name,supportedLanguages:z.array(Tag).min(1).max(40).optional(),audioInput:z.boolean().optional(),contextWindow:z.number().int().min(512).max(10_000_000).optional(),benchmarks:z.array(Benchmark).max(32).optional(),costPer1kTokens:Cost.optional(),capabilities:z.object({toolCalling:z.literal(true),structuredOutput:z.literal('TOOL_SCHEMA'),imageInput:z.boolean(),tokenStreaming:z.literal(false),maxInputChars:z.number().int().min(512).max(200000)}).strict()}).strict();
const Manifest=z.object({schemaVersion:z.literal(1),releaseId:Name,profiles:z.array(Profile).min(1).max(16)}).strict();
export type AIModelProfile=z.infer<typeof Profile>&{releaseId:string;verification:'DECLARED_NOT_LIVE_VERIFIED'};
/** Bind declarations to the already-authorized gateway slot; never override endpoint/key/routing. */
export function resolveModelProfile(env:NodeJS.ProcessEnv,slot:'PRIMARY'|'FALLBACK'|'HEAVY',configuration:{provider:string;requestedModel:string}):AIModelProfile|undefined {
 const selector=slot==='PRIMARY'?'DINAR_AI_PROFILE':`DINAR_AI_${slot}_PROFILE`;
 const raw=env.DINAR_AI_MODEL_PROFILES;
 if(!raw&&!env[selector])return undefined;
 try {
  if(!raw||raw.length>24000)throw new Error();
  const manifest=Manifest.parse(JSON.parse(raw));
  if(new Set(manifest.profiles.map(p=>p.id)).size!==manifest.profiles.length)throw new Error();
  const p=manifest.profiles.find(p=>p.id===env[selector]);
  if(!p||p.provider!==configuration.provider||p.model!==configuration.requestedModel)throw new Error();
  return {...p,releaseId:manifest.releaseId,verification:'DECLARED_NOT_LIVE_VERIFIED'};
 }catch{throw new Error(`Invalid ${selector} model-profile binding; check schema, unique IDs and exact slot identity.`);}
}

export type ModelSlot='PRIMARY'|'FALLBACK'|'HEAVY';
export type SlotProfile={slot:ModelSlot;profile:AIModelProfile};
export type TaskCriteria={task?:string;language?:string;needsAudio?:boolean;minContextWindow?:number;maxCostPer1kInput?:number};
export type SlotSelection={slot:ModelSlot;profileId:string;benchmarkScore?:number;basis:'DECLARED_NOT_LIVE_VERIFIED'};
const SLOT_ORDER:ModelSlot[]=['PRIMARY','FALLBACK','HEAVY'];
/**
 * Pure, deterministic choice of an already-authorized slot for a task, from declared profiles only.
 * A required capability the profile does not declare counts as absent (never assumed). Ranking:
 * declared benchmark score for the task, then lower declared input cost, then slot order, so the
 * primary model keeps every tie. Undefined when no slot meets the criteria: callers keep their default.
 */
export function selectSlotForTask(criteria:TaskCriteria,profiles:SlotProfile[]):SlotSelection|undefined {
 const language=criteria.language?.toLowerCase();
 const eligible=profiles.filter(({profile:p})=>
  (!language||(p.supportedLanguages??[]).some(l=>l.toLowerCase()===language||l.toLowerCase().split('-')[0]===language))&&
  (!criteria.needsAudio||p.audioInput===true)&&
  (criteria.minContextWindow===undefined||(p.contextWindow??0)>=criteria.minContextWindow)&&
  (criteria.maxCostPer1kInput===undefined||(p.costPer1kTokens!==undefined&&p.costPer1kTokens.input<=criteria.maxCostPer1kInput)));
 const score=(p:AIModelProfile)=>criteria.task?Math.max(-1,...(p.benchmarks??[]).filter(b=>b.task===criteria.task).map(b=>b.score)):-1;
 const ranked=[...eligible].sort((a,b)=>score(b.profile)-score(a.profile)||(a.profile.costPer1kTokens?.input??Infinity)-(b.profile.costPer1kTokens?.input??Infinity)||SLOT_ORDER.indexOf(a.slot)-SLOT_ORDER.indexOf(b.slot));
 const best=ranked[0];
 if(!best)return undefined;
 const s=score(best.profile);
 return {slot:best.slot,profileId:best.profile.id,...(s>=0?{benchmarkScore:s}:{}),basis:'DECLARED_NOT_LIVE_VERIFIED'};
}
