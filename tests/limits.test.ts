import { test } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../server/database';
import { assertCanAdd, assertSenderAllowed, claimScreening, limitsFor, parseLimits } from '../server/limits';
import { canSpendWithinCap, getMonthlyCap, setMonthlyCap, recordApiUsage } from '../server/api-usage';
import { getAiConfig } from '../server/ai';
import { meteredGenerate } from '../server/ai-cost';
import { createWorkspaceProject } from '../server/onboarding';
import { isWhatsAppEnabled } from '../server/whatsapp';

function fixture(limits?: object) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-limits-'));
  if (limits) process.env.INNOVISTA_LIMITS = JSON.stringify(limits);
  try {
    return openDatabase(dir);
  } finally {
    delete process.env.INNOVISTA_LIMITS;
  }
}

test('plans reject malformed and unknown limits without echoing configuration', () => {
  for (const raw of ['', 'not-json', '{"seats":-1}', '{"features":{"x":true}}', '{"bad":"secret"}'])
    assert.throws(() => parseLimits(raw), /^Error: Invalid INNOVISTA_LIMITS\.$/);
  const {db} = fixture();
  assert.deepEqual(limitsFor(db), []);
  assert.deepEqual(db.prepare('SELECT domain FROM signup_domains').all(), []);
  db.close();
});

test('limits follow an install, not the current shell or a saved setting', () => {
  const {db} = fixture({seats:1,projects:0,mailboxes:0,screenings_month:1,search_calls_month:500,
    blocked_sender_domains:['innovista.com'], features:{whatsapp:false}});
  assert.deepEqual(db.prepare("SELECT name FROM brands").all(), []);
  assertCanAdd(db,'seats');
  db.exec("INSERT INTO accounts(username,name,password_hash,role,created_at) VALUES ('alex','Alex','x','admin','now')");
  assert.throws(()=>assertCanAdd(db,'seats'), /1 person/);
  db.exec("UPDATE accounts SET active=0");
  assertCanAdd(db,'seats');
  assert.throws(()=>createWorkspaceProject(db,{name:'New project'},'Alex',()=>{ throw Error('unexpected creation'); }),/0 projects/);
  assert.throws(()=>assertCanAdd(db,'mailboxes'), /0 mailboxes/);
  assert.throws(()=>assertSenderAllowed(db,'x@INNOVISTA.COM'), /own domain/);
  assert.throws(()=>assertSenderAllowed(db,'x@a.innovista.com'), /own domain/);
  assertSenderAllowed(db,'x@notinnovista.com');
  db.exec("INSERT OR REPLACE INTO settings VALUES ('whatsapp_enabled','1')");
  assert.equal(isWhatsAppEnabled(db),false);
  claimScreening(db);
  assert.throws(()=>claimScreening(db), /1 screening/);
  for (const [cap,want] of [[950,500],[100,100],[0,500]]) {
    setMonthlyCap(db,'tavily',cap);
    assert.equal(getMonthlyCap(db,'tavily'),want);
  }
  recordApiUsage(db,{provider:'tavily', action:'discovery', units:500, projectId:null, actor:'test'});
  assert.equal(canSpendWithinCap(db,'google_places'),false);
  db.close();
});

test('platform tokens include repeated provider callbacks and block the next concurrent call only for platform keys', async () => {
  const {db,secrets} = fixture({ai_tokens_month:1000});
  const config={...getAiConfig(db,secrets),source:'environment'};
  let calls=0;
  const generate=meteredGenerate(db,async (_c,_s,_i,options)=>{
    calls++;
    for(let i=0;i<2;i++) options?.onUsage?.({input_tokens:400,output_tokens:100});
    return {};
  },{ op: 'training',projectId:null, feature:'training_analysis'});
  await generate({...config,source:'database'},'',{}, { op: 'training' });
  const result=await Promise.allSettled([generate(config,'',{}, { op: 'training' }),generate(config,'',{}, { op: 'training' })]);
  assert.equal(result[0].status,'fulfilled');
  assert.equal(result[1].status,'rejected');
  assert.equal(calls,2);
  assert.equal(limitsFor(db).find(r=>r.key==='ai_tokens_month')?.used,1000);
  await generate({...config,source:'database'},'',{}, { op: 'training' });
  assert.equal(calls,3);
  db.close();
});

test('plan applies to Manager actions and cannot be changed by a workspace account',async()=>{
  process.env.INNOVISTA_LIMITS=JSON.stringify({seats:3,projects:1,mailboxes:1,
    features:{whatsapp:false,extension:false},blocked_sender_domains:['owner.example']});
  process.env.INNOVISTA_SIGNUP_DOMAINS='client.example';
  const {app,db}=createApp({
    dataDir:fs.mkdtempSync(path.join(os.tmpdir(),'limits-api-')),
    origin:'https://plan.example.com',generate:async()=>{throw Error('No AI calls expected');},
  });
  delete process.env.INNOVISTA_LIMITS;
  delete process.env.INNOVISTA_SIGNUP_DOMAINS;
  const session=()=>{
    const a=request.agent(app);
    let csrf='';
    return async(method:'post'|'get'|'put',url:string,body?:object)=>{
      const req=a[method]('/api'+url).set('Host','plan.example.com')
        .set('X-Requested-With','Innovista').set('X-CSRF-Token',csrf);
      const res=await (body?req.send(body):req);
      if (res.body?.csrf_token) csrf=res.body.csrf_token;
      return res;
    };
  };
  const admin=session();
  const password='Fixture-only-do-not-use-2026';
  assert.equal((await admin('post','/auth/setup',{username:'owner',name:'Manager',password})).status,201);
  for(const role of ['researcher','sales']){
    const username='user-'+role;
    assert.equal((await admin('post','/users',{username,name:role,password,role})).status,201);
    const member=session();
    assert.equal((await member('post','/auth/login',{username,password})).status,200);
    assert.equal((await member('get','/workspace/limits')).status,403);
  }
  assert.equal((await admin('post','/users/invite',{name:'Fourth',email:'person@client.example'})).status,409);
  assert.equal((await admin('post','/users',{username:'fourth',name:'Fourth',password,role:'researcher'})).status,409);
  assert.equal((await session()('post','/auth/signup',{name:'Fourth',email:'person@client.example'})).status,202);
  assert.equal((await admin('get','/workspace/limits')).body.find((row:{key:string})=>row.key==='seats').used,3);
  assert.notEqual((await admin('put','/workspace/limits',{seats:50})).status,200);
  assert.equal((await admin('put','/settings/whatsapp',{enabled:true})).status,409);
  assert.equal((await admin('get','/account/extension')).body.download_url,'');
  const project=await admin('post','/projects',{name:'First project'});
  assert.equal(project.status,201);
  assert.equal((await admin('post','/projects',{name:'Second project'})).status,409);
  const brand=await admin('post','/brands',{name:'Client'});
  assert.equal(brand.status,201);
  const mailbox='/projects/'+project.body.id+'/mailboxes';
  const add=(from_email:string)=>admin('post',mailbox,{brand_id:brand.body.id,from_email});
  assert.equal((await add('user@sub.owner.example')).status,400);
  assert.equal((await add('user@client.example')).status,201);
  assert.equal((await add('second@client.example')).status,409);
  db.close();
});
